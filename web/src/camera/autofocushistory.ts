import type { AutoFocusHistory, AutoFocusRunHeader, AutoFocusRunUpdate, ServerEvent, TemperatureCoefficientFit } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'

// Mirror of the Auto Focus history of the focusers the tab shows: the runs that completed or failed, newest first, by the
// equipment of their focuser, fed by GET /api/autofocus/history when a view asks for a focuser and by the
// autofocus:history events, which add a run or change its exclusion, with the temperature coefficient the server fits from
// the runs of a focuser. The history is the server's; this mirror only reads it and asks to exclude a run or include it
// again.

// Runs of the history this tab mirrors, with the requests in flight.
export interface AutoFocusHistoryMirror {
	// Runs by equipment id of their focuser, newest first; absent until the focuser was asked for.
	runs: Record<string, AutoFocusRunHeader[]>
	// Exclusion requests in flight, by run id.
	pending: Record<string, true>
	// Why the last request of a focuser failed, by equipment id.
	errors: Record<string, string>
	// Temperature coefficient fitted from the runs of a focuser, by equipment id; absent until asked for.
	fits: Record<string, TemperatureCoefficientFit>
}

// Auto Focus history of the tab, shared by every view.
export const autoFocusHistoryState = proxy<AutoFocusHistoryMirror>({ runs: {}, pending: {}, errors: {}, fits: {} })

// Most runs fetched for a focuser.
export const HISTORY_RUNS = 200

// Generation of the latest request of each focuser; an older response is dropped.
const generations = new Map<string, number>()

// Ids of the runs an event added or changed while the latest request of their focuser was in flight, by equipment id of
// the focuser; absent while none is in flight.
const updatedDuringLoad = new Map<string, Set<string>>()

// Fetches the runs of a focuser equipment, replacing those the mirror holds, so a run the server no longer has is
// forgotten. A run an event added or changed while the request was in flight keeps the event's copy, which is newer than
// the response.
export async function loadAutoFocusHistory(state: AutoFocusHistoryMirror, focuserId: string, request: ApiFetch = browserFetch) {
	const generation = (generations.get(focuserId) ?? 0) + 1
	generations.set(focuserId, generation)
	const updated = new Set<string>()
	updatedDuringLoad.set(focuserId, updated)

	try {
		const response = await request(`/api/autofocus/history?focuser=${encodeURIComponent(focuserId)}&limit=${HISTORY_RUNS}`)
		if (generations.get(focuserId) !== generation) return

		if (!response.ok) {
			state.errors[focuserId] = await responseError(response, 'The Auto Focus history could not be read.')
			return
		}

		const { runs } = (await response.json()) as AutoFocusHistory
		if (generations.get(focuserId) !== generation) return
		const events = (state.runs[focuserId] ?? []).filter((run) => updated.has(run.runId))
		state.runs[focuserId] = [...events, ...runs.filter((run) => !updated.has(run.runId))].toSorted((a, b) => b.endedAt - a.endedAt).slice(0, HISTORY_RUNS)
		delete state.errors[focuserId]
	} catch {
		if (generations.get(focuserId) === generation) state.errors[focuserId] = 'The server is unreachable.'
	} finally {
		if (generations.get(focuserId) === generation) updatedDuringLoad.delete(focuserId)
	}
}

// Generation of the latest fit request of each focuser; an older response is dropped.
const fitGenerations = new Map<string, number>()

// Fetches the temperature coefficient of a focuser equipment fitted from the runs of its history that ended at since (Unix
// milliseconds) or later, all of them when undefined.
export async function loadTemperatureFit(state: AutoFocusHistoryMirror, focuserId: string, since?: number, request: ApiFetch = browserFetch) {
	const generation = (fitGenerations.get(focuserId) ?? 0) + 1
	fitGenerations.set(focuserId, generation)

	try {
		const fit = await fetchTemperatureFit(focuserId, since, undefined, request)
		if (fit && fitGenerations.get(focuserId) === generation) state.fits[focuserId] = fit
	} catch {
		// The server is unreachable; the next change of the history asks again.
	}
}

// Fetches the temperature coefficient fitted from the runs of a focuser equipment since an instant (Unix ms; every run
// without one), for a view that keeps it apart from the mirror's; undefined when the server refused it.
export async function fetchTemperatureFit(focuserId: string, since?: number, signal?: AbortSignal, request: ApiFetch = browserFetch): Promise<TemperatureCoefficientFit | undefined> {
	const response = await request(`/api/autofocus/history/fit?focuser=${encodeURIComponent(focuserId)}${since === undefined ? '' : `&since=${Math.floor(since)}`}`, signal && { signal })
	return response.ok ? ((await response.json()) as TemperatureCoefficientFit) : undefined
}

// Fetches again the runs of every focuser the mirror holds, such as after the socket reopened.
export async function refreshAutoFocusHistory(state: AutoFocusHistoryMirror, request: ApiFetch = browserFetch) {
	await Promise.all(Object.keys(state.runs).map((focuserId) => loadAutoFocusHistory(state, focuserId, request)))
}

// Applies an autofocus:history event to a focuser the mirror holds or is fetching: the run replaces the one of the same id,
// or is added in order of its end; any other event, or a focuser not asked for, is ignored.
export function handleAutoFocusHistoryEvent(state: AutoFocusHistoryMirror, event: ServerEvent) {
	if (event.type !== 'autofocus:history') return
	const updated = updatedDuringLoad.get(event.run.focuserId)
	updated?.add(event.run.runId)
	const runs = state.runs[event.run.focuserId] ?? (updated ? [] : undefined)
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
