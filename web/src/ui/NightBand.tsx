import type { TimeSpan } from 'api'
import { cn } from 'cn'
import { type CSSProperties, Fragment, type ReactNode } from 'react'
import { formatClockTime, formatSpan } from '../format'
import { type NightLight, nightBands } from '../location/nightbands'
import { useFrameWidth } from './chart'
import { hourStep, hourTicks, insideNight, nightPlacement, nightPosition } from './nightband.geometry'

// A night drawn as one band, shared by every screen that places something on a night, so the same instant stands at the
// same place on all of them: the hours of the site's zone across the top, the light of the night as the track of every
// lane (daylight, twilight, and astronomical darkness, each a flat tone, never a gradient), one lane per thing placed on
// the night with its spans, and lines for instants such as now. Below it, a legend of its marks and the sunset, the
// darkness, and the sunrise in words, since the shades alone say nothing exact. The caller says what each lane and span
// stands for: the band only draws them. Where the caller chooses lanes, pressing a lane chooses it. Too narrow for names
// beside the lanes, such as in a docked panel, each name stands above its lane.

// Narrowest width of the whole band at which the names stand beside the lanes, CSS pixels; narrower, above them.
const SIDE_NAMES_PX = 320

// Width of the names beside the lanes with the gap after them, CSS pixels: 6 rem and 0.5 rem at 14 px to the rem.
const NAMES_PX = 91

// How a span of a lane is drawn: an outline for a stretch something is possible in, such as a window, and a fill for a
// stretch it happens in, solid, in Ember for the one going on now, faded for one over, or faint for one left out, and a
// hatch in the warning color for a stretch a limit rules out.
export type NightBandLook = 'outline' | 'solid' | 'active' | 'faded' | 'faint' | 'ruledOut'

// Classes of the hatch of a stretch a limit rules out: 1.5 px stripes in the warning color, 5 px apart, at 45°.
const RULED_OUT_HATCH = 'bg-[repeating-linear-gradient(135deg,var(--color-warning)_0_1.5px,transparent_1.5px_5px)] opacity-70'

// A span of a lane.
export interface NightBandSpan extends TimeSpan {
	// How it is drawn.
	readonly look: NightBandLook
	// Whether it is shown dimmed, such as the last value of a span being computed again.
	readonly dimmed?: boolean
}

// Words written inside a track in place of what it cannot draw, such as that the lane has no window.
export interface NightBandNote {
	readonly text: string
	// Tone of the words: muted for something pending, warning for something the operator should know.
	readonly tone: 'muted' | 'warning'
}

// A lane of the band: one thing placed on the night.
export interface NightBandLane {
	readonly id: string
	// Name shown beside or above its track.
	readonly name: string
	// Tone of the name: plain (the default), in Ember for the lane going on now, or muted for one over or left out.
	readonly tone?: 'default' | 'active' | 'muted'
	// Spans drawn on its track, in order, a later one over an earlier one.
	readonly spans: readonly NightBandSpan[]
	// Words inside its track; absent for none.
	readonly note?: NightBandNote
	// Tooltip of its track: what its spans say, in words.
	readonly title: string
}

// An instant marked across every lane.
export interface NightBandLine {
	// The instant, Unix milliseconds; it is drawn only while strictly inside the night shown.
	readonly time: number
	// How it is drawn: solid for now, dashed for an instant planned.
	readonly look: 'solid' | 'dashed'
	// What it is, in the legend, such as "now" or "start"; its time of day follows it there.
	readonly label: string
}

// An entry of the legend for a look of the spans, in the caller's words.
export interface NightBandLegendEntry {
	readonly look: NightBandLook
	readonly label: string
}

export interface NightBandProps {
	// The night drawn: the part of it shown, with the Sun's crossings the light is split from.
	readonly night: NightLight
	// Lanes, top to bottom.
	readonly lanes: readonly NightBandLane[]
	// IANA zone the hours are shown in.
	readonly zone: string
	// Instants marked across the lanes; absent for none.
	readonly lines?: readonly NightBandLine[]
	// Looks of the spans named in the legend, in order; the light of the night and the lines are named by the band.
	readonly legend?: readonly NightBandLegendEntry[]
	// Chooses a lane pressed, such as to edit what it stands for; absent where lanes are not chosen.
	readonly onSelect?: (id: string) => void
	// Lane chosen, outlined in Ember; absent for none.
	readonly chosen?: string
}

// Classes of a dashed line, across a lane and in the legend: 1 px wide, dashed 2 px on and 2 px off, drawn as a repeating
// pattern since a dashed border as short as the legend's sample reads as a solid line.
const DASHED_LINE = 'w-px bg-[repeating-linear-gradient(to_bottom,var(--color-ink-200)_0_2px,transparent_2px_4px)]'

// Classes of a solid line, across a lane and in the legend.
const SOLID_LINE = 'w-px bg-ink-100'

// Classes of a span on its track, by its look: an outline is inset more than a fill, so a fill inside it stays in sight.
const SPAN_LOOKS: Readonly<Record<NightBandLook, string>> = {
	outline: 'inset-y-1 border border-ink-200 bg-ink-300/20',
	solid: 'inset-y-0.5 bg-ink-300',
	active: 'inset-y-0.5 bg-accent',
	faded: 'inset-y-0.5 bg-ink-300/50',
	faint: 'inset-y-0.5 bg-ink-300/30',
	ruledOut: `inset-y-1 ${RULED_OUT_HATCH}`,
}

