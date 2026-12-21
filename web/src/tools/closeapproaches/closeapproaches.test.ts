import { describe, expect, test } from 'bun:test'
import type { CloseApproach, MinorBody } from 'api'
import { proxy } from 'valtio'
import { resolveDisplayZone } from '../../location/zone'
import type { CloseApproachPreferences } from '../../profile/schema'
import type { RouteState } from '../../shell/route'
import type { SkyClock } from '../../sky/clock'
import type { SkyState } from '../../sky/sky'
import {
	catalogUrl,
	clearCloseApproachSelection,
	closeApproachDraftPending,
	type CloseApproachesIo,
	type CloseApproachesState,
	closeApproachFailureNotice,
	consumeCloseApproachHandoff,
	describeCloseApproachFilters,
	distanceStep,
	draftFilters,
	filterCloseApproachHistory,
	formatDiameter,
	formatDistance,
	formatDistanceRange,
	formatTimeUncertainty,
	historyDates,
	initialCloseApproachesState,
	initialDraft,
	loadCloseApproaches,
	loadCloseApproachObservability,
	nextSort,
	observabilityKey,
	openCloseApproaches,
	pageCloseApproaches,
	periodDates,
	searchCloseApproaches,
	selectCloseApproach,
	setCloseApproachDate,
	setCloseApproachPeriod,
	showCloseApproachesOf,
	showInSky,
	sortCloseApproaches,
} from './closeapproaches'

// 2026-10-31T12:00:00Z.
const NOW = Date.UTC(2026, 9, 31, 12)

// Instant the Sky shows in these tests, 2030-01-01T00:00:00Z.
const SKY_TIME = Date.UTC(2030, 0, 1)

const row = (id: string, designation = id): CloseApproach => ({ id, designation, orbitId: '1', body: 'Earth', jd: '2461348.2', calendarDate: '2026-Nov-03 17:29', time: 1, distance: 0.01, relativeVelocity: 5 })

const page = (rows: readonly CloseApproach[], total = rows.length) => ({ page: 1, pageSize: 50, total, rows, fetchedAt: 1, source: 'CAD', sourceVersion: '1.5' })

const FOUND = { kind: 'found', body: { spkId: '20099942', designation: '99942', name: '99942 Apophis', kind: 'asteroid' }, details: {} }

// Records the requests, answering each through `reply`.
function fakeIo(reply: (url: URL) => Response | Promise<Response> = () => Response.json(page([row('a')]))) {
	const urls: URL[] = []
	const io: CloseApproachesIo = {
		now: () => NOW,
		skyTime: () => SKY_TIME,
		fetch: async (input) => {
			const url = new URL(input, 'http://localhost')
			urls.push(url)
			return await reply(url)
		},
	}
	return { io, urls }
}

const newState = () => proxy<CloseApproachesState>(initialCloseApproachesState(NOW))

describe('filters', () => {
	test('start on the Earth, the next 30 days, 10 LD, and no NEO filter', () => {
		expect(initialDraft(NOW)).toMatchObject({ dateMin: '2026-10-31', dateMax: '2026-11-30', body: 'Earth', distanceMax: 10, distanceUnit: 'LD', neoOnly: false, kind: 'all' })
	})

	test('presets are spans around today', () => {
		expect(periodDates('next7', NOW)).toEqual(['2026-10-31', '2026-11-07'])
		expect(periodDates('past30', NOW)).toEqual(['2026-10-01', '2026-10-31'])
	})

	test('are read at the boundary, with what is wrong', () => {
		const draft = initialDraft(NOW)
		expect(draftFilters(draft, 'date')).toMatchObject({ dateMin: '2026-10-31', kind: undefined, hMin: undefined })
		expect(draftFilters({ ...draft, kind: 'c', hMin: '18', hMax: '22.5' }, 'date')).toMatchObject({ kind: 'c', hMin: 18, hMax: 22.5 })
		expect(draftFilters({ ...draft, dateMin: '' }, 'date')).toBe('Enter the first and last days.')
		expect(draftFilters({ ...draft, dateMin: '2026-12-01' }, 'date')).toBe('The last day is before the first.')
		expect(draftFilters({ ...draft, dateMin: '2025-01-01', dateMax: '2026-01-02' }, 'date')).toBe('A search spans at most 366 days. Explore a longer time in steps.')
		expect(typeof draftFilters({ ...draft, dateMin: '2025-01-01', dateMax: '2026-01-01' }, 'date')).toBe('object')
		expect(draftFilters({ ...draft, distanceMax: 0 }, 'date')).toBe('Enter a distance above 0.')
		expect(draftFilters({ ...draft, hMin: 'x' }, 'date')).toBe('The absolute magnitude must be a number.')
		expect(draftFilters({ ...draft, hMin: '20', hMax: '18' }, 'date')).toBe('The largest absolute magnitude is below the smallest.')
	})

	test('editing a day makes the span custom, and a preset fills it', () => {
		const state = newState()
		setCloseApproachDate(state, 'dateMin', '2026-12-01')
		expect(state.draft.period).toBe('custom')

		setCloseApproachPeriod(state, 'next7', fakeIo().io)
		expect(state.draft).toMatchObject({ period: 'next7', dateMin: '2026-10-31', dateMax: '2026-11-07' })

		setCloseApproachPeriod(state, 'custom', fakeIo().io)
		expect(state.draft).toMatchObject({ period: 'custom', dateMin: '2026-10-31' })
	})
})

