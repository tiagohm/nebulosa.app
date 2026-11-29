import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { earth, sun, venus } from 'nebulosa/src/astronomy/ephemeris/models/analytical/vsop87e'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import { vecAngle, vecMinus } from 'nebulosa/src/math/linear-algebra/vec3'
import { AstroWeatherNights } from './astroweather.night'
import type { PlanningSite } from './observingplanner.astronomy'
import { createPlanetRoutes, PlanetPlannerService } from './planets'
import type { PlanetApparition, PlanetElongations, PlanetKernels, PlanetSourceReport, PlanetState, PlanetTrack, PlanetWindows } from './planets.astronomy'
import { spkFixture, type SpkFixtureSegment } from './spicekernels.fixture'
import { SpiceKernelRuntime, type SpiceKernelSnapshot } from './spicekernels.runtime'

const DAY = 86_400_000
const DEG = Math.PI / 180
const FEB_19 = Date.UTC(2027, 1, 19, 15)

// J2000.0 (TDB) as Unix milliseconds, to within the ~70 s of TT − UTC that the fixture coverages do not care about.
const J2000_MS = Date.UTC(2000, 0, 1, 11, 58, 56)

// TDB seconds past J2000 of a Unix time, for fixture coverages.
function et(time: number) {
	return (time - J2000_MS) / 1000
}

const directory = mkdtempSync(join(tmpdir(), 'nebulosa-planets-'))
const runtimes: SpiceKernelRuntime[] = []
let files = 0

// The planner never reaches the network: any fetch fails the test.
const originalFetch = globalThis.fetch
beforeAll(() => {
	globalThis.fetch = Object.assign(() => Promise.reject(new Error('the Planet Observing Planner must not use the network')), { preconnect: originalFetch.preconnect })
})
afterAll(() => {
	globalThis.fetch = originalFetch
	rmSync(directory, { recursive: true, force: true })
})
afterEach(() => {
	for (const runtime of runtimes.splice(0)) runtime[Symbol.dispose]()
})

// A snapshot of no kernel, online unless offline.
function noKernels(offline = false): PlanetKernels {
	return { current: (): SpiceKernelSnapshot => ({ generation: 0, offline, loading: false, readiness: new Map() }) }
}

// A runtime of fixture kernels, online unless offline.
async function runtimeOf(offline: boolean, ...kernels: (readonly SpkFixtureSegment[])[]) {
	const runtime = new SpiceKernelRuntime()
	runtimes.push(runtime)
	const entries = kernels.map((kernel) => {
		const id = `kernel-${++files}`
		const path = join(directory, `${id}.bsp`)
		writeFileSync(path, spkFixture(kernel))
		return { id, path }
	})
	expect((await runtime.rebuild(entries, offline)).size).toBe(0)
	return { runtime, ids: entries.map((e) => e.id) }
}

// Coverage of the fixtures: 2000 to 2050.
const COVERAGE = { start: et(Date.UTC(2000, 0, 1)), end: et(Date.UTC(2050, 0, 1)) }

// A constant planetary kernel like de440s: the Sun, the Earth and the Mars barycentre, but neither Mars's centre nor
// its moons.
const PLANETARY_KERNEL: SpkFixtureSegment[] = [
	{ center: 0, target: 10, ...COVERAGE, position: [0, 0, 0] },
	{ center: 0, target: 3, ...COVERAGE, position: [149600000, 0, 0] },
	{ center: 3, target: 399, ...COVERAGE, position: [0, 4000, 0] },
	{ center: 0, target: 4, ...COVERAGE, position: [-200000000, 50000000, 20000000] },
]

const nights = new AstroWeatherNights()

const SAO_PAULO: PlanningSite = { name: 'São Paulo', latitude: -23.55, longitude: -46.633, elevation: 760, timeZone: 'America/Sao_Paulo' }

function setup(kernels: PlanetKernels = noKernels()) {
	const service = new PlanetPlannerService({ kernels, night: (request) => nights.night(request) })
	return { service, routes: createPlanetRoutes(service) }
}

function post(body: unknown) {
	return new Request('http://localhost/api/planets', { method: 'POST', body: JSON.stringify(body) }) as never
}

// Every number of an answer, recursively.
function numbers(value: unknown): number[] {
	if (typeof value === 'number') return [value]
	if (Array.isArray(value)) return value.flatMap(numbers)
	if (value !== null && typeof value === 'object') return Object.values(value).flatMap(numbers)
	return []
}

