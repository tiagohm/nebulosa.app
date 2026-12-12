import type { SequencerIssue, SequencerPlanDetail, SequencerRunRecord, SequencerRunSnapshot, SequencerValidationReport } from 'api'
import { cn } from 'cn'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { deviceState, openEquipmentSetup, roleDevice } from '../equipment/equipment'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatDuration, formatSpan, formatTimeUntil, formatZonedDateTime } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { navigate, routeState } from '../shell/route'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { LinkButton } from '../ui/LinkButton'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { ProgressBar } from '../ui/ProgressBar'
import { Readout } from '../ui/Readout'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, TONE_TEXT } from '../ui/StatusBadge'
import { useNow } from '../useNow'
import { endStepsOf, remainingOf, startStepsOf } from './plan'
import { acquiredOf, activeRuns, GUIDING_LABELS, GUIDING_TONES, latestRunOf, OUTCOME_LABELS, OUTCOME_TONES, type ReportSource, reportHeading, RUN_STATE_LABELS, RUN_STATE_TONES, sequencerState, startRun, stopRun, validateRun } from './sequencer'
import { startRelations } from './start'

// Run panel of the Sequencer: the profile and the site a run of the plan shown starts with (the active ones of the tab),
// what a run started now would do tonight, Validate and Start with the report of the validation, headed by what produced
// it and when, each problem with a button to its remedy or to the target it is about, and the acknowledgement it asks
// for; and, while a run goes on, its monitor: the reading of the block it takes, its step, target, window, guiding, Auto
// Focus, flips, and frames, its log, and Stop, which asks whether the end of the plan still runs, or aborts the step in
// flight. A run that ended shows how each target ended and what failed. The runs of other plans going on show below, a
// selector choosing among them, so a plan of another setup can start while they go on, and the history of the plan's runs
// after them. A run is the server's: closing the tab changes nothing. The times are those of the active site's zone.

interface RunPanelProps {
	// Plan shown, as last saved; absent while none is.
	readonly detail?: SequencerPlanDetail
	// Whether the plan shown has unsaved edits, which a run would not take.
	readonly dirty: boolean
	// Shows a target of the plan in the editor, and a block of it when given.
	readonly onShowTarget: (targetId: string, blockId?: string) => void
	// Shows the editor, for a problem of the plan as a whole.
	readonly onShowPlan: () => void
	// Shows the progress of the plan.
	readonly onShowProgress: () => void
}

// Run panel.
export function RunPanel({ detail, dirty, onShowTarget, onShowPlan, onShowProgress }: RunPanelProps) {
	const state = useSnapshot(sequencerState)
	const active = activeRuns(state)
	// Run of the plan shown: the one going on, else its latest of this server process.
	const latest = detail && latestRunOf(state, detail.plan.id)
	const ofPlan = latest?.endedAt === undefined ? latest : undefined
	// Runs of other plans going on, any of which the selector shows below the plan's own.
	const others = active.filter((run) => run.runId !== ofPlan?.runId)
	const [chosen, setChosen] = useState<string>()
	const other = others.find((run) => run.runId === chosen) ?? others.at(0)

	return (
		<div className="flex flex-col gap-4 p-4 text-sm text-ink-200">
			{ofPlan ? (
				<RunMonitor run={ofPlan} />
			) : detail ? (
				// Keyed by the plan and its revision, so a report and an acknowledgement never outlive the plan they were for.
				<StartForm key={`${detail.plan.id}:${detail.revision}`} detail={detail} dirty={dirty} onShowTarget={onShowTarget} onShowPlan={onShowPlan} onShowProgress={onShowProgress} />
			) : (
				<p className="m-0">Choose or create a plan.</p>
			)}
			{!ofPlan && latest && (
				<div className="flex flex-col gap-3 border-t border-line-100 pt-4">
					<RunMonitor run={latest} />
				</div>
			)}
			{other && (
				<div className="flex flex-col gap-3 border-t border-line-100 pt-4">
					{others.length > 1 ? <Select label="Other runs" options={others.map((run) => run.runId)} value={other.runId} format={(runId) => runLabel(state.runs[runId])} onChange={setChosen} /> : <SectionHeading>Other run</SectionHeading>}
					<RunMonitor run={other} />
				</div>
			)}
			<History planId={detail?.plan.id} />
		</div>
	)
}

// Name of a run in the selector: its plan and its state.
function runLabel(run: SequencerRunSnapshot | undefined) {
	return run ? `${run.planName} · ${RUN_STATE_LABELS[run.state]}` : 'Run'
}

