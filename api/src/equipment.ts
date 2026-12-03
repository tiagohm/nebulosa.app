import type { Device } from 'nebulosa/src/devices/indi/device'
import type { CfaPattern } from 'nebulosa/src/imaging/model/types'
import type { ConnectionRegistryEvent, ConnectionType } from './connection'
import type { AppDatabase } from './database'
import type { DeviceEquipment, ManagedDeviceType } from './devices'
import { errorResponse } from './http'
import type { OperationDevice } from './operations'

// Equipment: the app-owned identity of every physical device, the only device reference persisted data uses. A record
// has an id that never changes; what the protocol reports of a device (its fingerprint: the Alpaca UniqueID, or the
// device name within a saved connection for INDI) is bound to a record in equipment_identities, several fingerprints
// to one record when the same device was reached another way or renamed. The registry resolves every physical device
// of the open connections (one per hardware id) when it is first summarized: a bound fingerprint resolves to its
// record, unless another present device already resolved to it (a duplicated Alpaca UniqueID, or one server reached
// twice), which leaves the second one in conflict. An unbound fingerprint resolves to none; a record is created for it
// lazily, the first time the device is connected, assigned, or something is recorded against it, so a device that merely
// appears creates nothing. While exactly one absent record of the same kind was seen under the same device name (the
// same driver executable deciding between several), it is only suggested and nothing is created when it connects: a
// same-name match is a guess, and the operator chooses. Something recorded against such a device (a capture, a
// calibration) still needs an identity and creates a record of its own, which a merge then joins to the suggestion. The
// registry never binds silently, never guesses between two candidates, and never deletes a record by itself. Runtime ids (connection, device, hardware) keep driving commands,
// events, and arbitration; they are never persisted. Records are written once: rebinding never rewrites what was
// recorded against a record.

// Kind of a record: the managed type of the main interface of its device.
export type EquipmentKind = ManagedDeviceType

// Sensor of a camera as declared by a person: it completes the field of view of the Equipment Setup and the Sky with
// what the device does not report, and stands for it while it is disconnected.
export interface EquipmentSensor {
	// Unbinned width and height of the full sensor, in pixels; > 0.
	readonly width: number
	readonly height: number
	// Pixel size, in micrometers; > 0; absent when not declared.
	readonly pixelSize?: number
	// CFA pattern of a color sensor; absent for a mono sensor.
	readonly cfa?: CfaPattern
	// Bits per sample of the ADC; absent when not declared.
	readonly bits?: number
}

// Fingerprint of a device bound to a record, with the evidence it was last seen with.
export interface EquipmentIdentity {
	// Canonical fingerprint (deviceFingerprint).
	readonly fingerprint: string
	// Protocol that reported it.
	readonly protocol: ConnectionType
	// Saved connection an INDI fingerprint belongs to; absent for Alpaca and the simulator.
	readonly savedConnectionId?: string
	// Device name, driver executable, and driver version last reported; evidence only, never part of the fingerprint.
	readonly deviceName: string
	readonly driverExecutable: string
	readonly driverVersion: string
	// When it was first and last seen, Unix milliseconds (UTC).
	readonly firstSeenAt: number
	readonly lastSeenAt: number
}

// Editable fields of a record.
export interface EquipmentFields {
	// Name shown to people, unique without regard to case.
	readonly name: string
	// Notes, for people only.
	readonly notes?: string
	// Declared sensor of a camera; absent when nobody declared it.
	readonly sensor?: EquipmentSensor
	// Whether it is hidden from the choices of the Equipment Setup and the imports; what refers to it keeps it.
	readonly archived: boolean
}

// A physical device of the inventory, shared by every profile.
export interface Equipment extends EquipmentFields {
	// Id of the record; never changes.
	readonly id: string
	// Managed type of the main interface of its device.
	readonly kind: EquipmentKind
	// Revision of the editable fields, increased by every save.
	readonly revision: number
	// When it was created, Unix milliseconds (UTC).
	readonly createdAt: number
	// Fingerprints bound to it, the latest seen first.
	readonly identities: readonly EquipmentIdentity[]
}

// Body of PUT /api/equipment/:id, which edits a record.
export interface EquipmentSaveRequest extends EquipmentFields {
	// Revision the record was edited from.
	readonly revision: number
}

// What is recorded against a record that keeps it from being deleted.
export interface EquipmentUsage {
	// Calibration frames recorded against it.
	readonly frames: number
	// Calibration masters recorded against it, whatever their publication.
	readonly masters: number
}

// How a physical device of an open connection resolves: to a record; to none yet (maybe with a suggested record); to
// none because the record of its fingerprint is already held by another present device; or to none because the
// protocol gives nothing to identify it by (an INDI connection opened for no saved connection).
export type DeviceResolutionStatus = 'resolved' | 'unresolved' | 'conflict' | 'unidentified'

// Resolution of a physical device of an open connection.
export interface DeviceResolution {
	// Id of the open connection that provides the device.
	readonly connectionId: string
	// Id of the physical device on that connection.
	readonly hardwareId: string
	// Name the device reports.
	readonly deviceName: string
	// Managed type of its main interface.
	readonly kind: EquipmentKind
	// How it resolves.
	readonly status: DeviceResolutionStatus
	// Record it resolves to while resolved, or held by another device while in conflict.
	readonly equipmentId?: string
	// The one absent record it most likely is, while unresolved.
	readonly suggestion?: string
}