describe('state', () => {
	test('gives each planet the parts its entry promises, from the theories without kernels', async () => {
		const { routes } = setup()
		const expected = { mercury: [], venus: [], mars: ['phobos', 'deimos'], uranus: ['miranda', 'ariel', 'umbriel', 'titania', 'oberon'], neptune: ['triton'], pluto: ['charon'] } as const

		for (const [planet, moons] of Object.entries(expected)) {
			const response = await routes['/api/planets/state'].POST(post({ planet, time: FEB_19 }))
			expect(response.status).toBe(200)
			const state = (await response.json()) as PlanetState
			expect(state.planet).toBe(planet as PlanetState['planet'])
			expect(state.features.moons).toEqual([...moons])
			expect(state.moons?.moons.map((m) => m.moon) ?? []).toEqual([...moons])
			expect(state.signature).toMatchObject({ modelVersion: 1, planet, scope: 'planet', source: { kind: 'analytical', fallbackReason: 'noKernel' } })
			expect(state.info.centralMeridian !== undefined).toBe(planet === 'mars')
			expect(state.info.solarLongitude !== undefined).toBe(planet === 'mars')
			expect(state.disk.illuminated.length).toBeGreaterThan(0)
			expect(numbers(state).every(Number.isFinite)).toBeTrue()
		}
	})

	test('gives Mars its central meridian, season and Mars Year', async () => {
		const { routes } = setup()
		const state = (await (await routes['/api/planets/state'].POST(post({ planet: 'mars', time: FEB_19 }))).json()) as PlanetState
		// JPL Horizons: Mars on 2027-02-19 15:00 UT, 13.81″, illuminated 99.94 %.
		expect(((state.disk.equatorialRadius * 2) / DEG) * 3600).toBeCloseTo(13.81, 1)
		expect(state.info.illuminatedFraction).toBeCloseTo(0.9994, 3)
		expect(state.info.solarLongitude! / DEG).toBeCloseTo(65.4, 0)
		expect(state.info.marsYear?.year).toBe(39)
		// Mars turns 350.89° a day; near opposition the changing geometry shortens the daily drift to about −8.7°.
		expect(state.info.centralMeridianDailyDrift! / DEG).toBeCloseTo(-8.7, 0)
		expect(state.moons?.signature).toMatchObject({ scope: 'moons', source: { kind: 'analytical', satellites: 'MARSSAT' } })
		// Phobos circles Mars in 0.319 days, prograde near the equator; no kernel places any other moon.
		const phobos = state.moons!.moons[0]
		expect(phobos.elements?.period).toBeCloseTo(0.319, 2)
		expect(phobos.elements!.inclination / DEG).toBeLessThan(3)
		expect(phobos.distance).toBeGreaterThan(0)
		expect(state.kernelMoons).toBeUndefined()
	})

	test('uses a planetary kernel for the planet and the theories for the moons', async () => {
		const { runtime, ids } = await runtimeOf(false, PLANETARY_KERNEL)
		const { routes } = setup(runtime)
		const state = (await (await routes['/api/planets/state'].POST(post({ planet: 'mars', time: FEB_19 }))).json()) as PlanetState
		expect(state.signature.source).toMatchObject({ kind: 'spk', kernels: { mars: [ids[0]] } })
		expect(state.moons?.signature.source).toMatchObject({ kind: 'analytical', satellites: 'MARSSAT', fallbackReason: 'targetMissing' })

		const report = (await (await routes['/api/planets/source'].POST(post({ planet: 'mars', start: FEB_19, end: FEB_19 + DAY }))).json()) as PlanetSourceReport
		expect(report.planet.readiness).toBe('ready')
		expect(report.moons?.readiness).toBe('missingDependencies')
	})

	test('a planet without moons has no moons report', async () => {
		const { routes } = setup()
		const report = (await (await routes['/api/planets/source'].POST(post({ planet: 'venus', start: FEB_19, end: FEB_19 + DAY }))).json()) as PlanetSourceReport
		expect(report.moons).toBeUndefined()
	})
})

