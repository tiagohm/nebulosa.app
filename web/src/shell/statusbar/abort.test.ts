import { describe, expect, test } from 'bun:test'
import type { CameraCapabilities, DeviceSummary, FocuserState, MountState, OperationRecord } from 'api'
import type { CaptureRuntime } from '../../camera/capture'
import { newControlRuntime } from '../../equipment-control/control'
import { domeSlavingKey } from '../../equipment-control/domeslaving'
import { newProfile } from '../../profile/profile'
import type { Profile } from '../../profile/schema'
import { abortOperation, abortProfileMount, type MountAbortStores, type OperationAbortStores } from './abort'
import { MOUNT_MOTION_ID } from './selectors'

function mount(id: string, connectionId: string): DeviceSummary {
	return { id, type: 'mount', name: `Mount ${id}`, connected: true, connectionId, hardwareId: id, interfaces: ['mount'], driver: { executable: '', version: '' }, equipmentId: `eq-${id}` }
}

function slewing(id: string, connectionId: string, patch: Partial<MountState> = {}) {
	return { id, connectionId, connected: true, canAbort: true, slewing: true, moving: false, parking: false, homing: false, ...patch } as MountState
}

// Profile A works with server A and its mount m1, which is slewing; profile B works with server B.
function stores() {
	const a: Profile = { ...newProfile('A'), connectionIds: ['saved-a'], equipment: { MOUNT: { equipmentId: 'eq-m1' } } }
	const b: Profile = { ...newProfile('B'), connectionIds: ['saved-b'], equipment: { MOUNT: { equipmentId: 'eq-m2' } } }
	const control = newControlRuntime()
	control.watched = ['A']
	control.states.mount.m1 = slewing('m1', 'A')

	return {
		connections: {
			connections: [
				{ id: 'saved-a', name: 'A', type: 'INDI', host: 'a.local', port: 7624 },
				{ id: 'saved-b', name: 'B', type: 'INDI', host: 'b.local', port: 7624 },
			],
			servers: [
				{ id: 'A', type: 'INDI', host: 'a.local', port: 7624 },
				{ id: 'B', type: 'INDI', host: 'b.local', port: 7624 },
			],
		},
		profiles: { profiles: [a, b], activeId: a.id },
		devices: { watched: ['A'], devices: [mount('m1', 'A')] },
		control,
		operations: { operations: {} },
		notifications: { server: 'online' },
	} satisfies MountAbortStores
}

function recorder(status = 204, body?: object) {
	const calls: { url: string; method?: string }[] = []
	const request = ((url: string, init?: RequestInit) => {
		calls.push({ url, method: init?.method })
		return Promise.resolve(body ? Response.json(body, { status }) : new Response(null, { status }))
	}) as typeof fetch
	return { calls, request }
}

describe('abort of the profile mount', () => {
	test('stops exactly the mount of the active profile on its connection', async () => {
		const { calls, request } = recorder()
		expect(await abortProfileMount(stores(), request)).toBe(true)
		expect(calls).toEqual([{ url: '/api/connections/A/mounts/m1/stop', method: 'POST' }])
	})

	test('stops the mount on whichever connection of the active profile it is', async () => {
		const state = stores()
		state.profiles.profiles[0].connectionIds = ['saved-b', 'saved-a']
		state.devices.watched = ['B', 'A']
		state.control.watched = ['B', 'A']
		const { calls, request } = recorder()
		expect(await abortProfileMount(state, request)).toBe(true)
		expect(calls).toEqual([{ url: '/api/connections/A/mounts/m1/stop', method: 'POST' }])
	})

	test('sends nothing while the device store tracks other connections than the profile uses', async () => {
		const state = stores()
		state.profiles.profiles[0].connectionIds = ['saved-b', 'saved-a']
		state.control.watched = ['B', 'A']
		const { calls, request } = recorder()
		expect(await abortProfileMount(state, request)).toBe(false)
		expect(calls).toEqual([])
	})

	test('sends nothing after a profile switch that happened after the button rendered', async () => {
		const state = stores()
		state.profiles.activeId = state.profiles.profiles[1].id
		const { calls, request } = recorder()
		expect(await abortProfileMount(state, request)).toBe(false)
		expect(calls).toEqual([])
	})

	test('sends nothing after the mount role was unassigned or the mount stopped', async () => {
		const unassigned = stores()
		unassigned.profiles.profiles[0].equipment = {}
		const stopped = stores()
		stopped.control.states.mount.m1 = slewing('m1', 'A', { slewing: false })
		const { calls, request } = recorder()
		expect(await abortProfileMount(unassigned, request)).toBe(false)
		expect(await abortProfileMount(stopped, request)).toBe(false)
		expect(calls).toEqual([])
	})

	test('sends nothing while the event socket is offline', async () => {
		const state = { ...stores(), notifications: { server: 'offline' as const } }
		const { calls, request } = recorder()
		expect(await abortProfileMount(state, request)).toBe(false)
		expect(calls).toEqual([])
	})

	test('records a refused stop on the mount', async () => {
		const state = stores()
		const { request } = recorder(409, { error: 'The mount did not stop' })
		expect(await abortProfileMount(state, request)).toBe(false)
		expect(state.control.errors.m1).toBe('The mount did not stop')
	})
})

