import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { DeviceSummary } from 'api'
import { proxy } from 'valtio'
import { confirmGuarded, type DeviceState, handleDeviceEvent, refreshDevices, roleCandidates, roleDevice, roleStatus, switchDevice, switchSetup, watchServer } from './equipment'

const fetchSpy = spyOn(globalThis, 'fetch')

afterEach(() => fetchSpy.mockReset())

// Returns a device of a connection resolved to the equipment eq-<id>, or to equipmentId when given (none when null).
function device(id: string, connected = false, connectionId = 's1', type: DeviceSummary['type'] = 'camera', equipmentId: string | null = `eq-${id}`, hardwareId = id): DeviceSummary {
	return { id, type, name: id, connected, connectionId, hardwareId, interfaces: [type], driver: { executable: '', version: '' }, ...(equipmentId !== null && { equipmentId }) }
}

// Assignment of the equipment of the device id.
function eq(id: string) {
	return { equipmentId: `eq-${id}` }
}

// Reference of the device id of the connection s1, or of connectionId when given.
function ref(deviceId: string, connectionId = 's1') {
	return { connectionId, deviceId }
}

function newState(devices: DeviceSummary[] = [], watched: string[] = ['s1']): DeviceState {
	return proxy<DeviceState>({ watched, devices, loading: false, pending: {}, errors: {}, open: false, tab: 'devices' })
}

describe('role status', () => {
	test('maps assignment, presence, requests, and state', () => {
		const state = { devices: [device('a'), device('b', true)], pending: { 's1:c': 'connect' as const }, errors: { 's1:d': 'boom' } }
		state.devices.push(device('c'), device('d'))

		expect(roleStatus({}, 'MAIN_CAMERA', state)).toBe('notSelected')
		expect(roleStatus({ MAIN_CAMERA: eq('gone') }, 'MAIN_CAMERA', state)).toBe('unavailable')
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('disconnected')
		expect(roleStatus({ MAIN_CAMERA: eq('b') }, 'MAIN_CAMERA', state)).toBe('connected')
		expect(roleStatus({ MAIN_CAMERA: eq('c') }, 'MAIN_CAMERA', state)).toBe('connecting')
		expect(roleStatus({ MAIN_CAMERA: eq('d') }, 'MAIN_CAMERA', state)).toBe('error')
		expect(roleStatus({ MAIN_CAMERA: eq('b') }, 'MAIN_CAMERA', { ...state, pending: { 's1:b': 'disconnect' } })).toBe('disconnecting')
	})

	test('a closed connection keeps the assignment as unavailable', () => {
		const state = newState([device('a', true)])
		handleDeviceEvent(state, { type: 'connection:close', id: 's1', cause: 'requested' })

		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('unavailable')
	})
})

