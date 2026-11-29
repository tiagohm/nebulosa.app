import type { SpkKernelSet } from 'nebulosa/src/astronomy/ephemeris/kernels/spk.kernelset'
import { type SatelliteEphemeris, satelliteEphemeris, type SatelliteSystem } from 'nebulosa/src/astronomy/ephemeris/satellites'
import { EphemerisMiss, spkEphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import { type PlanetModel, type PlanetSystemState, planetSystemState, retard, type SkyBasis, skyBasis } from 'nebulosa/src/astronomy/events/satellites.geometry'
import { type SatelliteOrbitOutline, satelliteOrbitOutline } from 'nebulosa/src/astronomy/events/satellites.view'
import { orbitalElements, orbitCenter } from 'nebulosa/src/astronomy/orbits/mechanics'
import { type Time, timeShift } from 'nebulosa/src/astronomy/time/time'
import { type Vec3, vecAngle, vecCross, vecDot, vecLength, vecMinus } from 'nebulosa/src/math/linear-algebra/vec3'
import { toolkitTime } from './planetary.source'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'

// The other moons of a planet that the planetary planners draw beside their major moons: every satellite of the
// planet's system that the enabled kernels of the SPICE Kernel Library resolve at an instant (Amalthea, Himalia,
// Hyperion, Phoebe, Puck, Nereid, Nix…), found by the centre of their segments, never listed. Their states come only
// from the kernels, the planet's centre included, whatever source the major moons used, so a kernel moon is never
// placed by a theory; a moon the kernels do not cover at the instant is left out. Kernel moons are drawn and inspected
// only: no track, elongation, or phenomenon is computed for them. Also the osculating orbit of any moon, kernel or
// major, from its planetocentric positions. Offsets are in apparent equatorial radii of the planet, angles radians,
// distances AU, periods days.

// The osculating two-body orbit of a moon at an instant, with the planet system's GM.
export interface MoonOrbit {
	// Orbital period, days; absent for an unbound state.
	readonly period?: number
	// Semi-major axis, AU; absent for an unbound state.
	readonly semiMajorAxis?: number
	// Eccentricity.
	readonly eccentricity: number
	// Inclination of the orbital plane to the planet's equator, [0, π]: above π/2 for a retrograde orbit.
	readonly inclination: number
}

// A kernel moon at an instant.
export interface KernelMoonState {
	// NAIF code of the moon.
	readonly code: number
	// Sky offset from the planet's apparent centre toward the east, in apparent equatorial radii of the planet.
	readonly east: number
	// Sky offset toward the true celestial north, in apparent equatorial radii.
	readonly north: number
	// Line-of-sight distance in front of the planet's centre, in equatorial radii: positive toward the Earth.
	readonly depth: number
	// Angular separation from the planet's apparent centre.
	readonly separation: number
	// Position angle from the planet's centre, from the true celestial north toward the east, in (−π, π].
	readonly positionAngle: number
	// Distance from the planet's centre at the moon's emission instant, AU.
	readonly distance: number
	// Osculating orbit about the system barycentre; absent when it cannot be evaluated.
	readonly elements?: MoonOrbit
	// Ids of the kernels whose segments placed the moon.
	readonly kernels: readonly string[]
	// The apparent orbit over one osculating period from the instant, closed, on the sky of the instant; only for the moons
	// whose orbits were asked, with a bound orbit the kernels cover over the whole period.
	readonly orbit?: MoonOrbitOutline
}

// The apparent orbit of a moon, one value per sample: sky offsets toward the east and the north, in apparent equatorial
// radii of the planet, and line-of-sight distances in front of the planet's centre, in equatorial radii.
export type MoonOrbitOutline = SatelliteOrbitOutline

// The kernel moons whose apparent orbits a view asks for: every one, or those NAIF codes.
export type KernelOrbitRequest = 'all' | readonly number[]

// The kernel moons of a planet at an instant, all from one kernel generation.
export interface KernelMoons {
	// The moons, by NAIF code.
	readonly moons: readonly KernelMoonState[]
	// Generation of the kernel set they were evaluated on.
	readonly generation: number
	// Whether the ephemeris sources were offline.
	readonly offline: boolean
}

// What a planner says of its planet to find and place the kernel moons.
export interface KernelMoonSystem {
	// The planet's disk and pole.
	readonly model: PlanetModel<string, string>
	// NAIF code of the planet's centre (599 for Jupiter).
	readonly centre: number
	// NAIF code of the planet's system barycentre (5 for Jupiter).
	readonly barycentre: number
	// NAIF codes of the major moons, which the planner draws itself.
	readonly major: readonly number[]
}

// Half-width of the central difference of a moon's planetocentric velocity, days (8.64 s): a relative velocity error
// under 1e-6 for Metis's 7-hour orbit, far above the rounding of the positions.
const VELOCITY_HALF_SPAN = 1e-4

// Ephemeris keys of the bodies the kernel moon view needs besides the moons.
const SUN = 'sun'
const EARTH = 'earth'
const BARYCENTRE = 'barycentre'

// Codes in `set` of the moons of a planet other than its major ones: positive bodies, neither the planet's centre nor
// a major moon, whose highest-precedence segment is centred on the system barycentre or on the planet's centre, in
// increasing order. A moon's provisional code (55xxx, 65xxx…) is found the same way.
export function kernelMoonCodes(set: Pick<SpkKernelSet, 'bodies' | 'candidates'>, { centre, barycentre, major }: Omit<KernelMoonSystem, 'model'>): number[] {
	const codes: number[] = []

	for (const code of set.bodies) {
		if (code <= 0 || code === centre || code === barycentre || major.includes(code)) continue
		const [first] = set.candidates(code)
		const centreOf = first?.descriptor.center
		if (centreOf === barycentre || centreOf === centre) codes.push(code)
	}

	return codes.sort((a, b) => a - b)
}

// The osculating orbit of a moon at `time` from its offsets (AU, ICRF) relative to the body it orbits, with the GM
// `mu` (AU³/day²) and the planet's north pole `pole` (unit, ICRF): the velocity by a central difference of the
// offsets, the elements by the toolkit's classical elements. Undefined for a degenerate state.
export function moonOrbit(offsetAt: (time: Time) => Vec3, time: Time, mu: number, pole: Vec3): MoonOrbit | undefined {
	const position = offsetAt(time)
	const before = offsetAt(timeShift(time, -VELOCITY_HALF_SPAN))
	const after = offsetAt(timeShift(time, VELOCITY_HALF_SPAN))
	const k = 1 / (2 * VELOCITY_HALF_SPAN)
	const velocity: Vec3 = [(after[0] - before[0]) * k, (after[1] - before[1]) * k, (after[2] - before[2]) * k]
	const momentum = vecCross(position, velocity)
	const h = vecLength(momentum)
	if (!(h > 0)) return undefined

	const { period, semiMajorAxis, eccentricity } = orbitalElements(time, position, velocity, mu, 'equator')
	const inclination = Math.atan2(vecLength(vecCross(momentum, pole)), vecDot(momentum, pole))
	const bound = period !== undefined
	return { ...(bound && { period, semiMajorAxis }), eccentricity, inclination }
}

// The apparent orbit of a moon over `period` days on the sky of `state` and `basis`, or undefined when the kernels do not
// cover all of it.
function orbitOutline(model: PlanetModel<string, string>, ephemeris: SatelliteEphemeris<string, string, unknown>, state: PlanetSystemState, basis: SkyBasis, moon: string, period: number): MoonOrbitOutline | undefined {
	try {
		return satelliteOrbitOutline(model, ephemeris, state, basis, moon, period)
	} catch (error) {
		if (error instanceof EphemerisMiss) return undefined
		throw error
	}
}

// GM of a planet's system, AU³/day² (DE440), the GM of the planet's moons' orbits.
export function systemGm(barycentre: number) {
	return orbitCenter(barycentre)?.mu
}

// Where a major moon is relative to its planet.
export interface MoonFacts {
	// Distance from the planet's centre, AU.
	readonly distance: number
	// Osculating orbit about the planet's centre with the system's GM; absent when it cannot be evaluated.
	readonly elements?: MoonOrbit
}

// The distance and osculating orbit of `moon` about `planet` at `time` (the planet's emission instant), from the
// barycentric positions of the planner's ephemeris, whatever its source, with the GM of the system of `barycentre`
// (NAIF code) and the planet's north pole `pole` (unit, ICRF).
export function moonFacts<B extends string>(position: (body: B, time: Time) => Vec3, moon: B, planet: B, time: Time, barycentre: number, pole: Vec3): MoonFacts {
	const offsetAt = (t: Time) => vecMinus(position(moon, t), position(planet, t))
	const mu = systemGm(barycentre)
	const elements = mu !== undefined ? moonOrbit(offsetAt, time, mu, pole) : undefined
	return { distance: vecLength(offsetAt(time)), ...(elements && { elements }) }
}

// The kernel moons of a planet at an instant (Unix milliseconds), from the kernels of `snapshot` alone, or undefined
// when the kernels cannot place the planet: no set, a loading library, or no segment (or no coverage) of the Sun, the
// Earth, or the planet's centre. A moon the kernels do not resolve at the instant is left out. The apparent orbits
// of the moons `orbits` asks for are sampled over their osculating period. Synchronous on the snapshot's set, so it never
// reads a closed kernel.
export function kernelMoonsAt(snapshot: SpiceKernelSnapshot, system: KernelMoonSystem, time: number, orbits?: KernelOrbitRequest): KernelMoons | undefined {
	const { set } = snapshot
	if (snapshot.loading || !set || !set.bodies.has(system.centre) || !set.bodies.has(10) || !set.bodies.has(399)) return undefined

	const codes = kernelMoonCodes(set, system)
	if (codes.length === 0) return { moons: [], generation: snapshot.generation, offline: snapshot.offline }

	const { model } = system
	const planet = model.planet
	const keys = codes.map((code) => `${code}`)
	const naif: Record<string, number> = { [SUN]: 10, [EARTH]: 399, [planet]: system.centre, [BARYCENTRE]: system.barycentre }
	const nodeStep: Record<string, number> = { [SUN]: 1, [EARTH]: 1, [planet]: 1, [BARYCENTRE]: 1 }
	for (let i = 0; i < codes.length; i++) {
		naif[keys[i]] = codes[i]
		nodeStep[keys[i]] = 1
	}

	const satellites: SatelliteSystem<string, string> = { planet, bodies: [SUN, EARTH, planet, BARYCENTRE, ...keys], moons: keys, naif, nodeStep }
	const ephemeris = satelliteEphemeris(satellites, spkEphemerisSource(set), undefined)
	const bare: PlanetModel<string, string> = { planet, equatorialRadius: model.equatorialRadius, polarRadius: model.polarRadius, rotation: model.rotation, moonRadius: {} }
	const a = model.equatorialRadius
	const mu = systemGm(system.barycentre)
	// The moons' orbits are referred to the barycentre, which the outer and Plutonian moons circle, when the set has it.
	const reference = set.bodies.has(system.barycentre) ? BARYCENTRE : planet
	let state: PlanetSystemState

	try {
		state = planetSystemState(bare, ephemeris, toolkitTime(time))
	} catch (error) {
		if (error instanceof EphemerisMiss) return undefined
		throw error
	}

	const basis = skyBasis(state.time, state.lineOfSight)
	const moons: KernelMoonState[] = []

	for (let i = 0; i < codes.length; i++) {
		const key = keys[i]

		try {
			const seen = retard(ephemeris, key, state.earth, state.time)
			const direction = vecMinus(seen.position, state.earth)
			const along = vecDot(direction, state.lineOfSight)
			const scale = state.distance / (along * a)
			const east = vecDot(direction, basis.east) * scale
			const north = vecDot(direction, basis.north) * scale
			const distance = vecLength(vecMinus(seen.position, ephemeris.position(planet, seen.emissionTime)))
			const elements = mu !== undefined ? moonOrbit((t) => vecMinus(ephemeris.position(key, t), ephemeris.position(reference, t)), seen.emissionTime, mu, state.pole) : undefined
			const kernels = [...(ephemeris.kernelsByBody?.get(key) ?? [])]
			const orbit = elements?.period !== undefined && (orbits === 'all' || orbits?.includes(codes[i])) ? orbitOutline(bare, ephemeris, state, basis, key, elements.period) : undefined
			moons.push({ code: codes[i], east, north, depth: (state.distance - along) / a, separation: vecAngle(direction, state.lineOfSight), positionAngle: Math.atan2(east, north), distance, ...(elements && { elements }), kernels, ...(orbit && { orbit }) })
		} catch (error) {
			if (!(error instanceof EphemerisMiss)) throw error
		}
	}

	return { moons, generation: snapshot.generation, offline: snapshot.offline }
}
