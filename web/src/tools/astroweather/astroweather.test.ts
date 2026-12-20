import { describe, expect, test } from 'bun:test'
import type { AstroWeatherForecast, AstroWeatherNight } from 'api'
import { proxy } from 'valtio'
import { resolveDisplayZone } from '../../location/zone'
import type { EclipseIo } from '../eclipse/eclipse'
import { type AstroWeatherState, coverage, firstNight, followCurrentNight, followSite, hasNextNight, keepNightsCurrent, loadCurrentNight, loadForecast, loadNight, moonSpanText, moonText, nightEnded, nightLight, nightTitle, siteKey, skyBands, stepNight } from './astroweather'

const SITE = { latitude: -22.4, longitude: -45.45, elevation: 850, timeZone: 'America/Sao_Paulo' }
const OTHER = { ...SITE, latitude: 10 }
const HOUR = 3_600_000
const NOW = Date.UTC(2026, 9, 31, 15)

const NIGHT = {
	sun: {
		localDate: '2026-10-31',
		start: Date.UTC(2026, 9, 31, 15),
		end: Date.UTC(2026, 10, 1, 15),
		sunset: Date.UTC(2026, 9, 31, 21),
		sunrise: Date.UTC(2026, 10, 1, 8),
		daylight: 'normal',
		civil: { state: 'normal' },
		nautical: { state: 'normal' },
		astronomical: { state: 'normal' },
		darkness: [{ start: Date.UTC(2026, 9, 31, 23), end: Date.UTC(2026, 10, 1, 6) }],
	},
	display: { start: Date.UTC(2026, 9, 31, 20), end: Date.UTC(2026, 10, 1, 9) },
	moon: { time: 0, illuminatedFraction: 0.5, phase: 'firstQuarter', above: [] },
} as AstroWeatherNight

const FORECAST = {
	latitude: -22.4,
	longitude: -45.45,
	generatedAt: NOW,
	meteorology: { source: { provider: 'openMeteo', state: 'fresh', validFrom: NOW, validTo: NOW + 190 * HOUR }, samples: [] },
	astronomy: { source: { provider: 'sevenTimer', state: 'fresh' }, cellDegrees: 0.1, samples: [] },
} as unknown as AstroWeatherForecast

function newState(initial: Partial<AstroWeatherState> = {}) {
	return proxy<AstroWeatherState>({ forecastLoading: false, nightLoading: false, ...initial })
}

// IO whose requests wait until released, recorded in order.
function deferred() {
	const calls: { url: string; init?: RequestInit; resolve: (response: Response) => void; reject: (error: unknown) => void }[] = []
	const io: EclipseIo = {
		time: () => NOW,
		fetch: (url, init) =>
			new Promise((resolve, reject) => {
				calls.push({ url, init, resolve, reject })
			}),
	}
	return { io, calls }
}

// IO answering at once, recording the URLs.
function answering() {
	const urls: string[] = []
	const io: EclipseIo = { time: () => NOW, fetch: (url) => (urls.push(url), Promise.resolve(Response.json(url.includes('forecast') ? FORECAST : NIGHT))) }
	return { io, urls }
}

// Body of a night request.
function nightBody(init: RequestInit | undefined) {
	return JSON.parse(init!.body as string)
}