describe('urls', () => {
	test('send only the filters that apply', () => {
		const filters = draftFilters(initialDraft(NOW), 'date')
		if (typeof filters === 'string') throw new Error(filters)

		const { searchParams } = new URL(catalogUrl(filters, 2, 50, false), 'http://localhost')
		expect(Object.fromEntries(searchParams)).toEqual({ dateMin: '2026-10-31', dateMax: '2026-11-30', body: 'Earth', distanceMax: '10', distanceUnit: 'LD', neoOnly: 'false', phaOnly: 'false', sort: 'date', page: '2', pageSize: '50' })
		expect(new URL(catalogUrl({ ...filters, kind: 'c', hMin: 0, hMax: 20 }, 1, 50, true), 'http://localhost').searchParams.get('hMin')).toBe('0')
		expect(new URL(catalogUrl(filters, 1, 50, true), 'http://localhost').searchParams.get('refresh')).toBe('true')
	})

	test('the spans of the history stay within what CAD holds', () => {
		expect(historyDates('5y', NOW)).toEqual(['2021-01-01', '2031-12-31'])
		expect(historyDates('all', NOW)).toEqual(['1900-01-01', '2200-12-31'])
	})
})

describe('catalog', () => {
	test('the first opening searches once, and returning keeps the result', async () => {
		const state = newState()
		const { io, urls } = fakeIo()
		const preferences: CloseApproachPreferences = { distanceDisplay: 'km', body: 'Moon', distanceMax: 2, distanceUnit: 'au' }
		await openCloseApproaches(state, preferences, io)
		await openCloseApproaches(state, preferences, io)

		expect(urls).toHaveLength(1)
		expect(urls[0].searchParams.get('body')).toBe('Moon')
		expect(urls[0].searchParams.get('distanceMax')).toBe('2')
		expect(urls[0].searchParams.get('distanceUnit')).toBe('au')
		expect(state.result?.rows).toHaveLength(1)
		expect(state.loading).toBeFalse()
	})

	test('filters it cannot read change nothing', async () => {
		const state = newState()
		const { io, urls } = fakeIo()
		await searchCloseApproaches(state, io)
		state.draft.distanceMax = 0
		await searchCloseApproaches(state, io)

		expect(state.inputError).toBe('Enter a distance above 0.')
		expect(state.result?.rows).toHaveLength(1)
		expect(urls).toHaveLength(1)
	})

	test('a new search restarts from page 1 and forgets the selection', async () => {
		const state = newState()
		const { io, urls } = fakeIo((url) => (url.pathname.endsWith('/objects') ? Response.json(FOUND) : Response.json(page([row('a')], 120))))
		await searchCloseApproaches(state, io)
		await pageCloseApproaches(state, 2, io)
		await selectCloseApproach(state, row('a'), io)
		await searchCloseApproaches(state, io)

		expect(state.page).toBe(1)
		expect(state.selected).toBeUndefined()
		expect(state.object).toBeUndefined()
		expect(urls.at(-1)?.searchParams.get('page')).toBe('1')
	})

	test('sorting asks JPL again from page 1, toggling the direction of the same column', async () => {
		const state = newState()
		const { io, urls } = fakeIo()
		await searchCloseApproaches(state, io)
		await pageCloseApproaches(state, 3, io)
		await sortCloseApproaches(state, 'dist', io)
		expect(urls.at(-1)?.searchParams.get('sort')).toBe('dist')
		expect(urls.at(-1)?.searchParams.get('page')).toBe('1')

		await sortCloseApproaches(state, 'dist', io)
		expect(urls.at(-1)?.searchParams.get('sort')).toBe('-dist')
		expect(nextSort('-dist', 'dist')).toBe('dist')
		expect(nextSort('dist', 'h')).toBe('h')
	})

	test('an old answer never replaces a newer one', async () => {
		const state = newState()
		const first = Promise.withResolvers<Response>()
		const { io } = fakeIo((url) => (url.searchParams.get('page') === '1' ? first.promise : Response.json(page([row('newer')]))))
		const search = searchCloseApproaches(state, io)
		await pageCloseApproaches(state, 2, io)
		first.resolve(Response.json(page([row('older')])))
		await search

		expect(state.result?.rows[0].id).toBe('newer')
		expect(state.loading).toBeFalse()
	})

	test('a failure says why and invents no rows, and the next read clears it', async () => {
		const state = newState()
		let online = false
		const { io } = fakeIo(() => (online ? Response.json(page([row('a')])) : Response.json({ error: 'JPL cannot be reached', code: 'serviceUnavailable' }, { status: 503 })))
		await searchCloseApproaches(state, io)

		expect(state.error).toEqual({ message: 'JPL cannot be reached', code: 'serviceUnavailable', retryAfter: undefined })
		expect(state.result).toBeUndefined()

		online = true
		await loadCloseApproaches(state, false, io)
		expect(state.error).toBeUndefined()
		expect(state.result?.rows).toHaveLength(1)
	})

	test('a failed page keeps the rows shown, and Retry reads the page asked for', async () => {
		const state = newState()
		let online = true
		const { io, urls } = fakeIo((url) => (online ? Response.json({ ...page([row(`p${url.searchParams.get('page')}`)], 120), page: Number(url.searchParams.get('page')) }) : Response.json({ error: 'JPL is pacing requests', code: 'rateLimited', retryAfter: 4200 }, { status: 503 })))
		await searchCloseApproaches(state, io)
		online = false
		await pageCloseApproaches(state, 2, io)

		expect(state.result?.rows[0].id).toBe('p1')
		expect(state.result?.page).toBe(1)
		expect(state.error).toEqual({ message: 'JPL is pacing requests', code: 'rateLimited', retryAfter: 4200 })

		online = true
		await loadCloseApproaches(state, false, io)
		expect(urls.at(-1)?.searchParams.get('page')).toBe('2')
		expect(state.result?.rows[0].id).toBe('p2')
		expect(state.error).toBeUndefined()
	})

	test('a failure is named by its code, offering Retry only where reading again can help', () => {
		expect(closeApproachFailureNotice({ message: 'The ephemeris sources are offline, and this was not read from JPL before', code: 'offline' })).toEqual({
			title: 'Offline',
			description: 'The ephemeris sources are offline, and this was not read from JPL before. Turn Offline off in Settings, Ephemeris Sources, to ask JPL.',
			retry: false,
			offline: true,
		})
		expect(closeApproachFailureNotice({ message: 'JPL is pacing requests', code: 'rateLimited', retryAfter: 4200 })).toMatchObject({ title: 'JPL asked to wait', description: 'JPL is pacing requests. Try again in 5 s.', retry: true })
		expect(closeApproachFailureNotice({ message: 'Bad sort', code: 'rejected' })).toMatchObject({ title: 'JPL refused the search', retry: false })
		expect(closeApproachFailureNotice({ message: 'JPL answered an unreadable table: x', code: 'invalidResponse' })).toMatchObject({ title: 'JPL answered something unreadable', retry: true })
		expect(closeApproachFailureNotice({ message: 'Failed to fetch' })).toMatchObject({ title: 'JPL did not answer', description: 'Failed to fetch.', retry: true, offline: false })
	})

	test('the filters say when they differ from the page shown', async () => {
		const state = newState()
		const { io } = fakeIo()
		expect(closeApproachDraftPending(state)).toBeFalse()
		await searchCloseApproaches(state, io)
		expect(closeApproachDraftPending(state)).toBeFalse()

		state.draft.hMax = '20'
		expect(closeApproachDraftPending(state)).toBeTrue()
		state.draft.hMax = ''
		expect(closeApproachDraftPending(state)).toBeFalse()
		state.draft.distanceMax = 0
		expect(closeApproachDraftPending(state)).toBeTrue()
	})

	test('the filters of a search read in one line', () => {
		const filters = draftFilters({ ...initialDraft(NOW), kind: 'c', neoOnly: true, hMax: '20' }, 'date')
		if (typeof filters === 'string') throw new Error(filters)
		expect(describeCloseApproachFilters(filters)).toBe('Earth · 2026-10-31 to 2026-11-30 · ≤ 10 LD · Comets · NEOs · H ≤ 20')
		expect(describeCloseApproachFilters({ ...filters, distanceUnit: 'au', distanceMax: 0.05, kind: undefined, neoOnly: false, hMin: 18, hMax: 22 })).toBe('Earth · 2026-10-31 to 2026-11-30 · ≤ 0.05 AU · H 18 to 22')
		expect(distanceStep('au')).toBe(0.01)
		expect(distanceStep('LD')).toBe(1)
	})

	test('a refresh keeps the rows until the answer and asks JPL again', async () => {
		const state = newState()
		const gate = Promise.withResolvers<Response>()
		const { io, urls } = fakeIo((url) => (url.searchParams.has('refresh') ? gate.promise : Response.json(page([row('a')]))))
		await searchCloseApproaches(state, io)
		const refresh = loadCloseApproaches(state, true, io)

		expect(state.loading).toBeTrue()
		expect(state.result?.rows[0].id).toBe('a')
		gate.resolve(Response.json(page([row('b')])))
		await refresh
		expect(state.result?.rows[0].id).toBe('b')
		expect(urls.at(-1)?.searchParams.get('refresh')).toBe('true')
	})
})

