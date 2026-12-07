import { afterEach, expect, test } from 'bun:test'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { CameraCooling, type CameraCoolRequest } from './cameracooling'
import { CameraCommands } from './cameras'
import type { CommandAccepted } from './commands'
import { ConnectionManager } from './connection'
import { type OperationEvent, OperationRegistry } from './operations'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 10000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

let tokens = 0

// Simulator connection with its camera connected, starting at its ambient temperature with the cooler off.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const events: OperationEvent[] = []
	const operations = new OperationRegistry(manager.devices, (event) => events.push(event))
	disposables.push(operations)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const cameras = new CameraCommands(manager.devices, resolve, operations)
	disposables.push(cameras)
	const cooling = new CameraCooling(manager.devices, resolve, operations, cameras.commander)
	disposables.push(cooling)
	const cameraId = manager.devices.list(client).find((d) => d.type === 'camera')!.id
	manager.devices.switch(client, cameraId, true)
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => camera.connected && camera.hasCoolerControl && camera.canSetTemperature && camera.hasThermometer && operations.available(camera))
	return { id, cameras, cooling, operations, events, camera, cameraId }
}

// A cooling of its own to target, fast enough for the simulator.
function coolRequest(target: number, patch: Partial<CameraCoolRequest> = {}): CameraCoolRequest {
	return { token: `token-${tokens++}`, target, rate: 120, tolerance: 0.5, hold: 0.5, timeout: 30, ...patch }
}

// Resolves once the operation reported its outcome and returns its final record.
async function outcome(events: readonly OperationEvent[], operationId: string) {
	await waitUntil(() => events.some((event) => event.operation.operationId === operationId && event.operation.state !== 'running'), 60000)
	return events.findLast((event) => event.operation.operationId === operationId)!.operation
}

// Progress messages published by an operation, in order.
function progressOf(events: readonly OperationEvent[], operationId: string) {
	return events.flatMap(({ operation }) => (operation.operationId === operationId && operation.progress ? [operation.progress] : []))
}

test('a cooling ramps the setpoint, then holds the sensor inside the tolerance', async () => {
	const { id, cooling, events, camera, cameraId } = await setup()
	const target = Math.round(camera.temperature) - 6

	const response = cooling.startCooling(id, cameraId, coolRequest(target))
	expect(response.status).toBe(202)
	const { operationId } = (await response.json()) as CommandAccepted
	expect(await outcome(events, operationId)).toMatchObject({ kind: 'camera.cool', state: 'succeeded' })

	expect(camera.cooler).toBeTrue()
	expect(Math.abs(camera.temperature - target)).toBeLessThanOrEqual(0.5)
	const steps = progressOf(events, operationId)
	expect(steps[0]).toMatchObject({ step: 1, steps: 2 })
	expect(steps[0].message).toStartWith('Ramping to')
	expect(steps.at(-1)).toMatchObject({ step: 2, steps: 2 })
	expect(steps.at(-1)!.message).toStartWith(`Stabilizing at ${target.toFixed(1)} °C`)
}, 60000)

test('a cooling admitted under a reservation is refused to the routes and to another reservation', async () => {
	const { id, cameras, cooling, operations, camera, cameraId } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'run', kind: 'test' }, [{ key: resourceKey(camera), device: camera }])
	if (!reserved.ok) throw new Error('not reserved')
	const invocation = { reservation: reserved.reservation }
	const other = operations.arbiter.reserve({ id: 'other', kind: 'test' }, [])
	if (!other.ok) throw new Error('not reserved')
	const target = Math.round(camera.temperature) - 4

	expect(cooling.startCooling(id, cameraId, coolRequest(target)).status).toBe(409)
	expect((await cameras.setCooler(id, cameraId, { enabled: true })).status).toBe(409)
	expect(cooling.admitCool(id, cameraId, coolRequest(target), { reservation: other.reservation })).toMatchObject({ ok: false, status: 409, code: 'busy' })
	expect(await cameras.applyTemperature(id, cameraId, { value: target }, { reservation: other.reservation })).toMatchObject({ ok: false, status: 409, code: 'busy' })

	expect(await cameras.applyCooler(id, cameraId, { enabled: true }, invocation)).toEqual({ ok: true })
	const request = coolRequest(target)
	const admitted = cooling.admitCool(id, cameraId, request, invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	expect(cooling.admitCool(id, cameraId, request, invocation)).toMatchObject({ ok: true, admission: { repeated: true, record: { operationId: admitted.admission.record.operationId } } })
	expect(await admitted.admission.finished).toMatchObject({ kind: 'camera.cool', state: 'succeeded' })

	other.reservation.release()
	reserved.reservation.release()
	expect(operations.available(camera)).toBeTrue()
}, 60000)

