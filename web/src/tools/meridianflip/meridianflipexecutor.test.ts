import { describe, expect, test } from 'bun:test'
import type { MeridianFlipArm, MeridianFlipExecution, MeridianFlipExecutorEvent, MeridianFlipOutcome } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY } from '../../profile/schema'
import { monitorKey } from './meridianflip'
import {
	applyMeridianFlipExecutorSnapshot,
	cancelMeridianFlip,
	capturePausedBy,
	disarmMeridianFlip,
	eligibilityContext,
	executeMeridianFlip,
	handleMeridianFlipExecutorEvent,
	latestExecution,
	meridianFlipExecutionHeadline,
	meridianFlipCheckedFrameType,
	meridianFlipFilterBlocker,
	meridianFlipFollowUp,
	type MeridianFlipExecutorState,
	resumePausedCapture,
} from './meridianflipexecutor'

function newState() {
	return proxy<MeridianFlipExecutorState>({ revision: 0, executions: {}, arms: {}, pending: {}, errors: {} })
}

function execution(sessionId: string, startedAt: number, patch: Partial<MeridianFlipExecution> = {}): MeridianFlipExecution {
	return {
		sessionId,
		connectionId: 'c',
		deviceId: 'd',
		mountName: 'GEM',
		trigger: 'manual',
		state: 'running',
		steps: [],
		setup: {},
		policy: DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY,
		target: { rightAscension: 1, declination: 0.5, source: 'derivedFromMount' },
		strategy: 'forcedGoto',
		verificationMode: 'driverPierSide',
		contextId: 'context',
		passage: 'passage',
		warnings: [],
		startedAt,
		revision: 1,
		...patch,
	}
}

function arm(): MeridianFlipArm {
	return { armId: 'arm', connectionId: 'c', deviceId: 'd', mountName: 'GEM', armedAt: 1, decision: { decision: 'wait', code: 'notDue', reason: 'Waiting' }, policy: DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY }
}

function updated(epoch: string, revision: number, value: MeridianFlipExecution): MeridianFlipExecutorEvent {
	return { type: 'meridianFlipExecutor:updated', epoch, revision, execution: value }
}

function armed(epoch: string, revision: number, value?: MeridianFlipArm): MeridianFlipExecutorEvent {
	return { type: 'meridianFlipExecutor:armed', epoch, revision, key: { connectionId: 'c', deviceId: 'd' }, arm: value }
}

// A fetch that answers every request with response, recording them.
function recording(response: () => Response) {
	const requests: { readonly url: string; readonly body?: unknown }[] = []
	const request = (url: string, init?: RequestInit) => {
		requests.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
		return Promise.resolve(response())
	}
	return { requests, request: request as typeof fetch }
}

