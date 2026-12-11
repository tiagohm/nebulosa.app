import { describe, expect, test } from 'bun:test'
import type { DeviceSummary } from 'api'
import type { EquipmentSetup } from '../equipment/roles'
import { cameraOperationContext } from './cameracontext'

// Returns a connected device of a watched connection, conn unless told otherwise, resolved to the equipment eq-<id> unless
// told otherwise (none when null).
function device(id: string, type: DeviceSummary['type'], equipmentId: string | null = `eq-${id}`, connectionId = 'conn'): DeviceSummary {
	return { id, type, name: id, connected: true, connectionId, hardwareId: id, interfaces: [], driver: { executable: '', version: '' }, ...(equipmentId !== null && { equipmentId }) }
}

// Reference of a device of the connection conn.
function ref(deviceId: string) {
	return { connectionId: 'conn', deviceId }
}

const RUNTIME = { watched: ['conn'], devices: [device('main', 'camera'), device('guide', 'camera'), device('spare', 'camera'), device('focuser', 'focuser'), device('mount', 'mount'), device('wheel', 'wheel'), device('st4', 'guideOutput')], pending: {}, errors: {} }

const SETUP: EquipmentSetup = { MAIN_CAMERA: { equipmentId: 'eq-main' }, GUIDE_CAMERA: { equipmentId: 'eq-guide' }, FOCUSER: { equipmentId: 'eq-focuser' }, MOUNT: { equipmentId: 'eq-mount' }, FILTER_WHEEL: { equipmentId: 'eq-wheel' }, GUIDE_OUTPUT: { equipmentId: 'eq-st4' } }

// Active profile with its equipment setup.
const PROFILE = { equipment: SETUP }

// Returns the camera tab of a camera.
function tab(deviceId: string, connectionId = 'conn') {
	return { source: { kind: 'camera', connectionId, deviceId } } as const
}

