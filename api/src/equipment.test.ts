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
		connectionDevices: (connectionId) => [...(connections.get(connectionId)?.devices.values() ?? [])],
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

	// Links an unlinked device to a new equipment, as the inventory does, and returns its id.
	function link(device: OperationDevice, name?: string, profileId?: string) {
		const outcome = registry.create(device, profileId, { name })
		if (outcome.status !== 'saved') throw new Error(`not linked: ${outcome.status}`)
		return outcome.value.id
	}

	function count() {
		return database.db.query<{ count: number }, []>('SELECT count(*) AS count FROM equipment').get()!.count
	}

	return { database, registry, events, changedProfiles, open, appear, link, connect, close, resolution, count }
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
	database.db.query('INSERT INTO profiles (id, name, active_site_id, sort_order, revision, created_at, updated_at) VALUES (?, ?, NULL, 0, 1, 1, 1)').run(id, id)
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
	test('a simulated device that appears or connects creates nothing until it is linked to a new equipment', async () => {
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
		for (let i = 0; i < 100 && !manager.devices.list(client).find((device) => device.id === camera.id)!.connected; i++) await Bun.sleep(20)
		expect(count()).toBe(0)
		expect(registry.resolvedEquipment({ connectionId: id, deviceId: camera.id })).toBeUndefined()

		const created = registry.create({ connectionId: id, deviceId: camera.id })
		expect(created).toMatchObject({ status: 'saved', value: { kind: 'camera', name: 'Camera Simulator', archived: false, revision: 1, profiles: [], identities: [{ fingerprint: 'SIMULATOR:Camera Simulator', protocol: 'SIMULATOR', deviceName: 'Camera Simulator' }] } })
		const cameraId = registry.resolvedEquipment({ connectionId: id, deviceId: camera.id })!
		expect(manager.devices.list(client).find((device) => device.id === camera.id)!.equipmentId).toBe(cameraId)
		expect(events).toContainEqual({ type: 'equipment:resolved', resolution: expect.objectContaining({ connectionId: id, hardwareId: camera.hardwareId, status: 'resolved', equipmentId: cameraId, fingerprint: 'SIMULATOR:Camera Simulator' }) })
		expect(registry.create({ connectionId: id, deviceId: camera.id })).toEqual({ status: 'linked' })

		expect(registry.resolvedEquipment({ connectionId: id, deviceId: focuser.id })).toBeUndefined()
		expect(registry.create({ connectionId: id, deviceId: focuser.id }, undefined, { name: ' camera simulator ' })).toEqual({ status: 'nameTaken' })
		const focuserOutcome = registry.create({ connectionId: id, deviceId: focuser.id }, undefined, { name: '  Main focuser  ', notes: ' On the OAG ', sensor: { width: 10, height: 10 } })
		expect(focuserOutcome).toMatchObject({ status: 'saved', value: { kind: 'focuser', name: 'Main focuser', notes: 'On the OAG' } })
		expect(focuserOutcome).toEqual({ status: 'saved', value: expect.not.objectContaining({ sensor: expect.anything() }) })
		expect(count()).toBe(2)
		expect(registry.create({ connectionId: 'unknown', deviceId: focuser.id })).toEqual({ status: 'notFound' })

		manager.disconnect(id)
		expect(events).toContainEqual({ type: 'equipment:released', connectionId: id, hardwareId: camera.hardwareId })
		expect(registry.snapshot().devices).toEqual([])
		expect(count()).toBe(2)
	})

	test('an INDI device keeps its equipment when its saved connection reaches it through another host', () => {
		const database = AppDatabase.memory()
		const first = harness(database)
		const [camera] = first.open('host-a', INDI_A, fakeDevice({ id: 'a-camera', name: 'ZWO', hardwareId: 'hw-a', connected: true }))
		expect(first.appear(camera)).toBeUndefined()
		const id = first.link(camera)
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
		const { open, appear, link, close, count, registry, resolution } = harness()
		const [camera] = open('alpaca-a', { type: 'ALPACA', savedConnectionId: 'saved-a' }, fakeDevice({ id: 'a', name: 'Camera', uniqueId: 'U-1', connected: true }))
		const id = link(camera)
		close('alpaca-a')

		const [renamed] = open('alpaca-b', { type: 'ALPACA', savedConnectionId: 'saved-b' }, fakeDevice({ id: 'b', name: 'Renamed camera', uniqueId: 'U-1' }))
		expect(appear(renamed)).toBe(id)
		expect(registry.equipment(id)!.identities).toEqual([expect.objectContaining({ fingerprint: 'ALPACA:camera:U-1', deviceName: 'Renamed camera' })])
		expect(count()).toBe(1)

		const [anonymous] = open('alpaca-c', { type: 'ALPACA', savedConnectionId: 'saved-c' }, fakeDevice({ id: 'c', name: 'No id', connected: true }))
		expect(appear(anonymous)).toBeUndefined()
		expect(resolution(anonymous)).toMatchObject({ status: 'unidentified' })
		expect(registry.create(anonymous)).toEqual({ status: 'unidentified' })
		expect(count()).toBe(1)
	})

	test('the devices of a connection that opens are resolved at once, before anything asks for them', () => {
		const { open, appear, link, close, registry } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = link(camera)
		close('first')

		open('again', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', hardwareId: 'hw-again' }))
		expect(registry.presentInterface(id, 'camera')).toBeUndefined()
		registry.deviceChanged({ type: 'connection:open', connection: { type: 'INDI', host: 'pi', port: 7624, savedConnectionId: 'saved-a', id: 'again' } })
		expect(registry.presentInterface(id, 'camera')).toEqual({ connectionId: 'again', deviceId: 'camera' })
		expect(appear({ connectionId: 'again', deviceId: 'camera' })).toBe(id)
	})

	test('an unlinked INDI device like a resolved one of another connection is suspected a duplicate, never blocked', () => {
		const { open, appear, link, close, resolution } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', hardwareId: 'hw-1', connected: true }))
		const id = link(camera)

		const [twin] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO', hardwareId: 'hw-2' }))
		expect(appear(twin)).toBeUndefined()
		expect(resolution(twin)).toMatchObject({ status: 'unresolved', suspectedDuplicateOf: id })

		// Another driver under the same name is another device.
		const [other] = open('third', { type: 'INDI', savedConnectionId: 'saved-c' }, fakeDevice({ id: 'camera', name: 'ZWO', hardwareId: 'hw-3', executable: 'indi_qhy_ccd' }))
		appear(other)
		expect(resolution(other)).not.toHaveProperty('suspectedDuplicateOf')

		close('first')
		expect(resolution(twin)).not.toHaveProperty('suspectedDuplicateOf')
	})

	test('a device seen under another saved connection is only suggested, and binding it gives the equipment a second identity', () => {
		const { database, open, appear, link, close, connect, count, registry, resolution } = harness()
		insertProfile(database, 'p1')
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = link(camera)
		close('first')

		const [suggested] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		expect(appear(suggested)).toBeUndefined()
		expect(resolution(suggested)).toMatchObject({ status: 'unresolved', suggestion: id })
		connect(suggested)
		expect(resolution(suggested)).toMatchObject({ status: 'unresolved', suggestion: id })
		expect(count()).toBe(1)

		expect(registry.bind(id, suggested, 'p1')).toEqual({ status: 'saved', value: expect.objectContaining({ status: 'resolved', equipmentId: id }) })
		expect(registry.resolvedEquipment(suggested)).toBe(id)
		expect(registry.equipment(id)!.profiles).toEqual(['p1'])
		expect(
			registry
				.equipment(id)!
				.identities.map((identity) => identity.fingerprint)
				.toSorted(),
		).toEqual(['INDI:saved-a:ZWO', 'INDI:saved-b:ZWO'])
		expect(count()).toBe(1)
	})

	test('a device is not suggested a record held by a present device, nor one of two seen under its name, and connecting it creates nothing', () => {
		const { open, appear, link, close, connect, count, registry, resolution } = harness()
		const [held] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const heldId = link(held)
		const [other] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		appear(other)
		expect(resolution(other)).toEqual(expect.not.objectContaining({ suggestion: expect.anything() }))

		close('first')
		expect(resolution(other)).toMatchObject({ status: 'unresolved', suggestion: heldId })
		expect(registry.create(other)).toMatchObject({ status: 'saved', value: { name: 'ZWO #2' } })
		close('second')

		const [third] = open('third', { type: 'INDI', savedConnectionId: 'saved-c' }, fakeDevice({ id: 'camera', name: 'ZWO' }))
		appear(third)
		expect(resolution(third)).toEqual(expect.not.objectContaining({ suggestion: expect.anything() }))
		connect(third)
		expect(resolution(third)).toMatchObject({ status: 'unresolved' })
		expect(registry.resolvedEquipment(third)).toBeUndefined()
		expect(count()).toBe(2)
	})

	test('a second present device with the fingerprint of another is in conflict until the first one leaves', () => {
		const { open, appear, link, close, count, registry, resolution, events } = harness()
		const [first] = open('first', { type: 'ALPACA', savedConnectionId: 'saved-a' }, fakeDevice({ id: 'a', name: 'Camera', uniqueId: 'U-1', connected: true }))
		const id = link(first)
		const [second] = open('second', { type: 'ALPACA', savedConnectionId: 'saved-b' }, fakeDevice({ id: 'b', name: 'Camera', uniqueId: 'U-1', connected: true }))

		expect(appear(second)).toBeUndefined()
		expect(resolution(second)).toMatchObject({ status: 'conflict', equipmentId: id })
		expect(registry.create(second)).toEqual({ status: 'unidentified' })
		expect(registry.bind(id, second)).toEqual({ status: 'unidentified' })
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
		const { database, open, link, registry } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const before = link(camera)
		insertCalibrationSource(database, 'before', before)

		expect(registry.unlink(before, 'INDI:saved-a:ZWO')).toMatchObject({ status: 'saved', value: { id: before, identities: [] } })
		const after = link(camera, 'ZWO again')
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
		const { open, link, registry } = harness()
		const [first, second] = open('first', INDI_A, fakeDevice({ id: 'a', name: 'A', connected: true }), fakeDevice({ id: 'b', name: 'B', connected: true }))
		const id = link(first)
		link(second)
		expect(registry.bind(id, second)).toEqual({ status: 'present' })
		expect(registry.bind('missing', second)).toEqual({ status: 'notFound' })
		expect(registry.bind(id, { connectionId: 'first', deviceId: 'missing' })).toEqual({ status: 'notFound' })
	})
})

