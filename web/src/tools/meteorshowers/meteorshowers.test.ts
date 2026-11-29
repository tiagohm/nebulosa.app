import { describe, expect, test } from 'bun:test'
import type { MeteorShowersCalendarEntry, MeteorShowersSources } from 'api'
import { shiftMonth } from '../../location/calendar'
import { parseRoute, routePath } from '../../shell/route'
import type { PlannerIo } from '../planetary/planetary'
import { meteorCalendarWeeks } from './MeteorShowerCalendar'
import { addDays, calendarRequests, createMeteorShowersState, daysBetween, listQuery, loadActivity, loadCalendar, loadEvening, loadForecast, loadNight, loadPage, observingRequest, rankingRequest, rankingStartEvening, selectShower, setEvening } from './meteorshowers'
import { bestWindow, formatEvening, formatNightsAway, formatOccurrencePeak, formatOccurrencePeriod, formatPeak, occurrenceInstant } from './meteorshowers.format'
import { handleMeteorShowersEvent, type MeteorShowerSourcesState, refreshIauCatalog } from './meteorshowers.sources'
import { windowsWeather } from './meteorshowers.weather'

const NOW = Date.UTC(2026, 10, 9, 15)
const DEG = Math.PI / 180
const SITE = { name: 'São Paulo', latitude: -23.55, longitude: -46.633, elevation: 760, timeZone: 'America/Sao_Paulo' }

function json(body: unknown, status: number = 200) {
	return new Response(JSON.stringify(body), { status })
}

// A fake IO answering each request with the next queued responder, recording the requests.
function fakeIo(...responders: ((url: string) => Response)[]) {
	const requests: { url: string; body?: unknown }[] = []
	const io: PlannerIo = {
		fetch: (url, init) => {
			requests.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined })
			const next = responders.shift()
			return Promise.resolve(next ? next(url) : json({}))
		},
		time: () => NOW,
	}
	return { io, requests }
}

function sources(revision: number): MeteorShowersSources {
	return { iau: { origin: 'refreshed', source: 'IAU Meteor Data Center', version: '2026-11-03', sha256: 'x', url: 'u', recordCount: 1, solutionCount: 1, revision, refreshing: false }, visual: { revision: 1, showerCount: 13, sources: [], annualPredictionYears: [2026, 2027] } }
}