describe('role devices by equipment', () => {
	test('a role is the interface of its type of the device resolved to its equipment', () => {
		// A camera with a built-in filter wheel: one equipment, two interfaces.
		const camera = device('cam', true, 's1', 'camera', 'eq-cam')
		const wheel = device('cam-wheel', false, 's1', 'wheel', 'eq-cam', 'cam')
		const state = { devices: [camera, wheel, device('loose', true, 's1', 'focuser', null)], pending: {}, errors: {} }
		const setup = { MAIN_CAMERA: { equipmentId: 'eq-cam' }, FILTER_WHEEL: { equipmentId: 'eq-cam' }, FOCUSER: { equipmentId: 'eq-cam' } }

		expect(roleDevice(setup, 'MAIN_CAMERA', state)).toBe(camera)
		expect(roleDevice(setup, 'FILTER_WHEEL', state)).toBe(wheel)
		// The equipment has no focuser interface, and a device resolved to no equipment fills no role.
		expect(roleDevice(setup, 'FOCUSER', state)).toBeUndefined()
		expect(roleDevice(setup, 'ROTATOR', state)).toBeUndefined()
		expect(roleStatus(setup, 'MAIN_CAMERA', state)).toBe('connected')
		expect(roleStatus(setup, 'FILTER_WHEEL', state)).toBe('disconnected')
		expect(roleStatus(setup, 'FOCUSER', state)).toBe('unavailable')
	})

	test('a role resolves to its device on any watched connection', () => {
		const camera = device('cam', true, 's1')
		const mount = device('mount', false, 's2', 'mount')
		const state = { devices: [camera, mount], pending: { 's2:mount': 'connect' as const }, errors: {} }
		const setup = { MAIN_CAMERA: eq('cam'), MOUNT: eq('mount') }

		expect(roleDevice(setup, 'MAIN_CAMERA', state)).toBe(camera)
		expect(roleDevice(setup, 'MOUNT', state)).toBe(mount)
		expect(roleStatus(setup, 'MOUNT', state)).toBe('connecting')
		// A request of a device of the same id on another connection is not the role's.
		expect(roleStatus(setup, 'MOUNT', { ...state, pending: { 's1:mount': 'connect' } })).toBe('disconnected')
	})

	test('requests and failures are those of the device of the role, not of other interfaces of its equipment', () => {
		const state = { devices: [device('cam', true, 's1', 'camera', 'eq-cam'), device('cam-wheel', true, 's1', 'wheel', 'eq-cam', 'cam')], pending: { 's1:cam-wheel': 'disconnect' as const }, errors: { 's1:cam': 'boom' } }
		const setup = { MAIN_CAMERA: { equipmentId: 'eq-cam' }, FILTER_WHEEL: { equipmentId: 'eq-cam' } }

		expect(roleStatus(setup, 'MAIN_CAMERA', state)).toBe('error')
		expect(roleStatus(setup, 'FILTER_WHEEL', state)).toBe('disconnecting')
		expect(roleStatus(setup, 'FILTER_WHEEL', { ...state, pending: {} })).toBe('connected')
		expect(roleStatus(setup, 'MAIN_CAMERA', { ...state, errors: { 's1:cam-wheel': 'boom' } })).toBe('connected')
	})
})

describe('role candidates', () => {
	test('a role is offered the devices of its type only, a weather station never standing in for another type', () => {
		const station = device('ws', true, 's1', 'weather', 'eq-ws')
		const monitor = device('ws-safety', true, 's1', 'safetyMonitor', 'eq-ws', 'ws')
		expect(roleCandidates('WEATHER', { devices: [station, monitor] })).toEqual([station])
		expect(roleCandidates('DOME', { devices: [station, monitor] })).toEqual([])
	})

	test('a role is offered the devices of its type of every watched connection', () => {
		const first = device('a', false, 's1')
		const second = device('b', false, 's2')
		expect(roleCandidates('MAIN_CAMERA', { devices: [first, device('m', false, 's1', 'mount'), second] })).toEqual([first, second])
	})
})