describe('inventory', () => {
	test('a record calibration frames or masters are recorded against cannot be deleted', () => {
		const { database, open, link, registry, resolution, events, count } = harness()
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = link(camera)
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
		const { database, open, link, close, registry, events, changedProfiles, count } = harness()
		insertProfile(database, 'p1')
		insertProfile(database, 'p2')
		const [kept] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const into = link(kept, undefined, 'p1')
		close('first')
		const [absorbed] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		const id = link(absorbed, undefined, 'p2')
		expect(count()).toBe(2)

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
		expect((merged as { readonly value: Equipment }).value.profiles.toSorted()).toEqual(['p1', 'p2'])
		expect(registry.equipment(id)).toBeUndefined()
		expect(registry.resolvedEquipment(absorbed)).toBe(into)
		expect(count()).toBe(1)
		expect(events).toContainEqual({ type: 'equipment:removed', id, mergedInto: into })
		expect(changedProfiles).toEqual([['p1']])
		expect(database.db.query('SELECT profile_id FROM equipment_profiles ORDER BY profile_id').all()).toEqual([{ profile_id: 'p1' }, { profile_id: 'p2' }])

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

	test('a merge moves the declared limits, enclosure, and sensor the record kept lacks, and keeps its own', () => {
		const { database, registry } = harness()
		for (const id of ['a', 'b', 'c']) insertEquipment(database, id, 'mount')
		for (const id of ['d', 'e']) insertEquipment(database, id, 'dome')
		const limits = { minimumAltitude: 15, pastMeridianMinutes: 10 }
		expect(registry.save('b', { name: 'B', limits, archived: false, revision: 1 }).status).toBe('saved')
		expect(registry.save('c', { name: 'C', limits: { minimumAltitude: 30 }, archived: false, revision: 1 }).status).toBe('saved')
		const enclosure = { kind: 'rollOffRoof' as const, mounts: ['a'] }
		expect(registry.save('e', { name: 'E', enclosure, archived: false, revision: 1 }).status).toBe('saved')

		expect(registry.merge('b', 'a')).toMatchObject({ status: 'saved', value: { id: 'a', limits, revision: 2 } })
		expect(harness(database).registry.mountLimits('a')).toEqual(limits)
		expect(registry.merge('c', 'a').status).toBe('saved')
		expect(registry.mountLimits('a')).toEqual(limits)

		expect(registry.merge('e', 'd')).toMatchObject({ status: 'saved', value: { id: 'd', enclosure } })
		expect(registry.enclosureOf('d')).toEqual(enclosure)
		expect(registry.domesCovering('a')).toEqual(['d'])
	})

	test('a merge of two records held by present devices, of a record into itself, or of an unknown one is refused', () => {
		const { open, link, registry } = harness()
		const [first, second] = open('first', INDI_A, fakeDevice({ id: 'a', name: 'A', connected: true }), fakeDevice({ id: 'b', name: 'B', connected: true }))
		const a = link(first)
		const b = link(second)
		expect(registry.merge(a, b)).toEqual({ status: 'present' })
		expect(registry.merge(a, a)).toEqual({ status: 'notFound' })
		expect(registry.merge('missing', a)).toEqual({ status: 'notFound' })
	})

	test('one equipment keeps the identities of every saved connection that reaches its device, and unlinking one keeps the others', () => {
		const { open, link, close, registry, resolution } = harness()
		const [first] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = link(first)
		close('first')
		const [second] = open('second', INDI_B, fakeDevice({ id: 'camera', name: 'ZWO' }))
		expect(registry.bind(id, second).status).toBe('saved')
		expect(resolution(second)).toMatchObject({ status: 'resolved', equipmentId: id, fingerprint: 'INDI:saved-b:ZWO' })

		expect(registry.unlink(id, 'INDI:saved-b:ZWO').status).toBe('saved')
		expect(resolution(second)).toMatchObject({ status: 'unresolved', suggestion: id })
		expect(registry.equipment(id)!.identities.map((identity) => identity.fingerprint)).toEqual(['INDI:saved-a:ZWO'])
		expect(registry.unlink(id, 'INDI:saved-b:ZWO')).toEqual({ status: 'notFound' })
	})

	test('the profiles of an equipment follow what the workspace wrote, and removing a profile keeps the equipment', () => {
		const { database, registry, events } = harness()
		insertEquipment(database, 'camera')
		insertProfile(database, 'p1')
		expect(registry.equipment('camera')!.profiles).toEqual([])
		database.db.query("INSERT INTO equipment_profiles (equipment_id, profile_id) VALUES ('camera', 'p1')").run()
		registry.profileChanged('p1')
		expect(registry.equipment('camera')!.profiles).toEqual(['p1'])
		expect(events).toContainEqual({ type: 'equipment:updated', equipment: expect.objectContaining({ id: 'camera', profiles: ['p1'] }) })

		events.length = 0
		registry.profileChanged('p1')
		expect(events).toEqual([])

		database.db.query("DELETE FROM profiles WHERE id = 'p1'").run()
		registry.profileChanged('p1')
		expect(registry.equipment('camera')).toMatchObject({ id: 'camera', profiles: [] })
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

	test('a save keeps declared limits only for a mount, and only when one is declared', () => {
		const { database, registry } = harness()
		insertEquipment(database, 'mount', 'mount', 'EQ6')
		insertEquipment(database, 'focuser', 'focuser', 'Focuser')
		const limits = { minimumAltitude: 15, maximumDeclination: 85 }

		expect(registry.save('mount', { name: 'EQ6', limits, archived: false, revision: 1 })).toEqual({ status: 'saved', value: expect.objectContaining({ limits }) })
		expect(registry.mountLimits('mount')).toEqual(limits)
		expect(registry.save('focuser', { name: 'Focuser', limits, archived: false, revision: 1 })).toEqual({ status: 'saved', value: expect.not.objectContaining({ limits: expect.anything() }) })
		expect(harness(database).registry.mountLimits('mount')).toEqual(limits)

		expect(registry.save('mount', { name: 'EQ6', limits: { minimumAltitude: undefined }, archived: false, revision: 2 })).toEqual({ status: 'saved', value: expect.not.objectContaining({ limits: expect.anything() }) })
		expect(harness(database).registry.mountLimits('mount')).toBeUndefined()
	})

	test('a save keeps a declared enclosure only for a dome, and a merge of a covered mount moves it under the roof', () => {
		const { database, registry } = harness()
		insertEquipment(database, 'dome', 'dome', 'Roof')
		insertEquipment(database, 'mount', 'mount', 'EQ6')
		insertEquipment(database, 'old', 'mount', 'Old EQ6')
		const enclosure = { kind: 'rollOffRoof' as const, mounts: ['old'] }

		expect(registry.save('dome', { name: 'Roof', enclosure, archived: false, revision: 1 })).toEqual({ status: 'saved', value: expect.objectContaining({ enclosure }) })
		expect(registry.save('mount', { name: 'EQ6', enclosure, archived: false, revision: 1 })).toEqual({ status: 'saved', value: expect.not.objectContaining({ enclosure: expect.anything() }) })
		expect(harness(database).registry.enclosureOf('dome')).toEqual(enclosure)
		expect(registry.domesCovering('old')).toEqual(['dome'])
		expect(registry.domesCovering('mount')).toEqual([])

		expect(registry.merge('old', 'mount')).toMatchObject({ status: 'saved' })
		expect(registry.enclosureOf('dome')).toEqual({ kind: 'rollOffRoof', mounts: ['mount'] })
		expect(registry.domesCovering('mount')).toEqual(['dome'])
	})

	test('a merge of a covered mount publishes the dome under a new revision, so a save from the old one conflicts', () => {
		const { database, events, registry } = harness()
		insertEquipment(database, 'dome', 'dome', 'Roof')
		insertEquipment(database, 'mount', 'mount', 'EQ6')
		insertEquipment(database, 'old', 'mount', 'Old EQ6')
		expect(registry.save('dome', { name: 'Roof', enclosure: { kind: 'rollOffRoof', mounts: ['old', 'mount'] }, archived: false, revision: 1 })).toMatchObject({ status: 'saved' })
		events.length = 0

		expect(registry.merge('old', 'mount')).toMatchObject({ status: 'saved' })
		expect(events).toContainEqual({ type: 'equipment:updated', equipment: expect.objectContaining({ id: 'dome', revision: 3, enclosure: { kind: 'rollOffRoof', mounts: ['mount'] } }) })
		expect(registry.save('dome', { name: 'Roof', enclosure: { kind: 'rollOffRoof', mounts: ['old', 'mount'] }, archived: false, revision: 2 })).toMatchObject({ status: 'conflict' })
		expect(harness(database).registry.enclosureOf('dome')).toEqual({ kind: 'rollOffRoof', mounts: ['mount'] })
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

	test('create links an unlinked device to a new equipment for a profile, and refuses one it cannot identify or already linked', async () => {
		const { database, open, registry } = harness()
		insertProfile(database, 'p1')
		const routes = createEquipmentRoutes(registry)
		const [camera, anonymous] = open('alpaca', { type: 'ALPACA', savedConnectionId: 'saved' }, fakeDevice({ id: 'camera', name: 'Camera', uniqueId: 'U-1' }), fakeDevice({ id: 'anonymous', name: 'Anonymous', hardwareId: 'hw-anonymous' }))

		const created = await call(routes, '/api/equipment/create', 'POST', {}, { ...camera, profileId: 'p1', name: 'Imaging' })
		expect(created.status).toBe(200)
		const record = (await created.json()) as Equipment
		expect(record).toMatchObject({ name: 'Imaging', kind: 'camera', profiles: ['p1'] })
		expect(registry.resolvedEquipment(camera)).toBe(record.id)

		const linked = await call(routes, '/api/equipment/create', 'POST', {}, { ...camera, profileId: 'p1' })
		expect(linked.status).toBe(409)
		expect(await linked.json()).toMatchObject({ code: 'linked' })

		const missing = await call(routes, '/api/equipment/create', 'POST', {}, { connectionId: 'alpaca', deviceId: 'missing', profileId: 'p1' })
		expect(missing.status).toBe(404)
		expect(await missing.json()).toMatchObject({ code: 'notFound' })

		const unidentified = await call(routes, '/api/equipment/create', 'POST', {}, { ...anonymous, profileId: 'p1' })
		expect(unidentified.status).toBe(409)
		expect(await unidentified.json()).toMatchObject({ code: 'unidentified' })

		const snapshot = (await (await call(routes, '/api/equipment', 'GET')).json()) as ReturnType<EquipmentRegistry['snapshot']>
		expect(snapshot.equipment.map((entry) => entry.id)).toEqual([record.id])
		expect(snapshot.devices.map((entry) => entry.status).toSorted()).toEqual(['resolved', 'unidentified'])
	})

	test('unlink lets a fingerprint go, and a profile starts and stops using an equipment unless one of its setups assigns it', async () => {
		const { database, open, link, registry } = harness()
		insertProfile(database, 'p1')
		const routes = createEquipmentRoutes(registry)
		const [camera] = open('first', INDI_A, fakeDevice({ id: 'camera', name: 'ZWO', connected: true }))
		const id = link(camera)

		expect((await call(routes, '/api/equipment/:id/unlink', 'POST', { id }, { fingerprint: 'INDI:saved-b:ZWO' })).status).toBe(404)
		const unlinked = await call(routes, '/api/equipment/:id/unlink', 'POST', { id }, { fingerprint: 'INDI:saved-a:ZWO' })
		expect(unlinked.status).toBe(200)
		expect(await unlinked.json()).toMatchObject({ id, identities: [] })
		expect(registry.resolvedEquipment(camera)).toBeUndefined()

		const added = await call(routes, '/api/equipment/:id/profiles', 'POST', { id }, { profileId: 'p1' })
		expect(await added.json()).toMatchObject({ id, profiles: ['p1'] })
		expect((await call(routes, '/api/equipment/:id/profiles', 'POST', { id: 'missing' }, { profileId: 'p1' })).status).toBe(404)

		database.db.query("INSERT INTO saved_connections (id, name, type, host, port, sort_order, revision, created_at, updated_at) VALUES ('saved-a', 'A', 'INDI', 'localhost', 7624, 0, 1, 1, 1)").run()
		database.db.query("INSERT INTO profile_equipment (profile_id, role, equipment_id) VALUES ('p1', 'MAIN_CAMERA', ?)").run(id)
		const assigned = await call(routes, '/api/equipment/:id/profiles/:profileId', 'DELETE', { id, profileId: 'p1' })
		expect(assigned.status).toBe(409)
		expect(await assigned.json()).toMatchObject({ code: 'assigned' })

		database.db.query('DELETE FROM profile_equipment').run()
		const removed = await call(routes, '/api/equipment/:id/profiles/:profileId', 'DELETE', { id, profileId: 'p1' })
		expect(await removed.json()).toMatchObject({ id, profiles: [] })
		expect(database.db.query('SELECT count(*) AS count FROM equipment_profiles').get()).toEqual({ count: 0 })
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

describe('site sync on connect', () => {
	// Saves an observing site straight into the database.
	const insertSite = (database: AppDatabase, id: string) => database.db.query("INSERT INTO observing_sites (id, name, latitude, longitude, elevation, time_zone, sort_order, revision, created_at, updated_at) VALUES (?, ?, -20.25, -43.8, 1300, 'America/Sao_Paulo', 0, 1, 1, 1)").run(id, id)

	test('is off for a new mount, is turned on and off by its own save under a new revision, and only for a mount', () => {
		const { database, registry, events } = harness()
		insertEquipment(database, 'mount', 'mount')
		insertEquipment(database, 'camera', 'camera')
		insertSite(database, 'itabirito')

		expect(registry.equipment('mount')!.siteSync).toBeUndefined()
		const saved = registry.saveSiteSync('mount', { siteId: 'itabirito', clock: true }, 1)
		expect(saved).toMatchObject({ status: 'saved', value: { siteSync: { siteId: 'itabirito', clock: true }, revision: 2 } })
		expect(events.at(-1)).toMatchObject({ type: 'equipment:updated', equipment: { id: 'mount', siteSync: { siteId: 'itabirito', clock: true } } })
		expect(registry.saveSiteSync('mount', undefined, 1).status).toBe('conflict')
		expect(registry.saveSiteSync('mount', { siteId: 'nowhere', clock: false }, 2).status).toBe('notFound')
		expect(registry.saveSiteSync('camera', { siteId: 'itabirito', clock: false }, 1).status).toBe('notMount')

		// It survives a read of the database, and a save of the editable fields never touches it.
		const reread = harness(database).registry
		expect(reread.siteSyncOf('mount')).toEqual({ siteId: 'itabirito', clock: true })
		expect(reread.save('mount', { name: 'Renamed', archived: false, revision: 2 }).status).toBe('saved')
		expect(reread.siteSyncOf('mount')).toEqual({ siteId: 'itabirito', clock: true })
		expect(reread.saveSiteSync('mount', undefined, 3)).toMatchObject({ status: 'saved', value: { revision: 4 } })
		expect(reread.equipment('mount')!.siteSync).toBeUndefined()
	})

	test('a deleted site turns it off and publishes the mounts that sent it', () => {
		const { database, registry, events } = harness()
		insertEquipment(database, 'mount', 'mount')
		insertSite(database, 'itabirito')
		registry.saveSiteSync('mount', { siteId: 'itabirito', clock: false }, 1)

		database.db.query("DELETE FROM observing_sites WHERE id = 'itabirito'").run()
		registry.siteRemoved('itabirito')
		expect(registry.siteSyncOf('mount')).toBeUndefined()
		expect(events.at(-1)).toMatchObject({ type: 'equipment:updated', equipment: { id: 'mount' } })
		expect((events.at(-1) as Extract<EquipmentEvent, { type: 'equipment:updated' }>).equipment.siteSync).toBeUndefined()
	})

	test('a merge keeps the setting of the record kept and drops the other one', () => {
		const { database, registry } = harness()
		for (const id of ['a', 'b', 'c']) insertEquipment(database, id, 'mount')
		insertSite(database, 'itabirito')
		registry.saveSiteSync('b', { siteId: 'itabirito', clock: true }, 1)
		registry.saveSiteSync('c', { siteId: 'itabirito', clock: true }, 1)

		expect(registry.merge('b', 'a').status).toBe('saved')
		expect(registry.siteSyncOf('a')).toBeUndefined()
		expect(registry.merge('a', 'c').status).toBe('saved')
		expect(registry.siteSyncOf('c')).toEqual({ siteId: 'itabirito', clock: true })
	})
})
