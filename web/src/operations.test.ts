import { expect, test } from 'bun:test'
import type { OperationRecord } from 'api'
import { proxy } from 'valtio'
import { deviceBusy, handleOperationEvent, operationsEndedBy, type OperationsState, refreshOperations, runningOn } from './operations'

function operation(operationId: string, state: OperationRecord['state'] = 'running', connectionId = 'a', deviceId = 'm1', startedAt = 1): OperationRecord {
	return { operationId, kind: 'mount.slew', devices: [{ connectionId, deviceId }], state, startedAt }
}

function newState() {
	return proxy<OperationsState>({ operations: {} })
}

test('follows operation events and ignores other events', () => {
	const state = newState()

	handleOperationEvent(state, { type: 'connection:close', id: 'a', cause: 'requested' })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('x') })
	expect(state.operations.x?.state).toBe('running')

	handleOperationEvent(state, { type: 'operation:updated', operation: operation('x', 'succeeded') })
	expect(state.operations.x?.state).toBe('succeeded')
})

test('keeps every running operation and only the latest finished ones', () => {
	const state = newState()

	handleOperationEvent(state, { type: 'operation:updated', operation: operation('run') })
	for (let i = 0; i < 40; i++) handleOperationEvent(state, { type: 'operation:updated', operation: operation(`f${i}`, 'failed') })

	expect(state.operations.run).toBeDefined()
	expect(state.operations.f0).toBeUndefined()
	expect(state.operations.f39).toBeDefined()
	expect(Object.keys(state.operations)).toHaveLength(33)
})

test('an operation that started long ago and just finished is kept over those that finished before it', () => {
	const state = newState()

	handleOperationEvent(state, { type: 'operation:updated', operation: operation('long') })
	for (let i = 0; i < 32; i++) handleOperationEvent(state, { type: 'operation:updated', operation: operation(`f${i}`, 'succeeded') })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('long', 'failed') })

	expect(state.operations.long?.state).toBe('failed')
	expect(state.operations.f0).toBeUndefined()
	expect(state.operations.f31).toBeDefined()
})

test('a refresh replaces the running operations with the server list', async () => {
	const state = newState()
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('gone') })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('done', 'succeeded') })

	await refreshOperations(state, () => Promise.resolve(Response.json([operation('other')])))

	expect(Object.keys(state.operations).toSorted()).toEqual(['done', 'other'])
})

test('a refresh never undoes the events that arrive while its request is in flight', async () => {
	const state = newState()
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('slew') })
	const { promise, resolve } = Promise.withResolvers<Response>()
	const refresh = refreshOperations(state, () => promise)

	// The snapshot was taken while the slew ran; the slew then ends and a goto starts before the response arrives.
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('slew', 'succeeded') })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('goto') })
	resolve(Response.json([operation('slew')]))
	await refresh

	expect(state.operations.slew?.state).toBe('succeeded')
	expect(state.operations.goto?.state).toBe('running')

	// A later refresh applies its snapshot as usual.
	await refreshOperations(state, () => Promise.resolve(Response.json([])))
	expect(state.operations.goto).toBeUndefined()
})

test('a device is busy only while a running operation holds exactly it', () => {
	const state = newState()
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('b', 'running', 'a', 'm1', 2) })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('a', 'running', 'a', 'm1', 1) })
	handleOperationEvent(state, { type: 'operation:updated', operation: operation('c', 'failed', 'a', 'm2') })

	expect(runningOn(state, 'a', 'm1').map((o) => o.operationId)).toEqual(['a', 'b'])
	expect(deviceBusy(state, 'b', 'm1')).toBeFalse()
	expect(deviceBusy(state, 'a', 'm2')).toBeFalse()
})

test('a disconnection names each running operation it ends once, with the device it holds', () => {
	const state = newState()
	state.operations.o1 = {
		...operation('o1'),
		devices: [
			{ connectionId: 'a', deviceId: 'm1' },
			{ connectionId: 'a', deviceId: 'g1' },
		],
	}
	state.operations.o2 = operation('o2', 'succeeded')

	expect(
		operationsEndedBy(state, [
			{ connectionId: 'a', id: 'm1', name: 'Mount' },
			{ connectionId: 'a', id: 'g1', name: 'Guider' },
		]),
	).toEqual(['Slew on Mount'])
	expect(operationsEndedBy(state, [{ connectionId: 'a', id: 'x', name: 'Focuser' }])).toEqual([])
})