test('a target the sensor never reaches times out and leaves the cooler on', async () => {
	const { id, cooling, events, camera, cameraId } = await setup()
	const { operationId } = (await cooling.startCooling(id, cameraId, coolRequest(camera.temperature - 40, { rate: undefined, hold: 1, timeout: 0.5 })).json()) as CommandAccepted
	expect(await outcome(events, operationId)).toMatchObject({ state: 'failed', reason: 'timeout' })
	expect(camera.cooler).toBeTrue()
}, 60000)

test('a warm-up ramps the setpoint up to the warm target, then switches the cooler off', async () => {
	const { id, cooling, events, camera, cameraId } = await setup()
	const ambient = Math.round(camera.temperature)
	const cooled = (await cooling.startCooling(id, cameraId, coolRequest(ambient - 6)).json()) as CommandAccepted
	expect(await outcome(events, cooled.operationId)).toMatchObject({ state: 'succeeded' })

	const warmTarget = ambient - 2
	const response = cooling.startWarming(id, cameraId, { token: `token-${tokens++}`, target: warmTarget, rate: 120, tolerance: 0.5, timeout: 30 })
	expect(response.status).toBe(202)
	const { operationId } = (await response.json()) as CommandAccepted
	expect(await outcome(events, operationId)).toMatchObject({ kind: 'camera.warm', state: 'succeeded' })
	expect(camera.cooler).toBeFalse()
	expect(progressOf(events, operationId).at(-1)).toMatchObject({ step: 3, steps: 3, message: 'Switching the cooler off' })

	// A cooler already off has nothing to warm.
	const again = (await cooling.startWarming(id, cameraId, { token: `token-${tokens++}`, target: warmTarget, tolerance: 0.5, timeout: 30 }).json()) as CommandAccepted
	expect(await outcome(events, again.operationId)).toMatchObject({ state: 'succeeded' })
}, 60000)

test('a stop ends a cooling where its ramp left the setpoint, and never a capture', async () => {
	const { id, cooling, operations, events, camera, cameraId } = await setup()
	const start = camera.temperature
	const { operationId } = (await cooling.startCooling(id, cameraId, coolRequest(start - 20, { rate: 6 })).json()) as CommandAccepted
	await waitUntil(() => progressOf(events, operationId).length > 0 && camera.temperature < start - 0.2)

	expect((await cooling.stopCooling(id, cameraId)).status).toBe(204)
	expect(await outcome(events, operationId)).toMatchObject({ state: 'failed', reason: 'aborted' })
	expect(camera.temperature).toBeGreaterThan(start - 20)
	expect((await cooling.stopCooling(id, cameraId)).status).toBe(404)

	const capture = operations.coordinator.start('test.capture', [{ key: resourceKey(camera), device: camera }], (context) => {
		const { promise, resolve } = Promise.withResolvers<{ readonly ok: true; readonly value: undefined }>()
		context.signal.addEventListener('abort', () => resolve({ ok: true, value: undefined }))
		return promise
	})
	expect(cooling.startCooling(id, cameraId, coolRequest(start - 2)).status).toBe(409)
	expect((await cooling.stopCooling(id, cameraId)).status).toBe(404)
	expect(capture.signal.aborted).toBeFalse()
	await capture.cancel()
}, 60000)
