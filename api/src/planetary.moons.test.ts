import { describe, expect, test } from 'bun:test'
import type { SpkCandidate, SpkKernelSet, SpkStateResult } from 'nebulosa/src/astronomy/ephemeris/kernels/spk.kernelset'
import { JUPITER_MODEL } from 'nebulosa/src/astronomy/events/jupiter.geometry'
import { timeUnix, type Time } from 'nebulosa/src/astronomy/time/time'
import type { Vec3 } from 'nebulosa/src/math/linear-algebra/vec3'
import { kernelMoonCodes, kernelMoonsAt, type KernelMoonSystem, moonOrbit, returnPeriod, systemGm } from './planetary.moons'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'

const SYSTEM: KernelMoonSystem = { model: JUPITER_MODEL, centre: 599, barycentre: 5, major: [501, 502, 503, 504] }

// Planetocentric radius of the fake moons, AU (about 150,000 km).
const RADIUS = 0.001

const MU = systemGm(5)!

// Mean motion of a circular orbit of RADIUS about Jupiter's system, radians per day.
const MOTION = Math.sqrt(MU / RADIUS ** 3)

const JUPITER: Vec3 = [5, 0, 0]

function days(time: Time) {
	return time.day - 2451545 + time.fraction
}

// A circular orbit of RADIUS in the ICRF equator, prograde or retrograde, at `time`.
function circular(time: Time, retrograde = false): Vec3 {
	const angle = MOTION * days(time) * (retrograde ? -1 : 1)
	return [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), 0]
}

// A fake kernel set: the barycentre at 5 AU, the Earth at 1 AU, moons on circular orbits about the barycentre named
// by `centres`, and the planet's centre circling the barycentre at `wobble` AU, 3.16 times per moon orbit, as Pluto
// does under Styx.
function kernelSet(centres: Readonly<Record<number, number>>, uncovered: readonly number[] = [], wobble = 0): SpkKernelSet {
	const bodies = new Set([0, 5, 10, 399, 599, ...Object.keys(centres).map(Number)])

	const stateAt = (body: number, time: Time): SpkStateResult => {
		if (uncovered.includes(body)) return { ok: false, reason: 'coverage', body }
		let position: Vec3 = [0, 0, 0]
		if (body === 399) position = [1, 0, 0]
		else if (body === 5) position = JUPITER
		else if (body === 599) {
			const angle = 3.16 * MOTION * days(time)
			position = [JUPITER[0] + wobble * Math.cos(angle), wobble * Math.sin(angle), 0]
		} else if (body !== 10 && body !== 0) {
			const offset = circular(time, body === 509)
			position = [JUPITER[0] + offset[0], offset[1], offset[2]]
		}
		return { ok: true, state: [position, [0, 0, 0]], kernels: [`k${body}`], chain: [] }
	}

	const candidates = (body: number) => (centres[body] === undefined ? [] : [{ descriptor: { center: centres[body] } } as unknown as SpkCandidate])
	return { kernels: ['k'], bodies, stateAt, candidates } as unknown as SpkKernelSet
}

function snapshot(set?: SpkKernelSet, loading = false): SpiceKernelSnapshot {
	return { generation: 3, offline: false, loading, readiness: new Map(), ...(set && { set }) }
}

const NOW = Date.UTC(2026, 10, 29)

describe('kernel moon discovery', () => {
	test('keeps the moons centred on the planet or its barycentre, without the major moons', () => {
		const set = kernelSet({ 501: 599, 505: 599, 506: 5, 55501: 5, 2000001: 10, 599: 5 })
		expect(kernelMoonCodes(set, SYSTEM)).toEqual([505, 506, 55501])
	})
})

