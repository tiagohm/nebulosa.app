import { expect, test } from 'bun:test'
import { analyticalEphemerisSource } from 'nebulosa/src/astronomy/ephemeris/source'
import { asteroid } from 'nebulosa/src/astronomy/orbits/asteroid'
import { deg, normalizePI, toDeg } from 'nebulosa/src/math/units/angle'
import { SsdRequestQueue } from '../ssd'
import { apparentAltitude, BARYCENTRIC_KEPLER_AXIS, EphemerisUnavailableError, findEvents, HorizonsEphemerisError, type HorizonsObserver, keplerOrbit, SkyEphemeris } from './ephemeris'

const observer = { latitude: -23.5, longitude: -46.6, elevation: 760 }

// 2026-10-18T12:00:00Z.
const TIME = Date.UTC(2026, 9, 18, 12)

// Mars at TIME seen from the observer, from an airless Horizons table (2026-10-18).
const MARS_ROW = ['', '', '', '134.01710', '18.69990', '134.39780', '18.59740', '326.690', '40.847', '0.960', '4.508', '89.80117', '12.79711001', '73.5840', '/L', 'Cnc', '']

// Builds a Horizons mock returning `rows` copies of a row, and counts its calls.
function horizons(row: readonly string[] | undefined) {
	const calls: string[] = []
	const observe = ((command: string, _center: string, _coord: unknown, start: number, end: number) => {
		calls.push(command)
		const count = Math.round((end - start) / 600_000) + 1
		return Promise.resolve(row ? Array.from({ length: count }, () => [...row]) : [])
	}) as unknown as HorizonsObserver
	return { observe, calls }
}

test('accurate positions come from Horizons when no kernel is enabled', async () => {
	const { observe, calls } = horizons(MARS_ROW)
	const ephemeris = new SkyEphemeris({ observer: observe })
	const position = await ephemeris.position({ type: 'body', code: '499' }, { time: TIME, observer })

	expect(calls).toEqual(['499'])
	expect(position).toMatchObject({ source: 'horizons', mode: 'accurate', attempts: [{ source: 'spk', reason: 'noKernel' }] })
	expect(position.center).toBe('topocentric')
	expect(toDeg(position.rightAscension)).toBeCloseTo(134.3978, 4)
	expect(toDeg(position.declinationJ2000)).toBeCloseTo(18.6999, 4)
	// The airless elevation is refracted: about 1′ at 40°.
	expect(toDeg(position.altitude!) - 40.847).toBeCloseTo(0.019, 2)
	expect(position.magnitude).toBe(0.96)
	expect(position.illuminated).toBeCloseTo(0.898, 3)
	expect(position.distance).toBeCloseTo(1.5387, 4)
	expect(toDeg(position.elongation!)).toBeCloseTo(73.584, 3)
	expect(position.constellation).toBe('CNC')

	// The table is cached for the hour.
	await ephemeris.position({ type: 'body', code: '499' }, { time: TIME + 60_000, observer })
	expect(calls).toHaveLength(1)
})

test('the analytical theories agree with Horizons', async () => {
	const ephemeris = new SkyEphemeris({ observer: horizons(undefined).observe })
	const position = await ephemeris.position({ type: 'body', code: '499' }, { time: TIME, observer, mode: 'fast' })

	expect(position).toMatchObject({ source: 'analytical', mode: 'fast', attempts: [{ source: 'spk', reason: 'noKernel' }] })
	expect(toDeg(position.rightAscension)).toBeCloseTo(134.3978, 2)
	expect(toDeg(position.declination)).toBeCloseTo(18.5974, 2)
	expect(toDeg(position.altitude!)).toBeCloseTo(40.867, 1)
	expect(position.distance).toBeCloseTo(1.5387, 3)
})