interface StartFormProps {
	readonly detail: SequencerPlanDetail
	readonly dirty: boolean
	readonly onShowTarget: (targetId: string, blockId?: string) => void
	readonly onShowPlan: () => void
	readonly onShowProgress: () => void
}

// Report of a validation with what produced it and when (Unix milliseconds).
interface ReceivedReport {
	readonly report: SequencerValidationReport
	readonly source: ReportSource
	readonly at: number
}

// What a run started now would do, Validate and Start of a plan with the active profile and site. The saved plan is
// validated once shown, and again when the Equipment Setup closes, since its remedies are made there.
function StartForm({ detail, dirty, onShowTarget, onShowPlan, onShowProgress }: StartFormProps) {
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const { open: setupOpen } = useSnapshot(deviceState)
	const zone = useActiveTimeZone()
	const [received, setReceived] = useState<ReceivedReport>()
	const [acknowledged, setAcknowledged] = useState(false)
	const [error, setError] = useState<string>()
	const [busy, setBusy] = useState(false)
	const setupWasOpen = useRef(setupOpen)
	// Why Validate and Start cannot be pressed, in words; absent when they can.
	const blocked = !site ? 'Choose an observing site first' : dirty ? 'Save the plan first: a run takes the plan as saved' : undefined

	// Request of a start: the plan as saved, the active profile, its site, and the relations of its setup.
	function request() {
		if (!site) return undefined
		const { name, latitude, longitude, elevation, timeZone, horizon } = site
		return {
			planId: detail.plan.id,
			expectedRevision: detail.revision,
			profileId: profile.id,
			site: { name, latitude, longitude, elevation, timeZone, ...(horizon && { horizon }) },
			relations: startRelations(profile, watched.devices, control.states),
			...(acknowledged && { acknowledgements: ['noSafetySource' as const] }),
		}
	}

	async function validate() {
		const body = request()
		if (!body) return
		setBusy(true)
		const answer = await validateRun(body)
		setBusy(false)
		if ('error' in answer) setError(answer.error)
		else {
			setError(undefined)
			setReceived({ report: answer.report, source: 'validate', at: Date.now() })
		}
	}

	async function start() {
		const body = request()
		if (!body) return
		setBusy(true)
		const answer = await startRun(body)
		setBusy(false)
		if ('report' in answer) {
			setError(undefined)
			setReceived({ report: answer.report, source: 'start', at: Date.now() })
		} else if ('error' in answer) setError(answer.error)
		else {
			setError(undefined)
			setReceived(undefined)
		}
	}

	// Validates the saved plan once it is shown, so the panel says at once whether it can start.
	useEffect(() => {
		if (!blocked) void validate()
	}, [blocked === undefined])

	// Validates again once the Equipment Setup closes, where most remedies are made.
	useEffect(() => {
		if (setupWasOpen.current && !setupOpen && !blocked) void validate()
		setupWasOpen.current = setupOpen
	}, [setupOpen])

	// Button of the remedy of a problem: the place it is made, the target it is about, or validating again.
	function remedyAction(issue: SequencerIssue): { readonly label: string; readonly run: () => void } | undefined {
		switch (issue.code) {
			case 'stale':
				return { label: 'Validate again', run: () => void validate() }
			case 'roleMissing':
				return { label: 'Open the Equipment Setup', run: () => openEquipmentSetup(deviceState) }
			case 'noTemperatureSource':
			case 'filtersWithoutOffsets':
				return { label: 'Open the Equipment Setup', run: () => openEquipmentSetup(deviceState, 'relations') }
			case 'siteMismatch': {
				const mount = roleDevice(activeSetup(profile), 'MOUNT', watched)
				return mount ? { label: 'Open the mount', run: () => navigate(routeState, { workspace: 'equipment', device: mount.id }) } : undefined
			}
			case 'safetyNotArmed':
				return { label: 'Open Safety', run: () => navigate(routeState, { workspace: 'tools', tool: 'safety' }) }
			case 'flipMonitorDisabled':
				return { label: 'Open Meridian Flip', run: () => navigate(routeState, { workspace: 'tools', tool: 'meridian-flip' }) }
			case 'solverUnusable':
				return { label: 'Open the quad indexes', run: () => navigate(routeState, { workspace: 'settings', section: 'external-tools', tool: 'nebulosa' }) }
			case 'nothingToDo':
				return { label: 'Show the progress', run: onShowProgress }
			case 'ditherWithoutGuiding':
			case 'ditherWhileGuiding':
				return { label: 'Show the plan', run: onShowPlan }
		}
		return issue.targetId === undefined ? undefined : { label: issue.blockId === undefined ? 'Show the target' : 'Show the block', run: () => onShowTarget(issue.targetId!, issue.blockId) }
	}

	return (
		<div className="flex flex-col gap-4">
			<DataList>
				<DataRow label="Plan">{detail.plan.name}</DataRow>
				<DataRow label="Profile">{profile.name}</DataRow>
				<DataRow label="Site">{site?.name ?? 'None'}</DataRow>
			</DataList>
			{!site && <Notice warning>Choose an observing site in the top bar: the windows of the targets depend on it.</Notice>}
			<Preflight detail={detail} zone={zone} />
			{received && <ValidationReport received={received} zone={zone} acknowledged={acknowledged} onAcknowledge={setAcknowledged} remedyAction={remedyAction} />}
			{error && <Notice error>{error}</Notice>}
			<div className="flex flex-col gap-1">
				<div className="flex gap-2">
					<Button variant="secondary" onClick={() => void validate()} disabled={busy || !!blocked} title={blocked}>
						Validate
					</Button>
					<Button variant="primary" onClick={() => void start()} disabled={busy || !!blocked} title={blocked}>
						Start
					</Button>
				</div>
				{dirty && <Notice warning>Save the plan first: a run takes the plan as saved.</Notice>}
			</div>
		</div>
	)
}

