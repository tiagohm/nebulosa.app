import { afterEach, describe, expect, test } from 'bun:test'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { CommandAccepted } from './commands'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { type OperationEvent, OperationRegistry } from './operations'
import { WheelCommands } from './wheels'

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

// Simulator connection with its filter wheel connected.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const events: OperationEvent[] = []
	const operations = new OperationRegistry(manager.devices, (event) => events.push(event))
	disposables.push(operations)
	const focusers = new FocuserCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const commands = new WheelCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, focusers)
	disposables.push(commands)
	const list = manager.devices.list(client)
	const wheelId = list.find((d) => d.type === 'wheel')!.id
	const focuserId = list.find((d) => d.type === 'focuser')!.id
	const cameraId = list.find((d) => d.type === 'camera')!.id
	manager.devices.switch(client, wheelId, true)
	manager.devices.switch(client, focuserId, true)
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	await waitUntil(() => wheel.connected && wheel.count > 0 && operations.available(wheel) && focuser.connected && focuser.canAbsoluteMove && operations.available(focuser))
	return { id, client, manager, commands, focusers, operations, events, wheel, wheelId, focuser, focuserId, cameraId }
}

test('changes to a 0-based slot and resolves once the wheel stands at it', async () => {
	const { id, client, manager, commands, events, wheel, wheelId } = await setup()
	const target = (wheel.position + 3) % wheel.count

	const response = commands.move(id, wheelId, { token: 'move', slot: target })
	expect(response.status).toBe(202)
	const { operationId } = (await response.json()) as CommandAccepted
	expect(commands.move(id, wheelId, { token: 'other', slot: 0 }).status).toBe(409)

	await waitUntil(() => events.some((event) => event.operation.operationId === operationId && event.operation.state !== 'running'), 30000)
	expect(events.at(-1)?.operation).toMatchObject({ kind: 'wheel.move', state: 'succeeded' })
	expect(wheel.position).toBe(target)
	expect(manager.devices.state(client, 'wheel', wheelId)).toMatchObject({ position: target, count: 8, names: expect.arrayContaining(['L']) as string[] })
}, 40000)

test('refuses a slot the wheel does not have and renames the slots', async () => {
	const { id, commands, wheel, wheelId } = await setup()

	expect(commands.move(id, wheelId, { token: 'a', slot: wheel.count }).status).toBe(422)
	expect(commands.move(id, wheelId, { token: 'b', slot: -1 }).status).toBe(422)

	const names = Array.from({ length: wheel.count }, (_, i) => `F${i + 1}`)
	expect((await commands.setNames(id, wheelId, { names })).status).toBe(204)
	await waitUntil(() => wheel.names[0] === 'F1')
})

test('a move under a reservation runs and ends while a manual move is refused', async () => {
	const { id, commands, operations, wheel, wheelId } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'run', kind: 'test' }, [{ key: resourceKey(wheel), device: wheel }])
	if (!reserved.ok) throw new Error('not reserved')
	const invocation = { reservation: reserved.reservation }
	const target = (wheel.position + 2) % wheel.count

	expect(commands.move(id, wheelId, { token: 'manual', slot: target }).status).toBe(409)

	const admitted = commands.admitMove(id, wheelId, { token: 'reserved', slot: target }, invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	expect(commands.admitMove(id, wheelId, { token: 'reserved', slot: target }, invocation)).toMatchObject({ ok: true, admission: { record: admitted.admission.record, repeated: true } })
	expect(commands.admitMove(id, wheelId, { token: 'second', slot: 0 }, invocation)).toMatchObject({ ok: false, status: 409, code: 'busy' })

	expect(await admitted.admission.finished).toMatchObject({ kind: 'wheel.move', state: 'succeeded' })
	expect(wheel.position).toBe(target)
	expect(commands.admitMove(id, 'none', { token: 'none', slot: 0 }, invocation)).toMatchObject({ ok: false, status: 404, code: 'notFound' })
	reserved.reservation.release()
}, 40000)

