import type { SequencerRunRecord, SequencerRunSnapshot } from 'api'
import { cn } from 'cn'
import { type ReactNode, useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { deviceState, openEquipmentSetup, ROLE_STATUS_LABELS, roleStatus } from '../equipment/equipment'
import { ROLES } from '../equipment/roles'
import { useClosedEquipment, useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { formatList } from '../format'
import { openObservingSites } from '../location/site'
import { useActiveSite } from '../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { PlanNight } from '../sequencer/PlanNight'
import { RunReport } from '../sequencer/RunReport'
import { loadPlan, loadWindows, runBadge, sequencerState } from '../sequencer/sequencer'
import { navigate, routeState, toolRoute } from '../shell/route'
import { roleAbsent } from '../shell/statusbar/selectors'
import { EmptyState } from '../shell/WorkspaceLayout'
import { safetyAnchor, safetyHeadline, safetyState, setupSafetyArm } from '../tools/safety/safety'
import { Button } from '../ui/Button'
import { DataList, DataRow, type DataRowProps } from '../ui/DataRow'
import { SectionHeading } from '../ui/SectionHeading'
import { StatusBadge } from '../ui/StatusBadge'
import { Tile } from '../ui/Tile'
import { useNow } from '../useNow'
import type { FirstLightStep, FirstLightStepId } from './firstlight'

// What Tonight shows while nothing runs. Before the first frame of a profile: the first light checklist, numbered, each
// step with whether it is done in words and the button that opens where it is done. Once the rig is ready: whether the
// profile is ready (its site, its connections, the devices of its setup, Safety), then each plan of the Sequencer with
// what a run of it would do tonight, and the way to the Sequencer. After a run ended: what became of it first, with the
// way to the Night Report. Nothing here connects, assigns, or starts anything: every button only opens the screen of
// its step.

// Most plans listed, most recently changed first: those the operator is working on, never the whole library.
const PLANS_SHOWN = 4

// Tone of a data row for each tone a headline of the app may have; the others read plain.
const ROW_TONES: Readonly<Record<string, DataRowProps['tone']>> = { danger: 'danger', warning: 'warning', success: 'success' }

// Title and button of each step of the first light checklist.
const STEPS: Readonly<Record<FirstLightStepId, { readonly title: string; readonly action: string; readonly open: () => void }>> = {
	site: { title: 'Observing site', action: 'Observing Sites', open: () => openObservingSites() },
	connection: { title: 'Connection', action: 'Open Connections', open: () => (connectionState.open = true) },
	camera: { title: 'Main Camera', action: 'Open Equipment Setup', open: () => openEquipmentSetup(deviceState, 'devices') },
}

// First light checklist: what the profile lacks before its first frame, in the order it is set up.
export function FirstLight({ steps }: { readonly steps: readonly FirstLightStep[] }) {
	const site = useActiveSite()
	const { connections, status } = useProfileConnections()
	const camera = useRoleDevice('MAIN_CAMERA')

	// What each step has, or what it lacks.
	const details: Readonly<Record<FirstLightStepId, string>> = {
		site: site ? site.name : 'No observing site is chosen for this profile.',
		connection: status === 'connected' || status === 'partial' ? connections.map(({ connection }) => connection.name).join(', ') : connections.length === 0 ? 'This profile uses no connection.' : 'No connection of this profile is open.',
		camera: camera.device ? `${camera.device.name}: ${ROLE_STATUS_LABELS[camera.status]}` : ROLE_STATUS_LABELS[camera.status],
	}

	return (
		<EmptyState
			title="Ready for first light"
			description="Three things stand between this profile and its first frame. Each step opens where it is done."
			action={
				<div className="flex w-full max-w-lg flex-col items-center gap-3">
					<ol className="m-0 flex w-full list-none flex-col gap-2 p-0 text-left text-sm">
						{steps.map((step, index) => (
							<StepRow key={step.id} step={step} number={index + 1} detail={details[step.id]}>
								<Button variant="secondary" onClick={STEPS[step.id].open}>
									{STEPS[step.id].action}
								</Button>
							</StepRow>
						))}
					</ol>
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'equipment' })}>
						Open Equipment
					</Button>
				</div>
			}
		/>
	)
}

// Row of a step: its number, title, what it has or lacks, whether it is done, and its button.
function StepRow({ step, number, detail, children }: { readonly step: FirstLightStep; readonly number: number; readonly detail: string; readonly children: ReactNode }) {
	return (
		<li className="flex items-center gap-3 rounded-md bg-base-000 px-3 py-2">
			<span className="w-4 flex-none font-mono text-ink-300 tabular-nums">{number}</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-ink-100">{STEPS[step.id].title}</span>
				<span className="truncate text-xs leading-4 text-ink-300" title={detail}>
					{detail}
				</span>
			</span>
			<span className={cn('flex-none text-xs', step.done ? 'text-success' : 'text-ink-300')}>{step.done ? 'Done' : 'To do'}</span>
			{children}
		</li>
	)
}

// What Tonight shows while nothing runs and the profile lacks nothing: the run that just ended, when one did, then the
// readiness of the profile and the plans of the Sequencer.
export function NightOverview({ ended, zone }: { readonly ended?: SequencerRunSnapshot | SequencerRunRecord; readonly zone: string }) {
	return (
		<div className="h-full overflow-y-auto">
			<div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
				{ended && <LastRun run={ended} zone={zone} />}
				<Readiness />
				<Plans zone={zone} />
			</div>
		</div>
	)
}

