import { describe, expect, test } from 'bun:test'
import type { DeviceSummary, ManagedDeviceType, SafetyArm, SafetyTransition } from 'api'
import { proxy } from 'valtio'
import { newControlRuntime } from '../../equipment-control/control'
import { DEFAULT_CAMERA_COOLING_SETTINGS, DEFAULT_SAFETY_PREFERENCE } from '../../profile/schema'
import { armSafety, handleSafetyEvent, loadSafetyTransitions, refreshSafety, resolveSafetySources, type SafetyMirror, safetyAnchor, safetyHeadline, safetyOpeningRefusal, safetyPolicy, safetySourceCandidates, setupSafetyArm, setupSafetyPolicy, updateSafetyPolicy } from './safety'

function newState() {
	return proxy<SafetyMirror>({ arms: {}, restoring: {}, transitions: {}, pending: {}, errors: {} })
}

const POLICY = safetyPolicy(DEFAULT_SAFETY_PREFERENCE, undefined)

function arm(overrides: Partial<SafetyArm> = {}): SafetyArm {
	return {
		armId: 'a1',
		connectionId: 'c',
		sources: [{ type: 'safetyMonitor', connectionId: 'c', deviceId: 'd', reading: 'safe', since: 0 }],
		anchor: { connectionId: 'c', deviceId: 'mnt' },
		anchorEquipmentId: 'e-mnt',
		devices: { cameras: [] },
		policy: POLICY,
		policyRevision: 1,
		safe: true,
		state: 'safe',
		since: 1000,
		episode: 0,
		shuttingDown: false,
		steps: [],
		...overrides,
	}
}

function transition(id: string, at: number, armId = 'a1'): SafetyTransition {
	return { transitionId: id, armId, connectionId: 'c', anchor: { connectionId: 'c', deviceId: 'mnt' }, kind: 'unsafe', episode: 1, at }
}

function device(id: string, type: ManagedDeviceType, connected: boolean, equipmentId?: string): DeviceSummary {
	return { id, type, name: id.toUpperCase(), connected, connectionId: 'c', hardwareId: equipmentId ?? id, interfaces: [type], driver: { executable: '', version: '' }, ...(equipmentId !== undefined && { equipmentId }) }
}

describe('mirror', () => {
	test('applies updates and removals by arm, and keeps only the transitions of armed observatories', () => {
		const state = newState()
		handleSafetyEvent(state, { type: 'safety:updated', armId: 'a1', connectionId: 'c', arm: arm() })
		handleSafetyEvent(state, { type: 'safety:transition', transition: transition('t1', 10) })
		handleSafetyEvent(state, { type: 'safety:transition', transition: transition('t0', 5, 'old') })
		expect(state.transitions.a1?.map((known) => known.transitionId)).toEqual(['t1'])
		expect(state.transitions.old).toBeUndefined()

		handleSafetyEvent(state, { type: 'safety:updated', armId: 'a1', connectionId: 'c' })
		expect(state.arms).toEqual({})
		expect(state.transitions).toEqual({})
	})

	test('a snapshot never overwrites an arm an event updated while it was in flight', async () => {
		const state = newState()
		const { promise, resolve } = Promise.withResolvers<Response>()
		const refreshing = refreshSafety(state, () => promise)
		handleSafetyEvent(state, { type: 'safety:updated', armId: 'a1', connectionId: 'c', arm: arm({ state: 'unsafePending' }) })
		resolve(Response.json({ arms: [arm(), arm({ armId: 'a2' })] }))
		await refreshing
		expect(state.arms.a1?.state).toBe('unsafePending')
		expect(state.arms.a2).toBeDefined()
	})

	test('a failed arm keeps the message by anchor, and a policy conflict keeps the arm the server answered', async () => {
		const state = newState()
		const urls: string[] = []
		const refused = (url: string) => {
			urls.push(url)
			return Promise.resolve(Response.json({ error: 'This observatory is already armed' }, { status: 409 }))
		}
		expect(await armSafety(state, 'e-mnt', { sources: [{ type: 'safetyMonitor', connectionId: 'c', deviceId: 'd' }], cameras: [], policy: POLICY }, refused)).toBeFalse()
		expect(urls).toEqual(['/api/safety/arms'])
		expect(state.errors['e-mnt']).toContain('already armed')

		state.arms.a1 = arm()
		const conflict = () => Promise.resolve(Response.json({ error: 'The policy was changed by another tab', arm: arm({ policyRevision: 3 }) }, { status: 409 }))
		expect(await updateSafetyPolicy(state, state.arms.a1, POLICY, 1, conflict)).toBeFalse()
		expect(state.arms.a1?.policyRevision).toBe(3)
		expect(state.pending).toEqual({})
	})
})

