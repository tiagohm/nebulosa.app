import type { SequencerAcknowledgement, SequencerForecast, SequencerIssue, SequencerOpened, SequencerPlan, SequencerPlanDetail, SequencerRunRecord, SequencerRunSnapshot, SequencerValidationReport } from 'api'
import { cn } from 'cn'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { deviceState, openEquipmentSetup, roleDevice, switchSetup } from '../equipment/equipment'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatSpan, formatTimeUntil, formatZonedDateTime } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { type PanelAction, panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { navigate, routeState } from '../shell/route'
import { safetyState } from '../tools/safety/safety'
import { Alert } from '../ui/Alert'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { DataList, DataRow } from '../ui/DataRow'
import { LinkButton } from '../ui/LinkButton'
import { Modal, ModalActions } from '../ui/Modal'
import { ProgressBar } from '../ui/ProgressBar'
import { Readout } from '../ui/Readout'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, TONE_TEXT } from '../ui/StatusBadge'
import { useNow } from '../useNow'
import { forecastLine } from './forecast'
import { NightTimeline, type TimelineLane } from './NightTimeline'
import { endStepsOf, overheadTitle, startStepsOf } from './plan'
import type { PlanField, PlanSection, PlanStepFix } from './PlanEditor'
import { PlanNight } from './PlanNight'
import { RunOutcomeSection } from './RunOutcomeSection'
import { ComingUp, RunLog, StopRunButton } from './RunParts'
import { RunTimeSection } from './RunTimeSection'
import { activeRuns, deviceLines, doesStep, formatNightDuration, GUIDING_LABELS, isLive, latestRunOf, OUTCOME_LABELS, OUTCOME_TONES, type ReportSource, RUN_STATE_LABELS, RUN_STATE_TONES, runBadge, runVerdict, sequencerState, startRun, stopRun, validateRun, clearHistory } from './sequencer'
import { startRelations } from './start'

// The report of a Sequencer run, live or ended, as the Progress view of the Sequencer and Tonight show it, and the history
// of the runs of a plan, each opening its report.

// Words of what a run left opened or changed, as its report says them.
const LEFT_WORDS: Readonly<Record<SequencerOpened, string>> = { dome: 'Dome or roof open', cover: 'Cover open', mount: 'Mount unparked', camera: 'Camera cooled' }

// Returns what a run does once its wait is over, in words, from the plan it started with: while it waits for the night,
// the start steps after the wait, then its first target; else the arrival steps of its target and the frames of its block,
// such as "center, start guiding, 10 × 300 s Ha"; empty when nothing is known.
function nextText(run: SequencerRunSnapshot, plan: SequencerPlan | undefined) {
	if (plan && run.phase === 'starting') {
		const after = startStepsOf({ ...plan, start: { ...plan.start, cool: false } }).map((step) => step.replace(/^./, (letter) => letter.toLowerCase()))
		const first = plan.targets.find((each) => each.enabled)
		return [...after, first && `then ${first.name}`].filter((part) => typeof part === 'string').join(', ')
	}
	const target = plan?.targets.find((each) => each.id === run.target?.targetId)
	const steps = target ? [target.onArrival.center && 'center', target.onArrival.startGuiding && 'start guiding', target.onArrival.autoFocus && 'focus'].filter((step) => typeof step === 'string') : []
	if (run.block) steps.push(`${run.block.count - run.block.acquired} × ${run.block.exposure} s ${run.block.filter ?? 'without a filter'}`)
	return steps.join(', ')
}

interface RunReportProps {
	// Run of this server process, live or ended, or a row of the history, which outlives a restart.
	readonly run: SequencerRunSnapshot | SequencerRunRecord
	// IANA zone the times are shown in.
	readonly zone: string
	// Plan the run started from, when the tab read it, which says what follows a wait.
	readonly plan?: SequencerPlan
}

