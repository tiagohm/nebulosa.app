import type { SequencerInterval, SequencerNightWindows } from 'api'
import { cn } from 'cn'
import { type CSSProperties, Fragment, type ReactNode } from 'react'
import { formatClockTime, formatSpan } from '../format'
import { useFrameWidth } from '../ui/chart'

// The night of a plan drawn as one timeline, from an hour before sunset to an hour after sunrise: the hours of the site's
// zone across the top, the light of the night as the track of every lane (daylight, twilight, and astronomical darkness),
// one lane per target with its window as a band and, solid within it, the stretch a run would image it, targets taken in
// plan order (or that the targets before it fill its window), and lines for the instant a run starts its night and for
// now. Below it, a legend of its marks and the sunset, the darkness, and the sunrise in words, since the shades alone say
// nothing exact. A lane shows how a run sees its target: planned, the one taken now (in Ember, as what is running), done,
// or disabled; while its window is computed again, the last one shows dimmed. Where the caller chooses targets, pressing a
// lane chooses its target. Too narrow for names beside the lanes, such
// as in a docked panel, each name stands above its lane.

// Width an hour label needs with the room around it, in CSS pixels: the hours are labelled every step that leaves it.
const HOUR_LABEL_PX = 30

// Milliseconds of an hour.
const HOUR_MS = 3_600_000

// Least share of the timeline between an hour label and either end, so no label is cut at its edge.
const EDGE_SHARE = 0.04

// Narrowest width of the whole timeline at which the names stand beside the lanes, CSS pixels; narrower, above them.
const SIDE_NAMES_PX = 320

// Width of the names beside the lanes with the gap after them, CSS pixels: 6 rem and 0.5 rem at 14 px to the rem.
const NAMES_PX = 91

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
	// Chooses the target of a lane pressed, such as to edit it; absent where lanes are not chosen.
	readonly onSelect?: (id: string) => void
	// Lane of the target chosen, outlined in Ember; absent for none.
	readonly chosen?: string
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

// Classes of the line of the instant a run starts its night, in the timeline and in its legend: 1 px wide, dashed 2 px on
// and 2 px off, drawn as a gradient since a dashed border as short as the legend's sample reads as a solid line.
const START_LINE = 'w-px bg-[repeating-linear-gradient(to_bottom,var(--color-ink-200)_0_2px,transparent_2px_4px)]'

// Classes of the window of a lane, by how a run sees its target.
const LANE_FILL: Readonly<Record<NonNullable<TimelineLane['state']>, string>> = {
	planned: 'bg-ink-300',
	current: 'bg-accent',
	done: 'bg-ink-300/50',
	off: 'bg-ink-300/30',
}

// Entry of the legend: a sample of a mark of the timeline, drawn by its classes, and what it stands for.
function LegendMark({ className, children }: { readonly className: string; readonly children: ReactNode }) {
	return (
		<span className="flex items-center gap-1">
			<span className={cn('flex-none rounded-sm', className)} />
			{children}
		</span>
	)
}

// Track of a lane in its cell of the grid: a button that chooses its target where lanes are chosen, so the keyboard reaches
// it too, else a plain box.
function Track({ cell, className, title, onSelect, children }: { readonly cell: CSSProperties; readonly className: string; readonly title: string; readonly onSelect?: () => void; readonly children: ReactNode }) {
	if (!onSelect) {
		return (
			<div style={cell} className={className} title={title}>
				{children}
			</div>
		)
	}

	return (
		<button type="button" style={cell} className={cn(className, 'block w-full cursor-pointer border-0 p-0 text-left text-inherit focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent')} title={title} onClick={onSelect}>
			{children}
		</button>
	)
}

