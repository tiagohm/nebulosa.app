import type { ConnectionManager } from './connection'
import type { AppDatabase } from './database'
import { type EquipmentKind, EquipmentRegistry } from './equipment'

// Equipment for the tests that persist something against a physical device: records written directly, for the foreign
// keys of the calibration, stacking, capture, and profile tables when a test needs no open connection, and the
// inventory wired to the devices of a connection manager as the server composes it, every device linked.

// Inserts a record of the inventory with the id, kind, and name given (the id when no name is given), and returns
// its id. Throws when the id or the name, without regard to case, is already taken.
export function insertEquipment(database: AppDatabase, id: string, kind: EquipmentKind = 'camera', name: string = id) {
	const now = Date.now()
	const { next } = database.db.query<{ next: number }, []>('SELECT coalesce(max(sort_order) + 1, 0) AS next FROM equipment').get()!
	database.db.query('INSERT INTO equipment (equipment_id, kind, name, notes, sensor, archived, sort_order, revision, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, 0, ?, 1, ?, ?)').run(id, kind, name, next, now, now)
	return id
}

// Returns the inventory of database resolving the devices of the connections of manager, which summarizes them with
// their equipment and reports their changes to it, as the server composes them, and links every device to a new
// equipment once it connects, as an operator who linked all of them in the Equipment Setup.
export function managedEquipment(manager: ConnectionManager, database: AppDatabase) {
	const registry = new EquipmentRegistry(database, { device: ({ connectionId, deviceId }) => manager.devices.get(manager.client(connectionId), deviceId), connection: (id) => manager.status(id) })
	manager.devices.identify(registry)

	manager.listen((event) => {
		registry.deviceChanged(event)
		if (event.type === 'device:updated' && event.connected) registry.create({ connectionId: event.connectionId, deviceId: event.id })
	})

	return registry
}
