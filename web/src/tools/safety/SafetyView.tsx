import type { OperationDevice, SafetyArm, SafetyArmRequest, SafetyStep } from 'api'
import { type ReactNode, useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../../equipment-control/control'
import { DeviceLink } from '../../equipment-control/DeviceLink'
import { SAFETY_MONITOR_ROLE_BLOCKERS } from '../../equipment/equipment'
import { EquipmentSetupButton } from '../../equipment/EquipmentSetupButton'
import { type RoleDevice, useRoleDevice, useWatchedDevices } from '../../equipment/useEquipment'
import { formatClockDuration, formatLocalTime, formatSentence } from '../../format'
import { useActiveTimeZone } from '../../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { DataList, DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { SectionHeading } from '../../ui/SectionHeading'
import { TONE_TEXT } from '../../ui/StatusBadge'
import { Cell, Row, Table } from '../../ui/Table'
import { useNow } from '../../useNow'
import { armSafety, disarmSafety, loadSafetyTransitions, SAFETY_STEP_LABELS, SAFETY_STEP_STATES, SAFETY_TRANSITION_LABELS, safetyHeadline, safetyKey, safetyState, setupSafetyArm, setupSafetyPolicy } from './safety'
import { SafetyPanel } from './SafetyPanel'

// Safety tool, for the SAFETY_MONITOR of the active profile's Equipment Setup: the monitor, the state Safety reads from
// it, the steps of the latest shutdown, and the recent transitions; the contextual panel Safety Policy (SafetyPanel.tsx)
// holds the policy and the devices a shutdown commands. This view owns the workspace actions Arm and Disarm. Arm sends the
// monitor, the MOUNT, DOME, and COVER, the MAIN_CAMERA and GUIDE_CAMERA of the setup, and the policy the profile remembers
// for the monitor. The monitor is never chosen here: a missing or unavailable one is reported and Arm is disabled, and so
// is a weather station standing in for the monitor (RoleDefinition.standIn) that does not judge its readings. Safety
// is the server's, so changing profile, setup, or workspace, or closing the tab, leaves it armed with the devices it was
// armed with; a restart of the server disarms it.

// Safety tool.
export function SafetyView() {
	const monitor = useRoleDevice('SAFETY_MONITOR')
	const mount = useRoleDevice('MOUNT')
	const dome = useRoleDevice('DOME')
	const cover = useRoleDevice('COVER')
	const mainCamera = useRoleDevice('MAIN_CAMERA')
	const guideCamera = useRoleDevice('GUIDE_CAMERA')
	const profile = activeProfile(useSnapshot(profileState))
	const state = useSnapshot(safetyState)
	const control = useSnapshot(controlRuntime)
	const device = monitor.device
	const unjudged = device?.type === 'weather' && watchedDeviceState(control, 'weather', device)?.hasSafety !== true
	const blocker = monitor.status !== 'connected' ? SAFETY_MONITOR_ROLE_BLOCKERS[monitor.status] : unjudged ? `${device.name} does not judge its readings.` : undefined
	// The arm of the setup's monitor, also while its device is gone from the connection and the server keeps it armed.
	const setup = activeSetup(profile)
	const arm = setupSafetyArm(state.arms, setup.SAFETY_MONITOR?.equipmentId, device)
	const key = arm ? safetyKey(arm.connectionId, arm.deviceId) : device ? safetyKey(device.connectionId, device.id) : undefined
	const pending = key ? state.pending[key] : undefined
	const error = key ? state.errors[key] : undefined
	const now = useNow(arm !== undefined)
	const armId = arm?.armId
	const policy = setupSafetyPolicy(profile.settings, setup)

	const armConnectionId = arm?.connectionId
	const armDeviceId = arm?.deviceId

	useEffect(() => {
		if (armConnectionId && armDeviceId) void loadSafetyTransitions(safetyState, armConnectionId, armDeviceId)
	}, [armConnectionId, armDeviceId, armId])

	// Arms the monitor with the devices of the setup and the policy of the profile.
	function armMonitor() {
		if (!device) return
		const operationDevice = (role: RoleDevice): OperationDevice | undefined => role.device && { connectionId: role.device.connectionId, deviceId: role.device.id }
		const cameras = [mainCamera, guideCamera].flatMap((role) => operationDevice(role) ?? [])
		const request: SafetyArmRequest = { mount: operationDevice(mount), dome: operationDevice(dome), cover: operationDevice(cover), cameras, policy }
		void armSafety(safetyState, device.connectionId, device.id, request)
	}

	function disarmMonitor() {
		if (arm) void disarmSafety(safetyState, arm.connectionId, arm.deviceId)
	}

	const actions = (
		<Actions>
			{arm ? (
				<Button variant="secondary" disabled={!!pending} title={arm.shuttingDown ? 'The shutdown in progress completes.' : undefined} onClick={disarmMonitor}>
					{pending === 'disarm' ? 'Disarming…' : 'Disarm'}
				</Button>
			) : (
				<Button disabled={!device || !!blocker || !!pending} title={blocker ?? (pending ? 'Waiting for the server to answer.' : undefined)} onClick={armMonitor}>
					{pending === 'arm' ? 'Arming…' : 'Arm'}
				</Button>
			)}
		</Actions>
	)

	const panel = <SafetyPanel monitor={monitor} identity={setup.SAFETY_MONITOR} arm={arm} policy={policy} />

	return (
		<WorkspaceLayout workspace="tools" title="Safety" actions={actions} panel={{ title: 'Safety Policy', content: panel }}>
			<div className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-5xl flex-col gap-5 p-4">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm leading-5">
						<span className="text-ink-300">Safety monitor</span>
						<span className="min-w-0 truncate text-ink-100">
							<DeviceLink device={device} fallback={monitor.status === 'notSelected' ? 'None selected' : 'Unavailable'} />
						</span>
						{blocker && !arm && <span className="text-ink-300">{blocker}</span>}
						{monitor.status === 'notSelected' && <EquipmentSetupButton />}
					</div>
					{error && <Notice error>{formatSentence(error)}</Notice>}
					<div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
						<StatusSection arm={arm} now={now} />
						<StepsSection arm={arm} />
					</div>
					<EventsSection safetyKey={key} now={now} />
					<Notice>
						Once the monitor reads unsafe for the unsafe delay, Safety stops whatever holds the guarded devices (captures, guiding, Auto Focus, wizards, the Meridian Flip Executor) and shuts the observatory down in order. A disconnected monitor reads unsafe, and a weather station reads safe only while its
						driver judges its readings safe. Safe again, nothing reopens or resumes by itself, and a restart of the server leaves Safety disarmed.
					</Notice>
				</div>
			</div>
		</WorkspaceLayout>
	)
}

// Titled section of the Safety tool, set apart from the one above it by a line.
function SafetySection({ title, children }: { readonly title: string; readonly children: ReactNode }) {
	return (
		<section className="flex min-w-0 flex-col gap-3 border-t border-line-100 pt-3">
			<SectionHeading as="h2">{title}</SectionHeading>
			{children}
		</section>
	)
}

// State of the armed monitor at instant now (Unix milliseconds): the headline with the delay left, what the monitor
// reads, since when, and how many shutdowns ran.
function StatusSection({ arm, now }: { readonly arm?: SafetyArm; readonly now: number }) {
	const timeZone = useActiveTimeZone()

	if (!arm) {
		return (
			<SafetySection title="Status">
				<Notice>Safety is disarmed: nothing watches the monitor. Arm it to shut the observatory down when it reads unsafe.</Notice>
			</SafetySection>
		)
	}

	const [headline, tone] = safetyHeadline(arm, now)

	return (
		<SafetySection title="Status">
			<p className={`text-lg leading-7 font-medium tabular-nums ${TONE_TEXT[tone]}`}>{headline}</p>
			<DataList>
				<DataRow label="Monitor reads" tone={arm.safe ? 'success' : 'danger'}>
					{arm.available ? (arm.safe ? 'Safe' : 'Unsafe') : 'Unavailable'}
				</DataRow>
				<DataRow label="Since">{formatLocalTime(arm.since, timeZone, now)}</DataRow>
				<DataRow label="For">{formatClockDuration((now - arm.since) / 1000)}</DataRow>
				<DataRow label="Shutdowns">{arm.episode}</DataRow>
			</DataList>
		</SafetySection>
	)
}

// Steps of the latest shutdown of the armed monitor, in the order they run, with the device each commands.
function StepsSection({ arm }: { readonly arm?: SafetyArm }) {
	const { devices } = useWatchedDevices()
	const name = (step: SafetyStep) => (step.device ? (devices.find((device) => device.connectionId === step.device?.connectionId && device.id === step.device.deviceId)?.name ?? step.device.deviceId) : '')

	return (
		<SafetySection title="Shutdown">
			{arm && arm.steps.length > 0 ? (
				<Table columns={['Step', 'Device', 'State']}>
					{arm.steps.map((step, index) => {
						const [label, tone] = SAFETY_STEP_STATES[step.state]

						return (
							<Row key={`${step.kind}:${step.device?.deviceId ?? index}`} title={step.reason}>
								<Cell>{SAFETY_STEP_LABELS[step.kind]}</Cell>
								<Cell>{name(step)}</Cell>
								<Cell className={TONE_TEXT[tone]}>{step.reason ? `${label}: ${formatSentence(step.reason)}` : label}</Cell>
							</Row>
						)
					})}
				</Table>
			) : (
				<Notice>No shutdown ran since Safety was armed.</Notice>
			)}
		</SafetySection>
	)
}

// Recent transitions of the armed monitor, newest first, at instant now (Unix milliseconds).
function EventsSection({ safetyKey: key, now }: { readonly safetyKey?: string; readonly now: number }) {
	const timeZone = useActiveTimeZone()
	const state = useSnapshot(safetyState)
	const transitions = key ? (state.transitions[key] ?? []) : []

	return (
		<SafetySection title="Recent Events">
			{transitions.length > 0 ? (
				<div className="max-h-80 overflow-y-auto">
					<Table columns={['Time', 'Event', 'Steps not done']}>
						{transitions.toReversed().map((transition) => (
							<Row key={transition.transitionId}>
								<Cell numeric>{formatLocalTime(transition.at, timeZone, now)}</Cell>
								<Cell>{SAFETY_TRANSITION_LABELS[transition.kind]}</Cell>
								<Cell>{transition.steps?.map((step) => SAFETY_STEP_LABELS[step.kind]).join(', ') ?? ''}</Cell>
							</Row>
						))}
					</Table>
				</div>
			) : (
				<Notice>No events yet; the server keeps them while Safety is armed.</Notice>
			)}
		</SafetySection>
	)
}
