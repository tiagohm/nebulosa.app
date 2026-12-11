import { afterEach, expect, spyOn, test } from 'bun:test'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { SafetyMonitorSimulator } from 'nebulosa/src/devices/indi/simulator/safetymonitor'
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
import { type SafetyArm, type SafetyCommands, type SafetyEquipment, type SafetyEvent, SafetyInterlocks, type SafetyOptions, type SafetyPolicy, SafetyService, type SafetyTransition } from './safety'
import type { SafetyArmStore, StoredSafetyArm } from './safety.store'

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

// Guiding with no session running.
const IDLE_GUIDING: SafetyCommands['guiding'] = { snapshot: () => ({ sessions: [] }), stop: () => Promise.resolve(new Response(null, { status: 204 })) }

let tokens = 0
const token = () => `token-${tokens++}`

// Simulator connection with its mount, dome, cover, camera, and safety monitor connected, the services a shutdown
// commands, and Safety over them, with the timing and the guiding sessions a test may replace.
async function setup(options: Partial<SafetyOptions> = {}, guiding: SafetyCommands['guiding'] = IDLE_GUIDING, store?: SafetyArmStore) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)! as ClientSimulator
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	// Clients of further connections a test opens beside the simulator, by connection id.
	const others = new Map<string, ClientSimulator>()
	const resolve = (connectionId: string) => others.get(connectionId) ?? manager.client(connectionId)
	// The equipment of each device is the device itself, and the dome declares the roof a test sets over the mount.
	const enclosure: { roof?: EnclosureDeclaration; domeId?: string } = {}
	// Equipment a test hides from the open connections, as after a restart before its connection is back.
	const hidden = new Set<string>()
	const equipment: SafetyEquipment = {
		equipmentOf: (device) => device.id,
		equipmentName: (equipmentId) => equipmentId,
		claimedEquipmentOf: (device) => device.id,
		enclosureOf: (equipmentId) => (equipmentId === enclosure.domeId ? enclosure.roof : undefined),
		domesCovering: (equipmentId) => (enclosure.domeId !== undefined && enclosure.roof?.mounts.includes(equipmentId) ? [enclosure.domeId] : []),
		presentInterface: (equipmentId) => (hidden.has(equipmentId) ? undefined : { connectionId: id, deviceId: equipmentId }),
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
	const safety = new SafetyService(manager.devices, resolve, operations, { mounts, domes, covers, cooling, guiding }, interlocks, (event) => events.push(event), { tickInterval: 50, preemptTimeout: 10000, preemptInterval: 20, restTimeout: 60000, ...options }, store)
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

	// Adds a second safety monitor to the connection, connected and reading safe, and returns its id and how to set it.
	async function secondMonitor() {
		void new SafetyMonitorSimulator('Second Safety Monitor', client)
		await waitUntil(() => manager.devices.list(client).some((device) => device.type === 'safetyMonitor' && device.id !== monitorId))
		const secondId = manager.devices.list(client).find((device) => device.type === 'safetyMonitor' && device.id !== monitorId)!.id
		manager.devices.switch(client, secondId, true)
		const second = manager.devices.device(client, 'safetyMonitor', secondId)!
		await waitUntil(() => second.connected)
		const set = (value: 'SAFE' | 'UNSAFE') => client.sendSwitch({ device: second.name, name: 'SIMULATOR_SAFETY', elements: { [value]: true } })
		set('SAFE')
		await waitUntil(() => second.safe)
		return { secondId, second, set }
	}

	// Opens another connection holding a safety monitor, connected and reading safe, and returns it as a source and how
	// to set it.
	async function remoteMonitor(connectionId = 'remote') {
		const remote = new ClientSimulator(connectionId, manager.devices.handler)
		manager.devices.attach(remote, connectionId)
		others.set(connectionId, remote)
		disposables.push({ [Symbol.dispose]: () => remote[Symbol.dispose]() })
		void new SafetyMonitorSimulator('Remote Safety Monitor', remote)
		await waitUntil(() => manager.devices.list(remote).some((device) => device.type === 'safetyMonitor'))
		const remoteId = manager.devices.list(remote).find((device) => device.type === 'safetyMonitor')!.id
		manager.devices.switch(remote, remoteId, true)
		const device = manager.devices.device(remote, 'safetyMonitor', remoteId)!
		await waitUntil(() => device.connected)
		const set = (value: 'SAFE' | 'UNSAFE') => remote.sendSwitch({ device: device.name, name: 'SIMULATOR_SAFETY', elements: { [value]: true } })
		set('SAFE')
		await waitUntil(() => device.safe)
		return { source: { type: 'safetyMonitor', connectionId, deviceId: remoteId } as const, set }
	}

	const devices = { mount: { connectionId: id, deviceId: mountId }, dome: { connectionId: id, deviceId: domeId }, cover: { connectionId: id, deviceId: coverId }, cameras: [{ connectionId: id, deviceId: cameraId }] }
	// The safety monitor as a source.
	const source = { type: 'safetyMonitor', connectionId: id, deviceId: monitorId } as const
	return { hidden, id, manager, client, operations, mounts, domes, indi, safety, events, mount, dome, cover, camera, monitor, monitorId, source, condition, arm, transitions, open, devices, declareRoof, secondMonitor, remoteMonitor }
}

