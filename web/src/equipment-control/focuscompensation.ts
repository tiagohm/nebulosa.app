import type { FocusCompensation, FocusCompensationEnableRequest, FocusCompensationPhase, FocusCompensationSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'

// Mirror of the focusers Nebulosa compensates for the temperature, and the requests this tab sends to start and stop it,
// with the words the focuser controls and the status bar read them by. The compensation is the server's: this mirror is
// fed by GET /api/focus-compensation and the focusCompensation:updated events, and no tab, profile, or route change
// starts or stops it.

// Compensated focusers known to the tab and the requests in flight.
export interface FocusCompensationMirror {
	// Compensated focusers by focusCompensationKey.
	compensations: Record<string, FocusCompensation>
	// Request in flight, by focusCompensationKey.
	pending: Record<string, 'enable' | 'disable'>
	// Why the last request of a focuser failed, by focusCompensationKey.
	errors: Record<string, string>
}

// Compensated focusers of the server, shared by every view of the tab.
export const focusCompensationState = proxy<FocusCompensationMirror>({ compensations: {}, pending: {}, errors: {} })

// Keys of the compensations an event updated while a snapshot was in flight, which the snapshot must not overwrite; absent
// when none is in flight.
let updatedDuringRefresh: Set<string> | undefined

// Generation of the latest snapshot request; an older response is dropped.
let generation = 0

// Key of a compensated focuser: the exact focuser of an open connection.
export function focusCompensationKey(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Words of each phase of a compensated focuser.
export const FOCUS_COMPENSATION_PHASES: Readonly<Record<FocusCompensationPhase, string>> = { idle: 'In focus for the temperature', moving: 'Moving before the frame', busy: 'Left alone while another operation holds it', waiting: 'Waiting for a temperature' }

// Replaces the compensations with a snapshot of the server, except those an event updated while it was in flight.
export function applyFocusCompensationSnapshot(state: FocusCompensationMirror, snapshot: FocusCompensationSnapshot, updated: ReadonlySet<string> = new Set()) {
	const compensations: Record<string, FocusCompensation> = Object.fromEntries(snapshot.compensations.map((compensation) => [focusCompensationKey(compensation.connectionId, compensation.deviceId), compensation]))

	for (const key of updated) {
		const current = state.compensations[key]
		if (current) compensations[key] = current
		else delete compensations[key]
	}

	state.compensations = compensations
}

// Fetches the compensated focusers again; called on every socket (re)open, since they may have changed while it was closed.
export async function refreshFocusCompensation(state: FocusCompensationMirror, request: ApiFetch = browserFetch) {
	const current = ++generation
	const updated = new Set<string>()
	updatedDuringRefresh = updated

	try {
		const response = await request('/api/focus-compensation')
		if (!response.ok || current !== generation) return
		const snapshot = (await response.json()) as FocusCompensationSnapshot
		if (current === generation) applyFocusCompensationSnapshot(state, snapshot, updated)
	} catch {
		// The server is unreachable; the next socket open refreshes the compensations.
	} finally {
		if (current === generation) updatedDuringRefresh = undefined
	}
}

// Applies a compensation event; any other event is ignored.
export function handleFocusCompensationEvent(state: FocusCompensationMirror, event: ServerEvent) {
	if (event.type !== 'focusCompensation:updated') return
	const key = focusCompensationKey(event.connectionId, event.deviceId)
	updatedDuringRefresh?.add(key)
	if (event.compensation) state.compensations[key] = event.compensation
	else delete state.compensations[key]
}

// Starts compensating a focuser for the temperature. Returns whether it is compensated; a failure is kept in errors.
export async function enableFocusCompensation(state: FocusCompensationMirror, connectionId: string, deviceId: string, body: FocusCompensationEnableRequest, request: ApiFetch = browserFetch) {
	return await send(state, connectionId, deviceId, 'enable', body, 'The focuser could not follow the temperature.', request)
}

// Stops compensating a focuser; it leaves the mirror with its event. Returns whether the request succeeded.
export async function disableFocusCompensation(state: FocusCompensationMirror, connectionId: string, deviceId: string, request: ApiFetch = browserFetch) {
	return await send(state, connectionId, deviceId, 'disable', undefined, 'The focuser could not stop following the temperature.', request)
}

// Sends a request of a focuser, keeping it pending meanwhile and its failure in errors; an enabled compensation is applied
// at once.
async function send(state: FocusCompensationMirror, connectionId: string, deviceId: string, action: 'enable' | 'disable', body: object | undefined, failure: string, request: ApiFetch) {
	const key = focusCompensationKey(connectionId, deviceId)
	if (state.pending[key]) return false

	state.pending[key] = action
	delete state.errors[key]

	try {
		const response = await request(`/api/connections/${encodeURIComponent(connectionId)}/focusers/${encodeURIComponent(deviceId)}/compensation/${action}`, body ? jsonInit('POST', body) : { method: 'POST' })

		if (!response.ok) {
			state.errors[key] = await responseError(response, failure)
			return false
		}

		if (action === 'enable') state.compensations[key] = (await response.json()) as FocusCompensation
		return true
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}
