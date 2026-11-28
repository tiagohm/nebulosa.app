import type { PlanetApparition, PlanetaryEvent, PlanetVisibilityPhaseKind } from 'api'
import { RAD2DEG } from 'nebulosa/src/core/constants'
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import { formatDate, formatFixed } from '../../format'
import { moveIndex } from '../../ui/navigation'
import { KIND_LABELS } from '../planetaryevents/planetaryevents.format'
import { calendarTicks } from '../saturn/RingHistoryChart'
import { formatMagnitude } from './planets'

// Apparition chart of the Planet Observing Planner: the planet's apparent diameter, magnitude, illuminated fraction,
// elongation from the Sun and the site's best observing altitude over months, as small multiples on one time axis (one
// quantity per panel, never two scales on one), with the clock's cursor, the planet's events of Planetary Events and the
// first and last naked-eye visibilities of Mercury and Venus as markers, and a readout of the values under the pointer.
// The curves are the server's samples and the markers its searched instants, never read off the curves; the readout
// names the marker of the day it reads. Clicking, the arrow keys, or a focused marker's Enter or Space move the tool's
// clock only.

// Height of a panel's plot, in CSS pixels.
const PANEL_HEIGHT = 64

// Gap between two panels, in CSS pixels.
const PANEL_GAP = 14

// Height of the lane of the event markers above the panels, in CSS pixels.
const MARKER_LANE = 16

// Margins of the chart, in CSS pixels.
const MARGIN = { top: 4, right: 12, bottom: 24, left: 64 } as const

// Width assumed before the frame is measured, in CSS pixels.
const INITIAL_WIDTH = 640

// Size of the chart's text, in CSS pixels.
const TEXT_PX = 11

// Width of a character of the chart's text, in CSS pixels.
const CHARACTER_PX = 6.6

// Half-width of the touch and pointer target of a marker, in CSS pixels.
const MARKER_HIT = 8

// Average length of a month, milliseconds.
const MONTH_MS = (365.25 * 86_400_000) / 12

// Name of each visibility phase.
export const VISIBILITY_PHASE_LABELS: Readonly<Record<PlanetVisibilityPhaseKind, string>> = {
	eveningFirst: 'First evening visibility',
	eveningLast: 'Last evening visibility',
	morningFirst: 'First morning visibility',
	morningLast: 'Last morning visibility',
}

// One panel: its name, the values of each sample (null for none), how they read, and whether its axis is reversed.
interface Panel {
	readonly name: string
	readonly values: readonly (number | null)[]
	readonly format: (value: number) => string
	// Whether larger values are drawn lower (magnitudes: brighter is up).
	readonly reversed?: boolean
	// Whether a zero line is drawn.
	readonly zero?: boolean
	// Jump between two samples, in the panel's unit, across which the curve is broken: the signed elongation flips from
	// −180° to +180° at an opposition.
	readonly wrap?: number
}

export interface ApparitionChartProps {
	readonly apparition: PlanetApparition
	// The planet's events of Planetary Events inside the span.
	readonly events: readonly PlanetaryEvent[]
	// Instant of the clock.
	readonly time?: number
	// IANA zone the dates are named in.
	readonly timeZone: string
	// Whether the best altitude has a site behind it.
	readonly hasSite: boolean
	// Receives an instant chosen on the chart.
	readonly onTime: (time: number) => void
}

// A marker of the chart: an instant and its name.
interface Marker {
	readonly key: string
	readonly time: number
	readonly label: string
	// Whether it is a first or last naked-eye visibility, drawn as a ring, rather than an event of Planetary Events.
	readonly heliacal: boolean
}

// The plotted range of the finite values (widened by a margin, or around a constant), then their smallest and largest.
function extent(values: readonly (number | null)[]): readonly [number, number, number, number] {
	let low = Number.POSITIVE_INFINITY
	let high = Number.NEGATIVE_INFINITY
	for (const value of values) {
		if (value === null || !Number.isFinite(value)) continue
		low = Math.min(low, value)
		high = Math.max(high, value)
	}
	if (!Number.isFinite(low)) return [0, 1, 0, 1]
	if (high - low < 1e-9) return [low - 0.5, high + 0.5, low, high]
	const margin = (high - low) * 0.08
	return [low - margin, high + margin, low, high]
}

// Path of a series against the samples, broken at the missing values and across a jump larger than `wrap`.
function seriesPath(times: readonly number[], values: readonly (number | null)[], x: (time: number) => number, y: (value: number) => number, wrap: number = Number.POSITIVE_INFINITY) {
	let d = ''
	let open = false
	for (let i = 0; i < times.length; i++) {
		const value = values[i]
		if (value === null) {
			open = false
			continue
		}
		const previous = values[i - 1]
		if (open && previous !== null && previous !== undefined && Math.abs(value - previous) > wrap) open = false
		d += `${open ? 'L' : 'M'}${x(times[i]).toFixed(1)},${y(value).toFixed(1)}`
		open = true
	}
	return d
}

