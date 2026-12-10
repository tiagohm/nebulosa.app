import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { DeviceSummary } from 'api'
import { proxy } from 'valtio'
import { type DeviceState, handleDeviceEvent, refreshDevices, roleCandidates, roleDevice, roleHost, roleStatus, roleSwitch, switchDevice, switchSetup, watchServer } from './equipment'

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

function newState(devices: DeviceSummary[] = [], watched = 's1'): DeviceState {
	return proxy<DeviceState>({ watched, devices, loading: false, pending: {}, errors: {}, open: false, tab: 'devices' })
}

describe('role status', () => {
	test('maps assignment, presence, requests, and state', () => {
		const state = { devices: [device('a'), device('b', true)], pending: { c: 'connect' as const }, errors: { d: 'boom' } }
		state.devices.push(device('c'), device('d'))

		expect(roleStatus({}, 'MAIN_CAMERA', state)).toBe('notSelected')
		expect(roleStatus({ MAIN_CAMERA: eq('gone') }, 'MAIN_CAMERA', state)).toBe('unavailable')
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('disconnected')
		expect(roleStatus({ MAIN_CAMERA: eq('b') }, 'MAIN_CAMERA', state)).toBe('connected')
		expect(roleStatus({ MAIN_CAMERA: eq('c') }, 'MAIN_CAMERA', state)).toBe('connecting')
		expect(roleStatus({ MAIN_CAMERA: eq('d') }, 'MAIN_CAMERA', state)).toBe('error')
		expect(roleStatus({ MAIN_CAMERA: eq('b') }, 'MAIN_CAMERA', { ...state, pending: { b: 'disconnect' } })).toBe('disconnecting')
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

	test('requests and failures are those of the device of the role, not of other interfaces of its equipment', () => {
		const state = { devices: [device('cam', true, 's1', 'camera', 'eq-cam'), device('cam-wheel', true, 's1', 'wheel', 'eq-cam', 'cam')], pending: { 'cam-wheel': 'disconnect' as const }, errors: { cam: 'boom' } }
		const setup = { MAIN_CAMERA: { equipmentId: 'eq-cam' }, FILTER_WHEEL: { equipmentId: 'eq-cam' } }

		expect(roleStatus(setup, 'MAIN_CAMERA', state)).toBe('error')
		expect(roleStatus(setup, 'FILTER_WHEEL', state)).toBe('disconnecting')
		expect(roleStatus(setup, 'FILTER_WHEEL', { ...state, pending: {} })).toBe('connected')
		expect(roleStatus(setup, 'MAIN_CAMERA', { ...state, errors: { 'cam-wheel': 'boom' } })).toBe('connected')
	})
})

describe('hosted safety monitor', () => {
	const setup = { SAFETY_MONITOR: { equipmentId: 'eq-ws' }, WEATHER: { equipmentId: 'eq-ws' } }

	test('a weather station stands in for its safety monitor until it lists one', () => {
		const station = device('ws', false, 's1', 'weather', 'eq-ws')
		const state = { devices: [station], pending: {}, errors: {} }

		expect(roleDevice(setup, 'SAFETY_MONITOR', state)).toBe(station)
		expect(roleHost(setup, 'SAFETY_MONITOR', state)).toBeUndefined()
		expect(roleSwitch(setup, 'SAFETY_MONITOR', state)).toBe(station)
		expect(roleStatus(setup, 'SAFETY_MONITOR', state)).toBe('disconnected')
		expect(roleStatus(setup, 'SAFETY_MONITOR', { ...state, pending: { ws: 'connect' as const } })).toBe('connecting')
		expect(roleStatus(setup, 'SAFETY_MONITOR', { ...state, errors: { ws: 'boom' } })).toBe('error')
		// Connected without a safety status, the station is the monitor itself.
		expect(roleStatus(setup, 'SAFETY_MONITOR', { ...state, devices: [{ ...station, connected: true }] })).toBe('connected')

		const monitor = device('ws-safety', true, 's1', 'safetyMonitor', 'eq-ws', 'ws')
		const listed = { ...state, devices: [{ ...station, connected: true }, monitor] }
		expect(roleDevice(setup, 'SAFETY_MONITOR', listed)).toBe(monitor)
		expect(roleSwitch(setup, 'SAFETY_MONITOR', listed)).toBe(monitor)
		expect(roleStatus(setup, 'SAFETY_MONITOR', listed)).toBe('connected')
	})

	test('a station is a candidate for the safety monitor only while it lists none', () => {
		const station = device('ws', true, 's1', 'weather', 'eq-ws')
		const monitor = device('ws-safety', true, 's1', 'safetyMonitor', 'eq-ws', 'ws')
		const standalone = device('sm', false, 's1', 'safetyMonitor')

		expect(roleCandidates('SAFETY_MONITOR', { devices: [station, standalone] })).toEqual([station, standalone])
		expect(roleCandidates('SAFETY_MONITOR', { devices: [station, monitor, standalone] })).toEqual([monitor, standalone])
		expect(roleCandidates('WEATHER', { devices: [station, monitor] })).toEqual([station])
	})

	test('follows the dome that carries it until the dome lists it', () => {
		const dome = device('dm', false, 's1', 'dome', 'eq-dm')
		const domeSetup = { SAFETY_MONITOR: { equipmentId: 'eq-dm' } }
		const state = { devices: [dome], pending: {}, errors: {} }

		expect(roleDevice(domeSetup, 'SAFETY_MONITOR', state)).toBeUndefined()
		expect(roleHost(domeSetup, 'SAFETY_MONITOR', state)).toBe(dome)
		expect(roleStatus(domeSetup, 'SAFETY_MONITOR', state)).toBe('disconnected')
		// Connected without a safety status, the dome carries none.
		expect(roleStatus(domeSetup, 'SAFETY_MONITOR', { ...state, devices: [{ ...dome, connected: true }] })).toBe('unavailable')
	})

	test('only a safety monitor role is hosted, and never by another interface', () => {
		const wheel = device('cam-wheel', false, 's1', 'wheel', 'eq-cam', 'cam')
		expect(roleHost({ MAIN_CAMERA: { equipmentId: 'eq-cam' } }, 'MAIN_CAMERA', { devices: [wheel] })).toBeUndefined()
		expect(roleHost({ SAFETY_MONITOR: { equipmentId: 'eq-cam' } }, 'SAFETY_MONITOR', { devices: [device('cam-heater', false, 's1', 'dewHeater', 'eq-cam', 'cam')] })).toBeUndefined()
		expect(roleStatus({ SAFETY_MONITOR: { equipmentId: 'eq-gone' } }, 'SAFETY_MONITOR', { devices: [], pending: {}, errors: {} })).toBe('unavailable')
	})

	test('connect all connects the station of a hosted safety monitor once', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 204 }))
		const state = newState([device('ws', false, 's1', 'weather', 'eq-ws')])

		await switchSetup(state, { SAFETY_MONITOR: { equipmentId: 'eq-ws' } }, true)

		expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual(['/api/connections/s1/devices/ws/connect'])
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

	test('a device that resolves to no equipment, or to one another present device holds, loses its equipment', () => {
		const state = newState([device('a'), device('b')])

		handleDeviceEvent(state, resolution('a', 'unresolved'))
		handleDeviceEvent(state, resolution('b', 'conflict', 'eq-b'))

		expect(state.devices).toEqual([device('a', false, 's1', 'camera', null), device('b', false, 's1', 'camera', null)])
		expect(state.devices.some((d) => 'equipmentId' in d)).toBeFalse()
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('unavailable')
	})

	test('a resolution of another connection is ignored', () => {
		const state = newState([device('a')])

		handleDeviceEvent(state, resolution('a', 'resolved', 'eq-x', 's2'))
		handleDeviceEvent(state, resolution('a', 'unresolved', undefined, 's2'))

		expect(state.devices).toEqual([device('a')])
	})

	test('a resolution received while the device list is fetched is replayed onto it', async () => {
		const response = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(response.promise)
		const state = newState([], 's0')

		watchServer(state, 's1')
		handleDeviceEvent(state, resolution('a', 'resolved', 'eq-new'))
		response.resolve(Response.json([device('a', false, 's1', 'camera', null)]))
		await Bun.sleep(0)

		expect(state.devices).toEqual([device('a', false, 's1', 'camera', 'eq-new')])
	})
})

