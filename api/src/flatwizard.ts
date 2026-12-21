import { constants } from 'fs'
import { copyFile, link, mkdir, rm } from 'fs/promises'
import { join } from 'path'
import type { CoverCommander } from 'nebulosa/src/devices/commanders/cover'
import type { FlatPanelCommander } from 'nebulosa/src/devices/commanders/flatpanel'
import type { Camera, Cover, FlatPanel, Focuser, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationContext, type OperationFailureReason, type OperationHandle, type OperationResult, type OperationScope, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { abortableDelay, abortReason } from 'nebulosa/src/devices/orchestration/operation.wait'
import { type ResourceRequest, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { estimateFlatBrightness, estimateFlatExposure } from 'nebulosa/src/imaging/analysis/flat/exposure'
import { finalizeFlatSequence, type FlatSequenceSample } from 'nebulosa/src/imaging/analysis/flat/sequence'
import type { FlatAnalysis, FlatBrightnessEstimate, FlatBrightnessObservation, FlatDiagnosticCode, FlatExposureEstimate, FlatExposureObservation, FlatPlane, FlatSequencePlaneAnalysis } from 'nebulosa/src/imaging/analysis/flat/types'
import type { SensorOperatingPoint } from 'nebulosa/src/imaging/analysis/sensor/types'
import { numericKeyword } from 'nebulosa/src/io/formats/fits/util'
import { clamp } from 'nebulosa/src/math/numerical/math'
import { type CameraCapturer, writeFrameExclusively } from 'nebulosa/src/observation/capture/capture'
import { type CameraCaptureStart, type CameraCaptureTime, DEFAULT_CAMERA_CAPTURE_START, SYSTEM_CAMERA_CAPTURE_CLOCK } from 'nebulosa/src/observation/capture/types'
import type { FlatFrameRegistration, FlatSessionEnd } from './calibrationlibrary'
import { CameraSessionRegistry } from './camerasessions'
import { type CaptureFrameRegistry, captureFrameId } from './captureframes'
import { type CaptureSettings, type CaptureSnoop, DEFAULT_CAPTURES_DIR, exposureProgressListener, frameName, snoopedDevice, snoopedDevices } from './captures'
import { type ClientResolver, type CommandRefusal, type CommandRequest, refusal, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { type EquipmentResolver, NO_EQUIPMENT } from './equipment'
import type { FlatFrameContext, FlatFrameMeasurement, FlatMeasurementOptions, FlatWizardAnalyzer } from './flatwizard.analysis'
import type { FilterChanger, FilterFocusOffsets } from './focusoffsets'
import { completeFrameHeader, type FrameHeaderFacts, frameHeaderCards } from './frameheader'
import { errorResponse } from './http'
import type { ImageStore } from './images'
import { type OperationDevice, type OperationRegistry, settledResult, type ToolInvocation } from './operations'
import type { TrainedFlat, TrainedFlatKey, TrainedFlatStore } from './trainedflats.store'

// Flat Wizard service: one server-owned session per camera that, filter after filter, finds the exposure putting
// the brightest plane of a flat inside its target and then acquires the requested number of accepted FLAT frames
// at that frozen exposure. The session is one `camera.flatWizard` operation of the process-wide registry holding the
// camera, and the filter wheel, flat panel, and dust cover when they are used, from start to end, including while it
// waits for the operator. Every exposure goes through the shared camera capturer into a staging directory inside flats/ of
// the output directory, where accepted frames are saved, and is measured in the digital numbers of the file by the Flat Wizard analyzer (never on the normalized
// viewer documents); each one is also decoded into the image store as the latest frame of its camera (origin
// flatWizard). Trial frames of the exposure search and rejected final frames are deleted after measurement; an
// accepted final frame is published by hard-linking its original bytes to a new name that never overwrites an
// existing file, and recorded under that name among the saved frames of the capture frame registry. The levels are observed DN: without a bias reference the pedestal is unknown, so an out-of-target
// first trial is followed by a second distinct one before the toolkit's affine or interpolated estimate is used, and
// levels above the target that the estimate cannot explain are taken as saturation and answered with shorter exposures.
// A filter is selected by moving the assigned wheel, or by the operator, who confirms each manual step with its
// step id; with the focus offsets of the filters, the session holds their focuser too and applies the difference of the
// offsets with each change of the wheel, so every flat is taken at the focus the lights of its filter were; the light comes from the assigned panel at a fixed brightness, or from a manual source the operator
// confirms. An assigned dust cover is closed before the first frame. A light the session switched on is switched off
// once it ended, and then a cover it closed is opened again, unless the light could not be switched off. Stopping cancels the operation at once:
// the exposure in flight is lost, and files already published stay. A session that asked for masters hands the
// frames of every filter it completed to the Calibration Library once it ended, however it ended. Durations are
// seconds, instants Unix milliseconds, levels DN. Records live in memory, the latest session per camera.
//
// A filter may instead search the brightness of the panel at a fixed exposure, for a panel too bright or too dim for the
// exposures it allows: the same trials and model, over the panel's brightness, which then stays for its final frames.
//
// A service composing tools inside the process admits a session (admit) under the ToolInvocation of the reservation it
// holds: every operation of the session, the cleanup of the panel and the cover included, then runs inside that
// reservation, and the caller awaits the final summary of the exact session it admitted. Such a session runs unattended:
// it needs a panel, and without a wheel takes its only filter as it is, so it never waits for a person.
//
// With the trained flat values (TrainedFlatStore), a filter starts its search at what the last session found for the same
// camera, panel, filter, binning, gain, offset, readout mode, and fixed brightness or exposure: when that first trial lands
// in the target, no search is needed. Every filter that completes trains its configuration again.

// Camera settings applied to every frame; the exposure is the wizard's own and the frame type is always FLAT.
export type FlatWizardCaptureSettings = Pick<CaptureSettings, 'gain' | 'offset' | 'binX' | 'binY' | 'subframe' | 'x' | 'y' | 'width' | 'height' | 'frameFormat'>

// One group of frames taken through one filter.
export interface FlatWizardFilter {
	// Filter slot, 0-based: the wheel moves to it, or, without a wheel, the operator puts that filter in place. The
	// filter is named by the slot name the wheel reports, or, without a wheel, by name; "Filter <slot + 1>" when neither
	// names it (see filterName).
	readonly slot: number
	// Name the operator gives the filter, used only without a wheel; absent or blank names it by its slot.
	readonly name?: string
	// Number of accepted frames to save, at least 1.
	readonly count: number
	// Exposure of the first trial frame, in seconds.
	readonly initialExposure: number
	// Shortest exposure allowed, in seconds, positive.
	readonly minimumExposure: number
	// Longest exposure allowed, in seconds, above minimumExposure.
	readonly maximumExposure: number
	// Ordered inclusive interval the median of the brightest plane must reach, in observed DN.
	readonly targetRange: readonly [minimum: number, maximum: number]
	// Brightness of the assigned panel, in its own units; absent keeps the brightness it reports. In a brightness search, the
	// brightness of the first trial; absent starts in the middle of the brightness range.
	readonly brightness?: number
	// What the search finds: the exposure at the panel's brightness, or the brightness of the panel at a fixed exposure;
	// absent searches the exposure. A brightness search needs a panel.
	readonly search?: FlatWizardSearch
	// Fixed exposure of a brightness search, in seconds, positive; absent uses initialExposure.
	readonly exposure?: number
	// Ordered inclusive brightness a brightness search may use, in the panel's units; absent uses the panel's whole range.
	// The search never goes below one step of the panel.
	readonly brightnessRange?: readonly [minimum: number, maximum: number]
}

// What the search of a filter finds: the exposure at a fixed brightness, or the brightness at a fixed exposure.
export type FlatWizardSearch = 'exposure' | 'brightness'

// Body of POST /api/connections/:id/cameras/:deviceId/flat-wizard.
export interface FlatWizardRequest extends CommandRequest {
	// Camera settings of every frame.
	readonly capture: FlatWizardCaptureSettings
	// Groups to acquire, in order; at least one.
	readonly filters: readonly FlatWizardFilter[]
	// Filter wheel moved for the filters that name a slot; absent makes every filter change manual.
	readonly wheel?: OperationDevice
	// Focus offsets applied with each change of the wheel, held with it; ignored without a wheel, absent leaves the focuser.
	readonly focus?: FilterFocusOffsets
	// Flat panel lighting the frames; absent makes the light manual.
	readonly panel?: OperationDevice
	// Dust cover closed before the first frame and opened again once the session ended; absent leaves the telescope
	// as it is.
	readonly cover?: OperationDevice
	// Wait after the panel light or brightness changed, before the next exposure, in seconds.
	readonly settleTime: number
	// Absolute directory of the server the frames are saved into; DEFAULT_CAPTURES_DIR when absent.
	readonly directory?: string
	// IANA time zone of the place observed, which names the date and time of the files; the server's own zone when absent.
	readonly timeZone?: string
	// Effective upper clipping code of the camera, in DN; absent leaves saturation evidence unknown.
	readonly effectiveClip?: number
	// Trial frames allowed per filter before the exposure search gives up, at least 1.
	readonly maximumTrials: number
	// Rejected or inconclusive final frames allowed per filter before the group fails.
	readonly maximumRejections: number
	// Devices snooped into the frame headers; the assigned wheel is always snooped.
	readonly snoop?: CaptureSnoop
	// Effective focal length of the telescope the camera images through, focal multiplier included, in millimeters, > 0;
	// written into each flat as FOCALLEN where the driver wrote none, as Camera Acquisition writes it into its frames, so
	// the Calibration Library groups the flats with the lights of the same optics. Absent writes none.
	readonly focalLength?: number
	// Whether the Calibration Library builds a master flat of each completed filter once the session ended; absent is off.
	readonly generateMasters?: boolean
	// Whether a filter starts its search at the trained value of its configuration; absent uses it when there is one.
	readonly useTrained?: boolean
}

// What a session is doing:
// - preparing: acquiring the devices.
// - closingCover: the cover closes before the first frame.
// - waitingForFilter: waiting for the operator to put the filter in place (and, without a panel, the light).
// - movingFilter: the wheel moves to the slot of the filter.
// - waitingForIllumination: waiting for the operator to confirm the manual light is ready.
// - settingLight: the panel brightness and light are being applied.
// - settling: waiting settleTime after the panel changed.
// - exposing: a frame is being exposed and read.
// - measuring: the frame is measured in DN.
// - saving: an accepted frame is being published.
// - assessingSequence: the temporal stability of the accepted frames of a filter is evaluated.
// - stopping: the operator stopped the session; the devices are being released.
// - completed: every filter has its accepted frames.
// - cancelled: the session was stopped; published frames stay.
// - failed: the session ended because of an error, given in reason and error.
export type FlatWizardState = 'preparing' | 'closingCover' | 'waitingForFilter' | 'movingFilter' | 'waitingForIllumination' | 'settingLight' | 'settling' | 'exposing' | 'measuring' | 'saving' | 'assessingSequence' | 'stopping' | 'completed' | 'cancelled' | 'failed'

// Progress of one filter group: pending until reached, then calibrating while its exposure is searched, acquiring
// while its final frames are taken, and completed, failed, or cancelled.
export type FlatWizardFilterState = 'pending' | 'calibrating' | 'acquiring' | 'completed' | 'failed' | 'cancelled'

// Levels of one plane of a measured frame.
export interface FlatWizardPlaneLevel {
	// Physical plane, measured without debayering.
	readonly plane: FlatPlane
	// Robust median, in DN; absent when the plane had no finite sample.
	readonly median?: number
	// Fraction of the samples at or above the upper clipping limit, in [0, 1]; absent when no limit is known.
	readonly upperClipped?: number
	// Whether upper clipping is present, proven absent (effective limit known), or unknown.
	readonly upperClipping: 'present' | 'absent' | 'unknown'
	// Number of non-finite samples.
	readonly nonFinite: number
}

// Outcome of one measured frame:
// - usable / clipped / noSignal: a trial frame of the exposure search, usable as an observation or not.
// - accepted: a final frame whose target, clipping, and finite-sample checks passed (clipping may be unknown, see
//   reasons); it was published.
// - rejected: a final frame that failed a check.
// - inconclusive: a final frame whose checks could not be decided.
export type FlatWizardVerdict = 'usable' | 'clipped' | 'noSignal' | 'accepted' | 'rejected' | 'inconclusive'

// One exposure of a session.
export interface FlatWizardAttempt {
	// Number of the exposure within the session, from 1.
	readonly index: number
	// Index of its filter group.
	readonly filter: number
	// Whether it was a trial of the exposure search or a candidate final frame.
	readonly kind: 'trial' | 'final'
	// Id of the frame in the capture frame registry; absent when it could not be decoded for the preview.
	readonly frameId?: string
	// Exposure, in seconds.
	readonly exposure: number
	// Brightness the panel reported, in its own units; absent without a panel.
	readonly brightness?: number
	// Instant the exposure started, Unix milliseconds (UTC).
	readonly time: number
	// Levels of every measured plane.
	readonly planes: readonly FlatWizardPlaneLevel[]
	// Median of the plane driving the exposure, in DN.
	readonly level?: number
	// Outcome of the frame.
	readonly verdict: FlatWizardVerdict
	// Diagnostic codes of the toolkit's analysis, without repetitions.
	readonly reasons: readonly FlatDiagnosticCode[]
	// Name of the published file of an accepted frame, without its directory.
	readonly file?: string
}

// Temporal stability of the accepted frames of a filter.
export type FlatWizardSequenceResult =
	| {
			// Not evaluated: fewer than three frames, or metadata that does not form one stack.
			readonly status: 'notEvaluated'
			// Why it was not evaluated.
			readonly reason: string
	  }
	| {
			// Evaluated by the toolkit's sequence analysis.
			readonly status: 'evaluated'
			// Accepted, rejected, or inconclusive aggregate verdict; a frame is never deleted for it.
			readonly verdict: 'accepted' | 'rejected' | 'inconclusive'
			// Diagnostic codes behind the verdict.
			readonly reasons: readonly FlatDiagnosticCode[]
			// Temporal metrics per plane.
			readonly planes: readonly FlatSequencePlaneAnalysis[]
			// Names of the published files flagged as multivariate outliers.
			readonly outliers: readonly string[]
	  }

// Progress and result of one filter group.
export interface FlatWizardFilterRun {
	// Name of the filter as resolved when the session started (filterName); used in the file names.
	readonly name: string
	// Filter slot, 0-based.
	readonly slot: number
	// Accepted frames requested.
	readonly required: number
	// Progress of the group.
	readonly state: FlatWizardFilterState
	// Plane whose median drives the exposure: the brightest one of the first usable trial.
	readonly plane?: FlatPlane
	// Exposure being tried by the search, in seconds.
	readonly candidateExposure?: number
	// Brightness being tried by a brightness search, in the panel's units.
	readonly candidateBrightness?: number
	// Exposure frozen for the final frames, in seconds.
	readonly exposure?: number
	// Brightness the panel reported once applied, in its own units.
	readonly brightness?: number
	// Trial frames taken.
	readonly trials: number
	// Final frames accepted and published.
	readonly accepted: number
	// Final frames rejected.
	readonly rejected: number
	// Final frames whose checks could not be decided.
	readonly inconclusive: number
	// Accepted frames whose publication failed.
	readonly saveFailed: number
	// Names of the published files, in acquisition order.
	readonly files: readonly string[]
	// Temporal stability of the published frames, once evaluated.
	readonly sequence?: FlatWizardSequenceResult
	// How a trained value served the search: used when its first trial landed in the target, searched when the search went
	// on from it; absent when the configuration had none, or none was used.
	readonly trained?: 'used' | 'searched'
	// Why the group failed.
	readonly error?: string
}

// Manual step the session waits for.
export interface FlatWizardPendingStep {
	// Id the continue request must repeat, so a stale or repeated confirmation never skips a later step.
	readonly stepId: string
	// Whether the operator puts the filter in place (and readies a manual light) or only readies the light.
	readonly kind: 'filter' | 'illumination'
	// Index of the filter group.
	readonly filter: number
}

// Session record published to clients.
export interface FlatWizardSessionSummary {
	// Id of the session.
	readonly sessionId: string
	// Id of the operation holding the devices.
	readonly operationId: string
	// Camera taking the frames.
	readonly camera: OperationDevice
	// Name of the camera.
	readonly cameraName: string
	// Filter wheel moved by the session.
	readonly wheel?: OperationDevice
	// Name of the wheel.
	readonly wheelName?: string
	// Flat panel lighting the frames.
	readonly panel?: OperationDevice
	// Name of the panel.
	readonly panelName?: string
	// Dust cover closed by the session.
	readonly cover?: OperationDevice
	// Name of the cover.
	readonly coverName?: string
	// Settings the session runs with, without the token.
	readonly request: Omit<FlatWizardRequest, 'token'>
	// What the session is doing.
	readonly state: FlatWizardState
	// Index of the filter group in progress.
	readonly filter: number
	// Every filter group, in request order.
	readonly filters: readonly FlatWizardFilterRun[]
	// Progress of the frame being exposed, as the driver reports it (times in microseconds, progress in percent);
	// absent outside an exposure and before the driver reported any.
	readonly exposure?: CameraCaptureTime
	// Latest measured exposure.
	readonly lastAttempt?: FlatWizardAttempt
	// Manual step the session waits for.
	readonly pending?: FlatWizardPendingStep
	// Why the latest frame could not be previewed; cleared by the next previewed frame.
	readonly previewError?: string
	// Problem leaving a device in a state the session did not intend, such as the panel light left on.
	readonly cleanupWarning?: string
	// Why the session failed.
	readonly reason?: OperationFailureReason
	// Detail of the failure.
	readonly error?: string
	// Instant the session started, Unix milliseconds (UTC).
	readonly startedAt: number
	// Instant the session ended, Unix milliseconds (UTC).
	readonly endedAt?: number
	// Number of changes published so far; increases with every change.
	readonly revision: number
}

// Complete session record.
export interface FlatWizardSession extends FlatWizardSessionSummary {
	// Latest exposures, oldest first; at most MAXIMUM_ATTEMPTS.
	readonly attempts: readonly FlatWizardAttempt[]
}

// Snapshot of GET /api/flat-wizard: the latest session of every camera.
export interface FlatWizardSnapshot {
	readonly sessions: readonly FlatWizardSessionSummary[]
}

// Stable code of a refused Flat Wizard request:
// - notFound: the session, the camera, or an assigned device is unknown.
// - disconnected: the camera or an assigned device is disconnected.
// - busy: another operation holds the camera or an assigned device.
// - unsupported: the assigned cover cannot be opened and closed.
// - cameraUnidentified: the camera is not linked to an equipment (see equipment.ts).
// - alreadyRunning: a session of the camera is running.
// - staleStep: the session is not waiting for the step answered.
// - notRunning: the session already ended.
export type FlatWizardErrorCode = 'notFound' | 'disconnected' | 'busy' | 'unsupported' | 'cameraUnidentified' | 'alreadyRunning' | 'staleStep' | 'notRunning'

// Response of an accepted start.
export interface FlatWizardStartResponse {
	// Id of the session, repeated by its flatWizard:updated events.
	readonly sessionId: string
	// Id of the operation holding the devices.
	readonly operationId: string
}

// Body of POST /api/flat-wizard/:sessionId/continue.
export interface FlatWizardContinueRequest {
	// Id of the pending step being confirmed.
	readonly stepId: string
}

// Session admitted inside the process: its identity and its end.
export interface FlatWizardAdmitted {
	readonly ok: true
	// Id of the session, repeated by its flatWizard:updated events.
	readonly sessionId: string
	// Id of the operation holding the devices.
	readonly operationId: string
	// Whether the token had already started the session, which this request did not start again.
	readonly repeated: boolean
	// Final summary once the session ended and its cleanup ran: completed, failed with its reason, or cancelled. Never
	// rejects.
	readonly ended: Promise<FlatWizardSessionSummary>
}

// Outcome of asking for a session inside the process: the session admitted, or why it was refused (FlatWizardErrorCode or
// a command code).
export type FlatWizardAdmission = FlatWizardAdmitted | CommandRefusal<string>

// Notification published whenever a session changes, and whenever the trained values of a camera change.
export type FlatWizardEvent = { readonly type: 'flatWizard:updated'; readonly session: FlatWizardSessionSummary } | { readonly type: 'flatWizard:trained'; readonly cameraId: string }

// Response of GET /api/flat-wizard/trained.
export interface FlatWizardTrainedValues {
	// Values trained for the camera, by filter name then newest first.
	readonly values: readonly TrainedFlat[]
}

// Receiver of Flat Wizard events.
export type FlatWizardListener = (event: FlatWizardEvent) => void

// Exposures kept in the detail of a session, the latest ones.
const MAXIMUM_ATTEMPTS = 200

// Robust score above which the sequence analysis flags a frame as a multivariate outlier: well above the
// dispersion of a homogeneous stack, so only a frame that stands apart is flagged.
const SEQUENCE_OUTLIER_SIGMA = 5

// Relative difference under which two exposures are the same, so the search cannot retry one forever.
const SAME_EXPOSURE = 1e-6

// Rounds an exposure in seconds to whole microseconds, the unit the Calibration Library compares exposures in, so
// an estimated exposure is commanded, written, and matched by its dark-flats as one exact value with a short name.
function wholeMicroseconds(exposure: number) {
	return Math.round(exposure * 1e6) / 1e6
}

// Returns what a session commanded that the header of a frame may not say: the readout mode (the frame format of the
// request, or the one the camera keeps when the request names none) and the origin of the subframe in unbinned pixels,
// the corner of the sensor without one. Every frame of a session shares them, which lets its sequence be proven
// homogeneous; the bit depth is added by the analyzer from the file.
function operatingPointOf(capture: FlatWizardCaptureSettings, camera: Pick<Camera, 'frameFormat'>): SensorOperatingPoint {
	const readoutMode = capture.frameFormat || camera.frameFormat
	return { ...(readoutMode && { readoutMode }), sensorOrigin: capture.subframe ? [capture.x, capture.y] : [0, 0] }
}

// Name of the published frames: the capture placeholders plus the filter name.
const FILENAME_TEMPLATE = '{date}_{time}_{camera}_{type}_{filter}_{seq}'

// Directory, under the output directory, every accepted flat is saved in, whatever its camera or filter.
const FLATS_DIRECTORY = 'flats'

// Returns the directory the flats of a request are saved in: flats/ of its output directory, or of the default one.
function flatsDirectory(request: Pick<FlatWizardRequest, 'directory'>, capturesDir: string) {
	return join(request.directory || capturesDir, FLATS_DIRECTORY)
}

// A session while its service knows it.
interface Session {
	summary: FlatWizardSessionSummary
	attempts: FlatWizardAttempt[]
	// Operation holding the devices; absent only before it started.
	handle?: OperationHandle<void>
	// Confirmation of the manual step the session waits for.
	gate?: { readonly stepId: string; readonly confirm: VoidFunction }
	// Whether the session commanded the panel light on and has not switched it off yet; set before the command, so a
	// switch-on interrupted halfway is switched off too.
	lightOn: boolean
	// Equipment the camera resolved to when the session started; every flat is recorded against it.
	readonly cameraId: string
	// Whether the session commanded the cover closed and has not opened it again yet; set before the command, so a
	// close interrupted halfway is opened too.
	coverClosed: boolean
	// Exposures taken so far, numbering the frames in the capture frame registry.
	exposures: number
	// Settles once the session ended and its cleanup ran.
	readonly ended: PromiseWithResolvers<void>
	// Reservation the session runs inside, when a caller composing tools admitted it; such a session never waits for a
	// person.
	readonly invocation?: ToolInvocation
}

// Devices of a session.
interface SessionDevices {
	readonly camera: Camera
	readonly wheel?: Wheel
	readonly focuser?: Focuser
	readonly panel?: FlatPanel
	readonly cover?: Cover
}

// Flat Wizard sessions of the cameras of every open connection.
export class FlatWizardSessions {
	// Latest session of each camera, and the session each start token started.
	readonly #sessions: CameraSessionRegistry<FlatWizardSessionSummary, Session>

	// Creates the service. client resolves an open connection id to its client, operations holds and publishes every
	// session, capturer takes the frames (the one of the capture service), filters changes the filters of the wheel with
	// their focus offsets (the changer of the wheel commands), panels and covers drive the assigned devices (the commanders
	// of their commands), images receives the previews, frames records them and the published
	// frames and closes their documents, analyzer measures the frames in DN, and listener receives every session change
	// synchronously. capturesDir is the default output directory, framePublished receives every accepted flat once it was
	// published, sessionEnded the filters of an ended session, and catalog resolves the equipment a
	// camera resolves to, which every flat records and without which no session starts. trained keeps the trained flat values;
	// without it, every filter searches from the request.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly capturer: CameraCapturer,
		readonly filters: FilterChanger,
		readonly panels: FlatPanelCommander,
		readonly covers: CoverCommander,
		readonly images: ImageStore,
		readonly frames: CaptureFrameRegistry,
		readonly analyzer: Pick<FlatWizardAnalyzer, 'measure'>,
		readonly listener: FlatWizardListener,
		readonly capturesDir: string = DEFAULT_CAPTURES_DIR,
		readonly framePublished: (frame: FlatFrameRegistration) => void = () => undefined,
		readonly sessionEnded: (ended: FlatSessionEnd) => void = () => undefined,
		readonly equipment: EquipmentResolver = NO_EQUIPMENT,
		readonly trained?: TrainedFlatStore,
	) {
		this.#sessions = new CameraSessionRegistry(operations, (session) => listener({ type: 'flatWizard:updated', session }))
	}

	// Responds with the values trained for a camera equipment; an empty list without a store.
	trainedValues(cameraId: string): Response {
		return Response.json({ values: this.trained?.list(cameraId) ?? [] } satisfies FlatWizardTrainedValues)
	}

	// Forgets a trained value, so its configuration searches again, and publishes the change of its camera. Responds 204, and
	// 404 when there is none with this id.
	forgetTrained(trainedId: string): Response {
		const removed = this.trained?.remove(trainedId)
		if (!removed) return errorResponse('Trained flat value not found', 404, 'notFound' satisfies FlatWizardErrorCode)
		this.listener({ type: 'flatWizard:trained', cameraId: removed.cameraId })
		return new Response(null, { status: 204 })
	}

	// Returns the latest session of every camera.
	snapshot(): FlatWizardSnapshot {
		return { sessions: this.#sessions.summaries() }
	}

	// Responds with a complete session, or 404 when it is not the latest of its camera.
	session(sessionId: string): Response {
		const session = this.#sessions.find(sessionId)
		return session ? Response.json({ ...session.summary, attempts: session.attempts } satisfies FlatWizardSession) : errorResponse('Flat Wizard session not found', 404, 'notFound' satisfies FlatWizardErrorCode)
	}

	// Starts a session, replacing the ended session of the camera. Responds 202 with FlatWizardStartResponse once
	// accepted (a repeated token answers its session); progress and outcome arrive as flatWizard:updated and
	// operation:updated events. Responds 404 for an unknown camera, wheel, focuser, panel, or cover, 409 when one is disconnected
	// or held by another operation, when the camera is not linked to an equipment, or when its session is
	// running, and 422 when the cover cannot be opened and closed (FlatWizardErrorCode).
	start(connectionId: string, deviceId: string, request: FlatWizardRequest): Response {
		const admitted = this.admit(connectionId, deviceId, request)
		return admitted.ok ? Response.json({ sessionId: admitted.sessionId, operationId: admitted.operationId } satisfies FlatWizardStartResponse, { status: 202 }) : refusalResponse(admitted)
	}

	// Admits a session, under the reservation of invocation when given (which must then hold the camera and every device the
	// request assigns), and returns its identity and end, or why it was refused, as start answers it; under a reservation, a
	// request that would wait for a person (no panel, or several filters without a wheel) is refused with 422. A repeated
	// token answers the session it started, while it is remembered.
	admit(connectionId: string, deviceId: string, { token, ...request }: FlatWizardRequest, invocation?: ToolInvocation): FlatWizardAdmission {
		const repeated = this.#sessions.repeated(token)
		if (repeated) return admitted(repeated, true)

		const resolvedCamera = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!resolvedCamera.ok) return resolvedCamera
		const camera = resolvedCamera.device
		const cameraId = this.equipment.resolvedEquipment({ connectionId, deviceId })
		if (cameraId === undefined) return refusal<FlatWizardErrorCode>('The camera is not linked to an equipment: link it in the Inventory of the Equipment Setup first', 409, 'cameraUnidentified')
		const resolvedWheel = request.wheel && resolveConnected(this, request.wheel.connectionId, 'wheel', request.wheel.deviceId, 'Filter wheel')
		if (resolvedWheel && !resolvedWheel.ok) return resolvedWheel
		const wheel = resolvedWheel?.device
		const focus = wheel ? request.focus : undefined
		const resolvedFocuser = focus && resolveConnected(this, focus.focuser.connectionId, 'focuser', focus.focuser.deviceId, 'Focuser')
		if (resolvedFocuser && !resolvedFocuser.ok) return resolvedFocuser
		const focuser = resolvedFocuser?.device
		if (focuser && !focuser.canAbsoluteMove) return refusal(`${focuser.name} cannot move to a position, which a focus offset needs`, 422, 'unsupported')
		const resolvedPanel = request.panel && resolveConnected(this, request.panel.connectionId, 'flatPanel', request.panel.deviceId, 'Flat panel')
		if (resolvedPanel && !resolvedPanel.ok) return resolvedPanel
		const panel = resolvedPanel?.device
		const resolvedCover = request.cover && resolveConnected(this, request.cover.connectionId, 'cover', request.cover.deviceId, 'Cover')
		if (resolvedCover && !resolvedCover.ok) return resolvedCover
		const cover = resolvedCover?.device
		if (cover && !cover.canPark) return refusal('The cover cannot be opened and closed', 422, 'unsupported')
		if (!panel && request.filters.some((filter) => filter.search === 'brightness')) return refusal('A brightness search needs a flat panel', 422, 'unsupported')

		if (invocation) {
			if (!panel) return refusal('Flats taken unattended need a flat panel: a manual light waits for a person', 422, 'unsupported')
			if (!wheel && request.filters.length > 1) return refusal('Flats taken unattended through several filters need a filter wheel: a manual filter change waits for a person', 422, 'unsupported')
		}

		const key = resourceKey(camera)
		const previous = this.#sessions.of(key)
		if (previous && previous.summary.endedAt === undefined) return refusal<FlatWizardErrorCode>('A Flat Wizard session is running on this camera', 409, 'alreadyRunning')
		if ([camera, wheel, focuser, panel, cover].some((device) => device && !this.operations.admits(device, invocation))) return refusal('The device is busy', 409, 'busy')

		const devices: SessionDevices = { camera, wheel, focuser, panel, cover }
		const held: OperationDevice[] = [{ connectionId, deviceId }, ...[request.wheel, focus?.focuser, request.panel, request.cover].filter((device) => device !== undefined)]
		const session: Session = {
			summary: {
				sessionId: Bun.randomUUIDv7(),
				operationId: '',
				camera: { connectionId, deviceId },
				cameraName: camera.name,
				wheel: request.wheel,
				wheelName: wheel?.name,
				panel: request.panel,
				panelName: panel?.name,
				cover: request.cover,
				coverName: cover?.name,
				request: structuredClone(request),
				state: 'preparing',
				filter: 0,
				filters: request.filters.map((filter) => ({ name: filterName(wheel, filter.slot, filter.name), slot: filter.slot, required: filter.count, state: 'pending', trials: 0, accepted: 0, rejected: 0, inconclusive: 0, saveFailed: 0, files: [] })),
				startedAt: Date.now(),
				revision: 0,
			},
			attempts: [],
			lightOn: false,
			cameraId,
			coverClosed: false,
			exposures: 0,
			ended: Promise.withResolvers(),
			invocation,
		}

		const record = this.operations.run('camera.flatWizard', held, token, () => {
			session.handle = this.#run(session, devices)
			return session.handle.result
		})

		this.#sessions.adopt(key, session, record.operationId)

		void this.operations.follow(settledResult(session.handle!.result).then((result) => this.#ended(session, result)))
		return admitted(session, false)
	}

	// Confirms the manual step a session waits for. Responds 204, 404 when the session is unknown, and 409 when it
	// waits for no step or for another one, so a stale or repeated confirmation never skips a later step.
	continue(sessionId: string, { stepId }: FlatWizardContinueRequest): Response {
		const session = this.#sessions.find(sessionId)
		if (!session) return errorResponse('Flat Wizard session not found', 404, 'notFound' satisfies FlatWizardErrorCode)
		if (session.gate?.stepId !== stepId) return errorResponse('The Flat Wizard session is not waiting for this step', 409, 'staleStep' satisfies FlatWizardErrorCode)

		session.gate.confirm()
		return new Response(null, { status: 204 })
	}

	// Stops a running session wherever it stands: the exposure in flight is aborted and lost, a measurement or a
	// manual step is abandoned, and files already published stay. Resolves once the devices were released and the
	// light the session switched on was switched off. Responds 204, 404 when the session is unknown, and 409 when it
	// already ended.
	async stop(sessionId: string): Promise<Response> {
		const session = this.#sessions.find(sessionId)
		if (!session) return errorResponse('Flat Wizard session not found', 404, 'notFound' satisfies FlatWizardErrorCode)
		if (session.summary.endedAt !== undefined) return errorResponse('The Flat Wizard session already ended', 409, 'notRunning' satisfies FlatWizardErrorCode)
		await this.interrupt(sessionId)
		return new Response(null, { status: 204 })
	}

	// Stops a running session as the stop route does, resolving once its devices were released and its cleanup ran. Resolves
	// whether it was running; an ended or unknown one is left as it is.
	async interrupt(sessionId: string): Promise<boolean> {
		const session = this.#sessions.find(sessionId)
		if (!session || session.summary.endedAt !== undefined) return false
		if (session.summary.state !== 'stopping') this.#update(session, { state: 'stopping', pending: undefined })
		await session.handle?.cancel('aborted')
		await session.ended.promise
		return true
	}

	// Starts the operation of a session, holding its devices until every filter group ended.
	#run(session: Session, devices: SessionDevices): OperationHandle<void> {
		const resources = new Map<string, ResourceRequest>()
		for (const device of [devices.camera, devices.wheel, devices.focuser, devices.panel, devices.cover]) if (device) resources.set(resourceKey(device), { key: resourceKey(device), device })

		return this.operations.scope(session.invocation).start<void>('flatWizardSession', Array.from(resources.values()), async (context) => {
			// Registered first, so it runs last, once the session's own work stopped, and before the devices are released.
			context.onCleanup((scope) => this.#restore(session, devices, scope))
			const { request, sessionId } = session.summary
			const directory = flatsDirectory(request, this.capturesDir)
			// Staging lives in the flats directory, so publishing a frame is a link on the same file system.
			const staging = join(directory, `.flatwizard-${sessionId}`)

			try {
				await mkdir(staging, { recursive: true })
			} catch (error) {
				return failedOperationResult('commandFailed', `Unable to create the output directory: ${Error.isError(error) ? error.message : String(error)}`)
			}

			try {
				const closed = await this.#closeCover(session, context, devices.cover)
				if (!closed.ok) return closed

				for (let index = 0; index < request.filters.length; index++) {
					const result = await this.#filter(session, context, devices, index, directory, staging)
					if (!result.ok) return result
				}

				return successfulOperationResult(undefined)
			} finally {
				await rm(staging, { recursive: true, force: true })
			}
		})
	}

	// Closes the cover before the first frame, when one is used and not already closed; a cover already closed stays
	// closed after the session, which only reopens what it closed.
	async #closeCover(session: Session, context: OperationContext, cover: Cover | undefined): Promise<OperationResult<void>> {
		if (!cover || (cover.parked && !cover.parking)) return successfulOperationResult(undefined)

		this.#update(session, { state: 'closingCover' })
		session.coverClosed = true
		const closed = await this.covers.park(context, cover)
		return closed.ok ? closed : failedWith(closed, `The cover ${cover.name} did not close`)
	}

	// Prepares a filter group, searches its exposure, acquires its final frames, and evaluates their stability.
	async #filter(session: Session, context: OperationContext, devices: SessionDevices, index: number, directory: string, staging: string): Promise<OperationResult<void>> {
		const filter = session.summary.request.filters[index]
		this.#update(session, { filter: index })
		this.#patch(session, index, { state: 'calibrating' })

		// A brightness search is trained for its fixed exposure, known before the light is ready, so its trained brightness is
		// the first one the panel is set to; an exposure search is trained for the brightness the panel reports once ready.
		const brightnessSearch = filter.search === 'brightness'
		const early = brightnessSearch ? this.#trainedFor(session, devices, index) : undefined
		const prepared = await this.#prepare(session, context, devices, index, early?.trained?.found)
		if (!prepared.ok) return this.#failFilter(session, index, prepared)

		const { key, trained } = early ?? this.#trainedFor(session, devices, index)
		const calibrated = brightnessSearch ? await this.#calibrateBrightness(session, context, devices, index, staging) : await this.#calibrate(session, context, devices, index, staging, trained?.found)
		if (trained) this.#patch(session, index, { trained: session.summary.filters[index].trials === 1 && calibrated.ok ? 'used' : 'searched' })
		if (!calibrated.ok) return this.#failFilter(session, index, calibrated)

		const { exposure, plane } = calibrated.value
		this.#patch(session, index, { state: 'acquiring', exposure, candidateExposure: undefined, candidateBrightness: undefined, ...(devices.panel && { brightness: devices.panel.intensity.value }) })
		const acquired = await this.#acquire(session, context, devices, index, exposure, plane, directory, staging)
		if (!acquired.ok) return this.#failFilter(session, index, acquired)

		this.#update(session, { state: 'assessingSequence' })
		this.#patch(session, index, { state: 'completed', sequence: assessSequence(acquired.value, measurementOptions(session.summary.request, filter, plane)) })
		if (key) this.#train(session, key, filter.search === 'brightness' && devices.panel ? devices.panel.intensity.value : exposure, calibrated.value.level)
		return successfulOperationResult(undefined)
	}

	// Returns the configuration a filter of a session is trained for, once its light is ready: the camera and panel equipment,
	// the filter name, the camera settings, and what stays fixed during the search; undefined while the panel resolves to no
	// equipment, which names no configuration.
	#trainedKey(session: Session, { camera, panel }: SessionDevices, index: number): TrainedFlatKey | undefined {
		const { request } = session.summary
		const filter = request.filters[index]
		const panelId = request.panel && this.equipment.resolvedEquipment(request.panel)
		if (request.panel && panelId === undefined) return undefined
		const search = filter.search ?? 'exposure'
		const fixed = search === 'brightness' ? wholeMicroseconds(filter.exposure ?? filter.initialExposure) : panel?.intensity.value
		const { binX, binY, gain, offset, frameFormat } = request.capture
		return { cameraId: session.cameraId, ...(panelId !== undefined && { panelId }), filterName: session.summary.filters[index].name, binX, binY, gain, offset, readoutMode: frameFormat || camera.frameFormat || '', search, ...(fixed !== undefined && { fixed }) }
	}

	// Returns the configuration a filter of a session is trained for (#trainedKey) and what it was trained with, absent when
	// it names none, has not been trained, or the request does not use the trained values.
	#trainedFor(session: Session, devices: SessionDevices, index: number): { readonly key?: TrainedFlatKey; readonly trained?: TrainedFlat } {
		const key = this.#trainedKey(session, devices, index)
		const trained = key && session.summary.request.useTrained !== false ? this.trained?.find(key) : undefined
		return { key, trained }
	}

	// Trains a configuration with what its search found and the level reached, and publishes the change of its camera; a
	// failed write is logged and never fails the session.
	#train(session: Session, key: TrainedFlatKey, found: number, level: number) {
		if (!this.trained) return

		try {
			this.trained.save(key, found, level)
		} catch (error) {
			console.error('The trained flat value could not be saved', error)
			return
		}

		this.listener({ type: 'flatWizard:trained', cameraId: session.cameraId })
	}

	// Puts the filter in place and readies the light: the wheel moves, with the focus offset of the filter when the request
	// has offsets, or the operator confirms (an unattended session takes the filter in place); the panel is set to the
	// brightness of the filter, the first one of a brightness search (trained, the brightness its training found, in the
	// panel's units), and switched on, then settles, or the operator confirms a manual light.
	async #prepare(session: Session, context: OperationContext, { wheel, focuser, panel }: SessionDevices, index: number, trained?: number): Promise<OperationResult<void>> {
		const filter = session.summary.request.filters[index]
		const { name } = session.summary.filters[index]
		let confirmed = false

		if (wheel) {
			this.#update(session, { state: 'movingFilter' })
			const offsets = session.summary.request.focus?.offsets
			const moved = await this.filters.change(context, wheel, filter.slot, focuser && offsets && { focuser, offsets })
			if (!moved.ok) return failedWith(moved, `The wheel did not reach the slot of ${name}`)
		} else if (!session.invocation) {
			const answered = await this.#gate(session, context, 'filter', index)
			if (!answered.ok) return answered
			confirmed = true
		}

		if (!panel) {
			// Without a panel the operator readies the light; a filter step already asked for it.
			if (confirmed) return successfulOperationResult(undefined)
			return await this.#gate(session, context, 'illumination', index)
		}

		this.#update(session, { state: 'settingLight' })
		let changed = false

		const brightness = filter.search === 'brightness' ? initialBrightness(filter, panel, trained) : filter.brightness

		if (brightness !== undefined && panel.intensity.value !== brightness) {
			const set = await this.panels.intensity(context, panel, brightness)
			if (!set.ok) return failedWith(set, 'The flat panel did not apply the brightness')
			changed = true
		}

		if (!panel.enabled) {
			// Recorded before the command, as the cover is: a switch-on stopped or timed out halfway may have lit the panel.
			session.lightOn = true
			const enabled = await this.panels.enable(context, panel)
			if (!enabled.ok) return failedWith(enabled, 'The flat panel light did not switch on')
			changed = true
		}

		this.#patch(session, index, { brightness: panel.intensity.value })

		const { settleTime } = session.summary.request
		if (!changed || settleTime <= 0) return successfulOperationResult(undefined)
		this.#update(session, { state: 'settling' })
		return await abortableDelay(settleTime * 1000, context.signal)
	}

	// Waits for the operator to confirm a manual step, published with a fresh step id.
	async #gate(session: Session, context: OperationContext, kind: FlatWizardPendingStep['kind'], filter: number): Promise<OperationResult<void>> {
		const { signal } = context
		if (signal.aborted) return failedOperationResult(abortReason(signal))

		const stepId = Bun.randomUUIDv7()
		const { promise, resolve } = Promise.withResolvers<OperationResult<void>>()
		const onAbort = () => resolve(failedOperationResult(abortReason(signal)))
		signal.addEventListener('abort', onAbort, { once: true })
		session.gate = { stepId, confirm: () => resolve(successfulOperationResult(undefined)) }
		this.#update(session, { state: kind === 'filter' ? 'waitingForFilter' : 'waitingForIllumination', pending: { stepId, kind, filter } })

		try {
			return await promise
		} finally {
			signal.removeEventListener('abort', onAbort)
			session.gate = undefined
			if (session.summary.pending?.stepId === stepId) this.#update(session, { pending: undefined })
		}
	}

	// Searches the exposure that puts the brightest plane inside the target with trial frames that are never kept.
	// Observed levels carry an unknown pedestal, so a single out-of-target observation is followed by a second
	// distinct exposure (twice or half the first, within the bounds) instead of a proportional guess; the toolkit's
	// estimate then interpolates or fits the response. A clipped trial is no observation and halves the exposure. So
	// does a level above the target that no model explains: a sensor can top out below the storage range, where no
	// sample counts as clipped, so the longer exposures are dropped as saturated rather than failing the search.
	async #calibrate(session: Session, context: OperationContext, { camera, panel }: SessionDevices, index: number, staging: string, initial?: number): Promise<OperationResult<CalibratedFilter>> {
		const { request } = session.summary
		const filter = request.filters[index]
		const { name } = session.summary.filters[index]
		const [minimum, maximum] = [filter.minimumExposure, filter.maximumExposure]
		let observations: FlatExposureObservation[] = []
		const tried: number[] = []
		let exposure = clamp(initial ?? filter.initialExposure, minimum, maximum)
		let plane: FlatPlane | undefined

		for (let trial = 1; ; trial++) {
			if (trial > request.maximumTrials) return failedOperationResult('unexpectedState', `No exposure of ${name} reached the target in ${request.maximumTrials} trial frames`)

			tried.push(exposure)
			this.#patch(session, index, { candidateExposure: exposure, trials: trial })
			const frameFile = `trial-${index + 1}-${trial}.fit`
			const measured = await this.#take(session, context, camera, panel, index, exposure, frameFile, staging, undefined, false)
			await rm(join(staging, frameFile), { force: true })
			if (!measured.ok) return measured

			const { analysis, time, generation, frameId } = measured.value
			if (plane === undefined) {
				plane = brightestPlane(analysis)
				if (plane !== undefined) this.#patch(session, index, { plane })
			}

			const level = plane && planeMedian(analysis, plane)
			const clipped = analysis.planes.some((entry) => entry.clipping.upper?.status === 'present')
			const verdict: FlatWizardVerdict = clipped ? 'clipped' : level === undefined || !(level > 0) ? 'noSignal' : 'usable'
			this.#record(session, { index: generation, frameId, filter: index, kind: 'trial', exposure, ...(panel && { brightness: panel.intensity.value }), time, planes: planeLevels(analysis), level, verdict, reasons: reasonsOf(analysis) })

			let next: number | undefined
			let estimate: FlatExposureEstimate | undefined

			if (verdict === 'clipped') {
				if (exposure <= minimum) return failedOperationResult('unexpectedState', `${name} saturates even at the minimum exposure of ${minimum} s; dim the light`)
				next = Math.max(minimum, exposure / 2)
			} else if (verdict === 'noSignal') {
				return failedOperationResult('unexpectedState', `${name} shows no measurable signal at ${exposure} s`)
			} else {
				observations.push({ exposure, level: level! })
				estimate = estimateFlatExposure({ observations: observations as [FlatExposureObservation, ...FlatExposureObservation[]], levelMode: 'observed', targetRange: filter.targetRange, exposureRange: [minimum, maximum] })

				if (estimate.status === 'accepted') return successfulOperationResult({ exposure, plane: plane!, level: level! })
				if (estimate.status === 'invalid') {
					// A single observation cannot separate the light from the pedestal: a second distinct exposure can.
					if (observations.length > 1 || !estimate.diagnostics.some((diagnostic) => diagnostic.code === 'insufficientSamples')) {
						if (level! <= filter.targetRange[1]) return failedOperationResult('unexpectedState', `The exposure of ${name} cannot be estimated: ${estimate.diagnostics.map((diagnostic) => diagnostic.message).join('; ')}`)
						if (exposure <= minimum) return failedOperationResult('unexpectedState', `${name} saturates even at the minimum exposure of ${minimum} s; dim the light`)
						observations = observations.filter((observation) => observation.exposure <= exposure)
					}

					next = clamp(level! < filter.targetRange[0] ? exposure * 2 : exposure / 2, minimum, maximum)
				} else {
					next = estimate.recommendedExposure
				}
			}

			if (next !== undefined) next = wholeMicroseconds(next)

			if (next === undefined || tried.some((value) => Math.abs(value - next) <= SAME_EXPOSURE * value)) {
				if (estimate?.status === 'belowMinimum') return failedOperationResult('unexpectedState', `${name} is too bright: the target needs less than the minimum exposure of ${minimum} s`)
				if (estimate?.status === 'aboveMaximum') return failedOperationResult('unexpectedState', `${name} is too dim: the target needs more than the maximum exposure of ${maximum} s`)
				return failedOperationResult('unexpectedState', `The exposure search of ${name} stalled at ${exposure} s`)
			}

			exposure = next
		}
	}

	// Searches the brightness of the panel that puts the brightest plane inside the target at the fixed exposure of the
	// filter, with trial frames that are never kept, as #calibrate searches the exposure: an out-of-target first trial is
	// followed by twice or half its brightness, the toolkit's estimate then interpolates or fits the response, a clipped
	// trial halves the brightness, and a level above the target that no model explains drops the brighter trials as
	// saturated. The first trial is at the brightness #prepare set, the trained one when there is one. Every brightness is
	// rounded to the panel's step, and the panel settles after each change; the brightness found stays for the final frames.
	async #calibrateBrightness(session: Session, context: OperationContext, { camera, panel }: SessionDevices, index: number, staging: string): Promise<OperationResult<CalibratedFilter>> {
		const { request } = session.summary
		const filter = request.filters[index]
		const { name } = session.summary.filters[index]
		if (!panel) return failedOperationResult('unexpectedState', `${name} searches the brightness of a flat panel, and the session has none`)
		const exposure = wholeMicroseconds(filter.exposure ?? filter.initialExposure)
		const bounds = brightnessBounds(filter, panel)
		const [minimum, maximum] = bounds
		let observations: FlatBrightnessObservation[] = []
		const tried: number[] = []
		let brightness = panel.intensity.value
		let plane: FlatPlane | undefined

		for (let trial = 1; ; trial++) {
			if (trial > request.maximumTrials) return failedOperationResult('unexpectedState', `No brightness of ${name} reached the target in ${request.maximumTrials} trial frames`)

			if (panel.intensity.value !== brightness) {
				this.#update(session, { state: 'settingLight' })
				const set = await this.panels.intensity(context, panel, brightness)
				if (!set.ok) return failedWith(set, 'The flat panel did not apply the brightness')

				if (request.settleTime > 0) {
					this.#update(session, { state: 'settling' })
					const settled = await abortableDelay(request.settleTime * 1000, context.signal)
					if (!settled.ok) return settled
				}
			}

			// The brightness the panel reports is the one the level answers.
			brightness = panel.intensity.value
			tried.push(brightness)
			this.#patch(session, index, { candidateBrightness: brightness, trials: trial })
			const frameFile = `trial-${index + 1}-${trial}.fit`
			const measured = await this.#take(session, context, camera, panel, index, exposure, frameFile, staging, undefined, false)
			await rm(join(staging, frameFile), { force: true })
			if (!measured.ok) return measured

			const { analysis, time, generation, frameId } = measured.value
			if (plane === undefined) {
				plane = brightestPlane(analysis)
				if (plane !== undefined) this.#patch(session, index, { plane })
			}

			const level = plane && planeMedian(analysis, plane)
			const clipped = analysis.planes.some((entry) => entry.clipping.upper?.status === 'present')
			const verdict: FlatWizardVerdict = clipped ? 'clipped' : level === undefined || !(level > 0) ? 'noSignal' : 'usable'
			this.#record(session, { index: generation, frameId, filter: index, kind: 'trial', exposure, brightness, time, planes: planeLevels(analysis), level, verdict, reasons: reasonsOf(analysis) })

			let next: number | undefined
			let estimate: FlatBrightnessEstimate | undefined

			if (verdict === 'clipped') {
				if (brightness <= minimum) return failedOperationResult('unexpectedState', `${name} saturates even at the minimum brightness of ${minimum}; shorten the exposure`)
				next = roundBrightness(brightness / 2, panel, bounds)
			} else if (verdict === 'noSignal') {
				return failedOperationResult('unexpectedState', `${name} shows no measurable signal at brightness ${brightness}`)
			} else {
				observations.push({ brightness, level: level! })
				estimate = estimateFlatBrightness({ observations: observations as [FlatBrightnessObservation, ...FlatBrightnessObservation[]], levelMode: 'observed', targetRange: filter.targetRange, brightnessRange: bounds, step: brightnessStep(panel) })

				if (estimate.status === 'accepted') return successfulOperationResult({ exposure, plane: plane!, level: level! })
				if (estimate.status === 'invalid') {
					// A single observation cannot separate the light from the pedestal: a second distinct brightness can.
					if (observations.length > 1 || !estimate.diagnostics.some((diagnostic) => diagnostic.code === 'insufficientSamples')) {
						if (level! <= filter.targetRange[1]) return failedOperationResult('unexpectedState', `The brightness of ${name} cannot be estimated: ${estimate.diagnostics.map((diagnostic) => diagnostic.message).join('; ')}`)
						if (brightness <= minimum) return failedOperationResult('unexpectedState', `${name} saturates even at the minimum brightness of ${minimum}; shorten the exposure`)
						observations = observations.filter((observation) => observation.brightness <= brightness)
					}

					next = roundBrightness(level! < filter.targetRange[0] ? brightness * 2 : brightness / 2, panel, bounds)
				} else {
					next = estimate.recommendedBrightness
				}
			}

			if (next === undefined || tried.includes(next)) {
				if (estimate?.status === 'belowMinimum') return failedOperationResult('unexpectedState', `${name} is too bright: the target needs less than the minimum brightness of ${minimum}; shorten the exposure`)
				if (estimate?.status === 'aboveMaximum') return failedOperationResult('unexpectedState', `${name} is too dim: the target needs more than the maximum brightness of ${maximum}; lengthen the exposure`)
				return failedOperationResult('unexpectedState', `The brightness search of ${name} stalled at ${brightness}`)
			}

			brightness = next
		}
	}

	// Takes final frames at the frozen exposure until the requested number was accepted and published, keeping the
	// temporal sample of each published frame. Resolves those samples with their file names.
	async #acquire(session: Session, context: OperationContext, { camera, panel }: SessionDevices, index: number, exposure: number, plane: FlatPlane, directory: string, staging: string): Promise<OperationResult<readonly AcceptedFrame[]>> {
		const { request, cameraName } = session.summary
		const filter = request.filters[index]
		const { name } = session.summary.filters[index]
		const accepted: AcceptedFrame[] = []
		let rejections = 0

		for (let candidate = 1; accepted.length < filter.count; candidate++) {
			if (rejections > request.maximumRejections) return failedOperationResult('unexpectedState', `${rejections} frames of ${name} were rejected or inconclusive; check the light and the target`)

			const frameFile = `final-${index + 1}-${candidate}.fit`
			const staged = join(staging, frameFile)
			const measured = await this.#take(session, context, camera, panel, index, exposure, frameFile, staging, frameFile, true, plane)

			if (!measured.ok) {
				await rm(staged, { force: true })
				return measured
			}

			const { analysis, sample, time, generation, frameId } = measured.value
			const verdict = finalVerdict(analysis)
			const record = { index: generation, frameId, filter: index, kind: 'final', exposure, ...(panel && { brightness: panel.intensity.value }), time, planes: planeLevels(analysis), level: planeMedian(analysis, plane), reasons: reasonsOf(analysis) } as const
			const run = session.summary.filters[index]

			if (verdict !== 'accepted') {
				await rm(staged, { force: true })
				rejections++
				this.#record(session, { ...record, verdict })
				this.#patch(session, index, verdict === 'rejected' ? { rejected: run.rejected + 1 } : { inconclusive: run.inconclusive + 1 })
				continue
			}

			this.#update(session, { state: 'saving' })
			const file = `${frameName(FILENAME_TEMPLATE, { camera: cameraName, type: 'FLAT', time, generation: accepted.length + 1, timeZone: request.timeZone, filter: name })}.fit`

			try {
				// A wheel on another server than the camera's leaves FILTER out of the file; the flat is still grouped by it.
				await publishFrame(staged, join(directory, file), { ...(request.wheel && { filter: name }), ...(request.focalLength !== undefined && { focalLength: request.focalLength }) })
			} catch (error) {
				await rm(staged, { force: true })
				this.#record(session, { ...record, verdict })
				this.#patch(session, index, { saveFailed: run.saveFailed + 1 })
				return failedOperationResult('commandFailed', `Unable to save ${file}: ${Error.isError(error) ? error.message : String(error)}`)
			}

			const { sessionId, camera: device } = session.summary
			this.frames.published({ sessionId, generation, ...device, cameraName, time, frameType: 'FLAT', path: join(directory, file) }, 'flatWizard')
			const rotatorAngle = this.#snoopedRotatorAngle(session)
			this.framePublished({ path: join(directory, file), sessionId, cameraId: session.cameraId, cameraName, filter: name, ...(rotatorAngle !== undefined && { rotatorAngle }) })
			accepted.push({ file, sample: sample! })
			this.#record(session, { ...record, frameId: captureFrameId(sessionId, generation), verdict, file })
			this.#patch(session, index, { accepted: run.accepted + 1, files: [...run.files, file] })
		}

		return successfulOperationResult(accepted)
	}

	// Exposes one frame into the staging directory and measures it in DN. sampled keeps the temporal sample of a
	// final frame; plane, once known, is the plane whose target the frame is checked against.
	async #take(
		session: Session,
		context: OperationContext,
		camera: Camera,
		panel: FlatPanel | undefined,
		index: number,
		exposure: number,
		name: string,
		staging: string,
		id: string | undefined,
		sampled: boolean,
		plane?: FlatPlane,
	): Promise<OperationResult<FlatFrameMeasurement & { readonly time: number; readonly generation: number; readonly frameId?: string }>> {
		const { request } = session.summary
		const filter = request.filters[index]
		const { name: filterLabel } = session.summary.filters[index]
		this.#update(session, { state: 'exposing' })

		const captured = await this.capturer.start(context, camera, this.#captureRequest(session, camera, exposure, staging, name), { clock: SYSTEM_CAMERA_CAPTURE_CLOCK, listener: exposureProgressListener((exposure) => this.#update(session, { exposure })) }).result
		this.#update(session, { exposure: undefined })
		if (!captured.ok) return captured

		const time = captured.value.frames[0]?.exposureStartedAt ?? Date.now()
		const generation = ++session.exposures
		const frameId = await this.#preview(session, join(staging, name), name, generation, time)
		const frame: FlatFrameContext = { id, exposure, timestamp: time, filter: filterLabel, illumination: panel ? { source: panel.name, brightness: panel.intensity.value } : { source: 'manual' }, operatingPoint: operatingPointOf(request.capture, camera) }
		this.#update(session, { state: 'measuring' })

		try {
			const measured = await this.analyzer.measure(join(staging, name), frame, measurementOptions(request, filter, plane), sampled, context.signal)
			return successfulOperationResult({ ...measured, time, generation, frameId })
		} catch (error) {
			if (context.signal.aborted) return failedOperationResult(abortReason(context.signal))
			return failedOperationResult('commandFailed', Error.isError(error) ? error.message : String(error))
		}
	}

	// Decodes a frame from its staging file into the image store and records it as the latest frame of its camera
	// (origin flatWizard, frame id sessionId:generation), previewed only until published() names its final path. The
	// registry owns the closing of the document from then on. Resolves the frame id, or undefined when the frame
	// could not be decoded, which is reported as previewError and never fails the session.
	async #preview(session: Session, path: string, name: string, generation: number, time: number): Promise<string | undefined> {
		const { sessionId, camera: device, cameraName } = session.summary
		const frameId = captureFrameId(sessionId, generation)

		try {
			const info = await this.images.openCapture(await Bun.file(path).bytes(), name, { ...device, frameId, time })
			const bitpix = numericKeyword<number, undefined>(info.header, 'BITPIX', undefined)
			const { width, height, channels, cfa, acquisition } = info
			this.frames.previewed(info, { imageId: info.id, sessionId, ...device, generation, time, frameType: 'FLAT', width, height, channels, cfa, bitpix, acquisition }, cameraName, 'flatWizard')
			if (session.summary.previewError !== undefined) this.#update(session, { previewError: undefined })
			return frameId
		} catch (error) {
			this.#update(session, { previewError: `Unable to decode the frame: ${Error.isError(error) ? error.message : String(error)}` })
			return undefined
		}
	}

	// Returns the mechanical angle the rotator the session snoops reports now, in degrees, or undefined without one connected.
	#snoopedRotatorAngle({ summary }: Session) {
		const rotator = snoopedDevice(this, 'rotator', summary.request.snoop?.rotator)
		return rotator?.connected ? rotator.angle.value : undefined
	}

	// Builds the capture request of one frame: the session's camera settings, a FLAT frame of exposure seconds
	// written as FITS to name inside staging, and the snooped devices.
	#captureRequest(session: Session, camera: Camera, exposure: number, staging: string, name: string): CameraCaptureStart {
		const { capture, snoop, wheel } = session.summary.request
		const snoopWheel = wheel ?? snoop?.wheel

		return {
			...structuredClone(DEFAULT_CAMERA_CAPTURE_START),
			...capture,
			exposureTime: exposure,
			exposureTimeUnit: 'second',
			frameType: 'FLAT',
			exposureMode: 'single',
			count: 1,
			delay: 0,
			autoSave: true,
			autoSubFolderMode: 'off',
			transferFormat: 'FITS',
			compressed: false,
			outputPath: staging,
			outputName: name,
			...snoopedDevices(this, { ...snoop, wheel: snoopWheel }),
		}
	}

	// Switches off the light the session switched on and opens the cover it closed, through the restoring scope of its
	// operation, which still holds them, also while a caller's reservation is drained; a reservation given up for good,
	// a disconnection, or a command that fails leaves the device as it is, reported in cleanupWarning.
	async #restore(session: Session, { panel, cover }: SessionDevices, scope: OperationScope) {
		const warnings: string[] = []

		if (session.lightOn && panel) {
			const disabled = panel.connected ? await settledResult(this.panels.disable(scope, panel)) : undefined
			if (disabled?.ok) session.lightOn = false
			else warnings.push(`The light of ${panel.name} was left on: ${disabled && !disabled.ok ? (disabled.error ?? disabled.reason) : 'the panel was not available'}`)
		}

		if (session.coverClosed && cover) {
			// The light goes off first, so the cover never opens on a lit panel: a light left on keeps the cover closed.
			if (session.lightOn && panel) warnings.push(`The cover ${cover.name} stayed closed because the panel light could not be confirmed off`)
			else {
				const opened = cover.connected ? await settledResult(this.covers.unpark(scope, cover)) : undefined
				if (opened?.ok) session.coverClosed = false
				else warnings.push(`The cover ${cover.name} was left closed: ${opened && !opened.ok ? (opened.error ?? opened.reason) : 'the cover was not available'}`)
			}
		}

		if (warnings.length > 0) this.#update(session, { cleanupWarning: warnings.join(' ') })
	}

	// Records the end of a session, once its operation restored the light and the cover (see #restore) and released the
	// devices, and publishes its outcome.
	#ended(session: Session, result: OperationResult<void>) {
		const filters = session.summary.filters.map((filter) => (filter.state === 'calibrating' || filter.state === 'acquiring' ? { ...filter, state: 'cancelled' as const, candidateExposure: undefined, candidateBrightness: undefined } : filter))
		if (result.ok) this.#update(session, { state: 'completed', filters, pending: undefined, endedAt: Date.now() })
		else if (result.reason === 'aborted') this.#update(session, { state: 'cancelled', filters, pending: undefined, endedAt: Date.now() })
		else this.#update(session, { state: 'failed', filters, pending: undefined, reason: result.reason, ...(result.error !== undefined && { error: result.error }), endedAt: Date.now() })

		const { request, sessionId } = session.summary

		if (request.generateMasters) {
			const directory = flatsDirectory(request, this.capturesDir)
			const groups = filters.filter(({ state }) => state === 'completed').map(({ name, files }) => ({ filter: name, paths: files.map((file) => join(directory, file)) }))
			if (groups.length > 0) this.sessionEnded({ sessionId, groups })
		}

		session.ended.resolve()
	}

	// Marks a filter group as failed, or cancelled when the session was stopped, and returns the failure.
	#failFilter<T>(session: Session, index: number, result: OperationResult<T> & { readonly ok: false }): OperationResult<void> {
		if (result.reason === 'aborted') this.#patch(session, index, { state: 'cancelled', candidateExposure: undefined, candidateBrightness: undefined })
		else this.#patch(session, index, { state: 'failed', candidateExposure: undefined, candidateBrightness: undefined, error: result.error ?? result.reason })
		return result
	}

	// Appends an exposure to the session and publishes it as the latest one.
	#record(session: Session, attempt: FlatWizardAttempt) {
		session.attempts.push(attempt)
		if (session.attempts.length > MAXIMUM_ATTEMPTS) session.attempts.shift()
		this.#update(session, { lastAttempt: attempt })
	}

	// Changes a filter group of a session and publishes the session.
	#patch(session: Session, index: number, patch: Partial<FlatWizardFilterRun>) {
		this.#update(session, { filters: session.summary.filters.map((filter, i) => (i === index ? { ...filter, ...patch } : filter)) })
	}

	// Publishes a changed session with the next revision; a session replaced by a newer one of its camera changes
	// silently.
	#update(session: Session, patch: Partial<FlatWizardSessionSummary>) {
		// A stop request keeps the session stopping until it ended, whatever step was running.
		const state = session.summary.state === 'stopping' && patch.state !== undefined && !TERMINAL_STATES.has(patch.state) ? 'stopping' : (patch.state ?? session.summary.state)
		this.#sessions.replace(session, { ...session.summary, ...patch, state })
	}
}

