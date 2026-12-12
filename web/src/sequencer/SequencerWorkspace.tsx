import type { SequencerPlan, SequencerProgressLoss } from 'api'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { downloadText } from '../download'
import { controlRuntime } from '../equipment-control/control'
import { roleDevice } from '../equipment/equipment'
import { filterSlotName } from '../equipment/filterslots'
import { useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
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
import { clonePlan, duplicatePlan, exportPlanFile, newPlan } from './plan'
import { PlanEditor, type PlanEditorFocus, type PlanSection } from './PlanEditor'
import { ProgressView } from './ProgressView'
import { RunPanel } from './RunPanel'
import { deletePlan, importPlan, lastRunOf, loadPlan, loadWindows, RUN_STATE_LABELS, RUN_STATE_TONES, savePlan, sequencerState } from './sequencer'
import { dithersFromProfile, settingsFromProfile } from './settings'

// Sequencer workspace: the plans on the left, with New and Import above them, each with its frames and the state of its
// running or last run, or Unsaved while the one shown has edits; on a phone the plan is chosen in the header instead, and
// New and Import join the menu of the plan. The plan shown is in the middle, edited in its editor or followed in its
// Progress view, which are kept apart; a plan that ran opens on its Progress, which leads with its run, and any other on
// its editor. The header saves (also with Ctrl+S or Cmd+S anywhere in the workspace) and reverts the draft, and its menu
// duplicates, exports, or deletes the plan; where the Run panel is a drawer, a Run button opens it. The Run panel beside
// them validates, starts, and stops the runs, and asks the editor to show the part of the plan a problem is about. The
// editor works on a draft saved explicitly; a save that would drop frames already acquired names them for confirmation
// first, and reverting, leaving, or closing the tab with edits asks first. A run is the server's: leaving the workspace
// or closing the tab changes nothing of it.

// What the middle of the workspace shows for the plan.
type SequencerView = 'plan' | 'progress'

// Words of each view.
const VIEW_LABELS: Readonly<Record<SequencerView, string>> = { plan: 'Plan', progress: 'Progress' }

// Message of a save refused because another tab saved the plan first.
const CONFLICT_TEXT = 'Another tab saved this plan while you edited it. Revert takes its version; saving yours is refused.'

// Sequencer workspace.
export function SequencerWorkspace() {
	const state = useSnapshot(sequencerState)
	const { route } = useSnapshot(routeState)
	const profile = activeProfile(useSnapshot(profileState))
	const site = useActiveSite()
	const watched = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const narrow = useMediaQuery(NARROW_SCREEN)
	const panel = useWorkspacePanel('sequencer', 'context')
	const planId = route.workspace === 'sequencer' ? (route.plan ?? state.plans[0]?.id) : undefined
	const detail = planId === undefined ? undefined : state.details[planId]
	const summary = state.plans.find((plan) => plan.id === planId)
	const [draft, setDraft] = useState<SequencerPlan>()
	// Saved plan the draft was taken from, and its revision, which a save is checked against.
	const [base, setBase] = useState<{ readonly plan: SequencerPlan; readonly revision: number }>()
	const [view, setView] = useState<SequencerView>('plan')
	const [focus, setFocus] = useState<PlanEditorFocus>()
	const [error, setError] = useState<string>()
	const [losses, setLosses] = useState<readonly SequencerProgressLoss[]>()
	const [leaving, setLeaving] = useState<() => void>()
	const [deleting, setDeleting] = useState(false)
	const [menu, setMenu] = useState<{ readonly x: number; readonly y: number }>()
	const fileRef = useRef<HTMLInputElement>(null)
	const dirty = draft !== undefined && base !== undefined && JSON.stringify(draft) !== JSON.stringify(base.plan)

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

	// A plan that ran opens on its Progress, which leads with its run; any other on its editor.
	useEffect(() => {
		if (planId !== undefined) setView(lastRunOf(sequencerState, planId) ? 'progress' : 'plan')
		setFocus(undefined)
	}, [planId, state.loaded])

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
		else take(saved.detail)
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
	}

	// Shows a section of the editor.
	function showSection(section: PlanSection) {
		setView('plan')
		setFocus({ section, at: Date.now() })
	}

	const running = new Set(Object.values(state.runs).flatMap((run) => (run.endedAt === undefined ? [run.planId] : [])))
	const isRunning = detail !== undefined && running.has(detail.plan.id)
	const blockName = (blockId: string) => {
		for (const target of detail?.plan.targets ?? []) for (const block of target.blocks) if (block.id === blockId) return `${target.name} · ${block.filter ?? 'no filter'} ${block.exposure} s`
		return blockId
	}

	const createNew = () => void create(newPlan(`Plan ${state.plans.length + 1}`, settingsFromProfile(profile, slotNames())))
	const importNew = () => fileRef.current?.click()

	// Actions of the plan's menu: on a phone also New and Import, whose place beside the list is gone.
	const planItems: ContextMenuItem[] = [
		...(narrow
			? [
					{ label: 'New plan', onSelect: createNew },
					{ label: 'Import a plan', onSelect: importNew },
				]
			: []),
		...(detail
			? [
					{ label: 'Duplicate', onSelect: () => void create(duplicatePlan(detail.plan, `${detail.plan.name} copy`)) },
					{ label: 'Export', onSelect: () => downloadText(JSON.stringify(exportPlanFile(detail.plan), null, 2), `${detail.plan.name}.json`, 'application/json') },
					{ label: 'Delete', onSelect: () => setDeleting(true), disabledReason: isRunning ? 'The plan is running' : undefined },
				]
			: []),
	]

	// Opens the plan's menu under the control pressed.
	function openMenu(event: { readonly currentTarget: HTMLElement }) {
		const box = event.currentTarget.getBoundingClientRect()
		setMenu({ x: box.left, y: box.bottom + 4 })
	}

	const actions = (
		<>
			{detail && (
				<>
					<Button disabled={!dirty} title={dirty ? 'Save (Ctrl+S)' : 'No edits to save'} onClick={() => void save()}>
						Save
					</Button>
					<ConfirmButton title={`Discard the edits of ${detail.plan.name}?`} message="The plan goes back to how it was last saved." confirmLabel="Discard" destructive disabled={!dirty} tooltip={dirty ? undefined : 'No edits to revert'} onConfirm={() => take(detail)}>
						Revert
					</ConfirmButton>
				</>
			)}
			{narrow ? (
				<Button variant="secondary" onClick={openMenu}>
					Plan actions
				</Button>
			) : (
				detail && <IconButton icon="more" label={`Actions of ${detail.plan.name}`} pressed={menu !== undefined} onClick={openMenu} />
			)}
		</>
	)

	const views = detail && <SegmentedControl options={['plan', 'progress'] as const} value={view} format={(value) => VIEW_LABELS[value]} onChange={setView} />
	const context = (
		<>
			{narrow && planId !== undefined && state.plans.length > 0 && <Select options={state.plans.map((plan) => plan.id)} value={planId} format={(id) => state.plans.find((plan) => plan.id === id)?.name ?? 'Plan'} onChange={(id) => open(id)} title="Plan shown" />}
			{views}
			{!panel.docked && !panel.open && detail && (
				<Button variant="secondary" onClick={() => panel.setOpen(true)}>
					Run
				</Button>
			)}
		</>
	)

	return (
		<WorkspaceLayout workspace="sequencer" title="Sequencer" context={context} actions={actions} panelState={panel} panel={{ title: 'Run', content: <RunPanel detail={detail} dirty={dirty} onShowTarget={showTarget} onShowSection={showSection} onShowProgress={() => setView('progress')} /> }}>
			<div className="flex h-full min-h-0">
				{!narrow && (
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
								{state.plans.map((plan) => {
									const last = running.has(plan.id) ? undefined : lastRunOf(state, plan.id)
									const meta = running.has(plan.id) ? <StatusBadge tone="active" label="Running" /> : plan.id === planId && dirty ? <StatusBadge tone="warning" label="Unsaved" /> : last ? <StatusBadge tone={RUN_STATE_TONES[last.state]} label={RUN_STATE_LABELS[last.state]} /> : undefined
									return <ListItem key={plan.id} title={plan.name} description={`${plan.acquired} of ${plan.total} frames · ${plan.targets} ${plan.targets === 1 ? 'target' : 'targets'}`} meta={meta} selected={plan.id === planId} onClick={() => open(plan.id)} />
								})}
							</List>
						</div>
					</div>
				)}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{!draft || !detail ? (
						<EmptyState
							title={state.plans.length === 0 ? 'No plan' : 'Loading the plan…'}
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
									windows={state.windows[detail.plan.id]}
									filters={slotNames()}
									focus={focus}
									profileName={profile.name}
									onCopySettings={() => setDraft({ ...draft, settings: settingsFromProfile(profile, slotNames()) })}
									ditherVariants={() => dithersFromProfile(profile)}
								/>
							) : (
								<ProgressView detail={detail} />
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
			<ContextMenu at={menu} title={detail?.plan.name} items={planItems} onClose={() => setMenu(undefined)} />
			<Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete ${detail?.plan.name ?? 'the plan'}?`} className="max-w-md">
				<p className="m-0">The plan is deleted with its progress{summary && summary.acquired > 0 ? `, ${summary.acquired} of ${summary.total} frames` : ''}. The frames on disk and the history of its runs stay.</p>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => setDeleting(false)}>
						Keep it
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
						Keep editing
					</Button>
					<Button variant="danger" onClick={() => void save(true)}>
						Save and drop them
					</Button>
				</ModalActions>
			</Modal>
			<Modal open={leaving !== undefined} onClose={() => setLeaving(undefined)} title={`Discard the edits of ${detail?.plan.name ?? 'the plan'}?`} className="max-w-md">
				<p className="m-0">The edits were not saved. Leaving discards them, unless you save them first.</p>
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
						Keep editing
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
