import type { Camera, Focuser, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceReservation, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { settleOnAbort } from 'nebulosa/src/observation/guiding/ditherer'
import { type ClientResolver, type CommandErrorCode, type CommandRefusal, type DeviceContext, refusal, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { type FilterChanger, filterChangeResources, type FilterFocusOffsets, focusOffsetDelta, type ResolvedFocusOffsets, slotName } from './focusoffsets'
import { type OperationDevice, type OperationProgressReporter, type OperationRegistry, type ResourceLoan, settledResult, type ToolInvocation } from './operations'

// Filter of Camera Acquisition: the filter of the setup's Filter Wheel the operator chose for the frames of a LIGHT or FLAT
// capture, which the capture changes to before its first frame, with the focus offsets of the setup, and leaves in place
// at its end, since the next frames are wanted through it too. The tab resolves the filter by its name and sends the slot
// with the name it saw, and a wheel that names the slot otherwise refuses the capture before anything moves. The change
// runs once, as one filter change of the changer shared with the wheel commands (focusoffsets.ts): a target outside the
// travel of the focuser refuses the capture, and a change that fails ends it before any exposure. A wheel already at the
// slot moves nothing. Whether the focuser takes part is decided from the slot the wheel stands at when the change starts,
// not when the capture was admitted, since a tool the capture ran under, or lent the wheel to, may have moved it since.
//
// The wheel is reserved in the arbiter from the admission to the end of the capture (unless the caller's invocation
// already reserves it), so no other filter change interleaves with its frames, and is lent with the camera to a tool that
// pauses the capture. The focuser is reserved only until the change stood: between the frames it belongs to whatever
// keeps the focus, such as the temperature compensation or the Auto Focus of a tool that paused the capture. A wheel
// cannot be aborted, so a stop during the change waits for it to stand. A wheel or a focuser sharing its hardware with
// the camera cannot move beside the capture's own hold of that hardware, so it is refused.

// Filter a capture changes the setup's wheel to before its first frame, and leaves in place.
export interface CaptureFilter {
	// Filter wheel, by its exact connection and device ids.
	readonly wheel: OperationDevice
	// Slot to change to, 0-based.
	readonly slot: number
	// Name the tab saw for the slot; the capture is refused when the wheel names it otherwise now.
	readonly name: string
	// Focus offsets applied with the change; absent changes the filter only.
	readonly focus?: FilterFocusOffsets
}

// Where the filter of a capture stands:
// - pending: admitted; the change has not started yet.
// - changing: the wheel is moving to the filter, or the focuser by its offset.
// - inPlace: the wheel stands at the filter, with its focus offset applied.
// - failed: the change failed; error says why.
export type CaptureFilterState = 'pending' | 'changing' | 'inPlace' | 'failed'

// Filter of a capture as its session publishes it.
export interface CaptureFilterProgress {
	// Slot of the filter, 0-based.
	readonly slot: number
	// Name of that slot.
	readonly name: string
	// Where it stands.
	readonly state: CaptureFilterState
	// Step of the change in flight, as the changer words it, such as "Changing to Ha" or "Focus offset +35".
	readonly step?: string
	// Why the change failed.
	readonly error?: string
}

// Refusal code of a filter whose slot the wheel names otherwise than the request.
export type CaptureFilterErrorCode = 'filterStale'

// Outcome of lending the filter wheel of a capture: the loan, absent when the capture reserved nothing of its own, or why
// nothing moved.
export type CaptureFilterLending = { readonly ok: true; readonly loan?: ResourceLoan } | { readonly ok: false; readonly error: string }

// Filter a capture prepared, from its admission to its end.
export interface CaptureFilterPlan {
	readonly ok: true
	// Wheel it changes.
	readonly wheel: Wheel
	// Changes the filter, with its focus offset, unless the wheel stands at it, and resolves once the wheel and the focuser
	// stand at their targets, or with why they did not. The change starts once: a later call answers the same change, and
	// report, which receives its steps, is the one of the first call. An abort of signal resolves at once while the wheel
	// goes on, which finish waits for. Never rejects.
	readonly enter: (signal: AbortSignal, report: OperationProgressReporter) => Promise<OperationResult<void>>
	// Waits for a change in flight and gives back the reservation, leaving the wheel where it stands, and resolves how the
	// change ended, which a capture interrupted while it ran never learned from enter; undefined when it never started.
	// Idempotent; never rejects.
	readonly finish: () => Promise<OperationResult<void> | undefined>
	// Lends what the capture reserved to another reservation, at once, while the capture is paused between two frames;
	// nothing is lent when the caller's invocation reserves the wheel. Refused while the change holds the wheel.
	readonly lend: (to: ResourceReservation) => CaptureFilterLending
}

// Outcome of preparing the filter of a capture: its plan, or why the capture is refused.
export type CaptureFilterPreparation = CaptureFilterPlan | CommandRefusal<CommandErrorCode | CaptureFilterErrorCode>

// Kind of the reservation of the wheel a capture through a filter holds, for diagnostics.
const RESERVATION_KIND = 'camera.capture.filter'

// Kind of the operation that changes the filter of a capture, the one of every filter change.
const CHANGE_KIND = 'filterChange'

// Filters of the camera captures.
export class CaptureFilters implements DeviceContext {
	// Creates the service over the devices of every open connection. client resolves an open connection id to its client,
	// operations arbitrates the wheels and focusers the captures reserve, and changer changes the filters, the one shared
	// with the wheel commands so every move of a wheel is observed by the same handler.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly changer: FilterChanger,
	) {}

	// Prepares the filter of a capture of camera before it is admitted, under the reservation of invocation when a caller
	// composing tools admits it: checks the wheel, the slot, and the focuser its focus offset moves, and reserves them
	// unless invocation does. Synchronous, so nothing changes between the checks and the admission. Refused with 404 for an
	// unknown wheel or focuser, 409 disconnected, busy while another operation holds one or the invocation does not reserve
	// it, filterStale when the wheel names the slot otherwise, 422 invalidParameter for a slot the wheel lacks, and
	// unsupported for a focuser that cannot move to a position or reach the target of the offset, or a wheel or focuser that
	// shares its hardware with the camera.
	prepare(request: CaptureFilter, camera: Camera, invocation?: ToolInvocation): CaptureFilterPreparation {
		const resolved = resolveConnected(this, request.wheel.connectionId, 'wheel', request.wheel.deviceId, 'Filter wheel')
		if (!resolved.ok) return resolved
		const wheel = resolved.device
		const { slot } = request
		const name = request.name.trim()
		if (!(Number.isInteger(slot) && slot >= 0 && slot < wheel.count)) return refusal(`The wheel has no slot ${slot + 1}`, 422, 'invalidParameter')
		const reported = slotName(wheel, slot)
		if (reported.toLowerCase() !== name.toLowerCase()) return refusal(`Filter ${name} is not on the wheel: it now names slot ${slot + 1} ${reported}`, 409, 'filterStale')

		const wheelKey = resourceKey(wheel)
		// The capture holds the camera's hardware for its whole life, so a device of that hardware could only move inside it.
		if (wheelKey === resourceKey(camera)) return refusal(`${wheel.name} is built into the camera, so a capture cannot change its filter; change it in Equipment first`, 422, 'unsupported')

		// Resolves the focus offsets of a change from the slot the wheel stands at now, or why they cannot be applied. The
		// focuser takes part only when the change moves it: a known, non-zero offset from the filter in place.
		const resolveFocus = (): { readonly ok: true; readonly focus?: ResolvedFocusOffsets } | CommandRefusal => {
			if (!request.focus || !focusOffsetDelta(request.focus.offsets, wheel.position, slot)) return { ok: true }
			const found = resolveConnected(this, request.focus.focuser.connectionId, 'focuser', request.focus.focuser.deviceId, 'Focuser')
			if (!found.ok) return found
			const focuser = found.device
			if (!focuser.canAbsoluteMove) return refusal(`${focuser.name} cannot move to a position, which a focus offset needs`, 422, 'unsupported')
			if (resourceKey(focuser) === resourceKey(camera)) return refusal(`${focuser.name} is built into the camera, so a capture cannot apply a focus offset; change the filter in Equipment first`, 422, 'unsupported')
			const focus = { focuser, offsets: request.focus.offsets }
			const unreachable = this.changer.check(wheel, slot, focus)
			return unreachable ? refusal(`The focus offset of ${name} cannot be applied: ${unreachable}`, 422, 'unsupported') : { ok: true, focus }
		}

		const admitted = resolveFocus()
		if (!admitted.ok) return admitted
		const resources = filterChangeResources(wheel, admitted.focus?.focuser)
		const used = admitted.focus ? [wheel, admitted.focus.focuser] : [wheel]
		// Reservation of the capture's own: the wheel, and the focuser until the change stood.
		let held: ResourceReservation | undefined

		if (invocation) {
			if (!used.every((device) => this.operations.reserves(device, invocation))) return refusal('The filter wheel or the focuser is not reserved by the invocation', 409, 'busy')
		} else {
			const busy = used.find((device) => !this.operations.available(device))
			if (busy) return refusal(`${busy.name} is busy`, 409, 'busy')
			const reservation = this.operations.arbiter.reserve({ id: Bun.randomUUIDv7(), kind: RESERVATION_KIND }, resources)
			if (!reservation.ok) return refusal(`${wheel.name} is busy`, 409, 'busy')
			held = reservation.reservation
		}

		// Whether a reservation was not released yet, by its holder or by a revocation.
		const live = (reservation: ResourceReservation) => reservation.extend([]).ok

		// Gives the focuser back once the change stood, keeping the wheel for the frames: the wheel moves to a reservation of
		// its own at once, so no instant leaves it available. A wheel that cannot move there stays where it is reserved.
		const keepWheelOnly = () => {
			if (!held || held.resources.length <= 1 || !live(held)) return
			const kept = this.operations.arbiter.reserve({ id: Bun.randomUUIDv7(), kind: RESERVATION_KIND }, [])
			if (!kept.ok) return

			if (this.operations.arbiter.transfer(held, kept.reservation, [wheelKey]).ok) {
				held.release()
				held = kept.reservation
			} else {
				kept.reservation.release()
			}
		}

		// Returns why the change cannot hold a focuser the admission did not reserve, or undefined once it does: the
		// invocation must already reserve it, and the capture's own reservation takes it now, when nothing else holds it.
		const takeFocuser = (focuser: Focuser): string | undefined => {
			if (invocation) return this.operations.reserves(focuser, invocation) ? undefined : `${focuser.name} is not reserved by the invocation, so the focus offset of ${name} cannot be applied`
			const key = resourceKey(focuser)
			if (held && (held.resources.includes(key) || held.extend([{ key, device: focuser }]).ok)) return undefined
			return `${focuser.name} is busy, so the focus offset of ${name} cannot be applied`
		}

		// The change runs as a root of the reservation, beside the capture, which holds the camera through its own scope. Its
		// focus offsets are resolved again from the slot the wheel stands at now, and a focuser they need is taken before
		// anything moves.
		const change = async (report: OperationProgressReporter): Promise<OperationResult<void>> => {
			if (wheel.position === slot && !wheel.moving) return successfulOperationResult(undefined)
			const resolved = resolveFocus()
			if (!resolved.ok) return failedOperationResult('unexpectedState', resolved.error)
			const { focus } = resolved
			const refused = focus && takeFocuser(focus.focuser)
			if (refused) return failedOperationResult('unexpectedState', refused)
			const scope = this.operations.scope(invocation ?? (held && { reservation: held }))
			const changed = await settledResult(scope.start(CHANGE_KIND, filterChangeResources(wheel, focus?.focuser), (context) => this.changer.change(context, wheel, slot, focus, report)).result)
			return changed.ok ? successfulOperationResult(undefined) : changed
		}

		let entered: Promise<OperationResult<void>> | undefined
		let finished: Promise<OperationResult<void> | undefined> | undefined

		return {
			ok: true,
			wheel,
			enter: (signal, report) => {
				entered ??= change(report).finally(keepWheelOnly)
				return settleOnAbort(entered, signal)
			},
			finish: () => {
				finished ??= (async () => {
					const changed = await entered
					held?.release()
					return changed
				})()

				return finished
			},
			lend: (to) => {
				if (!held || !live(held)) return { ok: true }
				const loan = this.operations.lend(held, to, held.resources)
				return loan ? { ok: true, loan } : { ok: false, error: `${wheel.name} is still changing the filter` }
			},
		}
	}
}
