import { describe, expect, test } from 'bun:test'
import { AstroWeatherNights } from './astroweather.night'
import {
	clockTime,
	createMinorBodyFinderRoutes,
	type MinorBodyCatalogPage,
	type MinorBodyObservabilityResponse,
	designationGroups,
	enrichmentOf,
	type MinorBodyFinderEnrichment,
	type MinorBodyFinderFilters,
	type MinorBodyFinderPage,
	type MinorBodyFinderRequest,
	MinorBodyFinderService,
	poorlyDetermined,
	RECENT_CANDIDATE_LIMIT,
	solutionInstant,
} from './minorbodyfinder'
import { MinorBodies } from './sky/minorbodies'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'
import { SsdRequestQueue } from './ssd'

// Trimmed from sbwobs.api and sbdb_query.api answers of 2026-12-05.
const OBSERVABILITY_SIGNATURE = { version: '1.0', source: 'NASA/JPL Small-Body Observability API' }
const QUERY_SIGNATURE = { source: 'NASA/JPL SBDB (Small-Body DataBase) Query API', version: '1.0' }
const FIELDS = ['Designation', 'Full name', 'Rise time', 'Transit time', 'Set time', 'Max. time observable', 'R.A.', 'Dec.', 'Vmag', 'Helio. range (au)', 'Topo.range (au)', 'Object-Observer-Sun (deg)', 'Object-Observer-Moon (deg)', 'Galactic latitude (deg)']
const VESTA = ['4', '4 Vesta (A807 FA)', '02:37*', '06:23', '10:08', '05:09', '15.364', '-03.187', '7.43', '2.51', '1.89', '118.22', '144.8', '-66.12']
const BOK = ['2026 A2', 'C/2026 A2 (Bok)', '23:01*', '03:25*', '07:48', '02:49', '330.720', '+29.373', '13.8T', '1.95', '1.66', '90.98', '116.5', '-20.51']
const XK1 = ['2026 XK1', '(2026 XK1)', '03:10', '06:40', '10:10', '04:00', '20.0', '+10.0', '18.9', '1.10', '0.12', '100.0', '90.0', '-40.0']
const QUERY_FIELDS = ['spkid', 'pdes', 'kind', 'class', 'neo', 'pha', 'first_obs', 'data_arc', 'condition_code', 'soln_date']
const VESTA_SBDB = [20000004, '4', 'an', 'MBA', 'N', 'N', '1950-09-23', '25743', '0', '2021-04-13 11:15:57']
const BOK_SBDB = [1004001, '2026 A2', 'cu', 'HYP', null, null, '2026-01-02', '330', '2', '2026-11-30 14:42:03']
const XK1_SBDB = [54500001, '2026 XK1', 'au', 'APO', 'Y', 'N', '2026-12-04', '1', '7', '2026-12-04 20:42:02']

// Denver, where 00:00 UT of the evening date falls before sunset.
const DENVER = { latitude: 39.739236, longitude: -104.984862, elevation: 1609, timeZone: 'America/Denver' }
// Tokyo, east of Greenwich.
const TOKYO = { latitude: 35.6762, longitude: 139.6503, elevation: 40, timeZone: 'Asia/Tokyo' }
// Longyearbyen in June, under the midnight Sun.
const SVALBARD = { latitude: 78.22, longitude: 15.65, elevation: 10, timeZone: 'Arctic/Longyearbyen' }

const FILTERS = { eveningDate: '2026-12-05', vmagMax: 14, elevationMin: 30, minutesMin: 30, sort: 'vmag' } as const

// One answer of the SB Observability API.
function observability(rows: readonly (readonly string[])[], total = rows.length) {
	return Response.json({ signature: OBSERVABILITY_SIGNATURE, fields: FIELDS, data: rows, total_objects: `${total}`, shown_objects: `${rows.length}` })
}

// One answer of the SBDB Query API.
function query(rows: readonly (readonly (string | number | null)[])[], count = rows.length) {
	return Response.json({ signature: QUERY_SIGNATURE, fields: QUERY_FIELDS, data: rows, count })
}

