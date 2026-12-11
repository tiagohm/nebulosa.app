import type { AppDatabase } from './database'
import type { SafetyPolicy, SafetySourceType } from './safety'

// Store of the armed observatories (safety_arms), so Safety restores them when the server starts again. An arm is kept by
// the equipment of its devices, never by their runtime ids, since connections and device ids may change across a
// restart; it is written when armed, when its policy changes, and deleted when it is disarmed, on request or by the close
// of a connection on request. The server stopping keeps every row.

// Guarded devices and sources of an arm, by equipment.
export interface StoredSafetyDevices {
	// Equipment of the mount, which parks.
	readonly mount?: string
	// Equipment of the dome or roll-off roof, which closes.
	readonly dome?: string
	// Equipment of the dust cover, which closes.
	readonly cover?: string
	// Equipment of the cameras, whose work is ended and which warm when the policy warms.
	readonly cameras: readonly string[]
	// Sources the observatory watches, by equipment and the managed type each is read as.
	readonly sources: readonly { readonly equipmentId: string; readonly type: SafetySourceType }[]
}

// An armed observatory as kept.
export interface StoredSafetyArm {
	// Id of the arming.
	readonly armId: string
	// Equipment of the anchor: the guarded mount, or the dome when no mount is guarded.
	readonly anchorEquipmentId: string
	// Managed type of the anchor.
	readonly anchorType: 'mount' | 'dome'
	// Guarded devices and sources.
	readonly devices: StoredSafetyDevices
	// What a shutdown does.
	readonly policy: SafetyPolicy
	// Revision of the policy, from 1.
	readonly policyRevision: number
	// When it was armed, Unix milliseconds (UTC).
	readonly armedAt: number
}

// What Safety writes through and reads at startup.
export interface SafetyArmStore {
	// Keeps a new arm. Throws when an equipment does not exist; nothing is kept then.
	readonly insert: (arm: StoredSafetyArm) => void
	// Replaces the policy of an arm.
	readonly updatePolicy: (armId: string, policy: SafetyPolicy, policyRevision: number) => void
	// Forgets an arm.
	readonly remove: (armId: string) => void
	// Returns every kept arm, oldest first.
	readonly list: () => StoredSafetyArm[]
}

// Row of safety_arms.
interface SafetyArmRow {
	readonly arm_id: string
	readonly anchor_equipment_id: string
	readonly anchor_type: 'mount' | 'dome'
	readonly devices: string
	readonly policy: string
	readonly policy_revision: number
	readonly armed_at: number
}

// Armed observatories kept in the operational database.
export class SqliteSafetyArmStore implements SafetyArmStore {
	// Creates the store over database.
	constructor(readonly database: AppDatabase) {}

	insert(arm: StoredSafetyArm) {
		this.database.write(() =>
			this.database.db
				.query('INSERT INTO safety_arms (arm_id, anchor_equipment_id, anchor_type, devices, policy, policy_revision, armed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
				.run(arm.armId, arm.anchorEquipmentId, arm.anchorType, JSON.stringify(arm.devices), JSON.stringify(arm.policy), arm.policyRevision, arm.armedAt),
		)
	}

	updatePolicy(armId: string, policy: SafetyPolicy, policyRevision: number) {
		this.database.write(() => this.database.db.query('UPDATE safety_arms SET policy = ?, policy_revision = ? WHERE arm_id = ?').run(JSON.stringify(policy), policyRevision, armId))
	}

	remove(armId: string) {
		this.database.write(() => this.database.db.query('DELETE FROM safety_arms WHERE arm_id = ?').run(armId))
	}

	list(): StoredSafetyArm[] {
		return this.database.db
			.query<SafetyArmRow, []>('SELECT arm_id, anchor_equipment_id, anchor_type, devices, policy, policy_revision, armed_at FROM safety_arms ORDER BY armed_at')
			.all()
			.map((row) => ({ armId: row.arm_id, anchorEquipmentId: row.anchor_equipment_id, anchorType: row.anchor_type, devices: JSON.parse(row.devices) as StoredSafetyDevices, policy: JSON.parse(row.policy) as SafetyPolicy, policyRevision: row.policy_revision, armedAt: row.armed_at }))
	}
}

// Returns how many kept arms guard or read an equipment, which keeps it from being deleted.
export function armsUsingEquipment(database: AppDatabase, equipmentId: string): number {
	return new SqliteSafetyArmStore(database).list().filter((arm) => armEquipment(arm).includes(equipmentId)).length
}

// Makes every kept arm that guards or reads the equipment from guard or read the equipment into instead, as a merge of the
// two records does. Runs inside the caller's transaction.
export function renameArmedEquipment(database: AppDatabase, from: string, into: string) {
	const rename = (id: string) => (id === from ? into : id)
	const renameOptional = (id: string | undefined) => (id === undefined ? undefined : rename(id))

	for (const arm of new SqliteSafetyArmStore(database).list()) {
		if (!armEquipment(arm).includes(from)) continue
		const { mount, dome, cover, cameras, sources } = arm.devices
		const devices: StoredSafetyDevices = { mount: renameOptional(mount), dome: renameOptional(dome), cover: renameOptional(cover), cameras: cameras.map(rename), sources: sources.map(({ equipmentId, type }) => ({ equipmentId: rename(equipmentId), type })) }
		database.db.query('UPDATE safety_arms SET anchor_equipment_id = ?, devices = ? WHERE arm_id = ?').run(rename(arm.anchorEquipmentId), JSON.stringify(devices), arm.armId)
	}
}

// Returns every equipment a kept arm guards or reads, its anchor included.
function armEquipment({ anchorEquipmentId, devices }: StoredSafetyArm): string[] {
	return [anchorEquipmentId, devices.mount, devices.dome, devices.cover, ...devices.cameras, ...devices.sources.map((source) => source.equipmentId)].filter((id) => id !== undefined)
}