describe('selection', () => {
	const objectIo = () => fakeIo((url) => (url.pathname.endsWith('/approaches') ? Response.json(page([row('h')], 13)) : Response.json(FOUND)))

	test('reads the object by its exact designation, then its history by SPK-ID', async () => {
		const state = newState()
		const { io, urls } = objectIo()
		await selectCloseApproach(state, row('e1', '2004 MN4'), io)

		expect(urls[0].searchParams.get('designation')).toBe('2004 MN4')
		expect(urls[1].pathname).toBe('/api/close-approaches/objects/20099942/approaches')
		expect(state.object?.kind).toBe('found')
		expect(state.history?.total).toBe(13)
		expect(state.objectLoading).toBeFalse()
	})

	test('another encounter of the same object reads nothing again', async () => {
		const state = newState()
		const { io, urls } = objectIo()
		await selectCloseApproach(state, row('e1', '99942'), io)
		const reads = urls.length
		await selectCloseApproach(state, row('e2', '99942'), io)

		expect(state.selected?.id).toBe('e2')
		expect(urls).toHaveLength(reads)
	})

	test('an object that cannot be resolved leaves the encounter usable, and selecting it retries', async () => {
		const state = newState()
		let online = false
		const { io } = fakeIo(() => (online ? Response.json(FOUND) : Response.json({ error: 'SBDB cannot be reached' }, { status: 503 })))
		await selectCloseApproach(state, row('e1', '99942'), io)

		expect(state.selected?.id).toBe('e1')
		expect(state.objectError?.message).toBe('SBDB cannot be reached')

		online = true
		await selectCloseApproach(state, row('e1', '99942'), io)
		expect(state.objectError).toBeUndefined()
		expect(state.object?.kind).toBe('found')
	})

	test('an ambiguous or unknown object never reads a history', async () => {
		const state = newState()
		const { io, urls } = fakeIo(() => Response.json({ kind: 'ambiguous', matches: [{ designation: '73P', name: '73P' }] }))
		await selectCloseApproach(state, row('e1', '73P'), io)

		expect(state.object?.kind).toBe('ambiguous')
		expect(urls).toHaveLength(1)
	})

	test('a slow object never lands on a newer selection', async () => {
		const state = newState()
		const slow = Promise.withResolvers<Response>()
		const { io } = fakeIo((url) => (url.searchParams.get('designation') === 'old' ? slow.promise : url.pathname.endsWith('/approaches') ? Response.json(page([])) : Response.json({ ...FOUND, body: { ...FOUND.body, designation: 'new' } })))
		const old = selectCloseApproach(state, row('e1', 'old'), io)
		await selectCloseApproach(state, row('e2', 'new'), io)
		slow.resolve(Response.json(FOUND))
		await old

		expect(state.object).toMatchObject({ body: { designation: 'new' } })
	})

	test('the history filters restart from its first page', async () => {
		const state = newState()
		const { io, urls } = objectIo()
		await selectCloseApproach(state, row('e1', '99942'), io)
		state.historyPage = 3
		await filterCloseApproachHistory(state, { historyBody: 'Moon', historyWindow: '25y' }, io)

		const url = urls.at(-1)!
		expect(url.searchParams.get('body')).toBe('Moon')
		expect(url.searchParams.get('dateMin')).toBe('2001-01-01')
		expect(url.searchParams.get('page')).toBe('1')
	})

	test('clearing abandons what was being read', async () => {
		const state = newState()
		const slow = Promise.withResolvers<Response>()
		const { io } = fakeIo(() => slow.promise)
		const selection = selectCloseApproach(state, row('e1', '99942'), io)
		clearCloseApproachSelection(state)
		slow.resolve(Response.json(FOUND))
		await selection

		expect(state.selected).toBeUndefined()
		expect(state.object).toBeUndefined()
		expect(state.objectLoading).toBeFalse()
	})
})