describe('mirror', () => {
	test('applies executions and arms in revision order, and starts over for another server process', () => {
		const state = newState()
		handleMeridianFlipExecutorEvent(state, updated('e', 2, execution('x', 10)))
		handleMeridianFlipExecutorEvent(state, updated('e', 1, execution('stale', 5)))
		handleMeridianFlipExecutorEvent(state, armed('e', 3, arm()))
		expect(Object.keys(state.executions)).toEqual(['x'])
		expect(state.arms[monitorKey('c', 'd')]).toMatchObject({ armId: 'arm' })

		handleMeridianFlipExecutorEvent(state, armed('e', 4))
		expect(state.arms).toEqual({})

		handleMeridianFlipExecutorEvent(state, updated('other', 1, execution('y', 20)))
		expect(Object.keys(state.executions)).toEqual(['y'])
		expect(state.epoch).toBe('other')
	})

	test('a snapshot older than the events applied is dropped', () => {
		const state = newState()
		handleMeridianFlipExecutorEvent(state, updated('e', 5, execution('x', 10, { state: 'completed' })))
		applyMeridianFlipExecutorSnapshot(state, { epoch: 'e', revision: 4, executions: [execution('x', 10)], arms: [] })
		expect(state.executions.x.state).toBe('completed')
		applyMeridianFlipExecutorSnapshot(state, { epoch: 'e', revision: 6, executions: [], arms: [arm()] })
		expect(state.executions).toEqual({})
		expect(Object.values(state.arms)).toHaveLength(1)
	})

	test('the latest execution of a mount is the one started last', () => {
		const state = newState()
		handleMeridianFlipExecutorEvent(state, updated('e', 1, execution('old', 10)))
		handleMeridianFlipExecutorEvent(state, updated('e', 2, execution('new', 20)))
		handleMeridianFlipExecutorEvent(state, updated('e', 3, execution('other', 30, { deviceId: 'other' })))
		expect(latestExecution(state, 'c', 'd')?.sessionId).toBe('new')
		expect(latestExecution(state, 'c', 'none')).toBeUndefined()
	})

	test('headlines tell a running step from the outcomes', () => {
		expect(meridianFlipExecutionHeadline(undefined)).toEqual(['Idle', 'muted'])
		expect(meridianFlipExecutionHeadline({ state: 'running', step: 'flipping' })).toEqual(['Flipping', 'active'])
		expect(meridianFlipExecutionHeadline({ state: 'completed' })).toEqual(['Flipped', 'success'])
		expect(meridianFlipExecutionHeadline({ state: 'blocked' })).toEqual(['Needs attention', 'danger'])
	})

	test('a failed execution whose mount crossed the meridian reads as a flip, not as one that never happened', () => {
		const outcome = { verification: 'unverified', flipCommandCompleted: true, movementObserved: true } as MeridianFlipOutcome
		expect(meridianFlipExecutionHeadline({ state: 'failed', outcome })).toEqual(['Flipped, not verified', 'warning'])
		expect(meridianFlipExecutionHeadline({ state: 'failed', outcome: { ...outcome, verification: 'inferred' } })).toEqual(['Flipped, not ready', 'warning'])
		expect(meridianFlipExecutionHeadline({ state: 'failed', outcome: { ...outcome, movementObserved: false } })).toEqual(['Not completed', 'danger'])
		expect(meridianFlipExecutionHeadline({ state: 'failed' })).toEqual(['Not completed', 'danger'])
	})

	test('a capture counts as left paused only while the same session still waits for the operator', () => {
		const ended = { state: 'failed', setup: { camera: { connectionId: 'c', deviceId: 'cam' } }, captureSessionId: 's1', outcome: { captureRestoration: 'leftSuspended' } } as Pick<MeridianFlipExecution, 'state' | 'outcome' | 'setup' | 'captureSessionId'>
		const waiting = { 'c:cam': { sessionId: 's1', suspension: { state: 'released' } } }

		expect(capturePausedBy(ended, waiting)).toBe(true)
		expect(capturePausedBy(ended, { 'c:cam': { sessionId: 's2', suspension: { state: 'released' } } })).toBe(false)
		expect(capturePausedBy(ended, { 'c:cam': { sessionId: 's1' } })).toBe(false)
		expect(capturePausedBy({ ...ended, state: 'running' }, waiting)).toBe(false)
		expect(capturePausedBy({ ...ended, outcome: { captureRestoration: 'resumed' } as MeridianFlipOutcome }, waiting)).toBe(false)
		expect(capturePausedBy(undefined, waiting)).toBe(false)
	})
})

describe('requests', () => {
	test('a flip request carries a fresh token and the mode, and a refusal is kept', async () => {
		const state = newState()
		const ok = recording(() => new Response(null, { status: 202 }))
		const body = { setup: {}, policy: DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY }

		expect(await executeMeridianFlip(state, 'c', 'd', 'now', body, ok.request)).toBeTrue()
		expect(await executeMeridianFlip(state, 'c', 'd', 'now', body, ok.request)).toBeTrue()
		expect(ok.requests.map((request) => request.url)).toEqual(['/api/connections/c/mounts/d/meridian-flip/execute', '/api/connections/c/mounts/d/meridian-flip/execute'])
		const [first, second] = ok.requests.map((request) => request.body as { readonly token: string; readonly mode: string })
		expect(first.mode).toBe('now')
		expect(first.token).not.toBe(second.token)

		const refused = recording(() => Response.json({ error: 'The flip window has not opened', code: 'notDue' }, { status: 409 }))
		expect(await executeMeridianFlip(state, 'c', 'd', 'now', body, refused.request)).toBeFalse()
		expect(state.errors[monitorKey('c', 'd')]).toBe('The flip window has not opened')
		expect(state.pending).toEqual({})
	})

	test('disarm, cancel, and resume address exactly their mount, execution, and capture', async () => {
		const state = newState()
		const ok = recording(() => new Response(null, { status: 204 }))
		const flip = execution('x', 1, { setup: { camera: { connectionId: 'c', deviceId: 'cam' } }, captureSessionId: 'capture' })

		await disarmMeridianFlip(state, 'c', 'd', ok.request)
		await cancelMeridianFlip(state, flip, ok.request)
		await resumePausedCapture(state, flip, ok.request)
		expect(await resumePausedCapture(state, execution('y', 1), ok.request)).toBeFalse()

		expect(ok.requests).toEqual([
			{ url: '/api/connections/c/mounts/d/meridian-flip/disarm', body: undefined },
			{ url: '/api/meridian-flip/executions/x/cancel', body: undefined },
			{ url: '/api/connections/c/cameras/cam/capture/resume', body: { sessionId: 'capture' } },
		])
	})
})