describe('equipment resolution', () => {
	function resolution(hardwareId: string, status: 'resolved' | 'unresolved' | 'conflict', equipmentId?: string, connectionId = 's1') {
		return { type: 'equipment:resolved', resolution: { connectionId, hardwareId, deviceName: hardwareId, kind: 'camera', status, ...(equipmentId !== undefined && { equipmentId }) } } as const
	}

	test('a resolution sets the equipment of every interface of the physical device on the watched connection', () => {
		const state = newState([device('cam', false, 's1', 'camera', null), device('cam-wheel', false, 's1', 'wheel', null, 'cam'), device('other')])

		handleDeviceEvent(state, resolution('cam', 'resolved', 'eq-new'))

		expect(state.devices.map((d) => [d.id, d.equipmentId])).toEqual([
			['cam', 'eq-new'],
			['cam-wheel', 'eq-new'],
			['other', 'eq-other'],
		])
		expect(roleDevice({ FILTER_WHEEL: { equipmentId: 'eq-new' } }, 'FILTER_WHEEL', state)?.id).toBe('cam-wheel')
	})

	test('a resolution applies to the physical device of its own connection only', () => {
		const state = newState([device('cam', false, 's1', 'camera', null), device('cam', false, 's2', 'camera', null)], ['s1', 's2'])

		handleDeviceEvent(state, resolution('cam', 'resolved', 'eq-new', 's2'))

		expect(state.devices.map((d) => [d.connectionId, d.equipmentId])).toEqual([
			['s1', undefined],
			['s2', 'eq-new'],
		])
	})

	test('a device that resolves to no equipment, or to one another present device holds, loses its equipment', () => {
		const state = newState([device('a'), device('b')])

		handleDeviceEvent(state, resolution('a', 'unresolved'))
		handleDeviceEvent(state, resolution('b', 'conflict', 'eq-b'))

		expect(state.devices).toEqual([device('a', false, 's1', 'camera', null), { ...device('b', false, 's1', 'camera', null), duplicateOf: 'eq-b' }])
		expect(state.devices.some((d) => 'equipmentId' in d)).toBeFalse()
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('unavailable')
	})

	test('a role whose equipment is reached only through a duplicate is in conflict until it resolves', () => {
		const state = newState([device('b')])

		handleDeviceEvent(state, resolution('b', 'conflict', 'eq-b'))
		expect(roleStatus({ MAIN_CAMERA: { equipmentId: 'eq-b' } }, 'MAIN_CAMERA', state)).toBe('conflict')

		handleDeviceEvent(state, resolution('b', 'resolved', 'eq-b'))
		expect(state.devices[0].duplicateOf).toBeUndefined()
		expect(roleStatus({ MAIN_CAMERA: { equipmentId: 'eq-b' } }, 'MAIN_CAMERA', state)).toBe('disconnected')
	})

	test('a resolution of a connection not watched is ignored', () => {
		const state = newState([device('a')])

		handleDeviceEvent(state, resolution('a', 'resolved', 'eq-x', 's2'))
		handleDeviceEvent(state, resolution('a', 'unresolved', undefined, 's2'))

		expect(state.devices).toEqual([device('a')])
	})

	test('a resolution received while the device list is fetched is replayed onto it', async () => {
		const response = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(response.promise)
		const state = newState([], [])

		watchServer(state, ['s1'])
		handleDeviceEvent(state, resolution('a', 'resolved', 'eq-new'))
		response.resolve(Response.json([device('a', false, 's1', 'camera', null)]))
		await Bun.sleep(0)

		expect(state.devices).toEqual([device('a', false, 's1', 'camera', 'eq-new')])
	})
})

