import { findSimbadObjectTypeInfoByCode, type SimbadObject, simbadConeSearch } from 'nebulosa/src/adapters/catalogs/simbad'
import { VizierGaiaCatalog, type VizierGaiaCatalogEntry } from 'nebulosa/src/adapters/catalogs/vizier'
import { coneSearch, GEOCENTER, SKYBOT_MAX_EPOCH, SKYBOT_MAX_RADIUS, SKYBOT_MIN_EPOCH, type SkybotObject } from 'nebulosa/src/adapters/orbits/skybot'
import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { tanProject, tanUnproject } from 'nebulosa/src/astrometry/wcs/fits.wcs'
import { geocentricToTopocentric } from 'nebulosa/src/astronomy/coordinates/astrometry'
import { eraS2c } from 'nebulosa/src/astronomy/coordinates/erfa/erfa'
import type { GeographicPosition } from 'nebulosa/src/astronomy/observer/location'
import { type FitsLocationSource, readFitsTime } from 'nebulosa/src/astronomy/time/fits'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { hasKeyword, parseFitsDateTimeFields, textKeyword } from 'nebulosa/src/io/formats/fits/util'
import { vecAngle } from 'nebulosa/src/math/linear-algebra/vec3'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { toMeter } from 'nebulosa/src/math/units/distance'
import { type AnalysisCompletion, type AnalysisEntry, type AnalysisJob, type AnalysisJobState, AnalysisScheduler } from './analysis'
import { errorResponse } from './http'
import type { ImageStore } from './images'
import { builtInRequest, type OnlineRequest } from './onlineservices'
import type { PlateSolvingService } from './platesolving'
import { SOLAR_SYSTEM_BODIES, type SolarSystemBody } from './sky/bodies'
import { type FieldConstellations, type FieldObject, type FieldObjects, type FieldQuery, julianYearsFromJ2000, movedByProperMotion } from './sky/catalog'
import type { AstrometricPlace } from './sky/ephemeris'
import type { FieldBodies, FieldBody, FieldBodyQuery } from './sky/fieldbodies'
import { naturalSatellite } from './sky/naturalsatellites'
import type { SkyObjectRef } from './sky/types'

// Annotation service of the Images workspace: identifies what an image shows from its WCS, never from its pixels. A job
// unprojects the border of an image document of the image store, addressed by its id, through one WCS frozen when the
// job is submitted (the header's own, or the solution of a completed plate solving job of the same image named by the
// request) into a cone of the sky. A catalog job (kind catalog) queries one catalog for the stars and deep-sky objects
// in it, takes the constellation figures from the embedded sky catalog, and keeps the objects whose position (or, for a
// deep-sky object, any part of its major axis) projects onto the image, with the stars moved by their proper motion to
// the observation instant. The catalog is one of:
// - local, the embedded sky catalog, scanned on the server without the network;
// - simbad, the SIMBAD cone search of the CDS (the toolkit's simbadConeSearch): objects of every type by their main
//   identifier, with the sizes of extended objects;
// - gaia, Gaia DR3 through the VizieR TAP service of the CDS (the toolkit's VizierGaiaCatalog): stars only.
// An online catalog is asked over the network, at the hosts of its online service (onlineservices.ts), under a time
// budget and its own concurrency, and its result replaces the local one as the catalog annotation shown; nothing is
// merged across catalogs. SkyBoT is asked at the hosts of its online service too. Positions are astrometric, on the
// ICRS (J2000) equator of a plate solution, never apparent of date. Nothing is solved implicitly; the solar-system
// bodies are left to the solar-system job.
//
// A solar-system job (kind solarSystemBodies) is a separate, explicit request for the groups it asks for: the Sun, the
// Moon, and the planets (solarSystem, which open in the Sky workspace as its own bodies), the other natural satellites
// (satellite), and the asteroids and comets (minorBody), from one of two sources, each under its own concurrency, so a
// slow or failed search never delays nor changes the catalog annotation:
// - skybot asks the IMCCE SkyBoT cone search (the toolkit's coneSearch) for the known solar-system objects of the same
//   cone at the observation instant, from the Earth's center, under a time budget. SkyBoT takes an observatory code
//   only, so when the header locates the image (OBSGEO-* or SITELAT/SITELONG/SITEELEV) its geocentric positions are
//   moved by the parallax of that site (geocentricToTopocentric), and each position says whether it is geocentric or so
//   corrected. Its positions are SkyBoT's astrometric J2000 predictions.
// - ephemeris computes them on the server without the network (sky/fieldbodies.ts): the major bodies and the satellites
//   the theories or the SPK kernels of the SPICE Kernel Library give, and the asteroids and comets of those kernels
//   only, through the ephemeris chain without Horizons, seen from the site of the header (topocentric) or else from the
//   Earth's center.
// Either way the positions are predictions, never detections in the pixels.
//
// Both kinds take the observation context from the image alone: the middle of the exposure from the raw DATE-OBS of the
// header (or DATE-END, when the exposure is known) and its exposure duration (EXPTIME or EXPOSURE), FITS dates being
// UTC, and the site of the header or else the Earth's center. Without a date, a catalog job moves the stars and an
// ephemeris search places the bodies at the current time, and a SkyBoT search cannot run.
//
// Jobs run in memory under the shared analysis scheduling (analysis.ts): one annotation at a time, at most MAX_QUEUED
// jobs waiting. A job retains its image until it ends. An equivalent request (same image, kind, and WCS, and the same
// catalog and magnitude limit of a catalog job, or source and groups of a solar-system job) still waiting or running, or
// completed with its result kept, is answered instead of running again. Results are kept only in memory, keyed by job
// and grouped by image, until their image is released or the bounded store evicts them; a result carries the WCS it
// was computed with, so the client projects it with the same one. Every change of a job is published as a compact
// annotations:updated event without the objects, which are fetched on demand.

// What a job annotates: the stars and deep-sky objects of a catalog, or the solar-system bodies.
export type AnnotationKind = 'catalog' | 'solarSystemBodies'

// Catalog a catalog job reads: the embedded sky catalog (local), offline, or SIMBAD or Gaia DR3 (gaia, through VizieR)
// over the network.
export type AnnotationCatalog = 'local' | 'simbad' | 'gaia'

// Group of an annotated object: a catalog star or deep-sky object, the Sun, the Moon, or a planet (solarSystem),
// another natural satellite (satellite), or an asteroid or comet (minorBody).
export type AnnotationLayer = 'star' | 'deepSky' | 'solarSystem' | 'satellite' | 'minorBody'

// Group of the solar-system objects a solar-system job lists.
export type AnnotationBodyLayer = Extract<AnnotationLayer, 'solarSystem' | 'satellite' | 'minorBody'>

// Groups a solar-system job lists, each true to list it.
export type AnnotationBodies = Readonly<Record<AnnotationBodyLayer, boolean>>

// Where a solar-system job finds its bodies: the IMCCE SkyBoT service over the network, or the SPK kernels and the
// analytical theories of the server (ephemeris), offline.
export type AnnotationBodySource = 'skybot' | 'ephemeris'

// What a job annotates and with which WCS; the observation context always comes from the image.
export interface AnnotationRequest {
	// What is annotated.
	readonly kind: AnnotationKind
	// Completed plate solving job of the same image whose solution gives the WCS; absent uses the WCS of the image
	// header.
	readonly plateSolveJobId?: string
	// Faintest magnitude of the stars and deep-sky objects kept; the local catalog keeps the deep-sky objects of a
	// classic visual catalog without a magnitude, and SIMBAD the galaxies it gives a size. A solar-system job ignores it.
	readonly magnitudeLimit: number
	// Catalog a catalog job reads; local when absent. A solar-system job ignores it.
	readonly catalog?: AnnotationCatalog
	// Groups a solar-system job lists; every group when absent. A catalog job ignores it.
	readonly bodies?: AnnotationBodies
	// Where a solar-system job finds its bodies; skybot when absent. A catalog job ignores it.
	readonly source?: AnnotationBodySource
}

