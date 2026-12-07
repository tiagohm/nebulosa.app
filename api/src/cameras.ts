import { CameraCommander } from 'nebulosa/src/devices/commanders/camera'
import type { Camera } from 'nebulosa/src/devices/indi/device'
import { applyCommand, type ClientResolver, type CommandRefusal, type CommandSettlement, refusal, resolveConnected, settlementResponse } from './commands'
import type { DeviceRegistry } from './devices'
import type { OperationRegistry, ToolInvocation } from './operations'

// Thermal commands of the cameras of every open connection, over the toolkit's CameraCommander: switching
// the cooler and setting its target temperature. Neither waits for the sensor to reach the target, which
// takes minutes and is reported as camera:capabilities events; the target is never shown as reached. Both
// acquire the camera, so they are refused while an exposure runs: changing the thermal state of a sensor
// that is integrating would leave a frame that looks plausible but cannot be calibrated. Acquisition stays
// in the capture service; nothing here starts or changes an exposure. A caller inside the process applies both under its
// reservation of the camera; ramping the target and waiting for the sensor are Camera Cooling's (cameracooling.ts).

// Why a camera is refused a cooling change while another operation holds it: changing the thermal state of a sensor that
// integrates would leave a frame that cannot be calibrated.
export const COOLING_BUSY = 'The camera is busy; cooling changes wait until the exposure ends, so the frame stays calibratable'

// Body of POST /api/connections/:id/cameras/:deviceId/cooler.
export interface CameraCoolerRequest {
	// Whether the cooler is to be on.
	readonly enabled: boolean
}

// Body of POST /api/connections/:id/cameras/:deviceId/temperature.
export interface CameraTemperatureRequest {
	// Target sensor temperature in degrees Celsius.
	readonly value: number
}

// Thermal commands over the cameras of every open connection.
export class CameraCommands implements Disposable {
	// Commander driving the cooling of the cameras, also used by the operations that cool a camera they hold.
	readonly commander: CameraCommander

	// Creates the commands over the device registry; client resolves an open connection id to its client and
	// operations arbitrates every command against the captures.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
	) {
		this.commander = new CameraCommander(devices.cameras)
	}

	// Switches the cooler. Responds 204 once the driver reports it, 504 when it never does (the new state arrives as a camera:capabilities event);
	// 404, 409 disconnected or capturing, 422 when the cooler cannot be switched.
	async setCooler(connectionId: string, deviceId: string, request: CameraCoolerRequest): Promise<Response> {
		return settlementResponse(await this.applyCooler(connectionId, deviceId, request))
	}

	// Switches the cooler under the invocation's reservation when given (which must then hold the camera), and resolves once
	// the driver reports it, or with its refusal as setCooler answers it. Never rejects.
	async applyCooler(connectionId: string, deviceId: string, { enabled }: CameraCoolerRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const camera = this.#available(connectionId, deviceId, invocation)
		if (!camera.ok) return camera
		if (!camera.device.hasCoolerControl) return refusal('The camera cannot switch its cooler', 422, 'unsupported')
		return await applyCommand(this.operations, camera.device, 'Switching the cooler', (scope) => this.commander.cooler(scope, camera.device, enabled), invocation)
	}

	// Sets the cooling target. Responds 204 once the driver reports it, 504 when it never does (cooling toward it, not once reached); 404, 409 disconnected or capturing, 422 when the
	// camera has no settable target.
	async setTemperature(connectionId: string, deviceId: string, request: CameraTemperatureRequest): Promise<Response> {
		return settlementResponse(await this.applyTemperature(connectionId, deviceId, request))
	}

	// Sets the cooling target under the invocation's reservation when given (which must then hold the camera), and resolves
	// once the driver reports it, or with its refusal as setTemperature answers it. Never rejects.
	async applyTemperature(connectionId: string, deviceId: string, { value }: CameraTemperatureRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const camera = this.#available(connectionId, deviceId, invocation)
		if (!camera.ok) return camera
		if (!camera.device.canSetTemperature) return refusal('The camera cannot set a target temperature', 422, 'unsupported')
		return await applyCommand(this.operations, camera.device, 'Setting the target temperature', (scope) => this.commander.temperature(scope, camera.device, value), invocation)
	}

	// Resolves the connected camera with this id on an open connection, or its refusal: 404, 409 disconnected, and 409 with an
	// explanation while a capture or any other operation holds it (without an invocation) or the invocation's reservation
	// does not hold it free (with one).
	#available(connectionId: string, deviceId: string, invocation?: ToolInvocation): { readonly ok: true; readonly device: Camera } | CommandRefusal {
		const resolved = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!resolved.ok) return resolved
		if (!this.operations.admits(resolved.device, invocation)) return refusal(COOLING_BUSY, 409, 'busy')
		return resolved
	}

	// Stops following the cameras: a command still waiting for its state ends by its timeout.
	[Symbol.dispose]() {
		this.commander.dispose()
	}
}

// Routes of the camera cooling commands.
export function createCameraRoutes(cameras: CameraCommands) {
	return {
		'/api/connections/:id/cameras/:deviceId/cooler': {
			// Switches the cooler; the new state arrives as a camera:capabilities event.
			POST: async (req) => cameras.setCooler(req.params.id, req.params.deviceId, (await req.json()) as CameraCoolerRequest),
		},
		'/api/connections/:id/cameras/:deviceId/temperature': {
			// Sets the cooling target; the sensor temperature arrives as camera:capabilities events.
			POST: async (req) => cameras.setTemperature(req.params.id, req.params.deviceId, (await req.json()) as CameraTemperatureRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
