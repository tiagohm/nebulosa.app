import type { DeviceSummary, SafetyArm, SafetyArmRequest, SafetyPolicy, SafetyRestoringArm, SafetySnapshot, SafetySourceReading, SafetySourceRef, SafetyState as SafetyArmState, SafetyStepKind, SafetyStepState, SafetyTransition, SafetyTransitionKind, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { watchedDeviceState, type ControlView } from '../../equipment-control/control'
import type { DeviceAssignment, EquipmentSetup } from '../../equipment/roles'
import { formatClockDuration } from '../../format'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../../http'
import { cameraCoolingSettings, safetyPreference } from '../../profile/profile'
import type { CameraCoolingSettings, ProfileSettings, SafetyPreference } from '../../profile/schema'
import type { StatusTone } from '../../ui/StatusBadge'

// Mirror of the armed observatories of the server, their recent transitions, and the requests this tab sends to arm,
// disarm, and change their policy, with the words and countdowns the Safety tool and the status bar read them by, and the
// safety sources of the watched connections the operator chooses from, each on its own connection. Safety is the
// server's: this mirror is fed by
// GET /api/safety and the safety:updated, safety:transition, and safety:restoring events, and no tab, profile, or route
// change arms or disarms an observatory. An observatory armed when the server last ran is restored by it, and waits,
// restoring, until its devices are back. Every decision is the server's; the tab only counts the delays down between publications.
//
// The observatory of an Equipment Setup is anchored to its MOUNT, or to its DOME without a mount, and the profile
// remembers its policy and checked sources by the equipment of that anchor. The sources are chosen here rather than by
// a role, since Safety only reads them; the devices a shutdown commands come from the setup.

// Most transitions kept per arm, as the server keeps them.
const TRANSITION_HISTORY = 100

// Armed observatories known to the tab and the requests in flight.
export interface SafetyMirror {
	// Armed observatories by arm id.
	arms: Record<string, SafetyArm>
	// Observatories restored by the server that wait for their devices, by arm id.
	restoring: Record<string, SafetyRestoringArm>
	// Recent transitions by arm id, oldest first.
	transitions: Record<string, SafetyTransition[]>
	// Request in flight, by safetyRequestKey: the equipment id of the anchor.
	pending: Record<string, 'arm' | 'disarm' | 'policy'>
	// Why the last request of an observatory failed, by safetyRequestKey.
	errors: Record<string, string>
}

// Armed observatories of the server, shared by every view of the tab.
export const safetyState = proxy<SafetyMirror>({ arms: {}, restoring: {}, transitions: {}, pending: {}, errors: {} })

// Returns the restored observatory of an Equipment Setup that waits for its devices, by the equipment of its anchor.
export function setupRestoringArm(restoring: Readonly<Record<string, SafetyRestoringArm>>, anchorEquipmentId: string | undefined): SafetyRestoringArm | undefined {
	if (anchorEquipmentId === undefined) return undefined
	return Object.values(restoring).find((arm) => arm.anchorEquipmentId === anchorEquipmentId)
}

// Arm ids an event updated while a snapshot was in flight, which the snapshot must not overwrite; absent when none is in
// flight.
let updatedDuringRefresh: Set<string> | undefined

// Generation of the latest snapshot request; an older response is dropped.
let generation = 0

// Anchor of the observatory of an Equipment Setup: the role and equipment of its MOUNT, else of its DOME.
export interface SafetyAnchor extends DeviceAssignment {
	// Role the anchor fills.
	readonly role: 'MOUNT' | 'DOME'
}

// Returns the anchor of the observatory of an Equipment Setup, or undefined when it has neither a mount nor a dome.
export function safetyAnchor(setup: Readonly<EquipmentSetup>): SafetyAnchor | undefined {
	if (setup.MOUNT) return { role: 'MOUNT', equipmentId: setup.MOUNT.equipmentId }
	if (setup.DOME) return { role: 'DOME', equipmentId: setup.DOME.equipmentId }
	return undefined
}

// Key of the requests of an observatory: the equipment of its anchor, else, for an arm whose anchor was never linked, its
// arm id.
export function safetyRequestKey(arm: Pick<SafetyArm, 'armId' | 'anchorEquipmentId'>) {
	return arm.anchorEquipmentId ?? arm.armId
}

// Returns the arm of the observatory anchored to an equipment, also while the anchor is gone from its connection and the
// server keeps it armed.
export function setupSafetyArm(arms: Readonly<Record<string, SafetyArm>>, anchorEquipmentId: string | undefined): SafetyArm | undefined {
	if (anchorEquipmentId === undefined) return undefined
	return Object.values(arms).find((arm) => arm.anchorEquipmentId === anchorEquipmentId)
}

// Returns why an armed Safety refuses to open a dome of an open connection, as the server refuses it: an arm guarding that
// exact dome reads anything but safe. A roof is opened by its shutter, or by unparking a declared roll-off roof; closing
// and parking are never refused. Undefined when nothing refuses it.
export function safetyOpeningRefusal(arms: Readonly<Record<string, Pick<SafetyArm, 'devices' | 'state'>>>, connectionId: string, deviceId: string): string | undefined {
	for (const arm of Object.values(arms)) {
		const { dome } = arm.devices
		if (dome?.connectionId === connectionId && dome.deviceId === deviceId && arm.state !== 'safe') return 'The observatory reads unsafe: the enclosure stays closed until it is safe again'
	}

	return undefined
}

// Kind of a safety source as the tool names it: a safety monitor, a weather station that judges its readings, or the
// safety status (SAFETY_STATUS) another device of the equipment publishes, such as a dome.
export type SafetySourceKind = 'safetyMonitor' | 'weather' | 'safetyStatus'

// Equipment of the watched connections that can be a safety source, as the Safety tool lists it.
export interface SafetySourceCandidate {
	// Equipment, which the profile remembers the source by.
	readonly equipmentId: string
	// Name of the device.
	readonly name: string
	// What it is.
	readonly kind: SafetySourceKind
	// Device Safety reads; absent while only the device hosting its safety status is listed, disconnected.
	readonly source?: SafetySourceRef
	// What it reads now, as Safety would read it, without the staleness only the server measures.
	readonly reading: Exclude<SafetySourceReading, 'stale'>
}

// Device types that are an interface of another device, never the host of a safety status.
const INTERFACE_TYPES: ReadonlySet<DeviceSummary['type']> = new Set(['guideOutput', 'dewHeater', 'safetyMonitor'])

// Returns what a safety source reads from its listing and its state: unavailable while disconnected, unjudged without a
// judgement, else its judgement.
function candidateReading(connected: boolean, state: { readonly hasSafety: boolean; readonly safe: boolean } | undefined): SafetySourceCandidate['reading'] {
	if (!connected) return 'unavailable'
	if (!state?.hasSafety) return 'unjudged'
	return state.safe ? 'safe' : 'unsafe'
}

// Returns the equipment of the watched connections that can be a safety source, one entry per equipment, in the order its
// first device is listed: its weather station while that judges its readings, which Safety also reads for liveness, else
// its safety monitor (a standalone one, or the SAFETY_STATUS of a dome or of a station that does not judge), else its
// weather station. Equipment that only lists a host while disconnected, such as a dome whose safety status the server
// lists only once it is connected, is included only when checked, so a remembered source stays shown. Devices linked to
// no equipment are left out.
export function safetySourceCandidates(devices: readonly DeviceSummary[], control: ControlView, checked: readonly string[]): SafetySourceCandidate[] {
	const candidates: SafetySourceCandidate[] = []
	const seen = new Set<string>()

	for (const listed of devices) {
		const { equipmentId } = listed
		if (equipmentId === undefined || seen.has(equipmentId)) continue
		seen.add(equipmentId)

		const group = devices.filter((device) => device.equipmentId === equipmentId)
		const weather = group.find((device) => device.type === 'weather')
		const monitor = group.find((device) => device.type === 'safetyMonitor')
		const weatherState = watchedDeviceState(control, 'weather', weather)

		if (weather && (weatherState?.hasSafety === true || !monitor)) {
			candidates.push({ equipmentId, name: weather.name, kind: 'weather', source: { type: 'weather', connectionId: weather.connectionId, deviceId: weather.id }, reading: candidateReading(weather.connected, weatherState) })
		} else if (monitor) {
			const host = group.some((device) => !INTERFACE_TYPES.has(device.type))
			candidates.push({ equipmentId, name: monitor.name, kind: host ? 'safetyStatus' : 'safetyMonitor', source: { type: 'safetyMonitor', connectionId: monitor.connectionId, deviceId: monitor.id }, reading: candidateReading(monitor.connected, watchedDeviceState(control, 'safetyMonitor', monitor)) })
		} else if (checked.includes(equipmentId)) {
			const host = group.find((device) => !INTERFACE_TYPES.has(device.type))
			if (host) candidates.push({ equipmentId, name: host.name, kind: 'safetyStatus', reading: 'unavailable' })
		}
	}

	return candidates
}

// Resolves the checked sources, by equipment id, to the devices Arm sends, or says why one cannot be: none checked, one
// not found on the watched connection, disconnected, or not judging.
export function resolveSafetySources(checked: readonly string[], candidates: readonly SafetySourceCandidate[]): { readonly sources: readonly SafetySourceRef[]; readonly blocker?: undefined } | { readonly sources?: undefined; readonly blocker: string } {
	if (checked.length === 0) return { blocker: 'Choose a safety source.' }
	const sources: SafetySourceRef[] = []

	for (const equipmentId of checked) {
		const candidate = candidates.find((known) => known.equipmentId === equipmentId)
		if (!candidate) return { blocker: 'A chosen safety source is not found on the selected connection.' }
		if (!candidate.source || candidate.reading === 'unavailable') return { blocker: `${candidate.name} is disconnected.` }
		if (candidate.reading === 'unjudged') return { blocker: `${candidate.name} does not judge safety.` }
		sources.push(candidate.source)
	}

	return { sources }
}

// Returns the policy an observatory is armed with from the preference of the profile: the delays and actions as they
// are, and the warm-up of the cameras, when asked for, from the cooling form of the main camera (its warm target, rate,
// tolerance, and timeout); without a cooling form the cameras are not warmed.
export function safetyPolicy(preference: SafetyPreference, cooling: CameraCoolingSettings | undefined): SafetyPolicy {
	const { warmCameras, sources: _, ...policy } = preference
	if (!warmCameras || !cooling) return policy
	return { ...policy, warm: { target: cooling.warmTarget, rate: cooling.rate, tolerance: cooling.tolerance, timeout: cooling.timeout } }
}

// Returns the policy Arm sends for the observatory of an Equipment Setup, from the preference the profile remembers for
// its anchor and the cooling form of the setup's main camera (see safetyPolicy). Both are read by the equipment the setup
// assigns, never by a present device, so an anchor or camera gone from its connection while armed keeps its policy.
export function setupSafetyPolicy(settings: Pick<ProfileSettings, 'safety' | 'cameras'>, setup: Readonly<EquipmentSetup>): SafetyPolicy {
	const camera = setup.MAIN_CAMERA
	return safetyPolicy(safetyPreference(settings, safetyAnchor(setup)), camera && cameraCoolingSettings(settings, camera))
}

// Returns whether two policies are the same, the warm-up included.
export function sameSafetyPolicy(a: SafetyPolicy, b: SafetyPolicy) {
	const sameWarm = a.warm === b.warm || (!!a.warm && !!b.warm && a.warm.target === b.warm.target && a.warm.rate === b.warm.rate && a.warm.tolerance === b.warm.tolerance && a.warm.timeout === b.warm.timeout)
	return sameWarm && a.unsafeDelay === b.unsafeDelay && a.safeDelay === b.safeDelay && a.parkMount === b.parkMount && a.closeCover === b.closeCover && a.closeEnclosure === b.closeEnclosure && a.parkDome === b.parkDome
}

// Replaces the arms with a snapshot of the server, except those an event updated while it was in flight; the
// transitions of arms that are gone are forgotten.
export function applySafetySnapshot(state: SafetyMirror, snapshot: SafetySnapshot, updated: ReadonlySet<string> = new Set()) {
	const arms: Record<string, SafetyArm> = Object.fromEntries(snapshot.arms.map((arm) => [arm.armId, arm]))

	for (const armId of updated) {
		const current = state.arms[armId]
		if (current) arms[armId] = current
		else delete arms[armId]
	}

	state.arms = arms
	const restoring: Record<string, SafetyRestoringArm> = Object.fromEntries(snapshot.restoring.map((arm) => [arm.armId, arm]))

	for (const armId of updated) {
		const current = state.restoring[armId]
		if (current) restoring[armId] = current
		else delete restoring[armId]
	}

	state.restoring = restoring
	forgetTransitions(state)
}

// Fetches the armed observatories again, and the transitions of those whose transitions a view already loaded; called on
// every socket (re)open, since they may have changed while it was closed.
export async function refreshSafety(state: SafetyMirror, request: ApiFetch = browserFetch) {
	const current = ++generation
	const updated = new Set<string>()
	updatedDuringRefresh = updated

	try {
		const response = await request('/api/safety')
		if (!response.ok || current !== generation) return
		const snapshot = (await response.json()) as SafetySnapshot
		if (current !== generation) return
		applySafetySnapshot(state, snapshot, updated)
		const loaded = Object.keys(state.transitions).filter((armId) => state.arms[armId])
		await Promise.all(loaded.map((armId) => loadSafetyTransitions(state, armId, request)))
	} catch {
		// The server is unreachable; the next socket open refreshes the arms.
	} finally {
		if (current === generation) updatedDuringRefresh = undefined
	}
}

// Applies a Safety event; any other event is ignored. A transition of an observatory that is not armed is dropped.
export function handleSafetyEvent(state: SafetyMirror, event: ServerEvent) {
	if (event.type === 'safety:transition') {
		addTransitions(state, [event.transition])
		return
	}

	if (event.type === 'safety:restoring') {
		updatedDuringRefresh?.add(event.armId)
		if (event.arm) state.restoring[event.armId] = event.arm
		else delete state.restoring[event.armId]
		return
	}

	if (event.type !== 'safety:updated') return

	updatedDuringRefresh?.add(event.armId)
	if (event.arm) state.arms[event.armId] = event.arm
	else delete state.arms[event.armId]
	forgetTransitions(state)
}

// Fetches the recent transitions of an arm and merges them with the ones received meanwhile. An arm still armed keeps its
// entry in transitions even when it has none yet, which marks it as loaded so refreshSafety loads it again on the next
// socket open.
export async function loadSafetyTransitions(state: SafetyMirror, armId: string, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`${armUrl(armId)}/transitions`)
		if (!response.ok) return
		const { transitions } = (await response.json()) as { readonly transitions: readonly SafetyTransition[] }
		addTransitions(state, transitions)
		if (state.arms[armId]) state.transitions[armId] ??= []
	} catch {
		// The server is unreachable; the events of the next transitions still arrive.
	}
}