// Position at the start and the end of the exposure of an object that moves during it, in radians (ICRS).
export interface AnnotationMotion {
	// [right ascension, declination] at the start of the exposure.
	readonly start: readonly [number, number]
	// [right ascension, declination] at its end.
	readonly end: readonly [number, number]
}

// An object in the field of an image.
export interface AnnotationObject {
	// Stable key of the object across jobs and providers, such as "catalog:1001879", "simbad:1575544",
	// "gaia:5271055243163629056", "body:599", "satellite:501", "skybot:2003 QW37", or "minorBody:20000433".
	readonly id: string
	// Identity of the object in the sky API: a catalog object, the Sun, the Moon, or a planet, a natural satellite, a
	// minor body of the kernels, or, for an object of an online catalog, its position; absent for a satellite SkyBoT
	// lists under no known NAIF code and for a minor body SkyBoT listed, whose SPK-ID it does not give.
	readonly ref?: SkyObjectRef
	// Group of the object.
	readonly layer: AnnotationLayer
	// Display name: the proper name or the preferred designation.
	readonly name: string
	// Every other designation, most relevant first.
	readonly designations: readonly string[]
	// Object type, such as "Galaxy" or "Planet".
	readonly typeName: string
	// Visual magnitude; absent when unknown.
	readonly magnitude?: number
	// Astrometric right ascension (ICRS, J2000 equator) in radians, at the observation instant for a star with proper
	// motion and a solar-system object.
	readonly rightAscension: number
	// Astrometric declination in radians.
	readonly declination: number
	// Angular size along the major axis in radians; absent when unknown.
	readonly majorAxis?: number
	// Angular size along the minor axis in radians; absent when unknown.
	readonly minorAxis?: number
	// Position angle of the major axis from north through east in radians; absent when unknown.
	readonly orientation?: number
	// Positions at the start and end of the exposure of a solar-system object, when the exposure is known.
	readonly motion?: AnnotationMotion
	// Uncertainty of the predicted position of a solar-system object, radians; absent when unknown.
	readonly positionError?: number
	// Where the position of a solar-system object is seen from; absent for the catalog objects, whose positions are the
	// same from anywhere on the Earth.
	readonly center?: AnnotationCenter
}

// Where the WCS of a job came from.
export type AnnotationWcs = { readonly source: 'header' } | { readonly source: 'plateSolve'; readonly plateSolveJobId: string }

// Where the observation instant of a job came from: the DATE-OBS of the header, its DATE-END and the exposure
// duration, or, for a catalog job of an image without a date, the current time.
export type AnnotationTimeOrigin = 'dateObs' | 'dateEnd' | 'now'

// Observation context of a job, resolved from its image when it was submitted.
export interface AnnotationObservation {
	// Instant the positions are computed for, the middle of the exposure when its duration is known, Unix milliseconds
	// (UTC).
	readonly time: number
	// Where the instant came from.
	readonly origin: AnnotationTimeOrigin
	// Whether the header gives the instant to more than a second only, such as a date without a time.
	readonly approximate: boolean
	// Exposure duration in seconds, when known.
	readonly exposure?: number
	// Start of the exposure, Unix milliseconds (UTC), when its duration is known.
	readonly start?: number
	// End of the exposure, Unix milliseconds (UTC), when its duration is known.
	readonly end?: number
	// Where the solar-system objects are seen from.
	readonly center: AnnotationCenter
	// Site of the image header the solar-system objects are seen from, when it locates one.
	readonly site?: AnnotationSite
}

// Where a position is seen from: computed from the site (topocentric), computed for the Earth's center and then moved by
// the parallax of the site (geocentricCorrected), or for the Earth's center (geocentric).
export type AnnotationCenter = 'topocentric' | 'geocentricCorrected' | 'geocentric'

// Keywords of the image header a site came from: OBSGEO-X/Y/Z, OBSGEO-B/L/H, or SITELAT/SITELONG/SITEELEV.
export type AnnotationSiteSource = 'obsgeoXyz' | 'obsgeoBlh' | 'siteKeywords'

// Geographic site the solar-system objects are seen from.
export interface AnnotationSite {
	// Geodetic latitude in degrees, north positive.
	readonly latitude: number
	// Geodetic longitude in degrees, east positive.
	readonly longitude: number
	// Height above the ellipsoid in meters.
	readonly elevation: number
	// Where the site came from.
	readonly source: AnnotationSiteSource
}

// Observation context of an image as its header gives it, for a client to show before a run: the instant of both
// kinds and the site a solar-system search is corrected to.
export interface AnnotationImageContext {
	// Observation context from the header; absent when it has no observation date, so a catalog job uses the current
	// time and a solar-system job cannot run.
	readonly observation?: AnnotationObservation
	// Site of the header; absent when it locates no site.
	readonly site?: AnnotationSite
}

// Cone of the sky that encloses an image.
export interface AnnotationField {
	// Right ascension of the center of the image (ICRS) in radians, [0, 2π).
	readonly rightAscension: number
	// Declination of the center in radians.
	readonly declination: number
	// Angular distance from the center to the farthest point of the border, in radians.
	readonly radius: number
	// Angular size of a pixel at the center, in radians.
	readonly scale: number
}

// State of a job: waiting, running, or ended (completed, failed, or cancelled).
export type AnnotationJobState = AnalysisJobState

// Why a job did not complete, or a submission was refused:
// - queueFull: too many jobs were waiting when it was submitted.
// - contextUnavailable: the plate solving job named by the request is unknown, not kept, of another image, or without
//   a solution, or the image has no usable WCS; for a solar-system job, no group is asked for, or, for a SkyBoT one,
//   the observation instant is unknown or outside the epochs SkyBoT serves, or the image is wider than the cone it
//   searches.
// - annotationFailed: the objects could not be computed.
// - timeout: SkyBoT, SIMBAD, or VizieR did not answer within the time budget.
// - providerFailed: SkyBoT, SIMBAD, or VizieR could not be reached or answered with an error or a malformed response.
// - cancelled: the job was cancelled.
// - expired: the result is no longer kept.
export type AnnotationErrorCode = 'queueFull' | 'contextUnavailable' | 'annotationFailed' | 'timeout' | 'providerFailed' | 'cancelled' | 'expired'

// Objects of each group a completed job found in the field.
export type AnnotationCounts = Readonly<Record<AnnotationLayer, number>>

// Counts of a completed job.
export interface AnnotationSummary {
	// Objects of each group.
	readonly counts: AnnotationCounts
	// Whether the bounded catalog query left stars or deep-sky objects of the field out.
	readonly truncated: boolean
	// Time the job ran, in milliseconds.
	readonly elapsed: number
}

// An annotation job as published to clients; never carries the objects.
export interface AnnotationJob extends AnalysisJob {
	// What it annotates and from which context.
	readonly request: AnnotationRequest
	// Where its WCS came from.
	readonly wcs: AnnotationWcs
	// Observation context.
	readonly observation: AnnotationObservation
	// Why it did not complete, when it failed or was cancelled.
	readonly code?: AnnotationErrorCode
	// Detail of the failure meant for people.
	readonly error?: string
	// Counts, once completed.
	readonly summary?: AnnotationSummary
}

// Full result of a completed job.
export interface AnnotationResult extends AnnotationSummary {
	// Id of the job.
	readonly jobId: string
	// Id of the image document annotated.
	readonly imageId: string
	// What was annotated and from which context.
	readonly request: AnnotationRequest
	// Where the WCS came from.
	readonly wcs: AnnotationWcs
	// The WCS the objects were selected with, which the client projects them with.
	readonly solution: PlateSolution
	// Observation context.
	readonly observation: AnnotationObservation
	// Cone of the sky queried.
	readonly field: AnnotationField
	// Width of the image, in pixels.
	readonly width: number
	// Height of the image, in pixels.
	readonly height: number
	// Objects on the image: of a catalog job, the deep-sky objects and then the stars, each brightest first; of a
	// solar-system job, the solar-system objects, brightest first.
	readonly objects: readonly AnnotationObject[]
	// Constellation figures reaching the field and labels inside it, unclipped.
	readonly constellations: FieldConstellations
	// Time the job waited before running, in milliseconds.
	readonly queueTime: number
	// Conditions worth knowing about the result, meant for people.
	readonly warnings: readonly string[]
}