describe('watching', () => {
	test('a device list response of a connection no longer watched is dropped', async () => {
		const first = Promise.withResolvers<Response>()
		const second = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		const state = newState([], [])

		watchServer(state, ['s1'])
		watchServer(state, ['s2'])
		second.resolve(Response.json([device('b', false, 's2')]))
		first.resolve(Response.json([device('a')]))
		await Bun.sleep(0)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices', '/api/connections/s2/devices'])
		expect(state.devices.map((d) => d.id)).toEqual(['b'])
		expect(state.loading).toBeFalse()
	})

	test('a device list response superseded by a later fetch of the same connection is dropped', async () => {
		const first = Promise.withResolvers<Response>()
		const second = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		const state = newState([], [])

		watchServer(state, ['s1'])
		const refreshed = refreshDevices(state)
		second.resolve(Response.json([device('b')]))
		first.resolve(Response.json([device('a')]))
		await refreshed
		await Bun.sleep(0)

		expect(state.devices.map((d) => d.id)).toEqual(['b'])
		expect(state.loading).toBeFalse()
	})

	test('a connection no longer watched drops its devices, requests, and errors without disconnecting', () => {
		fetchSpy.mockResolvedValue(Response.json([]))
		const state = newState([device('a')])
		state.pending['s1:a'] = 'connect'
		state.errors['s1:a'] = 'x'

		watchServer(state, [])

		expect(state.watched).toEqual([])
		expect(state.devices).toBeEmpty()
		expect(state.pending).toEqual({})
		expect(state.errors).toEqual({})
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	test('another set of connections drops the ones left and fetches only the ones added', async () => {
		fetchSpy.mockResolvedValue(Response.json([device('c', false, 's3')]))
		const state = newState([device('a', false, 's1'), device('b', false, 's2')], ['s1', 's2'])
		state.pending['s1:a'] = 'connect'
		state.pending['s2:b'] = 'connect'
		state.errors['s1:a'] = 'x'
		state.errors['s2:b'] = 'y'

		watchServer(state, ['s3', 's2'])
		await Bun.sleep(0)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s3/devices'])
		expect(state.watched).toEqual(['s3', 's2'])
		// Devices are grouped by connection in the order of watched.
		expect(state.devices).toEqual([device('c', false, 's3'), device('b', false, 's2')])
		expect(state.pending).toEqual({ 's2:b': 'connect' })
		expect(state.errors).toEqual({ 's2:b': 'y' })
	})

	test('the same set of connections fetches nothing', () => {
		const state = newState([device('a')], ['s1', 's2'])

		watchServer(state, ['s1', 's2'])

		expect(fetchSpy).not.toHaveBeenCalled()
		expect(state.devices).toEqual([device('a')])
	})

	test('events of a connection not watched are ignored', () => {
		const state = newState([device('a')])

		handleDeviceEvent(state, { type: 'device:added', device: device('x', false, 's2') })
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's2', id: 'a', connected: true })
		handleDeviceEvent(state, { type: 'device:removed', connectionId: 's2', id: 'a' })
		handleDeviceEvent(state, { type: 'connection:close', id: 's2', cause: 'requested' })

		expect(state.devices).toEqual([device('a')])
	})

	test('events of the watched connection update its devices', () => {
		const state = newState([device('a')])

		handleDeviceEvent(state, { type: 'device:added', device: device('b') })
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'a', connected: true, state: 'Ok' })
		handleDeviceEvent(state, { type: 'device:removed', connectionId: 's1', id: 'b' })

		expect(state.devices).toEqual([device('a', true)])
	})

	test('events of every watched connection update their own devices', () => {
		const state = newState([device('a', false, 's1'), device('a', false, 's2')], ['s1', 's2'])

		handleDeviceEvent(state, { type: 'device:added', device: device('b', false, 's2') })
		handleDeviceEvent(state, { type: 'device:added', device: device('c', false, 's1') })
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's2', id: 'a', connected: true, state: 'Ok' })
		handleDeviceEvent(state, { type: 'device:removed', connectionId: 's1', id: 'a' })

		// Devices stay grouped by connection in the order of watched.
		expect(state.devices).toEqual([device('c', false, 's1'), device('a', true, 's2'), device('b', false, 's2')])
	})

	test('a connection opening again refreshes its devices only', () => {
		fetchSpy.mockResolvedValue(Response.json([]))
		const state = newState([], ['s1', 's2'])

		handleDeviceEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 's2' } })

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s2/devices'])
	})
})