interface PreflightProps {
	readonly detail: SequencerPlanDetail
	// IANA zone the times are shown in.
	readonly zone: string
}

// What a run of the saved plan started now would do tonight, in order: its start, with the wait for the night, each
// enabled target with its window and the exposure it still needs, and its end. Built from the windows of the active
// site; absent until they are known.
function Preflight({ detail, zone }: PreflightProps) {
	const { windows } = useSnapshot(sequencerState)
	const night = windows[detail.plan.id]
	if (!night) return null
	const { plan } = detail
	const acquired = acquiredOf(detail)
	const wait = night.startAt === undefined ? undefined : `Wait until ${formatClockTime(night.startAt, zone)}`
	const start = startStepsOf(plan, wait)
	const end = endStepsOf(plan)
	const targets = plan.targets.filter((target) => target.enabled)

	return (
		<div className="flex flex-col gap-2">
			<SectionHeading>Tonight</SectionHeading>
			<ol className="m-0 flex list-none flex-col gap-1 p-0 text-sm leading-5 tabular-nums">
				{start.length > 0 && <li className="text-ink-200">{start.join(' · ')}</li>}
				{targets.map((target) => {
					const window = night.targets.find((each) => each.targetId === target.id)?.window
					const { seconds } = remainingOf(target, acquired)
					const short = window !== undefined && seconds * 1000 > window.end - window.start
					return (
						<li key={target.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
							<span className="text-ink-100">{target.name}</span>
							<span className={cn('ml-auto text-right', !window || short ? TONE_TEXT.warning : 'text-ink-200')}>{!window ? 'No window tonight' : `${formatSpan(window.start, window.end, zone)} · ${seconds === 0 ? 'complete' : `${formatDuration(seconds)} left`}`}</span>
						</li>
					)
				})}
				{end.length > 0 && <li className="text-ink-200">{end.join(' · ')}</li>}
			</ol>
		</div>
	)
}

interface ValidationReportProps {
	readonly received: ReceivedReport
	// IANA zone the time of the report is shown in.
	readonly zone: string
	readonly acknowledged: boolean
	readonly onAcknowledge: (acknowledged: boolean) => void
	// Button of the remedy of a problem, when it has one.
	readonly remedyAction: (issue: SequencerIssue) => { readonly label: string; readonly run: () => void } | undefined
}

// Report of a validation under a heading that says what produced it, when, and how many problems it found: errors,
// which refuse a start, and warnings, which do not, each led by its word, with its remedy and a button to it; and the
// acknowledgement a start needs.
export function ValidationReport({ received, zone, acknowledged, onAcknowledge, remedyAction }: ValidationReportProps) {
	const { report, source, at } = received
	const ready = report.errors.length === 0
	const issues = [...report.errors.map((issue) => ({ issue, error: true })), ...report.warnings.map((issue) => ({ issue, error: false }))]

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<StatusBadge tone={ready ? 'success' : 'danger'} label={ready ? 'Ready' : 'Refused'} />
				<span className="text-sm text-ink-100 tabular-nums">{reportHeading(report, source, formatClockTime(at, zone))}</span>
			</div>
			{issues.length > 0 && (
				<ul className="m-0 flex list-none flex-col gap-2 p-0">
					{issues.map(({ issue, error }, index) => {
						const action = remedyAction(issue)
						return (
							<li key={`${issue.code}-${index}`} className="flex flex-col gap-0.5 text-sm leading-5">
								<span className="text-ink-100">
									<span className={cn('font-medium', error ? TONE_TEXT.danger : TONE_TEXT.warning)}>{error ? 'Refuses the start' : 'Warning'}</span> · {issue.message}
								</span>
								{(issue.remedy || action) && (
									<span className="flex flex-wrap items-baseline gap-x-2 text-ink-300">
										{issue.remedy && <span>{issue.remedy}</span>}
										{action && <LinkButton onClick={action.run}>{action.label}</LinkButton>}
									</span>
								)}
							</li>
						)
					})}
				</ul>
			)}
			{report.acknowledgements.includes('noSafetySource') && <Checkbox label="Run without a safety monitor or weather station" checked={acknowledged} onChange={onAcknowledge} />}
		</div>
	)
}