describe('watching', () => {
	test('a stale device list response is dropped', async () => {
		const first = Promise.withResolvers<Response>()
		const second = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
		const state = newState([], 's0')

		watchServer(state, 's1')
		watchServer(state, 's2')
		second.resolve(Response.json([device('b', false, 's2')]))
		first.resolve(Response.json([device('a')]))
		await Bun.sleep(0)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices', '/api/connections/s2/devices'])
		expect(state.devices.map((d) => d.id)).toEqual(['b'])
		expect(state.loading).toBeFalse()
	})

	test('switching connection drops devices, requests, and errors without disconnecting', () => {
		fetchSpy.mockResolvedValue(Response.json([]))
		const state = newState([device('a')])
		state.pending.a = 'connect'
		state.errors.a = 'x'

		watchServer(state, undefined)

		expect(state.watched).toBeUndefined()
		expect(state.devices).toBeEmpty()
		expect(state.pending).toEqual({})
		expect(state.errors).toEqual({})
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	test('events of another connection are ignored', () => {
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
})

describe('switching a device', () => {
	test('connect stays pending until the server reports the new state', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a')])

		await switchDevice(state, 'a', true)
		expect(fetchSpy).toHaveBeenCalledWith('/api/connections/s1/devices/a/connect', { method: 'POST' })
		expect(state.pending.a).toBe('connect')

		await switchDevice(state, 'a', true)
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'a', connected: true, state: 'Ok' })
		expect(state.pending.a).toBeUndefined()
		expect(roleStatus({ MAIN_CAMERA: eq('a') }, 'MAIN_CAMERA', state)).toBe('connected')
	})

	test('a rejected request or a driver alert is an error', async () => {
		fetchSpy.mockResolvedValue(Response.json({ error: 'Device not found' }, { status: 404 }))
		const state = newState([device('a'), device('b')])

		await switchDevice(state, 'a', true)
		expect(state.pending.a).toBeUndefined()
		expect(state.errors.a).toBe('Device not found')

		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		await switchDevice(state, 'b', true)
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'b', connected: false, state: 'Alert' })
		expect(roleStatus({ GUIDE_CAMERA: eq('b') }, 'GUIDE_CAMERA', state)).toBe('error')
	})

	test('a disconnect of a device the server no longer has is not an error', async () => {
		fetchSpy.mockResolvedValue(Response.json({ error: 'Device not found' }, { status: 404 }))
		const state = newState([device('a', true)])

		await switchDevice(state, 'a', false)

		expect(state.pending.a).toBeUndefined()
		expect(state.errors.a).toBeUndefined()
	})

	test('a device not in the watched connection is never commanded', async () => {
		const state = newState([device('a')])

		await switchDevice(state, 'other', true)
		await switchDevice(state, 'a', false)

		expect(fetchSpy).not.toHaveBeenCalled()
	})

	test('a refresh without a watched connection does nothing', async () => {
		const state = newState([], '')
		state.watched = undefined

		await refreshDevices(state)

		expect(fetchSpy).not.toHaveBeenCalled()
	})
})

