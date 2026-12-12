import type { SequencerInterval, SequencerNightWindows } from 'api'
import { cn } from 'cn'
import { Fragment } from 'react'
import { formatClockTime, formatSpan } from '../format'
import { useFrameWidth } from '../ui/chart'

// The night of a plan drawn as one timeline, from an hour before sunset to an hour after sunrise: the hours of the site's
// zone across the top, the light of the night as the track of every lane (daylight, twilight, and astronomical darkness),
// one lane per target with its window as a band and, solid within it, the stretch a run would image it, targets taken in
// plan order (or that the targets before it fill its window), and lines for the instant a run starts its night and for now. Below it, the
// sunset, the darkness, and the sunrise in words, since the shades alone say nothing exact. A lane shows how a run sees its
// target: planned, the one taken now (in Ember, as what is running), done, or disabled.

// Width an hour label needs with the room around it, in CSS pixels: the hours are labelled every step that leaves it.
const HOUR_LABEL_PX = 30

// Milliseconds of an hour.
const HOUR_MS = 3_600_000

// Least share of the timeline between an hour label and either end, so no label is cut at its edge.
const EDGE_SHARE = 0.04

// A target of the timeline.
export interface TimelineLane {
	readonly id: string
	readonly name: string
	// Window of the target tonight, Unix milliseconds; absent when it has none.
	readonly window?: SequencerInterval
	// Stretch of the window a run would image it, the targets taken in plan order; absent when it is not imaged tonight.
	readonly scheduled?: SequencerInterval
	// Whether the targets before it fill its window, so a run never reaches it.
	readonly unreached?: boolean
	// How a run sees it: planned (the default), taken now, left already, or disabled.
	readonly state?: 'planned' | 'current' | 'done' | 'off'
	// Whether its window is being computed, such as after an edit of its position or limits, which shows no window yet.
	readonly pending?: boolean
}

interface NightTimelineProps {
	readonly windows: SequencerNightWindows
	readonly lanes: readonly TimelineLane[]
	// IANA zone the hours are shown in.
	readonly zone: string
	// Now, Unix milliseconds.
	readonly now: number
	// Instant a run starts its night, after its wait, Unix milliseconds; absent when it waits for nothing.
	readonly startAt?: number
}

// Light of a stretch of the night.
type Light = 'day' | 'twilight'

// Returns the stretches of daylight and twilight within the display span of a night; the rest is darkness.
function lightBands(windows: SequencerNightWindows): { readonly light: Light; readonly start: number; readonly end: number }[] {
	const { display, sunset, sunrise, darkness } = windows
	const dusk = sunset ?? display.start
	const dawn = sunrise ?? display.end
	const bands: { light: Light; start: number; end: number }[] = [
		{ light: 'day', start: display.start, end: dusk },
		{ light: 'day', start: dawn, end: display.end },
	]

	if (darkness.length === 0) bands.push({ light: 'twilight', start: dusk, end: dawn })
	else {
		bands.push({ light: 'twilight', start: dusk, end: darkness[0].start })
		for (let i = 1; i < darkness.length; i++) bands.push({ light: 'twilight', start: darkness[i - 1].end, end: darkness[i].start })
		bands.push({ light: 'twilight', start: darkness.at(-1)!.end, end: dawn })
	}

	return bands.filter((band) => band.end > band.start)
}

// Returns the whole hours of the zone between start and end (Unix milliseconds) whose hour is a multiple of step, with
// their two-digit hour, leaving out those too near either end to show whole.
function hourTicks(start: number, end: number, zone: string, step: number): { readonly time: number; readonly label: string }[] {
	const minute = Number(formatClockTime(start, zone).slice(3, 5))
	const first = start - (start % 60_000) + ((60 - minute) % 60) * 60_000
	const margin = (end - start) * EDGE_SHARE
	const ticks: { time: number; label: string }[] = []

	for (let time = first; time <= end; time += HOUR_MS) {
		const label = formatClockTime(time, zone).slice(0, 2)
		if (Number(label) % step === 0 && time - start >= margin && end - time >= margin) ticks.push({ time, label })
	}

	return ticks
}

// Classes of the window of a lane, by how a run sees its target.
const LANE_FILL: Readonly<Record<NonNullable<TimelineLane['state']>, string>> = {
	planned: 'bg-ink-200',
	current: 'bg-accent',
	done: 'bg-ink-300/60',
	off: 'bg-ink-300/30',
}

