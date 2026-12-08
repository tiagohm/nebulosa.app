import type { Camera, Focuser, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationFailureReason, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceRequest, type ResourceReservationOwner, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'
import type { AutoFocusRequest, AutoFocusSessions } from './autofocus'
import { CameraSessionRegistry } from './camerasessions'
import { type ClientResolver, type CommandRequest, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { slotName } from './focusoffsets'
import { errorResponse } from './http'
import type { OperationDevice, OperationRegistry, ToolInvocation } from './operations'
import type { WheelCommands } from './wheels'

// Calibration of the focus offsets of the filters of a wheel from Auto Focus: one server-owned session per camera that,
// under one reservation of the camera, its focuser, and the wheel, runs Auto Focus through a reference filter and each
// calibrated filter in turn (R, F1, R, F2, R, … for every round), changing filters with the offsets known so far as starting
// points, and takes the offset of a filter as the best focus through it minus the mean of the best focuses through the
// reference just before and just after, which cancels a thermal drift linear in time; the offset of each filter is the
// median over the rounds. The session only measures: the operator reviews the offsets and their spread and saves them in
// the Equipment Setup. A run whose Auto Focus fails loses its samples and the session goes on; a filter change that fails
// ends it, and so does an Auto Focus stopped by anyone. Stopping cancels the Auto Focus running, which restores as its
// request says, and runs nothing more. Records live in memory, the latest session of each camera. Positions and offsets
// are in steps of the focuser.

// Body of POST /api/connections/:id/cameras/:deviceId/focus-offset-calibration.
export interface FocusOffsetCalibrationRequest extends CommandRequest {
	// Auto Focus of every run: its focuser, frames, detection, and routine; its snoop names the wheel whose filters are
	// calibrated, a device of the camera's connection. A focus filter is never used, and every filter takes the exposure
	// of capture.
	readonly autoFocus: Omit<AutoFocusRequest, 'token' | 'focusFilter' | 'exposures'>
	// Slot of the reference filter, 0-based.
	readonly reference: number
	// Slots calibrated against the reference, 0-based, in run order; at least one, the reference excluded.
	readonly filters: readonly number[]
	// Rounds of the whole sequence, >= 1.
	readonly rounds: number
	// Offsets known so far, in steps by 0-based slot, null when unknown; applied with each filter change, so every Auto
	// Focus starts near its best focus.
	readonly offsets: readonly (number | null)[]
}

// What a session is doing:
// - changingFilter: the wheel changes to the filter of the next run with the offsets known so far.
// - focusing: an Auto Focus runs through the filter in place.
// - stopping: a stop was requested and the running Auto Focus is ending.
// - completed: every run ended; the offsets of the filters with samples are measured.
// - failed: a filter change failed or a device was lost; reason and error say why.
// - cancelled: the session was stopped.
export type FocusOffsetCalibrationState = 'changingFilter' | 'focusing' | 'stopping' | 'completed' | 'failed' | 'cancelled'

// State of one Auto Focus run of a session.
export type FocusOffsetRunState = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

// One Auto Focus run of a session, through one filter.
export interface FocusOffsetCalibrationRun {
	// Slot of the filter, 0-based.
	readonly slot: number
	// Name of the filter, as the wheel reported it when the session started.
	readonly name: string
	// Whether the filter is the reference.
	readonly reference: boolean
	// Round of the run, from 1; 0 for the first reference run, which precedes every round.
	readonly round: number
	// State of the run.
	readonly state: FocusOffsetRunState
	// Best focus Auto Focus reached, in logical steps of the focuser; present once completed.
	readonly position?: number
	// Id of the Auto Focus session of the run, once it started.
	readonly autoFocusSessionId?: string
	// Why the run failed.
	readonly error?: string
}

// Offset of one calibrated filter.
export interface FocusOffsetCalibrationResult {
	// Slot of the filter, 0-based.
	readonly slot: number
	// Name of the filter.
	readonly name: string
	// Offset of each round with a run through the filter and through the reference before and after it, in steps.
	readonly samples: readonly number[]
	// Median of the samples, in steps (rounded); absent without samples.
	readonly offset?: number
	// Largest minus smallest sample, in steps; absent without samples.
	readonly spread?: number
}

// Session record published to clients.
export interface FocusOffsetCalibrationSession {
	// Id of the session.
	readonly sessionId: string
	// Id of the operation following the session.
	readonly operationId: string
	// Camera taking the frames.
	readonly camera: OperationDevice
	// Name of the camera.
	readonly cameraName: string
	// Filter wheel whose filters are calibrated.
	readonly wheel: OperationDevice
	// Name of the wheel.
	readonly wheelName: string
	// Focuser whose steps the offsets are in.
	readonly focuser: OperationDevice
	// Name of the focuser.
	readonly focuserName: string
	// Request the session runs with.
	readonly request: Omit<FocusOffsetCalibrationRequest, 'token'>
	// What the session is doing.
	readonly state: FocusOffsetCalibrationState
	// Every run, in order.
	readonly runs: readonly FocusOffsetCalibrationRun[]
	// Index of the run in progress in runs.
	readonly current?: number
	// Offset of each calibrated filter, in the order of the request, from the runs completed so far.
	readonly results: readonly FocusOffsetCalibrationResult[]
	// Why the session failed.
	readonly reason?: OperationFailureReason
	// Detail of the failure meant for people.
	readonly error?: string
	// Instant the session started, Unix milliseconds (UTC).
	readonly startedAt: number
	// Instant the session ended, Unix milliseconds (UTC).
	readonly endedAt?: number
	// Number of the latest change of the session, from 0, increasing with every published summary.
	readonly revision: number
}

// Snapshot of GET /api/focus-offset-calibration: the latest session of every camera.
export interface FocusOffsetCalibrationSnapshot {
	readonly sessions: readonly FocusOffsetCalibrationSession[]
}

// Response of an accepted session.
export interface FocusOffsetCalibrationStartResponse {
	// Id of the session, repeated by its focusOffsetCalibration:updated events.
	readonly sessionId: string
	// Id of the operation following the session.
	readonly operationId: string
}

// Notification published whenever a session changes.
export type FocusOffsetCalibrationEvent = { readonly type: 'focusOffsetCalibration:updated'; readonly session: FocusOffsetCalibrationSession }

// Receiver of calibration events.
export type FocusOffsetCalibrationListener = (event: FocusOffsetCalibrationEvent) => void

// A session while its service knows it.
interface Session {
	summary: FocusOffsetCalibrationSession
	// Aborted by a stop, so no further run starts.
	readonly controller: AbortController
	// Id of the Auto Focus session running, interrupted by a stop.
	autoFocusSessionId?: string
	// Resolved once the session ended and released its devices.
	readonly ended: PromiseWithResolvers<void>
}

// Returns the runs of a calibration: the reference, then each filter followed by the reference, for every round.
export function calibrationRuns(wheel: Pick<Wheel, 'names'>, reference: number, filters: readonly number[], rounds: number): FocusOffsetCalibrationRun[] {
	const run = (slot: number, round: number): FocusOffsetCalibrationRun => ({ slot, name: slotName(wheel, slot), reference: slot === reference, round, state: 'pending' })
	const runs = [run(reference, 0)]

	for (let round = 1; round <= rounds; round++) {
		for (const slot of filters) runs.push(run(slot, round), run(reference, round))
	}

	return runs
}

// Returns the offset of each calibrated filter from runs: for every completed run through it between two completed
// reference runs, its best focus minus the mean of theirs; the offset is the median of those samples, rounded.
export function calibrationResults(runs: readonly FocusOffsetCalibrationRun[], filters: readonly number[]): FocusOffsetCalibrationResult[] {
	return filters.map((slot) => {
		const samples: number[] = []
		let name = ''

		for (let index = 1; index + 1 < runs.length; index++) {
			const { position, state } = runs[index]
			if (runs[index].slot !== slot || runs[index].reference) continue
			name = runs[index].name
			const before = runs[index - 1]
			const after = runs[index + 1]
			if (state !== 'completed' || position === undefined || before.position === undefined || after.position === undefined) continue
			samples.push(position - (before.position + after.position) / 2)
		}

		if (samples.length === 0) return { slot, name, samples }
		const sorted = samples.toSorted((a, b) => a - b)
		return { slot, name, samples, offset: Math.round(medianOf(sorted)), spread: Math.max(...samples) - Math.min(...samples) }
	})
}

// Calibration sessions of the cameras of every open connection.
export class FocusOffsetCalibrations {
	// Latest session of each camera, and the session each start token started.
	readonly #sessions: CameraSessionRegistry<FocusOffsetCalibrationSession, Session>

	// Creates the service. client resolves an open connection id to its client, operations reserves the devices and
	// publishes the operation following each session, wheels changes the filters with their offsets, autoFocus runs each
	// Auto Focus under the reservation, and listener receives every session change synchronously.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly wheels: Pick<WheelCommands, 'admitMove'>,
		readonly autoFocus: Pick<AutoFocusSessions, 'admit' | 'interrupt'>,
		readonly listener: FocusOffsetCalibrationListener,
	) {
		this.#sessions = new CameraSessionRegistry(operations, (session) => listener({ type: 'focusOffsetCalibration:updated', session }))
	}

	// Returns the latest session of every camera.
	snapshot(): FocusOffsetCalibrationSnapshot {
		return { sessions: this.#sessions.summaries() }
	}

	// Starts a session. Responds 202 with FocusOffsetCalibrationStartResponse (a repeated token answers its session); its
	// progress and outcome arrive as focusOffsetCalibration:updated events. Responds 404 for an unknown camera, focuser, or
	// wheel, 409 when one is disconnected or held by another operation, and 422 for a request naming no wheel, a slot the
	// wheel does not have, no filter to calibrate, or a focuser that cannot move to a position.
	start(connectionId: string, deviceId: string, { token, ...request }: FocusOffsetCalibrationRequest): Response {
		const repeated = this.#sessions.repeated(token)
		if (repeated) return Response.json({ sessionId: repeated.summary.sessionId, operationId: repeated.summary.operationId } satisfies FocusOffsetCalibrationStartResponse, { status: 202 })

		const resolvedCamera = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!resolvedCamera.ok) return refusalResponse(resolvedCamera)
		const { focuser: focuserDevice, snoop } = request.autoFocus
		const resolvedFocuser = resolveConnected(this, focuserDevice.connectionId, 'focuser', focuserDevice.deviceId, 'Focuser')
		if (!resolvedFocuser.ok) return refusalResponse(resolvedFocuser)
		if (snoop?.wheel === undefined) return errorResponse('The calibration needs the filter wheel of the camera', 422, 'invalidParameter')
		const wheelDevice = { connectionId, deviceId: snoop.wheel }
		const resolvedWheel = resolveConnected(this, connectionId, 'wheel', snoop.wheel, 'Filter wheel')
		if (!resolvedWheel.ok) return refusalResponse(resolvedWheel)
		const camera = resolvedCamera.device
		const focuser = resolvedFocuser.device
		const wheel = resolvedWheel.device
		const { reference, filters, rounds } = request
		const valid = (slot: number) => Number.isInteger(slot) && slot >= 0 && slot < wheel.count
		if (!valid(reference) || !filters.every(valid)) return errorResponse('The filter wheel has no such slot', 422, 'invalidParameter')
		if (filters.length === 0 || filters.includes(reference)) return errorResponse('Choose at least one filter other than the reference', 422, 'invalidParameter')
		if (!(Number.isInteger(rounds) && rounds >= 1)) return errorResponse('The rounds must be a whole number of at least 1', 422, 'invalidParameter')
		if (!focuser.canAbsoluteMove) return errorResponse(`${focuser.name} cannot move to absolute positions, which the Auto Focus needs`, 422, 'unsupported')

		const sessionId = Bun.randomUUIDv7()
		const owner: ResourceReservationOwner = { id: sessionId, kind: 'focuser.offsetCalibration' }
		const resources = new Map<string, ResourceRequest>()
		for (const device of [camera, focuser, wheel]) resources.set(resourceKey(device), { key: resourceKey(device), device })
		const reserved = this.operations.arbiter.reserve(owner, Array.from(resources.values()))
		if (!reserved.ok) return errorResponse('The device is busy', 409, 'busy')
		const invocation: ToolInvocation = { reservation: reserved.reservation }

		const cameraDevice = { connectionId, deviceId }
		const runs = calibrationRuns(wheel, reference, filters, rounds)
		const session: Session = {
			summary: {
				sessionId,
				operationId: '',
				camera: cameraDevice,
				cameraName: camera.name,
				wheel: wheelDevice,
				wheelName: wheel.name,
				focuser: focuserDevice,
				focuserName: focuser.name,
				request: structuredClone(request),
				state: 'changingFilter',
				runs,
				results: calibrationResults(runs, filters),
				startedAt: Date.now(),
				revision: 0,
			},
			controller: new AbortController(),
			ended: Promise.withResolvers(),
		}

		const held = [cameraDevice, focuserDevice, wheelDevice].filter((device, index, all) => all.findIndex((other) => other.connectionId === device.connectionId && other.deviceId === device.deviceId) === index)
		const record = this.operations.run('focuser.offsetCalibration', held, token, async () => {
			try {
				await this.#run(session, camera, focuser, wheel, invocation)
			} finally {
				invocation.reservation.release()
				session.ended.resolve()
			}

			const { state, reason, error } = session.summary
			return state === 'completed' ? successfulOperationResult(undefined) : failedOperationResult(state === 'cancelled' ? 'aborted' : (reason ?? 'commandFailed'), error)
		})

		this.#sessions.adopt(resourceKey(camera), session, record.operationId)
		return Response.json({ sessionId, operationId: record.operationId } satisfies FocusOffsetCalibrationStartResponse, { status: 202 })
	}

	// Stops a running session: the running Auto Focus is stopped, restoring as its request says, a filter change finishes,
	// and no further run starts. Resolves once the devices were released. Responds 204, 404 when the session is unknown or
	// already ended.
	async stop(sessionId: string): Promise<Response> {
		const session = this.#sessions.find(sessionId)
		if (!session || session.summary.endedAt !== undefined) return errorResponse('No focus offset calibration is running with this id', 404, 'notFound')

		if (!session.controller.signal.aborted) {
			session.controller.abort()
			this.#sessions.update(session, { state: 'stopping' })
			if (session.autoFocusSessionId) await this.autoFocus.interrupt(session.autoFocusSessionId)
		}

		await session.ended.promise
		return new Response(null, { status: 204 })
	}

	// Runs every run of a session under the reservation of invocation and records how it ended.
	async #run(session: Session, camera: Camera, focuser: Focuser, wheel: Wheel, invocation: ToolInvocation) {
		const { request, sessionId, camera: cameraDevice, wheel: wheelDevice } = session.summary
		const { signal } = session.controller

		for (let index = 0; index < session.summary.runs.length; index++) {
			if (signal.aborted) return this.#end(session, 'cancelled')
			const run = session.summary.runs[index]
			this.#patchRun(session, index, { state: 'running' })

			if (wheel.position !== run.slot) {
				this.#sessions.update(session, { state: 'changingFilter', current: index })
				const admitted = this.wheels.admitMove(wheelDevice.connectionId, wheelDevice.deviceId, { token: `${sessionId}:filter:${index}`, slot: run.slot, focus: { focuser: request.autoFocus.focuser, offsets: request.offsets } }, invocation)
				if (!admitted.ok) return this.#end(session, 'failed', 'unexpectedState', `the change to ${run.name} was refused: ${admitted.error}`)
				const changed = await admitted.admission.finished
				if (changed.state === 'failed') return this.#end(session, signal.aborted ? 'cancelled' : 'failed', changed.reason, `the change to ${run.name} failed: ${changed.error ?? changed.reason}`)
				if (signal.aborted) return this.#end(session, 'cancelled')
			}

			this.#sessions.update(session, { state: 'focusing', current: index })
			const admitted = this.autoFocus.admit(cameraDevice.connectionId, cameraDevice.deviceId, { ...request.autoFocus, token: `${sessionId}:autofocus:${index}` }, invocation)
			if (!admitted.ok) return this.#end(session, 'failed', 'unexpectedState', `Auto Focus through ${run.name} was refused: ${admitted.error}`)
			session.autoFocusSessionId = admitted.sessionId
			this.#patchRun(session, index, { autoFocusSessionId: admitted.sessionId })
			if (signal.aborted) await this.autoFocus.interrupt(admitted.sessionId)
			const ended = await admitted.ended
			session.autoFocusSessionId = undefined

			if (ended.state === 'completed') {
				this.#patchRun(session, index, { state: 'completed', position: ended.finalPosition ?? ended.estimatedPosition })
			} else {
				this.#patchRun(session, index, { state: 'failed', error: ended.error ?? (ended.state === 'cancelled' ? 'stopped' : ended.reason) })
				// An Auto Focus stopped by its own stop, such as the status bar's, stops the calibration too.
				if (signal.aborted || ended.state === 'cancelled') return this.#end(session, 'cancelled')
				if (!camera.connected || !focuser.connected || !wheel.connected) return this.#end(session, 'failed', 'disconnected', 'a device of the calibration disconnected')
			}
		}

		this.#end(session, 'completed')
	}

	// Replaces a run of a session with patch applied, and the results it gives.
	#patchRun(session: Session, index: number, patch: Partial<FocusOffsetCalibrationRun>) {
		const runs = session.summary.runs.map((run, i) => (i === index ? { ...run, ...patch } : run))
		this.#sessions.update(session, { runs, results: calibrationResults(runs, session.summary.request.filters) })
	}

	// Ends a session in state, marking the runs never started as skipped.
	#end(session: Session, state: 'completed' | 'failed' | 'cancelled', reason?: OperationFailureReason, error?: string) {
		const runs = session.summary.runs.map((run) => (run.state === 'pending' || run.state === 'running' ? { ...run, state: 'skipped' as const } : run))
		this.#sessions.update(session, { state, runs, current: undefined, ...(reason !== undefined && { reason }), ...(error !== undefined && { error }), endedAt: Date.now() })
	}
}

// Routes of the calibration of the focus offsets.
export function createFocusOffsetCalibrationRoutes(calibrations: FocusOffsetCalibrations) {
	return {
		'/api/focus-offset-calibration': {
			// The latest calibration of every camera, started by any tab.
			GET: () => Response.json(calibrations.snapshot()),
		},
		'/api/focus-offset-calibration/:sessionId/stop': {
			// Stops a calibration; the running Auto Focus restores as its request says.
			POST: (req) => calibrations.stop(req.params.sessionId),
		},
		'/api/connections/:id/cameras/:deviceId/focus-offset-calibration': {
			// Starts a calibration with this camera; its progress and outcome arrive as focusOffsetCalibration:updated events.
			POST: async (req) => calibrations.start(req.params.id, req.params.deviceId, (await req.json()) as FocusOffsetCalibrationRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
