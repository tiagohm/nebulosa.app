import { observer as horizonsObserver, Quantity } from 'nebulosa/src/adapters/ephemeris/horizons'
import { type ProvisionalDesignationPeriod, provisionalDesignationPeriod } from 'nebulosa/src/adapters/orbits/mpc'
import {
	designationConstraint,
	type ObservabilityClock,
	type ObservabilitySortField,
	observabilityUrl,
	parseObservability,
	parseSmallBodyQuery,
	SMALL_BODY_CDATA_LIMIT,
	type SmallBodyConstraint,
	type SmallBodyFilter,
	type SmallBodyObservabilityQuery,
	type SmallBodyObservabilityRow,
	type SmallBodyOrbitClass,
	type SmallBodyQueryField,
	type SmallBodyQueryResult,
	type SmallBodyQueryRow,
	smallBodyConstraintText,
	smallBodyQueryUrl,
} from 'nebulosa/src/adapters/orbits/sbd'
import { deg } from 'nebulosa/src/math/units/angle'
import { kilometer } from 'nebulosa/src/math/units/distance'
import type { AstroWeatherNight, AstroWeatherNightRequest } from './astroweather.night'
import { type EphemerisKernels, NO_EPHEMERIS_KERNELS } from './ephemeris.chain'
import { errorResponse } from './http'
import { LruCache } from './lrucache'
import { resolveNight } from './observingplanner.astronomy'
import { geographic, type HorizonsObserver, type SkyObserver } from './sky/ephemeris'
import type { MinorBodies } from './sky/minorbodies'
import { type SunLocalNight, zoneOffset } from './sky/sun'
import type { SsdRequestQueue } from './ssd'
import { answerSsd, ensureSsdAnswer, type SsdErrorCode, SsdOfflineError } from './ssd.answer'

// Minor Body Finder (the Minor Bodies tool): stateless, read-only lists of the asteroids and comets JPL predicts observable
// from one site during one night, never operations or events. The JPL SB Observability API selects and sorts them with the
// SBDB filter; this service only resolves the night locally (its middle of darkness is the instant JPL is asked about, since
// a date alone is read as 00:00 UT, which falls in another night for much of the world), places the UT times JPL publishes
// on that night, and pages the rows itself, since JPL has no offset. The SBDB Query API then adds the SPK-ID, the class,
// the first observation, and the orbit quality of the rows: page by page, or for every row at once when the list is of
// recent discoveries, whose order by first observation must be global. Identity and details of one object come from SBDB
// through MinorBodies, and its 3σ sky-plane uncertainty at an instant from Horizons. Every request goes through the JPL queue; while the ephemeris sources are offline, nothing asks JPL
// and only what was already read is answered. The site goes to JPL rounded to about 1 km. Times are Unix milliseconds
// (UTC), angles radians, distances AU, magnitudes as JPL predicts them. Without a night, the catalog of recent discoveries
// pages SBDB newest first, and tells for one of them on demand whether it is observable on a night.

// Most rows one list keeps: the first of the order JPL applies, with the count of every match.
export const MINOR_BODY_FINDER_ROW_LIMIT = 500

// Most designations one enrichment request takes.
export const MINOR_BODY_FINDER_ENRICH_LIMIT = 100

// Most recent discoveries one query of SBDB reads; beyond, the order by first observation cannot be global.
export const RECENT_CANDIDATE_LIMIT = 2000

// Budget of one SB Observability request in milliseconds: a broad query took 27 s when measured.
export const SBWOBS_TIMEOUT_MS = 60_000

// Budget of one SBDB Query request in milliseconds: a scan of a few designations took 4 to 8 s when measured.
export const SBDB_QUERY_TIMEOUT_MS = 30_000

// Budget of one Horizons request of the sky-plane uncertainty in milliseconds.
const UNCERTAINTY_TIMEOUT_MS = 20_000

// Sky-plane uncertainties kept in memory, and how long one stays fresh in milliseconds.
const UNCERTAINTY_CACHE_LIMIT = 64
const UNCERTAINTY_TTL_MS = 3_600_000

// Arcseconds per degree, of the angles Horizons publishes.
const ARCSEC_PER_DEGREE = 3600

// How long a list stays fresh in milliseconds: an hour for recent discoveries, whose orbits arrive daily, six otherwise.
const RECENT_RESULT_TTL_MS = 3_600_000
const RESULT_TTL_MS = 21_600_000

// How long the enrichment of a designation, or a query of recent discoveries, stays fresh in milliseconds.
const ENRICHMENT_TTL_MS = 3_600_000

// Lists kept in memory: at most MINOR_BODY_FINDER_ROW_LIMIT rows each, about 150 KB.
const RESULT_CACHE_LIMIT = 32

// Enrichments kept in memory, by designation.
const ENRICHMENT_CACHE_LIMIT = 5000

// Queries of recent discoveries kept in memory.
const RECENT_CACHE_LIMIT = 8

// Milliseconds per day.
const DAY_MS = 86_400_000

// Decimals of the degrees of the site sent to JPL: 0.01° is about 1 km.
const SITE_DEGREE_DECIMALS = 2

// Decimals of the kilometers of the height sent to JPL: 10 m.
const SITE_KILOMETER_DECIMALS = 2

// Zone of the SBDB solution dates, which are Pacific local times.
const SBDB_SOLUTION_ZONE = 'America/Los_Angeles'

// Condition code from which an orbit is poorly determined, a heuristic of the tool: 0 is the best orbit, 9 the worst.
const POOR_CONDITION_CODE = 6

// Data arc under which an orbit is poorly determined whatever its condition code, in days.
const POOR_DATA_ARC_DAYS = 3

// Data arc under which an orbit without a condition code is poorly determined, in days.
const UNCODED_POOR_DATA_ARC_DAYS = 10

// Faintest magnitude of the observability of one body: none in practice, since it is asked for whatever its brightness.
const ANY_MAGNITUDE = 35

