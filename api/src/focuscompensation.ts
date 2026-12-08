import type { Camera, Focuser } from 'nebulosa/src/devices/indi/device'
import type { FailedOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { type ClientResolver, type CommandRefusal, findDevice, refusal, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { type CompensationReference, compensationMoveRequired, compensationTarget, rebaseCompensation } from './focuscompensation.policy'
import type { FocuserCommands } from './focusers'
import { type OperationDevice, type OperationRegistry, settledResult, type ToolInvocation } from './operations'
import { sourceTemperature, type TemperatureSource } from './temperature'
import type { ServerEvent } from './websocket'

// Temperature compensation by Nebulosa: a long-lived, process-wide service that moves a focuser as the temperature of a
// thermometer changes, by the coefficient of the Temperature compensation relation of the Equipment Setup, so the focus
// found by Auto Focus or the operator holds through the night. It is enabled explicitly per focuser, with the camera it
// moves between the frames of and the thermometer it reads, and nothing re-enables it after a restart.
//
// It never holds the focuser: before each frame of its camera, whatever tool takes it (the frame gate registered on the
// capturer of the captures), it reads the thermometer and, when the focuser is free and has drifted by the minimum move,
// moves it inside a short operation of its own, so a frame is never taken while it moves. A focuser held by Auto Focus, a
// filter change, or any other operation is left alone for that frame. The reference (temperature and position) is set
// when it is enabled and again by every Auto Focus of the focuser that completes, with the temperature that Auto Focus read
// when it read the same thermometer; a move made by anything else shifts the reference by the same steps, so it is kept
// rather than undone. A disconnection or removal of the focuser, Stop on it during a move, or a move that fails ends it,
// as disabling it does; a failed move lets the frame go. A move cancelled by anything but Stop on the focuser, such as a
// sequence pausing the reservation it runs under or a safety command taking the focuser back, ends nothing: the focuser
// is compensated again at the next frame, if it is still free to it.
//
// A caller inside the process, such as a sequence that holds the focuser for the whole night, can admit it under its
// reservation instead: the focuser is then free when no operation holds it inside that reservation, its moves run inside
// it, and it ends (released) once the reservation no longer holds the focuser, since its owner ended what it lent.
// Positions are steps of the focuser's logical counter, temperatures °C, instants Unix milliseconds.

// Body of POST /api/connections/:id/focusers/:deviceId/compensation/enable.
export interface FocusCompensationEnableRequest {
	// Camera before whose frames the focuser moves: the Main Camera of the Equipment Setup.
	readonly camera: OperationDevice
	// Thermometer read.
	readonly source: TemperatureSource
	// Change of the best focus, steps per °C, signed, never 0.
	readonly coefficient: number
	// Smallest move made, steps, >= 0.
	readonly minimumMove: number
	// Largest distance from the reference position, steps, > 0.
	readonly maximumTotal: number
}

// What a compensated focuser does:
// - idle: in place for the temperature, or the correction is below the minimum move;
// - moving: moving before a frame;
// - busy: held by another operation at the last frame, left alone;
// - waiting: the thermometer reports no temperature.
export type FocusCompensationPhase = 'idle' | 'moving' | 'busy' | 'waiting'

// Focuser that Nebulosa compensates, as published.
export interface FocusCompensation {
	// Id of this enabling, which changes each time it is enabled.
	readonly compensationId: string
	readonly connectionId: string
	// Exact id of the focuser.
	readonly deviceId: string
	readonly request: FocusCompensationEnableRequest
	readonly phase: FocusCompensationPhase
	// Where the focus was found, and at what temperature.
	readonly reference: CompensationReference
	// Temperature read at the last frame, °C; absent before one, or while the thermometer reports none.
	readonly temperature?: number
	// Distance from the reference position the compensation applied, steps, signed.
	readonly applied: number
	// When it was enabled.
	readonly startedAt: number
}

// Why a compensation ended: disabled on request; stopped by Stop on the focuser; disconnected or removed with its focuser;
// failed with a move that failed; released with the reservation it was admitted under.
export type FocusCompensationEndReason = 'disabled' | 'stopped' | 'disconnected' | 'failed' | 'released'

// Outcome of asking for a compensation inside the process: the compensation, or why it was refused, with the status and
// code its route answers.
export type FocusCompensationAdmission = { readonly ok: true; readonly compensation: FocusCompensation } | CommandRefusal<string>

// Events of temperature compensation: a compensation changed, or ended (its compensation absent), and the end with its
// reason.
export type FocusCompensationEvent =
	| { readonly type: 'focusCompensation:updated'; readonly connectionId: string; readonly deviceId: string; readonly compensation?: FocusCompensation }
	| { readonly type: 'focusCompensation:ended'; readonly connectionId: string; readonly deviceId: string; readonly focuserName: string; readonly compensationId: string; readonly reason: FocusCompensationEndReason; readonly error?: string; readonly at: number }

// Snapshot of every compensated focuser.
export interface FocusCompensationSnapshot {
	readonly compensations: readonly FocusCompensation[]
}

// Compensated focuser and what the service keeps of it.
interface CompensationEntry {
	readonly compensationId: string
	readonly connectionId: string
	readonly deviceId: string
	// Resource key of the focuser, which no other compensation may share.
	readonly key: string
	readonly focuser: Focuser
	readonly request: FocusCompensationEnableRequest
	readonly startedAt: number
	phase: FocusCompensationPhase
	reference: CompensationReference
	// Logical position the compensation last found or left the focuser at.
	lastCommanded: number
	temperature?: number
	// Reservation it was admitted under, whose operations move the focuser; absent for one enabled by a person.
	readonly invocation?: ToolInvocation
}

// Temperature compensation of every open connection.
export class FocusCompensationService implements Disposable {
	// Compensated focusers, by resource key of the focuser.
	readonly #entries = new Map<string, CompensationEntry>()

	// Stops listening to the Stop of the focusers.
	readonly #unlisten: VoidFunction

	// Creates the service over the devices of every open connection: operations runs the moves, focusers moves the focusers
	// with their backlash compensation and tells of every Stop on one, and publish receives every event synchronously.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly focusers: FocuserCommands,
		readonly publish: (event: FocusCompensationEvent) => void,
	) {
		this.#unlisten = focusers.onStop((focuser) => this.#stopped(focuser))
	}

	// Returns every compensated focuser.
	snapshot(): FocusCompensationSnapshot {
		return { compensations: Array.from(this.#entries.values(), (entry) => this.#compensation(entry)) }
	}

	// Starts compensating a connected focuser from where it stands and what the thermometer reads now, and responds 200 with
	// FocusCompensation; the same focuser through the same ids answers itself. Responds 404 for an unknown focuser, 409
	// disconnected or conflict (compensated through another id), and 422 when the focuser cannot move to absolute positions,
	// the coefficient is 0, or the thermometer reports no temperature.
	enable(connectionId: string, deviceId: string, request: FocusCompensationEnableRequest, now: number = Date.now()): Response {
		const admitted = this.admit(connectionId, deviceId, request, undefined, now)
		return admitted.ok ? Response.json(admitted.compensation) : refusalResponse(admitted)
	}

	// Starts compensating a focuser as enable does, under the reservation of invocation when given, which must then hold the
	// focuser (409 busy otherwise). The same focuser through the same ids and the same reservation, or none, answers itself;
	// any other compensation of it is refused with 409 conflict, so a person's compensation is disabled before a caller
	// admits its own.
	admit(connectionId: string, deviceId: string, request: FocusCompensationEnableRequest, invocation?: ToolInvocation, now: number = Date.now()): FocusCompensationAdmission {
		const resolved = resolveConnected(this, connectionId, 'focuser', deviceId, 'Focuser')
		if (!resolved.ok) return resolved
		const focuser = resolved.device
		const key = resourceKey(focuser)
		const current = this.#entries.get(key)

		// A release publishes no event, so a compensation whose reservation no longer holds the focuser ends here first.
		if (current && !this.#released(current)) {
			if (current.connectionId === connectionId && current.deviceId === deviceId && current.invocation?.reservation === invocation?.reservation) return { ok: true, compensation: this.#compensation(current) }
			return refusal(current.connectionId === connectionId && current.deviceId === deviceId ? 'This focuser is already compensated; disable it first' : 'This focuser is already compensated through another connection', 409, 'conflict')
		}

		if (invocation && !this.operations.reserves(focuser, invocation)) return refusal('The device is busy', 409, 'busy')
		if (!focuser.canAbsoluteMove) return refusal(`${focuser.name} cannot move to absolute positions, which temperature compensation needs`, 422, 'unsupported')
		if (!(Number.isFinite(request.coefficient) && request.coefficient !== 0)) return refusal('Temperature compensation needs a coefficient', 422, 'invalidParameter')
		const temperature = sourceTemperature(this, request.source)
		if (temperature === undefined) return refusal('The thermometer reports no temperature', 422, 'unsupported')

		const position = this.focusers.mover.position(focuser)
		const entry: CompensationEntry = { compensationId: Bun.randomUUIDv7(), connectionId, deviceId, key, focuser, request: structuredClone(request), startedAt: now, phase: 'idle', reference: { temperature, position }, lastCommanded: position, temperature, ...(invocation && { invocation }) }
		this.#entries.set(key, entry)
		this.#publish(entry)
		return { ok: true, compensation: this.#compensation(entry) }
	}

	// Stops compensating a focuser, which stays where it is; responds 204, also when it was not compensated.
	disable(connectionId: string, deviceId: string): Response {
		const entry = this.#find(connectionId, deviceId)
		if (entry) this.#end(entry, 'disabled')
		return new Response(null, { status: 204 })
	}

	// Frame gate of camera: moves every focuser compensated before the frames of the camera to where the temperature puts it,
	// one after the other. Always lets the frame go.
	async gate(camera: Camera): Promise<FailedOperationResult | undefined> {
		for (const entry of this.#entries.values()) {
			if (findDevice(this, entry.request.camera.connectionId, 'camera', entry.request.camera.deviceId) === camera) await this.#compensate(entry)
		}

		return undefined
	}

	// Observes the events of the process: an Auto Focus of a compensated focuser that completed sets its reference, with the
	// temperature it read when it read the thermometer of the compensation, else with what that thermometer reads now; a
	// disconnection or removal of the focuser, or the close of its connection, ends its compensation; and every change of an
	// operation ends a compensation whose reservation no longer holds its focuser, as a run releases it when it ends.
	consume(event: ServerEvent) {
		switch (event.type) {
			case 'operation:updated':
				for (const entry of Array.from(this.#entries.values())) this.#released(entry)
				return
			case 'autofocus:updated': {
				const { session } = event
				const entry = this.#find(session.focuser.connectionId, session.focuser.deviceId)
				if (!entry || session.state !== 'completed' || session.finalPosition === undefined) return
				const read = session.request.temperatureSource
				const { source } = entry.request
				const sameSource = read?.type === source.type && read.connectionId === source.connectionId && read.deviceId === source.deviceId
				const temperature = (sameSource ? session.temperature : undefined) ?? sourceTemperature(this, source)
				if (temperature === undefined) return
				entry.reference = { temperature, position: session.finalPosition }
				entry.lastCommanded = session.finalPosition
				this.#publish(entry)
				return
			}
			case 'device:updated':
				if (!event.connected) this.#endOf(event.connectionId, event.id, 'disconnected')
				return
			case 'device:removed':
				this.#endOf(event.connectionId, event.id, 'disconnected')
				return
			case 'connection:close':
				for (const entry of this.#entries.values()) if (entry.connectionId === event.id) this.#end(entry, 'disconnected')
		}
	}

	// Stops compensating every focuser.
	[Symbol.dispose]() {
		this.#unlisten()
		this.#entries.clear()
	}

	// Ends, as stopped, the compensation of a focuser that Stop is asked on during its move.
	#stopped(focuser: Focuser) {
		const entry = this.#entries.get(resourceKey(focuser))
		if (entry?.phase === 'moving') this.#end(entry, 'stopped')
	}

	// Moves a focuser to where the temperature puts it, when it is free, connected, and drifted by the minimum move, and
	// records what it found.
	async #compensate(entry: CompensationEntry): Promise<void> {
		const { focuser, request } = entry
		if (!focuser.connected) return this.#end(entry, 'disconnected')

		const temperature = sourceTemperature(this, request.source)
		entry.temperature = temperature

		if (temperature === undefined) {
			entry.phase = 'waiting'
			return this.#publish(entry)
		}

		if (this.#released(entry)) return

		if (!this.operations.admits(focuser, entry.invocation)) {
			entry.phase = 'busy'
			return this.#publish(entry)
		}

		const current = this.focusers.mover.position(focuser)
		entry.reference = rebaseCompensation(entry.reference, current, entry.lastCommanded)
		entry.lastCommanded = current
		const target = compensationTarget(entry.reference, temperature, request.coefficient, request.maximumTotal)

		if (!compensationMoveRequired(current, target, request.minimumMove)) {
			entry.phase = 'idle'
			return this.#publish(entry)
		}

		entry.phase = 'moving'
		this.#publish(entry)
		const handle = this.operations.scope(entry.invocation).start<void>('focuser.temperatureCompensation', [{ key: entry.key, device: focuser }], (context) => this.focusers.mover.moveTo(context, focuser, target))
		this.operations.track('focuser.temperatureCompensation', [{ connectionId: entry.connectionId, deviceId: entry.deviceId }], handle.result)
		const moved = await settledResult(handle.result)
		if (this.#entries.get(entry.key) !== entry) return

		// Stop on the focuser ended it already (see #stopped): any other cancellation, such as a drain or a revoke of the
		// reservation, leaves it to the next frame, or to the release of the reservation.
		if (!moved.ok && moved.reason !== 'aborted') {
			const reason: FocusCompensationEndReason = moved.reason === 'disconnected' || moved.reason === 'removed' ? 'disconnected' : 'failed'
			return this.#end(entry, reason, reason === 'failed' ? (moved.error ?? `The focuser could not move (${moved.reason})`) : undefined)
		}

		if (this.#released(entry)) return
		entry.lastCommanded = this.focusers.mover.position(focuser)
		entry.phase = 'idle'
		this.#publish(entry)
	}

	// Ends a compensation admitted under a reservation that no longer holds its focuser, and returns whether it did.
	#released(entry: CompensationEntry) {
		if (!entry.invocation || this.operations.reserves(entry.focuser, entry.invocation)) return false
		this.#end(entry, 'released')
		return true
	}

	// Ends the compensation of a focuser of a connection, if any.
	#endOf(connectionId: string, deviceId: string, reason: FocusCompensationEndReason) {
		const entry = this.#find(connectionId, deviceId)
		if (entry) this.#end(entry, reason)
	}

	// Forgets a compensation and publishes why it ended.
	#end(entry: CompensationEntry, reason: FocusCompensationEndReason, error?: string) {
		if (this.#entries.get(entry.key) !== entry) return
		this.#entries.delete(entry.key)
		this.publish({ type: 'focusCompensation:updated', connectionId: entry.connectionId, deviceId: entry.deviceId })
		this.publish({ type: 'focusCompensation:ended', connectionId: entry.connectionId, deviceId: entry.deviceId, focuserName: entry.focuser.name, compensationId: entry.compensationId, reason, ...(error !== undefined && { error }), at: Date.now() })
	}

	// Returns the compensation of a focuser, by the ids it was enabled with.
	#find(connectionId: string, deviceId: string) {
		for (const entry of this.#entries.values()) if (entry.connectionId === connectionId && entry.deviceId === deviceId) return entry
		return undefined
	}

	// Publishes the state of a compensation.
	#publish(entry: CompensationEntry) {
		if (this.#entries.get(entry.key) !== entry) return
		this.publish({ type: 'focusCompensation:updated', connectionId: entry.connectionId, deviceId: entry.deviceId, compensation: this.#compensation(entry) })
	}

	// Returns a compensation as published.
	#compensation(entry: CompensationEntry): FocusCompensation {
		const { compensationId, connectionId, deviceId, request, phase, reference, lastCommanded, temperature, startedAt } = entry
		return { compensationId, connectionId, deviceId, request, phase, reference, applied: lastCommanded - reference.position, startedAt, ...(temperature !== undefined && { temperature }) }
	}
}

// Routes of temperature compensation.
export function createFocusCompensationRoutes(compensation: FocusCompensationService) {
	return {
		'/api/focus-compensation': {
			// Every focuser Nebulosa compensates for the temperature; their changes arrive as focusCompensation:updated events.
			GET: () => Response.json(compensation.snapshot()),
		},
		'/api/connections/:id/focusers/:deviceId/compensation/enable': {
			// Starts compensating a focuser for the temperature (FocusCompensationEnableRequest); idempotent.
			POST: async (req) => compensation.enable(req.params.id, req.params.deviceId, (await req.json()) as FocusCompensationEnableRequest),
		},
		'/api/connections/:id/focusers/:deviceId/compensation/disable': {
			// Stops compensating a focuser; idempotent.
			POST: (req) => compensation.disable(req.params.id, req.params.deviceId),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
