import type { FrameMetricsCounters, FrameMetricsSample } from 'api'
import { useState } from 'react'
import { formatFixed } from '../format'
import { CHART_TEXT_PX, chartStats, formatTick, ticks, useFrameWidth } from '../ui/chart'
import { ChartLegend, LegendItem } from '../ui/ChartLegend'
import { ChartStats } from '../ui/ChartStats'
import { Select } from '../ui/Select'

// Frame Metrics graph of a camera, drawn under the viewer: the median half-flux diameter (pixels, left axis) and the star
// count (right axis) of its latest measured light frames, one slot per frame, the newest at the right edge, with gaps
// where a frame has no HFD. With frames of several filters, one filter, or all of them, is shown. Over the plot, the
// median, 90th percentile, range, and count of the HFD and of the stars of the frames shown, and a rule at the median
// HFD. Every value is the one the server measured; only these summaries are computed.

// Height of the chart, in CSS pixels.
const HEIGHT = 150

// Margins around the plot area for the axis labels, in CSS pixels.
const MARGIN = { top: 10, right: 40, bottom: 10, left: 40 } as const

// Frames the graph shows, the newest last.
export const FRAME_METRICS_GRAPH_SAMPLES = 100

// Choice of the filter select meaning every filter.
const ALL_FILTERS = 'All'

// Returns the polyline segments of the HFD of the samples, split where a frame has none; x of a point is its slot.
export function hfdSegments(samples: readonly FrameMetricsSample[]): readonly (readonly (readonly [number, number])[])[] {
	const segments: (readonly [number, number])[][] = []
	let current: (readonly [number, number])[] | undefined

	for (const [slot, { metrics }] of samples.entries()) {
		if (metrics.hfd === undefined) {
			current = undefined
			continue
		}

		if (!current) segments.push((current = []))
		current.push([slot, metrics.hfd])
	}

	return segments
}

// Returns the filters the samples name, in order of first appearance.
export function sampleFilters(samples: readonly FrameMetricsSample[]): readonly string[] {
	return [...new Set(samples.flatMap((sample) => (sample.filter ? [sample.filter] : [])))]
}

export interface FrameMetricsGraphProps {
	// Samples of the camera, oldest first.
	readonly samples: readonly FrameMetricsSample[]
	// How the frames of the camera fared.
	readonly counters: FrameMetricsCounters
	// Whether the graph is drawn small, such as in the run panel of the Sequencer: fewer ticks and no legend.
	readonly compact?: boolean
}

// Frame Metrics graph, sized to its container's width.
export function FrameMetricsGraph({ samples, counters, compact = false }: FrameMetricsGraphProps) {
	const [frame, width] = useFrameWidth()
	const [chosen, setChosen] = useState(ALL_FILTERS)
	const filters = sampleFilters(samples)
	const filter = filters.includes(chosen) ? chosen : ALL_FILTERS
	const shown = (filter === ALL_FILTERS ? samples : samples.filter((sample) => sample.filter === filter)).slice(-FRAME_METRICS_GRAPH_SAMPLES)

	return (
		<div ref={frame} className="relative flex w-full flex-col gap-2">
			{filters.length > 1 && <Select className="w-40" title="Filter" options={[ALL_FILTERS, ...filters]} value={filter} onChange={setChosen} />}
			{shown.length === 0 || width <= 0 ? (
				<p className="m-0 flex items-center justify-center text-xs text-ink-300" style={{ height: HEIGHT }}>
					Waiting for the first measured frame…
				</p>
			) : (
				<Chart samples={shown} counters={counters} width={width} compact={compact} />
			)}
		</div>
	)
}

interface ChartProps {
	// Samples shown, the newest last.
	readonly samples: readonly FrameMetricsSample[]
	// How the frames of the camera fared.
	readonly counters: FrameMetricsCounters
	// Width of the chart, in CSS pixels.
	readonly width: number
	// Whether it is drawn with fewer ticks and no legend.
	readonly compact: boolean
}