test('a source on another connection than the mount shuts it down, and a requested close of its connection disarms', async () => {
	const { safety, mount, arm, transitions, open, devices, remoteMonitor } = await setup()
	await open()
	const remote = await remoteMonitor()

	expect(safety.arm({ sources: [remote.source], ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } }).status).toBe(200)
	expect(arm()).toMatchObject({ connectionId: devices.mount.connectionId, state: 'safe', sources: [{ ...remote.source, reading: 'safe' }] })

	remote.set('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)
	expect(mount.parked).toBeTrue()

	// A lost close leaves it armed, reading unsafe; a requested one disarms it.
	safety.consume({ type: 'connection:close', id: 'remote', cause: 'lost' })
	expect(safety.snapshot().arms).toHaveLength(1)
	safety.consume({ type: 'connection:close', id: 'remote', cause: 'requested' })
	expect(safety.snapshot().arms).toEqual([])
	expect(kinds(transitions()).at(-1)).toBe('disarmed')
}, 180000)

test('an observatory is armed once per anchor, and only with every device linked to equipment', async () => {
	const { safety, source, devices } = await setup()
	expect(safety.arm({ sources: [source], ...devices, policy: POLICY }).status).toBe(200)
	expect(safety.arm({ sources: [source], ...devices, policy: POLICY }).status).toBe(409)
	// A mount that resolves to no equipment, such as one no open connection has, cannot be armed: the arm is kept by equipment.
	const unlinked = safety.arm({ sources: [source], mount: { connectionId: 'elsewhere', deviceId: devices.mount.deviceId }, cameras: [], policy: POLICY })
	expect(unlinked.status).toBe(422)
	expect(await unlinked.json()).toMatchObject({ code: 'unidentified' })
})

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
	const { id, safety, mount, dome, cover, source, condition, arm, transitions, open, devices } = await setup()
	await open()

	expect(safety.arm({ sources: [source], ...devices, policy: POLICY }).status).toBe(200)
	expect(arm()).toMatchObject({ state: 'safe', safe: true, sources: [{ ...source, reading: 'safe' }], episode: 0, steps: [] })

	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(arm()?.steps.map(({ kind, state }) => [kind, state])).toEqual([
		['preempt', 'done'],
		['stopSlaving', 'unneeded'],
		['stopTracking', 'done'],
		['parkMount', 'done'],
		['closeCover', 'done'],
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

	// An unsafe reading shorter than the unsafe delay is no episode, and the safe reading after it no recovery.
	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')
	condition('SAFE')
	await waitUntil(() => arm()?.state === 'safe')
	expect(arm()?.episode).toBe(1)
	expect(kinds(transitions())).toEqual(['unsafe', 'completed', 'safe'])
}, 180000)

test('the shutdown takes the devices back from a capture and from a tool holding a reservation', async () => {
	const { id, operations, safety, mount, camera, source, condition, transitions, open, devices } = await setup()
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

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(capture.signal.aborted).toBeTrue()
	expect(tool.signal.aborted).toBeTrue()
	expect(mount.parked).toBeTrue()
	expect(operations.available(mount)).toBeTrue()
}, 180000)