// Snapshot of GET /api/equipment.
export interface EquipmentSnapshot {
	// Every record, in list order.
	readonly equipment: readonly Equipment[]
	// Resolution of every physical device of the open connections.
	readonly devices: readonly DeviceResolution[]
}

// Notification published once a change of the inventory or of a resolution is committed.
export type EquipmentEvent =
	| { readonly type: 'equipment:updated'; readonly equipment: Equipment }
	// mergedInto names the equipment a merge moved everything recorded against it to; absent for a deletion.
	| { readonly type: 'equipment:removed'; readonly id: string; readonly mergedInto?: string }
	| { readonly type: 'equipment:resolved'; readonly resolution: DeviceResolution }
	| { readonly type: 'equipment:released'; readonly connectionId: string; readonly hardwareId: string }

// Stable code of a refused change of the inventory:
// - notFound: the record, or the device on an open connection, is unknown.
// - conflict: the record was saved from another revision since.
// - nameTaken: another record has the name.
// - inUse: calibration frames or masters are recorded against the record.
// - present: the record is held by another device present now.
// - unidentified: the device has no fingerprint, or its fingerprint is held by another present device.
export type EquipmentErrorCode = 'notFound' | 'conflict' | 'nameTaken' | 'inUse' | 'present' | 'unidentified'

// Body of POST /api/equipment/:id/merge: the record that absorbs the one of the route.
export interface EquipmentMergeRequest {
	// Id of the record kept.
	readonly into: string
}

// Resolves the records of the devices of the open connections, for the services that persist something about them.
export interface EquipmentResolver {
	// Returns the record a device resolves to, or undefined while it resolves to none.
	readonly resolvedEquipment: (device: OperationDevice) => string | undefined
	// Returns the record a device resolves to, creating one from the device when it resolves to none yet; undefined when
	// the device is not on an open connection, has no fingerprint, or is in conflict.
	readonly ensureEquipment: (device: OperationDevice) => string | undefined
	// Returns the name of a record, or undefined.
	readonly equipmentName: (id: string) => string | undefined
	// Returns the interface of a type of the present device that resolves to a record, or undefined when none does.
	readonly presentInterface: (id: string, type: ManagedDeviceType) => OperationDevice | undefined
}

// Resolver of a process without an inventory, for tests and services composed without one.
export const NO_EQUIPMENT: EquipmentResolver = { resolvedEquipment: () => undefined, ensureEquipment: () => undefined, equipmentName: () => undefined, presentInterface: () => undefined }

// Returns the equipment a device object of an open connection resolves to, creating it when ensure is set and it has
// none; undefined when it resolves to none.
export type DeviceEquipmentLookup = (device: Device, ensure: boolean) => string | undefined

// Returns the lookup of the equipment of device objects through resolver; connectionOf gives the open connection of a
// device.
export function deviceEquipmentLookup(resolver: EquipmentResolver, connectionOf: (device: Device) => string | undefined): DeviceEquipmentLookup {
	return (device, ensure) => {
		const connectionId = connectionOf(device)
		if (connectionId === undefined) return undefined
		const operationDevice = { connectionId, deviceId: device.id }
		return ensure ? resolver.ensureEquipment(operationDevice) : resolver.resolvedEquipment(operationDevice)
	}
}

// Connection of a device as a fingerprint needs it.
export interface FingerprintConnection {
	// Backend of the connection.
	readonly type: ConnectionType
	// Saved connection it was opened for; absent when opened by the process itself.
	readonly savedConnectionId?: string
}

// Returns the device that stands for the physical device: the parent of a sub-interface proxy (a guide output of a
// mount), or the device itself.
function physicalDevice(device: Device): Device {
	return (device as Device & { readonly parent?: Device }).parent ?? device
}

// Returns the fingerprint of a physical device: ALPACA, its type, and the UniqueID the Alpaca specification says never
// changes; INDI, the saved connection, and the device name, unique within one server; SIMULATOR and the device name, as
// the process has one simulator. Undefined when the protocol gives nothing stable: an Alpaca device without a UniqueID,
// or an INDI connection opened for no saved connection.
export function deviceFingerprint(device: Device, { type, savedConnectionId }: FingerprintConnection): string | undefined {
	const physical = physicalDevice(device)

	switch (type) {
		case 'ALPACA':
			return physical.uniqueId ? `ALPACA:${physical.type}:${physical.uniqueId}` : undefined
		case 'INDI':
			return savedConnectionId ? `INDI:${savedConnectionId}:${physical.name}` : undefined
		case 'SIMULATOR':
			return `SIMULATOR:${physical.name}`
	}
}

// Returns a name for a new record from a device name, numbered when another record has it without regard to case.
export function uniqueEquipmentName(name: string, taken: Iterable<string>) {
	const names = new Set(Array.from(taken, (entry) => entry.toLowerCase()))
	const base = name.trim() || 'Device'
	if (!names.has(base.toLowerCase())) return base
	for (let number = 2; ; number++) if (!names.has(`${base} #${number}`.toLowerCase())) return `${base} #${number}`
}

