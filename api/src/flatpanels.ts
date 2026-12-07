import { FlatPanelCommander } from 'nebulosa/src/devices/commanders/flatpanel'
import { applyCommand, type ClientResolver, type CommandSettlement, resolveConnected, settlementResponse, stateResponse } from './commands'
import type { DeviceRegistry } from './devices'
import type { OperationRegistry, ToolInvocation } from './operations'

// Flat panel commands of every open connection, over the toolkit's FlatPanelCommander: switching the light
// and setting its brightness, each answered only once the panel reports the commanded state. Each command
// acquires the panel while it waits for that confirmation, so it is refused while another operation, such
// as a flat sequence or the motion of the cover of the same flip-flat, holds the physical device. The light
// state is the one the panel reports, never inferred from the brightness. A caller inside the process applies both
// under its reservation of the panel.

// Body of POST /api/connections/:id/flat-panels/:deviceId/light.
export interface FlatPanelLightRequest {
	// Whether the light is to be on.
	readonly enabled: boolean
}

// Body of POST /api/connections/:id/flat-panels/:deviceId/intensity.
export interface FlatPanelIntensityRequest {
	// Brightness in the driver's own units; the commander keeps it inside the range the panel publishes.
	readonly value: number
}

// Flat panel commands over the panels of every open connection.
export class FlatPanelCommands implements Disposable {
	// Commander driving the panels.
	readonly #commander: FlatPanelCommander

	// Creates the commands over the device registry; client resolves an open connection id to its client and
	// operations arbitrates every command.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
	) {
		this.#commander = new FlatPanelCommander(devices.flatPanels)
	}

	// Commander of the panels, shared with the services that drive them inside their own operations (Flat
	// Wizard), so every command of one panel is confirmed by the same handler.
	get commander(): FlatPanelCommander {
		return this.#commander
	}

	// Responds with the state of a flat panel, or 404.
	state(connectionId: string, deviceId: string): Response {
		return stateResponse(this, connectionId, 'flatPanel', deviceId, 'Flat panel')
	}

	// Switches the light. Responds 204 once the panel reports the commanded state (which also arrives as a
	// flatPanel:updated event); 404, 409 disconnected or busy, or the failure of a refused or unconfirmed command.
	async setLight(connectionId: string, deviceId: string, request: FlatPanelLightRequest): Promise<Response> {
		return settlementResponse(await this.applyLight(connectionId, deviceId, request))
	}

	// Switches the light under the invocation's reservation when given (which must then hold the panel), and resolves
	// once the panel reports the commanded state, or with its refusal as setLight answers it. Never rejects.
	async applyLight(connectionId: string, deviceId: string, { enabled }: FlatPanelLightRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'flatPanel', deviceId, 'Flat panel')
		if (!resolved.ok) return resolved
		const panel = resolved.device
		return await applyCommand(this.operations, panel, 'Switching the light', (scope) => (enabled ? this.#commander.enable(scope, panel) : this.#commander.disable(scope, panel)), invocation)
	}

	// Sets the brightness. Responds 204 once the panel reports the value within half its step (which also
	// arrives as a flatPanel:updated event); 404, 409 disconnected or busy, or the failure of a refused or
	// unconfirmed command.
	async setIntensity(connectionId: string, deviceId: string, request: FlatPanelIntensityRequest): Promise<Response> {
		return settlementResponse(await this.applyIntensity(connectionId, deviceId, request))
	}

	// Sets the brightness under the invocation's reservation when given (which must then hold the panel), and resolves
	// once the panel reports the value within half its step, or with its refusal as setIntensity answers it. Never rejects.
	async applyIntensity(connectionId: string, deviceId: string, { value }: FlatPanelIntensityRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'flatPanel', deviceId, 'Flat panel')
		if (!resolved.ok) return resolved
		const panel = resolved.device
		return await applyCommand(this.operations, panel, 'Setting the brightness', (scope) => this.#commander.intensity(scope, panel, value), invocation)
	}

	// Stops observing the panels; their operations belong to the operation registry.
	[Symbol.dispose]() {
		this.#commander.dispose()
	}
}

// Routes of the flat panel commands.
export function createFlatPanelRoutes(flatPanels: FlatPanelCommands) {
	return {
		'/api/connections/:id/flat-panels/:deviceId': {
			// Light state of a flat panel; 404 when the connection is not open or has no such panel.
			GET: (req) => flatPanels.state(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/flat-panels/:deviceId/light': {
			// Switches the light; the new state arrives as a flatPanel:updated event.
			POST: async (req) => flatPanels.setLight(req.params.id, req.params.deviceId, (await req.json()) as FlatPanelLightRequest),
		},
		'/api/connections/:id/flat-panels/:deviceId/intensity': {
			// Sets the brightness; the new value arrives as a flatPanel:updated event.
			POST: async (req) => flatPanels.setIntensity(req.params.id, req.params.deviceId, (await req.json()) as FlatPanelIntensityRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
