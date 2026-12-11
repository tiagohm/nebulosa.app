import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { ConnectionManager, createConnectionRoutes } from './connection'
import { type ConnectionDependent, connectionDependents, type ConnectionGuardSources, deviceDependents } from './connectionguard'
import type { DomeSlaving } from './domeslaving'
import type { FocusCompensation } from './focuscompensation'
import type { MeridianFlipMonitor } from './meridianflip'
import type { MountRemoteServer } from './mountremotecontrol'
import { type OperationDevice, OperationRegistry } from './operations'
import type { SafetyArm } from './safety'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0)) disposable[Symbol.dispose]()
})

async function openSimulator() {
	const directory = mkdtempSync(join(tmpdir(), 'nebulosa-guard-'))
	disposables.push({ [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }) })
	const manager = new ConnectionManager(directory)
	disposables.push(manager)
	const status = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(status.id)!
	const devices = manager.devices.list(client)
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const byType = (type: string): OperationDevice => ({ connectionId: status.id, deviceId: devices.find((device) => device.type === type)!.id })
	return { manager, status, client, devices, operations, byType }
}

interface Followers {
	readonly arms?: readonly SafetyArm[]
	readonly slavings?: readonly DomeSlaving[]
	readonly compensations?: readonly FocusCompensation[]
	readonly monitors?: readonly MeridianFlipMonitor[]
	readonly servers?: readonly MountRemoteServer[]
}

function sources({ manager, operations }: Awaited<ReturnType<typeof openSimulator>>, followers: Followers = {}): ConnectionGuardSources {
	return {
		devices: manager.devices,
		client: (id) => manager.client(id),
		operations,
		safety: { snapshot: () => ({ arms: followers.arms ?? [], restoring: [] }) },
		domeSlaving: { snapshot: () => ({ slavings: followers.slavings ?? [] }) },
		focusCompensation: { snapshot: () => ({ compensations: followers.compensations ?? [] }) },
		meridianFlip: { snapshot: () => ({ epoch: 'e', revision: 0, monitors: followers.monitors ?? [] }) },
		mountRemoteControl: { snapshot: () => ({ epoch: 'e', revision: 0, servers: followers.servers ?? [] }) },
		deviceName: (connectionId, deviceId) => manager.devices.get(manager.client(connectionId), deviceId)?.name,
	}
}

test('nothing depends on an idle connection, nor on one that is not open', async () => {
	const simulator = await openSimulator()
	expect(connectionDependents(simulator.status.id, sources(simulator))).toEqual([])
	expect(connectionDependents('closed', sources(simulator))).toEqual([])
})

test('running operations and reservations holding a device of the connection depend on it', async () => {
	const simulator = await openSimulator()
	const camera = simulator.byType('camera')
	const wheel = simulator.byType('wheel')
	const elsewhere: OperationDevice = { connectionId: 'other', deviceId: 'x' }
	simulator.operations.track('camera.capture', [camera, elsewhere], new Promise(() => {}))
	simulator.operations.track('mount.slew', [elsewhere], new Promise(() => {}))
	const device = simulator.manager.devices.get(simulator.client, wheel.deviceId)!
	const reserved = simulator.operations.arbiter.reserve({ id: 'wizard', kind: 'camera.flatWizard' }, [{ key: resourceKey(device), device }])
	expect(reserved.ok).toBeTrue()

	const name = (id: OperationDevice) => simulator.devices.find((d) => d.id === id.deviceId)!.name
	expect(connectionDependents(simulator.status.id, sources(simulator))).toEqual([
		{ kind: 'operation', activity: 'camera.capture', devices: [name(camera)] },
		{ kind: 'reservation', activity: 'camera.flatWizard', devices: [name(wheel)] },
	])
})

test('Safety arms and followers on a device of the connection depend on it', async () => {
	const simulator = await openSimulator()
	const { id } = simulator.status
	const mount = simulator.byType('mount')
	const dome = simulator.byType('dome')
	const focuser = simulator.byType('focuser')
	const camera = simulator.byType('camera')
	const monitor = simulator.byType('safetyMonitor')
	const name = (device: OperationDevice) => simulator.devices.find((d) => d.id === device.deviceId)!.name
	const arm = { armId: 'a', connectionId: id, anchor: mount, devices: { mount, cameras: [camera] }, sources: [{ type: 'safetyMonitor', ...monitor }] } as unknown as SafetyArm
	const slaving = { connectionId: id, deviceId: dome.deviceId, mount, cameras: [camera] } as unknown as DomeSlaving
	const compensation = { connectionId: id, deviceId: focuser.deviceId, request: { camera, source: { ...focuser, type: 'focuser' } } } as unknown as FocusCompensation
	const flip = { connectionId: id, deviceId: mount.deviceId } as unknown as MeridianFlipMonitor
	const remote = { connectionId: id, deviceId: mount.deviceId, protocol: 'lx200' } as unknown as MountRemoteServer
	const foreign = { connectionId: 'other', deviceId: mount.deviceId } as unknown as MeridianFlipMonitor

	const dependents = connectionDependents(id, sources(simulator, { arms: [arm], slavings: [slaving], compensations: [compensation], monitors: [flip, foreign], servers: [remote] }))
	expect(dependents).toEqual([
		{ kind: 'safety', devices: [name(mount), name(camera), name(monitor)] },
		{ kind: 'domeSlaving', devices: [name(dome), name(mount), name(camera)] },
		{ kind: 'focusCompensation', devices: [name(focuser), name(camera)] },
		{ kind: 'meridianFlipMonitor', devices: [name(mount)] },
		{ kind: 'mountRemoteControl', devices: [name(mount)] },
	] satisfies ConnectionDependent[])
})