// Night timeline.
export function NightTimeline({ windows, lanes, zone, now, startAt, onSelect, chosen }: NightTimelineProps) {
	const [frame, whole] = useFrameWidth()
	const side = whole === 0 || whole >= SIDE_NAMES_PX
	// Width of the tracks, which the hour labels are spaced for.
	const width = side ? Math.max(0, whole - NAMES_PX) : whole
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
		<div ref={frame} className="flex flex-col gap-1.5 text-xs leading-4 tabular-nums">
			<div className={cn('grid gap-x-2', side ? 'grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-y-1' : 'grid-cols-1')}>
				{side && <span />}
				<div className="relative h-4 text-ink-300">
					{hourTicks(start, end, zone, step).map((tick) => (
						<span key={tick.time} className="absolute -translate-x-1/2" style={{ left: `${at(tick.time)}%` }}>
							{tick.label}
						</span>
					))}
				</div>
				{lanes.map((lane, index) => {
					const state = lane.state ?? 'planned'
					// Cells of the name and the track: side by side in the row after the hours, or the name in a row above its track.
					const nameCell = side ? { gridRow: index + 2, gridColumn: 1 } : { gridRow: index * 2 + 2, gridColumn: 1 }
					const trackCell = side ? { gridRow: index + 2, gridColumn: 2 } : { gridRow: index * 2 + 3, gridColumn: 1 }
					return (
						<Fragment key={lane.id}>
							<span style={nameCell} title={lane.name} className={cn('truncate', !side && index > 0 && 'pt-1', state === 'current' ? 'text-accent' : state === 'planned' ? 'text-ink-100' : 'text-ink-300')}>
								{lane.name}
							</span>
							<Track
								cell={trackCell}
								className={cn('relative overflow-hidden rounded-sm bg-base-200', side ? 'h-4' : 'h-6', lane.id === chosen && 'outline-2 outline-offset-1 outline-accent')}
								onSelect={onSelect && (() => onSelect(lane.id))}
								title={!lane.window ? `${lane.name}: no window tonight` : `${lane.name}: window ${formatSpan(lane.window.start, lane.window.end, zone)}${lane.scheduled ? `, imaged about ${formatSpan(lane.scheduled.start, lane.scheduled.end, zone)}` : lane.unreached ? ', not reached' : ''}`}
							>
								{bands.map((band) => (
									<span key={`${band.light}-${band.start}`} className={cn('absolute inset-y-0', band.light === 'day' ? 'bg-line-200' : 'bg-base-300')} style={{ left: `${at(band.start)}%`, width: `${at(band.end) - at(band.start)}%` }} />
								))}
								{lane.window ? (
									<>
										<span className={cn('absolute inset-y-1 rounded-sm border border-ink-200 bg-ink-300/20', lane.pending && 'opacity-40')} style={{ left: `${at(lane.window.start)}%`, width: `${Math.max(0.5, at(lane.window.end) - at(lane.window.start))}%` }} />
										{lane.scheduled && <span className={cn('absolute inset-y-0.5 rounded-sm', LANE_FILL[state], lane.pending && 'opacity-40')} style={{ left: `${at(lane.scheduled.start)}%`, width: `${Math.max(0.5, at(lane.scheduled.end) - at(lane.scheduled.start))}%` }} />}
										{lane.unreached && <span className="absolute inset-y-0 left-1.5 flex items-center text-warning">Not reached</span>}
									</>
								) : lane.pending ? (
									<span className="absolute inset-y-0 left-1.5 flex items-center text-ink-300">Computing…</span>
								) : (
									<span className="absolute inset-y-0 left-1.5 flex items-center text-warning">No window</span>
								)}
								{inside(startAt) && <span className={cn('absolute inset-y-0', START_LINE)} style={{ left: `${at(startAt)}%` }} />}
								{inside(now) && <span className="absolute inset-y-0 w-px bg-ink-100" style={{ left: `${at(now)}%` }} />}
							</Track>
						</Fragment>
					)
				})}
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ink-300">
				<LegendMark className="h-2 w-3 border border-ink-200 bg-ink-300/20">window</LegendMark>
				<LegendMark className="h-3 w-3 bg-ink-300">imaged</LegendMark>
				{lanes.some((lane) => lane.state === 'current') && <LegendMark className="h-3 w-3 bg-accent">imaging now</LegendMark>}
				<LegendMark className="h-3 w-3 bg-line-200">daylight</LegendMark>
				<LegendMark className="h-3 w-3 bg-base-300">twilight</LegendMark>
				{inside(startAt) && <LegendMark className={cn('h-3 rounded-none', START_LINE)}>start {formatClockTime(startAt, zone)}</LegendMark>}
				{inside(now) && <LegendMark className="h-3 w-px bg-ink-100">now {formatClockTime(now, zone)}</LegendMark>}
			</div>
			<p className="m-0 text-pretty text-ink-300">{sky}</p>
		</div>
	)
}
