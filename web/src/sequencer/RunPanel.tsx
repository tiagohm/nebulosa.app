import type { SequencerAcknowledgement, SequencerIssue, SequencerOpened, SequencerPlan, SequencerPlanDetail, SequencerRunRecord, SequencerRunSnapshot, SequencerValidationReport } from 'api'
import { cn } from 'cn'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { deviceState, openEquipmentSetup, roleDevice, switchSetup } from '../equipment/equipment'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatSpan, formatTimeUntil, formatZonedDateTime } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { navigate, routeState } from '../shell/route'
import { safetyState } from '../tools/safety/safety'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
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
import { NightTimeline, type TimelineLane } from './NightTimeline'
import { endStepsOf, leftOpen, overheadTitle, startStepsOf, sunUpOpening } from './plan'
import type { PlanField, PlanSection, PlanStepFix } from './PlanEditor'
import { activeRuns, deviceLines, doesStep, formatNightDuration, GUIDING_LABELS, isLive, latestRunOf, OUTCOME_LABELS, OUTCOME_TONES, type ReportSource, reportHeading, RUN_STATE_LABELS, RUN_STATE_TONES, runBadge, sequencerState, STEP_WORDS, startRun, stopRun, validateRun, clearHistory } from './sequencer'
import { startRelations } from './start'

// Run panel of the Sequencer, the controls of the runs: before a run, the profile and the site it starts with (the active
// ones of the tab), Tonight (what a run started now would do: the night as a timeline, unless the editor beside it draws
// it already, its start, warned when it would open the observatory with the Sun up, each target when a run would image
// it, in plan order, or that it is not reached, its end, and about when), and the live verdict of the checks of the plan,
// headed by what produced it and when, with Start under it, then each problem with a button to its remedy or to the part
// of the plan it is about, the devices not ready gathered into one, and the acknowledgement it asks for; a start accepted
// shows the run. While the plan runs: what it does (waiting, running, ending), its step with the time a wait has left,
// block, and guiding, and Stop, which says what each way of stopping leaves behind, unless the Progress view beside the
// panel reports them, then Tonight with the target taken now or next and how the ones left ended, and the log. The report
// of the plan's runs is the Progress view's; the runs of other plans going on show here whole, a selector choosing among
// them, so a plan of another setup can start while they go on, and the history of the plan's runs after them, each opening
// its report, which can be cleared. A run is the server's: closing the tab changes nothing. Times are those of the active
// site's zone.

interface RunPanelProps {
	// Plan shown, as last saved; absent while none is.
	readonly detail?: SequencerPlanDetail
	// Whether an edit of the plan shown is not saved yet, which a run would not take.
	readonly saving: boolean
	// Whether Tonight draws the night as a timeline; false while the editor beside it draws it.
	readonly timeline: boolean
	// Run whose report the Progress view shows, marked in the history; absent while Progress is not shown.
	readonly shownRunId?: string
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
	// Shows the report of a run of the history in the Progress view.
	readonly onOpenRun: (runId: string) => void
	// Whether the Progress view beside the panel reports the run of the plan, with its Stop, so the panel does not repeat it.
	readonly reported: boolean
	// Called once a start of the plan is accepted.
	readonly onStarted: () => void
}

