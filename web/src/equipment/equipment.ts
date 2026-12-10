import type { DeviceEvent, DeviceSummary, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { responseError } from '../http'
import { type EquipmentRole, type EquipmentSetup, roleDefinition } from './roles'

// Device runtime of the tab: the devices of the one server connection the active profile works with,
// their real connection state as reported by the server, and the tab's pending device connect and
// disconnect requests. Only the watched connection is tracked; events and late responses for any other
// connection are ignored, so switching profile or connection never mixes devices of two servers.

// Time a device connect or disconnect may take before it is reported as failed, in milliseconds.
export const SWITCH_TIMEOUT = 30000

// Device runtime state.
export interface DeviceState {
	// Id of the server connection whose devices are tracked; absent when the profile has no open connection.
	watched?: string
	// Devices of the watched connection.
	devices: DeviceSummary[]
	// Whether the device list of the watched connection is being fetched.
	loading: boolean
	// Pending request of each device, by device id.
	pending: Record<string, 'connect' | 'disconnect'>
	// Last failure of each device, by device id: a rejected request, a timeout, or a driver alert.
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
	// Id of the tracked server connection.
	readonly watched?: string
	// Devices of the tracked connection.
	readonly devices: readonly DeviceSummary[]
	// Whether the device list is being fetched.
	readonly loading: boolean
	// Pending request of each device, by device id.
	readonly pending: Readonly<Record<string, 'connect' | 'disconnect'>>
	// Last failure of each device, by device id.
	readonly errors: Readonly<Record<string, string>>
}

// Device runtime of the tab.
export const deviceState = proxy<DeviceState>({ devices: [], loading: false, pending: {}, errors: {}, open: false, tab: 'devices' })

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

// Operational state of a role, as shown to the user.
export type RoleStatus = 'notSelected' | 'unavailable' | 'disconnected' | 'connecting' | 'connected' | 'disconnecting' | 'error'

// Display text of each role status.
export const ROLE_STATUS_LABELS: Readonly<Record<RoleStatus, string>> = {
	notSelected: 'Not Selected',
	unavailable: 'Not Found',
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
	unavailable: 'The assigned mount is not found on the selected connection.',
	disconnected: 'The assigned mount is disconnected.',
	connecting: 'The assigned mount is connecting.',
	disconnecting: 'The assigned mount is disconnecting.',
	error: 'The assigned mount failed to connect.',
}

// Why Safety cannot be armed, for each state of the SAFETY_MONITOR role that is not connected: the reason the Safety tool
// and its catalog card give.
export const SAFETY_MONITOR_ROLE_BLOCKERS: Readonly<Record<Exclude<RoleStatus, 'connected'>, string>> = {
	notSelected: 'No safety monitor is assigned in Equipment Setup.',
	unavailable: 'The assigned safety monitor is not found on the selected connection.',
	disconnected: 'The assigned safety monitor is disconnected.',
	connecting: 'The assigned safety monitor is connecting.',
	disconnecting: 'The assigned safety monitor is disconnecting.',
	error: 'The assigned safety monitor failed to connect.',
}

// Counter of device list fetches; a response is applied only if no later fetch started.
let generation = 0

// Pending-request timers by device id.
const timers = new Map<string, Timer>()

// Device events of the watched connection received while a device list fetch is in flight. They are
// replayed, in order, onto the fetched list, which may predate them.
let queued: (DeviceEvent | ResolutionEvent)[] = []

// Event of a change of the equipment a physical device resolves to.
type ResolutionEvent = Extract<ServerEvent, { type: 'equipment:resolved' }>

// Clears the pending request of a device and its timeout.
function settle(state: DeviceState, id: string) {
	clearTimeout(timers.get(id))
	timers.delete(id)
	delete state.pending[id]
}

// Drops the tracked devices with their pending requests and queued events; errors are kept unless
// clearErrors is set.
function clearDevices(state: DeviceState, clearErrors: boolean) {
	for (const id of Array.from(timers.keys())) settle(state, id)
	state.devices = []
	state.pending = {}
	if (clearErrors) state.errors = {}
	queued = []
}

// Fetches the device list of the watched connection. A response is dropped when the watched connection
// changed or another fetch started meanwhile.
export async function refreshDevices(state: DeviceState) {
	const serverId = state.watched
	const current = ++generation

	if (!serverId) {
		state.loading = false
		return
	}

	state.loading = true

	try {
		const response = await fetch(`/api/connections/${encodeURIComponent(serverId)}/devices`)
		const devices = response.ok ? ((await response.json()) as DeviceSummary[]) : []
		if (current !== generation || state.watched !== serverId) return
		state.devices = devices
		const replay = queued
		queued = []
		for (const event of replay) applyDeviceEvent(state, event)
	} catch {
		// The server is unreachable; the next socket open refreshes the list.
	} finally {
		// The events queued for this refresh were already applied; a later snapshot, newer than them, must not replay them.
		if (current === generation) {
			state.loading = false
			queued = []
		}
	}
}

// Tracks the devices of another server connection, or none. The previous connection's devices, pending
// requests, and errors are dropped; its devices are not disconnected.
export function watchServer(state: DeviceState, serverId: string | undefined) {
	if (state.watched === serverId) return

	clearDevices(state, true)
	state.watched = serverId

	void refreshDevices(state)
}

// Applies a server event of the watched connection: devices appearing, disappearing, or changing their
// connection state, and the connection itself opening again or closing. Telemetry and mount operation
// events are left to the features that use them.
export function handleDeviceEvent(state: DeviceState, event: ServerEvent) {
	switch (event.type) {
		case 'connection:open':
			if (event.connection.id === state.watched) void refreshDevices(state)
			return
		case 'connection:close':
			if (event.id === state.watched) clearDevices(state, false)
			return
		case 'equipment:resolved':
			if (event.resolution.connectionId !== state.watched) return
			if (state.loading) queued.push(event)
			applyDeviceEvent(state, event)
			return
		case 'device:added':
		case 'device:removed':
		case 'device:updated': {
			const connectionId = event.type === 'device:added' ? event.device.connectionId : event.connectionId
			if (connectionId !== state.watched) return
			if (state.loading) queued.push(event)
			applyDeviceEvent(state, event)
		}
	}
}

// Returns a device summary resolved to another equipment, or to none.
function withEquipment({ equipmentId: _, ...device }: DeviceSummary, equipmentId: string | undefined): DeviceSummary {
	return equipmentId === undefined ? device : { ...device, equipmentId }
}

// Applies a device or resolution event of the watched connection to its device list, pending requests, and errors.
function applyDeviceEvent(state: DeviceState, event: DeviceEvent | ResolutionEvent) {
	switch (event.type) {
		case 'equipment:resolved': {
			const { hardwareId, status, equipmentId } = event.resolution
			const resolved = status === 'resolved' ? equipmentId : undefined
			if (state.devices.some((d) => d.hardwareId === hardwareId && d.equipmentId !== resolved)) state.devices = state.devices.map((d) => (d.hardwareId !== hardwareId || d.equipmentId === resolved ? d : withEquipment(d, resolved)))
			return
		}
		case 'device:added':
			state.devices = [...state.devices.filter((d) => d.id !== event.device.id), event.device]
			return
		case 'device:removed':
			state.devices = state.devices.filter((d) => d.id !== event.id)
			settle(state, event.id)
			return
		case 'device:updated': {
			const device = state.devices.find((d) => d.id === event.id)
			if (device) state.devices = state.devices.map((d) => (d.id === event.id ? { ...d, connected: event.connected } : d))
			const pending = state.pending[event.id]

			if (event.state === 'Alert') {
				settle(state, event.id)
				state.errors[event.id] = 'The driver reported an error'
			} else if (!pending || (pending === 'connect') === event.connected) {
				// The device reached the requested state, or changed on its own.
				settle(state, event.id)
				delete state.errors[event.id]
			}
		}
	}
}

// Connects (connect = true) or disconnects a device of the watched connection. Ignored while the device
// has a pending request. The request settles when the server reports the new state, or fails after
// SWITCH_TIMEOUT.
export async function switchDevice(state: DeviceState, deviceId: string, connect: boolean) {
	const serverId = state.watched
	const device = state.devices.find((d) => d.id === deviceId)
	if (!serverId || !device || state.pending[deviceId]) return
	if (device.connected === connect) return

	state.pending[deviceId] = connect ? 'connect' : 'disconnect'
	delete state.errors[deviceId]
	timers.set(
		deviceId,
		setTimeout(() => {
			if (!state.pending[deviceId]) return
			settle(state, deviceId)
			state.errors[deviceId] = `The device did not ${connect ? 'connect' : 'disconnect'} in time`
		}, SWITCH_TIMEOUT),
	)

	try {
		const url = `/api/connections/${encodeURIComponent(serverId)}/devices/${encodeURIComponent(deviceId)}/${connect ? 'connect' : 'disconnect'}`
		const response = await fetch(url, { method: 'POST' })

		if (!response.ok && state.watched === serverId) {
			settle(state, deviceId)
			// A device the server no longer has is disconnected: a guide output leaves with its mount or camera, so
			// disconnecting both at once is not a failure.
			if (!connect && response.status === 404) return
			state.errors[deviceId] = await responseError(response)
		}
	} catch (error) {
		if (state.watched !== serverId) return
		settle(state, deviceId)
		state.errors[deviceId] = error instanceof Error ? error.message : 'Unable to reach the server'
	}
}

// Connects (connect = true) or disconnects the device of every role of the setup present on the watched connection,
// each once even when several roles share it. Devices already in the requested state or with a pending request are
// skipped; each request settles or fails on its own, as switchDevice.
export async function switchSetup(state: DeviceState, setup: Readonly<EquipmentSetup>, connect: boolean) {
	const ids = new Set((Object.keys(setup) as EquipmentRole[]).map((role) => roleSwitch(setup, role, state)?.id))
	const devices = state.devices.filter((d) => ids.has(d.id))
	await Promise.all(devices.map((d) => switchDevice(state, d.id, connect)))
}

// Returns the device of a role among the watched connection's devices: the interface of the role's type of the device
// that resolves to the equipment assigned to it, else the interface of its stand-in type (RoleDefinition.standIn), such
// as the weather station standing in for a safety monitor its driver does not publish.
export function roleDevice(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary | undefined {
	const equipmentId = setup[role]?.equipmentId
	if (equipmentId === undefined) return undefined
	const { deviceType, standIn } = roleDefinition(role)
	return state.devices.find((d) => d.equipmentId === equipmentId && d.type === deviceType) ?? (standIn && state.devices.find((d) => d.equipmentId === equipmentId && d.type === standIn))
}

// Returns the devices of the watched connection a role can be assigned: those of its type, and those of its stand-in type
// whose physical device lists none of its type.
export function roleCandidates(role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary[] {
	const { deviceType, standIn } = roleDefinition(role)
	return state.devices.filter((d) => d.type === deviceType || (d.type === standIn && !state.devices.some((other) => other.type === deviceType && other.hardwareId === d.hardwareId)))
}

// Device types the server lists only while the physical device that carries them reports them, which an INDI driver
// does only once connected: the safety status of a dome, or of a weather station, while a standalone safety monitor is
// listed connected or not.
const HOSTED_TYPES: ReadonlySet<DeviceSummary['type']> = new Set(['safetyMonitor'])

// Device types that are an interface of another device and so never carry a hosted one.
const INTERFACE_TYPES: ReadonlySet<DeviceSummary['type']> = new Set(['guideOutput', 'dewHeater', 'safetyMonitor'])

// Returns the device that carries the hosted interface of a role while the server does not list that interface: a
// device of another type that resolves to the assigned equipment, such as the dome whose safety status the safety
// monitor is, disconnected or connected without it. Undefined while the role's device, or its stand-in, is listed, for a
// role whose type is not hosted, or when no such device is on the watched connection.
export function roleHost(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary | undefined {
	const equipmentId = setup[role]?.equipmentId
	if (equipmentId === undefined || !HOSTED_TYPES.has(roleDefinition(role).deviceType) || roleDevice(setup, role, state)) return undefined
	return state.devices.find((d) => d.equipmentId === equipmentId && !INTERFACE_TYPES.has(d.type))
}

// Returns the device a role connects and disconnects: its own device, else its host (roleHost), whose connection makes
// the server list the role's interface.
export function roleSwitch(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices'>): DeviceSummary | undefined {
	return roleDevice(setup, role, state) ?? roleHost(setup, role, state)
}

// Returns the operational state of a role: whether equipment is assigned, its device present on the watched
// connection, switching, failed, or connected. Equipment no device of the watched connection resolves to is unavailable
// (not found on this connection). A role whose device is hosted (roleHost) takes the state of its host until the host
// connects; a host connected without the role's interface leaves it unavailable.
export function roleStatus(setup: Readonly<EquipmentSetup>, role: EquipmentRole, state: Pick<DeviceView, 'devices' | 'pending' | 'errors'>): RoleStatus {
	if (setup[role] === undefined) return 'notSelected'

	const device = roleSwitch(setup, role, state)
	const { deviceType, standIn } = roleDefinition(role)
	if (!device || (device.connected && device.type !== deviceType && device.type !== standIn)) return 'unavailable'

	const { id } = device
	const pending = state.pending[id]
	if (pending) return pending === 'connect' ? 'connecting' : 'disconnecting'
	if (state.errors[id]) return 'error'

	return device.connected ? 'connected' : 'disconnected'
}