test('a roll-off roof stays open over a mount that is not parked, and the shutdown is incomplete', async () => {
	const { id, safety, dome, source, condition, arm, transitions, open, devices, declareRoof } = await setup()
	await open()
	declareRoof()

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, parkMount: false, closeCover: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete') || kinds(transitions()).includes('completed'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete'])
	expect(arm()?.steps.find((step) => step.kind === 'closeEnclosure')).toMatchObject({ state: 'skipped', reason: expect.stringContaining('parked') })
	expect(arm()?.steps.some((step) => step.kind === 'parkDome')).toBeFalse()
	expect(transitions().at(-1)?.steps).toEqual([expect.objectContaining({ kind: 'closeEnclosure', state: 'skipped' })])
	expect(dome.shutterState).toBe('OPEN')
	// Its mount is connected, so the roof does not wait for anything to come back, and never runs again by itself.
	expect(arm()?.steps.find((step) => step.kind === 'closeEnclosure')?.retry).toBeUndefined()
	await Bun.sleep(300)
	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete'])
}, 180000)

test('a guarded device disconnected when the shutdown reserved skips its steps, then runs them once it is back', async () => {
	const { id, client, safety, mount, cover, source, condition, arm, transitions, open, devices } = await setup()
	await open()
	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => !cover.connected)

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	// The cover reconnects while the mount parks, before its own step.
	await waitUntil(() => arm()?.steps.find((step) => step.kind === 'parkMount')?.state === 'running', 120000)
	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { CONNECT: true } })
	await waitUntil(() => cover.connected)
	await waitUntil(() => kinds(transitions()).includes('completed'), 120000)

	// The step that waited for the cover ran again once the shutdown found it back, during the same episode.
	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete', 'retried', 'completed'])
	expect(transitions().find((transition) => transition.kind === 'incomplete')?.steps).toEqual([{ kind: 'closeCover', device: devices.cover, state: 'skipped', reason: 'The cover is disconnected', retry: 'onReturn' }])
	expect(arm()?.steps.map(({ kind, state, retry }) => [kind, state, retry])).toEqual([
		['preempt', 'done', undefined],
		['stopTracking', 'done', undefined],
		['parkMount', 'done', undefined],
		['closeCover', 'done', undefined],
	])
	expect(mount.parked).toBeTrue()
	expect(cover.parked).toBeTrue()
}, 180000)

test('a step waiting for its device runs again when the device reconnects after the shutdown ended', async () => {
	const { client, safety, cover, source, condition, arm, transitions, open, devices } = await setup()
	await open()
	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => !cover.connected)

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, parkMount: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete'), 120000)
	expect(arm()?.steps.find((step) => step.kind === 'closeCover')).toMatchObject({ state: 'skipped', retry: 'onReturn' })

	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { CONNECT: true } })
	await waitUntil(() => kinds(transitions()).includes('completed'), 120000)
	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete', 'retried', 'completed'])
	expect(cover.parked).toBeTrue()
}, 180000)

test('a step waiting for its device stops waiting once the observatory is safe again', async () => {
	const { client, safety, cover, source, condition, arm, transitions, open, devices } = await setup()
	await open()
	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => !cover.connected)

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, parkMount: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete'), 120000)
	condition('SAFE')
	await waitUntil(() => kinds(transitions()).includes('safe'), 120000)
	expect(arm()?.steps.some((step) => step.retry !== undefined)).toBeFalse()

	client.sendSwitch({ device: cover.name, name: 'CONNECTION', elements: { CONNECT: true } })
	await waitUntil(() => cover.connected)
	await Bun.sleep(300)
	expect(kinds(transitions())).not.toContain('retried')
}, 180000)