// Returns the admission of a session: its ids, whether a repeated token answered it, and its end.
function admitted(session: Session, repeated: boolean): FlatWizardAdmitted {
	const { sessionId, operationId } = session.summary
	return { ok: true, sessionId, operationId, repeated, ended: session.ended.promise.then(() => session.summary) }
}

// Returns the step of the brightness of a panel, in its units: the one it reports, or 1.
function brightnessStep(panel: Pick<FlatPanel, 'intensity'>) {
	return panel.intensity.step > 0 ? panel.intensity.step : 1
}

// Returns the brightness a brightness search may use on a panel, in its units: the range of the filter within the panel's,
// never below one step, since no light gives no level to search with.
function brightnessBounds(filter: Pick<FlatWizardFilter, 'brightnessRange'>, panel: Pick<FlatPanel, 'intensity'>): readonly [number, number] {
	const step = brightnessStep(panel)
	const minimum = Math.ceil(Math.max(filter.brightnessRange?.[0] ?? panel.intensity.min, panel.intensity.min, step) / step) * step
	const maximum = Math.floor(Math.min(filter.brightnessRange?.[1] ?? panel.intensity.max, panel.intensity.max) / step) * step
	return [minimum, Math.max(minimum, maximum)]
}

// Returns a brightness rounded to the step of a panel within the bounds of a search, in its units.
function roundBrightness(value: number, panel: Pick<FlatPanel, 'intensity'>, [minimum, maximum]: readonly [number, number]) {
	const step = brightnessStep(panel)
	return clamp(Math.round(value / step) * step, minimum, maximum)
}

