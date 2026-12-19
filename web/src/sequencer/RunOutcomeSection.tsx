import type { SequencerRunSummary } from 'api'
import { formatClockTime } from '../format'
import { SectionHeading } from '../ui/SectionHeading'
import { TONE_TEXT } from '../ui/StatusBadge'
import { formatNightDuration, OUTCOME_LABELS, OUTCOME_TONES, STEP_WORDS } from './sequencer'

// What became of an ended Sequencer run: how each target ended, the outcome a word tinted by its tone, with its exposure
// and the exposure and frames of each filter; then each failure with its time, target, step, attempt, and reason, or None.
// Shown by the report of a run and by the Night Report, beside RunTimeSection, so both tell a run the same way.

// Props of the section.
export interface RunOutcomeSectionProps {
	readonly summary: SequencerRunSummary
	// IANA zone the times are shown in.
	readonly zone: string
	// Level of its headings in the document outline; h3 by default, h5 under the heading of a run.
	readonly heading?: 'h3' | 'h5'
}

// Targets and failures of a run.
export function RunOutcomeSection({ summary, zone, heading = 'h3' }: RunOutcomeSectionProps) {
	const names = new Map(summary.targets.map((each) => [each.targetId, each.name]))

	return (
		<>
			{summary.targets.length > 0 && (
				<div className="flex flex-col gap-1">
					<SectionHeading as={heading}>Targets</SectionHeading>
					<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5 tabular-nums">
						{summary.targets.map((each) => (
							<li key={each.targetId} className="flex flex-col">
								<span className="flex flex-wrap items-baseline justify-between gap-x-3">
									<span className="text-ink-100">{each.name}</span>
									<span className="ml-auto text-right">
										<span className={TONE_TEXT[OUTCOME_TONES[each.outcome]]}>{OUTCOME_LABELS[each.outcome]}</span> · {each.frames === 0 ? 'no frame' : formatNightDuration(each.seconds)}
									</span>
								</span>
								{each.filters.length > 0 && <span className="text-ink-300">{each.filters.map((filter) => `${filter.filter ?? 'No filter'} ${formatNightDuration(filter.seconds)} (${filter.frames})`).join(' · ')}</span>}
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="flex flex-col gap-1">
				<SectionHeading as={heading}>Failures</SectionHeading>
				{summary.failures.length === 0 ? (
					<p className="m-0 text-sm leading-5 text-ink-300">None.</p>
				) : (
					<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5">
						{summary.failures.map((failure, index) => (
							<li key={`${failure.at}-${index}`} className="flex flex-col">
								<span className="text-ink-100 tabular-nums">
									{formatClockTime(failure.at, zone)} · {failure.targetId === undefined ? 'Outside a target' : (names.get(failure.targetId) ?? 'A target')} · {STEP_WORDS[failure.step] ?? failure.step}
									{failure.attempt > 1 && `, attempt ${failure.attempt}`}
								</span>
								<span className="text-ink-300">{failure.reason}</span>
							</li>
						))}
					</ul>
				)}
			</div>
		</>
	)
}
