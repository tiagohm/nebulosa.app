import type { SequencerPlanDetail, SequencerRunSnapshot, SequencerValidationReport } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
import { activeProfile, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { activeRuns, latestRunOf, RUN_STATE_LABELS, RUN_STATE_TONES, sequencerState, startRun, stopRun, validateRun } from './sequencer'
import { startRelations } from './start'

// Run panel of the Sequencer: the profile and the site a run of the plan shown starts with (the active ones of the tab),
// Validate and Start with the report of the validation and the acknowledgement it asks for, and, while a run goes on, its
// monitor: its state and step, its target and window, the block it takes, guiding, Auto Focus, flips and frames, its log,
// and Stop, which asks whether the end of the plan still runs, or aborts the step in flight. The runs of other plans going
// on show below, a selector choosing among them, so a plan of another setup can start while they go on. A run is the server's: closing the tab changes nothing.

interface RunPanelProps {
	// Plan shown, as last saved; absent while none is.
	readonly detail?: SequencerPlanDetail
	// Whether the plan shown has unsaved edits, which a run would not take.
	readonly dirty: boolean
}

// Run panel.
export function RunPanel({ detail, dirty }: RunPanelProps) {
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
		<div className="flex flex-col gap-3 p-4 text-sm text-ink-200">
			{ofPlan ? <RunMonitor run={ofPlan} /> : detail ? <StartForm detail={detail} dirty={dirty} /> : <p className="m-0">Choose or create a plan.</p>}
			{!ofPlan && latest && <RunMonitor run={latest} />}
			{other && (
				<div className="flex flex-col gap-3 border-t border-line-100 pt-3">
					{others.length > 1 ? <Select label="Other runs" options={others.map((run) => run.runId)} value={other.runId} format={(runId) => runLabel(state.runs[runId])} onChange={setChosen} /> : <SectionHeading>Other run</SectionHeading>}
					<RunMonitor run={other} />
				</div>
			)}
			<History planId={detail?.plan.id} />
		</div>
	)
}

// Name of a run in the selector: its plan and its profile, and its state.
function runLabel(run: SequencerRunSnapshot | undefined) {
	return run ? `${run.planName} · ${RUN_STATE_LABELS[run.state]}` : 'Run'
}

interface StartFormProps {
	readonly detail: SequencerPlanDetail
	readonly dirty: boolean
}

// Validate and Start of a plan with the active profile and site.
function StartForm({ detail, dirty }: StartFormProps) {
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const [report, setReport] = useState<SequencerValidationReport>()
	const [acknowledged, setAcknowledged] = useState(false)
	const [error, setError] = useState<string>()
	const [busy, setBusy] = useState(false)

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
			setReport(answer.report)
		}
	}

	async function start() {
		const body = request()
		if (!body) return
		setBusy(true)
		const answer = await startRun(body)
		setBusy(false)
		if ('report' in answer) setReport(answer.report)
		else if ('error' in answer) setError(answer.error)
		else {
			setError(undefined)
			setReport(undefined)
		}
	}

	return (
		<div className="flex flex-col gap-3">
			<DataList>
				<DataRow label="Plan">{detail.plan.name}</DataRow>
				<DataRow label="Profile">{profile.name}</DataRow>
				<DataRow label="Site">{site?.name ?? 'None'}</DataRow>
			</DataList>
			{!site && <Notice warning>Choose an observing site in the top bar: the windows of the targets depend on it.</Notice>}
			{dirty && <Notice warning>Save the plan first: a run takes the plan as saved.</Notice>}
			{report && <ValidationReport report={report} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />}
			{error && <Notice error>{error}</Notice>}
			<div className="flex gap-2">
				<Button variant="secondary" onClick={() => void validate()} disabled={busy || !site}>
					Validate
				</Button>
				<Button variant="primary" onClick={() => void start()} disabled={busy || !site || dirty}>
					Start
				</Button>
			</div>
		</div>
	)
}

interface ValidationReportProps {
	readonly report: SequencerValidationReport
	readonly acknowledged: boolean
	readonly onAcknowledge: (acknowledged: boolean) => void
}

