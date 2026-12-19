import { afterEach, expect, test } from 'bun:test'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { type OperationContext, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { ConnectionManager } from './connection'
import { type OperationEvent, OperationRegistry, settledResult, type ToolInvocation } from './operations'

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

async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const events: OperationEvent[] = []
	const operations = new OperationRegistry(manager.devices, (event) => events.push(event))
	disposables.push(operations)
	const mountId = manager.devices.list(client).find((d) => d.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected && operations.arbiter.availability(resourceKey(mount)) === 'available')
	return { manager, id, client, operations, events, mount, mountId }
}

// Starts an operation holding a device until its signal aborts.
function hold(operations: OperationRegistry, device: Device) {
	return operations.coordinator.start('test.hold', [{ key: resourceKey(device), device }], (context: OperationContext) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		context.signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
		return promise
	})
}

test('one device is granted to one operation at a time, whichever service starts it', async () => {
	const { operations, mount } = await setup()

	const first = hold(operations, mount)
	const second = hold(operations, mount)

	expect(await second.result).toMatchObject({ ok: false, reason: 'busy' })
	expect(operations.arbiter.availability(resourceKey(mount))).toBe('leased')

	await first.cancel()
	expect(operations.arbiter.availability(resourceKey(mount))).toBe('available')
})

test('a stop cancels every operation and waits for its cleanup, but never longer than its timeout', async () => {
	const { operations, mount } = await setup()
	const stopped = Promise.withResolvers<void>()

	// Holds the mount until aborted, then takes cleanup time to stop it.
	const slow = operations.coordinator.start('test.slow', [{ key: resourceKey(mount), device: mount }], async (context: OperationContext) => {
		const aborted = Promise.withResolvers<void>()
		context.signal.addEventListener('abort', () => aborted.resolve(), { once: true })
		await aborted.promise
		await stopped.promise
		return successfulOperationResult(undefined)
	})

	const start = performance.now()
	await operations.stop(50)
	expect(performance.now() - start).toBeGreaterThanOrEqual(45)
	expect(operations.arbiter.availability(resourceKey(mount))).not.toBe('available')

	stopped.resolve()
	expect(await slow.result).toMatchObject({ ok: false, reason: 'aborted' })

	const quick = hold(operations, mount)
	await operations.stop(10000)
	expect(await quick.result).toMatchObject({ ok: false, reason: 'aborted' })
	expect(operations.arbiter.availability(resourceKey(mount))).toBe('available')
})

test('a stop waits for the work followed after an operation, within what is left of its timeout', async () => {
	const { operations, mount } = await setup()
	const restored = Promise.withResolvers<void>()
	const operation = hold(operations, mount)
	let done = false
	void operations.follow(
		operation.result.then(async () => {
			await restored.promise
			done = true
		}),
	)

	setTimeout(() => restored.resolve(), 30)
	await operations.stop(10000)
	expect(done).toBeTrue()

	const failing = operations.follow(Promise.reject(new Error('lost')))
	expect(await failing).toBeUndefined()

	void operations.follow(new Promise(() => {}))
	const start = performance.now()
	await operations.stop(50)
	expect(performance.now() - start).toBeLessThan(1000)
})

test('lists running operations and publishes their outcome', async () => {
	const { id, operations, events, mount, mountId } = await setup()

	const handle = hold(operations, mount)
	const record = operations.track('mount.slew', [{ connectionId: id, deviceId: mountId }], handle.result)

	expect(record).toMatchObject({ kind: 'mount.slew', state: 'running', devices: [{ connectionId: id, deviceId: mountId }] })
	expect(operations.running()).toEqual([record])
	expect(events).toEqual([{ type: 'operation:updated', operation: record }])

	await handle.cancel()
	await waitUntil(() => events.length === 2)
	expect(events[1].operation).toEqual({ ...record, state: 'failed', reason: 'aborted' })
	expect(operations.running()).toBeEmpty()
})

test('disconnecting a device cancels the operation holding it', async () => {
	const { id, client, manager, operations, events, mount, mountId } = await setup()

	const handle = hold(operations, mount)
	operations.track('mount.slew', [{ connectionId: id, deviceId: mountId }], handle.result)
	manager.devices.switch(client, mountId, false)

	await waitUntil(() => events.length === 2)
	expect(events[1].operation).toMatchObject({ state: 'failed', reason: 'disconnected' })
})

test('a rejected result fails the operation', async () => {
	const { operations, events } = await setup()

	operations.track('mount.slew', [], Promise.reject(new Error('lost')))

	await waitUntil(() => events.length === 2)
	expect(events[1].operation).toMatchObject({ state: 'failed', reason: 'commandFailed', error: 'lost' })
})