// Fields of a row of the catalog of recent discoveries: the enrichment, the full name, the absolute magnitude H of an
// asteroid or the total magnitude parameters M1 and K1 of a comet, and the perihelion distance and date.
const CATALOG_FIELDS: readonly SmallBodyQueryField[] = ['spkid', 'pdes', 'full_name', 'kind', 'class', 'neo', 'pha', 'first_obs', 'data_arc', 'condition_code', 'soln_date', 'H', 'M1', 'K1', 'q', 'tp_cal']

// SBDB queries of the catalog kept in memory.
const QUERY_CACHE_LIMIT = 32

// Fields SBDB adds to a row.
const ENRICHMENT_FIELDS: readonly SmallBodyQueryField[] = ['spkid', 'pdes', 'kind', 'class', 'neo', 'pha', 'first_obs', 'data_arc', 'condition_code', 'soln_date']

// Order of a list.
export type MinorBodyFinderSort = 'vmag' | 'transit' | 'maxObservable' | 'topocentric' | 'elongation' | 'firstObserved'

// Stable codes of the errors of the tool: those of every failure of JPL, a night without darkness to ask about (the Sun
// never sets), and an order by first observation over more recent discoveries than one query of SBDB reads.
export type MinorBodyFinderErrorCode = SsdErrorCode | 'noNight' | 'tooManyRecent'

// Column JPL orders a list by, and whether descending, for each order of the tool. The order by first observation asks JPL
// for the brightest first and orders the rows here.
const SORT_FIELDS: Readonly<Record<MinorBodyFinderSort, { readonly field: ObservabilitySortField; readonly descending?: boolean }>> = {
	vmag: { field: 'vmag' },
	transit: { field: 'trans' },
	maxObservable: { field: 'maxt', descending: true },
	topocentric: { field: 'topo' },
	elongation: { field: 'oes', descending: true },
	firstObserved: { field: 'vmag' },
}

// Site a list is computed for.
export interface MinorBodyFinderSite extends SkyObserver {
	// IANA zone that names the civil date of the evening.
	readonly timeZone: string
}

// Filters of a list.
export interface MinorBodyFinderFilters {
	// Civil date of the evening in the zone of the site, YYYY-MM-DD.
	readonly eveningDate: string
	// Faintest predicted V magnitude.
	readonly vmagMax: number
	// Lowest elevation in degrees: rise and set are its crossings.
	readonly elevationMin: number
	// Shortest time above the elevation while dark, in minutes.
	readonly minutesMin: number
	// Only asteroids (a) or comets (c).
	readonly kind?: 'a' | 'c'
	// Only near-Earth objects or potentially hazardous asteroids.
	readonly group?: 'neo' | 'pha'
	// Only numbered (n) or unnumbered (u) bodies.
	readonly numbered?: 'n' | 'u'
	// Only these orbit classes.
	readonly classes?: readonly SmallBodyOrbitClass[]
	// Only bodies whose first observation used in the orbit is at most this many days before today (UTC).
	readonly firstObservedWithinDays?: number
	// Order of the rows.
	readonly sort: MinorBodyFinderSort
}

// Body of POST /api/minor-body-finder/search.
export interface MinorBodyFinderRequest {
	readonly site: MinorBodyFinderSite
	readonly filters: MinorBodyFinderFilters
	// 1-based page.
	readonly page: number
	// Rows per page.
	readonly pageSize: number
	// Reads JPL again whatever the age of the list.
	readonly refresh: boolean
}

// What SBDB says of a row.
export interface MinorBodyFinderEnrichment {
	readonly spkId: string
	readonly kind: 'asteroid' | 'comet'
	readonly numbered: boolean
	// SBDB orbit class code, such as MBA or JFc.
	readonly orbitClass?: string
	readonly neo: boolean
	readonly pha: boolean
	// First observation used in the orbit, YYYY-MM-DD as published; a part may be ?? when unknown.
	readonly firstObservation?: string
	// Span of the observations used in the orbit, in days.
	readonly dataArcDays?: number
	// JPL orbit condition code, 0 (best) to 9.
	readonly conditionCode?: number
	// When the current JPL orbit was solved, Unix milliseconds; absent for an orbit from the MPC.
	readonly solutionDate?: number
	// Whether the orbit is poorly determined: a condition code of 6 or more, an arc under 3 days, or no code and an arc
	// under 10 days, which are heuristics of the tool.
	readonly poorlyDetermined: boolean
}

// Time of an event of the night.
export interface MinorBodyFinderClock {
	// Instant, Unix milliseconds, to the minute JPL publishes.
	readonly time: number
	// Whether the Sun is down: false for an event during twilight or day.
	readonly dark: boolean
}

// One body observable during the night, as JPL predicts it. Rise and set are the crossings of the elevation limit.
export interface MinorBodyFinderRow extends Omit<SmallBodyObservabilityRow, 'rise' | 'transit' | 'set'> {
	// Designation and evening date.
	readonly id: string
	readonly rise?: MinorBodyFinderClock
	readonly transit?: MinorBodyFinderClock
	readonly set?: MinorBodyFinderClock
	// What SBDB says of it, when already read.
	readonly enrichment?: MinorBodyFinderEnrichment
	// Half-month its provisional designation was assigned in; absent for a numbered or older designation.
	readonly designated?: ProvisionalDesignationPeriod
}

// Body of POST /api/minor-body-finder/observability: whether one body is observable from a site on a night.
export interface MinorBodyObservabilityRequest {
	readonly site: MinorBodyFinderSite
	// Civil date of the evening in the zone of the site, YYYY-MM-DD.
	readonly eveningDate: string
	// Lowest elevation in degrees.
	readonly elevationMin: number
	// Primary designation of the body.
	readonly designation: string
}

// Whether one body is observable on a night: its row, or none.
export interface MinorBodyObservabilityResponse {
	readonly night: MinorBodyFinderNight
	readonly row?: MinorBodyFinderRow
	// When JPL was read, Unix milliseconds.
	readonly fetchedAt: number
}