describe('observability', () => {
	const position = (time: number) => ({ position: { time, source: 'horizons', center: 'topocentric', altitude: 1 }, events: { state: 'normal' } })
	const BODY = { spkId: '20099942', designation: '99942' }
	const OBSERVER = { latitude: -22, longitude: -45, elevation: 850, timeZone: 'America/Sao_Paulo' }

	// Answers each position with the instant asked, recording the bodies of the requests.
	function positionIo() {
		const bodies: { readonly target: unknown; readonly time: number; readonly observer?: unknown; readonly mode: string }[] = []
		const io: CloseApproachesIo = {
			now: () => NOW,
			skyTime: () => SKY_TIME,
			fetch: (input, init) => {
				const body = JSON.parse(init?.body as string) as (typeof bodies)[number]
				bodies.push(body)
				expect(input).toBe('/api/sky/position')
				return Promise.resolve(Response.json(position(body.time)))
			},
		}
		return { io, bodies }
	}

	test('asks the route of the Sky for the object at the encounter, for the place of the site alone', async () => {
		const state = newState()
		const { io, bodies } = positionIo()
		await loadCloseApproachObservability(state, BODY, 1234, OBSERVER, io)

		expect(bodies).toEqual([{ target: { kind: 'minorBody', ...BODY }, time: 1234, observer: { latitude: -22, longitude: -45, elevation: 850 }, mode: 'accurate' }])
		expect(state.observability?.position.time).toBe(1234)
		expect(state.observabilityLoading).toBeFalse()
	})

	test('evaluates the real current time or the instant the Sky shows when chosen', async () => {
		const state = newState()
		const { io, bodies } = positionIo()
		state.observabilityInstant = 'now'
		await loadCloseApproachObservability(state, BODY, 1234, OBSERVER, io)
		state.observabilityInstant = 'sky'
		await loadCloseApproachObservability(state, BODY, 1234, OBSERVER, io)

		expect(bodies.map((e) => e.time)).toEqual([NOW, SKY_TIME])
	})

	test('is read again for a new place of the site, never for its name or zone', () => {
		const key = observabilityKey(BODY.spkId, 1234, 'approach', OBSERVER)
		const renamed = { ...OBSERVER, name: 'Renamed', timeZone: 'Asia/Tokyo' }
		expect(observabilityKey(BODY.spkId, 1234, 'approach', renamed)).toBe(key)
		expect(observabilityKey(BODY.spkId, 1234, 'approach', { ...OBSERVER, elevation: 851 })).not.toBe(key)
		expect(observabilityKey(BODY.spkId, 1234, 'approach', undefined)).not.toBe(key)
		expect(observabilityKey(BODY.spkId, 1234, 'now', OBSERVER)).not.toBe(key)
	})

	test('without a site the position is geocentric', async () => {
		const state = newState()
		const { io, bodies } = positionIo()
		await loadCloseApproachObservability(state, BODY, 1234, undefined, io)

		expect(bodies[0].observer).toBeUndefined()
	})

	test('a failure says why, and a stale answer is dropped', async () => {
		const state = newState()
		const slow = Promise.withResolvers<Response>()
		const replies = [slow.promise, Promise.resolve(Response.json({ error: 'Horizons is unavailable (network)' }, { status: 503 }))]
		const io: CloseApproachesIo = { now: () => NOW, skyTime: () => SKY_TIME, fetch: () => replies.shift()! }
		const old = loadCloseApproachObservability(state, BODY, 1, undefined, io)
		await loadCloseApproachObservability(state, BODY, 2, undefined, io)
		slow.resolve(Response.json(position(1)))
		await old

		expect(state.observability).toBeUndefined()
		expect(state.observabilityError).toBe('Horizons is unavailable (network)')
	})

	test('a selection cleared leaves no position behind', async () => {
		const state = newState()
		const { io } = positionIo()
		await loadCloseApproachObservability(state, BODY, 1, undefined, io)
		clearCloseApproachSelection(state)

		expect(state.observability).toBeUndefined()
	})
})

