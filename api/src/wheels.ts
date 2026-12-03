import { WheelCommander } from 'nebulosa/src/devices/commanders/wheel'
import { admissionResponse, admitCommand, type ClientResolver, type CommandAdmission, type CommandRequest, connectedDevice, findDevice, refusal, resolveConnected, settle, stateResponse, unsupported, repeatedAdmission } from './commands'
import type { DeviceRegistry } from './devices'
import { type FilterFocusOffsets, FilterChanger, filterChangeResources, type FocusOffsetFocusers } from './focusoffsets'
import type { OperationDevice, OperationRegistry, ToolInvocation } from './operations'

// Filter wheel commands of every open connection, over the toolkit's WheelCommander: a change of slot and
// the renaming of the slots. Slots are 0-based, as the device model publishes them; the INDI 1-based
// numbering stays inside the toolkit, and the page shows slot numbers from 1. A change runs as a
// wheel.move operation that resolves once the wheel reports standing at the slot. A wheel has no abort, so
// a change is never interrupted, only waited for. A change may carry the focus offsets of the filters (focusoffsets.ts):
// it then holds the focuser too, moves the wheel, and applies the difference of the offsets to the focuser once the wheel
// arrived, in the same wheel.move operation, refused before anything moves while the camera it names is busy.

// Focus offset applied with a filter change.
export interface WheelFocusOffset extends FilterFocusOffsets {
	// Camera the wheel filters, the Main Camera of the Equipment Setup; the change is refused while it is busy, so the
	// focuser never moves under an exposure. Absent checks no camera.
	readonly camera?: OperationDevice
}

// Body of POST /api/connections/:id/wheels/:deviceId/move.
export interface WheelMoveRequest extends CommandRequest {
	// Slot to move to, 0-based.
	readonly slot: number
	// Focus offsets applied with the change; absent changes the filter only.
	readonly focus?: WheelFocusOffset
}

// Body of POST /api/connections/:id/wheels/:deviceId/names.
export interface WheelNamesRequest {
	// Filter names in slot order.
	readonly names: readonly string[]
}

// Filter wheel commands over the wheels of every open connection.
export class WheelCommands implements Disposable {
	// Commander driving the wheels and observing their moves.
	readonly #commander: WheelCommander
	// Filter changes with or without focus offset over the commander.
	readonly #changer: FilterChanger

	// Creates the commands over the device registry; client resolves an open connection id to its client,
	// operations runs and publishes every move, and focusers moves the focuser of a change with focus offset.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		focusers: FocusOffsetFocusers,
	) {
		this.#commander = new WheelCommander(devices.wheels)
		this.#changer = new FilterChanger(this.#commander, focusers)
	}

	// Commander of the wheels, shared with the services that move them inside their own operations (Flat
	// Wizard), so every move of one wheel is observed by the same handler.
	get commander(): WheelCommander {
		return this.#commander
	}

	// Filter changes over the commander, with or without focus offset, shared with the services that change filters inside
	// their own operations (Flat Wizard, Auto Focus, the calibration of the offsets).
	get changer(): FilterChanger {
		return this.#changer
	}

	// Responds with the state of a filter wheel, or 404.
	state(connectionId: string, deviceId: string): Response {
		return stateResponse(this, connectionId, 'wheel', deviceId, 'Filter wheel')
	}

	// Starts a change to a slot. Responds 202 with the operation id; 404, 409 disconnected or busy, 422 for
	// a slot the wheel does not have; with focus offsets, also 404 and 409 for the focuser, 409 while the camera is busy, and
	// 422 when the focuser cannot move to a position or the target of the offset lies outside its travel.
	move(connectionId: string, deviceId: string, request: WheelMoveRequest): Response {
		return admissionResponse(this.admitMove(connectionId, deviceId, request))
	}

	// Admits a change to a slot, under the invocation's reservation when given (which must then hold the wheel and, with
	// focus offsets, the focuser), and returns its operation, or its refusal as move answers it. A change with focus offsets
	// holds the wheel and the focuser in one wheel.move operation.
	admitMove(connectionId: string, deviceId: string, request: WheelMoveRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'wheel', deviceId, 'Filter wheel')
		if (!resolved.ok) return resolved
		const wheel = resolved.device
		const { slot, focus } = request
		if (!(Number.isInteger(slot) && slot >= 0 && slot < wheel.count)) return refusal('The wheel has no such slot', 422, 'invalidParameter')
		if (!focus) return admitCommand(this.operations, 'wheel.move', connectionId, wheel, request, (scope) => this.#commander.moveTo(scope, wheel, slot), invocation)

		const resolvedFocuser = resolveConnected(this, focus.focuser.connectionId, 'focuser', focus.focuser.deviceId, 'Focuser')
		if (!resolvedFocuser.ok) return resolvedFocuser
		const focuser = resolvedFocuser.device
		if (!focuser.canAbsoluteMove) return refusal(`${focuser.name} cannot move to a position, which a focus offset needs`, 422, 'unsupported')
		const camera = focus.camera && findDevice(this, focus.camera.connectionId, 'camera', focus.camera.deviceId)
		if (camera?.connected && !this.operations.admits(camera, invocation)) return refusal(`${camera.name} is busy; a filter change that moves the focuser waits until it is idle`, 409, 'busy')
		if (!this.operations.admits(wheel, invocation) || !this.operations.admits(focuser, invocation)) return refusal('The device is busy', 409, 'busy')
		const offsets = { focuser, offsets: focus.offsets }
		const unreachable = this.#changer.check(wheel, slot, offsets)
		if (unreachable) return refusal(`The focus offset cannot be applied: ${unreachable}`, 422, 'unsupported')

		const resources = filterChangeResources(wheel, focuser)
		const devices = resources.length === 1 ? [{ connectionId, deviceId }] : [{ connectionId, deviceId }, focus.focuser]
		const scope = this.operations.scope(invocation)
		const admission = this.operations.admit('wheel.move', devices, request.token, (report) => scope.start('filterChange', resources, (context) => this.#changer.change(context, wheel, slot, offsets, report)).result)
		return { ok: true, admission }
	}

	// Renames the slots. Responds 204 once the driver reports it, 504 when it never does (the new names arrive as a wheel:updated event); 404, 409
	// disconnected or busy, 422 when the wheel cannot rename its slots.
	async setNames(connectionId: string, deviceId: string, { names }: WheelNamesRequest): Promise<Response> {
		const wheel = connectedDevice(this, connectionId, 'wheel', deviceId, 'Filter wheel')
		if (wheel instanceof Response) return wheel
		if (!wheel.canSetNames) return unsupported('The wheel cannot rename its slots')
		return await settle(this.#commander.setNames(this.operations.coordinator, wheel, names), 'Renaming the slots')
	}

	// Stops observing the wheels; their operations belong to the operation registry.
	[Symbol.dispose]() {
		this.#commander.dispose()
	}
}

// Routes of the filter wheel commands.
export function createWheelRoutes(wheels: WheelCommands) {
	return {
		'/api/connections/:id/wheels/:deviceId': {
			// Slot, motion, and names of a filter wheel; 404 when the connection is not open or has no such wheel.
			GET: (req) => wheels.state(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/wheels/:deviceId/move': {
			// Starts a change of slot; the outcome arrives as operation:updated events.
			POST: async (req) => wheels.move(req.params.id, req.params.deviceId, (await req.json()) as WheelMoveRequest),
		},
		'/api/connections/:id/wheels/:deviceId/names': {
			// Renames the slots; the new names arrive as a wheel:updated event.
			POST: async (req) => wheels.setNames(req.params.id, req.params.deviceId, (await req.json()) as WheelNamesRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