// Run panel.
export function RunPanel({ detail, saving, timeline, shownRunId, onShowTarget, onShowSection, onWaitUntil, onSetStep, onShowProgress, onOpenRun, reported, onStarted }: RunPanelProps) {
	const state = useSnapshot(sequencerState)
	const active = activeRuns(state)
	// Run of the plan shown going on.
	const latest = detail && latestRunOf(state, detail.plan.id)
	const ofPlan = latest?.endedAt === undefined ? latest : undefined
	// Runs of other plans going on, any of which the selector shows below the plan's own.
	const others = active.filter((run) => run.runId !== ofPlan?.runId)
	const [chosen, setChosen] = useState<string>()
	const other = others.find((run) => run.runId === chosen) ?? others.at(0)

	return (
		<div className="flex flex-col gap-4 p-4 text-sm text-ink-200">
			{ofPlan && detail ? (
				<LiveRun run={ofPlan} detail={detail} timeline={timeline} reported={reported} />
			) : detail ? (
				// Keyed by the plan and its revision, so a report and an acknowledgement never outlive the plan they were for.
				<StartForm key={`${detail.plan.id}:${detail.revision}`} detail={detail} saving={saving} timeline={timeline} onShowTarget={onShowTarget} onShowSection={onShowSection} onWaitUntil={onWaitUntil} onSetStep={onSetStep} onShowProgress={onShowProgress} onStarted={onStarted} />
			) : state.loaded ? (
				<p className="m-0">Choose or create a plan.</p>
			) : undefined}
			{other && (
				<div className="flex flex-col gap-3 border-t border-line-100 pt-4">
					{others.length > 1 ? <Select label="Other runs" options={others.map((run) => run.runId)} value={other.runId} format={(runId) => runLabel(state.runs[runId])} onChange={setChosen} /> : <SectionHeading>Other run</SectionHeading>}
					<RunMonitor run={other} plan={state.details[other.planId]?.plan} />
				</div>
			)}
			<History planId={detail?.plan.id} planName={detail?.plan.name} shownRunId={shownRunId} onOpenRun={onOpenRun} />
		</div>
	)
}

// Name of a run in the selector: its plan and what it does.
function runLabel(run: SequencerRunSnapshot | undefined) {
	return run ? `${run.planName} · ${runBadge(run).label}` : 'Run'
}

interface StartFormProps {
	readonly detail: SequencerPlanDetail
	readonly saving: boolean
	readonly timeline: boolean
	readonly onShowTarget: (targetId: string, blockId?: string) => void
	readonly onShowSection: (section: PlanSection, field?: PlanField) => void
	readonly onWaitUntil: (notBefore: string) => void
	readonly onSetStep: (fix: PlanStepFix) => void
	readonly onShowProgress: () => void
	readonly onStarted: () => void
}

// Button of a remedy of a problem.
interface RemedyAction {
	readonly label: string
	readonly run: () => void
}

// Margin a wait for Safety's safe time adds to it, in milliseconds: five minutes past its recovery.
const SAFE_WAIT_STEP = 300_000

// Words of what a run left opened or changed, as its report says them.
const LEFT_WORDS: Readonly<Record<SequencerOpened, string>> = { dome: 'Dome or roof open', cover: 'Cover open', mount: 'Mount unparked', camera: 'Camera cooled' }