describe('switching a device', () => {
	test('connect stays pending until the server reports the new state', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a')])

		await switchDevice(state, ref('a'), true)
		expect(fetchSpy).toHaveBeenCalledWith('/api/connections/s1/devices/a/connect', { method: 'POST' })
		expect(state.pending['s1:a']).toBe('connect')

		await switchDevice(state, ref('a'), true)
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'a', connected: true, state: 'Ok' })
		expect(state.pending['s1:a']).toBeUndefined()
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('connected')
	})

	test('devices of equal ids on two connections never share a request or a failure', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a', false, 's1'), device('a', false, 's2', 'camera', 'eq-a2')], ['s1', 's2'])

		await switchDevice(state, ref('a'), true)
		await switchDevice(state, ref('a', 's2'), true)
		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices/a/connect', '/api/connections/s2/devices/a/connect'])
		expect(state.pending).toEqual({ 's1:a': 'connect', 's2:a': 'connect' })

		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's2', id: 'a', connected: false, state: 'Alert' })
		expect(state.pending).toEqual({ 's1:a': 'connect' })
		expect(state.errors).toEqual({ 's2:a': 'The driver reported an error' })
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('connecting')
		expect(roleStatus({ GUIDE_CAMERA: { equipmentId: 'eq-a2' } }, 'GUIDE_CAMERA', state)).toBe('error')
	})

	test('a rejected request or a driver alert is an error', async () => {
		fetchSpy.mockResolvedValue(Response.json({ error: 'Device not found' }, { status: 404 }))
		const state = newState([device('a'), device('b')])

		await switchDevice(state, ref('a'), true)
		expect(state.pending['s1:a']).toBeUndefined()
		expect(state.errors['s1:a']).toBe('Device not found')

		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		await switchDevice(state, ref('b'), true)
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'b', connected: false, state: 'Alert' })
		expect(roleStatus({ GUIDE_CAMERA: eq('b') }, 'GUIDE_CAMERA', state)).toBe('error')
	})

	test('a disconnect of a device the server no longer has is not an error', async () => {
		fetchSpy.mockResolvedValue(Response.json({ error: 'Device not found' }, { status: 404 }))
		const state = newState([device('a', true)])

		await switchDevice(state, ref('a'), false)

		expect(state.pending['s1:a']).toBeUndefined()
		expect(state.errors['s1:a']).toBeUndefined()
	})

	test('a disconnection refused for its dependents is kept for confirmation and resent forced', async () => {
		const dependents = [{ kind: 'safety', devices: ['A'] }] as const
		fetchSpy.mockResolvedValueOnce(Response.json({ error: 'Work still depends on this device', code: 'dependents', dependents }, { status: 409 }))
		const state = newState([device('a', true)])

		await switchDevice(state, ref('a'), false)
		expect(state.pending['s1:a']).toBeUndefined()
		expect(state.errors['s1:a']).toBeUndefined()
		expect(state.guarded).toEqual({ devices: [ref('a')], names: [state.devices[0].name], dependents: [...dependents] })

		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 202 }))
		await confirmGuarded(state)
		expect(state.guarded).toBeUndefined()
		expect(fetchSpy).toHaveBeenLastCalledWith('/api/connections/s1/devices/a/disconnect?force=true', { method: 'POST' })
	})

	test('Disconnect all gathers the refused disconnections into one confirmation', async () => {
		fetchSpy.mockImplementation(Object.assign(() => Promise.resolve(Response.json({ code: 'dependents', dependents: [{ kind: 'operation', activity: 'camera.capture', devices: ['A'] }] }, { status: 409 })), { preconnect: fetch.preconnect }))
		const state = newState([device('a', true), device('b', true)])

		await switchSetup(state, { MAIN_CAMERA: eq('a'), GUIDE_CAMERA: eq('b') }, false)
		expect(state.guarded?.devices).toEqual([ref('a'), ref('b')])
		expect(state.guarded?.dependents).toHaveLength(1)
	})

	test('a device not on a watched connection is never commanded', async () => {
		const state = newState([device('a')])

		await switchDevice(state, ref('other'), true)
		await switchDevice(state, ref('a', 's2'), true)
		await switchDevice(state, ref('a'), false)

		expect(fetchSpy).not.toHaveBeenCalled()
	})

	test('a refresh without a watched connection does nothing', async () => {
		const state = newState([], [])

		await refreshDevices(state)
		await refreshDevices(state, ['s9'])

		expect(fetchSpy).not.toHaveBeenCalled()
	})
})

describe('switching a setup', () => {
	test('connects each assigned device once and skips the rest', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		// The camera a has a built-in ST4 port: another interface of the same equipment.
		const state = newState([device('a'), device('a-st4', false, 's1', 'guideOutput', 'eq-a', 'a'), device('b', true), device('c'), device('d', false, 's1', 'mount')])
		state.pending['s1:d'] = 'connect'
		const setup = { MAIN_CAMERA: eq('a'), GUIDE_CAMERA: eq('b'), MOUNT: eq('d'), FOCUSER: eq('gone'), GUIDE_OUTPUT: eq('a') }

		await switchSetup(state, setup, true)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices/a/connect', '/api/connections/s1/devices/a-st4/connect'])
		expect(state.pending['s1:a']).toBe('connect')
		expect(state.pending['s1:a-st4']).toBe('connect')
	})

	test('connects the assigned devices of every watched connection', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a', false, 's1'), device('m', false, 's2', 'mount')], ['s1', 's2'])

		await switchSetup(state, { MAIN_CAMERA: eq('a'), MOUNT: eq('m') }, true)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices/a/connect', '/api/connections/s2/devices/m/connect'])
	})

	test('disconnects only the connected assigned devices', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a', true), device('b'), device('c', true)])

		await switchSetup(state, { MAIN_CAMERA: eq('a'), GUIDE_CAMERA: eq('b') }, false)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices/a/disconnect'])
	})
})

