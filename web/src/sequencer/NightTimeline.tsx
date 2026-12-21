import type { SequencerInterval, SequencerMoonStretch, SequencerNightWindows, SequencerTargetNight } from 'api'
import { RAD2DEG } from 'nebulosa/src/core/constants'
import { formatSpan } from '../format'
import { NightBand, type NightBandLane, type NightBandLegendEntry, type NightBandLine, type NightBandLook } from '../ui/NightBand'

// The night of a plan on the shared night band (NightBand), from an hour before sunset to an hour after sunrise: one lane
// per target with its window as an outline and, solid within it, the stretch a run would image it, targets taken in plan
// order (or that the targets before it fill its window), hatched the stretches its Moon limit rules out, and lines for
// the instant a run starts its night and for now. A lane shows how a run sees its target: planned, the one taken now (in
// Ember, as what is running), done, or disabled; while its window is computed again, the last one shows dimmed. Where the
// caller chooses targets, pressing a lane chooses its target. This module only says what the Sequencer places on the
// night; the band draws it.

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
	// Stretches the Moon alone rules it out, with how near the Moon comes; absent or empty for none.
	readonly moon?: readonly SequencerMoonStretch[]
	// Whether the Moon rules out the whole of its night, which leaves it no stretch at all.
	readonly moonAllNight?: boolean
	// How a run sees it: planned (the default), taken now, left already, or disabled.
	readonly state?: 'planned' | 'current' | 'done' | 'off'
	// Whether its window is being computed, such as after an edit of its position or limits, which shows no window yet.
	readonly pending?: boolean
}

// Returns the parts of a lane a target's night gives: its window, the stretch it is imaged in, whether the targets before
// it fill its window, and what the Moon rules out; nothing while its night is not known.
export function laneOfNight(night: SequencerTargetNight | undefined): Pick<TimelineLane, 'window' | 'scheduled' | 'unreached' | 'moon' | 'moonAllNight'> {
	if (!night) return {}
	const { window, scheduled, needed, intervals, moon } = night
	return { window, scheduled, unreached: window !== undefined && needed > 0 && !scheduled, moon, moonAllNight: intervals.length === 0 && moon.length > 0 }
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

// Look of the stretch a target is imaged in, by how a run sees the target.
const SCHEDULED_LOOKS: Readonly<Record<NonNullable<TimelineLane['state']>, NightBandLook>> = {
	planned: 'solid',
	current: 'active',
	done: 'faded',
	off: 'faint',
}

// Returns the words of a stretch the Moon rules out, for a tooltip: how near it comes, in whole degrees, and when.
function moonWords(stretch: SequencerMoonStretch, zone: string) {
	return `Moon ${Math.round(stretch.closest * RAD2DEG)}° away ${formatSpan(stretch.start, stretch.end, zone)}`
}

// Returns the lane of the band of a target: its window, the stretch it is imaged in, and what the Moon rules out as spans,
// the words for what the band cannot draw (no window, one being computed, a window the targets before it fill, or a Moon
// too close all night), and its tooltip.
function bandLane(lane: TimelineLane, zone: string): NightBandLane {
	const { id, name, window, scheduled, unreached = false, moon = [], moonAllNight = false, state = 'planned', pending = false } = lane
	const ruledOut = moon.map((stretch) => ({ start: stretch.start, end: stretch.end, look: 'ruledOut' as const, dimmed: pending }))
	const spans = [...ruledOut, ...(window ? [{ ...window, look: 'outline' as const, dimmed: pending }, ...(scheduled ? [{ ...scheduled, look: SCHEDULED_LOOKS[state], dimmed: pending }] : [])] : [])]
	const missing = pending ? ({ text: 'Computing…', tone: 'muted' } as const) : ({ text: moonAllNight ? 'Moon too close all night' : 'No window', tone: 'warning' } as const)
	const note = window ? (unreached ? ({ text: 'Not reached', tone: 'warning' } as const) : undefined) : missing
	const base = !window ? `${name}: ${moonAllNight ? 'Moon too close all night' : 'no window tonight'}` : `${name}: window ${formatSpan(window.start, window.end, zone)}${scheduled ? `, imaged about ${formatSpan(scheduled.start, scheduled.end, zone)}` : unreached ? ', not reached' : ''}`
	const title = [base, ...moon.map((stretch) => moonWords(stretch, zone))].join('; ')
	return { id, name, tone: state === 'current' ? 'active' : state === 'planned' ? 'default' : 'muted', spans, ...(note && { note }), title }
}

// Night timeline of a plan.
export function NightTimeline({ windows, lanes, zone, now, startAt, onSelect, chosen }: NightTimelineProps) {
	const lines: NightBandLine[] = [...(startAt === undefined ? [] : [{ time: startAt, look: 'dashed' as const, label: 'start' }]), { time: now, look: 'solid', label: 'now' }]
	const legend: NightBandLegendEntry[] = [
		{ look: 'outline', label: 'window' },
		{ look: 'solid', label: 'imaged' },
		...(lanes.some((lane) => lane.state === 'current') ? [{ look: 'active' as const, label: 'imaging now' }] : []),
		...(lanes.some((lane) => (lane.moon?.length ?? 0) > 0) ? [{ look: 'ruledOut' as const, label: 'Moon too close' }] : []),
	]
	return <NightBand night={windows} lanes={lanes.map((lane) => bandLane(lane, zone))} zone={zone} lines={lines} legend={legend} onSelect={onSelect} chosen={chosen} />
}
