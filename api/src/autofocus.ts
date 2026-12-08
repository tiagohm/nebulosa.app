import { mkdtemp, rm, unlink } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import type { FocuserMover } from 'nebulosa/src/devices/commanders/focuser'
import type { Camera, Focuser, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationContext, type OperationFailureReason, type OperationHandle, type OperationResult, type OperationScope, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { abortableDelay } from 'nebulosa/src/devices/orchestration/operation.wait'
import { type ResourceRequest, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { numericKeyword } from 'nebulosa/src/io/formats/fits/util'
import type { CameraCapturer } from 'nebulosa/src/observation/capture/capture'
import { type CameraCaptureTime, SYSTEM_CAMERA_CAPTURE_CLOCK } from 'nebulosa/src/observation/capture/types'
import type { AutoFocusFittingMode } from 'nebulosa/src/observation/focus/autofocus'
import { type AutoFocusCaptureOptions, type AutoFocusRunEvent, type AutoFocusRunResult, autoFocusCaptureRequest, runAutoFocus } from 'nebulosa/src/observation/focus/autofocus.runner'
import { type FocusCurve, focusCurve } from './autofocus.curve'
import { fitTemperatureCoefficient, type TemperatureCoefficientFit } from './autofocushistory.fit'
import { type AutoFocusHistoryStore, type AutoFocusRunHeader, MAX_AUTOFOCUS_RUNS } from './autofocushistory.store'
import { CameraSessionRegistry } from './camerasessions'
import { type CaptureFrameRegistry, captureFrameId } from './captureframes'
import { type CaptureFrame, type CaptureSettings, type CaptureSnoop, exposureProgressListener, snoopedDevices } from './captures'
import { type ClientResolver, type CommandRefusal, type CommandRequest, findDevice, refusal, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry, TemperatureSourceType } from './devices'
import type { EquipmentResolver } from './equipment'
import { type FilterChanger, filterChangeResources, focusOffsetDelta, slotName } from './focusoffsets'
import { errorResponse } from './http'
import type { ImageStore } from './images'
import { mountAltitude } from './mountlimits'
import { type OperationDevice, type OperationRegistry, type ToolInvocation, settledResult } from './operations'
import { StarDetectionError, type StarDetectionRequest, type StarDetectionService } from './stars'
import { sourceTemperature, type TemperatureSource } from './temperature'

// Auto Focus service: runs the toolkit's runAutoFocus for one camera and one focuser inside a single operation of
// the process-wide registry, which holds both devices for the whole session, so neither a capture nor a manual
// focuser move can come between a move and the frame measured there. The runner owns the sampling, the curve
// fitting and the best position; this service adapts the shared services to it: the backlash compensated mover of
// the focuser commands (with an optional settle wait after each move), the camera capturer of the capture service
// (its auxiliary FITS frames written to a temporary directory and deleted after each measurement, never saved as
// captures), and the shared star detection, whose median HFD of the accepted stars is the measurement, with the
// detector settings of the request for the whole session.
//
// Each frame is decoded into the image store as a capture document and recorded in the capture frame registry as
// the latest frame of its camera (origin autofocus, identified by the session id and the frame number), the same
// latest frame Camera Capture updates, before it is measured; the registry owns its closing, so only the latest
// frame of each camera and the frames leased by clients stay open, and none is ever among the saved frames. Once the
// runner placed the focuser at the best focus, one more frame there verifies the HFD reached. A session belongs to the server: it survives tab reloads and workspace changes, is
// stopped only by its stop route, an Equipment Control stop of its focuser, or a disconnection, and its record (the
// measurements and the fitted curve, never pixels) is kept in memory until the next session of the same camera.
// A stop moves the focuser back to the start position once the session released it when the request asks for it, and
// otherwise leaves it where it stands; a failure lets the runner restore the start position, and records whether the
// focuser stands there and, for a rejected curve or a sweep beyond the focuser's travel, its cause. The progress of the frame
// being exposed is published as the driver reports it. Positions are focuser
// steps, HFD is in pixels, request durations are seconds. Every frame snoops the focuser of the session and the
// mount, filter wheel and rotator the request names into its header.
//
// The filter wheel the request snoops is held with the camera and the focuser, so no filter change comes between two
// frames of the curve. A session may focus through another filter of that wheel (a focus filter, typically a luminance
// one, with more stars at a shorter exposure): it changes to it with the difference of the focus offsets of the request
// before the sweep, and back to the filter that was in place once the session ended, taking off the focuser the steps that
// change applied, all of the difference or the part a stop let it apply, which a stop does only when it restores; a slot
// without an offset refuses the session before anything moves.
//
// A service composing tools inside the process admits a session (admit) under the ToolInvocation of the reservation it
// holds: every operation of the session, the move back after a stop included, then runs inside that reservation, and the
// caller awaits the final summary of the exact session it admitted.
//
// A session reads the thermometer its request names at every sample, and records the mean temperature with the altitude
// of the snooped mount. With a recorder, every session that completed or failed is saved in the Auto Focus history by the
// equipment of its focuser, and a session asked to start at the last focus first moves the focuser to the best focus of
// the newest run through the same filter, corrected to the present temperature by the coefficient of the request; the
// sweep, and the start position a failure or a stop restores, are then that position.

// Settings of the frames of a session; the exposure in seconds. The frame type is always LIGHT.
export type AutoFocusCaptureSettings = Pick<CaptureSettings, 'exposureTime' | 'gain' | 'offset' | 'binX' | 'binY' | 'subframe' | 'x' | 'y' | 'width' | 'height' | 'frameFormat'>

// Body of POST /api/connections/:id/cameras/:deviceId/autofocus.
export interface AutoFocusRequest extends CommandRequest {
	// Focuser to move, by its exact connection and device ids.
	readonly focuser: OperationDevice
	// Camera settings of every frame.
	readonly capture: AutoFocusCaptureSettings
	// Mount, filter wheel and rotator snooped into the frame headers besides the focuser, which always is; absent
	// snoops only the focuser.
	readonly snoop?: Omit<CaptureSnoop, 'focuser'>
	// Star detector, its settings, and the acceptance criteria of the stars entering the aggregate HFD.
	readonly detection: StarDetectionRequest
	// Curve fitting that places the best focus.
	readonly fittingMode: AutoFocusFittingMode
	// Positions sampled on each side of the start, >= 1.
	readonly initialOffsetSteps: number
	// Distance between sampled positions, in steps, >= 1.
	readonly stepSize: number
	// Whether the sweep starts inwards instead of outwards.
	readonly reversed: boolean
	// Largest RMSD of a fitted curve over its HFD at the best focus; 0 accepts any fit.
	readonly rmsdThreshold: number
	// Wait after each completed focuser move before the next exposure, in seconds; 0 waits nothing.
	readonly settleDelay: number
	// Longest star detection of one frame, in seconds; > 0.
	readonly measureTimeout: number
	// Whether a stop of the session moves the focuser back to its start position once the session released it.
	readonly restoreOnStop: boolean
	// Filter of the snooped wheel the session focuses through, with the focus offsets that keep focus between it and the
	// filter in place; absent focuses through the filter in place.
	readonly focusFilter?: AutoFocusFilterRequest
	// Thermometer read at every sample, whose mean is the temperature of the session; absent reads none.
	readonly temperatureSource?: TemperatureSource
	// Whether the session first moves the focuser to the best focus of the newest run of the history through the same
	// filter, before the sweep.
	readonly startAtLastFocus?: boolean
	// Change of the best focus with the temperature, steps per °C, which corrects the last focus to the present
	// temperature; absent or 0 corrects nothing.
	readonly coefficient?: number
	// Exposures of the frames through filters of the snooped wheel: the session takes the one of the filter it focuses
	// through as it starts (its focus filter, else the filter in place) instead of capture's exposure time, while the wheel
	// still names that slot so; absent, or without a match, every frame takes capture's.
	readonly exposures?: readonly AutoFocusFilterExposure[]
}

// Exposure of the Auto Focus frames through one slot of a filter wheel.
export interface AutoFocusFilterExposure {
	// Slot, 0-based.
	readonly slot: number
	// Name of the slot when the exposure was chosen, compared ignoring case and surrounding blanks with the name the wheel
	// reports now, or "Slot n".
	readonly name: string
	// Exposure, in seconds; > 0.
	readonly exposure: number
}

// Returns the exposure of the frames of a session, in seconds: the one of exposures for the slot it focuses through (its
// focus filter, else the wheel's position) while wheel names that slot as it was named, else capture's exposure time.
export function autoFocusExposureTime({ capture, exposures, focusFilter }: Pick<AutoFocusRequest, 'capture' | 'exposures' | 'focusFilter'>, wheel: Pick<Wheel, 'names' | 'position'> | undefined): number {
	if (!wheel || !exposures) return capture.exposureTime
	const slot = focusFilter?.slot ?? wheel.position
	const name = slotName(wheel, slot).toLowerCase()
	return exposures.find((entry) => entry.slot === slot && entry.name.trim().toLowerCase() === name)?.exposure ?? capture.exposureTime
}

// Where a session asked to start at the last focus started:
// - moved: at the best focus of run, corrected by correction steps for the temperature, which is position.
// - none: no run of the history matches its focuser and filter; it started where the focuser stood.
// - outOfRange: the corrected position lies outside the travel of the focuser; it started where the focuser stood.
export type AutoFocusLastFocus = { readonly status: 'moved'; readonly runId: string; readonly position: number; readonly correction: number } | { readonly status: 'none' } | { readonly status: 'outOfRange'; readonly runId: string; readonly position: number }

// Filter an Auto Focus session focuses through.
export interface AutoFocusFilterRequest {
	// Slot of the snooped wheel to focus through, 0-based.
	readonly slot: number
	// Offset of each slot in steps of the session's focuser, by 0-based slot; null when unknown.
	readonly offsets: readonly (number | null)[]
}

// Filter of the wheel a session holds.
export interface AutoFocusFilter {
	// Slot, 0-based.
	readonly slot: number
	// Name the wheel reports for it, or "Slot n".
	readonly name: string
}

// Filter a session that focused through a focus filter returns to.
export interface AutoFocusReturnFilter extends AutoFocusFilter {
	// Whether the wheel stands back at it with its focus offset applied; absent until the return was tried.
	readonly returned?: boolean
}

// What a session is doing:
// - preparing: the session is acquiring the devices and reading the start position.
// - changingFilter: the wheel changes to the focus filter, or back to the filter that was in place, with its focus offset.
// - moving: the focuser moves to the next sampled position.
// - settling: the focuser reached it and the settle delay runs.
// - exposing: the camera takes a frame.
// - measuring: the stars of the frame are being detected.
// - applying: the focuser moves to the best focus the curve placed.
// - verifying: a frame at the best focus is being taken and measured.
// - restoring: a failure, or a stop of a session that restores on stop, moves the focuser back to the start position.
// - stopping: a stop was requested and the session is ending.
// - completed: the focuser stands at the best focus.
// - failed: the session ended because of an error, given in reason and error.
// - cancelled: the session was stopped; the focuser stands at the start position when restored, else wherever the
//   stop found it.
export type AutoFocusState = 'preparing' | 'changingFilter' | 'moving' | 'settling' | 'exposing' | 'measuring' | 'applying' | 'verifying' | 'restoring' | 'stopping' | 'completed' | 'failed' | 'cancelled'

// Outcome of the verification frame at the best focus:
// - pending: not taken yet.
// - measured: its HFD is verifiedHfd.
// - noStars: too few accepted stars to aggregate an HFD.
// - failed: the frame could not be taken or measured; the reason is verificationError.
// - skipped: the session ended before reaching the best focus.
export type AutoFocusVerification = 'pending' | 'measured' | 'noStars' | 'failed' | 'skipped'

// Cause of a failed session the service tells apart, so the operator is told what to change:
// - curveRejected: the runner judged the sampled curve unusable (too poor a fit, a minimum at the edge of the travel,
//   or too many positions without one).
// - outOfRange: the next position of the sweep lies outside the travel the focuser reports.
// Any other failure has none; its reason and error describe it.
export type AutoFocusFailure = 'curveRejected' | 'outOfRange'

// One sampled frame of a session.
export interface FocusMeasurement {
	// Frame number within the session, from 1.
	readonly capture: number
	// Position the runner asked for, in steps.
	readonly requestedPosition: number
	// Logical position the focuser reported once the move ended, in steps.
	readonly observedPosition: number
	// Id of the capture document of the frame in the image store; it stays open only while it is the latest frame of
	// its camera in the capture frame registry, or a client leases it.
	readonly imageId?: string
	// Aggregate HFD of the accepted stars, in pixels; absent when the frame is an invalid point of the curve.
	readonly hfd?: number
	// Stars the detector found.
	readonly detectedCount: number
	// Stars that met the acceptance criteria.
	readonly acceptedCount: number
	// Duration of the star detection, in milliseconds; 0 when it did not run.
	readonly elapsed: number
	// Problems of the measurement meant for people, such as a failed detection.
	readonly warnings: readonly string[]
	// Instant the exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
}

// Session record published to clients, without its measurements and curve.
export interface AutoFocusSessionSummary {
	// Id of the session.
	readonly sessionId: string
	// Id of the operation holding the camera and the focuser.
	readonly operationId: string
	// Camera taking the frames.
	readonly camera: OperationDevice
	// Name of the camera.
	readonly cameraName: string
	// Focuser being moved.
	readonly focuser: OperationDevice
	// Name of the focuser.
	readonly focuserName: string
	// Filter wheel the session holds, the one the request snoops; absent without one.
	readonly wheel?: OperationDevice
	// Filter the curve is measured through; absent without a wheel, or before a focus filter change ended.
	readonly filter?: AutoFocusFilter
	// Filter in place before a change to the focus filter, which the session returns to; absent when it focuses through
	// the filter in place.
	readonly returnFilter?: AutoFocusReturnFilter
	// Request the session runs with.
	readonly request: Omit<AutoFocusRequest, 'token'>
	// What the session is doing.
	readonly state: AutoFocusState
	// Logical focuser position when the session started, in steps; absent while preparing.
	readonly initialPosition?: number
	// Target of the move in progress, in steps.
	readonly target?: number
	// Number of sampled frames so far.
	readonly measurementCount: number
	// Latest sampled frame.
	readonly lastMeasurement?: FocusMeasurement
	// Best focus the curve placed, in steps (rounded); present once the curve was accepted.
	readonly estimatedPosition?: number
	// HFD of the fitted curve at the best focus, in pixels.
	readonly estimatedHfd?: number
	// Logical focuser position after the move to the best focus completed, in steps.
	readonly finalPosition?: number
	// Outcome of the verification frame.
	readonly verification: AutoFocusVerification
	// Aggregate HFD measured at the best focus, in pixels; present when verification is measured.
	readonly verifiedHfd?: number
	// Id of the capture document of the verification frame; open while it is the latest frame of its camera.
	readonly verificationImageId?: string
	// Why the verification failed.
	readonly verificationError?: string
	// Progress of the frame being exposed, as the driver reports it (times in microseconds, progress in percent);
	// absent outside an exposure and before the driver reported any.
	readonly exposure?: CameraCaptureTime
	// Whether the focuser stood at the start position once a stop that restores, or a failure, ended the session; absent
	// when it ended otherwise or before the start position was known.
	readonly restored?: boolean
	// Why the session failed.
	readonly reason?: OperationFailureReason
	// Cause of the failure, when the service tells it apart.
	readonly failure?: AutoFocusFailure
	// Detail of the failure meant for people.
	readonly error?: string
	// Where the session started when its request asked to start at the last focus; absent otherwise or until it looked.
	readonly lastFocus?: AutoFocusLastFocus
	// Mean temperature the thermometer of the request read at the samples so far, °C; absent while none was read.
	readonly temperature?: number
	// Type of the device whose thermometer read it.
	readonly temperatureSource?: TemperatureSourceType
	// Altitude the snooped mount pointed at when the session ended, radians; absent without a mount that reports a site.
	readonly altitude?: number
	// Instant the session started, Unix milliseconds (UTC).
	readonly startedAt: number
	// Instant the session ended, Unix milliseconds (UTC).
	readonly endedAt?: number
	// Number of the latest change of the session, from 0, increasing with every published summary.
	readonly revision: number
}

// Complete session record: the summary with every measurement and the fitted curve.
export interface AutoFocusSession extends AutoFocusSessionSummary {
	// Every sampled frame, in capture order.
	readonly measurements: readonly FocusMeasurement[]
	// Curve the runner fitted so far; absent before two positions were sampled.
	readonly curve?: FocusCurve
}

// Snapshot of GET /api/autofocus: the latest session of every camera.
export interface AutoFocusSnapshot {
	readonly sessions: readonly AutoFocusSessionSummary[]
}

// Response of an accepted session.
export interface AutoFocusStartResponse {
	// Id of the session, repeated by its autofocus:updated events.
	readonly sessionId: string
	// Id of the operation holding the camera and the focuser.
	readonly operationId: string
}

// Session admitted inside the process: its identity and its end.
export interface AutoFocusAdmitted {
	readonly ok: true
	// Id of the session, repeated by its autofocus:updated events.
	readonly sessionId: string
	// Id of the operation holding the camera and the focuser.
	readonly operationId: string
	// Whether the token had already started the session, which this request did not start again.
	readonly repeated: boolean
	// Final summary once the session ended and released its devices, after the move back of a stop: completed, failed
	// with its reason, or cancelled. Never rejects.
	readonly ended: Promise<AutoFocusSessionSummary>
}

// Outcome of asking for a session inside the process: the session admitted, or why it was refused.
export type AutoFocusAdmission = AutoFocusAdmitted | CommandRefusal

// Notification published whenever a session changes, and whenever a run of the history is saved or its exclusion changed.
export type AutoFocusEvent = { readonly type: 'autofocus:updated'; readonly session: AutoFocusSessionSummary } | { readonly type: 'autofocus:history'; readonly run: AutoFocusRunHeader }

// What a service saves its runs with: the history and the resolver of the equipment of the devices.
export interface AutoFocusRecorder {
	// History the runs are saved in.
	readonly store: AutoFocusHistoryStore
	// Equipment the devices of the runs resolve to; a focuser without one saves nothing.
	readonly equipment: EquipmentResolver
}

// Body of PATCH /api/autofocus/history/:runId.
export interface AutoFocusRunUpdate {
	// Whether the run is excluded from the start at the last focus and from the fit.
	readonly excluded: boolean
}

// Response of GET /api/autofocus/history.
export interface AutoFocusHistory {
	// Runs of the focuser, newest first.
	readonly runs: readonly AutoFocusRunHeader[]
}

// Most runs GET /api/autofocus/history lists when the query names no limit, and the most it ever lists.
const HISTORY_LIMIT = 200
const MAX_HISTORY_LIMIT = 1000

// Receiver of Auto Focus events.
export type AutoFocusListener = (event: AutoFocusEvent) => void

// Watchdog after an aborted star detection before it is reported unresponsive, in seconds.
const MEASURE_ABORT_GRACE = 10

// A session while its service knows it.
interface Session {
	summary: AutoFocusSessionSummary
	measurements: FocusMeasurement[]
	curve?: FocusCurve
	// Operation holding the devices; absent only before it started.
	handle?: OperationHandle<AutoFocusRunResult>
	// Focuser of the session, moved back to the start position after a stop.
	readonly focuser: Focuser
	// Filter wheel the session holds, changed to the focus filter and back when the request has one.
	readonly wheel?: Wheel
	// Logical focuser position before the change to the focus filter, in steps; absent without that change.
	focusOrigin?: number
	// Steps the change to the focus filter moved the focuser by, all of its offset or the part a stop let it apply.
	focusShift?: number
	// Reservation the session runs inside, when a caller composing tools admitted it.
	readonly invocation?: ToolInvocation
	// Resolved with the final summary once the session ended.
	readonly ended: PromiseWithResolvers<AutoFocusSessionSummary>
	// Stops the stop route received; only the first, never a disconnection or an Equipment Control stop, moves the
	// focuser back, and a later one prevents or cancels that move.
	stops: number
	// Move back to the start position, or change back to the filter in place, after a stop, cancelled by another stop.
	restore?: OperationHandle<unknown>
	// Frame being taken or measured, before the runner reports its sample.
	frame?: { readonly capture: number; readonly requestedPosition: number; readonly observedPosition: number; readonly time: number; imageId?: string; detail?: Pick<FocusMeasurement, 'detectedCount' | 'acceptedCount' | 'elapsed' | 'warnings'> }
	// Position the runner moves to next, in steps, from the plan of its last step; absent when it plans no move. It is
	// kept after the move, which only happens within the travel, so a later failure never reads as out of range.
	next?: number
	// Whether the runner rejected the curve of the samples.
	rejected?: boolean
	// Temperatures the thermometer of the request read at the samples, °C.
	readonly temperatures: number[]
}

// Result of measuring one frame.
interface FrameMeasurement {
	// Whether the star detection completed; false when the frame could not be decoded or detected.
	readonly measured: boolean
	// Aggregate HFD, in pixels; absent when too few stars were accepted or the detection did not complete.
	readonly hfd?: number
	readonly imageId?: string
	readonly detail: Pick<FocusMeasurement, 'detectedCount' | 'acceptedCount' | 'elapsed' | 'warnings'>
}

// Auto Focus sessions of the cameras of every open connection.
export class AutoFocusSessions {
	// Latest session of each camera, and the session each start token started.
	readonly #sessions: CameraSessionRegistry<AutoFocusSessionSummary, Session>

	// Creates the service. client resolves an open connection id to its client, operations holds and publishes
	// every session, capturer takes the frames (the one of the capture service), mover moves the focusers with
	// their backlash compensation, filters changes to and from a focus filter with its offset, images receives the frames, frames records them as the latest frame of their camera
	// and closes them, stars measures them, and listener receives every
	// session change synchronously. auxiliaryDir is the parent of the temporary directory of each session, and recorder
	// saves the runs in the history and finds the last focus; without one, nothing is saved and no session starts at the
	// last focus.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly capturer: CameraCapturer,
		readonly mover: FocuserMover,
		readonly filters: FilterChanger,
		readonly images: ImageStore,
		readonly frames: CaptureFrameRegistry,
		readonly stars: StarDetectionService,
		readonly listener: AutoFocusListener,
		readonly auxiliaryDir: string = tmpdir(),
		readonly recorder?: AutoFocusRecorder,
	) {
		this.#sessions = new CameraSessionRegistry(operations, (session) => listener({ type: 'autofocus:updated', session }))
	}

	// Returns the latest session of every camera.
	snapshot(): AutoFocusSnapshot {
		return { sessions: this.#sessions.summaries() }
	}

	// Responds with a complete session, or 404 when it is not the latest of its camera.
	session(sessionId: string): Response {
		const session = this.#sessions.find(sessionId)
		return session ? Response.json(this.#complete(session)) : errorResponse('Auto Focus session not found', 404, 'notFound')
	}

	// Starts a session. Responds 202 with AutoFocusStartResponse once accepted (a repeated token answers its first
	// session); its progress and outcome arrive as autofocus:updated and operation:updated events. Responds 404 for
	// an unknown camera, focuser, or focus filter wheel, 409 when one is disconnected or held by another operation, and
	// 422 when the focuser cannot move to absolute positions, or the focus filter has no slot, offset, or reachable target.
	start(connectionId: string, deviceId: string, request: AutoFocusRequest): Response {
		const admitted = this.admit(connectionId, deviceId, request)
		return admitted.ok ? Response.json({ sessionId: admitted.sessionId, operationId: admitted.operationId } satisfies AutoFocusStartResponse, { status: 202 }) : refusalResponse(admitted)
	}

	// Admits a session, under the reservation of invocation when given (which must then hold the camera, the focuser, and
	// the snooped wheel),
	// and returns its identity and end, or why it was refused, as start answers it. A repeated token answers the session
	// it started, while it is remembered.
	admit(connectionId: string, deviceId: string, request: AutoFocusRequest, invocation?: ToolInvocation): AutoFocusAdmission {
		const repeated = this.#sessions.repeated(request.token)
		if (repeated) return admitted(repeated, true)

		const resolvedCamera = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!resolvedCamera.ok) return resolvedCamera
		const resolvedFocuser = resolveConnected(this, request.focuser.connectionId, 'focuser', request.focuser.deviceId, 'Focuser')
		if (!resolvedFocuser.ok) return resolvedFocuser
		const camera = resolvedCamera.device
		const focuser = resolvedFocuser.device
		if (!focuser.canAbsoluteMove) return refusal(`${focuser.name} cannot move to absolute positions, which the Auto Focus needs`, 422, 'unsupported')
		const { focusFilter } = request
		// The snooped wheel is a device of the camera's connection.
		const wheelDevice = request.snoop?.wheel === undefined ? undefined : { connectionId, deviceId: request.snoop.wheel }
		let wheel: Wheel | undefined

		if (focusFilter) {
			if (!wheelDevice) return refusal('A focus filter needs the filter wheel of the session', 422, 'invalidParameter')
			const resolvedWheel = resolveConnected(this, wheelDevice.connectionId, 'wheel', wheelDevice.deviceId, 'Filter wheel')
			if (!resolvedWheel.ok) return resolvedWheel
			wheel = resolvedWheel.device
			const unfocusable = this.#focusFilterRefusal(wheel, focuser, focusFilter)
			if (unfocusable) return refusal(unfocusable, 422, 'unsupported')
		} else if (wheelDevice) {
			const snooped = findDevice(this, wheelDevice.connectionId, 'wheel', wheelDevice.deviceId)
			if (snooped?.connected) wheel = snooped
		}

		if (!this.operations.admits(camera, invocation) || !this.operations.admits(focuser, invocation) || (wheel && !this.operations.admits(wheel, invocation))) return refusal('The device is busy', 409, 'busy')

		// The exposure of the filter the session focuses through is resolved now, so the request it keeps is the one it runs.
		const { token, ...requested } = request
		const settings = { ...requested, capture: { ...requested.capture, exposureTime: autoFocusExposureTime(request, wheel) } }
		const cameraDevice = { connectionId, deviceId }
		const held: OperationDevice[] = [cameraDevice]
		const keys = new Set([resourceKey(camera)])

		for (const [device, ids] of [[focuser, request.focuser] as const, ...(wheel && wheelDevice ? [[wheel, wheelDevice] as const] : [])]) {
			if (keys.has(resourceKey(device))) continue
			keys.add(resourceKey(device))
			held.push(ids)
		}

		const session: Session = {
			summary: {
				sessionId: Bun.randomUUIDv7(),
				operationId: '',
				camera: cameraDevice,
				cameraName: camera.name,
				focuser: request.focuser,
				focuserName: focuser.name,
				...(wheel && { wheel: wheelDevice, filter: focusFilter ? undefined : { slot: wheel.position, name: slotName(wheel, wheel.position) } }),
				request: settings,
				...(request.temperatureSource && { temperatureSource: request.temperatureSource.type }),
				state: 'preparing',
				measurementCount: 0,
				verification: 'pending',
				startedAt: Date.now(),
				revision: 0,
			},
			measurements: [],
			focuser,
			wheel,
			invocation,
			ended: Promise.withResolvers(),
			stops: 0,
			temperatures: [],
		}

		const record = this.operations.run('focuser.autofocus', held, token, () => {
			const handle = this.#run(session, camera, focuser, request.detection)
			session.handle = handle
			return handle.result
		})

		this.#sessions.adopt(resourceKey(camera), session, record.operationId)

		void this.operations.follow(
			settledResult(session.handle!.result).then(async (result) => {
				await this.#ended(session, result)
				session.ended.resolve(session.summary)
			}),
		)
		return admitted(session, false)
	}

	// Stops a session: the move, exposure or detection in progress is cancelled and nothing more is commanded. When the
	// request restores on stop, the focuser is then moved back to the start position, and a stop during that move
	// cancels it where it stands. Resolves once the operation released the devices. Responds 204, and 404 when the
	// session is unknown or already ended.
	async stop(sessionId: string): Promise<Response> {
		return (await this.interrupt(sessionId)) ? new Response(null, { status: 204 }) : errorResponse('No Auto Focus session is running with this id', 404, 'notFound')
	}

	// Stops a running session as the stop route does, resolving once its operation released the devices. Resolves whether
	// it was running; an ended or unknown one is left as it is.
	async interrupt(sessionId: string): Promise<boolean> {
		const session = this.#sessions.find(sessionId)
		if (!session?.handle || session.summary.endedAt !== undefined) return false

		const first = ++session.stops === 1
		if (first && session.summary.state !== 'stopping') this.#sessions.update(session, { state: 'stopping', target: undefined })
		await session.handle.cancel('aborted')
		// Only a later stop cancels the move back the first one started once the operation ended.
		if (!first) await session.restore?.cancel('aborted')
		return true
	}

	// Returns why a session cannot focus through a focus filter of wheel with focuser now, or undefined when it can: the
	// slot must exist, it and the slot in place must have an offset, and the target of the change must be reachable.
	#focusFilterRefusal(wheel: Wheel, focuser: Focuser, { slot, offsets }: AutoFocusFilterRequest): string | undefined {
		if (!(Number.isInteger(slot) && slot >= 0 && slot < wheel.count)) return 'The filter wheel has no such focus filter slot'
		if (focusOffsetDelta(offsets, wheel.position, slot) === undefined) return `${focusOffsetDelta(offsets, slot, slot) === undefined ? slotName(wheel, slot) : slotName(wheel, wheel.position)} has no focus offset; a focus filter needs the offsets of both filters`
		const unreachable = this.filters.check(wheel, slot, { focuser, offsets })
		return unreachable && `The focus offset of ${slotName(wheel, slot)} cannot be applied: ${unreachable}`
	}

	// Starts the operation of a session holding its camera, focuser, and wheel, changes to the focus filter when the
	// request has one, and runs the autofocus and its verification inside it, then returns to the filter that was in place
	// unless the session was stopped. An operation cancelled by anything but the stop route, such as a caller draining its
	// reservation, puts back what it changed in its cleanup (see #putBack).
	#run(session: Session, camera: Camera, focuser: Focuser, detection: StarDetectionRequest): OperationHandle<AutoFocusRunResult> {
		const resources = new Map<string, ResourceRequest>()
		for (const device of [camera, focuser, session.wheel]) if (device && !resources.has(resourceKey(device))) resources.set(resourceKey(device), { key: resourceKey(device), device })

		return this.operations.scope(session.invocation).start<AutoFocusRunResult>('autofocusSession', Array.from(resources.values()), async (context) => {
			context.onCleanup((scope) => this.#putBack(session, context, focuser, scope))
			const changed = await this.#changeToFocusFilter(session, context, focuser)
			if (!changed.ok) return changed
			const result = await this.#focus(session, context, camera, focuser, detection)
			if (session.summary.returnFilter && !context.signal.aborted) {
				const returned = await this.#returnFilter(session, context, false)
				if (result.ok && !returned.ok) return returned
			}
			return result
		})
	}

	// Changes the wheel of a session to its focus filter with the focus offset, and records the filter the curve is
	// measured through; nothing to do without a focus filter or when it is already in place.
	async #changeToFocusFilter(session: Session, context: OperationContext, focuser: Focuser): Promise<OperationResult<void>> {
		const { wheel } = session
		const focusFilter = session.summary.request.focusFilter
		if (!wheel || !focusFilter) return successfulOperationResult(undefined)
		const from = wheel.position
		const { slot, offsets } = focusFilter

		if (from !== slot) {
			if (focusOffsetDelta(offsets, from, slot) === undefined) return failedOperationResult('unexpectedState', `${slotName(wheel, from)} has no focus offset; a focus filter needs the offsets of both filters`)
			this.#sessions.update(session, { state: 'changingFilter', returnFilter: { slot: from, name: slotName(wheel, from) } })
			const origin = this.mover.position(focuser)
			session.focusOrigin = origin
			const changed = await this.filters.change(context, wheel, slot, { focuser, offsets })
			session.focusShift = this.mover.position(focuser) - origin
			if (!changed.ok) return changed
		}

		this.#sessions.update(session, { filter: { slot, name: slotName(wheel, slot) } })
		return successfulOperationResult(undefined)
	}

	// Changes the wheel of a session back to the filter that was in place before its focus filter, and takes off the focuser
	// the steps the change to it applied, inside scope, which must hold the wheel and the focuser, and records whether it got
	// there. The focuser stands in the frame of the focus filter once the session reached its start position, at the focus it
	// found or where a failure or a restore left it, and otherwise where the change to the focus filter left it, which then
	// goes back to where it stood before. A return a stop interrupted is recorded only when last, so a session that restores
	// on stop tries it again once its operation released the devices.
	async #returnFilter(session: Session, scope: OperationScope, last: boolean): Promise<OperationResult<unknown>> {
		const { wheel, focuser, focusOrigin, focusShift } = session
		const { returnFilter, initialPosition } = session.summary
		if (!wheel || !returnFilter || focusOrigin === undefined) return successfulOperationResult(undefined)
		if (session.summary.state !== 'stopping') this.#sessions.update(session, { state: 'changingFilter', target: undefined, exposure: undefined })
		const position = initialPosition === undefined ? focusOrigin : this.mover.position(focuser) - (focusShift ?? 0)
		const returned = await this.filters.changeBack(scope, wheel, returnFilter.slot, { focuser, position })
		if (!returned.ok && returned.reason === 'aborted' && !last) return returned
		this.#sessions.update(session, { returnFilter: { ...returnFilter, returned: returned.ok } })
		return returned.ok ? returned : failedOperationResult(returned.reason, `the return to ${returnFilter.name} failed: ${returned.error ?? returned.reason}`)
	}

	// Puts back what a session changed when its operation is ending aborted by anything but the stop route (a caller draining
	// or revoking its reservation, an Equipment Control stop, a disconnection), through the restoring scope of that operation,
	// which still holds the focuser and the wheel, also while a caller's reservation is drained: the focuser goes back to the
	// start position when the request restores on stop, then the wheel to the filter in place before the focus filter. A
	// stopped session restores once its operation ended instead (see #ended), and a reservation given up for good, a
	// disconnection, or a failed move leaves the devices where they stand, recorded as not restored.
	async #putBack(session: Session, context: OperationContext, focuser: Focuser, scope: OperationScope) {
		// A failure aborts the operation with its own reason, and returned the filter inside it already.
		if (context.signal.reason !== 'aborted' || session.stops > 0) return
		const { initialPosition, request } = session.summary

		// The start position is in the frame of the focus filter, so the focuser goes back to it only before the return.
		if (request.restoreOnStop && initialPosition !== undefined && session.summary.returnFilter?.returned === undefined && this.mover.position(focuser) !== initialPosition) {
			this.#sessions.update(session, { state: 'restoring', target: initialPosition, exposure: undefined })
			const restore = scope.start<void>('autofocusRestore', [{ key: resourceKey(focuser), device: focuser }], (restoring) => this.mover.moveTo(restoring, focuser, initialPosition))
			const restored = (await settledResult(restore.result)).ok
			this.#sessions.update(session, { restored })
		}

		const { wheel } = session
		const { returnFilter } = session.summary
		if (!wheel || !returnFilter || returnFilter.returned !== undefined || session.focusOrigin === undefined) return

		if (wheel.connected && focuser.connected) {
			const restore = scope.start<unknown>('autofocusFilterReturn', filterChangeResources(wheel, focuser), (restoring) => this.#returnFilter(session, restoring, true))
			await settledResult(restore.result)
		}

		// A return refused before it ran, such as inside a reservation its holder gave up, recorded nothing.
		if (session.summary.returnFilter?.returned === undefined) this.#sessions.update(session, { returnFilter: { ...returnFilter, returned: false } })
	}

	// Runs the autofocus of a session and its verification inside the operation of the session.
	async #focus(session: Session, context: OperationContext, camera: Camera, focuser: Focuser, detection: StarDetectionRequest): Promise<OperationResult<AutoFocusRunResult>> {
		const directory = await mkdtemp(join(this.auxiliaryDir, 'nebulosa-autofocus-'))

		try {
			const { request } = session.summary
			const { mount, wheel, rotator } = snoopedDevices(this.devices, camera, request.snoop)
			const capture: AutoFocusCaptureOptions = { ...request.capture, exposureTimeUnit: 'second', frameType: 'LIGHT', compressed: false, mount, wheel, rotator }
			const started = await this.#startAtLastFocus(session, context, focuser)
			if (!started.ok) return started
			const mover = this.#settlingMover(session, request.settleDelay)
			const measure = (path: string, signal: AbortSignal) => this.#measure(session, path, detection, signal)
			// The runner first moves to the far end of the sweep from where the focuser stands.
			session.next = mover.position(focuser) + (request.reversed ? -1 : 1) * request.initialOffsetSteps * request.stepSize

			const result = await runAutoFocus(
				context,
				focuser,
				camera,
				{
					algorithm: { initialOffsetSteps: request.initialOffsetSteps, stepSize: request.stepSize, fittingMode: request.fittingMode, reversed: request.reversed, rmsdThreshold: request.rmsdThreshold },
					capture,
					measureTimeout: request.measureTimeout,
					abortGrace: MEASURE_ABORT_GRACE,
				},
				{
					focuserMover: mover,
					cameraCapturer: this.capturer,
					captureListener: this.#exposureProgress(session),
					measurer: async ({ path }, signal) => (await measure(path, signal)).hfd,
					auxiliaryPath: (n) => join(directory, `autofocus-${n}.fit`),
					clock: { ...SYSTEM_CAMERA_CAPTURE_CLOCK, delay: abortableDelay },
					listener: (event) => this.#progress(session, focuser, event),
				},
			)

			if (!result.ok) return result

			this.#sessions.update(session, { finalPosition: this.mover.position(focuser), estimatedPosition: result.value.position, estimatedHfd: Number.isFinite(result.value.hfd) ? result.value.hfd : undefined })
			await this.#verify(session, context, camera, focuser, capture, join(directory, 'autofocus-verification.fit'), measure)
			return successfulOperationResult(result.value)
		} finally {
			await rm(directory, { recursive: true, force: true })
		}
	}

	// The backlash compensated mover of the focuser commands, followed by the settle delay (seconds) after each
	// completed move, inside the scope of the move.
	#settlingMover(session: Session, settleDelay: number): FocuserMover {
		const { mover } = this

		return {
			position: (focuser) => mover.position(focuser),
			moveTo: async (scope, focuser, position, options) => {
				const moved = await mover.moveTo(scope, focuser, position, options)
				if (!moved.ok || !(settleDelay > 0)) return moved
				// A session being stopped keeps showing it until it ended, as its progress does.
				if (session.summary.state !== 'stopping') this.#sessions.update(session, { state: 'settling' })
				return await scope.start<void>('autofocusSettle', [], (context) => abortableDelay(settleDelay * 1000, context.signal)).result
			},
		}
	}

	// Follows the progress the runner reports.
	#progress(session: Session, focuser: Focuser, event: AutoFocusRunEvent) {
		if (session.summary.state === 'stopping') return

		switch (event.type) {
			case 'move': {
				// The runner reads the start position just before its first move.
				const initialPosition = session.summary.initialPosition ?? this.mover.position(focuser)
				this.#sessions.update(session, { state: event.purpose === 'sample' ? 'moving' : event.purpose === 'best' ? 'applying' : 'restoring', target: event.target, initialPosition })
				break
			}
			case 'expose':
				session.frame = { capture: event.capture, requestedPosition: event.position, observedPosition: this.mover.position(focuser), time: Date.now() }
				this.#sessions.update(session, { state: 'exposing', target: undefined })
				break
			case 'measure':
				this.#sessions.update(session, { state: 'measuring', exposure: undefined })
				break
			case 'sample': {
				const frame = session.frame
				const detail = frame?.detail ?? { detectedCount: 0, acceptedCount: 0, elapsed: 0, warnings: [] }
				const measurement: FocusMeasurement = {
					capture: event.capture,
					requestedPosition: event.position,
					observedPosition: frame?.observedPosition ?? event.position,
					...(frame?.imageId !== undefined && { imageId: frame.imageId }),
					...(event.hfd !== undefined && { hfd: event.hfd }),
					...detail,
					time: frame?.time ?? Date.now(),
				}
				const { step } = event
				session.frame = undefined
				session.next = step.type === 'MOVE' ? (step.absolute ?? event.position + (step.relative ?? 0)) : undefined
				session.rejected = step.type === 'FAILED'
				session.measurements.push(measurement)
				session.curve = focusCurve(event.autoFocus, session.summary.request.fittingMode)
				const temperature = this.#temperature(session)
				if (temperature !== undefined) session.temperatures.push(temperature)
				const mean = session.temperatures.length > 0 ? session.temperatures.reduce((sum, value) => sum + value, 0) / session.temperatures.length : undefined
				this.#sessions.update(session, { measurementCount: session.measurements.length, lastMeasurement: measurement, ...(mean !== undefined && { temperature: mean }) })
				break
			}
		}
	}

	// Decodes a frame file into the image store, records it as the latest frame of the camera in the capture frame
	// registry, which closes the previous one unless leased, and measures its aggregate HFD with the prepared
	// detector, whose job retains the document until it ends. A frame that cannot be decoded or measured is an invalid
	// point, with the reason in its warnings; a cancellation rejects, so the runner ends the session.
	async #measure(session: Session, path: string, detection: StarDetectionRequest, signal: AbortSignal): Promise<FrameMeasurement> {
		const { camera, cameraName, sessionId } = session.summary
		const capture = session.frame?.capture ?? 0
		let imageId: string | undefined
		let detail: FrameMeasurement['detail'] = { detectedCount: 0, acceptedCount: 0, elapsed: 0, warnings: [] }

		try {
			const bytes = new Uint8Array(await Bun.file(path).arrayBuffer())
			const time = session.frame?.time ?? Date.now()
			const frameId = captureFrameId(sessionId, capture)
			const info = await this.images.openCapture(bytes, basename(path), { ...camera, frameId, time })
			imageId = info.id
			const { width, height, channels, cfa, acquisition } = info
			const bitpix = numericKeyword<number, undefined>(info.header, 'BITPIX', undefined)
			const frame: CaptureFrame = { imageId: info.id, sessionId, ...camera, generation: capture, time, frameType: 'LIGHT', width, height, channels, cfa, bitpix, acquisition }
			this.frames.previewed(info, frame, cameraName, 'autofocus')
			if (session.frame) session.frame.imageId = info.id

			const result = await this.stars.measure(info.id, detection, signal, { kind: 'autofocus', sessionId, ...camera, frameId, capture })

			detail = { detectedCount: result.detectedCount, acceptedCount: result.acceptedCount, elapsed: result.elapsed, warnings: result.measurement === 'ok' ? result.warnings : [...result.warnings, result.measurement === 'noStars' ? 'Too few accepted stars to measure the HFD.' : 'The HFD could not be measured.'] }
			if (session.frame) session.frame.detail = detail
			return { measured: true, hfd: result.aggregateHfd, imageId, detail }
		} catch (error) {
			if (signal.aborted) throw error
			const message = error instanceof StarDetectionError ? error.message : `Unable to measure the frame: ${Error.isError(error) ? error.message : String(error)}`
			detail = { ...detail, warnings: [message] }
			if (session.frame) session.frame.detail = detail
			return { measured: false, imageId, detail }
		}
	}

	// Takes and measures one frame at the best focus inside the operation of the session and records its HFD.
	// Its failure never fails the session, whose focuser already stands at the best focus.
	async #verify(session: Session, context: OperationContext, camera: Camera, focuser: Focuser, capture: AutoFocusCaptureOptions, path: string, measure: (path: string, signal: AbortSignal) => Promise<FrameMeasurement>) {
		this.#sessions.update(session, { state: 'verifying', target: undefined })
		session.frame = { capture: session.measurements.length + 1, requestedPosition: this.mover.position(focuser), observedPosition: this.mover.position(focuser), time: Date.now() }

		try {
			const captured = await this.capturer.start(context, camera, autoFocusCaptureRequest(capture, path, focuser), { clock: SYSTEM_CAMERA_CAPTURE_CLOCK, listener: this.#exposureProgress(session) }).result
			this.#sessions.update(session, { exposure: undefined })

			if (!captured.ok) {
				if (!context.signal.aborted) this.#sessions.update(session, { verification: 'failed', verificationError: captured.error ?? `The frame could not be taken (${captured.reason})` })
				return
			}

			const signal = AbortSignal.any([context.signal, AbortSignal.timeout(session.summary.request.measureTimeout * 1000)])
			let measured: FrameMeasurement

			try {
				measured = await measure(path, signal)
			} catch {
				if (!context.signal.aborted) this.#sessions.update(session, { verification: 'failed', verificationError: `The measurement did not finish in ${session.summary.request.measureTimeout} s` })
				return
			}

			const image = measured.imageId !== undefined ? { verificationImageId: measured.imageId } : {}
			if (measured.hfd !== undefined) this.#sessions.update(session, { verification: 'measured', verifiedHfd: measured.hfd, ...image })
			else if (measured.measured) this.#sessions.update(session, { verification: 'noStars', ...image })
			else this.#sessions.update(session, { verification: 'failed', verificationError: measured.detail.warnings.join(' ') || 'The HFD could not be measured', ...image })
		} finally {
			session.frame = undefined
			await unlink(path).catch(() => undefined)
		}
	}

	// Returns the temperature the thermometer of the request of a session reads now, °C, or undefined.
	#temperature(session: Session) {
		const source = session.summary.request.temperatureSource
		return source && sourceTemperature(this, source)
	}

	// Moves the focuser of a session asked to start at the last focus to the best focus of the newest run of its focuser
	// through the filter of the curve, corrected to the present temperature by the coefficient of the request when both
	// temperatures are known and read by the same kind of thermometer, inside the operation of the session, and records
	// where it started. A session without a matching run, or whose corrected position or its backlash compensated move lies
	// outside the travel, starts where the focuser stands.
	async #startAtLastFocus(session: Session, context: OperationContext, focuser: Focuser): Promise<OperationResult<void>> {
		const { request, wheel, filter } = session.summary
		if (!request.startAtLastFocus || !this.recorder) return successfulOperationResult(undefined)
		const { store, equipment } = this.recorder
		const focuserId = equipment.resolvedEquipment(request.focuser)
		const wheelId = wheel && equipment.resolvedEquipment(wheel)
		// A wheel without equipment matches no run: the filter of a run is that of a wheel of the equipment.
		const last = focuserId === undefined || (wheel && wheelId === undefined) ? undefined : store.lastFocus(focuserId, wheelId, filter)

		if (last?.bestPosition === undefined) {
			this.#sessions.update(session, { lastFocus: { status: 'none' } })
			return successfulOperationResult(undefined)
		}

		const temperature = this.#temperature(session)
		const coefficient = request.coefficient ?? 0
		// Two kinds of thermometer read apart, such as the tube and the air, so only a reading of the same kind corrects.
		const sameSource = last.temperatureSource === request.temperatureSource?.type
		const correction = coefficient !== 0 && sameSource && temperature !== undefined && last.temperature !== undefined ? Math.round(coefficient * (temperature - last.temperature)) : 0
		const position = last.bestPosition + correction

		// The backlash compensated plan of the move must stay inside the travel, as the mover refuses it otherwise.
		if (this.filters.focusers.reachable(focuser, position) !== undefined) {
			this.#sessions.update(session, { lastFocus: { status: 'outOfRange', runId: last.runId, position } })
			return successfulOperationResult(undefined)
		}

		// The last focus is the start position from now on, so a stop during the move restores it.
		this.#sessions.update(session, { state: 'moving', target: position, initialPosition: position, lastFocus: { status: 'moved', runId: last.runId, position, correction } })
		return await this.mover.moveTo(context, focuser, position)
	}

	// Saves a session that completed or failed in the history, with the equipment of its devices, the altitude of the
	// snooped mount, and its samples, and publishes it. A focuser without equipment, or a service without a recorder,
	// saves nothing; a failed write is logged and never fails the session.
	#record(session: Session) {
		const { summary } = session
		if (!this.recorder || (summary.state !== 'completed' && summary.state !== 'failed')) return
		const { store, equipment } = this.recorder
		const focuserId = equipment.resolvedEquipment(summary.focuser)
		if (focuserId === undefined) return
		const cameraId = equipment.resolvedEquipment(summary.camera)
		const wheelId = summary.wheel && equipment.resolvedEquipment(summary.wheel)
		const { request } = summary

		const header: AutoFocusRunHeader = {
			runId: summary.sessionId,
			endedAt: summary.endedAt ?? Date.now(),
			focuserId,
			...(cameraId !== undefined && { cameraId }),
			...(wheelId !== undefined && { wheelId }),
			focuserName: equipment.equipmentName(focuserId) ?? summary.focuserName,
			cameraName: (cameraId !== undefined ? equipment.equipmentName(cameraId) : undefined) ?? summary.cameraName,
			state: summary.state,
			...(summary.filter && { filter: summary.filter }),
			...(summary.estimatedPosition !== undefined && { bestPosition: summary.estimatedPosition }),
			...(summary.estimatedHfd !== undefined && { estimatedHfd: summary.estimatedHfd }),
			...(summary.verifiedHfd !== undefined && { verifiedHfd: summary.verifiedHfd }),
			...(summary.temperature !== undefined && { temperature: summary.temperature, temperatureSource: summary.temperatureSource }),
			...(summary.altitude !== undefined && { altitude: summary.altitude }),
			fittingMode: request.fittingMode,
			stepSize: request.stepSize,
			...(summary.state === 'failed' && { error: summary.error ?? summary.reason ?? 'failed' }),
			excluded: false,
		}

		try {
			store.insert({ ...header, samples: session.measurements.map(({ observedPosition, hfd }) => [observedPosition, hfd ?? null] as const) })
		} catch (error) {
			console.error('The Auto Focus run could not be saved in the history', error)
			return
		}

		this.listener({ type: 'autofocus:history', run: header })
	}

	// Returns the altitude the snooped mount of a session points at now, radians, or undefined without one that reports a
	// site.
	#altitude(session: Session) {
		const { camera, request } = session.summary
		const mountId = request.snoop?.mount
		const mount = mountId === undefined ? undefined : findDevice(this, camera.connectionId, 'mount', mountId)
		return mount?.connected ? mountAltitude(mount) : undefined
	}

	// Responds with the runs of a focuser equipment of the history, newest first, ended at since (Unix milliseconds) or
	// later, at most limit; an empty list without a recorder.
	history(focuserId: string, since: number | undefined, limit: number | undefined): Response {
		const runs = this.recorder?.store.list(focuserId, { since, limit: Math.min(MAX_HISTORY_LIMIT, limit ?? HISTORY_LIMIT) }) ?? []
		return Response.json({ runs } satisfies AutoFocusHistory)
	}

	// Responds with the temperature coefficient of a focuser equipment fitted from the runs of its history that ended at
	// since (Unix milliseconds) or later; insufficient without a recorder.
	fit(focuserId: string, since: number | undefined): Response {
		const runs = this.recorder?.store.list(focuserId, { since, limit: MAX_AUTOFOCUS_RUNS }) ?? []
		return Response.json(fitTemperatureCoefficient(runs) satisfies TemperatureCoefficientFit)
	}

	// Excludes a run of the history from the start at the last focus and from the fit, or includes it again, and publishes
	// it. Responds with the run, and 404 when there is none with this id.
	exclude(runId: string, { excluded }: AutoFocusRunUpdate): Response {
		const run = this.recorder?.store.setExcluded(runId, excluded)
		if (!run) return errorResponse('Auto Focus run not found', 404, 'notFound')
		this.listener({ type: 'autofocus:history', run })
		return Response.json(run)
	}

	// Follows the progress of the frame being exposed.
	#exposureProgress(session: Session) {
		return exposureProgressListener((exposure) => this.#sessions.update(session, { exposure }))
	}

	// Records the end of a session from the result of its operation; a session the stop route stopped first moves the
	// focuser back to the start position, and the wheel back to the filter in place before its focus filter, when its
	// request restores on stop.
	async #ended(session: Session, result: OperationResult<AutoFocusRunResult>) {
		const { summary } = session
		const verification = summary.verification === 'pending' ? 'skipped' : summary.verification
		session.frame = undefined

		if (!result.ok && result.reason === 'aborted' && session.stops === 1 && summary.request.restoreOnStop && (summary.initialPosition !== undefined || summary.returnFilter)) {
			const restored = summary.initialPosition !== undefined ? await this.#restore(session, summary.initialPosition) : undefined
			if (session.stops === 1 && session.summary.returnFilter?.returned === undefined) await this.#restoreFilter(session)
			this.#sessions.update(session, { state: 'cancelled', target: undefined, exposure: undefined, verification, ...(restored !== undefined && { restored }), endedAt: Date.now() })
			return
		}

		const endedAt = Date.now()
		const altitude = this.#altitude(session)
		if (altitude !== undefined) this.#sessions.update(session, { altitude })
		if (result.ok) this.#sessions.update(session, { state: 'completed', target: undefined, exposure: undefined, verification, endedAt })
		else if (result.reason === 'aborted') this.#sessions.update(session, { state: 'cancelled', target: undefined, exposure: undefined, verification, endedAt })
		else {
			const { failure, error } = this.#failure(session, result.reason, result.error)
			const restored = summary.initialPosition !== undefined ? this.mover.position(session.focuser) === summary.initialPosition + this.#returnDelta(session) : undefined
			this.#sessions.update(session, { state: 'failed', target: undefined, exposure: undefined, verification, reason: result.reason, ...(failure && { failure }), ...(error !== undefined && { error }), ...(restored !== undefined && { restored }), endedAt })
		}

		this.#record(session)
	}

	// Displacement in steps the return to the filter in place applied to the focuser, so the start position measured
	// through the focus filter is compared with where the focuser stands after the return; 0 without one.
	#returnDelta({ focusShift, summary: { returnFilter } }: Session) {
		return returnFilter?.returned && focusShift ? -focusShift : 0
	}

	// Returns the cause of a failure with reason and error (the runner's detail) and the detail meant for people, which
	// completes a sentence such as "Auto Focus failed: <error>.": a sweep that would leave the focuser's travel names the
	// position and the travel in steps; a rejected curve keeps the runner's detail; any other failure has no cause.
	#failure(session: Session, reason: OperationFailureReason, error: string | undefined): { readonly failure?: AutoFocusFailure; readonly error?: string } {
		const { next, focuser } = session
		const { min, max } = focuser.position

		if (reason === 'unexpectedState' && next !== undefined && !(next >= min && next <= max)) {
			return { failure: 'outOfRange', error: `the sweep would move ${session.summary.focuserName} to ${next} steps, outside its travel of ${min} to ${max} steps` }
		}

		if (reason === 'commandFailed' && session.rejected) return { failure: 'curveRejected', error }
		return { error }
	}

	// Moves the focuser of a stopped session back to position (steps) with its backlash compensation and resolves
	// whether it got there. The operation released the focuser, so the move takes it again for itself, inside the
	// reservation of the session when it has one; another operation that took it first, a disconnection, another stop, or
	// a reservation cancelled meanwhile leaves it where it stands.
	async #restore(session: Session, position: number): Promise<boolean> {
		const { focuser } = session
		if (this.mover.position(focuser) === position) return true
		if (!focuser.connected || !this.operations.admits(focuser, session.invocation)) return false

		this.#sessions.update(session, { state: 'restoring', target: position, exposure: undefined })
		const restore = this.operations.scope(session.invocation).start<void>('autofocusRestore', [{ key: resourceKey(focuser), device: focuser }], (context) => this.mover.moveTo(context, focuser, position))
		session.restore = restore

		try {
			return (await settledResult(restore.result)).ok
		} finally {
			session.restore = undefined
		}
	}

	// Changes the wheel of a stopped session back to the filter in place before its focus filter, with the focus offset, and
	// resolves once it ended. The operation released the wheel and the focuser, so the change takes them again for itself,
	// inside the reservation of the session when it has one; another operation that took one first, a disconnection, or
	// another stop leaves the wheel where it stands.
	async #restoreFilter(session: Session) {
		const { wheel, focuser } = session
		if (!wheel?.connected || !focuser.connected || !this.operations.admits(wheel, session.invocation) || !this.operations.admits(focuser, session.invocation)) {
			if (session.summary.returnFilter) this.#sessions.update(session, { returnFilter: { ...session.summary.returnFilter, returned: false } })
			return
		}

		const resources = filterChangeResources(wheel, focuser)
		const restore = this.operations.scope(session.invocation).start<unknown>('autofocusFilterReturn', resources, (context) => this.#returnFilter(session, context, true))
		session.restore = restore
		try {
			await settledResult(restore.result)
		} finally {
			session.restore = undefined
		}

		// A return refused before it ran, such as inside a reservation its holder gave up, recorded nothing.
		const { returnFilter } = session.summary
		if (returnFilter?.returned === undefined && returnFilter) this.#sessions.update(session, { returnFilter: { ...returnFilter, returned: false } })
	}

	// Returns the complete record of a session.
	#complete(session: Session): AutoFocusSession {
		return { ...session.summary, measurements: session.measurements, ...(session.curve && { curve: session.curve }) }
	}
}