// Test server over a fake JPL that answers each URL through `reply`, and records the requests; the ephemeris sources are
// offline while its `state.offline`.
function serve(reply: (url: URL) => Response | Promise<Response>) {
	const state = { offline: false }
	const urls: URL[] = []
	let now = Date.UTC(2026, 11, 5, 18)
	const fetch = ((url: string) => {
		const parsed = new URL(url)
		urls.push(parsed)
		return Promise.resolve(reply(parsed))
	}) as unknown as typeof globalThis.fetch
	const queue = new SsdRequestQueue({ fetch })
	const kernels = { current: (): SpiceKernelSnapshot => ({ generation: 1, offline: state.offline, loading: false, readiness: new Map() }) }
	const nights = new AstroWeatherNights()
	const service = new MinorBodyFinderService({ queue, minorBodies: new MinorBodies({ queue }), night: (request) => nights.night(request), kernels, now: () => now })
	const routes = createMinorBodyFinderRoutes(service)

	return {
		urls,
		state,
		tick: (ms: number) => {
			now += ms
		},
		search: async (change: Partial<Omit<MinorBodyFinderRequest, 'filters'>> & { readonly filters?: Partial<MinorBodyFinderFilters> } = {}) => {
			const body: MinorBodyFinderRequest = { site: DENVER, page: 1, pageSize: 50, refresh: false, ...change, filters: { ...FILTERS, ...change.filters } }
			const response = await routes['/api/minor-body-finder/search'].POST(new Request('http://localhost/api/minor-body-finder/search', { method: 'POST', body: JSON.stringify(body) }))
			return { status: response.status, body: (await response.json()) as MinorBodyFinderPage & { readonly code?: string; readonly retryAfter?: number; readonly count?: number } }
		},
		enrich: async (designations: readonly string[]) => {
			const response = await routes['/api/minor-body-finder/enrich'].POST(new Request('http://localhost/api/minor-body-finder/enrich', { method: 'POST', body: JSON.stringify({ designations }) }))
			return (await response.json()) as Record<string, MinorBodyFinderEnrichment>
		},
		post: async (path: '/api/minor-body-finder/catalog' | '/api/minor-body-finder/observability', body: unknown) => {
			const response = await routes[path].POST(new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) }))
			return { status: response.status, body: (await response.json()) as unknown }
		},
	}
}

// URLs of a path among those requested.
function requested(urls: readonly URL[], path: string) {
	return urls.filter((url) => url.pathname.endsWith(path))
}

describe('night', () => {
	test('asks about the middle of the darkness of the evening in UT, west of Greenwich', async () => {
		const server = serve(() => observability([VESTA]))
		const { status, body } = await server.search()
		expect(status).toBe(200)
		const { night } = body
		expect(night.darkStart).toBeDefined()
		expect(night.time).toBe(Math.round((night.darkStart! + night.darkEnd!) / 2))
		expect(night.sunset!).toBeLessThan(night.time)
		expect(night.time).toBeLessThan(night.sunrise!)
		// 00:00 UT of the evening date is before the sunset in Denver: the night asked about is the one that follows it.
		expect(night.sunset!).toBeGreaterThan(Date.UTC(2026, 11, 5))
		const time = server.urls[0].searchParams.get('obs-time')!
		expect(time).toMatch(/^2026-12-06_0\d:\d{2}:\d{2}$/)
		expect(time).toBe(new Date(night.time).toISOString().slice(0, 19).replace('T', '_'))
	})

	test('asks about the evening of the same UT date east of Greenwich', async () => {
		const server = serve(() => observability([VESTA]))
		const { body } = await server.search({ site: TOKYO })
		expect(server.urls[0].searchParams.get('obs-time')).toMatch(/^2026-12-05_1\d:\d{2}:\d{2}$/)
		expect(body.night.sunset!).toBeLessThan(body.night.time)
	})

	test('refuses a night without sunset without asking JPL', async () => {
		const server = serve(() => observability([VESTA]))
		const { status, body } = await server.search({ site: SVALBARD, filters: { eveningDate: '2026-06-21' } })
		expect(status).toBe(422)
		expect(body.code).toBe('noNight')
		expect(server.urls).toBeEmpty()
	})

	test('places each UT time on the date within 12 hours of the instant asked about', () => {
		const middle = Date.UTC(2026, 11, 6, 6, 30)
		expect(clockTime({ minutesOfDayUt: 23 * 60 + 1, dark: false }, middle)).toEqual({ time: Date.UTC(2026, 11, 5, 23, 1), dark: false })
		expect(clockTime({ minutesOfDayUt: 7 * 60 + 48, dark: true }, middle)).toEqual({ time: Date.UTC(2026, 11, 6, 7, 48), dark: true })
		expect(clockTime({ minutesOfDayUt: 18 * 60 + 29, dark: true }, middle)).toEqual({ time: Date.UTC(2026, 11, 6, 18, 29), dark: true })
		expect(clockTime({ minutesOfDayUt: 18 * 60 + 31, dark: true }, middle)).toEqual({ time: Date.UTC(2026, 11, 5, 18, 31), dark: true })
	})
})