describe('handoff to the Sky', () => {
	const BODY = { spkId: '20099942', designation: '99942', name: '99942 Apophis', kind: 'asteroid', parameters: [] } as unknown as MinorBody
	const TIME = Date.UTC(2029, 3, 13, 21, 45, 3)

	// Sky, clock, and route of a test, recording the instant the selection read.
	function handoff() {
		const sky = proxy<SkyState>({ following: false, panel: 'display' })
		const clock = proxy<SkyClock>({ mode: 'now', anchor: 0, startedAt: 0, rate: 1 })
		const route = proxy<RouteState>({ route: { workspace: 'tools', tool: 'close-approaches' }, lastPlaces: {} })
		const paths: unknown[] = []
		return { sky, clock, route, io: { fetch: () => Promise.resolve(Response.json({ position: {} })), time: () => clock.anchor }, history: { pushState: (_: unknown, __: string, path?: string | URL | null) => void paths.push(path) }, paths }
	}

	test('Open in Sky selects the object and leaves the clock alone', () => {
		const target = handoff()
		showInSky(BODY, { latitude: -22, longitude: -45, elevation: 850 }, undefined, target)

		expect(target.sky.selection).toMatchObject({ key: 'minor:20099942', name: '99942 Apophis', category: 'minorBody' })
		expect(target.sky.panel).toBe('inspector')
		expect(target.clock.mode).toBe('now')
		expect(target.route.route).toEqual({ workspace: 'sky' })
		expect(target.paths).toEqual(['/sky'])
	})

	test('a body from a snapshot of a render reaches the Sky as a plain copy', () => {
		const target = handoff()
		showInSky(new Proxy(Object.freeze({ ...BODY }), {}), undefined, undefined, target)

		expect(target.sky.selection?.minorBody).toMatchObject({ spkId: '20099942' })
	})

	test('View at the approach moves the clock before the selection reads it', () => {
		const target = handoff()
		showInSky(BODY, undefined, TIME, target)

		expect(target.clock).toMatchObject({ mode: 'fixed', anchor: TIME })
		expect(target.sky.selection?.key).toBe('minor:20099942')
	})
})

