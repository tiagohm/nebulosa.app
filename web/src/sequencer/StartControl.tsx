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
import { useLightDismiss } from '../ui/useLightDismiss'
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

// The readiness control of the Sequencer's header: the verdict of the checks of the plan shown as a badge, Start beside
// it, and, under the badge, the checks themselves, one alert per problem or warning with the buttons of its remedy or of
// the part of the plan it is about, the devices not ready gathered into one, and the acknowledgement it asks for. It
// stands where a column of alerts once stood: the verdict and Start stay in sight on every tab of the plan, and the
// problems are one press away.

export interface StartControlProps {
	// Plan shown, as last saved.
	readonly detail: SequencerPlanDetail
	// Whether an edit of the plan shown is not saved yet, which a run would not take.
	readonly saving: boolean
	// Shows a target of the plan in the editor, and a block of it when given.
	readonly onShowTarget: (targetId: string, blockId?: string) => void
	// Shows a section of the editor, and a field of it when given.
	readonly onShowSection: (section: PlanSection, field?: PlanField) => void
	// Makes the draft's start wait until a local time of the site (HH:mm), and shows it.
	readonly onWaitUntil: (notBefore: string) => void
	// Turns a step of the Start or the End on in the draft, and shows it.
	readonly onSetStep: (fix: PlanStepFix) => void
	// Shows the progress of the plan.
	readonly onShowProgress: () => void
	// Called once a start of the plan is accepted, with the run it started.
	readonly onStarted: (runId: string) => void
}

// Button of a remedy of a problem.
interface RemedyAction {
	readonly label: string
	readonly run: () => void
	// Whether the checks stay open after it, for a remedy made in place rather than somewhere it leads to.
	readonly stays?: boolean
}

// Margin a wait for Safety's safe time adds to it, in milliseconds: five minutes past its recovery.
const SAFE_WAIT_STEP = 300_000

// Each acknowledgement a start may need, given for this run only: the problem it answers and the words of its checkbox.
const ACKNOWLEDGEMENTS: Readonly<Record<SequencerAcknowledgement, { readonly code: SequencerIssue['code']; readonly label: string }>> = {
	noSafetySource: { code: 'noSafetySource', label: 'Run without a safety monitor or weather station' },
	sunUp: { code: 'sunUpOpening', label: 'Open the observatory in daylight for this run' },
}

// Returns the acknowledgement that answers a problem, if one does.
function acknowledgementOf(code: SequencerIssue['code']) {
	return (Object.keys(ACKNOWLEDGEMENTS) as SequencerAcknowledgement[]).find((each) => ACKNOWLEDGEMENTS[each].code === code)
}

// Report of a validation with what produced it and when (Unix milliseconds).
interface ReceivedReport {
	readonly report: SequencerValidationReport
	readonly source: ReportSource
	readonly at: number
}

// Delay before validating again after the devices, Safety, or the site changed, in milliseconds, so a burst of changes
// (Connect all) validates once.
const REVALIDATE_DELAY_MS = 1500

// Age of a report after which it is validated again on its own, in milliseconds (5 min), since what it found depends on
// the time too: a window closes, nothing is left to take tonight.
const REPORT_MAX_AGE_MS = 300_000

