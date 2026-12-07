import { describe, expect, test } from 'bun:test'
import type { FocusCompensation } from 'api'
import { proxy } from 'valtio'
import { applyFocusCompensationSnapshot, enableFocusCompensation, type FocusCompensationMirror, focusCompensationKey, handleFocusCompensationEvent, refreshFocusCompensation } from './focuscompensation'

function newState() {
	return proxy<FocusCompensationMirror>({ compensations: {}, pending: {}, errors: {} })
}

const REQUEST = { camera: { connectionId: 'c', deviceId: 'camera' }, source: { type: 'focuser' as const, connectionId: 'c', deviceId: 'focuser' }, coefficient: -100, minimumMove: 10, maximumTotal: 300 }

function compensation(overrides: Partial<FocusCompensation> = {}): FocusCompensation {
	return { compensationId: 'k1', connectionId: 'c', deviceId: 'focuser', request: REQUEST, phase: 'idle', reference: { temperature: 20, position: 50000 }, applied: 0, startedAt: 0, ...overrides }
}

const KEY = focusCompensationKey('c', 'focuser')

describe('temperature compensation mirror', () => {
	test('applies updates and removals', () => {
		const state = newState()
		handleFocusCompensationEvent(state, { type: 'focusCompensation:updated', connectionId: 'c', deviceId: 'focuser', compensation: compensation({ phase: 'moving' }) })
		expect(state.compensations[KEY]?.phase).toBe('moving')
		handleFocusCompensationEvent(state, { type: 'focusCompensation:updated', connectionId: 'c', deviceId: 'focuser' })
		expect(state.compensations).toEqual({})
	})

	test('a snapshot never overwrites a compensation an event updated while it was in flight', async () => {
		const state = newState()
		const { promise, resolve } = Promise.withResolvers<Response>()
		const refreshing = refreshFocusCompensation(state, () => promise)
		handleFocusCompensationEvent(state, { type: 'focusCompensation:updated', connectionId: 'c', deviceId: 'focuser', compensation: compensation({ applied: 120 }) })
		resolve(Response.json({ compensations: [compensation(), compensation({ deviceId: 'other' })] }))
		await refreshing
		expect(state.compensations[KEY]?.applied).toBe(120)
		expect(state.compensations[focusCompensationKey('c', 'other')]).toBeDefined()
		applyFocusCompensationSnapshot(state, { compensations: [] })
		expect(state.compensations).toEqual({})
	})

	test('an enabled compensation is applied at once, and a refusal is kept with nothing pending', async () => {
		const state = newState()
		const urls: string[] = []
		const accepted = await enableFocusCompensation(state, 'c', 'focuser', REQUEST, (url) => {
			urls.push(url)
			return Promise.resolve(Response.json(compensation()))
		})
		expect(accepted).toBeTrue()
		expect(urls).toEqual(['/api/connections/c/focusers/focuser/compensation/enable'])
		expect(state.compensations[KEY]).toBeDefined()

		const refused = await enableFocusCompensation(state, 'c', 'other', REQUEST, () => Promise.resolve(Response.json({ error: 'The thermometer reports no temperature', code: 'unsupported' }, { status: 422 })))
		expect(refused).toBeFalse()
		expect(state.errors[focusCompensationKey('c', 'other')]).toBe('The thermometer reports no temperature')
		expect(state.pending).toEqual({})
	})
})