test('fast positions never call Horizons when a theory exists', async () => {
	const { observe, calls } = horizons(MARS_ROW)
	const ephemeris = new SkyEphemeris({ observer: observe })
	const position = await ephemeris.position({ type: 'body', code: '301' }, { time: TIME, mode: 'fast' })

	expect(calls).toEqual([])
	expect(position.center).toBe('geocentric')
	expect(position.altitude).toBeUndefined()
})

test('transient Horizons failures fall back to the theories and open the breaker', async () => {
	let calls = 0
	const observe = (() => {
		calls++
		return Promise.reject(new TypeError('fetch failed'))
	}) as unknown as HorizonsObserver
	const ephemeris = new SkyEphemeris({ observer: observe, now: () => TIME })

	for (let i = 0; i < 3; i++) {
		const position = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME + i * 3_600_000, observer })
		expect(position.source).toBe('analytical')
		expect(position.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'network' })
	}

	const position = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME, observer })
	expect(position.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'breakerOpen' })
	expect(calls).toBe(3)
})

test('Horizons timeouts fall back to the theories', async () => {
	const observe = (() => new Promise<never>(() => {})) as unknown as HorizonsObserver
	const ephemeris = new SkyEphemeris({ observer: observe, timeoutMs: 20 })
	const position = await ephemeris.position({ type: 'body', code: '10' }, { time: TIME, observer })

	expect(position.source).toBe('analytical')
	expect(position.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'timeout' })
	expect(position.magnitude).toBe(-26.74)
})

test('a refusal of the JPL queue falls back without counting against Horizons', async () => {
	let now = TIME
	const queue = new SsdRequestQueue({ now: () => now })
	const { observe, calls } = horizons(MARS_ROW)
	const ephemeris = new SkyEphemeris({ queue, observer: observe, now: () => now })
	queue.pause(60_000)

	for (let i = 0; i < 4; i++) {
		const position = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME + i * 3_600_000, observer })
		expect(position.source).toBe('analytical')
		expect(position.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'timeout' })
	}

	now += 60_000
	expect((await ephemeris.position({ type: 'body', code: '599' }, { time: TIME, observer })).source).toBe('horizons')
	expect(calls).toHaveLength(1)
})

test('a Horizons that answers no answer falls back to the theories, and a throttling one pauses the queue', async () => {
	let now = TIME
	const statuses = [503, 500]
	const requests: string[] = []
	const fetch = (url: string) => {
		requests.push(url)
		return Promise.resolve(new Response('<html>Service Unavailable</html>', { status: statuses.shift() ?? 500, headers: { 'Retry-After': '120' } }))
	}
	const queue = new SsdRequestQueue({ fetch: fetch as typeof globalThis.fetch, now: () => now })
	const ephemeris = new SkyEphemeris({ queue, now: () => now })

	// A 503 pauses the queue for its Retry-After, so the next position asks nothing of Horizons.
	for (let i = 0; i < 2; i++) {
		const position = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME + i * 3_600_000, observer })
		expect(position.source).toBe('analytical')
		expect(position.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'timeout' })
	}

	expect(requests).toHaveLength(1)

	// Once the pause is over, a 500 is a failure of the service, not a rejection of the target.
	now += 120_000
	const failed = await ephemeris.position({ type: 'body', code: '599' }, { time: TIME, observer })
	expect(failed.source).toBe('analytical')
	expect(failed.attempts?.at(-1)).toEqual({ source: 'horizons', reason: 'network' })
	expect(requests).toHaveLength(2)
})

test('Horizons is asked in a turn of the JPL queue, with the identity of the client', async () => {
	const queue = new SsdRequestQueue()
	queue.identify('1.2.3')
	const running = Promise.withResolvers<number>()
	void queue.run(() => running.promise, { timeoutMs: 1000 })
	let headers: HeadersInit | undefined
	const { observe, calls } = horizons(MARS_ROW)
	const identified = ((...args: Parameters<HorizonsObserver>) => {
		headers = args[6]?.headers
		return observe(...args)
	}) as HorizonsObserver
	const position = new SkyEphemeris({ queue, observer: identified }).position({ type: 'body', code: '499' }, { time: TIME, observer })

	await Bun.sleep(0)
	expect(calls).toBeEmpty()
	running.resolve(1)
	expect((await position).source).toBe('horizons')
	expect(headers).toEqual({ 'User-Agent': 'Nebulosa/1.2.3 (+https://github.com/tiagohm/nebulosa.app)' })
})

