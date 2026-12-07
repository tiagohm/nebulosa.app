import { WeatherCommander } from 'nebulosa/src/devices/commanders/weather'
import { applyCommand, type ClientResolver, type CommandSettlement, refusal, resolveConnected, settlementResponse, stateResponse } from './commands'
import type { DeviceRegistry } from './devices'
import type { OperationRegistry, ToolInvocation } from './operations'

// Weather station commands of every open connection, over the toolkit's WeatherCommander: an immediate re-read of every
// sensor, and how often the driver re-reads them. Readings are only what the station reports (devices.ts WeatherState);
// nothing here compares them with a threshold or decides whether the sky is safe, which only a safety monitor does.

// Body of POST /api/connections/:id/weather/:deviceId/update-period.
export interface WeatherUpdatePeriodRequest {
	// Period the driver re-reads its sensors, in seconds; the commander keeps it inside the range the driver publishes.
	readonly seconds: number
}

// Weather station commands over the stations of every open connection.
export class WeatherCommands implements Disposable {
	// Commander driving the stations.
	readonly #commander: WeatherCommander

	// Creates the commands over the device registry; client resolves an open connection id to its client and
	// operations arbitrates every command.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
	) {
		this.#commander = new WeatherCommander(devices.weathers)
	}

	// Responds with the readings of a weather station, or 404.
	state(connectionId: string, deviceId: string): Response {
		return stateResponse(this, connectionId, 'weather', deviceId, 'Weather station')
	}

	// Asks for an immediate re-read of every sensor. Responds 204 once the driver answers (the readings arrive as
	// weather:updated events); 404, 409 disconnected or busy, 422 when the station cannot re-read on demand.
	async refresh(connectionId: string, deviceId: string): Promise<Response> {
		return settlementResponse(await this.applyRefresh(connectionId, deviceId))
	}

	// Asks for an immediate re-read under the invocation's reservation when given (which must then hold the station), and
	// resolves once the driver answers, or with its refusal as refresh answers it. Never rejects.
	async applyRefresh(connectionId: string, deviceId: string, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'weather', deviceId, 'Weather station')
		if (!resolved.ok) return resolved
		const weather = resolved.device
		if (!this.devices.weathers.canRefresh(weather)) return refusal('The weather station cannot re-read its sensors on demand', 422, 'unsupported')
		return await applyCommand(this.operations, weather, 'Refreshing the readings', (scope) => this.#commander.refresh(scope, weather), invocation)
	}

	// Sets how often the driver re-reads its sensors. Responds 204 once the driver reports it; 404, 409 disconnected or busy,
	// 422 when the period cannot be set.
	async setUpdatePeriod(connectionId: string, deviceId: string, request: WeatherUpdatePeriodRequest): Promise<Response> {
		return settlementResponse(await this.applyUpdatePeriod(connectionId, deviceId, request))
	}

	// Sets how often the driver re-reads its sensors under the invocation's reservation when given (which must then hold the
	// station), and resolves once the driver reports it, or with its refusal as setUpdatePeriod answers it. Never rejects.
	async applyUpdatePeriod(connectionId: string, deviceId: string, { seconds }: WeatherUpdatePeriodRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'weather', deviceId, 'Weather station')
		if (!resolved.ok) return resolved
		const weather = resolved.device
		if (!this.devices.weathers.canSetUpdatePeriod(weather)) return refusal('The weather station cannot set its update period', 422, 'unsupported')
		return await applyCommand(this.operations, weather, 'Setting the update period', (scope) => this.#commander.setUpdatePeriod(scope, weather, seconds), invocation)
	}

	// Stops following the stations: a command still waiting for its state ends by its timeout.
	[Symbol.dispose]() {
		this.#commander.dispose()
	}
}

// Routes of the weather station commands.
export function createWeatherRoutes(weather: WeatherCommands) {
	return {
		'/api/connections/:id/weather/:deviceId': {
			// Readings of a weather station; 404 when the connection is not open or has no such station.
			GET: (req) => weather.state(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/weather/:deviceId/refresh': {
			// Asks for an immediate re-read; the readings arrive as weather:updated events.
			POST: (req) => weather.refresh(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/weather/:deviceId/update-period': {
			// Sets how often the driver re-reads its sensors; the new period arrives as a weather:updated event.
			POST: async (req) => weather.setUpdatePeriod(req.params.id, req.params.deviceId, (await req.json()) as WeatherUpdatePeriodRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