describe('query', () => {
	test('rounds the site and always states the limits, the order, and the cap', async () => {
		const server = serve(() => observability([VESTA]))
		await server.search({ site: { ...DENVER, latitude: 39.739236, longitude: -104.984862, elevation: 1609 } })
		const params = Object.fromEntries(server.urls[0].searchParams)
		expect(params).toMatchObject({ lat: '39.74', lon: '-104.98', alt: '1.61', 'elev-min': '30', 'vmag-max': '14', 'time-min': '30', 'mag-required': 'true', maxoutput: '500', 'output-sort': 'vmag', optical: 'true', 'fmt-ra-dec': 'false' })
		expect(params['output-sort-r']).toBeUndefined()
	})

	test('maps every filter and order', async () => {
		const server = serve(() => observability([VESTA]))
		await server.search({ filters: { kind: 'c', group: 'neo', numbered: 'u', classes: ['JFc', 'HYP'], sort: 'maxObservable' } })
		await server.search({ filters: { sort: 'topocentric' } })
		await server.search({ filters: { sort: 'elongation' } })
		await server.search({ filters: { sort: 'transit' } })
		expect(Object.fromEntries(server.urls[0].searchParams)).toMatchObject({ 'sb-kind': 'c', 'sb-group': 'neo', 'sb-ns': 'u', 'sb-class': 'JFc,HYP', 'output-sort': 'maxt', 'output-sort-r': 'true' })
		expect(server.urls.slice(1).map((url) => [url.searchParams.get('output-sort'), url.searchParams.get('output-sort-r')])).toEqual([
			['topo', null],
			['oes', 'true'],
			['trans', null],
		])
	})

	test('places the times of the rows on the night, keeping what is not dark', async () => {
		const server = serve(() => observability([BOK]))
		const { body } = await server.search()
		const [row] = body.rows
		expect(row.id).toBe('2026 A2|2026-12-05')
		expect(row.rise).toEqual({ time: Date.UTC(2026, 11, 5, 23, 1), dark: false })
		expect(row.transit).toEqual({ time: Date.UTC(2026, 11, 6, 3, 25), dark: false })
		expect(row.set).toEqual({ time: Date.UTC(2026, 11, 6, 7, 48), dark: true })
		expect(row.magnitudeKind).toBe('total')
	})

	test('orders the transits by their instants across 0 h UT', async () => {
		const server = serve(() => observability([VESTA, BOK]))
		const { body } = await server.search({ filters: { sort: 'transit' } })
		expect(body.rows.map((e) => e.designation)).toEqual(['2026 A2', '4'])
	})

	test('pages the rows here and says when JPL kept fewer than match', async () => {
		const server = serve(() => observability([VESTA, BOK, XK1], 1200))
		const { body } = await server.search({ page: 2, pageSize: 2 })
		expect(body).toMatchObject({ total: 1200, shown: 3, capped: true, page: 2, pageSize: 2 })
		expect(body.rows.map((e) => e.designation)).toEqual(['2026 XK1'])
		expect(server.urls).toHaveLength(1)
		await server.search({ page: 1, pageSize: 2 })
		expect(server.urls).toHaveLength(1)
	})
})

describe('cache and offline', () => {
	test('keeps a list six hours, an hour for recent discoveries, and reads again on refresh', async () => {
		const server = serve((url) => (url.pathname.endsWith('sbwobs.api') ? observability([VESTA]) : query([VESTA_SBDB])))
		await server.search()
		server.tick(5 * 3_600_000)
		await server.search()
		expect(requested(server.urls, 'sbwobs.api')).toHaveLength(1)
		server.tick(2 * 3_600_000)
		await server.search()
		expect(requested(server.urls, 'sbwobs.api')).toHaveLength(2)
		await server.search({ refresh: true })
		expect(requested(server.urls, 'sbwobs.api')).toHaveLength(3)

		await server.search({ filters: { firstObservedWithinDays: 30 } })
		server.tick(3_600_001)
		await server.search({ filters: { firstObservedWithinDays: 30 } })
		expect(requested(server.urls, 'sbwobs.api')).toHaveLength(5)
	})

	test('offline, answers what was read whatever its age and asks JPL nothing else', async () => {
		const server = serve(() => observability([VESTA]))
		await server.search()
		server.state.offline = true
		server.tick(30 * 3_600_000)
		expect((await server.search({ refresh: true })).status).toBe(200)
		const other = await server.search({ filters: { vmagMax: 12 } })
		expect(other.status).toBe(503)
		expect(other.body.code).toBe('offline')
		expect(server.urls).toHaveLength(1)
	})
})