test('semantic Horizons failures are reported', async () => {
	const ephemeris = new SkyEphemeris({ observer: horizons(undefined).observe })
	expect(await ephemeris.position({ type: 'body', code: '499' }, { time: TIME, observer }).catch((e: unknown) => e)).toBeInstanceOf(HorizonsEphemerisError)
})

test('minor bodies without elements need Horizons', async () => {
	const observe = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as HorizonsObserver
	const ephemeris = new SkyEphemeris({ observer: observe })
	expect(await ephemeris.position({ type: 'minorBody', spkId: '20000001' }, { time: TIME, observer }).catch((e: unknown) => e)).toBeInstanceOf(EphemerisUnavailableError)
	expect(ephemeris.events({ type: 'minorBody', spkId: '20000001' }, TIME, observer, 'minor:20000001')).toBeUndefined()
})

test('offline, Horizons is never asked: an accurate position comes from the theories, and a body without one is unavailable', async () => {
	const { observe, calls } = horizons(MARS_ROW)
	const kernels = { current: () => ({ generation: 0, offline: true, loading: false, readiness: new Map() }) }
	const ephemeris = new SkyEphemeris({ observer: observe, kernels })
	const position = await ephemeris.position({ type: 'body', code: '499' }, { time: TIME, observer })

	expect(position).toMatchObject({
		source: 'analytical',
		mode: 'accurate',
		attempts: [
			{ source: 'spk', reason: 'noKernel' },
			{ source: 'horizons', reason: 'offline' },
		],
	})
	const error = await ephemeris.position({ type: 'minorBody', spkId: '20000001' }, { time: TIME, observer }).catch((e: unknown) => e)
	expect(error).toBeInstanceOf(EphemerisUnavailableError)
	expect(error).toMatchObject({ code: 'offline' })
	expect(calls).toEqual([])
})

test('minor bodies with elements have a local model', async () => {
	// Ceres, SBDB solution of epoch JD 2461200.5.
	const elements = { epoch: 2461200.5, ec: 0.0795, tpqr: { a: 2.7656, ma: deg(268.9) }, i: deg(10.588), om: deg(80.25), w: deg(73.3), h: 3.34, g: 0.12 }
	const ephemeris = new SkyEphemeris({ observer: horizons(undefined).observe })
	const position = await ephemeris.position({ type: 'minorBody', spkId: '20000001', elements }, { time: TIME, observer, mode: 'fast' })

	expect(position.source).toBe('analytical')
	expect(position.distance).toBeGreaterThan(1)
	expect(position.magnitude).toBeGreaterThan(6)
	expect(position.magnitude).toBeLessThan(10)

	// A newer solution of the same body is propagated, not the orbit of the first one.
	const moved = await ephemeris.position({ type: 'minorBody', spkId: '20000001', elements: { ...elements, tpqr: { a: 2.7656, ma: deg(300) } } }, { time: TIME, observer, mode: 'fast' })
	expect(moved.rightAscension).not.toBeCloseTo(position.rightAscension, 2)
})

