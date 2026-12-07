import type { FlatWizardTrainedValues, ServerEvent, TrainedFlat } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, responseError } from '../http'

// Mirror of the trained flat values of the cameras the tab shows: what the Flat Wizard found for each configuration of a
// camera, fed by GET /api/flat-wizard/trained when a view asks for a camera and fetched again on every flatWizard:trained
// event of a camera it holds. The values are the server's; this mirror only reads them and asks to forget one.

// Trained values the tab mirrors, with the requests in flight.
export interface TrainedFlatMirror {
	// Values by equipment id of their camera; absent until the camera was asked for.
	values: Record<string, TrainedFlat[]>
	// Forget requests in flight, by id of the value.
	pending: Record<string, true>
	// Why the last request of a camera failed, by equipment id.
	errors: Record<string, string>
}

// Trained flat values of the tab, shared by every view.
export const trainedFlatState = proxy<TrainedFlatMirror>({ values: {}, pending: {}, errors: {} })

// Generation of the latest request of each camera; an older response is dropped.
const generations = new Map<string, number>()

// Fetches the values trained for a camera equipment, replacing those the mirror holds.
export async function loadTrainedFlats(state: TrainedFlatMirror, cameraId: string, request: ApiFetch = browserFetch) {
	const generation = (generations.get(cameraId) ?? 0) + 1
	generations.set(cameraId, generation)

	try {
		const response = await request(`/api/flat-wizard/trained?camera=${encodeURIComponent(cameraId)}`)
		if (generations.get(cameraId) !== generation) return

		if (!response.ok) {
			state.errors[cameraId] = await responseError(response, 'The trained flat values could not be read.')
			return
		}

		const { values } = (await response.json()) as FlatWizardTrainedValues
		if (generations.get(cameraId) !== generation) return
		state.values[cameraId] = [...values]
		delete state.errors[cameraId]
	} catch {
		if (generations.get(cameraId) === generation) state.errors[cameraId] = 'The server is unreachable.'
	}
}

// Fetches again the values of every camera the mirror holds, such as after the socket reopened.
export async function refreshTrainedFlats(state: TrainedFlatMirror, request: ApiFetch = browserFetch) {
	await Promise.all(Object.keys(state.values).map((cameraId) => loadTrainedFlats(state, cameraId, request)))
}

// Fetches again the values of a camera the mirror holds when a flatWizard:trained event names it; any other event, or a
// camera not asked for, is ignored.
export function handleTrainedFlatEvent(state: TrainedFlatMirror, event: ServerEvent, request: ApiFetch = browserFetch) {
	if (event.type !== 'flatWizard:trained' || !(event.cameraId in state.values)) return
	void loadTrainedFlats(state, event.cameraId, request)
}

// Forgets a trained value, so its configuration searches again; the mirror follows the event. Returns whether it succeeded;
// a failure is kept in errors by the camera of the value.
export async function forgetTrainedFlat(state: TrainedFlatMirror, value: Pick<TrainedFlat, 'trainedId' | 'cameraId'>, request: ApiFetch = browserFetch) {
	if (state.pending[value.trainedId]) return false
	state.pending[value.trainedId] = true

	try {
		const response = await request(`/api/flat-wizard/trained/${encodeURIComponent(value.trainedId)}`, { method: 'DELETE' })

		if (!response.ok) {
			state.errors[value.cameraId] = await responseError(response, 'The trained value could not be forgotten.')
			return false
		}

		const values = state.values[value.cameraId]
		if (values) state.values[value.cameraId] = values.filter((entry) => entry.trainedId !== value.trainedId)
		delete state.errors[value.cameraId]
		return true
	} catch {
		state.errors[value.cameraId] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[value.trainedId]
	}
}
