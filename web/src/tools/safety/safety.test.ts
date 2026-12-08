import { describe, expect, test } from 'bun:test'
import type { SafetyArm, SafetyTransition } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_CAMERA_COOLING_SETTINGS, DEFAULT_SAFETY_PREFERENCE } from '../../profile/schema'
import { armSafety, handleSafetyEvent, loadSafetyTransitions, refreshSafety, type SafetyMirror, safetyHeadline, safetyKey, safetyOpeningRefusal, safetyPolicy, setupSafetyArm, setupSafetyPolicy, updateSafetyPolicy } from './safety'

function newState() {
	return proxy<SafetyMirror>({ arms: {}, transitions: {}, pending: {}, errors: {} })
}

const POLICY = safetyPolicy(DEFAULT_SAFETY_PREFERENCE, undefined)

function arm(overrides: Partial<SafetyArm> = {}): SafetyArm {
	return { armId: 'a1', connectionId: 'c', deviceId: 'd', devices: { cameras: [] }, policy: POLICY, policyRevision: 1, safe: true, available: true, state: 'safe', since: 1000, episode: 0, shuttingDown: false, steps: [], ...overrides }
}

function transition(id: string, at: number, armId = 'a1'): SafetyTransition {
	return { transitionId: id, armId, connectionId: 'c', deviceId: 'd', kind: 'unsafe', episode: 1, at }
}

const KEY = safetyKey('c', 'd')

describe('mirror', () => {
	test('applies updates and removals, and keeps only the transitions of the current arming', () => {
		const state = newState()
		handleSafetyEvent(state, { type: 'safety:updated', connectionId: 'c', deviceId: 'd', arm: arm() })
		handleSafetyEvent(state, { type: 'safety:transition', transition: transition('t1', 10) })
		handleSafetyEvent(state, { type: 'safety:transition', transition: transition('t0', 5, 'old') })
		expect(state.transitions[KEY]?.map((known) => known.transitionId)).toEqual(['t1'])

		handleSafetyEvent(state, { type: 'safety:updated', connectionId: 'c', deviceId: 'd', arm: arm({ armId: 'a2' }) })
		expect(state.transitions[KEY]).toBeUndefined()

		handleSafetyEvent(state, { type: 'safety:updated', connectionId: 'c', deviceId: 'd' })
		expect(state.arms).toEqual({})
	})

	test('a snapshot never overwrites an arm an event updated while it was in flight', async () => {
		const state = newState()
		const { promise, resolve } = Promise.withResolvers<Response>()
		const refreshing = refreshSafety(state, () => promise)
		handleSafetyEvent(state, { type: 'safety:updated', connectionId: 'c', deviceId: 'd', arm: arm({ state: 'unsafePending' }) })
		resolve(Response.json({ arms: [arm(), arm({ deviceId: 'other' })] }))
		await refreshing
		expect(state.arms[KEY]?.state).toBe('unsafePending')
		expect(state.arms[safetyKey('c', 'other')]).toBeDefined()
	})

	test('a failed arm keeps the message, and a policy conflict keeps the arm the server answered', async () => {
		const state = newState()
		const refused = () => Promise.resolve(Response.json({ error: 'This safety monitor is already armed through another connection' }, { status: 409 }))
		expect(await armSafety(state, 'c', 'd', { cameras: [], policy: POLICY }, refused)).toBeFalse()
		expect(state.errors[KEY]).toContain('already armed')

		state.arms[KEY] = arm()
		const conflict = () => Promise.resolve(Response.json({ error: 'The policy was changed by another tab', arm: arm({ policyRevision: 3 }) }, { status: 409 }))
		expect(await updateSafetyPolicy(state, 'c', 'd', POLICY, 1, conflict)).toBeFalse()
		expect(state.arms[KEY]?.policyRevision).toBe(3)
		expect(state.pending).toEqual({})
	})
})

