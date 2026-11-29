import { planetMagnitude, plutoMagnitude, satelliteMagnitude } from 'nebulosa/src/astronomy/bodies/photometry'
import { equatorial, type PositionOverTime } from 'nebulosa/src/astronomy/coordinates/astrometry'
import { equatorialFromJ2000 } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { MARTIAN_OPPOSITION_MAGNITUDE, MARTIAN_ORBITAL_PERIOD, MARTIAN_SYSTEM } from 'nebulosa/src/astronomy/ephemeris/martian'
import { NEPTUNIAN_OPPOSITION_MAGNITUDE, NEPTUNIAN_ORBITAL_PERIOD, NEPTUNIAN_SYSTEM } from 'nebulosa/src/astronomy/ephemeris/neptunian'
import { PLUTONIAN_OPPOSITION_MAGNITUDE, PLUTONIAN_ORBITAL_PERIOD, PLUTONIAN_SYSTEM } from 'nebulosa/src/astronomy/ephemeris/plutonian'
import { interpolatedSatelliteEphemeris, type SatelliteEphemeris, satelliteEphemeris, type SatelliteSystem, type SpkSatelliteSource } from 'nebulosa/src/astronomy/ephemeris/satellites'
import type { EphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import { URANIAN_OPPOSITION_MAGNITUDE, URANIAN_ORBITAL_PERIOD, URANIAN_SYSTEM } from 'nebulosa/src/astronomy/ephemeris/uranian'
import { heliacalTransitions } from 'nebulosa/src/astronomy/events/heliacal'
import { marsCentralMeridian, marsSolarLongitude, marsYear } from 'nebulosa/src/astronomy/events/mars'
import { planetDiskView, type PlanetDiskPoint } from 'nebulosa/src/astronomy/events/planet.disk'
import { MARS_MODEL, MERCURY_MODEL, NEPTUNE_MODEL, PLUTO_MODEL, URANUS_MODEL, VENUS_MODEL } from 'nebulosa/src/astronomy/events/planet.models'
import { type PlanetModel, planetSystemState, retard, type SatelliteDiskState, type SatelliteEclipseState, type SkyBasis, skyBasis } from 'nebulosa/src/astronomy/events/satellites.geometry'
import { satelliteMoonView, satelliteSeparationMaxima } from 'nebulosa/src/astronomy/events/satellites.view'
import { type GeographicPosition, localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { precessionNutationMatrix, type Time, timeShift, timeToUnixMillis, toJulianEpoch } from 'nebulosa/src/astronomy/time/time'
import { DEG2RAD } from 'nebulosa/src/core/constants'
import { type Vec3, vecAngle, vecCross, vecDot, vecLength, vecMinus, vecNormalize } from 'nebulosa/src/math/linear-algebra/vec3'
import { normalizePI } from 'nebulosa/src/math/units/angle'
import type { PlanningBodyCode, PlanningSite } from './observingplanner.astronomy'
import { type KernelMoons, kernelMoonsAt, type KernelOrbitRequest, majorMoonOutline, moonFacts, type MoonOrbit } from './planetary.moons'
import { kernelReadiness, type PlanetaryFallbackReason, type PlanetaryKernels, type PlanetaryReadinessReport, type PlanetarySource, type SatelliteSourceConfig, toolkitTime, withSatelliteSource } from './planetary.source'
import { geographic } from './sky/ephemeris'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'

// Astronomy of the Planet Observing Planner: Mercury, Venus, Mars, Uranus, Neptune and Pluto at an instant (the apparent
// disk with its phase, pole and sub-points, the magnitude, and for Mars the central meridian and the season), the
// apparent view and orbits of their major moons (Phobos and Deimos; Miranda to Oberon; Triton; Charon) with their
// distance and osculating orbit, the other moons the kernels place at the instant (planetary.moons.ts), the moons'
// sampled tracks and greatest elongations over a period, and the apparition curves over months with the site's best
// observing altitude. Each planet is one entry of a typed registry that decides which parts exist: Mercury and Venus have
// no moons, only Mars has a central meridian and a season.
//
// Every computation takes all its states from one source chosen once with the shared orchestration of
// planetary.source.ts, per scope: a planet computation needs the Sun, the Earth and the planet, which any planetary kernel
// such as de440s holds (by the planet's centre when the set has it, else by its system barycentre, whose offset is under
// 0.01″ except Pluto's 0.09″); a moons computation needs the planet's centre and its moons, as in mar099s, ura182, nep097
// or plu060. Without them the analytical theories answer (VSOP87E, the Meeus Pluto theory, MARSSAT, GUST86 and the
// synchronous Triton and Charon), scope by scope, so a missing satellite kernel never degrades the planet's own answers.
// Everything is geocentric; a site only decides visibility. Times are Unix milliseconds (UTC), angles radians,
// distances AU.

// Version of the planet prediction model; changes whenever the meaning of a computed field changes.
export const PLANET_MODEL_VERSION = 1

// A body of the planner.
export type PlannerPlanet = 'mercury' | 'venus' | 'mars' | 'uranus' | 'neptune' | 'pluto'

// Every body of the planner, in order from the Sun.
export const PLANNER_PLANETS: readonly PlannerPlanet[] = ['mercury', 'venus', 'mars', 'uranus', 'neptune', 'pluto']

// A major moon of a planner body.
export type PlannerMoon = 'phobos' | 'deimos' | 'miranda' | 'ariel' | 'umbriel' | 'titania' | 'oberon' | 'triton' | 'charon'

// The bodies a computation needs: the planet (the Sun, the Earth and the planet) or the moons (those and the moons).
export type PlanetScope = 'planet' | 'moons'

// The analytical theories of a computation.
export interface AnalyticalPlanetSource {
	readonly kind: 'analytical'
	// Theory of the Sun, the Earth and the planet (the Meeus Pluto theory for the Pluto-Charon barycentre).
	readonly planetary: 'VSOP87E' | 'VSOP87E+Meeus'
	// Theory of the moons relative to the planet's centre; absent for a planet computation.
	readonly satellites?: 'MARSSAT' | 'GUST86' | 'synchronous'
}

// Source of the states of a computation.
export type PlanetSource = PlanetarySource<string, AnalyticalPlanetSource>

// Why the analytical theories were used instead of the kernels (see PlanetaryFallbackReason).
export type PlanetFallbackReason = PlanetaryFallbackReason

// Identity of a computed result: the model, the planet, the scope, its source, and the inputs that change it.
export interface PlanetSignature {
	// Version of the prediction model.
	readonly modelVersion: number
	readonly planet: PlannerPlanet
	// Bodies the computation needed.
	readonly scope: PlanetScope
	// Source of the states.
	readonly source: PlanetSource
	// Whether the ephemeris sources were offline.
	readonly offline: boolean
	// Generation of the kernel set the source was chosen from.
	readonly generation: number
}

// Live kernel snapshots of the SPICE Kernel Library.
export type PlanetKernels = PlanetaryKernels

// How the sub-Earth longitude of a planet is shown: west-positive (planetographic, Mars and Mercury), east-positive from
// the IAU prime meridian (Pluto, whose meridian faces Charon), or not at all (Venus, Uranus and Neptune, whose IAU
// meridians are not what an observer sees).
export type PlanetLongitudeConvention = 'west' | 'east' | 'none'

// The parts of the planner a planet has.
export interface PlanetFeatures {
	// Major moons, in orbital order; empty for Mercury and Venus.
	readonly moons: readonly PlannerMoon[]
	// Whether the central meridian is computed (Mars).
	readonly centralMeridian: boolean
	// Whether the season (Ls) and Mars Year are computed (Mars).
	readonly season: boolean
	// Whether the daylight observing window applies (Mercury and Venus).
	readonly daylight: boolean
	// How the sub-Earth longitude is shown.
	readonly longitude: PlanetLongitudeConvention
	// Ids of the SPICE Kernel Library catalog that supply the moons, best first; empty without moons.
	readonly moonKernels: readonly string[]
	// NAIF code of the planet as the Observing Planner names it.
	readonly code: PlanningBodyCode
}

// The planet's disk at an instant, in apparent equatorial radii and radians.
export interface PlanetDisk {
	// Apparent angular equatorial radius.
	readonly equatorialRadius: number
	// Apparent angular semi-minor axis of the outline, along the projected pole.
	readonly polarRadius: number
	// Position angle of the projected north pole, from the true celestial north toward the east, in (−π, π].
	readonly polePositionAngle: number
	// Position angle of the bright limb, the Sun's direction on the sky, in (−π, π].
	readonly brightLimbPositionAngle: number
	// Sunlit part of the disk: a closed polygon of [east, north] points in apparent equatorial radii; empty when nothing
	// lit faces the Earth.
	readonly illuminated: readonly PlanetDiskPoint[]
	// The visible half of the terminator, [east, north] points; empty at full or new phase.
	readonly terminator: readonly PlanetDiskPoint[]
	// Sky offset of the sub-solar point (east, north, in apparent equatorial radii; the sub-Earth point is the centre), and
	// whether it lies on the hemisphere facing the Earth.
	readonly subSolar: { readonly east: number; readonly north: number; readonly visible: boolean }
}

// What the planner shows of a planet at an instant.
export interface PlanetInfo {
	// Geocentric distance, AU.
	readonly distance: number
	// One-way light time, milliseconds.
	readonly lightTime: number
	// Heliocentric distance, AU.
	readonly sunDistance: number
	// Apparent visual magnitude; absent where the model is undefined.
	readonly magnitude?: number
	// Illuminated fraction of the disk, [0, 1].
	readonly illuminatedFraction: number
	// Phase angle, Sun-planet-Earth, [0, π].
	readonly phaseAngle: number
	// Geocentric elongation from the Sun, [0, π].
	readonly elongation: number
	// Whether the planet is east of the Sun (an evening object) rather than west.
	readonly east: boolean
	// Defect of illumination, angular.
	readonly defect: number
	// Planetographic latitude of the sub-Earth point.
	readonly subEarthLatitude: number
	// Planetocentric east longitude of the sub-Earth point from the IAU prime meridian, [0, TAU).
	readonly subEarthLongitude: number
	// Planetographic latitude of the sub-solar point.
	readonly subSolarLatitude: number
	// Planetocentric east longitude of the sub-solar point from the IAU prime meridian, [0, TAU).
	readonly subSolarLongitude: number
	// Central meridian, west longitude, [0, TAU) (Mars).
	readonly centralMeridian?: number
	// Change of the central meridian over one day, in (−π, π] (about −9.6° for Mars): the same meridian faces the Earth
	// that much later each day.
	readonly centralMeridianDailyDrift?: number
	// Rate of the central meridian, radians per day (about 350.9° for Mars).
	readonly centralMeridianRate?: number
	// Areocentric solar longitude Ls, [0, TAU) (Mars).
	readonly solarLongitude?: number
	// Mars Year in the Clancy et al. (2000) convention, and when it began, Unix milliseconds (Mars).
	readonly marsYear?: { readonly year: number; readonly start: number }
}

// Request of the state at an instant.
export interface PlanetStateRequest {
	readonly planet: PlannerPlanet
	// Observed instant, Unix milliseconds.
	readonly time: number
	// The kernel moons whose apparent orbits are sampled; none when absent.
	readonly kernelOrbits?: KernelOrbitRequest
	// NAIF code of the kernel moon selected in the view, whose return period is solved even without its orbit.
	readonly kernelMoon?: number
}

// A moon at an instant.
export interface PlanetMoonState {
	readonly moon: PlannerMoon
	// Sky offset from the planet's apparent centre toward the east, in apparent equatorial radii of the planet.
	readonly east: number
	// Sky offset toward the true celestial north, in apparent equatorial radii.
	readonly north: number
	// Line-of-sight distance in front of the planet's centre, in equatorial radii: positive toward the Earth.
	readonly depth: number
	// Apparent radius, in apparent equatorial radii of the planet.
	readonly radius: number
	// Angular separation from the planet's centre.
	readonly separation: number
	// Position angle from the planet's centre, from the true celestial north toward the east, in (−π, π].
	readonly positionAngle: number
	// Signed angular clearance of its limb from the planet's limb: negative when the disks overlap.
	readonly diskClearance: number
	readonly disk: SatelliteDiskState
	readonly eclipse: SatelliteEclipseState
	// Approximate apparent visual magnitude from its mean opposition magnitude, without a phase law.
	readonly magnitude: number
	// The apparent orbit over one revolution from the instant, closed, on the sky of the instant.
	readonly orbit: { readonly east: readonly number[]; readonly north: readonly number[]; readonly depth: readonly number[] }
	// Distance from the planet's centre at the planet's emission instant, AU.
	readonly distance: number
	// Osculating orbit about the planet's centre; absent when it cannot be evaluated.
	readonly elements?: MoonOrbit
}

// The moons of a planet at an instant, from one moons source.
export interface PlanetMoons {
	readonly moons: readonly PlanetMoonState[]
	// Ratio of the minor to the major axis of the outermost moon's apparent orbit, [0, 1]: near 1 when the orbits are seen
	// face-on, when a time-down chart of one axis misleads.
	readonly orbitRatio: number
	readonly signature: PlanetSignature
}

// A planet at an instant: its disk and information from a planet source and its moons from a moons source.
export interface PlanetState {
	readonly planet: PlannerPlanet
	// Observed instant, Unix milliseconds.
	readonly time: number
	readonly features: PlanetFeatures
	readonly disk: PlanetDisk
	readonly info: PlanetInfo
	readonly signature: PlanetSignature
	// The moons; absent for a planet without moons.
	readonly moons?: PlanetMoons
	// The other moons the enabled kernels place at the instant, from the kernels alone; absent for a planet without
	// moons or when the kernels cannot place the planet.
	readonly kernelMoons?: KernelMoons
}

// Milliseconds per day.
const DAY_MS = 86_400_000

// Half-width of the central difference of Mars's heliocentric velocity for Ls, days.
const MARS_VELOCITY_HALF_SPAN = 0.01

// Smallest Sun separation the daylight window may be asked for (radians, 10°): a safety floor under any requested limit.
export const MINIMUM_SUN_SEPARATION = 10 * DEG2RAD

// Default Sun separation of the daylight window (radians, 15°).
export const DEFAULT_SUN_SEPARATION = 15 * DEG2RAD

// The J2000 ecliptic pole in ICRF axes, which tells an evening (east) object from a morning (west) one.
const ECLIPTIC_POLE: Vec3 = [0, -0.397777155931913701597179975942, 0.917482062069181825744000384639]

// Everything a planet's entry is built from.
interface PlanetDefinition<B extends string, M extends B> {
	readonly name: PlannerPlanet
	readonly model: PlanetModel<B, M>
	readonly system: SatelliteSystem<B | 'sun' | 'earth', M>
	// NAIF code of the planet's system barycentre, which a planetary kernel always holds.
	readonly barycentre: number
	readonly planetary: AnalyticalPlanetSource['planetary']
	readonly satellites?: NonNullable<AnalyticalPlanetSource['satellites']>
	// Sidereal orbital period of each moon, days.
	readonly period: Readonly<Record<M, number>>
	// Mean opposition magnitude of each moon (JPL SSD).
	readonly opposition: Readonly<Record<M, number>>
	// Semi-major axis of the planet's orbit, AU (JPL approximate elements), which scales the opposition magnitudes.
	readonly semiMajorAxis: number
	// Longest span of a greatest-elongation listing of each moon, days, which keeps the fast moons' listings readable.
	readonly elongationDays: Readonly<Record<M, number>>
	readonly features: PlanetFeatures
	// Magnitude of the planet from the Sun-to-planet and Earth-to-planet vectors (AU) at an instant, or NaN.
	readonly magnitude: (sunToPlanet: Vec3, earthToPlanet: Vec3, phaseAngle: number, time: Time) => number
}

// The Sun, the Earth and a planet as a system without moons.
function planetOnly<P extends string>(planet: P, naif: number): SatelliteSystem<P | 'sun' | 'earth', never> {
	const bodies: (P | 'sun' | 'earth')[] = ['sun', 'earth', planet]
	const codes = { sun: 10, earth: 399, [planet]: naif } as Record<P | 'sun' | 'earth', number>
	const nodeStep = { sun: 1, earth: 1, [planet]: 1 } as Record<P | 'sun' | 'earth', number>
	return { planet, bodies, moons: [], naif: codes, nodeStep }
}

// A magnitude of the Mallama & Hilton model.
function mallama(planet: 'mercury' | 'venus' | 'mars' | 'uranus' | 'neptune') {
	return (sunToPlanet: Vec3, earthToPlanet: Vec3, _phase: number, time: Time) => planetMagnitude(planet, sunToPlanet, earthToPlanet, { year: toJulianEpoch(time) })
}

// The moon fields of a planet without moons; the semi-major axis is unused.
const NO_MOONS = { period: {}, opposition: {}, elongationDays: {}, semiMajorAxis: 1 } as const

// Mercury: the Mallama & Hilton magnitude, a daylight window, and the west sub-Earth longitude (its albedo features are
// faint but real).
const MERCURY: PlanetDefinition<'sun' | 'earth' | 'mercury', never> = {
	name: 'mercury',
	model: MERCURY_MODEL,
	system: planetOnly('mercury', 199),
	barycentre: 1,
	planetary: 'VSOP87E',
	...NO_MOONS,
	features: { moons: [], centralMeridian: false, season: false, daylight: true, longitude: 'west', moonKernels: [], code: '199' },
	magnitude: mallama('mercury'),
}

// Venus: the Mallama & Hilton magnitude and a daylight window; no longitude, since its IAU meridian is the surface's
// 243-day rotation, not the clouds' 4-day one.
const VENUS: PlanetDefinition<'sun' | 'earth' | 'venus', never> = {
	name: 'venus',
	model: VENUS_MODEL,
	system: planetOnly('venus', 299),
	barycentre: 2,
	planetary: 'VSOP87E',
	...NO_MOONS,
	features: { moons: [], centralMeridian: false, season: false, daylight: true, longitude: 'none', moonKernels: [], code: '299' },
	magnitude: mallama('venus'),
}

// Mars with Phobos and Deimos (MARSSAT, mar099s): the central meridian and the season.
const MARS: PlanetDefinition<(typeof MARTIAN_SYSTEM.bodies)[number], (typeof MARTIAN_SYSTEM.moons)[number]> = {
	name: 'mars',
	model: MARS_MODEL,
	system: MARTIAN_SYSTEM,
	barycentre: 4,
	planetary: 'VSOP87E',
	satellites: 'MARSSAT',
	period: MARTIAN_ORBITAL_PERIOD,
	opposition: MARTIAN_OPPOSITION_MAGNITUDE,
	semiMajorAxis: 1.52371034,
	elongationDays: { phobos: 31, deimos: 31 },
	features: { moons: ['phobos', 'deimos'], centralMeridian: true, season: true, daylight: false, longitude: 'west', moonKernels: ['mar099s', 'mar099'], code: '499' },
	magnitude: mallama('mars'),
}

// Uranus with its five major moons (GUST86, ura182); no longitude, its System III being magnetic.
const URANUS: PlanetDefinition<(typeof URANIAN_SYSTEM.bodies)[number], (typeof URANIAN_SYSTEM.moons)[number]> = {
	name: 'uranus',
	model: URANUS_MODEL,
	system: URANIAN_SYSTEM,
	barycentre: 7,
	planetary: 'VSOP87E',
	satellites: 'GUST86',
	period: URANIAN_ORBITAL_PERIOD,
	opposition: URANIAN_OPPOSITION_MAGNITUDE,
	semiMajorAxis: 19.18916464,
	elongationDays: { miranda: 120, ariel: 120, umbriel: 120, titania: 120, oberon: 120 },
	features: { moons: ['miranda', 'ariel', 'umbriel', 'titania', 'oberon'], centralMeridian: false, season: false, daylight: false, longitude: 'none', moonKernels: ['ura182', 'ura184-part-3'], code: '799' },
	magnitude: mallama('uranus'),
}

// Neptune with Triton (synchronous theory, nep097); no longitude, its System III being magnetic.
const NEPTUNE: PlanetDefinition<(typeof NEPTUNIAN_SYSTEM.bodies)[number], (typeof NEPTUNIAN_SYSTEM.moons)[number]> = {
	name: 'neptune',
	model: NEPTUNE_MODEL,
	system: NEPTUNIAN_SYSTEM,
	barycentre: 8,
	planetary: 'VSOP87E',
	satellites: 'synchronous',
	period: NEPTUNIAN_ORBITAL_PERIOD,
	opposition: NEPTUNIAN_OPPOSITION_MAGNITUDE,
	semiMajorAxis: 30.06992276,
	elongationDays: { triton: 120 },
	features: { moons: ['triton'], centralMeridian: false, season: false, daylight: false, longitude: 'none', moonKernels: ['nep097'], code: '899' },
	magnitude: mallama('neptune'),
}

// Pluto with Charon (synchronous theory, plu060): a linear phase law, and the east sub-Earth longitude from the
// sub-Charon prime meridian.
const PLUTO: PlanetDefinition<(typeof PLUTONIAN_SYSTEM.bodies)[number], (typeof PLUTONIAN_SYSTEM.moons)[number]> = {
	name: 'pluto',
	model: PLUTO_MODEL,
	system: PLUTONIAN_SYSTEM,
	barycentre: 9,
	planetary: 'VSOP87E+Meeus',
	satellites: 'synchronous',
	period: PLUTONIAN_ORBITAL_PERIOD,
	opposition: PLUTONIAN_OPPOSITION_MAGNITUDE,
	semiMajorAxis: 39.48211675,
	elongationDays: { charon: 120 },
	features: { moons: ['charon'], centralMeridian: false, season: false, daylight: false, longitude: 'east', moonKernels: ['plu060'], code: '999' },
	magnitude: (sunToPlanet, earthToPlanet, phase) => plutoMagnitude(vecLength(sunToPlanet), vecLength(earthToPlanet), phase),
}

// Request of the moon tracks over a range.
export interface PlanetTrackRequest {
	readonly planet: PlannerPlanet
	// First instant, Unix milliseconds.
	readonly start: number
	// Last instant, Unix milliseconds.
	readonly end: number
}

// One moon over a track, one value per sample.
export interface PlanetTrackMoon {
	// Sky offsets toward the east, in apparent equatorial radii of the planet.
	readonly east: readonly number[]
	// Sky offsets toward the true celestial north, in apparent equatorial radii.
	readonly north: readonly number[]
	// Line-of-sight distances in front of the planet's centre, in equatorial radii.
	readonly depth: readonly number[]
}

// Sampled tracks of the moons over a range: the exact geometry at each sample, for display and interpolation only.
export interface PlanetTrack {
	readonly planet: PlannerPlanet
	// First sample, Unix milliseconds.
	readonly start: number
	// Spacing of the samples, milliseconds: whole minutes, ten minutes over a 14-day period, so Phobos's 7.65-hour orbit is
	// smooth.
	readonly step: number
	// Instants of the samples, Unix milliseconds.
	readonly times: readonly number[]
	// Position angle of the planet's projected north pole at the middle of the range.
	readonly poleAngle: number
	// Each moon's samples.
	readonly moons: Readonly<Partial<Record<PlannerMoon, PlanetTrackMoon>>>
	readonly signature: PlanetSignature
}

// Request of the greatest elongations over a range.
export interface PlanetElongationsRequest {
	readonly planet: PlannerPlanet
	// First instant, Unix milliseconds.
	readonly start: number
	// End of the range, exclusive, Unix milliseconds.
	readonly end: number
}

// A greatest apparent separation of a moon from its planet: a true local maximum of the separation.
export interface PlanetElongation {
	readonly moon: PlannerMoon
	// Observed geocentric instant, Unix milliseconds.
	readonly time: number
	// Angular separation from the planet's centre.
	readonly separation: number
	// Position angle from the planet's centre, from the true celestial north toward the east, in (−π, π].
	readonly positionAngle: number
}

// Greatest elongations over a range.
export interface PlanetElongations {
	readonly planet: PlannerPlanet
	// First instant of the range, Unix milliseconds.
	readonly start: number
	// End of the range, exclusive, Unix milliseconds.
	readonly end: number
	// End of the listing of each moon, Unix milliseconds: the range's end, or earlier for a fast moon whose listing is
	// capped (31 days for Phobos and Deimos, 120 for the others).
	readonly until: Readonly<Partial<Record<PlannerMoon, number>>>
	// Maxima with their instant before their moon's `until`, chronologically.
	readonly elongations: readonly PlanetElongation[]
	readonly signature: PlanetSignature
}

// Request of the apparition curves over a range.
export interface PlanetApparitionRequest {
	readonly planet: PlannerPlanet
	// First sample, Unix milliseconds; the tool sends a local noon so each sample stands for one day and night.
	readonly start: number
	// End of the range, exclusive, Unix milliseconds; the tool asks for at most 24 months.
	readonly end: number
	// Site whose best observing altitude is computed; absent for the curves alone.
	readonly site?: PlanningSite
}

// A first or last naked-eye visibility of Mercury or Venus: the first or last evening it is seen setting after sunset,
// or the first or last morning it is seen rising before sunrise.
export type PlanetVisibilityPhaseKind = 'eveningFirst' | 'eveningLast' | 'morningFirst' | 'morningLast'

// A first or last visibility of the apparition (Mercury and Venus).
export interface PlanetHeliacalPhase {
	readonly kind: PlanetVisibilityPhaseKind
	// The planet's set (evening) or rise (morning) on the day, Unix milliseconds.
	readonly time: number
}

// The apparition curves over a range, one value per sample.
export interface PlanetApparition {
	readonly planet: PlannerPlanet
	readonly start: number
	readonly end: number
	// Spacing of the samples, milliseconds: one day for Mercury and Venus, whole days otherwise.
	readonly step: number
	// Instants of the samples, Unix milliseconds.
	readonly times: readonly number[]
	// Apparent equatorial diameter, radians.
	readonly diameter: readonly number[]
	// Apparent magnitude; null where the model is undefined.
	readonly magnitude: readonly (number | null)[]
	// Illuminated fraction.
	readonly illuminatedFraction: readonly number[]
	// Elongation from the Sun, signed: positive east of the Sun (evening), negative west (morning).
	readonly elongation: readonly number[]
	// The site's best observing altitude of each day: for Mercury and Venus the planet's altitude when the Sun is at −6°
	// on the side it is on (evening east of the Sun, morning west), otherwise its highest altitude while the Sun is at or
	// below −6°; null without a site, without such a twilight, or when the planet is never up in it. Geometric, radians.
	readonly bestAltitude: readonly (number | null)[]
	// First and last naked-eye visibility of Mercury or Venus at the site, the toolkit's heliacal transitions of the
	// evening set and the morning rise (the Sun at least the arc of vision below the horizon when the planet sets or
	// rises), with Ptolemy's arcs of 10° for Mercury and 5° for Venus; transitions at the range's ends are not reported.
	// Empty otherwise.
	readonly heliacal: readonly PlanetHeliacalPhase[]
	readonly signature: PlanetSignature
}

// A part of a period, Unix milliseconds.
export interface PlanetSpan {
	readonly start: number
	readonly end: number
}

// The central meridian of Mars at an instant.
export interface PlanetCentralMeridian {
	// Unix milliseconds.
	readonly time: number
	// West longitude, [0, TAU).
	readonly value: number
}

// A night of a site for a planet.
export interface PlanetSiteNight {
	// Civil date of the evening in the site's zone.
	readonly eveningDate: string
	// The night, from the Sun's upper transit to the next, Unix milliseconds.
	readonly start: number
	readonly end: number
	readonly sunset?: number
	readonly sunrise?: number
	// Twilight and night windows: the planet at or above 25° with the Sun at or below −6°.
	readonly twilight: readonly PlanetSpan[]
	// Daylight windows (Mercury and Venus): the planet at or above 25° and at least the Sun limit from the Sun, whatever
	// the Sun's altitude; never inside the limit.
	readonly daylight?: readonly PlanetSpan[]
	// The planet's upper transit in the night, Unix milliseconds, and its geometric altitude.
	readonly transit?: { readonly time: number; readonly altitude: number }
	// The central meridian over the twilight windows at the requested step, both ends included (Mars).
	readonly centralMeridians?: readonly PlanetCentralMeridian[]
}

// Request of the site windows over a period.
export interface PlanetWindowsRequest {
	readonly planet: PlannerPlanet
	readonly start: number
	readonly end: number
	readonly site: PlanningSite
	// Smallest Sun separation of the daylight windows, radians; never below MINIMUM_SUN_SEPARATION.
	readonly sunLimit?: number
	// Step of the central meridian table, minutes (Mars); 30 by default.
	readonly meridianStep?: number
}

// The site windows over a period.
export interface PlanetWindows {
	readonly planet: PlannerPlanet
	readonly start: number
	readonly end: number
	// The Sun limit applied to the daylight windows, radians; absent for a planet without them.
	readonly sunLimit?: number
	readonly nights: readonly PlanetSiteNight[]
	// Source of the central meridians (Mars); absent otherwise.
	readonly signature?: PlanetSignature
}

// Request of the kernel readiness over a range.
export interface PlanetSourceRequest {
	readonly planet: PlannerPlanet
	readonly start: number
	readonly end: number
}

// Readiness of the kernels for each scope over a range; moons absent for a planet without moons.
export interface PlanetSourceReport {
	readonly planet: PlanetaryReadinessReport<string>
	readonly moons?: PlanetaryReadinessReport<string>
}

// Result of a sourced computation without its signature.
type Sourced<T> = Omit<T, 'signature'> & { readonly sourced: { readonly source: PlanetSource; readonly snapshot: SpiceKernelSnapshot } }

// What the registry gives for each planet, with its system's types hidden behind closures.
export interface PlanetEntry {
	readonly name: PlannerPlanet
	readonly features: PlanetFeatures
	// The disk and information at an instant (planet scope) and the moons (moons scope).
	readonly state: (kernels: PlanetKernels, time: number, signal?: AbortSignal, kernelOrbits?: KernelOrbitRequest, kernelMoon?: number) => Promise<PlanetState>
	readonly track: (kernels: PlanetKernels, request: PlanetTrackRequest, signal?: AbortSignal) => Promise<Sourced<PlanetTrack>>
	readonly elongations: (kernels: PlanetKernels, request: PlanetElongationsRequest, signal?: AbortSignal) => Promise<Sourced<PlanetElongations>>
	readonly apparition: (kernels: PlanetKernels, request: PlanetApparitionRequest, signal?: AbortSignal) => Promise<Sourced<PlanetApparition>>
	// The central meridians at instants (Mars), from one planet source.
	readonly meridians: (kernels: PlanetKernels, times: readonly number[], signal?: AbortSignal) => Promise<{ readonly values: readonly number[]; readonly signature: PlanetSignature }>
	readonly source: (snapshot: SpiceKernelSnapshot, request: PlanetSourceRequest) => PlanetSourceReport
}

// Most samples of one moon in a track.
const TRACK_MAX_SAMPLES = 2017

// Shortest spacing of track samples, milliseconds (one minute).
const TRACK_MIN_STEP_MS = 60_000

// Samples of a track computed between two yields.
const TRACK_CHUNK_SAMPLES = 250

// Span of one chunk of the elongation search, milliseconds: 30 days.
const ELONGATION_CHUNK_MS = 30 * DAY_MS

// Most samples of an apparition other than Mercury's and Venus's, which are sampled daily.
const APPARITION_MAX_SAMPLES = 366

// Samples of an apparition computed between two yields.
const APPARITION_CHUNK_SAMPLES = 60

// Altitude of the Sun's centre that bounds the twilight of the apparition's best altitude (radians, −6°).
const TWILIGHT_SUN_ALTITUDE = -6 * DEG2RAD

// Step of the Sun altitude scan of a day of the apparition, days (one hour), refined by bisection.
const TWILIGHT_SCAN_DAYS = 1 / 24

// Step of the planet altitude samples in the dark part of a day of the apparition, days (twenty minutes).
const DARK_SCAN_DAYS = 1 / 72

// Arcus visionis of the heliacal phases, radians: the classical values of Ptolemy, 10° for Mercury and 5° for Venus.
const ARCUS_VISIONIS: Readonly<Partial<Record<PlannerPlanet, number>>> = { mercury: 10 * DEG2RAD, venus: 5 * DEG2RAD }

// Sky basis around a line of sight with a fixed true celestial pole (unit, ICRF): east toward increasing right
// ascension, north toward the pole.
function basisAround(truePole: Vec3, lineOfSight: Vec3): SkyBasis {
	const east = vecNormalize(vecCross(truePole, lineOfSight))
	return { east, north: vecCross(lineOfSight, east), lineOfSight }
}

// Sky offset of a planetocentric unit direction (ICRF) on the planet's surface, at the planet's apparent radius, and
// whether it faces the Earth.
function surfaceOffset(direction: Vec3, ratio: number, pole: Vec3, basis: SkyBasis) {
	// The surface point of the spheroid along the planetocentric direction, in equatorial radii.
	const along = vecDot(direction, pole)
	const across = Math.sqrt(Math.max(0, 1 - along * along))
	const scale = 1 / Math.sqrt(across * across + (along * along) / (ratio * ratio))
	const point: Vec3 = [direction[0] * scale, direction[1] * scale, direction[2] * scale]
	return { east: vecDot(point, basis.east), north: vecDot(point, basis.north), visible: vecDot(direction, basis.lineOfSight) < 0 }
}

// Builds the registry entry of a planet.
function planetEntry<B extends string, M extends B>(definition: PlanetDefinition<B, M>): PlanetEntry {
	type K = B | 'sun' | 'earth'
	type E = SatelliteEphemeris<K, M, AnalyticalPlanetSource | SpkSatelliteSource>
	const { name, model, system, features } = definition
	const planet = model.planet
	const moons = system.moons
	const centre = system.naif[planet]
	const planetBodies: readonly K[] = ['sun', 'earth', planet]
	const planetAnalytical: AnalyticalPlanetSource = { kind: 'analytical', planetary: definition.planetary }
	const moonsAnalytical: AnalyticalPlanetSource = { kind: 'analytical', planetary: definition.planetary, ...(definition.satellites && { satellites: definition.satellites }) }
	// The planet scope requires the barycentre, which every planetary kernel holds, and uses the centre when it can.
	const required = { ...system.naif, [planet]: definition.barycentre } as Readonly<Record<K, number>>

	// The ephemeris of a scope over a source, direct or interpolated on the system's nodes.
	const ephemerisOf =
		(scope: PlanetScope, interpolated: boolean) =>
		(source: EphemerisSource): E => {
			const naif = scope === 'moons' ? system.naif : ({ ...system.naif, [planet]: source.has(centre) ? centre : definition.barycentre } as Readonly<Record<K, number>>)
			const build = interpolated ? interpolatedSatelliteEphemeris : satelliteEphemeris
			return build({ ...system, naif }, source, scope === 'moons' ? moonsAnalytical : planetAnalytical)
		}

	const configs: Readonly<Record<PlanetScope, SatelliteSourceConfig<K, E, AnalyticalPlanetSource>>> = {
		planet: { naif: required, analyticalSource: planetAnalytical, ephemeris: ephemerisOf('planet', false) },
		moons: { naif: system.naif, analyticalSource: moonsAnalytical, ephemeris: ephemerisOf('moons', false) },
	}

	const bodiesOf = (scope: PlanetScope) => (scope === 'moons' ? system.bodies : planetBodies)
	// The planet as the kernel moons need it: its disk, its centre, its barycentre and the moons drawn as major.
	const kernelSystem = { model, centre, barycentre: definition.barycentre, major: moons.map((moon) => system.naif[moon]) }

	// Runs `count` chunks of a computation of `scope` on one source.
	const sourced = <T>(kernels: PlanetKernels, scope: PlanetScope, count: number, chunk: (ephemeris: E, index: number) => T, interpolated: boolean, signal?: AbortSignal) => withSatelliteSource(kernels, configs[scope], bodiesOf(scope), count, chunk, interpolated ? ephemerisOf(scope, true) : undefined, signal)

	const signatureOf = (scope: PlanetScope, source: PlanetSource, snapshot: SpiceKernelSnapshot): PlanetSignature => ({ modelVersion: PLANET_MODEL_VERSION, planet: name, scope, source, offline: snapshot.offline, generation: snapshot.generation })

	// Heliocentric position and velocity of the planet (AU, AU/day) at a time, by a central difference.
	const heliocentric = (ephemeris: E, time: Time): readonly [Vec3, Vec3] => {
		const helio = (t: Time) => vecMinus(ephemeris.position(planet, t), ephemeris.position('sun', t))
		const before = helio(timeShift(time, -MARS_VELOCITY_HALF_SPAN))
		const after = helio(timeShift(time, MARS_VELOCITY_HALF_SPAN))
		const k = 1 / (2 * MARS_VELOCITY_HALF_SPAN)
		return [helio(time), [(after[0] - before[0]) * k, (after[1] - before[1]) * k, (after[2] - before[2]) * k]]
	}

	// Ls of Mars at a time.
	const solarLongitudeOf = (ephemeris: E) => (time: Time) => {
		const [position, velocity] = heliocentric(ephemeris, time)
		return marsSolarLongitude(time, position, velocity)
	}

	// Central meridian of Mars at an observed instant, from the retarded planet.
	const meridianAt = (ephemeris: E, time: Time) => {
		const state = planetSystemState(model, ephemeris, time)
		return marsCentralMeridian(state.time, vecMinus(state.earth, state.planet))
	}

	// The disk and information at an instant.
	const diskAt = (ephemeris: E, time: number): { readonly disk: PlanetDisk; readonly info: PlanetInfo } => {
		const t = toolkitTime(time)
		const view = planetDiskView(model, ephemeris, t)
		const magnitude = definition.magnitude(view.sunToPlanet, view.earthToPlanet, view.phaseAngle, t)
		const toSun = vecNormalize(vecMinus(view.state.sun, view.state.planet))
		const ratio = model.polarRadius / model.equatorialRadius
		const sunSeen = vecMinus(retard(ephemeris, 'sun', view.state.earth, view.state.time).position, view.state.earth)
		const disk: PlanetDisk = {
			equatorialRadius: view.equatorialRadius,
			polarRadius: view.polarRadius,
			polePositionAngle: view.polePositionAngle,
			brightLimbPositionAngle: view.brightLimbPositionAngle,
			illuminated: view.illuminated,
			terminator: view.terminator,
			subSolar: surfaceOffset(toSun, ratio, view.state.pole, view.basis),
		}
		let info: PlanetInfo = {
			distance: view.distance,
			lightTime: view.lightTime * DAY_MS,
			sunDistance: view.sunDistance,
			...(Number.isFinite(magnitude) && { magnitude }),
			illuminatedFraction: view.illuminatedFraction,
			phaseAngle: view.phaseAngle,
			elongation: view.elongation,
			east: vecDot(vecCross(sunSeen, view.state.lineOfSight), ECLIPTIC_POLE) > 0,
			defect: view.defect,
			subEarthLatitude: view.subEarthGraphicLatitude,
			subEarthLongitude: view.subEarth.longitude,
			subSolarLatitude: view.subSolarGraphicLatitude,
			subSolarLongitude: view.subSolar.longitude,
		}

		if (features.centralMeridian) {
			const now = marsCentralMeridian(view.state.time, vecMinus(view.state.earth, view.state.planet))
			const later = meridianAt(ephemeris, timeShift(t, 1))
			const drift = normalizePI(later - now)
			info = { ...info, centralMeridian: now, centralMeridianDailyDrift: drift, centralMeridianRate: 2 * Math.PI + drift }
		}

		if (features.season) {
			const solarLongitudeAt = solarLongitudeOf(ephemeris)
			const year = marsYear(t, solarLongitudeAt)
			info = { ...info, solarLongitude: solarLongitudeAt(view.state.emissionTime), ...(year && { marsYear: { year: year.year, start: timeToUnixMillis(year.start) } }) }
		}

		return { disk, info }
	}

	// The moons at an instant, with their apparent orbits.
	const moonsAt = (ephemeris: E, time: number): Omit<PlanetMoons, 'signature'> => {
		const t = toolkitTime(time)
		const state = planetSystemState(model, ephemeris, t)
		const basis = skyBasis(state.time, state.lineOfSight)
		let orbitRatio = 0

		const states = moons.map((moon): PlanetMoonState => {
			const view = satelliteMoonView(model, ephemeris, state, basis, moon)
			const orbit = majorMoonOutline(model, ephemeris, state, basis, moon, definition.period[moon], definition.barycentre)
			const position = ephemeris.position(moon, state.emissionTime)
			const magnitude = satelliteMagnitude(definition.opposition[moon], definition.semiMajorAxis, vecLength(vecMinus(position, state.sun)), vecLength(vecMinus(position, state.earth)))
			// The axes of the apparent orbit: its largest and smallest extents from the planet.
			let major = 0
			let minor = Number.POSITIVE_INFINITY
			for (let k = 0; k < orbit.east.length; k++) {
				const r = Math.hypot(orbit.east[k], orbit.north[k])
				major = Math.max(major, r)
				minor = Math.min(minor, r)
			}
			orbitRatio = major > 0 ? minor / major : 0
			const { east, north, depth, radius, separation, positionAngle, diskClearance, disk, eclipse } = view
			const facts = moonFacts(ephemeris.position, moon as K, planet, state.emissionTime, definition.barycentre, state.pole)
			return { moon: moon as PlannerMoon, east, north, depth, radius, separation, positionAngle, diskClearance, disk, eclipse, magnitude, orbit, ...facts }
		})

		return { moons: states, orbitRatio }
	}

	return {
		name,
		features,

		async state(kernels, time, signal, kernelOrbits, kernelMoon) {
			const planetAnswer = await sourced(kernels, 'planet', 1, (ephemeris) => diskAt(ephemeris, time), false, signal)
			const { disk, info } = planetAnswer.results[0]
			let moonsAnswer: PlanetMoons | undefined
			let kernelMoons: KernelMoons | undefined

			if (moons.length > 0) {
				const answer = await sourced(kernels, 'moons', 1, (ephemeris) => moonsAt(ephemeris, time), false, signal)
				moonsAnswer = { ...answer.results[0], signature: signatureOf('moons', answer.source, answer.snapshot) }
				kernelMoons = kernelMoonsAt(kernels.current(), kernelSystem, time, kernelOrbits, kernelMoon)
			}

			return { planet: name, time, features, disk, info, signature: signatureOf('planet', planetAnswer.source, planetAnswer.snapshot), ...(moonsAnswer && { moons: moonsAnswer }), ...(kernelMoons && { kernelMoons }) }
		},

		async track(kernels, { start, end }, signal) {
			const step = Math.max(TRACK_MIN_STEP_MS, Math.ceil((end - start) / (TRACK_MAX_SAMPLES - 1) / TRACK_MIN_STEP_MS) * TRACK_MIN_STEP_MS)
			const times: number[] = []
			for (let time = start; time <= end; time += step) times.push(time)
			const middle = toolkitTime((start + end) / 2)
			const pnm = precessionNutationMatrix(middle)
			const truePole: Vec3 = [pnm[6], pnm[7], pnm[8]]
			const chunks = Math.max(1, Math.ceil(times.length / TRACK_CHUNK_SAMPLES))
			let poleAngle = 0

			const { results, source, snapshot } = await sourced(
				kernels,
				'moons',
				chunks,
				(ephemeris, i) => {
					if (i === 0) {
						const state = planetSystemState(model, ephemeris, middle)
						const basis = basisAround(truePole, state.lineOfSight)
						poleAngle = Math.atan2(vecDot(state.pole, basis.east), vecDot(state.pole, basis.north))
					}

					const out = moons.map(() => ({ east: [] as number[], north: [] as number[], depth: [] as number[] }))

					for (const time of times.slice(i * TRACK_CHUNK_SAMPLES, (i + 1) * TRACK_CHUNK_SAMPLES)) {
						const state = planetSystemState(model, ephemeris, toolkitTime(time))
						const basis = basisAround(truePole, state.lineOfSight)

						for (let m = 0; m < moons.length; m++) {
							const view = satelliteMoonView(model, ephemeris, state, basis, moons[m])
							out[m].east.push(view.east)
							out[m].north.push(view.north)
							out[m].depth.push(view.depth)
						}
					}

					return out
				},
				true,
				signal,
			)

			const tracks: Partial<Record<PlannerMoon, PlanetTrackMoon>> = {}

			for (let m = 0; m < moons.length; m++) {
				const east: number[] = []
				const north: number[] = []
				const depth: number[] = []

				for (const result of results) {
					for (let k = 0; k < result[m].east.length; k++) {
						east.push(result[m].east[k])
						north.push(result[m].north[k])
						depth.push(result[m].depth[k])
					}
				}

				tracks[moons[m] as PlannerMoon] = { east, north, depth }
			}

			return { planet: name, start, step, times, poleAngle, moons: tracks, sourced: { source, snapshot } }
		},

		async elongations(kernels, { start, end }, signal) {
			const until: Partial<Record<PlannerMoon, number>> = {}
			for (const moon of moons) until[moon as PlannerMoon] = Math.min(end, start + definition.elongationDays[moon] * DAY_MS)
			const last = Math.max(start, ...Object.values(until).map(Number))
			const count = Math.max(1, Math.ceil((last - start) / ELONGATION_CHUNK_MS))

			const chunk = (ephemeris: E, i: number) => {
				const from = start + i * ELONGATION_CHUNK_MS
				const out: PlanetElongation[] = []

				for (const moon of moons) {
					const to = Math.min(until[moon as PlannerMoon]!, from + ELONGATION_CHUNK_MS)
					if (to <= from) continue

					for (const maximum of satelliteSeparationMaxima(model, ephemeris, toolkitTime(from), toolkitTime(to), [moon], definition.period)) {
						out.push({ moon: moon as PlannerMoon, time: timeToUnixMillis(maximum.time), separation: maximum.separation, positionAngle: maximum.positionAngle })
					}
				}

				return out
			}

			const { results, source, snapshot } = await sourced(kernels, 'moons', count, chunk, true, signal)
			const elongations = results.flat().sort((a, b) => a.time - b.time)
			return { planet: name, start, end, until, elongations, sourced: { source, snapshot } }
		},

		async apparition(kernels, { start, end, site }, signal) {
			const daily = features.daylight
			const span = Math.max(0, end - start)
			const step = daily ? DAY_MS : Math.max(DAY_MS, Math.ceil(span / APPARITION_MAX_SAMPLES / DAY_MS) * DAY_MS)
			const times: number[] = []
			for (let time = start; time < end; time += step) times.push(time)
			const location = site && geographic(site)
			const heliacal: PlanetHeliacalPhase[] = []
			const chunks = Math.max(1, Math.ceil(times.length / APPARITION_CHUNK_SAMPLES))

			const { results, source, snapshot } = await sourced(
				kernels,
				'planet',
				chunks,
				(ephemeris, i) => {
					// Geocentric directions of the planet and the Sun, each retarded for its light time (AU, ICRF).
					const directionOf =
						(body: K): PositionOverTime =>
						(t) => {
							const earth = ephemeris.position('earth', t)
							return vecMinus(retard(ephemeris, body, earth, t).position, earth)
						}
					const planetAt = directionOf(planet)
					const sunAt = directionOf('sun')
					const out = { diameter: [] as number[], magnitude: [] as (number | null)[], illuminatedFraction: [] as number[], elongation: [] as number[], bestAltitude: [] as (number | null)[] }

					for (const time of times.slice(i * APPARITION_CHUNK_SAMPLES, (i + 1) * APPARITION_CHUNK_SAMPLES)) {
						const t = toolkitTime(time)
						const state = planetSystemState(model, ephemeris, t)
						const sunSeen = sunAt(state.time)
						const toSun = vecMinus(state.sun, state.planet)
						const toEarth = vecMinus(state.earth, state.planet)
						const phase = vecAngle(toSun, toEarth)
						const magnitude = definition.magnitude(vecMinus(state.planet, state.sun), vecMinus(state.planet, state.earth), phase, t)
						const elongation = vecAngle(sunSeen, state.lineOfSight)
						const east = vecDot(vecCross(sunSeen, state.lineOfSight), ECLIPTIC_POLE) > 0
						out.diameter.push(2 * Math.atan(model.equatorialRadius / state.distance))
						out.magnitude.push(Number.isFinite(magnitude) ? magnitude : null)
						out.illuminatedFraction.push((1 + Math.cos(phase)) / 2)
						out.elongation.push(east ? elongation : -elongation)
						out.bestAltitude.push(location ? bestAltitude(siteDay(planetAt, sunAt, location, t), daily ? (east ? 'evening' : 'morning') : 'dark') : null)
					}

					const arc = ARCUS_VISIONIS[name]

					if (i === 0 && location && arc !== undefined) {
						heliacal.length = 0

						for (const e of heliacalTransitions(planetAt, sunAt, location, toolkitTime(start), toolkitTime(end), { arcusVisionis: arc })) {
							if (e.crossing === 'set' && e.twilight === 'evening') heliacal.push({ kind: e.transition === 'first' ? 'eveningFirst' : 'eveningLast', time: timeToUnixMillis(e.time) })
							else if (e.crossing === 'rise' && e.twilight === 'morning') heliacal.push({ kind: e.transition === 'first' ? 'morningFirst' : 'morningLast', time: timeToUnixMillis(e.time) })
						}
					}

					return out
				},
				true,
				signal,
			)

			const merged = { diameter: [] as number[], magnitude: [] as (number | null)[], illuminatedFraction: [] as number[], elongation: [] as number[], bestAltitude: [] as (number | null)[] }

			for (const result of results) {
				for (let k = 0; k < result.diameter.length; k++) {
					merged.diameter.push(result.diameter[k])
					merged.magnitude.push(result.magnitude[k])
					merged.illuminatedFraction.push(result.illuminatedFraction[k])
					merged.elongation.push(result.elongation[k])
					merged.bestAltitude.push(result.bestAltitude[k])
				}
			}

			return { planet: name, start, end, step, times, ...merged, heliacal, sourced: { source, snapshot } }
		},

		async meridians(kernels, times, signal) {
			const { results, source, snapshot } = await sourced(kernels, 'planet', 1, (ephemeris) => times.map((time) => meridianAt(ephemeris, toolkitTime(time))), false, signal)
			return { values: results[0], signature: signatureOf('planet', source, snapshot) }
		},

		source(snapshot, { start, end }) {
			const planetReport = kernelReadiness(configs.planet, planetBodies, snapshot, start, end) as PlanetaryReadinessReport<string>
			if (moons.length === 0) return { planet: planetReport }
			return { planet: planetReport, moons: kernelReadiness(configs.moons, system.bodies, snapshot, start, end) }
		},
	}
}

// Local sidereal rate, radians per day of mean solar time.
const SIDEREAL_RATE = 2 * Math.PI * 1.00273790935

// A body's apparent place of date over one day: its right ascension and declination at the start and their change over
// the day, interpolated linearly in between (the Sun and Mercury, the fastest, curve by well under 0.01° in a day).
interface DayTrack {
	readonly rightAscension: number
	readonly declination: number
	readonly rightAscensionRate: number
	readonly declinationRate: number
}

// The track of a body over the day from `time` (J2000 geocentric directions, of date after precession and nutation).
function dayTrack(directionAt: PositionOverTime, time: Time): DayTrack {
	const end = timeShift(time, 1)
	const [ra0, dec0] = equatorial(directionAt(time))
	const [ra1, dec1] = equatorial(directionAt(end))
	const [rightAscension, declination] = equatorialFromJ2000(ra0, dec0, time)
	const [endRightAscension, endDeclination] = equatorialFromJ2000(ra1, dec1, end)
	return { rightAscension, declination, rightAscensionRate: normalizePI(endRightAscension - rightAscension), declinationRate: endDeclination - declination }
}

// Geometric altitude of a body on its day track at `x` days after the start, from the local sidereal time at the start
// and the site's latitude.
function trackAltitude(track: DayTrack, siderealTime: number, latitude: number, x: number) {
	const declination = track.declination + track.declinationRate * x
	const hourAngle = siderealTime + SIDEREAL_RATE * x - (track.rightAscension + track.rightAscensionRate * x)
	return Math.asin(Math.max(-1, Math.min(1, Math.sin(latitude) * Math.sin(declination) + Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle))))
}

// The point in [from, to] (days) where a monotonic altitude crosses `altitude`, by bisection.
function bisect(altitudeAt: (x: number) => number, from: number, to: number, altitude: number) {
	let low = from
	let high = to
	const rising = altitudeAt(to) > altitudeAt(from)

	for (let i = 0; i < 20; i++) {
		const middle = (low + high) / 2
		if (altitudeAt(middle) > altitude === rising) high = middle
		else low = middle
	}

	return (low + high) / 2
}

// The Sun and a planet over the day from a local noon at a site, as altitudes at days after it, with the Sun's crossings
// of −6°.
interface SiteDay {
	// Geometric altitude of the Sun's centre at x days after the start, radians.
	readonly sun: (x: number) => number
	// Geometric altitude of the planet at x days after the start, radians.
	readonly planet: (x: number) => number
	// Days after the start at which the Sun sets through −6°, in order.
	readonly dusk: readonly number[]
	// Days after the start at which the Sun rises through −6°, in order.
	readonly dawn: readonly number[]
	// Whether the Sun is at or below −6° at the start.
	readonly darkAtStart: boolean
}

// Prepares the day from `time` (a local noon) at a site from the bodies' day tracks, within a few hundredths of a degree.
function siteDay(planetAt: PositionOverTime, sunAt: PositionOverTime, location: GeographicPosition, time: Time): SiteDay {
	const siderealTime = localSiderealTime(time, location, false)
	const sunTrack = dayTrack(sunAt, time)
	const planetTrack = dayTrack(planetAt, time)
	const sun = (x: number) => trackAltitude(sunTrack, siderealTime, location.latitude, x)
	const planet = (x: number) => trackAltitude(planetTrack, siderealTime, location.latitude, x)
	const { falling: dusk, rising: dawn } = crossings(sun, TWILIGHT_SUN_ALTITUDE)
	return { sun, planet, dusk, dawn, darkAtStart: sun(0) <= TWILIGHT_SUN_ALTITUDE }
}

// The points of the day (days after its start) where an altitude falls and rises through `altitude`, scanned hourly and
// refined by bisection.
function crossings(altitudeAt: (x: number) => number, altitude: number) {
	const steps = Math.round(1 / TWILIGHT_SCAN_DAYS)
	const falling: number[] = []
	const rising: number[] = []
	let previous = altitudeAt(0) - altitude

	for (let k = 1; k <= steps; k++) {
		const current = altitudeAt(k * TWILIGHT_SCAN_DAYS) - altitude
		if (previous > 0 && current <= 0) falling.push(bisect(altitudeAt, (k - 1) * TWILIGHT_SCAN_DAYS, k * TWILIGHT_SCAN_DAYS, altitude))
		else if (previous <= 0 && current > 0) rising.push(bisect(altitudeAt, (k - 1) * TWILIGHT_SCAN_DAYS, k * TWILIGHT_SCAN_DAYS, altitude))
		previous = current
	}

	return { falling, rising }
}

// The best observing altitude of a planet over a day at a site: for 'evening' and 'morning' its altitude when the Sun
// first sets through −6° or last rises through it; for 'dark' its highest altitude while the Sun is at or below −6°.
// Null when the Sun never crosses −6° that way, or when the planet stays below the horizon then. Radians.
function bestAltitude(day: SiteDay, side: 'evening' | 'morning' | 'dark'): number | null {
	const visible = (altitude: number) => (altitude > 0 ? altitude : null)
	if (side === 'evening') return day.dusk.length > 0 ? visible(day.planet(day.dusk[0])) : null
	if (side === 'morning') return day.dawn.length > 0 ? visible(day.planet(day.dawn.at(-1)!)) : null

	// The dark parts of the day: from each dusk to the next dawn (or the day's end), and from the start to the first dawn
	// when the Sun is already down at noon (polar nights).
	const spans: [number, number][] = []
	if (day.darkAtStart) spans.push([0, day.dawn[0] ?? 1])
	for (const d of day.dusk) spans.push([d, day.dawn.find((e) => e > d) ?? 1])
	let best = Number.NEGATIVE_INFINITY

	for (const [from, to] of spans) {
		for (let x = from; x < to; x += DARK_SCAN_DAYS) best = Math.max(best, day.planet(x))
		best = Math.max(best, day.planet(to))
	}

	return Number.isFinite(best) ? visible(best) : null
}

// The registry of the planner: each planet's entry.
export const PLANET_ENTRIES: Readonly<Record<PlannerPlanet, PlanetEntry>> = {
	mercury: planetEntry(MERCURY),
	venus: planetEntry(VENUS),
	mars: planetEntry(MARS),
	uranus: planetEntry(URANUS),
	neptune: planetEntry(NEPTUNE),
	pluto: planetEntry(PLUTO),
}