describe('enrichment', () => {
	test('reads a page of designations in one query and caches them, those SBDB does not match too', async () => {
		const server = serve(() => query([VESTA_SBDB, XK1_SBDB]))
		const answer = await server.enrich(['4', '2026 XK1', '2026 ZZ9'])
		expect(Object.keys(answer).toSorted((a, b) => a.localeCompare(b))).toEqual(['2026 XK1', '4'])
		expect(answer['4']).toMatchObject({ spkId: '20000004', kind: 'asteroid', numbered: true, orbitClass: 'MBA', neo: false, conditionCode: 0, poorlyDetermined: false })
		expect(answer['2026 XK1']).toMatchObject({ spkId: '54500001', numbered: false, neo: true, dataArcDays: 1, conditionCode: 7, poorlyDetermined: true })
		expect(server.urls).toHaveLength(1)
		expect(server.urls[0].searchParams.get('sb-cdata')).toBe('{"OR":["pdes|RE|^4$","pdes|RE|^2026 XK1$","pdes|RE|^2026 ZZ9$"]}')
		await server.enrich(['4', '2026 ZZ9'])
		expect(server.urls).toHaveLength(1)
	})

	test('splits the designations into queries SBDB accepts', () => {
		const designations = Array.from({ length: 120 }, (_, i) => `2026 XA${i}`)
		const groups = designationGroups(designations)
		expect(groups.length).toBeGreaterThan(1)
		expect(groups.flat()).toEqual(designations)
		expect(designationGroups(['4', 'bad|one'])).toEqual([['4']])
	})

	test('a list of recent discoveries is enriched whole and ordered by first observation over every row', async () => {
		const server = serve((url) => (url.pathname.endsWith('sbwobs.api') ? observability([VESTA, BOK, XK1]) : query([XK1_SBDB, BOK_SBDB])))
		const { body } = await server.search({ filters: { firstObservedWithinDays: 365, sort: 'firstObserved' }, pageSize: 2 })
		expect(body.enriched).toBeTrue()
		expect(body.rows.map((e) => e.designation)).toEqual(['2026 XK1', '2026 A2'])
		expect(body.rows[0].enrichment?.firstObservation).toBe('2026-12-04')
		const [first, second] = server.urls
		expect(first.pathname).toEndWith('sbdb_query.api')
		expect(first.searchParams.get('sb-cdata')).toBe('{"AND":["first_obs|GE|2025-12-05"]}')
		expect(first.searchParams.get('sort')).toBe('-first_obs')
		expect(second.searchParams.get('sb-cdata')).toBe('{"AND":["first_obs|GE|2025-12-05"]}')
		expect(Object.keys(await server.enrich(['2026 A2']))).toEqual(['2026 A2'])
		expect(server.urls).toHaveLength(2)
	})

	test('refuses the order by first observation over too many recent discoveries, before the long query', async () => {
		const server = serve((url) => (url.pathname.endsWith('sbwobs.api') ? observability([VESTA]) : query([XK1_SBDB], RECENT_CANDIDATE_LIMIT + 1)))
		const refused = await server.search({ filters: { firstObservedWithinDays: 365, sort: 'firstObserved' } })
		expect(refused.status).toBe(422)
		expect(refused.body).toMatchObject({ code: 'tooManyRecent', count: RECENT_CANDIDATE_LIMIT + 1 })
		expect(requested(server.urls, 'sbwobs.api')).toBeEmpty()
		const other = await server.search({ filters: { firstObservedWithinDays: 365 } })
		expect(other.body.enriched).toBeFalse()
	})

	test('judges the orbit quality with the heuristics of the tool', () => {
		expect(poorlyDetermined(6, 1000)).toBeTrue()
		expect(poorlyDetermined(5, 2.9)).toBeTrue()
		expect(poorlyDetermined(5, 3)).toBeFalse()
		expect(poorlyDetermined(undefined, 9)).toBeTrue()
		expect(poorlyDetermined(undefined, 10)).toBeFalse()
		expect(poorlyDetermined(undefined, undefined)).toBeTrue()
	})

	test('reads the solution date as a Pacific local time', () => {
		expect(solutionInstant('2026-12-04 20:42:02')).toBe(Date.UTC(2026, 11, 5, 4, 42, 2))
		expect(solutionInstant('2026-07-04 20:42:02')).toBe(Date.UTC(2026, 6, 5, 3, 42, 2))
		expect(solutionInstant(null)).toBeUndefined()
		expect(enrichmentOf({ spkid: 1, pdes: 'X', kind: 'cu', soln_date: null })?.solutionDate).toBeUndefined()
	})
})