test('catalog positions come from their astrometry', async () => {
	const ephemeris = new SkyEphemeris({ observer: horizons(MARS_ROW).observe })
	const sirius = { rightAscension: 1.7677953696021995, declination: -0.291751258517685, pmRA: -0.0000027639303691821937, pmDEC: -0.000005929659164, magnitude: -1.44 }
	const position = await ephemeris.position({ type: 'catalog', object: sirius }, { time: TIME, observer })

	expect(position.source).toBe('catalog')
	expect(toDeg(position.rightAscension)).toBeCloseTo(101.586, 2)
	expect(toDeg(position.altitude!)).toBeCloseTo(34.75, 1)
	expect(position.constellation).toBe('CMA')

	const events = ephemeris.events({ type: 'catalog', object: sirius }, TIME, observer, 'catalog:32263')!
	expect(events.state).toBe('normal')
	// Sirius culminated near 08:05 UTC from São Paulo on 2026-10-18, before the instant: the next transit is a sidereal day
	// later, near 08:01 UTC on 2026-10-19.
	expect(Math.abs(events.transit! - Date.UTC(2026, 9, 19, 8, 1, 30))).toBeLessThan(120_000)
	expect(toDeg(events.transitAltitude!)).toBeCloseTo(83.2, 0)
})

test('a fixed point of the sky has geometric altitudes and rises and sets at the 0° horizon', async () => {
	const ephemeris = new SkyEphemeris({ observer: horizons(MARS_ROW).observe })
	const object = { rightAscension: 1.7677953696021995, declination: -0.291751258517685, pmRA: 0, pmDEC: 0 }
	const refracted = await ephemeris.position({ type: 'catalog', object }, { time: TIME, observer })
	const geometric = await ephemeris.position({ type: 'catalog', object, geometric: true }, { time: TIME, observer })

	// Refraction lifts an object by about 1.4′ at 35°; the point stays where it is.
	const lift = toDeg(refracted.altitude! - geometric.altitude!) * 60
	expect(lift).toBeGreaterThan(1)
	expect(lift).toBeLessThan(2)
	expect(geometric.azimuth).toBeCloseTo(refracted.azimuth!, 12)

	const objectEvents = ephemeris.events({ type: 'catalog', object }, TIME, observer, 'object')!
	const pointEvents = ephemeris.events({ type: 'catalog', object, geometric: true }, TIME, observer, 'point')!
	// The 0° horizon is 34′ above the standard one: the point rises later and sets earlier, by about 3 minutes here.
	expect(pointEvents.rise! - objectEvents.rise!).toBeGreaterThan(60_000)
	expect(objectEvents.set! - pointEvents.set!).toBeGreaterThan(60_000)
	expect(pointEvents.transit).toBe(objectEvents.transit)
	expect(pointEvents.transitAltitude!).toBeLessThan(objectEvents.transitAltitude!)
})

// Hour angles of an object whose transit is at 12 h, in radians.
function hourAngles(times: readonly number[]) {
	return times.map((t) => normalizePI(((t / 3_600_000 - 12) / 24) * 2 * Math.PI))
}

test('find events in sampled altitudes', () => {
	const times = Array.from({ length: 145 }, (_, i) => i * 600_000)
	// One sinusoidal day: rises at 6 h, culminates at 12 h, sets at 18 h.
	const altitudes = times.map((t) => Math.sin(((t / 3_600_000 - 6) / 24) * 2 * Math.PI))
	const events = findEvents(times, altitudes, hourAngles(times), 0, 0)

	expect(events.state).toBe('normal')
	expect(events.rise! / 3_600_000).toBeCloseTo(6, 2)
	expect(events.transit! / 3_600_000).toBeCloseTo(12, 2)
	expect(events.transitAltitude!).toBeCloseTo(1, 3)
	expect(events.set! / 3_600_000).toBeCloseTo(18, 2)

	// After the transit, only the set is still ahead in the window; the events before the instant are never given.
	const later = findEvents(times, altitudes, hourAngles(times), 0, 13 * 3_600_000)
	expect(later.state).toBe('normal')
	expect(later.rise).toBeUndefined()
	expect(later.transit).toBeUndefined()
	expect(later.set! / 3_600_000).toBeCloseTo(18, 2)

	expect(
		findEvents(
			times,
			times.map(() => 0.5),
			hourAngles(times),
			0,
			0,
		).state,
	).toBe('circumpolar')
	expect(
		findEvents(
			times,
			times.map(() => -0.5),
			hourAngles(times),
			0,
			0,
		).state,
	).toBe('belowHorizon')
})

