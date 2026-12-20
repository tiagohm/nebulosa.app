import type { TimeSpan } from 'api'
import { formatClockTime } from '../format'

// Geometry of a night band (NightBand): where an instant and a span of the night fall across the band, as percentages of
// its width, and the whole hours labelled along it. The band draws the part of a night worth showing (its display, from
// about an hour before sunset to an hour after sunrise), and everything on it is placed by time alone, so the same
// instant stands at the same place on every band of that night. Times are Unix milliseconds.

// Milliseconds of an hour.
export const HOUR_MS = 3_600_000

// Width an hour label needs with the room around it, in CSS pixels: the hours are labelled every step that leaves it.
const HOUR_LABEL_PX = 30

// Least share of the band between an hour label and either end, so no label is cut at its edge.
const EDGE_SHARE = 0.04

// Hours between two labels of a band whose width is not measured yet.
const UNMEASURED_HOUR_STEP = 2

// Least width of a span drawn, as a percentage of the band, so a span of a few minutes is still seen.
const SPAN_MIN_PERCENT = 0.5

// A span of the night placed on the band: where it starts and how wide it is, as percentages of the band's width.
export interface NightBandPlacement {
	readonly left: number
	readonly width: number
}

// An hour labelled along the band: its instant and its two-digit hour in the zone of the band.
export interface NightBandTick {
	readonly time: number
	readonly label: string
}

// Returns where an instant falls across the band of a night, as a percentage of its width clamped to [0, 100], so an
// instant before the night stands at its start and one after it at its end.
export function nightPosition(display: TimeSpan, time: number) {
	return Math.min(100, Math.max(0, ((time - display.start) / (display.end - display.start)) * 100))
}

// Returns whether an instant falls strictly inside the night shown, where a line of the band is drawn; false for an
// absent instant.
export function insideNight(display: TimeSpan, time: number | undefined): time is number {
	return time !== undefined && time > display.start && time < display.end
}

// Returns where a span of the night is drawn across the band, clipped to the night shown and never narrower than a
// sliver, so a short window is still seen.
export function nightPlacement(display: TimeSpan, span: TimeSpan): NightBandPlacement {
	const left = nightPosition(display, span.start)
	return { left, width: Math.max(SPAN_MIN_PERCENT, nightPosition(display, span.end) - left) }
}

// Returns the hours between two labels of a band `width` CSS pixels wide: the smallest whole step that leaves each label
// its room, or two hours while the band is not measured (a width of 0).
export function hourStep(display: TimeSpan, width: number) {
	if (!(width > 0)) return UNMEASURED_HOUR_STEP
	return Math.max(1, Math.ceil((((display.end - display.start) / HOUR_MS) * HOUR_LABEL_PX) / width))
}

// Returns the whole hours of the zone inside the night shown whose hour is a multiple of step, with their two-digit
// hour, leaving out those too near either end to show whole.
export function hourTicks(display: TimeSpan, zone: string, step: number): NightBandTick[] {
	const { start, end } = display
	const minute = Number(formatClockTime(start, zone).slice(3, 5))
	const first = start - (start % 60_000) + ((60 - minute) % 60) * 60_000
	const margin = (end - start) * EDGE_SHARE
	const ticks: NightBandTick[] = []

	for (let time = first; time <= end; time += HOUR_MS) {
		const label = formatClockTime(time, zone).slice(0, 2)
		if (Number(label) % step === 0 && time - start >= margin && end - time >= margin) ticks.push({ time, label })
	}

	return ticks
}