// Filters of the catalog of recent discoveries.
export interface MinorBodyCatalogFilters {
	// Days before today (UTC) of the first observation used in the orbit.
	readonly firstObservedWithinDays: number
	readonly kind?: 'a' | 'c'
	readonly group?: 'neo' | 'pha'
	readonly numbered?: 'n' | 'u'
	readonly classes?: readonly SmallBodyOrbitClass[]
}

// Body of POST /api/minor-body-finder/catalog.
export interface MinorBodyCatalogRequest {
	readonly filters: MinorBodyCatalogFilters
	// 1-based page, and rows per page.
	readonly page: number
	readonly pageSize: number
	// Reads SBDB again whatever the age of the page.
	readonly refresh: boolean
}

// One recent discovery, as SBDB publishes it.
export interface MinorBodyCatalogRow extends MinorBodyFinderEnrichment {
	// Primary designation and full name.
	readonly designation: string
	readonly fullName: string
	// Absolute magnitude H of an asteroid.
	readonly absoluteMagnitude?: number
	// Total magnitude parameters of a comet: M1 (mag) and K1.
	readonly cometMagnitude?: number
	readonly cometSlope?: number
	// Perihelion distance, AU.
	readonly perihelionDistance?: number
	// Time of perihelion as SBDB publishes it, a TDB calendar date with a day fraction, such as 2026-12-08.4.
	readonly perihelionDate?: string
	// Half-month its provisional designation was assigned in.
	readonly designated?: ProvisionalDesignationPeriod
}

// One page of the catalog of recent discoveries.
export interface MinorBodyCatalogPage {
	readonly filters: MinorBodyCatalogFilters
	// Bodies matching the filters, beyond this page.
	readonly total: number
	readonly page: number
	readonly pageSize: number
	readonly rows: readonly MinorBodyCatalogRow[]
	// Bodies of each orbit class, on the first page when SBDB lists few enough recent discoveries to read them.
	readonly classCounts?: Readonly<Record<string, number>>
	// When SBDB was read, Unix milliseconds.
	readonly fetchedAt: number
	readonly source: string
	readonly sourceVersion: string
}

// The night of a list, Unix milliseconds.
export interface MinorBodyFinderNight {
	// Consecutive upper transits of the Sun around the night.
	readonly start: number
	readonly end: number
	readonly sunset?: number
	readonly sunrise?: number
	// The longest time the Sun stays below −18°; absent when it never does.
	readonly darkStart?: number
	readonly darkEnd?: number
	// Instant JPL was asked about: the middle of the longest darkness, or of the night without one.
	readonly time: number
}

// 3σ uncertainty of the predicted place of a body on the sky at an instant, as Horizons publishes it from the covariance
// of its orbit; a value Horizons cannot compute is absent.
export interface MinorBodyFinderUncertainty {
	// Instant, Unix milliseconds.
	readonly time: number
	// 3σ uncertainty of the right ascension (times the cosine of the declination) and of the declination, radians.
	readonly rightAscension?: number
	readonly declination?: number
	// Semi-major and semi-minor axes of the 3σ error ellipse, radians.
	readonly semiMajorAxis?: number
	readonly semiMinorAxis?: number
	// Orientation of the semi-major axis, from north through east, radians.
	readonly orientation?: number
	// Where the values come from.
	readonly source: 'horizons'
}

// Body of POST /api/minor-body-finder/uncertainty.
export interface MinorBodyFinderUncertaintyRequest {
	readonly spkId: string
	// Instant, Unix milliseconds.
	readonly time: number
	readonly observer: SkyObserver
}

// One page of a list.
export interface MinorBodyFinderPage {
	readonly filters: MinorBodyFinderFilters
	readonly night: MinorBodyFinderNight
	// Bodies matching the filters, beyond the rows kept.
	readonly total: number
	// Whether more bodies match than the rows kept, which are the first of the order.
	readonly capped: boolean
	// Rows kept.
	readonly shown: number
	// 1-based page and rows per page.
	readonly page: number
	readonly pageSize: number
	readonly rows: readonly MinorBodyFinderRow[]
	// Whether every row was enriched with the list, as for recent discoveries; otherwise the pages are enriched one by one.
	readonly enriched: boolean
	// When JPL was read, Unix milliseconds.
	readonly fetchedAt: number
	readonly source: string
	readonly sourceVersion: string
}

// The Sun does not set on the evening asked about, so the night has no darkness to list bodies in.
export class MinorBodyFinderNoNightError extends Error {
	// Creates the error.
	constructor() {
		super('The Sun does not set that evening at this site')
		this.name = 'MinorBodyFinderNoNightError'
	}
}

// The order by first observation was asked over more recent discoveries than one query of SBDB reads.
export class MinorBodyFinderTooManyRecentError extends Error {
	// Creates the error with the count SBDB reported.
	constructor(readonly count: number) {
		super(`SBDB lists ${count} bodies first observed in that span, more than the ${RECENT_CANDIDATE_LIMIT} the order by first observation can read`)
		this.name = 'MinorBodyFinderTooManyRecentError'
	}
}

// A list read from JPL, with when.
interface CachedResult {
	readonly rows: readonly MinorBodyFinderRow[]
	readonly total: number
	readonly shown: number
	readonly night: MinorBodyFinderNight
	readonly enriched: boolean
	readonly fetchedAt: number
	readonly source: string
	readonly sourceVersion: string
}

// Enrichment of a designation, absent when SBDB does not match it, with when it was read.
interface CachedEnrichment {
	readonly enrichment?: MinorBodyFinderEnrichment
	readonly fetchedAt: number
}

// Recent discoveries read from SBDB: their count, and their enrichment by designation when all of them were read.
interface CachedRecent {
	readonly count: number
	readonly enrichments?: ReadonlyMap<string, MinorBodyFinderEnrichment>
	readonly fetchedAt: number
}

