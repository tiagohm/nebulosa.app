import { describe, expect, test } from 'bun:test'
import type { DeviceResolution, Equipment, EquipmentSnapshot } from 'api'
import { proxy } from 'valtio'
import type { ApiFetch } from '../http'
import { bindEquipment, cameraEquipment, checkEquipmentFields, deviceResolution, ensureEquipment, equipmentName, equipmentOf, handleInventoryEvent, type InventoryState, refreshInventory, reportedSensor, resolutionKey, sensorMismatch } from './inventory'

function equipment(id: string, patch: Partial<Equipment> = {}): Equipment {
	return { id, name: id, kind: 'camera', revision: 1, createdAt: 0, identities: [], archived: false, ...patch }
}

function resolution(hardwareId: string, patch: Partial<DeviceResolution> = {}): DeviceResolution {
	return { connectionId: 's1', hardwareId, deviceName: hardwareId, kind: 'camera', status: 'resolved', equipmentId: `eq-${hardwareId}`, ...patch }
}

function newState(patch: Partial<InventoryState> = {}): InventoryState {
	return proxy<InventoryState>({ equipment: [], devices: {}, loaded: false, ...patch })
}

// A request the inventory sent.
interface Sent {
	readonly url: string
	readonly method: string
	readonly body?: unknown
}

// Fetch answering every request with answer, recording what was sent.
function recorder(answer: () => Response | Promise<Response>) {
	const sent: Sent[] = []
	const request: ApiFetch = async (url, init) => {
		sent.push({ url, method: init?.method ?? 'GET', ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) as unknown }) })
		return await answer()
	}
	return { sent, request }
}

describe('events', () => {
	test('an updated equipment replaces its entry in place, or is appended when new', () => {
		const state = newState({ equipment: [equipment('a'), equipment('b')] })

		handleInventoryEvent(state, { type: 'equipment:updated', equipment: equipment('a', { name: 'Main', revision: 2 }) })
		handleInventoryEvent(state, { type: 'equipment:updated', equipment: equipment('c') })

		expect(state.equipment).toEqual([equipment('a', { name: 'Main', revision: 2 }), equipment('b'), equipment('c')])
	})

	test('a removed equipment goes', () => {
		const state = newState({ equipment: [equipment('a'), equipment('b')] })

		handleInventoryEvent(state, { type: 'equipment:removed', id: 'a' })
		handleInventoryEvent(state, { type: 'equipment:removed', id: 'unknown' })

		expect(state.equipment).toEqual([equipment('b')])
	})

	test('a resolution is kept by connection and hardware id, and a released device forgets it', () => {
		const state = newState()

		handleInventoryEvent(state, { type: 'equipment:resolved', resolution: resolution('cam') })
		handleInventoryEvent(state, { type: 'equipment:resolved', resolution: resolution('cam', { connectionId: 's2', status: 'unresolved', equipmentId: undefined, suggestion: 'eq-old' }) })
		expect(Object.keys(state.devices).sort()).toEqual(['s1:cam', 's2:cam'])
		expect(deviceResolution(state, { connectionId: 's2', hardwareId: 'cam' })).toMatchObject({ status: 'unresolved', suggestion: 'eq-old' })

		handleInventoryEvent(state, { type: 'equipment:resolved', resolution: resolution('cam', { status: 'conflict' }) })
		expect(deviceResolution(state, { connectionId: 's1', hardwareId: 'cam' })?.status).toBe('conflict')

		handleInventoryEvent(state, { type: 'equipment:released', connectionId: 's1', hardwareId: 'cam' })
		expect(Object.keys(state.devices)).toEqual(['s2:cam'])
		expect(deviceResolution(state, { connectionId: 's1', hardwareId: 'cam' })).toBeUndefined()
		expect(deviceResolution(state, undefined)).toBeUndefined()
	})

	test('any other event is ignored', () => {
		const state = newState({ equipment: [equipment('a')] })
		handleInventoryEvent(state, { type: 'profile:removed', id: 'a' })
		expect(state.equipment).toEqual([equipment('a')])
	})
})

