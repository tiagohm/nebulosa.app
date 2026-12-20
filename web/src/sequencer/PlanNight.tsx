import type { SequencerPlanDetail, SequencerRunSnapshot } from 'api'
import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { formatClockTime, formatSpan } from '../format'
import { SectionHeading } from '../ui/SectionHeading'
import { TONE_TEXT } from '../ui/StatusBadge'
import { useNow } from '../useNow'
import { NightTimeline, type TimelineLane } from './NightTimeline'
import { endStepsOf, overheadTitle, startStepsOf } from './plan'
import { formatNightDuration, OUTCOME_LABELS, OUTCOME_TONES, sequencerState } from './sequencer'

// The night of a saved plan, as the Run panel of the Sequencer and Tonight show it: what a run of the plan does tonight,
// in the order it does it, drawn as a timeline and told in words.

export interface PlanNightProps {
	readonly detail: SequencerPlanDetail
	// IANA zone the times are shown in.
	readonly zone: string
	// Whether the night is drawn as a timeline above the words.
	readonly timeline: boolean
	// Whether the words follow the timeline; true by default, false where only the timeline is wanted.
	readonly words?: boolean
	// Heading of the section, which says when the plan shown is not the one saved; an empty one leaves the heading out.
	readonly heading?: string
	// Run of the plan going on, which marks the target it takes or waits for, and the ones it left.
	readonly run?: SequencerRunSnapshot
}

// What a run of the saved plan does tonight, in the order it does it: the night as a timeline, then its start, with the
// wait for the night (or for its first target when it opens nothing and waits for nothing), each enabled target with when the run would image it, the targets taken in plan order, and
// the time it still needs with the overhead of its frames, or that the targets before it fill its window (or, during a
// run, the one taken now or next and how the run left the others), and its end, after the last target imaged. Built from
// the windows of the active site; absent until they are known.
export function PlanNight({ detail, zone, timeline, words = true, heading = 'Tonight', run }: PlanNightProps) {
	const { windows } = useSnapshot(sequencerState)
	const now = useNow(true, 60_000)
	const night = windows[detail.plan.id]
	if (!night) return null
	const { plan } = detail
	const start = startStepsOf(plan, night.startAt === undefined ? undefined : `Wait until ${formatClockTime(night.startAt, zone)}`)
	const end = endStepsOf(plan)
	const outcomes = new Map(run?.summary.targets.map((each) => [each.targetId, each]))
	const waiting = run?.step?.kind === 'wait'
	const targets = plan.targets.filter((target) => target.enabled)
	const nightOf = (targetId: string) => night.targets.find((each) => each.targetId === targetId)
	const stateOf = (targetId: string): TimelineLane['state'] => (run?.target?.targetId === targetId ? (waiting ? 'planned' : 'current') : outcomes.get(targetId) && outcomes.get(targetId)!.outcome !== 'pending' ? 'done' : 'planned')
	const lanes = targets.map((target) => {
		const each = nightOf(target.id)
		return { id: target.id, name: target.name, window: each?.window, scheduled: each?.scheduled, unreached: each !== undefined && each.window !== undefined && each.needed > 0 && !each.scheduled, state: stateOf(target.id) }
	})
	const latest = Math.max(...lanes.flatMap((lane) => (lane.state !== 'done' && lane.scheduled ? [lane.scheduled.end] : [])))
	const first = lanes.find((lane) => lane.scheduled)?.scheduled
	// The wait for the first target imaged, after the start steps, when it opens later than the start ends its wait.
	const firstWait = first && first.start > (night.startAt ?? now) + 60_000 ? `Wait for ${lanes.find((lane) => lane.scheduled)!.name}, ${formatClockTime(first.start, zone)}` : undefined
	const startText =
		[...start, firstWait]
			.filter((part) => part !== undefined)
			.join(' · ')
			.replace(/^./, (letter) => letter.toUpperCase()) || 'At once'

	return (
		<div className="flex flex-col gap-2">
			{heading && <SectionHeading>{heading}</SectionHeading>}
			{timeline && <NightTimeline windows={night} lanes={lanes} zone={zone} now={now} startAt={night.startAt} />}
			{words && (
				<ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm leading-5 text-pretty tabular-nums">
					<li>
						<span className="text-ink-300">Start · </span>
						<span className="text-ink-200">{startText}</span>
					</li>
					{targets.map((target, index) => {
						const each = nightOf(target.id)
						const lane = lanes[index]
						const window = each?.window
						const scheduled = each?.scheduled
						const needed = each?.needed ?? 0
						const short = scheduled !== undefined && needed * 1000 > scheduled.end - scheduled.start
						const outcome = outcomes.get(target.id)
						const state = stateOf(target.id)
						const taken = run?.target?.targetId === target.id
						return (
							<li key={target.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
								<span className={state === 'current' ? 'text-accent' : 'text-ink-100'}>{target.name}</span>
								{state === 'done' && outcome ? (
									<span className="ml-auto text-right">
										<span className={TONE_TEXT[OUTCOME_TONES[outcome.outcome]]}>{OUTCOME_LABELS[outcome.outcome]}</span> · {outcome.frames} {outcome.frames === 1 ? 'frame' : 'frames'}
									</span>
								) : (
									<span className={cn('ml-auto text-right', !window || short || lane.unreached ? TONE_TEXT.warning : 'text-ink-200')} title={overheadTitle(night)}>
										{taken && waiting && window ? `Next · opens ${formatClockTime(window.start, zone)} · ` : taken ? 'Now · ' : ''}
										{!window
											? 'No window tonight'
											: needed === 0
												? 'Complete'
												: lane.unreached
													? 'Not reached'
													: scheduled && `imaged ≈${formatSpan(scheduled.start, scheduled.end, zone)} · ${short ? `needs ${formatNightDuration(needed)}, cut by its window` : `${formatNightDuration(needed)} with overheads`}`}
									</span>
								)}
							</li>
						)
					})}
					<li>
						<span className="text-ink-300">End · </span>
						<span className="text-ink-200">
							{end.length > 0 ? end.join(' · ') : 'Nothing'}
							{Number.isFinite(latest) && `, about ${formatClockTime(latest, zone)}`}
						</span>
					</li>
				</ul>
			)}
		</div>
	)
}
