import { afterEach, expect, test } from 'bun:test'
import type { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { AutoFocusSessionSummary } from './autofocus'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { type FocusCompensationEvent, FocusCompensationService } from './focuscompensation'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { OperationRegistry } from './operations'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 15000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(10)
	}
}

// Simulator connection with its focuser and camera connected, the probe of the focuser pinned to a temperature the test
// sets, and temperature compensation over them.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)! as ClientSimulator
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const focusers = new FocuserCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const events: FocusCompensationEvent[] = []
	const compensation = new FocusCompensationService(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		focusers,
		(event) => events.push(event),
	)
	disposables.push(compensation)
	manager.listen((event) => compensation.consume(event))

	const listed = manager.devices.list(client)
	const idOf = (type: string) => listed.find((device) => device.type === type)!.id
	const [focuserId, cameraId] = [idOf('focuser'), idOf('camera')]
	for (const deviceId of [focuserId, cameraId]) manager.devices.switch(client, deviceId, true)
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => focuser.connected && camera.connected && focuser.canAbsoluteMove && focuser.hasThermometer && operations.available(focuser))

	// The probe of the simulated focuser swings by itself; the test reads only the temperature it sets.
	let temperature = 20
	Object.defineProperty(focuser, 'temperature', { get: () => temperature, set: () => {}, configurable: true })

	const focuserDevice = { connectionId: id, deviceId: focuserId }
	const request = { camera: { connectionId: id, deviceId: cameraId }, source: { type: 'focuser' as const, ...focuserDevice }, coefficient: -100, minimumMove: 10, maximumTotal: 300 }
	const latest = () => events.findLast((event): event is Extract<FocusCompensationEvent, { type: 'focusCompensation:updated' }> => event.type === 'focusCompensation:updated')?.compensation
	const ended = () => events.filter((event): event is Extract<FocusCompensationEvent, { type: 'focusCompensation:ended' }> => event.type === 'focusCompensation:ended')
	const position = () => focusers.mover.position(focuser)
	const setTemperature = (value: number) => (temperature = value)
	return { id, client, manager, operations, focusers, compensation, focuser, camera, focuserId, focuserDevice, request, latest, ended, position, setTemperature }
}

test('a compensated focuser moves before a frame by the coefficient from where it was enabled, past the minimum move and up to the maximum total', async () => {
	const { id, compensation, camera, focuserId, request, latest, position, setTemperature } = await setup()
	const start = position()
	expect(compensation.enable(id, focuserId, request).status).toBe(200)
	expect(latest()).toMatchObject({ phase: 'idle', reference: { temperature: 20, position: start }, applied: 0 })

	setTemperature(19.95)
	expect(await compensation.gate(camera)).toBeUndefined()
	expect(position()).toBe(start)

	setTemperature(18)
	await compensation.gate(camera)
	expect(position()).toBe(start + 200)
	expect(latest()).toMatchObject({ phase: 'idle', temperature: 18, applied: 200 })

	setTemperature(10)
	await compensation.gate(camera)
	expect(position()).toBe(start + 300)
	expect(compensation.snapshot().compensations).toHaveLength(1)
}, 60000)

