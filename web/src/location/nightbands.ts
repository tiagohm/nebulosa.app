import type { TimeSpan } from 'api'

// The light of a night, split by how dark the sky is: daylight while the Sun is up, twilight while it is below the horizon
// but above −18°, and astronomical darkness below. Every chart that draws a night shades it from this one split, whatever
// payload carries the Sun's crossings: the Astro Weather night (with the Observing Planner and Meteor Showers that share
// it) and the night windows of the Sequencer. Polar nights and days need no invented crossing: what the Sun does not cross
// is simply not split. Times are Unix milliseconds.

// Part of a night by how dark it is.
export type SkyBand = 'day' | 'twilight' | 'dark'

// Fill of each part of a night behind a plot, as a CSS colour: three flat steps of the warm neutrals, the darkness the
// darkest, never a gradient, so every chart that plots something over a night shades it the same way. The night band
// (ui/NightBand) shades its tracks a step lighter, since a track must stand out of the surface it lies on.
export const SKY_FILLS: Readonly<Record<SkyBand, string>> = { day: 'var(--color-base-300)', twilight: 'var(--color-base-200)', dark: 'var(--color-base-000)' }

// The same fills as classes, for a drawing made of elements rather than of SVG shapes.
export const SKY_FILL_CLASSES: Readonly<Record<SkyBand, string>> = { day: 'bg-base-300', twilight: 'bg-base-200', dark: 'bg-base-000' }

// Name of each part of a night, in a legend or a tooltip.
export const SKY_LABELS: Readonly<Record<SkyBand, string>> = { day: 'Sun up', twilight: 'Twilight', dark: 'Astronomical darkness' }

// Interval of one darkness of the sky.
export interface SkyBandSpan extends TimeSpan {
	// Darkness of the interval.
	readonly band: SkyBand
}

// What the light of a night is split from.
export interface NightLight {
	// Part of the night drawn, which the bands cover end to end.
	readonly display: TimeSpan
	// Sunset and sunrise, absent when the Sun does not set or rise that night.
	readonly sunset?: number
	readonly sunrise?: number
	// Stretches with the Sun below −18°, in time order; empty when it never gets that low.
	readonly darkness: readonly TimeSpan[]
	// Whether the Sun stays above the horizon all night, so a night without sunset or sunrise is day rather than twilight;
	// absent when the payload does not say, which reads it as twilight.
	readonly continuousDaylight?: boolean
}

// Returns the display window of a night split by how dark the sky is, in time order, without empty bands.
export function nightBands({ display, sunset, sunrise, darkness, continuousDaylight = false }: NightLight): readonly SkyBandSpan[] {
	const dusk = sunset ?? (continuousDaylight ? display.end : display.start)
	const dawn = sunrise ?? (continuousDaylight ? display.start : display.end)
	const cuts = new Set([display.start, display.end])
	const inside = (time: number) => time > display.start && time < display.end
	for (const time of [dusk, dawn, ...darkness.flatMap((span) => [span.start, span.end])]) if (inside(time)) cuts.add(time)
	const edges = [...cuts].sort((a, b) => a - b)
	const bands: SkyBandSpan[] = []

	for (let i = 1; i < edges.length; i++) {
		const start = edges[i - 1]
		const end = edges[i]
		const middle = (start + end) / 2
		const band = darkness.some((span) => span.start <= middle && middle < span.end) ? 'dark' : middle < dusk || middle >= dawn ? 'day' : 'twilight'
		bands.push({ start, end, band })
	}

	return bands
}
