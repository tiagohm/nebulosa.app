import { medianOf, percentileOf } from 'nebulosa/src/math/numerical/statistics'
import { useCallback, useState } from 'react'

// Shared pieces of the app's SVG charts: the size of their text, the width of the frame a chart is drawn at (one SVG unit
// to a CSS pixel, so its labels keep the caption size on a phone and a desktop), the text size of a plot that scales its
// viewBox instead, the round values and calendar boundaries their axes are labeled on, with the text of a tick, and the
// summary statistics of the values a chart draws, with the toolkit's median and percentile definitions.

// Size of a chart's text, in CSS pixels: the caption size of the interface (text-xs).
export const CHART_TEXT_PX = 11

// Advance of a character of a chart's text, in CSS pixels: JetBrains Mono's 0.6 em at CHART_TEXT_PX, to fit labels; the
// text of every drawing stays in the mono face (index.css), whatever the face of the interface around it.
export const CHART_CHARACTER_PX = 0.6 * CHART_TEXT_PX

// Smallest horizontal room between two time labels, in CSS pixels.
const LABEL_ROOM_PX = 14

// Months between two calendar labels, the first that leaves room for them.
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 60, 120] as const

// Fewest values a 90th percentile is given for: over fewer it is one of a handful of points, noise rather than a tail.
export const CHART_P90_MIN_COUNT = 10

// Summary of the values a chart draws, in their unit.
export interface ChartStats {
	// Median.
	readonly median: number
	// 90th percentile, interpolated between ranks; absent with fewer than CHART_P90_MIN_COUNT values.
	readonly p90?: number
	// Smallest and largest values.
	readonly min: number
	readonly max: number
	// Values summarized, at least 1.
	readonly count: number
}

