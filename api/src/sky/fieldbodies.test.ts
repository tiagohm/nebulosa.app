import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { SpkSegmentDescriptor } from 'nebulosa/src/astronomy/ephemeris/kernels/spk.inspect'
import { spkFixture, type SpkFixtureSegment } from '../spicekernels.fixture'
import { type SpiceKernelSnapshot, SpiceKernelRuntime } from '../spicekernels.runtime'
import { geographic, SkyEphemeris } from './ephemeris'
import { type FieldBodyQuery, fieldBodies, kernelMinorBodies, kernelSatellites } from './fieldbodies'

const directory = mkdtempSync(join(tmpdir(), 'nebulosa-field-bodies-'))
const runtimes: SpiceKernelRuntime[] = []

afterAll(() => {
	for (const runtime of runtimes) runtime[Symbol.dispose]()
	rmSync(directory, { recursive: true, force: true })
})

// 2026-10-18T12:00:00Z.
const TIME = Date.UTC(2026, 9, 18, 12)

const observer = { latitude: -23.5, longitude: -46.6, elevation: 760 }

// Snapshot of a server without kernels.
const NO_KERNELS: SpiceKernelSnapshot = { generation: 0, offline: true, loading: false, readiness: new Map() }

const ALL = { solarSystem: true, satellite: true, minorBody: true }

const WIDE = { start: -1e9, end: 1e9 }

// Constant geometry: the Sun at the barycenter, the Earth 1 AU away on +X, Jupiter's barycenter 5 AU away on +Y with a
// satellite of a provisional code beside it, Ceres 2 AU from the Sun on +Y, and Pallas covered only before 1969.
const KERNEL: SpkFixtureSegment[] = [
	{ center: 0, target: 10, ...WIDE, position: [0, 0, 0] },
	{ center: 0, target: 3, ...WIDE, position: [1.496e8, 0, 0] },
	{ center: 3, target: 399, ...WIDE, position: [0, 0, 0] },
	{ center: 0, target: 5, ...WIDE, position: [0, 7.48e8, 0] },
	{ center: 5, target: 55501, ...WIDE, position: [2e7, 0, 0] },
	{ center: 10, target: 20000001, ...WIDE, position: [0, 2.992e8, 0] },
	{ center: 10, target: 20000002, start: -1e9, end: -9.9e8, position: [0, 2.992e8, 1e7] },
]

// Query of every group at TIME seen from the Earth's center, every place on the image.
function query(patch: Partial<FieldBodyQuery> = {}): FieldBodyQuery {
	return { layers: ALL, time: TIME, onImage: () => true, ...patch }
}

test('the satellites and small bodies of a kernel set are told by the center of their segments', () => {
	const centers = new Map([
		[3, 0],
		[5, 0],
		[10, 0],
		[301, 3],
		[399, 3],
		[501, 5],
		[599, 5],
		[55501, 599],
		[1000042, 10],
		[20000001, 10],
		[120065803, 920065803],
	])
	const set = { bodies: new Set(centers.keys()), candidates: (code: number) => [{ kernel: 'k', preferred: false, descriptor: { center: centers.get(code)! } as SpkSegmentDescriptor }] }
	const satellites = kernelSatellites(set)

	expect(satellites).toEqual([501, 55501])
	expect(kernelMinorBodies(set, new Set(satellites))).toEqual([1000042, 20000001, 120065803])
})

