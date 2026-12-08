import { afterEach, expect, test } from 'bun:test'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import type { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { deg } from 'nebulosa/src/math/units/angle'
import { ConnectionManager } from './connection'
import { DomeCommands } from './domes'
import { type DomeSlavingEvent, DomeSlavingService } from './domeslaving'
import { domeError } from './domeslaving.policy'
import { MountCommands } from './mounts'
import { OperationRegistry } from './operations'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 30000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

const SITE = { latitude: -22.5, longitude: -45.5, elevation: 800 }
const GEOMETRY = { radius: 2.5, northDisplacement: 0, eastDisplacement: 0, upDisplacement: 0, otaOffset: 0, tolerance: 2, interval: 1 }

// Simulator connection with its mount at SITE, its dome, and its camera connected, and dome slaving over them.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)! as ClientSimulator
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
	)
	const domes = new DomeCommands(manager.devices, resolve, operations, () => {})
	const events: DomeSlavingEvent[] = []
	const slaving = new DomeSlavingService(manager.devices, resolve, operations, (event) => events.push(event), { gateTimeout: 20000, gatePoll: 50, holdPoll: 100, releasePoll: 50 })
	disposables.push(mounts, domes, slaving)
	manager.listen((event) => slaving.consume(event))

	const listed = manager.devices.list(client)
	const idOf = (type: string) => listed.find((device) => device.type === type)!.id
	const [mountId, domeId, cameraId] = [idOf('mount'), idOf('dome'), idOf('camera')]
	for (const deviceId of [mountId, domeId, cameraId]) manager.devices.switch(client, deviceId, true)
	const mount = manager.devices.mount(client, mountId)!
	const dome = manager.devices.device(client, 'dome', domeId)!
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => mount.connected && dome.connected && camera.connected && dome.canSetAzimuth && operations.available(dome))
	expect((await mounts.setSite(id, mountId, { site: SITE })).status).toBe(204)
	await waitUntil(() => Math.abs(mount.geographicCoordinate.latitude - deg(SITE.latitude)) < 1e-6)
	if (mount.parked) manager.devices.mounts.unpark(mount)
	await waitUntil(() => !mount.parked)
	if (dome.parked) manager.devices.domes.unpark(dome)
	await waitUntil(() => !dome.parked)

	// Points the mount at an hour angle and declination, in degrees, by syncing it there.
	function point(hourAngle: number, declination: number) {
		const lst = localSiderealTime(timeNow(true), deg(SITE.longitude))
		manager.devices.mounts.syncTo(mount, lst - deg(hourAngle), deg(declination))
	}

	const request = { mount: { connectionId: id, deviceId: mountId }, cameras: [{ connectionId: id, deviceId: cameraId }], geometry: GEOMETRY }
	const latest = () => events.findLast((event): event is Extract<DomeSlavingEvent, { type: 'domeSlaving:updated' }> => event.type === 'domeSlaving:updated')?.slaving
	const ended = () => events.filter((event): event is Extract<DomeSlavingEvent, { type: 'domeSlaving:ended' }> => event.type === 'domeSlaving:ended')
	return { id, client, manager, operations, domes, slaving, mount, dome, camera, domeId, request, point, latest, ended }
}

test('a followed dome turns to the slit of the mount, and is ready there', async () => {
	const { id, slaving, dome, domeId, request, point, latest } = await setup()
	point(-30, 10)
	expect(slaving.enable(id, domeId, request).status).toBe(200)

	await waitUntil(() => latest()?.phase === 'ready')
	expect(Math.abs(latest()!.error!)).toBeLessThanOrEqual(deg(GEOMETRY.tolerance))
	expect(Math.abs(domeError(dome.azimuth.value, latest()!.target!))).toBeLessThanOrEqual(deg(GEOMETRY.tolerance))
	expect(slaving.ready(id, domeId)).toBeTrue()

	// The mount moves across the sky: the dome follows it there.
	point(40, -20)
	const target = () => latest()!.target!
	await waitUntil(() => latest()?.phase === 'ready' && Math.abs(domeError(dome.azimuth.value, target())) <= deg(GEOMETRY.tolerance))
}, 60000)

test('an exposure of a gated camera holds the dome, and the next frame waits for it', async () => {
	const { id, manager, slaving, dome, camera, domeId, request, point, latest } = await setup()
	point(-30, 10)
	slaving.enable(id, domeId, request)
	await waitUntil(() => latest()?.phase === 'ready')

	manager.devices.cameras.startExposure(camera, 3)
	await waitUntil(() => camera.exposuring)
	const held = dome.azimuth.value
	point(60, 30)
	await waitUntil(() => latest()?.phase === 'holding')
	expect(dome.azimuth.value).toBe(held)
	expect(slaving.ready(id, domeId)).toBeFalse()

	await waitUntil(() => !camera.exposuring, 10000)
	// The gate polls the dome while it turns, and leaves no listener on the signal of the frame, which outlives it.
	const { signal } = new AbortController()
	let listeners = 0
	const add = signal.addEventListener.bind(signal)
	const remove = signal.removeEventListener.bind(signal)
	signal.addEventListener = (...args: Parameters<AbortSignal['addEventListener']>) => {
		listeners++
		add(...args)
	}
	signal.removeEventListener = (...args: Parameters<AbortSignal['removeEventListener']>) => {
		listeners--
		remove(...args)
	}
	const gated = await slaving.gate(camera, signal)
	expect(gated).toBeUndefined()
	expect(listeners).toBe(0)
	expect(slaving.ready(id, domeId)).toBeTrue()
	expect(dome.azimuth.value).not.toBe(held)
}, 60000)

