import type { GuidingEventRecord, GuidingSessionSummary, GuidingTelemetrySample } from 'api'
import { formatFixed, formatPulse } from '../format'
import { CHART_TEXT_PX, chartStats, formatTick, rootMeanSquare, ticks, useFrameWidth } from '../ui/chart'
import { ChartLegend, LegendItem } from '../ui/ChartLegend'
import { ChartFigures, ChartStats } from '../ui/ChartStats'

// Guiding graph of a session, drawn under the viewer: the RA and DEC guide errors of the latest guide steps, in
// arcseconds when the pixel scale is known and in guide pixels otherwise, with the corrections issued for each step as
// bars in a band under the plot (pulse durations in ms, drawn solid when a pulse reached its axis maximum), gaps where
// the star was lost, and vertical markers for dithers, pauses, resumes, guiding starts, and lost locks, each named by the
// legend under the graph. The horizontal axis is the step order, one slot per telemetry sample, not time. Over the plot,
// the median, 90th percentile, range, and count of the size of the RA and DEC errors of the steps shown, and the RMS
// error of each axis and their total, the guiding convention; lost steps are left out of both. Everything comes from the
// session's telemetry and control events as the server published them; nothing is recomputed but the scale and these
// summaries.

// Height of the chart, in CSS pixels.
const HEIGHT = 164

// Margins around the plot area for the axis labels and the band of the corrections, in CSS pixels.
const MARGIN = { top: 10, right: 12, bottom: 18, left: 40 } as const

// Height of the band of the corrections under the plot, in CSS pixels.
const PULSE_BAND = 18

// Guide steps the graph shows, the newest last.
export const GUIDING_GRAPH_SAMPLES = 100

// Stroke of each control event marked on the graph.
const MARKERS: Readonly<Partial<Record<GuidingEventRecord['event']['type'], { readonly stroke: string; readonly label: string }>>> = {
	dithered: { stroke: 'var(--color-ink-200)', label: 'Dither' },
	paused: { stroke: 'var(--color-ink-300)', label: 'Paused' },
	resumed: { stroke: 'var(--color-ink-300)', label: 'Resumed' },
	guidingStarted: { stroke: 'var(--color-success)', label: 'Guiding started' },
	lockLost: { stroke: 'var(--color-danger)', label: 'Lock lost' },
}

// Returns the polyline segments of one axis error, split where a sample was lost; x of a point is its slot.
export function guidingSegments(samples: readonly GuidingTelemetrySample[], value: (sample: GuidingTelemetrySample) => number): readonly (readonly (readonly [number, number])[])[] {
	const segments: (readonly [number, number])[][] = []
	let current: (readonly [number, number])[] | undefined

	for (const [slot, sample] of samples.entries()) {
		if (sample.lost) {
			current = undefined
			continue
		}

		if (!current) segments.push((current = []))
		current.push([slot, value(sample)])
	}

	return segments
}

// RMS guide errors of the steps that measured the star, in the unit of scale: each axis, √(mean(x²)), and their total,
// √(RA² + DEC²), the RMS of the error distance; absent without such a step.
export interface GuidingRms {
	readonly ra: number
	readonly dec: number
	readonly total: number
}

// Returns the RMS guide errors of the samples that measured the star, scaled to arcseconds (or pixels by a scale of 1).
export function guidingRms(samples: readonly GuidingTelemetrySample[], scale: number): GuidingRms | undefined {
	const measured = samples.filter((sample) => !sample.lost)
	const ra = rootMeanSquare(measured.map((sample) => sample.raDistance * scale))
	const dec = rootMeanSquare(measured.map((sample) => sample.decDistance * scale))
	return ra === undefined || dec === undefined ? undefined : { ra, dec, total: Math.hypot(ra, dec) }
}

// Returns the symmetric error range [-limit, limit] of the samples, at least 1 unit and 15% beyond the largest error.
export function guidingErrorLimit(samples: readonly GuidingTelemetrySample[], scale: number) {
	let largest = 0
	for (const sample of samples) if (!sample.lost) largest = Math.max(largest, Math.abs(sample.raDistance * scale), Math.abs(sample.decDistance * scale))
	return Math.max(1, largest * 1.15)
}