test('a disconnected source reads unavailable, another arm of the same mount conflicts, and disarming stops watching', async () => {
	const { id, client, safety, monitor, monitorId, source, arm, transitions, devices } = await setup()
	const policy = { ...POLICY, unsafeDelay: 3600 }

	const first = (await safety.arm({ sources: [source], ...devices, policy }).json()) as SafetyArm
	expect(first).toMatchObject({ anchor: devices.mount, anchorEquipmentId: devices.mount.deviceId, sources: [{ ...source, equipmentId: monitorId, reading: 'safe' }] })
	const again = safety.arm({ sources: [source], ...devices, policy })
	expect(again.status).toBe(409)
	expect(await again.json()).toMatchObject({ code: 'conflict', arm: { armId: first.armId } })

	client.sendSwitch({ device: monitor.name, name: 'CONNECTION', elements: { DISCONNECT: true } })
	await waitUntil(() => arm()?.sources[0].reading === 'unavailable')
	expect(arm()).toMatchObject({ state: 'unsafePending', safe: false, sources: [{ equipmentId: monitorId }] })
	expect(transitions()).toMatchObject([{ kind: 'unavailable', sources: [source], anchor: devices.mount }])

	expect(safety.disarm(first.armId).status).toBe(204)
	expect(safety.snapshot().arms).toEqual([])
	expect(safety.updatePolicy(first.armId, { policy, expectedRevision: 1 }).status).toBe(404)
}, 60000)

test('arming refuses no source, nothing guarded, an unknown source, and the same physical source twice', async () => {
	const { id, manager, client, safety, source, devices } = await setup()
	const policy = { ...POLICY, unsafeDelay: 3600 }
	const refused = async (response: Response) => [response.status, ((await response.json()) as { code: string }).code]

	expect(await refused(safety.arm({ sources: [], ...devices, policy }))).toEqual([422, 'noSource'])
	expect(await refused(safety.arm({ sources: [{ type: 'safetyMonitor', connectionId: id, deviceId: 'nothing' }], ...devices, policy }))).toEqual([404, 'notFound'])
	expect(await refused(safety.arm({ sources: [source], cover: devices.cover, cameras: devices.cameras, policy }))).toEqual([422, 'nothingGuarded'])

	// A weather station and the safety monitor of its SAFETY_STATUS are one physical source.
	const weatherId = manager.devices.list(client).find((device) => device.type === 'weather')!.id
	manager.devices.switch(client, weatherId, true)
	const weather = manager.devices.device(client, 'weather', weatherId)!
	await waitUntil(() => manager.devices.list(client).some((device) => device.type === 'safetyMonitor' && device.hardwareId === weather.hardwareId))
	const proxyId = manager.devices.list(client).find((device) => device.type === 'safetyMonitor' && device.hardwareId === weather.hardwareId)!.id
	await waitUntil(() => weather.hasSafety && manager.devices.device(client, 'safetyMonitor', proxyId)!.hasSafety)
	expect(
		await refused(
			safety.arm({
				sources: [
					{ type: 'weather', connectionId: id, deviceId: weatherId },
					{ type: 'safetyMonitor', connectionId: id, deviceId: proxyId },
				],
				...devices,
				policy,
			}),
		),
	).toEqual([422, 'duplicate'])
	expect(safety.snapshot().arms).toEqual([])
}, 60000)

test('a weather station that judges its readings is a source, read unsafe once it stops judging', async () => {
	const { id, manager, client, safety, arm, transitions, devices } = await setup()
	const policy = { ...POLICY, unsafeDelay: 3600 }
	const weatherId = manager.devices.list(client).find((device) => device.type === 'weather')!.id
	manager.devices.switch(client, weatherId, true)
	const weather = manager.devices.device(client, 'weather', weatherId)!
	await waitUntil(() => weather.connected && weather.hasSafety && weather.safe)
	const station = { type: 'weather', connectionId: id, deviceId: weatherId } as const

	const armed = (await safety.arm({ sources: [station], ...devices, policy }).json()) as SafetyArm
	expect(armed).toMatchObject({ sources: [{ ...station, reading: 'safe', reportedAt: expect.any(Number) }], safe: true, state: 'safe' })

	client.sendNumber({ device: weather.name, name: 'SIMULATOR_WEATHER', elements: { WEATHER_RAIN_HOUR: 1 } })
	await waitUntil(() => arm()?.safe === false)
	expect(arm()).toMatchObject({ state: 'unsafePending', sources: [{ reading: 'unsafe' }] })
	expect(transitions()).toEqual([])

	client.handler.delProperty?.(client, { device: weather.name, name: 'WEATHER_STATUS' })
	await waitUntil(() => arm()?.sources[0].reading === 'unjudged')

	// A station that does not judge its readings cannot be armed.
	safety.disarm(armed.armId)
	const refused = safety.arm({ sources: [station], ...devices, policy })
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'noSafety' })
}, 60000)