describe('kernel moons at an instant', () => {
	test('is absent without kernels, while loading, or without the planet centre', () => {
		expect(kernelMoonsAt(snapshot(), SYSTEM, NOW)).toBeUndefined()
		expect(kernelMoonsAt(snapshot(kernelSet({ 505: 599 }), true), SYSTEM, NOW)).toBeUndefined()
		expect(kernelMoonsAt(snapshot(kernelSet({ 505: 599 })), { ...SYSTEM, centre: 598 }, NOW)).toBeUndefined()
	})

	test('places each covered moon from the kernels and leaves out the uncovered', () => {
		const answer = kernelMoonsAt(snapshot(kernelSet({ 505: 599, 506: 5, 516: 599 }, [516])), SYSTEM, NOW)!
		expect(answer.generation).toBe(3)
		expect(answer.moons.map((moon) => moon.code)).toEqual([505, 506])

		const [moon] = answer.moons
		expect(moon.distance).toBeCloseTo(RADIUS, 9)
		expect(moon.kernels).toEqual(['k505'])
		expect(Math.hypot(moon.east, moon.north) * (JUPITER_MODEL.equatorialRadius / 4)).toBeLessThanOrEqual(RADIUS / 4 + 1e-12)
		expect(moon.elements?.semiMajorAxis).toBeCloseTo(RADIUS, 8)
	})

	test("draws an orbit about the barycentre around its current place, closed whatever the planet's wobble", () => {
		const wobble = RADIUS / 30
		const [moon] = kernelMoonsAt(snapshot(kernelSet({ 506: 5 }, [], wobble)), SYSTEM, NOW, [506])!.moons
		const { east, north } = moon.orbit!
		expect(east[0]).toBeCloseTo(east[48], 4)
		expect(north[0]).toBeCloseTo(north[48], 4)
		// Every sample lies on one circle about the barycentre: the midpoint of opposite samples is the same point, within the
		// perspective of the projection; the wobble alone would move it by 0.07 radii.
		const centre = [(east[0] + east[24]) / 2, (north[0] + north[24]) / 2]
		for (let k = 1; k < 24; k++) {
			expect((east[k] + east[k + 24]) / 2).toBeCloseTo(centre[0], 2)
			expect((north[k] + north[k + 24]) / 2).toBeCloseTo(centre[1], 2)
		}
	})

	test('samples the apparent orbits asked for, closed over one period', () => {
		const set = kernelSet({ 505: 599, 506: 5 })
		expect(kernelMoonsAt(snapshot(set), SYSTEM, NOW)!.moons.every((moon) => moon.orbit === undefined)).toBeTrue()
		const [amalthea, himalia] = kernelMoonsAt(snapshot(set), SYSTEM, NOW, [505])!.moons
		expect(amalthea.orbit?.east).toHaveLength(49)
		expect(amalthea.orbit!.east[0]).toBeCloseTo(amalthea.orbit!.east[48], 3)
		expect(himalia.orbit).toBeUndefined()
		expect(kernelMoonsAt(snapshot(set), SYSTEM, NOW, 'all')!.moons.every((moon) => moon.orbit !== undefined)).toBeTrue()
		const [first, second] = kernelMoonsAt(snapshot(set), SYSTEM, NOW, undefined, 506)!.moons
		expect(first.elements?.returnPeriod).toBeUndefined()
		expect(second.elements!.returnPeriod! / ((2 * Math.PI) / MOTION)).toBeCloseTo(1, 6)
	})
})

describe('moon orbit', () => {
	const time = timeUnix(NOW / 1000, true)
	const pole: Vec3 = [0, 0, 1]

	test('recovers a circular orbit', () => {
		const orbit = moonOrbit((t) => circular(t), time, MU, pole)!
		expect(orbit.semiMajorAxis! / RADIUS).toBeCloseTo(1, 5)
		expect(orbit.period! / ((2 * Math.PI) / MOTION)).toBeCloseTo(1, 5)
		expect(orbit.eccentricity).toBeLessThan(1e-6)
		expect(orbit.inclination).toBeCloseTo(0, 6)
	})

	test('measures a retrograde orbit above a right angle from the pole', () => {
		const orbit = moonOrbit((t) => circular(t, true), time, MU, pole)!
		expect(orbit.inclination).toBeCloseTo(Math.PI, 6)
	})
})

describe('return period', () => {
	const start = timeUnix(NOW / 1000, true)
	const period = (2 * Math.PI) / MOTION

	test('finds when a moon is back on its starting direction from an approximate period', () => {
		expect(returnPeriod((t) => circular(t), start, period * 1.02)! / period).toBeCloseTo(1, 9)
		expect(returnPeriod((t) => circular(t, true), start, period * 0.97)! / period).toBeCloseTo(1, 9)
	})

	test('settles on nothing from a guess too far from any return', () => {
		expect(returnPeriod((t) => circular(t), start, period * 1.5)).toBeUndefined()
	})
})
