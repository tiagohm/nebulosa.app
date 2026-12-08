import { describe, expect, test } from 'bun:test'
import type { DomeSlaving } from 'api'
import { proxy } from 'valtio'
import { applyDomeSlavingSnapshot, type DomeSlavingMirror, domeSlavingKey, enableDomeSlaving, handleDomeSlavingEvent, refreshDomeSlaving } from './domeslaving'

function newState() {
	return proxy<DomeSlavingMirror>({ slavings: {}, pending: {}, errors: {} })
}

const GEOMETRY = { radius: 2.5, northDisplacement: 0, eastDisplacement: 0, upDisplacement: 0, otaOffset: 0, tolerance: 2, interval: 5 }

function slaving(overrides: Partial<DomeSlaving> = {}): DomeSlaving {
	return { slavingId: 's1', connectionId: 'c', deviceId: 'dome', mount: { connectionId: 'c', deviceId: 'mount' }, cameras: [], geometry: GEOMETRY, phase: 'ready', startedAt: 0, ...overrides }
}

const KEY = domeSlavingKey('c', 'dome')

describe('dome slaving mirror', () => {
	test('applies updates and removals', () => {
		const state = newState()
		handleDomeSlavingEvent(state, { type: 'domeSlaving:updated', connectionId: 'c', deviceId: 'dome', slaving: slaving({ phase: 'moving' }) })
		expect(state.slavings[KEY]?.phase).toBe('moving')
		handleDomeSlavingEvent(state, { type: 'domeSlaving:updated', connectionId: 'c', deviceId: 'dome' })
		expect(state.slavings).toEqual({})
	})

	test('a snapshot never overwrites a slaving an event updated while it was in flight', async () => {
		const state = newState()
		const { promise, resolve } = Promise.withResolvers<Response>()
		const refreshing = refreshDomeSlaving(state, () => promise)
		handleDomeSlavingEvent(state, { type: 'domeSlaving:updated', connectionId: 'c', deviceId: 'dome', slaving: slaving({ phase: 'holding' }) })
		resolve(Response.json({ slavings: [slaving(), slaving({ deviceId: 'other' })] }))
		await refreshing
		expect(state.slavings[KEY]?.phase).toBe('holding')
		expect(state.slavings[domeSlavingKey('c', 'other')]).toBeDefined()
		applyDomeSlavingSnapshot(state, { slavings: [] })
		expect(state.slavings).toEqual({})
	})

	test('an enabled slaving is applied at once, and a refusal is kept with nothing pending', async () => {
		const state = newState()
		const request = { mount: { connectionId: 'c', deviceId: 'mount' }, cameras: [], geometry: GEOMETRY }
		expect(await enableDomeSlaving(state, 'c', 'dome', request, () => Promise.resolve(Response.json(slaving())))).toBeTrue()
		expect(state.slavings[KEY]?.slavingId).toBe('s1')
		expect(await enableDomeSlaving(state, 'c', 'other', request, () => Promise.resolve(Response.json({ error: 'The dome is busy', code: 'busy' }, { status: 409 })))).toBeFalse()
		expect(state.errors[domeSlavingKey('c', 'other')]).toContain('busy')
		expect(state.pending).toEqual({})
	})

	test('the end of a slaving that arrives before the answer of its enable is not undone by it', async () => {
		const state = newState()
		const request = { mount: { connectionId: 'c', deviceId: 'mount' }, cameras: [], geometry: GEOMETRY }
		const response = Promise.withResolvers<Response>()
		const enabling = enableDomeSlaving(state, 'c', 'dome', request, () => response.promise)
		handleDomeSlavingEvent(state, { type: 'domeSlaving:updated', connectionId: 'c', deviceId: 'dome', slaving: slaving() })
		handleDomeSlavingEvent(state, { type: 'domeSlaving:updated', connectionId: 'c', deviceId: 'dome' })
		response.resolve(Response.json(slaving()))
		expect(await enabling).toBeTrue()
		expect(state.slavings).toEqual({})
	})
})
