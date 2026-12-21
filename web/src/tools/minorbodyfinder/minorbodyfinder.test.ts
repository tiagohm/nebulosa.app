import { describe, expect, test } from 'bun:test'
import type { MinorBodyFinderNight, MinorBodyFinderPage, MinorBodyFinderRow, SpiceKernelCoverage, SpiceKernelSummary } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_MINOR_BODY_FINDER_PREFERENCES } from '../../profile/schema'
import type { RouteState } from '../../shell/route'
import type { SkyClock } from '../../sky/clock'
import type { SkyState } from '../../sky/sky'
import { epochOf } from '../spicekernels/format'
import { generateKernelFor, MAX_BATCH_OBJECTS } from '../spicekernels/spicekernels'
import {
	arcseconds,
	bodyKernels,
	checkMinorBodyTonight,
	describeBodyKind,
	draftFilters,
	draftLens,
	formatDesignated,
	formatEvening,
	formatMinutes,
	formatPredictedMagnitude,
	initialDraft,
	initialMinorBodyFinderState,
	keepCurrentMinorBodyList,
	kernelNightStatus,
	kernelOutdated,
	minorBodyDraftPending,
	minorBodyFailureNotice,
	type MinorBodyFinderIo,
	motionBetween,
	olderKernelUsed,
	openingEvening,
	pageMinorBodyCatalog,
	poorOrbitFacts,
	positionTime,
	searchMinorBodyCatalog,
	searchMinorBodyFinder,
	selectedIdentity,
	selectMinorBodyCatalogRow,
	selectMinorBodyRow,
	showMinorBodyInSky,
	suggestedKernelWindow,
	toggleMinorBodyChecked,
	untrailedExposure,
} from './minorbodyfinder'

// 2026-12-05T22:00:00Z, 15:00 in Denver.
const NOW = Date.UTC(2026, 11, 5, 22)

const SITE = { latitude: 39.74, longitude: -104.98, elevation: 1609, timeZone: 'America/Denver', name: 'Denver' }

const NIGHT: MinorBodyFinderNight = { start: Date.UTC(2026, 11, 5, 19), end: Date.UTC(2026, 11, 6, 19), sunset: Date.UTC(2026, 11, 6, 0, 30), sunrise: Date.UTC(2026, 11, 6, 14, 10), darkStart: Date.UTC(2026, 11, 6, 2), darkEnd: Date.UTC(2026, 11, 6, 12, 40), time: Date.UTC(2026, 11, 6, 7, 20) }

const row = (designation: string, enrichment?: MinorBodyFinderRow['enrichment']): MinorBodyFinderRow => ({
	id: `${designation}|2026-12-05`,
	designation,
	fullName: designation,
	transit: { time: Date.UTC(2026, 11, 6, 6, 23), dark: true },
	neverSetsWhileDark: false,
	maxObservableMinutes: 309,
	magnitude: 7.43,
	magnitudeKind: 'V',
	heliocentricDistance: 2.51,
	topocentricDistance: 1.89,
	elongation: 2,
	moonAngle: 2.5,
	galacticLatitude: -1,
	enrichment,
})

const VESTA = { spkId: '20000004', kind: 'asteroid', numbered: true, orbitClass: 'MBA', neo: false, pha: false, firstObservation: '1950-09-23', dataArcDays: 25743, conditionCode: 0, poorlyDetermined: false } as const

const kernel = (id: string, createdAt: number, start: number, end: number, enabled = true): SpiceKernelSummary => ({ id, createdAt, start: epochOf(start), end: epochOf(end), enabled, targets: [20000004], readiness: 'ready' }) as unknown as SpiceKernelSummary