describe('failures', () => {
	test('a filter JPL refuses is rejected, a pause is rate limited, and a table it cannot read is invalid', async () => {
		expect((await serve(() => Response.json({ code: '400', message: 'bad sb-cdata' }, { status: 400 })).search()).body).toMatchObject({ code: 'rejected', error: 'bad sb-cdata' })
		const paused = await serve(() => new Response('', { status: 503, headers: { 'Retry-After': '20' } })).search()
		expect(paused.status).toBe(503)
		expect(paused.body).toMatchObject({ code: 'rateLimited', retryAfter: 20_000 })
		expect((await serve(() => Response.json({ signature: OBSERVABILITY_SIGNATURE, fields: FIELDS.slice(1), data: [VESTA.slice(1)], total_objects: '1' })).search()).body.code).toBe('invalidResponse')
		expect((await serve(() => Response.json({ signature: { ...OBSERVABILITY_SIGNATURE, version: '2.0' }, data: [] })).search()).body.code).toBe('upstreamSchemaChanged')
	})
})

describe('uncertainty', () => {
	test('reads the 3σ place and error ellipse from Horizons once an hour, and offline only what was read', async () => {
		const asked: unknown[][] = []
		let now = Date.UTC(2026, 11, 6, 9)
		const horizons = ((...args: unknown[]) => {
			asked.push(args)
			return Promise.resolve([[' 2026-Dec-06 10:00', '', '', '36.5', '12.0', '38.1', '9.9', '-33.321', '1181.4']])
		}) as never
		const state = { offline: false }
		const kernels = { current: (): SpiceKernelSnapshot => ({ generation: 1, offline: state.offline, loading: false, readiness: new Map() }) }
		const queue = new SsdRequestQueue()
		const service = new MinorBodyFinderService({ queue, minorBodies: new MinorBodies({ queue }), night: () => ({}) as never, kernels, horizons, now: () => now })
		const request = { spkId: '54500001', time: Date.UTC(2026, 11, 6, 10, 0, 30), observer: DENVER }

		const uncertainty = await service.uncertainty(request)
		expect(uncertainty.time).toBe(Date.UTC(2026, 11, 6, 10))
		expect(uncertainty.rightAscension!).toBeCloseTo((36.5 / 3600) * (Math.PI / 180), 15)
		expect(uncertainty.semiMinorAxis!).toBeCloseTo((9.9 / 3600) * (Math.PI / 180), 15)
		expect(uncertainty.orientation!).toBeCloseTo((-33.321 * Math.PI) / 180, 12)
		expect(asked[0].slice(0, 2)).toEqual(['DES=54500001;', 'coord'])
		expect(asked[0][5]).toEqual([36, 37])

		await service.uncertainty(request)
		expect(asked).toHaveLength(1)
		now += 3_600_001
		await service.uncertainty(request)
		expect(asked).toHaveLength(2)
		state.offline = true
		now += 10 * 3_600_000
		expect((await service.uncertainty(request)).semiMajorAxis).toBeDefined()
		await expect(service.uncertainty({ ...request, spkId: '1' })).rejects.toThrow('offline')
		expect(asked).toHaveLength(2)
	})
})

// A page of the catalog of recent discoveries, or the code of its failure.
async function catalogOf(server: ReturnType<typeof serve>, body: unknown) {
	const { status, body: answer } = await server.post('/api/minor-body-finder/catalog', body)
	return { status, body: answer as MinorBodyCatalogPage & { readonly code?: string } }
}

// Whether one body is observable on a night.
async function observabilityOf(server: ReturnType<typeof serve>, body: unknown) {
	const { status, body: answer } = await server.post('/api/minor-body-finder/observability', body)
	return { status, body: answer as MinorBodyObservabilityResponse }
}