// Rounds a value to a number of decimals.
function rounded(value: number, decimals: number) {
	const scale = 10 ** decimals
	return Math.round(value * scale) / scale
}

// Instant JPL is asked about for a night: the middle of its longest darkness, else between sunset and sunrise, else (a
// polar night) the middle of the night; undefined when the Sun does not set.
export function nightInstant(sun: SunLocalNight): number | undefined {
	if (sun.daylight === 'continuousAbove') return undefined
	const darkness = longestDarkness(sun)
	if (darkness) return Math.round((darkness.start + darkness.end) / 2)
	return Math.round(((sun.sunset ?? sun.start) + (sun.sunrise ?? sun.end)) / 2)
}

// The longest time the Sun stays below −18° during a night; undefined when it never does.
function longestDarkness(sun: SunLocalNight) {
	let longest: SunLocalNight['darkness'][number] | undefined
	for (const span of sun.darkness) if (!longest || span.end - span.start > longest.end - longest.start) longest = span
	return longest
}

// Writes an instant (Unix milliseconds) as JPL reads it, YYYY-MM-DD_hh:mm:ss in UT.
export function observabilityTime(time: number) {
	const text = new Date(time).toISOString()
	return `${text.slice(0, 10)}_${text.slice(11, 19)}`
}

// Places a UT time of day on the date that puts it within 12 hours of `middle` (Unix milliseconds), the instant JPL was
// asked about.
export function clockTime(clock: ObservabilityClock, middle: number): MinorBodyFinderClock {
	let time = Math.floor(middle / DAY_MS) * DAY_MS + clock.minutesOfDayUt * 60_000
	if (time - middle > DAY_MS / 2) time -= DAY_MS
	else if (middle - time > DAY_MS / 2) time += DAY_MS
	return { time, dark: clock.dark }
}

// The day `days` days before `now` (Unix milliseconds), YYYY-MM-DD in UTC.
export function firstObservedSince(now: number, days: number) {
	return new Date(now - days * DAY_MS).toISOString().slice(0, 10)
}

// Instant of an SBDB solution date, published as a Pacific local time "YYYY-MM-DD hh:mm:ss"; undefined when absent or
// unreadable.
export function solutionInstant(text: string | null | undefined) {
	const match = text ? /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(text.trim()) : null
	if (!match) return undefined
	const [, year, month, day, hour, minute, second] = match.map(Number)
	const wall = Date.UTC(year, month - 1, day, hour, minute, second)
	const guess = wall - zoneOffset(wall, SBDB_SOLUTION_ZONE)
	return wall - zoneOffset(guess, SBDB_SOLUTION_ZONE)
}

// Whether an orbit is poorly determined, by the heuristics of the tool, from its condition code and data arc in days.
export function poorlyDetermined(conditionCode: number | undefined, dataArcDays: number | undefined) {
	if (conditionCode !== undefined && conditionCode >= POOR_CONDITION_CODE) return true
	if (dataArcDays !== undefined && dataArcDays < POOR_DATA_ARC_DAYS) return true
	return conditionCode === undefined && (dataArcDays === undefined || dataArcDays < UNCODED_POOR_DATA_ARC_DAYS)
}

// Reads a number SBDB published as a number or a text; undefined when absent or not finite.
function sbdbNumber(value: string | number | null | undefined) {
	if (value === null || value === undefined || value === '') return undefined
	const number = Number(value)
	return Number.isFinite(number) ? number : undefined
}

// Enrichment of an SBDB row; undefined without its SPK-ID or designation.
export function enrichmentOf(row: SmallBodyQueryRow): MinorBodyFinderEnrichment | undefined {
	if (row.spkid === null || row.spkid === undefined || typeof row.pdes !== 'string') return undefined
	const kind = `${row.kind ?? ''}`
	const conditionCode = sbdbNumber(row.condition_code)
	const dataArcDays = sbdbNumber(row.data_arc)

	return {
		spkId: `${row.spkid}`,
		kind: kind.startsWith('c') ? 'comet' : 'asteroid',
		numbered: kind.endsWith('n'),
		orbitClass: typeof row.class === 'string' ? row.class : undefined,
		neo: row.neo === 'Y',
		pha: row.pha === 'Y',
		firstObservation: typeof row.first_obs === 'string' ? row.first_obs : undefined,
		dataArcDays,
		conditionCode,
		solutionDate: solutionInstant(typeof row.soln_date === 'string' ? row.soln_date : undefined),
		poorlyDetermined: poorlyDetermined(conditionCode, dataArcDays),
	}
}

// Key of a first observation for the newest first order: an unknown part sorts as the earliest.
function firstObservationKey(enrichment: MinorBodyFinderEnrichment | undefined) {
	return enrichment?.firstObservation?.replaceAll('?', '0') ?? ''
}

// The designations of a list in groups whose sb-cdata (designationsFilter) fits SMALL_BODY_CDATA_LIMIT; a designation
// SBDB cannot match by expression is left out.
export function designationGroups(designations: readonly string[]) {
	const groups: string[][] = []
	let group: string[] = []

	for (const designation of designations) {
		try {
			designationConstraint(designation)
		} catch {
			continue
		}

		const next = [...group, designation]

		if (group.length > 0 && smallBodyConstraintText(designationsFilter(next)).length > SMALL_BODY_CDATA_LIMIT) {
			groups.push(group)
			group = [designation]
		} else {
			group = next
		}
	}

	if (group.length > 0) groups.push(group)
	return groups
}

// The constraints matching any of the designations exactly.
function designationsFilter(designations: readonly string[]) {
	return { OR: designations.map(designationConstraint) }
}

// Enrichment of the rows of an SBDB answer, by designation; a row without an SPK-ID or designation is left out.
function enrichmentsOf(rows: readonly SmallBodyQueryRow[]) {
	const enrichments = new Map<string, MinorBodyFinderEnrichment>()

	for (const row of rows) {
		const enrichment = enrichmentOf(row)
		if (enrichment && typeof row.pdes === 'string') enrichments.set(row.pdes, enrichment)
	}

	return enrichments
}