// Night timeline.
export function NightTimeline({ windows, lanes, zone, now, startAt }: NightTimelineProps) {
	const [frame, width] = useFrameWidth()
	const { start, end } = windows.display
	const span = end - start
	const at = (time: number) => Math.min(100, Math.max(0, ((time - start) / span) * 100))
	const hours = span / HOUR_MS
	const step = width > 0 ? Math.max(1, Math.ceil((hours * HOUR_LABEL_PX) / width)) : 2
	const bands = lightBands(windows)
	const inside = (time: number | undefined): time is number => time !== undefined && time > start && time < end
	const dark = windows.darkness.length > 0 ? `dark ${windows.darkness.map((each) => formatSpan(each.start, each.end, zone)).join(', ')}` : 'never fully dark'
	const sky = [windows.sunset !== undefined && `Sunset ${formatClockTime(windows.sunset, zone)}`, dark, windows.sunrise !== undefined && `sunrise ${formatClockTime(windows.sunrise, zone)}`].filter(Boolean).join(' · ')

	return (
		<div className="flex flex-col gap-1.5 text-xs leading-4 tabular-nums">
			<div className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-x-2 gap-y-1">
				<span />
				<div ref={frame} className="relative h-4 text-ink-300">
					{hourTicks(start, end, zone, step).map((tick) => (
						<span key={tick.time} className="absolute -translate-x-1/2" style={{ left: `${at(tick.time)}%` }}>
							{tick.label}
						</span>
					))}
				</div>
				{lanes.map((lane, index) => {
					const state = lane.state ?? 'planned'
					// Row of the lane in the grid, after the row of the hours; explicit, so the lines over the lanes take no cell of theirs.
					const gridRow = index + 2
					return (
						<Fragment key={lane.id}>
							<span style={{ gridRow, gridColumn: 1 }} className={cn('truncate', state === 'current' ? 'text-accent' : state === 'planned' ? 'text-ink-100' : 'text-ink-300')}>
								{lane.name}
							</span>
							<div
								style={{ gridRow, gridColumn: 2 }}
								className="relative h-4 overflow-hidden rounded-sm bg-base-200"
								title={!lane.window ? `${lane.name}: no window tonight` : `${lane.name}: window ${formatSpan(lane.window.start, lane.window.end, zone)}${lane.scheduled ? `, imaged about ${formatSpan(lane.scheduled.start, lane.scheduled.end, zone)}` : lane.unreached ? ', not reached' : ''}`}
							>
								{bands.map((band) => (
									<span key={`${band.light}-${band.start}`} className={cn('absolute inset-y-0', band.light === 'day' ? 'bg-line-200' : 'bg-base-300')} style={{ left: `${at(band.start)}%`, width: `${at(band.end) - at(band.start)}%` }} />
								))}
								{lane.window ? (
									<>
										<span className="absolute inset-y-1 rounded-sm bg-ink-300/45" style={{ left: `${at(lane.window.start)}%`, width: `${Math.max(0.5, at(lane.window.end) - at(lane.window.start))}%` }} />
										{lane.scheduled && <span className={cn('absolute inset-y-0.5 rounded-sm', LANE_FILL[state])} style={{ left: `${at(lane.scheduled.start)}%`, width: `${Math.max(0.5, at(lane.scheduled.end) - at(lane.scheduled.start))}%` }} />}
										{lane.unreached && <span className="absolute inset-y-0 left-1.5 flex items-center text-warning">Not reached</span>}
									</>
								) : lane.pending ? (
									<span className="absolute inset-y-0 left-1.5 flex items-center text-ink-300">Computing…</span>
								) : (
									<span className="absolute inset-y-0 left-1.5 flex items-center text-warning">No window</span>
								)}
							</div>
						</Fragment>
					)
				})}
				<div className="pointer-events-none relative z-1" style={{ gridColumn: 2, gridRow: `2 / span ${Math.max(1, lanes.length)}` }}>
					{inside(startAt) && <span className="absolute inset-y-0 border-l border-dashed border-ink-200" style={{ left: `${at(startAt)}%` }} />}
					{inside(now) && <span className="absolute -inset-y-1 w-px bg-ink-100" style={{ left: `${at(now)}%` }} />}
				</div>
			</div>
			<p className="m-0 text-pretty text-ink-300">
				{sky}
				{inside(now) && ` · now ${formatClockTime(now, zone)}`}
				{inside(startAt) && ` · start ${formatClockTime(startAt, zone)}`}
			</p>
		</div>
	)
}