// Plot of the samples.
function Chart({ samples, counters, width, compact }: ChartProps) {
	const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
	const slot = plotWidth / FRAME_METRICS_GRAPH_SAMPLES
	// Samples fill the right end, so the newest is always at the right edge.
	const offset = FRAME_METRICS_GRAPH_SAMPLES - samples.length
	const sx = (index: number) => MARGIN.left + (offset + index + 0.5) * slot
	const hfds = samples.flatMap(({ metrics }) => (metrics.hfd === undefined ? [] : [metrics.hfd]))
	const hfdMax = Math.max(1, ...hfds) * 1.15
	const starsMax = Math.max(1, ...samples.map(({ metrics }) => metrics.stars)) * 1.15
	const hy = (value: number) => MARGIN.top + (1 - value / hfdMax) * plotHeight
	const sy = (value: number) => MARGIN.top + (1 - value / starsMax) * plotHeight
	const hfdTicks = ticks(0, hfdMax, compact ? 2 : 4)
	const starTicks = ticks(0, starsMax, compact ? 2 : 4)
	const stars = samples.map(({ metrics }, index) => `${sx(index)},${sy(metrics.stars)}`).join(' ')
	const hfdStats = chartStats(hfds)
	const starStats = chartStats(samples.map(({ metrics }) => metrics.stars))

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-col gap-0.5">
				<ChartStats label="HFD" stats={hfdStats} format={(value) => formatFixed(value, 2)} unit=" px" />
				<ChartStats label="Stars" stats={starStats} format={(value) => formatFixed(value, 0)} />
			</div>
			<svg width={width} height={HEIGHT} fontSize={CHART_TEXT_PX} className="block">
				<title>Frame Metrics: median HFD (px) and star count of the latest measured frames</title>
				{hfdTicks.map((y) => (
					<g key={`h${y}`}>
						<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={hy(y)} y2={hy(y)} stroke={y === 0 ? 'var(--color-line-200)' : 'var(--color-line-100)'} />
						<text x={MARGIN.left - 4} y={hy(y)} dy="0.35em" textAnchor="end" fill="var(--color-axis-1)">
							{formatTick(y)}
						</text>
					</g>
				))}
				{starTicks.map((y) => (
					<text key={`s${y}`} x={MARGIN.left + plotWidth + 4} y={sy(y)} dy="0.35em" textAnchor="start" fill="var(--color-axis-2)">
						{formatTick(y)}
					</text>
				))}
				{hfdStats && <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={hy(hfdStats.median)} y2={hy(hfdStats.median)} stroke="var(--color-ink-300)" />}
				<polyline points={stars} fill="none" stroke="var(--color-axis-2)" strokeWidth={1.5} strokeDasharray="4 3" />
				{hfdSegments(samples).map((segment, index) => (
					<polyline key={`hfd${index}`} points={segment.map(([slotIndex, hfd]) => `${sx(slotIndex)},${hy(hfd)}`).join(' ')} fill="none" stroke="var(--color-axis-1)" strokeWidth={1.5} />
				))}
				{samples.map((sample, index) => (
					<g key={sample.frameId}>
						<title>{`#${sample.generation}${sample.filter ? ` ${sample.filter}` : ''}: ${sample.metrics.stars} stars, HFD ${formatFixed(sample.metrics.hfd, 2)} px, FWHM ${formatFixed(sample.metrics.fwhm, 2)} px, eccentricity ${formatFixed(sample.metrics.eccentricity, 2)}`}</title>
						{sample.metrics.hfd !== undefined && <circle cx={sx(index)} cy={hy(sample.metrics.hfd)} r={2} fill="var(--color-axis-1)" />}
					</g>
				))}
				<text x={4} y={MARGIN.top} dy="0.7em" fill="var(--color-axis-1)">
					px
				</text>
			</svg>
			{!compact && (
				<ChartLegend>
					<LegendItem label="Median HFD (px)">
						<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-1)" strokeWidth="1.5" />
					</LegendItem>
					<LegendItem label="Stars">
						<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-2)" strokeWidth="1.5" strokeDasharray="4 3" />
					</LegendItem>
					{hfdStats && (
						<LegendItem label="Median HFD of the frames shown">
							<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-ink-300)" />
						</LegendItem>
					)}
					<span>{`latest ${samples.length} frames · ${counters.skipped} skipped · ${counters.failed} failed`}</span>
				</ChartLegend>
			)}
		</div>
	)
}