// What a run does or did. While it waits: when its wait ends as the reading, with what follows it; while it images: the
// frames of the block it takes as the reading, with its bar; then its step, its target and when its window opens or
// ends, guiding, the last Auto Focus, and its counts. Once ended: the night in one sentence, then when it started and
// ended, how long it lasted and why it ended (with whether its end ran), its exposure, how each target ended with its exposure per filter, each failure with
// its target, step, attempt, and reason, and the warnings and errors of its log.
export function RunReport({ run, zone, plan }: RunReportProps) {
	const live = isLive(run) ? run : undefined
	const now = useNow(live !== undefined, 30_000)
	const summary = run.summary

	if (live) {
		const { block, target, step } = live
		const window = target?.window
		const next = nextText(live, plan)
		return (
			<div className="flex flex-col gap-3">
				{step?.kind === 'wait' && step.until !== undefined ? (
					<Readout label={`Waiting until ${formatClockTime(step.until, zone)}`} caption={next ? `Then ${next}` : step.description}>
						{formatTimeUntil(step.until, now)}
					</Readout>
				) : (
					block && (
						<div className="flex flex-col gap-1.5">
							<Readout label="Block" caption={`${block.filter ?? 'No filter'} · ${block.exposure} s · bin ${block.binning}`}>
								{block.acquired} of {block.count}
							</Readout>
							<ProgressBar fraction={block.count === 0 ? 0 : Math.min(1, block.acquired / block.count)} />
						</div>
					)
				)}
				<DataList>
					{step && step.kind !== 'wait' && <DataRow label="Step">{step.description}</DataRow>}
					{target && <DataRow label="Target">{target.name}</DataRow>}
					{window && (
						<DataRow label="Window">
							{formatSpan(window.start, window.end, zone)} · {now < window.start ? `opens ${formatTimeUntil(window.start, now)}` : `ends ${formatTimeUntil(window.end, now)}`}
						</DataRow>
					)}
					<DataRow label="Guiding" tone={live.guiding === 'lost' ? 'warning' : undefined}>
						{GUIDING_LABELS[live.guiding]}
					</DataRow>
					<DataRow label="Last Auto Focus">{live.lastAutoFocusAt === undefined ? 'None' : formatClockTime(live.lastAutoFocusAt, zone)}</DataRow>
					<DataRow label="Frames">{live.summary.frames}</DataRow>
					<DataRow label="Flips">{live.summary.flips}</DataRow>
				</DataList>
				<ComingUp forecast={live.forecast} zone={zone} />
				{live.reason && <p className="m-0 text-sm leading-5 text-pretty text-ink-200">{live.reason}</p>}
			</div>
		)
	}

	const seconds = summary?.targets.reduce((sum, each) => sum + each.seconds, 0) ?? 0
	// Warnings and errors of the log, those the failures already tell left out.
	const reasons = summary?.failures.map((failure) => failure.reason) ?? []
	const problems = (run.log ?? []).filter((entry) => entry.level !== 'info' && !reasons.some((reason) => entry.message.includes(reason)))

	return (
		<div className="flex flex-col gap-3">
			<p className="m-0 text-sm leading-5 text-pretty text-ink-100">{runVerdict(run, zone)}</p>
			<DataList>
				<DataRow label="Started">{formatZonedDateTime(run.startedAt, zone, false)}</DataRow>
				{run.endedAt !== undefined && <DataRow label="Ended">{formatZonedDateTime(run.endedAt, zone, false)}</DataRow>}
				{run.endedAt !== undefined && <DataRow label="Lasted">{formatNightDuration((run.endedAt - run.startedAt) / 1000)}</DataRow>}
				{run.endedAt !== undefined && summary?.left && (
					<DataRow label="Left by the run" tone="warning" title="What the start opened or changed and the end of the run did not undo; Safety or you may have undone it since">
						{summary.left.map((each, index) => (index === 0 ? LEFT_WORDS[each] : LEFT_WORDS[each].toLowerCase())).join(', ')}
					</DataRow>
				)}
				{summary && (
					<>
						<DataRow label="Exposure">{summary.frames === 0 ? 'None' : `${formatNightDuration(seconds)} in ${summary.frames} ${summary.frames === 1 ? 'frame' : 'frames'}`}</DataRow>
						<DataRow label="Auto Focus runs">{summary.autoFocusRuns}</DataRow>
						<DataRow label="Flips">{summary.flips}</DataRow>
					</>
				)}
			</DataList>
			{summary && <RunTimeSection summary={summary} startedAt={run.startedAt} {...(run.endedAt !== undefined && { endedAt: run.endedAt })} />}
			{summary && <RunOutcomeSection summary={summary} zone={zone} />}
			<RunLog entries={problems} zone={zone} heading="Warnings and errors" empty="None." />
		</div>
	)
}

