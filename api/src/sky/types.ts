import type { EphemerisMode, SkyEvents, SkyObserver, SkyPosition } from './ephemeris'

// Contracts of the sky API shared with the web client: object identity, search results, catalog details,
// and the columnar data the star map renders. Angles are radians, times Unix milliseconds (UTC), and
// distances AU unless a name says otherwise.

// Horizons command of each major solar-system body the API knows: the Sun (10), the Moon (301), the
// planets (199 to 899), and Pluto (999).
export type SolarSystemBodyCode = '10' | '301' | '199' | '299' | '499' | '599' | '699' | '799' | '899' | '999'

// Stable identity of an object, independent of where it was found and of its time-dependent position.
export type SkyObjectRef =
	// Star or deep-sky object of the sky catalog, by its catalog id.
	| { readonly kind: 'catalog'; readonly id: number }
	// Sun, Moon, planet, or Pluto.
	| { readonly kind: 'body'; readonly code: SolarSystemBodyCode }
	// Asteroid or comet of the JPL Small-Body Database, by its SPK-ID, with the designation shown for it.
	| { readonly kind: 'minorBody'; readonly spkId: string; readonly designation: string }
	// Natural satellite of a planet or a dwarf planet other than the Earth's Moon, by its NAIF code, such as 501 for Io or
	// 55501 for S/2003 J 2.
	| { readonly kind: 'naturalSatellite'; readonly naif: number }
	// IAU constellation, by its upper-case code such as "ORI", located at its label.
	| { readonly kind: 'constellation'; readonly code: string }
	// Artificial satellite of the satellite catalog, by its NORAD catalog number as canonical decimal digits.
	| { readonly kind: 'satellite'; readonly noradId: string }
	// Radiant of a meteor shower of the Meteor Showers catalog, by its shower id ('iau:4'): a direction, never a target.
	| { readonly kind: 'meteorShower'; readonly id: string }
	// Fixed point of the sky, such as the Sky point clicked on an empty part of the map: right ascension in [0, 2π) and
	// declination in [−π/2, π/2] at J2000 (ICRS), radians, located like a catalog object without proper motion.
	| { readonly kind: 'coordinates'; readonly rightAscension: number; readonly declination: number }

// Group an object belongs to in search results and in the inspector.
export type SkyObjectCategory = 'star' | 'deepSky' | 'solarSystem' | 'naturalSatellite' | 'minorBody' | 'constellation' | 'satellite' | 'meteorShower'

// Object matched by a search.
export interface SkySearchResult {
	// Identity of the object.
	readonly ref: SkyObjectRef
	// Display name: the proper name or the preferred designation.
	readonly name: string
	// Other designations, most relevant first.
	readonly designations: readonly string[]
	// Group of the object.
	readonly category: SkyObjectCategory
	// Object type, such as "Galaxy" or "Planet".
	readonly typeName: string
	// Visual magnitude; absent when unknown.
	readonly magnitude?: number
	// IAU abbreviation of the constellation the catalog position lies in; absent for moving objects.
	readonly constellation?: string
}

// Broad class of a catalog object for filtering: galaxies (and their clusters and parts), nebulae (emission,
// reflection, planetary, dark, supernova remnants, and the like), star clusters and associations, stars, and
// everything else (quasars, blazars, young stellar objects, unknown types, and the like).
export type SkyCatalogClass = 'galaxy' | 'nebula' | 'cluster' | 'star' | 'other'

// Filtered, paged listing of the sky catalog. Every field is optional; an empty query lists the whole catalog.
export interface SkyCatalogQuery {
	// Text matched against the designations ("M 31", "HIP 32349") and the proper names (anywhere in the name).
	readonly text?: string
	// Classes to list; empty or absent lists every class.
	readonly classes?: readonly SkyCatalogClass[]
	// Upper-case IAU constellation code, such as "ORI".
	readonly constellation?: string
	// Brightest visual magnitude listed.
	readonly minimumMagnitude?: number
	// Faintest visual magnitude listed.
	readonly maximumMagnitude?: number
	// Whether objects without a magnitude are listed (after every object with one); true when absent.
	readonly includeUnknownMagnitude?: boolean
	// Smallest apparent major axis, in radians; objects without a size are left out when set.
	readonly minimumSize?: number
	// Largest apparent major axis, in radians; objects without a size are left out when set.
	readonly maximumSize?: number
	// Cursor of the page, the nextCursor of the previous one; absent for the first page.
	readonly cursor?: string
	// Most entries of the page, 1 to MAX_CATALOG_PAGE; 50 when absent.
	readonly limit?: number
}