// Snapshot of GET /api/annotations: the jobs waiting or running, and the latest ended ones.
export interface AnnotationSnapshot {
	// Jobs, oldest first.
	readonly jobs: readonly AnnotationJob[]
}

// Notification published whenever a job changes.
export interface AnnotationEvent {
	readonly type: 'annotations:updated'
	// New state of the job.
	readonly job: AnnotationJob
}

// Receiver of annotation events.
export type AnnotationListener = (event: AnnotationEvent) => void

// Sky data an annotation reads: the embedded catalog (wired in sky/index.ts) and the solar-system bodies the server
// computes (sky/fieldbodies.ts over the SPICE Kernel Library, wired in index.ts).
export interface AnnotationSky {
	// Stars and deep-sky objects of the catalog in a cone.
	readonly objects: (query: FieldQuery) => FieldObjects
	// Constellation figures and labels of a cone around a J2000 center, all angles in radians.
	readonly constellations: (rightAscension: number, declination: number, radius: number) => FieldConstellations
	// Solar-system bodies on an image, computed without the network; rejects when `signal` aborts.
	readonly bodies: (query: FieldBodyQuery, signal: AbortSignal) => Promise<FieldBodies>
}

// Request whose context was resolved, ready to be scheduled.
export interface AnnotationPreparation {
	// What to annotate.
	readonly request: AnnotationRequest
	// Where the WCS came from.
	readonly wcs: AnnotationWcs
	// The WCS, a TAN or TAN-SIP solution with 1-based CRPIX.
	readonly solution: PlateSolution
	// Cone of the sky the image covers.
	readonly field: AnnotationField
	// Observation context.
	readonly observation: AnnotationObservation
	// Site of the image header a solar-system job sees its bodies from; absent when the header locates none.
	readonly location?: GeographicPosition
}

// Outcome of a submission: a new job, the job of an equivalent request still waiting or running (active), the
// completed job of an equivalent earlier one (cached), or why there is none.
export type AnnotationSubmitOutcome =
	| { readonly status: 'accepted'; readonly job: AnnotationJob }
	| { readonly status: 'active'; readonly job: AnnotationJob }
	| { readonly status: 'cached'; readonly job: AnnotationJob }
	| { readonly status: 'missing' }
	| { readonly status: 'contextUnavailable'; readonly error: string }
	| { readonly status: 'queueFull' }

// Error of a job that did not complete, with its reason.
export class AnnotationError extends Error {
	// Creates the error of a reason.
	constructor(
		readonly code: AnnotationErrorCode,
		message: string,
	) {
		super(message)
	}
}

// Cone search of the known solar-system objects (the toolkit's coneSearch); tests pass a stub.
export type SolarSystemSearch = typeof coneSearch

// Cone search of SIMBAD (the toolkit's simbadConeSearch); tests pass a stub.
export type SimbadSearch = typeof simbadConeSearch

// Options of a cone search of Gaia DR3.
export interface GaiaSearchOptions {
	// Faintest G magnitude kept.
	readonly magnitudeLimit: number
	// Most stars returned, the brightest ones.
	readonly limit: number
	// Aborts the search, which then rejects.
	readonly signal: AbortSignal
}

// Cone search of Gaia DR3 around a J2000 center within a radius, all in radians, brightest first; rejects when the
// service fails or the signal aborts. The toolkit's VizierGaiaCatalog by default; tests pass a stub.
export type GaiaSearch = (rightAscension: number, declination: number, radius: number, options: GaiaSearchOptions) => Promise<readonly VizierGaiaCatalogEntry[]>

// Options of the service.
export interface AnnotationServiceOptions {
	// Cone search of the solar-system objects; SkyBoT by default.
	readonly skybot?: SolarSystemSearch
	// Time a solar-system search may take, in milliseconds, before it fails as timeout.
	readonly skybotTimeout?: number
	// Cone search of SIMBAD; the toolkit's by default.
	readonly simbad?: SimbadSearch
	// Cone search of Gaia DR3; through VizieR by default.
	readonly gaia?: GaiaSearch
	// Time an online catalog may take, in milliseconds, before the job fails as timeout.
	readonly catalogTimeout?: number
	// Request of the online services the default searches go through, at the hosts of the registry of the server; their
	// built-in hosts by default.
	readonly online?: OnlineRequest
}

// Provider of a job: the local catalog, SIMBAD, Gaia DR3, the SkyBoT cone search, or the ephemeris of the server.
type AnnotationProvider = AnnotationCatalog | AnnotationBodySource

export { MAX_QUEUED } from './analysis'

// Annotations computed at once by each provider: the local catalog query is synchronous and takes a few milliseconds,
// an online catalog or a SkyBoT search takes seconds, and an ephemeris search over kernels of thousands of asteroids may
// take a second; none holds another back.
const LIMITS: Readonly<Record<AnnotationProvider, number>> = { local: 1, simbad: 1, gaia: 1, skybot: 1, ephemeris: 1 }

// Time a SkyBoT search may take by default, in milliseconds: a small field answers in about 1 to 12 s.
const DEFAULT_SKYBOT_TIMEOUT = 20000

// Time an online catalog may take by default, in milliseconds: a TAP query of a field answers in a few seconds, and a
// wide field down to a faint limit in tens of seconds.
const DEFAULT_CATALOG_TIMEOUT = 60000

// Name of each online catalog in the messages of its jobs.
const CATALOG_SERVICES: Readonly<Record<Exclude<AnnotationCatalog, 'local'>, string>> = { simbad: 'SIMBAD', gaia: 'VizieR' }

// Returns the default cone search of SIMBAD, asked through online at the hosts of the service in turn; the timeout of
// the options is the budget the hosts share, so a host that hangs leaves its mirror time to answer.
function simbadSearch(online: OnlineRequest): SimbadSearch {
	return (rightAscension, declination, radius, options) => online('simbad', (baseUrl, signal) => simbadConeSearch(rightAscension, declination, radius, { ...options, baseUrl, signal }), { signal: options?.signal ?? undefined, budget: options?.timeout })
}

// Returns the default cone search of Gaia DR3, through the toolkit's VizieR catalog asked through online at the hosts
// of the service; the job's own signal bounds it, so the catalog sets no timeout of its own.
function vizierGaiaSearch(online: OnlineRequest): GaiaSearch {
	return (rightAscension, declination, radius, { magnitudeLimit, limit, signal }) => online('vizier', (baseUrl) => new VizierGaiaCatalog({ baseUrl, signal, timeout: 0 }).queryRegion({ kind: 'cone', centerRA: rightAscension, centerDEC: declination, radius, magnitudeMax: magnitudeLimit, limit }), { signal })
}

// Returns the default cone search of the solar-system objects, SkyBoT's, asked through online at the hosts of the
// service.
function skybotSearch(online: OnlineRequest): SolarSystemSearch {
	return (time, rightAscension, declination, radius, options, signal) => online('skybot', (baseUrl) => coneSearch(time, rightAscension, declination, radius, { ...options, baseUrl }, signal), { signal })
}

// Most solar-system objects a solar-system job keeps, the brightest ones.
const MAX_SOLAR_SYSTEM_BODIES = 1000

// Groups a solar-system job lists when its request names none.
const ALL_BODIES: AnnotationBodies = { solarSystem: true, satellite: true, minorBody: true }

// SkyBoT classes of the Sun and the planets, whose objects are the major bodies of the sky API.
const MAJOR_BODY_CLASSES = new Set(['Star', 'Planet'])