// Each acknowledgement a start may need, given for this run only: the problem it answers, the words of its checkbox, and
// what it accepts, said once it is given and the problem left the report.
const ACKNOWLEDGEMENTS: Readonly<Record<SequencerAcknowledgement, { readonly code: SequencerIssue['code']; readonly label: string; readonly accepted: string }>> = {
	noSafetySource: { code: 'noSafetySource', label: 'Run without a safety monitor or weather station', accepted: 'Runs without a safety monitor or weather station' },
	sunUp: { code: 'sunUpOpening', label: 'Open the observatory in daylight for this run', accepted: 'Opens the observatory with the Sun up' },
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

// The live verdict of the check of a plan with the active profile and site, and Start beside it, then Tonight: the saved
// plan is checked once shown, again when the Equipment Setup closes, since most remedies are made there, shortly after a
// device connects or disconnects, the mount parks or unparks, the dome, roof, or cover opens or closes, Safety arms or
// changes state, or the site changes, at once when an acknowledgement is given or taken back, when the tab is seen again,
// and every few minutes, so the report never says Ready about a world that changed. A start accepted is reported.
function StartForm({ detail, saving, timeline, onShowTarget, onShowSection, onWaitUntil, onSetStep, onShowProgress, onStarted }: StartFormProps) {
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
	const startBlocked = blocked ?? (received === undefined ? 'Checking the plan…' : refused ? 'Not ready: fix the problems below, then check again' : undefined)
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
		} else if ('error' in answer) setError(answer.error)
		else {
			setError(undefined)
			setReceived(undefined)
			onStarted()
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
				return [{ label: 'Check again', run: () => void validate() }]
			case 'roleMissing':
				return [...(disconnectedOnly ? [{ label: 'Connect them', run: () => void switchSetup(deviceState, activeSetup(profile), true) }] : []), { label: 'Open the Equipment Setup', run: () => openEquipmentSetup(deviceState) }]
			case 'noTemperatureSource':
			case 'filtersWithoutOffsets':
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

	return (
		<div className="flex flex-col gap-4">
			<DataList>
				<DataRow label="Profile">{profile.name}</DataRow>
				<DataRow label="Site">{site?.name ?? 'None'}</DataRow>
			</DataList>
			{!site && <Notice warning>Choose an observing site in the top bar: the windows of the targets depend on it.</Notice>}
			<ValidationReport
				received={received}
				checking={checking}
				zone={zone}
				saving={saving}
				acknowledged={acknowledged}
				onAcknowledge={(acknowledgement, on) => setAcknowledged(on ? [...new Set([...acknowledged, acknowledgement])] : acknowledged.filter((each) => each !== acknowledgement))}
				remedyActions={remedyActions}
				actions={
					<div className="flex flex-wrap gap-2">
						{refused && !blocked && (
							<Button variant="secondary" disabled={checking} onClick={() => void validate()}>
								Check again
							</Button>
						)}
						<Button variant="primary" onClick={() => void start()} disabled={starting || startBlocked !== undefined} title={startBlocked}>
							Start
						</Button>
					</div>
				}
			>
				{error && <Notice error>{error}</Notice>}
			</ValidationReport>
			<Tonight detail={detail} zone={zone} timeline={timeline} heading={saving ? 'Tonight, as last saved' : 'Tonight'} />
		</div>
	)
}

interface TonightProps {
	readonly detail: SequencerPlanDetail
	// IANA zone the times are shown in.
	readonly zone: string
	// Whether the night is drawn as a timeline above the words.
	readonly timeline: boolean
	// Heading of the section, which says when the plan shown is not the one saved.
	readonly heading?: string
	// Run of the plan going on, which marks the target it takes or waits for, and the ones it left.
	readonly run?: SequencerRunSnapshot
}

// What a run of the saved plan does tonight, in the order it does it: the night as a timeline, then its start, with the
// wait for the night (or for its first target when it opens nothing and waits for nothing), warned when it would open the
// observatory with the Sun up, each enabled target with when the run would image it, the targets taken in plan order, and
// the time it still needs with the overhead of its frames, or that the targets before it fill its window (or, during a
// run, the one taken now or next and how the run left the others), and its end, after the last target imaged. Built from
// the windows of the active site; absent until they are known.
function Tonight({ detail, zone, timeline, heading = 'Tonight', run }: TonightProps) {
	const { windows } = useSnapshot(sequencerState)
	const now = useNow(true, 60_000)
	const night = windows[detail.plan.id]
	if (!night) return null
	const { plan } = detail
	const start = startStepsOf(plan, night.startAt === undefined ? undefined : `Wait until ${formatClockTime(night.startAt, zone)}`)
	const end = endStepsOf(plan)
	// What the start opens or changes that the end leaves so until Safety or the operator undoes it.
	const left = leftOpen(plan)
	const opening = run ? undefined : sunUpOpening(plan.start, night, now)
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
			<SectionHeading>{heading}</SectionHeading>
			{timeline && <NightTimeline windows={night} lanes={lanes} zone={zone} now={now} startAt={night.startAt} />}
			<ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm leading-5 text-pretty tabular-nums">
				<li>
					<span className="text-ink-300">Start · </span>
					<span className="text-ink-200">{startText}</span>
				</li>
				{opening !== undefined && <li className={TONE_TEXT.warning}>Opens the observatory at {formatClockTime(opening, zone)}, with the Sun up</li>}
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
												? `Not reached: the targets before it fill its window, ${formatSpan(window.start, window.end, zone)}`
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
					{left.length > 0 && <span className={TONE_TEXT.warning}>{`, and ${left.join(', ')}`}</span>}
				</li>
			</ul>
			<p className="m-0 text-xs leading-4 text-pretty text-ink-300">{`Times include ${night.overhead} s per frame and each target's arrival.`}</p>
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
	// Start, and Check again while refused, beside the verdict, so they stay in sight above a long list of problems.
	readonly actions: ReactNode
	// Notes of the start under the verdict, such as why it failed.
	readonly children?: ReactNode
}

// A problem of a report as shown: one issue, or the devices of the setup that are not ready, gathered under one remedy.
interface ShownIssue {
	readonly issue: SequencerIssue
	readonly error: boolean
	// Messages of the devices gathered in this item, when several issues share its cause and remedy.
	readonly gathered?: readonly string[]
}

// Returns the problems of a report as shown, errors first: the devices of the setup that are missing or not connected
// gathered into one item, since one visit to the Equipment Setup remedies them all.
function shownIssues(report: SequencerValidationReport): ShownIssue[] {
	const devices = report.errors.filter((issue) => issue.code === 'roleMissing')
	const others = report.errors.filter((issue) => issue.code !== 'roleMissing')
	const gathered: ShownIssue[] =
		devices.length > 1 ? [{ issue: { code: 'roleMissing', message: `${devices.length} devices of the setup are not ready`, remedy: 'Connect them, or assign them in the Equipment Setup' }, error: true, gathered: deviceLines(devices.map((issue) => issue.message)) }] : devices.map((issue) => ({ issue, error: true }))
	return [...gathered, ...others.map((issue) => ({ issue, error: true })), ...report.warnings.map((issue) => ({ issue, error: false }))]
}

// Live verdict of the checks of a plan: its word as a headline (Ready, Not ready, or Refused after a Start) with Start
// beside it, then what produced it, when, and how many problems it found, or that it is checking; the notes of the start;
// then the problems, which refuse a start, and the warnings, which do not, each group under its heading, each with its
// remedy and its buttons, the devices not ready gathered into one; and the acknowledgements a start needs.
export function ValidationReport({ received, checking, zone, saving, acknowledged, onAcknowledge, remedyActions, actions, children }: ValidationReportProps) {
	const report = received?.report
	const ready = report !== undefined && report.errors.length === 0
	const issues = report ? shownIssues(report) : []
	// Acknowledgements given, whose problems left the report: each still shown, so it can be taken back.
	const accepted = report?.acknowledgements.filter((each) => acknowledged.includes(each) && !issues.some(({ issue }) => issue.code === ACKNOWLEDGEMENTS[each].code)) ?? []

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-col gap-0.5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className={cn('text-base leading-6 font-semibold', report && received ? TONE_TEXT[saving ? 'neutral' : ready ? 'success' : 'danger'] : 'text-ink-300')}>
						{report && received ? (saving ? `${ready ? 'Ready' : 'Not ready'} as last saved` : ready ? 'Ready' : received.source === 'start' ? 'Refused' : 'Not ready') : 'Checking…'}
					</span>
					{actions}
				</div>
				{report && received && (
					<span className="text-sm text-ink-200 tabular-nums">
						{reportHeading({ errors: issues.filter((each) => each.error).length, warnings: issues.filter((each) => !each.error).length }, received.source, formatClockTime(received.at, zone))}
						{checking && ' · checking again…'}
					</span>
				)}
			</div>
			{children}
			{(issues.length > 0 || accepted.length > 0) && (
				<ul className="m-0 flex list-none flex-col gap-2 p-0">
					{issues.map(({ issue, error, gathered }, index) => {
						const actions = remedyActions(issue)
						const acknowledgement = acknowledgementOf(issue.code)
						// The first problem and the first warning open their group with its heading.
						const opens = index === 0 || issues[index - 1].error !== error
						return (
							<li key={`${issue.code}-${index}`} className="flex flex-col gap-0.5 text-sm leading-5">
								{opens && <span className={cn('font-medium', error ? TONE_TEXT.danger : TONE_TEXT.warning)}>{error ? 'Problems: the start is refused' : 'Warnings: the start is allowed'}</span>}
								<span className="text-ink-100">{issue.message}</span>
								{gathered && (
									<ul className="m-0 flex list-none flex-col p-0 pl-3 text-ink-200">
										{gathered.map((message) => (
											<li key={message} className="text-balance">
												{message}
											</li>
										))}
									</ul>
								)}
								{(issue.remedy || actions.length > 0) && (
									<span className="flex flex-wrap items-baseline gap-x-2 text-ink-300">
										{issue.remedy && <span>{issue.remedy}</span>}
										{issue.until !== undefined && <span className="tabular-nums">{`Safe at ${formatClockTime(issue.until, zone)} if the conditions hold`}</span>}
										{actions.map((action) => (
											<LinkButton key={action.label} className="text-ink-100 underline" onClick={action.run}>
												{action.label}
											</LinkButton>
										))}
									</span>
								)}
								{acknowledgement && report?.acknowledgements.includes(acknowledgement) && <Checkbox label={ACKNOWLEDGEMENTS[acknowledgement].label} checked={acknowledged.includes(acknowledgement)} onChange={(on) => onAcknowledge(acknowledgement, on)} />}
							</li>
						)
					})}
					{accepted.map((acknowledgement) => (
						<li key={acknowledgement} className="flex flex-col gap-0.5 text-sm leading-5">
							<span className="text-ink-100">
								<span className="font-medium text-ink-200">Acknowledged for this run</span> · {ACKNOWLEDGEMENTS[acknowledgement].accepted}
							</span>
							<Checkbox label={ACKNOWLEDGEMENTS[acknowledgement].label} checked onChange={(on) => onAcknowledge(acknowledgement, on)} />
						</li>
					))}
				</ul>
			)}
		</div>
	)
}