describe('filters', () => {
	test('a new tab asks about tonight with the filters of the profile', () => {
		expect(initialDraft(NOW, SITE.timeZone)).toEqual({ ...DEFAULT_MINOR_BODY_FINDER_PREFERENCES, classes: [], firstObservedWithinDays: undefined, eveningDate: '2026-12-05', observableOnly: true })
		// Past midnight the night is still the evening before.
		expect(initialDraft(Date.UTC(2026, 11, 6, 8), SITE.timeZone).eveningDate).toBe('2026-12-05')
		expect(initialDraft(NOW, 'UTC', { ...DEFAULT_MINOR_BODY_FINDER_PREFERENCES, sort: 'firstObserved' }).sort).toBe('vmag')
	})

	test('filters out of range or an order without its span are refused', () => {
		const draft = initialDraft(NOW, 'UTC')
		expect(draftFilters({ ...draft, vmagMax: 23 })).toBe('The faintest magnitude must be from 6 to 22.')
		expect(draftFilters({ ...draft, elevationMin: 85 })).toBe('The lowest elevation must be from 0° to 80°.')
		expect(draftFilters({ ...draft, minutesMin: -1 })).toBe('The shortest observable time cannot be negative.')
		expect(draftFilters({ ...draft, sort: 'firstObserved' })).toBe('Newest first needs a span of "First observed".')
		expect(draftFilters({ ...draft, kind: 'c', group: 'neo', numbered: 'u', classes: ['JFc'], firstObservedWithinDays: 30, sort: 'firstObserved' })).toEqual({
			eveningDate: '2026-12-05',
			vmagMax: 14,
			elevationMin: 30,
			minutesMin: 30,
			kind: 'c',
			group: 'neo',
			numbered: 'u',
			classes: ['JFc'],
			firstObservedWithinDays: 30,
			sort: 'firstObserved',
		})
		expect(draftFilters(draft)).toMatchObject({ kind: undefined, group: undefined, numbered: undefined, classes: undefined })
	})

	test('the failures of the tool name what to change', () => {
		expect(minorBodyFailureNotice({ message: 'The Sun does not set', code: 'noNight' })).toMatchObject({ title: 'No night to search', retry: false })
		expect(minorBodyFailureNotice({ message: 'Too many', code: 'tooManyRecent' }).description).toContain('Shorten')
		expect(minorBodyFailureNotice({ message: 'offline', code: 'offline' })).toMatchObject({ offline: true })
	})
})