// The run a night just ended with: its plan, how it ended, and its report, with the ways to the Night Report, where the
// night is reviewed, and to the reports of the plan.
function LastRun({ run, zone }: { readonly run: SequencerRunSnapshot | SequencerRunRecord; readonly zone: string }) {
	const { details } = useSnapshot(sequencerState)
	const badge = runBadge(run)

	return (
		<Tile>
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading>Last run</SectionHeading>
				<span className="text-sm font-medium text-ink-100">{run.planName}</span>
				<StatusBadge tone={badge.tone} label={badge.label} />
				<span className="ml-auto flex flex-wrap gap-2">
					<Button variant="secondary" onClick={() => navigate(routeState, toolRoute('night-report'))}>
						Open Night Report
					</Button>
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'sequencer', ...(run.planId !== undefined && { plan: run.planId }) })}>
						Open in Sequencer
					</Button>
				</span>
			</div>
			<RunReport run={run} zone={zone} plan={run.planId === undefined ? undefined : details[run.planId]?.plan} />
		</Tile>
	)
}

// Whether the profile is ready for a night: its site, its connections, the devices of its setup, and Safety, each in
// words, with the ways to Equipment and to the weather of the night.
function Readiness() {
	const site = useActiveSite()
	const { connections, status } = useProfileConnections()
	const profiles = useSnapshot(profileState)
	const devices = useWatchedDevices()
	const closed = useClosedEquipment()
	const safety = useSnapshot(safetyState)
	const setup = activeSetup(activeProfile(profiles))
	const arm = setupSafetyArm(safety.arms, safetyAnchor(setup)?.equipmentId)
	const now = useNow(arm?.state === 'unsafePending' || arm?.state === 'recovering')
	const statuses = ROLES.map(({ role }) => roleStatus(setup, role, devices, closed)).filter((each) => each !== 'notSelected')
	const absent = statuses.filter(roleAbsent).length
	const connected = statuses.filter((each) => each === 'connected').length
	const [headline, tone] = safetyHeadline(arm, now)
	const open = status === 'connected' || status === 'partial'

	return (
		<Tile>
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading>Readiness</SectionHeading>
				<span className="ml-auto flex flex-wrap gap-2">
					<Button variant="secondary" onClick={() => navigate(routeState, toolRoute('astro-weather'))}>
						Open Weather
					</Button>
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'equipment' })}>
						Open Equipment
					</Button>
				</span>
			</div>
			<DataList>
				<DataRow label="Observing site" tone={site ? undefined : 'warning'}>
					{site ? site.name : 'None chosen'}
				</DataRow>
				<DataRow label="Connections" tone={open ? undefined : 'warning'}>
					{connections.length === 0 ? 'None used' : `${formatList(connections.map(({ connection }) => connection.name))} · ${status === 'connected' ? 'Connected' : status === 'partial' ? 'Partly connected' : status === 'connecting' ? 'Connecting' : 'Not connected'}`}
				</DataRow>
				<DataRow label="Devices of the setup" tone={absent > 0 ? 'danger' : undefined}>
					{statuses.length === 0 ? 'None assigned' : absent > 0 ? `${connected} of ${statuses.length} connected · ${absent} not connected` : `${connected} of ${statuses.length} connected`}
				</DataRow>
				<DataRow label="Safety" tone={ROW_TONES[tone]}>
					{headline}
				</DataRow>
			</DataList>
		</Tile>
	)
}

// The plans of the Sequencer changed last, each with what a run of it would do tonight, or the way to make the first.
function Plans({ zone }: { readonly zone: string }) {
	const { plans, loaded } = useSnapshot(sequencerState)

	if (plans.length === 0) {
		return (
			<Tile>
				<SectionHeading>Plans</SectionHeading>
				<p className="m-0 text-sm leading-5 text-ink-300">{loaded ? 'No plan yet. A plan lists the targets of a night, and the Sequencer runs it.' : 'Reading the plans…'}</p>
				{loaded && (
					<div>
						<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'sequencer' })}>
							Make a plan
						</Button>
					</div>
				)}
			</Tile>
		)
	}

	return (
		<>
			{plans.slice(0, PLANS_SHOWN).map((plan) => (
				<PlanTile key={plan.id} planId={plan.id} name={plan.name} zone={zone} />
			))}
			{plans.length > PLANS_SHOWN && (
				<div>
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'sequencer' })}>
						{`Open the other ${plans.length - PLANS_SHOWN} in the Sequencer`}
					</Button>
				</div>
			)}
		</>
	)
}

// A plan with what a run of it would do tonight at the active site, read through the mirror of the Sequencer, and the
// way to it in the Sequencer, where it is edited and started.
function PlanTile({ planId, name, zone }: { readonly planId: string; readonly name: string; readonly zone: string }) {
	const state = useSnapshot(sequencerState)
	const site = useActiveSite()
	const detail = state.details[planId]
	const known = state.windows[planId] !== undefined

	// Asks the mirror of the Sequencer for the plan and its windows tonight, which a tab opened on Tonight has not read.
	useEffect(() => {
		if (!detail) void loadPlan(sequencerState, planId)
	}, [planId, detail === undefined])
	useEffect(() => {
		if (site && !known) void loadWindows(sequencerState, planId, site)
	}, [planId, site, known])

	return (
		<Tile>
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading>Plan</SectionHeading>
				<span className="text-sm font-medium text-ink-100">{name}</span>
				<span className="ml-auto">
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'sequencer', plan: planId })}>
						Open in Sequencer
					</Button>
				</span>
			</div>
			{detail && known ? <PlanNight detail={detail} zone={zone} timeline heading="" /> : <p className="m-0 text-sm leading-5 text-ink-300">{site ? 'Computing what a run of it would do tonight…' : 'Choose an observing site to see when its targets are up.'}</p>}
		</Tile>
	)
}