test('a focuser another operation holds is left alone, a manual move is kept, and an Auto Focus that completes sets the reference', async () => {
	const { id, operations, focusers, compensation, focuser, camera, focuserId, focuserDevice, request, latest, position, setTemperature } = await setup()
	const start = position()
	compensation.enable(id, focuserId, request)

	const hold = operations.coordinator.start<void>('hold', [{ key: resourceKey(focuser), device: focuser }], (context) => {
		const { promise, resolve } = Promise.withResolvers<{ ok: true; value: undefined }>()
		context.signal.addEventListener('abort', () => resolve({ ok: true, value: undefined }))
		return promise
	})
	setTemperature(18)
	await compensation.gate(camera)
	expect(position()).toBe(start)
	expect(latest()?.phase).toBe('busy')
	await hold.cancel()
	await hold.result

	expect(await focusers.mover.moveTo(operations.coordinator, focuser, start + 1000)).toEqual({ ok: true, value: undefined })
	setTemperature(20)
	await compensation.gate(camera)
	expect(position()).toBe(start + 1000)
	expect(latest()).toMatchObject({ reference: { temperature: 20, position: start + 1000 }, applied: 0 })

	// Auto Focus leaves the focuser at its best focus, found at 15 °C.
	expect(await focusers.mover.moveTo(operations.coordinator, focuser, start + 400)).toEqual({ ok: true, value: undefined })
	const session = { focuser: focuserDevice, request: { temperatureSource: request.source }, state: 'completed', finalPosition: start + 400, temperature: 15 } as AutoFocusSessionSummary
	compensation.consume({ type: 'autofocus:updated', session })
	expect(latest()?.reference).toEqual({ temperature: 15, position: start + 400 })
	setTemperature(14)
	await compensation.gate(camera)
	expect(position()).toBe(start + 500)
	expect(latest()?.applied).toBe(100)
}, 60000)

test('enabling needs a coefficient and a thermometer that reports, and a disconnection or a disable ends it', async () => {
	const { id, client, manager, compensation, focuserId, request, ended } = await setup()
	expect(compensation.enable(id, focuserId, { ...request, coefficient: 0 }).status).toBe(422)
	expect(compensation.enable(id, focuserId, { ...request, source: { ...request.source, deviceId: 'nothing' } }).status).toBe(422)

	expect(compensation.enable(id, focuserId, request).status).toBe(200)
	expect((await compensation.enable(id, focuserId, request).json()) as unknown).toMatchObject({ deviceId: focuserId })
	expect(compensation.disable(id, focuserId).status).toBe(204)
	expect(ended()).toMatchObject([{ reason: 'disabled', deviceId: focuserId }])

	compensation.enable(id, focuserId, request)
	manager.devices.switch(client, focuserId, false)
	await waitUntil(() => ended().length === 2)
	expect(ended()[1].reason).toBe('disconnected')
	expect(compensation.snapshot().compensations).toEqual([])
}, 60000)

test('a stop of the focuser during a compensation move ends it as stopped', async () => {
	const { id, focusers, compensation, focuser, camera, focuserId, request, ended, setTemperature } = await setup()
	compensation.enable(id, focuserId, { ...request, coefficient: -20000, maximumTotal: 40000 })
	setTemperature(18)
	const gated = compensation.gate(camera)
	await waitUntil(() => focuser.moving)
	await focusers.stop(id, focuserId)
	expect(await gated).toBeUndefined()
	expect(ended()).toMatchObject([{ reason: 'stopped' }])
}, 60000)

test('admitted under a reservation of the focuser, it moves inside it, and ends once the reservation is released', async () => {
	const { id, operations, compensation, focuser, camera, focuserId, request, latest, ended, position, setTemperature } = await setup()
	const start = position()
	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
	if (!reserved.ok) throw new Error('not reserved')
	const invocation = { reservation: reserved.reservation }

	// A compensation a person enabled leaves the reserved focuser alone, and keeps a caller from admitting its own.
	expect(compensation.enable(id, focuserId, request).status).toBe(200)
	setTemperature(18)
	await compensation.gate(camera)
	expect(latest()?.phase).toBe('busy')
	expect(position()).toBe(start)
	expect(compensation.admit(id, focuserId, request, invocation)).toMatchObject({ ok: false, status: 409, code: 'conflict' })
	compensation.disable(id, focuserId)

	setTemperature(20)
	expect(compensation.admit(id, focuserId, request, invocation)).toMatchObject({ ok: true, compensation: { reference: { temperature: 20, position: start } } })
	expect(compensation.admit(id, focuserId, request, invocation)).toMatchObject({ ok: true })
	setTemperature(18)
	await compensation.gate(camera)
	expect(position()).toBe(start + 200)
	expect(latest()).toMatchObject({ phase: 'idle', applied: 200 })

	reserved.reservation.release()
	compensation.consume({ type: 'operation:updated', operation: {} as never })
	expect(ended().at(-1)).toMatchObject({ reason: 'released' })
	expect(compensation.snapshot().compensations).toHaveLength(0)
	expect(compensation.admit(id, focuserId, request, invocation)).toMatchObject({ ok: false, status: 409, code: 'busy' })
}, 60000)