// Errors, each with its remedy, which refuse a start; warnings, which do not; and the acknowledgement a start needs.
export function ValidationReport({ report, acknowledged, onAcknowledge }: ValidationReportProps) {
	if (report.errors.length === 0 && report.warnings.length === 0 && report.acknowledgements.length === 0) return <Notice>Ready to start.</Notice>

	return (
		<div className="flex flex-col gap-2">
			{report.errors.map((issue, index) => (
				<Notice key={`error-${index}`} error>
					{issue.message}
					{issue.remedy && <span className="block text-ink-300">{issue.remedy}</span>}
				</Notice>
			))}
			{report.warnings.map((issue, index) => (
				<Notice key={`warning-${index}`} warning>
					{issue.message}
					{issue.remedy && <span className="block text-ink-300">{issue.remedy}</span>}
				</Notice>
			))}
			{report.acknowledgements.includes('noSafetySource') && <Checkbox label="Run without a safety monitor or weather station" checked={acknowledged} onChange={onAcknowledge} />}
		</div>
	)
}

interface RunMonitorProps {
	readonly run: SequencerRunSnapshot
}

// Monitor of a run: what it does now, where, and what it did, with Stop while it goes on.
function RunMonitor({ run }: RunMonitorProps) {
	const [stopping, setStopping] = useState(false)
	const [error, setError] = useState<string>()
	const { summary, block, target, step } = run
	const ended = run.endedAt !== undefined

	async function stop(mode: 'afterStep' | 'now', runEnd: boolean) {
		setStopping(false)
		setError(await stopRun(run.runId, mode, runEnd))
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<SectionHeading>{run.planName}</SectionHeading>
				<StatusBadge tone={RUN_STATE_TONES[run.state]} label={RUN_STATE_LABELS[run.state]} />
			</div>
			<DataList>
				{step && <DataRow label="Step">{step.until !== undefined ? `${step.description} (until ${new Date(step.until).toLocaleTimeString()})` : step.description}</DataRow>}
				{target && <DataRow label="Target">{target.window ? `${target.name} · ${new Date(target.window.start).toLocaleTimeString()}–${new Date(target.window.end).toLocaleTimeString()}` : target.name}</DataRow>}
				{block && (
					<DataRow label="Block">
						{block.filter ?? 'No filter'} · {block.exposure} s · {block.binning}× · {block.acquired} / {block.count}
					</DataRow>
				)}
				<DataRow label="Guiding">{run.guiding}</DataRow>
				<DataRow label="Last Auto Focus">{run.lastAutoFocusAt === undefined ? 'None' : new Date(run.lastAutoFocusAt).toLocaleTimeString()}</DataRow>
				<DataRow label="Frames">{summary.frames}</DataRow>
				<DataRow label="Flips">{summary.flips}</DataRow>
				{run.reason && <DataRow label="Reason">{run.reason}</DataRow>}
			</DataList>
			{ended && (
				<DataList>
					{summary.targets.map((each) => (
						<DataRow key={each.targetId} label={each.name}>
							{each.outcome} · {each.frames} frames
						</DataRow>
					))}
				</DataList>
			)}
			{error && <Notice error>{error}</Notice>}
			{!ended && (
				<div>
					<Button variant="danger" onClick={() => setStopping(true)}>
						Stop
					</Button>
				</div>
			)}
			<ol className="m-0 flex max-h-64 list-none flex-col gap-0.5 overflow-auto p-0 text-xs">
				{run.log.toReversed().map((entry, index) => (
					<li key={`${entry.at}-${index}`} className={entry.level === 'error' ? 'text-danger' : entry.level === 'warning' ? 'text-warning' : ''}>
						{new Date(entry.at).toLocaleTimeString()} {entry.message}
					</li>
				))}
			</ol>
			<Modal open={stopping} onClose={() => setStopping(false)} title="Stop the run">
				<p className="m-0">Stop after the current step, with or without the end of the plan (park, close, flats, warm-up), or abort the step in flight now.</p>
				<ModalActions>
					<Button variant="danger" onClick={() => void stop('now', false)}>
						Abort now
					</Button>
					<Button variant="secondary" onClick={() => void stop('afterStep', false)}>
						Stop
					</Button>
					<Button variant="primary" onClick={() => void stop('afterStep', true)}>
						Stop and run End
					</Button>
				</ModalActions>
			</Modal>
		</div>
	)
}

// Latest runs of a plan, from the history.
function History({ planId }: { readonly planId?: string }) {
	const { history } = useSnapshot(sequencerState)
	const rows = history.filter((row) => planId === undefined || row.planId === planId).slice(0, 10)
	if (rows.length === 0) return null

	return (
		<div className="flex flex-col gap-1">
			<SectionHeading>History</SectionHeading>
			<DataList>
				{rows.map((row) => (
					<DataRow key={row.runId} label={new Date(row.startedAt).toLocaleString()} title={row.reason}>
						{RUN_STATE_LABELS[row.state]} · {row.summary?.frames ?? 0} frames
					</DataRow>
				))}
			</DataList>
		</div>
	)
}