describe('setup', () => {
	test('the observatory is anchored to the mount, else the dome, and its arm found by the equipment of the anchor', () => {
		expect(safetyAnchor({ MOUNT: { equipmentId: 'e-mnt' }, DOME: { equipmentId: 'e-dome' } })).toEqual({ role: 'MOUNT', equipmentId: 'e-mnt' })
		expect(safetyAnchor({ DOME: { equipmentId: 'e-dome' } })).toEqual({ role: 'DOME', equipmentId: 'e-dome' })
		expect(safetyAnchor({ COVER: { equipmentId: 'e-cover' } })).toBeUndefined()

		const arms = { a1: arm() }
		expect(setupSafetyArm(arms, 'e-mnt')?.armId).toBe('a1')
		expect(setupSafetyArm(arms, 'e-dome')).toBeUndefined()
		expect(setupSafetyArm(arms, undefined)).toBeUndefined()
	})

	test('an armed Safety refuses opening its dome only while not safe', () => {
		const arms = { a1: arm({ devices: { dome: { connectionId: 'c', deviceId: 'dome' }, cameras: [] }, state: 'unsafePending' }) }
		expect(safetyOpeningRefusal(arms, 'c', 'dome')).toContain('unsafe')
		expect(safetyOpeningRefusal(arms, 'c', 'other')).toBeUndefined()
		expect(safetyOpeningRefusal({ a1: arm({ devices: { dome: { connectionId: 'c', deviceId: 'dome' }, cameras: [] } }) }, 'c', 'dome')).toBeUndefined()
	})

	test('a refresh loads again the transitions a view already loaded', async () => {
		const state = newState()
		state.arms.a1 = arm()
		state.transitions.a1 = [transition('t1', 10)]
		const urls: string[] = []
		const request = (url: string) => {
			urls.push(url)
			return Promise.resolve(url === '/api/safety' ? Response.json({ arms: [arm()], restoring: [] }) : Response.json({ transitions: [transition('t1', 10), transition('t2', 20)] }))
		}
		await refreshSafety(state, request)
		expect(urls).toEqual(['/api/safety', '/api/safety/arms/a1/transitions'])
		expect(state.transitions.a1?.map((known) => known.transitionId)).toEqual(['t1', 't2'])
	})

	test('a refresh loads again the transitions of an arm that had none yet', async () => {
		const state = newState()
		state.arms.a1 = arm()
		await loadSafetyTransitions(state, 'a1', () => Promise.resolve(Response.json({ transitions: [] })))
		expect(state.transitions.a1).toEqual([])

		const request = (url: string) => Promise.resolve(url === '/api/safety' ? Response.json({ arms: [arm()], restoring: [] }) : Response.json({ transitions: [transition('t1', 10)] }))
		await refreshSafety(state, request)
		expect(state.transitions.a1?.map((known) => known.transitionId)).toEqual(['t1'])
	})

	test('the policy of the setup is read by the equipment of its anchor, also while it and the camera are gone', () => {
		const settings = { safety: { m: { ...DEFAULT_SAFETY_PREFERENCE, unsafeDelay: 300, warmCameras: true, sources: ['s'] } }, cameras: {} }
		const policy = setupSafetyPolicy(settings, { MOUNT: { equipmentId: 'm' }, MAIN_CAMERA: { equipmentId: 'cam' } })
		expect(policy.unsafeDelay).toBe(300)
		expect(policy.warm?.target).toBe(DEFAULT_CAMERA_COOLING_SETTINGS.warmTarget)
		expect(policy).not.toHaveProperty('sources')
		expect(setupSafetyPolicy(settings, { DOME: { equipmentId: 'm' } }).unsafeDelay).toBe(300)
		expect(setupSafetyPolicy(settings, {}).unsafeDelay).toBe(DEFAULT_SAFETY_PREFERENCE.unsafeDelay)
	})
})