// SkyBoT class of the natural satellites, the Moon included.
const SATELLITE_CLASS = 'Satellite'

// Julian day of the Unix epoch (1970-01-01 0h UTC).
const UNIX_EPOCH_JD = 2440587.5

// Milliseconds per day.
const DAY_MS = 86400000

// Most stars a job keeps, the brightest ones.
const MAX_STARS = 2000

// Most deep-sky objects a job keeps, the brightest ones.
const MAX_DEEP_SKY = 2000

// Samples along each side of the image whose unprojection bounds its cone; enough for strongly distorted and polar
// fields, where the corners alone may miss the farthest point.
const BORDER_SAMPLES = 8

// Margin added to the radius of the cone, in radians (1 arcminute): more than a star moves by its proper motion in a
// century, so no star whose epoch position is on the image is missed by the J2000 cone.
const FIELD_MARGIN = Math.PI / 10800

// Milliseconds per second.
const SECOND_MS = 1000

// Returns the key of an equivalent annotation: the same image, kind, and WCS, and the same catalog and magnitude limit
// for a catalog job or the same source and groups for a solar-system job, which ignores the limit. The WCS of the
// header and the observation context never change for an image, so they are implied by its id; a catalog job of an
// image without a date is answered from an earlier one, whose instant differs by far less than the proper motion of a
// star shows, and so is an ephemeris search of such an image, whose result states the instant it was computed for.
export function annotationCacheKey(imageId: string, { kind, plateSolveJobId, magnitudeLimit, catalog = 'local', bodies = ALL_BODIES, source = 'skybot' }: AnnotationRequest): string {
	const selection = kind === 'solarSystemBodies' ? [source, bodies.solarSystem, bodies.satellite, bodies.minorBody] : [catalog, magnitudeLimit]
	return JSON.stringify([imageId, kind, plateSolveJobId ?? null, selection])
}

// Returns why SkyBoT cannot search a field at an observation for some groups, or undefined when it can: the instant is
// unknown or outside the epochs it serves, the cone is wider than it searches, or no group is asked for.
export function solarSystemSearchUnavailable(field: AnnotationField, observation: AnnotationObservation | undefined, bodies: AnnotationBodies = ALL_BODIES): string | undefined {
	if (!observation) return 'The image header has no observation date, so its solar-system bodies cannot be found'
	const julianDay = observation.time / DAY_MS + UNIX_EPOCH_JD
	if (!(julianDay >= SKYBOT_MIN_EPOCH && julianDay <= SKYBOT_MAX_EPOCH)) return 'SkyBoT serves epochs from 1889 to 2060 only'
	if (field.radius + FIELD_MARGIN > SKYBOT_MAX_RADIUS) return 'The image is wider than the 10° radius SkyBoT searches'
	return hasGroup(bodies) ? undefined : NO_GROUP
}

// Why a solar-system search without a group cannot run.
const NO_GROUP = 'Choose at least one group of bodies to find'

// Whether a solar-system request asks for at least one group; every group when it names none.
function hasGroup(bodies: AnnotationBodies = ALL_BODIES) {
	return bodies.solarSystem || bodies.satellite || bodies.minorBody
}

// An object SkyBoT listed, sorted into its group.
interface SkybotEntry {
	// The object as SkyBoT listed it.
	readonly body: SkybotObject
	// Its group.
	readonly layer: AnnotationBodyLayer
	// Its body in the sky API, for the Sun, the Moon, or a planet.
	readonly major?: SolarSystemBody
}

// Sorts an object SkyBoT listed into its group: the class Star or Planet, or the satellite named Moon, is a major body
// of the sky API; another satellite is a satellite; anything else (an asteroid, a dwarf planet, or a comet) is a minor
// body.
function skybotEntry(body: SkybotObject): SkybotEntry {
	if (MAJOR_BODY_CLASSES.has(body.class) || (body.class === SATELLITE_CLASS && body.name === 'Moon')) {
		return { body, layer: 'solarSystem', major: SOLAR_SYSTEM_BODIES.find((e) => e.name === body.name) }
	}

	return { body, layer: body.class === SATELLITE_CLASS ? 'satellite' : 'minorBody' }
}

// Converts an object SkyBoT listed from the Earth's center, sorted into its group, to an annotated object, with its
// positions at the start and end of the exposure from its sky motion when both are known. With a site, every position
// is moved by the parallax of the site at its own instant (geocentricCorrected), which needs the geocentric distance
// SkyBoT gives; without either the positions stay geocentric. The Sun, the Moon, and the planets take the identity of
// their body in the sky API, a satellite its number, and a minor body its number or designation; a satellite whose
// number is the NAIF code of a natural satellite of that name takes it as its identity in the sky API too.
function skybotAnnotation({ body, layer, major }: SkybotEntry, observation: AnnotationObservation, location?: GeographicPosition): AnnotationObject {
	const numbered = layer === 'minorBody' && body.number !== undefined
	const name = numbered ? `(${body.number}) ${body.name}` : body.name
	const id = major ? `body:${major.code}` : layer === 'satellite' ? `satellite:${body.number ?? body.name}` : `skybot:${body.number ?? body.name}`
	const distance = location && body.distance
	// Position seen from the site at an instant (Unix milliseconds, UTC), or the geocentric one without a site.
	const seen = (rightAscension: number, declination: number, time: number): readonly [number, number] => (distance ? geocentricToTopocentric(rightAscension, declination, distance, timeUnix(time / SECOND_MS, true), location) : [rightAscension, declination])
	const [rightAscension, declination] = seen(body.rightAscension, body.declination, observation.time)
	let motion: AnnotationMotion | undefined

	if (observation.start !== undefined && observation.end !== undefined && body.motionRightAscension !== undefined && body.motionDeclination !== undefined) {
		// Offsets in radians over a time in milliseconds; the right ascension rate is along the parallel, so it is
		// divided by the cosine of the declination.
		const at = (time: number) => {
			const days = (time - observation.time) / DAY_MS
			return seen(body.rightAscension + (body.motionRightAscension! * days) / Math.cos(body.declination), body.declination + body.motionDeclination! * days, time)
		}

		motion = { start: at(observation.start), end: at(observation.end) }
	}

	return {
		id,
		...(major && { ref: { kind: 'body', code: major.code } }),
		...(layer === 'satellite' && body.number !== undefined && naturalSatellite(body.number)?.name === body.name && { ref: { kind: 'naturalSatellite', naif: body.number } }),
		layer,
		name,
		designations: numbered ? [body.name] : [],
		typeName: major?.typeName ?? (layer === 'satellite' ? 'Natural Satellite' : body.class),
		rightAscension,
		declination,
		center: distance ? 'geocentricCorrected' : 'geocentric',
		...(body.magnitude !== undefined && { magnitude: body.magnitude }),
		...(body.positionError !== undefined && { positionError: body.positionError }),
		...(motion && { motion }),
	}
}

// Angular distance in radians between two equatorial positions in radians.
function separation(a: readonly [number, number], b: readonly [number, number]) {
	return vecAngle(eraS2c(a[0], a[1]), eraS2c(b[0], b[1]))
}

// Returns the cone of the sky that encloses an image of `width` × `height` pixels through a WCS, from its center and
// BORDER_SAMPLES points along each side (FITS 1-based pixels, the image spanning 0.5 to size + 0.5); undefined when the
// WCS cannot unproject them.
export function annotationField(solution: FitsHeader, width: number, height: number): AnnotationField | undefined {
	const cx = (width + 1) / 2
	const cy = (height + 1) / 2
	const center = tanUnproject(solution, cx, cy)
	const next = tanUnproject(solution, cx + 1, cy)
	if (!center || !next) return undefined

	let radius = 0

	for (let i = 0; i <= BORDER_SAMPLES; i++) {
		const x = 0.5 + (width * i) / BORDER_SAMPLES
		const y = 0.5 + (height * i) / BORDER_SAMPLES

		for (const [px, py] of [
			[x, 0.5],
			[x, height + 0.5],
			[0.5, y],
			[width + 0.5, y],
		] as const) {
			const sky = tanUnproject(solution, px, py)
			if (!sky) return undefined
			radius = Math.max(radius, separation(center, sky))
		}
	}

	return { rightAscension: center[0], declination: center[1], radius, scale: separation(center, next) }
}