// Object of a catalog listing.
export interface SkyCatalogEntry {
	// Identity of the object.
	readonly ref: { readonly kind: 'catalog'; readonly id: number }
	// Display name.
	readonly name: string
	// Other designations, most relevant first (at most three).
	readonly designations: readonly string[]
	// Group of the object.
	readonly category: 'star' | 'deepSky'
	// Broad class of the object.
	readonly class: SkyCatalogClass
	// Object type, such as "Galaxy".
	readonly typeName: string
	// IAU abbreviation of the constellation, such as "And".
	readonly constellation?: string
	// Visual magnitude; absent when unknown.
	readonly magnitude?: number
	// Apparent major axis in radians; absent when unknown.
	readonly majorAxis?: number
	// Apparent minor axis in radians; absent when unknown.
	readonly minorAxis?: number
	// Right ascension at J2000 in radians.
	readonly rightAscension: number
	// Declination at J2000 in radians.
	readonly declination: number
	// Proper motion dα/dt in radians per Julian year.
	readonly pmRA: number
	// Proper motion in declination in radians per Julian year.
	readonly pmDEC: number
}

// One page of a catalog listing, ordered by magnitude (unknown last) then id.
export interface SkyCatalogPage {
	// Entries of the page.
	readonly entries: readonly SkyCatalogEntry[]
	// Number of objects matching the query over every page.
	readonly total: number
	// Cursor of the next page; absent on the last one.
	readonly nextCursor?: string
}

// Catalog data of a star or deep-sky object. Coordinates are J2000 catalog values, never positions of date.
export interface SkyCatalogObject {
	// Catalog id.
	readonly id: number
	// Group of the object.
	readonly category: 'star' | 'deepSky'
	// Stellarium object type (StellariumObjectType).
	readonly type: number
	// Object type, such as "Open Star Cluster".
	readonly typeName: string
	// Display name.
	readonly name: string
	// Every other designation, most relevant first.
	readonly designations: readonly string[]
	// Right ascension at J2000 in radians.
	readonly rightAscension: number
	// Declination at J2000 in radians.
	readonly declination: number
	// Visual magnitude; absent when unknown.
	readonly magnitude?: number
	// B-V color index in magnitudes; absent when unknown.
	readonly bv?: number
	// Proper motion dα/dt in radians per Julian year.
	readonly pmRA: number
	// Proper motion in declination in radians per Julian year.
	readonly pmDEC: number
	// Distance in AU; absent when unknown.
	readonly distance?: number
	// Radial velocity in AU per day, positive receding.
	readonly rv: number
	// IAU abbreviation of the constellation, such as "CMa".
	readonly constellation: string
	// Full constellation name, such as "Canis Major".
	readonly constellationName: string
	// Spectral type of stars or morphological type of deep-sky objects; absent when unknown.
	readonly classification?: string
	// Apparent major axis in radians; absent when unknown.
	readonly majorAxis?: number
	// Apparent minor axis in radians; absent when unknown.
	readonly minorAxis?: number
	// Position angle of the major axis in radians, from north through east; absent when unknown.
	readonly orientation?: number
}

// Stars to render, as parallel arrays, at their J2000 catalog positions with their proper motion: independent of any
// instant, as the map moves and precesses them to the true equator and equinox of the instant it shows.
export interface SkyStarData {
	// Catalog id of each star.
	readonly ids: readonly number[]
	// Proper name of each star; empty when it has none.
	readonly names: readonly string[]
	// Preferred catalog designation of each star (Bayer, Flamsteed, HIP, HD, or HR); empty when it has none.
	readonly designations: readonly string[]
	// J2000 (ICRS) right ascension of each star at epoch J2000, in radians.
	readonly ra: readonly number[]
	// J2000 declination of each star at epoch J2000, in radians.
	readonly dec: readonly number[]
	// Proper motion dα/dt of each star in milliarcseconds of right ascension per Julian year (not multiplied by cos δ).
	readonly pmRA: readonly number[]
	// Proper motion in declination of each star in milliarcseconds per Julian year.
	readonly pmDEC: readonly number[]
	// Visual magnitude of each star.
	readonly mag: readonly number[]
	// B-V color index of each star in magnitudes; 0.65 when unknown.
	readonly bv: readonly number[]
}

