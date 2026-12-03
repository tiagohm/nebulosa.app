import type { CameraSensor, DeviceResolution, DeviceSummary, Equipment, EquipmentFields, EquipmentSensor, EquipmentSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { formatPixelSize } from '../format'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'
import { SnapshotRefreshes } from '../refresh'

// Inventory of the tab: the physical devices the server knows (equipment), one inventory shared by every profile, tab,
// and browser, and how each physical device of the open connections resolves to one of them, mirrored from the server
// (GET /api/equipment and the equipment:* events). The server owns identity: it resolves a device when it appears,
// creates equipment for a device the first time it is connected, assigned, or recorded against, and suggests the absent
// equipment a renamed or moved device most likely is. The tab only asks: assigning a device ensures its equipment, and
// "this device is that equipment", split, merge, rename, archive, and delete are requests the server answers and
// publishes. Nothing here commands a device.

// Inventory of the tab.
export interface InventoryState {
	// Every equipment, in list order.
	equipment: Equipment[]
	// Resolution of every physical device of the open connections, by resolutionKey.
	devices: Record<string, DeviceResolution>
	// Whether the inventory was read at least once.
	loaded: boolean
}

// Inventory of the tab.
export const inventoryState = proxy<InventoryState>({ equipment: [], devices: {}, loaded: false })

// Ordering of the refreshes of the inventory against its events.
const refreshes = new SnapshotRefreshes()

// Key of the resolution of a physical device: its connection and hardware ids.
export function resolutionKey(connectionId: string, hardwareId: string) {
	return `${connectionId}:${hardwareId}`
}

// Device of an open connection as the requests of the inventory name it.
export type InventoryDevice = Pick<DeviceSummary, 'connectionId' | 'id'>

// Fetches the inventory of the server, leaving what an event changed meanwhile as the event set it. Returns whether it was
// read.
export async function refreshInventory(state: InventoryState, request: ApiFetch = browserFetch) {
	const token = refreshes.start()

	try {
		const response = await request('/api/equipment')
		if (!response.ok || !refreshes.current(token)) return false
		const snapshot = (await response.json()) as EquipmentSnapshot
		if (!refreshes.current(token)) return false
		const known = Object.fromEntries(state.equipment.map((entry) => [`equipment:${entry.id}`, entry]))
		const merged = refreshes.merge(known, snapshot.equipment, (entry) => `equipment:${entry.id}`)
		const order = new Map(snapshot.equipment.map((entry, index) => [entry.id, index]))
		state.equipment = Object.values(merged).sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
		state.devices = refreshes.merge(state.devices, snapshot.devices, (resolution) => resolutionKey(resolution.connectionId, resolution.hardwareId))
		state.loaded = true
		return true
	} catch {
		return false
	} finally {
		refreshes.end(token)
	}
}

// Applies an event of the inventory; any other event is ignored.
export function handleInventoryEvent(state: InventoryState, event: ServerEvent) {
	switch (event.type) {
		case 'equipment:updated': {
			refreshes.updated(`equipment:${event.equipment.id}`)
			const index = state.equipment.findIndex((entry) => entry.id === event.equipment.id)
			if (index >= 0) state.equipment[index] = event.equipment
			else state.equipment.push(event.equipment)
			return
		}
		case 'equipment:removed':
			refreshes.updated(`equipment:${event.id}`)
			state.equipment = state.equipment.filter((entry) => entry.id !== event.id)
			return
		case 'equipment:resolved': {
			const key = resolutionKey(event.resolution.connectionId, event.resolution.hardwareId)
			refreshes.updated(key)
			state.devices[key] = event.resolution
			return
		}
		case 'equipment:released': {
			const key = resolutionKey(event.connectionId, event.hardwareId)
			refreshes.updated(key)
			delete state.devices[key]
		}
	}
}

// Returns an equipment of a list, or undefined.
export function equipmentOf<E extends Pick<Equipment, 'id'>>(equipment: readonly E[], id: string | undefined): E | undefined {
	return id === undefined ? undefined : equipment.find((entry) => entry.id === id)
}

// Returns the name of an equipment of a list, or a placeholder for one the list does not hold.
export function equipmentName(equipment: readonly Pick<Equipment, 'id' | 'name'>[], id: string | undefined) {
	return equipmentOf(equipment, id)?.name ?? (id === undefined ? 'No equipment' : 'Unknown equipment')
}

// Returns the cameras of the inventory, in list order, archived ones included.
export function cameraEquipment<E extends Pick<Equipment, 'kind'>>(equipment: readonly E[]): E[] {
	return equipment.filter((entry) => entry.kind === 'camera')
}

// Returns the resolution of the physical device of a device of an open connection, or undefined.
export function deviceResolution(state: Pick<InventoryState, 'devices'>, device: Pick<DeviceSummary, 'connectionId' | 'hardwareId'> | undefined) {
	return device && state.devices[resolutionKey(device.connectionId, device.hardwareId)]
}

// Returns the error message of a failed request of the inventory.
function failure(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

// Returns the equipment a device resolves to, asking the server to create it from the device when it resolves to none
// yet, as an assignment or a form of the device needs. Returns its id, or the error message of a refusal (a device that
// cannot be identified, or is not on an open connection).
export async function ensureEquipment(device: InventoryDevice, request: ApiFetch = browserFetch): Promise<{ readonly equipmentId: string } | { readonly error: string }> {
	try {
		const response = await request('/api/equipment/ensure', jsonInit('POST', { connectionId: device.connectionId, deviceId: device.id }))
		if (!response.ok) return { error: await responseError(response) }
		return (await response.json()) as { readonly equipmentId: string }
	} catch (error) {
		return { error: failure(error) }
	}
}

// Sends a request of the inventory whose answer the events of the server already apply. Returns the error message of a
// refusal, or undefined.
async function command(path: string, init: RequestInit, request: ApiFetch): Promise<string | undefined> {
	try {
		const response = await request(path, init)
		return response.ok ? undefined : await responseError(response)
	} catch (error) {
		return failure(error)
	}
}

// Tells the server that a device of an open connection is an equipment ("Choose which device is X"): the fingerprint of
// the device moves to it, and everything recorded against it applies to the device again. Returns the error message of a
// refusal.
export function bindEquipment(id: string, device: InventoryDevice, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/bind`, jsonInit('POST', { connectionId: device.connectionId, deviceId: device.id }), request)
}

// Gives a device of an open connection a new equipment of its own from now on; what was recorded against the one it
// resolved to stays there. Returns the error message of a refusal.
export function splitEquipment(device: InventoryDevice, request: ApiFetch = browserFetch) {
	return command('/api/equipment/split', jsonInit('POST', { connectionId: device.connectionId, deviceId: device.id }), request)
}

// Merges an equipment into another one of the same physical device: its identities and what was recorded against it move
// to into, and it is deleted. Returns the error message of a refusal.
export function mergeEquipment(id: string, into: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/merge`, jsonInit('POST', { into }), request)
}

// Deletes an equipment; refused while calibration frames or masters are recorded against it. Returns the error message of
// a refusal.
export function removeEquipment(id: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}`, { method: 'DELETE' }, request)
}

// Outcome of a check of the editable fields of an equipment: valid, or refused for an empty or taken name, or a sensor
// out of range.
export type EquipmentFieldsCheck = { readonly ok: true; readonly fields: EquipmentFields } | { readonly ok: false; readonly reason: 'name' | 'nameTaken' | 'sensor' }

// Whether a declared sensor holds a positive whole size, and a positive pixel size and bit depth when given.
function validSensor({ width, height, pixelSize, bits }: EquipmentSensor) {
	return Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 && (pixelSize === undefined || (Number.isFinite(pixelSize) && pixelSize > 0)) && (bits === undefined || (Number.isInteger(bits) && bits > 0 && bits <= 32))
}

// Checks the editable fields of the equipment of id, trimming its name and notes. Refused when the name is blank or
// another equipment has it without regard to case, or the sensor is out of range.
export function checkEquipmentFields(state: { readonly equipment: readonly Pick<Equipment, 'id' | 'name'>[] }, id: string, input: EquipmentFields): EquipmentFieldsCheck {
	const name = input.name.trim()
	if (!name) return { ok: false, reason: 'name' }
	if (state.equipment.some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())) return { ok: false, reason: 'nameTaken' }
	if (input.sensor && !validSensor(input.sensor)) return { ok: false, reason: 'sensor' }
	const notes = input.notes?.trim()
	const sensor = input.sensor && { width: input.sensor.width, height: input.sensor.height, ...(input.sensor.pixelSize !== undefined && { pixelSize: input.sensor.pixelSize }), ...(input.sensor.cfa && { cfa: input.sensor.cfa }), ...(input.sensor.bits !== undefined && { bits: input.sensor.bits }) }
	return { ok: true, fields: { name, ...(notes && { notes }), ...(sensor && { sensor }), archived: input.archived } }
}

// Saves the editable fields of an equipment edited from revision; the server publishes the result. Returns the error
// message of a refusal, such as another tab having saved it first.
export function saveEquipment(id: string, fields: EquipmentFields, revision: number, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}`, jsonInit('PUT', { ...fields, revision }), request)
}

// Returns the sensor a camera device reports as an equipment declares it (pixels, micrometers), or undefined.
export function reportedSensor(sensor: CameraSensor | undefined): EquipmentSensor | undefined {
	return sensor && { width: sensor.width, height: sensor.height, pixelSize: sensor.pixelSize }
}

// Returns why the declared sensor of an equipment does not look like the device that resolves to it, or undefined when
// they agree or either is unknown. Only a warning: the identity is the operator's.
export function sensorMismatch(equipment: Pick<Equipment, 'sensor'> | undefined, sensor: CameraSensor | undefined) {
	if (!equipment?.sensor || !sensor) return undefined
	if (equipment.sensor.width !== sensor.width || equipment.sensor.height !== sensor.height) return `The equipment declares a ${equipment.sensor.width} × ${equipment.sensor.height} sensor, and the device reports ${sensor.width} × ${sensor.height}`
	if (equipment.sensor.pixelSize !== undefined && Math.abs(equipment.sensor.pixelSize - sensor.pixelSize) > 0.01) return `The equipment declares ${formatPixelSize(equipment.sensor.pixelSize)} pixels, and the device reports ${formatPixelSize(sensor.pixelSize)}`
	return undefined
}
