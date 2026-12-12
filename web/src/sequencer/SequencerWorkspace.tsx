import type { SequencerNightWindows, SequencerPlan, SequencerProgressLoss } from 'api'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { downloadText } from '../download'
import { controlRuntime } from '../equipment-control/control'
import { setupDarkFilter } from '../equipment/darkfilter'
import { roleDevice } from '../equipment/equipment'
import { filterSlotName } from '../equipment/filterslots'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { navigate, redirect, routeState, setLeaveGuard } from '../shell/route'
import { NARROW_SCREEN, useMediaQuery } from '../shell/useMediaQuery'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu'
import { IconButton } from '../ui/IconButton'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { clonePlan, draftChanges, duplicatePlan, exportPlanFile, newPlan, windowKey } from './plan'
import { PlanEditor, type PlanEditorFocus, type PlanField, type PlanSection, type PlanStepFix } from './PlanEditor'
import { ProgressView } from './ProgressView'
import { RunPanel } from './RunPanel'
import { deletePlan, importPlan, lastRunOf, loadDraftWindows, loadPlan, loadWindows, runBadge, savePlan, sequencerState } from './sequencer'
import { dithersFromProfile, settingsFromProfile } from './settings'

// Sequencer workspace: the plans on the left, with New and Import above them, each with its frames and what its running
// or last run does or did, or Unsaved while the one shown has edits; below a laptop's width the plan is chosen in the
// header instead, so the editor keeps the room of its block table, and New and Import join the menu of the plan. The plan
// shown is in the middle, edited in its editor or followed in its Progress view, which are kept apart; a plan that ran
// opens on its Progress, which leads with its run, or with a run chosen in the history. The header saves (also with
// Ctrl+S or Cmd+S anywhere in the workspace; on a phone the Save button stays out of the menu while there are edits) and
// reverts the draft, and its menu duplicates, exports, or deletes the plan; where the Run panel is a drawer, its button is
// named Run. The Run panel beside them validates, starts, and stops the runs, draws the night only while the editor does
// not, and asks the editor to show the part of the plan a problem is about. The editor works on a draft saved
// explicitly, whose windows are computed again shortly after an edit changes what they depend on; a save that would drop
// frames already acquired names them for confirmation first, and reverting, leaving, or closing the tab with edits asks
// first. A run is the server's: leaving the workspace or closing the tab changes nothing of it.

// What the middle of the workspace shows for the plan.
type SequencerView = 'plan' | 'progress'

// Words of each view.
const VIEW_LABELS: Readonly<Record<SequencerView, string>> = { plan: 'Plan', progress: 'Progress' }

// Message of a save refused because another tab saved the plan first.
const CONFLICT_TEXT = 'Another tab saved this plan while you edited it. Revert takes its version; saving yours is refused.'

// Screens too narrow for the list of plans beside the editor and the docked Run panel with the editor's block table
// (below 80 rem, 1120 px at 14 px to the rem), where the plan is chosen in the header.
const COMPACT_SCREEN = '(width < 80rem)'

// Pause after the last edit before the windows of the draft are asked for, in milliseconds.
const DRAFT_WINDOWS_DELAY_MS = 600

