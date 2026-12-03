import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import type { ManagedDeviceType } from './devices'
import { createEquipmentRoutes, deviceFingerprint, type Equipment, type EquipmentEvent, EquipmentRegistry, type FingerprintConnection, renameEquipmentReferences, uniqueEquipmentName } from './equipment'
import { insertEquipment } from './equipment.fixture'
import type { OperationDevice } from './operations'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-equipment-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

interface FakeDeviceOptions {
	readonly id: string
	readonly name: string
	readonly type?: ManagedDeviceType
	readonly hardwareId?: string
	readonly connected?: boolean
	readonly uniqueId?: string
	readonly executable?: string
	readonly parent?: Device
}

function fakeDevice({ id, name, type = 'camera', hardwareId = `hw-${id}`, connected = false, uniqueId, executable = 'indi_asi_ccd', parent }: FakeDeviceOptions): Device {
	return { id, name, type, hardwareId, connected, ...(uniqueId !== undefined && { uniqueId }), driver: { executable, version: '1.0' }, ...(parent && { parent }) } as unknown as Device
}

// A registry over fake connections, whose devices appear when looked up, as the summaries of the device registry do.
function harness(database = AppDatabase.memory()) {
	const connections = new Map<string, { readonly connection: FingerprintConnection; readonly devices: Map<string, Device> }>()
	const events: EquipmentEvent[] = []
	const changedProfiles: string[][] = []
	let time = 1000

	const registry = new EquipmentRegistry(database, {
		device: ({ connectionId, deviceId }) => connections.get(connectionId)?.devices.get(deviceId),
		connection: (connectionId) => connections.get(connectionId)?.connection,
		listener: (event) => events.push(event),
		profilesChanged: (ids) => changedProfiles.push([...ids]),
		now: () => time++,
	})

	function open(connectionId: string, connection: FingerprintConnection, ...devices: readonly Device[]): OperationDevice[] {
		connections.set(connectionId, { connection, devices: new Map(devices.map((device) => [device.id, device])) })
		return devices.map((device) => ({ connectionId, deviceId: device.id }))
	}

	// Makes a device of an open connection appear to the registry, as its first summary does.
	function appear(device: OperationDevice) {
		return registry.resolvedEquipment(device)
	}

	function connect(device: OperationDevice, connected = true) {
		const found = connections.get(device.connectionId)!.devices.get(device.deviceId)! as { connected: boolean }
		found.connected = connected
		registry.deviceChanged({ type: 'device:updated', connectionId: device.connectionId, id: device.deviceId, connected })
	}

	function close(connectionId: string) {
		const entry = connections.get(connectionId)!
		connections.delete(connectionId)
		for (const id of entry.devices.keys()) registry.deviceChanged({ type: 'device:removed', connectionId, id })
	}

	function resolution(device: OperationDevice) {
		const hardwareId = connections.get(device.connectionId)!.devices.get(device.deviceId)!.hardwareId
		return registry.snapshot().devices.find((entry) => entry.connectionId === device.connectionId && entry.hardwareId === hardwareId)
	}

	function count() {
		return database.db.query<{ count: number }, []>('SELECT count(*) AS count FROM equipment').get()!.count
	}

	return { database, registry, events, changedProfiles, open, appear, connect, close, resolution, count }
}

function insertCalibrationSource(database: AppDatabase, sourceId: string, cameraId: string) {
	database.db
		.query("INSERT INTO calibration_sources (source_id, group_id, key, kind, camera_id, status, name, origin, path, format, bytes, mtime_ms, excluded, supported, metadata, warnings) VALUES (?, 'g', 'k', 'bias', ?, 'available', 'a.fit', 'import', ?, 'fits', 1, 1, 0, 1, '{}', '[]')")
		.run(sourceId, cameraId, `/${sourceId}.fit`)
}

function insertCalibrationMaster(database: AppDatabase, cameraId: string) {
	database.db.query("INSERT INTO calibration_masters (publication, status, published_status, kind, camera_id, filter, group_id, key, created_at, content_digest, bytes, mtime_ms, master) VALUES ('published', 'ready', 'ready', 'bias', ?, '', 'g', 'k', 1, 'd', 1, 1, '{}')").run(cameraId)
}