// Returns the admission of a session: its ids, whether a repeated token answered it, and its end.
function admitted({ summary: { sessionId, operationId }, ended }: Session, repeated: boolean): AutoFocusAdmitted {
	return { ok: true, sessionId, operationId, repeated, ended: ended.promise }
}

// Routes of the Auto Focus sessions.
export function createAutoFocusRoutes(autoFocus: AutoFocusSessions) {
	return {
		'/api/autofocus': {
			// The latest Auto Focus session of every camera, started by any tab, without measurements.
			GET: () => Response.json(autoFocus.snapshot()),
		},
		'/api/autofocus/history': {
			// Runs of the Auto Focus history of a focuser equipment (?focuser=), newest first, ended at ?since= (Unix milliseconds) or later, at most ?limit=.
			GET: (req) => {
				const query = new URL(req.url).searchParams
				const since = query.get('since')
				const limit = query.get('limit')
				return autoFocus.history(query.get('focuser') ?? '', since === null ? undefined : +since, limit === null ? undefined : +limit)
			},
		},
		'/api/autofocus/history/fit': {
			// Temperature coefficient of a focuser equipment (?focuser=), fitted from the runs of its history that ended at ?since= (Unix milliseconds) or later.
			GET: (req) => {
				const query = new URL(req.url).searchParams
				const since = query.get('since')
				return autoFocus.fit(query.get('focuser') ?? '', since === null ? undefined : +since)
			},
		},
		'/api/autofocus/history/:runId': {
			// Excludes a run of the Auto Focus history from the start at the last focus and from the fit, or includes it again.
			PATCH: async (req) => autoFocus.exclude(req.params.runId, (await req.json()) as AutoFocusRunUpdate),
		},
		'/api/autofocus/:sessionId': {
			// An Auto Focus session with its measurements and fitted curve; 404 when it is not the latest of its camera.
			GET: (req) => autoFocus.session(req.params.sessionId),
		},
		'/api/autofocus/:sessionId/stop': {
			// Stops an Auto Focus session where it stands; the focuser moves back to its start position only when the request restores on stop.
			POST: (req) => autoFocus.stop(req.params.sessionId),
		},
		'/api/connections/:id/cameras/:deviceId/autofocus': {
			// Starts an Auto Focus with this camera; its progress and outcome arrive as autofocus:updated and operation:updated events.
			POST: async (req) => autoFocus.start(req.params.id, req.params.deviceId, (await req.json()) as AutoFocusRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