// Reference instants from Skyfield 1.53 with JPL DE421, airless, at the horizon each test names, from Greenwich.
const GREENWICH = { latitude: 51.4779, longitude: 0, elevation: 46 }

test('rise and set of a point are at the standard horizon of 34 arcminutes', () => {
	const sirius = { rightAscension: 1.7677953696, declination: -0.2917512585, pmRA: 0, pmDEC: 0 }
	const events = new SkyEphemeris({ observer: horizons(undefined).observe }).events({ type: 'catalog', object: sirius }, Date.UTC(2024, 3, 15, 12, 0, 0), GREENWICH, 'sirius')!

	expect(events.state).toBe('normal')
	expect(Math.abs(events.rise! - 1713184458586)).toBeLessThan(10_000)
	expect(Math.abs(events.set! - 1713217400950)).toBeLessThan(10_000)
})

test('the Moon rises with its upper limb at the standard horizon, and transits on the meridian, not at its highest point', () => {
	const events = new SkyEphemeris({ observer: horizons(undefined).observe }).events({ type: 'body', code: '301' }, Date.UTC(2024, 2, 20, 12, 0, 0), GREENWICH, 'moon')!

	expect(Math.abs(events.rise! - 1710938956431)).toBeLessThan(15_000)
	expect(Math.abs(events.transit! - 1710969092930)).toBeLessThan(15_000)
})

test('the altitude holds the refraction of the horizon and ends below it', () => {
	expect(toDeg(apparentAltitude(deg(-34 / 60)))).toBeCloseTo(0, 1)
	expect(toDeg(apparentAltitude(deg(-6)))).toBeCloseTo(-6, 9)
	expect(toDeg(apparentAltitude(deg(30))) - 30).toBeCloseTo(0.0275, 2)
})

test('distant closed orbits are propagated around the barycenter, the others around the Sun', () => {
	const vesta = { epoch: 2461331.5, referenceEclipticFrame: 'J2000', ec: 0.0902, i: deg(7.144), om: deg(103.7), w: deg(151.5), tpqr: { a: 2.3615, ma: deg(120) } } as const
	const eris = { epoch: 2461000.5, referenceEclipticFrame: 'J2000', ec: 0.437, i: deg(44.04), om: deg(35.87), w: deg(151.43), tpqr: { a: 67.86, ma: deg(211) } } as const
	const hyperbolic = { epoch: 2461000.5, referenceEclipticFrame: 'J2000', ec: 1.0002, i: deg(70), om: deg(10), w: deg(20), tpqr: { qr: 6, tp: 2461200.5 } } as const

	expect(keplerOrbit(vesta)?.center).toBe(10)
	expect(keplerOrbit(hyperbolic)?.center).toBe(10)

	// At the epoch the barycentric orbit is the heliocentric state plus the barycentric Sun.
	const barycentric = keplerOrbit(eris)!
	const heliocentric = keplerOrbit({ ...eris, tpqr: { a: BARYCENTRIC_KEPLER_AXIS - 1, ma: deg(211) } })!
	expect(barycentric.center).toBe(0)
	expect(heliocentric.center).toBe(10)
	expect(barycentric.orbit.mu).toBeGreaterThan(heliocentric.orbit.mu * 1.0013)

	const epoch = barycentric.orbit.epoch
	const [p] = barycentric.orbit.at(epoch)
	const [h] = asteroid(67.86, 0.437, deg(44.04), deg(35.87), deg(151.43), deg(211), epoch).at(epoch)
	const [sun] = analyticalEphemerisSource.state(10, epoch)
	expect(Math.hypot(p[0] - h[0] - sun[0], p[1] - h[1] - sun[1], p[2] - h[2] - sun[2])).toBeLessThan(1e-12)
	expect(Math.hypot(sun[0], sun[1], sun[2])).toBeGreaterThan(1e-3)
})