describe('refresh', () => {
	test('the snapshot of the server becomes the inventory, in its order', async () => {
		const state = newState({ equipment: [equipment('gone'), equipment('b')], devices: { 's1:gone': resolution('gone') } })
		const snapshot: EquipmentSnapshot = { equipment: [equipment('b', { name: 'Guide' }), equipment('a')], devices: [resolution('cam')] }
		const { sent, request } = recorder(() => Response.json(snapshot))

		expect(await refreshInventory(state, request)).toBeTrue()

		expect(sent).toEqual([{ url: '/api/equipment', method: 'GET' }])
		expect(state.equipment).toEqual([equipment('b', { name: 'Guide' }), equipment('a')])
		expect(state.devices).toEqual({ 's1:cam': resolution('cam') })
		expect(state.loaded).toBeTrue()
	})

	test('a refused or failed read leaves the inventory as it is', async () => {
		const state = newState({ equipment: [equipment('a')] })

		expect(await refreshInventory(state, recorder(() => Response.json({ error: 'The database is locked' }, { status: 500 })).request)).toBeFalse()
		expect(await refreshInventory(state, recorder(() => Promise.reject(new Error('offline'))).request)).toBeFalse()

		expect(state.equipment).toEqual([equipment('a')])
		expect(state.loaded).toBeFalse()
	})

	test('an event received while the snapshot is read is never undone by it', async () => {
		const state = newState({ equipment: [equipment('a'), equipment('b')], devices: { 's1:old': resolution('old') } })
		const answer = Promise.withResolvers<Response>()
		const refreshed = refreshInventory(state, recorder(() => answer.promise).request)

		handleInventoryEvent(state, { type: 'equipment:updated', equipment: equipment('a', { name: 'Renamed', revision: 2 }) })
		handleInventoryEvent(state, { type: 'equipment:removed', id: 'b' })
		handleInventoryEvent(state, { type: 'equipment:updated', equipment: equipment('c') })
		handleInventoryEvent(state, { type: 'equipment:resolved', resolution: resolution('cam', { equipmentId: 'eq-new' }) })
		handleInventoryEvent(state, { type: 'equipment:released', connectionId: 's1', hardwareId: 'old' })
		// The snapshot was taken before every event.
		answer.resolve(Response.json({ equipment: [equipment('b'), equipment('a'), equipment('d')], devices: [resolution('old'), resolution('cam')] } satisfies EquipmentSnapshot))

		expect(await refreshed).toBeTrue()
		expect(state.equipment).toEqual([equipment('a', { name: 'Renamed', revision: 2 }), equipment('d'), equipment('c')])
		expect(state.devices).toEqual({ 's1:cam': resolution('cam', { equipmentId: 'eq-new' }) })

		// Once the refresh ended, a later one replaces what the events left.
		expect(await refreshInventory(state, recorder(() => Response.json({ equipment: [equipment('a')], devices: [] } satisfies EquipmentSnapshot)).request)).toBeTrue()
		expect(state.equipment).toEqual([equipment('a')])
		expect(state.devices).toEqual({})
	})

	test('a refresh superseded by a later one is dropped', async () => {
		const state = newState()
		const first = Promise.withResolvers<Response>()
		const older = refreshInventory(state, recorder(() => first.promise).request)
		const newer = refreshInventory(state, recorder(() => Response.json({ equipment: [equipment('new')], devices: [] } satisfies EquipmentSnapshot)).request)

		expect(await newer).toBeTrue()
		first.resolve(Response.json({ equipment: [equipment('old')], devices: [] } satisfies EquipmentSnapshot))
		expect(await older).toBeFalse()
		expect(state.equipment).toEqual([equipment('new')])
	})
})

describe('lookups', () => {
	const LIST = [equipment('cam', { name: 'ASI2600MM' }), equipment('mount', { name: 'EQ6-R', kind: 'mount' }), equipment('old', { name: 'ASI120', archived: true })]

	test('an equipment is named, or said to be missing or unknown', () => {
		expect(equipmentOf(LIST, 'mount')?.name).toBe('EQ6-R')
		expect(equipmentOf(LIST, undefined)).toBeUndefined()
		expect(equipmentName(LIST, 'cam')).toBe('ASI2600MM')
		expect(equipmentName(LIST, undefined)).toBe('No equipment')
		expect(equipmentName(LIST, 'gone')).toBe('Unknown equipment')
	})

	test('the cameras are listed in order, archived ones included', () => {
		expect(cameraEquipment(LIST).map(({ id }) => id)).toEqual(['cam', 'old'])
	})

	test('a resolution is keyed by connection and hardware id', () => {
		expect(resolutionKey('s1', 'h1')).toBe('s1:h1')
	})
})

