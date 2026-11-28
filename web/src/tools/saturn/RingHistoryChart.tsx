import type { SaturnRingEvent, SaturnRingTimeline } from 'api'
import { RAD2DEG } from 'nebulosa/src/core/constants'
import type { KeyboardEvent, MouseEvent } from 'react'
import { formatDate, formatDegrees, formatSignedDegrees } from '../../format'
import { CHART_TEXT_PX, calendarTicks, fittingCalendarTicks, useFrameWidth } from '../../ui/chart'
import { ChartLegend, LegendItem } from '../../ui/ChartLegend'
import { moveIndex } from '../../ui/navigation'
import { RING_EVENT_LABELS } from './saturn'

// Chart of Saturn's ring openings over a span of years: the signed Earth opening B and the signed solar opening B′
// against time, with the ring plane at zero, a marker at each ring-plane event the server found by search, and the
// clock's cursor. The crossings are the marks that matter, drawn as diamonds in their curve's colour; the extrema, a
// pair a year as the Earth goes round, are small muted circles, and a near approach to the plane a ring in the Earth's
// colour. The curves are the server's samples; a crossing is only ever marked at its searched instant, never read off
// the curves. The time axis is labeled on calendar boundaries (UTC months or years, as many as fit), and the drawing is
// in CSS pixels at the measured width, so it never scrolls sideways. Choosing a marker, clicking, or the arrow keys move
// the tool's clock only.

// Height of the chart, in CSS pixels: two fifths of its width, kept between these bounds.
const MIN_HEIGHT = 200
const MAX_HEIGHT = 280

// Width assumed before the frame is measured, in CSS pixels.
const INITIAL_WIDTH = 520

// Margins of the plot, in CSS pixels.
const MARGIN = { top: 12, right: 12, bottom: 24, left: 44 } as const

// Largest opening drawn, in degrees: Saturn's obliquity bounds both openings near ±29°.
const EXTENT = 30

// Openings of the grid lines, in degrees.
const GRID = [-30, -15, 0, 15, 30] as const

// Average length of a month, milliseconds (a Julian year over twelve).
const MONTH_MS = (365.25 * 86_400_000) / 12

// Colour of the Earth opening: Starlight Cream, the chart's main curve.
const EARTH_COLOR = 'var(--color-ink-100)'

// Colour of the solar opening: the muted Sun gold of web/src/index.css.
const SUN_COLOR = 'var(--color-saturn-sun)'

export interface RingHistoryChartProps {
	readonly timeline: SaturnRingTimeline
	// Instant of the clock.
	readonly time?: number
	// IANA zone the dates of the markers are named in.
	readonly timeZone: string
	// Receives an instant chosen on the chart.
	readonly onTime: (time: number) => void
}

// Path of a series of openings (radians) against the samples.
function seriesPath(times: readonly number[], values: readonly number[], x: (time: number) => number, y: (degrees: number) => number) {
	let d = ''
	for (let i = 0; i < times.length; i++) d += `${i === 0 ? 'M' : 'L'}${x(times[i]).toFixed(1)},${y(values[i] * RAD2DEG).toFixed(1)}`
	return d
}

// Marker of an event: a diamond for a crossing, a ring for a near approach, a small muted circle for an extremum.
function eventMark(event: SaturnRingEvent, x: number, y: number) {
	if (event.kind === 'earthPlaneCrossing' || event.kind === 'solarPlaneCrossing') {
		const color = event.kind === 'solarPlaneCrossing' ? SUN_COLOR : EARTH_COLOR
		return <path d={`M${x},${y - 6}L${x + 6},${y}L${x},${y + 6}L${x - 6},${y}Z`} fill={color} stroke="var(--color-base-000)" strokeWidth={1.5} />
	}

	if (event.kind === 'nearPlaneApproach') return <circle cx={x} cy={y} r={4} fill="none" stroke={EARTH_COLOR} strokeWidth={1.5} />
	return <circle cx={x} cy={y} r={2} fill="var(--color-ink-300)" opacity={0.7} />
}

