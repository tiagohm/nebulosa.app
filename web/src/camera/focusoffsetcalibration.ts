import type { FocusOffsetCalibrationRequest, FocusOffsetCalibrationSession, FocusOffsetCalibrationState, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit } from '../http'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey } from './capture'
import { acceptSession, type CameraSessions, type CameraSessionSource, refreshSessions, sendSessionCommand } from './sessions'

// Calibrations of the focus offsets as this tab knows them. The server owns every session, whichever tab started it: the
// latest session of each camera arrives whole with every focusOffsetCalibration:updated event and, on every socket
// (re)open, with the snapshot. A start carries a token, so a retried request answers the session of the first one. The
// offsets a session measured are saved into the Equipment Setup only when the operator saves them.

// Calibration state of the tab.
export type FocusOffsetCalibrationRuntime = CameraSessions<FocusOffsetCalibrationSession>

// Calibration state of the tab.
export const focusOffsetCalibrationRuntime = proxy<FocusOffsetCalibrationRuntime>({ sessions: {}, pending: {}, errors: {} })

// Where the sessions are read and the refreshes of their snapshot (sessions.ts); the summary is the whole record.
const FOCUS_OFFSET_CALIBRATION_SESSIONS: CameraSessionSource = { url: '/api/focus-offset-calibration', refreshes: new SnapshotRefreshes() }

// Label of each session state.
export const FOCUS_OFFSET_CALIBRATION_STATE_LABELS: Readonly<Record<FocusOffsetCalibrationState, string>> = {
	changingFilter: 'Changing Filter',
	focusing: 'Focusing',
	stopping: 'Stopping…',
	completed: 'Completed',
	failed: 'Failed',
	cancelled: 'Stopped',
}

// Fewest and most rounds of a calibration.
export const CALIBRATION_ROUNDS = [1, 10] as const

// Returns the number of Auto Focus runs a calibration of filters filters over rounds rounds takes: the reference, then
// each filter followed by the reference, every round.
export function calibrationRunCount(filters: number, rounds: number) {
	return 1 + 2 * filters * rounds
}

// Returns whether a session is still running.
export function calibrationRunning(session: Pick<FocusOffsetCalibrationSession, 'endedAt'> | undefined): boolean {
	return session !== undefined && session.endedAt === undefined
}

// Applies a calibration event (acceptSession); any other event is ignored.
export function handleFocusOffsetCalibrationEvent(state: FocusOffsetCalibrationRuntime, event: ServerEvent) {
	if (event.type === 'focusOffsetCalibration:updated') acceptSession(state, FOCUS_OFFSET_CALIBRATION_SESSIONS.refreshes, event.session)
}

// Replaces the sessions with the server's snapshot (refreshSessions).
export function refreshFocusOffsetCalibration(state: FocusOffsetCalibrationRuntime, request: ApiFetch = browserFetch) {
	return refreshSessions(state, FOCUS_OFFSET_CALIBRATION_SESSIONS, request, () => undefined)
}

// Sends a command of a camera (sendSessionCommand).
function command(state: FocusOffsetCalibrationRuntime, key: string, url: string, body: unknown, request: ApiFetch) {
	return sendSessionCommand(state, key, url, jsonInit('POST', body), () => refreshFocusOffsetCalibration(state, request), request)
}

// Starts a calibration with a camera; its progress arrives as events.
export function startFocusOffsetCalibration(state: FocusOffsetCalibrationRuntime, connectionId: string, deviceId: string, body: Omit<FocusOffsetCalibrationRequest, 'token'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(connectionId, deviceId), deviceUrl(connectionId, 'camera', deviceId, 'focus-offset-calibration'), { ...body, token: nanoid() } satisfies FocusOffsetCalibrationRequest, request)
}

// Stops the calibration of a camera; the running Auto Focus restores as its request says.
export function stopFocusOffsetCalibration(state: FocusOffsetCalibrationRuntime, session: Pick<FocusOffsetCalibrationSession, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/focus-offset-calibration/${encodeURIComponent(session.sessionId)}/stop`, undefined, request)
}