interface LiveRunProps {
	readonly run: SequencerRunSnapshot
	readonly detail: SequencerPlanDetail
	readonly timeline: boolean
	// Whether the Progress view beside the panel reports the run with its Stop, which the panel then leaves out.
	readonly reported: boolean
}

// Controls of a run of the plan shown going on: what it does, its step (a wait with the time left), block, and guiding,
// and Stop, unless the Progress view beside the panel reports them, then Tonight with the target it takes or waits for,
// and its log. The Progress view reports it in full.
function LiveRun({ run, detail, timeline, reported }: LiveRunProps) {
	const zone = useActiveTimeZone()
	const now = useNow(run.step?.kind === 'wait', 30_000)
	const { step, block } = run
	const badge = runBadge(run)

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-2">
				<div className="flex items-center gap-2">
					<span className="font-medium text-ink-100">{run.planName}</span>
					<StatusBadge tone={badge.tone} label={badge.label} />
				</div>
				{!reported && (
					<>
						<DataList>
							{step && <DataRow label="Step">{step.until !== undefined ? `${step.description} until ${formatClockTime(step.until, zone)}${step.kind === 'wait' ? `, ${formatTimeUntil(step.until, now)}` : ''}` : step.description}</DataRow>}
							{block && (
								<DataRow label="Block">
									{block.acquired} of {block.count} · {block.filter ?? 'No filter'} {block.exposure} s
								</DataRow>
							)}
							<DataRow label="Guiding" tone={run.guiding === 'lost' ? 'warning' : undefined}>
								{GUIDING_LABELS[run.guiding]}
							</DataRow>
						</DataList>
						<StopRunButton run={run} />
					</>
				)}
			</div>
			<Tonight detail={detail} zone={zone} timeline={timeline} run={run} />
			<RunLog entries={run.log} zone={zone} />
		</div>
	)
}