describe('editable fields', () => {
	const STATE = { equipment: [equipment('a', { name: 'Main' }), equipment('b', { name: 'Guide' })] }

	test('the name and notes are trimmed, blank notes are dropped, and only declared sensor fields are kept', () => {
		expect(checkEquipmentFields(STATE, 'a', { name: ' Imaging ', notes: '  ', archived: false })).toEqual({ ok: true, fields: { name: 'Imaging', archived: false } })
		expect(checkEquipmentFields(STATE, 'a', { name: 'main', notes: ' Spare ', sensor: { width: 6248, height: 4176, pixelSize: undefined, bits: 16 }, archived: true })).toEqual({ ok: true, fields: { name: 'main', notes: 'Spare', sensor: { width: 6248, height: 4176, bits: 16 }, archived: true } })
		expect(checkEquipmentFields(STATE, 'a', { name: 'Main', sensor: { width: 3008, height: 3008, pixelSize: 3.76, cfa: 'RGGB' }, archived: false })).toEqual({ ok: true, fields: { name: 'Main', sensor: { width: 3008, height: 3008, pixelSize: 3.76, cfa: 'RGGB' }, archived: false } })
	})

	test('a blank name, a name another equipment has without regard to case, or a sensor out of range is refused', () => {
		expect(checkEquipmentFields(STATE, 'a', { name: '  ', archived: false })).toEqual({ ok: false, reason: 'name' })
		expect(checkEquipmentFields(STATE, 'a', { name: ' GUIDE ', archived: false })).toEqual({ ok: false, reason: 'nameTaken' })
		expect(checkEquipmentFields(STATE, 'new', { name: 'main', archived: false })).toEqual({ ok: false, reason: 'nameTaken' })

		for (const sensor of [
			{ width: 0, height: 100 },
			{ width: 100.5, height: 100 },
			{ width: 100, height: -1 },
			{ width: 100, height: 100, pixelSize: 0 },
			{ width: 100, height: 100, pixelSize: Number.NaN },
			{ width: 100, height: 100, bits: 0 },
			{ width: 100, height: 100, bits: 33 },
			{ width: 100, height: 100, bits: 12.5 },
		]) {
			expect(checkEquipmentFields(STATE, 'a', { name: 'Main', sensor, archived: false })).toEqual({ ok: false, reason: 'sensor' })
		}
	})
})

describe('sensor', () => {
	test('the reported sensor is declared as the device reports it', () => {
		expect(reportedSensor({ width: 6248, height: 4176, pixelSize: 3.76 })).toEqual({ width: 6248, height: 4176, pixelSize: 3.76 })
		expect(reportedSensor(undefined)).toBeUndefined()
	})

	test('a declared sensor unlike the reported one is a warning, and an unknown one never is', () => {
		const declared = { sensor: { width: 6248, height: 4176, pixelSize: 3.76 } }
		expect(sensorMismatch(declared, { width: 6248, height: 4176, pixelSize: 3.765 })).toBeUndefined()
		expect(sensorMismatch(declared, { width: 3008, height: 3008, pixelSize: 3.76 })).toBe('The equipment declares a 6248 × 4176 sensor, and the device reports 3008 × 3008')
		expect(sensorMismatch(declared, { width: 6248, height: 4176, pixelSize: 4.63 })).toBe('The equipment declares 3.76 µm pixels, and the device reports 4.63 µm')
		expect(sensorMismatch({ sensor: { width: 6248, height: 4176 } }, { width: 6248, height: 4176, pixelSize: 4.63 })).toBeUndefined()
		expect(sensorMismatch({}, { width: 1, height: 1, pixelSize: 1 })).toBeUndefined()
		expect(sensorMismatch(undefined, { width: 1, height: 1, pixelSize: 1 })).toBeUndefined()
		expect(sensorMismatch(declared, undefined)).toBeUndefined()
	})
})

describe('requests', () => {
	const DEVICE = { connectionId: 's1', id: 'cam' }

	test('ensuring the equipment of a device names it by connection and device id', async () => {
		const { sent, request } = recorder(() => Response.json({ equipmentId: 'eq-cam' }))

		expect(await ensureEquipment(DEVICE, request)).toEqual({ equipmentId: 'eq-cam' })
		expect(sent).toEqual([{ url: '/api/equipment/ensure', method: 'POST', body: { connectionId: 's1', deviceId: 'cam' } }])
	})

	test('a refused or failed ensure returns its error', async () => {
		expect(await ensureEquipment(DEVICE, recorder(() => Response.json({ error: 'The device cannot be identified', code: 'unidentified' }, { status: 409 })).request)).toEqual({ error: 'The device cannot be identified' })
		expect(await ensureEquipment(DEVICE, recorder(() => Promise.reject(new Error('offline'))).request)).toEqual({ error: 'offline' })
	})

	test('binding a device to an equipment names the equipment in the path and the device in the body', async () => {
		const { sent, request } = recorder(() => new Response(null, { status: 204 }))

		expect(await bindEquipment('eq/1', DEVICE, request)).toBeUndefined()
		expect(sent).toEqual([{ url: '/api/equipment/eq%2F1/bind', method: 'POST', body: { connectionId: 's1', deviceId: 'cam' } }])
	})

	test('a refused or failed bind returns its error', async () => {
		expect(await bindEquipment('eq-1', DEVICE, recorder(() => Response.json({ error: 'The equipment is held by another present device', code: 'present' }, { status: 409 })).request)).toBe('The equipment is held by another present device')
		expect(await bindEquipment('eq-1', DEVICE, recorder(() => Promise.reject(new Error('offline'))).request)).toBe('offline')
	})
})
