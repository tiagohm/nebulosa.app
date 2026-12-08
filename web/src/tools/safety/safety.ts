import type { SafetyArm, SafetyArmRequest, SafetyPolicy, SafetySnapshot, SafetyState as SafetyArmState, SafetyStepKind, SafetyStepState, SafetyTransition, SafetyTransitionKind, ServerEvent } from 'api'
import { proxy } from 'valtio'
import type { EquipmentSetup } from '../../equipment/roles'
import { formatClockDuration } from '../../format'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../../http'
import { cameraCoolingSettings, safetyPreference } from '../../profile/profile'
import type { CameraCoolingSettings, ProfileSettings, SafetyPreference } from '../../profile/schema'
import type { StatusTone } from '../../ui/StatusBadge'

// Mirror of the armed safety monitors of the server, their recent transitions, and the requests this tab sends to arm,
// disarm, and change their policy, with the words and countdowns the Safety tool and the status bar read them by. Safety is
// the server's: this mirror is fed by GET /api/safety and the safety:updated and safety:transition events, and no tab,
// profile, or route change arms or disarms a monitor. Every decision is the server's; the tab only counts the delays down
// between publications.

// Most transitions kept per arm, as the server keeps them.
const TRANSITION_HISTORY = 100

// Armed monitors known to the tab and the requests in flight.
export interface SafetyMirror {
	// Armed monitors by safetyKey.
	arms: Record<string, SafetyArm>
	// Recent transitions by safetyKey, oldest first.
	transitions: Record<string, SafetyTransition[]>
	// Request in flight, by safetyKey.
	pending: Record<string, 'arm' | 'disarm' | 'policy'>
	// Why the last request of a monitor failed, by safetyKey.
	errors: Record<string, string>
}

// Armed monitors of the server, shared by every view of the tab.
export const safetyState = proxy<SafetyMirror>({ arms: {}, transitions: {}, pending: {}, errors: {} })

// Keys of the arms an event updated while a snapshot was in flight, which the snapshot must not overwrite; absent when
// none is in flight.
let updatedDuringRefresh: Set<string> | undefined

// Generation of the latest snapshot request; an older response is dropped.
let generation = 0

// Key of an arm: the exact safety monitor of an open connection.
export function safetyKey(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Returns the arm of the safety monitor of an Equipment Setup: the arm of its device while one is present, else the arm
// whose monitor last resolved to the setup's equipmentId, so an armed monitor that left its connection (a driver restart,
// a lost connection) stays shown, and can be disarmed, while the server keeps it armed and reading unsafe.
export function setupSafetyArm(arms: Readonly<Record<string, SafetyArm>>, equipmentId: string | undefined, device: { readonly connectionId: string; readonly id: string } | undefined): SafetyArm | undefined {
	const armed = device && arms[safetyKey(device.connectionId, device.id)]
	if (armed || equipmentId === undefined) return armed
	return Object.values(arms).find((arm) => arm.equipmentId === equipmentId)
}

// Returns why an armed Safety refuses to open a dome of an open connection, as the server refuses it: an arm guarding that
// exact dome reads anything but safe. A roof is opened by its shutter, or by unparking a declared roll-off roof; closing
// and parking are never refused. Undefined when nothing refuses it.
export function safetyOpeningRefusal(arms: Readonly<Record<string, Pick<SafetyArm, 'connectionId' | 'devices' | 'state'>>>, connectionId: string, deviceId: string): string | undefined {
	for (const arm of Object.values(arms)) {
		if (arm.connectionId === connectionId && arm.devices.dome?.deviceId === deviceId && arm.state !== 'safe') return 'The safety monitor reads unsafe: the enclosure stays closed until it is safe again'
	}

	return undefined
}

// Returns the policy a monitor is armed with from the preference of the profile: the delays and actions as they are, and
// the warm-up of the cameras, when asked for, from the cooling form of the main camera (its warm target, rate,
// tolerance, and timeout); without a cooling form the cameras are not warmed.
export function safetyPolicy(preference: SafetyPreference, cooling: CameraCoolingSettings | undefined): SafetyPolicy {
	const { warmCameras, ...policy } = preference
	if (!warmCameras || !cooling) return policy
	return { ...policy, warm: { target: cooling.warmTarget, rate: cooling.rate, tolerance: cooling.tolerance, timeout: cooling.timeout } }
}

// Returns the policy Arm sends for the safety monitor of an Equipment Setup, from the preference the profile remembers for
// that monitor and the cooling form of the setup's main camera (see safetyPolicy). Both are read by the equipment the setup
// assigns, never by a present device, so a monitor or camera gone from its connection while armed keeps its policy.
export function setupSafetyPolicy(settings: Pick<ProfileSettings, 'safety' | 'cameras'>, setup: Readonly<EquipmentSetup>): SafetyPolicy {
	const camera = setup.MAIN_CAMERA
	return safetyPolicy(safetyPreference(settings, setup.SAFETY_MONITOR), camera && cameraCoolingSettings(settings, camera))
}

// Returns whether two policies are the same, the warm-up included.
export function sameSafetyPolicy(a: SafetyPolicy, b: SafetyPolicy) {
	const sameWarm = a.warm === b.warm || (!!a.warm && !!b.warm && a.warm.target === b.warm.target && a.warm.rate === b.warm.rate && a.warm.tolerance === b.warm.tolerance && a.warm.timeout === b.warm.timeout)
	return sameWarm && a.unsafeDelay === b.unsafeDelay && a.safeDelay === b.safeDelay && a.parkMount === b.parkMount && a.closeCover === b.closeCover && a.closeEnclosure === b.closeEnclosure && a.parkDome === b.parkDome
}

// Replaces the arms with a snapshot of the server, except those an event updated while it was in flight; the
// transitions of arms that are gone or armed again are forgotten.
export function applySafetySnapshot(state: SafetyMirror, snapshot: SafetySnapshot, updated: ReadonlySet<string> = new Set()) {
	const arms: Record<string, SafetyArm> = Object.fromEntries(snapshot.arms.map((arm) => [safetyKey(arm.connectionId, arm.deviceId), arm]))

	for (const key of updated) {
		const current = state.arms[key]
		if (current) arms[key] = current
		else delete arms[key]
	}

	state.arms = arms
	forgetTransitions(state)
}

// Fetches the armed monitors again, and the transitions of those whose transitions a view already loaded; called on every
// socket (re)open, since they may have changed while it was closed.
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
		const loaded = Object.keys(state.transitions).flatMap((key) => state.arms[key] ?? [])
		await Promise.all(loaded.map((arm) => loadSafetyTransitions(state, arm.connectionId, arm.deviceId, request)))
	} catch {
		// The server is unreachable; the next socket open refreshes the arms.
	} finally {
		if (current === generation) updatedDuringRefresh = undefined
	}
}