describe('track and elongations', () => {
	test('keeps the answers of each planet apart and follows the offline switch', async () => {
		const online = setup(noKernels(false))
		const range = { start: FEB_19, end: FEB_19 + 3 * DAY }
		const mars = (await (await online.routes['/api/planets/track'].POST(post({ planet: 'mars', ...range }))).json()) as PlanetTrack
		const uranus = (await (await online.routes['/api/planets/track'].POST(post({ planet: 'uranus', ...range }))).json()) as PlanetTrack
		expect(Object.keys(mars.moons)).toEqual(['phobos', 'deimos'])
		expect(Object.keys(uranus.moons)).toEqual(['miranda', 'ariel', 'umbriel', 'titania', 'oberon'])
		// Phobos's 7.65-hour orbit needs samples at most ten minutes apart.
		expect(mars.step).toBeLessThanOrEqual(600_000)

		const offline = setup(noKernels(true))
		const again = (await (await offline.routes['/api/planets/track'].POST(post({ planet: 'mars', ...range }))).json()) as PlanetTrack
		expect(mars.signature.offline).toBeFalse()
		expect(again.signature.offline).toBeTrue()
	})

	test('caps the listing of the fast moons', async () => {
		const { routes } = setup()
		const answer = (await (await routes['/api/planets/elongations'].POST(post({ planet: 'mars', start: FEB_19, end: FEB_19 + 60 * DAY }))).json()) as PlanetElongations
		expect(answer.until.phobos).toBe(FEB_19 + 31 * DAY)
		expect(answer.elongations.every((e) => e.time < FEB_19 + 31 * DAY)).toBeTrue()
		// Two maxima per 7.65-hour orbit of Phobos.
		expect(answer.elongations.filter((e) => e.moon === 'phobos').length).toBeGreaterThan(190)
	})

	test('finds Charon at most 1″ from Pluto', async () => {
		const { routes } = setup()
		const answer = (await (await routes['/api/planets/elongations'].POST(post({ planet: 'pluto', start: FEB_19, end: FEB_19 + 14 * DAY }))).json()) as PlanetElongations
		expect(answer.elongations.length).toBeGreaterThanOrEqual(4)
		for (const e of answer.elongations) expect((e.separation / DEG) * 3600).toBeLessThan(1)
	})
})

describe('apparition', () => {
	test('samples Mercury daily with its visibility from the site', async () => {
		const { routes } = setup()
		const answer = (await (await routes['/api/planets/apparition'].POST(post({ planet: 'mercury', start: FEB_19, end: FEB_19 + 120 * DAY, site: SAO_PAULO }))).json()) as PlanetApparition
		expect(answer.step).toBe(DAY)
		expect(answer.times.length).toBe(120)
		expect(answer.bestAltitude.some((value) => value !== null && value > 0)).toBeTrue()
		expect(answer.heliacal.length).toBeGreaterThan(0)
		expect(answer.elongation.some((value) => value > 0) && answer.elongation.some((value) => value < 0)).toBeTrue()
	})

	test('has no best altitude without a site', async () => {
		const { routes } = setup()
		const answer = (await (await routes['/api/planets/apparition'].POST(post({ planet: 'neptune', start: FEB_19, end: FEB_19 + 365 * DAY }))).json()) as PlanetApparition
		expect(answer.times.length).toBeLessThanOrEqual(366)
		expect(answer.bestAltitude.every((value) => value === null)).toBeTrue()
		expect(answer.heliacal).toEqual([])
	})
})

describe('windows', () => {
	test('never gives a daylight window inside the Sun limit', async () => {
		const { routes } = setup()
		// Venus near its 2026 October 24 inferior conjunction, with a limit of 20° and one below the floor.
		for (const sunLimit of [20 * DEG, 5 * DEG]) {
			const answer = (await (await routes['/api/planets/windows'].POST(post({ planet: 'venus', start: Date.UTC(2026, 9, 5, 15), end: Date.UTC(2026, 10, 15, 15), site: SAO_PAULO, sunLimit }))).json()) as PlanetWindows
			const limit = Math.max(sunLimit, 10 * DEG)
			expect(answer.sunLimit).toBeCloseTo(limit, 12)

			for (const night of answer.nights) {
				for (const window of night.daylight ?? []) {
					for (const time of [window.start, (window.start + window.end) / 2, window.end]) {
						const t = timeUnix(time / 1000, true)
						const separation = vecAngle(vecMinus(venus(t)[0], earth(t)[0]), vecMinus(sun(t)[0], earth(t)[0]))
						expect(separation).toBeGreaterThan(limit - 0.05 * DEG)
					}
				}
			}

			// Around the conjunction Venus is inside the limit for days, and no daylight window is given then.
			expect(answer.nights.some((night) => (night.daylight ?? []).length === 0)).toBeTrue()
		}
	})

	test('gives the Mars central meridian over the twilight windows', async () => {
		const { routes } = setup()
		const answer = (await (await routes['/api/planets/windows'].POST(post({ planet: 'mars', start: FEB_19, end: FEB_19 + 2 * DAY, site: SAO_PAULO, meridianStep: 60 }))).json()) as PlanetWindows
		expect(answer.sunLimit).toBeUndefined()
		const night = answer.nights.find((e) => e.twilight.length > 0)!
		expect(night.transit).toBeDefined()
		expect(night.centralMeridians!.length).toBeGreaterThan(2)
		expect(night.centralMeridians![0].time).toBe(night.twilight[0].start)
		expect(answer.signature?.scope).toBe('planet')
	})
})
