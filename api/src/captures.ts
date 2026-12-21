import { readdir } from 'fs/promises'
import { basename, join } from 'path'
import { formatTemporal, nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { type Camera, type CameraTransferFormat, CLIENT, type Client, type PierSide } from 'nebulosa/src/devices/indi/device'
import { type FailedOperationResult, failedOperationResult, type OperationFailureReason, type OperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceReservation, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { numericKeyword } from 'nebulosa/src/io/formats/fits/util'
import type { Angle } from 'nebulosa/src/math/units/angle'
import { type CameraCaptureHandle, type CameraCaptureSuspension, CameraCapturer, type CameraCapturerFrameGate, type CameraFrameGate, type CameraFramePathRequest, type CameraFramePreparation, writeFrameExclusively } from 'nebulosa/src/observation/capture/capture'
import type { CameraCaptureListener } from 'nebulosa/src/observation/capture/reporter'
import { type CameraCaptureEvent, type CameraCaptureStart, type CameraCaptureTime, DEFAULT_CAMERA_CAPTURE_START } from 'nebulosa/src/observation/capture/types'
import type { CaptureFilter, CaptureFilterErrorCode, CaptureFilterPlan, CaptureFilterProgress, CaptureFilters } from './capturefilter'
import type { CaptureFrameRegistry, FrameCaptureInput, FrameOptics } from './captureframes'
import { type CommandErrorCode, type CommandRefusal, type CommandRequest, type DeviceContext, findDevice, refusal, refusalResponse } from './commands'
import type { CaptureDarkFilter, CaptureDarkFilterErrorCode, CaptureDarkFilterLoan, CaptureDarkFilterPlan, CaptureDarkFilterProgress, CaptureDarkFilters } from './darkfilter'
import { DEFAULT_DATA_DIRECTORY } from './database'
import type { DeviceRegistry } from './devices'
import { type CaptureDither, type CaptureDitherErrorCode, type CaptureDitherLoan, type CaptureDitherPlan, type CaptureDithering, ditherBoundary } from './dithering'
import { slotName } from './focusoffsets'
import { completeFrameHeader, type FrameHeaderFacts, frameHeaderFacts } from './frameheader'
import { errorResponse } from './http'
import type { Binning, ImageAcquisition, ImageInfo, ImageStore } from './images'
import { type OperationDevice, type OperationRegistry, type ResourceLoan, settledResult, type ToolInvocation } from './operations'

// Camera Capture service: single, fixed-count, and loop acquisitions of one camera, run on the server through
// the toolkit's CameraCapturer under the process-wide operation registry, so the camera stays held for the
// whole capture (inter-frame delays included) and no other operation can expose it meanwhile. A capture is
// addressed by the exact connection and device ids of the camera, never by a role, and belongs to the
// server: tabs only start, stop, abort, and observe it, through the routes and the capture:updated and
// capture:frame events, and the snapshot of GET /api/captures after any reconnect.
//
// The delay is the wait between the end of one frame (exposure, transfer, decoding, and the confirmed write
// when saving) and the start of the next, never a cadence: there is none before the first frame or after the
// last, and stopping during it ends the capture at once. With Preview + Save each frame is written as the
// bytes the driver sent, under the configured directory and filename template, by an exclusive write that
// never replaces a file; the saved count rises only once the write completed, and a failed write ends the
// capture. Every frame is also decoded into the image store as its own capture document, independently of
// the write, and recorded in the capture frame registry (captureframes.ts), which keeps the latest frame of each
// camera open and closes the previous one unless the Images workspace holds it. Decoding never delays the
// capture: while a frame of a camera is being decoded, only the newest of the frames arriving meanwhile is
// kept for decoding next, so a fast loop previews fewer frames than it saves. Exposure and delay times are
// in seconds in requests and microseconds in progress. The mount, focuser, filter wheel and rotator a request
// names, each by its own connection and device ids, are snooped into the frame headers, never acquired; a header
// composed by the toolkit (Alpaca) reads them on any connection, while an INDI driver only snoops devices of its own
// server. The filter, pier side, and rotator a frame record keeps are read from those devices wherever they are, never
// from the header. A filename template may
// place frames in folders under the directory and name them by the request's object, the snooped filter and pier side, the
// exposure, gain, and sensor temperature; a frame number another file already has moves the numbering past the highest
// number of its folder. The object names the frame in its record, never in the file.
//
// A fixed or loop LIGHT capture may dither between its frames (dithering.ts): the capture keeps the cadence, dithering
// before the frame that follows each `everyFrames` frames taken, after the delay and never before the first frame or
// after the last, and the dithering service runs each dither with the method of the request. The dither phase is
// published, a failed dither ends the capture, and the capture ends only once its dithers gave back what they held.
//
// A DARK or BIAS capture may block the light with the dark filter of the Equipment Setup (darkfilter.ts): the wheel is
// reserved from the admission, moves to the opaque slot before the first frame, is checked before every exposure and after
// each frame, and goes back to the slot it found once the capture ended. A wheel that left the slot before a frame moves
// back once, then fails the capture; a frame that ended with the wheel away from it fails the capture. A failed restore is
// published with the outcome and never fails a capture that succeeded. The focuser is never moved.
//
// A LIGHT or FLAT capture may name the filter its frames are taken through (capturefilter.ts): the wheel is reserved from
// the admission, changes to the filter before the first frame with the focus offsets of the request, and stays there once
// the capture ended. The change is published as it runs, and one that fails ends the capture before any exposure.
//
// A capture never analyzes or solves its frames itself: star detection and plate solving are run on demand on the frames the
// Images workspace shows, Auto Focus measures its own frames, and Frame Metrics measures the light frames of a capture that
// asks for it, as a frame sink.
//
// Every start carries a token the tab generates for it, so a repeated request answers the session it started instead of
// exposing again. A capture is stopped or aborted by its session id, so a late command never reaches the session that
// replaced it. A service composing tools inside the process admits a capture (admit) under the ToolInvocation of the
// reservation it holds, may hold each next frame back with a gate of its own, and awaits the final session of the exact
// capture it admitted, which stays known after a newer session of the camera replaced it.
//
// The gates other services add to every frame of the capturer (gateFrames), such as the dome-ready gate, answer last for a
// frame of a capture of this service, after its frame sinks, dither, dark filter and caller's gate, so the minutes those
// take never leave a dome turning when the exposure starts; the frames of the tools that take their own pass them first.
// A LIGHT capture whose snooped mount the Mount Limits stopped at a limit fails before its next frame, rather than saving
// trailed frames.
//
// A capture started by a tab can be paused between two frames by a tool of the process that needs its camera, such as the
// Meridian Flip Executor (suspendForMotion): the pause takes effect after the frame in flight was exposed, received and
// written, before the next frame's gate and dither, and lends the camera, the reservation of its mount dithers, and the
// filter wheel it holds for its dark filter or its filter, to the tool's reservation. The session keeps its id, counters, file sequence and dither cadence, publishes the paused phase,
// counts none of the borrower's frames, and goes on from its next frame when the tool resumes it. A tool that cannot let
// it go on releases it instead: the capture takes its camera back and stays paused until the operator resumes it (the
// resume route) or stops it.

// Directory saved frames go into when a request names none, and the published path of previewed frames.
export const DEFAULT_CAPTURES_DIR = join(DEFAULT_DATA_DIRECTORY, 'captures')

// Filename template of saved frames when a request names none.
export const DEFAULT_FILENAME_TEMPLATE = '{date}_{time}_{camera}_{type}_{seq}'

// Time allowed for the payload of a frame to arrive, in milliseconds: after the requested exposure for the
// exposure completion and BLOB rendezvous, and after a stop for the exposure to report it is no longer Busy.
// INDI delivers in order, so a stop's answer arrives only after the BLOB in transit, which for a 93.5 MB
// unbinned ASI294MM Pro frame (124.8 MB in base64) took about 130 s over a 1.2 MB/s network link. Ten
// minutes covers such a frame down to about 0.2 MB/s; a frame that is really lost fails only after it.
const FRAME_TRANSFER_TIMEOUT = 600000

// What a capture does with its frames: preview and write each one to a file of the server, or only preview it.
export type CaptureOutputMode = 'preview-save' | 'preview-only'

// Payload format a frame is transferred and saved in; NATIVE payloads cannot be decoded or saved as frames.
export type CaptureFormat = Exclude<CameraTransferFormat, 'NATIVE'>

// Destination of the frames of a capture.
export interface CaptureOutput {
	// Whether frames are saved as well as previewed.
	readonly mode: CaptureOutputMode
	// Absolute directory of the server saved frames go into; DEFAULT_CAPTURES_DIR when absent.
	readonly directory?: string
	// Name of each saved frame without its extension, with the placeholders {camera}, {type}, {date}
	// (YYYY-MM-DD), {time} (HH-mm-ss-SSS), {night} (YYYY-MM-DD, the local date of the evening the night started on: the
	// date 12 hours before), and {seq} (the frame number, from 0001, after the numbers files already have), the date, time,
	// and night in the zone of timeZone at the moment the exposure is commanded; {object} (the request's
	// object), {filter} (the slot of the snooped wheel), {exposure} (such as 300s), {gain}, {temperature} (the sensor's,
	// such as -10C), and {pierSide} (EAST or WEST of the snooped mount), empty when unknown. Each `/` starts a folder under
	// the directory; DEFAULT_FILENAME_TEMPLATE when absent.
	readonly filenameTemplate?: string
	// IANA time zone of the place observed, which names {date}, {time}, and {night}; the server's own zone when absent.
	readonly timeZone?: string
	// Format the driver transfers and the frame is saved in.
	readonly format: CaptureFormat
}

// Camera settings and acquisition of a capture, the toolkit's request fields with the exposure in seconds.
// Gain, offset, binning, subframe, and readout mode a camera does not support are left unchanged.
export type CaptureSettings = Pick<CameraCaptureStart, 'exposureMode' | 'count' | 'delay' | 'exposureTime' | 'frameType' | 'gain' | 'offset' | 'binX' | 'binY' | 'subframe' | 'x' | 'y' | 'width' | 'height' | 'frameFormat'>

// Devices whose state the driver of a camera stamps into the frame headers, by exact device id on the connection of
// the camera. A device that is absent, or an id the connection does not have, is not snooped.
export interface CaptureSnoop {
	// Mount, on its own connection.
	readonly mount?: OperationDevice
	// Focuser, on its own connection.
	readonly focuser?: OperationDevice
	// Filter wheel, on its own connection.
	readonly wheel?: OperationDevice
	// Rotator, on its own connection.
	readonly rotator?: OperationDevice
}

// Request of a capture, as its session keeps it. exposureTime and delay are in seconds.
// Field the LIGHT frames of a capture are meant for, as whoever started the capture named it: what each frame records of
// where it was meant to point, never measured, and never the coordinates the mount reports, which carry its pointing error.
export interface CaptureAim {
	// ICRS (J2000) center, in radians: right ascension in [0, 2π), declination in [−π/2, π/2].
	readonly rightAscension: Angle
	readonly declination: Angle
	// Position angle of the image top, ICRS, from north through east, in radians, [0, 2π); absent when none was meant.
	readonly positionAngle?: Angle
	// Whether θ and θ + π frame the same field; present only with positionAngle.
	readonly flipEquivalent?: boolean
	// Who named it: a run of the Sequencer, from the target of its plan, or the operator.
	readonly source: 'sequencer' | 'operator'
}

export interface CaptureRequest extends CaptureSettings {
	// Destination of the frames.
	readonly output: CaptureOutput
	// Name of what the frames are of, such as a target; it fills {object}, is recorded with each frame, and is written into
	// the saved file as OBJECT, replacing the driver's (frameheader.ts). Absent names nothing.
	readonly object?: string
	// Whether Frame Metrics measures the LIGHT frames (framemetrics.ts); absent or false measures nothing.
	readonly measure?: boolean
	// Devices snooped into the frame headers; absent snoops none.
	readonly snoop?: CaptureSnoop
	// Automatic dither between the frames of a fixed or loop LIGHT capture (see dithering.ts); absent, or on a single
	// exposure or another frame type, the capture never dithers.
	readonly dither?: CaptureDither
	// Opaque slot of the setup's Filter Wheel a DARK or BIAS capture blocks the light with (see darkfilter.ts); refused with
	// another frame type. Absent, the capture leaves the wheel alone.
	readonly darkFilter?: CaptureDarkFilter
	// Filter the frames are taken through, changed to before the first frame with the focus offsets of the setup (see
	// capturefilter.ts); refused with DARK or BIAS, whose light the dark filter blocks, and together with darkFilter. Absent,
	// the capture leaves the wheel alone.
	readonly filter?: CaptureFilter
	// Field the frames are meant for, recorded with each LIGHT frame; a frame of another type records none. Absent records
	// none.
	readonly aim?: CaptureAim
	// Effective focal length of the telescope the camera images through, focal multiplier included, in millimeters, > 0;
	// recorded with each frame, with the pixel size of the camera, as its optics. Absent records no optics.
	readonly focalLength?: number
}

// Body of POST /api/connections/:id/cameras/:deviceId/capture: a capture request and the token of the request.
export interface CaptureStartRequest extends CaptureRequest, CommandRequest {}

// Body of POST /api/connections/:id/cameras/:deviceId/capture/stop and .../abort: the session to stop or abort.
export interface CaptureControlRequest {
	// Id of the capture session, which must be the running session of the camera.
	readonly sessionId: string
}

// Options of a capture admitted inside the process.
export interface CaptureAdmissionOptions {
	// Reservation the capture runs inside; absent, the camera must be available, as for a manual capture.
	readonly invocation?: ToolInvocation
	// Awaited before each frame is prepared, after the gate of the frame sink, never before the exposure in flight. It
	// receives the generation the frame opens and a signal aborted by a stop, an abort, or a failure, and must settle when
	// it aborts. Resolving undefined lets the frame go; a failure, or a rejection (commandFailed), ends the capture with it.
	readonly beforeFrame?: CameraFrameGate
}

// Capture admitted inside the process: its identity, its start, and its end.
export interface CaptureAdmitted {
	readonly ok: true
	// Id of the capture session, repeated by its capture events.
	readonly sessionId: string
	// Id of the operation holding the camera, repeated by its operation:updated events.
	readonly operationId: string
	// Whether the token had already started the capture, which this request did not start again.
	readonly repeated: boolean
	// Settles once the camera was configured and the first exposure was dispatched, or with why it was not.
	readonly started: Promise<OperationResult<void>>
	// Final session once the capture ended and its cleanup released the camera: phase completed or stopped (with
	// Preview + Save, saved equals captured, since a failed write fails the capture), aborted, or failed with its
	// reason and error. Never rejects.
	readonly ended: Promise<CaptureSession>
}

// Outcome of asking for a capture inside the process: the capture admitted, or why it was refused, the refusals of the
// dither, dark filter, and filter preflights included.
export type CaptureAdmission = CaptureAdmitted | CommandRefusal<CommandErrorCode | CaptureDitherErrorCode | CaptureDarkFilterErrorCode | CaptureFilterErrorCode>

// Tool of the process asking to pause a capture (see CameraCaptures.suspendForMotion). Never serialized.
export interface CaptureSuspensionRequester {
	// Identity of the request: the same id asking again gets the same answer, any other is refused while one is pending.
	readonly id: string
	// Name of the tool, meant for people.
	readonly holder: string
	// Reservation the camera, and the dither reservation of the capture, are lent to.
	readonly reservation: ResourceReservation
}

// Paused capture as the tool that paused it holds it. Never serialized: only that tool can resume or release it.
export interface CaptureSuspensionHandle {
	// Id of the paused capture session.
	readonly sessionId: string
	// Frames dispatched before the pause; the next frame opens generation + 1.
	readonly generation: number
	// Final session once the capture ended, however it ended; never rejects.
	readonly ended: Promise<CaptureSession>
	// Takes the camera and the dither reservation back from the tool's reservation, still paused, at once: busy while an
	// operation of the tool still holds one of them, ended once the capture ended, or once a revocation of the tool's
	// reservation took what the capture lent it, which ends the capture failed.
	readonly reclaim: () => 'reclaimed' | 'busy' | 'ended'
	// Takes everything back and lets the capture go on with its next frame; busy or ended as reclaim. Once resumed, the
	// handle does nothing more.
	readonly resume: () => 'resumed' | 'busy' | 'ended'
	// Takes everything back and leaves the capture paused, for the operator to resume or stop; ended as reclaim. Busy when
	// the camera or the dither reservation cannot be taken back now: the capture is left to the operator all the same, and
	// the resume route takes them back once it can.
	readonly release: () => 'released' | 'busy' | 'ended'
}

// Outcome of asking to pause a capture: paused, with the handle; ended before reaching a frame boundary, with its final
// session; withdrawn, when the signal aborted before the boundary and the capture goes on; or refused.
export type CaptureSuspensionAdmission = { readonly status: 'suspended'; readonly handle: CaptureSuspensionHandle } | { readonly status: 'captureEnded'; readonly session: CaptureSession } | { readonly status: 'withdrawn' } | CommandRefusal<'notFound' | 'busy' | 'unsupported' | 'deviceError'>

// Pause of a capture as its session publishes it: requested while it waits for the frame boundary, suspended while a tool
// holds the camera, released once the tool gave it back and the capture waits for the operator.
export interface CaptureSuspensionState {
	// Tool that asked for the pause, meant for people.
	readonly holder: string
	// Where the pause stands.
	readonly state: 'requested' | 'suspended' | 'released'
}

// Response of an accepted capture.
export interface CaptureStartResponse {
	// Id of the capture session, repeated by its capture events.
	readonly sessionId: string
	// Id of the operation holding the camera, repeated by its operation:updated events.
	readonly operationId: string
}

// What a capture is doing, as far as the camera and the service report it:
// - starting: the capture is acquiring the camera and applying its settings.
// - exposing: an exposure was commanded or is running.
// - reading: the exposure finished and its frame is being transferred and decoded.
// - saving: the frame is being written to its file.
// - waiting: the delay before the next frame is running.
// - dithering: a dither before the next frame is moving the mount or the guide lock, or waiting for its settle.
// - paused: the capture is paused between two frames (see CaptureSession.suspension).
// - completed: every requested frame was taken.
// - stopped: the capture was stopped and ended after its last frame.
// - aborted: the capture was aborted; the exposure in flight was lost.
// - failed: the capture ended because of an error, given in reason and error.
export type CapturePhase = 'starting' | 'exposing' | 'reading' | 'saving' | 'waiting' | 'dithering' | 'paused' | 'completed' | 'stopped' | 'aborted' | 'failed'

// Dithers of a capture that dithers, as its session publishes them.
export interface CaptureDitherProgress {
	// Dithers that settled.
	readonly completed: number
	// Whether the dither running waits for its mechanical settle; a guided settle is shown by its guiding session.
	readonly settling: boolean
	// Why the latest dither failed, which ended the capture; absent while none failed.
	readonly error?: string
}

// State of the write of a saved frame's file, independent of the capture's outcome:
// - saving: the write has not completed yet.
// - saved: the file was completely written.
// - failed: the write failed, which also ends the capture.
export type CaptureFileState = 'saving' | 'saved' | 'failed'

// Frame of a capture that was decoded into the image store.
export interface CaptureFrame {
	// Id of the capture document of the frame in the image store.
	readonly imageId: string
	// Id of the capture session that took it.
	readonly sessionId: string
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Frame number within the session, from 1.
	readonly generation: number
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Absolute path of the file the frame is saved to; absent when it is only previewed.
	readonly path?: string
	// State of the write of the frame's file; absent when the frame is only previewed.
	readonly file?: CaptureFileState
	// Frame type the capture requested.
	readonly frameType: CaptureSettings['frameType']
	// Width of the image, in pixels.
	readonly width: number
	// Height of the image, in pixels.
	readonly height: number
	// Number of channels: 1 for grayscale or a raw CFA mosaic, 3 for RGB.
	readonly channels: number
	// CFA pattern at the image origin of a mono CFA mosaic (ImageInfo cfa); absent otherwise.
	readonly cfa?: ImageInfo['cfa']
	// FITS BITPIX of the frame: 8, 16, or 32 for integers, -32 or -64 for floats; absent when not reported.
	readonly bitpix?: number
	// Acquisition data the driver wrote into the frame's header.
	readonly acquisition: ImageAcquisition
	// Optics the frame was taken through: the focal length its request names with the pixel size the camera reports
	// (frameOptics); absent when its request names no focal length, or for a frame of another operation.
	readonly optics?: FrameOptics
	// Binning its request asked for, which a header may not name; absent for a frame of another operation.
	readonly binning?: Binning
}

// State of a capture session as published to clients. It stays listed after it ends, until the next capture
// of the same camera replaces it, so its outcome can still be shown.
export interface CaptureSession {
	// Id of the capture session.
	readonly sessionId: string
	// Id of the operation holding the camera.
	readonly operationId: string
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Driver-reported camera name.
	readonly cameraName: string
	// Request the session runs, as received; it never changes while the session runs.
	readonly request: CaptureRequest
	// What the capture is doing, or how it ended.
	readonly phase: CapturePhase
	// Whether a stop was requested: the capture ends after the exposure in flight.
	readonly stopping: boolean
	// Frames taken and decoded, whether or not they were saved.
	readonly captured: number
	// Frames whose file was completely written.
	readonly saved: number
	// Frames requested; absent for a loop.
	readonly count?: number
	// Progress of the current exposure, in microseconds; absent when the driver reported none.
	readonly exposure?: CameraCaptureTime
	// Progress of the current delay, in microseconds; absent while not waiting, and for delays under 1 s.
	readonly delay?: CameraCaptureTime
	// Instant the capture started, Unix milliseconds (UTC).
	readonly startedAt: number
	// Instant the capture ended, Unix milliseconds (UTC); absent while it runs.
	readonly endedAt?: number
	// Why the capture failed or was aborted; present only when the phase is failed or aborted.
	readonly reason?: OperationFailureReason
	// Human-readable detail of the failure, when there is one.
	readonly error?: string
	// Why the latest frame could not be previewed; cleared by the next previewed frame.
	readonly previewError?: string
	// Dithers of the capture; absent when it does not dither.
	readonly dither?: CaptureDitherProgress
	// Dark filter of the capture; absent when it leaves the wheel alone.
	readonly darkFilter?: CaptureDarkFilterProgress
	// Filter of the capture; absent when it leaves the wheel alone.
	readonly filter?: CaptureFilterProgress
	// Pause asked by a tool of the process; absent when none was asked or the capture went on.
	readonly suspension?: CaptureSuspensionState
}

// Snapshot of GET /api/captures: the latest session and the latest previewed frame of each camera.
export interface CaptureSnapshot {
	// Latest session of each camera, running or ended.
	readonly sessions: readonly CaptureSession[]
	// Latest previewed frame of each camera.
	readonly frames: readonly CaptureFrame[]
}

// Notification published when a capture session changes, and when a frame is previewed or saved.
export type CaptureEvent = { readonly type: 'capture:updated'; readonly session: CaptureSession } | { readonly type: 'capture:frame'; readonly frame: CaptureFrame }

// Receiver of capture events.
export type CaptureListener = (event: CaptureEvent) => void

// LIGHT frame of a capture session as a frame sink receives it, once per frame whatever the preview keeps.
export interface CapturedFrame {
	// Identity of the frame, unique across captures: the capture session id and the frame generation.
	readonly frameId: string
	// Id of the capture session that took it.
	readonly sessionId: string
	// Frame number within the session, from 1.
	readonly generation: number
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Driver-reported camera name.
	readonly cameraName: string
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Request of the session, as received; it never changes while the session runs.
	readonly request: CaptureRequest
}

// Consumer of every LIGHT frame of the capture sessions, such as Live Stacking and Frame Metrics, fed from the decoded
// frames before the lossy preview and from the confirmed writes. It never commands the camera. Every call is
// synchronous, but the gate, and none may throw into the capture: a throwing sink is ignored for that call.
export interface CaptureFrameSink {
	// Whether the frames of a camera taken for request are wanted now; asked for each LIGHT frame as it is decoded, before
	// the bytes of a preview-only frame are copied for the sink.
	readonly wants: (connectionId: string, deviceId: string, request: CaptureRequest) => boolean
	// A wanted frame was decoded. Preview-only frames carry bytes, a copy the sink owns; a saved frame carries none,
	// and its file follows with saved or saveFailed once its write completed.
	readonly captured: (frame: CapturedFrame, bytes?: Uint8Array<ArrayBuffer>) => void
	// The file of a saved LIGHT frame was completely written at path.
	readonly saved: (frameId: string, path: string) => void
	// The write of a saved LIGHT frame failed; the capture fails with it.
	readonly saveFailed: (frameId: string) => void
	// Awaited before each frame of a capture is prepared, so the sink can hold the next exposure back while it
	// cannot take another frame; never the exposure in flight. It must settle when signal aborts (stop, abort,
	// failure of the capture) and its result, or a rejection, never ends the capture.
	readonly gate: (connectionId: string, deviceId: string, signal: AbortSignal) => Promise<void> | undefined
	// A capture session ended, however it ended; no frame of it arrives afterwards.
	readonly captureEnded: (sessionId: string, connectionId: string, deviceId: string) => void
}

// Frames of a session remembered behind the newest one, so a loop keeps a bounded record. Only the newest
// frame waits for preview, so a frame being decoded is at most a few generations old.
const FRAME_HISTORY = 8

// What the service knows of one frame of a running session.
interface FrameRecord {
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// What the capture used for the frame, recorded when its file was named; absent when it saves nothing.
	capture?: FrameCaptureInput
	// What the frame's header states, read when its file was named and completed into its bytes when written; absent
	// when it saves nothing.
	readonly header?: FrameHeaderFacts
	// File the frame is saved to, when saving.
	readonly path?: string
	// State of the write of that file, when saving.
	file?: CaptureFileState
}

// Frame of a running session waiting to be decoded, or being decoded.
interface PendingFrame {
	// Copy of the frame bytes, owned by the service until they are transferred to the image worker.
	readonly bytes: Uint8Array<ArrayBuffer>
	// Frame number within the session.
	readonly generation: number
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// File the frame is saved to, when saving.
	readonly path?: string
}

// Capture of one camera, with what the service needs to follow it while it runs and to answer it once it ended.
interface ActiveCapture {
	// Published state, replaced on every change.
	session: CaptureSession
	// Interruptions of the toolkit capture, once it started.
	handle?: Pick<CameraCaptureHandle, 'stop' | 'cancel' | 'suspend'>
	// Admission answered to the request that started it, once it started.
	admitted?: CaptureAdmitted
	// Resolved with the final session once the capture ended.
	readonly ended: PromiseWithResolvers<CaptureSession>
	// Gate of the caller that admitted it, awaited before each frame after the gate of the frame sink and the dither.
	readonly beforeFrame?: CameraFrameGate
	// Token the capture was started with, which names each of its dithers.
	readonly token: string
	// Dithers of the capture, when its request asks for them.
	readonly dither?: CaptureDitherPlan
	// Dark filter of the capture, when its request asks for it.
	readonly darkFilter?: CaptureDarkFilterPlan
	// Why a frame ended with the wheel away from the dark filter, which fails the capture.
	darkFault?: string
	// Filter of the capture, when its request names one.
	readonly filter?: CaptureFilterPlan
	// Camera taking the frames.
	readonly camera: Camera
	// Latest frames of the session, by generation; older ones are forgotten (see FRAME_HISTORY).
	readonly frames: Map<number, FrameRecord>
	// Generation of the exposure currently open.
	generation: number
	// Numbers the session's file names skipped because files of other sessions already had them, added to each generation,
	// so the frames of a session keep counting after the files already in their folder.
	fileOffset: number
	// Reservation the capture was admitted under; such a capture already belongs to a tool and is never paused for another.
	readonly invocation?: ToolInvocation
	// Generation whose boundary dither already settled, so a gate run again for the same frame after a pause never dithers
	// twice.
	ditheredGeneration?: number
	// Pause a tool asked for, while it is pending or effective.
	suspension?: Suspension
	// Whether its toolkit capture ended, so frames of the camera are no longer its own while it gives back what it held.
	closed?: boolean
	// Why a revocation that took what the capture lent while paused ended it, which fails the capture.
	revoked?: string
}

// Mount Limits as a capture asks them: the limit a mount was stopped at, while it still does not track.
export interface CaptureMountLimits {
	// Returns the limit the mount with deviceId of the connection connectionId was stopped at, as a phrase, while it stays
	// stopped; undefined otherwise.
	readonly stoppedAt: (connectionId: string, deviceId: string) => string | undefined
}

// Pause of a capture, from its request to its resumption.
interface Suspension {
	// Tool that asked for it.
	readonly requester: CaptureSuspensionRequester
	// Answer to the request, shared by a repeated request of the same tool.
	readonly admission: Promise<CaptureSuspensionAdmission>
	// Paused toolkit capture, once the pause took effect.
	paused?: CameraCaptureSuspension
	// What the dither reservation lent to the tool, while it is lent.
	loan?: CaptureDitherLoan
	// What the dark filter reservation lent to the tool, while it is lent.
	darkLoan?: CaptureDarkFilterLoan
	// What the filter reservation lent to the tool, while it is lent.
	filterLoan?: ResourceLoan
	// Whether the camera is lent to the tool, so frames the capturer publishes are the tool's, not this capture's.
	lent: boolean
}

// Preview state of one camera: the frame shown, and decoding in progress.
interface CameraPreview {
	// Latest previewed frame.
	frame?: CaptureFrame
	// Whether a frame is being decoded.
	decoding: boolean
	// Frame received while decoding, decoded next; a newer one replaces it.
	next?: PendingFrame & { readonly session: ActiveCapture }
}

// Characters no file name may contain on some supported platform, besides the control characters.
const FORBIDDEN_FILE_NAME_CHARACTERS: ReadonlySet<string> = new Set(['\\', '/', '<', '>', ':', '"', '|', '?', '*'])

// Device names Windows reserves, in any case, alone or before an extension: no file or folder can be named so there.
const RESERVED_FILE_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?=\.|$)/i

// Replaces the characters a file name cannot contain on any platform (separators, control characters, and
// the ones Windows forbids) with `_`, drops trailing dots and spaces, which Windows strips, and appends `_` to a stem
// Windows reserves for a device, such as AUX or nul.fits.
export function sanitizeFileName(name: string) {
	let sanitized = ''
	for (const character of name) sanitized += character.charCodeAt(0) < 32 || FORBIDDEN_FILE_NAME_CHARACTERS.has(character) ? '_' : character
	return sanitized.replace(/[. ]+$/, '').replace(RESERVED_FILE_NAME, '$1_')
}

// Fields a filename template is filled with. An optional field that is absent fills its placeholder with nothing.
export interface FrameNameFields {
	// Camera name.
	readonly camera: string
	// Frame type, such as LIGHT.
	readonly type: string
	// Instant the exposure is commanded, Unix milliseconds (UTC).
	readonly time: number
	// Number of the frame's file, from 1.
	readonly generation: number
	// IANA time zone the date, time, and night are named in; the server's own zone when absent.
	readonly timeZone?: string
	// Name of what the frames are of, as the request gives it.
	readonly object?: string
	// Name of the filter in front of the sensor.
	readonly filter?: string
	// Exposure time, in seconds.
	readonly exposure?: number
	// Gain, in the driver's units.
	readonly gain?: number
	// Sensor temperature, in degrees Celsius.
	readonly temperature?: number
	// Side of the pier the mount points from.
	readonly pierSide?: PierSide
}

// Placeholder of the frame number in a filename template, also what it is filled with when the names a template gives are
// matched against the files of a folder (see lastFrameNumber).
const SEQ = '{seq}'

// Whether a filename template numbers its frames, so a name taken by another file can move on to the next number.
export function numbersFrames(template: string) {
	return template.includes(SEQ)
}

// Fills a filename template with a frame's fields (see CaptureOutput for the placeholders) and returns the relative path
// of the frame without its extension: each part of the template separated by `/` is filled and sanitized on its own, so a
// value never adds a folder, and a part left empty, `.`, or `..` is dropped, so the path never leaves its directory. An
// unknown placeholder is kept as written. The file name is `frame` when nothing usable is left of the last part.
export function frameName(template: string, fields: FrameNameFields) {
	return fillFrameName(template, fields, String(fields.generation).padStart(4, '0'))
}

// Returns the highest frame number the files and folders under directory already have where template, filled with fields,
// numbers its frames: the part of the template that holds {seq} first is matched against the entries of its folder, with
// extension after the file name. 0 when the template numbers nothing, no entry matches, or the folder is missing.
export async function lastFrameNumber(directory: string, template: string, fields: Omit<FrameNameFields, 'generation'>, extension: string) {
	const parts = `${fillFrameName(template, fields, SEQ)}.${extension}`.split('/')
	const index = parts.findIndex((part) => part.includes(SEQ))
	if (index < 0) return 0

	// A number repeated in the same part is the same number.
	const [head, ...tail] = parts[index].split(SEQ).map((text) => RegExp.escape(text))
	const pattern = new RegExp(`^${head}(\\d+)${tail.join('\\1')}$`)
	const entries = await readdir(join(directory, ...parts.slice(0, index))).catch(() => [])
	let last = 0

	for (const entry of entries) {
		const matched = pattern.exec(entry)
		if (matched) last = Math.max(last, Number(matched[1]))
	}

	return last
}

// Fills a filename template as frameName does, with seq in place of {seq}.
function fillFrameName(template: string, { camera, type, time, timeZone, object, filter, exposure, gain, temperature, pierSide }: Omit<FrameNameFields, 'generation'>, seq: string) {
	// The offset of the zone at this very instant, so a name follows a daylight saving change during the night.
	const offset = timeZoneOffsetAt(time, timeZone)
	const values: Readonly<Record<string, string>> = {
		camera,
		type,
		date: formatTemporal(time, 'YYYY-MM-DD', offset),
		time: formatTemporal(time, 'HH-mm-ss-SSS', offset),
		night: nightDate(time, offset),
		seq,
		object: object ?? '',
		filter: filter ?? '',
		exposure: exposure === undefined ? '' : `${Number(exposure.toFixed(3))}s`,
		gain: gain === undefined ? '' : String(gain),
		temperature: temperature === undefined ? '' : `${Math.round(temperature)}C`,
		pierSide: pierSide === 'EAST' || pierSide === 'WEST' ? pierSide : '',
	}

	const parts = template.split('/')
	const folders = parts
		.slice(0, -1)
		.map((part) => fillName(part, values))
		.filter(Boolean)
	return [...folders, fillName(parts.at(-1) ?? '', values) || 'frame'].join('/')
}

// Fills one part of a filename template and sanitizes it; empty when nothing usable is left.
function fillName(part: string, values: Readonly<Record<string, string>>) {
	return sanitizeFileName(part.replaceAll(/\{(\w+)\}/g, (placeholder, key: string) => values[key] ?? placeholder))
}

// Returns the devices a request snoops, each on its own connection, as the capture request of the toolkit takes them; a
// device whose connection is closed or does not have it resolves to none.
export function snoopedDevices(context: Pick<DeviceContext, 'devices' | 'client'>, snoop: CaptureSnoop | undefined): Pick<CameraCaptureStart, 'mount' | 'focuser' | 'wheel' | 'rotator'> {
	return {
		mount: snoopedDevice(context, 'mount', snoop?.mount),
		focuser: snoopedDevice(context, 'focuser', snoop?.focuser),
		wheel: snoopedDevice(context, 'wheel', snoop?.wheel),
		rotator: snoopedDevice(context, 'rotator', snoop?.rotator),
	}
}

// Returns a snooped device of a managed type on its own connection, or undefined without one, when its connection is
// closed, or when it does not have the device.
export function snoopedDevice<T extends 'mount' | 'focuser' | 'wheel' | 'rotator'>(context: Pick<DeviceContext, 'devices' | 'client'>, type: T, device: OperationDevice | undefined) {
	return device && findDevice(context, device.connectionId, type, device.deviceId)
}

// Returns the optics a frame is taken through: focalLength, the effective focal length the request names in millimeters,
// with the unbinned pixel size the camera reports in micrometers, left out unless both of its components are positive
// numbers (a driver may report 0 before it knows), for the registry to complete from the equipment of the camera.
export function frameOptics(focalLength: number, camera: Pick<Camera, 'pixelSize'>): FrameOptics {
	const { x, y } = camera.pixelSize
	return Number.isFinite(x) && x > 0 && Number.isFinite(y) && y > 0 ? { focalLength, pixelSize: { x, y } } : { focalLength }
}

// Returns a capture listener that follows the progress of the frame being exposed for an operation that takes its own
// frames: report receives undefined when a new exposure starts, then the driver's countdown (times in microseconds,
// progress in percent) while it exposes and once it finished. A report with a path is the frame itself, which carries
// no progress, so the caller clears the progress once the frame was read.
export function exposureProgressListener(report: (exposure: CameraCaptureTime | undefined) => void): CameraCaptureListener {
	return (event, path) => {
		if (path !== undefined) return
		if (event.state === 'exposureStarted') report(undefined)
		else if (event.state === 'exposing' || event.state === 'exposureFinished') report({ ...event.frameProgress })
	}
}

// Captures remembered by operation id after they ended, so a repeated token and the caller that admitted one still find
// it once a newer session of the camera replaced it; the oldest are forgotten, as command tokens are.
const MAX_RECENT_CAPTURES = 256

// Returns a session with fields replaced.
function changed(session: CaptureSession, patch: Partial<CaptureSession>): CaptureSession {
	return { ...session, ...patch }
}

// Captures of the cameras of every open connection.
export class CameraCaptures implements Disposable {
	// Toolkit capturer shared by every camera; it routes the callbacks of each camera to its own capture.
	readonly #capturer: CameraCapturer
	// Running capture of each camera, by camera resource key.
	readonly #active = new Map<string, ActiveCapture>()
	// Recent captures, running or ended, by operation id, oldest first (see MAX_RECENT_CAPTURES).
	readonly #recent = new Map<string, ActiveCapture>()
	// Latest session of each camera, running or ended, by camera resource key.
	readonly #sessions = new Map<string, CaptureSession>()
	// Preview state of each camera, by camera resource key.
	readonly #previews = new Map<string, CameraPreview>()
	// Capture and generation of each frame path being saved, so the write can be attributed to its frame.
	readonly #writes = new Map<string, { readonly capture: ActiveCapture; readonly generation: number }>()
	// Consumers of every LIGHT frame, in the order they listened.
	readonly #sinks = new Set<CaptureFrameSink>()
	// Gates awaited before every frame of every capture of the capturer, in the order they were added; last for a frame of a
	// capture of this service (see #gate).
	readonly #gates = new Set<CameraCapturerFrameGate>()

	// Creates the service over the device registry. client resolves an open connection id to its client,
	// operations holds and publishes every capture, images receives the frames, frames records them and closes their
	// documents, and listener receives every capture event synchronously. capturesDir replaces DEFAULT_CAPTURES_DIR,
	// dithering runs the dithers requests ask for, and darkFilters moves the wheel of the requests through the dark filter;
	// without them, a request that asks for them is refused. mountLimits tells when the snooped mount of a LIGHT capture was
	// stopped at a limit; without it, no capture fails for that. filters changes the wheel of the requests to the filter they
	// name; without it, a request that names one is refused.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: (connectionId: string) => Client | undefined,
		readonly operations: OperationRegistry,
		readonly images: ImageStore,
		readonly frames: CaptureFrameRegistry,
		readonly listener: CaptureListener,
		readonly capturesDir: string = DEFAULT_CAPTURES_DIR,
		readonly dithering?: Pick<CaptureDithering, 'prepare'>,
		readonly darkFilters?: CaptureDarkFilters,
		readonly mountLimits?: CaptureMountLimits,
		readonly filters?: CaptureFilters,
	) {
		this.#capturer = new CameraCapturer(devices.cameras, operations.arbiter, {
			capturesDir,
			frameGraceTime: FRAME_TRANSFER_TIMEOUT,
			quiesceTimeout: FRAME_TRANSFER_TIMEOUT,
			publish: (frame, _, camera) => this.#published(frame, camera),
			write: (path, data) => this.#write(path, data),
			beforeFrame: (camera, frame, signal) => this.#beforeFrame(camera, frame, signal),
		})
	}

	// Holds every frame of every capture of the capturer, those of the composite features included, behind gate beside the
	// gates already added, such as a dome that must reach the telescope first; returns the function that removes it.
	gateFrames(gate: CameraCapturerFrameGate) {
		this.#gates.add(gate)
		return () => void this.#gates.delete(gate)
	}

	// Gate of the capturer for a frame of camera: lets a frame of a running capture of this service go, since its own gate
	// awaits the gates last (see #gate), and awaits them for a frame of a tool, the borrower of a paused capture included.
	#beforeFrame(camera: Camera, frame: CameraFramePreparation, signal: AbortSignal) {
		const capture = this.#active.get(resourceKey(camera))
		if (capture && !capture.closed && !capture.suspension?.lent) return Promise.resolve(undefined)
		return this.#ready(camera, frame, signal)
	}

	// Awaits every gate of the capturer for a frame of camera in turn, and resolves the first refusal, or undefined.
	async #ready(camera: Camera, frame: CameraFramePreparation, signal: AbortSignal) {
		for (const gate of this.#gates) {
			const refusal = await gate(camera, frame, signal)
			if (refusal !== undefined || signal.aborted) return refusal
		}

		return undefined
	}

	// Toolkit capturer of every camera, for composite features such as the Auto Focus that take their own frames
	// inside their operation; frames it takes for them never enter the capture sessions or previews of this service.
	get capturer(): CameraCapturer {
		return this.#capturer
	}

	// Feeds every LIGHT frame of the capture sessions to sink, beside the sinks already listening, and returns the function
	// that detaches it. A capture already running delivers its next frames.
	listenFrames(sink: CaptureFrameSink) {
		this.#sinks.add(sink)
		return () => void this.#sinks.delete(sink)
	}

	// Calls every frame sink, keeping the failure of each out of the capture and of the other sinks.
	#notify(call: (sink: CaptureFrameSink) => void) {
		for (const sink of this.#sinks) {
			try {
				call(sink)
			} catch (error) {
				console.error('the capture frame sink failed:', error)
			}
		}
	}

	// Awaits the gates of the frame sinks, then the dither of the boundary, when the capture dithers before this frame, then
	// the dark filter or the change to the filter of the capture, then the gate of the caller that admitted the capture, then
	// the gates of the capturer, right before the exposure, before a frame of a capture is prepared. A sink never fails the
	// capture: a failing sink gate lets the frame go. A LIGHT capture whose snooped mount was stopped at a limit, a failed
	// dither, a dark filter that cannot be kept, or a filter change that failed, ends the capture with its failure, without
	// exposing; #beforeExposure checks the mount and the dark filter again
	// once every gate waited. The caller's gate answers for the frame (see CaptureAdmissionOptions.beforeFrame), and so do the
	// gates of the capturer.
	async #gate(capture: ActiveCapture, frame: CameraFramePreparation, signal: AbortSignal) {
		const stopped = this.#stoppedMount(capture)
		if (stopped) return stopped

		for (const sink of this.#sinks) {
			try {
				await sink.gate(capture.session.connectionId, capture.session.deviceId, signal)
			} catch (error) {
				if (!signal.aborted) console.error('the capture frame gate failed:', error)
			}
		}

		// A pause that came after this dither runs the gate again for the same frame, which must not dither twice.
		if (capture.dither && !signal.aborted && capture.ditheredGeneration !== frame.generation && ditherBoundary(frame.generation, capture.dither.everyFrames)) {
			const failed = await this.#dither(capture, capture.dither, frame.generation, signal)
			if (failed) return failed
			if (!signal.aborted) capture.ditheredGeneration = frame.generation
		}

		if (capture.darkFilter && !signal.aborted) {
			const failed = await this.#darkFilter(capture, capture.darkFilter, signal)
			if (failed) return failed
		}

		if (capture.filter && !signal.aborted) {
			const failed = await this.#filter(capture, capture.filter, signal)
			if (failed) return failed
		}

		const refused = capture.beforeFrame && !signal.aborted ? await capture.beforeFrame(frame, signal) : undefined
		if (refused !== undefined || signal.aborted) return refused
		return this.#stoppedMount(capture) ?? (await this.#ready(capture.camera, frame, signal))
	}

	// The last word on a frame of a capture, right before its exposure, after every gate waited: the failure of a LIGHT
	// capture whose snooped mount the Mount Limits stopped meanwhile, such as while a gate of the capturer waited for the
	// dome, or of a wheel away from the dark filter the gate placed it at; undefined lets the exposure go.
	#beforeExposure(capture: ActiveCapture): FailedOperationResult | undefined {
		const stopped = this.#stoppedMount(capture)
		if (stopped) return stopped
		const fault = capture.darkFilter?.check()
		return fault ? failedOperationResult('unexpectedState', fault) : undefined
	}

	// Returns the failure of a LIGHT capture whose snooped mount the Mount Limits stopped at a limit, or undefined.
	#stoppedMount({ session: { request } }: ActiveCapture): FailedOperationResult | undefined {
		const snooped = request.snoop?.mount
		if (request.frameType !== 'LIGHT' || snooped === undefined || !this.mountLimits) return undefined
		const limit = this.mountLimits.stoppedAt(snooped.connectionId, snooped.deviceId)
		if (limit === undefined) return undefined
		const mount = snoopedDevice(this, 'mount', snooped)
		return failedOperationResult('unexpectedState', `${mount?.name ?? 'The mount'} stopped tracking at a limit: it pointed ${limit}`)
	}

	// Dithers a capture before the frame opening generation, publishing the dither phase and its outcome. Resolves the
	// failure that ends the capture, or undefined once the dither settled or the capture was interrupted.
	async #dither(capture: ActiveCapture, plan: CaptureDitherPlan, generation: number, signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		const progress = () => capture.session.dither ?? { completed: 0, settling: false }
		this.#update(capture, { phase: 'dithering', exposure: undefined, delay: undefined, dither: { ...progress(), settling: false } })

		const result = await plan.dither(`${capture.token}:dither:${generation}`, signal, (phase) => {
			if (phase === 'settling' && !signal.aborted) this.#update(capture, { dither: { ...progress(), settling: true } })
		})

		if (signal.aborted) return undefined
		if (!result.ok) {
			this.#update(capture, { dither: { ...progress(), settling: false, error: result.error ?? result.reason } })
			return result
		}

		this.#update(capture, { dither: { completed: progress().completed + 1, settling: false } })
		return undefined
	}

	// Keeps the wheel of a capture at its dark filter before a frame: moves it there before the first frame, and again once
	// when it left since, such as after a loan of a pause, publishing the move and its outcome. Resolves the failure that ends
	// the capture (a frame already ended away from the slot, a move that failed, or a wheel still away after moving back), or
	// undefined once the wheel stands at the slot or the capture was interrupted.
	async #darkFilter(capture: ActiveCapture, plan: CaptureDarkFilterPlan, signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		if (capture.darkFault) return failedOperationResult('unexpectedState', capture.darkFault)

		for (let attempt = 0; ; attempt++) {
			const progress = capture.session.darkFilter!
			const fault = progress.state === 'pending' ? 'The wheel has not moved to the dark filter' : plan.check()
			if (!fault) return undefined
			if (attempt > 0) return failedOperationResult('unexpectedState', fault)

			this.#update(capture, { darkFilter: { ...progress, state: 'moving' } })
			const moved = await plan.enter(signal)
			const from = plan.from()
			const known = from === undefined ? {} : { from, fromName: slotName(plan.wheel, from) }
			if (signal.aborted) return undefined

			if (!moved.ok) {
				const error = `${plan.wheel.name} did not reach the dark filter: ${moved.error ?? moved.reason}`
				this.#update(capture, { darkFilter: { ...capture.session.darkFilter!, ...known, state: 'moving', error } })
				return failedOperationResult(moved.reason, error)
			}

			this.#update(capture, { darkFilter: { ...capture.session.darkFilter!, ...known, state: 'inPlace' } })
		}
	}

	// Changes the wheel of a capture to its filter before its first frame, publishing the change, its steps, and its outcome;
	// a frame after the first finds the filter in place and changes nothing. Resolves the failure that ends the capture, or
	// undefined once the filter stands or the capture was interrupted.
	async #filter(capture: ActiveCapture, plan: CaptureFilterPlan, signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		const { slot, name, state } = capture.session.filter!
		if (state === 'inPlace') return undefined

		this.#update(capture, { filter: { slot, name, state: 'changing' } })
		const changed = await plan.enter(signal, (progress) => {
			if (progress && !signal.aborted && capture.session.filter?.state === 'changing') this.#update(capture, { filter: { slot, name, state: 'changing', step: progress.message } })
		})
		if (signal.aborted) return undefined

		if (!changed.ok) {
			const error = changed.error ?? `${plan.wheel.name} did not change to ${name} (${changed.reason})`
			this.#update(capture, { filter: { slot, name, state: 'failed', error } })
			return failedOperationResult(changed.reason, error)
		}

		this.#update(capture, { filter: { slot, name, state: 'inPlace' } })
		return undefined
	}

	// Returns the latest session and previewed frame of every camera.
	snapshot(): CaptureSnapshot {
		const frames: CaptureFrame[] = []
		for (const preview of this.#previews.values()) if (preview.frame) frames.push(preview.frame)
		return { sessions: Array.from(this.#sessions.values()), frames }
	}

	// Responds with the capabilities of a camera, or 404 when the connection is not open or has no such camera.
	capabilities(connectionId: string, deviceId: string): Response {
		const client = this.client(connectionId)
		const capabilities = client && this.devices.cameraCapabilities(client, deviceId)
		return capabilities ? Response.json(capabilities) : errorResponse('Camera not found', 404, 'notFound')
	}

	// Starts a capture. Responds 202 with CaptureStartResponse once it is accepted (a repeated token answers the session
	// it started); its progress and outcome arrive as capture:updated events. Responds 404 for an unknown camera, 409
	// when it is disconnected or held by another operation, such as a capture started by another tab.
	start(connectionId: string, deviceId: string, request: CaptureStartRequest): Response {
		const admitted = this.admit(connectionId, deviceId, request)
		return admitted.ok ? Response.json({ sessionId: admitted.sessionId, operationId: admitted.operationId } satisfies CaptureStartResponse, { status: 202 }) : refusalResponse(admitted)
	}

	// Admits a capture, under the reservation of options.invocation when given, and returns its identity and end, or why
	// it was refused, as start answers it. A repeated token answers the capture it started, running or ended, while it is
	// remembered.
	admit(connectionId: string, deviceId: string, { token, ...request }: CaptureStartRequest, options: CaptureAdmissionOptions = {}): CaptureAdmission {
		const known = this.operations.repeated(token)

		if (known) {
			const admitted = this.#recent.get(known.record.operationId)?.admitted
			return admitted ? { ...admitted, repeated: true } : refusal('The capture of this request is no longer known', 404, 'notFound')
		}

		const client = this.client(connectionId)
		const camera = client && this.devices.camera(client, deviceId)
		if (!camera) return refusal('Camera not found', 404, 'notFound')
		if (!camera.connected) return refusal('The camera is disconnected', 409, 'disconnected')

		const key = resourceKey(camera)
		if (this.#active.has(key) || !this.operations.admits(camera, options.invocation)) return refusal('The camera is busy', 409, 'busy')

		// Only DARK and BIAS captures block the light with the dark filter, and only the others name a filter or, a LIGHT one,
		// dither. Each preparation reserves what it needs, so the filter is prepared first and gives back what it took when the
		// dither is refused after it; nothing after the preparations refuses the capture, so what they took is always given back
		// by the end of the capture.
		const lightBlocked = request.frameType === 'DARK' || request.frameType === 'BIAS'
		if (request.filter && request.darkFilter) return refusal('A capture takes its frames through a filter or through the dark filter, not both', 400, 'invalidParameter')
		if (request.darkFilter && !lightBlocked) return refusal('Only DARK and BIAS frames are taken through the dark filter', 422, 'unsupported')
		if (request.filter && lightBlocked) return refusal('DARK and BIAS frames are taken through no filter but the dark filter', 422, 'unsupported')
		let dither: CaptureDitherPlan | undefined
		let darkFilter: CaptureDarkFilterPlan | undefined
		let filter: CaptureFilterPlan | undefined

		if (request.filter) {
			if (!this.filters) return refusal('The filter change is not available', 422, 'unsupported')
			const prepared = this.filters.prepare(request.filter, camera, options.invocation)
			if (!prepared.ok) return prepared
			filter = prepared
		}

		if (request.dither && request.frameType === 'LIGHT' && request.exposureMode !== 'single') {
			const prepared = this.dithering ? this.dithering.prepare(request.dither, options.invocation) : refusal('Dithering is not available', 422, 'unsupported')

			if (!prepared.ok) {
				void filter?.finish()
				return prepared
			}

			dither = prepared
		}

		if (request.darkFilter) {
			if (!this.darkFilters) return refusal('The dark filter is not available', 422, 'unsupported')
			const prepared = this.darkFilters.prepare(request.darkFilter, camera, options.invocation)
			if (!prepared.ok) return prepared
			darkFilter = prepared
		}

		const saving = request.output.mode === 'preview-save'
		const start: CameraCaptureStart = {
			...structuredClone(DEFAULT_CAMERA_CAPTURE_START),
			exposureMode: request.exposureMode,
			count: request.count,
			delay: request.delay,
			exposureTime: request.exposureTime,
			exposureTimeUnit: 'second',
			frameType: request.frameType,
			gain: request.gain,
			offset: request.offset,
			binX: request.binX,
			binY: request.binY,
			subframe: request.subframe,
			x: request.x,
			y: request.y,
			width: request.width,
			height: request.height,
			frameFormat: request.frameFormat,
			autoSave: saving,
			transferFormat: request.output.format,
			...snoopedDevices(this, request.snoop),
		}

		const capture: ActiveCapture = {
			session: {
				sessionId: '',
				operationId: '',
				connectionId,
				deviceId,
				cameraName: camera.name,
				request,
				phase: 'starting',
				stopping: false,
				captured: 0,
				saved: 0,
				count: request.exposureMode === 'loop' ? undefined : request.exposureMode === 'single' ? 1 : request.count,
				startedAt: Date.now(),
				...(dither && { dither: { completed: 0, settling: false } }),
				...(request.darkFilter && { darkFilter: { slot: request.darkFilter.slot, name: request.darkFilter.name.trim(), state: 'pending' } }),
				...(request.filter && { filter: { slot: request.filter.slot, name: request.filter.name.trim(), state: 'pending' } }),
			},
			camera,
			frames: new Map(),
			generation: 0,
			fileOffset: 0,
			ended: Promise.withResolvers(),
			beforeFrame: options.beforeFrame,
			token,
			dither,
			darkFilter,
			filter,
			invocation: options.invocation,
		}

		this.#active.set(key, capture)

		const handle = this.#capturer.start(this.operations.scope(options.invocation), camera, start, {
			listener: (event, path) => this.#reported(capture, event, path),
			framePath: (frame) => this.#framePath(capture, frame),
			beforeFrame: (frame, signal) => this.#gate(capture, frame, signal),
			beforeExposure: () => this.#beforeExposure(capture),
			suspendable: true,
		})

		const { operationId } = this.operations.admit('camera.capture', [{ connectionId, deviceId }], token, () => handle.result).record
		capture.handle = handle
		capture.admitted = { ok: true, sessionId: handle.id, operationId, repeated: false, started: handle.started, ended: capture.ended.promise }
		this.#recent.set(operationId, capture)
		if (this.#recent.size > MAX_RECENT_CAPTURES) this.#recent.delete(this.#recent.keys().next().value!)
		this.#update(capture, { sessionId: handle.id, operationId })

		// A capture that dithers, moved the wheel to its dark filter, or changed its filter stays the running capture of its
		// camera until its dithers gave back what they held, the wheel came back, and a filter change in flight stood, so its
		// end, and a new capture of the camera, come only once nothing it commanded still moves.
		const end = async (result: Awaited<typeof handle.result>) => {
			capture.closed = true
			for (const [path, write] of this.#writes) if (write.capture === capture) this.#writes.delete(path)
			this.#notify((sink) => sink.captureEnded(handle.id, connectionId, deviceId))
			if (capture.dither) await capture.dither.finish().catch((error: unknown) => console.error('capture: the dithers could not give back what they held', error))
			if (capture.darkFilter) await this.#restoreDarkFilter(capture, capture.darkFilter)
			if (capture.filter) await this.#finishFilter(capture, capture.filter)
			if (this.#active.get(key) === capture) this.#active.delete(key)

			// A dither interrupted by a stop or an abort no longer settles once the capture ended, and a pause ends with it.
			const ended = { endedAt: Date.now(), exposure: undefined, delay: undefined, suspension: undefined, ...(capture.session.dither && { dither: { ...capture.session.dither, settling: false } }) }
			// A frame that ended with the wheel away from the dark filter may hold light, so the capture did not do what it was asked.
			if (capture.revoked) this.#update(capture, { phase: 'failed', reason: 'aborted', error: capture.revoked, ...ended })
			else if (result.ok && capture.darkFault) this.#update(capture, { phase: 'failed', reason: 'unexpectedState', error: capture.darkFault, ...ended })
			else if (result.ok) this.#update(capture, { phase: capture.session.stopping ? 'stopped' : 'completed', ...ended })
			else this.#update(capture, { phase: result.reason === 'aborted' ? 'aborted' : 'failed', reason: result.reason, error: result.error, ...ended })
			capture.ended.resolve(capture.session)
		}

		void this.operations.follow(settledResult(handle.result).then(end))

		return capture.admitted
	}

	// Stops the capture of a camera after the exposure in flight, which is still saved, when sessionId is its running
	// session. Responds 204 once requested (the end arrives as a capture:updated event), and 404 when the camera
	// captures nothing or runs another session, which a late stop must not reach.
	stop(connectionId: string, deviceId: string, { sessionId }: CaptureControlRequest): Response {
		if (this.#running(connectionId, deviceId)?.session.sessionId !== sessionId) return errorResponse('No capture with this id is running on this camera', 404, 'notFound')
		this.stopSession(sessionId)
		return new Response(null, { status: 204 })
	}

	// Aborts the capture of a camera when sessionId is its running session: the exposure in flight is aborted on the
	// driver and its frame lost. Resolves once the camera is idle and released. Responds 204, 404 when the camera
	// captures nothing or runs another session, and 409 when its driver cannot abort an exposure.
	async abort(connectionId: string, deviceId: string, { sessionId }: CaptureControlRequest): Promise<Response> {
		if (this.#running(connectionId, deviceId)?.session.sessionId !== sessionId) return errorResponse('No capture with this id is running on this camera', 404, 'notFound')
		const aborted = await this.abortSession(sessionId)
		return aborted === 'unsupported' ? errorResponse('The camera cannot abort an exposure', 409, 'unsupported') : new Response(null, { status: 204 })
	}

	// Gives back what an ended capture held for its filter, once a change still in flight stood, and publishes how a change
	// the capture was interrupted during ended, which its gate never learned: a wheel cannot be aborted, so it finished.
	async #finishFilter(capture: ActiveCapture, plan: CaptureFilterPlan) {
		const changed = await plan.finish()
		const { slot, name, state } = capture.session.filter!
		if (state !== 'changing' || !changed) return
		this.#update(capture, { filter: changed.ok ? { slot, name, state: 'inPlace' } : { slot, name, state: 'failed', error: changed.error ?? `${plan.wheel.name} did not change to ${name} (${changed.reason})` } })
	}

	// Moves the wheel of an ended capture back from its dark filter, publishing the restore and its outcome.
	async #restoreDarkFilter(capture: ActiveCapture, plan: CaptureDarkFilterPlan) {
		const progress = () => capture.session.darkFilter!
		const from = plan.from()
		if (from !== undefined && from !== progress().slot) this.#update(capture, { darkFilter: { ...progress(), from, fromName: slotName(plan.wheel, from), state: 'restoring' } })
		const restored = await plan.finish()
		if (restored.state === 'restored') this.#update(capture, { darkFilter: { ...progress(), state: 'restored', error: undefined } })
		else if (restored.state === 'notRestored') this.#update(capture, { darkFilter: { ...progress(), state: 'notRestored', error: restored.error } })
	}

	// Stops a running capture session after the exposure in flight, which is still saved. Returns whether the session
	// was running; an ended or unknown one is left as it is.
	stopSession(sessionId: string): boolean {
		const capture = this.#session(sessionId)
		if (!capture?.handle) return false

		capture.handle.stop()
		if (!capture.session.stopping) this.#update(capture, { stopping: true })
		return true
	}

	// Aborts a running capture session, resolving once the camera is idle and released: aborted, notRunning for an
	// ended or unknown session, or unsupported when the driver cannot abort an exposure.
	async abortSession(sessionId: string): Promise<'aborted' | 'notRunning' | 'unsupported'> {
		const capture = this.#session(sessionId)
		if (!capture?.handle) return 'notRunning'
		// A paused capture has no exposure in flight, so ending it commands nothing the driver must support.
		if (!capture.camera.canAbort && capture.suspension?.paused === undefined) return 'unsupported'

		await capture.handle.cancel()
		return 'aborted'
	}

	// Resumes a capture the tool that paused it released (see CaptureSuspensionHandle.release), when sessionId is the
	// running session of the camera. Responds 204, 404 when the camera captures nothing or runs another session, and 409
	// while the capture is not paused, a tool still holds it, or its camera cannot be taken back.
	resume(connectionId: string, deviceId: string, { sessionId }: CaptureControlRequest): Response {
		const capture = this.#running(connectionId, deviceId)
		if (capture?.session.sessionId !== sessionId) return errorResponse('No capture with this id is running on this camera', 404, 'notFound')

		const suspension = capture.suspension
		if (suspension?.paused === undefined || capture.session.suspension?.state !== 'released') return errorResponse(suspension ? `${suspension.requester.holder} still holds the capture` : 'The capture is not paused', 409, 'busy')

		const resumed = this.#resume(capture, suspension)
		return resumed === 'resumed' ? new Response(null, { status: 204 }) : errorResponse(resumed === 'ended' ? 'The capture has ended' : 'The camera cannot be taken back now', 409, 'busy')
	}

	// Pauses the running capture session sessionId at its next frame boundary for a tool of the process, and lends its
	// camera, and the reservation of its mount dithers, to the tool's reservation (see CaptureSuspensionHandle). The camera
	// joins the reservation at once, so nothing else can take it while the frame in flight finishes. The same requester
	// asking again gets the same answer. Refused: notFound for an unknown session, busy while another tool asked or the
	// reservation cannot take the camera, unsupported for a capture admitted under a reservation, and deviceError when the
	// camera did not become idle at the boundary. An abort of signal before the boundary withdraws the request; the capture
	// goes on and the camera stays in the tool's reservation until it is released.
	suspendForMotion(sessionId: string, requester: CaptureSuspensionRequester, signal: AbortSignal): Promise<CaptureSuspensionAdmission> {
		const capture = this.#session(sessionId)

		if (!capture?.handle) {
			const closing = this.#closing(sessionId)
			if (closing) return closing.ended.promise.then((session) => ({ status: 'captureEnded', session }))
			const session = this.#sessions.values().find((session) => session.sessionId === sessionId)
			return Promise.resolve(session?.endedAt !== undefined ? { status: 'captureEnded', session } : refusal('No capture with this id is running', 404, 'notFound'))
		}

		if (capture.invocation) return Promise.resolve(refusal('The capture already runs for a tool', 409, 'unsupported'))

		if (capture.suspension) {
			if (capture.suspension.requester.id === requester.id) return capture.suspension.admission
			return Promise.resolve(refusal(`${capture.suspension.requester.holder} already paused the capture`, 409, 'busy'))
		}

		const { handle } = capture
		const admission = Promise.withResolvers<CaptureSuspensionAdmission>()
		const suspension: Suspension = { requester, admission: admission.promise, lent: false }
		capture.suspension = suspension
		this.#update(capture, { suspension: { holder: requester.holder, state: 'requested' } })

		void handle.suspend(requester.reservation, signal).then(async (result) => {
			if (!result.ok) {
				if (capture.suspension === suspension) capture.suspension = undefined
				if (capture.session.suspension !== undefined && capture.session.endedAt === undefined) this.#update(capture, { suspension: undefined })

				if (result.reason === 'ended') admission.resolve({ status: 'captureEnded', session: await capture.ended.promise })
				else if (result.reason === 'withdrawn') admission.resolve({ status: 'withdrawn' })
				else if (result.reason === 'unexpectedState') admission.resolve(refusal(result.error ?? 'The camera did not become idle', 502, 'deviceError'))
				else admission.resolve(refusal(result.error ?? 'The camera cannot be lent', 409, result.reason === 'unsupported' ? 'unsupported' : 'busy'))
				return
			}

			suspension.paused = result.suspension
			suspension.lent = true

			// No dither nor move of the dark filter runs at the boundary, so what the capture reserved for them is free to lend;
			// a filter change still in flight refuses the pause.
			const dithers = capture.dither?.lend(requester.reservation) ?? { ok: true }
			const darkFilter = dithers.ok ? (capture.darkFilter?.lend(requester.reservation) ?? { ok: true }) : undefined
			const filter = darkFilter?.ok ? (capture.filter?.lend(requester.reservation) ?? { ok: true }) : undefined
			const refused = !dithers.ok ? dithers.error : darkFilter && !darkFilter.ok ? darkFilter.error : filter && !filter.ok ? filter.error : undefined

			if (refused !== undefined) {
				if (dithers.ok) dithers.loan?.return()
				if (darkFilter?.ok) darkFilter.loan?.return()
				admission.resolve(refusal(refused, 409, 'busy'))

				if (result.suspension.resume().ok) {
					suspension.lent = false
					capture.suspension = undefined
					this.#update(capture, { suspension: undefined })
				} else {
					// The camera could not be taken back, such as one quarantined, so the capture stays paused; it waits for the
					// operator, as one a tool released does, and the resume route takes the camera back once it can.
					this.#update(capture, { phase: 'paused', exposure: undefined, delay: undefined, suspension: { holder: requester.holder, state: 'released' } })
				}

				return
			}

			if (dithers.ok) suspension.loan = dithers.loan
			if (darkFilter?.ok) suspension.darkLoan = darkFilter.loan
			if (filter?.ok) suspension.filterLoan = filter.loan
			this.#update(capture, { phase: 'paused', exposure: undefined, delay: undefined, suspension: { holder: requester.holder, state: 'suspended' } })
			admission.resolve({ status: 'suspended', handle: this.#suspensionHandle(capture, suspension, result.suspension) })
		})

		return admission.promise
	}

	// Builds the handle of a paused capture, which acts only while that pause is the capture's.
	#suspensionHandle(capture: ActiveCapture, suspension: Suspension, paused: CameraCaptureSuspension): CaptureSuspensionHandle {
		const current = () => capture.suspension === suspension && capture.session.endedAt === undefined

		return Object.freeze({
			sessionId: capture.session.sessionId,
			generation: paused.generation,
			ended: capture.ended.promise,
			reclaim: () => (current() ? this.#reclaim(capture, suspension) : 'ended'),
			resume: () => (current() ? this.#resume(capture, suspension) : 'ended'),
			release: () => {
				if (!current()) return 'ended'
				const reclaimed = this.#reclaim(capture, suspension)
				if (reclaimed !== 'ended') this.#update(capture, { suspension: { holder: suspension.requester.holder, state: 'released' } })
				return reclaimed === 'reclaimed' ? 'released' : reclaimed
			},
		})
	}

	// Takes the camera and what a paused capture lent of its dithers, dark filter, and filter back from the tool, still
	// paused. A revocation that took the tool's reservation revoked what the capture lent it too, whose dithers or dark filter
	// moves would then be refused,
	// so the capture ends, failed with why, instead of going on.
	#reclaim(capture: ActiveCapture, suspension: Suspension): 'reclaimed' | 'busy' | 'ended' {
		const paused = suspension.paused
		if (paused === undefined) return 'busy'

		if (suspension.lent) {
			if (!paused.reclaim().ok) return 'busy'
			suspension.lent = false
		}

		for (const [loan, lent] of [
			['loan', 'the mount and guide output of its dithers'],
			['darkLoan', 'the filter wheel of its dark filter'],
			['filterLoan', 'the filter wheel of its filter'],
		] as const) {
			const answer = suspension[loan]?.return()
			if (answer === undefined) continue
			if (answer === 'busy') return 'busy'
			suspension[loan] = undefined

			if (answer === 'revoked') {
				capture.revoked = `A revocation of ${suspension.requester.holder} took ${lent}`
				void capture.handle?.cancel()
				return 'ended'
			}
		}

		return 'reclaimed'
	}

	// Takes everything back and lets a paused capture go on with its next frame.
	#resume(capture: ActiveCapture, suspension: Suspension): 'resumed' | 'busy' | 'ended' {
		if (capture.session.endedAt !== undefined) return 'ended'
		const reclaimed = this.#reclaim(capture, suspension)
		if (reclaimed !== 'reclaimed') return reclaimed
		if (!suspension.paused?.resume().ok) return 'busy'

		capture.suspension = undefined
		this.#update(capture, { phase: 'starting', suspension: undefined })
		return 'resumed'
	}

	// Returns the running capture of a camera, if any; one whose toolkit capture ended is no longer running, even while it
	// gives back what it held.
	#running(connectionId: string, deviceId: string): ActiveCapture | undefined {
		const client = this.client(connectionId)
		const camera = client && this.devices.camera(client, deviceId)
		const capture = camera && this.#active.get(resourceKey(camera))
		return capture?.closed ? undefined : capture
	}

	// Returns the running capture of a session, if any; one whose toolkit capture ended is no longer running (see #closing).
	#session(sessionId: string): ActiveCapture | undefined {
		for (const capture of this.#active.values()) if (!capture.closed && capture.session.sessionId === sessionId) return capture
		return undefined
	}

	// Returns the capture of a session whose toolkit capture ended while it still gives back what it held, if any.
	#closing(sessionId: string): ActiveCapture | undefined {
		for (const capture of this.#active.values()) if (capture.closed && capture.session.sessionId === sessionId) return capture
		return undefined
	}

	// Publishes a changed session.
	#update(capture: ActiveCapture, patch: Partial<CaptureSession>) {
		capture.session = changed(capture.session, patch)
		this.#sessions.set(resourceKey(capture.camera), capture.session)
		this.listener({ type: 'capture:updated', session: capture.session })
	}

	// Resolves the file of a saved frame from the request's directory and template, filled with the request's exposure and
	// gain (the camera is configured only after), the sensor temperature, and the filter and pier side of the devices the
	// request snoops; the exclusive write creates its folders. When the template numbers its frames, a number a file already
	// has moves the frame past the highest number of its folder (see lastFrameNumber), read once, a number a frame of any
	// capture still being saved has is skipped, and the session keeps counting from there; otherwise the existing file, or
	// the frame being saved under the same name, fails the frame, as a file is never replaced.
	async #framePath(capture: ActiveCapture, { generation, time, camera }: CameraFramePathRequest) {
		const { output, frameType, object, exposureTime, gain, offset, binX, binY, frameFormat, snoop, aim, focalLength } = capture.session.request
		const template = output.filenameTemplate ?? DEFAULT_FILENAME_TEMPLATE
		const wheel = snoopedDevice(this, 'wheel', snoop?.wheel)
		const mount = snoopedDevice(this, 'mount', snoop?.mount)
		const focuser = snoopedDevice(this, 'focuser', snoop?.focuser)
		const rotator = snoopedDevice(this, 'rotator', snoop?.rotator)
		const filter = wheel?.connected ? slotName(wheel, wheel.position) : undefined
		const optics = focalLength !== undefined ? frameOptics(focalLength, camera) : undefined
		const used: FrameCaptureInput = {
			...(object && { object }),
			...(filter !== undefined && { filter }),
			binX,
			binY,
			gain,
			offset,
			readoutMode: frameFormat || camera.frameFormat || '',
			...(rotator?.connected && snoop?.rotator && { rotator: { device: snoop.rotator, angle: rotator.angle.value } }),
			exposure: exposureTime,
			...(aim && frameType === 'LIGHT' && { aim }),
			...(optics && { optics }),
		}
		const fields = {
			camera: camera.name,
			type: frameType,
			time,
			timeZone: output.timeZone,
			object,
			exposure: exposureTime,
			gain,
			temperature: camera.hasThermometer ? camera.temperature : undefined,
			filter,
			pierSide: mount?.connected ? mount.pierSide : undefined,
		}
		const extension = output.format === 'XISF' ? 'xisf' : 'fit'
		const directory = output.directory || this.capturesDir
		const pathOf = () => join(directory, `${frameName(template, { ...fields, generation: generation + capture.fileOffset })}.${extension}`)

		let path = pathOf()

		if (numbersFrames(template)) {
			// The name is claimed below without awaiting after the last check, so two captures never take the same one.
			while (this.#writes.has(path) || (await Bun.file(path).exists()) || this.#writes.has(path)) {
				const last = this.#writes.has(path) ? 0 : await lastFrameNumber(directory, template, fields, extension)
				capture.fileOffset = Math.max(capture.fileOffset + 1, last + 1 - generation)
				path = pathOf()
			}
		} else if (this.#writes.has(path)) {
			throw new Error(`the output file "${path}" is being saved by another frame`)
		}

		const header = frameHeaderFacts(object, filter, { mount, focuser, rotator }, time, focalLength)
		capture.frames.set(generation, { time, path, file: 'saving', capture: used, header })
		capture.frames.delete(generation - FRAME_HISTORY)
		this.#writes.set(path, { capture, generation })
		return path
	}

	// Follows the presentation events of a capture. A path marks a frame that finished processing.
	#reported(capture: ActiveCapture, event: CameraCaptureEvent, path?: string) {
		if (event.generation > capture.generation) {
			capture.generation = event.generation
			// A frame that is not saved resolves no path, so its record starts when its exposure is commanded.
			if (!capture.frames.has(event.generation)) capture.frames.set(event.generation, { time: Date.now() })
			capture.frames.delete(event.generation - FRAME_HISTORY)
		}

		if (path !== undefined) {
			const more = event.remainingCount > 0 && !capture.session.stopping
			this.#update(capture, { phase: more && capture.session.request.delay > 0 ? 'waiting' : capture.session.phase, exposure: undefined, delay: undefined })
			return
		}

		switch (event.state) {
			case 'exposureStarted':
				this.#update(capture, { phase: 'exposing', exposure: undefined, delay: undefined })
				break
			case 'exposing':
				this.#update(capture, { phase: 'exposing', exposure: event.frameProgress })
				break
			case 'exposureFinished':
				this.#update(capture, { phase: 'reading', exposure: event.frameProgress })
				this.#checkDarkFilter(capture, event.generation)
				break
			case 'waiting':
				this.#update(capture, { phase: 'waiting', delay: event.frameProgress })
				break
		}
	}

	// Records that the frame of generation ended with the wheel away from the dark filter, which fails the capture before
	// its next frame or at its end.
	#checkDarkFilter(capture: ActiveCapture, generation: number) {
		if (!capture.darkFilter || capture.darkFault || capture.suspension?.lent || capture.session.darkFilter?.state !== 'inPlace') return
		const fault = capture.darkFilter.check()
		if (fault) capture.darkFault = `Frame ${generation} may hold light: ${fault} while it was exposed`
	}

	// Counts a decoded frame and queues it for preview. The bytes are the toolkit's buffer, copied here
	// because it is not ours to keep.
	#published(frame: Buffer, camera: Camera) {
		const key = resourceKey(camera)
		const capture = this.#active.get(key)
		// The frames of a tool the camera is lent to, or that took it once the capture ended, are the tool's own, never this
		// capture's.
		if (!capture || capture.closed || capture.suspension?.lent) return

		const generation = capture.generation
		const resolved = capture.frames.get(generation)
		this.#update(capture, { captured: capture.session.captured + 1, phase: capture.session.request.output.mode === 'preview-save' ? 'saving' : capture.session.phase })

		// Every LIGHT frame reaches the sinks, before the preview below drops any of them; each one wanting a preview-only
		// frame owns its copy of the bytes.
		const { sessionId, connectionId, deviceId, cameraName, request } = capture.session

		if (request.frameType === 'LIGHT') {
			this.#notify((sink) => {
				if (!sink.wants(connectionId, deviceId, request)) return
				const captured: CapturedFrame = { frameId: `${sessionId}:${generation}`, sessionId, generation, connectionId, deviceId, cameraName, time: resolved?.time ?? Date.now(), request }
				sink.captured(captured, request.output.mode === 'preview-only' ? new Uint8Array(frame) : undefined)
			})
		}

		let preview = this.#previews.get(key)

		if (!preview) {
			preview = { decoding: false }
			this.#previews.set(key, preview)
		}

		// Only the newest frame waits while another one is decoded.
		preview.next = { bytes: new Uint8Array(frame), generation, time: resolved?.time ?? Date.now(), path: resolved?.path, session: capture }
		if (!preview.decoding) void this.#preview(key, preview)
	}

	// Decodes the waiting frame of a camera into the image store, then the one that arrived meanwhile, if any, and
	// replaces the camera's previewed frame with each, recording it in the frame registry, which closes the previous
	// document unless it is held.
	async #preview(key: string, preview: CameraPreview) {
		preview.decoding = true

		for (let next = preview.next; next; next = preview.next) {
			preview.next = undefined
			const { bytes, generation, time, path, session: capture } = next
			const { sessionId, connectionId, deviceId, cameraName } = capture.session

			try {
				const info = await this.images.openCapture(bytes, path === undefined ? `${cameraName} #${generation}` : basename(path), { connectionId, deviceId, frameId: `${sessionId}:${generation}`, time, path })
				const bitpix = numericKeyword<number, undefined>(info.header, 'BITPIX', undefined)
				const { width, height, channels, cfa } = info
				const file = path === undefined ? undefined : (capture.frames.get(generation)?.file ?? 'saving')
				// The preview reads the bytes the driver sent, which carry no OBJECT of the request; the request names the frame.
				const { object, focalLength, binX, binY } = capture.session.request
				const acquisition = object ? { ...info.acquisition, object } : info.acquisition
				const optics = focalLength !== undefined ? frameOptics(focalLength, capture.camera) : undefined
				preview.frame = { imageId: info.id, sessionId, connectionId, deviceId, generation, time, path, file, frameType: capture.session.request.frameType, width, height, channels, cfa, bitpix, acquisition, ...(optics && { optics }), binning: { x: binX, y: binY } }
				this.frames.previewed(info, preview.frame, cameraName)
				this.listener({ type: 'capture:frame', frame: preview.frame })
				if (capture.session.previewError !== undefined) this.#update(capture, { previewError: undefined })
			} catch (error) {
				this.#update(capture, { previewError: `Unable to decode the frame: ${Error.isError(error) ? error.message : String(error)}` })
			}
		}

		preview.decoding = false
	}

	// Writes a saved frame exclusively, its header completed with the facts read when its file was named (see
	// frameheader.ts), and counts it once the write completed. A header that cannot be completed keeps the bytes the driver
	// sent, recorded as such. A failed write marks the frame's file as failed and is rethrown, so the capture fails.
	async #write(path: string, data: Buffer) {
		const write = this.#writes.get(path)
		const record = write?.capture.frames.get(write.generation)
		let parts: readonly Buffer[] = [data]

		if (record?.header) {
			const completed = completeFrameHeader(data, record.header)
			parts = completed.parts
			if (!completed.completed && record.capture) record.capture = { ...record.capture, headerCompleted: false }
		}

		try {
			await writeFrameExclusively(path, parts)
		} catch (error) {
			this.#written(path, 'failed')
			throw error
		}

		const capture = this.#written(path, 'saved')
		if (capture) this.#update(capture, { saved: capture.session.saved + 1 })
	}

	// Records the outcome of the write of a frame's file, and republishes the previewed frame when it is
	// that frame. Returns the capture the file belongs to, or undefined when the path is unknown.
	#written(path: string, file: CaptureFileState) {
		const write = this.#writes.get(path)
		if (!write) return undefined
		this.#writes.delete(path)

		const { capture, generation } = write
		const record = capture.frames.get(generation)
		if (record) record.file = file

		const { sessionId, connectionId, deviceId, cameraName, request } = capture.session
		this.frames.written({ sessionId, generation, connectionId, deviceId, cameraName, time: record?.time ?? Date.now(), frameType: request.frameType, path }, file, record?.capture)

		if (request.frameType === 'LIGHT') {
			const frameId = `${sessionId}:${generation}`
			this.#notify((sink) => (file === 'saved' ? sink.saved(frameId, path) : sink.saveFailed(frameId)))
		}

		const preview = this.#previews.get(resourceKey(capture.camera))

		if (preview?.frame?.path === path) {
			preview.frame = { ...preview.frame, file }
			this.listener({ type: 'capture:frame', frame: preview.frame })
		}

		return capture
	}

	// Stops routing camera callbacks; running captures end by their own cleanup or the registry's disposal.
	[Symbol.dispose]() {
		this.#capturer.dispose()
	}
}