// Applies a Safety event; any other event is ignored. A transition of a monitor that is not armed, or of an earlier
// arming, is dropped.
export function handleSafetyEvent(state: SafetyMirror, event: ServerEvent) {
	if (event.type === 'safety:transition') {
		addTransitions(state, [event.transition])
		return
	}

	if (event.type !== 'safety:updated') return

	const key = safetyKey(event.connectionId, event.deviceId)
	updatedDuringRefresh?.add(key)
	if (event.arm) state.arms[key] = event.arm
	else delete state.arms[key]
	forgetTransitions(state)
}

// Fetches the recent transitions of an armed monitor and merges them with the ones received meanwhile. A monitor still
// armed keeps its entry in transitions even when it has none yet, which marks it as loaded so refreshSafety loads it again
// on the next socket open.
export async function loadSafetyTransitions(state: SafetyMirror, connectionId: string, deviceId: string, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`${safetyUrl(connectionId, deviceId)}/transitions`)
		if (!response.ok) return
		const { transitions } = (await response.json()) as { readonly transitions: readonly SafetyTransition[] }
		addTransitions(state, transitions)
		const key = safetyKey(connectionId, deviceId)
		if (state.arms[key]) state.transitions[key] ??= []
	} catch {
		// The server is unreachable; the events of the next transitions still arrive.
	}
}

