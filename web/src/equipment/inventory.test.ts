import { describe, expect, test } from 'bun:test'
import type { DeviceResolution, Equipment, EquipmentSnapshot } from 'api'
import { proxy } from 'valtio'
import type { ApiFetch } from '../http'
import {
	addEquipmentProfile,
	bindEquipment,
	closedConnectionEquipment,
	cameraEquipment,
	checkEquipmentFields,
	createEquipment,
	deviceResolution,
	equipmentAssignments,
	equipmentName,
	equipmentOf,
	handleInventoryEvent,
	inventoryAttention,
	inventoryOrder,
	type InventoryState,
	profileEquipment,
	refreshInventory,
	mountsSendingSite,
	removeEquipmentProfile,
	reportedSensor,
	saveSiteSync,
	resolutionKey,
	sensorMismatch,
	siteSyncText,
	unlinkedDevices,
	unlinkEquipment,
} from './inventory'
import type { EquipmentSetup } from './roles'

function equipment(id: string, patch: Partial<Equipment> = {}): Equipment {
	return { id, name: id, kind: 'camera', revision: 1, createdAt: 0, identities: [], profiles: [], archived: false, ...patch }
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

	test('linking a device to a new equipment names it by connection and device id, with the profile and the fields', async () => {
		const { sent, request } = recorder(() => Response.json({ id: 'eq-cam' }))
		const sensor = { width: 6248, height: 4176, pixelSize: 3.76 }

		expect(await createEquipment(DEVICE, 'p1', { name: 'Imaging', notes: 'Cooled', sensor }, request)).toEqual({ equipmentId: 'eq-cam' })
		expect(sent).toEqual([{ url: '/api/equipment/create', method: 'POST', body: { connectionId: 's1', deviceId: 'cam', profileId: 'p1', name: 'Imaging', notes: 'Cooled', sensor } }])
	})

	test('a refused or failed creation returns its error', async () => {
		expect(await createEquipment(DEVICE, 'p1', {}, recorder(() => Response.json({ error: 'The device is already linked to an equipment', code: 'linked' }, { status: 409 })).request)).toEqual({ error: 'The device is already linked to an equipment' })
		expect(await createEquipment(DEVICE, 'p1', {}, recorder(() => Promise.reject(new Error('offline'))).request)).toEqual({ error: 'offline' })
	})

	test('binding a device to an equipment names the equipment in the path and the device and the profile in the body', async () => {
		const { sent, request } = recorder(() => new Response(null, { status: 204 }))

		expect(await bindEquipment('eq/1', DEVICE, 'p1', request)).toBeUndefined()
		expect(sent).toEqual([{ url: '/api/equipment/eq%2F1/bind', method: 'POST', body: { connectionId: 's1', deviceId: 'cam', profileId: 'p1' } }])
	})

	test('a refused or failed bind returns its error', async () => {
		expect(await bindEquipment('eq-1', DEVICE, 'p1', recorder(() => Response.json({ error: 'The equipment is held by another present device', code: 'present' }, { status: 409 })).request)).toBe('The equipment is held by another present device')
		expect(await bindEquipment('eq-1', DEVICE, 'p1', recorder(() => Promise.reject(new Error('offline'))).request)).toBe('offline')
	})

	test('unlinking names the fingerprint, and the profiles of an equipment are added and removed by id', async () => {
		const { sent, request } = recorder(() => Response.json({}))

		expect(await unlinkEquipment('eq-1', 'INDI:saved:ZWO', request)).toBeUndefined()
		expect(await addEquipmentProfile('eq-1', 'p1', request)).toBeUndefined()
		expect(await removeEquipmentProfile('eq-1', 'p/1', request)).toBeUndefined()
		expect(sent).toEqual([
			{ url: '/api/equipment/eq-1/unlink', method: 'POST', body: { fingerprint: 'INDI:saved:ZWO' } },
			{ url: '/api/equipment/eq-1/profiles', method: 'POST', body: { profileId: 'p1' } },
			{ url: '/api/equipment/eq-1/profiles/p%2F1', method: 'DELETE', body: undefined },
		])
		expect(await removeEquipmentProfile('eq-1', 'p1', recorder(() => Response.json({ error: 'An equipment setup of the profile assigns this equipment', code: 'assigned' }, { status: 409 })).request)).toBe('An equipment setup of the profile assigns this equipment')
	})
})