// Deep-sky objects to render, as parallel arrays, at their J2000 positions, which the map precesses.
export interface SkyDeepSkyData {
	// Catalog id of each object.
	readonly ids: readonly number[]
	// Display name of each object.
	readonly names: readonly string[]
	// Stellarium object type of each object.
	readonly types: readonly number[]
	// J2000 (ICRS) right ascension of each object in radians.
	readonly ra: readonly number[]
	// J2000 declination of each object in radians.
	readonly dec: readonly number[]
	// Visual magnitude of each object; null when unknown.
	readonly mag: readonly (number | null)[]
	// Apparent major axis of each object in arcminutes; 0 when unknown.
	readonly size: readonly number[]
	// Name of each Stellarium object type, indexed by type.
	readonly typeNames: readonly string[]
}

// Constellation figures, boundaries, and labels. Vertices are J2000 [right ascension, declination] in radians, which the
// map precesses.
export interface SkyConstellations {
	// Stick-figure polylines.
	readonly lines: readonly (readonly (readonly [number, number])[])[]
	// Boundary polylines.
	readonly boundaries: readonly (readonly (readonly [number, number])[])[]
	// Labels at the constellation centers, with the upper-case IAU code of their constellation (empty when
	// unknown).
	readonly labels: readonly { readonly name: string; readonly code: string; readonly rightAscension: number; readonly declination: number }[]
}

// Orbital element or physical parameter of a minor body, as published by SBDB.
export interface MinorBodyParameter {
	// SBDB parameter name, such as "e" or "H".
	readonly name: string
	// Human-readable title, such as "eccentricity".
	readonly title: string
	// Value as published.
	readonly value: string
	// Units of the value, when it has any.
	readonly units?: string
}

// Asteroid or comet of the JPL Small-Body Database.
export interface MinorBody {
	// SPK-ID, the stable identity of the body.
	readonly spkId: string
	// Primary designation, such as "1" or "1P".
	readonly designation: string
	// Full name, such as "1 Ceres (A801 AA)".
	readonly name: string
	// Kind of body.
	readonly kind: 'asteroid' | 'comet'
	// Whether the body is numbered.
	readonly numbered: boolean
	// Whether it is a near-Earth object.
	readonly neo: boolean
	// Whether it is a potentially hazardous asteroid.
	readonly pha: boolean
	// Orbit class, such as "Main-belt Asteroid".
	readonly orbitClass: string
	// Epoch of the osculating elements, Julian date (TDB); absent when SBDB does not publish one.
	readonly epoch?: number
	// Date of the orbit solution, as published.
	readonly solutionDate: string
	// Orbital elements and physical parameters.
	readonly parameters: readonly MinorBodyParameter[]
}

// Outcome of a minor body search: one body, several candidates to search again by designation, or none.
export type MinorBodySearchResponse = { readonly kind: 'found'; readonly body: MinorBody } | { readonly kind: 'ambiguous'; readonly matches: readonly { readonly designation: string; readonly name: string }[] } | { readonly kind: 'notFound'; readonly message: string }

// One value as SBDB publishes it, kept as text so no digit of the value or of its uncertainty is lost.
export interface MinorBodyPublishedValue {
	// Short name, such as "e" or "diameter".
	readonly name: string
	// Title of the value.
	readonly title: string
	// Value; absent when not published.
	readonly value?: string
	// 1-sigma uncertainty, in the units of the value; absent when not published.
	readonly sigma?: string
	// Units; absent for a dimensionless value.
	readonly units?: string
	// Reference of the value; absent when not published.
	readonly reference?: string
	// Notes of the value; absent when not published.
	readonly notes?: string
}