describe('events during a fetch', () => {
	test('are replayed onto the fetched list', async () => {
		const response = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(response.promise)
		const state = newState([], [])

		watchServer(state, ['s1'])
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'a', connected: true, state: 'Ok' })
		handleDeviceEvent(state, { type: 'device:added', device: device('b') })
		// The list was computed before both events.
		response.resolve(Response.json([device('a'), device('c')]))
		await Bun.sleep(0)

		expect(state.devices).toEqual([device('a', true), device('c'), device('b')])
	})

	test('a close drops the pending requests of its connection but keeps errors', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a'), device('b'), device('e', false, 's2')], ['s1', 's2'])
		state.errors['s1:b'] = 'boom'
		await switchDevice(state, ref('a'), true)
		await switchDevice(state, ref('e', 's2'), true)

		handleDeviceEvent(state, { type: 'connection:close', id: 's1', cause: 'requested' })

		expect(state.devices).toEqual([device('e', false, 's2')])
		expect(state.pending).toEqual({ 's2:e': 'connect' })
		expect(state.errors).toEqual({ 's1:b': 'boom' })
	})
})

test('an equipment expected on a closed connection of the profile reads connectionClosed, any other absent one unavailable', () => {
	const state = { devices: [device('a', true)], pending: {}, errors: {} }
	expect(roleStatus({ MAIN_CAMERA: eq('gone') }, 'MAIN_CAMERA', state, { 'eq-gone': 'pier' })).toBe('connectionClosed')
	expect(roleStatus({ MAIN_CAMERA: eq('gone') }, 'MAIN_CAMERA', state, { 'eq-other': 'pier' })).toBe('unavailable')
	expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state, { 'eq-a': 'pier' })).toBe('connected')
})

// One setup seen by the server's resolution (resolveProfileSetup) and the web's (roleStatus); the two must agree on every
// status the server reports. The same table is kept in api/src/profilesetup.test.ts and web/src/equipment/equipment.test.ts:
// change both together. 'device' is a role whose device is present on an open connection of the profile.
const SHARED_ROLE_STATUSES = {
	MAIN_CAMERA: 'device',
	GUIDE_CAMERA: 'notSelected',
	MOUNT: 'unavailable',
	FOCUSER: 'connectionClosed',
	FILTER_WHEEL: 'conflict',
	ROTATOR: 'unavailable',
	DOME: 'unavailable',
} as const

test('the role statuses agree with the resolution of the server', () => {
	// The fixture of api/src/profilesetup.test.ts as the tab sees it: the profile watches the open connection s-pier; mnt is
	// only on a connection the profile does not use, foc was last seen on its closed connection, and whl is claimed by a
	// device of s-pier while another connection holds it.
	const state = newState([device('cam', true, 's-pier', 'camera', 'cam'), { ...device('whl', false, 's-pier', 'wheel', null), duplicateOf: 'whl' }], ['s-pier'])
	const setup = { MAIN_CAMERA: { equipmentId: 'cam' }, MOUNT: { equipmentId: 'mnt' }, FOCUSER: { equipmentId: 'foc' }, FILTER_WHEEL: { equipmentId: 'whl' }, ROTATOR: { equipmentId: 'rot' }, DOME: { equipmentId: 'gone' } }
	const closed = { foc: 'dome' }
	const statuses = Object.fromEntries(
		Object.keys(SHARED_ROLE_STATUSES).map((role) => {
			const status = roleStatus(setup, role as keyof typeof SHARED_ROLE_STATUSES, state, closed)
			return [role, status === 'connected' || status === 'disconnected' ? 'device' : status]
		}),
	)
	expect(statuses).toEqual(SHARED_ROLE_STATUSES)
})
