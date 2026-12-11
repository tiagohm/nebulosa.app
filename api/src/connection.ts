import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { AlpacaClient } from 'nebulosa/src/devices/alpaca/client'
import { IndiClient, type IndiClientHandler, IndiClientHandlerSet } from 'nebulosa/src/devices/indi/client'
import type { Client } from 'nebulosa/src/devices/indi/device'
import { CameraSimulator } from 'nebulosa/src/devices/indi/simulator/camera'
import { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { CoverSimulator } from 'nebulosa/src/devices/indi/simulator/cover'
import { DomeSimulator } from 'nebulosa/src/devices/indi/simulator/dome'
import { FlatPanelSimulator } from 'nebulosa/src/devices/indi/simulator/flatpanel'
import { FocuserSimulator } from 'nebulosa/src/devices/indi/simulator/focuser'
import { MountSimulator } from 'nebulosa/src/devices/indi/simulator/mount'
import { RotatorSimulator } from 'nebulosa/src/devices/indi/simulator/rotator'
import { SafetyMonitorSimulator } from 'nebulosa/src/devices/indi/simulator/safetymonitor'
import type { DeviceSimulatorOptions, SimulatorProperty } from 'nebulosa/src/devices/indi/simulator/types'
import { WeatherSimulator } from 'nebulosa/src/devices/indi/simulator/weather'
import { WheelSimulator } from 'nebulosa/src/devices/indi/simulator/wheel'
import type { ConnectionDependent, ConnectionDependentsError } from './connectionguard'
import { DEFAULT_DATA_DIRECTORY } from './database'
import { type DeviceEvent, DeviceRegistry } from './devices'
import { errorResponse } from './http'
import { skyStarSource } from './sky'

// Application-wide registry of open device connections (INDI, Alpaca, and the in-process simulator).
// Each endpoint is opened at most once, concurrent requests for it share the same attempt, and every
// open/close, along with the device events of every open connection, is published to the registered
// listeners. A connection remembers the saved connection it was opened for, which the identity of its INDI devices
// depends on (equipment.ts); the route opens a saved connection by id and reads its endpoint from the workspace. The
// simulated devices keep their saved configuration as files of their own, as an INDI driver does. A connection of a saved
// connection that is lost is opened again by itself, with a growing delay between attempts and without limit, until it is
// back or closed on request; its id is that of its endpoint, so its devices come back under the same ids. Only the
// connection comes back: the work that ended with it is never resumed. The saved connections open now are told to the
// store, which reopens them when the server starts again.

// Backend of a connection.
export type ConnectionType = 'INDI' | 'ALPACA' | 'SIMULATOR'

// Request to open a connection to a remote INDI server or Alpaca device server.
export interface RemoteConnectRequest {
	// Backend reached over the network.
	readonly type: Exclude<ConnectionType, 'SIMULATOR'>
	// Hostname or IP address of the server, trimmed and non-empty.
	readonly host: string
	// TCP port of the server, an integer in [1, 65535].
	readonly port: number
	// Saved connection the endpoint is opened for; absent for a connection opened by the process itself.
	readonly savedConnectionId?: string
}

// Request to open the in-process device simulator, which has no network endpoint.
export interface SimulatorConnectRequest {
	// Backend served by the application itself.
	readonly type: 'SIMULATOR'
	// Saved connection the simulator is opened for; absent for a connection opened by the process itself.
	readonly savedConnectionId?: string
}

// Validated request to open a connection.
export type ConnectRequest = RemoteConnectRequest | SimulatorConnectRequest

// Body of POST /api/connections: the saved connection to open, whose endpoint the server reads from the workspace.
export interface SavedConnectRequest {
	// Id of the saved connection.
	readonly savedConnectionId: string
}

// Saved connection as the route needs it to open its endpoint.
export interface SavedEndpoint {
	// Backend the connection opens.
	readonly type: ConnectionType
	// Host of the endpoint; empty for the simulator.
	readonly host: string
	// TCP port of the endpoint.
	readonly port: number
}

// Returns the request that opens the endpoint of a saved connection.
export function savedConnectRequest(savedConnectionId: string, { type, host, port }: SavedEndpoint): ConnectRequest {
	return type === 'SIMULATOR' ? { type, savedConnectionId } : { type, host: host.trim(), port, savedConnectionId }
}

// Open connection as reported to clients.
export type ConnectionStatus = ConnectRequest & {
	// Stable identifier of the endpoint (MD5 hex of its key); the same endpoint always yields the same id.
	readonly id: string
}

// Why a connection closed: requested by a tab or by the disposal of the registry, or lost because the client
// itself reported the close (the server dropped the socket, the network failed).
export type ConnectionCloseCause = 'requested' | 'lost'

// Notification published when a connection opens or closes, whoever caused it, and before each attempt to open again a
// lost connection: the endpoint, the attempt (from 1), and the instant it is made, Unix milliseconds (UTC).
export type ConnectionEvent =
	| { readonly type: 'connection:open'; readonly connection: ConnectionStatus }
	| { readonly type: 'connection:close'; readonly id: string; readonly cause: ConnectionCloseCause }
	| { readonly type: 'connection:reconnecting'; readonly connection: ConnectionStatus; readonly attempt: number; readonly nextAt: number }

// Connection of the server as GET /api/connections lists it: open, or lost and being opened again, with the attempt
// coming (from 1) and the instant it is made, Unix milliseconds (UTC).
export type ConnectionEntry = ConnectionStatus & ({ readonly state: 'open' } | { readonly state: 'reconnecting'; readonly attempt: number; readonly nextAt: number })

// Delays before each attempt to open a lost connection again, in milliseconds; the last one repeats without limit.
export const RECONNECT_DELAYS: readonly number[] = [2000, 5000, 10000, 30000, 60000]

// Hears which saved connections are open, so the server opens them again when it starts: opened when a connection of a
// saved connection opens, closed when it is closed on request. A lost one, or one open when the server stops, stays.
export interface OpenConnectionStore {
	readonly opened: (savedConnectionId: string) => void
	readonly closed: (savedConnectionId: string) => void
}

// Options of the registry.
export interface ConnectionManagerOptions {
	// Delays before each attempt to open a lost connection again, in milliseconds; RECONNECT_DELAYS by default.
	readonly reconnectDelays?: readonly number[]
}

// Lost connection being opened again.
interface Reconnection {
	// Request that opened it.
	readonly request: ConnectRequest
	// Attempt coming, from 1.
	attempt: number
	// Instant of the attempt coming, Unix milliseconds (UTC).
	nextAt: number
	// Timer of the attempt coming; absent while an attempt runs.
	timer?: Timer
}

// Event the connection registry publishes: a connection opening or closing, or an event of the devices it provides.
export type ConnectionRegistryEvent = ConnectionEvent | DeviceEvent

// Stable code of a refused connection request:
// - notFound: the connection is not open, or has no such device, or the saved connection to open is unknown.
// - unreachable: the endpoint cannot be reached, or an Alpaca server has no configured device.
// - cancelled: a disconnect cancelled the opening; the endpoint may well be reachable.
// - dependents: a close not forced was refused because work still depends on the connection (connectionguard.ts).
export type ConnectionErrorCode = 'notFound' | 'unreachable' | 'cancelled' | 'dependents'

// Receiver of connection and device events.
export type ConnectionListener = (event: ConnectionRegistryEvent) => void

// Open connection with the client that owns its resources.
interface OpenConnection {
	// Status reported to clients.
	readonly status: ConnectionStatus
	// Client released when the connection closes.
	readonly client: Client
}

// Returns the stable id of the endpoint a request addresses. Hostnames compare case-insensitively.
export function connectionId(request: ConnectRequest): string {
	const key = request.type === 'SIMULATOR' ? request.type : `${request.type}:${request.host.toLowerCase()}:${request.port}`
	return Bun.MD5.hash(key, 'hex')
}

// Directory of the saved configuration of the simulated devices, one JSON file per device, in the data directory.
export const DEFAULT_SIMULATOR_DIRECTORY = join(DEFAULT_DATA_DIRECTORY, 'simulators')

// Returns the file that holds the saved configuration of the simulated device named name, inside directory.
function simulatorFile(directory: string, name: string) {
	return join(directory, `${name}.json`)
}

// Builds the persistence hooks of the simulated devices over directory. Saving writes the savable properties of a
// device at once and atomically (a temporary file renamed over the previous one), creating the directory, and throws
// when the file cannot be written, which the device reports on its CONFIG switch; BLOB vectors are never written.
// Loading reads the properties saved last, or none when the device was never saved. It reads synchronously so a device
// applies them in the same task that connected it, before any later command can race with the restored values, which
// loading writes into the vectors directly.
export function simulatorPersistence(directory: string): DeviceSimulatorOptions {
	return {
		save: (name: string, properties: readonly SimulatorProperty[]) => {
			const file = simulatorFile(directory, name)
			const temporary = `${file}.${Bun.randomUUIDv7()}.tmp`
			mkdirSync(directory, { recursive: true })

			try {
				writeFileSync(temporary, JSON.stringify(properties.filter((property) => property.type !== 'BLOB')))
				renameSync(temporary, file)
			} catch (error) {
				rmSync(temporary, { force: true })
				throw error
			}
		},
		load: (name: string) => {
			const file = simulatorFile(directory, name)
			return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf-8')) as SimulatorProperty[]) : []
		},
	}
}

// Opens the client for a request, attaching it to the device registry before it delivers any property. The simulated
// devices save and load their configuration in simulatorDirectory.
// Throws an Error when the endpoint cannot be reached; the handler's close callback reports later closes
// initiated by the server.
async function openClient(id: string, request: ConnectRequest, handler: IndiClientHandler, devices: DeviceRegistry, simulatorDirectory: string): Promise<Client> {
	switch (request.type) {
		case 'INDI': {
			const client = new IndiClient({ handler })
			devices.attach(client, id)

			try {
				await client.connect(request.host, request.port)
			} catch (error) {
				client.close()
				throw new Error(`Unable to connect to INDI server at ${request.host}:${request.port}`, { cause: error })
			}

			if (!client.connected) throw new Error(`INDI server at ${request.host}:${request.port} closed the connection`)

			return client
		}
		case 'ALPACA': {
			const client = new AlpacaClient(`http://${request.host}:${request.port}`, { handler }, devices)
			devices.attach(client, id)
			let started = false

			try {
				started = await client.start()
			} catch (error) {
				client.stop()
				throw new Error(`Unable to connect to Alpaca server at ${request.host}:${request.port}`, { cause: error })
			}

			if (!started) {
				client.stop()
				throw new Error(`Alpaca server at ${request.host}:${request.port} is unreachable or has no configured devices`)
			}

			return client
		}
		case 'SIMULATOR': {
			const client = new ClientSimulator(id, handler)
			devices.attach(client, id)
			const catalogSources = { SKY: skyStarSource } as const
			const persistence = simulatorPersistence(simulatorDirectory)
			// Each simulator registers itself with the client, which disposes them all when it is disposed.
			void [
				new MountSimulator('Mount Simulator', client, persistence),
				// The camera reads the mount, focuser, filter wheel and rotator a capture snoops, and renders the stars of
				// the sky catalog around the mount, so its frames can be plate solved. The catalog goes down to
				// magnitude 8, about one star per square degree, so the optics are a 50 mm f/2 lens whose 7.6° × 6.1°
				// field holds dozens of them.
				new CameraSimulator('Camera Simulator', client, {
					...persistence,
					mountManager: devices.mounts,
					focuserManager: devices.focusers,
					wheelManager: devices.wheels,
					rotatorManager: devices.rotators,
					guideOutputManager: devices.guideOutputs,
					catalogSources,
					config: { scene: { catalogSource: 'SKY' }, optics: { focalLength: 50, aperture: 25 }, noise: { exposure: { exposureTime: 3 } } },
				}),
				new CameraSimulator('Guide Camera Simulator', client, {
					...persistence,
					mountManager: devices.mounts,
					guideOutputManager: devices.guideOutputs,
					catalogSources,
					config: { scene: { catalogSource: 'SKY' }, optics: { focalLength: 40, aperture: 25 }, noise: { exposure: { exposureTime: 2 } } },
				}),
				new FocuserSimulator('Focuser Simulator', client, persistence),
				new WheelSimulator('Filter Wheel Simulator', client, persistence),
				new RotatorSimulator('Rotator Simulator', client, persistence),
				new FlatPanelSimulator('Flat Panel Simulator', client, persistence),
				new CoverSimulator('Dust Cap Simulator', client, persistence),
				// The dome follows the simulated mount through the shared mount manager when slaving is on.
				new DomeSimulator('Dome Simulator', client, { ...persistence, mountManager: devices.mounts }),
				// The safety monitor starts unknown, which reads as unsafe; its SIMULATOR_SAFETY switch sets the condition.
				new SafetyMonitorSimulator('Safety Monitor Simulator', client, persistence),
				new WeatherSimulator('Weather Simulator', client, persistence),
			]
			return client
		}
	}
}

// Failure of an opening a disconnect cancelled, or that a registry disposed meanwhile dropped: the endpoint may well be
// reachable, so it is told apart from a failure to reach it.
export class ConnectionCancelledError extends Error {}

// Registry of open connections keyed by endpoint id.
export class ConnectionManager implements Disposable {
	// Open connections keyed by endpoint id.
	readonly #open = new Map<string, OpenConnection>()
	// In-flight open attempts, shared by concurrent requests for the same endpoint.
	readonly #pending = new Map<string, Promise<ConnectionStatus>>()
	// Endpoints whose opening a disconnect cancelled: the client closes as soon as it opened.
	readonly #cancelled = new Set<string>()
	// Whether the registry was disposed: a connection that opens afterwards closes at once.
	#disposed = false
	// Receivers of every connection:open and connection:close event.
	readonly #listeners = new Set<ConnectionListener>()
	// Lost connections being opened again, by endpoint id.
	readonly #reconnecting = new Map<string, Reconnection>()
	// Store of the saved connections open now, once the server keeps them.
	#store?: OpenConnectionStore
	// Devices of every open connection, publishing their events to the same listeners.
	readonly devices = new DeviceRegistry((event) => this.#emit(event))

	// simulatorDirectory: directory where the simulated devices save and load their configuration; options: the delays of
	// the reconnection.
	constructor(
		readonly simulatorDirectory: string = DEFAULT_SIMULATOR_DIRECTORY,
		readonly options: ConnectionManagerOptions = {},
	) {}

	// Tells store, from now on, which saved connections open and which are closed on request.
	persist(store: OpenConnectionStore) {
		this.#store = store
	}

	// Opens the endpoint addressed by request, or returns the existing connection when it is already open
	// or opening. Publishes connection:open once per actual open. Rejects with an Error when unreachable.
	connect(request: ConnectRequest): Promise<ConnectionStatus> {
		const id = connectionId(request)
		const open = this.#open.get(id)
		if (open) return Promise.resolve(open.status)

		let pending = this.#pending.get(id)
		// A new request wants the endpoint open again, whatever an earlier disconnect asked.
		this.#cancelled.delete(id)

		if (!pending) {
			pending = this.#connect(id, request).finally(() => this.#pending.delete(id))
			this.#pending.set(id, pending)
		}

		return pending
	}

	// Opens the client for request under the endpoint id, registers it as open, and publishes
	// connection:open. Rejects with the Error thrown by openClient, leaving the registry unchanged, and with a
	// ConnectionCancelledError when a disconnect cancelled the opening or the registry was disposed meanwhile, closing the
	// client that opened.
	async #connect(id: string, request: ConnectRequest): Promise<ConnectionStatus> {
		const handler = new IndiClientHandlerSet([this.devices.handler, { close: (client: Client) => this.#closed(id, client) }])
		const client = await openClient(id, request, handler, this.devices, this.simulatorDirectory)

		if (this.#disposed || this.#cancelled.delete(id)) {
			client[Symbol.dispose]()
			this.devices.close(client)
			throw new ConnectionCancelledError('The connection was closed while it opened')
		}

		const status: ConnectionStatus = { ...request, id }
		this.#open.set(id, { status, client })
		this.#cancelReconnection(id)
		if (request.savedConnectionId !== undefined) this.#store?.opened(request.savedConnectionId)
		this.#emit({ type: 'connection:open', connection: status })
		return status
	}

	// Opens a connection of a saved connection again until it is back or closed on request, as after its loss: the first
	// attempt waits the first delay. A connection open or already reconnecting is left as it is.
	reconnect(request: ConnectRequest) {
		const id = connectionId(request)
		if (this.#disposed || this.#open.has(id) || this.#reconnecting.has(id)) return
		this.#schedule(id, { request, attempt: 1, nextAt: 0 })
	}

	// Schedules the attempt of a reconnection, publishing connection:reconnecting.
	#schedule(id: string, reconnection: Reconnection) {
		const delays = this.options.reconnectDelays ?? RECONNECT_DELAYS
		const delay = delays[Math.min(reconnection.attempt, delays.length) - 1]
		reconnection.nextAt = Date.now() + delay
		reconnection.timer = setTimeout(() => void this.#attempt(id, reconnection), delay)
		this.#reconnecting.set(id, reconnection)
		this.#emit({ type: 'connection:reconnecting', connection: { ...reconnection.request, id }, attempt: reconnection.attempt, nextAt: reconnection.nextAt })
	}

	// Makes an attempt of a reconnection; a failure schedules the next one, unless it was cancelled meanwhile.
	async #attempt(id: string, reconnection: Reconnection) {
		reconnection.timer = undefined

		try {
			await this.connect(reconnection.request)
		} catch {
			if (this.#reconnecting.get(id) !== reconnection || this.#disposed) return
			reconnection.attempt++
			this.#schedule(id, reconnection)
		}
	}

	// Forgets the reconnection of an endpoint, stopping its timer; returns whether there was one.
	#cancelReconnection(id: string) {
		const reconnection = this.#reconnecting.get(id)
		if (!reconnection) return false
		clearTimeout(reconnection.timer)
		this.#reconnecting.delete(id)
		return true
	}

	// Closes the connection with the given id for every tab, or cancels its opening, which then fails, or its reconnection.
	// Returns false when it is neither open, opening, nor reconnecting. Publishes connection:close with the requested cause
	// for an open or reconnecting one. A connection of a saved connection closed here is not opened again at startup.
	disconnect(id: string): boolean {
		const open = this.#open.get(id)
		const reconnection = this.#reconnecting.get(id)

		if (!open) {
			if (reconnection) {
				this.#cancelReconnection(id)
				if (this.#pending.has(id)) this.#cancelled.add(id)
				if (reconnection.request.savedConnectionId !== undefined && !this.#disposed) this.#store?.closed(reconnection.request.savedConnectionId)
				this.#emit({ type: 'connection:close', id, cause: 'requested' })
				return true
			}

			if (!this.#pending.has(id)) return false
			this.#cancelled.add(id)
			return true
		}

		// Removed before disposal so the client's own close callback does not publish a second event.
		this.#open.delete(id)
		open.client[Symbol.dispose]()
		this.devices.close(open.client)
		// The disposal of the registry, as when the server stops, keeps what it closes open at the next start.
		if (open.status.savedConnectionId !== undefined && !this.#disposed) this.#store?.closed(open.status.savedConnectionId)
		this.#emit({ type: 'connection:close', id, cause: 'requested' })

		return true
	}

	// Returns the open connections, in opening order.
	list(): ConnectionStatus[] {
		return Array.from(this.#open.values(), (open) => open.status)
	}

	// Returns the open connections, in opening order, then those being opened again after their loss.
	entries(): ConnectionEntry[] {
		const open = Array.from(this.#open.values(), ({ status }): ConnectionEntry => ({ ...status, state: 'open' }))
		const reconnecting = Array.from(this.#reconnecting, ([id, { request, attempt, nextAt }]): ConnectionEntry => ({ ...request, id, state: 'reconnecting', attempt, nextAt }))
		return [...open, ...reconnecting]
	}

	// Returns the client of the open connection with the given id.
	client(id: string): Client | undefined {
		return this.#open.get(id)?.client
	}

	// Returns the status of the open connection with the given id, with the saved connection it was opened for.
	status(id: string): ConnectionStatus | undefined {
		return this.#open.get(id)?.status
	}

	// Registers a listener for connection and device events. Returns a function that removes it.
	listen(listener: ConnectionListener): () => void {
		this.#listeners.add(listener)
		return () => this.#listeners.delete(listener)
	}

	// Handles a close reported by the client itself (e.g. the server dropped the socket), published with the lost
	// cause, then opens a connection of a saved connection again. Ignored when the connection was already removed or
	// replaced, so each close is published once.
	#closed(id: string, client: Client) {
		const open = this.#open.get(id)
		if (open?.client !== client) return
		this.#open.delete(id)
		this.devices.close(client)
		this.#emit({ type: 'connection:close', id, cause: 'lost' })
		if (open.status.savedConnectionId !== undefined) this.reconnect(open.status)
	}

	// Delivers event synchronously to every registered listener, in registration order. A listener that throws is logged
	// and the others still receive the event; the failure never reaches the device handler that reported the change.
	#emit(event: ConnectionRegistryEvent) {
		for (const listener of this.#listeners) {
			try {
				listener(event)
			} catch (error) {
				console.error('a connection listener failed:', event.type, error)
			}
		}
	}

	// Closes every open connection and stops every reconnection; one still opening closes as soon as it opened. The store
	// keeps them all, so they open again at the next start.
	[Symbol.dispose]() {
		this.#disposed = true
		for (const id of Array.from(this.#reconnecting.keys())) this.#cancelReconnection(id)
		for (const id of Array.from(this.#open.keys())) this.disconnect(id)
	}
}

// Connection registry shared by the whole application.
export const connections = new ConnectionManager()

// Routes of the connections and of the devices they provide. savedConnection reads a saved connection of the workspace,
// or undefined when it is unknown; dependents lists what depends on an open connection, which a close not forced refuses.
export function createConnectionRoutes(connections: ConnectionManager, savedConnection: (id: string) => SavedEndpoint | undefined, dependents: (id: string) => readonly ConnectionDependent[], deviceDependents: (id: string, deviceId: string) => readonly ConnectionDependent[]) {
	// Sends the CONNECTION switch to a device of an open connection. Responds 202 once sent (the new state arrives as a
	// device:updated event) and 404 when the connection is not open or has no such device.
	function switchDevice(id: string, deviceId: string, connect: boolean): Response {
		const client = connections.client(id)
		if (!client || !connections.devices.switch(client, deviceId, connect)) return errorResponse('Device not found', 404, 'notFound' satisfies ConnectionErrorCode)
		return new Response(null, { status: 202 })
	}

	return {
		'/api/connections': {
			// The open connections, and those being opened again after their loss, shared by every tab (ConnectionEntry).
			GET: () => Response.json(connections.entries()),
			// Opens the endpoint of a saved connection (SavedConnectRequest), or returns the existing connection of that
			// endpoint. Responds 404 (notFound) for an unknown saved connection, 502 (unreachable) when the endpoint cannot be
			// reached, and 409 (cancelled) when a disconnect cancelled the opening.
			POST: async (req) => {
				const { savedConnectionId } = (await req.json()) as SavedConnectRequest
				const saved = savedConnection(savedConnectionId)
				if (!saved) return errorResponse('Saved connection not found', 404, 'notFound' satisfies ConnectionErrorCode)

				try {
					return Response.json(await connections.connect(savedConnectRequest(savedConnectionId, saved)))
				} catch (error) {
					if (error instanceof ConnectionCancelledError) return errorResponse(error.message, 409, 'cancelled' satisfies ConnectionErrorCode)
					return errorResponse(Error.isError(error) ? error.message : 'Unable to connect', 502, 'unreachable' satisfies ConnectionErrorCode)
				}
			},
		},
		'/api/connections/:id': {
			// Closes the connection for every tab; 404 when it is not open. Without ?force=true, 409 dependents with what still
			// depends on it (ConnectionDependentsError), closing nothing, so the operator sees the work it would end first.
			DELETE: (req) => {
				const { id } = req.params

				if (new URL(req.url).searchParams.get('force') !== 'true') {
					const found = dependents(id)
					if (found.length > 0) return errorResponse('Work still depends on this connection', 409, 'dependents' satisfies ConnectionErrorCode, { dependents: found } satisfies ConnectionDependentsError)
				}

				return connections.disconnect(id) ? new Response(null, { status: 204 }) : errorResponse('Connection not found', 404, 'notFound' satisfies ConnectionErrorCode)
			},
		},
		'/api/connections/:id/devices': {
			// The managed devices of an open connection; 404 when it is not open.
			GET: (req) => {
				const client = connections.client(req.params.id)
				return client ? Response.json(connections.devices.list(client)) : errorResponse('Connection not found', 404, 'notFound' satisfies ConnectionErrorCode)
			},
		},
		'/api/connections/:id/states': {
			// The control state of every managed device of an open connection, by type; 404 when it is not open.
			GET: (req) => {
				const client = connections.client(req.params.id)
				return client ? Response.json(connections.devices.states(client)) : errorResponse('Connection not found', 404, 'notFound' satisfies ConnectionErrorCode)
			},
		},
		'/api/connections/:id/devices/:deviceId/connect': {
			POST: (req) => switchDevice(req.params.id, req.params.deviceId, true),
		},
		'/api/connections/:id/devices/:deviceId/disconnect': {
			// Disconnects a device on request. Without ?force=true, 409 dependents with what still depends on its physical device
			// (ConnectionDependentsError), sending nothing, as the close of a connection does.
			POST: (req) => {
				const { id, deviceId } = req.params

				if (new URL(req.url).searchParams.get('force') !== 'true') {
					const found = deviceDependents(id, deviceId)
					if (found.length > 0) return errorResponse('Work still depends on this device', 409, 'dependents' satisfies ConnectionErrorCode, { dependents: found } satisfies ConnectionDependentsError)
				}

				return switchDevice(id, deviceId, false)
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
