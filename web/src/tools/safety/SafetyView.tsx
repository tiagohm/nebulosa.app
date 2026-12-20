import type { OperationDevice, SafetyArm, SafetyArmRequest, SafetySourceRef, SafetyStep, SafetyTransition } from 'api'
import { type ReactNode, useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../../equipment-control/control'
import { EquipmentSetupButton } from '../../equipment/EquipmentSetupButton'
import { equipmentName, inventoryState } from '../../equipment/inventory'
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
import {
	armSafety,
	disarmSafety,
	loadSafetyTransitions,
	SAFETY_CANDIDATE_READING_LABELS,
	SAFETY_SOURCE_KIND_LABELS,
	SAFETY_SOURCE_READING_LABELS,
	SAFETY_SOURCE_READING_TONES,
	SAFETY_STEP_LABELS,
	SAFETY_STEP_STATES,
	SAFETY_TRANSITION_LABELS,
	type SafetySourceCandidate,
	safetyHeadline,
	safetyRequestKey,
	safetyState,
	setupSafetyPolicy,
} from './safety'
import { SafetyPanel } from './SafetyPanel'
import { useSafetySetup } from './useSafety'

// Safety tool, for the observatory of the active profile's Equipment Setup, anchored to its MOUNT, else its DOME: the
// state Safety reads from the sources it watches, each source and what it reads, the steps of the latest shutdown, and the
// recent transitions; the contextual panel Safety Policy (SafetyPanel.tsx) holds the sources, the policy, and the devices
// a shutdown commands. This view owns the workspace actions Arm and Disarm. Arm sends the sources checked in the panel, the
// MOUNT, DOME, and COVER, the MAIN_CAMERA and GUIDE_CAMERA of the setup, and the policy the profile remembers for the
// anchor; it is disabled, saying why, without an anchor, without a source, or while a checked source is gone,
// disconnected, or not judging. Safety is the server's, so changing profile, setup, or workspace, or closing the tab,
// leaves it armed with what it was armed with; a restart of the server disarms it.

// Safety tool.
export function SafetyView() {
	const safety = useSafetySetup()
	const mount = useRoleDevice('MOUNT')
	const dome = useRoleDevice('DOME')
	const cover = useRoleDevice('COVER')
	const mainCamera = useRoleDevice('MAIN_CAMERA')
	const guideCamera = useRoleDevice('GUIDE_CAMERA')
	const profile = activeProfile(useSnapshot(profileState))
	const state = useSnapshot(safetyState)
	const control = useSnapshot(controlRuntime)
	const { anchor, arm, restoring, candidates, checked, sources, blocker } = safety
	const key = arm ? safetyRequestKey(arm) : restoring ? safetyRequestKey(restoring) : anchor?.equipmentId
	const pending = key ? state.pending[key] : undefined
	const error = key ? state.errors[key] : undefined
	const now = useNow(arm !== undefined)
	const armId = arm?.armId
	const policy = setupSafetyPolicy(profile.settings, activeSetup(profile))
	// Checked weather stations whose driver does not re-read its sensors periodically, which will soon read stale.
	const unperiodic = candidates.filter((candidate) => checked.includes(candidate.equipmentId) && candidate.source?.type === 'weather' && watchedDeviceState(control, 'weather', { connectionId: candidate.source.connectionId, id: candidate.source.deviceId })?.updatePeriod?.value === 0)

	useEffect(() => {
		if (armId) void loadSafetyTransitions(safetyState, armId)
	}, [armId])

	// Arms the observatory with the checked sources, the devices of the setup, and the policy of the profile.
	function armObservatory() {
		if (!anchor || !sources) return
		const operationDevice = (role: RoleDevice): OperationDevice | undefined => role.device && { connectionId: role.device.connectionId, deviceId: role.device.id }
		const cameras = [mainCamera, guideCamera].flatMap((role) => operationDevice(role) ?? [])
		const request: SafetyArmRequest = { sources, mount: operationDevice(mount), dome: operationDevice(dome), cover: operationDevice(cover), cameras, policy }
		void armSafety(safetyState, anchor.equipmentId, request)
	}

	function disarmObservatory() {
		const armed = arm ?? restoring
		if (armed) void disarmSafety(safetyState, armed)
	}

	const actions = (
		<Actions>
			{arm || restoring ? (
				<Button variant="secondary" disabled={!!pending} title={arm?.shuttingDown ? 'The shutdown in progress completes.' : undefined} onClick={disarmObservatory}>
					{pending === 'disarm' ? 'Disarming…' : 'Disarm'}
				</Button>
			) : (
				<Button disabled={!!blocker || !!pending} title={blocker ?? (pending ? 'Waiting for the server to answer.' : undefined)} onClick={armObservatory}>
					{pending === 'arm' ? 'Arming…' : 'Arm'}
				</Button>
			)}
		</Actions>
	)

	const panel = <SafetyPanel safety={safety} policy={policy} />

	return (
		<WorkspaceLayout workspace="equipment" title="Safety" actions={actions} panel={{ title: 'Safety Policy', content: panel }}>
			<div className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-5xl flex-col gap-5 p-4">
					{restoring && (
						<Notice error={restoring.unprotected}>
							{`Restoring after a restart of the server: Safety protects the observatory again once ${restoring.missing.length > 0 ? restoring.missing.join(', ') : 'its devices'} ${restoring.missing.length === 1 ? 'is' : 'are'} back.${restoring.unprotected ? ' Until then the observatory is not protected.' : ''}`}
						</Notice>
					)}
					{blocker && !arm && !restoring && (
						<div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm leading-5">
							<span className="text-ink-300">{blocker}</span>
							{!anchor && <EquipmentSetupButton />}
						</div>
					)}
					{error && <Notice error>{formatSentence(error)}</Notice>}
					{!arm && unperiodic.length > 0 && <Notice>{unperiodic.map((candidate) => candidate.name).join(', ')} does not re-read its sensors periodically (update period 0), so it will read stale, and so unsafe, shortly after its last report.</Notice>}
					<div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
						<StatusSection arm={arm} restoring={restoring !== undefined} now={now} />
						<StepsSection arm={arm} />
					</div>
					<SourcesSection arm={arm} candidates={candidates} checked={checked} now={now} />
					<EventsSection arm={arm} now={now} />
					<Notice>
						The observatory reads safe only while every source reads safe: a source that reads unsafe, is disconnected, stops judging, or, for a weather station, stops reporting, reads unsafe. Once it reads unsafe for the unsafe delay, Safety stops whatever holds the guarded devices (captures, guiding, Auto
						Focus, wizards, the Meridian Flip Executor) and shuts the observatory down in order. A safety monitor sends its status only when it changes, so a hung driver of one is not detected: pair it with a weather station. Safe again, nothing reopens or resumes by itself. A step that could not run
						because its device was gone runs again once it is back during the same unsafe episode, and a restart of the server restores Safety once the devices it guards are back.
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

// State of the armed observatory at instant now (Unix milliseconds): the headline with the delay left, what it reads, since
// when, and how many shutdowns ran. A restored arm waiting for its devices watches nothing yet.
function StatusSection({ arm, restoring, now }: { readonly arm?: SafetyArm; readonly restoring: boolean; readonly now: number }) {
	const timeZone = useActiveTimeZone()

	if (!arm) {
		return (
			<SafetySection title="Status">
				<Notice>{restoring ? 'Restoring: Safety watches the sources again once the devices it guards are back.' : 'Safety is disarmed: nothing watches the sources. Arm it to shut the observatory down when they read unsafe.'}</Notice>
			</SafetySection>
		)
	}

	const [headline, tone] = safetyHeadline(arm, now)

	return (
		<SafetySection title="Status">
			<p className={`text-lg leading-7 font-medium tabular-nums ${TONE_TEXT[tone]}`}>{headline}</p>
			<DataList>
				<DataRow label="Sources read" tone={arm.safe ? 'success' : 'danger'}>
					{arm.safe ? 'Safe' : 'Unsafe'}
				</DataRow>
				<DataRow label="Since">{formatLocalTime(arm.since, timeZone, now)}</DataRow>
				<DataRow label="For">{formatClockDuration((now - arm.since) / 1000)}</DataRow>
				<DataRow label="Shutdowns">{arm.episode}</DataRow>
			</DataList>
		</SafetySection>
	)
}

// Returns the name of a device of a watched connection by its ids, or undefined when it is not listed.
function useDeviceName() {
	const { devices } = useWatchedDevices()
	return (connectionId: string, deviceId: string) => devices.find((device) => device.connectionId === connectionId && device.id === deviceId)?.name
}

// Sources of the observatory: those it watches while armed, with what each reads, its last report for a weather
// station, and whether it tripped the latest shutdown; those checked while disarmed, with what each reads now.
function SourcesSection({ arm, candidates, checked, now }: { readonly arm?: SafetyArm; readonly candidates: readonly SafetySourceCandidate[]; readonly checked: readonly string[]; readonly now: number }) {
	const { equipment } = useSnapshot(inventoryState)
	const deviceName = useDeviceName()

	if (arm) {
		const tripped = (source: SafetySourceRef) => arm.tripped?.some((known) => known.type === source.type && known.deviceId === source.deviceId) === true

		return (
			<SafetySection title="Sources">
				<Table columns={['Source', 'Reading', 'Last report', 'Notes']}>
					{arm.sources.map((source) => (
						<Row key={`${source.type}:${source.deviceId}`}>
							<Cell>{deviceName(source.connectionId, source.deviceId) ?? (source.equipmentId ? equipmentName(equipment, source.equipmentId) : source.deviceId)}</Cell>
							<Cell className={TONE_TEXT[SAFETY_SOURCE_READING_TONES[source.reading]]}>{SAFETY_SOURCE_READING_LABELS[source.reading]}</Cell>
							<Cell numeric>{source.reportedAt === undefined ? '' : `${formatClockDuration((now - source.reportedAt) / 1000)} ago`}</Cell>
							<Cell>{tripped(source) ? 'Tripped the shutdown' : ''}</Cell>
						</Row>
					))}
				</Table>
			</SafetySection>
		)
	}

	const chosen = checked.map((equipmentId) => candidates.find((candidate) => candidate.equipmentId === equipmentId) ?? { equipmentId, name: equipmentName(equipment, equipmentId), kind: undefined, reading: undefined })

	return (
		<SafetySection title="Sources">
			{chosen.length > 0 ? (
				<Table columns={['Source', 'Kind', 'Reading']}>
					{chosen.map((candidate) => (
						<Row key={candidate.equipmentId}>
							<Cell>{candidate.name}</Cell>
							<Cell>{candidate.kind ? SAFETY_SOURCE_KIND_LABELS[candidate.kind] : ''}</Cell>
							<Cell className={candidate.reading ? TONE_TEXT[SAFETY_SOURCE_READING_TONES[candidate.reading]] : TONE_TEXT.danger}>{candidate.reading ? SAFETY_CANDIDATE_READING_LABELS[candidate.reading] : 'Not found'}</Cell>
						</Row>
					))}
				</Table>
			) : (
				<Notice>No source is chosen. Choose the safety monitors and weather stations to watch in Safety Policy.</Notice>
			)}
		</SafetySection>
	)
}

// Steps of the latest shutdown of the armed observatory, in the order they run, with the device each commands.
function StepsSection({ arm }: { readonly arm?: SafetyArm }) {
	const deviceName = useDeviceName()
	const name = (step: SafetyStep) => (step.device ? (deviceName(step.device.connectionId, step.device.deviceId) ?? step.device.deviceId) : '')

	return (
		<SafetySection title="Shutdown">
			{arm && arm.steps.length > 0 ? (
				<Table columns={['Step', 'Device', 'State']}>
					{arm.steps.map((step, index) => {
						const [label, tone] = SAFETY_STEP_STATES[step.state]
						const state = step.retry ? `Waiting for ${name(step) || 'its device'}` : step.reason ? `${label}: ${formatSentence(step.reason)}` : label

						return (
							<Row key={`${step.kind}:${step.device?.deviceId ?? index}`} title={step.reason}>
								<Cell>{SAFETY_STEP_LABELS[step.kind]}</Cell>
								<Cell>{name(step)}</Cell>
								<Cell className={TONE_TEXT[step.retry ? 'warning' : tone]}>{state}</Cell>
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

// Recent transitions of the armed observatory, newest first, at instant now (Unix milliseconds), with the sources and
// the steps not done each names.
function EventsSection({ arm, now }: { readonly arm?: SafetyArm; readonly now: number }) {
	const timeZone = useActiveTimeZone()
	const state = useSnapshot(safetyState)
	const deviceName = useDeviceName()
	const transitions = arm ? (state.transitions[arm.armId] ?? []) : []
	const details = (transition: SafetyTransition) => [...(transition.sources?.map((source) => deviceName(source.connectionId, source.deviceId) ?? source.deviceId) ?? []), ...(transition.steps?.map((step) => SAFETY_STEP_LABELS[step.kind]) ?? [])].join(', ')

	return (
		<SafetySection title="Recent Events">
			{transitions.length > 0 ? (
				<div className="max-h-80 overflow-y-auto">
					<Table columns={['Time', 'Event', 'Sources or steps not done']}>
						{transitions.toReversed().map((transition) => (
							<Row key={transition.transitionId}>
								<Cell numeric>{formatLocalTime(transition.at, timeZone, now)}</Cell>
								<Cell>{SAFETY_TRANSITION_LABELS[transition.kind]}</Cell>
								<Cell>{details(transition)}</Cell>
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