// Returns the brightness of the first trial of a brightness search, in the panel's units: the trained brightness when there
// is one, else the brightness of the filter, else the middle of its range, rounded to the panel's step within its bounds.
function initialBrightness(filter: Pick<FlatWizardFilter, 'brightness' | 'brightnessRange'>, panel: Pick<FlatPanel, 'intensity'>, trained?: number) {
	const bounds = brightnessBounds(filter, panel)
	return roundBrightness(trained ?? filter.brightness ?? (bounds[0] + bounds[1]) / 2, panel, bounds)
}

// What the search of a filter found: the exposure of its final frames, in seconds, the plane driving it, and the level its
// accepted trial reached, in DN; a brightness search leaves the brightness it found on the panel.
interface CalibratedFilter {
	readonly exposure: number
	readonly plane: FlatPlane
	readonly level: number
}

// One published final frame of a filter group.
interface AcceptedFrame {
	// Name of the published file.
	readonly file: string
	// Temporal sample of the frame.
	readonly sample: FlatSequenceSample
}

// States after which a session never changes again.
const TERMINAL_STATES: ReadonlySet<FlatWizardState> = new Set(['completed', 'cancelled', 'failed'])

// Single-frame analysis options of a filter group: the clipping and finite-sample checks always, and the target
// of the plane driving the exposure once it is known. Only that plane is held to the target, since the other planes
// of a color flat are dimmer by nature.
export function measurementOptions(request: Pick<FlatWizardRequest, 'effectiveClip'>, filter: Pick<FlatWizardFilter, 'targetRange'>, plane?: FlatPlane): FlatMeasurementOptions {
	return {
		...(request.effectiveClip !== undefined && { effectiveClip: { upper: request.effectiveClip } }),
		criteria: {
			...(plane && { targets: { [plane]: { levelMode: 'observed', range: filter.targetRange } } }),
			maximumClippedFraction: 0,
			maximumNonFiniteFraction: 0,
		},
	}
}