describe('requests', () => {
	test('each section asks for its own listing and the reachable filter needs a latitude', () => {
		const state = { ...createMeteorShowersState(), section: 'upcoming' as const }
		expect(listQuery(state, undefined)).toBe('visual=true&sort=nextPeak&offset=0&limit=25')
		expect(listQuery({ ...state, section: 'active', query: ' gem ' }, undefined)).toBe('query=gem&active=true&sort=nextPeak&offset=0&limit=25')
		expect(listQuery({ ...state, section: 'all', status: 'removed', offset: 25 }, undefined)).toBe('status=removed&sort=name&offset=25&limit=25')
		expect(listQuery({ ...state, reachable: true }, undefined)).not.toContain('latitude')
		expect(listQuery({ ...state, reachable: true }, -23.55)).toBe('visual=true&sort=nextPeak&latitude=-23.55&minimumAltitude=20&offset=0&limit=25')
	})

	test('the calendar of the upcoming section is the curated showers, never the removed records', () => {
		expect(calendarRequests('2026-06', 'upcoming')).toEqual([{ year: 2026, fromMonth: 5, toMonth: 7, filter: { visual: true } }])
		expect(calendarRequests('2027-01', 'all')[0].filter).toEqual({ status: ['established', 'working', 'toBeEstablished'] })
	})

	test('the calendar of a month reads the months beside it, across the turn of a year', () => {
		const filter = { visual: true }
		expect(calendarRequests('2026-12', 'upcoming')).toEqual([
			{ year: 2026, fromMonth: 11, toMonth: 12, filter },
			{ year: 2027, fromMonth: 1, toMonth: 1, filter },
		])
		expect(calendarRequests('2027-01', 'upcoming')).toEqual([
			{ year: 2026, fromMonth: 12, toMonth: 12, filter },
			{ year: 2027, fromMonth: 1, toMonth: 2, filter },
		])
	})

	test('an event early on the first UTC day of the next month is shown on the last date of the month west of UTC', async () => {
		const event = { id: 'QUA-2027-1', number: 10, year: 2027, kind: 'outburst', relation: 'secondary', time: Date.UTC(2027, 0, 1, 2), showerId: 'iau:10', attribution: 'Test', confidence: 'low' }
		const occurrence = { visual: { start: Date.UTC(2026, 11, 28), end: Date.UTC(2027, 0, 12), peak: Date.UTC(2027, 0, 4) } }
		const entry = { id: 'iau:10', name: 'Quadrantids', status: 'established', visual: true, occurrence }
		const december = { revision: 1, start: Date.UTC(2026, 10, 1), end: Date.UTC(2027, 0, 1), entries: [entry], annualEvents: [] }
		const january = { revision: 1, start: Date.UTC(2027, 0, 1), end: Date.UTC(2027, 1, 1), entries: [entry], annualEvents: [event] }
		const { io, requests } = fakeIo(
			() => json(december),
			() => json(january),
		)
		const state = { ...createMeteorShowersState(), section: 'upcoming' as const, month: '2026-12' }
		await loadCalendar(state, io)
		expect(requests).toHaveLength(2)
		expect(state.calendar?.entries).toHaveLength(1)
		const day = meteorCalendarWeeks('2026-12', state.calendar!.entries, 'America/Sao_Paulo', state.calendar!.annualEvents)
			.flat()
			.find((each) => each.date === '2026-12-31')
		expect(day?.inMonth).toBeTrue()
		expect(day?.events.map((each) => each.id)).toEqual(['QUA-2027-1'])
	})

	test('a night asks for the darkness and altitudes in radians, and the evening defaults to tonight', async () => {
		const state = createMeteorShowersState()
		expect(observingRequest({ ...state, darkness: 'nautical', moonSeparation: 30 }, SITE, '2026-12-13')).toMatchObject({ eveningDate: '2026-12-13', maximumSolarAltitude: -12 * DEG, minimumRadiantAltitude: 20 * DEG, minimumMoonSeparation: 30 * DEG })
		selectShower(state, 'iau:4')
		const { io, requests } = fakeIo(() => json({ kind: 'geometric', windows: [], reasons: ['noSupportedActivity'], samples: [] }))
		await loadNight(state, SITE, io)
		expect(state.eveningDate).toBe('2026-11-09')
		expect(requests[0].url).toBe('/api/meteor-showers/iau%3A4/observing')
		expect(state.night?.reasons).toEqual(['noSupportedActivity'])
	})

	test('the night is the default section and reads the curated showers of the evening with the constraints', async () => {
		const state = createMeteorShowersState()
		expect(state.section).toBe('night')
		const { io, requests } = fakeIo(() => json({ revision: 0, eveningDate: '2026-11-09', night: {}, showers: [], otherActive: 3 }))
		await loadEvening(state, SITE, io)
		expect(requests[0].url).toBe('/api/meteor-showers/night')
		expect(requests[0].body).toMatchObject({ eveningDate: '2026-11-09', maximumSolarAltitude: -18 * DEG, minimumRadiantAltitude: 20 * DEG })
		expect(state.evening?.otherActive).toBe(3)

		setEvening(state, SITE, { days: 1 }, io)
		expect(state.eveningDate).toBe('2026-11-10')
		setEvening(state, SITE, { date: '2026-12-13' }, io)
		expect(state.eveningDate).toBe('2026-12-13')
		expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
		expect(daysBetween('2026-11-17', '2026-12-13')).toBe(26)
	})

	test('a search that finds nothing in a section counts the matches of the whole catalog', async () => {
		const state = { ...createMeteorShowersState(), section: 'upcoming' as const, query: 'phoenicids' }
		const { io, requests } = fakeIo(
			() => json({ revision: 0, time: NOW, total: 0, offset: 0, showers: [] }),
			() => json({ revision: 0, time: NOW, total: 9, offset: 0, showers: [] }),
		)
		await loadPage(state, undefined, io)
		expect(requests[1].url).toBe('/api/meteor-showers?query=phoenicids&limit=1')
		expect(state.otherMatches).toBe(9)
	})

	test('a failed page shows why and forgets the previous one', async () => {
		const state = createMeteorShowersState()
		await loadPage(state, undefined, fakeIo(() => json({ revision: 0, time: NOW, total: 1, offset: 0, showers: [] })).io)
		expect(state.page?.total).toBe(1)
		await loadPage(state, undefined, fakeIo(() => json({ error: 'down', code: 'x' }, 500)).io)
		expect(state.page).toBeUndefined()
		expect(state.pageError).toBe('down')
	})

	test('selecting another shower forgets the detail and the night of the previous one', () => {
		const state = createMeteorShowersState()
		selectShower(state, 'iau:4')
		state.night = { kind: 'geometric' } as never
		selectShower(state, 'iau:7')
		expect(state.night).toBeUndefined()
		expect(state.detail).toBeUndefined()
	})

	test('a link names a shower by its id', () => {
		expect(parseRoute('/tools/meteor-showers/iau%3A4')).toEqual({ workspace: 'tools', tool: 'meteor-showers', meteorShower: 'iau:4' })
		expect(routePath({ workspace: 'tools', tool: 'meteor-showers', meteorShower: 'iau:4' })).toBe('/tools/meteor-showers/iau%3A4')
		expect(parseRoute('/tools/meteor-showers')).toEqual({ workspace: 'tools', tool: 'meteor-showers' })
	})
})

