import type { CameraSensor, DeviceResolution, DeviceSummary, Equipment, EquipmentBindRequest, EquipmentCreateFields, EquipmentCreateRequest, EquipmentFields, EquipmentKind, EquipmentSensor, EquipmentSiteSyncRequest, EquipmentSnapshot, MountSiteSyncSetting, ObservingSite, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { formatPixelSize } from '../format'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'
import { SnapshotRefreshes } from '../refresh'
import { type EquipmentRole, type EquipmentSetup, ROLES } from './roles'

// Inventory of the tab: the physical devices the server knows (equipment), one inventory shared by every profile, tab,
// and browser, each equipment listing the profiles that use it, and how each physical device of the open connections
// resolves to one of them, mirrored from the server (GET /api/equipment and the equipment:* events). The server owns
// identity: it resolves a device when it appears and suggests the absent equipment a renamed or moved device most likely
// is, but never creates equipment by itself. The tab only asks: linking a device to an equipment or to a new one,
// unlinking it, the profiles that use an equipment, merge, edit, archive, and delete are requests the server answers and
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
		case 'equipment:updated':
			refreshes.updated(`equipment:${event.equipment.id}`)
			applyEquipment(state, event.equipment)
			return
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

// Returns the equipment the inventory lists for a profile: the ones it uses, or every one when all is set, and the one of
// id kept whatever the profile, such as the equipment being edited after the profile stopped using it; list order.
export function profileEquipment<E extends Pick<Equipment, 'id' | 'profiles'>>(equipment: readonly E[], profileId: string, all: boolean, keep?: string): E[] {
	return all ? [...equipment] : equipment.filter((entry) => entry.profiles.includes(profileId) || entry.id === keep)
}

// Kinds of equipment in the order the Inventory lists them: the order of the roles of the Equipment Setup, then the kind
// no role takes.
const KIND_ORDER: readonly EquipmentKind[] = ['camera', 'wheel', 'focuser', 'rotator', 'mount', 'guideOutput', 'dome', 'cover', 'flatPanel', 'safetyMonitor', 'weather', 'dewHeater']

// Returns equipment in the order the Inventory lists it: the archived after the rest, each part by kind in the order of
// the roles, and in list order within a kind.
export function inventoryOrder<E extends Pick<Equipment, 'kind' | 'archived'>>(equipment: readonly E[]): E[] {
	return equipment
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => Number(a.entry.archived) - Number(b.entry.archived) || KIND_ORDER.indexOf(a.entry.kind) - KIND_ORDER.indexOf(b.entry.kind) || a.index - b.index)
		.map(({ entry }) => entry)
}

// What the Inventory asks the operator to settle: the devices of the watched connection linked to no equipment that the
// server suggests an absent equipment for, to confirm, and the devices of the open connections in conflict.
export interface InventoryAttention {
	// Unlinked devices of the watched connection with a suggestion.
	readonly suggested: number
	// Devices of the open connections whose equipment another present device holds.
	readonly conflicts: number
}

// Returns what the Inventory asks the operator to settle, counted from what it shows.
export function inventoryAttention(devices: readonly Pick<DeviceSummary, 'connectionId' | 'hardwareId' | 'type'>[], state: Pick<InventoryState, 'devices'>): InventoryAttention {
	const suggested = unlinkedDevices(devices, state).filter((d) => deviceResolution(state, d)?.suggestion !== undefined).length
	const conflicts = Object.values(state.devices).filter((resolution) => resolution.status === 'conflict').length
	return { suggested, conflicts }
}

// Role of a profile's equipment setup an equipment is assigned to.
export interface EquipmentAssignmentRef {
	// Name of the profile.
	readonly profile: string
	// Role it fills.
	readonly role: EquipmentRole
}

// Returns the roles of the setup of every profile an equipment is assigned to, once per profile and role, in profile
// and role order.
export function equipmentAssignments(profiles: readonly { readonly name: string; readonly equipment: Readonly<EquipmentSetup> }[], equipmentId: string): EquipmentAssignmentRef[] {
	return profiles.flatMap((profile) => ROLES.filter(({ role }) => profile.equipment[role]?.equipmentId === equipmentId).map(({ role }) => ({ profile: profile.name, role })))
}

// Returns the equipment expected on a closed connection of a profile, by equipment id: each equipment last seen through
// one of the saved connections of the profile, given by connectionIds, that is closed (in closed), with that saved
// connection's id. The identities of an equipment are listed the latest seen first.
export function closedConnectionEquipment(equipment: readonly Pick<Equipment, 'id' | 'identities'>[], connectionIds: readonly string[], closed: readonly string[]): Record<string, string> {
	const expected: Record<string, string> = {}

	for (const { id, identities } of equipment) {
		const last = identities.find((identity) => identity.savedConnectionId !== undefined)?.savedConnectionId
		if (last !== undefined && connectionIds.includes(last) && closed.includes(last)) expected[id] = last
	}

	return expected
}

// Returns the devices of the watched connections a new equipment may be linked to: the main device of each physical device
// that resolves to no equipment without conflict, in list order. A device whose resolution is not known yet is left out.
export function unlinkedDevices<D extends Pick<DeviceSummary, 'connectionId' | 'hardwareId' | 'type'>>(devices: readonly D[], state: Pick<InventoryState, 'devices'>): D[] {
	return devices.filter((d) => {
		const resolution = deviceResolution(state, d)
		return resolution?.status === 'unresolved' && resolution.kind === d.type
	})
}

