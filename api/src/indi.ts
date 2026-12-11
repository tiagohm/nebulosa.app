import type { IndiClientHandler } from 'nebulosa/src/devices/indi/client'
import type { Client, Device } from 'nebulosa/src/devices/indi/device'
import type { IndiDevice, IndiDriver, IndiProperty, IndiPropertyChange, IndiPropertyChangeKind, IndiPropertyListener } from 'nebulosa/src/devices/indi/properties'
import type { SetVector } from 'nebulosa/src/devices/indi/types'
import { failedOperationResult, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { abortReason } from 'nebulosa/src/devices/orchestration/operation.wait'
import { busy, type ClientResolver, type CommandAccepted, type CommandErrorCode, type CommandRefusal, type CommandRequest, notFound, refusalResponse, unsupported } from './commands'
import type { ConnectionDependent, ConnectionDependentsError } from './connectionguard'
import type { DeviceRegistry } from './devices'
import { errorResponse } from './http'
import type { MountCorrections } from './mountpointing.corrections'
import type { OperationRegistry } from './operations'
import type { SafetyAction, SafetyInterlocks } from './safety'
import type { ClientMessage, EventSocket, ServerEvent, SocketListener } from './websocket'

// The raw INDI property vectors of the devices of every open connection, for the INDI Properties view of
// Equipment Control. Every client speaks them: an indiserver natively, the simulator and the Alpaca client by
// defining and updating the vectors of their devices and taking new values through the same commands (the
// Alpaca client translates the vectors it maps into Alpaca calls and ignores the others). The vectors themselves
// are kept by the property registry of the devices, which the device managers share; this service publishes
// them and writes them:
// - a directory of the physical devices of each connection (GET /api/connections/:id/indi/devices and the
//   indi:device* events, broadcast to every tab), without any property value;
// - the property stream of one physical device, sent only to the sockets that subscribed to it over /api/ws
//   (indi:subscribe), never broadcast. A subscription first receives a full snapshot on its own socket, so
//   the snapshot and the later changes travel one ordered stream; it ends when the socket unsubscribes or
//   closes. While a device has no subscriber, its changes build no payload and start no timer.
// The <message> elements of the drivers are not part of these streams (indimessages.ts collects them); only the
// message attribute of each vector is. Definitions, removals, and changes of state, message, range, or timeout
// are sent at once; changes of values only are coalesced per vector and sent at most once per VALUE_INTERVAL with the latest values. Every
// stream event carries the epoch of its connection's client (a new one for every client the connection
// opens) and a revision that increases with every event of the service, and every vector its own revision
// from the registry, which a write names as its base. A socket whose queue grows beyond MAX_BUFFERED_AMOUNT
// skips the changes of its streams and gets a new snapshot of each once it drains. BLOB vectors carry the
// format and size of their latest delivery only, never their bytes.
//
// A write (POST .../properties/:vector) sends new values for one text, number, or switch vector the driver
// lets the client write, checked against the vector as the registry holds it now: the revision the tab
// edited must still be the vector's (409 conflict otherwise, with the current vector), and switches are
// sent as the complete selection the rule allows. It runs as an indi.propertyWrite operation under the
// command contract of commands.ts: 202 with the operation id, a token so a repeated request never writes
// twice, and the outcome only through operation:updated. While the device reports being connected, the
// operation holds the physical device (its hardware id), so a write is refused as busy while any other
// operation holds it, and cancelled when it disconnects; a device that is not connected has nothing to
// conflict with, so its settings (a port, a baud rate, the CONNECTION switch itself) are written without
// holding it. The operation ends with the first update of the vector after the change was sent that does not
// report Busy: Ok or Idle succeed, Alert fails with the driver's message. A driver that never leaves Busy, or
// never answers, fails it as timeout after the vector's own timeout plus WRITE_GRACE (DEFAULT_WRITE_TIMEOUT
// when it declares none, at most MAX_WRITE_TIMEOUT), saying the device may still be working; deleting or
// redefining the vector meanwhile fails it as an unknown result. Ok only means the driver accepted the
// change: an update that was already on its way when the change was sent ends the operation too, and a
// driver may report Ok while the hardware still moves.

// Interval at which the value-only changes of the vectors of a streamed device are sent, in milliseconds.
export const VALUE_INTERVAL = 250

// Time a write waits for the driver when the vector declares no timeout, in seconds.
export const DEFAULT_WRITE_TIMEOUT = 60

// Longest time a write waits for the driver, whatever the vector declares, in seconds.
export const MAX_WRITE_TIMEOUT = 600

// Time a write waits beyond the vector's timeout for the driver's answer to arrive, in milliseconds.
export const WRITE_GRACE = 5000

// Bytes a socket may have queued before its streams skip changes and wait for it to drain.
export const MAX_BUFFERED_AMOUNT = 1024 * 1024

// A physical device of a connection, as the directory lists it.
export interface IndiDeviceSummary {
	// Id of the open connection that provides the device.
	readonly connectionId: string
	// Id of the physical device; the same hardware id the managed interfaces of the device report.
	readonly hardwareId: string
	// Driver-reported device name.
	readonly name: string
	// Driver identification, once the driver defined DRIVER_INFO.
	readonly driver?: IndiDriver
	// Whether the device reports being connected to its hardware, when it defines CONNECTION.
	readonly connected?: boolean
}

// Events of the directory, broadcast to every tab.
export type IndiDeviceEvent = { readonly type: 'indi:deviceAdded'; readonly device: IndiDeviceSummary } | { readonly type: 'indi:deviceUpdated'; readonly device: IndiDeviceSummary } | { readonly type: 'indi:deviceRemoved'; readonly connectionId: string; readonly hardwareId: string }

// Identity and order of an event of the property stream of one device.
export interface IndiStreamHeader {
	// Id of the open connection of the device.
	readonly connectionId: string
	// Id of the physical device.
	readonly hardwareId: string
	// Id of the client of the connection the device came from; a reconnection gets a new one, so events of
	// another epoch never apply to a snapshot.
	readonly epoch: string
	// Order of the event among every event of the service: later events have greater revisions.
	readonly revision: number
}

// The current vectors of one device, the first event of a subscription and of every resynchronization.
export interface IndiSnapshotEvent extends IndiStreamHeader {
	readonly type: 'indi:snapshot'
	// The device.
	readonly device: IndiDeviceSummary
	// Every vector, in definition order; each carries its own revision.
	readonly vectors: readonly IndiProperty[]
}

// A vector was defined or redefined; it replaces any vector of the same name.
export interface IndiPropertyDefinedEvent extends IndiStreamHeader {
	readonly type: 'indi:propertyDefined'
	// The whole vector.
	readonly vector: IndiProperty
}

// The changing part of a vector after one or more changes.
export interface IndiPropertyUpdate {
	// Vector name.
	readonly name: string
	// Revision of the vector after the changes.
	readonly revision: number
	// Current state.
	readonly state: IndiProperty['state']
	// Current message.
	readonly message?: string
	// Current timestamp.
	readonly timestamp?: string
	// Current timeout, in seconds, for the vectors that have one.
	readonly timeout?: number
	// The current elements among those that changed, by name.
	readonly elements: Readonly<Record<string, IndiProperty['elements'][string]>>
}

// A vector changed.
export interface IndiPropertyUpdatedEvent extends IndiStreamHeader {
	readonly type: 'indi:propertyUpdated'
	// Most significant kind of the changes; coalesced value changes are values.
	readonly kind: IndiPropertyChangeKind
	// The vector after the changes.
	readonly vector: IndiPropertyUpdate
}

// A vector was deleted.
export interface IndiPropertyRemovedEvent extends IndiStreamHeader {
	readonly type: 'indi:propertyRemoved'
	// Name of the deleted vector.
	readonly name: string
}

// Events of the property stream of one device, sent only to the sockets that subscribed to it.
export type IndiStreamEvent = IndiSnapshotEvent | IndiPropertyDefinedEvent | IndiPropertyUpdatedEvent | IndiPropertyRemovedEvent

// Stable code of a refused subscription: notFound, the connection is not open or has no such device.
export type IndiSubscriptionErrorCode = 'notFound'

// A subscription was refused; sent only to the socket that asked.
export interface IndiSubscriptionErrorEvent {
	readonly type: 'indi:subscriptionError'
	// Connection id the subscription named.
	readonly connectionId: string
	// Hardware id the subscription named.
	readonly hardwareId: string
	// Message meant for people.
	readonly error: string
	// Stable code a client branches on.
	readonly code: IndiSubscriptionErrorCode
}

// Every event of the service.
export type IndiServerEvent = IndiDeviceEvent | IndiStreamEvent | IndiSubscriptionErrorEvent

// Control messages a tab sends over its socket to start or end the property stream of one device.
// Subscribing again resends the snapshot; unsubscribing what is not subscribed does nothing.
export interface IndiClientMessage {
	readonly type: 'indi:subscribe' | 'indi:unsubscribe'
	// Id of the open connection of the device.
	readonly connectionId: string
	// Id of the physical device.
	readonly hardwareId: string
}

// Options of the service, for tests.
export interface IndiPropertyServiceOptions {
	// Interval of the value-only changes, in milliseconds (VALUE_INTERVAL by default).
	readonly valueInterval?: number
	// Bytes a socket may have queued before its streams skip changes (MAX_BUFFERED_AMOUNT by default).
	readonly maxBufferedAmount?: number
	// Time a write waits beyond the vector's timeout, in milliseconds (WRITE_GRACE by default).
	readonly writeGrace?: number
}

// Body of POST /api/connections/:id/indi/devices/:hardwareId/properties/:vector.
export interface IndiWriteRequest extends CommandRequest {
	// Revision of the vector the values were edited from; a vector changed since is refused as a conflict.
	readonly baseRevision: number
	// New values by element name: text for a text vector, a number in the driver's units for a number vector,
	// whether it is on for a switch vector. An element left out keeps its current value in a readable text or
	// number vector and an AnyOfMany switch vector, is off in any other switch vector, and must be given in a
	// write-only text or number vector.
	readonly elements: Readonly<Record<string, string | number | boolean>>
	// Whether a write of the CONNECTION vector that disconnects the device goes on although work depends on it; without
	// it such a write is refused with what depends on it, as the disconnection of a device is.
	readonly force?: boolean
}

// Stable code of a refused write: the command codes, plus conflict when the vector changed since the
// revision the request names (the body then carries the current vector as vector), and dependents when a write of the
// CONNECTION vector would disconnect a device work depends on (the body then carries it as dependents).
export type IndiErrorCode = CommandErrorCode | 'conflict' | 'dependents'

// A vector a write can change: a text, number, or switch vector.
type IndiWritableProperty = Extract<IndiProperty, { readonly type: 'TEXT' | 'NUMBER' | 'SWITCH' }>

// A write waiting for the driver to report the end of the change.
interface Write {
	// The device written.
	readonly device: IndiDevice
	// Name of the vector written.
	readonly name: string
	// Ends the write with an outcome.
	readonly finish: (result: OperationResult<undefined>) => void
}

// Property stream of one physical device while it has subscribers.
interface Stream {
	// Id of the open connection of the device.
	readonly connectionId: string
	// Client of the connection.
	readonly client: Client
	// The device, as the registry keeps it.
	readonly device: IndiDevice
	// Key of the stream, connection id and hardware id.
	readonly key: string
	// Sockets subscribed to the device.
	readonly sockets: Set<EventSocket>
	// Elements whose value-only changes wait for the next delivery, by vector name.
	readonly pending: Map<string, Set<string>>
	// Timer of the next delivery of the pending changes.
	timer?: Timer
}

// Vectors of a mount whose write may invalidate the pointing model in force on it.
const MODEL_SENSITIVE_VECTORS: ReadonlySet<string> = new Set(['ON_COORD_SET', 'EQUATORIAL_EOD_COORD', 'GEOGRAPHIC_COORD', 'TIME_UTC'])

// Publishes the directory and the property streams of the devices of every open connection.
export class IndiPropertyService implements SocketListener, Disposable {
	// Streams with subscribers, by key.
	readonly #streams = new Map<string, Stream>()
	// Streams with subscribers, by device, for the registry callbacks.
	readonly #devices = new Map<IndiDevice, Stream>()
	// Streams each socket subscribed to.
	readonly #subscriptions = new Map<EventSocket, Set<Stream>>()
	// Streams whose changes a socket skips until it drains.
	readonly #stale = new Map<EventSocket, Set<Stream>>()
	// Epoch of each client.
	readonly #epochs = new WeakMap<Client, string>()
	// Interval of the value-only changes, in milliseconds.
	readonly #valueInterval: number
	// Bytes a socket may have queued before its streams skip changes.
	readonly #maxBufferedAmount: number
	// Time a write waits beyond the vector's timeout, in milliseconds.
	readonly #writeGrace: number
	// Writes waiting for the driver, by device.
	readonly #writes = new Map<IndiDevice, Set<Write>>()
	// Revision of the last stream event.
	#revision = 0
	// Stops listening to the registry.
	readonly #unlisten: VoidFunction
	// Handler of the clients that sees every set vector, even one that changes nothing, and ends the writes the
	// driver answered. It observes the generic vector callback, the last one dispatched for a message, which
	// the registry merges in before it because the registry comes first in the handler.
	readonly #handler: IndiClientHandler = {
		vector: (client, message, tag) => {
			if (tag[0] === 's') this.#answered(client, message as SetVector)
		},
	}

	// Creates the service over the devices of every connection; client resolves an open connection id to its
	// client, operations runs and arbitrates the writes, broadcast publishes the directory events to every tab,
	// corrections, when given, hears of the writes that invalidate a pointing model, interlocks, when given, lets an
	// armed safety monitor refuse a write that opens, closes, parks, or unparks the dome or mount it guards, and dependents,
	// when given, lists what depends on a device a write of its CONNECTION vector disconnects (deviceDependents).
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly broadcast: (event: ServerEvent) => void,
		options?: IndiPropertyServiceOptions,
		readonly corrections?: Pick<MountCorrections, 'suspendHardware'>,
		readonly interlocks?: Pick<SafetyInterlocks, 'refusal'>,
		readonly dependents?: (connectionId: string, deviceId: string) => readonly ConnectionDependent[],
	) {
		this.#valueInterval = options?.valueInterval ?? VALUE_INTERVAL
		this.#maxBufferedAmount = options?.maxBufferedAmount ?? MAX_BUFFERED_AMOUNT
		this.#writeGrace = options?.writeGrace ?? WRITE_GRACE
		this.#unlisten = devices.properties.addListener(this.#listener)
		devices.handler.add(this.#handler)
	}

	// Writes new values to a vector of a device of an open connection. Responds 202 with the operation id; 404
	// when the connection, the device, or the vector does not exist, 409 busy while another operation holds the
	// connected device, 409 duplicate for a device another open connection holds (only its CONNECTION vector may be
	// written while it is not connected), 409 dependents for a CONNECTION write that disconnects a device work depends on
	// unless forced, 409 conflict when the vector changed since baseRevision, 422 unsupported for a vector that cannot be
	// written and invalidParameter for values it cannot take.
	write(connectionId: string, hardwareId: string, name: string, request: IndiWriteRequest): Response {
		const known = this.operations.started(request.token)
		if (known) return Response.json({ operationId: known.operationId } satisfies CommandAccepted, { status: 202 })

		const client = this.client(connectionId)
		if (!client) return notFound('Connection')

		const device = this.devices.properties.device(client, hardwareId)
		if (!device) return notFound('INDI device')

		const property = device.properties[name]
		if (!property) return notFound('Property')
		if (property.type === 'LIGHT' || property.type === 'BLOB' || property.permission === 'ro') return unsupported(`The property ${name} cannot be written`)
		if (request.baseRevision !== property.revision) return errorResponse(`The property ${name} changed on the device`, 409, 'conflict', { vector: property })

		const elements = writtenElements(property, request.elements)
		if (typeof elements === 'string') return errorResponse(elements, 422, 'invalidParameter')

		// Nothing can hold a device that is not connected, and its settings must be writable before it connects; but a
		// duplicate of a device another connection holds is not written at all, except to connect or disconnect it.
		const connected = device.connected === true
		const duplicate = this.operations.arbiter.snapshot(device.hardwareId).causes.includes('duplicate')
		if (duplicate && (connected || name !== 'CONNECTION')) return errorResponse('The device is already open through another connection. Close one of the two connections', 409, 'duplicate' satisfies CommandErrorCode)
		if (connected && this.operations.arbiter.availability(device.hardwareId) !== 'available') return busy()

		// Disconnecting a device on request is guarded like the close of its connection, held or not: Safety arms and
		// followers hold nothing between their moves.
		const managed: Device | undefined = this.devices.get(client, device.hardwareId)

		if (name === 'CONNECTION' && elements.DISCONNECT === true && request.force !== true && managed && this.dependents) {
			const found = this.dependents(connectionId, managed.id)
			if (found.length > 0) return errorResponse('Work still depends on this device', 409, 'dependents', { dependents: found } satisfies ConnectionDependentsError)
		}

		const unsafe = this.#interlock(client, connectionId, device.hardwareId, name, elements)
		if (unsafe) return refusalResponse(unsafe)

		// A vector written by hand can sync a mount, or send it a site, without anything here seeing it; only an
		// admitted write reaches the device, so a refused one leaves the model in force.
		if (MODEL_SENSITIVE_VECTORS.has(name)) this.corrections?.suspendHardware(hardwareId, `${name} was written by hand`)

		// The managed interface of the physical device, when one exists, ties the hold to its lifecycle.
		const operationDevice = { connectionId, deviceId: managed?.id ?? device.hardwareId }

		if (!connected) {
			const { operationId } = this.operations.run('indi.propertyWrite', [operationDevice], request.token, () => this.#dispatch(client, device, property, elements))
			return Response.json({ operationId } satisfies CommandAccepted, { status: 202 })
		}

		const { operationId } = this.operations.run('indi.propertyWrite', [operationDevice], request.token, () => this.operations.coordinator.start('indi.propertyWrite', [{ key: device.hardwareId, device: managed }], ({ signal }) => this.#dispatch(client, device, property, elements, signal)).result)
		return Response.json({ operationId } satisfies CommandAccepted, { status: 202 })
	}

	// Returns the refusal of the interlocks of a write that opens, closes, parks, unparks, or rotates a dome, or unparks a
	// mount, or undefined when nothing refuses it.
	#interlock(client: Client, connectionId: string, hardwareId: string, name: string, elements: Readonly<Record<string, string | number | boolean>>): CommandRefusal | undefined {
		const action = interlockedAction(name, elements)
		if (!action || !this.interlocks) return undefined
		const managed = this.devices.get(client, hardwareId, action === 'unparkMount' ? 'mount' : 'dome')
		return managed && this.interlocks.refusal(connectionId, managed.id, action)
	}

	// Responds with the physical devices of a connection, or 404 when it is not open.
	list(connectionId: string): Response {
		const client = this.client(connectionId)
		if (!client) return notFound('Connection')
		return Response.json(this.devices.properties.devices(client).map((device) => summary(connectionId, device)))
	}

	// Handles the property stream control messages of a socket; every other control message is ignored.
	message(socket: EventSocket, message: ClientMessage) {
		switch (message.type) {
			case 'indi:subscribe':
				this.subscribe(socket, message)
				return
			case 'indi:unsubscribe':
				this.unsubscribe(socket, message)
		}
	}

	// Subscribes a socket to the property stream of a device and sends it a snapshot, or the error refusing it.
	subscribe(socket: EventSocket, { connectionId, hardwareId }: IndiClientMessage) {
		const client = this.client(connectionId)
		const device = client && this.devices.properties.device(client, hardwareId)

		if (!client || !device) {
			const error = client ? 'The connection has no such device' : 'Connection not found'
			socket.send(JSON.stringify({ type: 'indi:subscriptionError', connectionId, hardwareId, error, code: 'notFound' } satisfies IndiSubscriptionErrorEvent))
			return
		}

		const key = `${connectionId}:${device.hardwareId}`
		let stream = this.#streams.get(key)

		if (stream === undefined) {
			stream = { connectionId, client, device, key, sockets: new Set(), pending: new Map() }
			this.#streams.set(key, stream)
			this.#devices.set(device, stream)
		}

		stream.sockets.add(socket)

		let subscriptions = this.#subscriptions.get(socket)

		if (subscriptions === undefined) {
			subscriptions = new Set()
			this.#subscriptions.set(socket, subscriptions)
		}

		subscriptions.add(stream)
		this.#sendSnapshot(socket, stream)
	}

	// Ends the subscription of a socket to the property stream of a device.
	unsubscribe(socket: EventSocket, { connectionId, hardwareId }: IndiClientMessage) {
		const stream = this.#streams.get(`${connectionId}:${hardwareId}`)
		if (stream !== undefined) this.#leave(socket, stream)
	}

	// Sends a fresh snapshot of each stream a socket skipped while it was congested.
	drained(socket: EventSocket) {
		const stale = this.#stale.get(socket)
		if (stale === undefined) return
		this.#stale.delete(socket)
		for (const stream of stale) if (stream.sockets.has(socket)) this.#sendSnapshot(socket, stream)
	}

	// Ends every subscription of a closed socket.
	closed(socket: EventSocket) {
		const subscriptions = this.#subscriptions.get(socket)
		if (subscriptions !== undefined) for (const stream of Array.from(subscriptions)) this.#leave(socket, stream)
		this.#stale.delete(socket)
	}

	// Number of sockets subscribed to a device, for tests and diagnostics.
	subscribers(connectionId: string, hardwareId: string) {
		return this.#streams.get(`${connectionId}:${hardwareId}`)?.sockets.size ?? 0
	}

	// Receives the changes of the registry; returns before building anything for a device without subscribers.
	readonly #listener: IndiPropertyListener = {
		deviceAdded: (client, device) => this.#publishDevice(client, device, 'indi:deviceAdded'),
		deviceUpdated: (client, device) => this.#publishDevice(client, device, 'indi:deviceUpdated'),
		deviceRemoved: (client, device) => {
			this.#endWrites(device, undefined, failedOperationResult('removed', 'The device was removed before the driver reported the end of the change'))
			const stream = this.#devices.get(device)
			if (stream !== undefined) this.#close(stream)
			const connectionId = this.devices.connection(client)
			if (connectionId) this.broadcast({ type: 'indi:deviceRemoved', connectionId, hardwareId: device.hardwareId })
		},
		propertyDefined: (_, device, property) => {
			this.#endWrites(device, property.name, failedOperationResult('commandFailed', 'The driver redefined the property before reporting the end of the change'))
			const stream = this.#devices.get(device)
			if (stream === undefined) return
			stream.pending.delete(property.name)
			this.#send(stream, { ...this.#header(stream), type: 'indi:propertyDefined', vector: property })
		},
		propertyUpdated: (_, device, property, change) => {
			const stream = this.#devices.get(device)
			if (stream !== undefined) this.#updated(stream, property, change)
		},
		propertyRemoved: (_, device, property) => {
			this.#endWrites(device, property.name, failedOperationResult('commandFailed', 'The driver deleted the property before reporting the end of the change'))
			const stream = this.#devices.get(device)
			if (stream === undefined) return
			stream.pending.delete(property.name)
			this.#send(stream, { ...this.#header(stream), type: 'indi:propertyRemoved', name: property.name })
		},
	}

	// Sends the new values of a vector and resolves once the driver reports the end of the change, it fails, the
	// wait times out, or signal aborts (the operation was cancelled; the coordinator reports its reason).
	#dispatch(client: Client, device: IndiDevice, property: IndiWritableProperty, elements: Record<string, string | number | boolean>, signal?: AbortSignal): Promise<OperationResult<undefined>> {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		const seconds = Math.min(Math.max(property.timeout ?? DEFAULT_WRITE_TIMEOUT, 0), MAX_WRITE_TIMEOUT)
		let writes = this.#writes.get(device)

		if (writes === undefined) {
			writes = new Set()
			this.#writes.set(device, writes)
		}

		const write: Write = {
			device,
			name: property.name,
			finish: (result) => {
				clearTimeout(timer)
				signal?.removeEventListener('abort', abort)

				const pending = this.#writes.get(device)
				pending?.delete(write)
				if (pending?.size === 0) this.#writes.delete(device)

				resolve(result)
			},
		}

		const abort = () => write.finish(failedOperationResult(signal ? abortReason(signal) : 'aborted'))
		const timer = setTimeout(() => write.finish(failedOperationResult('timeout', `The driver did not report the end of the change of ${property.name} within ${seconds + this.#writeGrace / 1000} s; the device may still be working`)), seconds * 1000 + this.#writeGrace)

		writes.add(write)
		signal?.addEventListener('abort', abort, { once: true })

		const vector = { device: device.name, name: property.name }
		if (property.type === 'TEXT') client.sendText({ ...vector, elements: elements as Record<string, string> })
		else if (property.type === 'NUMBER') client.sendNumber({ ...vector, elements: elements as Record<string, number> })
		else client.sendSwitch({ ...vector, elements: elements as Record<string, boolean> })

		return promise
	}

	// Ends the writes of a vector a set vector answered, once it reports anything but Busy. Called for every set
	// vector of every client, so it returns at once while no write waits.
	#answered(client: Client, message: SetVector) {
		if (this.#writes.size === 0) return

		const device = this.devices.properties.device(client, message.device)
		const writes = device && this.#writes.get(device)
		const property = device?.properties[message.name]

		if (writes === undefined || property === undefined || property.state === 'Busy') return

		const result = property.state === 'Alert' ? failedOperationResult('alert', property.message || `The driver refused the change of ${property.name}`) : successfulOperationResult(undefined)
		for (const write of Array.from(writes)) if (write.name === property.name) write.finish(result)
	}

	// Ends the writes of a device, or of one of its vectors when name is given, with an outcome.
	#endWrites(device: IndiDevice, name: string | undefined, result: OperationResult<undefined>) {
		const writes = this.#writes.get(device)
		if (writes !== undefined) for (const write of Array.from(writes)) if (name === undefined || write.name === name) write.finish(result)
	}

	// Broadcasts a device of a connection to the directory.
	#publishDevice(client: Client, device: IndiDevice, type: 'indi:deviceAdded' | 'indi:deviceUpdated') {
		const connectionId = this.devices.connection(client)
		if (connectionId) this.broadcast({ type, device: summary(connectionId, device) })
	}

	// Sends a change of a vector: value-only changes wait for the next delivery, any other change is sent at
	// once with the values still pending for the vector.
	#updated(stream: Stream, property: IndiProperty, change: IndiPropertyChange) {
		let pending = stream.pending.get(property.name)

		if (change.kind === 'values') {
			if (pending === undefined) {
				pending = new Set()
				stream.pending.set(property.name, pending)
			}

			for (const name of change.elements) pending.add(name)
			stream.timer ??= setTimeout(() => this.#flush(stream), this.#valueInterval)
			return
		}

		stream.pending.delete(property.name)
		const elements = pending === undefined ? change.elements : new Set([...pending, ...change.elements])
		this.#send(stream, { ...this.#header(stream), type: 'indi:propertyUpdated', kind: change.kind, vector: update(property, elements) })
	}

	// Sends the pending value-only changes of a stream, with the current values.
	#flush(stream: Stream) {
		stream.timer = undefined

		for (const [name, elements] of stream.pending) {
			const property = stream.device.properties[name]
			if (property !== undefined) this.#send(stream, { ...this.#header(stream), type: 'indi:propertyUpdated', kind: 'values', vector: update(property, elements) })
		}

		stream.pending.clear()
	}

	// Sends a snapshot of a stream to one socket, ending any resynchronization it was waiting for.
	#sendSnapshot(socket: EventSocket, stream: Stream) {
		this.#stale.get(socket)?.delete(stream)
		const { connectionId, device } = stream
		const event: IndiSnapshotEvent = { ...this.#header(stream), type: 'indi:snapshot', device: summary(connectionId, device), vectors: Object.values(device.properties) }
		this.#write(socket, stream, JSON.stringify(event))
	}

	// Sends a stream event to every socket of the stream, serialized once.
	#send(stream: Stream, event: IndiStreamEvent) {
		const data = JSON.stringify(event)
		for (const socket of stream.sockets) this.#write(socket, stream, data)
	}

	// Writes to a socket unless it skips the stream; a congested socket, or one that dropped or queued the
	// data, skips the stream until it drains and resynchronizes.
	#write(socket: EventSocket, stream: Stream, data: string) {
		if (this.#stale.get(socket)?.has(stream)) return
		if (socket.getBufferedAmount() <= this.#maxBufferedAmount && socket.send(data) > 0) return

		let stale = this.#stale.get(socket)

		if (stale === undefined) {
			stale = new Set()
			this.#stale.set(socket, stale)
		}

		stale.add(stream)
	}

	// Builds the header of the next event of a stream.
	#header({ connectionId, client, device }: Stream): IndiStreamHeader {
		let epoch = this.#epochs.get(client)

		if (epoch === undefined) {
			epoch = Bun.randomUUIDv7()
			this.#epochs.set(client, epoch)
		}

		return { connectionId, hardwareId: device.hardwareId, epoch, revision: ++this.#revision }
	}

	// Removes a socket from a stream, closing the stream with its last subscriber.
	#leave(socket: EventSocket, stream: Stream) {
		stream.sockets.delete(socket)
		this.#stale.get(socket)?.delete(stream)

		const subscriptions = this.#subscriptions.get(socket)
		subscriptions?.delete(stream)
		if (subscriptions?.size === 0) this.#subscriptions.delete(socket)

		if (stream.sockets.size === 0) this.#close(stream)
	}

	// Drops a stream with its pending changes, ending the subscriptions of its sockets.
	#close(stream: Stream) {
		clearTimeout(stream.timer)
		stream.timer = undefined
		stream.pending.clear()
		this.#streams.delete(stream.key)
		this.#devices.delete(stream.device)

		for (const socket of stream.sockets) {
			const subscriptions = this.#subscriptions.get(socket)
			subscriptions?.delete(stream)
			if (subscriptions?.size === 0) this.#subscriptions.delete(socket)
			this.#stale.get(socket)?.delete(stream)
		}

		stream.sockets.clear()
	}

	// Stops listening to the registry and the clients, ending the writes still waiting and dropping every stream.
	[Symbol.dispose]() {
		this.#unlisten()
		this.devices.handler.delete(this.#handler)
		for (const device of Array.from(this.#writes.keys())) this.#endWrites(device, undefined, failedOperationResult('aborted'))
		for (const stream of Array.from(this.#streams.values())) this.#close(stream)
	}
}

// Summarizes a device of a connection for the directory.
function summary(connectionId: string, { hardwareId, name, driver, connected }: IndiDevice): IndiDeviceSummary {
	return { connectionId, hardwareId, name, driver, connected }
}

// Builds the changing part of a vector with the current values of the named elements.
function update(property: IndiProperty, names: Iterable<string>): IndiPropertyUpdate {
	const elements: Record<string, IndiProperty['elements'][string]> = {}

	for (const name of names) {
		const element = property.elements[name]
		if (element !== undefined) elements[name] = element
	}

	const { name, revision, state, message, timestamp } = property
	return { name, revision, state, message, timestamp, timeout: property.type === 'LIGHT' ? undefined : property.timeout, elements }
}

// Returns the action a write of a vector asks of a dome or a mount that the interlocks may refuse, from the standard INDI
// vectors of the shutter, of the manual rotation of the dome (which opens or closes a roll-off roof), and of the parks, or
// undefined for any other write.
function interlockedAction(name: string, elements: Readonly<Record<string, string | number | boolean>>): SafetyAction | undefined {
	switch (name) {
		case 'DOME_SHUTTER':
			return elements.SHUTTER_OPEN === true ? 'openShutter' : elements.SHUTTER_CLOSE === true ? 'closeShutter' : undefined
		case 'DOME_MOTION':
			return elements.DOME_CW === true ? 'rotateClockwise' : elements.DOME_CCW === true ? 'rotateCounterClockwise' : undefined
		case 'DOME_PARK':
			return elements.UNPARK === true ? 'unparkDome' : elements.PARK === true ? 'parkDome' : undefined
		case 'TELESCOPE_PARK':
			return elements.UNPARK === true ? 'unparkMount' : undefined
		default:
			return undefined
	}
}

// Builds the complete values a write sends to a vector, or the reason the request cannot be sent. Text and
// number elements left out keep their current values in a read-write vector and must be given in a
// write-only one; switch elements left out keep their state in an AnyOfMany vector and are off otherwise,
// and the selection must satisfy the rule: exactly one switch on for OneOfMany, at most one for AtMostOne.
function writtenElements(property: IndiWritableProperty, values: Readonly<Record<string, string | number | boolean>>): Record<string, string | number | boolean> | string {
	for (const name in values) {
		if (property.elements[name] === undefined) return `The property ${property.name} has no element ${name}`
	}

	const elements: Record<string, string | number | boolean> = {}

	if (property.type === 'SWITCH') {
		let on = 0

		for (const name of property.elementNames) {
			const value = values[name] ?? (property.rule === 'AnyOfMany' && property.permission === 'rw' ? property.elements[name].value : false)
			elements[name] = value
			if (value === true) on++
		}

		if (property.rule === 'OneOfMany' && on !== 1) return `The property ${property.name} needs exactly one switch on`
		if (property.rule === 'AtMostOne' && on > 1) return `The property ${property.name} allows at most one switch on`
		return elements
	}

	for (const name of property.elementNames) {
		const value = values[name] ?? (property.permission === 'rw' ? property.elements[name].value : undefined)
		if (value === undefined) return `The property ${property.name} is write-only and needs a value for ${name}`
		elements[name] = value
	}

	return elements
}

// Routes of the INDI device directory and of the writes; the property streams travel over /api/ws.
export function createIndiRoutes(indi: IndiPropertyService) {
	return {
		'/api/connections/:id/indi/devices': {
			// The physical devices of a connection, managed or not, without their properties.
			GET: (req) => indi.list(req.params.id),
		},
		'/api/connections/:id/indi/devices/:hardwareId/properties/:vector': {
			// Writes new values to a vector; the outcome arrives as operation:updated events.
			POST: async (req) => indi.write(req.params.id, req.params.hardwareId, req.params.vector, (await req.json()) as IndiWriteRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