describe('format', () => {
	test('a maximum is never shown more precisely than its published solar longitude', () => {
		const time = Date.UTC(2026, 11, 14, 13, 41)
		expect(formatPeak(time, 0, 'UTC')).toBe('2026-12-14 (± 1 day)')
		expect(formatPeak(time, 1, 'UTC')).toBe('2026-12-14 13h (± 2 h)')
		expect(formatPeak(time, 2, 'UTC')).toBe('2026-12-14 13:41')
	})

	test('the IAU mean reference is never called a maximum, and a visual period is shown in calendar days', () => {
		const iau = { iau: { start: Date.UTC(2026, 10, 20), end: Date.UTC(2026, 11, 25), reference: Date.UTC(2026, 11, 13) } }
		expect(formatOccurrencePeak(iau, 'UTC')).toBe('IAU reference 2026-12-13 (mean, not a maximum)')
		expect(formatOccurrencePeak(undefined, 'UTC')).toBe('Maximum unknown')
		const visual = { visual: { start: Date.UTC(2026, 11, 4), end: Date.UTC(2026, 11, 21) - 1, peak: Date.UTC(2026, 11, 14, 13), peakSolarLongitude: 262.2 * DEG, peakSolarLongitudeDecimals: 1, typicalZhr: 150, sourceId: 'imo2026' as const } }
		expect(formatOccurrencePeriod(visual, 'America/Sao_Paulo')).toBe('2026-12-04 to 2026-12-20')
		expect(occurrenceInstant({ ...iau, ...visual })).toBe(visual.visual.peak)
	})
})

describe('night', () => {
	test('a night names its best window, how far its maximum is, and its weekday', () => {
		expect(
			bestWindow([
				{ radiantSineHours: 0.4, id: 1 },
				{ radiantSineHours: 1.5, id: 2 },
			])?.id,
		).toBe(2)
		expect(bestWindow([])).toBeUndefined()
		expect([0, 1, -1, 3, -2].map(formatNightsAway)).toEqual(['this night', 'the next night', 'the night before', 'in 3 nights', '2 nights ago'])
		expect(formatEvening('2026-11-17')).toBe('Tue 2026-11-17')
	})
})

describe('calendar', () => {
	test('a month marks each maximum on its date and counts the showers active that day', () => {
		const entry = (id: string, start: number, end: number, peak: number): MeteorShowersCalendarEntry => ({ id, name: id, code: id, status: 'established', visual: true, occurrence: { visual: { start, end, peak, peakSolarLongitude: 0, peakSolarLongitudeDecimals: 1, sourceId: 'imo2026' } } })
		const weeks = meteorCalendarWeeks('2026-12', [entry('GEM', Date.UTC(2026, 11, 4), Date.UTC(2026, 11, 21) - 1, Date.UTC(2026, 11, 14, 13)), entry('URS', Date.UTC(2026, 11, 17), Date.UTC(2026, 11, 27) - 1, Date.UTC(2026, 11, 22, 22))], 'UTC')
		const days = weeks.flat()
		expect(weeks.every((week) => week.length === 7)).toBe(true)
		expect(days[0].date).toBe('2026-11-30')
		expect(days.find((day) => day.date === '2026-12-14')!.peaks.map((peak) => peak.id)).toEqual(['GEM'])
		expect(days.find((day) => day.date === '2026-12-18')!.active).toBe(2)
		expect(days.find((day) => day.date === '2026-12-03')!.active).toBe(0)
		expect(shiftMonth('2026-12', 1)).toBe('2027-01')
	})
})

describe('sources', () => {
	test('an event of another tab raises the revision, and an older snapshot never lowers it', () => {
		const state: MeteorShowerSourcesState = { revision: 1, refreshing: false }
		handleMeteorShowersEvent(state, { type: 'meteorShowers:changed', revision: 2, sources: sources(2) })
		expect(state.revision).toBe(2)
		handleMeteorShowersEvent(state, { type: 'meteorShowers:changed', revision: 1, sources: sources(1) })
		expect(state.revision).toBe(2)
	})

	test('a failed refresh keeps the server reason', async () => {
		const state: MeteorShowerSourcesState = { revision: 0, refreshing: false }
		const request = ((url: string) => Promise.resolve(url.endsWith('/refresh') ? json({ error: 'The IAU Meteor Data Center could not be reached', code: 'upstreamUnavailable' }, 502) : json(sources(0)))) as typeof fetch
		expect(await refreshIauCatalog(state, request)).toBe(false)
		expect(state.error).toBe('The IAU Meteor Data Center could not be reached')
		expect(state.refreshing).toBe(false)
	})
})