describe('setup', () => {
	test('the arm of the setup is found by its monitor, and by its equipment once the monitor is gone', () => {
		const arms = { [KEY]: arm({ equipmentId: 'e1' }) }
		expect(setupSafetyArm(arms, 'e1', { connectionId: 'c', id: 'd' })?.armId).toBe('a1')
		expect(setupSafetyArm(arms, 'e1', undefined)?.armId).toBe('a1')
		expect(setupSafetyArm(arms, 'e2', undefined)).toBeUndefined()
		expect(setupSafetyArm(arms, undefined, undefined)).toBeUndefined()
	})

	test('an armed Safety refuses opening its dome only while not safe', () => {
		const arms = { [KEY]: arm({ devices: { dome: { connectionId: 'c', deviceId: 'dome' }, cameras: [] }, state: 'unsafePending' }) }
		expect(safetyOpeningRefusal(arms, 'c', 'dome')).toContain('unsafe')
		expect(safetyOpeningRefusal(arms, 'c', 'other')).toBeUndefined()
		expect(safetyOpeningRefusal({ [KEY]: arm({ devices: { dome: { connectionId: 'c', deviceId: 'dome' }, cameras: [] } }) }, 'c', 'dome')).toBeUndefined()
	})

	test('a refresh loads again the transitions a view already loaded', async () => {
		const state = newState()
		state.arms[KEY] = arm()
		state.transitions[KEY] = [transition('t1', 10)]
		const urls: string[] = []
		const request = (url: string) => {
			urls.push(url)
			return Promise.resolve(url === '/api/safety' ? Response.json({ arms: [arm()] }) : Response.json({ transitions: [transition('t1', 10), transition('t2', 20)] }))
		}
		await refreshSafety(state, request)
		expect(urls).toEqual(['/api/safety', '/api/connections/c/safety-monitors/d/safety/transitions'])
		expect(state.transitions[KEY]?.map((known) => known.transitionId)).toEqual(['t1', 't2'])
	})

	test('a refresh loads again the transitions of an arm that had none yet', async () => {
		const state = newState()
		state.arms[KEY] = arm()
		await loadSafetyTransitions(state, 'c', 'd', () => Promise.resolve(Response.json({ transitions: [] })))
		expect(state.transitions[KEY]).toEqual([])

		const request = (url: string) => Promise.resolve(url === '/api/safety' ? Response.json({ arms: [arm()] }) : Response.json({ transitions: [transition('t1', 10)] }))
		await refreshSafety(state, request)
		expect(state.transitions[KEY]?.map((known) => known.transitionId)).toEqual(['t1'])
	})

	test('the policy of the setup is read by its equipment, also while the monitor and camera are gone', () => {
		const settings = { safety: { m: { ...DEFAULT_SAFETY_PREFERENCE, unsafeDelay: 300, warmCameras: true } }, cameras: {} }
		const policy = setupSafetyPolicy(settings, { SAFETY_MONITOR: { equipmentId: 'm' }, MAIN_CAMERA: { equipmentId: 'cam' } })
		expect(policy.unsafeDelay).toBe(300)
		expect(policy.warm?.target).toBe(DEFAULT_CAMERA_COOLING_SETTINGS.warmTarget)
		expect(setupSafetyPolicy(settings, {}).unsafeDelay).toBe(DEFAULT_SAFETY_PREFERENCE.unsafeDelay)
	})
})

describe('words', () => {
	test('the headline counts the delay down and says a shutdown and an unavailable monitor', () => {
		expect(safetyHeadline(undefined, 0)).toEqual(['Disarmed', 'muted'])
		expect(safetyHeadline(arm(), 0)).toEqual(['Safe', 'success'])
		expect(safetyHeadline(arm({ state: 'unsafePending', since: 0 }), 12000)).toEqual(['Unsafe, shutdown in 00:18', 'warning'])
		expect(safetyHeadline(arm({ state: 'unsafePending', since: 0, available: false }), 40000)).toEqual(['Unsafe, shutdown in 00:00 · Monitor unavailable', 'warning'])
		expect(safetyHeadline(arm({ state: 'unsafe', shuttingDown: true }), 0)).toEqual(['Shutting down', 'danger'])
		expect(safetyHeadline(arm({ state: 'recovering', since: 0 }), 60000)).toEqual(['Recovering · 09:00', 'warning'])
	})

	test('the warm-up comes from the cooling form of the main camera only when asked', () => {
		expect(safetyPolicy(DEFAULT_SAFETY_PREFERENCE, DEFAULT_CAMERA_COOLING_SETTINGS).warm).toBeUndefined()
		expect(safetyPolicy({ ...DEFAULT_SAFETY_PREFERENCE, warmCameras: true }, undefined).warm).toBeUndefined()
		const { target, rate, tolerance, timeout, warmTarget } = DEFAULT_CAMERA_COOLING_SETTINGS
		expect(target).toBeDefined()
		expect(safetyPolicy({ ...DEFAULT_SAFETY_PREFERENCE, warmCameras: true }, DEFAULT_CAMERA_COOLING_SETTINGS)).toMatchObject({ warm: { target: warmTarget, rate, tolerance, timeout } })
		expect(POLICY).not.toHaveProperty('warmCameras')
	})
})
