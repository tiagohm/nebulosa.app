import type { CameraCapabilities, CaptureControlRequest, CaptureDarkFilterProgress, CaptureDither, CaptureFrame, CaptureRequest, CaptureSession, CaptureSnapshot, CaptureSnoop, CaptureStartRequest, ConnectionType, GuidingSessionSummary, OperationDevice, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import type { CameraCaptureTime } from 'nebulosa/src/observation/capture/types'
import { proxy } from 'valtio'
import { deviceRef, type DeviceView, deviceState, roleDevice } from '../equipment/equipment'
import type { EquipmentRole, EquipmentSetup } from '../equipment/roles'
import { formatExposureTime } from '../format'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import type { CameraAcquisitionSettings, CameraDitherSettings, CameraExposureSettings, GuidingSettings, MountDitherSettings } from '../profile/schema'
import { SnapshotRefreshes } from '../refresh'

// Camera captures as this tab knows them. The server owns every capture, whichever tab started it, so this
// store only mirrors it: sessions and previewed frames are fed by capture:updated and capture:frame events
// and, on every socket (re)open, by the capture snapshot, so a reloaded tab or another tab shows a capture
// in progress and never starts a second one because it found no local state. Cameras are addressed by
// their exact connection and device ids, never by role; their capabilities are the camera states the control
// runtime mirrors. The store also keeps the outcome of this tab's last command to each camera. Frames are shown by the
// Images camera tabs through the capture frame registry, never rendered here.

// Phases of a capture that has ended.
const ENDED_PHASES: ReadonlySet<CaptureSession['phase']> = new Set(['completed', 'stopped', 'aborted', 'failed'])

// Capture state of the tab, by camera key (cameraKey).
export interface CaptureRuntime {
	// Latest session of each camera, running or ended.
	sessions: Record<string, CaptureSession>
	// Latest previewed frame of each camera.
	frames: Record<string, CaptureFrame>
	// Cameras with a start, stop, or abort of this tab waiting for the server.
	pending: Record<string, boolean>
	// Why this tab's last command to a camera failed; cleared by its next command.
	errors: Record<string, string>
}

// Capture state of the tab.
export const captureRuntime = proxy<CaptureRuntime>({ sessions: {}, frames: {}, pending: {}, errors: {} })

// Refreshes of the snapshot, ordered against the session and frame events applied meanwhile, by camera key.
const sessionRefreshes = new SnapshotRefreshes()
const frameRefreshes = new SnapshotRefreshes()

// Returns the key of a camera: its connection id and exact device id.
export function cameraKey(connectionId: string, deviceId: string) {
	return `${connectionId}:${deviceId}`
}

// Returns whether a session is still running.
export function captureRunning(session: Pick<CaptureSession, 'phase'> | undefined): boolean {
	return session !== undefined && !ENDED_PHASES.has(session.phase)
}

// Applies a capture event; any other event is ignored. A frame older than the one known for its
// camera, as a late event can be, never replaces it.
export function handleCaptureEvent(state: CaptureRuntime, event: ServerEvent) {
	if (event.type === 'capture:updated') {
		const { session } = event
		const key = cameraKey(session.connectionId, session.deviceId)
		state.sessions[key] = session
		sessionRefreshes.updated(key)
	} else if (event.type === 'capture:frame') {
		const { frame } = event
		const key = cameraKey(frame.connectionId, frame.deviceId)
		const known = state.frames[key]

		if (!known || known.imageId === frame.imageId || frame.time >= known.time) {
			state.frames[key] = frame
			frameRefreshes.updated(key)
		}
	}
}

// Replaces the sessions and frames with the server's snapshot, which may have changed while the socket was
// closed. The session or frame of a camera whose event arrived during the request is left as the event set it, so a
// session that ended meanwhile is never shown running again. A response is dropped when another refresh started
// meanwhile.
export async function refreshCaptures(state: CaptureRuntime, request: ApiFetch = browserFetch) {
	const sessionToken = sessionRefreshes.start()
	const frameToken = frameRefreshes.start()

	try {
		const response = await request('/api/captures')
		if (!response.ok || !sessionRefreshes.current(sessionToken)) return
		const snapshot = (await response.json()) as CaptureSnapshot
		if (!sessionRefreshes.current(sessionToken)) return

		state.sessions = sessionRefreshes.merge(state.sessions, snapshot.sessions, recordKey)
		state.frames = frameRefreshes.merge(state.frames, snapshot.frames, recordKey)
	} catch {
		// The server is unreachable; the next socket open refreshes the captures.
	} finally {
		sessionRefreshes.end(sessionToken)
		frameRefreshes.end(frameToken)
	}
}

// Returns the camera key of a session or frame of the snapshot.
function recordKey({ connectionId, deviceId }: { readonly connectionId: string; readonly deviceId: string }) {
	return cameraKey(connectionId, deviceId)
}

// Sends a command to a camera's capture route and records its failure. When the server cannot be reached,
// the command may still have been applied, so the snapshot is fetched again before the camera accepts
// another command, instead of assuming nothing happened.
async function command(state: CaptureRuntime, connectionId: string, deviceId: string, path: string, body: unknown, fallback: string, request: ApiFetch) {
	const key = cameraKey(connectionId, deviceId)
	if (state.pending[key]) return
	state.pending[key] = true
	delete state.errors[key]

	try {
		const response = await request(deviceUrl(connectionId, 'camera', deviceId, path), jsonInit('POST', body))
		if (!response.ok) state.errors[key] = await responseError(response, fallback)
	} catch {
		state.errors[key] = 'Unable to reach the server.'
		await refreshCaptures(state, request)
	} finally {
		delete state.pending[key]
	}
}

// Starts a capture on a camera, with a token of its own so a repeated request starts nothing more; its progress arrives
// as events.
export function startCapture(state: CaptureRuntime, connectionId: string, deviceId: string, capture: CaptureRequest, request: ApiFetch = browserFetch) {
	return command(state, connectionId, deviceId, 'capture', { ...capture, token: nanoid() } satisfies CaptureStartRequest, 'Unable to start the capture.', request)
}

// Stops the capture session sessionId of a camera after the exposure in flight; a session that ended or that a newer one
// replaced is left alone.
export function stopCapture(state: CaptureRuntime, connectionId: string, deviceId: string, sessionId: string, request: ApiFetch = browserFetch) {
	return command(state, connectionId, deviceId, 'capture/stop', { sessionId } satisfies CaptureControlRequest, 'Unable to stop the capture.', request)
}

// Aborts the exposure in flight and the capture session sessionId of a camera; a session that ended or that a newer one
// replaced is left alone.
export function abortCapture(state: CaptureRuntime, connectionId: string, deviceId: string, sessionId: string, request: ApiFetch = browserFetch) {
	return command(state, connectionId, deviceId, 'capture/abort', { sessionId } satisfies CaptureControlRequest, 'Unable to abort the capture.', request)
}

// Resumes the capture session sessionId of a camera, which a tool paused and released (such as after a meridian flip
// that did not leave imaging ready); refused while a tool still holds it.
export function resumeCapture(state: CaptureRuntime, connectionId: string, deviceId: string, sessionId: string, request: ApiFetch = browserFetch) {
	return command(state, connectionId, deviceId, 'capture/resume', { sessionId } satisfies CaptureControlRequest, 'Unable to resume the capture.', request)
}

// Returns a number limited to [min, max]; a bound that is undefined does not limit it.
function clamp(value: number, min?: number, max?: number) {
	return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, value))
}

