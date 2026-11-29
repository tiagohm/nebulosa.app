import type { SpkKernelSet } from 'nebulosa/src/astronomy/ephemeris/kernels/spk.kernelset'
import { type SatelliteEphemeris, satelliteEphemeris, type SatelliteSystem } from 'nebulosa/src/astronomy/ephemeris/satellites'
import { EphemerisMiss, spkEphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import { type PlanetModel, type PlanetSystemState, planetSystemState, retard, type SkyBasis, skyBasis } from 'nebulosa/src/astronomy/events/satellites.geometry'
import { type SatelliteOrbitAnomaly, type SatelliteOrbitOutline, type SatelliteOrbitOutlineOptions, satelliteOrbitOutline } from 'nebulosa/src/astronomy/events/satellites.view'
import { orbitalElements, orbitCenter } from 'nebulosa/src/astronomy/orbits/mechanics'
import { type Time, timeShift } from 'nebulosa/src/astronomy/time/time'
import { type Vec3, vecAngle, vecCross, vecDot, vecLength, vecMinus, vecNormalize, vecPlus } from 'nebulosa/src/math/linear-algebra/vec3'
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
	// Days the moon takes to point again where it points at the instant, seen from the body it orbits, solved on the
	// ephemeris (returnPeriod): its real period where the two-body one is off, such as around Pluto and Charon. Absent
	// when it was not solved or did not settle.
	readonly returnPeriod?: number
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

// The osculating elements of a moon at `time` from its offsets (AU, ICRF) relative to the body it orbits, with the GM
// `mu` (AU³/day²): the velocity by a central difference of the offsets, the elements by the toolkit's classical
// elements, with the angular momentum (AU²/day). Undefined for a degenerate state.
function osculating(offsetAt: (time: Time) => Vec3, time: Time, mu: number) {
	const position = offsetAt(time)
	const before = offsetAt(timeShift(time, -VELOCITY_HALF_SPAN))
	const after = offsetAt(timeShift(time, VELOCITY_HALF_SPAN))
	const k = 1 / (2 * VELOCITY_HALF_SPAN)
	const velocity: Vec3 = [(after[0] - before[0]) * k, (after[1] - before[1]) * k, (after[2] - before[2]) * k]
	const momentum = vecCross(position, velocity)
	if (!(vecLength(momentum) > 0)) return undefined
	return { elements: orbitalElements(time, position, velocity, mu, 'equator'), momentum }
}

// The osculating orbit of a moon at `time` from its offsets (AU, ICRF) relative to the body it orbits, with the GM
// `mu` (AU³/day²) and the planet's north pole `pole` (unit, ICRF). Undefined for a degenerate state.
export function moonOrbit(offsetAt: (time: Time) => Vec3, time: Time, mu: number, pole: Vec3): MoonOrbit | undefined {
	const found = osculating(offsetAt, time, mu)
	if (!found) return undefined
	const { period, semiMajorAxis, eccentricity } = found.elements
	const { momentum } = found
	const inclination = Math.atan2(vecLength(vecCross(momentum, pole)), vecDot(momentum, pole))
	const bound = period !== undefined
	return { ...(bound && { period, semiMajorAxis }), eccentricity, inclination }
}

// The Keplerian spacing of a moon's apparent orbit from its offsets relative to the body it orbits at `time` (the
// outline's start), with the GM `mu` (AU³/day²): its osculating eccentricity and eccentric anomaly (0 on a circular
// orbit, whose spacing is even in time either way). Undefined for a degenerate or unbound state.
export function orbitAnomaly(offsetAt: (time: Time) => Vec3, time: Time, mu: number): SatelliteOrbitAnomaly | undefined {
	const elements = osculating(offsetAt, time, mu)?.elements
	if (!elements || !(elements.eccentricity < 1)) return undefined
	return { eccentricity: elements.eccentricity, eccentricAnomaly: elements.eccentricAnomaly ?? 0 }
}

// Days of the first step of the return-period search, as a fraction of the guess.
const RETURN_STEP = 1e-3

// Largest relative change of the return period from its guess that is trusted; past it the guess is kept.
const RETURN_RANGE = 0.2

// Angle (radians) under which the moon is back on its starting direction.
const RETURN_TOLERANCE = 1e-9

// Largest angle (radians) left at the end of the search for which its period is trusted.
const RETURN_ACCEPTED = 1e-6

// The time after `start` at which a moon's offset from the body it orbits (AU, ICRF) points again where it pointed at
// `start`, in days, refined from the `guess` period by the secant method on the angle swept about the orbit's normal.
// It is the real period of a moon whose two-body period is off, such as a circumbinary moon of Pluto and Charon (Hydra's
// osculating period is 38.9 days, its true one 38.2), and closes its outline. Undefined when the search does not settle
// near the guess.
export function returnPeriod(offsetAt: (time: Time) => Vec3, start: Time, guess: number): number | undefined {
	const origin = offsetAt(start)
	const normal = vecNormalize(vecCross(origin, offsetAt(timeShift(start, guess * RETURN_STEP))))
	// Signed angle from the starting direction to the moon's after `days`, about the orbit's normal, in (−π, π].
	const swept = (days: number) => {
		const offset = offsetAt(timeShift(start, days))
		return Math.atan2(vecDot(vecCross(origin, offset), normal), vecDot(origin, offset))
	}

	let t0 = guess
	let f0 = swept(t0)
	let t1 = guess * (1 + RETURN_STEP)
	let f1 = swept(t1)

	for (let i = 0; i < 8 && Math.abs(f1) > RETURN_TOLERANCE && f1 !== f0; i++) {
		const t2 = t1 - (f1 * (t1 - t0)) / (f1 - f0)
		t0 = t1
		f0 = f1
		t1 = t2
		f1 = swept(t1)
	}

	return Number.isFinite(t1) && Math.abs(t1 - guess) <= RETURN_RANGE * guess && Math.abs(f1) <= RETURN_ACCEPTED ? t1 : undefined
}

// The apparent orbit of a moon over `period` days on the sky of `state` and `basis`, sampled as `options` says, or
// undefined when the kernels do not cover all of it.
function orbitOutline(model: PlanetModel<string, string>, ephemeris: SatelliteEphemeris<string, string, unknown>, state: PlanetSystemState, basis: SkyBasis, moon: string, period: number, options: SatelliteOrbitOutlineOptions): MoonOrbitOutline | undefined {
	try {
		return satelliteOrbitOutline(model, ephemeris, state, basis, moon, period, options)
	} catch (error) {
		if (error instanceof EphemerisMiss) return undefined
		throw error
	}
}

// The apparent orbit of a major moon over `period` days on the sky of `state` and `basis`, spaced evenly in its
// osculating eccentric anomaly about the planet's centre (with the GM of the system of `barycentre`, NAIF code), so an
// eccentric orbit keeps its periapsis curved, over the time it takes to return to its starting direction (returnPeriod).
export function majorMoonOutline<B extends string, M extends B>(model: PlanetModel<B, M>, ephemeris: SatelliteEphemeris<NoInfer<B> | 'sun' | 'earth', NoInfer<M>, unknown>, state: PlanetSystemState, basis: SkyBasis, moon: M, period: number, barycentre: number): MoonOrbitOutline {
	const mu = systemGm(barycentre)
	const offsetAt = (t: Time) => vecMinus(ephemeris.position(moon, t), ephemeris.position(model.planet, t))
	const anomaly = mu !== undefined ? orbitAnomaly(offsetAt, state.emissionTime, mu) : undefined
	return satelliteOrbitOutline(model, ephemeris, state, basis, moon, returnPeriod(offsetAt, state.emissionTime, period) ?? period, anomaly ? { anomaly } : {})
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

// The distance and osculating orbit, with its return period, of `moon` about `planet` at `time` (the planet's emission
// instant), from the
// barycentric positions of the planner's ephemeris, whatever its source, with the GM of the system of `barycentre`
// (NAIF code) and the planet's north pole `pole` (unit, ICRF).
export function moonFacts<B extends string>(position: (body: B, time: Time) => Vec3, moon: B, planet: B, time: Time, barycentre: number, pole: Vec3): MoonFacts {
	const offsetAt = (t: Time) => vecMinus(position(moon, t), position(planet, t))
	const mu = systemGm(barycentre)
	const osculating = mu !== undefined ? moonOrbit(offsetAt, time, mu, pole) : undefined
	const back = osculating?.period !== undefined ? returnPeriod(offsetAt, time, osculating.period) : undefined
	const elements = osculating && { ...osculating, ...(back !== undefined && { returnPeriod: back }) }
	return { distance: vecLength(offsetAt(time)), ...(elements && { elements }) }
}

// The kernel moons of a planet at an instant (Unix milliseconds), from the kernels of `snapshot` alone, or undefined
// when the kernels cannot place the planet: no set, a loading library, or no segment (or no coverage) of the Sun, the
// Earth, or the planet's centre. A moon the kernels do not resolve at the instant is left out. The return periods of the
// moons `orbits` asks for and of the `selected` one (NAIF code) are solved, and the apparent orbits `orbits` asks for are
// sampled over them. Synchronous on the snapshot's set, so it never reads a closed kernel.
export function kernelMoonsAt(snapshot: SpiceKernelSnapshot, system: KernelMoonSystem, time: number, orbits?: KernelOrbitRequest, selected?: number): KernelMoons | undefined {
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
	const start = state.emissionTime

	// The offset of a kernel moon from the reference body at an instant (AU, ICRF).
	const relativeOf = (key: string) => (t: Time) => vecMinus(ephemeris.position(key, t), ephemeris.position(reference, t))

	// The apparent orbit of a kernel moon about the reference body over `period` days, spaced in its eccentric anomaly
	// and drawn around the reference body's current place, so a moon of a double planet (Pluto's small moons) traces its
	// closed orbit about the barycentre instead of adding the planet's own wobble about it.
	const kernelOrbit = (key: string, period: number, gm: number) => {
		const anchor = vecMinus(ephemeris.position(reference, start), ephemeris.position(planet, start))
		const relative = relativeOf(key)
		const anomaly = orbitAnomaly(relative, start, gm)
		const offset = (t: Time) => vecPlus(relative(t), anchor)
		return orbitOutline(bare, ephemeris, state, basis, key, period, { offset, ...(anomaly && { anomaly }) })
	}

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
			const osculating = mu !== undefined ? moonOrbit(relativeOf(key), seen.emissionTime, mu, state.pole) : undefined
			const kernels = [...(ephemeris.kernelsByBody?.get(key) ?? [])]
			const drawn = orbits === 'all' || orbits?.includes(codes[i]) === true
			const back = osculating?.period !== undefined && (drawn || codes[i] === selected) ? returnPeriod(relativeOf(key), start, osculating.period) : undefined
			const elements = osculating && { ...osculating, ...(back !== undefined && { returnPeriod: back }) }
			const orbit = elements?.period !== undefined && drawn && mu !== undefined ? kernelOrbit(key, back ?? elements.period, mu) : undefined
			moons.push({ code: codes[i], east, north, depth: (state.distance - along) / a, separation: vecAngle(direction, state.lineOfSight), positionAngle: Math.atan2(east, north), distance, ...(elements && { elements }), kernels, ...(orbit && { orbit }) })
		} catch (error) {
			if (!(error instanceof EphemerisMiss)) throw error
		}
	}

	return { moons, generation: snapshot.generation, offline: snapshot.offline }
}