describe('search', () => {
	test('posts the site and filters, then asks SBDB only for the rows it does not know', async () => {
		const requests: { readonly url: string; readonly body: unknown }[] = []
		const page: MinorBodyFinderPage = { filters: draftFilters(initialDraft(NOW, 'UTC')) as never, night: NIGHT, total: 2, capped: false, shown: 2, page: 1, pageSize: 50, rows: [row('4', VESTA), row('2026 XK1')], enriched: false, fetchedAt: NOW, source: 'JPL', sourceVersion: '1.0' }
		const io: MinorBodyFinderIo = {
			now: () => NOW,
			fetch: (url, init) => {
				requests.push({ url, body: init?.body && JSON.parse(init.body as string) })
				return Promise.resolve(Response.json(url.endsWith('/search') ? page : { '2026 XK1': { ...VESTA, spkId: '54500001', poorlyDetermined: true } }))
			},
		}
		const state = proxy(initialMinorBodyFinderState())
		state.draft = initialDraft(NOW, SITE.timeZone)
		state.checked = ['old']

		expect(await searchMinorBodyFinder(state, SITE, io)).toBeTrue()
		expect(requests[0]).toMatchObject({ url: '/api/minor-body-finder/search', body: { site: { latitude: 39.74, longitude: -104.98, elevation: 1609, timeZone: 'America/Denver' }, page: 1, pageSize: 50, refresh: false, filters: { eveningDate: '2026-12-05', vmagMax: 14 } } })
		expect(requests[1]).toEqual({ url: '/api/minor-body-finder/enrich', body: { designations: ['2026 XK1'] } })
		expect(state.enrichments['2026 XK1'].spkId).toBe('54500001')
		expect(state.checked).toEqual(['old'])
		expect(minorBodyDraftPending(state)).toBeFalse()
		state.draft.vmagMax = 15
		expect(minorBodyDraftPending(state)).toBeTrue()
	})

	test('a new search keeps the rows, stale, until its answer, which keeps a selection it lists', async () => {
		const pages: ((page: Response) => void)[] = []
		const io: MinorBodyFinderIo = {
			now: () => NOW,
			fetch: (url) =>
				url.endsWith('/search')
					? new Promise((resolve) => {
							pages.push(resolve)
						})
					: Promise.resolve(Response.json({ kind: 'notFound', message: 'none' })),
		}
		const first: MinorBodyFinderPage = { filters: draftFilters(initialDraft(NOW, 'UTC')) as never, night: NIGHT, total: 2, capped: false, shown: 2, page: 1, pageSize: 50, rows: [row('4', VESTA), row('1', VESTA)], enriched: true, fetchedAt: NOW, source: 'JPL', sourceVersion: '1.0' }
		const state = proxy(initialMinorBodyFinderState())
		state.draft = initialDraft(NOW, SITE.timeZone)

		const searched = searchMinorBodyFinder(state, SITE, io)
		expect(state.loadingSince).toBe(NOW)
		pages.shift()?.(Response.json(first))
		await searched
		await selectMinorBodyRow(state, first.rows[0], io)

		state.draft.vmagMax = 12
		const again = searchMinorBodyFinder(state, SITE, io)
		expect(state.stale).toBeTrue()
		expect(state.result).toEqual(first)
		expect(state.selected?.designation).toBe('4')
		const moved = { ...row('4', VESTA), maxObservableMinutes: 100 }
		pages.shift()?.(Response.json({ ...first, rows: [moved] }))
		await again
		expect(state.stale).toBeFalse()
		expect(state.selected?.maxObservableMinutes).toBe(100)

		state.draft.vmagMax = 10
		const abandoned = searchMinorBodyFinder(state, SITE, io)
		keepCurrentMinorBodyList(state)
		expect(state.search?.filters.vmagMax).toBe(12)
		expect(state.loading).toBeFalse()
		pages.shift()?.(Response.json({ ...first, rows: [] }))
		await abandoned
		expect(state.result?.rows).toHaveLength(1)
	})

	test('a tab opens on the coming evening once the Sun has risen', () => {
		// Sunset 2026-12-05 17:30 and sunrise 2026-12-06 07:10 in Denver.
		const events = [
			{ kind: 'sunset', time: Date.UTC(2026, 11, 6, 0, 30) },
			{ kind: 'sunrise', time: Date.UTC(2026, 11, 6, 14, 10) },
			{ kind: 'sunset', time: Date.UTC(2026, 11, 7, 0, 30) },
		] as const
		expect(openingEvening(Date.UTC(2026, 11, 6, 8), SITE.timeZone, events)).toBe('2026-12-05')
		expect(openingEvening(Date.UTC(2026, 11, 6, 16), SITE.timeZone, events)).toBe('2026-12-06')
		expect(openingEvening(Date.UTC(2026, 11, 6, 16), SITE.timeZone, [])).toBe('2026-12-05')
	})

	test('filters it cannot read change only the reason shown', async () => {
		const state = proxy(initialMinorBodyFinderState())
		state.draft.vmagMax = 30
		expect(await searchMinorBodyFinder(state, SITE, { now: () => NOW, fetch: () => Promise.reject(new Error('not asked')) })).toBeFalse()
		expect(state.inputError).toContain('faintest magnitude')
		expect(state.search).toBeUndefined()
	})

	test('the actions wait for the SPK-ID, from SBDB on the row or the details', async () => {
		const state = proxy(initialMinorBodyFinderState())
		const io: MinorBodyFinderIo = { now: () => NOW, fetch: () => Promise.resolve(Response.json({ kind: 'notFound', message: 'none' })) }
		await selectMinorBodyRow(state, row('2026 XK1'), io)
		expect(selectedIdentity(state)).toBeUndefined()
		state.enrichments['2026 XK1'] = { ...VESTA, spkId: '54500001' }
		expect(selectedIdentity(state)).toEqual({ spkId: '54500001', designation: '2026 XK1', name: '2026 XK1' })
	})

	test('at most the batch limit of rows can be checked', () => {
		const state = proxy(initialMinorBodyFinderState())
		for (let i = 0; i < MAX_BATCH_OBJECTS + 3; i++) toggleMinorBodyChecked(state, `${i}`)
		expect(state.checked).toHaveLength(MAX_BATCH_OBJECTS)
		toggleMinorBodyChecked(state, '0')
		expect(state.checked).not.toContain('0')
	})
})