// The live verdict of the check of a plan with the active profile and site as a badge that opens the checks, and Start
// beside it: the saved plan is checked once shown, again when the Equipment Setup closes, since most remedies are made there, shortly after a
// device connects or disconnects, the mount parks or unparks, the dome, roof, or cover opens or closes, Safety arms or
// changes state, or the site changes, at once when an acknowledgement is given or taken back, when the tab is seen again,
// and every few minutes, so the report never says Ready about a world that changed. A start accepted is reported.
export function StartControl({ detail, saving, onShowTarget, onShowSection, onWaitUntil, onSetStep, onShowProgress, onStarted }: StartControlProps) {
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const { open: setupOpen } = useSnapshot(deviceState)
	const { arms } = useSnapshot(safetyState)
	const { windows } = useSnapshot(sequencerState)
	const zone = useActiveTimeZone()
	const [received, setReceived] = useState<ReceivedReport>()
	const [acknowledged, setAcknowledged] = useState<readonly SequencerAcknowledgement[]>([])
	const [error, setError] = useState<string>()
	const [checking, setChecking] = useState(false)
	const [starting, setStarting] = useState(false)
	// Whether the checks are shown under the badge.
	const [open, setOpen] = useState(false)
	const root = useRef<HTMLDivElement>(null)
	const setupWasOpen = useRef(setupOpen)
	// Why the plan cannot be checked nor started, in words; absent when it can.
	const blocked = !site ? 'Choose an observing site first' : saving ? 'The last edit of the plan is being saved' : undefined
	// What a check depends on beyond the plan: which devices are connected, whether the mount is parked, whether the dome or
	// roof and the cover are open, the state of each observatory Safety arms, and the site.
	const setup = activeSetup(profile)
	const setupMount = roleDevice(setup, 'MOUNT', watched)
	const setupDome = roleDevice(setup, 'DOME', watched)
	const setupCover = roleDevice(setup, 'COVER', watched)
	const parked = setupMount ? control.states.mount[setupMount.id]?.parked : undefined
	const dome = setupDome ? control.states.dome[setupDome.id] : undefined
	const world = JSON.stringify([
		watched.devices.map((device) => `${device.id}:${device.connected}`),
		parked,
		dome && [dome.parked, dome.shutterState],
		setupCover ? control.states.cover[setupCover.id]?.parked : undefined,
		Object.values(arms)
			.map((arm) => `${arm.armId}:${arm.state}`)
			.sort(),
		site?.name,
	])
	const refused = received !== undefined && received.report.errors.length > 0
	// Why Start is not offered: the plan cannot be checked, no verdict arrived yet, or the last one refuses it. Start goes
	// only beside a Ready verdict; while refused, Check again asks for a new one.
	const startBlocked = blocked ?? (received === undefined ? 'Checking the plan…' : refused ? 'Not ready: the badge beside it lists the problems' : undefined)
	const validateRef = useRef<() => void>(undefined)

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
			...(acknowledged.length > 0 && { acknowledgements: [...acknowledged] }),
		}
	}

	async function validate() {
		const body = request()
		if (!body) return
		setChecking(true)
		const answer = await validateRun(body)
		setChecking(false)
		if ('error' in answer) setError(answer.error)
		else {
			setError(undefined)
			setReceived({ report: answer.report, source: 'validate', at: Date.now() })
		}
	}

	validateRef.current = () => {
		if (!blocked) void validate()
	}

	async function start() {
		const body = request()
		if (!body) return
		setStarting(true)
		const answer = await startRun(body)
		setStarting(false)
		if ('report' in answer) {
			setError(undefined)
			setReceived({ report: answer.report, source: 'start', at: Date.now() })
			// A start refused says why at once.
			setOpen(true)
		} else if ('error' in answer) {
			setError(answer.error)
			setOpen(true)
		} else {
			setError(undefined)
			setReceived(undefined)
			setOpen(false)
			onStarted(answer.runId)
		}
	}

	// Validates the saved plan once it is shown, and again shortly after what it depends on changed.
	useEffect(() => {
		if (blocked) return undefined
		const timer = setTimeout(() => void validate(), received ? REVALIDATE_DELAY_MS : 0)
		return () => clearTimeout(timer)
	}, [blocked === undefined, world])

	// Validates again at once when the operator gives or takes back an acknowledgement, which only the check can answer.
	useEffect(() => {
		if (blocked || received === undefined) return
		void validate()
	}, [acknowledged])

	// Validates again once the Equipment Setup closes, where most remedies are made.
	useEffect(() => {
		if (setupWasOpen.current && !setupOpen && !blocked) void validate()
		setupWasOpen.current = setupOpen
	}, [setupOpen])

	// Validates again when the tab is seen again and every few minutes, since time alone changes what a report finds.
	useEffect(() => {
		const seen = () => document.visibilityState === 'visible' && validateRef.current?.()
		const timer = setInterval(() => validateRef.current?.(), REPORT_MAX_AGE_MS)
		document.addEventListener('visibilitychange', seen)
		return () => {
			document.removeEventListener('visibilitychange', seen)
			clearInterval(timer)
		}
	}, [])

	// Start of the first stretch a run would image tonight, Unix milliseconds, which a start that opens in daylight can wait
	// for; absent when none is imaged or the windows are not known.
	const firstWindow = windows[detail.plan.id]?.targets.find((night) => night.scheduled)?.scheduled?.start

	// Whether every device not ready is only disconnected, which connecting the setup answers without the Equipment Setup.
	const disconnectedOnly = (received?.report.errors ?? []).filter((issue) => issue.code === 'roleMissing').every((issue) => issue.message.endsWith('is not connected'))

	// Remedy of a wait until an instant (Unix milliseconds) of the site's day, said with why: the wait to set, or, once the plan
	// as saved already waits until then, the way to it.
	function waitActions(time: number, why: string): RemedyAction[] {
		const clock = formatClockTime(time, zone)
		if (detail.plan.start.waitUntil?.notBefore === clock) return [{ label: 'Show the wait', run: () => onShowSection('start', 'wait') }]
		return [{ label: `Wait until ${clock}${why}`, run: () => onWaitUntil(clock) }]
	}

	// Buttons of the remedies of a problem: a change of the draft that answers it (then shown, to be saved), the places it is
	// made, the part of the plan it is about, or checking again.
	function remedyActions(issue: SequencerIssue): readonly RemedyAction[] {
		const mount = roleDevice(activeSetup(profile), 'MOUNT', watched)
		const openMount = mount ? [{ label: 'Open the mount', run: () => navigate(routeState, { workspace: 'equipment', device: mount.id }) }] : []
		const openSafety = { label: 'Open Safety', run: () => navigate(routeState, { workspace: 'tools', tool: 'safety' }) }

		switch (issue.code) {
			case 'stale':
				return [{ label: 'Check again', run: () => void validate(), stays: true }]
			case 'roleMissing':
				return [...(disconnectedOnly ? [{ label: 'Connect them', run: () => void switchSetup(deviceState, activeSetup(profile), true), stays: true }] : []), { label: 'Open the Equipment Setup', run: () => openEquipmentSetup(deviceState) }]
			case 'noTemperatureSource':
			case 'filtersWithoutOffsets':
			case 'noMainFocalLength':
				return [{ label: 'Open the Equipment Setup', run: () => openEquipmentSetup(deviceState, 'relations') }]
			case 'siteMismatch':
				return openMount
			case 'mountParked':
				return [{ label: 'Unpark it in the start', run: () => onSetStep({ section: 'start', field: 'unpark' }) }, ...openMount]
			case 'roofClosed':
				return [{ label: 'Open it in the start', run: () => onSetStep({ section: 'start', field: 'openDome' }) }]
			case 'sunUpOpening':
				return firstWindow === undefined ? [{ label: 'Show the wait', run: () => onShowSection('start', 'wait') }] : waitActions(firstWindow, ', the first window')
			case 'roofLeftOpen':
				return [{ label: 'Close it in the end', run: () => onSetStep({ section: 'end', field: 'closeDome' }) }]
			case 'coverLeftOpen':
				return [{ label: 'Close it in the end', run: () => onSetStep({ section: 'end', field: 'closeCover' }) }]
			case 'mountLeftUnparked':
				return [{ label: 'Park it in the end', run: () => onSetStep({ section: 'end', field: 'park' }) }]
			case 'cameraLeftCold':
				return [{ label: 'Warm it in the end', run: () => onSetStep({ section: 'end', field: 'warm' }) }]
			case 'flatsFilterMissing':
				return [{ label: 'Show the end', run: () => onShowSection('end') }]
			case 'safetyNotArmed':
				return [openSafety]
			case 'observatoryUnsafe': {
				// SAFE_WAIT_STEP past Safety's safe time, to the minute, as a wait of the start that opens only after it.
				const wait = issue.until === undefined ? undefined : Math.ceil((issue.until + SAFE_WAIT_STEP) / 60_000) * 60_000
				return [...(wait === undefined ? [] : waitActions(wait, `, at least ${SAFE_WAIT_STEP / 60_000} min after it reads safe`)), openSafety]
			}
			case 'flipMonitorDisabled':
				return [{ label: 'Open Meridian Flip', run: () => navigate(routeState, { workspace: 'tools', tool: 'meridian-flip' }) }]
			case 'solverUnusable':
				return [{ label: 'Open the quad indexes', run: () => navigate(routeState, { workspace: 'settings', section: 'external-tools', tool: 'nebulosa' }) }]
			case 'nothingToDo':
				return [{ label: 'Show the progress', run: onShowProgress }]
			case 'ditherWithoutGuiding':
			case 'ditherWhileGuiding':
				return [{ label: 'Show the dither', run: () => onShowSection('dither') }]
		}
		return issue.targetId === undefined ? [] : [{ label: issue.blockId === undefined ? 'Show the target' : 'Show the block', run: () => onShowTarget(issue.targetId!, issue.blockId) }]
	}

	useLightDismiss(open, root, () => setOpen(false))

	const problems = received?.report.errors.length ?? 0
	const warnings = received?.report.warnings.length ?? 0
	// Verdict of the badge: what the last check found, or why there is none.
	const verdict: { readonly tone: 'muted' | 'neutral' | 'danger' | 'success'; readonly label: string } =
		blocked !== undefined
			? { tone: 'muted', label: 'Not checked' }
			: received === undefined
				? { tone: 'muted', label: 'Checking' }
				: refused
					? { tone: 'danger', label: `Not ready · ${problems} ${problems === 1 ? 'problem' : 'problems'}` }
					: { tone: 'success', label: warnings > 0 ? `Ready · ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : 'Ready' }

	// The remedies of a problem, each closing the checks once it led somewhere else.
	function remedies(issue: SequencerIssue): readonly RemedyAction[] {
		return remedyActions(issue).map((action) => ({
			label: action.label,
			run: () => {
				if (!action.stays) setOpen(false)
				action.run()
			},
		}))
	}

	return (
		<div ref={root} className="relative flex flex-none items-center gap-2">
			<button type="button" title={`${blocked ?? verdict.label}. Show the checks of the plan`} onClick={() => setOpen(!open)} className="flex cursor-pointer items-center rounded-full border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
				<StatusBadge tone={saving && received ? 'neutral' : verdict.tone} label={verdict.label} />
			</button>
			<Button variant="primary" disabled={starting || startBlocked !== undefined} title={startBlocked} onClick={() => void start()}>
				Start
			</Button>
			{open && (
				<div className="absolute top-full right-0 z-30 mt-1 flex max-h-[70vh] w-104 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto rounded-md border border-line-100 bg-base-200 p-3 text-sm text-ink-200 shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
					<DataList>
						<DataRow label="Profile">{profile.name}</DataRow>
						<DataRow label="Site">{site?.name ?? 'None'}</DataRow>
					</DataList>
					{!site && <Alert tone="warning">Choose an observing site in the top bar.</Alert>}
					<ValidationReport
						received={received}
						checking={checking}
						zone={zone}
						saving={saving}
						acknowledged={acknowledged}
						onAcknowledge={(acknowledgement, on) => setAcknowledged(on ? [...new Set([...acknowledged, acknowledgement])] : acknowledged.filter((each) => each !== acknowledgement))}
						remedyActions={remedies}
					>
						{error && <Alert tone="danger">{error}</Alert>}
					</ValidationReport>
					<div>
						<Button variant="secondary" disabled={blocked !== undefined || checking} title={blocked ?? (checking ? 'Checking the plan' : undefined)} onClick={() => void validate()}>
							Check again
						</Button>
					</div>
				</div>
			)}
		</div>
	)
}

interface ValidationReportProps {
	// Latest report and what produced it; absent before the first check answered.
	readonly received?: ReceivedReport
	// Whether a check is under way.
	readonly checking: boolean
	// IANA zone the time of the report is shown in.
	readonly zone: string
	// Whether an edit of the plan is not saved yet, so the verdict is that of the plan as last saved.
	readonly saving: boolean
	// Acknowledgements the operator gave for this run.
	readonly acknowledged: readonly SequencerAcknowledgement[]
	readonly onAcknowledge: (acknowledgement: SequencerAcknowledgement, on: boolean) => void
	// Button of the remedy of a problem, when it has one.
	readonly remedyActions: (issue: SequencerIssue) => readonly RemedyAction[]
	// Notes of the start under the verdict, such as why it failed.
	readonly children?: ReactNode
}

// A problem of a report as shown: one issue, or the devices of the setup that are not ready, gathered into one.
interface ShownIssue {
	readonly issue: SequencerIssue
	readonly error: boolean
	// Lines of the devices gathered in this item, said instead of its message, when several issues share its cause.
	readonly gathered?: readonly string[]
}

// Returns the problems of a report as shown, errors first: the devices of the setup that are missing or not connected
// gathered into one item, since one visit to the Equipment Setup remedies them all.
function shownIssues(report: SequencerValidationReport): ShownIssue[] {
	const devices = report.errors.filter((issue) => issue.code === 'roleMissing')
	const others = report.errors.filter((issue) => issue.code !== 'roleMissing')
	const gathered: ShownIssue[] = devices.length > 1 ? [{ issue: { code: 'roleMissing', message: '' }, error: true, gathered: deviceLines(devices.map((issue) => issue.message)) }] : devices.map((issue) => ({ issue, error: true }))
	return [...gathered, ...others.map((issue) => ({ issue, error: true })), ...report.warnings.map((issue) => ({ issue, error: false }))]
}

// Live verdict of the checks of a plan: its word as a badge (Ready, Not ready, or Refused after a Start) with the time it
// came, and Start beside it; the notes of the start; then one alert per problem, which refuses a start, or warning, which
// does not, each with the buttons of its remedy (its remedy in words only when no button answers it) and the
// acknowledgement it asks for, the devices not ready gathered into one; and the acknowledgements given, so they can be
// taken back.
export function ValidationReport({ received, checking, zone, saving, acknowledged, onAcknowledge, remedyActions, children }: ValidationReportProps) {
	const report = received?.report
	const ready = report !== undefined && report.errors.length === 0
	const issues = report ? shownIssues(report) : []
	// Acknowledgements given, whose problems left the report: each still shown, so it can be taken back.
	const accepted = report?.acknowledgements.filter((each) => acknowledged.includes(each) && !issues.some(({ issue }) => issue.code === ACKNOWLEDGEMENTS[each].code)) ?? []

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2">
				{received ? <StatusBadge tone={saving ? 'neutral' : ready ? 'success' : 'danger'} label={ready ? 'Ready' : received.source === 'start' ? 'Refused' : 'Not ready'} /> : <StatusBadge tone="muted" label="Checking" />}
				{received && <span className="text-xs text-ink-300 tabular-nums">{checking ? 'Checking…' : formatClockTime(received.at, zone)}</span>}
			</div>
			{children}
			{issues.map(({ issue, error, gathered }, index) => {
				const buttons = remedyActions(issue)
				const acknowledgement = acknowledgementOf(issue.code)
				const asks = acknowledgement !== undefined && report?.acknowledgements.includes(acknowledgement)
				return (
					<Alert
						key={`${issue.code}-${index}`}
						tone={error ? 'danger' : 'warning'}
						actions={
							(buttons.length > 0 || asks) && (
								<>
									{buttons.map((action) => (
										<LinkButton key={action.label} onClick={action.run}>
											{action.label}
										</LinkButton>
									))}
									{asks && <Checkbox label={ACKNOWLEDGEMENTS[acknowledgement].label} checked={acknowledged.includes(acknowledgement)} onChange={(on) => onAcknowledge(acknowledgement, on)} />}
								</>
							)
						}
					>
						{gathered ? gathered.map((line) => <div key={line}>{line}</div>) : issue.message}
						{issue.until !== undefined && <span className="tabular-nums">{`; safe at ${formatClockTime(issue.until, zone)}`}</span>}
						{issue.remedy && buttons.length === 0 && !asks && <div className="text-ink-300">{issue.remedy}</div>}
					</Alert>
				)
			})}
			{accepted.map((acknowledgement) => (
				<Alert key={acknowledgement}>
					<Checkbox label={ACKNOWLEDGEMENTS[acknowledgement].label} checked onChange={(on) => onAcknowledge(acknowledgement, on)} />
				</Alert>
			))}
		</div>
	)
}