describe('formats', () => {
	// 0.000254090910419299 au, the approach of Apophis of 2029.
	const APOPHIS = 0.000254090910419299

	test("the times follow the profile's display zone against the active site, and say when no site stands behind them", () => {
		const site = { timeZone: 'America/Sao_Paulo' }
		expect(resolveDisplayZone({ displayTimeZone: 'site' }, undefined, site, 'Europe/Paris')).toEqual({ zone: 'America/Sao_Paulo', source: 'site' })
		expect(resolveDisplayZone({ displayTimeZone: 'utc' }, undefined, site, 'Europe/Paris')).toEqual({ zone: 'UTC', source: 'utc' })
		expect(resolveDisplayZone({ displayTimeZone: 'site' }, undefined, undefined, 'Europe/Paris')).toEqual({ zone: 'Europe/Paris', source: 'browserFallback' })
	})

	test('a distance states its unit, the LD being 384400 km', () => {
		expect(formatDistance(APOPHIS, 'au')).toBe('0.0002541 AU')
		expect(formatDistance(APOPHIS, 'km')).toBe('38,011 km')
		expect(formatDistance(APOPHIS, 'LD')).toBe('0.09889 LD')
		expect(formatDistance(100, 'LD')).toBe('38,917 LD')
		expect(formatDistance(1.5, 'au')).toBe('1.500 AU')
	})

	test('the 3-sigma range keeps one unit and tells its ends apart', () => {
		expect(formatDistanceRange(0.000254068999976389, 0.000254112821017663, 'au')).toBe('0.000254069 – 0.000254113 AU')
		expect(formatDistanceRange(9, 10, 'km')).toBe('1,346,380,836 – 1,495,978,707 km')
		expect(formatDistanceRange(undefined, 1, 'au')).toBeUndefined()
	})

	test('the time uncertainty reads in words, as CAD publishes it otherwise', () => {
		expect(formatTimeUncertainty('< 00:01')).toBe('< 1 min')
		expect(formatTimeUncertainty('13:02')).toBe('13 h 2 min')
		expect(formatTimeUncertainty('2_09:00')).toBe('2 d 9 h')
		expect(formatTimeUncertainty('00:00')).toBe('0 min')
		expect(formatTimeUncertainty('n/a')).toBe('n/a')
	})

	test('a diameter names its uncertainty only when there is one', () => {
		expect(formatDiameter(0.34, 0.04)).toBe('0.34 ± 0.04 km')
		expect(formatDiameter(0.34)).toBe('0.34 km')
	})
})