test('without kernels, the theories place the major bodies and their satellites as the Sky does', async () => {
	const ephemeris = new SkyEphemeris()
	const { bodies, missed, loading } = await fieldBodies(NO_KERNELS, new Map(), query())
	const jupiter = bodies.find((e) => e.naif === 599)!
	const sky = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME, mode: 'fast', local: true })

	expect(missed).toBe(0)
	expect(loading).toBeFalse()
	expect(jupiter).toMatchObject({ layer: 'solarSystem', name: 'Jupiter', typeName: 'Planet', source: 'analytical' })
	expect(jupiter.place.rightAscension).toBeCloseTo(sky.rightAscensionJ2000, 9)
	expect(jupiter.place.declination).toBeCloseTo(sky.declinationJ2000, 9)
	expect(jupiter.place.magnitude).toBeCloseTo(sky.magnitude!, 6)
	expect(bodies.find((e) => e.naif === 10)!.place.magnitude).toBe(-26.74)
	expect(bodies.find((e) => e.naif === 501)).toMatchObject({ layer: 'satellite', name: 'Io', typeName: 'Natural Satellite', source: 'analytical' })
	// Io's mean opposition magnitude (5.02) at Jupiter's distance in October 2026.
	expect(bodies.find((e) => e.naif === 501)!.place.magnitude).toBeWithin(5, 6)
	expect(bodies.some((e) => e.layer === 'minorBody')).toBeFalse()
	expect(bodies.map((e) => e.naif)).toContain(901)
})

test('the Moon is seen from the site, as the Sky sees it', async () => {
	const ephemeris = new SkyEphemeris()
	const { bodies } = await fieldBodies(NO_KERNELS, new Map(), query({ layers: { solarSystem: true, satellite: false, minorBody: false }, location: geographic(observer) }))
	const moon = bodies.find((e) => e.naif === 301)!
	const sky = await ephemeris.position({ type: 'body', code: '301' }, { time: TIME, observer, mode: 'fast', local: true })

	expect(bodies.every((e) => e.layer === 'solarSystem')).toBeTrue()
	expect(moon.place.rightAscension).toBeCloseTo(sky.rightAscensionJ2000, 9)
	expect(moon.place.declination).toBeCloseTo(sky.declinationJ2000, 9)
})

test('the kernels give their satellites and small bodies, and leave out a body they do not cover', async () => {
	const runtime = new SpiceKernelRuntime()
	runtimes.push(runtime)
	const path = join(directory, 'kernel.bsp')
	writeFileSync(path, spkFixture(KERNEL))
	expect((await runtime.rebuild([{ id: 'kernel', path }], true, new Map(), new Map([[20000001, { h: 3.34, g: 0.12 }]]))).size).toBe(0)

	const { bodies, missed } = await fieldBodies(runtime.current(), new Map([[20000001, '(1) Ceres']]), query({ layers: { solarSystem: false, satellite: true, minorBody: true } }))
	const ceres = bodies.find((e) => e.naif === 20000001)!

	expect(bodies.find((e) => e.naif === 55501)).toMatchObject({ layer: 'satellite', name: 'S/2003 J 2', source: 'spk' })
	expect(ceres).toMatchObject({ layer: 'minorBody', name: '(1) Ceres', typeName: 'Asteroid', source: 'spk' })
	expect(ceres.place.magnitude).toBeNumber()
	// Ceres is 2 AU from the Sun on +Y, seen from the Earth 1 AU away on +X.
	expect(ceres.place.distance).toBeCloseTo(Math.sqrt(5), 4)
	expect(bodies.some((e) => e.naif === 20000002)).toBeFalse()
	expect(missed).toBe(1)
})

test('only the bodies on the image are kept, with their motion over the exposure', async () => {
	const start = TIME - 1_800_000
	const end = TIME + 1_800_000
	const all = await fieldBodies(NO_KERNELS, new Map(), query({ start, end }))
	const moon = all.bodies.find((e) => e.naif === 301)!
	const none = await fieldBodies(NO_KERNELS, new Map(), query({ start, end, onImage: () => false }))

	expect(all.bodies.every((e) => e.motion !== undefined)).toBeTrue()
	// The Moon moves eastward by about half a degree an hour.
	expect(moon.motion![1].rightAscension - moon.motion![0].rightAscension).toBeGreaterThan(0.005)
	expect(none.bodies).toEqual([])
	expect((await fieldBodies(NO_KERNELS, new Map(), query())).bodies.every((e) => e.motion === undefined)).toBeTrue()
})
