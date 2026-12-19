import type { AstroWeatherSunNight, ObservingWindow } from 'api'
import type { SkyBandSpan } from '../../location/nightbands'
import { skyBands } from '../astroweather/astroweather'

// Small band of a night beside the best window of a target in the Discover table of the Observing Planner: the light of
// the night (day, twilight, darkness) from the shared night bands, the target's best window as an accent segment, and its
// longest window as an outline, so the tables of a night read at a glance where each target is up. The text of the cell
// stays: the band only shows it.

// Size of the band, in CSS pixels.
const WIDTH = 120
const HEIGHT = 8

// Fill of each light of the night, as the night charts of the planner shade it.
const SKY_FILLS: Readonly<Record<SkyBandSpan['band'], string>> = { day: 'var(--color-base-300)', twilight: 'var(--color-base-200)', dark: 'var(--color-base-000)' }

// What the band draws: the light of the night and the best and longest windows, as fractions [0, 1] of the night shown.
export interface WindowBandLayout {
	readonly bands: readonly { readonly band: SkyBandSpan['band']; readonly from: number; readonly to: number }[]
	readonly best?: { readonly from: number; readonly to: number }
	readonly longest?: { readonly from: number; readonly to: number }
}

// Returns what the band of a target draws over a night: its windows clipped to the night shown, the best one the window
// that holds bestAt, the longest the one of the largest duration.
export function windowBandOf(night: AstroWeatherSunNight, windows: readonly ObservingWindow[], bestAt: number): WindowBandLayout {
	const { start, end } = night.display
	const span = Math.max(1, end - start)
	const fraction = (time: number) => Math.min(1, Math.max(0, (time - start) / span))
	const segment = (window: ObservingWindow | undefined) => window && { from: fraction(window.start), to: fraction(window.end) }
	const best = windows.find((window) => window.start <= bestAt && bestAt <= window.end) ?? windows[0]
	let longest: ObservingWindow | undefined
	for (const window of windows) if (!longest || window.durationMs > longest.durationMs) longest = window
	const bestSegment = segment(best)
	const longestSegment = segment(longest)
	return { bands: skyBands(night).map((band) => ({ band: band.band, from: fraction(band.start), to: fraction(band.end) })), ...(bestSegment && { best: bestSegment }), ...(longestSegment && { longest: longestSegment }) }
}

// Band of a target over a night.
export function WindowBand({ night, windows, bestAt }: { readonly night: AstroWeatherSunNight; readonly windows: readonly ObservingWindow[]; readonly bestAt: number }) {
	const { bands, best, longest } = windowBandOf(night, windows, bestAt)

	return (
		<svg width={WIDTH} height={HEIGHT} className="block flex-none overflow-visible">
			{bands.map((band) => (
				<rect key={band.from} x={band.from * WIDTH} y={0} width={(band.to - band.from) * WIDTH} height={HEIGHT} fill={SKY_FILLS[band.band]} />
			))}
			{longest && <rect x={longest.from * WIDTH} y={0.5} width={Math.max(1, (longest.to - longest.from) * WIDTH)} height={HEIGHT - 1} fill="none" stroke="var(--color-ink-300)" />}
			{best && <rect x={best.from * WIDTH} y={2} width={Math.max(1, (best.to - best.from) * WIDTH)} height={HEIGHT - 4} fill="var(--color-accent)" />}
		</svg>
	)
}