test('a followed dome refuses manual commands, and a stop or a cancellation ends the slaving', async () => {
	const { id, operations, domes, slaving, dome, domeId, request, point, latest, ended } = await setup()
	point(-30, 10)
	slaving.enable(id, domeId, request)
	await waitUntil(() => latest()?.phase === 'ready')

	expect(domes.admitSlew(id, domeId, { token: 'manual', azimuth: 120 })).toMatchObject({ ok: false, status: 409, code: 'busy' })
	expect((await domes.stop(id, domeId)).status).toBe(204)
	await waitUntil(() => ended().length === 1)
	expect(ended()[0]).toMatchObject({ reason: 'stopped', deviceId: domeId })
	expect(slaving.snapshot().slavings).toEqual([])
	await waitUntil(() => operations.available(dome))

	// Enabled again, a cancellation of the operation holding the dome, as Safety takes it back, ends it too.
	expect(slaving.enable(id, domeId, request).status).toBe(200)
	await operations.coordinator.cancelByDevice(resourceKey(dome))
	await waitUntil(() => ended().length === 2)
	expect(ended()[1].reason).toBe('stopped')

	// Disabling ends it without a notification reason other than disabled.
	expect(slaving.enable(id, domeId, request).status).toBe(200)
	expect((await slaving.disable(id, domeId)).status).toBe(204)
	expect(ended()[2].reason).toBe('disabled')
}, 60000)

test('a dome the driver slaves, or a mount without a site, cannot be followed', async () => {
	const { id, client, manager, slaving, dome, domeId, request } = await setup()
	client.sendSwitch({ device: dome.name, name: 'DOME_AUTOSYNC', elements: { INDI_ENABLED: true } })
	await waitUntil(() => dome.slaved)
	expect(slaving.enable(id, domeId, request).status).toBe(409)
	client.sendSwitch({ device: dome.name, name: 'DOME_AUTOSYNC', elements: { INDI_DISABLED: true } })
	await waitUntil(() => !dome.slaved)

	const mount = manager.devices.mount(client, request.mount.deviceId)!
	manager.devices.mounts.geographicCoordinate(mount, { latitude: 0, longitude: 0, elevation: 0 })
	await waitUntil(() => mount.geographicCoordinate.latitude === 0 && mount.geographicCoordinate.longitude === 0)
	expect(slaving.enable(id, domeId, request).status).toBe(422)
}, 60000)

test('admitted under a reservation of the dome, it follows inside it, and ends once the reservation is released', async () => {
	const { id, operations, domes, slaving, dome, domeId, request: base, point, latest, ended } = await setup()
	// Checks seldom, so only the release poll notices the reservation was released.
	const request = { ...base, geometry: { ...base.geometry, interval: 600 } }
	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [{ key: resourceKey(dome), device: dome }])
	if (!reserved.ok) throw new Error('not reserved')
	const invocation = { reservation: reserved.reservation }
	point(-30, 10)

	// A manual enable finds the reserved dome busy; the caller holding it admits the slaving.
	expect(slaving.enable(id, domeId, request).status).toBe(409)
	expect(slaving.admit(id, domeId, request, invocation)).toMatchObject({ ok: true })
	expect(slaving.admit(id, domeId, request, invocation)).toMatchObject({ ok: true })
	await waitUntil(() => latest()?.phase === 'ready')
	point(40, -20)
	await waitUntil(() => latest()?.phase === 'ready' && Math.abs(domeError(dome.azimuth.value, latest()!.target!)) <= deg(GEOMETRY.tolerance))

	// The slaving holds the dome inside the reservation: a slew of the caller finds it busy, as a manual one does.
	expect(domes.admitSlew(id, domeId, { token: 'caller', azimuth: 120 }, invocation)).toMatchObject({ ok: false, status: 409, code: 'busy' })
	expect(domes.admitSlew(id, domeId, { token: 'manual', azimuth: 120 })).toMatchObject({ ok: false, status: 409, code: 'busy' })

	// A pause of the caller's other work drains the reservation, preserving the slaving with the caller's guiding.
	const other = operations.scope(invocation).start('test.step', [], ({ signal }) => {
		const { promise, resolve } = Promise.withResolvers<{ ok: true; value: undefined }>()
		signal.addEventListener('abort', () => resolve({ ok: true, value: undefined }))
		return promise
	})
	await operations.coordinator.drainByReservationOwner(reserved.reservation.token.owner, 'aborted', [slaving.rootOf(id, domeId)!])
	expect(other.signal.aborted).toBeTrue()
	expect(ended()).toEqual([])
	expect(slaving.snapshot().slavings.map((entry) => entry.deviceId)).toEqual([domeId])

	// No event says a reservation was released: the slaving notices it on its own, and frees the dome soon after.
	reserved.reservation.release()
	await waitUntil(() => ended().length === 1, 2000)
	expect(ended()[0]).toMatchObject({ reason: 'released', deviceId: domeId })
	await waitUntil(() => operations.available(dome))
	expect(slaving.admit(id, domeId, request, invocation)).toMatchObject({ ok: false, status: 409, code: 'busy' })
}, 60000)
