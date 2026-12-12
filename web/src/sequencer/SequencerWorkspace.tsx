import type { SequencerPlan, SequencerProgressLoss } from 'api'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { downloadText } from '../download'
import { controlRuntime } from '../equipment-control/control'
import { roleDevice } from '../equipment/equipment'
import { useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { navigate, redirect, routeState, setLeaveGuard } from '../shell/route'
import { EmptyState, WorkspaceLayout } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { SegmentedControl } from '../ui/SegmentedControl'
import { StatusBadge } from '../ui/StatusBadge'
import { clonePlan, duplicatePlan, exportPlanFile, newPlan } from './plan'
import { PlanEditor } from './PlanEditor'
import { ProgressView } from './ProgressView'
import { RunPanel } from './RunPanel'
import { deletePlan, importPlan, loadPlan, loadWindows, savePlan, sequencerState } from './sequencer'
import { settingsFromProfile } from './settings'

// Sequencer workspace: the plans on the left (New, Duplicate, Import, Export, Delete; a running plan shows a badge), the
// plan shown in the middle, edited in its editor or followed in its Progress view, which are kept apart, and the Run panel
// beside them (validation, start, the monitor of the runs, Stop). The editor works on a draft saved explicitly; a save that
// would drop frames already acquired names them for confirmation first. A run is the server's: leaving the workspace or
// closing the tab changes nothing of it.

// What the middle of the workspace shows for the plan.
type SequencerView = 'plan' | 'progress'

// Words of each view.
const VIEW_LABELS: Readonly<Record<SequencerView, string>> = { plan: 'Plan', progress: 'Progress' }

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
	const [draft, setDraft] = useState<SequencerPlan>()
	// Saved plan the draft was taken from, and its revision, which a save is checked against.
	const [base, setBase] = useState<{ readonly plan: SequencerPlan; readonly revision: number }>()
	const [view, setView] = useState<SequencerView>('plan')
	const [error, setError] = useState<string>()
	const [losses, setLosses] = useState<readonly SequencerProgressLoss[]>()
	const [leaving, setLeaving] = useState<() => void>()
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
			setError('Another tab saved this plan while you edited it. Revert takes its version; saving yours is refused.')
		}
	}, [detail?.plan.id, detail?.revision])

	// The windows of the targets tonight at the active site, read again after each save.
	useEffect(() => {
		if (planId !== undefined && site) void loadWindows(sequencerState, planId, site)
	}, [planId, detail?.revision, site])

	// Holds every navigation away from a plan with unsaved edits.
	useEffect(() => {
		if (!dirty) return undefined
		return setLeaveGuard((proceed) => {
			setLeaving(() => proceed)
			return false
		})
	}, [dirty])

	// Slot names of the setup's wheel, which name the filters the forms keep by slot.
	function wheelNames() {
		const wheel = roleDevice(activeSetup(profile), 'FILTER_WHEEL', watched)
		return wheel ? control.states.wheel[wheel.id]?.names : undefined
	}

	function open(id?: string) {
		navigate(routeState, id === undefined ? { workspace: 'sequencer' } : { workspace: 'sequencer', plan: id })
	}

	async function create(plan: SequencerPlan) {
		const saved = await savePlan(sequencerState, plan, 0)
		if (saved.status === 'saved') open(plan.id)
		else setError(saved.status === 'failed' ? saved.error : 'The plan could not be created')
	}

	async function save(resetProgress = false) {
		if (!draft || !detail) return
		setLosses(undefined)
		const saved = await savePlan(sequencerState, draft, base?.revision ?? detail.revision, resetProgress)
		if (saved.status === 'progressReset') setLosses(saved.blocks)
		else if (saved.status === 'conflict') setError('Another tab saved this plan while you edited it. Revert takes its version; saving yours is refused.')
		else if (saved.status === 'failed') setError(saved.error)
		else take(saved.detail)
	}

	async function remove() {
		if (!detail) return
		const failed = await deletePlan(sequencerState, detail.plan.id)
		if (failed) setError(failed)
		else open()
	}

	async function importFile(file: File) {
		const imported = await importPlan(sequencerState, await file.text())
		if ('error' in imported) setError(imported.error)
		else open(imported.plan.id)
	}

	const running = new Set(Object.values(state.runs).flatMap((run) => (run.endedAt === undefined ? [run.planId] : [])))
	const blockName = (blockId: string) => {
		for (const target of detail?.plan.targets ?? []) for (const block of target.blocks) if (block.id === blockId) return `${target.name} · ${block.filter ?? 'no filter'} ${block.exposure} s`
		return blockId
	}

	const actions = (
		<>
			{detail && view === 'plan' && (
				<>
					<Button disabled={!dirty} onClick={() => void save()}>
						Save
					</Button>
					<Button variant="secondary" disabled={!dirty} onClick={() => take(detail)}>
						Revert
					</Button>
				</>
			)}
			<Button variant="secondary" onClick={() => void create(newPlan(`Plan ${state.plans.length + 1}`, settingsFromProfile(profile, wheelNames())))}>
				New
			</Button>
			<Button variant="secondary" onClick={() => fileRef.current?.click()}>
				Import
			</Button>
			<Button variant="secondary" disabled={!detail} onClick={() => detail && void create(duplicatePlan(detail.plan, `${detail.plan.name} copy`))}>
				Duplicate
			</Button>
			<Button variant="secondary" disabled={!detail} onClick={() => detail && downloadText(JSON.stringify(exportPlanFile(detail.plan), null, 2), `${detail.plan.name}.json`, 'application/json')}>
				Export
			</Button>
			<ConfirmButton title="Delete the plan" message="The plan and the progress of its blocks are deleted. The frames on disk and the history of its runs stay." confirmLabel="Delete" destructive disabled={!detail || running.has(detail.plan.id)} onConfirm={() => void remove()}>
				Delete
			</ConfirmButton>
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
		</>
	)

	return (
		<WorkspaceLayout workspace="sequencer" title="Sequencer" context={detail && <SegmentedControl options={['plan', 'progress'] as const} value={view} format={(value) => VIEW_LABELS[value]} onChange={setView} />} actions={actions} panel={{ title: 'Run', content: <RunPanel detail={detail} dirty={dirty} /> }}>
			<div className="flex h-full min-h-0">
				<div className="flex w-56 flex-none flex-col overflow-auto border-r border-line-100">
					<List emptyText={state.loaded ? 'No plan yet' : 'Loading…'}>
						{state.plans.map((plan) => (
							<ListItem key={plan.id} title={plan.name} description={`${plan.acquired} of ${plan.total} frames · ${plan.targets} targets`} meta={running.has(plan.id) ? <StatusBadge tone="active" label="Running" /> : undefined} selected={plan.id === planId} onClick={() => open(plan.id)} />
						))}
					</List>
				</div>
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{!draft || !detail ? (
						<EmptyState title={state.plans.length === 0 ? 'No plan' : 'Loading the plan…'} description="A plan holds the targets of a night, their blocks of exposures, and what to do at its start and its end." />
					) : (
						<>
							{error && (
								<div className="flex-none border-b border-line-100 px-4 py-2">
									<Notice error>{error}</Notice>
								</div>
							)}
							{view === 'plan' ? <PlanEditor key={detail.plan.id} plan={draft} onChange={setDraft} windows={state.windows[detail.plan.id]} onCopySettings={() => setDraft({ ...draft, settings: settingsFromProfile(profile, wheelNames()) })} /> : <ProgressView detail={detail} />}
						</>
					)}
				</div>
			</div>
			<Modal open={losses !== undefined} onClose={() => setLosses(undefined)} title="Drop acquired frames?">
				<p className="m-0">These blocks change their filter, binning, or readout mode, or are deleted, so their frames no longer count. The files on disk stay.</p>
				<ul className="my-2 pl-5">
					{losses?.map((loss) => (
						<li key={loss.blockId}>
							{blockName(loss.blockId)}: {loss.acquired} frames
						</li>
					))}
				</ul>
				<ModalActions>
					<Button variant="secondary" onClick={() => setLosses(undefined)}>
						Keep editing
					</Button>
					<Button variant="danger" onClick={() => void save(true)}>
						Save and drop them
					</Button>
				</ModalActions>
			</Modal>
			<Modal open={leaving !== undefined} onClose={() => setLeaving(undefined)} title="Discard the edits?">
				<p className="m-0">The edits of {detail?.plan.name} were not saved. Leaving them discards them.</p>
				<ModalActions>
					<Button variant="secondary" onClick={() => setLeaving(undefined)}>
						Keep editing
					</Button>
					<Button
						variant="danger"
						onClick={() => {
							const proceed = leaving
							setLeaving(undefined)
							if (detail) take(detail)
							proceed?.()
						}}
					>
						Discard
					</Button>
				</ModalActions>
			</Modal>
		</WorkspaceLayout>
	)
}
