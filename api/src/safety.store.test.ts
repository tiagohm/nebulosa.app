import { expect, test } from 'bun:test'
import { SqliteOpenConnectionStore } from './connection.store'
import { AppDatabase } from './database'
import { EquipmentRegistry } from './equipment'
import { insertEquipment } from './equipment.fixture'
import type { SafetyPolicy } from './safety'
import { SqliteSafetyArmStore, type StoredSafetyArm } from './safety.store'

const POLICY: SafetyPolicy = { unsafeDelay: 60, safeDelay: 600, parkMount: true, closeCover: true, closeEnclosure: true, parkDome: true }

function arm(armId: string, mount: string, monitor: string): StoredSafetyArm {
	return { armId, anchorEquipmentId: mount, anchorType: 'mount', devices: { mount, cameras: [], sources: [{ equipmentId: monitor, type: 'safetyMonitor' }] }, policy: POLICY, policyRevision: 1, armedAt: 1 }
}

test('an arm is kept with its policy until it is removed', () => {
	const database = AppDatabase.memory()
	insertEquipment(database, 'mount', 'mount')
	insertEquipment(database, 'monitor', 'safetyMonitor')
	const store = new SqliteSafetyArmStore(database)

	store.insert(arm('a', 'mount', 'monitor'))
	store.updatePolicy('a', { ...POLICY, unsafeDelay: 5 }, 2)
	expect(store.list()).toEqual([{ ...arm('a', 'mount', 'monitor'), policy: { ...POLICY, unsafeDelay: 5 }, policyRevision: 2 }])

	store.remove('a')
	expect(store.list()).toEqual([])
})

test('equipment an arm guards or reads is not deleted, and a merge moves the arm to the record kept', () => {
	const database = AppDatabase.memory()
	insertEquipment(database, 'mount', 'mount')
	insertEquipment(database, 'other-mount', 'mount')
	insertEquipment(database, 'monitor', 'safetyMonitor')
	const store = new SqliteSafetyArmStore(database)
	store.insert(arm('a', 'mount', 'monitor'))
	const registry = new EquipmentRegistry(database, { device: () => undefined, connection: () => undefined })

	expect(registry.remove('monitor')).toEqual({ status: 'armed' })
	expect(registry.remove('mount')).toEqual({ status: 'armed' })

	expect(registry.merge('mount', 'other-mount').status).toBe('saved')
	expect(store.list()[0]).toMatchObject({ anchorEquipmentId: 'other-mount', devices: { mount: 'other-mount' } })
})

test('a saved connection open now is kept until it is closed on request, or its saved connection deleted', () => {
	const database = AppDatabase.memory()
	const insert = (id: string) => database.db.query("INSERT INTO saved_connections (id, name, type, host, port, sort_order, revision, created_at, updated_at) VALUES (?, ?, 'SIMULATOR', '', 0, 0, 1, 0, 0)").run(id, id)
	insert('sim')
	insert('pi')
	const store = new SqliteOpenConnectionStore(database)

	store.opened('sim')
	store.opened('pi')
	store.opened('sim')
	store.opened('unknown')
	expect(store.list().toSorted()).toEqual(['pi', 'sim'])

	store.closed('sim')
	database.db.query('DELETE FROM saved_connections WHERE id = ?').run('pi')
	expect(store.list()).toEqual([])
})
