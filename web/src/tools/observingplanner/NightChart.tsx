import type { HorizonPoint, ObservingSample, TargetAnalysis } from 'api'
import { horizonMinimumAltitudeLookup } from 'nebulosa/src/astronomy/observer/horizon'
import { DEG2RAD } from 'nebulosa/src/core/constants'
import { type KeyboardEvent, type MouseEvent, useMemo } from 'react'
import { formatClockTime, formatDegrees, formatFixed, formatFullTurn } from '../../format'
import type { SkyBand } from '../../location/nightbands'
import { CHART_TEXT_PX, useFrameWidth } from '../../ui/chart'
import { ChartLegend, LegendItem } from '../../ui/ChartLegend'
import { DataList, DataRow } from '../../ui/DataRow'
import { moveIndex } from '../../ui/navigation'
import { skyBands } from '../astroweather/astroweather'
import { formatScore } from './format'
import { hourLabels, nearestSample } from './observingplanner'

// Chart of a target over a night: its geometric altitude and the Moon's against time, over bands of how dark the sky is,
// with the windows shaded, the minimum altitude drawn, the local horizon of the site at the azimuth of the target with the
// sky it hides below it, and a line at the current time while the night shown contains it. The lines join the display samples of the server; the windows
// are the exact crossings, never read from the samples. A sample is chosen by a click or with the arrow keys, Home, and
// End, never by hovering, and its values are listed below the chart.

// Height of the drawing, in viewBox units, which are CSS pixels: the drawing takes the width of its frame, so its text
// keeps the caption size at any width.
const HEIGHT = 240

// Narrowest width the drawing is laid out for, in CSS pixels; a narrower frame scales it down.
const MIN_WIDTH = 280

// Margins of the plot, in viewBox units.
const MARGIN = { top: 12, right: 12, bottom: 28, left: 36 } as const

// Altitudes of the grid lines, in degrees.
const GRID = [0, 30, 60, 90] as const

// Fill of each band of the sky.
const SKY_FILLS: Readonly<Record<SkyBand, string>> = { day: 'var(--color-base-300)', twilight: 'var(--color-base-200)', dark: 'var(--color-base-000)' }

// Name of each band of the sky.
const SKY_LABELS: Readonly<Record<SkyBand, string>> = { day: 'Sun up', twilight: 'Twilight', dark: 'Astronomical darkness' }

// Stroke and dash of the Moon's line.
const MOON_STROKE = 'var(--color-ink-300)'
const MOON_DASH = '5 4'

// Stroke and dash of the minimum altitude, dotted and labeled so it never reads as another body's line.
const MINIMUM_STROKE = 'var(--color-ink-200)'
const MINIMUM_DASH = '1.5 3'

// Stroke and fill of the local horizon, the obstructions at the azimuth of the target.
const HORIZON_STROKE = 'var(--color-ink-300)'
const HORIZON_FILL = 'var(--color-base-300)'

// Hours between two labels of the time axis.
const LABEL_HOURS = 2

export interface NightChartProps {
	// Analysis drawn.
	readonly analysis: TargetAnalysis
	// IANA zone the times are labeled in.
	readonly timeZone: string
	// Index of the sample chosen.
	readonly cursor: number
	// Receives the index of a sample chosen.
	readonly onCursor: (index: number) => void
	// Current time, Unix milliseconds, drawn as a line while the night shown contains it.
	readonly now: number
	// Local horizon of the site, degrees, sorted by azimuth; absent for the open sky.
	readonly horizon?: readonly HorizonPoint[]
}

// Path through the samples of a quantity, in viewBox units; a sample without the quantity breaks the line.
function linePath(samples: readonly ObservingSample[], x: (time: number) => number, y: (altitude: number) => number, value: (sample: ObservingSample) => number | undefined) {
	let path = ''
	let drawing = false

	for (const sample of samples) {
		const v = value(sample)
		if (v === undefined) {
			drawing = false
			continue
		}

		path += `${drawing ? 'L' : 'M'}${x(sample.time).toFixed(1)},${y(v).toFixed(1)} `
		drawing = true
	}

	return path
}

