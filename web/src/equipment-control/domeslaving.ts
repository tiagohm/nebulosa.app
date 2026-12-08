import type { DomeSlaving, DomeSlavingEnableRequest, DomeSlavingPhase, DomeSlavingSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'

// Mirror of the domes Nebulosa turns with their mounts, and the requests this tab sends to start and stop it, with the
// words the dome controls and the status bar read them by. The slaving is the server's: this mirror is fed by
// GET /api/dome-slaving and the domeSlaving:updated events, and no tab, profile, or route change starts or stops it.

// Followed domes known to the tab and the requests in flight.
export interface DomeSlavingMirror {
	// Followed domes by domeSlavingKey.
	slavings: Record<string, DomeSlaving>
	// Request in flight, by domeSlavingKey.
	pending: Record<string, 'enable' | 'disable'>
	// Why the last request of a dome failed, by domeSlavingKey.
	errors: Record<string, string>
}

// Followed domes of the server, shared by every view of the tab.
export const domeSlavingState = proxy<DomeSlavingMirror>({ slavings: {}, pending: {}, errors: {} })

// Keys of the slavings an event updated while a snapshot was in flight, which the snapshot must not overwrite; absent when
// none is in flight.
let updatedDuringRefresh: Set<string> | undefined

// Generation of the latest snapshot request; an older response is dropped.
let generation = 0

// Number of events received for each domeSlavingKey, which tells a request whether an event, newer than its response,
// arrived while it was in flight.
const eventCounts = new Map<string, number>()

// Key of a followed dome: the exact dome of an open connection.
export function domeSlavingKey(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Words of each phase of a followed dome.
export const DOME_SLAVING_PHASES: Readonly<Record<DomeSlavingPhase, string>> = { ready: 'Ready', moving: 'Catching up', holding: 'Holding during the exposure', waiting: 'Waiting for the mount' }

// Replaces the slavings with a snapshot of the server, except those an event updated while it was in flight.
export function applyDomeSlavingSnapshot(state: DomeSlavingMirror, snapshot: DomeSlavingSnapshot, updated: ReadonlySet<string> = new Set()) {
	const slavings: Record<string, DomeSlaving> = Object.fromEntries(snapshot.slavings.map((slaving) => [domeSlavingKey(slaving.connectionId, slaving.deviceId), slaving]))

	for (const key of updated) {
		const current = state.slavings[key]
		if (current) slavings[key] = current
		else delete slavings[key]
	}

	state.slavings = slavings
}

// Fetches the followed domes again; called on every socket (re)open, since they may have changed while it was closed.
export async function refreshDomeSlaving(state: DomeSlavingMirror, request: ApiFetch = browserFetch) {
	const current = ++generation
	const updated = new Set<string>()
	updatedDuringRefresh = updated

	try {
		const response = await request('/api/dome-slaving')
		if (!response.ok || current !== generation) return
		const snapshot = (await response.json()) as DomeSlavingSnapshot
		if (current === generation) applyDomeSlavingSnapshot(state, snapshot, updated)
	} catch {
		// The server is unreachable; the next socket open refreshes the slavings.
	} finally {
		if (current === generation) updatedDuringRefresh = undefined
	}
}

// Applies a slaving event; any other event is ignored.
export function handleDomeSlavingEvent(state: DomeSlavingMirror, event: ServerEvent) {
	if (event.type !== 'domeSlaving:updated') return
	const key = domeSlavingKey(event.connectionId, event.deviceId)
	updatedDuringRefresh?.add(key)
	eventCounts.set(key, (eventCounts.get(key) ?? 0) + 1)
	if (event.slaving) state.slavings[key] = event.slaving
	else delete state.slavings[key]
}

// Starts turning a dome with a mount. Returns whether it follows; a failure is kept in errors.
export async function enableDomeSlaving(state: DomeSlavingMirror, connectionId: string, deviceId: string, body: DomeSlavingEnableRequest, request: ApiFetch = browserFetch) {
	return await send(state, connectionId, deviceId, 'enable', body, 'The dome could not follow the mount.', request)
}

// Stops turning a dome; it leaves the mirror with its event. Returns whether the request succeeded.
export async function disableDomeSlaving(state: DomeSlavingMirror, connectionId: string, deviceId: string, request: ApiFetch = browserFetch) {
	return await send(state, connectionId, deviceId, 'disable', undefined, 'The dome could not stop following the mount.', request)
}

// Sends a request of a dome, keeping it pending meanwhile and its failure in errors; an enabled slaving is applied at once,
// unless an event of the dome arrived meanwhile, which is newer, such as the end of a slaving that failed at once.
async function send(state: DomeSlavingMirror, connectionId: string, deviceId: string, action: 'enable' | 'disable', body: object | undefined, failure: string, request: ApiFetch) {
	const key = domeSlavingKey(connectionId, deviceId)
	if (state.pending[key]) return false

	state.pending[key] = action
	delete state.errors[key]
	const events = eventCounts.get(key)

	try {
		const response = await request(`/api/connections/${encodeURIComponent(connectionId)}/domes/${encodeURIComponent(deviceId)}/slaving/${action}`, body ? jsonInit('POST', body) : { method: 'POST' })

		if (!response.ok) {
			state.errors[key] = await responseError(response, failure)
			return false
		}

		if (action === 'enable') {
			const slaving = (await response.json()) as DomeSlaving
			if (eventCounts.get(key) === events) state.slavings[key] = slaving
		}
		return true
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}