// Chart of the ring openings over the history span.
export function RingHistoryChart({ timeline, time, timeZone, onTime }: RingHistoryChartProps) {
	const [frame, measured] = useFrameWidth()
	const width = measured > 0 ? measured : INITIAL_WIDTH
	const height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, width * 0.4)))
	const { times } = timeline
	const start = timeline.start
	const end = timeline.end
	const span = Math.max(1, end - start)
	const plotWidth = width - MARGIN.left - MARGIN.right
	const plotHeight = height - MARGIN.top - MARGIN.bottom
	const x = (t: number) => MARGIN.left + ((t - start) / span) * plotWidth
	const y = (degrees: number) => MARGIN.top + ((EXTENT - Math.max(-EXTENT, Math.min(EXTENT, degrees))) / (2 * EXTENT)) * plotHeight
	const ticks = fittingCalendarTicks(calendarTicks(start, end, (plotWidth * MONTH_MS) / span), x, width)
	const cursorIndex = time === undefined ? 0 : Math.max(0, Math.min(times.length - 1, Math.round((time - start) / timeline.step)))
	// Extrema first, so the crossings are drawn over them.
	const events = [...timeline.events].sort((a, b) => Number(a.kind === 'earthPlaneCrossing' || a.kind === 'solarPlaneCrossing') - Number(b.kind === 'earthPlaneCrossing' || b.kind === 'solarPlaneCrossing'))
	const crossings = timeline.events.some((event) => event.kind === 'earthPlaneCrossing' || event.kind === 'solarPlaneCrossing')

	// Moves the clock to the instant clicked.
	function onClick(event: MouseEvent<SVGSVGElement>) {
		const box = event.currentTarget.getBoundingClientRect()
		const t = start + (((event.clientX - box.left) * (width / box.width) - MARGIN.left) / plotWidth) * span
		onTime(Math.max(start, Math.min(end, t)))
	}

	// Moves the clock one sample with the keyboard.
	function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
		const index = moveIndex(cursorIndex, times.length, event.key)
		if (index === undefined) return
		event.preventDefault()
		onTime(times[index])
	}

	return (
		<div className="flex flex-col gap-2">
			<div ref={frame} className="min-w-0">
				<svg
					viewBox={`0 0 ${width} ${height}`}
					width={width}
					height={height}
					tabIndex={0}
					onClick={onClick}
					onKeyDown={onKeyDown}
					fontSize={CHART_TEXT_PX}
					className="block max-w-full cursor-pointer rounded-md border border-line-100 bg-base-000 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-accent"
				>
					<title>Signed ring openings toward the Earth (B) and the Sun (B′) over the span; diamonds are the crossings of the ring plane found by search. Click or use the arrow keys to move the clock.</title>
					{GRID.map((degrees) => (
						<g key={degrees}>
							<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(degrees)} y2={y(degrees)} stroke={degrees === 0 ? 'var(--color-line-200)' : 'var(--color-line-100)'} />
							<text x={MARGIN.left - 6} y={y(degrees)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
								{degrees === 0 ? '0°' : `${degrees > 0 ? '+' : '−'}${Math.abs(degrees)}°`}
							</text>
						</g>
					))}
					{ticks.map((tick) => (
						<g key={tick.time}>
							<line x1={x(tick.time)} x2={x(tick.time)} y1={MARGIN.top + plotHeight} y2={MARGIN.top + plotHeight + 4} stroke="var(--color-line-200)" />
							<text x={x(tick.time)} y={height - 7} textAnchor="middle" fill="var(--color-ink-300)">
								{tick.label}
							</text>
						</g>
					))}
					<path d={seriesPath(times, timeline.solarOpening, x, y)} fill="none" stroke={SUN_COLOR} strokeWidth={1.5} strokeDasharray="5 3" />
					<path d={seriesPath(times, timeline.earthOpening, x, y)} fill="none" stroke={EARTH_COLOR} strokeWidth={1.75} />
					{events.map((event) => (
						<g
							key={`${event.kind}|${event.time}`}
							onClick={(e) => {
								e.stopPropagation()
								onTime(event.time)
							}}
						>
							{eventMark(event, x(event.time), y((event.kind === 'solarPlaneCrossing' ? event.solarOpening : event.earthOpening) * RAD2DEG))}
							<title>{`${RING_EVENT_LABELS[event.kind]} · ${formatDate(event.time, timeZone)} · B ${formatSignedDegrees(event.earthOpening, 2)} · B′ ${formatSignedDegrees(event.solarOpening, 2)}`}</title>
						</g>
					))}
					{time !== undefined && time >= start && time <= end && <line x1={x(time)} x2={x(time)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} stroke="var(--color-ink-200)" strokeDasharray="3 3" />}
				</svg>
			</div>
			<ChartLegend>
				<LegendItem label="Earth opening B (+ north face)">
					<line x1="0" y1="5" x2="16" y2="5" stroke={EARTH_COLOR} strokeWidth="1.75" />
				</LegendItem>
				<LegendItem label="Solar opening B′ (+ north face lit)">
					<line x1="0" y1="5" x2="16" y2="5" stroke={SUN_COLOR} strokeWidth="1.5" strokeDasharray="5 3" />
				</LegendItem>
				{crossings && (
					<LegendItem label="Ring-plane crossing">
						<path d="M8,0L13,5L8,10L3,5Z" fill="var(--color-ink-200)" />
					</LegendItem>
				)}
				{timeline.events.some((event) => event.kind === 'nearPlaneApproach') && (
					<LegendItem label={RING_EVENT_LABELS.nearPlaneApproach}>
						<circle cx="8" cy="5" r="4" fill="none" stroke={EARTH_COLOR} strokeWidth="1.5" />
					</LegendItem>
				)}
				<LegendItem label="Widest or narrowest opening">
					<circle cx="8" cy="5" r="2" fill="var(--color-ink-300)" opacity={0.7} />
				</LegendItem>
			</ChartLegend>
		</div>
	)
}