// Fits the exposure and camera settings of a camera to its capabilities, since the server sends every value to the
// driver as given: the exposure, gain, offset, and binning are limited to the ranges the driver publishes, a subframe
// is sent only to a camera that can take one and is kept inside its sensor, and an unknown readout mode is replaced
// by the driver's default. Without known capabilities the settings are sent as they are.
export function fitExposure(settings: Readonly<CameraExposureSettings>, capabilities?: CameraCapabilities): CameraExposureSettings {
	const { exposureTime, gain, offset, binX, binY, subframe, x, y, width, height, frameFormat } = settings
	if (!capabilities) return { exposureTime, gain, offset, binX, binY, subframe, x, y, width, height, frameFormat }

	const { exposure, bin } = capabilities
	const fitted = { width: capabilities.subframe ? clamp(width, 0, capabilities.subframe.width) : 0, height: capabilities.subframe ? clamp(height, 0, capabilities.subframe.height) : 0 }

	return {
		exposureTime: exposure && exposure.min > 0 ? clamp(exposureTime, exposure.min, exposure.max) : clamp(exposureTime, undefined, exposure?.max),
		gain: capabilities.gain ? clamp(gain, capabilities.gain.min, capabilities.gain.max) : gain,
		offset: capabilities.offset ? clamp(offset, capabilities.offset.min, capabilities.offset.max) : offset,
		binX: bin ? clamp(binX, 1, bin.x) : 1,
		binY: bin ? clamp(binY, 1, bin.y) : 1,
		subframe: capabilities.subframe !== undefined && subframe && fitted.width > 0 && fitted.height > 0,
		x: capabilities.subframe ? clamp(x, 0, capabilities.subframe.width - fitted.width) : 0,
		y: capabilities.subframe ? clamp(y, 0, capabilities.subframe.height - fitted.height) : 0,
		...fitted,
		frameFormat: capabilities.frameFormats.some((format) => format.name === frameFormat) ? frameFormat : '',
	}
}