test('a close is refused with its dependents unless forced', async () => {
	const simulator = await openSimulator()
	const { id } = simulator.status
	const dependents: ConnectionDependent[] = [{ kind: 'operation', activity: 'camera.capture', devices: ['Camera'] }]
	let listed: readonly ConnectionDependent[] = dependents
	const routes = createConnectionRoutes(
		simulator.manager,
		() => undefined,
		() => listed,
		() => [],
	)
	const close = (query = '') => Promise.resolve(routes['/api/connections/:id'].DELETE(Object.assign(new Request(`http://localhost/api/connections/${id}${query}`, { method: 'DELETE' }), { params: { id } }) as never))

	const refused = await close()
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'dependents', dependents })
	expect(simulator.manager.status(id)).toBeDefined()

	expect((await close('?force=true')).status).toBe(204)
	expect(simulator.manager.status(id)).toBeUndefined()

	listed = []
	await simulator.manager.connect({ type: 'SIMULATOR' })
	expect((await close()).status).toBe(204)
	expect((await close()).status).toBe(404)
})

test('what depends on the physical device of a device, and nothing on an unrelated one', async () => {
	const simulator = await openSimulator()
	const { id } = simulator.status
	const camera = simulator.byType('camera')
	const mount = simulator.byType('mount')
	const wheel = simulator.byType('wheel')
	const monitor = simulator.byType('safetyMonitor')
	const name = (device: OperationDevice) => simulator.devices.find((d) => d.id === device.deviceId)!.name
	simulator.operations.track('camera.capture', [camera], new Promise(() => {}))
	const device = simulator.manager.devices.get(simulator.client, wheel.deviceId)!
	expect(simulator.operations.arbiter.reserve({ id: 'wizard', kind: 'camera.flatWizard' }, [{ key: resourceKey(device), device }]).ok).toBeTrue()
	const arm = { armId: 'a', connectionId: id, anchor: mount, devices: { mount, cameras: [] }, sources: [{ type: 'safetyMonitor', ...monitor }] } as unknown as SafetyArm
	const flip = { connectionId: id, deviceId: mount.deviceId } as unknown as MeridianFlipMonitor
	const guarded = sources(simulator, { arms: [arm], monitors: [flip] })

	expect(deviceDependents(id, camera.deviceId, guarded)).toEqual([{ kind: 'operation', activity: 'camera.capture', devices: [name(camera)] }])
	expect(deviceDependents(id, wheel.deviceId, guarded)).toEqual([{ kind: 'reservation', activity: 'camera.flatWizard', devices: [name(wheel)] }])
	expect(deviceDependents(id, mount.deviceId, guarded)).toEqual([
		{ kind: 'safety', devices: [name(mount)] },
		{ kind: 'meridianFlipMonitor', devices: [name(mount)] },
	])
	expect(deviceDependents(id, simulator.byType('focuser').deviceId, guarded)).toEqual([])
	expect(deviceDependents('closed', camera.deviceId, guarded)).toEqual([])
})

test('a device on another connection claiming the same equipment shares its dependents', async () => {
	const simulator = await openSimulator()
	const { id } = simulator.status
	const mount = simulator.byType('mount')
	const arm = { armId: 'a', connectionId: id, anchor: mount, devices: { mount, cameras: [] }, sources: [] } as unknown as SafetyArm
	const guarded: ConnectionGuardSources = {
		...sources(simulator, { arms: [arm] }),
		claimedEquipment: (connectionId, deviceId) => (deviceId === mount.deviceId || connectionId === 'other' ? 'equipment-mount' : undefined),
		holderConnection: () => id,
		client: (connectionId) => simulator.manager.client(connectionId === 'other' ? id : connectionId),
	}
	// The duplicate is the same simulator seen through another connection id.
	expect(deviceDependents('other', mount.deviceId, guarded).map((dependent) => dependent.kind)).toEqual(['safety'])
})

test('a device disconnection is refused with its dependents unless forced', async () => {
	const simulator = await openSimulator()
	const { id } = simulator.status
	const camera = simulator.byType('camera')
	const dependents: ConnectionDependent[] = [{ kind: 'safety', devices: ['Camera'] }]
	const routes = createConnectionRoutes(
		simulator.manager,
		() => undefined,
		() => [],
		() => dependents,
	)
	const disconnect = (query = '') => Promise.resolve(routes['/api/connections/:id/devices/:deviceId/disconnect'].POST(Object.assign(new Request(`http://localhost/api/connections/${id}/devices/${camera.deviceId}/disconnect${query}`, { method: 'POST' }), { params: { id, deviceId: camera.deviceId } }) as never))

	const refused = await disconnect()
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'dependents', dependents })
	expect((await disconnect('?force=true')).status).toBe(202)
})