test('either of two sources reading unsafe shuts the observatory down once, naming it', async () => {
	const { id, manager, client, safety, source, condition, arm, transitions, open, devices } = await setup()
	await open()
	const weatherId = manager.devices.list(client).find((device) => device.type === 'weather')!.id
	manager.devices.switch(client, weatherId, true)
	const weather = manager.devices.device(client, 'weather', weatherId)!
	await waitUntil(() => weather.connected && weather.hasSafety && weather.safe)
	const station = { type: 'weather', connectionId: id, deviceId: weatherId } as const

	safety.arm({ sources: [source, station], ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } })
	expect(arm()).toMatchObject({ safe: true, sources: [{ reading: 'safe' }, { reading: 'safe' }] })

	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)
	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(transitions()[0].sources).toEqual([source])
	expect(arm()).toMatchObject({ episode: 1, tripped: [source], sources: [{ reading: 'unsafe' }, { reading: 'safe' }] })

	// The station turning unsafe as well during the same episode starts no new one.
	client.sendNumber({ device: weather.name, name: 'SIMULATOR_WEATHER', elements: { WEATHER_RAIN_HOUR: 1 } })
	await waitUntil(() => arm()?.sources[1].reading === 'unsafe')
	await Bun.sleep(400)
	expect(arm()?.episode).toBe(1)
	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
}, 180000)

test('a weather station whose readings stopped arriving reads stale, and its observatory shuts down', async () => {
	const { id, manager, client, safety, arm, transitions, devices } = await setup()
	const weatherId = manager.devices.list(client).find((device) => device.type === 'weather')!.id
	manager.devices.switch(client, weatherId, true)
	const weather = manager.devices.device(client, 'weather', weatherId)!
	await waitUntil(() => weather.connected && weather.hasSafety && weather.safe)
	// The age of the readings is the clock the test controls.
	let age = 1000
	const elapsed = spyOn(manager.devices.weathers, 'lastElapsedSince').mockImplementation(() => age)
	disposables.push({ [Symbol.dispose]: () => elapsed.mockRestore() })
	const station = { type: 'weather', connectionId: id, deviceId: weatherId } as const

	safety.arm({ sources: [station], ...devices, policy: { ...POLICY, parkMount: false, closeCover: false, closeEnclosure: false, parkDome: false } })
	expect(arm()).toMatchObject({ safe: true, sources: [{ reading: 'safe' }] })

	// Readings older than the staleness bound: the judgement of the driver still says safe.
	age = 1e9
	await waitUntil(() => kinds(transitions()).includes('completed'), 60000)
	expect(weather.safe).toBeTrue()
	expect(transitions()).toMatchObject([{ kind: 'unavailable', sources: [station] }, { kind: 'unsafe', sources: [station] }, { kind: 'completed' }])
	expect(arm()?.sources[0].reading).toBe('stale')
}, 60000)

test('an armed monitor refuses opening its dome while unsafe, never closing it, and nothing once disarmed', async () => {
	const { id, domes, safety, dome, source, condition, arm, devices } = await setup()
	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, unsafeDelay: 3600 } })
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
	safety.disarm(arm()!.armId)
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
	const { id, safety, mount, dome, source, condition, transitions, open, devices, arm, declareRoof } = await setup()
	await open()
	declareRoof()

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeCover: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('incomplete') || kinds(transitions()).includes('completed'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(arm()?.steps.some((step) => step.kind === 'parkDome')).toBeFalse()
	expect(mount.parked).toBeTrue()
	expect(dome.shutterState).toBe('CLOSED')
}, 180000)

test('a written INDI vector that opens a guarded dome is refused like the command', async () => {
	const { id, client, indi, safety, dome, source, condition, arm, devices } = await setup()
	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, unsafeDelay: 3600 } })
	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')

	const { properties } = safety.devices.properties.device(client, dome.hardwareId)!
	const write = (open: boolean) => indi.write(id, dome.hardwareId, 'DOME_SHUTTER', { token: token(), baseRevision: properties.DOME_SHUTTER.revision, elements: { SHUTTER_OPEN: open, SHUTTER_CLOSE: !open } })

	const refused = write(true)
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'unsafe' })
	expect(write(false).status).toBe(202)
}, 60000)