// Classifies a final frame from its checks: any failed check rejects it; it is accepted when the target and the
// finite samples pass and clipping is not present, even when its absence cannot be proven (the analysis then
// reports effectiveClipUnknown); otherwise it is inconclusive.
export function finalVerdict(analysis: FlatAnalysis): 'accepted' | 'rejected' | 'inconclusive' {
	const { target, clipping, finiteSamples } = analysis.assessment
	if (target.status === 'fail' || clipping.status === 'fail' || finiteSamples.status === 'fail') return 'rejected'
	return target.status === 'pass' && finiteSamples.status === 'pass' ? 'accepted' : 'inconclusive'
}

// Returns the name of the filter at a 0-based slot: the name the wheel reports for it or, without a wheel, the name the
// operator gave it; "Filter <slot + 1>" when neither names it.
export function filterName(wheel: Pick<Wheel, 'names'> | undefined, slot: number, name?: string) {
	return (wheel ? wheel.names[slot]?.trim() : name?.trim()) || `Filter ${slot + 1}`
}

// Returns the plane with the highest finite observed median, or undefined when none has one.
export function brightestPlane(analysis: FlatAnalysis): FlatPlane | undefined {
	let best: FlatPlane | undefined
	let level = Number.NEGATIVE_INFINITY

	for (const entry of analysis.planes) {
		const median = entry.observed.median
		if (median !== undefined && Number.isFinite(median) && median > level) {
			best = entry.plane
			level = median
		}
	}

	return best
}

