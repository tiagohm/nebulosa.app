import { afterEach, expect, test } from 'bun:test'
import type { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import type { OperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { CameraCooling } from './cameracooling'
import { CameraCommands } from './cameras'
import { ConnectionManager } from './connection'
import { CoverCommands } from './covers'
import { DomeCommands } from './domes'
import type { EnclosureDeclaration } from './equipment'
import { IndiPropertyService } from './indi'
import { MountCommands } from './mounts'
import { OperationRegistry } from './operations'
import { type SafetyArm, type SafetyEquipment, type SafetyEvent, SafetyInterlocks, type SafetyPolicy, SafetyService, type SafetyTransition } from './safety'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 60000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

// Policy of the tests: short delays, every action but the warm-up.
const POLICY: SafetyPolicy = { unsafeDelay: 0.2, safeDelay: 0.5, parkMount: true, closeCover: true, closeEnclosure: true, parkDome: true }

let tokens = 0
const token = () => `token-${tokens++}`

// Simulator connection with its mount, dome, cover, camera, and safety monitor connected, the services a shutdown
// commands, and Safety over them.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)! as ClientSimulator
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const resolve = (connectionId: string) => manager.client(connectionId)
	// The equipment of each device is the device itself, and the dome declares the roof a test sets over the mount.
	const enclosure: { roof?: EnclosureDeclaration; domeId?: string } = {}
	const equipment: SafetyEquipment = {
		equipmentOf: (device) => device.id,
		enclosureOf: (equipmentId) => (equipmentId === enclosure.domeId ? enclosure.roof : undefined),
		domesCovering: (equipmentId) => (enclosure.domeId !== undefined && enclosure.roof?.mounts.includes(equipmentId) ? [enclosure.domeId] : []),
		presentInterface: (equipmentId) => ({ connectionId: id, deviceId: equipmentId }),
	}
	const interlocks = new SafetyInterlocks(manager.devices, resolve, equipment)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
		undefined,
		undefined,
		interlocks,
	)
	const domes = new DomeCommands(manager.devices, resolve, operations, () => {}, undefined, interlocks)
	const indi = new IndiPropertyService(manager.devices, resolve, operations, () => {}, undefined, undefined, interlocks)
	const covers = new CoverCommands(manager.devices, resolve, operations)
	const cameras = new CameraCommands(manager.devices, resolve, operations)
	const cooling = new CameraCooling(manager.devices, resolve, operations, cameras.commander)
	disposables.push(mounts, domes, covers, cameras, cooling, indi)
	const events: SafetyEvent[] = []
	const guiding = { snapshot: () => ({ sessions: [] }), stop: () => Promise.resolve(new Response(null, { status: 204 })) }
	const safety = new SafetyService(manager.devices, resolve, operations, { mounts, domes, covers, cooling, guiding }, interlocks, (event) => events.push(event), { tickInterval: 50, preemptTimeout: 10000, preemptInterval: 20 })
	disposables.push(safety)
	interlocks.bind(safety)
	manager.listen((event) => safety.consume(event))

	const listed = manager.devices.list(client)
	const idOf = (type: string) => listed.find((device) => device.type === type)!.id
	const [mountId, domeId, coverId, cameraId, monitorId] = [idOf('mount'), idOf('dome'), idOf('cover'), idOf('camera'), idOf('safetyMonitor')]
	enclosure.domeId = domeId
	// Declares the dome a roll-off roof over the mount.
	const declareRoof = () => (enclosure.roof = { kind: 'rollOffRoof', mounts: [mountId] })
	for (const deviceId of [mountId, domeId, coverId, cameraId, monitorId]) manager.devices.switch(client, deviceId, true)
	const mount = manager.devices.mount(client, mountId)!
	const dome = manager.devices.device(client, 'dome', domeId)!
	const cover = manager.devices.device(client, 'cover', coverId)!
	const camera = manager.devices.camera(client, cameraId)!
	const monitor = manager.devices.device(client, 'safetyMonitor', monitorId)!
	await waitUntil(() => [mount, dome, cover, camera, monitor].every((device) => device.connected && operations.available(device)) && dome.hasShutter && cover.canPark)

	// Sets the condition of the simulated monitor.
	const condition = (value: 'SAFE' | 'UNSAFE') => client.sendSwitch({ device: monitor.name, name: 'SIMULATOR_SAFETY', elements: { [value]: true } })
	condition('SAFE')
	await waitUntil(() => monitor.safe)

	// Latest published arm, and the transitions so far.
	const arm = () => events.findLast((event): event is Extract<SafetyEvent, { type: 'safety:updated' }> => event.type === 'safety:updated')?.arm
	const transitions = () => events.flatMap((event) => (event.type === 'safety:transition' ? [event.transition] : []))

	// Opens the observatory: the mount unparked and tracking, the dome unparked with its shutter open, the cover open.
	async function open() {
		if (mount.parked) expect(await finished(mounts.admitUnpark(id, mountId, { token: token() }))).toBe('succeeded')
		expect(await mounts.applyTracking(id, mountId, { enabled: true })).toEqual({ ok: true })
		if (dome.parked) expect(await finished(domes.admitUnpark(id, domeId, { token: token() }))).toBe('succeeded')
		if (dome.shutterState !== 'OPEN') expect(await finished(domes.admitShutter(id, domeId, { token: token(), open: true }))).toBe('succeeded')
		if (cover.parked) expect(await finished(covers.admitOpen(id, coverId, { token: token() }))).toBe('succeeded')
		await waitUntil(() => [mount, dome, cover].every((device) => operations.available(device)))
	}

	const devices = { mount: { connectionId: id, deviceId: mountId }, dome: { connectionId: id, deviceId: domeId }, cover: { connectionId: id, deviceId: coverId }, cameras: [{ connectionId: id, deviceId: cameraId }] }
	return { id, client, operations, mounts, domes, indi, safety, events, mount, dome, cover, camera, monitor, monitorId, condition, arm, transitions, open, devices, declareRoof }
}