interface RunMonitorProps {
	readonly run: SequencerRunSnapshot
}

// Monitor of a run: its plan and state, the report of what it does or did, Stop while it goes on, and its log.
function RunMonitor({ run }: RunMonitorProps) {
	const zone = useActiveTimeZone()

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<SectionHeading>{run.planName}</SectionHeading>
				<StatusBadge tone={RUN_STATE_TONES[run.state]} label={RUN_STATE_LABELS[run.state]} />
			</div>
			<RunReport run={run} zone={zone} />
			{run.endedAt === undefined && <StopRunButton run={run} />}
			<ol className="m-0 flex max-h-64 list-none flex-col gap-0.5 overflow-auto p-0 text-xs leading-4 tabular-nums">
				{run.log.toReversed().map((entry, index) => (
					<li key={`${entry.at}-${index}`} className="text-ink-200">
						<span className="text-ink-300">{formatClockTime(entry.at, zone, { seconds: true })}</span> {entry.level !== 'info' && <span className={cn('font-medium', entry.level === 'error' ? TONE_TEXT.danger : TONE_TEXT.warning)}>{entry.level === 'error' ? 'Error' : 'Warning'}</span>} {entry.message}
					</li>
				))}
			</ol>
		</div>
	)
}

interface RunReportProps {
	// Run of this server process, live or ended, or a row of the history, which outlives a restart.
	readonly run: SequencerRunSnapshot | SequencerRunRecord
	// IANA zone the times are shown in.
	readonly zone: string
}