function insertCaptureFrame(database: AppDatabase, frameId: string, sequence: number, cameraId: string) {
	database.db.query("INSERT INTO capture_frames (frame_id, sequence, connection_id, device_id, camera_name, camera_id, origin, session_id, generation, time, frame_type, path) VALUES (?, ?, 'c', 'd', 'Camera', ?, 'capture', 's', ?, 1, 'LIGHT', ?)").run(frameId, sequence, cameraId, sequence, `/${frameId}.fit`)
}

function insertProfile(database: AppDatabase, id: string) {
	database.db.query('INSERT INTO profiles (id, name, connection_id, active_site_id, sort_order, revision, created_at, updated_at) VALUES (?, ?, NULL, NULL, 0, 1, 1, 1)').run(id, id)
}

const INDI_A: FingerprintConnection = { type: 'INDI', savedConnectionId: 'saved-a' }
const INDI_B: FingerprintConnection = { type: 'INDI', savedConnectionId: 'saved-b' }

describe('fingerprints', () => {
	test('a fingerprint names what the protocol keeps stable, and nothing when it keeps nothing', () => {
		const camera = fakeDevice({ id: 'camera', name: 'ZWO ASI2600MM', uniqueId: 'U-1' })
		expect(deviceFingerprint(camera, { type: 'ALPACA', savedConnectionId: 'saved' })).toBe('ALPACA:camera:U-1')
		expect(deviceFingerprint(fakeDevice({ id: 'camera', name: 'ZWO ASI2600MM' }), { type: 'ALPACA' })).toBeUndefined()
		expect(deviceFingerprint(camera, INDI_A)).toBe('INDI:saved-a:ZWO ASI2600MM')
		expect(deviceFingerprint(camera, { type: 'INDI' })).toBeUndefined()
		expect(deviceFingerprint(camera, { type: 'SIMULATOR' })).toBe('SIMULATOR:ZWO ASI2600MM')
		expect(deviceFingerprint(camera, { type: 'SIMULATOR', savedConnectionId: 'saved' })).toBe('SIMULATOR:ZWO ASI2600MM')
	})

	test('a sub-interface proxy has the fingerprint of the device it belongs to', () => {
		const mount = fakeDevice({ id: 'mount', name: 'EQ6', type: 'mount', uniqueId: 'U-2' })
		const guideOutput = fakeDevice({ id: 'mount:guide', name: 'EQ6 guide', type: 'guideOutput', parent: mount })
		expect(deviceFingerprint(guideOutput, { type: 'ALPACA' })).toBe('ALPACA:mount:U-2')
		expect(deviceFingerprint(guideOutput, INDI_A)).toBe('INDI:saved-a:EQ6')
	})

	test('a new name is the device name, numbered when another record has it without regard to case', () => {
		expect(uniqueEquipmentName('ZWO', [])).toBe('ZWO')
		expect(uniqueEquipmentName('  ZWO  ', ['Other'])).toBe('ZWO')
		expect(uniqueEquipmentName('ZWO', ['zwo'])).toBe('ZWO #2')
		expect(uniqueEquipmentName('ZWO', ['ZWO', 'zwo #2', 'ZWO #4'])).toBe('ZWO #3')
		expect(uniqueEquipmentName('   ', [])).toBe('Device')
		expect(uniqueEquipmentName('', ['device'])).toBe('Device #2')
	})

	test('references are renamed in keys and values, anywhere in a value, and a key already under the new id keeps its value', () => {
		expect(renameEquipmentReferences('old', 'old', 'new')).toBe('new')
		expect(renameEquipmentReferences('older', 'old', 'new')).toBe('older')
		expect(renameEquipmentReferences(null, 'old', 'new')).toBeNull()
		expect(renameEquipmentReferences(42, 'old', 'new')).toBe(42)
		expect(renameEquipmentReferences({ old: { equipmentId: 'old', list: ['old', 'x'] }, other: 1 }, 'old', 'new')).toEqual({ new: { equipmentId: 'new', list: ['new', 'x'] }, other: 1 })
		expect(renameEquipmentReferences({ old: 1, new: 2 }, 'old', 'new')).toEqual({ new: 2 })
		expect(renameEquipmentReferences([{ old: 'old' }], 'old', 'new')).toEqual([{ new: 'new' }])
	})
})