// Builds the request of a capture from the exposure settings and the Camera Acquisition form of a camera, fitted to
// its capabilities (see fitExposure); XISF is sent only to a driver that offers it, the object only when not blank, and
// the measurement of the frames only for LIGHT frames.
export function captureRequest(exposure: Readonly<CameraExposureSettings>, acquisition: Readonly<CameraAcquisitionSettings>, capabilities?: CameraCapabilities): CaptureRequest {
	const { exposureMode, count, delay, frameType, output } = acquisition
	const format = output.format === 'XISF' && capabilities && !capabilities.transferFormats.includes('XISF') ? 'FITS' : output.format
	const object = acquisition.object?.trim()
	const measure = frameType === 'LIGHT' && acquisition.measure === true
	return { ...fitExposure(exposure, capabilities), exposureMode, count, delay, frameType, ...(object && { object }), ...(measure && { measure }), output: { ...output, format } }
}

// What the dither of the next capture of a camera is built from: the camera's dithering preferences, and the setup's
// guiding session, mount, and guide output with their own settings.
export interface CaptureDitherInput {
	// Acquisition mode and frame type of the next capture; only fixed and loop LIGHT captures dither.
	readonly acquisition: Pick<CameraAcquisitionSettings, 'exposureMode' | 'frameType'>
	// Dithering preferences of the camera.
	readonly settings: Readonly<CameraDitherSettings>
	// Whether the setup assigns a Guide Camera, whose guiding session Guided dithers go through.
	readonly guideCamera: boolean
	// Latest guiding session of the setup's guide camera, running or ended, if any.
	readonly guidingSession?: Pick<GuidingSessionSummary, 'sessionId' | 'active' | 'state' | 'cameraName'>
	// Guiding form of the setup's guide camera, whose amount, RA only, and settle a Guided dither takes.
	readonly guiding: Pick<GuidingSettings, 'ditherPixels' | 'ditherRaOnly' | 'settle'>
	// Mount of the setup, by its exact connection and device ids.
	readonly mount?: OperationDevice
	// Guide output of the setup, which pulse dithers go through.
	readonly guideOutput?: OperationDevice
	// Guide pulse settings of the mount.
	readonly mountSettings: Readonly<MountDitherSettings>
}