// Orbit solution of a minor body, as published.
export interface MinorBodyOrbitDetails {
	// Identifier of the solution.
	readonly orbitId: string
	// Epoch of the elements, Julian date (TDB) as published.
	readonly epoch: string
	// Epoch of the elements, TDB calendar date as published.
	readonly epochCalendar: string
	// Reference equinox and frame, such as "J2000".
	readonly equinox: string
	// Date of the solution, as published.
	readonly solutionDate: string
	// Author of the solution; absent when not published.
	readonly producer?: string
	// Source of the solution.
	readonly source: string
	// Date of the first observation used.
	readonly firstObservation: string
	// Date of the last observation used.
	readonly lastObservation: string
	// Span of the observations used, in days.
	readonly dataArc?: string
	// Optical observations used.
	readonly observations: number
	// Radar delay observations used; absent when none.
	readonly delayObservations?: number
	// Radar Doppler observations used; absent when none.
	readonly dopplerObservations?: number
	// Weighted RMS of the residuals of the fit, as published.
	readonly rms?: string
	// JPL condition code, 0 (best determined) to 9; absent when not published.
	readonly conditionCode?: string
	// Earth minimum orbit intersection distance in AU: a property of the two orbits, not of any encounter.
	readonly moid?: string
	// Jupiter minimum orbit intersection distance in AU.
	readonly moidJupiter?: string
	// Jupiter Tisserand invariant.
	readonly tisserandJupiter?: string
	// Planetary ephemeris of the solution, such as "DE441".
	readonly planetaryEphemeris?: string
	// Small-body perturbers of the solution, such as "SB441-N16".
	readonly smallBodyEphemeris?: string
	// Comment of the solution; absent when not published.
	readonly comment?: string
	// Last valid date of a solution of limited validity; absent when it has none.
	readonly notValidAfter?: string
	// Osculating elements.
	readonly elements: readonly MinorBodyPublishedValue[]
	// Fitted or assumed force-model parameters, such as non-gravitational accelerations.
	readonly model: readonly MinorBodyPublishedValue[]
}

// Earlier orbit solution of a comet.
export interface MinorBodyAlternateOrbit {
	// Identifier of the solution.
	readonly orbitId: string
	// Epoch of the elements, TDB calendar date as published.
	readonly epochCalendar: string
	// Date of the first observation used.
	readonly firstObservation: string
	// Date of the last observation used.
	readonly lastObservation: string
}

// Discovery circumstances, as published; a field is absent when SBDB does not give it.
export interface MinorBodyDiscovery {
	// Date of the discovery.
	readonly date?: string
	// Place of the discovery.
	readonly location?: string
	// Discoverers.
	readonly who?: string
	// Narrative of the discovery.
	readonly narrative?: string
	// Citation of the name.
	readonly citation?: string
}

// Radar astrometry measurement.
export interface MinorBodyRadarObservation {
	// UTC epoch of the measurement.
	readonly epoch: string
	// Measured delay or Doppler shift, in `units`.
	readonly value: string
	// 1-sigma uncertainty, in `units`.
	readonly sigma?: string
	// Units: us for a delay, Hz for a Doppler shift.
	readonly units: string
	// Transmitter frequency in MHz.
	readonly frequency?: string
	// Observer of the measurement.
	readonly observer?: string
}

// Known satellite of a body.
export interface MinorBodySatellite {
	// Full name.
	readonly name: string
	// Provisional designation.
	readonly designation?: string
	// Whether the satellite is confirmed.
	readonly confirmed: boolean
	// Reference of the discovery.
	readonly reference?: string
}

// Virtual impactor of the JPL Sentry risk table, as published through SBDB; never computed here.
export interface MinorBodyVirtualImpactor {
	// Date of the potential impact, TDB calendar day with a decimal fraction.
	readonly date: string
	// Impact probability, as published.
	readonly probability: string
	// Palermo scale, as published.
	readonly palermo?: string
	// Torino scale, as published.
	readonly torino?: string
}

// What SBDB publishes about a body beyond MinorBody. A block SBDB has nothing for is empty or absent.
export interface MinorBodyDetails {
	// Other designations of the body.
	readonly alternateDesignations: readonly string[]
	// Orbit class code, such as "ATE".
	readonly orbitClassCode: string
	// Current orbit solution.
	readonly orbit: MinorBodyOrbitDetails
	// Earlier orbit solutions, of comets.
	readonly alternateOrbits: readonly MinorBodyAlternateOrbit[]
	// Measured physical parameters.
	readonly physical: readonly MinorBodyPublishedValue[]
	// Discovery circumstances.
	readonly discovery?: MinorBodyDiscovery
	// Radar astrometry.
	readonly radar: readonly MinorBodyRadarObservation[]
	// Known satellites.
	readonly satellites: readonly MinorBodySatellite[]
	// Virtual impactors; empty says only that SBDB lists none, never that the risk is zero.
	readonly virtualImpactors: readonly MinorBodyVirtualImpactor[]
	// Source of the data.
	readonly source: string
	// Format version of the source.
	readonly sourceVersion: string
	// When the data was read from SBDB, Unix milliseconds.
	readonly fetchedAt: number
}

// Outcome of asking for a body by designation: the body, several candidates to choose from, or none.
export type MinorBodyDetailsResponse = { readonly kind: 'found'; readonly body: MinorBody; readonly details: MinorBodyDetails } | { readonly kind: 'ambiguous'; readonly matches: readonly { readonly designation: string; readonly name: string }[] } | { readonly kind: 'notFound'; readonly message: string }

