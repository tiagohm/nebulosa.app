import type { WheelCommander } from 'nebulosa/src/devices/commanders/wheel'
import type { Camera, Wheel } from 'nebulosa/src/devices/indi/device'
import { type OperationResult, type OperationScope, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceReservation, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { settleOnAbort } from 'nebulosa/src/observation/guiding/ditherer'
import { type ClientResolver, type CommandErrorCode, type CommandRefusal, type DeviceContext, refusal, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { slotName } from './focusoffsets'
import type { OperationDevice, OperationRegistry, ToolInvocation } from './operations'

// Dark filter of Camera Acquisition: the slot of the setup's Filter Wheel the operator designated in the Equipment Setup as
// holding an opaque blank, which a DARK or BIAS capture moves the wheel to before its first frame and back to the slot it
// found after its last. The designation is the operator's assertion, never checked against the light: a name proves
// nothing. The tab resolves it from the Equipment Setup and sends the slot with the name it saw, and a wheel that names
// the slot otherwise refuses the capture before anything moves. The wheel is reserved in the arbiter for the whole capture
// (unless the caller's invocation already reserves it), so no filter change interleaves; it moves only between frames, by
// the raw commander of the wheels, never through a filter change with focus offsets, and the focuser is never held nor
// moved: the focus of the filter in place before the darks is the focus after them. A wheel cannot be aborted, so a stop
// during a move waits for it to stand before the restore. A wheel sharing its hardware with the camera cannot move beside
// the capture's own hold of that hardware, so it is refused. A restore that fails is reported and never fails a capture
// that succeeded.

// Opaque slot a light-blocked capture moves the setup's wheel to before its first frame and back from after its last.
export interface CaptureDarkFilter {
	// Filter wheel, by its exact connection and device ids.
	readonly wheel: OperationDevice
	// Slot of the opaque blank, 0-based.
	readonly slot: number
	// Name the tab saw for the slot when it resolved the designation; the capture is refused when the wheel names it
	// otherwise now.
	readonly name: string
}

// Where the dark filter of a capture stands:
// - pending: admitted; the wheel has not been moved yet.
// - moving: the wheel is moving to the dark filter.
// - inPlace: the wheel stands at the dark filter.
// - restoring: the capture ended and the wheel is moving back.
// - restored: the wheel is back at the slot the capture found.
// - notRestored: the wheel stayed away from the slot the capture found; error says why.
export type CaptureDarkFilterState = 'pending' | 'moving' | 'inPlace' | 'restoring' | 'restored' | 'notRestored'

// Dark filter of a capture as its session publishes it.
export interface CaptureDarkFilterProgress {
	// Slot of the opaque blank, 0-based.
	readonly slot: number
	// Name of that slot.
	readonly name: string
	// Slot the wheel stood at before the capture moved it, 0-based; absent until known.
	readonly from?: number
	// Name of that slot.
	readonly fromName?: string
	// Where it stands.
	readonly state: CaptureDarkFilterState
	// Why the wheel did not reach the dark filter or did not come back.
	readonly error?: string
}

// Refusal code of a dark filter whose slot the wheel names otherwise than the request.
export type CaptureDarkFilterErrorCode = 'darkFilterStale'

// Outcome of the restore of a dark filter at the end of its capture.
export interface CaptureDarkFilterRestoration {
	// restored: back at the slot the capture found; unchanged: the capture moved nothing; notRestored: away from it.
	readonly state: 'restored' | 'unchanged' | 'notRestored'
	// Why it did not come back.
	readonly error?: string
}

// What the dark filter of a capture lent to another reservation, to give back before the capture's next frame.
export interface CaptureDarkFilterLoan {
	// Moves the wheel back to the reservation of the capture at once. Returns whether nothing is left to take back: true once
	// it came back, or once the capture gave its reservation up or a revocation of the borrower revoked it too, and its moves
	// are then refused; false while an operation of the borrower holds it, or once the borrower was released (see
	// OperationRegistry.lend).
	readonly return: () => boolean
}

// Outcome of lending the dark filter of a capture: the loan, absent when the capture reserved nothing of its own, or why
// nothing moved.
export type CaptureDarkFilterLending = { readonly ok: true; readonly loan?: CaptureDarkFilterLoan } | { readonly ok: false; readonly error: string }

// Dark filter a capture prepared, from its admission to its end.
export interface CaptureDarkFilterPlan {
	readonly ok: true
	// Wheel it moves.
	readonly wheel: Wheel
	// Slot the wheel stood at when the capture first moved it, 0-based; undefined until enter ran.
	readonly from: () => number | undefined
	// Moves the wheel to the dark filter unless it stands there, and resolves once the wheel reports standing at it, or with
	// why it did not. The first call records the slot the capture found. An abort of signal resolves at once while the wheel
	// goes on, which finish waits for. Never rejects.
	readonly enter: (signal: AbortSignal) => Promise<OperationResult<void>>
	// Returns why the wheel no longer stands at the dark filter, or undefined when it does. Synchronous, from the state the
	// wheel reports.
	readonly check: () => string | undefined
	// Waits for a move in flight, moves the wheel back to the slot the capture found when the capture moved it, and gives
	// back the reservation. The return runs in the cleanup of an operation of the reservation that lives as long as the
	// capture, so a caller draining or revoking its reservation has it run, and awaits it, before the drain resolves; finish
	// then answers what it did. Idempotent; never rejects.
	readonly finish: () => Promise<CaptureDarkFilterRestoration>
	// Lends the wheel the capture reserved to another reservation, at once, while the capture is paused between two frames;
	// nothing is lent when the caller's invocation reserves the wheel. Refused while a move holds the wheel.
	readonly lend: (to: ResourceReservation) => CaptureDarkFilterLending
}

// Outcome of preparing the dark filter of a capture: its plan, or why the capture is refused.
export type CaptureDarkFilterPreparation = CaptureDarkFilterPlan | CommandRefusal<CommandErrorCode | CaptureDarkFilterErrorCode>

// Kind of the reservation of the wheel a capture through the dark filter holds, for diagnostics.
const RESERVATION_KIND = 'camera.capture.darkFilter'

// Kind of the operation of the reservation, holding no device, whose cleanup returns the wheel from the dark filter.
const RETURN_KIND = 'camera.capture.darkFilterReturn'

// Returns why the dark filter at slot (0-based) named name cannot be used with wheel, with the status and code refusing it,
// or undefined when it can: a slot the wheel lacks, or a slot the wheel names otherwise than name, whatever the case and the
// surrounding blanks. An unnamed slot is "Slot n" from 1, as the Equipment Setup names it.
export function darkSlotProblem(wheel: Pick<Wheel, 'count' | 'names'>, slot: number, name: string): { readonly error: string; readonly status: 409 | 422; readonly code: 'invalidParameter' | CaptureDarkFilterErrorCode } | undefined {
	if (!(Number.isInteger(slot) && slot >= 0 && slot < wheel.count)) return { error: `The wheel has no slot ${slot + 1}`, status: 422, code: 'invalidParameter' }
	const reported = slotName(wheel, slot)
	if (reported.toLowerCase() !== name.trim().toLowerCase()) return { error: `The dark filter was set for ${name.trim()}, but the wheel now names slot ${slot + 1} ${reported}`, status: 409, code: 'darkFilterStale' }
	return undefined
}

// Returns why wheel no longer stands at the dark filter at slot (0-based), or undefined when it does: disconnected, moving,
// or at another slot. The same wording for every tool that keeps a wheel at its dark slot.
export function darkSlotFault(wheel: Pick<Wheel, 'name' | 'connected' | 'moving' | 'position'>, slot: number): string | undefined {
	return !wheel.connected || wheel.moving || wheel.position !== slot ? `${wheel.name} left the dark slot` : undefined
}

// Dark filters of the camera captures.
export class CaptureDarkFilters implements DeviceContext {
	// Creates the service over the devices of every open connection. client resolves an open connection id to its client,
	// operations arbitrates the wheels the captures reserve, and wheels moves them, the commander shared with the wheel
	// commands so every move of a wheel is observed by the same handler.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly wheels: WheelCommander,
	) {}

	// Prepares the dark filter of a capture of camera before it is admitted, under the reservation of invocation when a
	// caller composing tools admits it: checks the wheel and the slot, and reserves the wheel unless invocation does.
	// Synchronous, so nothing changes between the checks and the admission. Refused with 404 for an unknown wheel, 409
	// disconnected, busy while another operation holds the wheel or the invocation does not reserve it, darkFilterStale when
	// the wheel names the slot otherwise, 422 invalidParameter for a slot the wheel lacks, and unsupported for a wheel that
	// shares its hardware with the camera.
	prepare(request: CaptureDarkFilter, camera: Camera, invocation?: ToolInvocation): CaptureDarkFilterPreparation {
		const resolved = resolveConnected(this, request.wheel.connectionId, 'wheel', request.wheel.deviceId, 'Filter wheel')
		if (!resolved.ok) return resolved
		const wheel = resolved.device
		const problem = darkSlotProblem(wheel, request.slot, request.name)
		if (problem) return refusal(problem.error, problem.status, problem.code)

		const key = resourceKey(wheel)
		// The capture holds the camera's hardware for its whole life, so a wheel of that hardware could only be moved inside it.
		if (key === resourceKey(camera)) return refusal(`${wheel.name} is built into the camera, so a capture cannot move it between its frames; use the Dark Library Wizard`, 422, 'unsupported')

		const owner = { id: Bun.randomUUIDv7(), kind: RESERVATION_KIND }
		let reserved: ToolInvocation | undefined

		if (invocation) {
			if (!this.operations.reserves(wheel, invocation)) return refusal('The filter wheel is not reserved by the invocation', 409, 'busy')
		} else {
			if (!this.operations.available(wheel)) return refusal(`${wheel.name} is busy`, 409, 'busy')
			const reservation = this.operations.arbiter.reserve(owner, [{ key, device: wheel }])
			if (!reservation.ok) return refusal(`${wheel.name} is busy`, 409, 'busy')
			reserved = { reservation: reservation.reservation }
		}

		// The moves run as roots of the reservation, beside the capture, which holds the camera through its own scope.
		const scope = this.operations.scope(invocation ?? reserved)
		const { slot } = request
		let from: number | undefined
		// Whether the capture commanded the wheel; set before the command, so a move interrupted halfway is restored too.
		let moved = false
		let inFlight: Promise<OperationResult<void>> | undefined
		let finished: Promise<CaptureDarkFilterRestoration> | undefined

		// Moves the wheel back to the slot the capture found, through scope, once the move in flight stood.
		const restore = async (restoring: OperationScope): Promise<CaptureDarkFilterRestoration> => {
			try {
				await inFlight
				if (!moved || from === undefined || from === slot) return { state: 'unchanged' }
				if (!wheel.connected) return { state: 'notRestored', error: `${wheel.name} is disconnected` }
				const restored = await this.wheels.moveTo(restoring, wheel, from)
				return restored.ok ? { state: 'restored' } : { state: 'notRestored', error: restored.error ?? restored.reason }
			} catch (error) {
				return { state: 'notRestored', error: Error.isError(error) ? error.message : String(error) }
			}
		}

		// The operation whose cleanup returns the wheel, ended by finish or by a cancellation of the reservation.
		const ending = Promise.withResolvers<void>()
		const outcome = Promise.withResolvers<CaptureDarkFilterRestoration>()
		const keeper = scope.start<void>(RETURN_KIND, [], async (context) => {
			context.onCleanup(async (restoring) => outcome.resolve(await restore(restoring)))
			await new Promise<void>((resolve) => {
				context.signal.addEventListener('abort', () => resolve(), { once: true })
				void ending.promise.then(resolve)
			})
			return successfulOperationResult(undefined)
		})
		// An operation refused before it ran, inside a reservation already cancelled, returns nothing.
		void keeper.result.then(() => outcome.resolve(moved && from !== undefined && from !== slot ? { state: 'notRestored', error: 'The reservation was cancelled' } : { state: 'unchanged' }))

		return {
			ok: true,
			wheel,
			from: () => from,
			enter: async (signal) => {
				await inFlight
				from ??= wheel.position
				if (!darkSlotFault(wheel, slot)) return successfulOperationResult(undefined)
				moved = true
				inFlight = this.wheels.moveTo(scope, wheel, slot)
				return await settleOnAbort(inFlight, signal)
			},
			check: () => darkSlotFault(wheel, slot),
			finish: () => {
				finished ??= (async (): Promise<CaptureDarkFilterRestoration> => {
					try {
						ending.resolve()
						return await outcome.promise
					} finally {
						reserved?.reservation.release()
					}
				})()

				return finished
			},
			lend: (to) => {
				if (!reserved) return { ok: true }
				const own = reserved.reservation
				const loan = this.operations.lend(own, to, [key])
				return loan ? { ok: true, loan } : { ok: false, error: `${wheel.name} is still moving to the dark filter` }
			},
		}
	}
}
