import type { SensorCharacterizationRecord, SensorCharacterizationRequest, SensorCharacterizationSessionSummary, SensorCharacterizationState, SensorPlaneCharacterization, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey } from './capture'
import { acceptSession, type CameraSessions, type CameraSessionSource, refreshSessions, sendSessionCommand } from './sessions'

// Sensor Characterization as this tab knows it: the sessions the server owns, mirrored from every
// sensorCharacterization:updated event and the snapshot of every socket (re)open, and the characterizations stored for
// each camera equipment, read when a view asks for them and again on every sensorCharacterization:stored of that camera.
// A start carries a token, so a retried request answers the session of the first one; a step is confirmed with the step
// id the server published. The figures a card shows are read from the toolkit's result here, each absent when the result
// has none. Charges are electrons, levels digital numbers (DN), rates electrons per pixel per second, temperatures °C.

// Sessions of the tab.
export type SensorCharacterizationRuntime = CameraSessions<SensorCharacterizationSessionSummary>

// Sessions of the tab.
export const sensorCharacterizationRuntime = proxy<SensorCharacterizationRuntime>({ sessions: {}, pending: {}, errors: {} })

// Where the sessions are read and the refreshes of their snapshot.
const SENSOR_SESSIONS: CameraSessionSource = { url: '/api/sensor-characterization', refreshes: new SnapshotRefreshes() }

// Label of each session state.
export const SENSOR_STATE_LABELS: Readonly<Record<SensorCharacterizationState, string>> = {
	preparing: 'Preparing',
	cooling: 'Cooling the sensor',
	darkening: 'Darkening the telescope',
	lighting: 'Lighting the panel',
	waitingForOperator: 'Waiting for you',
	bias: 'Bias frames',
	flats: 'Flat pairs',
	darks: 'Dark frames',
	analyzing: 'Analyzing',
	stopping: 'Stopping',
	restoring: 'Restoring the panel and cover',
	completed: 'Completed',
	cancelled: 'Stopped',
	failed: 'Failed',
}

// Label of each mono or CFA plane of a result.
export const SENSOR_PLANE_LABELS: Readonly<Record<SensorPlaneCharacterization['plane'], string>> = { mono: 'Mono', red: 'Red', green1: 'Green 1', green2: 'Green 2', blue: 'Blue' }

// Whether a session is still running.
export function sensorCharacterizationRunning(session: Pick<SensorCharacterizationSessionSummary, 'endedAt'> | undefined) {
	return session !== undefined && session.endedAt === undefined
}

// Applies an event of the service; any other event is ignored.
export function handleSensorCharacterizationEvent(state: SensorCharacterizationRuntime, event: ServerEvent, results: SensorResultsState = sensorResults) {
	if (event.type === 'sensorCharacterization:updated') acceptSession(state, SENSOR_SESSIONS.refreshes, event.session)
	else if (event.type === 'sensorCharacterization:stored' && results.results[event.cameraId] !== undefined) void loadSensorResults(event.cameraId, results)
}

// Replaces the sessions with the server's snapshot.
export function refreshSensorCharacterization(state: SensorCharacterizationRuntime, request: ApiFetch = browserFetch) {
	return refreshSessions(state, SENSOR_SESSIONS, request, () => undefined)
}

// Sends a command of a camera.
function command(state: SensorCharacterizationRuntime, key: string, url: string, body: unknown, request: ApiFetch) {
	return sendSessionCommand(state, key, url, jsonInit('POST', body), () => refreshSensorCharacterization(state, request), request)
}

// Starts a session; progress arrives as events.
export function startSensorCharacterization(state: SensorCharacterizationRuntime, connectionId: string, deviceId: string, body: Omit<SensorCharacterizationRequest, 'token'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(connectionId, deviceId), deviceUrl(connectionId, 'camera', deviceId, 'sensor-characterization'), { ...body, token: nanoid() } satisfies SensorCharacterizationRequest, request)
}

// Confirms the step a session waits for, by the step id the session published.
export function continueSensorCharacterization(state: SensorCharacterizationRuntime, session: Pick<SensorCharacterizationSessionSummary, 'sessionId' | 'camera'>, stepId: string, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/sensor-characterization/${encodeURIComponent(session.sessionId)}/continue`, { stepId }, request)
}

// Stops a running session; nothing is stored.
export function stopSensorCharacterization(state: SensorCharacterizationRuntime, session: Pick<SensorCharacterizationSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/sensor-characterization/${encodeURIComponent(session.sessionId)}/stop`, undefined, request)
}

// Characterizations of the camera equipments a view asked for.
export interface SensorResultsState {
	// Characterizations of each camera equipment, newest first; absent until read.
	results: Record<string, SensorCharacterizationRecord[]>
	// Why the latest read or deletion of a camera failed.
	errors: Record<string, string>
}

// Characterizations of the tab.
export const sensorResults = proxy<SensorResultsState>({ results: {}, errors: {} })

// Reads the characterizations of a camera equipment.
export async function loadSensorResults(cameraId: string, state: SensorResultsState = sensorResults, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`/api/sensor-characterization/results?camera=${encodeURIComponent(cameraId)}`)
		if (!response.ok) throw new Error(await responseError(response))
		state.results[cameraId] = (await response.json()) as SensorCharacterizationRecord[]
		delete state.errors[cameraId]
	} catch (error) {
		state.errors[cameraId] = error instanceof Error ? error.message : String(error)
	}
}

