import { mkdir, readdir, rename, rm } from 'fs/promises'
import { join } from 'path'
import type { CoverCommander } from 'nebulosa/src/devices/commanders/cover'
import type { FlatPanelCommander } from 'nebulosa/src/devices/commanders/flatpanel'
import type { Camera, Cover, FlatPanel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationContext, type OperationFailureReason, type OperationHandle, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { abortReason } from 'nebulosa/src/devices/orchestration/operation.wait'
import { type ResourceRequest, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { FlatExposureObservation } from 'nebulosa/src/imaging/analysis/flat/types'
import type { SensorCharacterization } from 'nebulosa/src/imaging/analysis/sensor/characterization'
import { numericKeyword } from 'nebulosa/src/io/formats/fits/util'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'
import type { CameraCapturer } from 'nebulosa/src/observation/capture/capture'
import { type CameraCaptureStart, type CameraCaptureTime, DEFAULT_CAMERA_CAPTURE_START, SYSTEM_CAMERA_CAPTURE_CLOCK } from 'nebulosa/src/observation/capture/types'
import type { CameraCooling } from './cameracooling'
import { CameraSessionRegistry } from './camerasessions'
import { type CaptureFrameRegistry, captureFrameId } from './captureframes'
import { type CaptureSnoop, DEFAULT_CAPTURES_DIR, exposureProgressListener, snoopedDevices } from './captures'
import { busy, type ClientResolver, type CommandRequest, connectedDevice } from './commands'
import type { DeviceRegistry } from './devices'
import { type EquipmentResolver, NO_EQUIPMENT } from './equipment'
import { errorResponse } from './http'
import type { ImageStore } from './images'
import { type OperationDevice, type OperationProgressReporter, type OperationRegistry, settledResult } from './operations'
import type { SensorAnalysisFlatSet, SensorAnalysisSet, SensorCharacterizationAnalyzer } from './sensorcharacterization.analysis'
import { acceptsLevel, characterizationPlan, type FlatExposureSearch, flatOutcome, LEVEL_ATTEMPTS, levelTarget, nextFlatExposure, plannedFrames, type SensorCharacterizationPlan } from './sensorcharacterization.plan'
import type { SensorCharacterizationRecord, SensorCharacterizationStore, SensorOperatingPointKey } from './sensorcharacterization.store'

// Sensor Characterization service: one server-owned session per camera that measures the camera at one operating point
// (gain, offset, readout mode, and binning) and stores the result for its equipment. A session is one
// `camera.sensorCharacterization` operation holding the camera and the flat panel and cover it uses from start to end. It
// follows the plan of sensorcharacterization.plan.ts in three stretches, so the light changes only twice: in darkness, the
// bias pairs; in light, the flat pairs of each level, whose exposure is searched over the levels already observed; in
// darkness again, the darks matched to each flat exposure and, when asked, the long darks of the dark current. Darkness is
// the cover closed with the panel off, or the telescope capped by the operator when there is no cover; light is the panel
// switched on at the brightness asked (on the closed cover, which carries it), or a light source the operator sets up with
// the cover open. A step the hardware cannot do waits for the
// operator, who confirms it. A cooled camera is first brought to the temperature asked and held there.
//
// Frames are written to a staging directory of the session and shown in the camera tab as they arrive, never saved as
// captures. Once acquired, the frames are analyzed by the toolkit's characterizeSensor on a worker
// (sensorcharacterization.analysis.ts) and the result replaces the one of the same operating point. The staging directory
// is then deleted, or moved to a dated folder when the frames are to be kept. A session stopped or failed stores nothing
// and deletes its frames, and an analysis that measured no conversion gain fails, so it never replaces a result. The light
// a session switched on is switched off once it ended, and then the cover is put back as it was. Nothing is kept to resume:
// the staging directories a stopped server left are deleted when the service starts. Exposures are seconds, temperatures
// °C, levels digital numbers (DN).

// Directory, under the captures directory, of the frames being acquired, one directory per session.
export const STAGING_DIRECTORY = '.sensor-characterization'

// Directory, under the directory asked, of the kept frames of each session, in a folder named by the camera and the time.
export const KEPT_DIRECTORY = 'SensorCharacterization'

// Tolerance, hold, and timeout of the temperature a cooled camera is held at: °C, seconds, seconds.
export const TEMPERATURE_TOLERANCE = 0.5
export const TEMPERATURE_HOLD = 60
export const TEMPERATURE_TIMEOUT = 1800

// Bias frames the level of which is measured, the bias the flat levels are counted above.
const MEASURED_BIAS_FRAMES = 2

// Camera settings of the frames of a session, as the camera form has them.
// The subframe is the whole sensor unless asked: the analysis reads the center of the frames anyway.
export interface SensorCharacterizationCaptureSettings extends Pick<CameraCaptureStart, 'gain' | 'offset' | 'frameFormat' | 'binX' | 'binY'>, Partial<Pick<CameraCaptureStart, 'subframe' | 'x' | 'y' | 'width' | 'height'>> {}

// Where the light of the flats comes from: the flat panel, or a source the operator sets up and confirms.
export type SensorLightSource = 'panel' | 'manual'

// Body of the start of a session.
export interface SensorCharacterizationRequest extends CommandRequest {
	readonly capture: SensorCharacterizationCaptureSettings
	// Temperature a cooled camera is brought to and held at, °C; absent takes the frames at whatever the sensor reads.
	readonly temperature?: number
	readonly light: SensorLightSource
	// Flat panel, required for a panel light; switched off for the darks either way.
	readonly panel?: OperationDevice
	// Brightness of the panel in its own units; absent keeps the one it has.
	readonly brightness?: number
	// Cover closed for the whole session; absent leaves the darkness to a cap the operator puts on.
	readonly cover?: OperationDevice
	// Whether the long darks of the dark current are taken.
	readonly darkCurrent: boolean
	// Whether the frames are kept in a dated folder once analyzed, instead of deleted.
	readonly keepFrames: boolean
	// Directory the kept frames go under; the captures directory of the server when absent.
	readonly directory?: string
	// Devices whose state the driver stamps into the headers.
	readonly snoop?: CaptureSnoop
}

// Life of a session:
// - preparing: the request was accepted; cooling: the camera reaches and holds the temperature asked.
// - darkening: the panel switches off and the cover closes; lighting: the panel switches on.
// - waitingForOperator: a manual step waits for its confirmation (pending).
// - bias, flats, darks: the frames of a stretch are taken; analyzing: the toolkit characterizes them.
// - stopping, restoring: the session ends and restores the panel and the cover.
// - completed (stored), cancelled (stopped, nothing stored), failed (nothing stored).
export type SensorCharacterizationState = 'preparing' | 'cooling' | 'darkening' | 'lighting' | 'waitingForOperator' | 'bias' | 'flats' | 'darks' | 'analyzing' | 'stopping' | 'restoring' | 'completed' | 'cancelled' | 'failed'

// Codes of the refusals and failures of a session.
export type SensorCharacterizationErrorCode = 'notFound' | 'alreadyRunning' | 'notRunning' | 'staleStep' | 'cameraUnidentified' | 'panelRequired' | 'unsupported' | 'temperatureUnavailable' | 'temperatureTimeout' | 'noLevels' | 'analysisFailed' | 'storeFailed' | 'stagingFailed'

// Manual step a session waits for: the telescope capped, uncapped for the panel, lit by the operator's source, or the
// source switched off and the telescope capped again.
export interface SensorCharacterizationPendingStep {
	readonly stepId: string
	readonly kind: 'cap' | 'uncap' | 'light' | 'dark'
	readonly message: string
}

// Progress of a flat level.
export interface SensorFlatLevelRun {
	// Target of the level, a fraction of the full scale.
	readonly target: number
	// pending, searching (its exposure), done (its pair taken), or skipped (unreachable by the camera's exposures).
	readonly state: 'pending' | 'searching' | 'done' | 'skipped'
	// Exposure of the pair, seconds; absent until found.
	readonly exposure?: number
	// Level of the accepted frame, a fraction of the full scale; absent until found.
	readonly level?: number
	// Frames the search took.
	readonly attempts: number
}

// Session as published.
export interface SensorCharacterizationSessionSummary {
	readonly sessionId: string
	readonly operationId: string
	readonly camera: OperationDevice
	readonly cameraName: string
	// Equipment of the camera, which the result is stored for.
	readonly cameraId: string
	readonly panel?: OperationDevice
	readonly panelName?: string
	readonly cover?: OperationDevice
	readonly coverName?: string
	readonly capture: SensorCharacterizationCaptureSettings
	readonly targetTemperature?: number
	readonly light: SensorLightSource
	readonly brightness?: number
	readonly darkCurrent: boolean
	readonly keepFrames: boolean
	readonly state: SensorCharacterizationState
	// Frames kept so far and in the plan, the searched flat frames discarded left out.
	readonly frames: number
	readonly plannedFrames: number
	// Flat levels in order.
	readonly levels: readonly SensorFlatLevelRun[]
	// Bias level measured, DN; absent until the bias was taken.
	readonly bias?: number
	// Full scale of the frames, DN; absent until a frame was measured.
	readonly fullScale?: number
	// Latest sensor temperature, °C; absent for a camera without a thermometer.
	readonly temperature?: number
	// Exposure in flight; absent between frames.
	readonly exposure?: CameraCaptureTime
	readonly pending?: SensorCharacterizationPendingStep
	// Result stored once completed.
	readonly characterizationId?: string
	// Whether the toolkit reported an error that invalidates part of the result.
	readonly lowConfidence?: boolean
	// Folder the frames were kept in; absent when they were deleted.
	readonly keptIn?: string
	// Why the latest frame could not be shown in the camera tab; absent when it was.
	readonly previewError?: string
	// What the end could not restore.
	readonly cleanupWarnings: readonly string[]
	readonly reason?: OperationFailureReason
	readonly code?: SensorCharacterizationErrorCode
	readonly error?: string
	readonly startedAt: number
	readonly endedAt?: number
	readonly revision: number
}

// Answer of GET /api/sensor-characterization.
export interface SensorCharacterizationSnapshot {
	readonly sessions: readonly SensorCharacterizationSessionSummary[]
}

// Answer of a start.
export interface SensorCharacterizationStartResponse {
	readonly sessionId: string
	readonly operationId: string
}

// Body of the confirmation of a manual step.
export interface SensorCharacterizationContinueRequest {
	readonly stepId: string
}

// Event of the service: a session changed, or the characterizations of a camera equipment changed.
export type SensorCharacterizationEvent = { readonly type: 'sensorCharacterization:updated'; readonly session: SensorCharacterizationSessionSummary } | { readonly type: 'sensorCharacterization:stored'; readonly cameraId: string }

// Receiver of the events.
export type SensorCharacterizationListener = (event: SensorCharacterizationEvent) => void

// Devices of a session.
interface SessionDevices {
	readonly camera: Camera
	readonly panel?: FlatPanel
	readonly cover?: Cover
}

// Frame kept by a session.
interface KeptFrame {
	readonly path: string
	readonly exposure: number
}

// Session as the service keeps it.
interface Session {
	summary: SensorCharacterizationSessionSummary
	readonly plan: SensorCharacterizationPlan
	readonly snoop?: CaptureSnoop
	readonly staging: string
	readonly directory: string
	// Equipment the result is stored for: the camera and the operating point.
	readonly key: SensorOperatingPointKey
	// Frames kept of each stretch.
	readonly bias: KeptFrame[]
	readonly flats: KeptFrame[][]
	readonly darks: Map<number, KeptFrame[]>
	// Observations of the flat levels above the bias, for the exposure search.
	readonly observations: FlatExposureObservation[]
	// Whether the session switched the panel on and has not switched it off yet.
	panelLit: boolean
	// Whether the cover was open when the session started, and whether the session moved it since; absent without a cover.
	readonly coverOpen?: boolean
	coverMoved: boolean
	// Sequence of the next staged file.
	sequence: number
	handle?: OperationHandle<void>
	report?: OperationProgressReporter
	gate?: { readonly stepId: string; readonly confirm: () => void }
	readonly ended: PromiseWithResolvers<void>
}

// Returns whether a camera has a control: its range is not a single value.
function controls(property: { readonly min: number; readonly max: number }) {
	return property.max > property.min
}

// Returns the operating point a request measures on a camera, its controls absent when the camera has none.
export function operatingPointKey(cameraId: string, camera: Pick<Camera, 'gain' | 'offset' | 'frameFormats'>, { gain, offset, frameFormat, binX, binY }: SensorCharacterizationCaptureSettings): SensorOperatingPointKey {
	return { cameraId, ...(controls(camera.gain) && { gain }), ...(controls(camera.offset) && { offset }), ...(camera.frameFormats.length > 0 && frameFormat && { readoutMode: frameFormat }), binX, binY }
}

// Whether a capture bins a color sensor, whose CFA planes the toolkit characterizes only unbinned.
export function binnedColor(camera: Pick<Camera, 'cfa'>, { binX, binY }: Pick<SensorCharacterizationCaptureSettings, 'binX' | 'binY'>) {
	return camera.cfa.type !== undefined && (binX > 1 || binY > 1)
}

// Returns a folder name of a camera name and an instant, safe on every file system: "ZWO ASI2600MM_2026-12-19T22-15-03".
function keptFolderName(cameraName: string, time: number) {
	return `${cameraName.replaceAll(/[^\w.-]+/g, ' ').trim() || 'Camera'}_${new Date(time).toISOString().slice(0, 19).replaceAll(':', '-')}`
}

// Whether a characterization holds an error that invalidates part of it.
export function lowConfidence(result: SensorCharacterization) {
	return result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
}

// Responds with the start of a session.
function startResponse({ summary: { sessionId, operationId } }: Session) {
	return Response.json({ sessionId, operationId } satisfies SensorCharacterizationStartResponse, { status: 202 })
}

// Sensor Characterization sessions of the cameras of the open connections, and the characterizations they stored.
export class SensorCharacterizationSessions {
	// Latest session of each camera.
	readonly #sessions: CameraSessionRegistry<SensorCharacterizationSessionSummary, Session>

	// Creates the service. client resolves an open connection id to its client, operations holds and publishes every
	// session, capturer takes the frames (the one of the capture service), cooling brings a camera to its temperature,
	// panels and covers drive the devices (the commanders of their commands), images and frames show the frames in the
	// camera tab, analyzer measures and characterizes the frames, store keeps the results, and listener receives every
	// change synchronously. capturesDir holds the staging directories and is where kept frames go by default; equipment
	// resolves the camera equipment a result is stored for.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly capturer: CameraCapturer,
		readonly cooling: CameraCooling,
		readonly panels: FlatPanelCommander,
		readonly covers: CoverCommander,
		readonly images: ImageStore,
		readonly frames: CaptureFrameRegistry,
		readonly analyzer: Pick<SensorCharacterizationAnalyzer, 'level' | 'characterize'>,
		readonly store: SensorCharacterizationStore,
		readonly listener: SensorCharacterizationListener,
		readonly capturesDir: string = DEFAULT_CAPTURES_DIR,
		readonly equipment: EquipmentResolver = NO_EQUIPMENT,
	) {
		this.#sessions = new CameraSessionRegistry(operations, (session) => listener({ type: 'sensorCharacterization:updated', session }))
		void this.#sweep()
	}

	// Deletes the staging directories no session of this service owns: those a server that stopped in the middle of a
	// session left, which nothing else would ever remove. A session started meanwhile is looked up at each deletion.
	async #sweep() {
		const root = join(this.capturesDir, STAGING_DIRECTORY)
		let entries: string[]

		try {
			entries = await readdir(root)
		} catch {
			return
		}

		for (const entry of entries) {
			const path = join(root, entry)
			if (Array.from(this.#sessions.sessions()).some((session) => session.staging === path)) continue
			await rm(path, { recursive: true, force: true }).catch((error: unknown) => console.warn('sensor characterization: a staging directory left by a stopped server could not be deleted', path, error))
		}
	}

	// Returns the latest session of every camera.
	snapshot(): SensorCharacterizationSnapshot {
		return { sessions: this.#sessions.summaries() }
	}

	// Returns the characterizations of a camera equipment, newest first.
	results(cameraId: string): SensorCharacterizationRecord[] {
		return this.store.list(cameraId)
	}

	// Forgets a characterization. Responds 204, or 404 when there is none with this id.
	remove(characterizationId: string): Response {
		const removed = this.store.remove(characterizationId)
		if (!removed) return errorResponse('Sensor characterization not found', 404, 'notFound' satisfies SensorCharacterizationErrorCode)
		this.listener({ type: 'sensorCharacterization:stored', cameraId: removed.cameraId })
		return new Response(null, { status: 204 })
	}

	// Starts a session; a repeated token answers its session. Responds 202 with SensorCharacterizationStartResponse once
	// accepted; progress and outcome arrive as sensorCharacterization:updated and operation:updated events.
	start(connectionId: string, deviceId: string, request: SensorCharacterizationRequest): Response {
		const repeated = this.#sessions.repeated(request.token)
		return repeated ? startResponse(repeated) : this.#start(connectionId, deviceId, request)
	}

	// Checks everything a start depends on and starts the session; see start.
	#start(connectionId: string, deviceId: string, request: SensorCharacterizationRequest): Response {
		const camera = connectedDevice(this, connectionId, 'camera', deviceId, 'Camera')
		if (camera instanceof Response) return camera
		const cameraId = this.equipment.resolvedEquipment({ connectionId, deviceId })
		if (cameraId === undefined) return errorResponse('The camera is not linked to an equipment: link it in the Inventory of the Equipment Setup first', 409, 'cameraUnidentified' satisfies SensorCharacterizationErrorCode)
		if (request.light === 'panel' && !request.panel) return errorResponse('A panel light needs a flat panel', 422, 'panelRequired' satisfies SensorCharacterizationErrorCode)
		const panel = request.panel ? connectedDevice(this, request.panel.connectionId, 'flatPanel', request.panel.deviceId, 'Flat panel') : undefined
		if (panel instanceof Response) return panel
		const cover = request.cover ? connectedDevice(this, request.cover.connectionId, 'cover', request.cover.deviceId, 'Cover') : undefined
		if (cover instanceof Response) return cover
		if (cover && !cover.canPark) return errorResponse('The cover cannot be opened and closed', 422, 'unsupported' satisfies SensorCharacterizationErrorCode)
		if (request.temperature !== undefined && !camera.canSetTemperature) return errorResponse('The camera cannot be cooled to a temperature', 422, 'unsupported' satisfies SensorCharacterizationErrorCode)
		if (binnedColor(camera, request.capture)) return errorResponse('A color sensor is characterized unbinned, plane by plane: set the binning to 1×1', 422, 'unsupported' satisfies SensorCharacterizationErrorCode)

		const key = resourceKey(camera)
		const previous = this.#sessions.of(key)
		if (previous && previous.summary.endedAt === undefined) return errorResponse('A Sensor Characterization session is running on this camera', 409, 'alreadyRunning' satisfies SensorCharacterizationErrorCode)
		const devices: SessionDevices = { camera, ...(panel && { panel }), ...(cover && { cover }) }
		if (![camera, panel, cover].every((device) => !device || this.operations.available(device))) return busy()

		const session = this.#session(connectionId, deviceId, cameraId, request, devices)
		const held = [{ connectionId, deviceId }, ...[request.panel, request.cover].filter((device) => device !== undefined)]

		const record = this.operations.run('camera.sensorCharacterization', held, request.token, (report) => {
			session.report = report
			session.handle = this.#run(session, devices)
			return session.handle.result
		})

		this.#sessions.adopt(key, session, record.operationId)
		void this.operations.follow(settledResult(session.handle!.result).then((result) => this.#ended(session, devices, result)))
		return startResponse(session)
	}

	// Creates the record of a session with nothing acquired yet.
	#session(connectionId: string, deviceId: string, cameraId: string, request: SensorCharacterizationRequest, { camera, panel, cover }: SessionDevices): Session {
		const plan = characterizationPlan(camera.exposure.min, request.darkCurrent)
		const sessionId = Bun.randomUUIDv7()
		const brightness = panel && request.light === 'panel' ? Math.min(panel.intensity.max, Math.max(panel.intensity.min, request.brightness ?? panel.intensity.value)) : undefined

		return {
			plan,
			...(request.snoop && { snoop: request.snoop }),
			staging: join(this.capturesDir, STAGING_DIRECTORY, sessionId),
			directory: request.directory || this.capturesDir,
			key: operatingPointKey(cameraId, camera, request.capture),
			bias: [],
			flats: plan.levels.map(() => []),
			darks: new Map(),
			observations: [],
			panelLit: false,
			...(cover && { coverOpen: !cover.parked }),
			coverMoved: false,
			sequence: 0,
			ended: Promise.withResolvers(),
			summary: {
				sessionId,
				operationId: '',
				camera: { connectionId, deviceId },
				cameraName: camera.name,
				cameraId,
				...(request.panel && panel && { panel: request.panel, panelName: panel.name }),
				...(request.cover && cover && { cover: request.cover, coverName: cover.name }),
				capture: request.capture,
				...(request.temperature !== undefined && { targetTemperature: request.temperature }),
				light: request.light,
				...(brightness !== undefined && { brightness }),
				darkCurrent: request.darkCurrent,
				keepFrames: request.keepFrames,
				state: 'preparing',
				frames: 0,
				plannedFrames: plannedFrames(plan),
				levels: plan.levels.map((target) => ({ target, state: 'pending', attempts: 0 })),
				...(camera.hasThermometer && { temperature: camera.temperature }),
				cleanupWarnings: [],
				startedAt: Date.now(),
				revision: 0,
			},
		}
	}

	// Confirms the manual step a session waits for. Responds 204, 404 when the session is unknown, and 409 when it waits
	// for no step or for another one.
	continue(sessionId: string, { stepId }: SensorCharacterizationContinueRequest): Response {
		const session = this.#sessions.find(sessionId)
		if (!session) return errorResponse('Sensor Characterization session not found', 404, 'notFound' satisfies SensorCharacterizationErrorCode)
		if (session.gate?.stepId !== stepId) return errorResponse('The session is not waiting for this step', 409, 'staleStep' satisfies SensorCharacterizationErrorCode)
		session.gate.confirm()
		return new Response(null, { status: 204 })
	}

	// Stops a running session wherever it stands: the exposure in flight is lost, nothing is stored, and the frames are
	// deleted. Resolves once the panel and the cover were restored. Responds 204, 404 when the session is unknown, and 409
	// when it already ended.
	async stop(sessionId: string): Promise<Response> {
		const session = this.#sessions.find(sessionId)
		if (!session) return errorResponse('Sensor Characterization session not found', 404, 'notFound' satisfies SensorCharacterizationErrorCode)
		if (session.summary.endedAt !== undefined) return errorResponse('The Sensor Characterization session already ended', 409, 'notRunning' satisfies SensorCharacterizationErrorCode)
		if (session.summary.state !== 'stopping') this.#update(session, { state: 'stopping', pending: undefined })
		await session.handle?.cancel('aborted')
		await session.ended.promise
		return new Response(null, { status: 204 })
	}

	// Publishes a change of a session.
	#update(session: Session, patch: Partial<SensorCharacterizationSessionSummary>) {
		this.#sessions.update(session, patch)
	}

	// Ends a session as failed with a code.
	#fail(session: Session, code: SensorCharacterizationErrorCode, result: OperationResult<never> & { readonly ok: false }): OperationResult<never> {
		this.#update(session, { code })
		return result
	}

	// Starts the operation of a session, holding its devices until the result was stored.
	#run(session: Session, devices: SessionDevices): OperationHandle<void> {
		const resources = new Map<string, ResourceRequest>()
		for (const device of [devices.camera, devices.panel, devices.cover]) if (device) resources.set(resourceKey(device), { key: resourceKey(device), device })

		return this.operations.coordinator.start<void>('sensorCharacterizationSession', Array.from(resources.values()), async (context) => {
			try {
				await mkdir(session.staging, { recursive: true })
			} catch (error) {
				return this.#fail(session, 'stagingFailed', failedOperationResult('commandFailed', `Unable to create the staging directory: ${Error.isError(error) ? error.message : String(error)}`))
			}

			for (const step of [
				() => this.#cool(session, context, devices),
				() => this.#darken(session, context, devices, true),
				() => this.#acquireBias(session, context, devices),
				() => this.#lighten(session, context, devices),
				() => this.#acquireFlats(session, context, devices),
				() => this.#darken(session, context, devices, false),
				() => this.#acquireDarks(session, context, devices),
			]) {
				const result = await step()
				if (!result.ok) return result
			}

			return await this.#analyze(session, context)
		})
	}

	// Brings a cooled camera to the temperature asked and holds it there; nothing without one.
	async #cool(session: Session, context: OperationContext, { camera }: SessionDevices): Promise<OperationResult<void>> {
		const target = session.summary.targetTemperature
		if (target === undefined) return successfulOperationResult(undefined)
		this.#update(session, { state: 'cooling' })
		const observe = (_: unknown, temperature: number) => session.summary.temperature !== temperature && this.#update(session, { temperature })
		const approached = await this.cooling.approach(context, camera, target, undefined, true, observe)
		if (!approached.ok) return this.#fail(session, 'temperatureUnavailable', approached)
		const stable = await this.cooling.stabilize(context, camera, target, TEMPERATURE_TOLERANCE, TEMPERATURE_HOLD, TEMPERATURE_TIMEOUT, observe)
		if (!stable.ok) return this.#fail(session, stable.reason === 'timeout' ? 'temperatureTimeout' : 'temperatureUnavailable', stable)
		return stable
	}

	// Makes the telescope dark: the panel light off, then the cover closed, each confirmed by the state the device reports;
	// without a cover, the operator caps the telescope (first) or switches the source off and caps it again.
	async #darken(session: Session, context: OperationContext, { panel, cover }: SessionDevices, first: boolean): Promise<OperationResult<void>> {
		if (panel && (panel.enabled || session.panelLit)) {
			this.#update(session, { state: 'darkening' })
			const disabled = await this.panels.disable(context, panel)
			if (!disabled.ok) return disabled
			session.panelLit = false
		}

		if (cover) {
			if (cover.parked && !cover.parking) return successfulOperationResult(undefined)
			this.#update(session, { state: 'darkening' })
			session.coverMoved = true
			return await this.covers.park(context, cover)
		}

		if (first) return await this.#gate(session, context, 'cap', 'Cap the telescope so no light reaches the sensor, then continue.')
		return await this.#gate(session, context, 'dark', session.summary.light === 'manual' ? 'Switch the light source off and cap the telescope again, then continue.' : 'Cap the telescope again so no light reaches the sensor, then continue.')
	}

	// Lights the sensor for the flats: the panel at its brightness, uncapped first when there is no cover; or the source of
	// the operator, the cover opened first, since the session holds it and only it can open it.
	async #lighten(session: Session, context: OperationContext, { panel, cover }: SessionDevices): Promise<OperationResult<void>> {
		if (session.summary.light === 'manual') {
			if (cover && (cover.parked || cover.parking)) {
				this.#update(session, { state: 'lighting' })
				session.coverMoved = true
				const opened = await this.covers.unpark(context, cover)
				if (!opened.ok) return opened
			}

			return await this.#gate(session, context, 'light', `${cover ? 'Light' : 'Take the cap off and light'} the telescope evenly with your source, steady until the flats end, then continue.`)
		}

		if (!panel) return failedOperationResult('unexpectedState', 'The flat panel is no longer available')

		if (!cover) {
			const uncapped = await this.#gate(session, context, 'uncap', 'Take the cap off so the panel lights the telescope, then continue.')
			if (!uncapped.ok) return uncapped
		}

		this.#update(session, { state: 'lighting' })
		const { brightness } = session.summary

		if (brightness !== undefined && brightness !== panel.intensity.value) {
			const set = await this.panels.intensity(context, panel, brightness)
			if (!set.ok) return set
		}

		session.panelLit = true
		return await this.panels.enable(context, panel)
	}

	// Waits for the operator to confirm a manual step, published with a fresh step id.
	async #gate(session: Session, context: OperationContext, kind: SensorCharacterizationPendingStep['kind'], message: string): Promise<OperationResult<void>> {
		const { signal } = context
		if (signal.aborted) return failedOperationResult(abortReason(signal))
		const stepId = Bun.randomUUIDv7()
		const { promise, resolve } = Promise.withResolvers<OperationResult<void>>()
		const onAbort = () => resolve(failedOperationResult(abortReason(signal)))
		signal.addEventListener('abort', onAbort, { once: true })
		session.gate = { stepId, confirm: () => resolve(successfulOperationResult(undefined)) }
		this.#update(session, { state: 'waitingForOperator', pending: { stepId, kind, message } })

		try {
			return await promise
		} finally {
			signal.removeEventListener('abort', onAbort)
			session.gate = undefined
			if (session.summary.pending?.stepId === stepId) this.#update(session, { pending: undefined })
		}
	}

	// Takes the bias frames at the shortest exposure and measures the level of the first ones, the bias the flat levels
	// are counted above.
	async #acquireBias(session: Session, context: OperationContext, devices: SessionDevices): Promise<OperationResult<void>> {
		this.#update(session, { state: 'bias' })
		const levels: number[] = []

		for (let index = 0; index < session.plan.bias.frames; index++) {
			const taken = await this.#expose(session, context, devices, 'BIAS', session.plan.bias.exposure)
			if (!taken.ok) return taken
			session.bias.push({ path: taken.value, exposure: session.plan.bias.exposure })
			this.#update(session, { frames: session.summary.frames + 1 })

			if (index < MEASURED_BIAS_FRAMES) {
				const measured = await this.#measure(session, context, taken.value)
				if (!measured.ok) return measured
				levels.push(measured.value.level)
				if (index === MEASURED_BIAS_FRAMES - 1) this.#update(session, { bias: medianOf(levels.toSorted((a, b) => a - b)), fullScale: measured.value.fullScale })
			}
		}

		return successfulOperationResult(undefined)
	}

	// Takes the flat pairs of every level: the first frame of a level at the exposure the search predicts, kept when its
	// level is accepted (or forced by the camera's exposure range), then the second at the same exposure. A level no
	// exposure reaches is skipped; a session without two levels fails.
	async #acquireFlats(session: Session, context: OperationContext, devices: SessionDevices): Promise<OperationResult<void>> {
		this.#update(session, { state: 'flats' })
		const { camera } = devices
		const bias = session.summary.bias ?? 0
		const fullScale = session.summary.fullScale ?? 65535
		const exposureRange: readonly [number, number] = [camera.exposure.min > 0 ? camera.exposure.min : session.plan.bias.exposure, camera.exposure.max > 0 ? camera.exposure.max : 3600]
		const used = new Set<number>()
		// Latest frame when it told nothing (too dim or clipped), which the search moves away from, and the signal of the
		// latest level taken, which a level must exceed to be another one.
		let last: FlatExposureSearch['last']
		let previous = 0

		for (let index = 0; index < session.plan.levels.length; index++) {
			const target = session.plan.levels[index]
			const search = (): FlatExposureSearch => ({ observations: session.observations, target, fullScale, bias, exposureRange, ...(last && { last }) })
			const aim = levelTarget(search())
			let accepted: { readonly path: string; readonly exposure: number; readonly level: number } | undefined
			// Usable frame of the level closest to its target, kept in case no frame lands in its range, such as a level the
			// sensor saturates under: that frame still shows the top of the curve.
			let closest: { readonly path: string; readonly exposure: number; readonly level: number; readonly distance: number } | undefined
			let attempts = 0
			this.#level(session, index, { state: 'searching' })

			while (accepted === undefined && attempts < LEVEL_ATTEMPTS) {
				const step = nextFlatExposure(search())
				if (step.status === 'unreachable' || (step.bound && used.has(step.exposure))) break
				attempts++
				const taken = await this.#expose(session, context, devices, 'FLAT', step.exposure)
				if (!taken.ok) return taken
				const measured = await this.#measure(session, context, taken.value)
				if (!measured.ok) return measured
				const { level } = measured.value
				const outcome = flatOutcome(level, bias, fullScale)
				this.#level(session, index, { attempts, exposure: step.exposure, level: level / fullScale })

				if (outcome !== 'usable') {
					last = { exposure: step.exposure, outcome }
					await rm(taken.value, { force: true })
					if (step.bound) break
					continue
				}

				last = undefined
				session.observations.push({ exposure: step.exposure, level: level - bias })

				if (step.bound !== undefined || acceptsLevel(level - bias, search())) {
					accepted = { path: taken.value, exposure: step.exposure, level }
					continue
				}

				const distance = Math.abs(level - bias - aim)

				if (!closest || distance < closest.distance) {
					if (closest) await rm(closest.path, { force: true })
					closest = { path: taken.value, exposure: step.exposure, level, distance }
				} else await rm(taken.value, { force: true })
			}

			if (!accepted && closest && closest.level - bias > previous * 1.05) accepted = closest
			else if (closest) await rm(closest.path, { force: true })

			if (!accepted) {
				this.#level(session, index, { state: 'skipped', attempts })
				continue
			}

			used.add(accepted.exposure)
			previous = accepted.level - bias
			session.flats[index].push({ path: accepted.path, exposure: accepted.exposure })
			this.#update(session, { frames: session.summary.frames + 1 })

			for (let frame = 1; frame < session.plan.framesPerLevel; frame++) {
				const taken = await this.#expose(session, context, devices, 'FLAT', accepted.exposure)
				if (!taken.ok) return taken
				session.flats[index].push({ path: taken.value, exposure: accepted.exposure })
				this.#update(session, { frames: session.summary.frames + 1 })
			}

			this.#level(session, index, { state: 'done', attempts, exposure: accepted.exposure, level: accepted.level / fullScale })
		}

		if (session.summary.levels.filter((level) => level.state === 'done').length < 2) return this.#fail(session, 'noLevels', failedOperationResult('unexpectedState', 'Fewer than two flat levels could be reached: change the brightness of the light'))
		return successfulOperationResult(undefined)
	}

	// Takes the darks matched to the exposure of every flat level that was reached, then the long darks of the dark
	// current when asked.
	async #acquireDarks(session: Session, context: OperationContext, devices: SessionDevices): Promise<OperationResult<void>> {
		this.#update(session, { state: 'darks' })
		const exposures = session.summary.levels.flatMap((level) => (level.state === 'done' && level.exposure !== undefined ? [level.exposure] : []))
		const plan: { readonly exposure: number; readonly frames: number }[] = exposures.map((exposure) => ({ exposure, frames: session.plan.darksPerLevel }))
		if (session.plan.darkCurrent) for (const exposure of session.plan.darkCurrent.exposures) plan.push({ exposure, frames: session.plan.darkCurrent.frames })

		for (const { exposure, frames } of plan) {
			const kept = session.darks.get(exposure) ?? []
			session.darks.set(exposure, kept)

			for (let frame = 0; frame < frames; frame++) {
				const taken = await this.#expose(session, context, devices, 'DARK', exposure)
				if (!taken.ok) return taken
				kept.push({ path: taken.value, exposure })
				this.#update(session, { frames: session.summary.frames + 1 })
			}
		}

		return successfulOperationResult(undefined)
	}

	// Characterizes the frames on the worker and stores the result for the operating point.
	async #analyze(session: Session, context: OperationContext): Promise<OperationResult<void>> {
		this.#update(session, { state: 'analyzing', exposure: undefined })
		const paths = (frames: readonly KeptFrame[]) => frames.map((frame) => frame.path)
		const flats: SensorAnalysisFlatSet[] = []

		for (const frames of session.flats) {
			if (frames.length < 2) continue
			const { exposure } = frames[0]
			flats.push({ exposure, paths: paths(frames), darks: paths(session.darks.get(exposure)?.slice(0, session.plan.darksPerLevel) ?? []) })
		}

		const darks: SensorAnalysisSet[] = (session.plan.darkCurrent?.exposures ?? []).flatMap((exposure) => {
			const frames = session.darks.get(exposure)?.slice(-(session.plan.darkCurrent?.frames ?? 0)) ?? []
			return frames.length >= 2 ? [{ exposure, paths: paths(frames) }] : []
		})

		const { gain, offset, readoutMode, binX, binY } = session.key
		let result: SensorCharacterization

		try {
			result = await this.analyzer.characterize(
				{ operatingPoint: { ...(gain !== undefined && { gain }), ...(offset !== undefined && { offset }), ...(readoutMode !== undefined && { readoutMode }), binning: [binX, binY], camera: session.summary.cameraName }, bias: { exposure: session.plan.bias.exposure, paths: paths(session.bias) }, flats, darks },
				context.signal,
			)
		} catch (error) {
			if (context.signal.aborted) return failedOperationResult(abortReason(context.signal))
			return this.#fail(session, 'analysisFailed', failedOperationResult('commandFailed', `The frames could not be analyzed: ${Error.isError(error) ? error.message : String(error)}`))
		}

		if (!result.planes.some((plane) => plane.gain !== undefined)) {
			const cause = result.diagnostics.find((diagnostic) => diagnostic.severity === 'error')
			return this.#fail(session, 'analysisFailed', failedOperationResult('unexpectedState', `The frames gave no conversion gain${cause ? `: ${cause.message}` : ''}`))
		}

		try {
			const record = this.store.save(session.key, result, result.operatingPoint.temperature)
			this.#update(session, { characterizationId: record.characterizationId, ...(lowConfidence(result) && { lowConfidence: true }) })
			this.listener({ type: 'sensorCharacterization:stored', cameraId: session.key.cameraId })
			return successfulOperationResult(undefined)
		} catch (error) {
			return this.#fail(session, 'storeFailed', failedOperationResult('commandFailed', `The result could not be stored: ${Error.isError(error) ? error.message : String(error)}`))
		}
	}

	// Patches the run of a flat level.
	#level(session: Session, index: number, patch: Partial<SensorFlatLevelRun>) {
		this.#update(session, { levels: session.summary.levels.map((level, i) => (i === index ? { ...level, ...patch } : level)) })
	}

	// Measures the level of a staged frame on the worker.
	async #measure(session: Session, context: OperationContext, path: string) {
		try {
			return successfulOperationResult(await this.analyzer.level(path, context.signal))
		} catch (error) {
			if (context.signal.aborted) return failedOperationResult(abortReason(context.signal))
			return this.#fail(session, 'analysisFailed', failedOperationResult('commandFailed', `A frame could not be measured: ${Error.isError(error) ? error.message : String(error)}`))
		}
	}

	// Takes one frame of a type at an exposure into the staging directory, shows it in the camera tab, and returns its path.
	async #expose(session: Session, context: OperationContext, { camera }: SessionDevices, frameType: 'BIAS' | 'FLAT' | 'DARK', exposure: number): Promise<OperationResult<string>> {
		const sequence = ++session.sequence
		const name = `${String(sequence).padStart(3, '0')}_${frameType.toLowerCase()}.fit`
		const path = join(session.staging, name)
		const request: CameraCaptureStart = {
			...structuredClone(DEFAULT_CAMERA_CAPTURE_START),
			...session.summary.capture,
			exposureTime: exposure,
			exposureTimeUnit: 'second',
			frameType,
			exposureMode: 'single',
			count: 1,
			delay: 0,
			autoSave: true,
			autoSubFolderMode: 'off',
			transferFormat: 'FITS',
			compressed: false,
			outputPath: session.staging,
			outputName: name,
			...snoopedDevices(this, session.snoop),
		}

		const captured = await this.capturer.start(context, camera, request, { clock: SYSTEM_CAMERA_CAPTURE_CLOCK, listener: exposureProgressListener((progress) => this.#update(session, { exposure: progress })) }).result
		this.#update(session, { exposure: undefined, ...(camera.hasThermometer && { temperature: camera.temperature }) })
		if (!captured.ok) return captured
		await this.#preview(session, path, name, frameType, sequence, captured.value.frames[0]?.exposureStartedAt ?? Date.now())
		return successfulOperationResult(path)
	}

	// Shows a staged frame in the camera tab, as its latest frame; a frame that cannot be decoded is said, never fatal.
	async #preview(session: Session, path: string, name: string, frameType: 'BIAS' | 'FLAT' | 'DARK', generation: number, time: number) {
		const { sessionId, camera: device, cameraName } = session.summary
		const frameId = captureFrameId(sessionId, generation)

		try {
			const info = await this.images.openCapture(await Bun.file(path).bytes(), name, { ...device, frameId, time })
			const bitpix = numericKeyword<number, undefined>(info.header, 'BITPIX', undefined)
			const { width, height, channels, cfa, acquisition } = info
			this.frames.previewed(info, { imageId: info.id, sessionId, ...device, generation, time, frameType, width, height, channels, cfa, bitpix, acquisition }, cameraName, 'sensorCharacterization')
			if (session.summary.previewError !== undefined) this.#update(session, { previewError: undefined })
		} catch (error) {
			this.#update(session, { previewError: `Unable to decode the frame: ${Error.isError(error) ? error.message : String(error)}` })
		}
	}

	// Ends a session: switches off the light it switched on and then puts the cover it moved back as it was, keeps or
	// deletes its frames, and publishes its outcome.
	async #ended(session: Session, { panel, cover }: SessionDevices, result: OperationResult<void>) {
		const warnings: string[] = []
		this.#update(session, { state: 'restoring', exposure: undefined, pending: undefined })
		let panelOff = !panel || !session.panelLit

		if (panel && session.panelLit) {
			const disabled = panel.connected && this.operations.available(panel) ? await settledResult(this.panels.disable(this.operations.coordinator, panel)) : undefined
			panelOff = disabled?.ok === true
			if (!panelOff) warnings.push(`The light of ${panel.name} may be on: ${disabled && !disabled.ok ? (disabled.error ?? disabled.reason) : 'the panel was not available'}`)
		}

		if (session.coverMoved && cover && session.coverOpen !== undefined && session.coverOpen === cover.parked) {
			const open = session.coverOpen

			if (open && !panelOff) warnings.push(`The cover ${cover.name} stayed closed because the panel light could not be confirmed off`)
			else {
				const available = cover.connected && this.operations.available(cover)
				const moved = available ? await settledResult(open ? this.covers.unpark(this.operations.coordinator, cover) : this.covers.park(this.operations.coordinator, cover)) : undefined
				if (!moved?.ok) warnings.push(`The cover ${cover.name} was left ${open ? 'closed' : 'open'}: ${moved && !moved.ok ? (moved.error ?? moved.reason) : 'the cover was not available'}`)
			}
		}

		let keptIn: string | undefined

		try {
			if (result.ok && session.summary.keepFrames) {
				keptIn = join(session.directory, KEPT_DIRECTORY, keptFolderName(session.summary.cameraName, session.summary.startedAt))
				await mkdir(join(session.directory, KEPT_DIRECTORY), { recursive: true })
				await rename(session.staging, keptIn)
			} else await rm(session.staging, { recursive: true, force: true })
		} catch (error) {
			keptIn = undefined
			warnings.push(`The frames could not be ${session.summary.keepFrames ? 'kept' : 'deleted'}: ${Error.isError(error) ? error.message : String(error)}`)
		}

		const levels = session.summary.levels.map((level) => (level.state === 'searching' ? { ...level, state: 'pending' as const } : level))
		if (warnings.length > 0) this.#update(session, { cleanupWarnings: warnings })

		if (result.ok) this.#update(session, { state: 'completed', levels, ...(keptIn && { keptIn }), endedAt: Date.now() })
		else if (result.reason === 'aborted') this.#update(session, { state: 'cancelled', levels, endedAt: Date.now() })
		else this.#update(session, { state: 'failed', levels, reason: result.reason, ...(result.error !== undefined && { error: result.error }), endedAt: Date.now() })

		session.ended.resolve()
	}
}