export interface RunHistoryProps {
	readonly planId?: string
	// Name of the plan, which the confirmation of a clear names.
	readonly planName?: string
	// Run whose report the Progress view shows, marked; absent for the latest.
	readonly shownRunId?: string
	readonly onOpenRun: (runId: string) => void
}

// Rows of the history shown before Show all.
const HISTORY_SHOWN = 10

// Latest runs of a plan, from the history: when each started, how it ended with its frames, and why; each opens its report
// in the Progress view, the one it shows marked; the latest HISTORY_SHOWN until Show all. Clear deletes the runs of the
// plan that ended, once confirmed.
export function RunHistory({ planId, planName, shownRunId, onOpenRun }: RunHistoryProps) {
	const { history } = useSnapshot(sequencerState)
	const zone = useActiveTimeZone()
	const [all, setAll] = useState(false)
	const [error, setError] = useState<string>()
	const runs = history.filter((row) => planId === undefined || row.planId === planId)
	const rows = all ? runs : runs.slice(0, HISTORY_SHOWN)
	if (rows.length === 0) return null
	// Run whose report the Progress view shows, when it is one of the history.
	const marked = shownRunId
	// Minutes two runs started in: once any is shared, every row shows its seconds, so the runs tell apart and the column aligns.
	const minutes = rows.map((row) => formatZonedDateTime(row.startedAt, zone, false))
	const shared = new Set(minutes.filter((minute, index) => minutes.indexOf(minute) !== index))

	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center justify-between gap-2">
				<SectionHeading>History</SectionHeading>
				{planId !== undefined && (
					<ConfirmButton
						title={`Clear the history of ${planName ?? 'the plan'}?`}
						message={`Deletes the ${runs.length === 1 ? 'run' : `${runs.length} runs`} of the plan that ended, with their reports. The frames on disk and the progress of the plan stay. It cannot be undone.`}
						confirmLabel="Clear"
						destructive
						onConfirm={() => void clearHistory(sequencerState, planId).then(setError)}
					>
						Clear
					</ConfirmButton>
				)}
			</div>
			{error && <Alert tone="danger">{error}</Alert>}
			<ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm leading-5">
				{rows.map((row) => (
					<li key={row.runId}>
						<button
							type="button"
							title="Show its report"
							onClick={() => onOpenRun(row.runId)}
							className={cn('flex w-full cursor-pointer flex-col rounded-md border-0 px-2 py-1 text-left font-mono text-inherit focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', row.runId === marked ? 'bg-accent-subtle' : 'bg-transparent hover:bg-base-300')}
						>
							<span className="flex w-full flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
								<span className={row.runId === marked ? 'text-accent' : 'text-ink-300'}>{formatZonedDateTime(row.startedAt, zone, shared.size > 0)}</span>
								<span className="ml-auto text-right text-ink-100">
									<span className={TONE_TEXT[RUN_STATE_TONES[row.state]]}>{RUN_STATE_LABELS[row.state]}</span> · {row.summary?.frames ?? 0} {row.summary?.frames === 1 ? 'frame' : 'frames'}
								</span>
							</span>
							{row.reason && row.runId !== marked && <span className="text-ink-300">{row.reason}</span>}
						</button>
					</li>
				))}
			</ul>
			{runs.length > HISTORY_SHOWN && (
				<LinkButton className="self-start px-2 text-sm text-ink-100 underline" onClick={() => setAll(!all)}>
					{all ? 'Show the latest' : `Show all ${runs.length}`}
				</LinkButton>
			)}
		</div>
	)
}