test('a dome the driver slaves stops following first, so it closes and parks after the mount parked', async () => {
	const { id, client, domes, safety, mount, dome, source, condition, arm, transitions, open, devices } = await setup()
	await open()
	// The mount points low in the east, and the dome the driver slaves follows it there.
	safety.devices.mounts.syncTo(mount, localSiderealTime(timeNow(true), mount.geographicCoordinate.longitude) + Math.PI / 4, -Math.PI / 6)
	client.sendText({ device: dome.name, name: 'ACTIVE_DEVICES', elements: { ACTIVE_TELESCOPE: mount.name } })
	expect(await domes.applySlaving(id, dome.id, { enabled: true })).toEqual({ ok: true })
	await waitUntil(() => dome.slaved && !dome.slewing)

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeCover: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(arm()?.steps.map(({ kind, state }) => [kind, state])).toEqual([
		['preempt', 'done'],
		['stopSlaving', 'done'],
		['stopTracking', 'done'],
		['parkMount', 'done'],
		['closeEnclosure', 'done'],
		['parkDome', 'done'],
	])
	expect([mount.parked, dome.slaved, dome.shutterState, dome.parked]).toEqual([true, false, 'CLOSED', true])
}, 180000)

test('the shutdown revokes a reservation that holds a guarded device with no operation running', async () => {
	const { id, operations, safety, mount, source, condition, transitions, open, devices } = await setup()
	await open()

	// A sequence holding the mount between two of its steps, with nothing running inside its reservation.
	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [{ key: resourceKey(mount), device: mount }])
	if (!reserved.ok) throw new Error('not reserved')

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(kinds(transitions())).toEqual(['unsafe', 'completed'])
	expect(mount.parked).toBeTrue()
	expect(operations.arbiter.reservationOwnerOf(resourceKey(mount))).toBeUndefined()
	// The sequence's reservation refuses whatever it asks afterwards.
	expect(reserved.reservation.extend([{ key: resourceKey(mount), device: mount }]).ok).toBeFalse()
}, 180000)

test('any arm guarding a dome that reads unsafe refuses opening it, and two piers may share a source', async () => {
	const { id, domes, safety, dome, source, devices, secondMonitor } = await setup()
	const { secondId, set } = await secondMonitor()
	const second = { type: 'safetyMonitor', connectionId: id, deviceId: secondId } as const
	const policy = { ...POLICY, unsafeDelay: 3600 }
	// The second observatory guards the dome alone, so it is anchored to it, and watches the first source too.
	safety.arm({ sources: [source], ...devices, policy })
	expect(safety.arm({ sources: [source, second], dome: devices.dome, cameras: [], policy }).status).toBe(200)
	if (dome.parked) expect(await finished(domes.admitUnpark(id, dome.id, { token: token() }))).toBe('succeeded')

	// The first arm reads safe, the second unsafe.
	set('UNSAFE')
	await waitUntil(() => safety.snapshot().arms.find((arm) => arm.anchor.deviceId === dome.id)?.state === 'unsafePending')
	expect(safety.snapshot().arms.find((arm) => arm.anchor.deviceId === devices.mount.deviceId)?.state).toBe('safe')
	expect(domes.admitShutter(id, dome.id, { token: token(), open: true })).toMatchObject({ ok: false, status: 409, code: 'unsafe' })
}, 60000)

test('arms guarding the same devices shut down one after the other, never taking them from each other', async () => {
	const { id, safety, mount, dome, source, condition, open, devices, secondMonitor } = await setup()
	const { secondId, set } = await secondMonitor()
	await open()
	const policy = { ...POLICY, closeCover: false }
	safety.arm({ sources: [source], ...devices, policy })
	safety.arm({ sources: [{ type: 'safetyMonitor', connectionId: id, deviceId: secondId }], dome: devices.dome, cameras: [], policy })

	condition('UNSAFE')
	set('UNSAFE')
	const ended = () => safety.snapshot().arms.filter((arm) => arm.episode === 1 && !arm.shuttingDown && arm.steps.length > 0 && arm.steps.every((step) => step.state !== 'pending' && step.state !== 'running'))
	await waitUntil(() => ended().length === 2, 120000)

	for (const arm of safety.snapshot().arms) expect(arm.steps.filter((step) => step.state === 'failed' || step.state === 'skipped')).toEqual([])
	expect([mount.parked, dome.shutterState, dome.parked]).toEqual([true, 'CLOSED', true])
}, 180000)