describe('switching a setup', () => {
	test('connects each assigned device once and skips the rest', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		// The camera a has a built-in ST4 port: another interface of the same equipment.
		const state = newState([device('a'), device('a-st4', false, 's1', 'guideOutput', 'eq-a', 'a'), device('b', true), device('c'), device('d', false, 's1', 'mount')])
		state.pending.d = 'connect'
		const setup = { MAIN_CAMERA: eq('a'), GUIDE_CAMERA: eq('b'), MOUNT: eq('d'), FOCUSER: eq('gone'), GUIDE_OUTPUT: eq('a') }

		await switchSetup(state, setup, true)

		expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(['/api/connections/s1/devices/a/connect', '/api/connections/s1/devices/a-st4/connect'])
		expect(state.pending.a).toBe('connect')
		expect(state.pending['a-st4']).toBe('connect')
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
		const state = newState([], 's0')

		watchServer(state, 's1')
		handleDeviceEvent(state, { type: 'device:updated', connectionId: 's1', id: 'a', connected: true, state: 'Ok' })
		handleDeviceEvent(state, { type: 'device:added', device: device('b') })
		// The list was computed before both events.
		response.resolve(Response.json([device('a'), device('c')]))
		await Bun.sleep(0)

		expect(state.devices).toEqual([device('a', true), device('c'), device('b')])
	})

	test('a close drops pending requests but keeps errors', async () => {
		fetchSpy.mockResolvedValue(new Response(null, { status: 202 }))
		const state = newState([device('a'), device('b')])
		state.errors.b = 'boom'
		await switchDevice(state, 'a', true)

		handleDeviceEvent(state, { type: 'connection:close', id: 's1', cause: 'requested' })

		expect(state.devices).toBeEmpty()
		expect(state.pending).toEqual({})
		expect(state.errors).toEqual({ b: 'boom' })
	})
})