// Arms the observatory anchored to the equipment key, with its sources, the devices it guards, and its policy, each on its
// own open connection. Returns whether it is armed; a failure is kept in errors by key.
export async function armSafety(state: SafetyMirror, key: string, body: SafetyArmRequest, request: ApiFetch = browserFetch) {
	if (state.pending[key]) return false

	state.pending[key] = 'arm'
	delete state.errors[key]

	try {
		const response = await request('/api/safety/arms', jsonInit('POST', body))

		if (!response.ok) {
			state.errors[key] = await responseError(response, 'Safety could not be armed.')
			return false
		}

		const arm = (await response.json()) as SafetyArm
		state.arms[arm.armId] = arm
		forgetTransitions(state)
		return true
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}

// Disarms an observatory; it disappears with its event. Returns whether the request succeeded.
export async function disarmSafety(state: SafetyMirror, arm: Pick<SafetyArm, 'armId' | 'anchorEquipmentId'>, request: ApiFetch = browserFetch) {
	const key = safetyRequestKey(arm)
	if (state.pending[key]) return false

	state.pending[key] = 'disarm'
	delete state.errors[key]

	try {
		const response = await request(`${armUrl(arm.armId)}/disarm`, { method: 'POST' })
		if (response.ok) return true
		state.errors[key] = await responseError(response, 'Safety could not be disarmed.')
		return false
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}

// Replaces the policy of an armed observatory, made from the policy revision expectedRevision. Returns whether it was
// applied; a conflict keeps the arm the server answered and its message in errors.
export async function updateSafetyPolicy(state: SafetyMirror, arm: Pick<SafetyArm, 'armId' | 'anchorEquipmentId'>, policy: SafetyPolicy, expectedRevision: number, request: ApiFetch = browserFetch) {
	const key = safetyRequestKey(arm)
	const { armId } = arm
	if (state.pending[key]) return false

	state.pending[key] = 'policy'
	delete state.errors[key]

	try {
		const response = await request(`${armUrl(armId)}/policy`, jsonInit('PATCH', { policy, expectedRevision }))

		if (!response.ok) {
			const body = (await response.clone().json()) as { readonly arm?: SafetyArm }
			if (body.arm && state.arms[armId]) state.arms[armId] = body.arm
			state.errors[key] = await responseError(response, 'The policy could not be applied.')
			return false
		}

		if (state.arms[armId]) state.arms[armId] = (await response.json()) as SafetyArm
		return true
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}

// Text of each state of an armed observatory.
export const SAFETY_STATE_LABELS: Readonly<Record<SafetyArmState, string>> = { safe: 'Safe', unsafePending: 'Unsafe', unsafe: 'Unsafe', recovering: 'Recovering' }

// Text of each step of a shutdown.
export const SAFETY_STEP_LABELS: Readonly<Record<SafetyStepKind, string>> = {
	preempt: 'Stop what holds the devices',
	stopTracking: 'Stop tracking',
	parkMount: 'Park the mount',
	closeCover: 'Close the cover',
	stopSlaving: 'Stop dome slaving',
	closeEnclosure: 'Close the shutter or roof',
	parkDome: 'Park the dome',
	warmCamera: 'Warm up the camera',
}

// Text and tone of each state of a step.
export const SAFETY_STEP_STATES: Readonly<Record<SafetyStepState, readonly [string, StatusTone]>> = {
	pending: ['Pending', 'muted'],
	running: ['Running', 'active'],
	done: ['Done', 'success'],
	unneeded: ['Not needed', 'muted'],
	failed: ['Failed', 'danger'],
	skipped: ['Skipped', 'warning'],
}

// Text of each transition.
export const SAFETY_TRANSITION_LABELS: Readonly<Record<SafetyTransitionKind, string>> = {
	unsafe: 'Unsafe, shutdown started',
	completed: 'Shutdown completed',
	incomplete: 'Shutdown incomplete',
	safe: 'Safe again',
	unavailable: 'Source stopped reporting',
	retried: 'Steps run again, their devices back',
	disarmed: 'Disarmed',
}

// Text of what a safety source reads.
export const SAFETY_SOURCE_READING_LABELS: Readonly<Record<SafetySourceReading, string>> = { safe: 'Safe', unsafe: 'Unsafe', unjudged: 'Not judging', stale: 'Stale', unavailable: 'Unavailable' }

// Text of what a candidate source reads before it is armed, where unavailable can only be a device listed disconnected.
export const SAFETY_CANDIDATE_READING_LABELS: Readonly<Record<SafetySourceCandidate['reading'], string>> = { safe: 'Safe', unsafe: 'Unsafe', unjudged: 'Not judging', unavailable: 'Disconnected' }

// Tone of what a safety source reads.
export const SAFETY_SOURCE_READING_TONES: Readonly<Record<SafetySourceReading, StatusTone>> = { safe: 'success', unsafe: 'danger', unjudged: 'warning', stale: 'danger', unavailable: 'danger' }

// Text of each kind of safety source.
export const SAFETY_SOURCE_KIND_LABELS: Readonly<Record<SafetySourceKind, string>> = { safetyMonitor: 'Safety monitor', weather: 'Weather station', safetyStatus: 'Safety status' }

// Seconds left of the delay of the current state of an arm at instant now (Unix milliseconds): the unsafe delay while the
// observatory reads unsafe and the shutdown has not started, the safe delay while recovering; undefined otherwise. Never
// negative.
export function safetyDelayLeft(arm: Pick<SafetyArm, 'state' | 'since' | 'policy'>, now: number) {
	const delay = arm.state === 'unsafePending' ? arm.policy.unsafeDelay : arm.state === 'recovering' ? arm.policy.safeDelay : undefined
	return delay === undefined ? undefined : Math.max(delay - (now - arm.since) / 1000, 0)
}

// Headline of an arm at instant now (Unix milliseconds): its state in words with the delay left ("Unsafe, shutdown in
// 00:12", "Recovering · 09:41"), or Shutting down while its shutdown runs, and the tone it is shown with; Disarmed without
// one.
export function safetyHeadline(arm: Pick<SafetyArm, 'state' | 'since' | 'policy' | 'shuttingDown'> | undefined, now: number): readonly [string, StatusTone] {
	if (!arm) return ['Disarmed', 'muted']
	if (arm.shuttingDown) return ['Shutting down', 'danger']
	const left = safetyDelayLeft(arm, now)

	switch (arm.state) {
		case 'safe':
			return ['Safe', 'success']
		case 'unsafePending':
			return [`Unsafe, shutdown in ${formatClockDuration(left ?? 0)}`, 'warning']
		case 'unsafe':
			return ['Unsafe', 'danger']
		case 'recovering':
			return [`Recovering · ${formatClockDuration(left ?? 0)}`, 'warning']
	}
}

// Returns the sources of an arm that do not read safe now, in the order they were armed.
export function unsafeSafetySources(arm: Pick<SafetyArm, 'sources'>) {
	return arm.sources.filter((source) => source.reading !== 'safe')
}

// Adds transitions to their arms, without repeating one, oldest first and at most TRANSITION_HISTORY each; a transition of
// an observatory that is not armed is dropped.
function addTransitions(state: SafetyMirror, transitions: readonly SafetyTransition[]) {
	for (const transition of transitions) {
		const { armId } = transition
		if (!state.arms[armId]) continue
		const list = (state.transitions[armId] ??= [])
		if (list.some((known) => known.transitionId === transition.transitionId)) continue
		list.push(transition)
		list.sort((a, b) => a.at - b.at)
		if (list.length > TRANSITION_HISTORY) list.splice(0, list.length - TRANSITION_HISTORY)
	}
}

// Forgets the transitions of observatories that are no longer armed.
function forgetTransitions(state: SafetyMirror) {
	for (const armId of Object.keys(state.transitions)) if (!state.arms[armId]) delete state.transitions[armId]
}

// Base URL of the routes of an arm.
function armUrl(armId: string) {
	return `/api/safety/arms/${encodeURIComponent(armId)}`
}