describe('eligibility context', () => {
	const watched = { monitorId: 'm', settingsRevision: 1, episodeId: 'e', availability: 'monitoring', timing: { phase: 'windowOpen', quality: 'valid' } } as const

	test('stays the same while the situation of the mount does', () => {
		expect(eligibilityContext('c:d', watched, execution('x', 1))).toBe(eligibilityContext('c:d', { ...watched }, execution('x', 1, { revision: 2 })))
	})

	test('changes with the mount, the enablement, the settings, the passage, the phase, and a new execution', () => {
		const context = eligibilityContext('c:d', watched, undefined)
		expect(eligibilityContext(undefined, watched, undefined)).toBeUndefined()
		expect(eligibilityContext('c:d', undefined, undefined)).toBeUndefined()
		expect(eligibilityContext('c:other', watched, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', { ...watched, monitorId: 'n' }, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', { ...watched, settingsRevision: 2 }, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', { ...watched, episodeId: 'f' }, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', { ...watched, availability: 'idle' }, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', { ...watched, timing: { phase: 'pastDeadline', quality: 'valid' } }, undefined)).not.toBe(context)
		expect(eligibilityContext('c:d', watched, execution('x', 1))).not.toBe(context)
	})
})

describe('filters', () => {
	const wheel = { count: 3, names: ['L', 'R', 'Dark'], position: 0 }

	test('a flip never solves or focuses through the dark filter, nor through a filter the wheel does not report', () => {
		expect(meridianFlipFilterBlocker({ solveFilter: 1, centers: true, refocus: false }, wheel, undefined, 2)).toBeUndefined()
		expect(meridianFlipFilterBlocker({ solveFilter: 2, centers: true, refocus: false }, wheel, undefined, 2)).toBe('The solve filter is the dark filter, which blocks the light; choose another one.')
		expect(meridianFlipFilterBlocker({ solveFilter: 1, centers: true, refocus: false }, undefined, undefined, 2)).toBe('The solve filter needs the Filter Wheel of the Equipment Setup, connected.')
		expect(meridianFlipFilterBlocker({ centers: false, focusFilter: 2, refocus: true }, wheel, [0, 10, null], 2)).toBe('The focus filter is the dark filter, which blocks the light; choose another one.')
		expect(meridianFlipFilterBlocker({ centers: false, focusFilter: 2, refocus: false }, wheel, [0, 10, null], 2)).toBeUndefined()
		expect(meridianFlipFilterBlocker({ centers: false, focusFilter: 1, refocus: true }, wheel, [0, 10, null], 2)).toBeUndefined()
		expect(meridianFlipFilterBlocker({ solveFilter: 2, centers: false, refocus: false }, wheel, undefined, 2)).toBeUndefined()
	})

	test('a flip solves to recenter or to infer it, and never solves nor refocuses a dark or bias capture', () => {
		const policy = { recenterAfterFlip: false, autofocusAfterFlip: true }
		const reported = { pierSide: 'WEST', pierSideReported: true } as const
		expect(meridianFlipFollowUp(policy, reported, true, true, 'LIGHT')).toEqual({ centers: false, refocus: true })
		expect(meridianFlipFollowUp(policy, { ...reported, pierSideReported: false }, true, true, undefined)).toEqual({ centers: true, refocus: true })
		expect(meridianFlipFollowUp(policy, { ...reported, pierSide: 'NEITHER' }, true, true, undefined).centers).toBeTrue()
		expect(meridianFlipFollowUp({ ...policy, recenterAfterFlip: true }, reported, true, true, 'DARK')).toEqual({ centers: false, refocus: false })
		expect(meridianFlipFollowUp(policy, { ...reported, pierSideReported: false }, true, true, 'BIAS')).toEqual({ centers: false, refocus: false })
		expect(meridianFlipFollowUp({ ...policy, recenterAfterFlip: true }, reported, false, false, 'BIAS')).toEqual({ centers: false, refocus: false })
	})

	test('a scheduled flip is checked as if it paused a capture of light frames, since another may run when it flips', () => {
		const wheel = { count: 3, names: ['L', 'R', 'Dark'], position: 0 }
		const policy = { recenterAfterFlip: true, autofocusAfterFlip: false }
		const reported = { pierSide: 'WEST', pierSideReported: true } as const
		const blocker = (mode: 'now' | 'whenEligible') => {
			const { centers, refocus } = meridianFlipFollowUp(policy, reported, true, true, meridianFlipCheckedFrameType(mode, 'DARK'))
			return meridianFlipFilterBlocker({ solveFilter: 2, centers, refocus }, wheel, undefined, 2)
		}
		expect(blocker('now')).toBeUndefined()
		expect(blocker('whenEligible')).toBe('The solve filter is the dark filter, which blocks the light; choose another one.')
	})
})