test('a repeated command token answers its first operation without starting another', async () => {
	const { id, operations, events, mount, mountId } = await setup()

	expect(operations.available(mount)).toBeTrue()
	let starts = 0
	const handle = hold(operations, mount)
	const start = () => {
		starts++
		return handle.result
	}

	const first = operations.run('mount.slew', [{ connectionId: id, deviceId: mountId }], 'token', start)
	const second = operations.run('mount.slew', [{ connectionId: id, deviceId: mountId }], 'token', start)

	expect(second).toBe(first)
	expect(operations.started('token')).toBe(first)
	expect(operations.started('other')).toBeUndefined()
	expect(starts).toBe(1)
	expect(operations.available(mount)).toBeFalse()

	await handle.cancel()
	await waitUntil(() => events.length === 2)
	expect(operations.run('mount.slew', [], 'token', start)).toBe(first)
	expect(starts).toBe(1)
})

test('an admission answers the end of its exact operation, and a repeated token answers the same one', async () => {
	const { id, operations, mount, mountId } = await setup()
	const handle = hold(operations, mount)

	const first = operations.admit('mount.slew', [{ connectionId: id, deviceId: mountId }], 'token', () => handle.result)
	const second = operations.admit('mount.slew', [{ connectionId: id, deviceId: mountId }], 'token', () => handle.result)

	expect(first.repeated).toBeFalse()
	expect(second).toMatchObject({ record: first.record, repeated: true })
	expect(second.finished).toBe(first.finished)
	expect(operations.repeated('other')).toBeUndefined()

	await handle.cancel()
	expect(await first.finished).toEqual({ ...first.record, state: 'failed', reason: 'aborted' })
	expect(operations.repeated('token')?.record).toBe(first.record)
})

test('a reserved device is admitted only to its reservation, whose scope acquires it', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const reserved = operations.arbiter.reserve({ id: 'run', kind: 'test' }, [{ key, device: mount }])
	if (!reserved.ok) throw new Error('not reserved')
	const other = operations.arbiter.reserve({ id: 'other', kind: 'test' }, [])
	if (!other.ok) throw new Error('not reserved')
	const invocation = { reservation: reserved.reservation }

	expect(operations.admits(mount)).toBeFalse()
	expect(operations.admits(mount, invocation)).toBeTrue()
	expect(operations.admits(mount, { reservation: other.reservation })).toBeFalse()
	expect(operations.scope()).toBe(operations.coordinator)

	expect(await hold(operations, mount).result).toMatchObject({ ok: false, reason: 'busy' })

	const owned = operations.scope(invocation).start('test.hold', [{ key, device: mount }], (context: OperationContext) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		context.signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
		return promise
	})

	await waitUntil(() => operations.arbiter.availability(key) === 'leased')
	expect(operations.admits(mount, invocation)).toBeFalse()

	await owned.cancel()
	expect(operations.arbiter.availability(key)).toBe('reserved')
	reserved.reservation.release()
	expect(operations.admits(mount)).toBeTrue()
})

test('a result whose executor threw settles as a failure', async () => {
	expect(await settledResult(Promise.reject(new Error('boom')))).toEqual({ ok: false, reason: 'commandFailed', error: 'boom' })
	expect(await settledResult(Promise.resolve({ ok: true, value: 1 } as const))).toEqual({ ok: true, value: 1 })
})

test('a revocation of a borrower revokes the reservation that lent it the device, which can no longer take it', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const lender = operations.arbiter.reserve({ id: 'capture', kind: 'test' }, [{ key, device: mount }])
	const borrower = operations.arbiter.reserve({ id: 'flip', kind: 'test' }, [])
	if (!lender.ok || !borrower.ok) throw new Error('not reserved')
	const loan = operations.lend(lender.reservation, borrower.reservation, [key])
	expect(loan).toBeDefined()
	expect(operations.arbiter.reservationOwnerOf(key)?.id).toBe('flip')

	let revoked = 0
	const unwatch = operations.whenRevoked(borrower.reservation, () => revoked++)
	// An operation of the lender, idle while its device is lent, ends with it.
	const idle = operations.scope(lender).start('test.idle', [], ({ signal }: OperationContext) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
		return promise
	})

	await operations.revoke(mount)
	unwatch()
	expect(revoked).toBe(1)
	expect(idle.signal.aborted).toBeTrue()
	expect(operations.arbiter.reservationOwnerOf(key)).toBeUndefined()
	expect(lender.reservation.extend([]).ok).toBeFalse()
	expect(operations.arbiter.acquire({ id: 'dither', kind: 'test' }, [{ key, device: mount }], lender.reservation.token).ok).toBeFalse()
	// Nothing is left to take back, so the lender is not told busy forever, and it learns why.
	expect(loan?.return()).toBe('revoked')
	expect(operations.available(mount)).toBeTrue()
})

test('a loan given back returns the device to the lender, and not while the borrower holds it', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const lender = operations.arbiter.reserve({ id: 'capture', kind: 'test' }, [{ key, device: mount }])
	const borrower = operations.arbiter.reserve({ id: 'flip', kind: 'test' }, [])
	if (!lender.ok || !borrower.ok) throw new Error('not reserved')
	const loan = operations.lend(lender.reservation, borrower.reservation, [key])!

	const held = operations.scope(borrower).start('test.hold', [{ key, device: mount }], ({ signal }: OperationContext) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
		return promise
	})
	await waitUntil(() => operations.arbiter.availability(key) === 'leased')
	expect(loan.return()).toBe('busy')

	await held.cancel()
	expect(loan.return()).toBe('returned')
	expect(operations.arbiter.reservationOwnerOf(key)?.id).toBe('capture')
	lender.reservation.release()
	borrower.reservation.release()
})