// Dither of the next capture of a camera: the snapshot its request carries, none when it does not dither, or why it
// cannot start while it should dither.
export type CaptureDitherOutcome = { readonly dither?: CaptureDither; readonly blocker?: undefined } | { readonly dither?: undefined; readonly blocker: string }

// Builds the frozen dither snapshot of the next capture of a camera from its preferences and the setup, or why the
// capture cannot dither now. A single exposure, a frame type other than LIGHT, or dithering turned off send none.
export function captureDither({ acquisition, settings, guideCamera, guidingSession, guiding, mount, guideOutput, mountSettings }: CaptureDitherInput): CaptureDitherOutcome {
	if (!settings.enabled || acquisition.exposureMode === 'single' || acquisition.frameType !== 'LIGHT') return {}
	const { everyFrames } = settings

	if (settings.method === 'guided') {
		if (!guideCamera) return { blocker: 'Assign a Guide Camera in Equipment Setup to dither through guiding.' }
		if (!guidingSession?.active) return { blocker: 'Start guiding with the Guide Camera to dither through it.' }
		if (guidingSession.state !== 'guiding') return { blocker: `${guidingSession.cameraName} is not guiding.` }
		return { dither: { method: 'guided', everyFrames, guidingSessionId: guidingSession.sessionId, amount: { unit: 'guidePixel', value: guiding.ditherPixels }, raOnly: guiding.ditherRaOnly, settle: { ...guiding.settle } } }
	}

	if (!mount) return { blocker: 'Assign a Mount in Equipment Setup to dither it.' }
	const fields = { method: 'mount', everyFrames, mount, amount: settings.amount, raOnly: settings.raOnly, pattern: settings.pattern, settleTime: settings.settleTime } as const
	// A GoTo needs no guide output, but the one of the setup drives the mount, so the capture keeps it from guiding meanwhile.
	if (settings.movement === 'slew') return { dither: { ...fields, ...(guideOutput && { guideOutput }), movement: 'slew' } }

	if (!guideOutput) return { blocker: 'Assign a Guide Output in Equipment Setup to dither by guide pulses.' }
	const { rightAscensionDirection, declinationDirection, maxPulseDuration } = mountSettings
	return { dither: { ...fields, movement: 'pulse', guideOutput, maxPulseDuration, rightAscensionDirection, declinationDirection } }
}

// Returns the devices every capture of a setup's cameras snoops into its frame headers: the mount, focuser, filter
// wheel, and rotator of the setup among the devices of the watched connections, each by its own connection and device
// ids, whatever connection the camera is on; a role with no device present is not snooped.
export function captureSnoop(setup: Readonly<EquipmentSetup>, runtime: Pick<DeviceView, 'devices'> = deviceState): CaptureSnoop {
	return { mount: deviceRef(roleDevice(setup, 'MOUNT', runtime)), focuser: deviceRef(roleDevice(setup, 'FOCUSER', runtime)), wheel: deviceRef(roleDevice(setup, 'FILTER_WHEEL', runtime)), rotator: deviceRef(roleDevice(setup, 'ROTATOR', runtime)) }
}

// Header keywords an INDI camera driver writes from each device it snoops.
const SNOOPED_KEYWORDS = {
	MOUNT: ['RA', 'DEC', 'OBJCTRA', 'OBJCTDEC', 'PIERSIDE', 'SITELAT', 'SITELONG'],
	FILTER_WHEEL: ['FILTER'],
	FOCUSER: ['FOCUSPOS'],
	ROTATOR: ['ROTATANG'],
} as const satisfies Partial<Record<EquipmentRole, readonly string[]>>

// Devices of a setup an INDI Main Camera cannot stamp into its frame headers, and the keywords its frames lack.
export interface SnoopGap {
	// Roles whose device is on another connection than the camera.
	readonly roles: readonly (keyof typeof SNOOPED_KEYWORDS)[]
	// Header keywords those devices would have written.
	readonly keywords: readonly string[]
}