export interface GuidingGraphProps {
	// Summary of the session, for its pixel scale and state.
	readonly session: GuidingSessionSummary
	// Telemetry samples of the session known, in cursor order.
	readonly telemetry?: readonly GuidingTelemetrySample[]
	// Control events of the session known, in sequence order.
	readonly events?: readonly GuidingEventRecord[]
	// Whether the graph is drawn small, such as in the run panel of the Sequencer: fewer ticks and no legend.
	readonly compact?: boolean
}

// Guiding graph, sized to its container's width.
export function GuidingGraph({ session, telemetry, events, compact = false }: GuidingGraphProps) {
	const [frame, width] = useFrameWidth()
	const samples = telemetry?.slice(-GUIDING_GRAPH_SAMPLES) ?? []

	return (
		<div ref={frame} className="relative w-full">
			{samples.length === 0 || width <= 0 ? (
				<p className="m-0 flex items-center justify-center text-xs text-ink-300" style={{ height: HEIGHT }}>
					{session.active ? 'Waiting for the first guide steps…' : 'No guide steps.'}
				</p>
			) : (
				<Chart samples={samples} events={events ?? []} pixelScale={session.pixelScale} width={width} compact={compact} />
			)}
		</div>
	)
}

interface ChartProps {
	// Samples shown, the newest last.
	readonly samples: readonly GuidingTelemetrySample[]
	// Control events of the session.
	readonly events: readonly GuidingEventRecord[]
	// Arcseconds per guide pixel; absent plots pixels.
	readonly pixelScale?: number
	// Width of the chart, in CSS pixels.
	readonly width: number
	// Whether it is drawn with fewer ticks and no legend.
	readonly compact: boolean
}