test('a revocation frees the devices no operation holds at once, while another one of the reservation still stops', async () => {
	const { manager, client, operations, mount } = await setup()
	const cameraId = manager.devices.list(client).find((d) => d.type === 'camera')!.id
	manager.devices.switch(client, cameraId, true)
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => camera.connected && operations.arbiter.availability(resourceKey(camera)) === 'available')

	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [
		{ key: resourceKey(mount), device: mount },
		{ key: resourceKey(camera), device: camera },
	])
	if (!reserved.ok) throw new Error('not reserved')
	// A frame of the reservation still downloading, whose cleanup ends only once it arrived.
	const arrived = Promise.withResolvers<void>()
	operations.coordinator.reservedScope(reserved.reservation).start('test.frame', [{ key: resourceKey(camera), device: camera }], async ({ signal }: OperationContext) => {
		await new Promise<void>((resolve) => {
			signal.addEventListener('abort', () => resolve())
		})
		await arrived.promise
		return successfulOperationResult(undefined)
	})
	await waitUntil(() => operations.arbiter.availability(resourceKey(camera)) === 'leased')

	const revoking = operations.revoke(mount)
	expect(operations.arbiter.reservationOwnerOf(resourceKey(mount))).toBeUndefined()
	expect(operations.available(mount)).toBeTrue()
	expect(operations.arbiter.availability(resourceKey(camera))).toBe('leased')
	expect(reserved.reservation.extend([]).ok).toBeFalse()

	arrived.resolve()
	await revoking
	expect(operations.available(camera)).toBeTrue()
})

test('a loan whose borrower was released is given back by reserving the devices again, unless another operation took one', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const lender = operations.arbiter.reserve({ id: 'capture', kind: 'test' }, [{ key, device: mount }])
	const borrower = operations.arbiter.reserve({ id: 'flip', kind: 'test' }, [])
	if (!lender.ok || !borrower.ok) throw new Error('not reserved')
	const loan = operations.lend(lender.reservation, borrower.reservation, [key])!
	borrower.reservation.release()

	const manual = hold(operations, mount)
	await waitUntil(() => operations.arbiter.availability(key) === 'leased')
	expect(loan.return()).toBe('busy')

	await manual.cancel()
	expect(loan.return()).toBe('returned')
	expect(operations.arbiter.reservationOwnerOf(key)?.id).toBe('capture')
	lender.reservation.release()
})

test('a loan of a lender its holder released has nothing left to take back', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const lender = operations.arbiter.reserve({ id: 'capture', kind: 'test' }, [{ key, device: mount }])
	const borrower = operations.arbiter.reserve({ id: 'flip', kind: 'test' }, [])
	if (!lender.ok || !borrower.ok) throw new Error('not reserved')
	const loan = operations.lend(lender.reservation, borrower.reservation, [key])!
	lender.reservation.release()

	expect(loan.return()).toBe('returned')
	expect(operations.arbiter.reservationOwnerOf(key)?.id).toBe('flip')
	borrower.reservation.release()
})

test('a session admitted under a reservation lends what it holds to that same reservation as guest, as guiding suspended for a flip of the same run does', async () => {
	const { operations, mount } = await setup()
	const key = resourceKey(mount)
	const reserved = operations.arbiter.reserve({ id: 'run', kind: 'sequencer.run' }, [{ key, device: mount }])
	if (!reserved.ok) throw new Error('not reserved')
	const invocation: ToolInvocation = { reservation: reserved.reservation }
	const loop = operations.scope(invocation).start('test.guiding', [{ key, device: mount }], ({ signal }: OperationContext) => {
		const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
		signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
		return promise
	})
	await waitUntil(() => operations.arbiter.availability(key) === 'leased')
	const root = operations.arbiter.snapshot(key).owner

	expect(reserved.reservation.extend([{ key, device: mount, guest: root }]).ok).toBeTrue()
	await loop.cancel()
	expect(operations.reserves(mount, invocation)).toBeTrue()
	expect(operations.admits(mount, invocation)).toBeTrue()
	expect(await hold(operations, mount).result).toMatchObject({ ok: false, reason: 'busy' })
	reserved.reservation.release()
})

test('every caller asking to be told of a revocation is told once, and one that stopped asking is not', async () => {
	const { operations, mount } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'run', kind: 'test' }, [{ key: resourceKey(mount), device: mount }])
	if (!reserved.ok) throw new Error('not reserved')
	const told: string[] = []
	operations.whenRevoked(reserved.reservation, () => told.push('run'))
	const unwatch = operations.whenRevoked(reserved.reservation, () => told.push('flip'))
	operations.whenRevoked(reserved.reservation, () => told.push('tool'))
	unwatch()

	await operations.revoke(mount)
	expect(told).toEqual(['run', 'tool'])
})