// Forgets a characterization; the stored event reads the camera again.
export async function deleteSensorResult(record: Pick<SensorCharacterizationRecord, 'characterizationId' | 'cameraId'>, state: SensorResultsState = sensorResults, request: ApiFetch = browserFetch) {
	const response = await request(`/api/sensor-characterization/results/${encodeURIComponent(record.characterizationId)}`, { method: 'DELETE' })
	if (!response.ok && response.status !== 404) state.errors[record.cameraId] = await responseError(response)
	else if (state.results[record.cameraId]) state.results[record.cameraId] = state.results[record.cameraId].filter((each) => each.characterizationId !== record.characterizationId)
}

// What a card shows of one plane of a result, each figure absent when the result has none.
export interface SensorPlaneFigures {
	readonly plane: SensorPlaneCharacterization['plane']
	// Conversion gain, e⁻/ADU.
	readonly conversionGain?: number
	// Read noise, e⁻ RMS: the electronic one when it could be told from the quantization, else the total.
	readonly readNoise?: number
	// Read noise in DN, always measured.
	readonly readNoiseDigital: number
	// Bias pedestal, DN.
	readonly bias: number
	// Full well, e⁻: the charge at the saturation the curve showed, or, when no frame reached saturation, at the upper limit
	// of the digital range, which only bounds it.
	readonly fullWell?: number
	// Whether the full well was observed, false for the bound of the digital range.
	readonly fullWellObserved: boolean
	// Dynamic range in stops, from the full well and the read noise.
	readonly dynamicRange?: number
	// Dark current, e⁻/s/px, and the temperature it was measured at.
	readonly darkCurrent?: number
	readonly darkTemperature?: number
	// Largest relative departure from a linear response over the points fitted, as a fraction, and the span of signal they
	// cover as fractions of the saturation signal.
	readonly linearity?: { readonly error: number; readonly from: number; readonly to: number }
}

// Returns what a card shows of each plane of a result.
export function sensorFigures(record: Pick<SensorCharacterizationRecord, 'result'>): SensorPlaneFigures[] {
	return record.result.planes.map((plane) => {
		const conversionGain = plane.gain?.conversion
		const readNoise = plane.readNoise.sensorElectrons ?? plane.readNoise.totalElectrons
		const saturation = plane.saturation?.signal
		const points = plane.linearity?.points ?? []
		const linearity = plane.linearity && saturation && points.length > 0 ? { error: Math.max(Math.abs(plane.linearity.minimum), Math.abs(plane.linearity.maximum)), from: points[0].measured / saturation, to: points.at(-1)!.measured / saturation } : undefined
		return {
			plane: plane.plane,
			...(conversionGain !== undefined && { conversionGain }),
			...(readNoise !== undefined && { readNoise }),
			readNoiseDigital: plane.readNoise.digital,
			bias: plane.bias.mean,
			...(plane.saturation?.capacity !== undefined && { fullWell: plane.saturation.capacity }),
			fullWellObserved: plane.saturation !== undefined && plane.saturation.method !== 'digitalRange',
			...(plane.dynamicRange && { dynamicRange: plane.dynamicRange.practical.stops }),
			...(plane.darkCurrent && { darkCurrent: plane.darkCurrent.mean }),
			...(plane.darkCurrent?.temperature !== undefined && { darkTemperature: plane.darkCurrent.temperature }),
			...(linearity && { linearity }),
		}
	})
}

// Diagnostic of a result as a card lists it: one line per message, with how many levels or planes repeated it.
export interface SensorDiagnosticLine {
	readonly severity: 'warning' | 'error'
	readonly text: string
	readonly count: number
}

// Returns the warnings and errors of a result, errors first, each message once with its count; the information notes are
// left out.
export function sensorDiagnosticLines(record: Pick<SensorCharacterizationRecord, 'result'>): SensorDiagnosticLine[] {
	const lines = new Map<string, { severity: 'warning' | 'error'; text: string; count: number }>()

	for (const diagnostic of record.result.diagnostics) {
		if (diagnostic.severity === 'info') continue
		const text = `${diagnostic.plane && diagnostic.plane !== 'mono' ? `${SENSOR_PLANE_LABELS[diagnostic.plane]}: ` : ''}${diagnostic.message}`
		const key = `${diagnostic.severity}\u0000${text}`
		const line = lines.get(key)
		if (line) line.count++
		else lines.set(key, { severity: diagnostic.severity, text, count: 1 })
	}

	return Array.from(lines.values()).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
}

// Whether a result holds an error that invalidates part of it.
export function lowConfidence(record: Pick<SensorCharacterizationRecord, 'result'>) {
	return record.result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
}

// Returns the operating point of a result in words, such as "Gain 100 · Offset 50 · RAW16 · 1×1 · −10.0 °C".
export function operatingPointText(record: Pick<SensorCharacterizationRecord, 'gain' | 'offset' | 'readoutMode' | 'binX' | 'binY' | 'temperature'>) {
	return [record.gain !== undefined && `Gain ${record.gain}`, record.offset !== undefined && `Offset ${record.offset}`, record.readoutMode, `${record.binX}×${record.binY}`, record.temperature !== undefined && `${record.temperature.toFixed(1).replace('-', '−')} °C`].filter(Boolean).join(' · ')
}