describe('camera operation context', () => {
	test('a document that is not a camera tab has none', () => {
		expect(cameraOperationContext({ source: { kind: 'file', path: '/m42.fits' } }, PROFILE, RUNTIME)).toBeUndefined()
		expect(cameraOperationContext(undefined, PROFILE, RUNTIME)).toBeUndefined()
	})

	test('the Main Camera gets the focuser and the mount of the setup and snoops its devices', () => {
		const context = cameraOperationContext(tab('main'), PROFILE, RUNTIME)!
		expect(context.camera).toEqual({ connectionId: 'conn', deviceId: 'main' })
		expect(context.device).toMatchObject({ device: { id: 'main' }, serverId: 'conn', status: 'connected' })
		expect(context.settings).toEqual({ equipmentId: 'eq-main' })
		expect(context.role).toBe('MAIN_CAMERA')
		expect(context.focuser).toMatchObject({ device: { id: 'focuser' }, serverId: 'conn', status: 'connected' })
		expect(context.mount).toMatchObject({ device: { id: 'mount' }, status: 'connected' })
		expect(context.snoop).toEqual({ mount: ref('mount'), focuser: ref('focuser'), wheel: ref('wheel'), rotator: undefined })
		expect(context.guideOutput).toBeUndefined()
	})

	test('the Guide Camera shares the mount and gets the guide output, but none of what the Main Camera looks through', () => {
		const context = cameraOperationContext(tab('guide'), PROFILE, RUNTIME)!
		expect(context.role).toBe('GUIDE_CAMERA')
		expect(context.focuser).toBeUndefined()
		expect(context.wheel).toBeUndefined()
		expect(context.flatPanel).toBeUndefined()
		expect(context.cover).toBeUndefined()
		expect(context.guideOutput).toMatchObject({ device: { id: 'st4' }, serverId: 'conn', status: 'connected' })
		expect(context.mount.status).toBe('connected')
		expect(context.snoop).toEqual({ mount: ref('mount') })
	})

	test('a camera without a role has no focuser, snoops nothing, and still reaches the mount of its connection', () => {
		const context = cameraOperationContext(tab('spare'), PROFILE, RUNTIME)!
		expect(context.settings).toEqual({ equipmentId: 'eq-spare' })
		expect(context.role).toBeUndefined()
		expect(context.focuser).toBeUndefined()
		expect(context.snoop).toEqual({})
		expect(context.guideOutput).toBeUndefined()
		expect(context.mount).toMatchObject({ device: { id: 'mount' }, status: 'connected' })
	})

	test('the Main Camera gets the wheel and the flat panel of the setup, an unassigned one reported as such, and a camera without a role gets neither', () => {
		const panelRuntime = { ...RUNTIME, devices: [...RUNTIME.devices, device('panel', 'flatPanel')] }
		const main = cameraOperationContext(tab('main'), { equipment: { ...SETUP, FLAT_PANEL: { equipmentId: 'eq-panel' } } }, panelRuntime)!
		expect(main.wheel).toMatchObject({ device: { id: 'wheel' }, status: 'connected' })
		expect(main.flatPanel).toMatchObject({ device: { id: 'panel' }, status: 'connected' })
		expect(main.cover).toEqual({ device: undefined, serverId: undefined, status: 'notSelected' })
		expect(cameraOperationContext(tab('main'), PROFILE, RUNTIME)!.flatPanel).toEqual({ device: undefined, serverId: undefined, status: 'notSelected' })

		const spare = cameraOperationContext(tab('spare'), PROFILE, RUNTIME)!
		expect(spare.wheel).toBeUndefined()
		expect(spare.flatPanel).toBeUndefined()
		expect(spare.cover).toBeUndefined()
	})

	test('a missing mount or guide output assignment is reported, never replaced by another connected device', () => {
		const { MOUNT: _, GUIDE_OUTPUT: __, ...setup } = SETUP
		expect(cameraOperationContext(tab('main'), { equipment: setup }, RUNTIME)!.mount).toEqual({ device: undefined, serverId: undefined, status: 'notSelected' })
		expect(cameraOperationContext(tab('guide'), { equipment: setup }, RUNTIME)!.guideOutput).toEqual({ device: undefined, serverId: undefined, status: 'notSelected' })
	})

	test('every role resolves on whatever watched connection its device is, each with its own server', () => {
		const runtime = { ...RUNTIME, watched: ['conn', 'obs'], devices: [...RUNTIME.devices.filter((d) => d.id !== 'main' && d.id !== 'mount'), device('main', 'camera', 'eq-main', 'obs'), device('mount', 'mount', 'eq-mount', 'obs')] }
		const context = cameraOperationContext(tab('main', 'obs'), PROFILE, runtime)!
		expect(context.role).toBe('MAIN_CAMERA')
		expect(context.settings).toEqual({ equipmentId: 'eq-main' })
		expect(context.device).toMatchObject({ device: { id: 'main' }, serverId: 'obs', status: 'connected' })
		expect(context.mount).toMatchObject({ device: { id: 'mount' }, serverId: 'obs', status: 'connected' })
		expect(context.focuser).toMatchObject({ device: { id: 'focuser' }, serverId: 'conn', status: 'connected' })
		expect(context.snoop).toEqual({ mount: { connectionId: 'obs', deviceId: 'mount' }, focuser: ref('focuser'), wheel: ref('wheel'), rotator: undefined })

		// The Guide Camera on the first connection reaches the mount on the second.
		expect(cameraOperationContext(tab('guide'), PROFILE, runtime)!.mount).toMatchObject({ device: { id: 'mount' }, serverId: 'obs', status: 'connected' })
	})

	test('a camera of a connection not watched has no role and no reachable mount', () => {
		const context = cameraOperationContext(tab('main', 'other'), PROFILE, RUNTIME)!
		expect(context.role).toBeUndefined()
		expect(context.focuser).toBeUndefined()
		expect(context.settings).toBeUndefined()
		expect(context.device).toEqual({ status: 'unavailable' })
		expect(context.mount).toEqual({ status: 'unavailable' })
	})

	test('the camera reports its own state, such as a disconnection in progress', () => {
		const context = cameraOperationContext(tab('guide'), PROFILE, { ...RUNTIME, pending: { 'conn:guide': 'disconnect' } })!
		expect(context.device).toMatchObject({ device: { id: 'guide' }, status: 'disconnecting' })
	})

	test('a camera resolved to no equipment yet has no role and no forms', () => {
		const runtime = { ...RUNTIME, devices: [...RUNTIME.devices.filter((d) => d.id !== 'main'), device('main', 'camera', null)] }
		const context = cameraOperationContext(tab('main'), PROFILE, runtime)!
		expect(context.device).toMatchObject({ device: { id: 'main' }, status: 'connected' })
		expect(context.settings).toBeUndefined()
		expect(context.role).toBeUndefined()
	})

	test('the built-in wheel of the Main Camera is the wheel interface of the camera equipment', () => {
		const runtime = { ...RUNTIME, devices: [...RUNTIME.devices, device('main-wheel', 'wheel', 'eq-main')] }
		const context = cameraOperationContext(tab('main'), { equipment: { ...SETUP, FILTER_WHEEL: { equipmentId: 'eq-main' } } }, runtime)!
		expect(context.role).toBe('MAIN_CAMERA')
		expect(context.device).toMatchObject({ device: { id: 'main' } })
		expect(context.wheel).toMatchObject({ device: { id: 'main-wheel' }, status: 'connected' })
		expect(context.snoop.wheel).toEqual(ref('main-wheel'))
	})
})
