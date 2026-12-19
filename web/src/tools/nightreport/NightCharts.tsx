import type { NightSample } from 'api'
import { timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { formatClockTime, formatFixed } from '../../format'
import { CHART_CHARACTER_PX, CHART_TEXT_PX, chartStats, formatTick, ticks, useFrameWidth } from '../../ui/chart'
import { ChartStats } from '../../ui/ChartStats'
import { hourTicks, type NightQuantity, nightSegments, sampleValue } from './nightreport'

// Charts of a night over time in the Night Report: the median half-flux diameter, the detected stars, and the background
// of every measured frame, from the first to the last, each a line with a dot per frame, open where frames are far apart.
// Over each, the median, 90th percentile, range, and count of the frames drawn; the time axis labels the first and last
// frames and the whole hours between. Times are those of the zone given.

// Height of a chart, in CSS pixels.
const HEIGHT = 120

// Margins around the plot area for the axis labels, in CSS pixels.
const MARGIN = { top: 8, right: 12, bottom: 18, left: 48 } as const

// What each chart draws: its label, the factor from the measured value to the one shown (the background is a fraction of
// the full scale, shown in percent), its unit, digits, and the colour token of its line.
const CHARTS: readonly { readonly quantity: NightQuantity; readonly label: string; readonly scale: number; readonly unit: string; readonly digits: number; readonly color: string }[] = [
	{ quantity: 'hfd', label: 'HFD', scale: 1, unit: ' px', digits: 2, color: 'var(--color-axis-1)' },
	{ quantity: 'stars', label: 'Stars', scale: 1, unit: '', digits: 0, color: 'var(--color-axis-2)' },
	{ quantity: 'background', label: 'Background', scale: 100, unit: ' %', digits: 2, color: 'var(--color-ink-200)' },
]

// Distance from an edge label within which an hour tick is not labelled, in CSS pixels.
const EDGE_CLEARANCE = 44

// Props of the charts.
export interface NightChartsProps {
	// Measured frames of the night, oldest first.
	readonly samples: readonly NightSample[]
	// IANA zone the time axis is in.
	readonly timeZone: string
}

// Charts of a night, sized to their container's width.
export function NightCharts({ samples, timeZone }: NightChartsProps) {
	const [frame, width] = useFrameWidth()

	return (
		<div ref={frame} className="flex w-full flex-col gap-3">
			{width > 0 && samples.length > 0 && CHARTS.map((chart) => <NightChart key={chart.quantity} {...chart} samples={samples} timeZone={timeZone} width={width} />)}
		</div>
	)
}

// Props of one chart.
interface NightChartProps {
	readonly quantity: NightQuantity
	readonly label: string
	// Factor from the measured value to the value shown.
	readonly scale: number
	readonly unit: string
	readonly digits: number
	readonly color: string
	readonly samples: readonly NightSample[]
	readonly timeZone: string
	// Width of the chart, in CSS pixels.
	readonly width: number
}

// Chart of one quantity over the night.
function NightChart({ quantity, label, scale, unit, digits, color, samples, timeZone, width }: NightChartProps) {
	const shown = (sample: NightSample) => {
		const value = sampleValue(sample, quantity)
		return value === undefined ? undefined : value * scale
	}
	const values = samples.flatMap((sample) => {
		const value = shown(sample)
		return value === undefined ? [] : [value]
	})
	if (values.length === 0) return null
	const start = samples[0].time
	const end = Math.max(samples.at(-1)!.time, start + 60_000)
	const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
	const max = Math.max(...values) * 1.1 || 1
	const min = Math.min(0, ...values)
	const x = (time: number) => MARGIN.left + ((time - start) / (end - start)) * plotWidth
	const y = (value: number) => MARGIN.top + (1 - (value - min) / (max - min)) * plotHeight
	const stats = chartStats(values)
	const format = (value: number) => formatFixed(value, digits)
	const maxTicks = Math.max(1, Math.floor(plotWidth / (CHART_CHARACTER_PX * 8)))

	return (
		<div className="flex flex-col gap-1">
			<ChartStats label={label} stats={stats} format={format} unit={unit} />
			<svg width={width} height={HEIGHT} fontSize={CHART_TEXT_PX} className="block">
				<title>{`${label} of the measured frames of the night`}</title>
				{ticks(min, max, 3).map((value) => (
					<g key={`y${value}`}>
						<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(value)} y2={y(value)} stroke="var(--color-line-100)" />
						<text x={MARGIN.left - 4} y={y(value)} dy="0.35em" textAnchor="end" fill={color}>
							{formatTick(value)}
						</text>
					</g>
				))}
				<text x={x(start)} y={HEIGHT - 4} textAnchor="start" fill="var(--color-ink-300)">
					{formatClockTime(start, timeZone)}
				</text>
				<text x={x(end)} y={HEIGHT - 4} textAnchor="end" fill="var(--color-ink-300)">
					{formatClockTime(end, timeZone)}
				</text>
				{hourTicks(start, end, timeZoneOffsetAt(start, timeZone), maxTicks)
					.filter((time) => x(time) - x(start) > EDGE_CLEARANCE && x(end) - x(time) > EDGE_CLEARANCE)
					.map((time) => (
						<text key={`t${time}`} x={x(time)} y={HEIGHT - 4} textAnchor="middle" fill="var(--color-ink-300)">
							{formatClockTime(time, timeZone)}
						</text>
					))}
				{stats && <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(stats.median)} y2={y(stats.median)} stroke="var(--color-ink-300)" />}
				{nightSegments(samples, quantity).map((segment) => (
					<polyline key={`s${segment[0][0]}`} points={segment.map(([time, value]) => `${x(time)},${y(value * scale)}`).join(' ')} fill="none" stroke={color} strokeWidth={1.5} />
				))}
				{samples.map((sample) => {
					const value = shown(sample)
					return value === undefined ? null : (
						<circle key={sample.frameId} cx={x(sample.time)} cy={y(value)} r={2} fill={color}>
							<title>{`${formatClockTime(sample.time, timeZone, { seconds: true })}: ${label} ${format(value)}${unit}`}</title>
						</circle>
					)
				})}
			</svg>
		</div>
	)
}
