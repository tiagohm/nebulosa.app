import type { AstroWeatherForecast, AstroWeatherNight, AstroWeatherNightRequest, AstroWeatherSunNight, TimeSpan } from 'api'
import { proxy } from 'valtio'
import { formatClockTime, formatPercent, formatSpan } from '../../format'
import { aborted, fetchJson } from '../../http'
import { nightBands, type NightLight, type SkyBandSpan } from '../../location/nightbands'
import { locationKey, type SiteLocation, siteObserver } from '../../location/site'
import type { AstroWeatherMode } from '../../profile/schema'
import { createRequestGuard } from '../../sky/selection'
import { browserEclipseIo, type EclipseIo, errorMessage } from '../eclipse/eclipse'
import type { MissingMetric, Outlook, OutlookReason, WindowBlock } from './observing'

// State of the Astro Weather tool, tab-lived and never persisted but for the observing mode, which the profile keeps: the
// night shown from the active site, the forecast, and the hour under the cursor. The forecast and the night are independent requests, each behind a guard of its own, so one failing leaves the
// other shown and an answer for another site never replaces a newer one. The server caches forecasts for every tab, so
// nothing here polls or bypasses that: changing mode, night, hour, or display zone asks for nothing. A night is named in the
// location's own zone, never in the display zone, which only formats the times. Forecasts describe real instants, so the Sky
// clock plays no part. Times are Unix milliseconds (UTC).

// Age of a forecast from which opening the tool reads it again, in milliseconds (30 minutes, the shortest cache of the server).
const FORECAST_REFRESH_MS = 30 * 60_000

// Name of each observing mode.
export const MODE_LABELS: Readonly<Record<AstroWeatherMode, string>> = { visual: 'Visual', deepSky: 'Deep Sky', planetary: 'Planetary' }

// Name of the part of a night each observing mode can use (usableSpans): astronomical darkness for deep sky, between the
// civil twilights for visual observing, and sunset to sunrise for planets.
export const WINDOW_LABELS: Readonly<Record<AstroWeatherMode, string>> = { visual: 'Visual window', deepSky: 'Dark window', planetary: 'Night window' }

// Name of each reading.
export const OUTLOOK_LABELS: Readonly<Record<Outlook, string>> = { favorable: 'Favorable', variable: 'Variable', unfavorable: 'Unfavorable', unavailable: 'Unavailable' }

// Text of each reason of a reading.
export const REASON_LABELS: Readonly<Record<OutlookReason, string>> = {
	heavyCloud: 'Heavy cloud cover',
	someCloud: 'Some cloud cover',
	rain: 'Rain likely',
	possibleRain: 'Possible rain',
	strongGusts: 'Strong gusts',
	moderateGusts: 'Moderate gusts',
	dewLikely: 'Dew likely',
	dewRisk: 'Some dew risk',
	poorSeeing: 'Poor seeing',
	fairSeeing: 'Fair seeing',
	poorTransparency: 'Poor transparency',
	fairTransparency: 'Fair transparency',
	brightMoon: 'Bright Moon up, depending on the target and filter',
	moonUp: 'Bright Moon up, for faint targets only',
	noDarkness: 'No astronomical darkness',
}

// Name of what a reading may lack.
export const MISSING_LABELS: Readonly<Record<MissingMetric, string>> = { weather: 'weather forecast', seeing: 'seeing forecast', transparency: 'transparency forecast' }

// Explanation of why no window is recommended.
export const BLOCK_LABELS: Readonly<Record<WindowBlock, string>> = {
	noCoverage: 'The forecast does not cover what this mode needs for this night.',
	staleForecast: 'No window is recommended from an old forecast.',
	noDarkness: 'The Sun does not reach −18° this night.',
	noNight: 'The Sun does not set this night, or this night has passed.',
	noWindow: 'No favorable continuous window predicted.',
}

// Band of arcseconds each 7Timer! seeing class stands for, 1 the best; the service's categories, never measurements.
export const SEEING_BANDS = ['below 0.5″', '0.5–0.75″', '0.75–1″', '1–1.25″', '1.25–1.5″', '1.5–2″', '2–2.5″', 'above 2.5″'] as const