test('a manual rotation of a declared roll-off roof is held to its interlocks, and of any other dome is not', async () => {
	const { id, client, indi, domes, safety, mount, dome, source, condition, arm, open, devices, declareRoof } = await setup()
	await open()
	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, unsafeDelay: 3600 } })
	condition('UNSAFE')
	await waitUntil(() => arm()?.state === 'unsafePending')

	// A dome that is no roof rotates while the monitor reads unsafe.
	const rotated = await domes.startMotion(id, dome.id, { token: token(), direction: 'COUNTER_CLOCKWISE' })
	expect(rotated.status).toBe(202)
	const { session } = (await rotated.json()) as { session: { token: string } }
	expect((await domes.stopMotion(session.token)).status).toBe(204)

	// Declared a roof over the unparked mount, rotating either way moves the roof: opening is unsafe, closing would hit the
	// mount, through the command and through a written vector alike.
	declareRoof()
	expect(mount.parked).toBeFalse()
	const { properties } = safety.devices.properties.device(client, dome.hardwareId)!
	const write = (cw: boolean) => indi.write(id, dome.hardwareId, 'DOME_MOTION', { token: token(), baseRevision: properties.DOME_MOTION.revision, elements: { DOME_CW: cw, DOME_CCW: !cw } })

	for (const direction of ['CLOCKWISE', 'COUNTER_CLOCKWISE'] as const) {
		const refused = await domes.startMotion(id, dome.id, { token: token(), direction })
		expect(refused.status).toBe(409)
		expect(await refused.json()).toMatchObject({ code: 'unsafe' })
	}

	for (const cw of [true, false]) {
		const refused = write(cw)
		expect(refused.status).toBe(409)
		expect(await refused.json()).toMatchObject({ code: 'unsafe' })
	}
}, 60000)

test('a shutdown that outlasts its episode reports its outcome in that episode, and the next one in its own', async () => {
	const { id, operations, safety, camera, source, condition, arm, transitions, devices } = await setup()
	// A capture of the camera that takes its time to stop, keeping the first shutdown in its preemption.
	const stopped = Promise.withResolvers<void>()
	operations.coordinator.start('test.capture', [{ key: resourceKey(camera), device: camera }], async ({ signal }) => {
		const aborted = Promise.withResolvers<void>()
		signal.addEventListener('abort', () => aborted.resolve(), { once: true })
		await aborted.promise
		await stopped.promise
		return { ok: true, value: undefined }
	})

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, parkMount: false, closeCover: false, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => arm()?.episode === 1 && arm()?.steps[0]?.state === 'running')

	// The weather flaps: safe for a moment, then unsafe again, which starts the second episode.
	condition('SAFE')
	await waitUntil(() => arm()?.state === 'recovering')
	condition('UNSAFE')
	await waitUntil(() => arm()?.episode === 2)
	stopped.resolve()

	const outcomes = () => transitions().filter((transition) => transition.kind === 'completed' || transition.kind === 'incomplete')
	await waitUntil(() => outcomes().length === 2, 60000)
	expect(outcomes().map(({ kind, episode }) => [kind, episode])).toEqual([
		['completed', 1],
		['completed', 2],
	])
}, 120000)

test('a preemption whose cleanups never end gives up at its timeout and still runs the steps on the free devices', async () => {
	let stops = 0
	// A guiding session on the camera whose stop never answers.
	const guiding = {
		snapshot: () => ({ sessions: [{ sessionId: 'guiding', active: true, camera: devices.cameras[0] }] }),
		stop: () => {
			stops++
			return new Promise<Response>(() => {})
		},
	} as unknown as SafetyCommands['guiding']
	const { id, operations, safety, mount, cover, camera, source, condition, arm, transitions, open, devices } = await setup({ preemptTimeout: 200 }, guiding)
	await open()

	// A tool holding the camera under its reservation, whose cancellation never ends.
	const reserved = operations.arbiter.reserve({ id: 'tool', kind: 'test' }, [{ key: resourceKey(camera), device: camera }])
	if (!reserved.ok) throw new Error('not reserved')
	operations.coordinator.reservedScope(reserved.reservation).start('test.stuck', [{ key: resourceKey(camera), device: camera }], () => new Promise<OperationResult<undefined>>(() => {}))
	await waitUntil(() => operations.arbiter.availability(resourceKey(camera)) === 'leased')

	safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeEnclosure: false, parkDome: false } })
	condition('UNSAFE')
	await waitUntil(() => kinds(transitions()).includes('completed') || kinds(transitions()).includes('incomplete'), 120000)

	expect(stops).toBe(1)
	expect(kinds(transitions())).toEqual(['unsafe', 'incomplete'])
	expect(arm()?.steps.map(({ kind, state }) => [kind, state])).toEqual([
		['preempt', 'failed'],
		['stopTracking', 'done'],
		['parkMount', 'done'],
		['closeCover', 'done'],
	])
	expect(arm()?.steps[0].reason).toContain(camera.name)
	expect([mount.parked, cover.parked]).toEqual([true, true])
}, 180000)

