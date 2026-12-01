import { NAIF_NAMES } from 'nebulosa/src/astronomy/ephemeris/kernels/naif'
import { analyticalEphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import type { SkySearchResult, SolarSystemBodyCode } from './types'

// Natural satellites of the sky API: the moons of the planets and of Pluto that the toolkit's NAIF names know, by their
// NAIF code, their search by name or code, and the major moons of the giant planets the map draws on its own. Their
// positions come from ./ephemeris through the ephemeris chain; this module only names and lists them.

// A natural satellite the sky API knows.
export interface NaturalSatellite {
	// NAIF code, such as 501 for Io or 55501 for S/2003 J 2.
	readonly naif: number
	// Name, or the provisional designation in the IAU form.
	readonly name: string
	// Horizons command of the planet or dwarf planet it orbits.
	readonly planet: SolarSystemBodyCode
}

// Type of every natural satellite in search results.
export const NATURAL_SATELLITE_TYPE_NAME = 'Natural Satellite'

// Planets whose moons with an analytical theory the map draws on its own: Jupiter, Saturn, Uranus, and Neptune.
const GIANT_PLANETS: ReadonlySet<SolarSystemBodyCode> = new Set(['599', '699', '799', '899'])

// Whether a NAIF code is a natural satellite of a planet or of Pluto other than the Earth's Moon: x01 to x98 of a planet
// system (101 to 998), or a provisional code of JPL's satellite ephemerides, five digits led by the planet's digit
// (55501, 65067, 75051, 85051). Barycenters, the Sun, the planets, and the small bodies are not.
export function isNaturalSatelliteCode(code: number) {
	return code > 100 && code < 100000 && code % 100 !== 99 && code !== 301
}

// Horizons command of the planet or dwarf planet a natural satellite orbits: the planet digit of its code (the hundreds
// of a three-digit code, the ten-thousands of a provisional one), so 501 and 55501 orbit Jupiter (599).
export function planetOf(code: number): SolarSystemBodyCode {
	const digit = code < 1000 ? Math.floor(code / 100) : Math.floor(code / 10000)
	return `${digit}99` as SolarSystemBodyCode
}

// Every natural satellite of the NAIF names, by increasing code.
export const NATURAL_SATELLITES: readonly NaturalSatellite[] = Object.entries(NAIF_NAMES)
	.map(([code, name]) => Number(code))
	.filter(isNaturalSatelliteCode)
	.sort((a, b) => a - b)
	.map((naif) => ({ naif, name: NAIF_NAMES[naif], planet: planetOf(naif) }))

// Major moons of the giant planets the map draws on its own: those an analytical theory gives (L1.2, TASS 1.7, GUST86,
// and Triton's), so they are placed whatever kernels are installed.
export const MAJOR_MOONS: readonly NaturalSatellite[] = NATURAL_SATELLITES.filter((e) => GIANT_PLANETS.has(e.planet) && analyticalEphemerisSource.has(e.naif))

// Returns the natural satellite of a NAIF code; undefined for a code that is none.
export function naturalSatellite(naif: number): NaturalSatellite | undefined {
	return NATURAL_SATELLITES.find((e) => e.naif === naif)
}

// Returns at most `limit` natural satellites matching a query: the one whose NAIF code it is, then those whose name
// starts with it, then those whose name contains it, case-insensitively, each by increasing code.
export function searchNaturalSatellites(query: string, limit: number): SkySearchResult[] {
	const text = query.trim().toLowerCase()
	if (!text) return []

	const code = /^\d+$/.test(text) ? Number(text) : undefined
	// Rank of a satellite for the query: lower first, undefined when it does not match.
	const rank = (satellite: NaturalSatellite) => {
		if (satellite.naif === code) return 0
		const name = satellite.name.toLowerCase()
		return name.startsWith(text) ? 1 : name.includes(text) ? 2 : undefined
	}

	return NATURAL_SATELLITES.map((satellite) => ({ satellite, rank: rank(satellite) }))
		.filter((e) => e.rank !== undefined)
		.sort((a, b) => a.rank! - b.rank!)
		.slice(0, limit)
		.map(({ satellite }) => ({ ref: { kind: 'naturalSatellite', naif: satellite.naif }, name: satellite.name, designations: [`NAIF ${satellite.naif}`], category: 'naturalSatellite', typeName: NATURAL_SATELLITE_TYPE_NAME }))
}