describe('recent discoveries', () => {
	const CATALOG_FIELDS = ['spkid', 'pdes', 'full_name', 'kind', 'class', 'neo', 'pha', 'first_obs', 'data_arc', 'condition_code', 'soln_date', 'H', 'M1', 'K1', 'q', 'tp_cal']
	const W1 = [1004153, '2026 W1', '     C/2026 W1 (Sun-Gao)', 'cu', 'HYP', null, null, '2026-11-19', '10', null, '2026-11-30 14:42:03', null, '16.7', '10.', '0.673', '2026-12-08.4']
	const XP = [54687074, '2026 XP', '       (2026 XP)', 'au', 'APO', 'Y', 'N', '2026-12-02', '1', '7', '2026-12-03 05:44:27', '25.31', null, null, '0.701', '2026-01-10.1']

	test('pages SBDB newest first, with the counts of the classes on the first page', async () => {
		const server = serve((url) => {
			if (url.searchParams.get('fields') === 'class') return Response.json({ signature: QUERY_SIGNATURE, fields: ['class'], data: [['HYP'], ['APO'], ['APO']], count: 3 })
			return Response.json({ signature: QUERY_SIGNATURE, fields: CATALOG_FIELDS, data: [XP, W1], count: 620 })
		})
		const first = await catalogOf(server, { filters: { firstObservedWithinDays: 30, kind: 'a' }, page: 1, pageSize: 50, refresh: false })
		expect(first.status).toBe(200)
		expect(first.body).toMatchObject({ total: 620, page: 1, classCounts: { APO: 2, HYP: 1 } })
		expect(first.body.rows[0]).toMatchObject({ designation: '2026 XP', fullName: '(2026 XP)', spkId: '54687074', neo: true, absoluteMagnitude: 25.31, perihelionDistance: 0.701, poorlyDetermined: true, designated: { year: 2026, month: 12, firstDay: 1, lastDay: 15 } })
		expect(first.body.rows[1]).toMatchObject({ designation: '2026 W1', kind: 'comet', cometMagnitude: 16.7, cometSlope: 10, perihelionDate: '2026-12-08.4', designated: { year: 2026, month: 11, firstDay: 16 } })
		const page = server.urls.find((url) => url.searchParams.get('fields') !== 'class')!
		expect(Object.fromEntries(page.searchParams)).toMatchObject({ sort: '-first_obs,pdes', limit: '50', 'sb-kind': 'a', 'sb-cdata': '{"AND":["first_obs|GE|2026-11-05"]}' })

		const second = await catalogOf(server, { filters: { firstObservedWithinDays: 30, kind: 'a' }, page: 2, pageSize: 50, refresh: false })
		expect(second.body.classCounts).toBeUndefined()
		expect(server.urls.at(-1)!.searchParams.get('limit-from')).toBe('50')
	})

	test('offline, answers only the pages already read', async () => {
		const server = serve(() => Response.json({ signature: QUERY_SIGNATURE, fields: CATALOG_FIELDS, data: [XP], count: 1 }))
		const request = { filters: { firstObservedWithinDays: 7 }, page: 2, pageSize: 50, refresh: false }
		await server.post('/api/minor-body-finder/catalog', request)
		server.state.offline = true
		expect((await server.post('/api/minor-body-finder/catalog', request)).status).toBe(200)
		expect((await catalogOf(server, { ...request, page: 3 })).body.code).toBe('offline')
	})

	test('tells whether one body is observable on a night, whatever its brightness', async () => {
		const server = serve((url) => observability(url.searchParams.get('sb-cdata')?.includes('2026 A2') ? [BOK] : []))
		const seen = await observabilityOf(server, { site: DENVER, eveningDate: '2026-12-05', elevationMin: 20, designation: '2026 A2' })
		expect(seen.body.row).toMatchObject({ designation: '2026 A2', designated: { year: 2026, month: 1 } })
		expect(Object.fromEntries(server.urls[0].searchParams)).toMatchObject({ maxoutput: '1', 'elev-min': '20', 'vmag-max': '35', 'time-min': '0', 'sb-cdata': '{"OR":["pdes|RE|^2026 A2$"]}' })
		expect(server.urls[0].searchParams.has('mag-required')).toBeFalse()
		const unseen = await observabilityOf(server, { site: DENVER, eveningDate: '2026-12-05', elevationMin: 20, designation: '2026 ZZ9' })
		expect(unseen.body.row).toBeUndefined()
		expect(unseen.body.night.time).toBe(seen.body.night.time)
	})
})
