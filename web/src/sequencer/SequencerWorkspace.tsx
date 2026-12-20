import type { SequencerNightWindows, SequencerPlan, SequencerProgressLoss } from 'api'
import { angularDistanceHaversine } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { downloadText } from '../download'
import { controlRuntime } from '../equipment-control/control'
import { setupDarkFilter } from '../equipment/darkfilter'
import { roleDevice } from '../equipment/equipment'
import { filterSlotName } from '../equipment/filterslots'
import { useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
import { activeProfile, activeSetup, deviceIdentity, exposureSettings, profileState } from '../profile/profile'
import { navigate, redirect, routeState, SEQUENCER_TABS, type SequencerTab, setLeaveGuard } from '../shell/route'
import { useMediaQuery } from '../shell/useMediaQuery'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { TabStrip } from '../ui/TabStrip'
import { DUPLICATE_SEPARATION, sequencerHandoff, takeSequencerIntent, takesHandedTarget } from './handoff'
import { clonePlan, duplicatePlan, exportPlanFile, insertTarget, newPlan, newTarget, removeTarget, windowKey } from './plan'
import { type PlanCamera, PlanEditor, type PlanEditorFocus, type PlanField, type PlanSection, type PlanStepFix } from './PlanEditor'
import { ProgressView } from './ProgressView'
import { StopRunButton } from './RunParts'
import { RunHistory } from './RunReport'
import { deletePlan, importPlan, lastRunOf, loadDraftWindows, loadPlan, loadWindows, runBadge, savePlan, sequencerState } from './sequencer'
import { dithersFromProfile, settingsFromProfile } from './settings'
import { StartControl } from './StartControl'

// Sequencer workspace, the builder of the plans: the plan shown is chosen in the header, beside how its running or last
// run does or did, and the header holds its tabs: Targets, the list of its targets beside the detail of the chosen one;
// Night, its start and its end beside what a run would do tonight; Settings, the plan, the settings of the tools, and
// the policies; and Progress, its frames, the report of its running or latest run, and the history of its runs. A plan
// that ran opens on its Progress. The header also creates, imports, duplicates, exports, and deletes plans, and carries
// the verdict of the checks of the plan with Start, the one primary button; a start accepted is followed in Tonight,
// where a run is watched, and while the plan runs the header offers Tonight and Stop instead. A problem of the checks
// asks the editor to show the part of the plan it is about, whatever tab holds it. The editor works
// on a draft saved by itself shortly after each edit, whose windows are computed again shortly after an edit changes what
// they depend on; a save that would drop frames already acquired names them first, keeping them undoing the edit, and
// leaving or closing the tab waits for the last edit to be saved. A run is the server's: leaving the workspace or closing
// the tab changes nothing of it.

// How a save of the draft went: saved, waiting for the loss of acquired frames to be answered, or refused (failed, or
// another tab saved first).
type SaveResult = 'saved' | 'progressReset' | 'refused'

// Words of each tab of a plan.
const TAB_LABELS: Readonly<Record<SequencerTab, string>> = { targets: 'Targets', night: 'Night', settings: 'Settings', progress: 'Progress' }

// Message of a save refused because another tab saved the plan first, whose version the editor then takes.
const CONFLICT_TEXT = 'Another tab saved this plan while you edited it: the editor shows its version, without your last edit.'

// Pause after the last edit before the windows of the draft are asked for, in milliseconds.
const DRAFT_WINDOWS_DELAY_MS = 600

// Pause after the last edit before the draft is saved, in milliseconds: long enough that typing a number saves it once.
const AUTOSAVE_DELAY_MS = 800

// Sequencer workspace.
export function SequencerWorkspace() {
	const state = useSnapshot(sequencerState)
	const { route } = useSnapshot(routeState)
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const planId = route.workspace === 'sequencer' ? (route.plan ?? state.plans[0]?.id) : undefined
	const detail = planId === undefined ? undefined : state.details[planId]
	const summary = state.plans.find((plan) => plan.id === planId)
	// Tab of the plan: the one its route names, else its progress once it ran, which leads with its latest run, else its
	// targets.
	const tab: SequencerTab = (route.workspace === 'sequencer' ? route.tab : undefined) ?? (planId !== undefined && lastRunOf(state, planId) ? 'progress' : 'targets')
	const [draft, setDraft] = useState<SequencerPlan>()
	// Saved plan the draft was taken from or last saved as, and its revision, which a save is checked against.
	const [base, setBase] = useState<{ readonly plan: SequencerPlan; readonly revision: number }>()
	// Target another tool handed over and the editor added, with the target of the plan it is within 1′ of, which the notice
	// offers to undo.
	const [added, setAdded] = useState<{ readonly planId: string; readonly targetId: string; readonly name: string; readonly duplicate?: string }>()
	const [focus, setFocus] = useState<PlanEditorFocus>()
	const [shownRunId, setShownRunId] = useState<string>()
	// Windows of the draft, with the window key of the draft they were computed for.
	const [draftWindows, setDraftWindows] = useState<{ readonly key: string; readonly windows: SequencerNightWindows }>()
	// Key of the draft whose windows could not be computed, until an edit asks again.
	const [draftWindowsFailed, setDraftWindowsFailed] = useState<string>()
	const [error, setError] = useState<string>()
	const [losses, setLosses] = useState<readonly SequencerProgressLoss[]>()
	// Navigation held until the draft is saved, or the loss of frames it waits for is answered.
	const [leaving, setLeaving] = useState<() => void>()
	const [deleting, setDeleting] = useState(false)
	// Whether a save is in flight.
	const [saving, setSaving] = useState(false)
	// Draft, as JSON, whose save failed or waits for the loss of frames to be answered, which is not saved again by itself.
	const [refused, setRefused] = useState<string>()
	const fileRef = useRef<HTMLInputElement>(null)
	const draftJson = draft && JSON.stringify(draft)
	const dirty = draft !== undefined && base !== undefined && draftJson !== JSON.stringify(base.plan)
	// Latest draft and base, which a save in a timer or after a navigation reads.
	const latest = useRef({ draft, base, dirty })
	latest.current = { draft, base, dirty }
	// Save in flight, which a navigation waits for.
	const inflight = useRef<Promise<SaveResult>>(undefined)
	const draftKey = draft && windowKey(draft)
	const savedKey = detail && windowKey(detail.plan)
	// Windows the editor shows: the saved plan's while the draft has the same windows, else the draft's once computed.
	const currentWindows = draftKey === savedKey ? (planId === undefined ? undefined : state.windows[planId]) : draftWindows?.key === draftKey ? draftWindows?.windows : undefined
	// Windows the editor shows: the current ones, else the last ones of the plan while new ones are computed, so the timeline
	// stays in place and only says it is computing.
	const lastWindows = useRef<{ readonly planId?: string; readonly windows?: SequencerNightWindows }>({})
	if (currentWindows) lastWindows.current = { planId, windows: currentWindows }
	const editorWindows = currentWindows ?? (lastWindows.current.planId === planId ? lastWindows.current.windows : undefined)
	// Seconds what is left of the saved plan takes tonight with its overheads, as its windows count it; absent until known.
	const savedWindows = planId === undefined ? undefined : state.windows[planId]
	const savedNeeded = detail && savedWindows ? savedWindows.targets.filter((night) => detail.plan.targets.some((target) => target.id === night.targetId && target.enabled)).reduce((sum, night) => sum + night.needed, 0) : undefined
	const windowsPending = site !== undefined && draftKey !== savedKey && draftWindows?.key !== draftKey
	// Whether the windows of the draft as it is could not be computed.
	const windowsFailed = windowsPending && draftWindowsFailed === draftKey

	// Takes a saved plan as the draft and its base.
	function take(saved: { readonly plan: SequencerPlan; readonly revision: number }) {
		setDraft(clonePlan(saved.plan))
		setBase({ plan: clonePlan(saved.plan), revision: saved.revision })
		setRefused(undefined)
	}

	// Reads the plan shown.
	useEffect(() => {
		if (planId !== undefined && !sequencerState.details[planId]) void loadPlan(sequencerState, planId)
	}, [planId])

	// Another plan starts with nothing asked to be shown.
	useEffect(() => {
		setFocus(undefined)
		setShownRunId(undefined)
	}, [planId, state.loaded])

	// A new live run of the plan, such as one started from another tab, replaces the run of the history shown.
	const liveRunId = planId === undefined ? undefined : Object.values(state.runs).find((run) => run.planId === planId && run.endedAt === undefined)?.runId
	useEffect(() => {
		if (liveRunId !== undefined) setShownRunId(undefined)
	}, [liveRunId])

	// A route to a plan the server no longer has, deleted or never saved, shows the first plan instead.
	const missing = state.loaded && route.workspace === 'sequencer' && route.plan !== undefined && !state.details[route.plan] && !state.plans.some((plan) => plan.id === route.plan)

	useEffect(() => {
		if (missing) redirect(routeState, { workspace: 'sequencer' })
	}, [missing])

	// Takes the saved document as the draft whenever another plan is shown, or another tab saved it while the draft has no
	// edit waiting; an edit waiting is saved against its base, and a save of another tab meanwhile refuses it.
	useEffect(() => {
		if (!detail) {
			setDraft(undefined)
			setBase(undefined)
		} else if (base?.plan.id !== detail.plan.id || (!dirty && !saving && detail.revision !== base.revision)) {
			take(detail)
		}
	}, [detail?.plan.id, detail?.revision])

	// The windows of the targets tonight at the active site, read again after each save.
	useEffect(() => {
		if (planId !== undefined && site) void loadWindows(sequencerState, planId, site)
	}, [planId, detail?.revision, site])

	// The windows of the draft, asked for shortly after an edit changed what they depend on; a failure is kept by the key of
	// the draft it was for, so the next edit asks again.
	useEffect(() => {
		if (!draft || !site || draftKey === savedKey || draftWindows?.key === draftKey) return undefined
		const key = draftKey!
		const timer = setTimeout(() => {
			void loadDraftWindows(draft, site).then((windows) => (windows ? setDraftWindows({ key, windows }) : setDraftWindowsFailed(key)))
		}, DRAFT_WINDOWS_DELAY_MS)
		return () => clearTimeout(timer)
	}, [draftKey, savedKey, site])

	// Saves the draft shortly after its last edit, one save at a time; a draft whose save was refused waits for its next
	// edit, or the answer to the loss of frames.
	useEffect(() => {
		if (!dirty || saving || refused === draftJson || losses) return undefined
		const timer = setTimeout(() => void save(), AUTOSAVE_DELAY_MS)
		return () => clearTimeout(timer)
	}, [draftJson, base?.revision, saving, refused, losses])

	// While an edit is not saved yet, asks the browser to confirm a reload or a close of the tab, and holds a navigation
	// away until it is saved.
	useEffect(() => {
		if (!dirty && !saving) return undefined
		const unload = (event: BeforeUnloadEvent) => event.preventDefault()
		window.addEventListener('beforeunload', unload)
		const release = setLeaveGuard((proceed) => {
			void persist().then((outcome) => {
				if (outcome === 'saved') proceed()
				else if (outcome === 'progressReset') setLeaving(() => proceed)
			})
			return false
		})
		return () => {
			window.removeEventListener('beforeunload', unload)
			release()
		}
	}, [dirty, saving])

	// Name of every slot of the setup's wheel, as the plan names its filters; undefined while the wheel is not known.
	function slotNames() {
		const wheel = roleDevice(activeSetup(profile), 'FILTER_WHEEL', watched)
		const slots = wheel && control.states.wheel[wheel.id]
		return slots ? Array.from({ length: slots.count }, (_, slot) => filterSlotName(slots, slot)) : undefined
	}

	// Slots a block can take its lights through: those of the wheel but the dark filter of the setup, which a start refuses;
	// undefined while the wheel is not known.
	function lightFilters() {
		const dark = setupDarkFilter(profile)?.name.trim().toLowerCase()
		return slotNames()?.filter((name) => name.trim().toLowerCase() !== dark)
	}

	// Camera of the setup as the blocks use it: the gain, offset, and readout mode its form holds, which a new block takes,
	// each within what the camera accepts, and its ranges and readout modes once it is connected.
	function planCamera(): PlanCamera {
		const setup = activeSetup(profile)
		const device = roleDevice(setup, 'MAIN_CAMERA', watched)
		const capabilities = device && control.states.camera[device.id]
		const form = exposureSettings(profile.settings, deviceIdentity(setup.MAIN_CAMERA))
		const clamp = (value: number, range: { readonly min: number; readonly max: number } | undefined) => (range ? Math.min(range.max, Math.max(range.min, value)) : Math.max(0, value))
		const formats = capabilities?.frameFormats
		const readoutMode = form.frameFormat && (!formats || formats.some((format) => format.name === form.frameFormat)) ? form.frameFormat : undefined
		return {
			defaults: { gain: clamp(form.gain, capabilities?.gain), offset: clamp(form.offset, capabilities?.offset), ...(readoutMode && { readoutMode }) },
			exposure: form.exposureTime,
			...(capabilities?.gain && { gain: capabilities.gain }),
			...(capabilities?.offset && { offset: capabilities.offset }),
			...(formats && { formats }),
		}
	}

	function open(id?: string) {
		navigate(routeState, id === undefined ? { workspace: 'sequencer' } : { workspace: 'sequencer', plan: id })
	}

	async function create(plan: SequencerPlan) {
		const saved = await savePlan(sequencerState, plan, 0)
		if (saved.status === 'saved') open(plan.id)
		else setError(saved.status === 'failed' ? saved.error : 'The plan could not be created')
	}

	// Saves the latest draft from its base; returns how it went. A save that would drop acquired frames names them and
	// waits; one refused because another tab saved first takes that version; a failure is said.
	function save(resetProgress = false): Promise<SaveResult> {
		const run = async (): Promise<SaveResult> => {
			const { draft: sent, base: from } = latest.current
			if (!sent || !from) return 'refused'
			const json = JSON.stringify(sent)
			setSaving(true)
			const saved = await savePlan(sequencerState, sent, from.revision, resetProgress)
			setSaving(false)

			if (saved.status === 'saved') {
				// Edits made while it was in flight stay in the draft, saved next.
				setBase({ plan: clonePlan(saved.detail.plan), revision: saved.detail.revision })
				setLosses(undefined)
				setError(undefined)
				return 'saved'
			}

			setRefused(json)
			if (saved.status === 'progressReset') setLosses(saved.blocks)
			else if (saved.status === 'failed') setError(saved.error)
			else {
				const current = await loadPlan(sequencerState, sent.id)
				if (current) take(current)
				setError(CONFLICT_TEXT)
			}
			return saved.status === 'progressReset' ? 'progressReset' : 'refused'
		}

		const promise = run()
		inflight.current = promise
		return promise
	}

	// Saves what is not saved yet, after the save in flight; returns how it went, saved when nothing is left unsaved.
	async function persist(): Promise<SaveResult> {
		await inflight.current
		return latest.current.dirty ? save() : 'saved'
	}

	// Answers the loss of frames a save waits for: dropping them saves the draft so; keeping them takes back the edit. A
	// navigation held for the save goes on either way.
	async function answerLosses(drop: boolean) {
		const proceed = leaving
		setLeaving(undefined)
		if (drop) {
			if ((await save(true)) !== 'saved') return
		} else {
			setLosses(undefined)
			if (base) take(base)
		}
		proceed?.()
	}

	async function remove() {
		if (!detail) return
		setDeleting(false)
		const failed = await deletePlan(sequencerState, detail.plan.id)
		if (failed) setError(failed)
		else open()
	}

	async function importFile(file: File) {
		const imported = await importPlan(sequencerState, await file.text())
		if ('error' in imported) setError(imported.error)
		else open(imported.plan.id)
	}

	// Downloads the plan as it is edited.
	function exportPlan(plan: SequencerPlan) {
		downloadText(JSON.stringify(exportPlanFile(plan), null, 2), `${plan.name}.json`, 'application/json')
	}

	// Shows a tab of the plan, without a history entry: the tabs are views of one plan.
	function showTab(next: SequencerTab) {
		if (planId !== undefined) redirect(routeState, { workspace: 'sequencer', plan: planId, tab: next })
	}

	// Shows a target, and a block of it, in the editor.
	function showTarget(targetId: string, blockId?: string) {
		showTab('targets')
		setFocus({ targetId, blockId, at: Date.now() })
	}

	// Makes the draft's start wait until a local time of the site (HH:mm), such as the first window, and shows that wait.
	function waitUntil(notBefore: string) {
		if (!draft) return
		setDraft({ ...draft, start: { ...draft.start, waitUntil: { ...draft.start.waitUntil, notBefore } } })
		showSection('start', 'wait')
	}

	// Turns a step of the Start or the End on in the draft, such as the remedy of a problem, and points at it.
	function setStep(fix: PlanStepFix) {
		if (!draft) return
		if (fix.section === 'start') setDraft({ ...draft, start: { ...draft.start, [fix.field]: true } })
		else setDraft({ ...draft, end: { ...draft.end, [fix.field]: true } })
		showSection(fix.section, fix.field)
	}

	// Shows a section of the editor, and points at a field of it when given.
	function showSection(section: PlanSection, field?: PlanField) {
		showTab(section === 'dither' ? 'settings' : 'night')
		setFocus({ section, field, at: Date.now() })
	}

	// Shows the report of a run of the history in the Progress view.
	function openRun(runId: string) {
		setShownRunId(runId)
		showTab('progress')
	}

	// A start accepted is followed in Tonight, the console of the night.
	function started(runId: string) {
		setShownRunId(undefined)
		navigate(routeState, { workspace: 'tonight', run: runId })
	}

	const running = new Set(Object.values(state.runs).flatMap((run) => (run.endedAt === undefined ? [run.planId] : [])))
	const isRunning = detail !== undefined && running.has(detail.plan.id)
	// Run of the plan shown going on, which the header follows in place of the checks and Start.
	const liveRun = detail && Object.values(state.runs).find((run) => run.planId === detail.plan.id && run.endedAt === undefined)
	const handed = useSnapshot(sequencerHandoff).intent

	// Appends a target another tool handed over to the plan open and not running, once, as a typed target would be, and
	// says so with an Undo; a plan running, no plan open, or a draft still of the plan shown before keeps it until one can
	// take it.
	useEffect(() => {
		if (!handed || !draft || !takesHandedTarget({ planId: detail?.plan.id, draftId: draft.id, baseId: base?.plan.id, running: isRunning })) return
		const intent = takeSequencerIntent()
		if (!intent) return
		const target = newTarget(intent.name, intent.rightAscension, intent.declination, draft.targets.at(-1)?.blocks.at(-1)?.filter, planCamera().defaults)
		const oriented = intent.positionAngle === undefined ? target : { ...target, orientation: { positionAngle: intent.positionAngle, flipEquivalent: true } }
		const duplicate = draft.targets.find((each) => angularDistanceHaversine(each.rightAscension, each.declination, intent.rightAscension, intent.declination) <= DUPLICATE_SEPARATION)
		setDraft(insertTarget(draft, oriented))
		showTab('targets')
		setAdded({ planId: draft.id, targetId: oriented.id, name: intent.name, ...(duplicate && { duplicate: duplicate.name }) })
	}, [handed?.seq, draft?.id, base?.plan.id, detail?.plan.id, isRunning])
	const blockName = (blockId: string) => {
		for (const target of detail?.plan.targets ?? []) for (const block of target.blocks) if (block.id === blockId) return `${target.name} · ${block.filter ?? 'no filter'} ${block.exposure} s`
		return blockId
	}

	const createNew = () => void create(newPlan(`Plan ${state.plans.length + 1}`, settingsFromProfile(profile, slotNames())))
	const importNew = () => fileRef.current?.click()

	// Badge of a plan: how its latest run stands; nothing before its first run.
	function planBadge(id: string) {
		const last = lastRunOf(state, id)
		const badge = last && runBadge(last)
		return badge && <StatusBadge tone={badge.tone} label={badge.label} />
	}

	// Plan as it is edited, which Duplicate and Export take, edits not saved yet included.
	const shown = draft ?? detail?.plan

	const actions = (
		<>
			<IconButton icon="plus" label="New plan" onClick={createNew} />
			<IconButton icon="file" badge="arrowUp" label="Import a plan" onClick={importNew} />
			{shown && (
				<>
					<IconButton icon="duplicate" label={`Duplicate ${shown.name}`} onClick={() => void create(duplicatePlan(shown, `${shown.name} copy`))} />
					<IconButton icon="file" badge="arrowDown" label={`Export ${shown.name}`} onClick={() => exportPlan(shown)} />
					<IconButton icon="trash" label={isRunning ? `${shown.name} is running and cannot be deleted` : `Delete ${shown.name}`} disabled={isRunning} onClick={() => setDeleting(true)} />
				</>
			)}
			{detail && liveRun ? (
				<>
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'tonight', run: liveRun.runId })}>
						Open Tonight
					</Button>
					<StopRunButton run={liveRun} />
				</>
			) : (
				// Keyed by the plan and its revision, so a report and an acknowledgement never outlive the plan they were for.
				detail && <StartControl key={`${detail.plan.id}:${detail.revision}`} detail={detail} saving={dirty || saving} onShowTarget={showTarget} onShowSection={showSection} onWaitUntil={waitUntil} onSetStep={setStep} onShowProgress={() => showTab('progress')} onStarted={started} />
			)}
		</>
	)

	const views = detail && <TabStrip ruled={false} className="min-w-0 shrink" tabs={SEQUENCER_TABS} value={tab} format={(value) => TAB_LABELS[value]} onChange={showTab} />
	const context = (
		<>
			{planId !== undefined && state.plans.length > 0 && <Select className="min-w-28" options={state.plans.map((plan) => plan.id)} value={planId} format={(id) => state.plans.find((plan) => plan.id === id)?.name ?? 'Plan'} onChange={(id) => open(id)} title="Plan shown" />}
			{planId !== undefined && planBadge(planId)}
			{views}
		</>
	)

	return (
		<WorkspaceLayout workspace="sequencer" title="Sequencer" context={context} actions={actions} compactActions>
			<div className="flex h-full min-h-0">
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{!draft || !detail ? (
						<EmptyState
							title={!state.loaded ? 'Loading the plans…' : state.plans.length === 0 ? 'No plan' : 'Loading the plan…'}
							description={handed ? `Open or create a plan to add ${handed.name} to it.` : 'A plan holds the targets of a night, their blocks of exposures, and what to do at its start and its end.'}
							action={
								state.loaded && state.plans.length === 0 ? (
									<Button variant="primary" onClick={createNew}>
										New plan
									</Button>
								) : undefined
							}
						/>
					) : (
						<>
							{error && (
								<div className="flex-none border-b border-line-100 px-4 py-2">
									<Notice error>{error}</Notice>
								</div>
							)}
							{handed && isRunning && (
								<div className="flex-none border-b border-line-100 px-4 py-2">
									<Notice warning>{`${detail.plan.name} is running: open another plan to add ${handed.name} to it.`}</Notice>
								</div>
							)}
							{added && added.planId === draft.id && draft.targets.some((each) => each.id === added.targetId) && (
								<div className="flex-none border-b border-line-100 px-4 py-2">
									<Notice>
										<span className="flex flex-wrap items-center gap-x-3">
											<span>{`Target added: ${added.name}${added.duplicate ? `, within 1′ of ${added.duplicate}` : ''}.`}</span>
											<LinkButton
												onClick={() => {
													setDraft(removeTarget(draft, added.targetId))
													setAdded(undefined)
												}}
											>
												Undo
											</LinkButton>
										</span>
									</Notice>
								</div>
							)}
							{tab !== 'progress' ? (
								<PlanEditor
									key={detail.plan.id}
									tab={tab}
									plan={draft}
									detail={detail}
									saving={dirty || saving}
									onChange={setDraft}
									windows={editorWindows}
									windowsPending={windowsPending}
									windowsFailed={windowsFailed}
									filters={lightFilters()}
									camera={planCamera()}
									focus={focus}
									running={isRunning}
									profileName={profile.name}
									onCopySettings={() => setDraft({ ...draft, settings: settingsFromProfile(profile, slotNames()) })}
									profileSettings={() => settingsFromProfile(profile, slotNames())}
									ditherVariants={() => dithersFromProfile(profile)}
								/>
							) : (
								<div className="flex min-h-0 flex-1 max-lg:flex-col max-lg:overflow-y-auto">
									<ProgressView detail={detail} runId={shownRunId} onShowLatest={() => setShownRunId(undefined)} needed={savedNeeded} />
									<div className="flex-none border-line-100 p-4 max-lg:border-t lg:w-80 lg:overflow-y-auto lg:border-l">
										<RunHistory planId={detail.plan.id} planName={detail.plan.name} shownRunId={shownRunId ?? lastRunOf(state, detail.plan.id)?.runId} onOpenRun={openRun} />
									</div>
								</div>
							)}
						</>
					)}
				</div>
			</div>
			<input
				ref={fileRef}
				type="file"
				accept="application/json,.json"
				hidden
				onChange={(e) => {
					const file = e.currentTarget.files?.[0]
					e.currentTarget.value = ''
					if (file) void importFile(file)
				}}
			/>
			<Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete ${shown?.name ?? 'the plan'}?`} className="max-w-md">
				<p className="m-0">The plan is deleted with its progress{summary && summary.acquired > 0 ? `, ${summary.acquired} of ${summary.total} frames` : ''}. The frames on disk and the history of its runs stay. The deletion cannot be undone: export the plan first to keep a copy.</p>
				<ModalActions>
					{shown && (
						<Button variant="secondary" className="mr-auto" onClick={() => exportPlan(shown)}>
							Export first
						</Button>
					)}
					<Button variant="secondary" data-autofocus onClick={() => setDeleting(false)}>
						Cancel
					</Button>
					<Button variant="danger" onClick={() => void remove()}>
						Delete
					</Button>
				</ModalActions>
			</Modal>
			<Modal open={losses !== undefined} onClose={() => void answerLosses(false)} title="Drop acquired frames?" className="max-w-md">
				<p className="m-0">The last edit changes the filter, binning, or readout mode of these blocks, or deletes them, so their frames no longer count. The files on disk stay. Keeping the frames takes the edit back.</p>
				<ul className="my-2 pl-5">
					{losses?.map((loss) => (
						<li key={loss.blockId}>
							{blockName(loss.blockId)}: {loss.acquired} frames
						</li>
					))}
				</ul>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => void answerLosses(false)}>
						Keep the frames
					</Button>
					<Button variant="danger" onClick={() => void answerLosses(true)}>
						Drop them
					</Button>
				</ModalActions>
			</Modal>
		</WorkspaceLayout>
	)
}