// Classes of the sample of a look in the legend.
const LEGEND_LOOKS: Readonly<Record<NightBandLook, string>> = {
	outline: 'h-2 w-3 border border-ink-200 bg-ink-300/20',
	solid: 'h-3 w-3 bg-ink-300',
	active: 'h-3 w-3 bg-accent',
	faded: 'h-3 w-3 bg-ink-300/50',
	faint: 'h-3 w-3 bg-ink-300/30',
	ruledOut: `h-3 w-3 ${RULED_OUT_HATCH}`,
}

// Classes of the name of a lane, by its tone.
const NAME_TONES: Readonly<Record<NonNullable<NightBandLane['tone']>, string>> = {
	default: 'text-ink-100',
	active: 'text-accent',
	muted: 'text-ink-300',
}

// Entry of the legend: a sample of a mark of the band, drawn by its classes, and what it stands for.
function LegendMark({ className, children }: { readonly className: string; readonly children: ReactNode }) {
	return (
		<span className="flex items-center gap-1">
			<span className={cn('flex-none rounded-sm', className)} />
			{children}
		</span>
	)
}

// Track of a lane in its cell of the grid: a button that chooses the lane where lanes are chosen, so the keyboard reaches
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

// Band of a night.
export function NightBand({ night, lanes, zone, lines = [], legend = [], onSelect, chosen }: NightBandProps) {
	const [frame, whole] = useFrameWidth()
	const side = whole === 0 || whole >= SIDE_NAMES_PX
	const { display } = night
	// Width of the tracks, which the hour labels are spaced for.
	const step = hourStep(display, side ? Math.max(0, whole - NAMES_PX) : whole)
	// Daylight and twilight are drawn over the track, which is the darkness.
	const bands = nightBands(night).filter((band) => band.band !== 'dark')
	const shown = lines.filter((line) => insideNight(display, line.time))
	const dark = night.darkness.length > 0 ? `dark ${night.darkness.map((each) => formatSpan(each.start, each.end, zone)).join(', ')}` : 'never fully dark'
	const sky = [night.sunset !== undefined && `Sunset ${formatClockTime(night.sunset, zone)}`, dark, night.sunrise !== undefined && `sunrise ${formatClockTime(night.sunrise, zone)}`].filter(Boolean).join(' · ')

	return (
		<div ref={frame} className="flex flex-col gap-1.5 text-xs leading-4 tabular-nums">
			<div className={cn('grid gap-x-2', side ? 'grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-y-1' : 'grid-cols-1')}>
				{side && <span />}
				<div className="relative h-4 font-mono text-ink-300">
					{hourTicks(display, zone, step).map((tick) => (
						<span key={tick.time} className="absolute -translate-x-1/2" style={{ left: `${nightPosition(display, tick.time)}%` }}>
							{tick.label}
						</span>
					))}
				</div>
				{lanes.map((lane, index) => {
					// Cells of the name and the track: side by side in the row after the hours, or the name in a row above its track.
					const nameCell = side ? { gridRow: index + 2, gridColumn: 1 } : { gridRow: index * 2 + 2, gridColumn: 1 }
					const trackCell = side ? { gridRow: index + 2, gridColumn: 2 } : { gridRow: index * 2 + 3, gridColumn: 1 }
					return (
						<Fragment key={lane.id}>
							<span style={nameCell} title={lane.name} className={cn('truncate', !side && index > 0 && 'pt-1', NAME_TONES[lane.tone ?? 'default'])}>
								{lane.name}
							</span>
							<Track cell={trackCell} className={cn('relative overflow-hidden rounded-sm bg-base-200', side ? 'h-4' : 'h-6', lane.id === chosen && 'outline-2 outline-offset-1 outline-accent')} onSelect={onSelect && (() => onSelect(lane.id))} title={lane.title}>
								{bands.map((band) => {
									const left = nightPosition(display, band.start)
									return <span key={`${band.band}-${band.start}`} className={cn('absolute inset-y-0', band.band === 'day' ? 'bg-line-200' : 'bg-base-300')} style={{ left: `${left}%`, width: `${nightPosition(display, band.end) - left}%` }} />
								})}
								{lane.spans.map((span) => {
									const { left, width } = nightPlacement(display, span)
									return <span key={`${span.look}-${span.start}`} className={cn('absolute rounded-sm', SPAN_LOOKS[span.look], span.dimmed && 'opacity-40')} style={{ left: `${left}%`, width: `${width}%` }} />
								})}
								{lane.note && <span className={cn('absolute inset-y-0 left-1.5 flex items-center', lane.note.tone === 'warning' ? 'text-warning' : 'text-ink-300')}>{lane.note.text}</span>}
								{shown.map((line) => (
									<span key={line.label} className={cn('absolute inset-y-0', line.look === 'dashed' ? DASHED_LINE : SOLID_LINE)} style={{ left: `${nightPosition(display, line.time)}%` }} />
								))}
							</Track>
						</Fragment>
					)
				})}
			</div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ink-300">
				{legend.map((entry) => (
					<LegendMark key={entry.look} className={LEGEND_LOOKS[entry.look]}>
						{entry.label}
					</LegendMark>
				))}
				<LegendMark className="h-3 w-3 bg-line-200">daylight</LegendMark>
				<LegendMark className="h-3 w-3 bg-base-300">twilight</LegendMark>
				{shown.map((line) => (
					<LegendMark key={line.label} className={cn('h-3', line.look === 'dashed' ? cn('rounded-none', DASHED_LINE) : SOLID_LINE)}>
						{line.label} {formatClockTime(line.time, zone)}
					</LegendMark>
				))}
			</div>
			<p className="m-0 text-pretty text-ink-300">{sky}</p>
		</div>
	)
}