describe('sources', () => {
	// Control states of the watched connection: a judging station, a non-judging one, and a monitor reading unsafe.
	function control() {
		const runtime = newControlRuntime()
		runtime.watched = ['c']
		runtime.states.weather.ws = { id: 'ws', connectionId: 'c', connected: true, hasSafety: true, safe: true }
		runtime.states.weather.plain = { id: 'plain', connectionId: 'c', connected: true, hasSafety: false, safe: false }
		runtime.states.safetyMonitor['ws-safety'] = { id: 'ws-safety', connectionId: 'c', connected: true, hasSafety: true, safe: true }
		runtime.states.safetyMonitor.rain = { id: 'rain', connectionId: 'c', connected: true, hasSafety: true, safe: false }
		runtime.states.safetyMonitor['dome-safety'] = { id: 'dome-safety', connectionId: 'c', connected: true, hasSafety: true, safe: true }
		return runtime
	}

	test('one candidate per equipment, a judging station over its safety status, unlinked devices left out', () => {
		const devices = [
			device('ws', 'weather', true, 'e-ws'),
			device('ws-safety', 'safetyMonitor', true, 'e-ws'),
			device('rain', 'safetyMonitor', true, 'e-rain'),
			device('plain', 'weather', true, 'e-plain'),
			device('dome', 'dome', true, 'e-dome'),
			device('dome-safety', 'safetyMonitor', true, 'e-dome'),
			device('loose', 'safetyMonitor', true),
		]
		expect(safetySourceCandidates(devices, control(), [])).toEqual([
			{ equipmentId: 'e-ws', name: 'WS', kind: 'weather', source: { type: 'weather', connectionId: 'c', deviceId: 'ws' }, reading: 'safe' },
			{ equipmentId: 'e-rain', name: 'RAIN', kind: 'safetyMonitor', source: { type: 'safetyMonitor', connectionId: 'c', deviceId: 'rain' }, reading: 'unsafe' },
			{ equipmentId: 'e-plain', name: 'PLAIN', kind: 'weather', source: { type: 'weather', connectionId: 'c', deviceId: 'plain' }, reading: 'unjudged' },
			{ equipmentId: 'e-dome', name: 'DOME-SAFETY', kind: 'safetyStatus', source: { type: 'safetyMonitor', connectionId: 'c', deviceId: 'dome-safety' }, reading: 'safe' },
		])
	})

	test('a disconnected dome hosting a checked safety status is listed through it, and nothing else is', () => {
		const devices = [device('dome', 'dome', false, 'e-dome'), device('mount', 'mount', false, 'e-mount')]
		expect(safetySourceCandidates(devices, control(), [])).toEqual([])
		expect(safetySourceCandidates(devices, control(), ['e-dome'])).toEqual([{ equipmentId: 'e-dome', name: 'DOME', kind: 'safetyStatus', reading: 'unavailable' }])
	})

	test('the checked sources resolve to their devices, or say what keeps Arm disabled', () => {
		const devices = [device('ws', 'weather', true, 'e-ws'), device('rain', 'safetyMonitor', true, 'e-rain'), device('plain', 'weather', true, 'e-plain'), device('off', 'safetyMonitor', false, 'e-off')]
		const candidates = safetySourceCandidates(devices, control(), [])
		expect(resolveSafetySources([], candidates)).toEqual({ blocker: 'Choose a safety source.' })
		expect(resolveSafetySources(['e-rain', 'e-ws'], candidates)).toEqual({
			sources: [
				{ type: 'safetyMonitor', connectionId: 'c', deviceId: 'rain' },
				{ type: 'weather', connectionId: 'c', deviceId: 'ws' },
			],
		})
		expect(resolveSafetySources(['e-ws', 'e-gone'], candidates).blocker).toContain('not found')
		expect(resolveSafetySources(['e-off'], candidates)).toEqual({ blocker: 'OFF is disconnected.' })
		expect(resolveSafetySources(['e-plain'], candidates)).toEqual({ blocker: 'PLAIN does not judge safety.' })
	})
})

describe('words', () => {
	test('the headline counts the delay down and says a shutdown', () => {
		expect(safetyHeadline(undefined, 0)).toEqual(['Disarmed', 'muted'])
		expect(safetyHeadline(arm(), 0)).toEqual(['Safe', 'success'])
		expect(safetyHeadline(arm({ state: 'unsafePending', since: 0 }), 12000)).toEqual(['Unsafe, shutdown in 00:18', 'warning'])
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
		expect(POLICY).not.toHaveProperty('sources')
	})
})