interface RunMonitorProps {
	readonly run: SequencerRunSnapshot
	// Plan the run started from, when the tab read it, which says what follows a wait.
	readonly plan?: SequencerPlan
}

// Monitor of a run of another plan: its plan and what it does, the report of what it does, Stop, and its log.
function RunMonitor({ run, plan }: RunMonitorProps) {
	const zone = useActiveTimeZone()
	const badge = runBadge(run)

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<span className="font-medium text-ink-100">{run.planName}</span>
				<StatusBadge tone={badge.tone} label={badge.label} />
			</div>
			<RunReport run={run} zone={zone} plan={plan} />
			{run.endedAt === undefined && <StopRunButton run={run} />}
			<RunLog entries={run.log} zone={zone} />
		</div>
	)
}

// Entries of a log shown before Show all, newest first: enough for the last steps without a scroll inside the panel's.
const LOG_SHOWN = 10

// Entries of a log, newest first, each warning and error led by its word, the latest LOG_SHOWN until Show all; a note
// while it holds none.
function RunLog({ entries, zone, heading = 'Log', empty = 'Nothing logged yet.' }: { readonly entries: readonly SequencerRunSnapshot['log'][number][]; readonly zone: string; readonly heading?: string; readonly empty?: string }) {
	const [all, setAll] = useState(false)
	const shown = all ? entries.toReversed() : entries.slice(-LOG_SHOWN).toReversed()

	return (
		<div className="flex flex-col gap-1">
			<SectionHeading>{heading}</SectionHeading>
			{entries.length === 0 ? (
				<Notice>{empty}</Notice>
			) : (
				<ol className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs leading-4 tabular-nums">
					{shown.map((entry, index) => (
						<li key={`${entry.at}-${index}`} className="text-ink-200">
							<span className="text-ink-300">{formatClockTime(entry.at, zone, { seconds: true })}</span> {entry.level !== 'info' && <span className={cn('font-medium', entry.level === 'error' ? TONE_TEXT.danger : TONE_TEXT.warning)}>{entry.level === 'error' ? 'Error' : 'Warning'}</span>} {entry.message}
						</li>
					))}
				</ol>
			)}
			{entries.length > LOG_SHOWN && (
				<LinkButton className="self-start text-sm text-ink-100 underline" onClick={() => setAll(!all)}>
					{all ? 'Show the latest' : `Show all ${entries.length}`}
				</LinkButton>
			)}
		</div>
	)
}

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
	const names = new Map(summary?.targets.map((each) => [each.targetId, each.name]))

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
				{live.reason && <p className="m-0 text-sm leading-5 text-pretty text-ink-200">{live.reason}</p>}
			</div>
		)
	}

	const seconds = summary?.targets.reduce((sum, each) => sum + each.seconds, 0) ?? 0
	// Warnings and errors of the log, those the failures already tell left out.
	const reasons = summary?.failures.map((failure) => failure.reason) ?? []
	const problems = (run.log ?? []).filter((entry) => entry.level !== 'info' && !reasons.some((reason) => entry.message.includes(reason)))
	// The night in one sentence: how and when it ended, after how long, and what it got; then why, as the run says it.
	const verdict = `${RUN_STATE_LABELS[run.state]}${run.endedAt === undefined ? '' : ` at ${formatClockTime(run.endedAt, zone)}, after ${formatNightDuration((run.endedAt - run.startedAt) / 1000)}`}, with ${summary === undefined || summary.frames === 0 ? 'no frame' : `${summary.frames} ${summary.frames === 1 ? 'frame' : 'frames'} and ${formatNightDuration(seconds)} of exposure`}.${run.reason ? ` ${run.reason.replace(/\.?$/, '.')}` : ''}`

	return (
		<div className="flex flex-col gap-3">
			<p className="m-0 text-sm leading-5 text-pretty text-ink-100">{verdict}</p>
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
			{summary && summary.targets.length > 0 && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Targets</SectionHeading>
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
			{summary && summary.failures.length > 0 && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Failures</SectionHeading>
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
				</div>
			)}
			<RunLog entries={problems} zone={zone} heading="Warnings and errors" empty="None." />
		</div>
	)
}