describe('resolution', () => {
	test('a simulated device that merely appears creates nothing; connecting it or ensuring its equipment does', async () => {
		const database = AppDatabase.memory()
		const manager = new ConnectionManager(mkdtempSync(join(root, 'simulators-')))
		disposables.push(manager)
		const events: EquipmentEvent[] = []
		const registry = new EquipmentRegistry(database, { device: ({ connectionId, deviceId }) => manager.devices.get(manager.client(connectionId), deviceId), connection: (id) => manager.status(id), listener: (event) => events.push(event) })
		manager.devices.identify(registry)
		manager.listen((event) => registry.deviceChanged(event))

		const { id } = await manager.connect({ type: 'SIMULATOR', savedConnectionId: 'simulator' })
		const client = manager.client(id)!
		const devices = manager.devices.list(client)
		const camera = devices.find((device) => device.type === 'camera')!
		const focuser = devices.find((device) => device.type === 'focuser')!
		const count = () => database.db.query<{ count: number }, []>('SELECT count(*) AS count FROM equipment').get()!.count

		expect(count()).toBe(0)
		expect(registry.snapshot().devices.find((entry) => entry.hardwareId === camera.hardwareId)).toMatchObject({ connectionId: id, deviceName: 'Camera Simulator', kind: 'camera', status: 'unresolved' })
		expect(camera.equipmentId).toBeUndefined()

		manager.devices.switch(client, camera.id, true)
		for (let i = 0; i < 100 && count() === 0; i++) await Bun.sleep(20)
		expect(count()).toBe(1)
		const cameraId = registry.resolvedEquipment({ connectionId: id, deviceId: camera.id })!
		expect(registry.equipment(cameraId)).toMatchObject({ kind: 'camera', name: 'Camera Simulator', archived: false, revision: 1, identities: [{ fingerprint: 'SIMULATOR:Camera Simulator', protocol: 'SIMULATOR', deviceName: 'Camera Simulator' }] })
		expect(manager.devices.list(client).find((device) => device.id === camera.id)!.equipmentId).toBe(cameraId)
		expect(events).toContainEqual({ type: 'equipment:resolved', resolution: expect.objectContaining({ connectionId: id, hardwareId: camera.hardwareId, status: 'resolved', equipmentId: cameraId }) })

		expect(registry.resolvedEquipment({ connectionId: id, deviceId: focuser.id })).toBeUndefined()
		const focuserId = registry.ensureEquipment({ connectionId: id, deviceId: focuser.id })!
		expect(registry.equipment(focuserId)).toMatchObject({ kind: 'focuser', name: 'Focuser Simulator' })
		expect(count()).toBe(2)
		expect(registry.ensureEquipment({ connectionId: id, deviceId: focuser.id })).toBe(focuserId)
		expect(registry.ensureEquipment({ connectionId: 'unknown', deviceId: focuser.id })).toBeUndefined()

		manager.disconnect(id)
		expect(events).toContainEqual({ type: 'equipment:released', connectionId: id, hardwareId: camera.hardwareId })
		expect(registry.snapshot().devices).toEqual([])
		expect(count()).toBe(2)
	})

	test('an INDI device keeps its equipment when its saved connection reaches it through another host', () => {
		const database = AppDatabase.memory()
		const first = harness(database)
		const [camera] = first.open('host-a', INDI_A, fakeDevice({ id: 'a-camera', name: 'ZWO', hardwareId: 'hw-a', connected: true }))
		const id = first.appear(camera)!
		expect(id).toBeString()
		first.close('host-a')

		const [moved] = first.open('host-b', INDI_A, fakeDevice({ id: 'b-camera', name: 'ZWO', hardwareId: 'hw-b' }))
		expect(first.appear(moved)).toBe(id)
		expect(first.registry.equipment(id)!.identities).toEqual([expect.objectContaining({ fingerprint: 'INDI:saved-a:ZWO', savedConnectionId: 'saved-a' })])
		expect(first.count()).toBe(1)

		const restarted = harness(database)
		const [again] = restarted.open('host-c', INDI_A, fakeDevice({ id: 'c-camera', name: 'ZWO', hardwareId: 'hw-c', connected: true }))
		expect(restarted.appear(again)).toBe(id)
		expect(restarted.count()).toBe(1)
	})

	test('an Alpaca device reached through another saved connection resolves by its UniqueID, whatever its name', () => {
		const { open, appear, close, count, registry, resolution } = harness()
		const [camera] = open('alpaca-a', { type: 'ALPACA', savedConnectionId: 'saved-a' }, fakeDevice({ id: 'a', name: 'Camera', uniqueId: 'U-1', connected: true }))
		const id = appear(camera)!
		close('alpaca-a')

		const [renamed] = open('alpaca-b', { type: 'ALPACA', savedConnectionId: 'saved-b' }, fakeDevice({ id: 'b', name: 'Renamed camera', uniqueId: 'U-1' }))
		expect(appear(renamed)).toBe(id)
		expect(registry.equipment(id)!.identities).toEqual([expect.objectContaining({ fingerprint: 'ALPACA:camera:U-1', deviceName: 'Renamed camera' })])
		expect(count()).toBe(1)

		const [anonymous] = open('alpaca-c', { type: 'ALPACA', savedConnectionId: 'saved-c' }, fakeDevice({ id: 'c', name: 'No id', connected: true }))
		expect(appear(anonymous)).toBeUndefined()
		expect(resolution(anonymous)).toMatchObject({ status: 'unidentified' })
		expect(registry.ensure(anonymous)).toEqual({ status: 'unidentified' })
		expect(count()).toBe(1)
	})

	test('a device seen under another saved connection is only suggested, never created when it connects, and bind makes it that equipment', () => {
		const { open, appear, close, connect, count, registry, resolution } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = appear(camera)!
		close('first')

		const [suggested] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		expect(appear(suggested)).toBeUndefined()
		expect(resolution(suggested)).toMatchObject({ status: 'unresolved', suggestion: id })
		connect(suggested)
		expect(resolution(suggested)).toMatchObject({ status: 'unresolved', suggestion: id })
		expect(count()).toBe(1)

		expect(registry.bind(id, suggested)).toEqual({ status: 'saved', value: expect.objectContaining({ status: 'resolved', equipmentId: id }) })
		expect(registry.resolvedEquipment(suggested)).toBe(id)
		expect(
			registry
				.equipment(id)!
				.identities.map((identity) => identity.fingerprint)
				.toSorted(),
		).toEqual(['INDI:saved-a:ZWO', 'INDI:saved-b:ZWO'])
		expect(count()).toBe(1)
	})

	test('a device is not suggested a record held by a present device, nor one of two seen under its name, and then connecting it creates one', () => {
		const { open, appear, close, connect, count, registry, resolution } = harness()
		const [held] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const heldId = appear(held)!
		const [other] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		appear(other)
		expect(resolution(other)).toEqual(expect.not.objectContaining({ suggestion: expect.anything() }))

		close('first')
		expect(resolution(other)).toMatchObject({ status: 'unresolved', suggestion: heldId })
		expect(registry.split(other)).toMatchObject({ status: 'saved', value: { name: 'ZWO #2' } })
		close('second')

		const [third] = open('third', { type: 'INDI', savedConnectionId: 'saved-c' }, fakeDevice({ id: 'camera', name: 'ZWO' }))
		appear(third)
		expect(resolution(third)).toEqual(expect.not.objectContaining({ suggestion: expect.anything() }))
		connect(third)
		expect(resolution(third)).toMatchObject({ status: 'resolved' })
		expect(registry.resolvedEquipment(third)).not.toBe(heldId)
		expect(count()).toBe(3)
	})

	test('a second present device with the fingerprint of another is in conflict until the first one leaves', () => {
		const { open, appear, close, count, registry, resolution, events } = harness()
		const [first] = open('first', { type: 'ALPACA', savedConnectionId: 'saved-a' }, fakeDevice({ id: 'a', name: 'Camera', uniqueId: 'U-1', connected: true }))
		const id = appear(first)!
		const [second] = open('second', { type: 'ALPACA', savedConnectionId: 'saved-b' }, fakeDevice({ id: 'b', name: 'Camera', uniqueId: 'U-1', connected: true }))

		expect(appear(second)).toBeUndefined()
		expect(resolution(second)).toMatchObject({ status: 'conflict', equipmentId: id })
		expect(registry.ensure(second)).toEqual({ status: 'unidentified' })
		expect(registry.bind(id, second)).toEqual({ status: 'unidentified' })
		expect(registry.split(second)).toEqual({ status: 'unidentified' })
		expect(registry.presentInterface(id, 'camera')).toEqual(first)
		expect(count()).toBe(1)

		events.length = 0
		close('first')
		expect(events).toContainEqual({ type: 'equipment:released', connectionId: 'first', hardwareId: 'hw-a' })
		expect(events).toContainEqual({ type: 'equipment:resolved', resolution: expect.objectContaining({ connectionId: 'second', status: 'resolved', equipmentId: id }) })
		expect(registry.resolvedEquipment(second)).toBe(id)
		expect(registry.presentInterface(id, 'camera')).toEqual(second)
		expect(registry.presentInterface(id, 'focuser')).toBeUndefined()
	})

	test('a binding moved to another record never rewrites what was recorded against the earlier one', () => {
		const { database, open, appear, registry } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const before = appear(camera)!
		insertCalibrationSource(database, 'before', before)

		const split = registry.split(camera)
		expect(split.status).toBe('saved')
		const after = (split as { readonly value: Equipment }).value.id
		expect(registry.resolvedEquipment(camera)).toBe(after)
		expect(registry.equipment(before)!.identities).toEqual([])
		insertCalibrationSource(database, 'after', after)

		expect(registry.bind(before, camera)).toMatchObject({ status: 'saved', value: { status: 'resolved', equipmentId: before } })
		expect(registry.equipment(after)!.identities).toEqual([])
		expect(database.db.query('SELECT source_id, camera_id FROM calibration_sources ORDER BY source_id').all()).toEqual([
			{ source_id: 'after', camera_id: after },
			{ source_id: 'before', camera_id: before },
		])
	})

	test('a record held by another present device cannot be bound, and an unknown one or device is not found', () => {
		const { open, appear, registry } = harness()
		const [first, second] = open('first', INDI_A, fakeDevice({ id: 'a', name: 'A', connected: true }), fakeDevice({ id: 'b', name: 'B', connected: true }))
		const id = appear(first)!
		appear(second)
		expect(registry.bind(id, second)).toEqual({ status: 'present' })
		expect(registry.bind('missing', second)).toEqual({ status: 'notFound' })
		expect(registry.bind(id, { connectionId: 'first', deviceId: 'missing' })).toEqual({ status: 'notFound' })
	})
})