// Sequencer workspace.
export function SequencerWorkspace() {
	const state = useSnapshot(sequencerState)
	const { route } = useSnapshot(routeState)
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const narrow = useMediaQuery(NARROW_SCREEN)
	const compact = useMediaQuery(COMPACT_SCREEN)
	const panel = useWorkspacePanel('sequencer', 'context')
	const planId = route.workspace === 'sequencer' ? (route.plan ?? state.plans[0]?.id) : undefined
	const detail = planId === undefined ? undefined : state.details[planId]
	const summary = state.plans.find((plan) => plan.id === planId)
	const [draft, setDraft] = useState<SequencerPlan>()
	// Saved plan the draft was taken from, and its revision, which a save is checked against.
	const [base, setBase] = useState<{ readonly plan: SequencerPlan; readonly revision: number }>()
	const [view, setView] = useState<SequencerView>('plan')
	const [focus, setFocus] = useState<PlanEditorFocus>()
	const [shownRunId, setShownRunId] = useState<string>()
	// Windows of the draft, with the window key of the draft they were computed for.
	const [draftWindows, setDraftWindows] = useState<{ readonly key: string; readonly windows: SequencerNightWindows }>()
	// Key of the draft whose windows could not be computed, until an edit asks again.
	const [draftWindowsFailed, setDraftWindowsFailed] = useState<string>()
	const [error, setError] = useState<string>()
	const [losses, setLosses] = useState<readonly SequencerProgressLoss[]>()
	const [leaving, setLeaving] = useState<() => void>()
	const [deleting, setDeleting] = useState(false)
	const [menu, setMenu] = useState<{ readonly x: number; readonly y: number }>()
	const fileRef = useRef<HTMLInputElement>(null)
	const dirty = draft !== undefined && base !== undefined && JSON.stringify(draft) !== JSON.stringify(base.plan)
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

	// Instant the draft was last saved here and the plan it was, Unix milliseconds; absent until a save.
	const [savedAt, setSavedAt] = useState<{ readonly planId: string; readonly at: number }>()
	const zone = useActiveTimeZone()

	// Takes a saved plan as the draft and its base.
	function take(saved: { readonly plan: SequencerPlan; readonly revision: number }) {
		setDraft(clonePlan(saved.plan))
		setBase({ plan: clonePlan(saved.plan), revision: saved.revision })
		setError(undefined)
	}

	// Reads the plan shown, and takes its saved document as the draft whenever another one is shown, or saved while the
	// draft has no edit; edits are never replaced by a save of another tab, which is said instead.
	useEffect(() => {
		if (planId !== undefined && !sequencerState.details[planId]) void loadPlan(sequencerState, planId)
	}, [planId])

	// A plan that ran opens on its Progress, which leads with its latest run; any other on its editor.
	useEffect(() => {
		if (planId !== undefined) setView(lastRunOf(sequencerState, planId) ? 'progress' : 'plan')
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

	useEffect(() => {
		if (!detail) {
			setDraft(undefined)
			setBase(undefined)
		} else if (base?.plan.id !== detail.plan.id || !dirty) {
			take(detail)
		} else if (detail.revision !== base.revision) {
			setError(CONFLICT_TEXT)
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

	// Holds every navigation away from a plan with unsaved edits, and asks the browser to confirm a reload or a close of
	// the tab, which would lose them.
	useEffect(() => {
		if (!dirty) return undefined
		const unload = (event: BeforeUnloadEvent) => event.preventDefault()
		window.addEventListener('beforeunload', unload)
		const release = setLeaveGuard((proceed) => {
			setLeaving(() => proceed)
			return false
		})
		return () => {
			window.removeEventListener('beforeunload', unload)
			release()
		}
	}, [dirty])

	// Saves with Ctrl+S or Cmd+S pressed anywhere in the workspace, instead of the browser saving the page.
	const saveRef = useRef<() => void>(undefined)
	saveRef.current = () => {
		if (dirty) void save()
	}

	useEffect(() => {
		function press(event: KeyboardEvent) {
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
				event.preventDefault()
				saveRef.current?.()
			}
		}

		window.addEventListener('keydown', press)
		return () => window.removeEventListener('keydown', press)
	}, [])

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

	function open(id?: string) {
		navigate(routeState, id === undefined ? { workspace: 'sequencer' } : { workspace: 'sequencer', plan: id })
	}

	async function create(plan: SequencerPlan) {
		const saved = await savePlan(sequencerState, plan, 0)
		if (saved.status === 'saved') open(plan.id)
		else setError(saved.status === 'failed' ? saved.error : 'The plan could not be created')
	}

	// Saves the draft; returns whether it was saved, not when it was refused or waits for the loss of frames to be confirmed.
	async function save(resetProgress = false) {
		if (!draft || !detail) return false
		setLosses(undefined)
		const saved = await savePlan(sequencerState, draft, base?.revision ?? detail.revision, resetProgress)
		if (saved.status === 'progressReset') setLosses(saved.blocks)
		else if (saved.status === 'conflict') setError(CONFLICT_TEXT)
		else if (saved.status === 'failed') setError(saved.error)
		else {
			take(saved.detail)
			setSavedAt({ planId: saved.detail.plan.id, at: Date.now() })
		}
		return saved.status === 'saved'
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

	// Shows a target, and a block of it, in the editor.
	function showTarget(targetId: string, blockId?: string) {
		setView('plan')
		setFocus({ targetId, blockId, at: Date.now() })
		leaveDrawer()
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
		setView('plan')
		setFocus({ section, field, at: Date.now() })
		leaveDrawer()
	}

	// Shows the report of a run of the history in the Progress view.
	function openRun(runId: string) {
		setShownRunId(runId)
		setView('progress')
		leaveDrawer()
	}

	// Closes the Run panel where it is a drawer over what it just showed, such as a report, a target, or a section.
	function leaveDrawer() {
		if (!panel.docked) panel.setOpen(false)
	}

	// A start shows its own run: the run of the history chosen before gives way, so Progress reports it with its Stop.
	function started() {
		setShownRunId(undefined)
		setView('progress')
	}

	const running = new Set(Object.values(state.runs).flatMap((run) => (run.endedAt === undefined ? [run.planId] : [])))
	const isRunning = detail !== undefined && running.has(detail.plan.id)
	const blockName = (blockId: string) => {
		for (const target of detail?.plan.targets ?? []) for (const block of target.blocks) if (block.id === blockId) return `${target.name} · ${block.filter ?? 'no filter'} ${block.exposure} s`
		return blockId
	}

	const createNew = () => void create(newPlan(`Plan ${state.plans.length + 1}`, settingsFromProfile(profile, slotNames())))
	const importNew = () => fileRef.current?.click()

	// Actions of the menu: those of the plan shown, named with it, then, where the list of plans is not shown, New and
	// Import, and its Delete last, away from the others.
	const planItems: ContextMenuItem[] = [
		...(detail
			? [
					{ label: `Duplicate ${detail.plan.name}`, onSelect: () => void create(duplicatePlan(detail.plan, `${detail.plan.name} copy`)) },
					{ label: `Export ${detail.plan.name}`, onSelect: () => downloadText(JSON.stringify(exportPlanFile(detail.plan), null, 2), `${detail.plan.name}.json`, 'application/json') },
				]
			: []),
		...(compact
			? [
					{ label: 'New plan', onSelect: createNew },
					{ label: 'Import a plan', onSelect: importNew },
				]
			: []),
		...(detail ? [{ label: `Delete ${detail.plan.name}`, onSelect: () => setDeleting(true), disabledReason: isRunning ? 'The plan is running' : undefined, danger: true }] : []),
	]

	// Opens the menu under the control pressed.
	function openMenu(event: { readonly currentTarget: HTMLElement }) {
		const box = event.currentTarget.getBoundingClientRect()
		setMenu({ x: box.left, y: box.bottom + 4 })
	}

	// What Revert discards, in a sentence: the edits of the draft, then that the plan goes back to how it was saved.
	const edits = draft && base && dirty ? draftChanges(base.plan, draft) : []
	const revertMessage = `${edits.length === 0 ? '' : `Discards ${edits.length === 1 ? 'this edit' : 'these edits'}: ${edits.length === 1 ? edits[0] : `${edits.slice(0, -1).join(', ')}, and ${edits.at(-1)}`}. `}The plan goes back to how it was last saved.`

	// Save and Revert show where there is something to edit: in the editor, or while the draft holds edits.
	const editing = detail !== undefined && (view === 'plan' || dirty)
	// When the plan shown was saved here last, said beside Save until it is edited again.
	const saved = savedAt?.planId === planId && !dirty ? savedAt : undefined
	const saveButton = editing && (
		<>
			{saved && <span className="self-center text-xs leading-4 whitespace-nowrap text-ink-300 tabular-nums">Saved {formatClockTime(saved.at, zone)}</span>}
			<Button disabled={!dirty} title={dirty ? 'Save (Ctrl+S)' : 'No edits to save'} onClick={() => void save()}>
				Save
			</Button>
		</>
	)

	// Revert, beside Save: in the header's actions on wide screens, in its context row on narrow ones while there are edits.
	const revertButton = editing && (
		<ConfirmButton title={`Discard the edits of ${detail.plan.name}?`} message={revertMessage} confirmLabel="Discard" destructive disabled={!dirty} tooltip={dirty ? undefined : 'No edits to revert'} onConfirm={() => take(detail)}>
			Revert
		</ConfirmButton>
	)

	// Badge of a plan: Unsaved while the one shown holds edits, else how its latest run stands; nothing before its first run.
	function planBadge(id: string) {
		if (id === planId && dirty) return <StatusBadge tone="neutral" label="Unsaved" />
		const last = lastRunOf(state, id)
		const badge = last && runBadge(last)
		return badge && <StatusBadge tone={badge.tone} label={badge.label} />
	}

	const actions = (
		<>
			{!narrow && saveButton}
			{!narrow && revertButton}
			{narrow ? (
				planItems.map((item) => (
					<Fragment key={item.label}>
						{item.danger && <div className="border-t border-line-100" />}
						<Button variant="secondary" className={item.danger ? 'text-danger' : undefined} disabled={item.disabledReason !== undefined} title={item.disabledReason} onClick={() => void item.onSelect()}>
							{item.label}
						</Button>
					</Fragment>
				))
			) : (
				<IconButton icon="more" label="Plan actions" pressed={menu !== undefined} onClick={openMenu} />
			)}
		</>
	)

	const views = detail && <SegmentedControl options={['plan', 'progress'] as const} value={view} format={(value) => VIEW_LABELS[value]} onChange={setView} />
	const context = (
		<>
			{compact && planId !== undefined && state.plans.length > 0 && <Select options={state.plans.map((plan) => plan.id)} value={planId} format={(id) => state.plans.find((plan) => plan.id === id)?.name ?? 'Plan'} onChange={(id) => open(id)} title="Plan shown" />}
			{compact && planId !== undefined && planBadge(planId)}
			{views}
			{narrow && saveButton}
			{narrow && dirty && revertButton}
		</>
	)

	return (
		<WorkspaceLayout
			workspace="sequencer"
			title="Sequencer"
			context={context}
			actions={actions}
			panelState={panel}
			panel={{
				title: 'Run',
				label: 'Run',
				wide: true,
				content: (
					<RunPanel
						detail={detail}
						dirty={dirty}
						timeline={view === 'progress' || !panel.docked}
						shownRunId={view === 'progress' ? (shownRunId ?? (planId === undefined ? undefined : lastRunOf(state, planId)?.runId)) : undefined}
						onShowTarget={showTarget}
						onShowSection={showSection}
						onWaitUntil={waitUntil}
						onSetStep={setStep}
						onShowProgress={() => setView('progress')}
						onOpenRun={openRun}
						reported={view === 'progress' && panel.docked}
						onStarted={started}
					/>
				),
			}}
		>
			<div className="flex h-full min-h-0">
				{!compact && (
					<div className="flex w-56 flex-none flex-col border-r border-line-100">
						<div className="flex flex-none gap-1 border-b border-line-100 p-2">
							<Button variant="secondary" className="flex-1" onClick={createNew}>
								New
							</Button>
							<Button variant="secondary" className="flex-1" onClick={importNew}>
								Import
							</Button>
						</div>
						<div className="min-h-0 flex-1 overflow-auto">
							<List emptyText={state.loaded ? 'No plan yet' : 'Loading…'}>
								{state.plans.map((plan) => (
									<ListItem
										key={plan.id}
										title={plan.name}
										description={
											<span className="flex flex-col items-start gap-1">
												{`${plan.acquired} of ${plan.total} frames · ${plan.targets} ${plan.targets === 1 ? 'target' : 'targets'}`}
												{planBadge(plan.id)}
											</span>
										}
										selected={plan.id === planId}
										onClick={() => open(plan.id)}
									/>
								))}
							</List>
						</div>
					</div>
				)}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{!draft || !detail ? (
						<EmptyState
							title={!state.loaded ? 'Loading the plans…' : state.plans.length === 0 ? 'No plan' : 'Loading the plan…'}
							description="A plan holds the targets of a night, their blocks of exposures, and what to do at its start and its end."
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
							{view === 'plan' ? (
								<PlanEditor
									key={detail.plan.id}
									plan={draft}
									onChange={setDraft}
									windows={editorWindows}
									windowsPending={windowsPending}
									windowsFailed={windowsFailed}
									filters={lightFilters()}
									focus={focus}
									running={isRunning}
									revision={detail.revision}
									profileName={profile.name}
									onCopySettings={() => setDraft({ ...draft, settings: settingsFromProfile(profile, slotNames()) })}
									profileSettings={() => settingsFromProfile(profile, slotNames())}
									ditherVariants={() => dithersFromProfile(profile)}
								/>
							) : (
								<ProgressView detail={detail} runId={shownRunId} onShowLatest={() => setShownRunId(undefined)} needed={savedNeeded} />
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
			<ContextMenu at={menu} items={planItems} onClose={() => setMenu(undefined)} />
			<Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete ${detail?.plan.name ?? 'the plan'}?`} className="max-w-md">
				<p className="m-0">The plan is deleted with its progress{summary && summary.acquired > 0 ? `, ${summary.acquired} of ${summary.total} frames` : ''}. The frames on disk and the history of its runs stay. The deletion cannot be undone: export the plan first to keep a copy.</p>
				<ModalActions>
					{detail && (
						<Button variant="secondary" className="mr-auto" onClick={() => downloadText(JSON.stringify(exportPlanFile(detail.plan), null, 2), `${detail.plan.name}.json`, 'application/json')}>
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
			<Modal open={losses !== undefined} onClose={() => setLosses(undefined)} title="Drop acquired frames?" className="max-w-md">
				<p className="m-0">These blocks change their filter, binning, or readout mode, or are deleted, so their frames no longer count. The files on disk stay.</p>
				<ul className="my-2 pl-5">
					{losses?.map((loss) => (
						<li key={loss.blockId}>
							{blockName(loss.blockId)}: {loss.acquired} frames
						</li>
					))}
				</ul>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => setLosses(undefined)}>
						Cancel
					</Button>
					<Button variant="danger" onClick={() => void save(true)}>
						Save and drop them
					</Button>
				</ModalActions>
			</Modal>
			<Modal open={leaving !== undefined} onClose={() => setLeaving(undefined)} title={`Leave ${detail?.plan.name ?? 'the plan'} with unsaved edits?`} className="max-w-md">
				<p className="m-0">{edits.length === 0 ? 'The edits were not saved.' : `These edits were not saved: ${edits.length === 1 ? edits[0] : `${edits.slice(0, -1).join(', ')}, and ${edits.at(-1)}`}.`} Leaving discards them, unless you save them first.</p>
				<ModalActions>
					<Button
						variant="secondary"
						className="mr-auto text-danger"
						onClick={() => {
							const proceed = leaving
							setLeaving(undefined)
							if (detail) take(detail)
							proceed?.()
						}}
					>
						Discard
					</Button>
					<Button variant="secondary" data-autofocus onClick={() => setLeaving(undefined)}>
						Cancel
					</Button>
					<Button
						variant="primary"
						onClick={async () => {
							const proceed = leaving
							setLeaving(undefined)
							if (await save()) proceed?.()
						}}
					>
						Save and leave
					</Button>
				</ModalActions>
			</Modal>
		</WorkspaceLayout>
	)
}
