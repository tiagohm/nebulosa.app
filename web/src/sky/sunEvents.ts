import type { SkyObserver, SunEvent, SunEventKind, SunEventsResponse } from 'api'
import { type ApiFetch, browserFetch, fetchJson, jsonInit } from '../http'

// Sun events the Sky's time bar jumps between: the sunsets, astronomical dusks and dawns, and sunrises of the observer
// around the instant shown, asked of the server for the civil date of that instant and the dates on either side.

// Names of the Sun events, for people.
export const SUN_EVENT_NAMES: Readonly<Record<SunEventKind, string>> = { sunset: 'Sunset', astronomicalDusk: 'Astronomical dusk', astronomicalDawn: 'Astronomical dawn', sunrise: 'Sunrise' }

// Margin in milliseconds within which an event is the instant shown rather than before or after it: one second, the
// resolution of the time bar, so a jump to an event never finds that same event again.
export const SUN_EVENT_MARGIN_MS = 1_000

// Returns the event just after (direction 1) or just before (−1) an instant (Unix milliseconds), or undefined when the
// span does not cover the instant or lists no such event; a span lists every event it covers, so one found is the
// adjacent one.
export function adjacentSunEvent(span: SunEventsResponse, time: number, direction: 1 | -1): SunEvent | undefined {
	if (time < span.start || time >= span.end) return undefined
	return direction > 0 ? span.events.find((event) => event.time > time + SUN_EVENT_MARGIN_MS) : span.events.findLast((event) => event.time < time - SUN_EVENT_MARGIN_MS)
}

// Fetch of the Sun events requests by default: the browser's.
const BROWSER_IO: { readonly fetch: ApiFetch } = { fetch: browserFetch }

// Asks for the Sun events of an observer around an instant (Unix milliseconds), with civil dates in an IANA time zone.
export function fetchSunEvents(time: number, observer: SkyObserver, timeZone: string, signal: AbortSignal, io: { readonly fetch: ApiFetch } = BROWSER_IO): Promise<SunEventsResponse> {
	return fetchJson<SunEventsResponse>(io, '/api/sky/sun/events', jsonInit('POST', { time, observer: { latitude: observer.latitude, longitude: observer.longitude, elevation: observer.elevation }, timeZone }, signal))
}