// Returns the observed median of a plane, in DN.
function planeMedian(analysis: FlatAnalysis, plane: FlatPlane) {
	return analysis.planes.find((entry) => entry.plane === plane)?.observed.median
}

// Copies the levels of every plane into the shape published to clients.
function planeLevels(analysis: FlatAnalysis): FlatWizardPlaneLevel[] {
	return analysis.planes.map(({ plane, observed, clipping }) => ({ plane, median: observed.median, upperClipped: clipping.upper?.fraction, upperClipping: clipping.upper?.status ?? 'unknown', nonFinite: observed.nonFinite }))
}

// Returns the diagnostic codes of an analysis, without repetitions.
function reasonsOf(analysis: FlatAnalysis): FlatDiagnosticCode[] {
	return Array.from(new Set([...analysis.assessment.reasons, ...analysis.diagnostics.map((diagnostic) => diagnostic.code)]))
}

// Evaluates the temporal stability of the published frames of a filter group with the options they were measured
// with. Fewer than three frames, or frames the toolkit refuses as one stack, are reported as not evaluated.
function assessSequence(frames: readonly AcceptedFrame[], options: FlatMeasurementOptions): FlatWizardSequenceResult {
	if (frames.length < 3) return { status: 'notEvaluated', reason: 'At least three accepted frames are needed' }

	try {
		const result = finalizeFlatSequence(
			frames.map((frame) => frame.sample),
			{ analysis: options, outlierSigma: SEQUENCE_OUTLIER_SIGMA },
		)
		const outliers = new Set(result.planes.flatMap((plane) => plane.outliers))
		return { status: 'evaluated', verdict: result.assessment.verdict, reasons: result.assessment.reasons, planes: result.planes, outliers: frames.filter((_, index) => outliers.has(index)).map((frame) => frame.file) }
	} catch (error) {
		return { status: 'notEvaluated', reason: Error.isError(error) ? error.message : String(error) }
	}
}