// Chart of a target over a night.
export function NightChart({ analysis, timeZone, cursor, onCursor, now, horizon }: NightChartProps) {
	const { samples, night, windows, constraints, summary } = analysis
	// Minimum altitude the sky is open at an azimuth, radians, or undefined for the open sky.
	const obstruction = useMemo(() => (horizon && horizon.length > 0 ? horizonMinimumAltitudeLookup(horizon.map(({ azimuth, altitude }) => ({ azimuth: azimuth * DEG2RAD, minimumAltitude: altitude * DEG2RAD }))) : undefined), [horizon])
	const [frame, measured] = useFrameWidth()
	const width = Math.max(MIN_WIDTH, measured)
	const { start, end } = night.display
	const span = Math.max(1, end - start)
	const plotWidth = width - MARGIN.left - MARGIN.right
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
	const x = (time: number) => MARGIN.left + ((time - start) / span) * plotWidth
	// Altitudes from −10° to 90°, so a target just under the horizon still shows its course; lower ones are drawn outside
	// the plot and clipped, never flattened onto its floor.
	const y = (altitude: number) => MARGIN.top + ((90 - (altitude * 180) / Math.PI) / 100) * plotHeight
	const labels = hourLabels(start, end, LABEL_HOURS, timeZone)
	const sample = samples[cursor]
	const nowShown = now >= start && now <= end

	// Chooses the sample nearest the point clicked.
	function onClick(event: MouseEvent<SVGSVGElement>) {
		const box = event.currentTarget.getBoundingClientRect()
		const time = start + (((event.clientX - box.left) / box.width) * width - MARGIN.left) * (span / plotWidth)
		onCursor(nearestSample(samples, time))
	}

	// Moves the cursor with the keyboard.
	function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
		const index = moveIndex(cursor, samples.length, event.key)
		if (index === undefined) return
		event.preventDefault()
		onCursor(index)
	}

	return (
		<div className="flex flex-col gap-2">
			<div ref={frame}>
				<svg viewBox={`0 0 ${width} ${HEIGHT}`} tabIndex={0} onClick={onClick} onKeyDown={onKeyDown} fontSize={CHART_TEXT_PX} className="block h-auto w-full cursor-pointer outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-accent">
					<title>{`Altitude of ${analysis.name} and of the Moon over the night; shaded stretches are the observing windows.`}</title>
					<defs>
						<pattern id="observing-window" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
							<line x1="0" y1="0" x2="0" y2="6" stroke="var(--color-success)" strokeWidth="2" />
						</pattern>
						<clipPath id="observing-plot">
							<rect x={MARGIN.left} y={MARGIN.top - 4} width={plotWidth} height={plotHeight + 4} />
						</clipPath>
					</defs>
					{skyBands(night).map((band) => (
						<rect key={band.start} x={x(band.start)} y={MARGIN.top} width={Math.max(0, x(band.end) - x(band.start))} height={plotHeight} fill={SKY_FILLS[band.band]}>
							<title>{`${SKY_LABELS[band.band]}: ${formatClockTime(band.start, timeZone)}–${formatClockTime(band.end, timeZone)}`}</title>
						</rect>
					))}
					{windows.map((window) => (
						<rect key={window.start} x={x(Math.max(start, window.start))} y={MARGIN.top} width={Math.max(1, x(Math.min(end, window.end)) - x(Math.max(start, window.start)))} height={plotHeight} fill="url(#observing-window)" opacity={0.3}>
							<title>{`Window ${formatClockTime(window.start, timeZone)}–${formatClockTime(window.end, timeZone)}`}</title>
						</rect>
					))}
					{GRID.map((degrees) => (
						<g key={degrees}>
							<line x1={MARGIN.left} x2={width - MARGIN.right} y1={y((degrees * Math.PI) / 180)} y2={y((degrees * Math.PI) / 180)} stroke="var(--color-line-100)" />
							<text x={MARGIN.left - 4} y={y((degrees * Math.PI) / 180)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
								{degrees}°
							</text>
						</g>
					))}
					<line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(constraints.minimumAltitude)} y2={y(constraints.minimumAltitude)} stroke={MINIMUM_STROKE} strokeDasharray={MINIMUM_DASH}>
						<title>Minimum altitude</title>
					</line>
					<text x={width - MARGIN.right - 4} y={y(constraints.minimumAltitude) - 4} textAnchor="end" fill="var(--color-ink-200)">
						minimum {formatDegrees(constraints.minimumAltitude, 0)}
					</text>
					{labels.map((time) => (
						<text key={time} x={x(time)} y={HEIGHT - 10} textAnchor="middle" fill="var(--color-ink-300)">
							{formatClockTime(time, timeZone)}
						</text>
					))}
					<g clipPath="url(#observing-plot)">
						{obstruction && samples.length > 1 && (
							<path d={`${linePath(samples, x, y, (e) => obstruction(e.azimuth))}L${x(samples.at(-1)!.time).toFixed(1)},${MARGIN.top + plotHeight} L${x(samples[0].time).toFixed(1)},${MARGIN.top + plotHeight} Z`} fill={HORIZON_FILL} fillOpacity={0.7} stroke={HORIZON_STROKE} strokeWidth={1}>
								<title>Local horizon at the azimuth of the target</title>
							</path>
						)}
						<path d={linePath(samples, x, y, (e) => e.moonAltitude)} fill="none" stroke={MOON_STROKE} strokeWidth={1.5} strokeDasharray={MOON_DASH} />
						<path d={linePath(samples, x, y, (e) => e.altitude)} fill="none" stroke="var(--color-accent)" strokeWidth={2} />
						{summary.culminationAt !== undefined && summary.culminationAltitude !== undefined && summary.culminationAt >= start && summary.culminationAt <= end && <circle cx={x(summary.culminationAt)} cy={y(summary.culminationAltitude)} r={3.5} fill="var(--color-accent)" />}
					</g>
					{nowShown && (
						<g>
							<line x1={x(now)} x2={x(now)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="var(--color-ink-100)" />
							<text x={x(now) + 4} y={MARGIN.top + 10} fill="var(--color-ink-100)">
								Now
							</text>
						</g>
					)}
					{sample && <line x1={x(sample.time)} x2={x(sample.time)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="var(--color-ink-100)" strokeDasharray="1 3" />}
				</svg>
			</div>
			<ChartLegend>
				<LegendItem label={analysis.name}>
					<line x1="0" y1="5" x2="16" y2="5" stroke="var(--color-accent)" strokeWidth="2" />
				</LegendItem>
				<LegendItem label="Moon">
					<line x1="0" y1="5" x2="16" y2="5" stroke={MOON_STROKE} strokeWidth="1.5" strokeDasharray={MOON_DASH} />
				</LegendItem>
				<LegendItem label="minimum altitude">
					<line x1="0" y1="5" x2="16" y2="5" stroke={MINIMUM_STROKE} strokeDasharray={MINIMUM_DASH} />
				</LegendItem>
				{obstruction && (
					<LegendItem label="horizon">
						<rect x="0" y="2" width="16" height="8" fill={HORIZON_FILL} fillOpacity={0.7} stroke={HORIZON_STROKE} strokeWidth="1" />
					</LegendItem>
				)}
				<LegendItem label="window">
					<rect x="0" y="0" width="16" height="10" fill="url(#observing-window)" opacity={0.6} />
				</LegendItem>
				<LegendItem label="culmination">
					<circle cx="8" cy="5" r="3.5" fill="var(--color-accent)" />
				</LegendItem>
			</ChartLegend>
			{sample && (
				<DataList>
					<DataRow label="Time">{formatClockTime(sample.time, timeZone)}</DataRow>
					<DataRow label="Altitude">{formatDegrees(sample.altitude, 1)}</DataRow>
					<DataRow label="Azimuth">{formatFullTurn(sample.azimuth, 1)}</DataRow>
					<DataRow label="Airmass">{sample.airmass === undefined ? 'Below the horizon' : formatFixed(sample.airmass, 2)}</DataRow>
					<DataRow label="Sun altitude">{formatDegrees(sample.sunAltitude, 1)}</DataRow>
					<DataRow label="Moon altitude">{formatDegrees(sample.moonAltitude, 1)}</DataRow>
					<DataRow label="Moon separation">{formatDegrees(sample.moonSeparation, 1)}</DataRow>
					<DataRow label="Score">{sample.score === undefined ? 'Outside the windows' : formatScore(sample.score)}</DataRow>
				</DataList>
			)}
		</div>
	)
}
