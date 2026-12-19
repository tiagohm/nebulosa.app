import type { TemperatureCoefficientFit } from 'api'
import { formatFixed } from '../format'
import { CHART_TEXT_PX, formatTick, ticks, useFrameWidth } from '../ui/chart'

// Chart of the fit of the temperature coefficient of a focuser: the best focus of each run of the history that entered the
// fit over its temperature, and the line the fit draws through the runs of each filter, sharing one slope. A run the
// robust fit weighed down is drawn hollow. Temperatures are °C on the horizontal axis; positions focuser steps on the
// vertical one. Everything drawn is the server's fit; nothing is fitted here.

// Height of the chart, in CSS pixels.
const HEIGHT = 150

// Margins around the plot area for the axis labels, in CSS pixels.
const MARGIN = { top: 10, right: 10, bottom: 28, left: 46 } as const

// Weight below which a run is drawn as weighed down.
const OUTLIER_WEIGHT = 0.5

export interface TemperatureFitChartProps {
	// A fit that found a coefficient.
	readonly fit: Extract<TemperatureCoefficientFit, { status: 'fitted' }>
	// Whether the chart is drawn small, such as in the run panel of the Sequencer: fewer ticks.
	readonly compact?: boolean
}

// Plot of a fit, sized to its container's width.
export function TemperatureFitChart({ fit, compact = false }: TemperatureFitChartProps) {
	const [frame, width] = useFrameWidth()

	return (
		<div ref={frame} className="relative w-full" style={{ height: HEIGHT }}>
			{width > 0 && <Plot fit={fit} width={width} compact={compact} />}
		</div>
	)
}

// Plot of a fit at a width, in CSS pixels.
function Plot({ fit, width, compact }: Required<TemperatureFitChartProps> & { readonly width: number }) {
	const temperatures = fit.points.map((point) => point.temperature)
	const positions = fit.points.map((point) => point.position)
	const [minT, maxT] = [Math.min(...temperatures), Math.max(...temperatures)]
	const [minP, maxP] = [Math.min(...positions), Math.max(...positions)]
	const padT = Math.max((maxT - minT) * 0.05, 0.5)
	const padP = Math.max((maxP - minP) * 0.1, 10)
	const x = [minT - padT, maxT + padT] as const
	const y = [minP - padP, maxP + padP] as const
	const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
	const sx = (value: number) => MARGIN.left + ((value - x[0]) / (x[1] - x[0])) * plotWidth
	const sy = (value: number) => MARGIN.top + (1 - (value - y[0]) / (y[1] - y[0])) * plotHeight
	const bottom = MARGIN.top + plotHeight

	return (
		<svg width={width} height={HEIGHT} fontSize={CHART_TEXT_PX} className="block">
			<title>Best focus over temperature</title>
			{ticks(y[0], y[1], compact ? 2 : 3).map((value) => (
				<g key={`y${value}`}>
					<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={sy(value)} y2={sy(value)} stroke="var(--color-line-100)" />
					<text x={MARGIN.left - 4} y={sy(value)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
						{formatTick(value)}
					</text>
				</g>
			))}
			{ticks(x[0], x[1], compact ? 3 : Math.max(3, Math.floor(plotWidth / 50))).map((value) => (
				<text key={`x${value}`} x={sx(value)} y={bottom + 14} textAnchor="middle" fill="var(--color-ink-300)">
					{formatTick(value)}
				</text>
			))}
			<text x={MARGIN.left} y={HEIGHT - 2} fill="var(--color-ink-300)">
				Temperature (°C)
			</text>
			{fit.filters.map((filter, index) => (
				<line key={`f${index}`} x1={sx(minT)} x2={sx(maxT)} y1={sy(fit.coefficient * minT + filter.intercept)} y2={sy(fit.coefficient * maxT + filter.intercept)} stroke="var(--color-ink-300)" strokeWidth={1.5}>
					<title>{filter.filter?.name ?? 'No filter'}</title>
				</line>
			))}
			{fit.points.map((point) => (
				<circle key={point.runId} cx={sx(point.temperature)} cy={sy(point.position)} r={3.5} fill={point.weight < OUTLIER_WEIGHT ? 'none' : 'var(--color-ink-100)'} stroke="var(--color-ink-100)" strokeWidth={1.5}>
					<title>{`${point.position} steps at ${formatFixed(point.temperature, 1)} °C${fit.filters[point.filter]?.filter ? `, ${fit.filters[point.filter].filter!.name}` : ''}${point.weight < OUTLIER_WEIGHT ? ', weighed down' : ''}`}</title>
				</circle>
			))}
		</svg>
	)
}
