import type { NightFrame, NightGroup, NightReport } from 'api'
import { cn } from 'cn'
import { timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react'
import { formatClockTime, formatFixed, formatPercent, formatSpan, MISSING } from '../../format'
import { openInFiles } from '../../images/opencameratool'
import { RUN_STATE_LABELS } from '../../sequencer/sequencer'
import { CHART_CHARACTER_PX, CHART_TEXT_PX, chartStats, formatTick, ticks, useFrameWidth } from '../../ui/chart'
import { ChartStats } from '../../ui/ChartStats'
import { filterText, frameValue, hourTicks, type NightQuantity, nearestFrame, nightSegments, skyBands, skyText, targetLanes, timelineSpan, valueRange } from './nightreport'

// The night of the Night Report on one time axis, from an hour before sunset to an hour after sunrise (widened to every
// frame and run), with the hours of the site's zone along the top and daylight and twilight shaded under everything: a lane
// for the runs of the Sequencer with their failures, a lane per target with a tick per frame (lighter when Frame Metrics did
// not measure it), and the median half-flux diameter, the detected stars, and the background of every measured frame, each
// a chart with the range of its own values, so a drift fills it, and a line per stretch of one group, open where the
// target, filter, or binning changes or the frames are far apart. One crosshair reads the frame nearest the pointer, or the
// one the arrow keys move to, in words under the charts; a click or Enter opens it in the Files tab of Darkroom. Below, a legend of the marks
// and the Sun in words, since shades alone say nothing exact. Times are those of the zone given.

// Margins of the plot area of every row, for the value labels on the left, in CSS pixels.
const PLOT = { left: 48, right: 12 } as const

// Height of a chart and the margins of its plot area above and below, in CSS pixels.
const CHART_HEIGHT = 88
const CHART_MARGIN = { top: 6, bottom: 6 } as const

// Width an hour label needs with the room around it, in CSS pixels: "21:00" and a gap.
const HOUR_LABEL_PX = CHART_CHARACTER_PX * 8

// Least distance between an hour label and either end of the plot area, in CSS pixels, so no label is cut at its edge.
const HOUR_EDGE_PX = CHART_CHARACTER_PX * 3

// What a chart draws.
interface ChartSpec {
	readonly quantity: NightQuantity
	// Name of the quantity, with what its values are when the unit alone does not say.
	readonly label: string
	// Factor from the measured value to the one shown (the background, a fraction of the full scale, shown in percent).
	readonly scale: number
	// Unit written after a value, its leading space included.
	readonly unit: string
	readonly digits: number
	// Colour of its line and its value labels.
	readonly color: string
	// Narrowest range of values it draws, from the median of the values shown, in the unit shown.
	readonly minimumSpan: (median: number) => number
}

// The charts, top to bottom: HFD at least 0.5 px tall, stars at least a tenth of their median (and 10), background at
// least 0.1% of the full scale, none below 0.
const CHARTS: readonly ChartSpec[] = [
	{ quantity: 'hfd', label: 'HFD', scale: 1, unit: ' px', digits: 2, color: 'var(--color-axis-1)', minimumSpan: () => 0.5 },
	{ quantity: 'stars', label: 'Stars', scale: 1, unit: '', digits: 0, color: 'var(--color-axis-2)', minimumSpan: (median) => Math.max(10, median / 10) },
	{ quantity: 'background', label: 'Background, % of full scale', scale: 100, unit: '%', digits: 2, color: 'var(--color-ink-200)', minimumSpan: () => 0.1 },
]

// Classes of the shade of a band of the sky, as the Sequencer's night timeline draws them.
const BAND_FILL = { day: 'bg-line-200', twilight: 'bg-base-300' } as const

// Props of the charts.
export interface NightChartsProps {
	// Report of the night, whose frames, groups, runs, and Sun are drawn.
	readonly report: NightReport
	// IANA zone the time axis is in.
	readonly timeZone: string
}

// Returns a frame in words: its time, target, filter and binning, and what Frame Metrics measured of it.
function frameText(frame: NightFrame, group: NightGroup, timeZone: string) {
	const measured = frame.measured ? `HFD ${frame.hfd === undefined ? MISSING : `${formatFixed(frame.hfd, 2)} px`} · ${frame.stars ?? 0} stars · background ${formatPercent(frame.background ?? 0, 2)}` : 'not measured'
	return `${formatClockTime(frame.time, timeZone, { seconds: true })} · ${group.target} · ${filterText(group)} · ${measured}${frame.path ? ' · click or Enter opens it in the Files tab of Darkroom' : ''}`
}

// Entry of the legend: a sample of a mark, drawn by its classes, and what it stands for.
function LegendMark({ className, children }: { readonly className: string; readonly children: ReactNode }) {
	return (
		<span className="flex items-center gap-1">
			<span className={cn('flex-none rounded-sm', className)} />
			{children}
		</span>
	)
}

// Props of a lane.
interface LaneProps {
	// Name of the lane, above its track.
	readonly name: string
	// Bands of daylight and twilight, with their left edge and width on the track, in CSS pixels.
	readonly bands: readonly { readonly key: string; readonly band: 'day' | 'twilight'; readonly left: number; readonly width: number }[]
	// Marks on the track.
	readonly children: ReactNode
}

// Lane of the timeline: its name above a track the width of the plot area, the night's sky under its marks.
function Lane({ name, bands, children }: LaneProps) {
	return (
		<div className="flex flex-col gap-0.5" style={{ paddingLeft: PLOT.left, paddingRight: PLOT.right }}>
			<span className="truncate text-ink-200" title={name}>
				{name}
			</span>
			<div className="relative h-3 overflow-hidden rounded-sm bg-base-200">
				{bands.map((band) => (
					<span key={band.key} className={cn('absolute inset-y-0', BAND_FILL[band.band])} style={{ left: band.left, width: band.width }} />
				))}
				{children}
			</div>
		</div>
	)
}

// Props of a chart.
interface MetricChartProps {
	readonly spec: ChartSpec
	readonly frames: readonly NightFrame[]
	// Width of the chart, in CSS pixels.
	readonly width: number
	// Abscissa of an instant (Unix ms), in CSS pixels.
	readonly x: (time: number) => number
	readonly bands: readonly { readonly key: string; readonly band: 'day' | 'twilight'; readonly start: number; readonly end: number }[]
	// Whole hours drawn as vertical lines, Unix ms.
	readonly hours: readonly number[]
	// Frame the crosshair reads; absent for none.
	readonly focused?: NightFrame
}

// Chart of one quantity over the night, or nothing when no frame has it.
function MetricChart({ spec, frames, width, x, bands, hours, focused }: MetricChartProps) {
	const shown = (frame: NightFrame) => {
		const value = frameValue(frame, spec.quantity)
		return value === undefined ? undefined : value * spec.scale
	}
	const values = frames.flatMap((frame) => {
		const value = shown(frame)
		return value === undefined ? [] : [value]
	})
	const stats = chartStats(values)
	if (!stats) return null
	const [min, max] = valueRange(values, spec.minimumSpan(stats.median), 0)
	const top = CHART_MARGIN.top
	const bottom = CHART_HEIGHT - CHART_MARGIN.bottom
	const y = (value: number) => top + (1 - (value - min) / (max - min)) * (bottom - top)
	const format = (value: number) => formatFixed(value, spec.digits)
	const right = width - PLOT.right
	const focusedValue = focused && shown(focused)

	return (
		<div className="flex flex-col gap-1">
			<ChartStats label={spec.label} stats={stats} format={format} unit={spec.unit} />
			<svg width={width} height={CHART_HEIGHT} fontSize={CHART_TEXT_PX} className="block">
				<title>{`${spec.label} of the measured frames of the night`}</title>
				{bands.map((band) => (
					<rect key={band.key} x={x(band.start)} y={top} width={Math.max(0, x(band.end) - x(band.start))} height={bottom - top} fill={band.band === 'day' ? 'var(--color-line-200)' : 'var(--color-base-300)'} />
				))}
				{hours.map((time) => (
					<line key={`h${time}`} x1={x(time)} x2={x(time)} y1={top} y2={bottom} stroke="var(--color-line-100)" />
				))}
				{ticks(min, max, 3)
					.filter((value) => value >= min && value <= max)
					.map((value) => (
						<g key={`y${value}`}>
							<line x1={PLOT.left} x2={right} y1={y(value)} y2={y(value)} stroke="var(--color-line-100)" />
							<text x={PLOT.left - 4} y={y(value)} dy="0.35em" textAnchor="end" fill={spec.color}>
								{formatTick(value)}
							</text>
						</g>
					))}
				<line x1={PLOT.left} x2={right} y1={y(stats.median)} y2={y(stats.median)} stroke="var(--color-ink-300)" strokeDasharray="3 3" />
				{nightSegments(frames, spec.quantity).map((segment) => (
					<polyline key={`s${segment[0][0]}`} points={segment.map(([time, value]) => `${x(time)},${y(value * spec.scale)}`).join(' ')} fill="none" stroke={spec.color} strokeWidth={1.5} />
				))}
				{frames.map((frame) => {
					const value = shown(frame)
					return value === undefined ? null : <circle key={frame.frameId} cx={x(frame.time)} cy={y(value)} r={2} fill={spec.color} />
				})}
				{focused && focusedValue !== undefined && <circle cx={x(focused.time)} cy={y(focusedValue)} r={4} fill="none" stroke="var(--color-ink-100)" strokeWidth={1.5} />}
			</svg>
		</div>
	)
}

// Timeline of a night, sized to its container's width.
export function NightCharts({ report, timeZone }: NightChartsProps) {
	const [frame, width] = useFrameWidth()
	const [focus, setFocus] = useState<number>()
	const { frames, groups, runs, sky } = report
	const span = timelineSpan(report)
	const plotWidth = Math.max(1, width - PLOT.left - PLOT.right)
	const x = (time: number) => PLOT.left + ((time - span.start) / (span.end - span.start)) * plotWidth
	const track = (time: number) => x(time) - PLOT.left
	const bands = skyBands(sky, span).flatMap((band) => (band.band === 'dark' ? [] : [{ key: `${band.band}${band.start}`, band: band.band, start: band.start, end: band.end }]))
	const trackBands = bands.map((band) => ({ key: band.key, band: band.band, left: track(band.start), width: Math.max(0, track(band.end) - track(band.start)) }))
	const hours = hourTicks(span.start, span.end, timeZoneOffsetAt(span.start, timeZone), Math.max(1, Math.floor(plotWidth / HOUR_LABEL_PX)))
	const labelled = hours.filter((time) => track(time) >= HOUR_EDGE_PX && plotWidth - track(time) >= HOUR_EDGE_PX)
	const lanes = targetLanes(groups, frames)
	const focused = focus === undefined ? undefined : frames[focus]
	const lastFrame = frames.at(-1)?.time
	const unmeasured = frames.some((each) => !each.measured)
	const failures = runs.some((run) => run.failures.length > 0)

	// Returns the index of the frame nearest the pointer of an event, or undefined outside the plot area.
	function frameAt(event: MouseEvent<HTMLDivElement>) {
		const left = event.clientX - event.currentTarget.getBoundingClientRect().left
		if (left < PLOT.left - 6 || left > width - PLOT.right + 6) return undefined
		return nearestFrame(frames, span.start + ((left - PLOT.left) / plotWidth) * (span.end - span.start))
	}

	// Opens the file of a frame in the Files tab of Darkroom, when it has one.
	function open(index: number | undefined) {
		const path = index === undefined ? undefined : frames[index].path
		if (path) openInFiles(path)
	}

	// Moves the crosshair with the arrow keys, Home, and End, opens its frame with Enter, and leaves with Escape.
	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (frames.length === 0) return
		const last = frames.length - 1
		const moves: Partial<Record<string, number>> = { ArrowLeft: focus === undefined ? last : Math.max(0, focus - 1), ArrowRight: focus === undefined ? 0 : Math.min(last, focus + 1), Home: 0, End: last }
		const next = moves[event.key]

		if (next !== undefined) {
			event.preventDefault()
			setFocus(next)
		} else if (event.key === 'Enter') {
			event.preventDefault()
			open(focus)
		} else if (event.key === 'Escape') {
			setFocus(undefined)
		}
	}

	return (
		<div className="flex flex-col gap-2">
			<div
				ref={frame}
				tabIndex={frames.length > 0 ? 0 : undefined}
				onMouseMove={(event) => setFocus(frameAt(event))}
				onMouseLeave={() => setFocus(undefined)}
				onClick={(event) => {
					const index = frameAt(event)
					// A tap shows the frame first, a second one opens it; a pointer that hovered it opens it at once.
					if (index !== undefined && index === focus) open(index)
					else setFocus(index)
				}}
				onKeyDown={onKeyDown}
				className="relative flex cursor-crosshair flex-col gap-2 rounded-sm text-xs leading-4 tabular-nums focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
			>
				{width > 0 && (
					<>
						<div className="relative h-4 text-ink-300">
							{labelled.map((time) => (
								<span key={time} className="absolute -translate-x-1/2" style={{ left: x(time) }}>
									{formatClockTime(time, timeZone)}
								</span>
							))}
						</div>
						{runs.length > 0 && (
							<Lane name="Sequencer runs" bands={trackBands}>
								{runs.map((run) => {
									const end = run.endedAt ?? Math.max(run.startedAt, lastFrame ?? run.startedAt)
									return (
										<span
											key={run.runId}
											className="absolute inset-y-0.5 rounded-sm bg-ink-300"
											style={{ left: track(run.startedAt), width: Math.max(2, track(end) - track(run.startedAt)) }}
											title={`${run.planName} · ${RUN_STATE_LABELS[run.state]} · ${run.endedAt === undefined ? `from ${formatClockTime(run.startedAt, timeZone)}` : formatSpan(run.startedAt, run.endedAt, timeZone)}`}
										/>
									)
								})}
								{runs.flatMap((run) => run.failures.map((failure, index) => <span key={`${run.runId}-${index}`} className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-danger" style={{ left: track(failure.at) }} title={`${formatClockTime(failure.at, timeZone)} · ${failure.reason}`} />))}
							</Lane>
						)}
						{lanes.map((lane) => (
							<Lane key={lane.key} name={lane.name} bands={trackBands}>
								{lane.frames.map((each) => (
									<span key={each.frameId} className={cn('absolute inset-y-0 w-0.5 -translate-x-1/2', each.measured ? 'bg-ink-200' : 'bg-line-300')} style={{ left: track(each.time) }} />
								))}
							</Lane>
						))}
						{CHARTS.map((spec) => (
							<MetricChart key={spec.quantity} spec={spec} frames={frames} width={width} x={x} bands={bands} hours={hours} {...(focused && { focused })} />
						))}
						{focused && <span className="pointer-events-none absolute inset-y-0 w-px bg-ink-100/50" style={{ left: x(focused.time) }} />}
					</>
				)}
			</div>
			<p className="m-0 min-h-4 text-xs leading-4 text-pretty text-ink-200 tabular-nums">{focused ? frameText(focused, groups[focused.group], timeZone) : 'Point at the night, or focus it and use the arrow keys, to read a frame; click or Enter opens it in the Files tab of Darkroom.'}</p>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs leading-4 text-ink-300">
				<LegendMark className="h-3 w-0.5 bg-ink-200">measured frame</LegendMark>
				{unmeasured && <LegendMark className="h-3 w-0.5 bg-line-300">frame not measured</LegendMark>}
				{runs.length > 0 && <LegendMark className="h-2 w-3 bg-ink-300">run</LegendMark>}
				{failures && <LegendMark className="h-3 w-0.5 bg-danger">failure</LegendMark>}
				<LegendMark className="h-0 w-3 rounded-none border-t border-dashed border-ink-300">median</LegendMark>
				{bands.some((band) => band.band === 'day') && <LegendMark className="h-3 w-3 bg-line-200">daylight</LegendMark>}
				{bands.some((band) => band.band === 'twilight') && <LegendMark className="h-3 w-3 bg-base-300">twilight</LegendMark>}
			</div>
			<p className="m-0 text-xs leading-4 text-pretty text-ink-300 tabular-nums">{sky ? skyText(sky, timeZone) : 'The Sun over the night is not known.'}</p>
		</div>
	)
}