describe('formats', () => {
	test('a comet magnitude says whether it is total or nuclear', () => {
		expect(formatPredictedMagnitude(7.43, 'V')).toBe('7.4')
		expect(formatPredictedMagnitude(13.8, 'total')).toBe('13.8 T')
		expect(formatPredictedMagnitude(14.3, 'nuclear')).toBe('14.3 N')
		expect(formatPredictedMagnitude(undefined, 'V')).toBeUndefined()
		expect(formatMinutes(309)).toBe('5 h 09 min')
		expect(formatMinutes(45)).toBe('45 min')
	})

	test('an evening names its weekday, a class its name, and a poor orbit its facts', () => {
		expect(formatEvening('2026-12-04')).toBe('Fri 4 Dec')
		expect(formatEvening('')).toBe('')
		expect(describeBodyKind('asteroid', 'APO')).toBe('Asteroid · Apollo (APO)')
		expect(describeBodyKind('comet', undefined)).toBe('Comet')
		expect(poorOrbitFacts({ dataArcDays: 1, conditionCode: 7 })).toBe('Orbit from 1 day of observations, condition code 7')
		expect(poorOrbitFacts({ dataArcDays: undefined, conditionCode: undefined })).toBe('Orbit from an unknown span of observations')
	})

	test('the position is read at transit, or now, or at the middle of a night without transit', () => {
		expect(positionTime(row('4'), NIGHT, 'transit', NOW)).toBe(Date.UTC(2026, 11, 6, 6, 23))
		expect(positionTime(row('4'), NIGHT, 'now', NOW)).toBe(NOW)
		expect(positionTime({ transit: undefined }, NIGHT, 'transit', NOW)).toBe(NIGHT.time)
	})
})

describe('motion', () => {
	test('rate and direction on the sky between two places', () => {
		const arcminute = Math.PI / 10_800
		const north = motionBetween({ time: 0, rightAscension: 1, declination: 0 }, { time: 600_000, rightAscension: 1, declination: 10 * arcminute })!
		expect(arcseconds(north.rate)).toBeCloseTo(60, 6)
		expect(north.positionAngle).toBeCloseTo(0, 9)
		const east = motionBetween({ time: 0, rightAscension: 1, declination: 0.5 }, { time: 60_000, rightAscension: 1 + arcminute, declination: 0.5 })!
		expect(arcseconds(east.rate)).toBeCloseTo(60 * Math.cos(0.5), 3)
		expect(east.positionAngle).toBeCloseTo(Math.PI / 2, 3)
		const west = motionBetween({ time: 0, rightAscension: 1, declination: 0 }, { time: 60_000, rightAscension: 1 - arcminute, declination: 0 })!
		expect(west.positionAngle).toBeCloseTo((3 * Math.PI) / 2, 6)
		expect(motionBetween({ time: 0, rightAscension: 1, declination: 0 }, { time: 0, rightAscension: 2, declination: 0 })).toBeUndefined()
	})

	test('the longest untrailed exposure is a pixel of motion', () => {
		const rate = 60 / 206_264.80624709636
		expect(untrailedExposure(rate, 1.5)).toBeCloseTo(1.5, 9)
		expect(untrailedExposure(rate, undefined)).toBeUndefined()
		expect(untrailedExposure(0, 1.5)).toBeUndefined()
	})
})