// Returns what the frames of the Main Camera of a setup lack in their headers when it is an INDI device and the mount,
// filter wheel, focuser, or rotator of the setup is on another connection, since an INDI driver only snoops the devices
// of its own server (or of the servers chained into it); undefined when nothing is lost. typeOf gives the backend of an
// open server connection. Nebulosa's own records of the frames are complete either way.
export function indiSnoopGap(setup: Readonly<EquipmentSetup>, runtime: Pick<DeviceView, 'devices'>, typeOf: (serverId: string) => ConnectionType | undefined): SnoopGap | undefined {
	const camera = roleDevice(setup, 'MAIN_CAMERA', runtime)
	if (!camera || typeOf(camera.connectionId) !== 'INDI') return undefined
	const roles = (Object.keys(SNOOPED_KEYWORDS) as (keyof typeof SNOOPED_KEYWORDS)[]).filter((role) => {
		const device = roleDevice(setup, role, runtime)
		return device !== undefined && device.connectionId !== camera.connectionId
	})
	return roles.length === 0 ? undefined : { roles, keywords: roles.flatMap((role) => SNOOPED_KEYWORDS[role]) }
}

// Formats a running countdown in seconds to the tenth, such as 3.2 or 12.0, so its width holds still as it ticks.
function tenths(value: number) {
	return (Math.round(value * 10) / 10).toFixed(1)
}

// Why a capture failed, completing "Failed: …", by the reason the server reports.
const CAPTURE_FAILURE_REASONS: Readonly<Record<NonNullable<CaptureSession['reason']>, string>> = {
	busy: 'the camera was busy',
	aborted: 'it was aborted',
	disconnected: 'the camera disconnected',
	removed: 'the camera was removed',
	timeout: 'the camera did not finish in time',
	alert: 'the driver reported an error',
	commandFailed: 'the command could not be confirmed',
	unexpectedState: 'the camera refused it in its current state',
}

// Returns what a session is doing, for the status line: the move of the wheel to or back from the dark filter, that it
// stops after the frame in flight, the exposure progress, the delay left, or the outcome, a failure with its cause.
// Progress is shown only when the driver reports it.
export function captureStatus(session: CaptureSession): string {
	const { exposure, delay, darkFilter } = session
	const total = session.request.exposureTime
	const running = captureRunning(session)
	if (running && darkFilter?.state === 'moving' && !darkFilter.error) return 'Moving to the dark filter'
	if (running && darkFilter?.state === 'restoring') return `Restoring ${darkFilter.fromName ?? 'the filter'}`
	if (session.stopping && running) return 'Stopping after this frame'

	switch (session.phase) {
		case 'starting':
			return 'Starting'
		case 'exposing':
			return exposure ? `Exposing — ${tenths(exposure.elapsedTime / 1000000)} / ${formatExposureTime(total)}` : 'Exposing'
		case 'reading':
			return 'Reading Frame'
		case 'saving':
			return 'Saving Frame'
		case 'waiting':
			return delay ? `Waiting — ${tenths(delay.remainingTime / 1000000)} s` : 'Waiting'
		case 'dithering':
			return session.dither?.settling ? 'Settling' : 'Dithering'
		case 'paused':
			return session.suspension?.state === 'released' ? 'Paused — Resume or Stop' : `Paused by ${session.suspension?.holder ?? 'a tool'}`
		case 'completed':
			return 'Completed'
		case 'stopped':
			return 'Stopped'
		case 'aborted':
			return 'Aborted'
		case 'failed':
			return session.error ? `Failed: ${session.error}` : session.reason ? `Failed: ${CAPTURE_FAILURE_REASONS[session.reason]}` : 'Failed'
	}
}

