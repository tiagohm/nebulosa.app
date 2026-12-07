import type { AutoFocusHistory, AutoFocusRunHeader, AutoFocusRunUpdate, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'

// Mirror of the Auto Focus history of the focusers the tab shows: the runs that completed or failed, newest first, by the
// equipment of their focuser, fed by GET /api/autofocus/history when a view asks for a focuser and by the
// autofocus:history events, which add a run or change its exclusion. The history is the server's; this mirror only
// reads it and asks to exclude a run or include it again.

// Runs of the history this tab mirrors, with the requests in flight.
export interface AutoFocusHistoryMirror {
	// Runs by equipment id of their focuser, newest first; absent until the focuser was asked for.
	runs: Record<string, AutoFocusRunHeader[]>
	// Exclusion requests in flight, by run id.
	pending: Record<string, true>
	// Why the last request of a focuser failed, by equipment id.
	errors: Record<string, string>
}

// Auto Focus history of the tab, shared by every view.
export const autoFocusHistoryState = proxy<AutoFocusHistoryMirror>({ runs: {}, pending: {}, errors: {} })

// Most runs fetched for a focuser.
export const HISTORY_RUNS = 200

// Generation of the latest request of each focuser; an older response is dropped.
const generations = new Map<string, number>()

// Fetches the runs of a focuser equipment, replacing those the mirror holds. Runs an event added meanwhile and the
// response lacks are kept.
export async function loadAutoFocusHistory(state: AutoFocusHistoryMirror, focuserId: string, request: ApiFetch = browserFetch) {
	const generation = (generations.get(focuserId) ?? 0) + 1
	generations.set(focuserId, generation)

	try {
		const response = await request(`/api/autofocus/history?focuser=${encodeURIComponent(focuserId)}&limit=${HISTORY_RUNS}`)
		if (generations.get(focuserId) !== generation) return

		if (!response.ok) {
			state.errors[focuserId] = await responseError(response, 'The Auto Focus history could not be read.')
			return
		}

		const { runs } = (await response.json()) as AutoFocusHistory
		if (generations.get(focuserId) !== generation) return
		const fetched = new Set(runs.map((run) => run.runId))
		const newer = (state.runs[focuserId] ?? []).filter((run) => !fetched.has(run.runId) && run.endedAt > (runs[0]?.endedAt ?? 0))
		state.runs[focuserId] = [...newer, ...runs]
		delete state.errors[focuserId]
	} catch {
		if (generations.get(focuserId) === generation) state.errors[focuserId] = 'The server is unreachable.'
	}
}

// Fetches again the runs of every focuser the mirror holds, such as after the socket reopened.
export async function refreshAutoFocusHistory(state: AutoFocusHistoryMirror, request: ApiFetch = browserFetch) {
	await Promise.all(Object.keys(state.runs).map((focuserId) => loadAutoFocusHistory(state, focuserId, request)))
}

// Applies an autofocus:history event to a focuser the mirror holds: the run replaces the one of the same id, or is added
// in order of its end; any other event, or a focuser not asked for, is ignored.
export function handleAutoFocusHistoryEvent(state: AutoFocusHistoryMirror, event: ServerEvent) {
	if (event.type !== 'autofocus:history') return
	const runs = state.runs[event.run.focuserId]
	if (!runs) return
	const index = runs.findIndex((run) => run.runId === event.run.runId)
	if (index >= 0) runs[index] = event.run
	else state.runs[event.run.focuserId] = [event.run, ...runs].toSorted((a, b) => b.endedAt - a.endedAt).slice(0, HISTORY_RUNS)
}

// Excludes a run from the start at the last focus and from the fit, or includes it again; the mirror follows the
// response. Returns whether it succeeded; a failure is kept in errors by the focuser of the run.
export async function setAutoFocusRunExcluded(state: AutoFocusHistoryMirror, run: Pick<AutoFocusRunHeader, 'runId' | 'focuserId'>, excluded: boolean, request: ApiFetch = browserFetch) {
	if (state.pending[run.runId]) return false
	state.pending[run.runId] = true

	try {
		const response = await request(`/api/autofocus/history/${encodeURIComponent(run.runId)}`, jsonInit('PATCH', { excluded } satisfies AutoFocusRunUpdate))

		if (!response.ok) {
			state.errors[run.focuserId] = await responseError(response, 'The run could not be changed.')
			return false
		}

		handleAutoFocusHistoryEvent(state, { type: 'autofocus:history', run: (await response.json()) as AutoFocusRunHeader })
		delete state.errors[run.focuserId]
		return true
	} catch {
		state.errors[run.focuserId] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[run.runId]
	}
}
