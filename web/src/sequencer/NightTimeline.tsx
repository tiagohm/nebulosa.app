import type { SequencerInterval, SequencerNightWindows } from 'api'
import { formatSpan } from '../format'
import { NightBand, type NightBandLane, type NightBandLegendEntry, type NightBandLine, type NightBandLook } from '../ui/NightBand'

// The night of a plan on the shared night band (NightBand), from an hour before sunset to an hour after sunrise: one lane
// per target with its window as an outline and, solid within it, the stretch a run would image it, targets taken in plan
// order (or that the targets before it fill its window), and lines for the instant a run starts its night and for now. A
// lane shows how a run sees its target: planned, the one taken now (in Ember, as what is running), done, or disabled;
// while its window is computed again, the last one shows dimmed. Where the caller chooses targets, pressing a lane
// chooses its target. This module only says what the Sequencer places on the night; the band draws it.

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

// Look of the stretch a target is imaged in, by how a run sees the target.
const SCHEDULED_LOOKS: Readonly<Record<NonNullable<TimelineLane['state']>, NightBandLook>> = {
	planned: 'solid',
	current: 'active',
	done: 'faded',
	off: 'faint',
}

// Returns the lane of the band of a target: its window and the stretch it is imaged in as spans, the words for what the
// band cannot draw (no window, one being computed, or a window the targets before it fill), and its tooltip.
function bandLane(lane: TimelineLane, zone: string): NightBandLane {
	const { id, name, window, scheduled, unreached = false, state = 'planned', pending = false } = lane
	const spans = window ? [{ ...window, look: 'outline' as const, dimmed: pending }, ...(scheduled ? [{ ...scheduled, look: SCHEDULED_LOOKS[state], dimmed: pending }] : [])] : []
	const note = window ? (unreached ? ({ text: 'Not reached', tone: 'warning' } as const) : undefined) : pending ? ({ text: 'Computing…', tone: 'muted' } as const) : ({ text: 'No window', tone: 'warning' } as const)
	const title = !window ? `${name}: no window tonight` : `${name}: window ${formatSpan(window.start, window.end, zone)}${scheduled ? `, imaged about ${formatSpan(scheduled.start, scheduled.end, zone)}` : unreached ? ', not reached' : ''}`
	return { id, name, tone: state === 'current' ? 'active' : state === 'planned' ? 'default' : 'muted', spans, ...(note && { note }), title }
}

// Night timeline of a plan.
export function NightTimeline({ windows, lanes, zone, now, startAt, onSelect, chosen }: NightTimelineProps) {
	const lines: NightBandLine[] = [...(startAt === undefined ? [] : [{ time: startAt, look: 'dashed' as const, label: 'start' }]), { time: now, look: 'solid', label: 'now' }]
	const legend: NightBandLegendEntry[] = [{ look: 'outline', label: 'window' }, { look: 'solid', label: 'imaged' }, ...(lanes.some((lane) => lane.state === 'current') ? [{ look: 'active' as const, label: 'imaging now' }] : [])]
	return <NightBand night={windows} lanes={lanes.map((lane) => bandLane(lane, zone))} zone={zone} lines={lines} legend={legend} onSelect={onSelect} chosen={chosen} />
}