// Plot of the samples.
function Chart({ samples, events, pixelScale, width, compact }: ChartProps) {
	const scale = pixelScale ?? 1
	const unit = pixelScale === undefined ? 'px' : '"'
	const limit = guidingErrorLimit(samples, scale)
	const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom - PULSE_BAND
	const slot = plotWidth / GUIDING_GRAPH_SAMPLES
	// Samples fill the right end, so the newest is always at the right edge.
	const offset = GUIDING_GRAPH_SAMPLES - samples.length
	const sx = (index: number) => MARGIN.left + (offset + index + 0.5) * slot
	const sy = (value: number) => MARGIN.top + (1 - (value + limit) / (2 * limit)) * plotHeight
	const band = MARGIN.top + plotHeight + 4
	const longest = Math.max(1, ...samples.map((sample) => Math.max(sample.ra.duration, sample.dec.duration)))
	const yTicks = ticks(-limit, limit, compact ? 2 : 4)
	const first = samples[0].timestamp
	const last = samples.at(-1)!.timestamp
	const markers = events.flatMap((record) => {
		const style = MARKERS[record.event.type]
		if (!style || record.event.timestamp < first || record.event.timestamp > last) return []
		const index = samples.findIndex((sample) => sample.timestamp >= record.event.timestamp)
		return index < 0 ? [] : [{ key: record.sequence, x: sx(index) - slot / 2, ...style }]
	})
	const lines = (value: (sample: GuidingTelemetrySample) => number) => guidingSegments(samples, value).map((segment) => segment.map(([index, y]) => `${sx(index)},${sy(y)}`).join(' '))
	const lost = samples.some((sample) => sample.lost)
	// Kinds of control event marked, in the order of MARKERS.
	const marked = Object.values(MARKERS).filter((style) => markers.some((marker) => marker.label === style.label))
	const measured = samples.filter((sample) => !sample.lost)
	const rms = guidingRms(samples, scale)
	const value = (number: number) => formatFixed(number, 2)
	const suffix = unit === 'px' ? ' px' : unit
	const withUnit = (number: number) => `${value(number)}${suffix}`

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-col gap-0.5">
				{rms && (
					<ChartFigures
						label="RMS"
						figures={[
							{ label: 'RA', value: withUnit(rms.ra) },
							{ label: 'DEC', value: withUnit(rms.dec) },
							{ label: 'Total', value: withUnit(rms.total) },
						]}
					/>
				)}
				<ChartStats label="|RA error|" stats={chartStats(measured.map((sample) => Math.abs(sample.raDistance * scale)))} format={value} unit={suffix} />
				<ChartStats label="|DEC error|" stats={chartStats(measured.map((sample) => Math.abs(sample.decDistance * scale)))} format={value} unit={suffix} />
			</div>
			<svg width={width} height={HEIGHT} fontSize={CHART_TEXT_PX} className="block">
				<title>{`Guiding graph: RA and DEC errors (${unit}) and corrections (ms) of the latest guide steps`}</title>
				{yTicks.map((y) => (
					<g key={`y${y}`}>
						<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={sy(y)} y2={sy(y)} stroke={y === 0 ? 'var(--color-line-200)' : 'var(--color-line-100)'} />
						<text x={MARGIN.left - 4} y={sy(y)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
							{formatTick(y)}
						</text>
					</g>
				))}
				{markers.map((marker) => (
					<line key={marker.key} x1={marker.x} x2={marker.x} y1={MARGIN.top} y2={band + PULSE_BAND} stroke={marker.stroke} strokeDasharray="2 3">
						<title>{marker.label}</title>
					</line>
				))}
				{lines((sample) => sample.raDistance * scale).map((points, index) => (
					<polyline key={`ra${index}`} points={points} fill="none" stroke="var(--color-axis-1)" strokeWidth={1.5} />
				))}
				{lines((sample) => sample.decDistance * scale).map((points, index) => (
					<polyline key={`dec${index}`} points={points} fill="none" stroke="var(--color-axis-2)" strokeWidth={1.5} />
				))}
				{samples.map((sample, index) => {
					const x = sx(index) - slot / 2
					const ra = (sample.ra.duration / longest) * PULSE_BAND
					const dec = (sample.dec.duration / longest) * PULSE_BAND
					return (
						<g key={sample.cursor}>
							<title>{sample.lost ? `#${sample.frameId}: star lost` : `#${sample.frameId}: RA ${formatPulse(sample.ra.duration)} ${sample.ra.direction ?? ''}, DEC ${formatPulse(sample.dec.duration)} ${sample.dec.direction ?? ''}, SNR ${formatFixed(sample.snr, 1)}`}</title>
							{sample.lost && <rect x={x} y={MARGIN.top} width={slot} height={plotHeight} fill="var(--color-danger)" fillOpacity={0.12} />}
							{ra > 0 && <rect x={x + slot * 0.1} y={band + PULSE_BAND - ra} width={slot * 0.4} height={ra} fill="var(--color-axis-1)" fillOpacity={sample.ra.limited ? 1 : 0.5} />}
							{dec > 0 && <rect x={x + slot * 0.5} y={band + PULSE_BAND - dec} width={slot * 0.4} height={dec} fill="var(--color-axis-2)" fillOpacity={sample.dec.limited ? 1 : 0.5} />}
						</g>
					)
				})}
				<text x={4} y={MARGIN.top} dy="0.7em" fill="var(--color-ink-300)">
					{unit}
				</text>
			</svg>
			{!compact && (
				<ChartLegend>
					<LegendItem label={`RA error (${unit})`}>
						<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-1)" strokeWidth="1.5" />
					</LegendItem>
					<LegendItem label={`DEC error (${unit})`}>
						<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-axis-2)" strokeWidth="1.5" />
					</LegendItem>
					<LegendItem label={`Corrections, up to ${formatPulse(longest)}; solid at the axis maximum`}>
						<rect x="3" y="2" width="4" height="8" fill="var(--color-axis-1)" fillOpacity={0.5} />
						<rect x="9" y="4" width="4" height="6" fill="var(--color-axis-2)" fillOpacity={0.5} />
					</LegendItem>
					{lost && (
						<LegendItem label="Star lost">
							<rect x="4" y="0" width="8" height="10" fill="var(--color-danger)" fillOpacity={0.12} />
						</LegendItem>
					)}
					{marked.map((style) => (
						<LegendItem key={style.label} label={style.label}>
							<line x1="8" y1="0" x2="8" y2="10" stroke={style.stroke} strokeDasharray="2 3" />
						</LegendItem>
					))}
					<span>{`latest ${samples.length} steps`}</span>
				</ChartLegend>
			)}
		</div>
	)
}