// Returns whether an equatorial position in radians projects onto an image of `width` × `height` pixels through a WCS,
// the image widened by `margin` pixels on every side.
function onImage(solution: FitsHeader, width: number, height: number, rightAscension: number, declination: number, margin: number = 0) {
	const point = tanProject(solution, rightAscension, declination)
	return !!point && point[0] >= 0.5 - margin && point[0] <= width + 0.5 + margin && point[1] >= 0.5 - margin && point[1] <= height + 0.5 + margin
}

// Reads a FITS date-time keyword of a header as Unix milliseconds (UTC, as FITS times are) and whether it is resolved
// to more than a second only; undefined when absent or not a FITS date-time.
function dateKeyword(header: FitsHeader, key: 'DATE-OBS' | 'DATE-END') {
	if (!hasKeyword(header, key)) return undefined
	const fields = parseFitsDateTimeFields(textKeyword(header, key))
	if (!fields) return undefined
	const time = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute) + Math.round(fields.second * SECOND_MS)
	return { time, approximate: fields.resolution > 1 }
}

// Kind of site of each keyword set of the toolkit's FITS reader.
const SITE_SOURCES: Readonly<Record<FitsLocationSource, AnnotationSiteSource>> = { geocentric: 'obsgeoXyz', geodetic: 'obsgeoBlh', site: 'siteKeywords' }

// Returns the site of an image header, from OBSGEO-X/Y/Z, OBSGEO-B/L/H, or SITELAT/SITELONG/SITEELEV as the toolkit
// reads them (readFitsTime): its position for the parallax and its description in degrees and meters; undefined when
// the header locates no site, or places it at exactly 0° N, 0° E, and 0 m, the placeholder a camera writes without a
// site (simulators among them), never a real observatory.
export function headerSite(header: FitsHeader): { readonly location: GeographicPosition; readonly site: AnnotationSite } | undefined {
	const { location, locationSource } = readFitsTime(header)
	if (!location || !locationSource) return undefined
	if (location.latitude === 0 && location.longitude === 0 && location.elevation === 0) return undefined
	return { location, site: { latitude: toDeg(location.latitude), longitude: toDeg(location.longitude), elevation: toMeter(location.elevation), source: SITE_SOURCES[locationSource] } }
}

// Resolves the observation context of an image with a header and an exposure duration in seconds: the DATE-OBS of the
// header, else its DATE-END when the exposure is known, else `now` (Unix milliseconds, UTC) when given; the instant is
// the middle of the exposure when its duration is known and the header dates it. The solar-system objects are seen
// from the site of the header (geocentricCorrected), or else from the Earth's center (geocentric). Undefined when
// nothing gives the instant.
export function observationContext(header: FitsHeader, exposure: number | undefined, now?: number): AnnotationObservation | undefined {
	const duration = exposure !== undefined && exposure > 0 ? exposure * SECOND_MS : undefined
	const site = headerSite(header)?.site
	const seen = { center: site ? 'geocentricCorrected' : 'geocentric', ...(site && { site }) } as const
	const dateObs = dateKeyword(header, 'DATE-OBS')
	const dateEnd = duration === undefined ? undefined : dateKeyword(header, 'DATE-END')
	let start: number
	let origin: AnnotationTimeOrigin
	let approximate = false

	if (dateObs) {
		start = dateObs.time
		approximate = dateObs.approximate
		origin = 'dateObs'
	} else if (dateEnd && duration !== undefined) {
		start = dateEnd.time - duration
		approximate = dateEnd.approximate
		origin = 'dateEnd'
	} else if (now !== undefined) {
		return { time: now, origin: 'now', approximate: false, ...seen }
	} else {
		return undefined
	}

	if (duration === undefined) return { time: start, origin, approximate, ...seen }
	return { time: start + duration / 2, origin, approximate, exposure: exposure!, start, end: start + duration, ...seen }
}

// Converts a catalog object of the field to an annotated object.
function catalogAnnotation(object: FieldObject): AnnotationObject {
	return {
		id: `catalog:${object.id}`,
		ref: { kind: 'catalog', id: object.id },
		layer: object.category,
		name: object.name,
		designations: object.designations,
		typeName: object.typeName,
		rightAscension: object.rightAscension,
		declination: object.declination,
		...(object.magnitude !== undefined && { magnitude: object.magnitude }),
		...(object.majorAxis !== undefined && { majorAxis: object.majorAxis }),
		...(object.minorAxis !== undefined && { minorAxis: object.minorAxis }),
		...(object.orientation !== undefined && { orientation: object.orientation }),
	}
}

// Converts a SIMBAD object to an annotated object at a position in radians (moved by its proper motion): a star when
// its SIMBAD type is classified as one, else a deep-sky object, which opens in the Sky workspace by its position.
function simbadAnnotation(object: SimbadObject, rightAscension: number, declination: number): AnnotationObject {
	const type = object.type ? findSimbadObjectTypeInfoByCode(object.type) : undefined

	return {
		id: `simbad:${object.id}`,
		ref: { kind: 'coordinates', rightAscension, declination },
		layer: type?.classification === 'STAR' ? 'star' : 'deepSky',
		name: object.name,
		designations: [],
		typeName: type?.description ?? object.type ?? 'Object',
		rightAscension,
		declination,
		...(object.magnitude !== undefined && { magnitude: object.magnitude }),
		...(object.majorAxis !== undefined && { majorAxis: object.majorAxis }),
		...(object.minorAxis !== undefined && { minorAxis: object.minorAxis }),
		...(object.orientation !== undefined && { orientation: object.orientation }),
	}
}

// Converts a Gaia DR3 source to an annotated star at a position in radians (moved by its proper motion), named by its
// source id and opening in the Sky workspace by its position; its magnitude is the G magnitude.
function gaiaAnnotation(star: VizierGaiaCatalogEntry, rightAscension: number, declination: number): AnnotationObject {
	return { id: `gaia:${star.id}`, ref: { kind: 'coordinates', rightAscension, declination }, layer: 'star', name: `Gaia DR3 ${star.id}`, designations: [], typeName: 'Star', magnitude: star.magnitude, rightAscension, declination }
}

// A job of the service while it waits or runs, with its scheduling state.
type JobEntry = AnalysisEntry<AnnotationJob, AnnotationPreparation>

// Annotation jobs of the server, their scheduling (see analysis.ts), and their results.
export class AnnotationService implements Disposable {
	// Queue, limits, reservations, and kept results.
	readonly #scheduler: AnalysisScheduler<AnnotationJob, AnnotationResult, AnnotationPreparation, AnnotationProvider>
	// Cone search of the solar-system objects.
	readonly #skybot: SolarSystemSearch
	// Time a solar-system search may take, in milliseconds.
	readonly #skybotTimeout: number
	// Cone search of SIMBAD.
	readonly #simbad: SimbadSearch
	// Cone search of Gaia DR3.
	readonly #gaia: GaiaSearch
	// Time an online catalog may take, in milliseconds.
	readonly #catalogTimeout: number

