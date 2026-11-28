import type { PlanetTrack, PlannerMoon } from 'api'
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import { formatClockTime, formatDate } from '../../format'
import { equatorOffset, midnights, type PlanetOrientation, STEP_MS } from '../planetary/planetary'
import { MOON_COLORS, MOON_LABELS } from './planets'

// Time-down moon chart of the Planet Observing Planner, for Mars and Neptune while their moons' orbits are not seen
// face-on: each moon's offset along the planet's projected equator (in planet radii, across) against time (down), the
// classic chart of the almanacs, with the planet's band in the middle, the local midnights, and the clock's cursor. The
// offsets are the server's sampled tracks projected on the equator at the period's pole angle; with nearly face-on
// orbits the projection would mislead, so the planner does not draw the chart then. Clicking, or the arrow keys (ten
// minutes) and Page Up and Page Down (an hour) on the focused chart, move the tool's clock.

// Height of the chart per day of the period, in CSS pixels, between these bounds.
const DAY_PX = 140
const MIN_HEIGHT = 220
const MAX_HEIGHT = 900

// Margins of the plot, in CSS pixels.
const MARGIN = { top: 18, right: 12, bottom: 8, left: 64 } as const

// Width assumed before the frame is measured, in CSS pixels.
const INITIAL_WIDTH = 360

// Size of the chart's text, in CSS pixels.
const TEXT_PX = 11

// Step of Page Up and Page Down on the chart, milliseconds (one hour).
const PAGE_MS = 3_600_000

export interface MoonChartProps {
	readonly track: PlanetTrack
	readonly orientation: PlanetOrientation
	// Instant of the clock.
	readonly time?: number
	// IANA zone of the midnights and the times.
	readonly timeZone: string
	readonly onTime: (time: number) => void
}

// Time-down moon chart.
export function MoonChart({ track, orientation, time, timeZone, onTime }: MoonChartProps) {
	const frame = useRef<HTMLDivElement>(null)
	const [measured, setMeasured] = useState(0)

	// Follows the width of the frame.
	useEffect(() => {
		const element = frame.current
		if (!element) return undefined
		const observer = new ResizeObserver(([entry]) => setMeasured(entry.contentRect.width))
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	const { times } = track
	const start = times[0]
	const end = times.at(-1)!
	const span = Math.max(1, end - start)
	const width = measured > 0 ? measured : INITIAL_WIDTH
	const height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, (span / 86_400_000) * DAY_PX)))
	const moons = Object.keys(track.moons) as PlannerMoon[]
	const plotWidth = width - MARGIN.left - MARGIN.right
	const plotHeight = height - MARGIN.top - MARGIN.bottom
	// Offsets along the equator of every sample, the widest of which sets the scale.
	const offsets = moons.map((moon) => track.moons[moon]!.east.map((east, k) => equatorOffset(east, track.moons[moon]!.north[k], track.poleAngle)))
	let reach = 1.5
	for (const series of offsets) for (const value of series) reach = Math.max(reach, Math.abs(value) * 1.05)
	// East is to the left for north up and east left, to the right otherwise.
	const sign = orientation === 'north' ? -1 : 1
	const x = (offset: number) => MARGIN.left + plotWidth / 2 + (sign * offset * plotWidth) / (2 * reach)
	const y = (t: number) => MARGIN.top + ((t - start) / span) * plotHeight

	// Moves the clock to the instant clicked.
	function onClick(event: MouseEvent<SVGSVGElement>) {
		const box = event.currentTarget.getBoundingClientRect()
		const t = start + (((event.clientY - box.top) * (height / box.height) - MARGIN.top) / plotHeight) * span
		onTime(Math.max(start, Math.min(end, t)))
	}

	// Moves the clock down (later) or up (earlier) the chart with the keyboard, inside the tracks.
	function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
		const step = event.key === 'ArrowDown' ? STEP_MS : event.key === 'ArrowUp' ? -STEP_MS : event.key === 'PageDown' ? PAGE_MS : event.key === 'PageUp' ? -PAGE_MS : 0
		if (step === 0) return
		event.preventDefault()
		onTime(Math.max(start, Math.min(end, (time ?? start) + step)))
	}

	return (
		<div ref={frame} className="min-w-0">
			<svg
				viewBox={`0 0 ${width} ${height}`}
				width={width}
				height={height}
				tabIndex={0}
				onClick={onClick}
				onKeyDown={onKeyDown}
				fontSize={TEXT_PX}
				className="block max-w-full cursor-pointer rounded border border-line-100 bg-base-000 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-accent"
			>
				<title>Offsets of the moons along the planet's equator (across) against time (down). Click, or use the arrow keys and Page Up and Page Down, to move the clock.</title>
				<rect x={Math.min(x(-1), x(1))} y={MARGIN.top} width={Math.abs(x(1) - x(-1))} height={plotHeight} fill="var(--color-ink-300)" fillOpacity={0.15} />
				<text x={MARGIN.left + 4} y={12} fill="var(--color-ink-300)">
					{orientation === 'north' ? 'E' : 'W'}
				</text>
				<text x={width - MARGIN.right - 4} y={12} textAnchor="end" fill="var(--color-ink-300)">
					{orientation === 'north' ? 'W' : 'E'}
				</text>
				{midnights(start, end, timeZone).map((midnight) => (
					<g key={midnight}>
						<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(midnight)} y2={y(midnight)} stroke="var(--color-line-100)" />
						<text x={MARGIN.left - 6} y={y(midnight)} dy="0.35em" textAnchor="end" fill="var(--color-ink-300)">
							{formatDate(midnight, timeZone).slice(5)}
						</text>
					</g>
				))}
				{moons.map((moon, m) => {
					let d = ''
					for (let k = 0; k < times.length; k++) d += `${k === 0 ? 'M' : 'L'}${x(offsets[m][k]).toFixed(1)},${y(times[k]).toFixed(1)}`
					return (
						<path key={moon} d={d} fill="none" stroke={MOON_COLORS[moon]} strokeWidth={1.75}>
							<title>{MOON_LABELS[moon]}</title>
						</path>
					)
				})}
				{time !== undefined && time >= start && time <= end && (
					<g>
						<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(time)} y2={y(time)} stroke="var(--color-accent)" strokeWidth={1.5} />
						<text x={MARGIN.left - 6} y={y(time)} dy="0.35em" textAnchor="end" fill="var(--color-ink-100)">
							{formatClockTime(time, timeZone)}
						</text>
					</g>
				)}
			</svg>
			<div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-300">
				{moons.map((moon) => (
					<span key={moon} className="inline-flex items-center gap-1.5">
						<span className="inline-block h-0.5 w-3.5 rounded-full" style={{ background: MOON_COLORS[moon] }} />
						{MOON_LABELS[moon]}
					</span>
				))}
			</div>
		</div>
	)
}