// Resolves the final state of an admitted command.
async function finished(admitted: { readonly ok: boolean; readonly admission?: { readonly finished: Promise<{ readonly state: string }> } }) {
	if (!admitted.ok || !admitted.admission) return 'refused'
	return (await admitted.admission.finished).state
}

// Kinds of the transitions.
function kinds(transitions: readonly SafetyTransition[]) {
	return transitions.map((transition) => transition.kind)
}

test('an unsafe monitor shuts the observatory down in order once the unsafe delay elapsed', async () => {
	const { id, safety, mount, dome, cover, monitorId, condition, arm, transitions, open, devices } = await setup()
	await open()

	expect(safety.arm(id, monitorId, { ...devices, policy: POLICY }).status).toBe(200)
	expect(arm()).toMatchObject({ state: 'safe', safe: true, available: true, episode: 0, steps: [] })

	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(arm()?.steps.map(({ kind, state }) => [kind, state])).toEqual([
		['preempt', 'done'],
		['stopTracking', 'done'],
		['parkMount', 'done'],
		['closeCover', 'done'],
		['stopSlaving', 'unneeded'],
		['closeEnclosure', 'done'],
		['parkDome', 'done'],
	])
	expect([mount.parked, mount.tracking, cover.parked, dome.shutterState, dome.parked]).toEqual([true, false, true, 'CLOSED', true])

	// Safe again, the observatory recovers, then is safe, and nothing reopens.
	condition('SAFE')
	await waitUntil(() => arm()?.state === 'recovering')
	await waitUntil(() => arm()?.state === 'safe')
	expect(kinds(transitions())).toEqual(['unsafe', 'completed', 'safe'])
	expect([mount.parked, dome.shutterState]).toEqual([true, 'CLOSED'])
}, 180000)