// The query of the bodies observable from a site during a night: the site rounded, the instant of the night, the limits of
// the filters, the SBDB filter, the most rows kept, and whether a body without a predicted magnitude is left out.
function observabilityQueryOf(site: MinorBodyFinderSite, night: MinorBodyFinderNight, filters: MinorBodyFinderFilters, filter: SmallBodyFilter, maxOutput: number, magnitudeRequired: boolean): SmallBodyObservabilityQuery {
	const { field, descending } = SORT_FIELDS[filters.sort]
	return {
		latitude: deg(rounded(site.latitude, SITE_DEGREE_DECIMALS)),
		longitude: deg(rounded(site.longitude, SITE_DEGREE_DECIMALS)),
		elevation: kilometer(rounded(site.elevation / 1000, SITE_KILOMETER_DECIMALS)),
		time: observabilityTime(night.time),
		elevationMin: deg(filters.elevationMin),
		minutesMin: filters.minutesMin,
		vmagMax: filters.vmagMax,
		magnitudeRequired,
		sort: field,
		descending,
		maxOutput,
		filter,
	}
}

// A row of the catalog of an SBDB row with its designation and enrichment.
function catalogRowOf(row: SmallBodyQueryRow, designation: string, enrichment: MinorBodyFinderEnrichment): MinorBodyCatalogRow {
	return {
		...enrichment,
		designation,
		fullName: typeof row.full_name === 'string' ? row.full_name.trim() : designation,
		absoluteMagnitude: sbdbNumber(row.H),
		cometMagnitude: sbdbNumber(row.M1),
		cometSlope: sbdbNumber(row.K1),
		perihelionDistance: sbdbNumber(row.q),
		perihelionDate: typeof row.tp_cal === 'string' ? row.tp_cal : undefined,
		designated: provisionalDesignationPeriod(designation),
	}
}

// Bodies of each orbit class of an SBDB answer of their classes; undefined when it holds fewer rows than it counts.
function classCountsOf(result: SmallBodyQueryResult) {
	if (result.rows.length < result.count) return undefined
	const counts: Record<string, number> = {}
	for (const row of result.rows) if (typeof row.class === 'string') counts[row.class] = (counts[row.class] ?? 0) + 1
	return counts
}

// The SBDB filter of the filters of a list at `now` (Unix milliseconds).
function bodyFilter(filters: Pick<MinorBodyFinderFilters, 'kind' | 'group' | 'numbered' | 'classes' | 'firstObservedWithinDays'>, now: number): SmallBodyFilter {
	const { kind, group, numbered, classes, firstObservedWithinDays } = filters
	const constraints = firstObservedWithinDays === undefined ? undefined : { AND: [{ field: 'first_obs', op: 'GE', value: firstObservedSince(now, firstObservedWithinDays) } satisfies SmallBodyConstraint] }
	return { kind, group, numbered, classes: classes?.length ? classes : undefined, constraints }
}

// Construction options of MinorBodyFinderService.
export interface MinorBodyFinderOptions {
	// JPL queue of the server.
	readonly queue: SsdRequestQueue
	// SBDB lookups shared with the Sky.
	readonly minorBodies: MinorBodies
	// Nights of the sites, computed locally.
	readonly night: (request: AstroWeatherNightRequest) => AstroWeatherNight
	// Offline switch of the ephemeris sources; online by default.
	readonly kernels?: EphemerisKernels
	// Clock, Unix milliseconds.
	readonly now?: () => number
	// Budgets of the two JPL APIs in milliseconds.
	readonly observabilityTimeoutMs?: number
	readonly queryTimeoutMs?: number
	// Horizons observer tables; the toolkit's by default.
	readonly horizons?: HorizonsObserver
}

// Reads an angle Horizons publishes in arcseconds or degrees as radians; undefined for n.a. and empty cells.
function horizonsAngle(cell: string | undefined, perDegree: number) {
	const value = cell ? Number(cell) : Number.NaN
	return Number.isFinite(value) ? deg(value / perDegree) : undefined
}

// Lists of the bodies observable from a site during a night, with their caches.
export class MinorBodyFinderService {
	readonly #queue: SsdRequestQueue
	readonly #minorBodies: MinorBodies
	readonly #night: (request: AstroWeatherNightRequest) => AstroWeatherNight
	readonly #kernels: EphemerisKernels
	readonly #now: () => number
	readonly #observabilityTimeoutMs: number
	readonly #queryTimeoutMs: number
	readonly #results = new LruCache<CachedResult>(RESULT_CACHE_LIMIT)
	readonly #enrichments = new LruCache<CachedEnrichment>(ENRICHMENT_CACHE_LIMIT)
	readonly #recent = new LruCache<CachedRecent>(RECENT_CACHE_LIMIT)
	readonly #queries = new LruCache<{ readonly result: SmallBodyQueryResult; readonly fetchedAt: number }>(QUERY_CACHE_LIMIT)
	readonly #uncertainties = new LruCache<{ readonly uncertainty: MinorBodyFinderUncertainty; readonly fetchedAt: number }>(UNCERTAINTY_CACHE_LIMIT)
	readonly #horizons: HorizonsObserver

	// Creates the service.
	constructor(options: MinorBodyFinderOptions) {
		this.#queue = options.queue
		this.#minorBodies = options.minorBodies
		this.#night = options.night
		this.#kernels = options.kernels ?? NO_EPHEMERIS_KERNELS
		this.#now = options.now ?? Date.now
		this.#observabilityTimeoutMs = options.observabilityTimeoutMs ?? SBWOBS_TIMEOUT_MS
		this.#queryTimeoutMs = options.queryTimeoutMs ?? SBDB_QUERY_TIMEOUT_MS
		this.#horizons = options.horizons ?? horizonsObserver
	}