describe('rates and ranking', () => {
	test('a ranking starts at an evening the shower is active on, else around its maximum, never before its activity', () => {
		const geminids = { visual: { start: Date.UTC(2026, 11, 4), end: Date.UTC(2026, 11, 21) - 1, peak: Date.UTC(2026, 11, 14, 13), peakSolarLongitude: 262.2 * DEG, peakSolarLongitudeDecimals: 1, typicalZhr: 150, sourceId: 'imo2026' as const } }
		const zone = 'America/Sao_Paulo'
		expect(rankingStartEvening([geminids], '2026-12-10', 14, zone)).toBe('2026-12-10')
		expect(rankingStartEvening([geminids], '2026-11-17', 14, zone)).toBe('2026-12-06')
		expect(rankingStartEvening([geminids], '2026-11-17', 31, zone)).toBe('2026-12-04')
	})

	test('assumptions are sent only when modelled rates are on, and a ranking spans at most 31 evenings', () => {
		const state = createMeteorShowersState()
		expect(observingRequest(state, SITE, '2026-12-13').assumptions).toBeUndefined()
		const modelled = { ...state, rates: { enabled: true, limitingMagnitude: 6, obstructedPercent: 20 } }
		expect(observingRequest(modelled, SITE, '2026-12-13').assumptions).toEqual({ limitingMagnitude: 6, obstructedFraction: 0.2 })
		const ranking = rankingRequest({ ...modelled, rankedNights: 60 }, SITE, '2026-12-05')
		expect(ranking).toMatchObject({ startEveningDate: '2026-12-05', nights: 31, assumptions: { limitingMagnitude: 6, obstructedFraction: 0.2 } })
		expect('eveningDate' in ranking).toBe(false)
	})
})

describe('weather', () => {
	const HOUR = 3600000
	const forecast = (state: 'fresh' | 'stale', cloud: number, rain: number) => ({
		latitude: 0,
		longitude: 0,
		generatedAt: NOW,
		meteorology: { source: { provider: 'openMeteo' as const, state }, samples: [0, 1, 2].map((i) => ({ time: NOW + i * HOUR, cloudCover: cloud, precipitationProbability: rain })) },
		astronomy: { source: { provider: 'sevenTimer' as const, state }, cellDegrees: 1, samples: [{ time: NOW, transparency: 3 as const }] },
	})

	test('only a fresh forecast is assessed, and a window beyond it is said to be so', () => {
		const window = { start: NOW, end: NOW + 2 * HOUR }
		expect(windowsWeather(forecast('fresh', 10, 5), [window])[0]).toEqual({ ...window, cloudCover: 10, precipitationProbability: 5, transparency: 3, assessment: 'favorable' })
		expect(windowsWeather(forecast('fresh', 50, 5), [window])[0].assessment).toBe('variable')
		expect(windowsWeather(forecast('fresh', 80, 5), [window])[0].assessment).toBe('unfavorable')
		expect(windowsWeather(forecast('stale', 10, 5), [window])[0].assessment).toBe('unassessed')
		expect(windowsWeather(forecast('fresh', 10, 5), [{ start: NOW + 10 * HOUR, end: NOW + 12 * HOUR }])[0]).toMatchObject({ assessment: 'notCovered', cloudCover: undefined })
	})
})

test('the forecast of a place is read again once older than the server keeps it fresh', async () => {
	const state = createMeteorShowersState()
	const site = { name: 'Home', latitude: -23.5, longitude: -46.6, elevation: 760, timeZone: 'America/Sao_Paulo' }
	let now = NOW
	const requests: string[] = []
	const io: PlannerIo = { fetch: (url) => (requests.push(url), Promise.resolve(json({ meteorology: { samples: [] } }))), time: () => now }

	await loadForecast(state, site, 'p', io)
	await loadForecast(state, site, 'p', io)
	expect(requests).toHaveLength(1)
	now += 31 * 60_000
	await loadForecast(state, site, 'p', io)
	expect(requests).toHaveLength(2)
})

test('a failed activity curve is kept to show why', async () => {
	const state = createMeteorShowersState()
	state.selected = 'iau:4'
	const { io } = fakeIo(() => json({ error: 'The catalog is not available' }, 503))
	await loadActivity(state, 2026, io)
	expect(state.activity).toBeUndefined()
	expect(state.activityError).toBe('The catalog is not available')
})