test('the shutdown takes the devices back from a capture and from a tool holding a reservation', async () => {
	const { id, operations, safety, mount, camera, monitorId, condition, transitions, open, devices } = await setup()
	await open()

	// A capture of the camera, held until cancelled.
	const capture = operations.coordinator.start('test.capture', [{ key: resourceKey(camera), device: camera }], ({ signal }) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		signal.addEventListener('abort', () => resolve({ ok: true, value: undefined }))
		return promise
	})
	// A tool holding the mount under its reservation, which it gives back once its work is cancelled.
	const owner = { id: 'tool', kind: 'test' }
	const reserved = operations.arbiter.reserve(owner, [{ key: resourceKey(mount), device: mount }])
	if (!reserved.ok) throw new Error('not reserved')
	const tool = operations.coordinator.reservedScope(reserved.reservation).start('test.tool', [{ key: resourceKey(mount), device: mount }], ({ signal }) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		signal.addEventListener('abort', () => resolve({ ok: true, value: undefined }))
		return promise
	})
	void tool.result.then(() => reserved.reservation.release())

	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(capture.signal.aborted).toBeTrue()
	expect(tool.signal.aborted).toBeTrue()
	expect(mount.parked).toBeTrue()
	expect(operations.available(mount)).toBeTrue()
}, 180000)

test('a roll-off roof stays open over a mount that is not parked, and the shutdown is incomplete', async () => {
	const { id, safety, dome, monitorId, condition, arm, transitions, open, devices, declareRoof } = await setup()
	await open()
	declareRoof()

	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, parkMount: false, closeCover: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete') || kinds(transitions()).includes('completed'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete'])
	expect(arm()?.steps.find((step) => step.kind === 'closeEnclosure')).toMatchObject({ state: 'skipped', reason: expect.stringContaining('parked') })
	expect(arm()?.steps.some((step) => step.kind === 'parkDome')).toBeFalse()
	expect(transitions().at(-1)?.steps).toEqual([expect.objectContaining({ kind: 'closeEnclosure', state: 'skipped' })])
	expect(dome.shutterState).toBe('OPEN')
}, 180000)

test('a guarded device that is disconnected skips its steps, saying so, and leaves the shutdown incomplete', async () => {
	const { id, client, safety, mount, cover, monitorId, condition, arm, transitions, open, devices } = await setup()
	await open()
	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => !cover.connected)

	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete'])
	expect(arm()?.steps.map(({ kind, state, reason }) => [kind, state, reason])).toEqual([
		['preempt', 'done', undefined],
		['stopTracking', 'done', undefined],
		['parkMount', 'done', undefined],
		['closeCover', 'skipped', 'The cover is disconnected'],
	])
	expect(mount.parked).toBeTrue()
}, 180000)

test('a disconnected monitor reads unsafe, disarming stops watching, and arming is idempotent', async () => {
	const { id, client, safety, monitor, monitorId, arm, transitions, devices } = await setup()
	const policy = { ...POLICY, unsafeDelay: 3600 }

	const first = (await safety.arm(id, monitorId, { ...devices, policy }).json()) as SafetyArm
	const again = (await safety.arm(id, monitorId, { ...devices, policy }).json()) as SafetyArm
	expect(again.armId).toBe(first.armId)

	client.sendSwitch({ device: monitor.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => arm()?.available === false)
	expect(arm()).toMatchObject({ state: 'unsafePending', safe: false })
	expect(kinds(transitions())).toEqual(['unavailable'])

	expect(safety.disarm(id, monitorId).status).toBe(204)
	expect(safety.snapshot().arms).toEqual([])
	expect(safety.updatePolicy(id, monitorId, { policy, expectedRevision: 1 }).status).toBe(404)
}, 60000)

test('an armed monitor refuses opening its dome while unsafe, never closing it, and nothing once disarmed', async () => {
	const { id, domes, safety, dome, monitorId, condition, arm, devices } = await setup()
	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, unsafeDelay: 3600 } })
	if (dome.parked) expect(await finished(domes.admitUnpark(id, dome.id, { token: token() }))).toBe('succeeded')

	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')
	expect(domes.admitShutter(id, dome.id, { token: token(), open: true })).toMatchObject({ ok: false, status: 409, code: 'unsafe' })
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: false }))).toBe('succeeded')

	condition('SAFE')
	await waitUntil(() => arm()?.state === 'safe')
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: true }))).toBe('succeeded')

	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')
	safety.disarm(id, monitorId)
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: false }))).toBe('succeeded')
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: true }))).toBe('succeeded')
}, 120000)

