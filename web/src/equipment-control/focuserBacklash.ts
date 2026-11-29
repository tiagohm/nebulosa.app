import type { ApiError, FocuserBacklashConfig, FocuserBacklashErrorCode, FocuserBacklashState, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'

// Backlash compensation of the focusers, as the server reports it. The server owns the settings and applies
// them to every focuser move: this store mirrors the state fetched for each focuser shown and its
// focuserBacklash:updated events, and sends saves. The edits of a panel stay in the panel until applied.

// Mirror of the compensation state of the focusers shown.
export interface FocuserBacklashRuntime {
	// State of each focuser, by focuserBacklashKey.
	states: Record<string, FocuserBacklashState>
	// Why the state of a focuser could not be fetched, by focuserBacklashKey.
	errors: Record<string, string>
}

// Outcome of a save: the new state, a refusal because another tab saved first (the store then holds the
// newer settings), or an error message.
export type FocuserBacklashSaveResult = { readonly status: 'saved' } | { readonly status: 'conflict' } | { readonly status: 'error'; readonly error: string }

// Edit of the compensation of a focuser in a panel: the settings edited and the revision they were edited from, which
// the save sends, so a change another tab saved meanwhile is answered as a conflict instead of being overwritten.
export interface FocuserBacklashDraft {
	// Settings as edited.
	readonly config: FocuserBacklashConfig
	// Revision of the saved settings the edit started from.
	readonly revision: number
}

// Returns a draft with a patch applied: over the draft, or over the saved settings, from their revision, when no edit
// was started.
export function editFocuserBacklash(draft: FocuserBacklashDraft | undefined, saved: FocuserBacklashState, patch: Partial<FocuserBacklashConfig>): FocuserBacklashDraft {
	return { config: { ...(draft?.config ?? saved.config), ...patch }, revision: draft?.revision ?? saved.revision }
}

// Mirror of the compensation state of the focusers, shared by every component of the tab.
export const focuserBacklashRuntime = proxy<FocuserBacklashRuntime>({ states: {}, errors: {} })

// Key of a focuser in the store.
export function focuserBacklashKey(connectionId: string, deviceId: string) {
	return `${connectionId}:${deviceId}`
}

// Number of focuserBacklash:updated events applied for each focuser, by focuserBacklashKey. The offset of a focuser
// changes without a new revision, so a fetch answered after one of these events may be older than it at the same
// revision.
const eventCounts = new Map<string, number>()

// Stores the state of a focuser unless the store holds one of a later saved revision, or, when stale, one of the same
// revision, which an event applied while the state was fetched left newer.
function upsert(state: FocuserBacklashRuntime, backlash: FocuserBacklashState, stale = false) {
	const key = focuserBacklashKey(backlash.connectionId, backlash.deviceId)
	const known = state.states[key]
	if (!known || backlash.revision > known.revision || (backlash.revision === known.revision && !stale)) state.states[key] = backlash
	delete state.errors[key]
}

// Fetches the compensation state of a focuser.
export async function loadFocuserBacklash(state: FocuserBacklashRuntime, connectionId: string, deviceId: string, request: ApiFetch = browserFetch) {
	const key = focuserBacklashKey(connectionId, deviceId)
	const events = eventCounts.get(key) ?? 0

	try {
		const response = await request(deviceUrl(connectionId, 'focuser', deviceId, 'backlash'))
		if (response.ok) upsert(state, (await response.json()) as FocuserBacklashState, (eventCounts.get(key) ?? 0) !== events)
		else state.errors[key] = await responseError(response)
	} catch {
		state.errors[key] = 'Unable to reach the server'
	}
}

// Fetches again the state of every focuser in the store, such as after the socket reopened.
export async function refreshFocuserBacklash(state: FocuserBacklashRuntime, request: ApiFetch = browserFetch) {
	await Promise.all(Object.values(state.states).map(({ connectionId, deviceId }) => loadFocuserBacklash(state, connectionId, deviceId, request)))
}

// Applies a server event to the store; other events are ignored.
export function handleFocuserBacklashEvent(state: FocuserBacklashRuntime, event: ServerEvent) {
	if (event.type !== 'focuserBacklash:updated') return
	const key = focuserBacklashKey(event.backlash.connectionId, event.backlash.deviceId)
	eventCounts.set(key, (eventCounts.get(key) ?? 0) + 1)
	upsert(state, event.backlash)
}

// Saves the compensation of a focuser, edited from revision.
export async function saveFocuserBacklash(state: FocuserBacklashRuntime, connectionId: string, deviceId: string, config: FocuserBacklashConfig, revision: number, request: ApiFetch = browserFetch): Promise<FocuserBacklashSaveResult> {
	try {
		const response = await request(deviceUrl(connectionId, 'focuser', deviceId, 'backlash'), jsonInit('PUT', { config, revision }))

		if (response.ok) {
			upsert(state, (await response.json()) as FocuserBacklashState)
			return { status: 'saved' }
		}

		if (response.status === 409) {
			const body = (await response.json()) as ApiError<FocuserBacklashErrorCode> & { readonly backlash?: FocuserBacklashState }
			if (body.code === 'conflict' && body.backlash) {
				upsert(state, body.backlash)
				return { status: 'conflict' }
			}
			return { status: 'error', error: body.error }
		}

		return { status: 'error', error: await responseError(response) }
	} catch {
		return { status: 'error', error: 'Unable to reach the server' }
	}
}