// Replaces every object key and string value equal to from with to in a JSON value of a profile (a preference or a
// camera form keyed by, or naming, records). A key already present under to keeps its value. Ids are random, so nothing
// else can match.
export function renameEquipmentReferences(value: unknown, from: string, to: string): unknown {
	if (value === from) return to
	if (Array.isArray(value)) return value.map((item) => renameEquipmentReferences(item, from, to))
	if (value === null || typeof value !== 'object') return value
	const renamed: Record<string, unknown> = {}
	for (const [key, item] of Object.entries(value)) if (key !== from) renamed[key] = renameEquipmentReferences(item, from, to)
	if (from in value && !(to in renamed)) renamed[to] = renameEquipmentReferences((value as Record<string, unknown>)[from], from, to)
	return renamed
}

// Counts the calibration frames and masters recorded against a record.
export function equipmentUsage(database: AppDatabase, id: string): EquipmentUsage {
	const { db } = database
	const frames = db.query<{ count: number }, [string]>('SELECT count(*) AS count FROM calibration_sources WHERE camera_id = ?').get(id)!.count
	const masters = db.query<{ count: number }, [string]>('SELECT count(*) AS count FROM calibration_masters WHERE camera_id = ?').get(id)!.count
	return { frames, masters }
}

// Row of equipment.
interface EquipmentRow {
	readonly equipment_id: string
	readonly kind: EquipmentKind
	readonly name: string
	readonly notes: string | null
	readonly sensor: string | null
	readonly archived: number
	readonly revision: number
	readonly created_at: number
}

// Row of equipment_identities.
interface IdentityRow {
	readonly fingerprint: string
	readonly equipment_id: string
	readonly protocol: ConnectionType
	readonly saved_connection_id: string | null
	readonly device_name: string
	readonly driver_executable: string
	readonly driver_version: string
	readonly first_seen_at: number
	readonly last_seen_at: number
}

// Returns the identity of a row of equipment_identities.
function rowIdentity(row: IdentityRow): EquipmentIdentity {
	return {
		fingerprint: row.fingerprint,
		protocol: row.protocol,
		...(row.saved_connection_id !== null && { savedConnectionId: row.saved_connection_id }),
		deviceName: row.device_name,
		driverExecutable: row.driver_executable,
		driverVersion: row.driver_version,
		firstSeenAt: row.first_seen_at,
		lastSeenAt: row.last_seen_at,
	}
}

// Record as the registry holds it: its identities change in place.
interface EquipmentEntry {
	readonly id: string
	readonly kind: EquipmentKind
	name: string
	notes?: string
	sensor?: EquipmentSensor
	archived: boolean
	revision: number
	readonly createdAt: number
	// Identities by fingerprint.
	readonly identities: Map<string, EquipmentIdentity>
}

// Physical device of an open connection, with its resolution.
interface PresentDevice {
	readonly connectionId: string
	readonly hardwareId: string
	readonly deviceName: string
	readonly kind: EquipmentKind
	readonly protocol: ConnectionType
	readonly savedConnectionId?: string
	readonly fingerprint?: string
	readonly driverExecutable: string
	readonly driverVersion: string
	// Whether one of its interfaces is connected to its hardware.
	connected: boolean
	// Type of each of its interfaces on the connection, by device id.
	readonly deviceIds: Map<string, ManagedDeviceType>
	status: DeviceResolutionStatus
	equipmentId?: string
	suggestion?: string
}

// Outcome of a change of the inventory.
export type EquipmentOutcome<T> = { readonly status: 'saved'; readonly value: T } | { readonly status: Exclude<EquipmentErrorCode, 'conflict' | 'inUse'> } | { readonly status: 'conflict'; readonly current: Equipment } | { readonly status: 'inUse'; readonly usage: EquipmentUsage }

// Collaborators of the registry.
export interface EquipmentRegistryOptions {
	// Device of an open connection, or undefined.
	readonly device: (device: OperationDevice) => Device | undefined
	// Backend and saved connection of an open connection, or undefined.
	readonly connection: (connectionId: string) => FingerprintConnection | undefined
	// Receives every committed change.
	readonly listener?: (event: EquipmentEvent) => void
	// Receives the profiles a deletion or a merge changed, so they are published again.
	readonly profilesChanged?: (ids: readonly string[]) => void
	// Current time, Unix milliseconds (UTC).
	readonly now?: () => number
}

// Inventory of the physical devices and the resolution of the devices of the open connections.
export class EquipmentRegistry implements EquipmentResolver, DeviceEquipment {
	// Records by id, read on first use, in list order.
	#records?: Map<string, EquipmentEntry>
	// Record of each bound fingerprint.
	readonly #fingerprints = new Map<string, string>()
	// Physical devices of the open connections, by connection and hardware id.
	readonly #present = new Map<string, PresentDevice>()
	// Physical device of each interface of the open connections, by connection and device id.
	readonly #interfaces = new Map<string, string>()
	// Profiles a deletion or a merge changed, published once it committed.
	#changedProfiles: readonly string[] = []

	// Creates the registry of database with its collaborators.
	constructor(
		readonly database: AppDatabase,
		readonly options: EquipmentRegistryOptions,
	) {}