test('a declared roll-off roof moves only over a parked mount, and the mount unparks only under it open, with Safety disarmed', async () => {
	const { id, mounts, domes, mount, dome, operations, declareRoof } = await setup()
	if (!mount.parked) expect(await finished(mounts.admitPark(id, mount.id, { token: token() }))).toBe('succeeded')
	if (dome.parked) expect(await finished(domes.admitUnpark(id, dome.id, { token: token() }))).toBe('succeeded')
	if (dome.shutterState !== 'CLOSED') expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: false }))).toBe('succeeded')
	declareRoof()

	expect(mounts.admitUnpark(id, mount.id, { token: token() })).toMatchObject({ ok: false, status: 409, code: 'unsafe', error: `${mount.name} unparks only under an open roll-off roof` })
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: true }))).toBe('succeeded')
	expect(await finished(mounts.admitUnpark(id, mount.id, { token: token() }))).toBe('succeeded')
	await waitUntil(() => !mount.parked && operations.available(mount))

	expect(domes.admitShutter(id, dome.id, { token: token(), open: false })).toMatchObject({ ok: false, status: 409, code: 'unsafe', error: `A roll-off roof moves only over parked mounts: ${mount.name} is not parked` })
	expect(domes.admitPark(id, dome.id, { token: token() })).toMatchObject({ ok: false, status: 409, code: 'unsafe' })

	// A caller holding the roof under its reservation is held to it too.
	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [{ key: resourceKey(dome), device: dome }])
	if (!reserved.ok) throw new Error('not reserved')
	expect(domes.admitShutter(id, dome.id, { token: token(), open: false }, { reservation: reserved.reservation })).toMatchObject({ ok: false, status: 409, code: 'unsafe' })
	reserved.reservation.release()

	expect(await finished(mounts.admitPark(id, mount.id, { token: token() }))).toBe('succeeded')
	await waitUntil(() => mount.parked && operations.available(mount))
	expect(await finished(domes.admitShutter(id, dome.id, { token: token(), open: false }))).toBe('succeeded')
}, 120000)

test('a shutdown parks the mount, then closes the declared roll-off roof over it, and never parks the roof', async () => {
	const { id, safety, mount, dome, monitorId, condition, transitions, open, devices, arm, declareRoof } = await setup()
	await open()
	declareRoof()

	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, closeCover: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete') || kinds(transitions()).includes('completed'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(arm()?.steps.some((step) => step.kind === 'parkDome')).toBeFalse()
	expect(mount.parked).toBeTrue()
	expect(dome.shutterState).toBe('CLOSED')
}, 180000)

test('a written INDI vector that opens a guarded dome is refused like the command', async () => {
	const { id, client, indi, safety, dome, monitorId, condition, arm, devices } = await setup()
	safety.arm(id, monitorId, { ...devices, policy: { ...POLICY, unsafeDelay: 3600 } })
	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')

	const { properties } = safety.devices.properties.device(client, dome.hardwareId)!
	const write = (open: boolean) => indi.write(id, dome.hardwareId, 'DOME_SHUTTER', { token: token(), baseRevision: properties.DOME_SHUTTER.revision, elements: { SHUTTER_OPEN: open, SHUTTER_CLOSE: !open } })

	const refused = write(true)
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'unsafe' })
	expect(write(false).status).toBe(202)
}, 60000)