describe('inventory', () => {
	test('a record calibration frames or masters are recorded against cannot be deleted', () => {
		const { database, open, appear, registry, resolution, events, count } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = appear(camera)!
		insertCalibrationSource(database, 'frame', id)
		insertCalibrationMaster(database, id)

		expect(registry.remove(id)).toEqual({ status: 'inUse', usage: { frames: 1, masters: 1 } })
		database.db.query('DELETE FROM calibration_sources').run()
		expect(registry.remove(id)).toEqual({ status: 'inUse', usage: { frames: 0, masters: 1 } })
		database.db.query('DELETE FROM calibration_masters').run()
		expect(count()).toBe(1)

		expect(registry.remove(id)).toEqual({ status: 'saved', value: undefined })
		expect(registry.remove(id)).toEqual({ status: 'notFound' })
		expect(events).toContainEqual({ type: 'equipment:removed', id })
		expect(count()).toBe(0)
		expect(registry.equipment(id)).toBeUndefined()
		expect(resolution(camera)).toMatchObject({ status: 'unresolved' })
		expect(registry.resolvedEquipment(camera)).toBeUndefined()
	})

	test('deleting a record clears what profiles kept for it and publishes those profiles', () => {
		const { database, registry, changedProfiles } = harness()
		insertEquipment(database, 'camera')
		insertEquipment(database, 'other')
		insertProfile(database, 'p1')
		insertProfile(database, 'p2')
		database.db.query("INSERT INTO profile_camera_settings (profile_id, equipment_id, form, version, value, revision, updated_at) VALUES ('p1', 'camera', 'exposure', 1, '{}', 1, 1)").run()
		database.db.query("INSERT INTO profile_camera_settings (profile_id, equipment_id, form, version, value, revision, updated_at) VALUES ('p2', 'other', 'exposure', 1, '{}', 1, 1)").run()

		expect(registry.remove('camera').status).toBe('saved')
		expect(changedProfiles).toEqual([['p1']])
		expect(database.db.query('SELECT profile_id FROM profile_camera_settings').all()).toEqual([{ profile_id: 'p2' }])
	})

	test('a merge moves the identities and what was recorded against a record into another, and deletes it', () => {
		const { database, open, appear, close, registry, events, changedProfiles, count } = harness()
		const [kept] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const into = appear(kept)!
		close('first')
		const [absorbed] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		const id = registry.split(absorbed).status === 'saved' ? registry.resolvedEquipment(absorbed)! : ''
		expect(id).not.toBe('')
		expect(count()).toBe(2)

		insertProfile(database, 'p1')
		database.db.query("INSERT INTO profile_camera_settings (profile_id, equipment_id, form, version, value, revision, updated_at) VALUES ('p1', ?, 'exposure', 1, '{\"kept\":true}', 1, 1)").run(into)
		database.db.query("INSERT INTO profile_camera_settings (profile_id, equipment_id, form, version, value, revision, updated_at) VALUES ('p1', ?, 'exposure', 1, '{\"kept\":false}', 1, 1)").run(id)
		database.db.query("INSERT INTO profile_camera_settings (profile_id, equipment_id, form, version, value, revision, updated_at) VALUES ('p1', ?, 'guiding', 1, ?, 1, 1)").run(id, JSON.stringify({ camera: id }))
		database.db.query("INSERT INTO profile_preferences (profile_id, key, version, value, revision, updated_at) VALUES ('p1', 'darkFilter', 1, ?, 1, 1)").run(JSON.stringify({ [id]: { filter: 'Dark', camera: id } }))
		insertCaptureFrame(database, 'frame', 1, id)
		insertCalibrationSource(database, 'source', id)

		events.length = 0
		const merged = registry.merge(id, into)
		expect(merged).toMatchObject({ status: 'saved', value: { id: into } })
		expect((merged as { readonly value: Equipment }).value.identities.map((identity) => identity.fingerprint).toSorted()).toEqual(['INDI:saved-a:ZWO', 'INDI:saved-b:ZWO'])
		expect(registry.equipment(id)).toBeUndefined()
		expect(registry.resolvedEquipment(absorbed)).toBe(into)
		expect(count()).toBe(1)
		expect(events).toContainEqual({ type: 'equipment:removed', id, mergedInto: into })
		expect(changedProfiles).toEqual([['p1']])

		expect(database.db.query('SELECT form, value FROM profile_camera_settings WHERE equipment_id = ? ORDER BY form').all(into)).toEqual([
			{ form: 'exposure', value: '{"kept":true}' },
			{ form: 'guiding', value: JSON.stringify({ camera: into }) },
		])
		expect(database.db.query('SELECT count(*) AS count FROM profile_camera_settings').get()).toEqual({ count: 2 })
		expect(JSON.parse(database.db.query<{ value: string }, []>("SELECT value FROM profile_preferences WHERE key = 'darkFilter'").get()!.value)).toEqual({ [into]: { filter: 'Dark', camera: into } })
		expect(database.db.query('SELECT camera_id FROM capture_frames').all()).toEqual([{ camera_id: into }])
		expect(database.db.query('SELECT camera_id FROM calibration_sources').all()).toEqual([{ camera_id: into }])
	})

	test('a merge moves the backlash of a focuser unless the record kept has its own', () => {
		const { database, registry } = harness()
		for (const id of ['a', 'b', 'c']) insertEquipment(database, id, 'focuser')
		const backlash = database.db.query("INSERT INTO focuser_backlash (equipment_id, enabled, mode, backlash_in, backlash_out, revision, updated_at) VALUES (?, 1, 'ABSOLUTE', ?, 0, 1, 1)")
		backlash.run('b', 20)
		backlash.run('c', 30)

		expect(registry.merge('b', 'a').status).toBe('saved')
		expect(database.db.query('SELECT equipment_id, backlash_in FROM focuser_backlash ORDER BY equipment_id').all()).toEqual([
			{ equipment_id: 'a', backlash_in: 20 },
			{ equipment_id: 'c', backlash_in: 30 },
		])

		expect(registry.merge('c', 'a').status).toBe('saved')
		expect(database.db.query('SELECT equipment_id, backlash_in FROM focuser_backlash').all()).toEqual([{ equipment_id: 'a', backlash_in: 20 }])
		expect(registry.snapshot().equipment.map((record) => record.id)).toEqual(['a'])
	})

	test('a merge of two records held by present devices, of a record into itself, or of an unknown one is refused', () => {
		const { open, appear, registry } = harness()
		const [first, second] = open('first', INDI_A, fakeDevice({ id: 'a', name: 'A', connected: true }), fakeDevice({ id: 'b', name: 'B', connected: true }))
		const a = appear(first)!
		const b = appear(second)!
		expect(registry.merge(a, b)).toEqual({ status: 'present' })
		expect(registry.merge(a, a)).toEqual({ status: 'notFound' })
		expect(registry.merge('missing', a)).toEqual({ status: 'notFound' })
	})

	test('a save edits the fields from the revision, keeps a sensor only for a camera, and refuses a taken name', () => {
		const { database, registry, events } = harness()
		insertEquipment(database, 'camera', 'camera', 'Main')
		insertEquipment(database, 'focuser', 'focuser', 'Focuser')
		const sensor = { width: 6248, height: 4176, pixelSize: 3.76, bits: 16 }

		const saved = registry.save('camera', { name: '  Imaging  ', notes: 'Cooled', sensor, archived: true, revision: 1 }, 5)
		expect(saved).toEqual({ status: 'saved', value: expect.objectContaining({ id: 'camera', kind: 'camera', name: 'Imaging', notes: 'Cooled', sensor, archived: true, revision: 2 }) })
		expect(events).toContainEqual({ type: 'equipment:updated', equipment: (saved as { readonly value: Equipment }).value })
		expect(registry.save('camera', { name: 'Other', archived: false, revision: 1 })).toEqual({ status: 'conflict', current: expect.objectContaining({ name: 'Imaging', revision: 2 }) })
		expect(registry.save('camera', { name: 'focuser', archived: false, revision: 2 })).toEqual({ status: 'nameTaken' })
		expect(registry.save('missing', { name: 'X', archived: false, revision: 1 })).toEqual({ status: 'notFound' })
		expect(registry.save('focuser', { name: 'Focuser', sensor, archived: false, revision: 1 })).toEqual({ status: 'saved', value: expect.not.objectContaining({ sensor: expect.anything() }) })

		const restarted = harness(database)
		expect(restarted.registry.equipment('camera')).toMatchObject({ name: 'Imaging', notes: 'Cooled', sensor, archived: true, revision: 2 })
		expect(restarted.registry.equipment('focuser')!.sensor).toBeUndefined()
	})
})