describe('kernels', () => {
	const span = { start: NIGHT.darkStart!, end: NIGHT.darkEnd! }

	test('a kernel covers the night, another date, or the body has none', () => {
		const covering = kernel('a', 1, Date.UTC(2026, 11, 5), Date.UTC(2027, 0, 5))
		const other = kernel('b', 2, Date.UTC(2026, 6, 1), Date.UTC(2026, 7, 1))
		expect(kernelNightStatus([covering], span)).toBe('covers')
		expect(kernelNightStatus([other], span)).toBe('outside')
		expect(kernelNightStatus([{ ...covering, enabled: false }], span)).toBe('outside')
		expect(kernelNightStatus([], span)).toBe('none')
		expect(bodyKernels([covering, other], '20000004').map((e) => e.id)).toEqual(['b', 'a'])
		expect(bodyKernels([covering], '1')).toEqual([])
	})

	test('a kernel made before the current JPL orbit is outdated; an orbit from the MPC never says so', () => {
		const made = kernel('a', Date.UTC(2026, 11, 1), 0, 1)
		expect(kernelOutdated(made, { solutionDate: Date.UTC(2026, 11, 4) })).toBeTrue()
		expect(kernelOutdated(made, { solutionDate: Date.UTC(2026, 10, 4) })).toBeFalse()
		expect(kernelOutdated(made, { solutionDate: undefined })).toBeFalse()
	})

	test('an older kernel answers when the newest does not cover the night or the body prefers another', () => {
		const old = kernel('old', 1, Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1))
		const coverage = (kernels: readonly string[]): SpiceKernelCoverage => ({ target: 20000004, time: NIGHT.time, generation: 1, available: true, kernels })
		const newestElsewhere = kernel('new', 2, Date.UTC(2027, 0, 1), Date.UTC(2027, 1, 1))
		expect(olderKernelUsed(coverage(['old', 'de440s']), [newestElsewhere, old])).toBe('coverage')
		const newestCovering = kernel('new', 2, Date.UTC(2026, 11, 1), Date.UTC(2027, 0, 1))
		expect(olderKernelUsed(coverage(['old', 'de440s']), [newestCovering, old])).toBe('preference')
		expect(olderKernelUsed(coverage(['old', 'de440s']), [{ ...newestCovering, enabled: false }, old])).toBe('disabled')
		expect(olderKernelUsed(coverage(['new', 'de440s']), [newestCovering, old])).toBeUndefined()
		expect(olderKernelUsed({ ...coverage([]), available: false }, [newestCovering, old])).toBeUndefined()
	})

	test('the suggested window is the fewest months from today holding the night', () => {
		const night = (days: number) => ({ start: span.start + days * 86_400_000, end: span.end + days * 86_400_000 })
		expect(suggestedKernelWindow(NOW, night(0))).toEqual({ months: 1, monthsBefore: 0 })
		expect(suggestedKernelWindow(NOW, night(20))).toEqual({ months: 1, monthsBefore: 0 })
		expect(suggestedKernelWindow(NOW, night(45))).toEqual({ months: 2, monthsBefore: 0 })
		expect(suggestedKernelWindow(NOW, night(-10))).toEqual({ months: 1, monthsBefore: 1 })
	})

	test('Generate Kernel hands the body to the library form and generates nothing', () => {
		const pending: { pending?: Parameters<typeof generateKernelFor>[0] } = {}
		const route = proxy<RouteState>({ route: { workspace: 'planner', tool: 'observing-planner' }, lastPlaces: {} })
		const paths: unknown[] = []
		generateKernelFor({ body: { spkId: '20000004', designation: '4', name: '4 Vesta' }, months: 1, source: 'horizons' }, pending, route, { pushState: (_: unknown, __: string, path?: string | URL | null) => void paths.push(path) })
		expect(pending.pending).toEqual({ body: { spkId: '20000004', designation: '4', name: '4 Vesta' }, months: 1, source: 'horizons' })
		expect(route.route).toEqual({ workspace: 'tools', tool: 'spice-kernel-library' })
		expect(paths).toEqual(['/tools/spice-kernel-library'])
	})
})

describe('sky', () => {
	test('Show in Sky selects by SPK-ID and moves the clock only at transit', () => {
		const handoff = () => {
			const sky = proxy<SkyState>({ following: false, panel: 'display' })
			const clock = proxy<SkyClock>({ mode: 'now', anchor: 0, startedAt: 0, rate: 1 })
			const route = proxy<RouteState>({ route: { workspace: 'planner', tool: 'observing-planner' }, lastPlaces: {} })
			return { sky, clock, route, io: { fetch: () => Promise.resolve(Response.json({ position: {} })), time: () => clock.anchor }, history: { pushState: () => undefined } }
		}
		const body = { spkId: '20000004', designation: '4', name: '4 Vesta' }
		const now = handoff()
		showMinorBodyInSky(body, SITE, undefined, now)
		expect(now.sky.selection).toMatchObject({ key: 'minor:20000004', name: '4 Vesta', category: 'minorBody' })
		expect(now.clock.mode).toBe('now')
		expect(now.route.route).toEqual({ workspace: 'sky' })
		const atTransit = handoff()
		showMinorBodyInSky(body, SITE, Date.UTC(2026, 11, 6, 6, 23), atTransit)
		expect(atTransit.clock).toMatchObject({ mode: 'fixed', anchor: Date.UTC(2026, 11, 6, 6, 23) })
	})
})

