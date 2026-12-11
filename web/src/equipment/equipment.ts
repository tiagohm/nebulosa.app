import type { DeviceEvent, DeviceSummary, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { responseError } from '../http'
import { ConnectionSnapshots } from '../refresh'
import { type EquipmentRole, type EquipmentSetup, roleDefinition } from './roles'

// Device runtime of the tab: the devices of the open server connections the active profile uses, their real connection
// state as reported by the server, and the tab's pending device connect and disconnect requests. Only the watched
// connections are tracked; events and late responses for any other connection are ignored, so switching profile never
// mixes in devices of a connection the profile does not use. A role resolves to its device on any of them: equipment
// identity makes the device of an equipment unique among every open connection.

// Time a device connect or disconnect may take before it is reported as failed, in milliseconds.
export const SWITCH_TIMEOUT = 30000

// Device runtime state.
export interface DeviceState {
	// Ids of the server connections whose devices are tracked, in the profile's order; empty when the profile has no open
	// connection.
	watched: string[]
	// Devices of the watched connections, grouped by connection in the order of watched.
	devices: DeviceSummary[]
	// Whether the device list of a watched connection is being fetched.
	loading: boolean
	// Pending request of each device, by deviceKey.
	pending: Record<string, 'connect' | 'disconnect'>
	// Last failure of each device, by deviceKey: a rejected request, a timeout, or a driver alert.
	errors: Record<string, string>
	// Whether the Equipment Setup modal is shown.
	open: boolean
	// Tab of the Equipment Setup modal shown.
	tab: EquipmentTab
	// What the Inventory tab shows beside its list; absent shows its list alone.
	inventoryItem?: InventoryItem
}

// What the Inventory tab shows beside its list: the editor of an equipment, by id, marked created right after a device
// was linked to it there, or the form of a new equipment, its device preselected by the physical device when given.
export type InventoryItem = { readonly kind: 'equipment'; readonly id: string; readonly created?: boolean } | { readonly kind: 'new'; readonly device?: PhysicalDevice }

// Physical device of an open connection, as its resolution names it.
export type PhysicalDevice = Pick<DeviceSummary, 'connectionId' | 'hardwareId'>

// Tab of the Equipment Setup modal: the devices assigned to the roles, the relations that tie them together, or the
// inventory of every physical device.
export type EquipmentTab = 'devices' | 'relations' | 'inventory'

// Read-only view of the device runtime used to resolve roles, satisfied by the state and its snapshots.
export interface DeviceView {
	// Ids of the tracked server connections.
	readonly watched: readonly string[]
	// Devices of the tracked connections.
	readonly devices: readonly DeviceSummary[]
	// Whether a device list is being fetched.
	readonly loading: boolean
	// Pending request of each device, by deviceKey.
	readonly pending: Readonly<Record<string, 'connect' | 'disconnect'>>
	// Last failure of each device, by deviceKey.
	readonly errors: Readonly<Record<string, string>>
}

// Device of an open connection, by the ids that address it.
export interface DeviceRef {
	// Id of the open server connection that provides it.
	readonly connectionId: string
	// Exact id of the device.
	readonly deviceId: string
}

// Returns the key of a device of an open connection in the pending requests and failures: device ids belong to their
// connection, so both make the key.
export function deviceKey(connectionId: string, deviceId: string): string {
	return `${connectionId}:${deviceId}`
}

// Returns the reference of a device summary by its connection and device ids, or undefined without a device.
export function deviceRef(device: Pick<DeviceSummary, 'connectionId' | 'id'> | undefined): DeviceRef | undefined {
	return device && { connectionId: device.connectionId, deviceId: device.id }
}

// Returns the key of a device summary (deviceKey).
export function summaryKey(device: Pick<DeviceSummary, 'connectionId' | 'id'>): string {
	return deviceKey(device.connectionId, device.id)
}

// Device runtime of the tab.
export const deviceState = proxy<DeviceState>({ watched: [], devices: [], loading: false, pending: {}, errors: {}, open: false, tab: 'devices' })

// Opens the Equipment Setup modal on a tab, the devices by default.
export function openEquipmentSetup(state: Pick<DeviceState, 'open' | 'tab'>, tab: EquipmentTab = 'devices') {
	state.tab = tab
	state.open = true
}

// Opens the Equipment Setup modal on its Inventory tab, showing an equipment, or the list alone when id is undefined.
export function openInventory(state: Pick<DeviceState, 'open' | 'tab' | 'inventoryItem'>, id?: string) {
	if (id === undefined) delete state.inventoryItem
	else state.inventoryItem = { kind: 'equipment', id }
	openEquipmentSetup(state, 'inventory')
}

// Opens the Equipment Setup modal on its Inventory tab, showing the form of a new equipment for a physical device, or for
// the first device linked to no equipment when device is undefined.
export function openNewEquipment(state: Pick<DeviceState, 'open' | 'tab' | 'inventoryItem'>, device?: PhysicalDevice) {
	state.inventoryItem = device === undefined ? { kind: 'new' } : { kind: 'new', device: { connectionId: device.connectionId, hardwareId: device.hardwareId } }
	openEquipmentSetup(state, 'inventory')
}

// Operational state of a role, as shown to the user. connectionClosed is an equipment no open connection of the profile
// has, last seen through one of the profile's saved connections, which is closed.
export type RoleStatus = 'notSelected' | 'unavailable' | 'connectionClosed' | 'disconnected' | 'connecting' | 'connected' | 'disconnecting' | 'error'

// Display text of each role status.
export const ROLE_STATUS_LABELS: Readonly<Record<RoleStatus, string>> = {
	notSelected: 'Not Selected',
	unavailable: 'Not Found',
	connectionClosed: 'Not Connected',
	disconnected: 'Disconnected',
	connecting: 'Connecting',
	connected: 'Connected',
	disconnecting: 'Disconnecting',
	error: 'Error',
}

// Why a tool that needs the mount cannot do its job, for each state of the MOUNT role that is not connected: the
// reason the Meridian Flip Monitor, Mount Remote Control, and their catalog cards give.
export const MOUNT_ROLE_BLOCKERS: Readonly<Record<Exclude<RoleStatus, 'connected'>, string>> = {
	notSelected: 'No mount is assigned in Equipment Setup.',
	unavailable: "The assigned mount is not found on the profile's connections.",
	connectionClosed: 'The connection of the assigned mount is not open.',
	disconnected: 'The assigned mount is disconnected.',
	connecting: 'The assigned mount is connecting.',
	disconnecting: 'The assigned mount is disconnecting.',
	error: 'The assigned mount failed to connect.',
}

// Device list fetches of each watched connection, with the events of the connection queued while its fetch is in flight.
const snapshots = new ConnectionSnapshots<DeviceEvent | ResolutionEvent>()

// Pending-request timers by deviceKey.
const timers = new Map<string, Timer>()

// Event of a change of the equipment a physical device resolves to.
type ResolutionEvent = Extract<ServerEvent, { type: 'equipment:resolved' }>

// Clears the pending request of a device, by deviceKey, and its timeout.
function settle(state: DeviceState, key: string) {
	clearTimeout(timers.get(key))
	timers.delete(key)
	delete state.pending[key]
}

// Drops the tracked devices of a connection with their pending requests and queued events; their errors are kept unless
// clearErrors is set.
function clearConnection(state: DeviceState, connectionId: string, clearErrors: boolean) {
	const prefix = deviceKey(connectionId, '')
	for (const key of Array.from(timers.keys())) if (key.startsWith(prefix)) settle(state, key)
	for (const key of Object.keys(state.pending)) if (key.startsWith(prefix)) delete state.pending[key]
	if (clearErrors) for (const key of Object.keys(state.errors)) if (key.startsWith(prefix)) delete state.errors[key]
	if (state.devices.some((d) => d.connectionId === connectionId)) state.devices = state.devices.filter((d) => d.connectionId !== connectionId)
	snapshots.forget(connectionId)
	state.loading = snapshots.anyLoading()
}

// Returns the devices of the watched connections with those of one connection replaced, grouped in the order of watched.
function withConnectionDevices(state: DeviceState, connectionId: string, devices: readonly DeviceSummary[]): DeviceSummary[] {
	const order = (id: string) => state.watched.indexOf(id)
	return [...state.devices.filter((d) => d.connectionId !== connectionId), ...devices].sort((a, b) => order(a.connectionId) - order(b.connectionId))
}

// Fetches the device lists of watched connections, every one by default. A response is dropped when its connection is
// no longer watched or another fetch of it started meanwhile.
export async function refreshDevices(state: DeviceState, serverIds: readonly string[] = state.watched) {
	await Promise.all(serverIds.map((serverId) => refreshConnection(state, serverId)))
}

// Fetches the device list of one watched connection; see refreshDevices.
async function refreshConnection(state: DeviceState, serverId: string) {
	if (!state.watched.includes(serverId)) return
	const token = snapshots.start(serverId)
	state.loading = true

	try {
		const response = await fetch(`/api/connections/${encodeURIComponent(serverId)}/devices`)
		const devices = response.ok ? ((await response.json()) as DeviceSummary[]) : []
		if (!snapshots.current(serverId, token) || !state.watched.includes(serverId)) return
		state.devices = withConnectionDevices(state, serverId, devices)
		for (const event of snapshots.replay(serverId)) applyDeviceEvent(state, event)
	} catch {
		// The server is unreachable; the next socket open refreshes the list.
	} finally {
		// The events queued for this refresh were already applied; a later snapshot, newer than them, must not replay them.
		snapshots.end(serverId, token)
		state.loading = snapshots.anyLoading()
	}
}

// Tracks the devices of another set of server connections, in the given order. A connection no longer watched has its
// devices, pending requests, and errors dropped, and its devices are not disconnected; one newly watched is fetched.
export function watchServer(state: DeviceState, serverIds: readonly string[]) {
	if (state.watched.length === serverIds.length && state.watched.every((id, index) => id === serverIds[index])) return

	const added = serverIds.filter((id) => !state.watched.includes(id))
	for (const id of state.watched) if (!serverIds.includes(id)) clearConnection(state, id, true)
	state.watched = [...serverIds]
	state.devices = withConnectionDevices(state, '', [])

	void refreshDevices(state, added)
}

// Applies a server event of a watched connection: devices appearing, disappearing, or changing their connection state,
// and the connection itself opening again or closing. Telemetry and mount operation events are left to the features that
// use them.
export function handleDeviceEvent(state: DeviceState, event: ServerEvent) {
	switch (event.type) {
		case 'connection:open':
			if (state.watched.includes(event.connection.id)) void refreshDevices(state, [event.connection.id])
			return
		case 'connection:close':
			if (state.watched.includes(event.id)) clearConnection(state, event.id, false)
			return
		case 'equipment:resolved': {
			const { connectionId } = event.resolution
			if (!state.watched.includes(connectionId)) return
			snapshots.queue(connectionId, event)
			applyDeviceEvent(state, event)
			return
		}
		case 'device:added':
		case 'device:removed':
		case 'device:updated': {
			const connectionId = event.type === 'device:added' ? event.device.connectionId : event.connectionId
			if (!state.watched.includes(connectionId)) return
			snapshots.queue(connectionId, event)
			applyDeviceEvent(state, event)
		}
	}
}

// Returns a device summary resolved to another equipment, or to none.
function withEquipment({ equipmentId: _, ...device }: DeviceSummary, equipmentId: string | undefined): DeviceSummary {
	return equipmentId === undefined ? device : { ...device, equipmentId }
}

// Applies a device or resolution event of a watched connection to its device list, pending requests, and errors.
function applyDeviceEvent(state: DeviceState, event: DeviceEvent | ResolutionEvent) {
	switch (event.type) {
		case 'equipment:resolved': {
			const { connectionId, hardwareId, status, equipmentId } = event.resolution
			const resolved = status === 'resolved' ? equipmentId : undefined
			const affected = (d: DeviceSummary) => d.connectionId === connectionId && d.hardwareId === hardwareId && d.equipmentId !== resolved
			if (state.devices.some(affected)) state.devices = state.devices.map((d) => (affected(d) ? withEquipment(d, resolved) : d))
			return
		}
		case 'device:added': {
			const { connectionId, id } = event.device
			state.devices = withConnectionDevices(state, connectionId, [...state.devices.filter((d) => d.connectionId === connectionId && d.id !== id), event.device])
			return
		}
		case 'device:removed':
			state.devices = state.devices.filter((d) => d.connectionId !== event.connectionId || d.id !== event.id)
			settle(state, deviceKey(event.connectionId, event.id))
			return
		case 'device:updated': {
			const key = deviceKey(event.connectionId, event.id)
			const matches = (d: DeviceSummary) => d.connectionId === event.connectionId && d.id === event.id
			if (state.devices.some(matches)) state.devices = state.devices.map((d) => (matches(d) ? { ...d, connected: event.connected } : d))
			const pending = state.pending[key]

			if (event.state === 'Alert') {
				settle(state, key)
				state.errors[key] = 'The driver reported an error'
			} else if (!pending || (pending === 'connect') === event.connected) {
				// The device reached the requested state, or changed on its own.
				settle(state, key)
				delete state.errors[key]
			}
		}
	}
}

// Connects (connect = true) or disconnects a device of a watched connection. Ignored while the device has a pending
// request. The request settles when the server reports the new state, or fails after SWITCH_TIMEOUT.
export async function switchDevice(state: DeviceState, { connectionId, deviceId }: DeviceRef, connect: boolean) {
	const key = deviceKey(connectionId, deviceId)
	const device = state.devices.find((d) => d.connectionId === connectionId && d.id === deviceId)
	if (!device || state.pending[key]) return
	if (device.connected === connect) return

	state.pending[key] = connect ? 'connect' : 'disconnect'
	delete state.errors[key]
	timers.set(
		key,
		setTimeout(() => {
			if (!state.pending[key]) return
			settle(state, key)
			state.errors[key] = `The device did not ${connect ? 'connect' : 'disconnect'} in time`
		}, SWITCH_TIMEOUT),
	)

	try {
		const url = `/api/connections/${encodeURIComponent(connectionId)}/devices/${encodeURIComponent(deviceId)}/${connect ? 'connect' : 'disconnect'}`
		const response = await fetch(url, { method: 'POST' })

		if (!response.ok && state.watched.includes(connectionId)) {
			settle(state, key)
			// A device the server no longer has is disconnected: a guide output leaves with its mount or camera, so
			// disconnecting both at once is not a failure.
			if (!connect && response.status === 404) return
			state.errors[key] = await responseError(response)
		}
	} catch (error) {
		if (!state.watched.includes(connectionId)) return
		settle(state, key)
		state.errors[key] = error instanceof Error ? error.message : 'Unable to reach the server'
	}
}

// Connects (connect = true) or disconnects the device of every role of the setup present on a watched connection,
// whatever connection each is on, each once even when several roles share it. Devices already in the requested state or
// with a pending request are skipped; each request settles or fails on its own, as switchDevice.
export async function switchSetup(state: DeviceState, setup: Readonly<EquipmentSetup>, connect: boolean) {
	const keys = new Set((Object.keys(setup) as EquipmentRole[]).flatMap((role) => roleDevice(setup, role, state) ?? []).map(summaryKey))
	const devices = state.devices.filter((d) => keys.has(summaryKey(d)))
	await Promise.all(devices.map((d) => switchDevice(state, { connectionId: d.connectionId, deviceId: d.id }, connect)))
}

// Returns the device of a role among the watched connections' devices: the interface of the role's type of the device
// that resolves to the equipment assigned to it, whatever connection it is on. Equipment identity resolves an equipment
// to one physical device at most, so the device is unique.
export function roleDevice(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary | undefined {
	const equipmentId = setup[role]?.equipmentId
	if (equipmentId === undefined) return undefined
	const { deviceType } = roleDefinition(role)
	return state.devices.find((d) => d.equipmentId === equipmentId && d.type === deviceType)
}

// Returns the devices of the watched connections a role can be assigned: those of its type.
export function roleCandidates(role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary[] {
	const { deviceType } = roleDefinition(role)
	return state.devices.filter((d) => d.type === deviceType)
}

// Returns the operational state of a role: whether equipment is assigned, its device present on a watched connection,
// switching, failed, or connected. Equipment no device of the watched connections resolves to is connectionClosed when
// closed names it (the equipment expected on a closed connection of the profile, by equipment id), else unavailable (not
// found on the profile's connections).
export function roleStatus(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices' | 'pending' | 'errors'>, closed: Readonly<Record<string, string>> = {}): RoleStatus {
	const assigned = setup[role]
	if (assigned === undefined) return 'notSelected'

	const device = roleDevice(setup, role, state)
	if (!device) return Object.hasOwn(closed, assigned.equipmentId) ? 'connectionClosed' : 'unavailable'

	const key = summaryKey(device)
	const pending = state.pending[key]
	if (pending) return pending === 'connect' ? 'connecting' : 'disconnecting'
	if (state.errors[key]) return 'error'

	return device.connected ? 'connected' : 'disconnected'
}