// Returns the ref of the frame a chart is drawn in (an element, or the <svg> of a plot that scales its viewBox) and its
// width in CSS pixels, 0 until it is attached, kept current while it is resized. The width is read when the element is
// attached, before the first paint, so a chart never shows a frame at a guessed width; the observer then follows the
// content box and is released when the element leaves the page.
export function useFrameWidth() {
	const [width, setWidth] = useState(0)

	const frame = useCallback((element: Element | null) => {
		if (!element) return undefined
		setWidth(element.getBoundingClientRect().width)
		const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	return [frame, width] as const
}

// Returns the size of the text of a plot whose viewBox is `viewBoxWidth` units wide and is drawn `width` CSS pixels wide,
// in viewBox units, so its labels read at CHART_TEXT_PX whatever its drawn size; CHART_TEXT_PX before it is measured.
export function viewBoxTextSize(viewBoxWidth: number, width: number) {
	return width > 0 ? (CHART_TEXT_PX * viewBoxWidth) / width : CHART_TEXT_PX
}

// Returns the median, 90th percentile, range, and count of the finite values, the others left out; undefined without one.
export function chartStats(values: Iterable<number>): ChartStats | undefined {
	const finite: number[] = []
	for (const value of values) if (Number.isFinite(value)) finite.push(value)
	const sorted = Float64Array.from(finite).sort()
	const count = sorted.length
	if (count === 0) return undefined
	const median = medianOf(sorted)
	const p90 = count >= CHART_P90_MIN_COUNT ? percentileOf(sorted, 0.9) : undefined
	return { median, ...(p90 !== undefined && { p90 }), min: sorted[0], max: sorted[count - 1], count }
}

// Fewest samples of a baseline a deviation from its median is given against: over fewer, the median is not a baseline.
export const DEVIATION_MIN_SAMPLES = 5

// How a value stands against the median of a baseline, such as the frames of the session or the run: the median, the
// signed difference in the unit of the value, and the difference as a fraction of the median (absent for a median of 0).
export interface MedianDeviation {
	readonly median: number
	readonly difference: number
	readonly fraction?: number
}

// Returns how a value stands against the median of the finite samples of a baseline; undefined without a value, or with
// fewer than minimum samples.
export function deviationFromMedian(value: number | undefined, samples: Iterable<number>, minimum: number = DEVIATION_MIN_SAMPLES): MedianDeviation | undefined {
	if (value === undefined || !Number.isFinite(value)) return undefined
	const stats = chartStats(samples)
	if (!stats || stats.count < minimum) return undefined
	const difference = value - stats.median
	return { median: stats.median, difference, ...(stats.median !== 0 && { fraction: difference / stats.median }) }
}

// Returns the caption of a deviation: the signed difference with digits decimals and its unit, such as "+0.12 px vs
// median", or, relative, the signed percent, such as "−38 % vs median"; bare, without the words that name the baseline,
// for a grid whose heading names it once; undefined without a deviation.
export function deviationCaption(deviation: MedianDeviation | undefined, { digits = 2, unit = '', relative = false, bare = false }: { readonly digits?: number; readonly unit?: string; readonly relative?: boolean; readonly bare?: boolean } = {}) {
	if (!deviation) return undefined
	const amount = relative ? (deviation.fraction ?? 0) * 100 : deviation.difference
	const text = Math.abs(amount).toFixed(relative ? 0 : digits)
	const sign = Number(text) === 0 ? '±' : amount < 0 ? '−' : '+'
	return `${sign}${text}${relative ? ' %' : unit}${bare ? '' : ' vs median'}`
}

// Returns the root mean square of the finite values, √(mean(x²)), the others left out; undefined without one.
export function rootMeanSquare(values: Iterable<number>): number | undefined {
	let sum = 0
	let count = 0

	for (const value of values) {
		if (!Number.isFinite(value)) continue
		sum += value * value
		count++
	}

	return count > 0 ? Math.sqrt(sum / count) : undefined
}

// Returns the text of a round tick value of an axis: whole from 100 in magnitude, else three significant digits without
// trailing zeros: "12500", "2.5", "-0.05".
export function formatTick(value: number) {
	return Math.abs(value) >= 100 ? String(Math.round(value)) : String(Number(value.toPrecision(3)))
}

// Returns about `count` round values (steps of 1, 2, or 5 times a power of ten) spanning [min, max], or [min] for an
// empty span or no count.
export function ticks(min: number, max: number, count: number): number[] {
	if (!(max > min) || count < 1) return [min]
	const raw = (max - min) / count
	const magnitude = 10 ** Math.floor(Math.log10(raw))
	const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw
	const first = Math.ceil(Number((min / step).toPrecision(12)))
	const values: number[] = []

	// Each value from its index, rounded to 12 digits, so neither accumulated error nor noise drops or shifts the last one.
	for (let i = first; ; i++) {
		const value = Number((i * step).toPrecision(12))
		if (value > max) break
		values.push(value)
	}

	return values
}

// A label of a time axis: its instant (Unix milliseconds) and text.
export interface CalendarTick {
	readonly time: number
	readonly label: string
}

// Returns the labels of a time axis between start and end (Unix milliseconds) on calendar boundaries in UTC: the first
// month step whose labels, `pixelsPerMonth` apart per month, leave room for their text, then every month start on a
// whole multiple of it, named YYYY-MM below a year and YYYY from a year.
export function calendarTicks(start: number, end: number, pixelsPerMonth: number): CalendarTick[] {
	const room = (months: number) => (months < 12 ? 7 : 4) * CHART_CHARACTER_PX + LABEL_ROOM_PX
	const step = MONTH_STEPS.find((months) => months * pixelsPerMonth >= room(months)) ?? MONTH_STEPS.at(-1)!
	const first = new Date(start)
	const out: CalendarTick[] = []

	for (let index = first.getUTCFullYear() * 12 + first.getUTCMonth(); ; index++) {
		const year = Math.floor(index / 12)
		const month = index - year * 12
		// setUTCFullYear, unlike Date.UTC, keeps the years 0 to 99.
		const time = new Date(0).setUTCFullYear(year, month, 1)
		if (time > end) break
		if (time < start || index % step !== 0) continue
		out.push({ time, label: step < 12 ? `${year}-${String(month + 1).padStart(2, '0')}` : `${year}` })
	}

	return out
}

// Returns the calendar ticks that fit whole inside a chart `width` CSS pixels wide, `x` placing an instant.
export function fittingCalendarTicks(ticks: readonly CalendarTick[], x: (time: number) => number, width: number) {
	return ticks.filter((tick) => {
		const half = (tick.label.length * CHART_CHARACTER_PX) / 2
		return x(tick.time) - half >= 0 && x(tick.time) + half <= width
	})
}