	// Creates the service over the image store, the plate solving results it reads the WCS from, the sky data it
	// annotates with, the online catalogs, and the solar-system search, publishing every job change to listener. The
	// results of an image are dropped when the store releases it.
	constructor(
		readonly images: ImageStore,
		readonly plateSolving: Pick<PlateSolvingService, 'result' | 'solutions'>,
		readonly sky: AnnotationSky,
		readonly listener: AnnotationListener,
		{ online = builtInRequest, skybot = skybotSearch(online), skybotTimeout = DEFAULT_SKYBOT_TIMEOUT, simbad = simbadSearch(online), gaia = vizierGaiaSearch(online), catalogTimeout = DEFAULT_CATALOG_TIMEOUT }: AnnotationServiceOptions = {},
	) {
		this.#skybot = skybot
		this.#skybotTimeout = skybotTimeout
		this.#simbad = simbad
		this.#gaia = gaia
		this.#catalogTimeout = catalogTimeout
		this.#scheduler = new AnalysisScheduler<AnnotationJob, AnnotationResult, AnnotationPreparation, AnnotationProvider>(images, {
			limits: LIMITS,
			provider: ({ request }) => (request.kind === 'solarSystemBodies' ? (request.source ?? 'skybot') : (request.catalog ?? 'local')),
			execute: (entry) => this.#execute(entry),
			failed: (entry, error) => {
				if (entry.controller.signal.aborted) return { state: 'cancelled', code: 'cancelled', error: 'The annotation was cancelled' }
				if (error instanceof AnnotationError) return { state: 'failed', code: error.code, error: error.message }
				return { state: 'failed', code: 'annotationFailed', error: Error.isError(error) ? error.message : String(error) }
			},
			cancelled: () => ({ code: 'cancelled', error: 'The annotation was cancelled' }),
			publish: (job) => this.listener({ type: 'annotations:updated', job }),
		})
	}

	// Submits an annotation of an open image. An equivalent job still waiting or running, or completed with its result
	// kept, is answered instead of running again. The WCS and the observation context are resolved here, once.
	submit(imageId: string, request: AnnotationRequest): AnnotationSubmitOutcome {
		if (this.images.name(imageId) === undefined) return { status: 'missing' }

		const preparation = this.#prepare(imageId, request)
		if (typeof preparation === 'string') return { status: 'contextUnavailable', error: preparation }

		const key = annotationCacheKey(imageId, request)
		const active = this.#scheduler.active(key)
		if (active) return { status: 'active', job: active }
		const cached = this.#scheduler.cached(imageId, key)
		if (cached) return { status: 'cached', job: cached.job }
		if (this.#scheduler.full()) return { status: 'queueFull' }

		const job = this.#scheduler.enqueue(imageId, preparation, key, { request, wcs: preparation.wcs, observation: preparation.observation })
		return job ? { status: 'accepted', job } : { status: 'missing' }
	}

	// Cancels a job: a waiting one ends at once, a running one is interrupted. Returns false when the job is not waiting
	// or running.
	cancel(jobId: string): boolean {
		return this.#scheduler.cancel(jobId)
	}

	// Returns a job waiting, running, recently ended, or completed with its result kept.
	job(jobId: string): AnnotationJob | undefined {
		return this.#scheduler.job(jobId)
	}

	// Resolves to the result of a job waiting or running once it ended, undefined when it did not complete; returns
	// undefined at once for a job neither waiting nor running.
	settled(jobId: string): Promise<AnnotationResult | undefined> | undefined {
		return this.#scheduler.settled(jobId)
	}

	// Returns the result of a completed job while it is kept.
	result(jobId: string): AnnotationResult | undefined {
		return this.#scheduler.result(jobId)
	}

	// Returns the completed jobs of an image whose results are kept, oldest first.
	results(imageId: string): AnnotationJob[] {
		return this.#scheduler.results(imageId)
	}

	// Returns the observation context of an open or retained image as its header gives it, the instant and site its
	// annotations use; undefined when the image is unknown.
	context(imageId: string): AnnotationImageContext | undefined {
		const metadata = this.images.metadata(imageId)
		if (!metadata) return undefined
		const observation = observationContext(metadata.header, metadata.acquisition.exposure)
		const site = headerSite(metadata.header)?.site
		return { ...(observation && { observation }), ...(site && { site }) }
	}

	// Returns the jobs waiting or running and the latest ended ones, oldest first.
	snapshot(): AnnotationSnapshot {
		return { jobs: this.#scheduler.snapshot() }
	}

	// Resolves the WCS, the field, and the observation context of a request of an open image, or returns why the WCS
	// cannot be used.
	#prepare(imageId: string, request: AnnotationRequest): AnnotationPreparation | string {
		const metadata = this.images.metadata(imageId)
		if (!metadata) return 'The image is not open'

		let solution: PlateSolution | undefined
		let wcs: AnnotationWcs

		if (request.plateSolveJobId !== undefined) {
			const solved = this.plateSolving.result(request.plateSolveJobId)
			if (!solved || solved.imageId !== imageId) return 'The plate solution is not available for this image'
			if (!solved.solution) return 'The plate solving job found no solution'
			solution = solved.solution
			wcs = { source: 'plateSolve', plateSolveJobId: request.plateSolveJobId }
		} else {
			solution = this.plateSolving.solutions(imageId)?.header
			if (!solution) return 'The image header has no usable WCS; solve the image first'
			wcs = { source: 'header' }
		}

		const field = annotationField(solution, metadata.width, metadata.height)
		if (!field) return 'The WCS cannot map the image to the sky'

		// A catalog job or an ephemeris search of an image without a date uses the current time; a SkyBoT search needs the
		// date. An ephemeris search sees its bodies from the site itself (topocentric).
		const solarSystem = request.kind === 'solarSystemBodies'
		const skybot = solarSystem && (request.source ?? 'skybot') === 'skybot'
		const context = observationContext(metadata.header, metadata.acquisition.exposure, skybot ? undefined : Date.now())
		const unavailable = skybot ? solarSystemSearchUnavailable(field, context, request.bodies) : solarSystem && !hasGroup(request.bodies) ? NO_GROUP : undefined
		if (unavailable) return unavailable
		const observation = solarSystem && !skybot && context!.center === 'geocentricCorrected' ? { ...context!, center: 'topocentric' as const } : context!
		const location = headerSite(metadata.header)?.location
		return { request, wcs, solution, field, observation, ...(location && { location }) }
	}

	// Computes the objects of a job and builds its result.
	#execute(entry: JobEntry): Promise<AnnotationCompletion> {
		const { request } = entry.preparation
		if (request.kind === 'catalog') return (request.catalog ?? 'local') === 'local' ? this.#local(entry) : this.#online(entry)
		return request.source === 'ephemeris' ? this.#ephemerisBodies(entry) : this.#solarSystemBodies(entry)
	}

	// Searches the solar-system objects of the groups of a job with SkyBoT, within the time budget, and keeps those on
	// the image, brightest first. When a search that includes the planets fails, the asteroids and comets are asked for
	// alone, with a warning. Rejects with AnnotationError on a timeout or a failure of the service.
	async #solarSystemBodies(entry: JobEntry): Promise<AnnotationCompletion> {
		const { request, solution, field, observation, location } = entry.preparation
		const { bodies = ALL_BODIES } = request
		const { width, height } = entry.size
		const timeout = AbortSignal.timeout(this.#skybotTimeout)
		// SkyBoT lists the Sun, the planets, and every satellite together; the groups asked for are kept afterwards.
		const objects = { asteroids: bodies.minorBody, comets: bodies.minorBody, planets: bodies.solarSystem || bodies.satellite }
		const signal = AbortSignal.any([entry.controller.signal, timeout])
		const search = (classes: typeof objects) => this.#skybot(observation.time, field.rightAscension, field.declination, field.radius + FIELD_MARGIN, { observer: GEOCENTER, objects: classes }, signal)
		// Reason of a search that failed, under the same time budget for every attempt.
		const failure = (error: unknown) => {
			if (entry.controller.signal.aborted) return new AnnotationError('cancelled', 'The annotation was cancelled')
			if (timeout.aborted) return new AnnotationError('timeout', `SkyBoT did not answer within ${this.#skybotTimeout / 1000} s`)
			return new AnnotationError('providerFailed', `SkyBoT could not be used: ${Error.isError(error) ? error.message : String(error)}`)
		}
		let found: readonly SkybotObject[]
		let planetsFailed = false

		try {
			found = await search(objects)
		} catch (error) {
			const failed = failure(error)
			if (failed.code !== 'providerFailed' || !objects.planets || !objects.asteroids) throw failed

			// An ephemeris SkyBoT cannot compute for a planet or a satellite of the field fails its whole answer, while the
			// asteroids and comets of the same field are still served.
			try {
				found = await search({ ...objects, planets: false })
				planetsFailed = true
			} catch (retryError) {
				throw failure(retryError)
			}
		}

		const onField = found
			.filter((e) => onImage(solution, width, height, e.rightAscension, e.declination))
			.map(skybotEntry)
			.filter((e) => bodies[e.layer])
			.sort((a, b) => (a.body.magnitude ?? Infinity) - (b.body.magnitude ?? Infinity))
		const truncated = onField.length > MAX_SOLAR_SYSTEM_BODIES
		const annotated = onField.slice(0, MAX_SOLAR_SYSTEM_BODIES).map((e) => skybotAnnotation(e, observation, location))
		const warnings = ['Positions are predictions of SkyBoT, not detections in the image.']

		if (planetsFailed) warnings.push('SkyBoT failed for the planets and their satellites of this field, so only the asteroids and comets are listed.')
		if (!location) warnings.push('The image header gives no site, so the bodies are seen from the center of the Earth; the Moon may be up to a degree and a near-Earth object far from its predicted position.')
		else if (annotated.some((e) => e.center === 'geocentric')) warnings.push('SkyBoT gave no distance for some bodies, so their positions are not corrected for the site.')
		if (observation.approximate) warnings.push('The header gives the observation time to more than a second only.')
		if (truncated) warnings.push(`The field has more than ${MAX_SOLAR_SYSTEM_BODIES} solar-system objects: only the brightest ones are shown.`)

		const counts: AnnotationCounts = { star: 0, deepSky: 0, solarSystem: 0, satellite: 0, minorBody: 0, ...countLayers(annotated) }
		const summary: AnnotationSummary = { counts, truncated, elapsed: performance.now() - entry.started! }
		const queueTime = entry.job.startedAt! - entry.job.queuedAt
		const result: AnnotationResult = { ...summary, jobId: entry.job.jobId, imageId: entry.job.imageId, request, wcs: entry.preparation.wcs, solution, observation, field, width, height, objects: annotated, constellations: { lines: [], labels: [] }, queueTime, warnings }
		return { patch: { summary }, result }
	}

	// Places the solar-system bodies of the groups of a job with the ephemeris of the server, without the network, and
	// keeps those on the image, brightest first.
	async #ephemerisBodies(entry: JobEntry): Promise<AnnotationCompletion> {
		const { request, solution, field, observation, location } = entry.preparation
		const { bodies = ALL_BODIES } = request
		const { width, height } = entry.size
		const query: FieldBodyQuery = {
			layers: bodies,
			time: observation.time,
			...(observation.start !== undefined && observation.end !== undefined && { start: observation.start, end: observation.end }),
			...(location && { location }),
			onImage: (rightAscension, declination) => onImage(solution, width, height, rightAscension, declination),
		}
		const found = await this.sky.bodies(query, entry.controller.signal)
		const sorted = found.bodies.toSorted((a, b) => (a.place.magnitude ?? Infinity) - (b.place.magnitude ?? Infinity))
		const truncated = sorted.length > MAX_SOLAR_SYSTEM_BODIES
		const annotated = sorted.slice(0, MAX_SOLAR_SYSTEM_BODIES).map((e) => ephemerisAnnotation(e, observation.center))
		const warnings = ['Positions are computed by the server from its SPK kernels and analytical theories, not detected in the image.']

		if (observation.origin === 'now') warnings.push('The image header has no observation date, so the bodies are placed at the current time.')
		else if (observation.approximate) warnings.push('The header gives the observation time to more than a second only.')
		if (!location) warnings.push('The image header gives no site, so the bodies are seen from the center of the Earth; the Moon may be up to a degree from its place in the image.')
		if (bodies.minorBody) warnings.push('Only the asteroids and comets of the installed SPK kernels are listed.')
		if (found.loading) warnings.push('The SPK kernels were still being opened, so only the analytical theories placed the bodies.')
		if (found.missed > 0) warnings.push(found.missed === 1 ? 'One body of the kernels is not covered at the observation date and is left out.' : `${found.missed} bodies of the kernels are not covered at the observation date and are left out.`)
		if (truncated) warnings.push(`The field has more than ${MAX_SOLAR_SYSTEM_BODIES} solar-system objects: only the brightest ones are shown.`)

		const counts: AnnotationCounts = { star: 0, deepSky: 0, solarSystem: 0, satellite: 0, minorBody: 0, ...countLayers(annotated) }
		const summary: AnnotationSummary = { counts, truncated, elapsed: performance.now() - entry.started! }
		const queueTime = entry.job.startedAt! - entry.job.queuedAt
		const result: AnnotationResult = { ...summary, jobId: entry.job.jobId, imageId: entry.job.imageId, request, wcs: entry.preparation.wcs, solution, observation, field, width, height, objects: annotated, constellations: { lines: [], labels: [] }, queueTime, warnings }
		return { patch: { summary }, result }
	}

	// Annotates a job with an online catalog, SIMBAD or Gaia DR3, within the time budget: asks the service for the
	// brightest objects of the cone to the magnitude limit, moves those with a proper motion to the observation instant,
	// and keeps those on the image (a deep-sky object when any part of its major axis reaches it), the deep-sky objects
	// and then the stars, brightest first, each group bounded as the local catalog's is. Rejects with AnnotationError on a
	// timeout or a failure of the service.
	async #online(entry: JobEntry): Promise<AnnotationCompletion> {
		const { request, solution, field, observation } = entry.preparation
		const catalog = request.catalog === 'gaia' ? 'gaia' : 'simbad'
		const service = CATALOG_SERVICES[catalog]
		const { width, height } = entry.size
		const timeout = AbortSignal.timeout(this.#catalogTimeout)
		const signal = AbortSignal.any([entry.controller.signal, timeout])
		const radius = field.radius + FIELD_MARGIN
		const years = julianYearsFromJ2000(observation.time)
		const limit = catalog === 'simbad' ? MAX_STARS + MAX_DEEP_SKY : MAX_STARS
		const deepSky: AnnotationObject[] = []
		const stars: AnnotationObject[] = []
		let truncated = false

		// Keeps an object on the image in its group while the group has room.
		const keep = (object: AnnotationObject) => {
			if (!onImage(solution, width, height, object.rightAscension, object.declination, (object.majorAxis ?? 0) / 2 / field.scale)) return
			const group = object.layer === 'star' ? stars : deepSky
			if (group.length >= (object.layer === 'star' ? MAX_STARS : MAX_DEEP_SKY)) truncated = true
			else group.push(object)
		}

		try {
			const found =
				catalog === 'simbad'
					? await this.#simbad(field.rightAscension, field.declination, radius, { magnitudeLimit: request.magnitudeLimit, limit, signal, timeout: this.#catalogTimeout })
					: await this.#gaia(field.rightAscension, field.declination, radius, { magnitudeLimit: request.magnitudeLimit, limit, signal })
			if (found.length >= limit) truncated = true

			for (const object of found) {
				const [rightAscension, declination] = movedByProperMotion(object.rightAscension, object.declination, object.pmRA ?? 0, object.pmDEC ?? 0, years)
				keep('name' in object ? simbadAnnotation(object, rightAscension, declination) : gaiaAnnotation(object, rightAscension, declination))
			}
		} catch (error) {
			if (entry.controller.signal.aborted) throw new AnnotationError('cancelled', 'The annotation was cancelled')
			if (timeout.aborted) throw new AnnotationError('timeout', `${service} did not answer within ${this.#catalogTimeout / 1000} s`)
			throw new AnnotationError('providerFailed', `${service} could not be used: ${Error.isError(error) ? error.message : String(error)}`)
		}

		const warnings = [
			catalog === 'simbad'
				? 'Objects come from SIMBAD over the internet: those with a V, G, or B magnitude to the limit, and the galaxies without one that SIMBAD gives a size.'
				: 'Stars come from Gaia DR3 through VizieR over the internet, to the limit in G magnitude; Gaia lists no deep-sky objects and names its sources by their id.',
		]

		if (observation.origin === 'now') warnings.push('The image header has no observation date, so the stars are moved by their proper motion to the current time.')
		else if (observation.approximate) warnings.push('The header gives the observation time to more than a second only.')
		if (truncated) warnings.push('The field has more catalog objects than are kept: only the brightest ones are shown.')

		const constellations = this.sky.constellations(field.rightAscension, field.declination, radius)
		const counts: AnnotationCounts = { star: stars.length, deepSky: deepSky.length, solarSystem: 0, satellite: 0, minorBody: 0 }
		const summary: AnnotationSummary = { counts, truncated, elapsed: performance.now() - entry.started! }
		const queueTime = entry.job.startedAt! - entry.job.queuedAt
		const result: AnnotationResult = { ...summary, jobId: entry.job.jobId, imageId: entry.job.imageId, request, wcs: entry.preparation.wcs, solution, observation, field, width, height, objects: [...deepSky, ...stars], constellations, queueTime, warnings }
		return { patch: { summary }, result }
	}

	// Annotates a job with the local catalog.
	#local(entry: JobEntry): Promise<AnnotationCompletion> {
		const { request, solution, field, observation } = entry.preparation
		const { width, height } = entry.size
		const warnings: string[] = []

		const catalog = this.sky.objects({ rightAscension: field.rightAscension, declination: field.declination, radius: field.radius + FIELD_MARGIN, time: observation.time, magnitudeLimit: request.magnitudeLimit, maxStars: MAX_STARS, maxDeepSky: MAX_DEEP_SKY })
		// A deep-sky object is kept when its major axis may reach the image, so its half extent widens the image.
		const deepSky = catalog.deepSky.filter((e) => onImage(solution, width, height, e.rightAscension, e.declination, (e.majorAxis ?? 0) / 2 / field.scale)).map(catalogAnnotation)
		const stars = catalog.stars.filter((e) => onImage(solution, width, height, e.rightAscension, e.declination)).map(catalogAnnotation)

		if (observation.origin === 'now') warnings.push('The image header has no observation date, so the stars are moved by their proper motion to the current time.')
		else if (observation.approximate) warnings.push('The header gives the observation time to more than a second only.')
		if (catalog.truncated) warnings.push('The field has more catalog objects than are kept: only the brightest ones are shown.')

		const constellations = this.sky.constellations(field.rightAscension, field.declination, field.radius + FIELD_MARGIN)
		const counts: AnnotationCounts = { star: stars.length, deepSky: deepSky.length, solarSystem: 0, satellite: 0, minorBody: 0 }
		const summary: AnnotationSummary = { counts, truncated: catalog.truncated, elapsed: performance.now() - entry.started! }
		const queueTime = entry.job.startedAt! - entry.job.queuedAt
		const result: AnnotationResult = { ...summary, jobId: entry.job.jobId, imageId: entry.job.imageId, request, wcs: entry.preparation.wcs, solution, observation, field, width, height, objects: [...deepSky, ...stars], constellations, queueTime, warnings }
		return Promise.resolve({ patch: { summary }, result })
	}

	// Stops a server in place: cancels every job waiting or running, so none outlives the run.
	[Symbol.dispose]() {
		this.#scheduler.cancelAll()
	}
}