// Routes of the camera captures.
export function createCaptureRoutes(captures: CameraCaptures) {
	return {
		'/api/captures': {
			// The latest capture session and previewed frame of every camera, started by any tab.
			GET: () => Response.json(captures.snapshot()),
		},
		'/api/connections/:id/cameras/:deviceId': {
			// Capture capabilities and thermal state of a camera; 404 when the connection is not open or has no such camera.
			GET: (req) => captures.capabilities(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/cameras/:deviceId/capture': {
			// Starts a capture; its progress and outcome arrive as capture:updated and operation:updated events.
			POST: async (req) => captures.start(req.params.id, req.params.deviceId, (await req.json()) as CaptureStartRequest),
		},
		'/api/connections/:id/cameras/:deviceId/capture/stop': {
			// Stops the running capture session of a camera after the exposure in flight.
			POST: async (req) => captures.stop(req.params.id, req.params.deviceId, (await req.json()) as CaptureControlRequest),
		},
		'/api/connections/:id/cameras/:deviceId/capture/abort': {
			// Aborts the exposure in flight and ends the running capture session of a camera.
			POST: async (req) => captures.abort(req.params.id, req.params.deviceId, (await req.json()) as CaptureControlRequest),
		},
		'/api/connections/:id/cameras/:deviceId/capture/resume': {
			// Resumes a capture session a tool paused and released, from its next frame.
			POST: async (req) => captures.resume(req.params.id, req.params.deviceId, (await req.json()) as CaptureControlRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