	// A page of the bodies observable from the site during the night of the evening date, from the cache or JPL; `refresh`
	// reads JPL again whatever the age of the list. Rejects with MinorBodyFinderNoNightError when the Sun does not set,
	// before asking JPL; offline, answers the list already read whatever its age, or rejects with SsdOfflineError.
	async search(request: MinorBodyFinderRequest, signal?: AbortSignal): Promise<MinorBodyFinderPage> {
		const { site, filters, page, pageSize, refresh } = request
		const night = this.#nightOf(site, filters.eveningDate)
		const query = observabilityQueryOf(site, night, filters, bodyFilter(filters, this.#now()), MINOR_BODY_FINDER_ROW_LIMIT, true)
		const result = await this.#read(query, filters, night, refresh, signal)
		const rows = filters.sort === 'firstObserved' ? result.rows.toSorted((a, b) => firstObservationKey(b.enrichment).localeCompare(firstObservationKey(a.enrichment))) : result.rows
		const first = (page - 1) * pageSize
		const shownRows = rows.slice(first, first + pageSize).map((row) => (row.enrichment ? row : this.#withCachedEnrichment(row)))
		return { filters, night: result.night, total: result.total, capped: result.total > result.shown, shown: result.shown, page, pageSize, rows: shownRows, enriched: result.enriched, fetchedAt: result.fetchedAt, source: result.source, sourceVersion: result.sourceVersion }
	}

	// What SBDB says of each designation, from the cache or SBDB in groups that fit its filter; a designation SBDB does not
	// match is left out. Offline, only those already read, without asking SBDB.
	async enrich(designations: readonly string[], signal?: AbortSignal): Promise<Record<string, MinorBodyFinderEnrichment>> {
		const now = this.#now()
		const answer: Record<string, MinorBodyFinderEnrichment> = {}
		const missing: string[] = []

		for (const designation of new Set(designations)) {
			const cached = this.#enrichments.get(designation)
			if (cached && (this.#kernels.current().offline || now - cached.fetchedAt < ENRICHMENT_TTL_MS)) {
				if (cached.enrichment) answer[designation] = cached.enrichment
			} else if (!this.#kernels.current().offline) {
				missing.push(designation)
			}
		}

		for (const group of designationGroups(missing)) {
			const url = (baseUrl?: string) => smallBodyQueryUrl({ fields: ENRICHMENT_FIELDS, filter: { constraints: designationsFilter(group) } }, baseUrl)
			const result = await this.#queue.run((taskSignal) => this.#queue.online('ssdApi', (baseUrl) => this.#query(url(baseUrl), taskSignal), taskSignal), { timeoutMs: this.#queryTimeoutMs, signal, key: `sbdbquery:${url()}`, priority: 'background' })
			const fetchedAt = this.#now()
			const found = enrichmentsOf(result.rows)

			for (const designation of group) {
				const enrichment = found.get(designation)
				this.#enrichments.set(designation, { enrichment, fetchedAt })
				if (enrichment) answer[designation] = enrichment
			}
		}

		return answer
	}

	// Identity and details of the object of a designation; offline, only those already read, or SsdOfflineError.
	async object(designation: string, signal?: AbortSignal) {
		if (!this.#kernels.current().offline) return await this.#minorBodies.details(designation, signal)
		const cached = this.#minorBodies.cachedDetails(designation)
		if (!cached) throw new SsdOfflineError()
		return cached
	}

	// The 3σ sky-plane uncertainty of a body seen from a site at an instant, from Horizons in a turn of the JPL queue, cached
	// an hour; offline, only one already read, or SsdOfflineError.
	async uncertainty({ spkId, time, observer }: MinorBodyFinderUncertaintyRequest, signal?: AbortSignal): Promise<MinorBodyFinderUncertainty> {
		const minute = Math.floor(time / 60_000) * 60_000
		const key = `${spkId}|${minute}|${observer.latitude}|${observer.longitude}|${observer.elevation}`
		const cached = this.#uncertainties.get(key)

		if (this.#kernels.current().offline) {
			if (!cached) throw new SsdOfflineError()
			return cached.uncertainty
		}

		if (cached && this.#now() - cached.fetchedAt < UNCERTAINTY_TTL_MS) return cached.uncertainty

		const site = geographic(observer)
		const options = { stepSize: 1, stepSizeUnit: 'm', refractionCorrection: false, headers: this.#queue.headers, fetch: (url: string, init: { readonly signal?: AbortSignal }) => this.#queue.fetch(url, init.signal) } as const
		const rows = await this.#queue.run(
			(taskSignal) => this.#queue.online('horizons', (baseUrl) => this.#horizons(`DES=${spkId};`, 'coord', [site.longitude, site.latitude, site.elevation], minute, minute + 60_000, [Quantity.RA_DEC_UNCERTAINTY, Quantity.PLANE_OF_SKY_ERROR_ELLIPSE], { ...options, baseUrl }, taskSignal), taskSignal),
			{ timeoutMs: UNCERTAINTY_TIMEOUT_MS, signal, key: `uncertainty:${key}`, priority: 'background' },
		)
		// Date, the two presence flags, RA and Dec 3σ (″), the semi-major and semi-minor axes (″), and the orientation (°).
		const row = rows[0] ?? []
		const uncertainty: MinorBodyFinderUncertainty = {
			time: minute,
			rightAscension: horizonsAngle(row[3], ARCSEC_PER_DEGREE),
			declination: horizonsAngle(row[4], ARCSEC_PER_DEGREE),
			semiMajorAxis: horizonsAngle(row[5], ARCSEC_PER_DEGREE),
			semiMinorAxis: horizonsAngle(row[6], ARCSEC_PER_DEGREE),
			orientation: horizonsAngle(row[7], 1),
			source: 'horizons',
		}
		this.#uncertainties.set(key, { uncertainty, fetchedAt: this.#now() })
		return uncertainty
	}

	// Whether one body is observable from the site during the night of the evening date, above the elevation limit for any
	// time and at any magnitude, as JPL predicts it: its row, or none. Rejects as search does.
	async observability(request: MinorBodyObservabilityRequest, signal?: AbortSignal): Promise<MinorBodyObservabilityResponse> {
		const { site, eveningDate, elevationMin, designation } = request
		const night = this.#nightOf(site, eveningDate)
		const filters: MinorBodyFinderFilters = { eveningDate, vmagMax: ANY_MAGNITUDE, elevationMin, minutesMin: 0, sort: 'vmag' }
		const query = observabilityQueryOf(site, night, filters, { constraints: { OR: [designationConstraint(designation)] } }, 1, false)
		const result = await this.#read(query, filters, night, false, signal)
		const row = result.rows[0]
		return { night: result.night, row: row && this.#withCachedEnrichment(row), fetchedAt: result.fetchedAt }
	}

	// A page of the bodies first observed within a span of days before today, newest first, from SBDB with the fields of a
	// catalog, and on its first page the count of each orbit class when SBDB lists few enough of them; cached an hour.
	// Offline, answers only a page already read, or rejects with SsdOfflineError.
	async catalog(request: MinorBodyCatalogRequest, signal?: AbortSignal): Promise<MinorBodyCatalogPage> {
		const { filters, page, pageSize, refresh } = request
		const filter = bodyFilter(filters, this.#now())
		const query = (baseUrl?: string) => smallBodyQueryUrl({ fields: CATALOG_FIELDS, sort: ['-first_obs', 'pdes'], limit: pageSize, offset: (page - 1) * pageSize, filter }, baseUrl)
		const result = await this.#cachedQuery(query, refresh, signal)
		const classes = page === 1 ? await this.#cachedQuery((baseUrl) => smallBodyQueryUrl({ fields: ['class'], limit: RECENT_CANDIDATE_LIMIT, filter }, baseUrl), refresh, signal) : undefined
		const rows = result.result.rows.flatMap((row) => {
			const enrichment = enrichmentOf(row)
			return enrichment && typeof row.pdes === 'string' ? [catalogRowOf(row, row.pdes, enrichment)] : []
		})
		return { filters, total: result.result.count, page, pageSize, rows, classCounts: classes && classCountsOf(classes.result), fetchedAt: result.fetchedAt, source: result.result.signature.source, sourceVersion: result.result.signature.version }
	}

	// An SBDB query from the cache or SBDB, keyed by its URL at the built-in host and fresh for an hour; offline, the answer
	// already read whatever its age, or SsdOfflineError.
	async #cachedQuery(url: (baseUrl?: string) => string, refresh: boolean, signal?: AbortSignal) {
		const key = url()
		const cached = this.#queries.get(key)

		if (this.#kernels.current().offline) {
			if (!cached) throw new SsdOfflineError()
			return cached
		}

		if (cached && !refresh && this.#now() - cached.fetchedAt < ENRICHMENT_TTL_MS) return cached
		const result = await this.#queue.run((taskSignal) => this.#queue.online('ssdApi', (baseUrl) => this.#query(url(baseUrl), taskSignal), taskSignal), { timeoutMs: this.#queryTimeoutMs, signal, key: `sbdbquery:${key}`, priority: 'background' })
		const entry = { result, fetchedAt: this.#now() }
		this.#queries.set(key, entry)
		return entry
	}

	// The night of a site whose evening falls on a civil date, with the instant JPL is asked about. Throws
	// MinorBodyFinderNoNightError when the Sun does not set.
	#nightOf(site: MinorBodyFinderSite, eveningDate: string): MinorBodyFinderNight {
		const sun = resolveNight(this.#night, site, eveningDate).sun
		const time = nightInstant(sun)
		if (time === undefined) throw new MinorBodyFinderNoNightError()
		const darkness = longestDarkness(sun)
		return { start: sun.start, end: sun.end, sunset: sun.sunset, sunrise: sun.sunrise, darkStart: darkness?.start, darkEnd: darkness?.end, time }
	}

	// A row with the enrichment already read of its designation, whatever its age.
	#withCachedEnrichment(row: MinorBodyFinderRow): MinorBodyFinderRow {
		const enrichment = this.#enrichments.get(row.designation)?.enrichment
		return enrichment ? { ...row, enrichment } : row
	}

	// Reads a list from the cache or JPL, keyed by its URL at the built-in host. A list of recent discoveries first reads
	// them from SBDB, to enrich every row and refuse an order it could not make global.
	async #read(query: SmallBodyObservabilityQuery, filters: MinorBodyFinderFilters, night: MinorBodyFinderNight, refresh: boolean, signal?: AbortSignal): Promise<CachedResult> {
		const url = observabilityUrl(query)
		const cached = this.#results.get(url)

		if (this.#kernels.current().offline) {
			if (!cached) throw new SsdOfflineError()
			return cached
		}

		const recentFilter = query.filter && filters.firstObservedWithinDays !== undefined ? query.filter : undefined
		const ttl = recentFilter ? RECENT_RESULT_TTL_MS : RESULT_TTL_MS
		if (cached && !refresh && this.#now() - cached.fetchedAt < ttl) return cached

		const recent = recentFilter && (await this.#recentDiscoveries(recentFilter, refresh, signal))
		if (recent && !recent.enrichments && filters.sort === 'firstObserved') throw new MinorBodyFinderTooManyRecentError(recent.count)

		const page = await this.#queue.run((taskSignal) => this.#queue.online('ssdApi', (baseUrl) => this.#observability(observabilityUrl(query, baseUrl), taskSignal), taskSignal), { timeoutMs: this.#observabilityTimeoutMs, signal, key: `sbwobs:${url}`, priority: 'background' })
		const fetchedAt = this.#now()

		const rows = page.rows.map((row): MinorBodyFinderRow => {
			const enrichment = recent?.enrichments?.get(row.designation)
			return {
				...row,
				id: `${row.designation}|${filters.eveningDate}`,
				rise: row.rise && clockTime(row.rise, night.time),
				transit: row.transit && clockTime(row.transit, night.time),
				set: row.set && clockTime(row.set, night.time),
				enrichment,
				designated: provisionalDesignationPeriod(row.designation),
			}
		})

		if (recent?.enrichments) for (const [designation, enrichment] of recent.enrichments) this.#enrichments.set(designation, { enrichment, fetchedAt: recent.fetchedAt })

		// JPL orders the transits by their UT time of day, which breaks a night across 0 h UT; the rows it kept are ordered
		// here by their instants.
		const ordered = filters.sort === 'transit' ? rows.toSorted((a, b) => (a.transit?.time ?? Infinity) - (b.transit?.time ?? Infinity)) : rows
		const entry: CachedResult = { rows: ordered, total: page.total, shown: page.rows.length, night, enriched: recent?.enrichments !== undefined, fetchedAt, source: page.signature.source, sourceVersion: page.signature.version }
		this.#results.set(url, entry)
		return entry
	}

	// The recent discoveries of a filter, newest first, from the cache or SBDB: their count, and their enrichment when SBDB
	// lists at most RECENT_CANDIDATE_LIMIT.
	async #recentDiscoveries(filter: SmallBodyFilter, refresh: boolean, signal?: AbortSignal): Promise<CachedRecent> {
		const query = (baseUrl?: string) => smallBodyQueryUrl({ fields: ENRICHMENT_FIELDS, sort: ['-first_obs'], limit: RECENT_CANDIDATE_LIMIT, filter }, baseUrl)
		const url = query()
		const cached = this.#recent.get(url)
		if (cached && !refresh && this.#now() - cached.fetchedAt < ENRICHMENT_TTL_MS) return cached

		const result = await this.#queue.run((taskSignal) => this.#queue.online('ssdApi', (baseUrl) => this.#query(query(baseUrl), taskSignal), taskSignal), { timeoutMs: this.#queryTimeoutMs, signal, key: `sbdbquery:${url}`, priority: 'background' })
		const enrichments = result.count <= RECENT_CANDIDATE_LIMIT ? enrichmentsOf(result.rows) : undefined
		const entry: CachedRecent = { count: result.count, enrichments, fetchedAt: this.#now() }
		this.#recent.set(url, entry)
		return entry
	}

	// Downloads and parses an answer of the SB Observability API.
	async #observability(url: string, signal: AbortSignal) {
		const response = await ensureSsdAnswer(await this.#queue.fetch(url, signal), 'The SB Observability API')
		return parseObservability((await response.json()) as Parameters<typeof parseObservability>[0])
	}

	// Downloads and parses an answer of the SBDB Query API.
	async #query(url: string, signal: AbortSignal) {
		const response = await ensureSsdAnswer(await this.#queue.fetch(url, signal), 'The SBDB Query API')
		return parseSmallBodyQuery((await response.json()) as Parameters<typeof parseSmallBodyQuery>[0])
	}
}

// Answers the failures of the tool itself.
function ownFailure(error: unknown) {
	if (error instanceof MinorBodyFinderNoNightError) return errorResponse(error.message, 422, 'noNight' satisfies MinorBodyFinderErrorCode)
	if (error instanceof MinorBodyFinderTooManyRecentError) return errorResponse(error.message, 422, 'tooManyRecent' satisfies MinorBodyFinderErrorCode, { count: error.count })
	return undefined
}

// Creates the routes of the Minor Bodies tool. The tool checks the filters, so they are taken as valid.
export function createMinorBodyFinderRoutes(service: MinorBodyFinderService) {
	return {
		'/api/minor-body-finder/search': {
			// A page of the bodies observable during a night (MinorBodyFinderPage), by POST since the filters hold lists and the site.
			POST: async (req: Request) => {
				const request = (await req.json()) as MinorBodyFinderRequest
				return await answerSsd(req, () => service.search(request, req.signal), ownFailure)
			},
		},
		'/api/minor-body-finder/enrich': {
			// What SBDB says of at most MINOR_BODY_FINDER_ENRICH_LIMIT designations, by designation; those it does not match are left out.
			POST: async (req: Request) => {
				const { designations } = (await req.json()) as { readonly designations: readonly string[] }
				return await answerSsd(req, () => service.enrich(designations.slice(0, MINOR_BODY_FINDER_ENRICH_LIMIT), req.signal))
			},
		},
		'/api/minor-body-finder/uncertainty': {
			// The 3σ sky-plane uncertainty of a body seen from a site at an instant (MinorBodyFinderUncertaintyRequest,
			// MinorBodyFinderUncertainty).
			POST: async (req: Request) => {
				const request = (await req.json()) as MinorBodyFinderUncertaintyRequest
				return await answerSsd(req, () => service.uncertainty(request, req.signal))
			},
		},
		'/api/minor-body-finder/observability': {
			// Whether one body is observable on a night (MinorBodyObservabilityRequest, MinorBodyObservabilityResponse).
			POST: async (req: Request) => {
				const request = (await req.json()) as MinorBodyObservabilityRequest
				return await answerSsd(req, () => service.observability(request, req.signal), ownFailure)
			},
		},
		'/api/minor-body-finder/catalog': {
			// A page of the recent discoveries, newest first (MinorBodyCatalogRequest, MinorBodyCatalogPage).
			POST: async (req: Request) => {
				const request = (await req.json()) as MinorBodyCatalogRequest
				return await answerSsd(req, () => service.catalog(request, req.signal))
			},
		},
		'/api/minor-body-finder/objects': {
			// Identity and details of an object by its exact designation: found, ambiguous, or notFound, all answered 200.
			GET: (req: Request) => answerSsd(req, () => service.object(new URL(req.url).searchParams.get('designation')!, req.signal)),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