describe('recent discoveries', () => {
	const catalogRow = { ...VESTA, spkId: '54687074', designation: '2026 XP', fullName: '(2026 XP)', poorlyDetermined: true, designated: { year: 2026, month: 12, firstDay: 1, lastDay: 15 } } as const

	test('searches SBDB without a night, keeping the class counts of the first page on the next', async () => {
		const requests: { readonly url: string; readonly body: { readonly page?: number } }[] = []
		const io: MinorBodyFinderIo = {
			now: () => NOW,
			fetch: (url, init) => {
				const body = JSON.parse(init?.body as string) as { readonly page: number }
				requests.push({ url, body })
				return Promise.resolve(Response.json({ filters: {}, total: 620, page: body.page, pageSize: 50, rows: [catalogRow], classCounts: body.page === 1 ? { APO: 2 } : undefined, fetchedAt: NOW, source: 'SBDB', sourceVersion: '1.0' }))
			},
		}
		const state = proxy(initialMinorBodyFinderState())
		state.draft = { ...state.draft, firstObservedWithinDays: 7, kind: 'a', group: 'neo', classes: ['APO'], observableOnly: false }
		expect(draftLens(state.draft)).toBe('recent')
		expect(await searchMinorBodyCatalog(state, io)).toBeTrue()
		expect(state.listed).toBe('recent')
		expect(minorBodyDraftPending(state)).toBeFalse()
		state.draft.observableOnly = true
		expect(minorBodyDraftPending(state)).toBeTrue()
		expect(requests[0]).toEqual({ url: '/api/minor-body-finder/catalog', body: { filters: { firstObservedWithinDays: 7, kind: 'a', group: 'neo', classes: ['APO'] }, page: 1, pageSize: 50, refresh: false } as never })
		await pageMinorBodyCatalog(state, 2, io)
		expect(state.catalogResult).toMatchObject({ page: 2, classCounts: { APO: 2 } })
	})

	test('a search of the other list forgets the selection and the rows of the first', async () => {
		const state = proxy(initialMinorBodyFinderState())
		const page: MinorBodyFinderPage = { filters: draftFilters(initialDraft(NOW, 'UTC')) as never, night: NIGHT, total: 1, capped: false, shown: 1, page: 1, pageSize: 50, rows: [row('4', VESTA)], enriched: true, fetchedAt: NOW, source: 'JPL', sourceVersion: '1.0' }
		const io: MinorBodyFinderIo = {
			now: () => NOW,
			fetch: (url) => Promise.resolve(Response.json(url.endsWith('/search') ? page : url.endsWith('/catalog') ? { filters: {}, total: 1, page: 1, pageSize: 50, rows: [catalogRow], fetchedAt: NOW, source: 'SBDB', sourceVersion: '1.0' } : { kind: 'notFound', message: 'none' })),
		}
		await searchMinorBodyFinder(state, SITE, io)
		await selectMinorBodyRow(state, row('4', VESTA), io)
		state.draft = { ...state.draft, firstObservedWithinDays: 30, observableOnly: false }
		await searchMinorBodyCatalog(state, io)
		expect(state.selected).toBeUndefined()
		expect(state.object).toBeUndefined()
		expect(state.result).toBeUndefined()
		await selectMinorBodyCatalogRow(state, catalogRow, io)
		expect(state.catalogSelected?.designation).toBe('2026 XP')
		state.draft.observableOnly = true
		await searchMinorBodyFinder(state, SITE, io)
		expect(state.listed).toBe('night')
		expect(state.catalogSelected).toBeUndefined()
		expect(state.catalogResult).toBeUndefined()
	})

	test('asks JPL whether one recent discovery is observable on the evening', async () => {
		const requests: unknown[] = []
		const io: MinorBodyFinderIo = { now: () => NOW, fetch: (_url, init) => (requests.push(JSON.parse(init?.body as string)), Promise.resolve(Response.json({ night: NIGHT, fetchedAt: NOW }))) }
		const state = proxy(initialMinorBodyFinderState())
		await checkMinorBodyTonight(state, '2026 XP', SITE, '2026-12-05', 25, io)
		expect(requests[0]).toEqual({ site: { latitude: 39.74, longitude: -104.98, elevation: 1609, timeZone: 'America/Denver' }, eveningDate: '2026-12-05', elevationMin: 25, designation: '2026 XP' })
		expect(state.catalogTonight).toMatchObject({ night: NIGHT })
		expect(state.catalogTonight?.row).toBeUndefined()
	})

	test('a designation names its half-month', () => {
		expect(formatDesignated({ year: 2026, month: 12, firstDay: 1, lastDay: 15 })).toBe('2026 Dec 1–15')
		expect(formatDesignated({ year: 2024, month: 2, firstDay: 16, lastDay: 29 })).toBe('2024 Feb 16–29')
	})
})