describe('location and zone', () => {
	test('the same site again keys nothing and asks for nothing', async () => {
		const state = newState()
		const { io, urls } = answering()
		followSite(state, SITE, io)
		await Bun.sleep(0)
		const key = state.siteKey
		urls.length = 0

		followSite(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual([])
		expect(state.siteKey).toBe(key)
		expect(siteKey(SITE)).toBe(key!)
		expect(state.night).toBeDefined()
		expect(state.forecast).toBeDefined()
	})

	test('the night is named in the zone of the location even when the times are shown in UTC', () => {
		const state = newState()
		expect(resolveDisplayZone({ displayTimeZone: 'utc' }, undefined, SITE).zone).toBe('UTC')

		const { io, calls } = deferred()
		followSite(state, { ...SITE, name: 'Home' }, io)
		expect(calls[0].url).toBe('/api/astro-weather/forecast?latitude=-22.4&longitude=-45.45')
		expect(nightBody(calls[1].init)).toEqual({ observer: { latitude: -22.4, longitude: -45.45, elevation: 850 }, timeZone: 'America/Sao_Paulo', time: NOW })
	})

	test('another zone of the location is another night, and clears the values', () => {
		const state = newState()
		const { io, calls } = deferred()
		followSite(state, SITE, io)
		state.night = NIGHT
		followSite(state, { ...SITE, timeZone: 'UTC' }, io)
		expect(state.night).toBeUndefined()
		expect(nightBody(calls.at(-1)!.init).timeZone).toBe('UTC')
	})
})

describe('requests', () => {
	test('opening a site reads its forecast and the night of now', async () => {
		const state = newState()
		const { io, urls } = answering()
		followSite(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual(['/api/astro-weather/forecast?latitude=-22.4&longitude=-45.45', '/api/astro-weather/night'])
		expect(state.forecast?.generatedAt).toBe(NOW)
		expect(state.night?.sun.localDate).toBe('2026-10-31')
		expect(state.forecastLoading).toBeFalse()
	})

	test('coming back to the same site asks for nothing while the forecast is recent', async () => {
		const state = newState()
		const { io, urls } = answering()
		followSite(state, SITE, io)
		await Bun.sleep(0)
		urls.length = 0

		followSite(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual([])
	})

	test('a screen that only shows tonight goes back to the current night from a later one, and asks for nothing on it', async () => {
		const state = newState()
		const { io, urls } = answering()
		followCurrentNight(state, SITE, io)
		await Bun.sleep(0)
		expect(state.night?.sun.start).toBe(NIGHT.sun.start)
		urls.length = 0

		followCurrentNight(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual([])

		// The Weather tab stepped to the next night, which has not ended.
		state.night = { ...NIGHT, sun: { ...NIGHT.sun, start: NIGHT.sun.end, end: NIGHT.sun.end + 24 * HOUR }, display: { start: NIGHT.display.start + 24 * HOUR, end: NIGHT.display.end + 24 * HOUR } }
		followCurrentNight(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual(['/api/astro-weather/night'])
		expect(state.night?.sun.start).toBe(NIGHT.sun.start)
	})

	test('a night that ended is replaced by the night of now when the tool is opened again', async () => {
		const state = newState()
		const { io, urls } = answering()
		followSite(state, SITE, io)
		await Bun.sleep(0)
		state.night = { ...NIGHT, display: { ...NIGHT.display, end: NOW } }
		urls.length = 0

		followSite(state, SITE, io)
		await Bun.sleep(0)
		expect(urls).toEqual(['/api/astro-weather/night'])
		expect(state.night?.display.end).toBe(NIGHT.display.end)
	})

	test('after the morning window the current night is the next one, before the Sun reaches its transit', async () => {
		const state = newState()
		const next = { ...NIGHT, sun: { ...NIGHT.sun, localDate: '2026-11-01', start: NIGHT.sun.end, end: NIGHT.sun.end + 24 * HOUR }, display: { start: NIGHT.display.start + 24 * HOUR, end: NIGHT.display.end + 24 * HOUR } }
		const times: number[] = []
		const io: EclipseIo = {
			time: () => NIGHT.display.end + HOUR,
			fetch: (_, init) => {
				const { time } = JSON.parse(init!.body as string)
				times.push(time)
				return Promise.resolve(Response.json(time < NIGHT.sun.end ? NIGHT : next))
			},
		}

		await loadCurrentNight(state, SITE, io)
		expect(times).toEqual([NIGHT.display.end + HOUR, NIGHT.sun.end])
		expect(state.night?.sun.localDate).toBe('2026-11-01')
		expect(firstNight(state.night!, io.time(), state.currentNightStart)).toBeTrue()
		expect(firstNight(state.night!, io.time())).toBeFalse()
	})

	test('the current night moves on when it ends while a later night is shown, which stays shown', async () => {
		const state = newState()
		const next = { ...NIGHT, sun: { ...NIGHT.sun, localDate: '2026-11-01', start: NIGHT.sun.end, end: NIGHT.sun.end + 24 * HOUR }, display: { start: NIGHT.display.start + 24 * HOUR, end: NIGHT.display.end + 24 * HOUR } }
		const later = { ...NIGHT, sun: { ...NIGHT.sun, localDate: '2026-11-02', start: next.sun.end, end: next.sun.end + 24 * HOUR }, display: { start: next.display.start + 24 * HOUR, end: next.display.end + 24 * HOUR } }
		let now = NOW
		const io: EclipseIo = { time: () => now, fetch: (_, init) => Promise.resolve(Response.json(JSON.parse(init!.body as string).time < NIGHT.sun.end ? NIGHT : next)) }
		state.siteKey = siteKey(SITE)

		await loadCurrentNight(state, SITE, io)
		expect(state.currentNightEnd).toBe(NIGHT.display.end)
		state.night = later
		expect(nightTitle(state.night, state.currentNightStart)).toBe('Mon 2026-11-02')

		now = NIGHT.display.end + HOUR
		await keepNightsCurrent(state, SITE, now, io)
		expect(state.night?.sun.localDate).toBe('2026-11-02')
		expect(state.currentNightStart).toBe(next.sun.start)
		expect(state.currentNightEnd).toBe(next.display.end)
		expect(nightTitle(state.night, state.currentNightStart)).toBe('Tomorrow, Mon 2026-11-02')
		expect(firstNight(next, now, state.currentNightStart)).toBeTrue()
	})

	test('a renewal of the current night for a site no longer followed changes nothing', async () => {
		const state = newState({ night: NIGHT, currentNightStart: NIGHT.sun.start, currentNightEnd: NIGHT.display.start, siteKey: siteKey(OTHER) })
		const { io } = answering()
		await keepNightsCurrent(state, SITE, NIGHT.display.start, io)
		expect(state.currentNightEnd).toBe(NIGHT.display.start)
	})

	test('stepping leaves the current night where it is', async () => {
		const state = newState()
		const { io } = answering()
		state.currentNightStart = NOW - 24 * HOUR
		await loadNight(state, SITE, NOW, io)
		expect(state.currentNightStart).toBe(NOW - 24 * HOUR)
	})

	test('stepping a night computes it and reads no forecast', async () => {
		const state = newState()
		const { io, urls } = answering()
		followSite(state, SITE, io)
		await Bun.sleep(0)
		urls.length = 0

		await stepNight(state, SITE, 1, io)
		expect(urls).toEqual(['/api/astro-weather/night'])
	})

	test('stepping asks for an instant just outside the night shown', async () => {
		const state = newState()
		state.night = NIGHT
		const { io, calls } = deferred()
		void stepNight(state, SITE, 1, io)
		void stepNight(state, SITE, -1, io)
		expect(JSON.parse(calls[0].init!.body as string).time).toBe(NIGHT.sun.end)
		expect(JSON.parse(calls[1].init!.body as string).time).toBe(NIGHT.sun.start - 1)
		calls[0].reject(new DOMException('aborted', 'AbortError'))
		calls[1].resolve(Response.json(NIGHT))
		await Bun.sleep(0)
	})

	test('another site forgets the old values at once and a late answer never returns', async () => {
		const state = newState()
		const { io, calls } = deferred()
		followSite(state, SITE, io)
		state.forecast = FORECAST
		state.night = NIGHT
		followSite(state, OTHER, io)
		expect(state.night).toBeUndefined()
		expect(state.forecast).toBeUndefined()

		const [oldForecast, oldNight, newForecast] = calls
		oldForecast.resolve(Response.json({ ...FORECAST, latitude: 1 }))
		oldNight.resolve(Response.json(NIGHT))
		await Bun.sleep(0)
		expect(state.forecast).toBeUndefined()
		expect(state.night).toBeUndefined()

		newForecast.resolve(Response.json(FORECAST))
		await Bun.sleep(0)
		expect(state.forecast?.latitude).toBe(-22.4)
	})

	test('a failed forecast leaves the night, and the reverse', async () => {
		const state = newState()
		const failing: EclipseIo = { time: () => NOW, fetch: () => Promise.resolve(Response.json({ error: 'No forecast service can be read', code: 'upstreamUnavailable' }, { status: 502 })) }
		state.night = NIGHT
		await loadForecast(state, SITE, failing)
		expect(state.forecastError).toBe('No forecast service can be read')
		expect(state.night).toBeDefined()

		state.forecast = FORECAST
		await loadNight(state, SITE, NOW, failing)
		expect(state.nightError).toBeDefined()
		expect(state.forecast).toBeDefined()
	})
})

describe('night title', () => {
	const night = (localDate: string, start: number) => ({ sun: { localDate, start } }) as AstroWeatherNight
	const current = Date.UTC(2026, 10, 17, 15)

	test('names the current and the next night, then only the weekday and the date', () => {
		expect(nightTitle(night('2026-11-17', current), current)).toBe('Tonight, Tue 2026-11-17')
		expect(nightTitle(night('2026-11-18', current + 86_400_000 + 60_000), current)).toBe('Tomorrow, Wed 2026-11-18')
		expect(nightTitle(night('2026-11-19', current + 2 * 86_400_000), current)).toBe('Thu 2026-11-19')
		expect(nightTitle(night('2026-11-17', current), undefined)).toBe('Tue 2026-11-17')
	})
})

describe('coverage', () => {
	test('of a night', () => {
		const span = { start: 100, end: 200 }
		expect(coverage(span, 50, 300)).toBe('full')
		expect(coverage(span, 50, 150)).toBe('partial')
		expect(coverage(span, 150, 300)).toBe('partial')
		expect(coverage(span, 250, 300)).toBe('none')
		expect(coverage(span, undefined, undefined)).toBe('none')
	})

	test('limits the nights offered', () => {
		expect(firstNight(NIGHT, NOW)).toBeTrue()
		expect(firstNight(NIGHT, NIGHT.sun.start - 1)).toBeFalse()
		expect(nightEnded(NIGHT, NIGHT.display.end - 1)).toBeFalse()
		expect(nightEnded(NIGHT, NIGHT.display.end)).toBeTrue()
		expect(hasNextNight(NIGHT, FORECAST)).toBeTrue()
		expect(hasNextNight({ ...NIGHT, sun: { ...NIGHT.sun, end: NOW + 200 * HOUR } }, FORECAST)).toBeFalse()
		expect(hasNextNight(NIGHT, undefined)).toBeFalse()
	})
})

describe('Moon text', () => {
	const { start, end } = NIGHT.display
	const moon = (above: AstroWeatherNight['moon']['above']) => ({ display: NIGHT.display, moon: { ...NIGHT.moon, illuminatedFraction: 0.87, above } })

	test('an edge of the window is never read as a rise or a set', () => {
		expect(moonSpanText({ start, end: start + 6 * HOUR }, NIGHT.display, 'UTC')).toBe('until 02:00')
		expect(moonSpanText({ start: start + 3 * HOUR, end }, NIGHT.display, 'UTC')).toBe('from 23:00')
		expect(moonSpanText({ start, end }, NIGHT.display, 'UTC')).toBe('all night')
		expect(moonSpanText({ start: start + 3 * HOUR, end: start + 6 * HOUR }, NIGHT.display, 'UTC')).toBe('23:00–02:00')
	})

	test('says how much is lit and when the Moon is up', () => {
		expect(moonText(moon([]), 'UTC')).toBe('87% lit, below the horizon')
		expect(moonText(moon([{ start, end: start + 6 * HOUR }]), 'UTC')).toBe('87% lit, up until 02:00')
		expect(
			moonText(
				moon([
					{ start, end: start + HOUR },
					{ start: end - HOUR, end },
				]),
				'UTC',
			),
		).toBe('87% lit, up until 21:00, from 08:00')
	})
})

describe('night light', () => {
	test('is the display window with the crossings of the Sun, as the night band draws it', () => {
		expect(nightLight(NIGHT)).toEqual({ display: NIGHT.display, sunset: NIGHT.sun.sunset, sunrise: NIGHT.sun.sunrise, darkness: NIGHT.sun.darkness, continuousDaylight: false })
		expect(nightLight({ ...NIGHT, sun: { ...NIGHT.sun, sunset: undefined, sunrise: undefined, darkness: [], daylight: 'continuousAbove' } })).toMatchObject({ darkness: [], continuousDaylight: true })
	})
})

describe('sky bands', () => {
	test('are the night bands of the Sun of the night, a Sun that never sets making a day', () => {
		expect(skyBands(NIGHT).map((e) => e.band)).toEqual(['day', 'twilight', 'dark', 'twilight', 'day'])
		const day = { ...NIGHT, sun: { ...NIGHT.sun, sunset: undefined, sunrise: undefined, daylight: 'continuousAbove', darkness: [] } } as AstroWeatherNight
		expect(skyBands(day).map((e) => e.band)).toEqual(['day'])
	})
})