// Routes of the Sensor Characterization sessions and their results.
export function createSensorCharacterizationRoutes(service: SensorCharacterizationSessions) {
	return {
		'/api/sensor-characterization': {
			// The latest session of every camera, started by any tab (SensorCharacterizationSnapshot).
			GET: () => Response.json(service.snapshot()),
		},
		'/api/sensor-characterization/results': {
			// The characterizations of the camera equipment of ?camera, newest first.
			GET: (req) => Response.json(service.results(new URL(req.url).searchParams.get('camera') ?? '')),
		},
		'/api/sensor-characterization/results/:characterizationId': {
			// Forgets a characterization; 404.
			DELETE: (req) => service.remove(req.params.characterizationId),
		},
		'/api/sensor-characterization/:sessionId/continue': {
			// Confirms the manual step a session waits for (SensorCharacterizationContinueRequest).
			POST: async (req) => service.continue(req.params.sessionId, (await req.json()) as SensorCharacterizationContinueRequest),
		},
		'/api/sensor-characterization/:sessionId/stop': {
			// Stops a session; nothing is stored and its frames are deleted.
			POST: (req) => service.stop(req.params.sessionId),
		},
		'/api/connections/:id/cameras/:deviceId/sensor-characterization': {
			// Starts a session (SensorCharacterizationRequest); progress arrives as sensorCharacterization:updated events.
			POST: async (req) => service.start(req.params.id, req.params.deviceId, (await req.json()) as SensorCharacterizationRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