describe('linking', () => {
	const record = (id: string, kind: 'camera' | 'focuser', profiles: string[], archived = false) => ({ id, kind, profiles, archived })

	test('a profile lists the equipment it uses, or every equipment', () => {
		const equipment = [record('a', 'camera', ['p1']), record('b', 'camera', []), record('c', 'focuser', ['p1', 'p2'])]
		expect(profileEquipment(equipment, 'p1', false).map((entry) => entry.id)).toEqual(['a', 'c'])
		expect(profileEquipment(equipment, 'p2', false).map((entry) => entry.id)).toEqual(['c'])
		expect(profileEquipment(equipment, 'p2', true).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
		expect(profileEquipment(equipment, 'p2', false, 'a').map((entry) => entry.id)).toEqual(['a', 'c'])
	})

	test('the inventory lists by role order of kind, the archived last, and keeps list order within a kind', () => {
		const equipment = [record('f', 'focuser', []), record('c1', 'camera', [], true), record('c2', 'camera', []), record('c3', 'camera', [])]
		expect(inventoryOrder(equipment).map((entry) => entry.id)).toEqual(['c2', 'c3', 'f', 'c1'])
	})

	test('the inventory asks to confirm the suggestions of unlinked devices of the connection, and to settle conflicts', () => {
		const devices = [
			{ connectionId: 'c', hardwareId: 'hw1', type: 'camera' as const },
			{ connectionId: 'c', hardwareId: 'hw2', type: 'wheel' as const },
		]
		const unresolved = { connectionId: 'c', status: 'unresolved', equipmentId: undefined } as const
		const devicesOf = {
			'c:hw1': resolution('hw1', { ...unresolved, suggestion: 'old-camera' }),
			'c:hw2': resolution('hw2', { ...unresolved, kind: 'wheel' }),
			'other:hw3': resolution('hw3', { connectionId: 'other', status: 'conflict' }),
			'other:hw4': resolution('hw4', { ...unresolved, connectionId: 'other', suggestion: 'elsewhere' }),
		}
		expect(inventoryAttention(devices, { devices: devicesOf })).toEqual({ suggested: 1, conflicts: 1 })
		expect(inventoryAttention([], { devices: {} })).toEqual({ suggested: 0, conflicts: 0 })
	})

	test('the roles an equipment is assigned to are named once per profile and role, in profile and role order', () => {
		const profiles: { readonly name: string; readonly equipment: EquipmentSetup }[] = [
			// A camera with a built-in filter wheel fills both roles with one equipment.
			{ name: 'Default', equipment: { FILTER_WHEEL: { equipmentId: 'a' }, MAIN_CAMERA: { equipmentId: 'a' }, FOCUSER: { equipmentId: 'f' } } },
			{ name: 'Solar', equipment: {} },
			{ name: 'Guiding', equipment: { GUIDE_CAMERA: { equipmentId: 'a' } } },
		]
		expect(equipmentAssignments(profiles, 'a')).toEqual([
			{ profile: 'Default', role: 'MAIN_CAMERA' },
			{ profile: 'Default', role: 'FILTER_WHEEL' },
			{ profile: 'Guiding', role: 'GUIDE_CAMERA' },
		])
		expect(equipmentAssignments(profiles, 'none')).toEqual([])
	})

	test('a new equipment may be linked to the main device of each physical device resolving to none without conflict', () => {
		const devices = [
			{ id: 'cam', connectionId: 'c', hardwareId: 'hw1', type: 'camera' as const },
			{ id: 'cam-guide', connectionId: 'c', hardwareId: 'hw1', type: 'guideOutput' as const },
			{ id: 'focuser', connectionId: 'c', hardwareId: 'hw2', type: 'focuser' as const },
			{ id: 'mount', connectionId: 'c', hardwareId: 'hw3', type: 'mount' as const },
			{ id: 'wheel', connectionId: 'c', hardwareId: 'hw4', type: 'wheel' as const },
			{ id: 'unknown', connectionId: 'c', hardwareId: 'hw5', type: 'cover' as const },
		]
		const unresolved = { connectionId: 'c', status: 'unresolved', equipmentId: undefined } as const
		const devicesOf = {
			'c:hw1': resolution('hw1', { ...unresolved, kind: 'camera' }),
			'c:hw2': resolution('hw2', { connectionId: 'c', kind: 'focuser' }),
			'c:hw3': resolution('hw3', { ...unresolved, kind: 'mount', status: 'conflict' }),
			'c:hw4': resolution('hw4', { ...unresolved, kind: 'wheel', suggestion: 'w' }),
		}
		expect(unlinkedDevices(devices, { devices: devicesOf }).map((d) => d.id)).toEqual(['cam', 'wheel'])
	})
})

test('equipment last seen through a closed connection of the profile is expected there', () => {
	const seen = (savedConnectionId?: string) => ({ fingerprint: `f-${savedConnectionId}`, protocol: 'INDI' as const, ...(savedConnectionId && { savedConnectionId }), deviceName: '', driverExecutable: '', driverVersion: '', firstSeenAt: 0, lastSeenAt: 0 })
	const list = [equipment('a', { identities: [seen('pier'), seen('dome')] }), equipment('b', { identities: [seen(), seen('dome')] }), equipment('c', { identities: [seen('other')] }), equipment('d', { identities: [seen('open')] })]
	expect(closedConnectionEquipment(list, ['pier', 'dome', 'open'], ['pier', 'dome'])).toEqual({ a: 'pier', b: 'dome' })
})

describe('site sync on connect', () => {
	test('it is saved by its own route, and turning it off sends no setting', async () => {
		const state = proxy<InventoryState>({ equipment: [], devices: {}, loaded: true })
		const { sent, request } = recorder(() => Response.json(equipment('eq/1', { kind: 'mount', revision: 4 })))
		expect(await saveSiteSync('eq/1', { siteId: 'home', clock: true }, 3, request, state)).toBeUndefined()
		expect(await saveSiteSync('eq/1', undefined, 4, request, state)).toBeUndefined()
		expect(sent).toEqual([
			{ url: '/api/equipment/eq%2F1/site-sync', method: 'PUT', body: { siteSync: { siteId: 'home', clock: true }, revision: 3 } },
			{ url: '/api/equipment/eq%2F1/site-sync', method: 'PUT', body: { revision: 4 } },
		])
	})

	test('the record saved is applied at once, and a late event of an earlier revision never undoes it', async () => {
		const state = proxy<InventoryState>({ equipment: [equipment('m', { kind: 'mount', revision: 1 })], devices: {}, loaded: true })
		const saved = equipment('m', { kind: 'mount', revision: 2, siteSync: { siteId: 'home', clock: false } })
		const { request } = recorder(() => Response.json(saved))
		expect(await saveSiteSync('m', { siteId: 'home', clock: false }, 1, request, state)).toBeUndefined()
		expect(state.equipment[0].revision).toBe(2)
		handleInventoryEvent(state, { type: 'equipment:updated', equipment: equipment('m', { kind: 'mount', revision: 1 }) })
		expect(state.equipment[0]).toEqual(saved)
	})

	test('its words name the site, with the clock when sent, and the mounts sending a site are named for its deletion', () => {
		const sites = [{ id: 'home', name: 'Itabirito' }]
		expect(siteSyncText(undefined, sites)).toBeUndefined()
		expect(siteSyncText({ siteId: 'home', clock: true }, sites)).toBe('Site and clock sent on connect: Itabirito')
		expect(siteSyncText({ siteId: 'home', clock: false }, sites)).toBe('Site sent on connect: Itabirito')
		expect(siteSyncText({ siteId: 'gone', clock: false }, sites)).toBe('Site sent on connect: an unknown site')
		const equipment = [
			{ kind: 'mount' as const, name: 'EQ6', siteSync: { siteId: 'home', clock: true } },
			{ kind: 'mount' as const, name: 'AM5' },
			{ kind: 'mount' as const, name: 'CEM70', siteSync: { siteId: 'other', clock: false } },
		]
		expect(mountsSendingSite(equipment, 'home')).toEqual(['EQ6'])
	})
})