// Position of a major body for drawing it on the map.
export interface SkyBodyPosition {
	// Horizons command.
	readonly code: SolarSystemBodyCode
	// Kind of body, which selects its map symbol.
	readonly kind: 'sun' | 'moon' | 'mercury' | 'venus' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune' | 'pluto'
	// Display name.
	readonly name: string
	// Apparent right ascension of date in radians.
	readonly rightAscension: number
	// Apparent declination of date in radians.
	readonly declination: number
	// Apparent visual magnitude; absent when unknown.
	readonly magnitude?: number
}

// Body of POST /api/sky/position.
export interface SkyPositionRequest {
	// Object to locate.
	readonly target: SkyObjectRef
	// Instant, Unix milliseconds (UTC).
	readonly time: number
	// Observer; the geocenter when absent, which also omits azimuth, altitude, and events.
	readonly observer?: SkyObserver
	// `accurate` (default) asks Horizons first for solar-system objects; `fast` asks it last, only when no kernel or local
	// model covers the object, such as a minor body without elements.
	readonly mode?: EphemerisMode
}

// Response of POST /api/sky/position.
export interface SkyPositionResponse {
	// Position at the requested instant.
	readonly position: SkyPosition
	// Next rise, transit, and set after the instant; absent without an observer or without a local model. Computed locally
	// in both modes.
	readonly events?: SkyEvents
}

// Body of POST /api/sky/bodies.
export interface SkyBodiesRequest {
	// Instant, Unix milliseconds (UTC).
	readonly time: number
	// Observer; the geocenter when absent.
	readonly observer?: SkyObserver
}

// Body of POST /api/sky/minorbodies/positions: minor bodies the map draws, located together for one instant.
export interface SkyMinorBodiesRequest {
	// Instant, Unix milliseconds (UTC).
	readonly time: number
	// Observer; the geocenter when absent.
	readonly observer?: SkyObserver
	// Minor bodies by SPK-ID, with the designation shown for each.
	readonly bodies: readonly Extract<SkyObjectRef, { kind: 'minorBody' }>[]
}

// Place of a minor body of POST /api/sky/minorbodies/positions, for drawing it on the map: at the requested instant, from
// the kernels or the two-body orbit of the SBDB elements already known.
export interface SkyMinorBodyPosition {
	// SPK-ID of the body.
	readonly spkId: string
	// Apparent right ascension of date, radians from the true equinox, [0, 2π).
	readonly rightAscension: number
	// Apparent declination of date, radians.
	readonly declination: number
	// Estimated visual magnitude, from the SBDB elements or the photometry of the kernel; absent without either.
	readonly magnitude?: number
}

// Body of POST /api/sky/naturalsatellites/positions: natural satellites the map draws, located together for one instant.
export interface SkyNaturalSatellitesRequest {
	// Instant, Unix milliseconds (UTC).
	readonly time: number
	// Observer; the geocenter when absent.
	readonly observer?: SkyObserver
	// NAIF codes of the satellites; the major moons of the giant planets (MAJOR_MOONS) when absent.
	readonly codes?: readonly number[]
}

// Place of a natural satellite of POST /api/sky/naturalsatellites/positions, for drawing it on the map: at the requested
// instant, from the kernels or the analytical theory of the satellite.
export interface SkyNaturalSatellitePosition {
	// NAIF code of the satellite.
	readonly naif: number
	// Horizons command of the planet or dwarf planet it orbits.
	readonly planet: SolarSystemBodyCode
	// Apparent right ascension of date, radians from the true equinox, [0, 2π).
	readonly rightAscension: number
	// Apparent declination of date, radians.
	readonly declination: number
	// Estimated visual magnitude from its mean opposition magnitude (R for most small irregular moons); absent without one.
	readonly magnitude?: number
}

// IAU constellation, located at its label: a fixed J2000 point near its center, without proper motion,
// distance, or radial velocity.
export interface SkyConstellation {
	// Upper-case IAU code, such as "ORI".
	readonly code: string
	// IAU abbreviation, such as "Ori".
	readonly abbreviation: string
	// Name, such as "Orion".
	readonly name: string
	// Genitive, such as "Orionis".
	readonly genitive: string
	// Right ascension of the label at J2000 in radians.
	readonly rightAscension: number
	// Declination of the label at J2000 in radians.
	readonly declination: number
}
