import type { CommandAccepted, DeviceStateMap, DeviceStates, ManagedDeviceType, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import { ConnectionSnapshots } from '../refresh'

// Control state of the devices of the active profile's server connections, as the server reports it, and the commands
// this tab sends to them. The server owns every physical state: this store only mirrors it, from each connection's state
// snapshot and the per-type state events, and never shows a commanded value as reached. Events arriving while the
// snapshot of their connection is in flight are queued and replayed onto it, so an older snapshot never overwrites a
// newer event; each event carries a device's whole state, so the last one received wins. Devices are keyed by their id
// alone, which is unique among every connection since it hashes the id of its client (the endpoint); a command targets the
// connection the mirrored state of its device names. A command is never sent again on its own: a durable command carries
// a token generated once per user action, so even a request repeated by the network is answered with its first operation.

// Managed device types, in the order the server lists them.
export const DEVICE_TYPES = ['camera', 'mount', 'focuser', 'wheel', 'rotator', 'guideOutput', 'dome', 'cover', 'flatPanel', 'dewHeater', 'weather', 'safetyMonitor'] as const satisfies readonly ManagedDeviceType[]

// Control states of the watched connections, by device type and then by device id.
export type ControlStates = { [T in ManagedDeviceType]: Record<string, DeviceStateMap[T]> }

// Control runtime of the tab.
export interface ControlRuntime {
	// Ids of the server connections whose devices are mirrored, in the profile's order; empty when the profile has no
	// open connection.
	watched: string[]
	// Control states of the watched connections' devices.
	states: ControlStates
	// Whether the state snapshot of a watched connection is being fetched.
	loading: boolean
	// Why the last snapshot of a connection could not be fetched; cleared by its next successful one.
	loadError?: string
	// Command in flight for each device, by device id, as a short description such as "Park".
	pending: Record<string, string>
	// Last refused or failed command of each device, by device id; cleared by its next command.
	errors: Record<string, string>
	// Operation of the last durable command this tab started on each device, by device id.
	operations: Record<string, string>
	// Short description of the last durable command this tab started on each device, by device id, such as "Open
	// shutter", which names its outcome.
	labels: Record<string, string>
}

// Read-only view of the control runtime that resolves the state of a device, satisfied by the runtime and its snapshots.
export interface ControlView {
	// Ids of the server connections whose devices are mirrored.
	readonly watched: readonly string[]
	// Control states of their devices.
	readonly states: Readonly<ControlStates>
}

// Returns an empty set of control states.
function emptyStates(): ControlStates {
	return { camera: {}, mount: {}, focuser: {}, wheel: {}, rotator: {}, guideOutput: {}, dome: {}, cover: {}, flatPanel: {}, dewHeater: {}, weather: {}, safetyMonitor: {} }
}

// Returns a new control runtime watching nothing.
export function newControlRuntime(): ControlRuntime {
	return { watched: [], states: emptyStates(), loading: false, pending: {}, errors: {}, operations: {}, labels: {} }
}

// Control runtime of the tab.
export const controlRuntime = proxy<ControlRuntime>(newControlRuntime())

// State carried by a state event: the device type and its whole state.
type StateUpdate = { [T in ManagedDeviceType]: { readonly type: T; readonly state: DeviceStateMap[T] } }[ManagedDeviceType]

// Snapshot fetches of each watched connection, with its state events queued while its snapshot is in flight, by runtime,
// since tests run several.
const fetches = new WeakMap<ControlRuntime, ConnectionSnapshots<StateUpdate>>()

// Returns the snapshot fetches of a runtime.
function snapshotsOf(state: ControlRuntime): ConnectionSnapshots<StateUpdate> {
	let snapshots = fetches.get(state)
	if (!snapshots) fetches.set(state, (snapshots = new ConnectionSnapshots()))
	return snapshots
}

// Returns the device state an event carries, or undefined for any other event.
export function stateUpdateOf(event: ServerEvent): StateUpdate | undefined {
	switch (event.type) {
		case 'camera:capabilities':
			return { type: 'camera', state: event.capabilities }
		case 'mount:updated':
			return { type: 'mount', state: event.state }
		case 'focuser:updated':
			return { type: 'focuser', state: event.state }
		case 'wheel:updated':
			return { type: 'wheel', state: event.state }
		case 'rotator:updated':
			return { type: 'rotator', state: event.state }
		case 'guideOutput:updated':
			return { type: 'guideOutput', state: event.state }
		case 'dome:updated':
			return { type: 'dome', state: event.state }
		case 'cover:updated':
			return { type: 'cover', state: event.state }
		case 'flatPanel:updated':
			return { type: 'flatPanel', state: event.state }
		case 'dewHeater:updated':
			return { type: 'dewHeater', state: event.state }
		case 'weather:updated':
			return { type: 'weather', state: event.state }
		case 'safetyMonitor:updated':
			return { type: 'safetyMonitor', state: event.state }
		default:
			return undefined
	}
}

// Stores the state of one device.
function applyUpdate(state: ControlRuntime, { type, state: device }: StateUpdate) {
	;(state.states[type] as Record<string, DeviceStateMap[ManagedDeviceType]>)[device.id] = device
}

// Forgets the states of a removed device.
function forgetDevice(state: ControlRuntime, id: string) {
	for (const type of DEVICE_TYPES) delete state.states[type][id]
	delete state.pending[id]
	delete state.errors[id]
	delete state.operations[id]
	delete state.labels[id]
}

// Forgets the states of every device of a connection, what this tab commanded them, and its snapshot in flight.
function forgetConnection(state: ControlRuntime, connectionId: string) {
	for (const type of DEVICE_TYPES) {
		for (const [id, device] of Object.entries(state.states[type])) if (device.connectionId === connectionId) forgetDevice(state, id)
	}

	snapshotsOf(state).forget(connectionId)
	state.loading = snapshotsOf(state).anyLoading()
}

// Returns the open connection a device of a type is mirrored from, or undefined while it reported no state.
function connectionOf(state: Pick<ControlRuntime, 'states'>, type: ManagedDeviceType, deviceId: string): string | undefined {
	return deviceStateOf(state.states, type, deviceId)?.connectionId
}

// Returns the state of a device of a type, or undefined while none was reported.
export function deviceStateOf<T extends ManagedDeviceType>(states: Readonly<ControlStates>, type: T, id: string): DeviceStateMap[T] | undefined {
	return (states[type] as Readonly<Record<string, DeviceStateMap[T]>>)[id]
}

// Returns the state of a device of a type on a connection, for the stores that follow one device: undefined without a
// device, while its connection is not watched, or while it reported none.
export function watchedDeviceState<T extends ManagedDeviceType>(state: ControlView, type: T, device: { readonly connectionId: string; readonly id: string } | undefined): DeviceStateMap[T] | undefined {
	const known = device && state.watched.includes(device.connectionId) ? deviceStateOf(state.states, type, device.id) : undefined
	return known?.connectionId === device?.connectionId ? known : undefined
}

// Fetches the control states of watched connections, every one by default. A response is dropped when its connection is
// no longer watched or another fetch of it started meanwhile.
export async function refreshStates(state: ControlRuntime, request: ApiFetch = browserFetch, serverIds: readonly string[] = state.watched) {
	await Promise.all(serverIds.map((serverId) => refreshConnection(state, serverId, request)))
}

// Fetches the control states of one watched connection; see refreshStates.
async function refreshConnection(state: ControlRuntime, serverId: string, request: ApiFetch) {
	if (!state.watched.includes(serverId)) return
	const snapshots = snapshotsOf(state)
	const token = snapshots.start(serverId)
	state.loading = true

	try {
		const response = await request(`/api/connections/${encodeURIComponent(serverId)}/states`)
		if (!snapshots.current(serverId, token) || !state.watched.includes(serverId)) return

		if (!response.ok) {
			state.loadError = await responseError(response)
			return
		}

		const snapshot = (await response.json()) as DeviceStates
		if (!snapshots.current(serverId, token) || !state.watched.includes(serverId)) return

		for (const type of DEVICE_TYPES) {
			const states = state.states[type] as Record<string, DeviceStateMap[ManagedDeviceType]>
			for (const [id, device] of Object.entries(states)) if (device.connectionId === serverId) delete states[id]
			for (const device of snapshot[type]) states[device.id] = device
		}

		state.loadError = undefined
		for (const update of snapshots.replay(serverId)) applyUpdate(state, update)
	} catch {
		if (snapshots.current(serverId, token) && state.watched.includes(serverId)) state.loadError = 'Unable to reach the server'
	} finally {
		// The events queued for this refresh were already applied; a later snapshot, newer than them, must not replay them.
		snapshots.end(serverId, token)
		state.loading = snapshots.anyLoading()
	}
}

// Mirrors the devices of another set of server connections, in the given order. A connection no longer watched has its
// states, pending commands, and errors dropped, and nothing is sent to its devices; one newly watched is fetched.
export function watchControl(state: ControlRuntime, serverIds: readonly string[], request: ApiFetch = browserFetch) {
	if (state.watched.length === serverIds.length && state.watched.every((id, index) => id === serverIds[index])) return
	const added = serverIds.filter((id) => !state.watched.includes(id))
	for (const id of state.watched) if (!serverIds.includes(id)) forgetConnection(state, id)
	state.watched = [...serverIds]
	if (added.length > 0) state.loadError = undefined
	void refreshStates(state, request, added)
}

// Applies a server event of a watched connection: a device's new state, its removal, and the connection opening again
// or closing. Events of any other connection are ignored.
export function handleControlEvent(state: ControlRuntime, event: ServerEvent, request: ApiFetch = browserFetch) {
	switch (event.type) {
		case 'connection:open':
			if (state.watched.includes(event.connection.id)) void refreshStates(state, request, [event.connection.id])
			return
		case 'connection:close':
			if (state.watched.includes(event.id)) forgetConnection(state, event.id)
			return
		case 'device:removed':
			if (state.watched.includes(event.connectionId)) forgetDevice(state, event.id)
			return
	}

	const update = stateUpdateOf(event)
	if (!update || !state.watched.includes(update.state.connectionId)) return
	snapshotsOf(state).queue(update.state.connectionId, update)
	applyUpdate(state, update)
}

// Command a panel sends to a device of a watched connection, which the mirrored state of the device names.
export interface DeviceCommand {
	// Type of the device, which selects its routes.
	readonly type: ManagedDeviceType
	// Exact id of the device.
	readonly deviceId: string
	// Last path segment of the command route, such as "park".
	readonly action: string
	// Short description shown while the command is in flight, such as "Park".
	readonly label: string
	// Request body, if the command takes one.
	readonly body?: object
}

// Sends a command and records its failure. Ignored while the device has a command in flight. When the
// server cannot be reached, the command may still have been applied, so the snapshot is fetched again
// instead of assuming nothing happened. Returns the parsed body of a successful response, if any.
async function send(state: ControlRuntime, { type, deviceId, action, label, body }: DeviceCommand, request: ApiFetch): Promise<unknown> {
	const serverId = connectionOf(state, type, deviceId)
	if (!serverId || state.pending[deviceId]) return undefined
	const watched = () => state.watched.includes(serverId)

	state.pending[deviceId] = label
	delete state.errors[deviceId]

	try {
		const response = await request(deviceUrl(serverId, type, deviceId, action), jsonInit('POST', body ?? {}))
		if (!watched()) return undefined

		if (!response.ok) {
			state.errors[deviceId] = await responseError(response)
			return undefined
		}

		return response.status === 204 ? true : await response.json()
	} catch {
		if (!watched()) return undefined
		state.errors[deviceId] = 'Unable to reach the server; the command may have been applied.'
		await refreshStates(state, request, [serverId])
		return undefined
	} finally {
		if (watched()) delete state.pending[deviceId]
	}
}

// Sends an immediate command, a setting the driver applies at once; resolves true when it was applied.
// The new state arrives as an event, never from the request.
export async function sendCommand(state: ControlRuntime, command: DeviceCommand, request: ApiFetch = browserFetch): Promise<boolean> {
	return (await send(state, command, request)) !== undefined
}

// Action of the route that stops the cooling or warm-up of a camera, leaving the setpoint where its ramp left it.
export const COOLING_STOP = 'cooling/stop'

// Sends a stop or abort. Unlike other commands it is sent even while another command of the device is in
// flight, since stopping a motion must never wait for the request that started it, and it marks nothing as
// pending. Resolves true when the server confirmed the stop, which clears an error an earlier command of the device left.
export async function stopCommand(state: ControlRuntime, { type, deviceId, action }: Omit<DeviceCommand, 'label' | 'body'>, request: ApiFetch = browserFetch): Promise<boolean> {
	const serverId = connectionOf(state, type, deviceId)
	if (!serverId) return false
	const watched = () => state.watched.includes(serverId)

	try {
		const response = await request(deviceUrl(serverId, type, deviceId, action), { method: 'POST' })

		if (response.ok) {
			if (watched()) delete state.errors[deviceId]
			return true
		}

		if (watched()) state.errors[deviceId] = await responseError(response)
	} catch {
		if (watched()) state.errors[deviceId] = 'Unable to reach the server; the device may still be moving.'
	}

	return false
}

// Starts a durable command, such as a motion, under a token generated once for this action, and records
// the id of the operation running it and the command's label; its progress and outcome arrive as operation events.
export async function startCommand(state: ControlRuntime, command: DeviceCommand, request: ApiFetch = browserFetch): Promise<void> {
	const token = nanoid()
	const accepted = (await send(state, { ...command, body: { ...command.body, token } }, request)) as CommandAccepted | undefined
	if (!accepted?.operationId) return
	state.operations[command.deviceId] = accepted.operationId
	state.labels[command.deviceId] = command.label
}