describe('focus offsets', () => {
	// Offsets of the eight slots: L 0, R +10, G +20, B unknown, then +40 for the rest.
	const OFFSETS = [0, 10, 20, null, 40, 40, 40, 40]

	// Moves the wheel to a slot and the focuser to a position, without offsets.
	async function place(context: Awaited<ReturnType<typeof setup>>, slot: number, position: number) {
		const { id, wheelId, commands, focusers, operations, focuser, wheel } = context
		const moved = commands.admitMove(id, wheelId, { token: Bun.randomUUIDv7(), slot })
		if (!moved.ok) throw new Error(moved.error)
		await moved.admission.finished
		expect(await focusers.mover.moveTo(operations.coordinator, focuser, position)).toMatchObject({ ok: true })
		expect(wheel.position).toBe(slot)
	}

	test('a change applies the difference of the offsets after the wheel arrived, holding both devices', async () => {
		const context = await setup()
		const { id, commands, focusers, focuser, focuserId, wheel, wheelId } = context
		await place(context, 0, 30000)
		const focus = { focuser: { connectionId: id, deviceId: focuserId }, offsets: OFFSETS }

		const there = commands.admitMove(id, wheelId, { token: 'there', slot: 2, focus })
		if (!there.ok) throw new Error(there.error)
		expect(there.admission.record.devices).toEqual([
			{ connectionId: id, deviceId: wheelId },
			{ connectionId: id, deviceId: focuserId },
		])
		expect(await there.admission.finished).toMatchObject({ kind: 'wheel.move', state: 'succeeded' })
		expect(wheel.position).toBe(2)
		expect(focusers.mover.position(focuser)).toBe(30020)

		const back = commands.admitMove(id, wheelId, { token: 'back', slot: 1, focus })
		if (!back.ok) throw new Error(back.error)
		expect(await back.admission.finished).toMatchObject({ state: 'succeeded' })
		expect(focusers.mover.position(focuser)).toBe(30010)
		expect(commands.admitMove(id, wheelId, { token: 'back', slot: 1, focus })).toMatchObject({ ok: true, admission: { repeated: true } })
		expect(focusers.mover.position(focuser)).toBe(30010)
	}, 60000)

	test('a slot without an offset changes the filter and leaves the focuser', async () => {
		const context = await setup()
		const { id, commands, focusers, focuser, focuserId, wheel, wheelId } = context
		await place(context, 0, 30000)

		const admitted = commands.admitMove(id, wheelId, { token: 'unknown', slot: 3, focus: { focuser: { connectionId: id, deviceId: focuserId }, offsets: OFFSETS } })
		if (!admitted.ok) throw new Error(admitted.error)
		expect(await admitted.admission.finished).toMatchObject({ state: 'succeeded' })
		expect(wheel.position).toBe(3)
		expect(focusers.mover.position(focuser)).toBe(30000)

		const shorter = commands.admitMove(id, wheelId, { token: 'shorter', slot: 6, focus: { focuser: { connectionId: id, deviceId: focuserId }, offsets: [0, 10] } })
		if (!shorter.ok) throw new Error(shorter.error)
		expect(await shorter.admission.finished).toMatchObject({ state: 'succeeded' })
		expect(focusers.mover.position(focuser)).toBe(30000)
	}, 60000)

	test('a target outside the travel or a busy focuser is refused before the wheel moves', async () => {
		const context = await setup()
		const { id, commands, focuser, focuserId, wheel, wheelId, operations } = context
		await place(context, 0, focuser.position.max - 5)
		const focus = { focuser: { connectionId: id, deviceId: focuserId }, offsets: OFFSETS }

		expect(commands.admitMove(id, wheelId, { token: 'far', slot: 4, focus })).toMatchObject({ ok: false, status: 422, code: 'unsupported' })
		expect(wheel.position).toBe(0)

		const reserved = operations.arbiter.reserve({ id: 'other', kind: 'test' }, [{ key: resourceKey(focuser), device: focuser }])
		if (!reserved.ok) throw new Error('not reserved')
		expect(commands.admitMove(id, wheelId, { token: 'busy', slot: 1, focus })).toMatchObject({ ok: false, status: 409, code: 'busy' })
		expect(commands.admitMove(id, wheelId, { token: 'plain', slot: 1 })).toMatchObject({ ok: true })
		reserved.reservation.release()
	}, 60000)

	test('a busy camera of the setup refuses a change with offsets', async () => {
		const context = await setup()
		const { id, client, manager, commands, focuserId, wheelId, operations, cameraId } = context
		manager.devices.switch(client, cameraId, true)
		const camera = manager.devices.camera(client, cameraId)!
		await waitUntil(() => camera.connected && operations.available(camera))
		const reserved = operations.arbiter.reserve({ id: 'capture', kind: 'test' }, [{ key: resourceKey(camera), device: camera }])
		if (!reserved.ok) throw new Error('not reserved')

		const focus = { focuser: { connectionId: id, deviceId: focuserId }, offsets: OFFSETS, camera: { connectionId: id, deviceId: cameraId } }
		expect(commands.admitMove(id, wheelId, { token: 'exposing', slot: 1, focus })).toMatchObject({ ok: false, status: 409, code: 'busy' })
		reserved.reservation.release()
	}, 60000)

	test('a change under a reservation needs the focuser reserved too', async () => {
		const context = await setup()
		const { id, commands, focusers, focuser, focuserId, wheel, wheelId, operations } = context
		await place(context, 0, 30000)
		const focus = { focuser: { connectionId: id, deviceId: focuserId }, offsets: OFFSETS }
		const onlyWheel = operations.arbiter.reserve({ id: 'wheel', kind: 'test' }, [{ key: resourceKey(wheel), device: wheel }])
		if (!onlyWheel.ok) throw new Error('not reserved')
		expect(commands.admitMove(id, wheelId, { token: 'wheel', slot: 1, focus }, { reservation: onlyWheel.reservation })).toMatchObject({ ok: false, code: 'busy' })
		onlyWheel.reservation.release()

		const both = operations.arbiter.reserve({ id: 'both', kind: 'test' }, [
			{ key: resourceKey(wheel), device: wheel },
			{ key: resourceKey(focuser), device: focuser },
		])
		if (!both.ok) throw new Error('not reserved')
		const admitted = commands.admitMove(id, wheelId, { token: 'both', slot: 2, focus }, { reservation: both.reservation })
		if (!admitted.ok) throw new Error(admitted.error)
		expect(await admitted.admission.finished).toMatchObject({ state: 'succeeded' })
		expect(focusers.mover.position(focuser)).toBe(30020)
		both.reservation.release()
	}, 60000)
})