// Attempts to remove the staged copy of a published frame, and the wait between them, in milliseconds: a handle another
// process still holds on Windows, such as an antivirus scan, is usually released within them.
const STAGED_REMOVAL_RETRIES = 5
const STAGED_REMOVAL_DELAY = 200

// Publishes a staged frame under its final path, never replacing an existing file. Without facts, its original bytes:
// a hard link on the same file system, or an exclusive copy where links are unsupported. With facts, such as the filter
// of a flat whose wheel the driver does not snoop, its bytes with the header completed (frameheader.ts), written
// exclusively; the original bytes when the header cannot be completed. The staged file is then removed; resolves whether
// it is gone, since the frame is published once its final file exists, whatever becomes of the staged copy. Throws when
// the final path exists or cannot be written.
export async function publishFrame(staged: string, path: string, facts?: FrameHeaderFacts): Promise<boolean> {
	if (facts && frameHeaderCards(facts).length > 0) {
		await writeFrameExclusively(path, completeFrameHeader(Buffer.from(await Bun.file(staged).arrayBuffer()), facts).parts)
	} else {
		await linkOrCopy(staged, path)
	}

	return await rm(staged, { force: true, maxRetries: STAGED_REMOVAL_RETRIES, retryDelay: STAGED_REMOVAL_DELAY }).then(
		() => true,
		(error: unknown) => {
			console.warn('flat wizard: the staged copy of a published frame could not be removed', staged, error)
			return false
		},
	)
}