// What a run does or did. While it goes on: the frames of the block it takes as the reading, with its bar, then its step,
// its target and the end of its window, guiding, the last Auto Focus, and its counts. Once ended: when it started and
// ended and why, its counts, how each target ended with its frames, and each failure with its target, step, attempt, and
// reason.
export function RunReport({ run, zone }: RunReportProps) {
	const live = 'log' in run && run.endedAt === undefined ? run : undefined
	const now = useNow(live !== undefined, 30_000)
	const summary = run.summary
	const names = new Map(summary?.targets.map((each) => [each.targetId, each.name]))

	if (live) {
		const { block, target, step } = live
		return (
			<div className="flex flex-col gap-3">
				{block && (
					<div className="flex flex-col gap-1.5">
						<Readout label="Block" caption={`${block.filter ?? 'No filter'} · ${block.exposure} s · bin ${block.binning}`}>
							{block.acquired} / {block.count}
						</Readout>
						<ProgressBar fraction={block.count === 0 ? 0 : Math.min(1, block.acquired / block.count)} />
					</div>
				)}
				<DataList>
					{step && <DataRow label="Step">{step.until !== undefined ? `${step.description} until ${formatClockTime(step.until, zone)}` : step.description}</DataRow>}
					{target && <DataRow label="Target">{target.name}</DataRow>}
					{target?.window && (
						<DataRow label="Window">
							{formatSpan(target.window.start, target.window.end, zone)} · ends {formatTimeUntil(target.window.end, now)}
						</DataRow>
					)}
					<DataRow label="Guiding" tone={live.guiding === 'lost' ? 'warning' : undefined}>
						{GUIDING_LABELS[live.guiding]}
					</DataRow>
					<DataRow label="Last Auto Focus">{live.lastAutoFocusAt === undefined ? 'None' : formatClockTime(live.lastAutoFocusAt, zone)}</DataRow>
					<DataRow label="Frames">{live.summary.frames}</DataRow>
					<DataRow label="Flips">{live.summary.flips}</DataRow>
					{live.reason && <DataRow label="Reason">{live.reason}</DataRow>}
				</DataList>
			</div>
		)
	}

	return (
		<div className="flex flex-col gap-3">
			<DataList>
				<DataRow label="Started">{formatZonedDateTime(run.startedAt, zone, false)}</DataRow>
				{run.endedAt !== undefined && <DataRow label="Ended">{formatZonedDateTime(run.endedAt, zone, false)}</DataRow>}
				{run.reason && <DataRow label="Why it ended">{run.reason}</DataRow>}
				{summary && (
					<>
						<DataRow label="Frames">{summary.frames}</DataRow>
						<DataRow label="Auto Focus runs">{summary.autoFocusRuns}</DataRow>
						<DataRow label="Flips">{summary.flips}</DataRow>
					</>
				)}
			</DataList>
			{summary && summary.targets.length > 0 && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Targets</SectionHeading>
					<DataList>
						{summary.targets.map((each) => (
							<DataRow key={each.targetId} label={each.name}>
								<span className={TONE_TEXT[OUTCOME_TONES[each.outcome]]}>{OUTCOME_LABELS[each.outcome]}</span> · {each.frames} {each.frames === 1 ? 'frame' : 'frames'}
							</DataRow>
						))}
					</DataList>
				</div>
			)}
			{summary && summary.failures.length > 0 && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Failures</SectionHeading>
					<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5">
						{summary.failures.map((failure, index) => (
							<li key={`${failure.at}-${index}`} className="flex flex-col">
								<span className="text-ink-100 tabular-nums">
									{formatClockTime(failure.at, zone)} · {failure.targetId === undefined ? 'Outside a target' : (names.get(failure.targetId) ?? 'A target')} · {failure.step}
									{failure.attempt > 1 && `, attempt ${failure.attempt}`}
								</span>
								<span className="text-ink-300">{failure.reason}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	)
}

interface StopRunButtonProps {
	readonly run: SequencerRunSnapshot
}

// Stop of a run going on, which asks how: after the step in flight with the end of the plan or without it, or now.
export function StopRunButton({ run }: StopRunButtonProps) {
	const [stopping, setStopping] = useState(false)
	const [error, setError] = useState<string>()

	async function stop(mode: 'afterStep' | 'now', runEnd: boolean) {
		setStopping(false)
		setError(await stopRun(run.runId, mode, runEnd))
	}

	return (
		<div className="flex flex-col gap-1">
			<div>
				<Button variant="danger" onClick={() => setStopping(true)} disabled={run.state === 'stopping'} title={run.state === 'stopping' ? 'The run is stopping' : undefined}>
					Stop
				</Button>
			</div>
			{error && <Notice error>{error}</Notice>}
			<Modal open={stopping} onClose={() => setStopping(false)} title={`Stop ${run.planName}?`}>
				<p className="m-0">Stop after the current step and run the end of the plan (park, close, flats, warm-up), stop after the step without it, or abort the step in flight now, without the end.</p>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => setStopping(false)}>
						Keep running
					</Button>
					<Button variant="danger" onClick={() => void stop('now', false)}>
						Abort now
					</Button>
					<Button variant="secondary" onClick={() => void stop('afterStep', false)}>
						Stop without the end
					</Button>
					<Button variant="primary" onClick={() => void stop('afterStep', true)}>
						Stop and run the end
					</Button>
				</ModalActions>
			</Modal>
		</div>
	)
}

// Latest runs of a plan, from the history: when each started, how it ended with its frames, and why.
function History({ planId }: { readonly planId?: string }) {
	const { history } = useSnapshot(sequencerState)
	const zone = useActiveTimeZone()
	const rows = history.filter((row) => planId === undefined || row.planId === planId).slice(0, 10)
	if (rows.length === 0) return null

	return (
		<div className="flex flex-col gap-1 border-t border-line-100 pt-4">
			<SectionHeading>History</SectionHeading>
			<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5">
				{rows.map((row) => (
					<li key={row.runId} className="flex flex-col">
						<span className="flex flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
							<span className="text-ink-300">{formatZonedDateTime(row.startedAt, zone, false)}</span>
							<span className="ml-auto text-right text-ink-100">
								<span className={TONE_TEXT[RUN_STATE_TONES[row.state]]}>{RUN_STATE_LABELS[row.state]}</span> · {row.summary?.frames ?? 0} frames
							</span>
						</span>
						{row.reason && <span className="text-xs leading-4 text-ink-300">{row.reason}</span>}
					</li>
				))}
			</ul>
		</div>
	)
}