// Apparition chart.
export function ApparitionChart({ apparition, events, time, timeZone, hasSite, onTime }: ApparitionChartProps) {
	const frame = useRef<HTMLDivElement>(null)
	const [measured, setMeasured] = useState(0)
	const [hover, setHover] = useState<number>()

	// Follows the width of the frame.
	useEffect(() => {
		const element = frame.current
		if (!element) return undefined
		const observer = new ResizeObserver(([entry]) => setMeasured(entry.contentRect.width))
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	const { times, start, end } = apparition
	const panels: Panel[] = [
		{ name: 'Diameter', values: apparition.diameter.map((v) => v * (RAD2DEG * 3600)), format: (v) => `${formatFixed(v, v < 10 ? 2 : 1)}″` },
		{ name: 'Magnitude', values: apparition.magnitude, format: formatMagnitude, reversed: true },
		{ name: 'Illuminated', values: apparition.illuminatedFraction.map((v) => v * 100), format: (v) => `${formatFixed(v, v > 99 ? 2 : 0)}%` },
		{ name: 'Elongation', values: apparition.elongation.map((v) => v * RAD2DEG), format: (v) => `${formatFixed(Math.abs(v), 1)}° ${v >= 0 ? 'E' : 'W'}`, zero: true, wrap: 180 },
		...(hasSite ? [{ name: 'Best altitude', values: apparition.bestAltitude.map((v) => (v === null ? null : v * RAD2DEG)), format: (v: number) => `${formatFixed(v, 0)}°` }] : []),
	]
	const width = measured > 0 ? measured : INITIAL_WIDTH
	const plotWidth = width - MARGIN.left - MARGIN.right
	const height = MARGIN.top + MARKER_LANE + panels.length * (PANEL_HEIGHT + PANEL_GAP) - PANEL_GAP + MARGIN.bottom
	const span = Math.max(1, end - start)
	const x = (t: number) => MARGIN.left + ((t - start) / span) * plotWidth
	const panelTop = (i: number) => MARGIN.top + MARKER_LANE + i * (PANEL_HEIGHT + PANEL_GAP)
	const ticks = calendarTicks(start, end, (plotWidth * MONTH_MS) / span).filter((tick) => {
		const half = (tick.label.length * CHARACTER_PX) / 2
		return x(tick.time) - half >= 0 && x(tick.time) + half <= width
	})
	const indexAt = (t: number) => Math.max(0, Math.min(times.length - 1, Math.round((t - start) / apparition.step)))
	const cursorIndex = time === undefined ? 0 : indexAt(time)
	const readout = hover ?? (time !== undefined && time >= start && time < end ? cursorIndex : undefined)
	const bottom = panelTop(panels.length - 1) + PANEL_HEIGHT
	const marks: Marker[] = [...events.map((event) => ({ key: event.id, time: event.time, label: KIND_LABELS[event.kind], heliacal: false })), ...apparition.heliacal.map((phase) => ({ key: `${phase.kind}|${phase.time}`, time: phase.time, label: VISIBILITY_PHASE_LABELS[phase.kind], heliacal: true }))].toSorted(
		(a, b) => a.time - b.time,
	)
	// Names of the markers on the day the readout reads.
	const named = readout !== undefined ? marks.filter((mark) => Math.abs(mark.time - times[readout]) <= apparition.step / 2).map((mark) => mark.label) : []

	// The instant under a pointer.
	const instantAt = (event: MouseEvent<SVGSVGElement>) => {
		const box = event.currentTarget.getBoundingClientRect()
		return start + (((event.clientX - box.left) * (width / box.width) - MARGIN.left) / plotWidth) * span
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
			<p className="m-0 min-h-5 text-xs text-ink-200 tabular-nums">
				{readout !== undefined ? [formatDate(times[readout], timeZone), ...named, ...panels.map((panel) => (panel.values[readout] === null ? `${panel.name.toLowerCase()} —` : `${panel.name.toLowerCase()} ${panel.format(panel.values[readout])}`))].join(' · ') : 'Point at the chart to read the values of a day.'}
			</p>
			<div ref={frame} className="min-w-0">
				<svg
					viewBox={`0 0 ${width} ${height}`}
					width={width}
					height={height}
					tabIndex={0}
					onClick={(event) => onTime(Math.max(start, Math.min(end, instantAt(event))))}
					onMouseMove={(event) => setHover(indexAt(instantAt(event)))}
					onMouseLeave={() => setHover(undefined)}
					onKeyDown={onKeyDown}
					fontSize={TEXT_PX}
					className="block max-w-full cursor-pointer rounded border border-line-100 bg-base-000 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-accent"
				>
					<title>The planet's apparent diameter, magnitude, illuminated fraction, elongation and best observing altitude over the span. Click or use the arrow keys to move the clock.</title>
					{panels.map((panel, i) => {
						const [low, high, lowest, highest] = extent(panel.values)
						const top = panelTop(i)
						const y = (value: number) => (panel.reversed ? top + ((value - low) / (high - low)) * PANEL_HEIGHT : top + ((high - value) / (high - low)) * PANEL_HEIGHT)
						return (
							<g key={panel.name}>
								<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={top + PANEL_HEIGHT} y2={top + PANEL_HEIGHT} stroke="var(--color-line-100)" />
								{panel.zero && low < 0 && high > 0 && <line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(0)} y2={y(0)} stroke="var(--color-line-200)" />}
								<text x={MARGIN.left - 6} y={y(panel.reversed ? lowest : highest)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
									{panel.format(panel.reversed ? lowest : highest)}
								</text>
								<text x={MARGIN.left - 6} y={y(panel.reversed ? highest : lowest)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
									{panel.format(panel.reversed ? highest : lowest)}
								</text>
								<path d={seriesPath(times, panel.values, x, y, panel.wrap)} fill="none" stroke="var(--color-ink-100)" strokeWidth={2} strokeLinejoin="round" />
								<text x={MARGIN.left + 4} y={top + 10} fill="var(--color-ink-200)" stroke="var(--color-base-000)" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke">
									{panel.name}
								</text>
								{readout !== undefined && panel.values[readout] !== null && <circle cx={x(times[readout])} cy={y(panel.values[readout])} r={3} fill="var(--color-ink-100)" stroke="var(--color-base-000)" strokeWidth={2} />}
							</g>
						)
					})}
					{ticks.map((tick) => (
						<g key={tick.time}>
							<line x1={x(tick.time)} x2={x(tick.time)} y1={bottom} y2={bottom + 4} stroke="var(--color-line-200)" />
							<text x={x(tick.time)} y={height - 7} textAnchor="middle" fill="var(--color-ink-300)">
								{tick.label}
							</text>
						</g>
					))}
					{marks.map((mark) => {
						const at = x(mark.time)
						const lane = MARGIN.top + MARKER_LANE / 2
						return (
							<g
								key={mark.key}
								tabIndex={0}
								className="group cursor-pointer outline-hidden"
								onClick={(e) => {
									e.stopPropagation()
									onTime(mark.time)
								}}
								onKeyDown={(e) => {
									if (e.key !== 'Enter' && e.key !== ' ') return
									e.preventDefault()
									e.stopPropagation()
									onTime(mark.time)
								}}
								onFocus={() => setHover(indexAt(mark.time))}
								onBlur={() => setHover(undefined)}
								onMouseEnter={() => setHover(indexAt(mark.time))}
							>
								<rect x={at - MARKER_HIT} y={MARGIN.top} width={2 * MARKER_HIT} height={MARKER_LANE} fill="transparent" />
								{mark.heliacal ? (
									<circle cx={at} cy={lane} r={4} fill="none" strokeWidth={1.5} className="stroke-saturn-sun group-focus-visible:stroke-accent" />
								) : (
									<>
										<line x1={at} x2={at} y1={MARGIN.top + MARKER_LANE} y2={bottom} stroke="var(--color-ink-300)" strokeOpacity={0.5} strokeDasharray="2 3" />
										<path d={`M${at},${MARGIN.top + MARKER_LANE - 2}l-5,-9h10z`} className="fill-ink-200 group-focus-visible:fill-accent" />
									</>
								)}
								<title>{`${mark.label} · ${formatDate(mark.time, timeZone)}`}</title>
							</g>
						)
					})}
					{time !== undefined && time >= start && time <= end && <line x1={x(time)} x2={x(time)} y1={MARGIN.top + MARKER_LANE} y2={bottom} stroke="var(--color-accent)" strokeWidth={1.5} />}
					{hover !== undefined && <line x1={x(times[hover])} x2={x(times[hover])} y1={MARGIN.top + MARKER_LANE} y2={bottom} stroke="var(--color-ink-300)" strokeDasharray="3 3" />}
				</svg>
			</div>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-300">
				<span className="inline-flex items-center gap-1.5">
					<span className="inline-block size-0 border-x-[5px] border-t-8 border-x-transparent border-t-ink-200" />
					Planetary Events
				</span>
				{apparition.heliacal.length > 0 && (
					<span className="inline-flex items-center gap-1.5">
						<span className="inline-block size-2 rounded-full border-[1.5px] border-saturn-sun" />
						First or last naked-eye visibility
					</span>
				)}
				{hasSite && <span>Best altitude: at −6° Sun for Mercury and Venus, else the highest with the Sun at or below −6°</span>}
			</div>
		</div>
	)
}