// Band of magnitudes per airmass each 7Timer! transparency class stands for, 1 the best.
export const TRANSPARENCY_BANDS = ['below 0.3', '0.3–0.4', '0.4–0.5', '0.5–0.6', '0.6–0.7', '0.7–0.85', '0.85–1', 'above 1'] as const

// Astro Weather state of the tab.
export interface AstroWeatherState {
	// Latest forecast of the site.
	forecast?: AstroWeatherForecast
	// Whether a forecast is being read.
	forecastLoading: boolean
	// Why the latest forecast could not be read.
	forecastError?: string
	// Night shown.
	night?: AstroWeatherNight
	// Start of the current night, the first one offered, Unix milliseconds.
	currentNightStart?: number
	// End of the display window of the current night, Unix milliseconds; once passed, the next night is the current one.
	currentNightEnd?: number
	// Whether a night is being computed.
	nightLoading: boolean
	// Why the night could not be read.
	nightError?: string
	// Start of the hour under the cursor; absent shows the first hour left.
	cursor?: number
	// Key of the location the values belong to (siteKey).
	siteKey?: string
}

// Astro Weather store of the tab.
export const astroWeatherState = proxy<AstroWeatherState>({ forecastLoading: false, nightLoading: false })

// Forecast standing for none while it loads or fails, so the hours of the night still read as unknown.
export const EMPTY_FORECAST: AstroWeatherForecast = { latitude: 0, longitude: 0, generatedAt: 0, meteorology: { source: { provider: 'openMeteo', state: 'unavailable' }, samples: [] }, astronomy: { source: { provider: 'sevenTimer', state: 'unavailable' }, cellDegrees: 0.1, samples: [] } }

// Guard of the forecast requests.
const forecastGuard = createRequestGuard()

// Guard of the night requests.
const nightGuard = createRequestGuard()

// Guard of the requests that renew the current night while a later one is shown.
const currentNightGuard = createRequestGuard()

// Returns the key of what the values of a location depend on: its place, and its own zone, which names its nights. The
// display zone is no part of it, so choosing one never clears or requests anything.
export function siteKey(location: SiteLocation) {
	return `${locationKey(location)}|${location.timeZone}`
}

// Reads the forecast of a site, keeping the one shown until the answer. Answers of an older request are discarded.
export async function loadForecast(state: AstroWeatherState, site: SiteLocation, io: EclipseIo = browserEclipseIo) {
	const request = forecastGuard.begin()
	state.forecastLoading = true
	state.forecastError = undefined

	try {
		const forecast = await fetchJson<AstroWeatherForecast>(io, `/api/astro-weather/forecast?latitude=${site.latitude}&longitude=${site.longitude}`, { signal: request.signal })
		if (!request.current()) return
		state.forecast = forecast
		state.forecastLoading = false
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.forecastError = errorMessage(error)
		state.forecastLoading = false
	}
}