// Places the original bytes of a staged file at path, never replacing an existing file: a hard link on the same file
// system, or an exclusive copy where links are unsupported. Throws when path exists or cannot be written.
async function linkOrCopy(staged: string, path: string) {
	try {
		await link(staged, path)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error

		try {
			await copyFile(staged, path, constants.COPYFILE_EXCL)
		} catch (copyError) {
			// An exclusive copy that failed midway must not leave a partial frame behind.
			if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true })
			throw copyError
		}
	}
}

// Returns a failure with a detail meant for people, keeping its reason.
function failedWith(result: OperationResult<unknown> & { readonly ok: false }, message: string) {
	return failedOperationResult(result.reason, result.error ? `${message}: ${result.error}` : message)
}

// Routes of the Flat Wizard sessions.
export function createFlatWizardRoutes(flatWizard: FlatWizardSessions) {
	return {
		'/api/flat-wizard': {
			// The latest Flat Wizard session of every camera, started by any tab.
			GET: () => Response.json(flatWizard.snapshot()),
		},
		'/api/flat-wizard/trained': {
			// Trained flat values of a camera equipment (?camera=).
			GET: (req) => flatWizard.trainedValues(new URL(req.url).searchParams.get('camera') ?? ''),
		},
		'/api/flat-wizard/trained/:trainedId': {
			// Forgets a trained flat value, so its configuration searches again.
			DELETE: (req) => flatWizard.forgetTrained(req.params.trainedId),
		},
		'/api/flat-wizard/:sessionId': {
			// A Flat Wizard session with its latest exposures; 404 when it is not the latest of its camera.
			GET: (req) => flatWizard.session(req.params.sessionId),
		},
		'/api/flat-wizard/:sessionId/continue': {
			// Confirms the manual step a Flat Wizard session waits for.
			POST: async (req) => flatWizard.continue(req.params.sessionId, (await req.json()) as FlatWizardContinueRequest),
		},
		'/api/flat-wizard/:sessionId/stop': {
			// Stops a Flat Wizard session; the exposure in flight is lost and published frames stay.
			POST: (req) => flatWizard.stop(req.params.sessionId),
		},
		'/api/connections/:id/cameras/:deviceId/flat-wizard': {
			// Starts a Flat Wizard session with this camera; progress arrives as flatWizard:updated events.
			POST: async (req) => flatWizard.start(req.params.id, req.params.deviceId, (await req.json()) as FlatWizardRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