test('a compensation whose reservation was released without an event gives way to the admission of the next reservation', async () => {
	const { id, operations, compensation, focuser, focuserId, request, ended } = await setup()
	const first = operations.arbiter.reserve({ id: 'first', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
	if (!first.ok) throw new Error('not reserved')
	expect(compensation.admit(id, focuserId, request, { reservation: first.reservation })).toMatchObject({ ok: true })

	first.reservation.release()
	const second = operations.arbiter.reserve({ id: 'second', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
	if (!second.ok) throw new Error('not reserved')
	expect(compensation.admit(id, focuserId, request, { reservation: second.reservation })).toMatchObject({ ok: true })
	expect(ended().at(-1)).toMatchObject({ reason: 'released' })
	expect(compensation.snapshot().compensations).toHaveLength(1)
	second.reservation.release()
}, 60000)

test('an Auto Focus that read another thermometer sets the reference at the temperature of the compensation thermometer', async () => {
	const { id, focusers, operations, compensation, focuser, camera, focuserId, focuserDevice, request, latest, position } = await setup()
	const start = position()
	compensation.enable(id, focuserId, request)

	expect(await focusers.mover.moveTo(operations.coordinator, focuser, start + 400)).toEqual({ ok: true, value: undefined })
	const weather = { type: 'weather' as const, connectionId: id, deviceId: 'station' }
	const session = { focuser: focuserDevice, request: { temperatureSource: weather }, state: 'completed', finalPosition: start + 400, temperature: 15 } as AutoFocusSessionSummary
	compensation.consume({ type: 'autofocus:updated', session })
	expect(latest()?.reference).toEqual({ temperature: 20, position: start + 400 })
	await compensation.gate(camera)
	expect(position()).toBe(start + 400)
}, 60000)

test('under a reservation, a drain of its move leaves it compensating, Stop on the focuser ends it as stopped, and a revoke ends it as released', async () => {
	const { id, operations, focusers, compensation, focuser, camera, focuserId, request, latest, ended, setTemperature } = await setup()
	const long = { ...request, coefficient: -20000, maximumTotal: 40000 }
	let reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
	if (!reserved.ok) throw new Error('not reserved')
	expect(compensation.admit(id, focuserId, long, { reservation: reserved.reservation })).toMatchObject({ ok: true })

	// A sequence pausing drains its reservation, which keeps the focuser.
	setTemperature(18)
	let gated = compensation.gate(camera)
	await waitUntil(() => focuser.moving)
	await operations.coordinator.drainByReservationOwner(reserved.reservation.token.owner)
	expect(await gated).toBeUndefined()
	expect(ended()).toEqual([])
	expect(latest()?.phase).toBe('idle')

	// It moves again at the next frame, and Safety taking the focuser back ends it silently.
	gated = compensation.gate(camera)
	expect(latest()?.phase).toBe('moving')
	await waitUntil(() => focuser.moving)
	await operations.revoke(focuser)
	await gated
	compensation.consume({ type: 'operation:updated', operation: {} as never })
	expect(ended()).toMatchObject([{ reason: 'released' }])
	await waitUntil(() => !focuser.moving)

	// Stop on the focuser during a move of a reserved compensation ends it as stopped.
	reserved = operations.arbiter.reserve({ id: 'next', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
	if (!reserved.ok) throw new Error('not reserved')
	expect(compensation.admit(id, focuserId, long, { reservation: reserved.reservation })).toMatchObject({ ok: true })
	setTemperature(16)
	gated = compensation.gate(camera)
	await waitUntil(() => focuser.moving)
	await focusers.stop(id, focuserId)
	await gated
	expect(ended()).toMatchObject([{ reason: 'released' }, { reason: 'stopped' }])
	reserved.reservation.release()
}, 60000)
