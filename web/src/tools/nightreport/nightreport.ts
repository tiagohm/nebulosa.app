import type { NightList, NightReport, NightSample } from 'api'
import { nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { type ApiFetch, browserFetch, fetchJson } from '../../http'

// Requests and pure helpers of the Night Report tool: the nights of the last year in the zone of the observing site, the
// report of one, and the series and hour ticks of its charts over time. Nights are named by their evening, from local noon
// to local noon (the convention of the server's nightOf).

// Nights the list covers, the latest one included (MAX_NIGHT_RANGE of the server).
export const NIGHT_LIST_DAYS = 366

// Largest gap between two measured frames a chart line still joins, in milliseconds: longer pauses, such as a slew to
// another target or clouds, leave the line open.
export const CHART_GAP_MS = 20 * 60_000

// Milliseconds of a day and of an hour.
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

// Returns the night of an instant (Unix ms) in an IANA zone, YYYY-MM-DD.
export function nightOfTime(time: number, timeZone: string) {
	return nightDate(time, timeZoneOffsetAt(time, timeZone))
}

// Returns the first and last nights the list asks for at an instant: the NIGHT_LIST_DAYS nights up to the current one.
export function nightListRange(now: number, timeZone: string): readonly [string, string] {
	const to = nightOfTime(now, timeZone)
	const from = new Date(Date.parse(`${to}T00:00:00Z`) - (NIGHT_LIST_DAYS - 1) * DAY_MS).toISOString().slice(0, 10)
	return [from, to]
}

// Reads the nights with frames from to to (YYYY-MM-DD) in an IANA zone.
export function fetchNights(from: string, to: string, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<NightList>({ fetch }, `/api/night-report/nights?from=${from}&to=${to}&zone=${encodeURIComponent(timeZone)}`, { signal })
}

// Reads the report of a night in an IANA zone.
export function fetchNight(night: string, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<NightReport>({ fetch }, `/api/night-report/nights/${encodeURIComponent(night)}?zone=${encodeURIComponent(timeZone)}`, { signal })
}

// Quantity a chart of a night draws.
export type NightQuantity = 'hfd' | 'stars' | 'background'

// Returns the value of a quantity of a sample; undefined when its frame has none, such as an HFD without stars.
export function sampleValue(sample: NightSample, quantity: NightQuantity) {
	return sample[quantity]
}

// Returns the polylines of a quantity over time, as [time, value] points, split where a frame has no value or where two
// frames are more than CHART_GAP_MS apart.
export function nightSegments(samples: readonly NightSample[], quantity: NightQuantity): (readonly [number, number])[][] {
	const segments: (readonly [number, number])[][] = []
	let current: (readonly [number, number])[] | undefined
	let last = Number.NEGATIVE_INFINITY

	for (const sample of samples) {
		const value = sampleValue(sample, quantity)

		if (value === undefined) {
			current = undefined
			continue
		}

		if (!current || sample.time - last > CHART_GAP_MS) segments.push((current = []))
		current.push([sample.time, value])
		last = sample.time
	}

	return segments
}

// Returns the instants of the whole hours between start and end (Unix ms) a time axis labels, every 1, 2, 3, or 6 hours so
// that at most maxTicks fit; the hours are those of the zone offset at start, in minutes east of UTC.
export function hourTicks(start: number, end: number, offsetMinutes: number, maxTicks: number): number[] {
	if (!(end > start) || maxTicks < 1) return []
	const span = (end - start) / HOUR_MS
	const step = [1, 2, 3, 6].find((hours) => span / hours <= maxTicks) ?? 12
	const offset = offsetMinutes * 60_000
	const first = Math.ceil((start + offset) / (step * HOUR_MS)) * step * HOUR_MS - offset
	const ticks: number[] = []
	for (let time = first; time <= end; time += step * HOUR_MS) ticks.push(time)
	return ticks
}