describe('routes', () => {
	type Routes = ReturnType<typeof createEquipmentRoutes>
	type Handler = (req: Request) => Response | Promise<Response>

	function call(routes: Routes, path: keyof Routes, method: string, params: Record<string, string> = {}, body?: unknown) {
		const handler = (routes[path] as unknown as Record<string, Handler>)[method]
		const req = new Request(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
		return handler(Object.assign(req, { params }))
	}

	test('ensure creates the equipment of a device of an open connection, and refuses one it cannot identify', async () => {
		const { open, registry } = harness()
		const routes = createEquipmentRoutes(registry)
		const [camera, anonymous] = open('alpaca', { type: 'ALPACA', savedConnectionId: 'saved' }, fakeDevice({ id: 'camera', name: 'Camera', uniqueId: 'U-1' }), fakeDevice({ id: 'anonymous', name: 'Anonymous', hardwareId: 'hw-anonymous' }))

		const ensured = await call(routes, '/api/equipment/ensure', 'POST', {}, camera)
		expect(ensured.status).toBe(200)
		const { equipmentId } = (await ensured.json()) as { equipmentId: string }
		expect(registry.resolvedEquipment(camera)).toBe(equipmentId)

		const missing = await call(routes, '/api/equipment/ensure', 'POST', {}, { connectionId: 'alpaca', deviceId: 'missing' })
		expect(missing.status).toBe(404)
		expect(await missing.json()).toMatchObject({ code: 'notFound' })

		const unidentified = await call(routes, '/api/equipment/ensure', 'POST', {}, anonymous)
		expect(unidentified.status).toBe(409)
		expect(await unidentified.json()).toMatchObject({ code: 'unidentified' })

		const snapshot = (await (await call(routes, '/api/equipment', 'GET')).json()) as ReturnType<EquipmentRegistry['snapshot']>
		expect(snapshot.equipment.map((record) => record.id)).toEqual([equipmentId])
		expect(snapshot.devices.map((entry) => entry.status).toSorted()).toEqual(['resolved', 'unidentified'])
	})

	test('an edit is refused when outdated or when the name is taken, and a record in use is not deleted', async () => {
		const { database, registry } = harness()
		const routes = createEquipmentRoutes(registry)
		insertEquipment(database, 'main', 'camera', 'Main')
		insertEquipment(database, 'guide', 'camera', 'Guide')

		const saved = await call(routes, '/api/equipment/:id', 'PUT', { id: 'main' }, { name: 'Imaging', archived: false, revision: 1 })
		expect(saved.status).toBe(200)
		expect(await saved.json()).toMatchObject({ id: 'main', name: 'Imaging', revision: 2 })

		const stale = await call(routes, '/api/equipment/:id', 'PUT', { id: 'main' }, { name: 'Other', archived: false, revision: 1 })
		expect(stale.status).toBe(409)
		expect(await stale.json()).toMatchObject({ code: 'conflict', equipment: { name: 'Imaging', revision: 2 } })

		const taken = await call(routes, '/api/equipment/:id', 'PUT', { id: 'main' }, { name: 'GUIDE', archived: false, revision: 2 })
		expect(taken.status).toBe(409)
		expect(await taken.json()).toMatchObject({ code: 'nameTaken' })

		expect((await call(routes, '/api/equipment/:id', 'PUT', { id: 'missing' }, { name: 'X', archived: false, revision: 1 })).status).toBe(404)

		insertCalibrationSource(database, 'frame', 'main')
		const inUse = await call(routes, '/api/equipment/:id', 'DELETE', { id: 'main' })
		expect(inUse.status).toBe(409)
		expect(await inUse.json()).toMatchObject({ code: 'inUse', usage: { frames: 1, masters: 0 } })
		expect((await call(routes, '/api/equipment/:id', 'DELETE', { id: 'guide' })).status).toBe(204)
		expect((await call(routes, '/api/equipment/:id', 'DELETE', { id: 'guide' })).status).toBe(204)
		expect(registry.snapshot().equipment.map((record) => record.id)).toEqual(['main'])

		const merged = await call(routes, '/api/equipment/:id/merge', 'POST', { id: 'missing' }, { into: 'main' })
		expect(merged.status).toBe(404)
	})
})