// Reads the night of a site containing an instant, named in the site's own zone.
function readNight(site: SiteLocation, time: number, signal: AbortSignal, io: EclipseIo) {
	const body: AstroWeatherNightRequest = { observer: siteObserver(site), timeZone: site.timeZone, time }
	return fetchJson<AstroWeatherNight>(io, '/api/astro-weather/night', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
}

// Shows the night a reader answers, marking it as the current night when `current` is set. Answers of an older request are
// discarded.
async function showNight(state: AstroWeatherState, read: (signal: AbortSignal) => Promise<AstroWeatherNight>, current: boolean) {
	const request = nightGuard.begin()
	state.nightLoading = true
	state.nightError = undefined

	try {
		const night = await read(request.signal)
		if (!request.current()) return
		state.night = night
		if (current) {
			state.currentNightStart = night.sun.start
			state.currentNightEnd = night.display.end
		}
		state.cursor = undefined
		state.nightLoading = false
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.nightError = errorMessage(error)
		state.nightLoading = false
	}
}

// Computes the night of a site containing an instant.
export function loadNight(state: AstroWeatherState, site: SiteLocation, time: number, io: EclipseIo = browserEclipseIo) {
	return showNight(state, (signal) => readNight(site, time, signal, io), false)
}

// Reads the current night of a site: the one containing now, or the next one once the display window of that one has
// ended, since a night runs until the upper transit of the next day but has nothing left to show after the morning.
async function readCurrentNight(site: SiteLocation, signal: AbortSignal, io: EclipseIo) {
	const now = io.time()
	const night = await readNight(site, now, signal, io)
	return now < night.display.end ? night : readNight(site, night.sun.end, signal, io)
}

// Computes and shows the current night of a site.
export function loadCurrentNight(state: AstroWeatherState, site: SiteLocation, io: EclipseIo = browserEclipseIo) {
	return showNight(state, (signal) => readCurrentNight(site, signal, io), true)
}

// Renews the current night of a site without changing the night shown, so a later night stays shown while the one before
// it becomes Tonight and the ended one can no longer be stepped back to. A failure or an answer for a site no longer
// followed changes nothing; the next call asks again.
export async function renewCurrentNight(state: AstroWeatherState, site: SiteLocation, io: EclipseIo = browserEclipseIo) {
	const request = currentNightGuard.begin()
	const key = siteKey(site)

	try {
		const night = await readCurrentNight(site, request.signal, io)
		if (!request.current() || state.siteKey !== key) return
		state.currentNightStart = night.sun.start
		state.currentNightEnd = night.display.end
	} catch {
		// The current night stays as it was until the next call.
	}
}

// Keeps the nights of a site current at an instant now (Unix milliseconds): shows the current night when none is shown or
// the night shown has ended, and otherwise renews the current night alone once its display window has ended.
export function keepNightsCurrent(state: AstroWeatherState, site: SiteLocation, now: number, io: EclipseIo = browserEclipseIo) {
	if (!state.night || nightEnded(state.night, now)) return loadCurrentNight(state, site, io)
	if (state.currentNightEnd !== undefined && now >= state.currentNightEnd) return renewCurrentNight(state, site, io)
	return undefined
}

// One day in milliseconds, the rough distance between the starts of consecutive nights.
const DAY_MS = 86_400_000

// Short name of each weekday, Sunday first, as Date.getUTCDay counts them.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

// Returns the name of a night: Tonight or Tomorrow when it is the current night or the next one, then the weekday and the
// civil date of its evening, such as "Tonight, Tue 2026-11-17" or "Thu 2026-11-19". Without a current night, only the
// weekday and the date.
export function nightTitle(night: AstroWeatherNight, currentNightStart: number | undefined) {
	const { localDate } = night.sun
	const date = `${WEEKDAYS[new Date(`${localDate}T12:00:00Z`).getUTCDay()]} ${localDate}`
	const day = currentNightStart === undefined ? undefined : Math.round((night.sun.start - currentNightStart) / DAY_MS)
	return day === 0 ? `Tonight, ${date}` : day === 1 ? `Tomorrow, ${date}` : date
}

// Whether the display window of a night has ended.
export function nightEnded(night: AstroWeatherNight, now: number) {
	return now >= night.display.end
}

// Starts showing a site: another site forgets the values of the one before at once and shows the current night, and the same
// site reads its forecast again only when it is old. Returns a function that cancels what is in progress.
export function followSite(state: AstroWeatherState, site: SiteLocation, io: EclipseIo = browserEclipseIo): () => void {
	const key = siteKey(site)

	if (key !== state.siteKey) {
		state.siteKey = key
		state.forecast = undefined
		state.forecastError = undefined
		state.night = undefined
		state.currentNightStart = undefined
		state.currentNightEnd = undefined
		state.nightError = undefined
		state.cursor = undefined
	}

	const now = io.time()
	const fetchedAt = state.forecast?.generatedAt
	if (fetchedAt === undefined || now - fetchedAt >= FORECAST_REFRESH_MS) void loadForecast(state, site, io)
	void keepNightsCurrent(state, site, now, io)

	return () => {
		forecastGuard.cancel()
		nightGuard.cancel()
		currentNightGuard.cancel()
		state.forecastLoading = false
		state.nightLoading = false
	}
}

// Starts showing a site as followSite does, on its current night: a later night left shown, such as one the Weather tab
// stepped to, is replaced by the current one, for a screen that only ever shows tonight. Returns the function that cancels
// what is in progress.
export function followCurrentNight(state: AstroWeatherState, site: SiteLocation, io: EclipseIo = browserEclipseIo): () => void {
	const stop = followSite(state, site, io)
	if (state.night && state.night.sun.start !== state.currentNightStart) void loadCurrentNight(state, site, io)
	return stop
}

// Shows the night before or after the one shown. Asks for no forecast, which already covers every night it can.
export function stepNight(state: AstroWeatherState, site: SiteLocation, direction: -1 | 1, io: EclipseIo = browserEclipseIo) {
	const { night } = state
	if (night) return loadNight(state, site, direction < 0 ? night.sun.start - 1 : night.sun.end, io)
}

// Whether the night before the one shown has passed and has no forecast worth showing: the night shown has begun, or is the
// current night, which starts later than now from the end of the morning window to the upper transit of the Sun.
export function firstNight(night: AstroWeatherNight, now: number, currentNightStart = now) {
	return night.sun.start <= Math.max(now, currentNightStart)
}

// Whether the forecast has anything for the night after the one shown.
export function hasNextNight(night: AstroWeatherNight, forecast: AstroWeatherForecast | undefined) {
	const validTo = forecast?.meteorology.source.validTo ?? forecast?.astronomy.source.validTo
	return validTo !== undefined && night.sun.end < validTo
}

// How much of a span a forecast covers.
export type Coverage = 'full' | 'partial' | 'none'

// Returns how much of a span a forecast from `validFrom` to `validTo` covers.
export function coverage(span: TimeSpan, validFrom: number | undefined, validTo: number | undefined): Coverage {
	if (validFrom === undefined || validTo === undefined || validTo <= span.start || validFrom >= span.end) return 'none'
	return validFrom <= span.start && validTo >= span.end ? 'full' : 'partial'
}

// Returns the light of a night as the charts of a night split it (nightBands) and the night band draws it (ui/NightBand):
// its display window and the Sun's crossings, a Sun that never sets making a day.
export function nightLight({ sun, display }: AstroWeatherSunNight): NightLight {
	return { display, sunset: sun.sunset, sunrise: sun.sunrise, darkness: sun.darkness, continuousDaylight: sun.daylight === 'continuousAbove' }
}

// Returns the display window of a night split by how dark the sky is, in time order (nightBands), a Sun that never sets
// making a day.
export function skyBands(night: AstroWeatherSunNight): readonly SkyBandSpan[] {
	return nightBands(nightLight(night))
}

// Returns the text of an interval of the Moon above the horizon within the display window of a night, in a time zone. An
// edge of the window is where the night shown starts or ends, never a moonrise or a moonset, so an interval touching one
// names only its other end: "until 02:22", "from 23:10", "all night" when it touches both, and "23:10–02:22" otherwise.
export function moonSpanText(span: TimeSpan, display: TimeSpan, timeZone: string) {
	const rises = span.start > display.start
	const sets = span.end < display.end
	if (rises && sets) return formatSpan(span.start, span.end, timeZone)
	if (sets) return `until ${formatClockTime(span.end, timeZone)}`
	return rises ? `from ${formatClockTime(span.start, timeZone)}` : 'all night'
}

// Returns the text of the Moon over the night shown, in a time zone: how much of it is lit, and when it is above the
// horizon (moonSpanText), such as "87% lit, up until 02:22".
export function moonText({ moon, display }: Pick<AstroWeatherNight, 'moon' | 'display'>, timeZone: string) {
	const lit = `${formatPercent(moon.illuminatedFraction)} lit`
	if (moon.above.length === 0) return `${lit}, below the horizon`
	return `${lit}, up ${moon.above.map((span) => moonSpanText(span, display, timeZone)).join(', ')}`
}