// Arms a safety monitor with the devices it guards and its policy. Returns whether it is armed; a failure is kept in
// errors.
export async function armSafety(state: SafetyMirror, connectionId: string, deviceId: string, body: SafetyArmRequest, request: ApiFetch = browserFetch) {
	const key = safetyKey(connectionId, deviceId)
	if (state.pending[key]) return false

	state.pending[key] = 'arm'
	delete state.errors[key]

	try {
		const response = await request(`${safetyUrl(connectionId, deviceId)}/arm`, jsonInit('POST', body))

		if (!response.ok) {
			state.errors[key] = await responseError(response, 'Safety could not be armed.')
			return false
		}

		state.arms[key] = (await response.json()) as SafetyArm
		forgetTransitions(state)
		return true
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}

// Disarms a safety monitor; it disappears with its event. Returns whether the request succeeded.
export async function disarmSafety(state: SafetyMirror, connectionId: string, deviceId: string, request: ApiFetch = browserFetch) {
	const key = safetyKey(connectionId, deviceId)
	if (state.pending[key]) return false

	state.pending[key] = 'disarm'
	delete state.errors[key]

	try {
		const response = await request(`${safetyUrl(connectionId, deviceId)}/disarm`, { method: 'POST' })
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

// Replaces the policy of an armed monitor, made from the policy revision expectedRevision. Returns whether it was
// applied; a conflict keeps the arm the server answered and its message in errors.
export async function updateSafetyPolicy(state: SafetyMirror, connectionId: string, deviceId: string, policy: SafetyPolicy, expectedRevision: number, request: ApiFetch = browserFetch) {
	const key = safetyKey(connectionId, deviceId)
	if (state.pending[key]) return false

	state.pending[key] = 'policy'
	delete state.errors[key]

	try {
		const response = await request(`${safetyUrl(connectionId, deviceId)}/policy`, jsonInit('PATCH', { policy, expectedRevision }))

		if (!response.ok) {
			const body = (await response.clone().json()) as { readonly arm?: SafetyArm }
			if (body.arm && state.arms[key]) state.arms[key] = body.arm
			state.errors[key] = await responseError(response, 'The policy could not be applied.')
			return false
		}

		if (state.arms[key]) state.arms[key] = (await response.json()) as SafetyArm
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
	unavailable: 'Safety monitor unavailable',
	disarmed: 'Disarmed',
}

// Seconds left of the delay of the current state of an arm at instant now (Unix milliseconds): the unsafe delay while the
// monitor reads unsafe and the shutdown has not started, the safe delay while recovering; undefined otherwise. Never
// negative.
export function safetyDelayLeft(arm: Pick<SafetyArm, 'state' | 'since' | 'policy'>, now: number) {
	const delay = arm.state === 'unsafePending' ? arm.policy.unsafeDelay : arm.state === 'recovering' ? arm.policy.safeDelay : undefined
	return delay === undefined ? undefined : Math.max(delay - (now - arm.since) / 1000, 0)
}

// Headline of an arm at instant now (Unix milliseconds): its state in words with the delay left ("Unsafe in 00:12",
// "Recovering · 09:41"), or Shutting down while its shutdown runs, and the tone it is shown with; Disarmed without one.
// An unavailable monitor reads unsafe, as the server reads it.
export function safetyHeadline(arm: Pick<SafetyArm, 'state' | 'since' | 'policy' | 'shuttingDown' | 'available'> | undefined, now: number): readonly [string, StatusTone] {
	if (!arm) return ['Disarmed', 'muted']
	if (arm.shuttingDown) return ['Shutting down', 'danger']
	const left = safetyDelayLeft(arm, now)
	const unavailable = arm.available ? '' : ' · Monitor unavailable'

	switch (arm.state) {
		case 'safe':
			return ['Safe', 'success']
		case 'unsafePending':
			return [`Unsafe, shutdown in ${formatClockDuration(left ?? 0)}${unavailable}`, 'warning']
		case 'unsafe':
			return [`Unsafe${unavailable}`, 'danger']
		case 'recovering':
			return [`Recovering · ${formatClockDuration(left ?? 0)}`, 'warning']
	}
}

// Adds transitions to their arms, without repeating one, oldest first and at most TRANSITION_HISTORY each; a transition of
// a monitor that is not armed, or of an earlier arming, is dropped.
function addTransitions(state: SafetyMirror, transitions: readonly SafetyTransition[]) {
	for (const transition of transitions) {
		const key = safetyKey(transition.connectionId, transition.deviceId)
		if (state.arms[key]?.armId !== transition.armId) continue
		const list = (state.transitions[key] ??= [])
		if (list.some((known) => known.transitionId === transition.transitionId)) continue
		list.push(transition)
		list.sort((a, b) => a.at - b.at)
		if (list.length > TRANSITION_HISTORY) list.splice(0, list.length - TRANSITION_HISTORY)
	}
}

// Forgets the transitions of monitors that are no longer armed, or that were armed again.
function forgetTransitions(state: SafetyMirror) {
	for (const [key, list] of Object.entries(state.transitions)) {
		const armId = state.arms[key]?.armId
		if (!armId || list.some((transition) => transition.armId !== armId)) delete state.transitions[key]
	}
}

// Base URL of the Safety routes of a safety monitor.
function safetyUrl(connectionId: string, deviceId: string) {
	return `/api/connections/${encodeURIComponent(connectionId)}/safety-monitors/${encodeURIComponent(deviceId)}/safety`
}