// [right ascension, declination] of an astrometric place, in radians.
function placeOf(place: AstrometricPlace): readonly [number, number] {
	return [place.rightAscension, place.declination]
}

// Converts a body the ephemeris of the server placed to an annotated object seen from `center`: the Sun, the Moon, and
// the planets take the identity of their body in the sky API, a satellite its NAIF code, and a minor body its SPK-ID,
// which open it in the Sky workspace.
function ephemerisAnnotation(body: FieldBody, center: AnnotationCenter): AnnotationObject {
	const major = body.layer === 'solarSystem' ? SOLAR_SYSTEM_BODIES.find((e) => e.code === String(body.naif)) : undefined
	const id = major ? `body:${major.code}` : body.layer === 'satellite' ? `satellite:${body.naif}` : `minorBody:${body.naif}`
	const ref: SkyObjectRef = major ? { kind: 'body', code: major.code } : body.layer === 'satellite' ? { kind: 'naturalSatellite', naif: body.naif } : { kind: 'minorBody', spkId: String(body.naif), designation: body.name }

	return {
		id,
		ref,
		layer: body.layer,
		name: body.name,
		designations: [],
		typeName: body.typeName,
		rightAscension: body.place.rightAscension,
		declination: body.place.declination,
		center,
		...(body.place.magnitude !== undefined && { magnitude: body.place.magnitude }),
		...(body.motion && { motion: { start: placeOf(body.motion[0]), end: placeOf(body.motion[1]) } }),
	}
}

