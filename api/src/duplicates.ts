import type { ResourceArbiter } from 'nebulosa/src/devices/orchestration/resource'
import type { EquipmentEvent } from './equipment'

// Block of the devices in identity conflict: a physical device reached through a second open connection while the device of
// another one holds its equipment (EquipmentRegistry, status conflict). Its hardware id differs from the holder's, since a
// hardware id is per client, so the arbiter would see two resources; this follower marks every capability of the
// newcomer unavailable with the duplicate cause, so no operation, setting, or reservation reaches the hardware through it
// while the holder keeps working. The cause clears once the device resolves (the holder left) or leaves. Stops bypass the
// arbiter and stay allowed. A duplicate that identity cannot see, an unlinked device, is not blocked.

// Arbiter side the follower writes.
export type DuplicateArbiter = Pick<ResourceArbiter, 'markDeviceCause'>

// Follows the resolutions of the equipment and blocks the devices in conflict at the arbiter.
export class DuplicateDevices {
	// Equipment each blocked physical device claims, by connection and hardware id.
	readonly #blocked = new Map<string, string>()

	// Creates the follower over the arbiter it marks.
	constructor(readonly arbiter: DuplicateArbiter) {}

	// Observes an event of the equipment: a device that enters conflict is blocked, and one that leaves it, or leaves its
	// connection, is unblocked. Only the device marked is ever cleared, so a device of another connection keeps its causes.
	consume(event: EquipmentEvent) {
		if (event.type === 'equipment:resolved') {
			const { connectionId, hardwareId, status, equipmentId } = event.resolution
			const key = deviceKey(connectionId, hardwareId)

			if (status === 'conflict' && equipmentId !== undefined) {
				if (!this.#blocked.has(key)) this.arbiter.markDeviceCause(hardwareId, 'duplicate', true)
				this.#blocked.set(key, equipmentId)
			} else {
				this.#clear(connectionId, hardwareId)
			}
		} else if (event.type === 'equipment:released') {
			this.#clear(event.connectionId, event.hardwareId)
		}
	}

	// Returns whether the physical device hardwareId of the open connection connectionId is blocked as a duplicate.
	blocked(connectionId: string, hardwareId: string): boolean {
		return this.#blocked.has(deviceKey(connectionId, hardwareId))
	}

	// Clears the cause of a physical device when it was marked.
	#clear(connectionId: string, hardwareId: string) {
		if (this.#blocked.delete(deviceKey(connectionId, hardwareId))) this.arbiter.markDeviceCause(hardwareId, 'duplicate', false)
	}
}

// Key of a physical device among the blocked ones.
function deviceKey(connectionId: string, hardwareId: string) {
	return `${connectionId}:${hardwareId}`
}