// Returns the resolution of the physical device of a device of an open connection, or undefined.
export function deviceResolution(state: Pick<InventoryState, 'devices'>, device: Pick<DeviceSummary, 'connectionId' | 'hardwareId'> | undefined) {
	return device && state.devices[resolutionKey(device.connectionId, device.hardwareId)]
}

// Returns the error message of a failed request of the inventory.
function failure(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

// Puts a record the server published or answered with into the inventory, unless it holds a later revision of it, so a
// late event of an earlier edit never undoes a later one.
function applyEquipment(state: InventoryState, equipment: Equipment) {
	const index = state.equipment.findIndex((entry) => entry.id === equipment.id)
	if (index < 0) state.equipment.push(equipment)
	else if (state.equipment[index].revision <= equipment.revision) state.equipment[index] = equipment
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

// Links a device of an open connection to an equipment for a profile ("This is X"): the fingerprint of the device moves
// to it, everything recorded against it applies to the device again, and the profile uses it. Returns the error message
// of a refusal.
export function bindEquipment(id: string, device: InventoryDevice, profileId: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/bind`, jsonInit('POST', { connectionId: device.connectionId, deviceId: device.id, profileId } satisfies EquipmentBindRequest), request)
}

// Links an unlinked device of an open connection to a new equipment for a profile, with its fields: named as given, or
// after the device when no name is, with its notes and, for a camera, its declared sensor. Returns its id, or the error
// message of a refusal (a device already linked or that cannot be identified, or a name taken).
export async function createEquipment(device: InventoryDevice, profileId: string, fields: EquipmentCreateFields = {}, request: ApiFetch = browserFetch): Promise<{ readonly equipmentId: string } | { readonly error: string }> {
	try {
		const body: EquipmentCreateRequest = { connectionId: device.connectionId, deviceId: device.id, profileId, ...fields }
		const response = await request('/api/equipment/create', jsonInit('POST', body))
		if (!response.ok) return { error: await responseError(response) }
		return { equipmentId: ((await response.json()) as Equipment).id }
	} catch (error) {
		return { error: failure(error) }
	}
}

// Unlinks a fingerprint from an equipment: what was recorded against the equipment stays there, and the device of that
// fingerprint becomes unlinked. Returns the error message of a refusal.
export function unlinkEquipment(id: string, fingerprint: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/unlink`, jsonInit('POST', { fingerprint }), request)
}

// Makes a profile use an equipment, for the listing of its inventory. Returns the error message of a refusal.
export function addEquipmentProfile(id: string, profileId: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/profiles`, jsonInit('POST', { profileId }), request)
}

// Makes a profile stop using an equipment; refused while one of its setups assigns it. Returns the error message of a
// refusal.
export function removeEquipmentProfile(id: string, profileId: string, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' }, request)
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
	return { ok: true, fields: { name, ...(notes && { notes }), ...(sensor && { sensor }), ...(input.limits && { limits: { ...input.limits } }), ...(input.enclosure && { enclosure: { kind: input.enclosure.kind, mounts: [...input.enclosure.mounts] } }), archived: input.archived } }
}

// Saves the editable fields of an equipment edited from revision; the server publishes the result. Returns the error
// message of a refusal, such as another tab having saved it first.
export function saveEquipment(id: string, fields: EquipmentFields, revision: number, request: ApiFetch = browserFetch) {
	return command(`/api/equipment/${encodeURIComponent(id)}`, jsonInit('PUT', { ...fields, revision }), request)
}

// Turns on (siteSync) or off (undefined) the site and clock sent to a mount equipment when it connects, edited from
// revision, and puts the record saved into state at once, so an edit right after it is made from its revision rather
// than wait for its event. Returns the error message of a refusal, such as another tab having saved it first or the site
// having been deleted.
export async function saveSiteSync(id: string, siteSync: MountSiteSyncSetting | undefined, revision: number, request: ApiFetch = browserFetch, state: InventoryState = inventoryState): Promise<string | undefined> {
	try {
		const response = await request(`/api/equipment/${encodeURIComponent(id)}/site-sync`, jsonInit('PUT', { ...(siteSync && { siteSync }), revision } satisfies EquipmentSiteSyncRequest))
		if (!response.ok) return await responseError(response)
		applyEquipment(state, (await response.json()) as Equipment)
		return undefined
	} catch (error) {
		return failure(error)
	}
}

// Returns the words of what a mount equipment is sent when it connects, such as "Site and clock sent on connect:
// Itabirito", or undefined while it is off; a site no longer saved reads as unknown.
export function siteSyncText(siteSync: MountSiteSyncSetting | undefined, sites: readonly Pick<ObservingSite, 'id' | 'name'>[]) {
	if (!siteSync) return undefined
	const name = sites.find((site) => site.id === siteSync.siteId)?.name ?? 'an unknown site'
	return `${siteSync.clock ? 'Site and clock' : 'Site'} sent on connect: ${name}`
}

// Returns the names of the mount equipment that send a site when they connect, for the confirmation of its deletion.
export function mountsSendingSite(equipment: readonly Pick<Equipment, 'kind' | 'name' | 'siteSync'>[], siteId: string) {
	return equipment.filter((entry) => entry.kind === 'mount' && entry.siteSync?.siteId === siteId).map((entry) => entry.name)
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