interface StopRunButtonProps {
	readonly run: SequencerRunSnapshot
}

// Stop of a run going on, which asks how, one way per row with what it leaves behind: after the step in flight with the
// end of the plan (its own steps, when the plan it started with is known) or without it, or now; while the run waits,
// which any stop cuts at once, only with the end or leaving everything. Cancel stands apart.
export function StopRunButton({ run }: StopRunButtonProps) {
	const { details } = useSnapshot(sequencerState)
	const [stopping, setStopping] = useState(false)
	const [error, setError] = useState<string>()
	const detail = details[run.planId]
	const end = detail && detail.revision === run.planRevision ? endStepsOf(detail.plan) : undefined
	const waiting = run.step?.kind === 'wait'
	// What the end of the plan does, in words.
	const endText = end === undefined ? 'runs the end of the plan' : end.length === 0 ? 'ends, since the plan has no end steps' : end.map(doesStep).join(', ')

	async function stop(mode: 'afterStep' | 'now', runEnd: boolean) {
		setStopping(false)
		setError(await stopRun(run.runId, mode, runEnd))
	}

	return (
		<div className="flex flex-col gap-1">
			<div>
				<Button variant="secondary" className="text-danger" onClick={() => setStopping(true)} disabled={run.state === 'stopping'}>
					{run.state === 'stopping' ? 'Stopping' : 'Stop'}
				</Button>
			</div>
			{error && <Notice error>{error}</Notice>}
			<Modal open={stopping} onClose={() => setStopping(false)} title={`Stop ${run.planName}?`} className="max-w-xl">
				<div className="flex flex-col gap-3 text-sm leading-5 text-ink-200">
					{waiting ? (
						<div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 max-sm:grid-cols-1">
							<Button variant="primary" onClick={() => void stop('afterStep', true)}>
								Stop and run the end
							</Button>
							<p className="m-0">Cuts the wait, then {endText}.</p>
							<Button variant="secondary" className="text-danger" onClick={() => void stop('now', false)}>
								Stop and leave everything
							</Button>
							<p className="m-0">Cuts the wait and leaves the mount, the dome, and the camera as they are.</p>
						</div>
					) : (
						<div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 max-sm:grid-cols-1">
							<Button variant="primary" onClick={() => void stop('afterStep', true)}>
								Stop and run the end
							</Button>
							<p className="m-0">Finishes the current step, then {endText}.</p>
							<Button variant="secondary" onClick={() => void stop('afterStep', false)}>
								Stop without the end
							</Button>
							<p className="m-0">Finishes the current step and leaves the mount, the dome, and the camera as they are.</p>
							<Button variant="secondary" className="text-danger" onClick={() => void stop('now', false)}>
								Abort now
							</Button>
							<p className="m-0">Cuts the current step and leaves everything as it is: the mount unparked and the dome open if they were.</p>
						</div>
					)}
				</div>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => setStopping(false)}>
						Cancel
					</Button>
				</ModalActions>
			</Modal>
		</div>
	)
}

interface HistoryProps {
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
function History({ planId, planName, shownRunId, onOpenRun }: HistoryProps) {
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
		<div className="flex flex-col gap-1 border-t border-line-100 pt-4">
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
			{error && <Notice error>{error}</Notice>}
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