// Returns how many objects of each group a list holds; groups without one are left out.
function countLayers(objects: readonly AnnotationObject[]): Partial<Record<AnnotationLayer, number>> {
	const counts: Partial<Record<AnnotationLayer, number>> = {}
	for (const { layer } of objects) counts[layer] = (counts[layer] ?? 0) + 1
	return counts
}

// What a completed job produced.
type AnnotationCompletion = AnalysisCompletion<AnnotationJob, AnnotationResult>

// Creates the annotation routes over a service.
export function createAnnotationRoutes(service: AnnotationService) {
	return {
		'/api/images/:id/annotations/context': {
			// Observation context of an open image as its header gives it, and its site; 404 when the image is not
			// open.
			GET: (req) => {
				const context = service.context(req.params.id)
				return context ? Response.json(context) : errorResponse('Image not found', 404, 'notFound')
			},
		},
		'/api/images/:id/annotations': {
			// Completed jobs of an image whose results are kept, oldest first.
			GET: (req) => Response.json(service.results(req.params.id)),
			// Submits an annotation (AnnotationRequest) of an open image. Responds 202 with the queued job or the
			// equivalent job still waiting or running, 200 with the completed job of an equivalent earlier annotation,
			// 404 when the image is not open, 422 when its WCS cannot be used, and 503 when too many jobs are waiting.
			POST: async (req) => {
				const outcome = service.submit(req.params.id, (await req.json()) as AnnotationRequest)
				if (outcome.status === 'missing') return errorResponse('Image not found', 404, 'notFound')
				if (outcome.status === 'contextUnavailable') return errorResponse(outcome.error, 422, 'contextUnavailable')
				if (outcome.status === 'queueFull') return errorResponse('Too many annotations are waiting; try again later', 503, 'queueFull')
				return Response.json(outcome.job, { status: outcome.status === 'cached' ? 200 : 202 })
			},
		},
		'/api/annotations': {
			// Jobs waiting or running and the latest ended ones, for a tab that (re)connects.
			GET: () => Response.json(service.snapshot()),
		},
		'/api/annotations/:jobId': {
			// A job; 404 when it is unknown or long forgotten.
			GET: (req) => {
				const job = service.job(req.params.jobId)
				return job ? Response.json(job) : errorResponse('Annotation not found', 404, 'notFound')
			},
		},
		'/api/annotations/:jobId/result': {
			// The full result of a completed job; 404 with code expired when it is not kept (anymore).
			GET: (req) => {
				const result = service.result(req.params.jobId)
				return result ? Response.json(result) : errorResponse('The result is not available', 404, 'expired')
			},
		},
		'/api/annotations/:jobId/cancel': {
			// Cancels a waiting or running job; the end arrives as an annotations:updated event. 404 when it is
			// neither.
			POST: (req) => (service.cancel(req.params.jobId) ? new Response(null, { status: 204 }) : errorResponse('The annotation is not waiting or running', 404, 'notFound')),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