	// Returns the records, reading them on first use.
	#load() {
		if (this.#records) return this.#records
		const { db } = this.database
		const records = new Map<string, EquipmentEntry>()

		for (const row of db.query<EquipmentRow, []>('SELECT equipment_id, kind, name, notes, sensor, archived, revision, created_at FROM equipment ORDER BY sort_order, created_at').all()) {
			records.set(row.equipment_id, {
				id: row.equipment_id,
				kind: row.kind,
				name: row.name,
				...(row.notes !== null && { notes: row.notes }),
				...(row.sensor !== null && { sensor: JSON.parse(row.sensor) as EquipmentSensor }),
				archived: row.archived === 1,
				revision: row.revision,
				createdAt: row.created_at,
				identities: new Map(),
			})
		}

		this.#fingerprints.clear()

		for (const row of db.query<IdentityRow, []>('SELECT * FROM equipment_identities ORDER BY last_seen_at DESC').all()) {
			records.get(row.equipment_id)?.identities.set(row.fingerprint, rowIdentity(row))
			this.#fingerprints.set(row.fingerprint, row.equipment_id)
		}

		return (this.#records = records)
	}

	#now() {
		return this.options.now?.() ?? Date.now()
	}

	// Returns a record as published.
	#published(entry: EquipmentEntry): Equipment {
		const { identities, ...fields } = entry
		return { ...structuredClone(fields), identities: [...identities.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt) }
	}

	// Returns every record and the resolution of every present device.
	snapshot(): EquipmentSnapshot {
		return { equipment: Array.from(this.#load().values(), (entry) => this.#published(entry)), devices: Array.from(this.#present.values(), (entry) => this.#resolution(entry)) }
	}

	// Returns a record, or undefined.
	equipment(id: string): Equipment | undefined {
		const entry = this.#load().get(id)
		return entry && this.#published(entry)
	}

	// Returns the name of a record, or undefined.
	equipmentName(id: string): string | undefined {
		return this.#load().get(id)?.name
	}

	// Returns the interface of a type of the present device that resolves to a record, or undefined (EquipmentResolver).
	presentInterface(id: string, type: ManagedDeviceType): OperationDevice | undefined {
		const holder = this.#holder(id)
		if (!holder) return undefined
		for (const [deviceId, interfaceType] of holder.deviceIds) if (interfaceType === type) return { connectionId: holder.connectionId, deviceId }
		return undefined
	}

	// Returns the record a device of an open connection resolves to, resolving its physical device on its first summary
	// (DeviceEquipment).
	equipmentOf(device: Device, connectionId: string): string | undefined {
		const entry = this.#presentOf(device, connectionId)
		return entry?.status === 'resolved' ? entry.equipmentId : undefined
	}

	// Returns the record a device resolves to, or undefined (EquipmentResolver).
	resolvedEquipment(device: OperationDevice): string | undefined {
		const entry = this.#lookup(device)
		return entry?.status === 'resolved' ? entry.equipmentId : undefined
	}

	// Returns the record a device resolves to, creating one from it when it resolves to none yet (EquipmentResolver).
	ensureEquipment(device: OperationDevice): string | undefined {
		const outcome = this.ensure(device)
		return outcome.status === 'saved' ? outcome.value : undefined
	}

	// Returns the record a device resolves to, creating one from it when it resolves to none yet. notFound for a device
	// not on an open connection, unidentified for one without a fingerprint or in conflict.
	ensure(device: OperationDevice): EquipmentOutcome<string> {
		const entry = this.#lookup(device)
		if (!entry) return { status: 'notFound' }
		if (entry.status === 'unresolved') this.#create(entry)
		return entry.status === 'resolved' && entry.equipmentId !== undefined ? { status: 'saved', value: entry.equipmentId } : { status: 'unidentified' }
	}

	// Follows the devices of the open connections: a device connecting creates the record of an unresolved device that
	// suggests none, and a physical device whose last interface leaves is released, which may resolve a device in conflict
	// and change the suggestions of the others.
	deviceChanged(event: ConnectionRegistryEvent) {
		if (event.type === 'device:updated') {
			const key = this.#interfaces.get(interfaceKey(event.connectionId, event.id))
			const entry = key && this.#present.get(key)
			if (!entry || entry.connected === event.connected) return
			entry.connected = event.connected
			if (entry.connected && entry.status === 'unresolved' && entry.suggestion === undefined) this.#create(entry)
		} else if (event.type === 'device:removed') {
			const iface = interfaceKey(event.connectionId, event.id)
			const key = this.#interfaces.get(iface)
			this.#interfaces.delete(iface)
			const entry = key && this.#present.get(key)
			if (!entry) return
			entry.deviceIds.delete(event.id)
			if (entry.deviceIds.size > 0) return
			this.#present.delete(key)
			this.options.listener?.({ type: 'equipment:released', connectionId: entry.connectionId, hardwareId: entry.hardwareId })
			this.#reresolve()
		}
	}

	// Binds the fingerprint of a present device to a record ("this device is that record"), moving it from the record it
	// was bound to, which keeps what was recorded against it. Refused for an unknown record or device, a device without a
	// fingerprint or in conflict, and a record another present device holds.
	bind(id: string, device: OperationDevice): EquipmentOutcome<DeviceResolution> {
		const records = this.#load()
		const entry = this.#lookup(device)
		const record = records.get(id)
		if (!entry || !record) return { status: 'notFound' }
		if (entry.fingerprint === undefined || entry.status === 'conflict') return { status: 'unidentified' }
		const holder = this.#holder(id)
		if (holder && holder !== entry) return { status: 'present' }
		if (entry.status !== 'resolved' || entry.equipmentId !== id) this.#bindFingerprint(entry, record)
		return { status: 'saved', value: this.#resolution(entry) }
	}

	// Gives a present device a record of its own from now on: a new record takes its fingerprint, and what was recorded
	// against the record it resolved to stays there. Returns the new record.
	split(device: OperationDevice): EquipmentOutcome<Equipment> {
		const entry = this.#lookup(device)
		if (!entry) return { status: 'notFound' }
		if (entry.fingerprint === undefined || entry.status === 'conflict') return { status: 'unidentified' }
		const record = this.#insert(entry)
		this.#bindFingerprint(entry, record)
		return { status: 'saved', value: this.#published(record) }
	}

	// Edits the name, notes, declared sensor, and archive flag of a record from revision. nameTaken when another record
	// has the name without regard to case.
	save(id: string, { name, notes, sensor, archived, revision }: EquipmentSaveRequest, now: number = this.#now()): EquipmentOutcome<Equipment> {
		const records = this.#load()
		const entry = records.get(id)
		if (!entry) return { status: 'notFound' }
		if (entry.revision !== revision) return { status: 'conflict', current: this.#published(entry) }
		const trimmed = name.trim()
		if (records.values().some((other) => other.id !== id && other.name.toLowerCase() === trimmed.toLowerCase())) return { status: 'nameTaken' }

		this.database.write(() => {
			this.database.db.query('UPDATE equipment SET name = ?, notes = ?, sensor = ?, archived = ?, revision = ?, updated_at = ? WHERE equipment_id = ?').run(trimmed, notes || null, sensor === undefined || entry.kind !== 'camera' ? null : JSON.stringify(sensor), archived ? 1 : 0, revision + 1, now, id)
		})

		entry.name = trimmed
		if (notes) entry.notes = notes
		else delete entry.notes
		if (sensor && entry.kind === 'camera') entry.sensor = structuredClone(sensor)
		else delete entry.sensor
		entry.archived = archived
		entry.revision = revision + 1
		const value = this.#published(entry)
		this.options.listener?.({ type: 'equipment:updated', equipment: value })
		return { status: 'saved', value }
	}

	// Deletes a record with its identities and everything kept only for it (assignments, forms, settings, learned
	// values); frames and stacks keep their rows without it. Refused while calibration frames or masters are recorded
	// against it. A present device that resolved to it resolves to none.
	remove(id: string): EquipmentOutcome<undefined> {
		const records = this.#load()
		if (!records.has(id)) return { status: 'notFound' }

		const outcome = this.database.write((): EquipmentOutcome<undefined> => {
			const usage = equipmentUsage(this.database, id)
			if (usage.frames > 0 || usage.masters > 0) return { status: 'inUse', usage }
			const profiles = this.#profilesOf(id)
			this.database.db.query('DELETE FROM equipment WHERE equipment_id = ?').run(id)
			this.#changedProfiles = profiles
			return { status: 'saved', value: undefined }
		})

		if (outcome.status !== 'saved') return outcome
		this.#forget()
		this.options.listener?.({ type: 'equipment:removed', id })
		this.#reresolve()
		this.#publishProfiles()
		return outcome
	}

	// Merges two records of one physical device: the identities of the record of id and what was recorded against it move
	// to the record of into, where the stores allow it (a setting both records hold keeps the one of into), and the record
	// of id is deleted. Refused for an unknown record, and while both records are held by present devices.
	merge(id: string, into: string): EquipmentOutcome<Equipment> {
		const records = this.#load()
		if (id === into || !records.has(id) || !records.has(into)) return { status: 'notFound' }
		if (this.#holder(id) && this.#holder(into)) return { status: 'present' }

		this.database.write(() => {
			const { db } = this.database
			const profiles = this.#profilesOf(id)
			db.query('UPDATE equipment_identities SET equipment_id = ? WHERE equipment_id = ?').run(into, id)
			for (const table of ['focuser_backlash', 'profile_camera_settings', 'profile_mount_bindings']) db.query(`UPDATE OR IGNORE ${table} SET equipment_id = ? WHERE equipment_id = ?`).run(into, id)
			db.query('UPDATE profile_equipment SET equipment_id = ? WHERE equipment_id = ?').run(into, id)
			for (const table of ['capture_frames', 'live_stack_products', 'calibration_sources', 'calibration_masters', 'stack_sources', 'stack_cohorts']) db.query(`UPDATE ${table} SET camera_id = ? WHERE camera_id = ?`).run(into, id)
			db.query('UPDATE guiding_calibrations SET equipment_key = replace(equipment_key, ?, ?) WHERE instr(equipment_key, ?) > 0').run(id, into, id)
			db.query('UPDATE operation_runs SET devices = replace(devices, ?, ?) WHERE instr(devices, ?) > 0').run(id, into, id)
			db.query('UPDATE OR IGNORE rotator_senses SET equipment_key = replace(equipment_key, ?, ?) WHERE instr(equipment_key, ?) > 0').run(id, into, id)
			// A sense both records learned keeps the one of into; the other one names a record that no longer exists.
			db.query('DELETE FROM rotator_senses WHERE instr(equipment_key, ?) > 0').run(id)
			db.query("UPDATE pointing_models SET mount = json_set(mount, '$.equipmentId', ?) WHERE json_extract(mount, '$.equipmentId') = ?").run(into, id)

			for (const table of ['profile_preferences', 'profile_camera_settings']) {
				for (const row of db.query<{ rowid: number; value: string }, [string]>(`SELECT rowid, value FROM ${table} WHERE instr(value, ?) > 0`).all(id)) {
					db.query(`UPDATE ${table} SET value = ? WHERE rowid = ?`).run(JSON.stringify(renameEquipmentReferences(JSON.parse(row.value), id, into)), row.rowid)
				}
			}

			db.query('DELETE FROM equipment WHERE equipment_id = ?').run(id)
			this.#changedProfiles = profiles
		})

		this.#forget()
		this.options.listener?.({ type: 'equipment:removed', id, mergedInto: into })
		const kept = this.#published(this.#load().get(into)!)
		this.options.listener?.({ type: 'equipment:updated', equipment: kept })
		this.#reresolve()
		this.#publishProfiles()
		return { status: 'saved', value: kept }
	}

	// Returns the profiles that keep something for a record.
	#profilesOf(id: string) {
		return this.database.db
			.query<{ id: string }, [string, string, string, string]>(
				'SELECT profile_id AS id FROM profile_equipment WHERE equipment_id = ? UNION SELECT profile_id FROM profile_camera_settings WHERE equipment_id = ? UNION SELECT profile_id FROM profile_mount_bindings WHERE equipment_id = ? UNION SELECT profile_id FROM profile_preferences WHERE instr(value, ?) > 0',
			)
			.all(id, id, id, id)
			.map((row) => row.id)
	}

	// Publishes the profiles the latest deletion or merge changed.
	#publishProfiles() {
		const profiles = this.#changedProfiles
		this.#changedProfiles = []
		if (profiles.length > 0) this.options.profilesChanged?.(profiles)
	}

	// Drops the records read, so the next use reads them again after a deletion or a merge.
	#forget() {
		this.#records = undefined
		this.#load()
	}

	// Returns the present physical device of an interface of an open connection, resolving it on its first use; undefined
	// when the device is not on an open connection.
	#lookup({ connectionId, deviceId }: OperationDevice): PresentDevice | undefined {
		const key = this.#interfaces.get(interfaceKey(connectionId, deviceId))
		const known = key && this.#present.get(key)
		if (known) return known
		const device = this.options.device({ connectionId, deviceId })
		return device && this.#presentOf(device, connectionId)
	}

	// Returns the present physical device of a device of an open connection, registering and resolving it the first time
	// one of its interfaces is seen; undefined when the connection is unknown.
	#presentOf(device: Device, connectionId: string): PresentDevice | undefined {
		const key = hardwareKey(connectionId, device.hardwareId)
		const iface = interfaceKey(connectionId, device.id)
		const known = this.#present.get(key)

		if (known) {
			if (!known.deviceIds.has(device.id)) {
				known.deviceIds.set(device.id, device.type as ManagedDeviceType)
				this.#interfaces.set(iface, key)

				if (device.connected && !known.connected) {
					known.connected = true
					if (known.status === 'unresolved' && known.suggestion === undefined) this.#create(known)
				}
			}

			return known
		}

		const connection = this.options.connection(connectionId)
		if (!connection) return undefined
		const physical = physicalDevice(device)
		const fingerprint = deviceFingerprint(device, connection)

		const entry: PresentDevice = {
			connectionId,
			hardwareId: device.hardwareId,
			deviceName: physical.name,
			kind: physical.type as EquipmentKind,
			protocol: connection.type,
			...(connection.type === 'INDI' && connection.savedConnectionId !== undefined && { savedConnectionId: connection.savedConnectionId }),
			...(fingerprint !== undefined && { fingerprint }),
			driverExecutable: physical.driver.executable,
			driverVersion: physical.driver.version,
			connected: device.connected,
			deviceIds: new Map([[device.id, device.type as ManagedDeviceType]]),
			status: 'unidentified',
		}

		this.#present.set(key, entry)
		this.#interfaces.set(iface, key)
		this.#resolve(entry)
		if (entry.connected && entry.status === 'unresolved' && entry.suggestion === undefined) this.#create(entry)
		return entry
	}

	// Returns the present device that holds a record, or undefined.
	#holder(id: string) {
		for (const entry of this.#present.values()) if (entry.status === 'resolved' && entry.equipmentId === id) return entry
		return undefined
	}

	// Resolves a present device from the bound fingerprints and the other present devices, publishing its resolution
	// when it changed. A device that resolves is recorded as seen.
	#resolve(entry: PresentDevice) {
		const before = JSON.stringify(this.#resolution(entry))
		const records = this.#load()
		delete entry.suggestion

		if (entry.fingerprint === undefined) {
			entry.status = 'unidentified'
			delete entry.equipmentId
		} else {
			const bound = this.#fingerprints.get(entry.fingerprint)

			if (bound !== undefined && records.has(bound)) {
				const holder = this.#holder(bound)
				entry.equipmentId = bound

				if (holder && holder !== entry) {
					entry.status = 'conflict'
				} else {
					const seen = entry.status !== 'resolved'
					entry.status = 'resolved'
					if (seen) this.#seen(entry, records.get(bound)!)
				}
			} else {
				entry.status = 'unresolved'
				delete entry.equipmentId
				const suggestion = this.#suggest(entry)
				if (suggestion !== undefined) entry.suggestion = suggestion
			}
		}

		const resolution = this.#resolution(entry)
		if (JSON.stringify(resolution) !== before) this.options.listener?.({ type: 'equipment:resolved', resolution })
	}

	// Resolves every present device again, after a change of the bound fingerprints or of the present devices.
	#reresolve() {
		for (const entry of this.#present.values()) if (entry.status !== 'resolved' || !this.#load().has(entry.equipmentId!)) this.#resolve(entry)
	}

	// Returns the one absent, unarchived record of the kind of a device that was seen under its name, the driver
	// executable deciding between several; undefined when there is none or the evidence cannot decide.
	#suggest(entry: PresentDevice) {
		const candidates = [...this.#load().values()].filter((record) => record.kind === entry.kind && !record.archived && !this.#holder(record.id) && record.identities.values().some((identity) => identity.deviceName === entry.deviceName))
		if (candidates.length === 1) return candidates[0].id
		const driven = candidates.filter((record) => entry.driverExecutable !== '' && record.identities.values().some((identity) => identity.deviceName === entry.deviceName && identity.driverExecutable === entry.driverExecutable))
		return driven.length === 1 ? driven[0].id : undefined
	}

	// Records that a resolved device was seen now, with the name and driver it reports.
	#seen(entry: PresentDevice, record: EquipmentEntry) {
		const now = this.#now()
		const identity = record.identities.get(entry.fingerprint!)
		if (!identity) return
		this.database.write(() => {
			this.database.db.query('UPDATE equipment_identities SET device_name = ?, driver_executable = ?, driver_version = ?, saved_connection_id = ?, last_seen_at = ? WHERE fingerprint = ?').run(entry.deviceName, entry.driverExecutable, entry.driverVersion, entry.savedConnectionId ?? null, now, entry.fingerprint!)
		})
		record.identities.set(entry.fingerprint!, { ...identity, deviceName: entry.deviceName, driverExecutable: entry.driverExecutable, driverVersion: entry.driverVersion, ...(entry.savedConnectionId !== undefined && { savedConnectionId: entry.savedConnectionId }), lastSeenAt: now })
	}

	// Creates a record for an unresolved device, named after it, and binds its fingerprint to it.
	#create(entry: PresentDevice) {
		if (entry.fingerprint === undefined || entry.status !== 'unresolved') return
		this.#bindFingerprint(entry, this.#insert(entry))
	}

	// Inserts a record named after a device, without identities, and returns it; published once bound.
	#insert(entry: PresentDevice): EquipmentEntry {
		const records = this.#load()
		const now = this.#now()
		const id = Bun.randomUUIDv7()
		const name = uniqueEquipmentName(
			entry.deviceName,
			Array.from(records.values(), (record) => record.name),
		)

		this.database.write(() => {
			const { next } = this.database.db.query<{ next: number }, []>('SELECT coalesce(max(sort_order) + 1, 0) AS next FROM equipment').get()!
			this.database.db.query('INSERT INTO equipment (equipment_id, kind, name, notes, sensor, archived, sort_order, revision, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, 0, ?, 1, ?, ?)').run(id, entry.kind, name, next, now, now)
		})

		const record: EquipmentEntry = { id, kind: entry.kind, name, archived: false, revision: 1, createdAt: now, identities: new Map() }
		records.set(id, record)
		return record
	}

	// Binds the fingerprint of a present device to a record, moving it from the record it was bound to, and publishes
	// both records and the resolutions that changed.
	#bindFingerprint(entry: PresentDevice, record: EquipmentEntry) {
		const fingerprint = entry.fingerprint!
		const now = this.#now()
		const previous = this.#fingerprints.get(fingerprint)
		const records = this.#load()
		const identity: EquipmentIdentity = {
			fingerprint,
			protocol: entry.protocol,
			...(entry.savedConnectionId !== undefined && { savedConnectionId: entry.savedConnectionId }),
			deviceName: entry.deviceName,
			driverExecutable: entry.driverExecutable,
			driverVersion: entry.driverVersion,
			firstSeenAt: (previous !== undefined && records.get(previous)?.identities.get(fingerprint)?.firstSeenAt) || now,
			lastSeenAt: now,
		}

		this.database.write(() => {
			this.database.db
				.query(
					'INSERT INTO equipment_identities (fingerprint, equipment_id, protocol, saved_connection_id, device_name, driver_executable, driver_version, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (fingerprint) DO UPDATE SET equipment_id = excluded.equipment_id, device_name = excluded.device_name, driver_executable = excluded.driver_executable, driver_version = excluded.driver_version, saved_connection_id = excluded.saved_connection_id, last_seen_at = excluded.last_seen_at',
				)
				.run(fingerprint, record.id, entry.protocol, entry.savedConnectionId ?? null, entry.deviceName, entry.driverExecutable, entry.driverVersion, identity.firstSeenAt, now)
		})

		const old = previous === undefined ? undefined : records.get(previous)
		old?.identities.delete(fingerprint)
		record.identities.set(fingerprint, identity)
		this.#fingerprints.set(fingerprint, record.id)
		entry.status = 'resolved'
		entry.equipmentId = record.id
		delete entry.suggestion

		if (old && old !== record) this.options.listener?.({ type: 'equipment:updated', equipment: this.#published(old) })
		this.options.listener?.({ type: 'equipment:updated', equipment: this.#published(record) })
		this.options.listener?.({ type: 'equipment:resolved', resolution: this.#resolution(entry) })
		this.#reresolve()
	}

	// Returns the resolution of a present device as published.
	#resolution({ connectionId, hardwareId, deviceName, kind, status, equipmentId, suggestion }: PresentDevice): DeviceResolution {
		return { connectionId, hardwareId, deviceName, kind, status, ...((status === 'resolved' || status === 'conflict') && equipmentId !== undefined && { equipmentId }), ...(suggestion !== undefined && { suggestion }) }
	}
}

// Key of a physical device among the present ones.
function hardwareKey(connectionId: string, hardwareId: string) {
	return `${connectionId}:${hardwareId}`
}

// Key of an interface among the present ones.
function interfaceKey(connectionId: string, deviceId: string) {
	return `${connectionId}:${deviceId}`
}

// Responds to a refused change of the inventory.
function refusedResponse(outcome: Exclude<EquipmentOutcome<unknown>, { readonly status: 'saved' }>): Response {
	switch (outcome.status) {
		case 'notFound':
			return errorResponse('Equipment or device not found', 404, 'notFound' satisfies EquipmentErrorCode)
		case 'conflict':
			return errorResponse('It was changed by another tab', 409, 'conflict' satisfies EquipmentErrorCode, { equipment: outcome.current })
		case 'nameTaken':
			return errorResponse('Another equipment has this name', 409, 'nameTaken' satisfies EquipmentErrorCode)
		case 'inUse':
			return errorResponse('Calibration frames or masters are recorded against this equipment; archive it instead', 409, 'inUse' satisfies EquipmentErrorCode, { usage: outcome.usage })
		case 'present':
			return errorResponse('Another device present now is this equipment', 409, 'present' satisfies EquipmentErrorCode)
		case 'unidentified':
			return errorResponse('The device cannot be identified', 409, 'unidentified' satisfies EquipmentErrorCode)
	}
}

// Responds with the value of a change of the inventory, or why it was refused.
function outcomeResponse<T>(outcome: EquipmentOutcome<T>, body: (value: T) => Response): Response {
	return outcome.status === 'saved' ? body(outcome.value) : refusedResponse(outcome)
}

// Creates the routes of the inventory under /api/equipment.
export function createEquipmentRoutes(registry: EquipmentRegistry) {
	return {
		'/api/equipment': {
			// Every record and the resolution of every present device (EquipmentSnapshot).
			GET: () => Response.json(registry.snapshot()),
		},
		'/api/equipment/ensure': {
			// Returns the record a device of an open connection (OperationDevice) resolves to, creating it from the device when
			// it resolves to none yet: { equipmentId }. 404 for a device not on an open connection, 409 unidentified for one
			// without a fingerprint or in conflict.
			POST: async (req) => outcomeResponse(registry.ensure((await req.json()) as OperationDevice), (equipmentId) => Response.json({ equipmentId })),
		},
		'/api/equipment/split': {
			// Gives a present device (OperationDevice) a new record of its own from now on; responds with it (Equipment).
			POST: async (req) => outcomeResponse(registry.split((await req.json()) as OperationDevice), (value) => Response.json(value)),
		},
		'/api/equipment/:id': {
			// Edits a record (EquipmentSaveRequest); 409 conflict with the current one, 409 nameTaken, 404.
			PUT: async (req) => outcomeResponse(registry.save(req.params.id, (await req.json()) as EquipmentSaveRequest), (value) => Response.json(value)),
			// Deletes a record; 409 inUse with what is recorded against it (usage), 204 otherwise, whether or not it existed.
			DELETE: (req) => {
				const outcome = registry.remove(req.params.id)
				return outcome.status === 'inUse' ? refusedResponse(outcome) : new Response(undefined, { status: 204 })
			},
		},
		'/api/equipment/:id/bind': {
			// Binds a present device (OperationDevice) to the record ("this device is it"); responds with its resolution
			// (DeviceResolution). 404, 409 present, 409 unidentified.
			POST: async (req) => outcomeResponse(registry.bind(req.params.id, (await req.json()) as OperationDevice), (value) => Response.json(value)),
		},
		'/api/equipment/:id/merge': {
			// Merges the record into another one (EquipmentMergeRequest); responds with the record kept (Equipment). 404, 409
			// present while both are held by present devices.
			POST: async (req) => outcomeResponse(registry.merge(req.params.id, ((await req.json()) as EquipmentMergeRequest).into), (value) => Response.json(value)),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