// Store of the arms in memory, as the database keeps them.
function memoryStore(): SafetyArmStore & { readonly rows: Map<string, StoredSafetyArm> } {
	const rows = new Map<string, StoredSafetyArm>()
	return {
		rows,
		insert: (arm) => rows.set(arm.armId, arm),
		updatePolicy: (armId, policy, policyRevision) => rows.set(armId, { ...rows.get(armId)!, policy, policyRevision }),
		remove: (armId) => rows.delete(armId),
		list: () => [...rows.values()],
	}
}

test('an arm is kept by equipment, its policy written through, and forgotten when disarmed', async () => {
	const store = memoryStore()
	const { safety, source, devices } = await setup({}, IDLE_GUIDING, store)
	const armed = (await safety.arm({ sources: [source], ...devices, policy: POLICY }).json()) as SafetyArm
	// The fake equipment of a device is its id.
	expect(store.rows.get(armed.armId)).toMatchObject({
		anchorEquipmentId: devices.mount.deviceId,
		anchorType: 'mount',
		devices: { mount: devices.mount.deviceId, dome: devices.dome.deviceId, cover: devices.cover.deviceId, cameras: [devices.cameras[0].deviceId], sources: [{ equipmentId: source.deviceId, type: 'safetyMonitor' }] },
		policyRevision: 1,
	})

	expect(safety.updatePolicy(armed.armId, { policy: { ...POLICY, unsafeDelay: 5 }, expectedRevision: 1 }).status).toBe(200)
	expect(store.rows.get(armed.armId)).toMatchObject({ policy: { unsafeDelay: 5 }, policyRevision: 2 })

	safety.disarm(armed.armId)
	expect(store.rows.size).toBe(0)
})

test('a restored arm waits for its devices, then guards them, and reads a missing source unsafe', async () => {
	const store = memoryStore()
	const { hidden, safety, source, devices, events, arm, transitions, open } = await setup({ restoreWindow: 200 }, IDLE_GUIDING, store)
	await open()
	const armed = (await safety.arm({ sources: [source], ...devices, policy: { ...POLICY, closeCover: false, closeEnclosure: false, parkDome: false } }).json()) as SafetyArm
	const kept = store.rows.get(armed.armId)!
	safety.disarm(armed.armId)
	store.rows.set(kept.armId, kept)

	// As after a restart: the mount is not back yet, nor the source.
	hidden.add(devices.mount.deviceId)
	hidden.add(source.deviceId)
	safety.restore(store.list())
	expect(safety.snapshot()).toMatchObject({ arms: [], restoring: [{ armId: kept.armId, missing: [devices.mount.deviceId], unprotected: false }] })
	await waitUntil(() => events.some((event) => event.type === 'safety:unprotected'), 5000)

	// The mount is back: the arm guards it, and the source still missing reads unavailable, so the observatory shuts down.
	hidden.delete(devices.mount.deviceId)
	safety.consume({ type: 'equipment:resolved', resolution: { connectionId: devices.mount.connectionId, hardwareId: 'h', deviceName: 'Mount', kind: 'mount', status: 'resolved', equipmentId: devices.mount.deviceId } })
	expect(safety.snapshot().restoring).toEqual([])
	expect(arm()).toMatchObject({ armId: kept.armId, anchor: devices.mount, sources: [{ reading: 'unavailable' }] })
	await waitUntil(() => kinds(transitions()).includes('unsafe'), 120000)
})