// Returns where the dark filter of a session stands, for a data row: the slot it holds the wheel at, the move, or what the
// end of the capture left the wheel at.
export function captureDarkFilterText({ slot, name, from, fromName, state }: CaptureDarkFilterProgress): string {
	switch (state) {
		case 'pending':
			return 'Not moved yet'
		case 'moving':
			return 'Moving'
		case 'inPlace':
			return from === slot ? `Slot ${slot + 1}: ${name}, where the wheel stood` : `Slot ${slot + 1}: ${name}`
		case 'restoring':
			return `Restoring ${fromName ?? 'the filter'}`
		case 'restored':
			return `Restored ${fromName ?? `slot ${(from ?? 0) + 1}`}`
		case 'notRestored':
			return `Stayed at slot ${slot + 1}: ${name}`
	}
}

// Returns the least time a running fixed capture still takes, in seconds: the exposures and delays left, less the part of
// the exposure or delay in flight already done. Readout, saving, and dithers are not counted, so the capture ends at
// this time or later; undefined for a loop or an ended capture.
export function captureRemaining(session: Pick<CaptureSession, 'phase' | 'count' | 'captured' | 'exposure' | 'delay' | 'request'>): number | undefined {
	if (!captureRunning(session) || session.count === undefined) return undefined
	const { exposureTime, delay } = session.request
	const frames = Math.max(0, session.count - session.captured)
	const exposing = session.phase === 'exposing' && session.exposure ? Math.max(0, session.exposure.elapsedTime) / 1e6 : 0
	const waiting = session.phase === 'waiting' && session.delay ? Math.max(0, session.delay.remainingTime) / 1e6 : 0
	return Math.max(0, frames * exposureTime + Math.max(0, frames - 1) * delay - exposing + waiting)
}

// Returns the frames of a session as a bare count: taken out of requested ("12 / 30"), or taken so far for a loop ("152").
export function captureFrames(session: Pick<CaptureSession, 'captured' | 'count'>): string {
	return session.count === undefined ? String(session.captured) : `${session.captured} / ${session.count}`
}

// Returns the frame count of a session as a phrase: taken out of requested, or taken so far for a loop.
export function captureCount(session: Pick<CaptureSession, 'captured' | 'count'>): string {
	return `Captured ${captureFrames(session)}`
}

// State of a frame's file: not-saved for a frame that is only previewed, otherwise its CaptureFileState.
export type FileState = 'not-saved' | NonNullable<CaptureFrame['file']>

// Label of each file state.
export const FILE_STATE_LABELS: Readonly<Record<FileState, string>> = { 'not-saved': 'Not Saved', saving: 'Saving', saved: 'Saved', failed: 'Save Failed' }

// Returns the state of a frame's file.
export function fileState(frame: Pick<CaptureFrame, 'file'>): FileState {
	return frame.file ?? 'not-saved'
}

// Returns the time a session has run, or ran, in seconds; now is Unix milliseconds.
export function captureElapsed(session: Pick<CaptureSession, 'startedAt' | 'endedAt'>, now: number) {
	return Math.max(0, ((session.endedAt ?? now) - session.startedAt) / 1000)
}

// Progress of a frame being exposed, in seconds and as a completed fraction.
export interface FrameProgressValue {
	// Exposure time elapsed, in seconds; >= 0.
	readonly elapsed: number
	// Exposure time left, in seconds; >= 0.
	readonly remaining: number
	// Completed part of the exposure, in [0, 1].
	readonly fraction: number
}

// Returns the progress of the frame being exposed from what the driver reports (times in microseconds, progress in
// percent); undefined before the driver reported any, or when it reports a progress that is not finite.
export function frameProgress(exposure: CameraCaptureTime | undefined): FrameProgressValue | undefined {
	if (!exposure || !Number.isFinite(exposure.progress)) return undefined
	return { elapsed: Math.max(0, exposure.elapsedTime) / 1e6, remaining: Math.max(0, exposure.remainingTime) / 1e6, fraction: Math.min(1, Math.max(0, exposure.progress / 100)) }
}
