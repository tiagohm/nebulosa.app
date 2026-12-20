import { MISSING } from '../format'
import type { ChartStats as Stats } from './chart'

// Statistics header of a chart: one wrapping line in the caption type over a series it draws, its median, 90th
// percentile, range, and count, with the values in tabular figures, and optional figures of another kind beside them
// (such as the RMS of guiding), each named. A P90 over too few values reads as the absence glyph; without values the
// header is not drawn. It only shows what chartStats computed of the drawn values.

// A named figure of a statistics header.
export interface ChartStatsFigure {
	// Name of the figure.
	readonly label: string
	// Text of its value, unit included.
	readonly value: string
}

export interface ChartStatsProps {
	// Name of the series summarized, such as HFD.
	readonly label: string
	// Statistics of the values the chart draws of the series; absent when it draws none, which hides the header.
	readonly stats?: Stats
	// Text of a value of the series, without its unit.
	readonly format: (value: number) => string
	// Unit written after each value, its leading space included: ' px', or '"' for arcseconds; absent for a count.
	readonly unit?: string
}

// Statistics header of a series of a chart.
export function ChartStats({ label, stats, format, unit = '' }: ChartStatsProps) {
	if (!stats) return null
	const value = (number: number) => `${format(number)}${unit}`
	const range = `${format(stats.min)}–${format(stats.max)}${unit}`
	return (
		<ChartFigures
			label={label}
			figures={[
				{ label: 'Median', value: value(stats.median) },
				{ label: 'P90', value: stats.p90 === undefined ? MISSING : value(stats.p90) },
				{ label: 'Range', value: range },
				{ label: 'N', value: String(stats.count) },
			]}
		/>
	)
}

export interface ChartFiguresProps {
	// Name of what the figures describe.
	readonly label: string
	// Figures, in order.
	readonly figures: readonly ChartStatsFigure[]
}

// Line of named figures over a chart, the line ChartStats draws.
export function ChartFigures({ label, figures }: ChartFiguresProps) {
	return (
		<p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-ink-300">
			<span className="text-ink-200">{label}</span>
			{figures.map((figure) => (
				<span key={figure.label} className="whitespace-nowrap">
					{figure.label} <span className="font-mono text-ink-100 tabular-nums">{figure.value}</span>
				</span>
			))}
		</p>
	)
}