describe('handoff', () => {
	test('another tool opens the tool on one object, which selects its next approach', async () => {
		const state = newState()
		const route = proxy<RouteState>({ route: { workspace: 'planner', tool: 'observing-planner' }, lastPlaces: {} })
		const paths: unknown[] = []
		showCloseApproachesOf({ spkId: '20099942', name: '99942 Apophis' }, state, route, { pushState: (_: unknown, __: string, path?: string | URL | null) => void paths.push(path) })
		expect(route.route).toEqual({ workspace: 'tools', tool: 'close-approaches' })
		expect(state.pendingObject).toEqual({ spkId: '20099942', name: '99942 Apophis' })

		const { io, urls } = fakeIo((url) => (url.pathname.endsWith('/approaches') ? Response.json(page([row('Earth|99942|220|1', '99942')])) : Response.json(FOUND)))
		await consumeCloseApproachHandoff(state, io)
		expect(state.pendingObject).toBeUndefined()
		expect(state.selected?.designation).toBe('99942')
		expect(urls[0].pathname).toBe('/api/close-approaches/objects/20099942/approaches')
		expect(Object.fromEntries(urls[0].searchParams)).toMatchObject({ dateMin: '2026-10-31', dateMax: '2051-12-31', body: 'ALL', sort: 'date' })
	})

	test('without an approach ahead the last one is selected, and without any the tool says so', async () => {
		const state = newState()
		state.pendingObject = { spkId: '1', name: '1 Ceres' }
		const past = fakeIo((url) => (url.searchParams.get('sort') === 'date' ? Response.json(page([])) : url.pathname.endsWith('/approaches') ? Response.json(page([row('old', '1')])) : Response.json(FOUND)))
		await consumeCloseApproachHandoff(state, past.io)
		expect(past.urls[1].searchParams.get('sort')).toBe('-date')
		expect(state.selected?.id).toBe('old')

		const none = newState()
		none.pendingObject = { spkId: '1', name: '1 Ceres' }
		await consumeCloseApproachHandoff(none, fakeIo(() => Response.json(page([]))).io)
		expect(none.handoffNotice).toBe('JPL lists no close approach of 1 Ceres to any body.')
		expect(none.selected).toBeUndefined()
	})
})