describe('abort of an operation', () => {
	function operationStores(): OperationAbortStores {
		const tool = (sessions: object = {}) => ({ sessions, details: {}, pending: {}, errors: {} }) as never
		const running = (operationId: string, kind: OperationRecord['kind'], deviceId: string, connectionId = 'A'): OperationRecord => ({ operationId, kind, devices: [{ connectionId, deviceId }], state: 'running', startedAt: 0 })
		const control = stores().control
		control.states.focuser.f1 = { id: 'f1', connectionId: 'A', connected: true, canAbort: true } as FocuserState
		control.states.camera.c3 = { id: 'c3', connectionId: 'A', connected: true } as CameraCapabilities
		const session = { sessionId: 's', operationId: 'tppa', camera: { connectionId: 'A', deviceId: 'c1' } }
		const ipolar = { sessionId: 'i', operationId: 'ipolar', camera: { connectionId: 'A', deviceId: 'c2' } }

		return {
			...stores(),
			control,
			operations: {
				operations: {
					slew: running('slew', 'mount.slew', 'm1'),
					focus: running('focus', 'focuser.move', 'f1'),
					capture: running('capture', 'camera.capture', 'c1'),
					tppa: running('tppa', 'mount.tppa', 'c1'),
					ipolar: running('ipolar', 'camera.ipolar', 'c2'),
					wheel: running('wheel', 'wheel.move', 'w1'),
					cool: running('cool', 'camera.cool', 'c3'),
					flats: running('flats', 'camera.matchedFlats', 'c4'),
					slaving: running('slaving', 'dome.slaving', 'd1'),
					other: running('other', 'focuser.move', 'f1', 'B'),
				},
			},
			captures: { sessions: { 'A:c1': { operationId: 'capture', connectionId: 'A', deviceId: 'c1' } }, pending: {}, errors: {} } as unknown as CaptureRuntime,
			guiding: tool(),
			autoFocus: tool(),
			tppa: tool({ 'A:c1': session }),
			ipolar: tool({ 'A:c2': ipolar }),
			darv: tool(),
			flatWizard: tool(),
			matchedFlats: tool({ 'A:c4': { sessionId: 'm', operationId: 'flats', camera: { connectionId: 'A', deviceId: 'c4' } } }),
			darkLibraryWizard: tool(),
			sensorCharacterization: tool(),
			targetCentering: tool(),
			mountPointing: tool(),
			domeSlaving: { slavings: { [domeSlavingKey('A', 'd1')]: {} }, pending: {}, errors: {} } as never,
		}
	}

	test('each operation is interrupted through its own command, and only it', async () => {
		for (const [id, url] of [
			['slew', '/api/connections/A/mounts/m1/stop'],
			['focus', '/api/connections/A/focusers/f1/stop'],
			['capture', '/api/connections/A/cameras/c1/capture/stop'],
			['tppa', '/api/tppa/s/stop'],
			['ipolar', '/api/ipolar/i/stop'],
			['cool', '/api/connections/A/cameras/c3/cooling/stop'],
			['flats', '/api/matched-flats/m/stop'],
			['slaving', '/api/connections/A/domes/d1/slaving/disable'],
		] as const) {
			const { calls, request } = recorder()
			expect(await abortOperation(id, operationStores(), request)).toBe(true)
			expect(calls.map((call) => call.url)).toEqual([url])
		}
	})

	test('a capture aborts its exposure when the camera can', async () => {
		const state = operationStores()
		state.control.states.camera.c1 = { id: 'c1', connectionId: 'A', canAbort: true } as CameraCapabilities
		const { calls, request } = recorder()
		await abortOperation('capture', state, request)
		expect(calls.map((call) => call.url)).toEqual(['/api/connections/A/cameras/c1/capture/abort'])
	})

	test('sends nothing for an operation that ended, cannot be interrupted, or belongs to another connection', async () => {
		const state = operationStores()
		state.operations.operations.focus = { ...state.operations.operations.focus, state: 'succeeded' }
		const { calls, request } = recorder()
		expect(await abortOperation('focus', state, request)).toBe(false)
		expect(await abortOperation('wheel', state, request)).toBe(false)
		expect(await abortOperation('other', state, request)).toBe(false)
		expect(await abortOperation('unknown', state, request)).toBe(false)
		expect(calls).toEqual([])
	})

	test('a refused interruption shows as a failure of the device', async () => {
		const state = operationStores()
		const { request } = recorder(409, { error: 'The capture cannot stop' })
		expect(await abortOperation('capture', state, request)).toBe(false)
		expect(state.control.errors.c1).toBe('The capture cannot stop')
	})

	test('a motion no operation holds stops the mount of the profile', async () => {
		const { calls, request } = recorder()
		const state = operationStores()
		state.operations.operations = {}
		expect(await abortOperation(MOUNT_MOTION_ID, state, request)).toBe(true)
		expect(calls).toEqual([{ url: '/api/connections/A/mounts/m1/stop', method: 'POST' }])
	})
})
