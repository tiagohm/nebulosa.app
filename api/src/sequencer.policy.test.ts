import { describe, expect, test } from 'bun:test'
import { samplePlan, sampleBlock, sampleTarget, SAMPLE_SETTINGS } from './sequencer.fixture'
import type { SequencerPlan, SequencerTarget } from './sequencer.plan'
import { apply, autoFocusDue, decide, forecast, frameOverhead, hfdTrend, initialRunState, nextBlock, runSummary, type SequencerAction, type SequencerFacts, type SequencerHfdSample, type SequencerOutcome, type SequencerRunState } from './sequencer.policy'

const HOUR = 3_600_000
const OK: SequencerOutcome = { ok: true }

// Facts of a setup with every device, focus offsets, guiding, and the L filter in place, both windows open all night.
function facts(patch: Partial<SequencerFacts> = {}): SequencerFacts {
	return {
		now: 0,
		windows: { target: { start: 0, end: 10 * HOUR }, second: { start: 0, end: 10 * HOUR } },
		revoked: false,
		lostDevices: [],
		mountStoppedAtLimit: false,
		equipment: { wheel: true, focuser: true, dome: true, cover: true, panel: true, cooler: true, focusOffsets: true, compensation: false },
		filter: 'L',
		temperature: 10,
		guiding: 'idle',
		...patch,
	}
}

// State of a run imaging its first target: past its start and its arrival.
function imaging(plan: SequencerPlan, patch: Partial<SequencerRunState> = {}): SequencerRunState {
	return { ...initialRunState(plan, {}), phase: 'targets', step: 7, arrival: 5, ...patch }
}

const RGB = sampleTarget({ ordering: 'roundRobin', blocks: [sampleBlock({ id: 'L', count: 6, batch: 3 }), sampleBlock({ id: 'R', filter: 'R', count: 2 }), sampleBlock({ id: 'G', filter: 'G', count: 2 }), sampleBlock({ id: 'B', filter: 'B', count: 2 })] })

describe('block selection', () => {
	const take = (target: SequencerTarget, acquired: Record<string, number> = {}, count = 30) => {
		const order: string[] = []
		let cursor
		const counts = { ...acquired }
		for (let i = 0; i < count; i++) {
			const next = nextBlock(target, counts, cursor)
			if (!next) break
			order.push(next.block.id)
			counts[next.block.id] = (counts[next.block.id] ?? 0) + 1
			cursor = { blockId: next.block.id, remaining: next.turn - 1 }
		}
		return order.join('')
	}

	test('sequential takes each block to its count in plan order, skipping disabled and complete ones', () => {
		const target = sampleTarget({ blocks: [sampleBlock({ id: 'a', count: 2 }), sampleBlock({ id: 'b', count: 2, enabled: false }), sampleBlock({ id: 'c', count: 1 })] })
		expect(take(target)).toBe('aac')
		expect(take(target, { a: 2 })).toBe('c')
		expect(take(target, { a: 2, c: 1 })).toBe('')
	})

	test('roundRobin takes the batch of each block in turn, resuming from partial progress', () => {
		expect(take(RGB)).toBe('LLLRGBLLLRGB')
		expect(take(RGB, { L: 5, R: 1 })).toBe('LRGBGB')
		expect(take({ ...RGB, blocks: RGB.blocks.map((block) => (block.id === 'G' ? { ...block, enabled: false } : block)) })).toBe('LLLRBLLLRB')
	})

	test('balanced takes the least complete block in proportion, ties in plan order', () => {
		const target = { ...RGB, ordering: 'balanced' as const, blocks: [sampleBlock({ id: 'L', count: 4, batch: 2 }), sampleBlock({ id: 'R', filter: 'R', count: 2 }), sampleBlock({ id: 'G', filter: 'G', count: 2 })] }
		expect(take(target)).toBe('LLRGLLRG')
		// After a resumed plan, it catches up on what lags first.
		expect(take(target, { L: 4 })).toBe('RGRG')
		expect(take(target, { R: 2, G: 1 })).toBe('LLLLG')
	})
})

describe('frame precedence', () => {
	const plan = samplePlan({ targets: [RGB], triggers: { autoFocus: { afterFrames: 5, afterFlip: true, firstUseOfEachFilter: false }, meridianFlip: true, restoreGuiding: true, dither: true } })

	test('a revocation, a stop, a lost device, the window, the flip, guiding, the filter, Auto Focus, and the dither come before a frame, in that order', () => {
		const state = imaging(plan, { guidingExpected: true, framesSinceDither: 3, lastLight: 'target', autoFocus: { frames: 5, afterFlip: false, filters: {} }, cursor: { blockId: 'L', remaining: 0 } })
		// Every condition holds at once; each is removed in turn, and the next one decides.
		const steps: Partial<SequencerFacts>[] = [{ revoked: false }, { stop: undefined }, { lostDevices: [] }, { windows: facts().windows }, { flip: { status: 'none' } }, { guiding: 'guiding' }, { filter: 'R' }]
		let current = facts({ filter: 'L', guiding: 'lost', flip: { status: 'eligible' }, lostDevices: ['Mount'], stop: { runEnd: true }, revoked: true, windows: { target: { start: 0, end: 100_000 } } })
		const kinds = [decide(plan, state, current).kind]
		for (const step of steps) {
			current = Object.assign({}, current, step)
			kinds.push(decide(plan, state, current).kind)
		}
		const focused = { ...state, autoFocus: { frames: 0, afterFlip: false, filters: {} } }
		kinds.push(decide(plan, focused, current).kind)
		kinds.push(decide(plan, { ...focused, framesSinceDither: 0 }, current).kind)
		expect(kinds).toEqual(['endRun', 'beginEnd', 'wait', 'leaveTarget', 'flip', 'restoreGuiding', 'changeFilter', 'autoFocus', 'dither', 'capture'])
	})

	test('a frame that would end after the window leaves the target, measured with the overhead of the run', () => {
		const state = imaging(plan, { overheads: [10, 12, 14] })
		expect(frameOverhead(state)).toBe(12)
		expect(frameOverhead(imaging(plan))).toBe(30)
		expect(decide(plan, state, facts({ windows: { target: { start: 0, end: 312_000 } } }))).toMatchObject({ kind: 'capture', blockId: 'L' })
		expect(decide(plan, state, facts({ windows: { target: { start: 0, end: 311_999 } } }))).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'windowClosed', reason: 'The next frame would end after its window' })
	})

	test('before the flip window a frame starts only when it and the flip end before the limit, else the run waits for the window', () => {
		const state = imaging(plan, { overheads: [0] })
		const notDue = (limitAt: number) => facts({ now: 0, filter: 'L', flip: { status: 'notDue', windowOpensAt: 200_000, windowClosesAt: 2 * HOUR, limitAt } })
		// 300 s of exposure and 180 s of flip end at 480 s.
		expect(decide(plan, state, notDue(480_000)).kind).toBe('capture')
		expect(decide(plan, state, notDue(479_999))).toEqual({ kind: 'wait', until: 200_000, on: 'flipWindow', reason: 'Waiting for the flip window: the next frame would end too close to the limit' })
		expect(decide(plan, state, facts({ flip: { status: 'notDue', windowOpensAt: 400_000, limitAt: 300_000 } })).kind).toBe('leaveTarget')
		expect(decide(plan, state, facts({ flip: { status: 'impossible', reason: 'The target is too close to the pole', code: 'nearPole' } }))).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'flipImpossible', reason: 'The target is too close to the pole' })
		expect(decide(plan, state, facts({ flip: { status: 'settling' } }))).toMatchObject({ kind: 'wait', on: 'flipWindow', until: 10_000 })
	})

	test('a lost device is waited for until the policy gives up, then the night ends safely', () => {
		const state = apply(plan, imaging(plan), { kind: 'wait', until: 0, on: 'deviceBack', reason: '' }, OK, { now: 1000 })
		expect(state.lostSince).toBe(1000)
		expect(decide(plan, state, facts({ now: 60_000, lostDevices: ['Camera'] }))).toEqual({ kind: 'wait', until: 301_000, on: 'deviceBack', reason: 'Waiting for Camera to come back' })
		expect(decide(plan, state, facts({ now: 301_000, lostDevices: ['Camera'] }))).toEqual({ kind: 'beginEnd', state: 'failed', mode: 'safe', reason: 'Camera did not come back' })
		// Back in time, the run goes on and forgets it was lost.
		const back = apply(plan, state, { kind: 'capture', targetId: 'target', blockId: 'L', turn: 3 }, OK, { now: 70_000 })
		expect(back.lostSince).toBeUndefined()
	})
})

describe('Auto Focus', () => {
	const triggers = (patch: Partial<SequencerPlan['triggers']['autoFocus']>) => samplePlan({ triggers: { autoFocus: { afterFlip: true, firstUseOfEachFilter: false, ...patch }, meridianFlip: false, restoreGuiding: false, dither: false } })
	const block = sampleBlock({ filter: 'R' })

	test('is due after frames, minutes, a temperature change, or a flip, counted from the last one', () => {
		const state = imaging(samplePlan(), { autoFocus: { at: 0, temperature: 10, frames: 4, afterFlip: false, filters: {} } })
		expect(autoFocusDue(triggers({ afterFrames: 5 }), state, facts(), block)).toBeUndefined()
		expect(autoFocusDue(triggers({ afterFrames: 4 }), state, facts(), block)).toEqual({ reason: '4 frames since the last Auto Focus' })
		expect(autoFocusDue(triggers({ afterMinutes: 60 }), state, facts({ now: HOUR - 1 }), block)).toBeUndefined()
		expect(autoFocusDue(triggers({ afterMinutes: 60 }), state, facts({ now: HOUR }), block)).toEqual({ reason: '60 minutes since the last Auto Focus' })
		expect(autoFocusDue(triggers({ afterTemperatureDelta: 1.5 }), state, facts({ temperature: 8.6 }), block)).toBeUndefined()
		expect(autoFocusDue(triggers({ afterTemperatureDelta: 1.5 }), state, facts({ temperature: 8.5 }), block)).toEqual({ reason: 'The temperature changed by 1.5 °C' })
		expect(autoFocusDue(triggers({}), { ...state, autoFocus: { ...state.autoFocus, afterFlip: true } }, facts(), block)).toEqual({ reason: 'After the meridian flip' })
	})

	test('with focus offsets it runs through the focus filter and ignores the first use of each filter', () => {
		const plan = { ...triggers({ afterFrames: 1, firstUseOfEachFilter: true }), settings: { ...SAMPLE_SETTINGS, autoFocus: { ...SAMPLE_SETTINGS.autoFocus, focusFilter: 'L' } } }
		const state = imaging(plan, { autoFocus: { frames: 1, afterFlip: false, filters: {} } })
		expect(autoFocusDue(plan, state, facts(), block)).toEqual({ filter: 'L', reason: '1 frames since the last Auto Focus' })
		expect(autoFocusDue(plan, { ...state, autoFocus: { frames: 0, afterFlip: false, filters: {} } }, facts(), block)).toBeUndefined()
	})

	test('without focus offsets the first use of each filter focuses through it, and its focus is put back after a filter change with the drift of the temperature', () => {
		const plan = { ...triggers({ firstUseOfEachFilter: true, afterMinutes: 30 }), targets: [RGB] }
		const offsetless = { ...facts().equipment, focusOffsets: false, coefficient: -10 }
		let state = imaging(plan)
		expect(decide(plan, state, facts({ equipment: offsetless, filter: 'L' }))).toEqual({ kind: 'autoFocus', targetId: 'target', filter: 'L', reason: 'First use of L' })

		state = apply(plan, state, { kind: 'autoFocus', targetId: 'target', filter: 'L', reason: '' }, { ok: true, focus: { position: 5000, temperature: 10 } }, { now: 0, temperature: 10 })
		expect(state.autoFocus.filters).toEqual({ l: { position: 5000, temperature: 10, at: 0 } })
		expect(decide(plan, state, facts({ equipment: offsetless, filter: 'L' })).kind).toBe('capture')

		// The R filter, then back to L two degrees colder, where the focuser returns to the learned position corrected.
		state = { ...state, acquired: { L: 3 }, cursor: { blockId: 'L', remaining: 0 } }
		expect(decide(plan, state, facts({ equipment: offsetless, filter: 'L' }))).toMatchObject({ kind: 'changeFilter', filter: 'R' })
		state = apply(plan, state, { kind: 'changeFilter', targetId: 'target', filter: 'R' }, OK, { now: 0 })
		expect(decide(plan, state, facts({ equipment: offsetless, filter: 'R' }))).toMatchObject({ kind: 'autoFocus', filter: 'R', reason: 'First use of R' })
		state = { ...state, acquired: { L: 3, R: 1, G: 1, B: 1 }, cursor: { blockId: 'B', remaining: 0 }, autoFocus: { ...state.autoFocus, filters: { ...state.autoFocus.filters, r: { at: 0 }, g: { at: 0 }, b: { at: 0 } } } }
		state = apply(plan, state, { kind: 'changeFilter', targetId: 'target', filter: 'L' }, OK, { now: 0 })
		expect(decide(plan, state, facts({ now: 60_000, equipment: offsetless, filter: 'L', temperature: 8 }))).toEqual({ kind: 'moveFocuser', targetId: 'target', filter: 'L', position: 5020 })
		state = apply(plan, state, { kind: 'moveFocuser', targetId: 'target', filter: 'L', position: 5020 }, OK, { now: 60_000 })
		expect(decide(plan, state, facts({ now: 60_000, equipment: offsetless, filter: 'L', temperature: 8 })).kind).toBe('capture')
		// Its time criterion counts per filter.
		expect(decide(plan, state, facts({ now: 30 * 60_000, equipment: offsetless, filter: 'L', temperature: 8 }))).toMatchObject({ kind: 'autoFocus', filter: 'L', reason: '30 minutes since the last Auto Focus' })
	})

	test('a failed Auto Focus warns, keeps the focus, and counts its criteria from then', () => {
		const plan = { ...triggers({ afterFrames: 2 }), policies: { onTargetFailure: 'endNight' as const, stepAttempts: 2, deviceLossWaitMinutes: 5 } }
		const action: SequencerAction = { kind: 'autoFocus', targetId: 'target', reason: '' }
		let state = imaging(plan, { autoFocus: { frames: 2, afterFlip: false, filters: {} } })
		state = apply(plan, state, action, { ok: false, reason: 'No stars' }, { now: 10 })
		expect(decide(plan, state, facts({ now: 10 }))).toMatchObject({ kind: 'autoFocus' })
		state = apply(plan, state, action, { ok: false, reason: 'No stars' }, { now: 20 })
		expect(state.failures.map((failure) => failure.attempt)).toEqual([1, 2])
		expect(state.autoFocus).toMatchObject({ at: 20, frames: 0 })
		expect(state.leave).toBeUndefined()
		expect(state.attempts).toEqual({})
		expect(decide(plan, state, facts({ now: 30 })).kind).toBe('capture')
	})
})

describe('failures', () => {
	const plan = samplePlan({ targets: [sampleTarget(), sampleTarget({ id: 'second', name: 'Second' })], policies: { onTargetFailure: 'nextTarget', stepAttempts: 2, deviceLossWaitMinutes: 5 } })
	const failure: SequencerOutcome = { ok: false, reason: 'Refused', code: 'busy' }
	const twice = (state: SequencerRunState, action: SequencerAction, outcome = failure, policy = plan) => apply(policy, apply(policy, state, action, outcome, { now: 0 }), action, outcome, { now: 0 })

	test('a step of a target is tried again, then the target is left as failed and the next one comes, or the night ends', () => {
		for (const action of [
			{ kind: 'slew', targetId: 'target' },
			{ kind: 'center', targetId: 'target' },
			{ kind: 'startGuiding', targetId: 'target' },
			{ kind: 'restoreGuiding', targetId: 'target' },
			{ kind: 'capture', targetId: 'target', blockId: 'block', turn: 1 },
		] as const) {
			const once = apply(plan, imaging(plan), action, failure, { now: 0 })
			expect(once.leave).toBeUndefined()
			const state = twice(imaging(plan), action)
			expect(decide(plan, state, facts())).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'failed', reason: 'Refused' })
			const left = apply(plan, state, decide(plan, state, facts()), OK, { now: 0 })
			expect(left).toMatchObject({ targetIndex: 1, arrival: 0, targets: { target: { outcome: 'failed' } } })
			expect(left.pendingEnd).toBeUndefined()
		}

		const ending = { ...plan, policies: { ...plan.policies, onTargetFailure: 'endNight' as const } }
		const state = twice(imaging(ending), { kind: 'slew', targetId: 'target' }, failure, ending)
		const left = apply(ending, state, decide(ending, state, facts()), OK, { now: 0 })
		expect(decide(ending, left, facts())).toEqual({ kind: 'beginEnd', state: 'failed', mode: 'full', reason: 'M 42 failed: Refused' })
	})

	test('a start step that fails after its attempts ends the night safely, and a failed end step is passed', () => {
		const start = samplePlan({ ...plan, start: { ...plan.start, unpark: true } })
		const state = twice(initialRunState(start, {}), { kind: 'unpark' })
		expect(decide(start, state, facts())).toEqual({ kind: 'beginEnd', state: 'failed', mode: 'safe', reason: 'The start could not unpark the mount: Refused' })

		const end = samplePlan({ ...plan, end: { park: true, closeCover: true, closeDome: true, matchedFlats: true, warm: true } })
		let ending = apply(end, imaging(end, { targets: { target: { outcome: 'completed', frames: 3, filters: {} } } }), { kind: 'beginEnd', state: 'completed', mode: 'full' }, OK, { now: 0 })
		expect(decide(end, ending, facts())).toEqual({ kind: 'park' })
		ending = apply(end, ending, { kind: 'park' }, failure, { now: 0 })
		expect(decide(end, ending, facts())).toEqual({ kind: 'closeDome' })
		// A safe end skips the flats and the warm-up.
		const safe = apply(end, imaging(end, { targets: { target: { outcome: 'completed', frames: 3, filters: {} } } }), { kind: 'beginEnd', state: 'failed', mode: 'safe' }, OK, { now: 0 })
		const kinds: string[] = []
		let current = safe
		for (let action = decide(end, current, facts()); action.kind !== 'endRun'; action = decide(end, current, facts())) {
			kinds.push(action.kind)
			current = apply(end, current, action, OK, { now: 0 })
		}
		expect(kinds).toEqual(['park', 'closeDome', 'closeCover'])
	})

	test('a flip that cannot be made leaves the target, and one that left the mount in doubt ends the night safely', () => {
		const flip: SequencerAction = { kind: 'flip', targetId: 'target' }
		const impossible = apply(plan, imaging(plan), flip, { ok: false, reason: 'The window closed', code: 'unsafeWindow', flip: 'impossible' }, { now: 0 })
		expect(decide(plan, impossible, facts())).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'flipImpossible', reason: 'The window closed' })
		const doubt = apply(plan, imaging(plan), flip, { ok: false, reason: 'The flip is unverified', code: 'noFlipEvidence', flip: 'uncertain' }, { now: 0 })
		expect(decide(plan, doubt, facts())).toEqual({ kind: 'beginEnd', state: 'failed', mode: 'safe', reason: 'The meridian flip left the mount in doubt: The flip is unverified' })
	})

	test('a mount stopped at its limit ends the night safely', () => {
		expect(decide(plan, imaging(plan), facts({ mountStoppedAtLimit: true }))).toEqual({ kind: 'beginEnd', state: 'failed', mode: 'safe', reason: 'The mount was stopped at its limit' })
	})

	test('a Safety revocation ends the run at once without its end, and a stop ends it with or without its end', () => {
		const end = samplePlan({ ...plan, end: { ...plan.end, park: true } })
		expect(decide(end, imaging(end), facts({ revoked: true }))).toEqual({ kind: 'endRun', state: 'endedBySafety', reason: 'Safety shut the observatory down' })
		expect(decide(end, imaging(end), facts({ stop: { runEnd: false } }))).toEqual({ kind: 'endRun', state: 'stopped', reason: 'Stopped by the operator, without the end: the observatory was left as it was' })
		const stopping = apply(end, imaging(end), decide(end, imaging(end), facts({ stop: { runEnd: true } })), OK, { now: 0 })
		expect(decide(end, stopping, facts({ stop: { runEnd: true } }))).toEqual({ kind: 'park' })
		const parked = apply(end, stopping, { kind: 'park' }, OK, { now: 0 })
		expect(decide(end, parked, facts({ stop: { runEnd: true } }))).toEqual({ kind: 'endRun', state: 'stopped', reason: 'Stopped by the operator, then the end ran' })
	})

	test('targets are taken in order: a later one is never taken first, and a closed or missing window leaves one', () => {
		const state = initialRunState(plan, {})
		expect(decide(plan, state, facts({ now: 100, windows: { target: { start: 1000, end: 2 * HOUR }, second: { start: 0, end: 2 * HOUR } } }))).toEqual({ kind: 'wait', until: 1000, on: 'window', reason: 'Waiting for the window of M 42' })
		expect(decide(plan, state, facts({ windows: { second: { start: 0, end: HOUR } } }))).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'windowClosed', reason: 'It has no window tonight' })
		expect(decide(plan, initialRunState(plan, { block: 10 }), facts())).toEqual({ kind: 'leaveTarget', targetId: 'target', outcome: 'completed', reason: 'Every block reached its count' })
	})
})

describe('a whole night', () => {
	const MINUTE = 60_000
	const plan = samplePlan({
		settings: { ...SAMPLE_SETTINGS, autoFocus: { ...SAMPLE_SETTINGS.autoFocus, focusFilter: 'L' } },
		start: { cool: true, unpark: true, openCover: true, openDome: false, domeSlaving: false, temperatureCompensation: false },
		targets: [{ ...RGB, onArrival: { center: true, startGuiding: true, autoFocus: true } }, sampleTarget({ id: 'second', name: 'NGC 2070', blocks: [sampleBlock({ id: 'Ha', filter: 'Ha', exposure: 600, count: 6 })] })],
		end: { park: true, closeCover: true, closeDome: false, matchedFlats: true, warm: true },
		triggers: { autoFocus: { afterMinutes: 60, afterFlip: true, firstUseOfEachFilter: false }, meridianFlip: true, restoreGuiding: true, dither: true },
	})
	// Seconds each action takes on the simulated night.
	const DURATION: Partial<Record<SequencerAction['kind'], number>> = { cool: 600, slew: 60, center: 60, autoFocus: 300, changeFilter: 10, dither: 20, flip: 240, startGuiding: 30, park: 60, matchedFlats: 900, warm: 600 }

	test('runs from its start to its end on a fake clock: round-robin with dithers, Auto Focus on arrival, after an hour and after the flip, a flip, and the flats of its lights', () => {
		let now = 0
		let filter = 'L'
		let guiding: SequencerFacts['guiding'] = 'none'
		let flipped = false
		let state = initialRunState(plan, {})
		const actions: string[] = []

		for (let i = 0; i < 200 && state.phase !== 'ended'; i++) {
			const flip: SequencerFacts['flip'] = flipped ? { status: 'none' } : now >= 90 * MINUTE ? { status: 'eligible' } : { status: 'notDue', windowOpensAt: 90 * MINUTE, windowClosesAt: 120 * MINUTE, limitAt: 150 * MINUTE }
			const current = facts({ now, startAt: 30 * MINUTE, windows: { target: { start: 40 * MINUTE, end: 5 * HOUR }, second: { start: 0, end: 10 * HOUR } }, filter, guiding, flip })
			const action = decide(plan, state, current)
			actions.push(action.kind === 'capture' ? `capture:${action.blockId}` : action.kind === 'changeFilter' ? `filter:${action.filter}` : action.kind === 'autoFocus' ? `autoFocus:${action.filter ?? ''}` : action.kind)

			if (action.kind === 'wait') now = action.until
			else if (action.kind === 'capture') now += (plan.targets.flatMap((target) => target.blocks).find((block) => block.id === action.blockId)!.exposure + 10) * 1000
			else now += (DURATION[action.kind] ?? 30) * 1000

			if (action.kind === 'changeFilter') filter = action.filter
			if (action.kind === 'startGuiding') guiding = 'guiding'
			if (action.kind === 'stopGuiding') guiding = 'idle'
			if (action.kind === 'flip') flipped = true

			state = apply(plan, state, action, action.kind === 'capture' ? { ok: true, seconds: 310 } : OK, { now, temperature: 10 })
		}

		expect(actions).toEqual([
			// The start: cooling during twilight, the wait for the night, then the mount and the cover.
			'cool',
			'wait',
			'unpark',
			'openCover',
			// The first target from its window on, focused through L on arrival.
			'wait',
			'slew',
			'center',
			'startGuiding',
			'autoFocus:L',
			// A turn of three L, then one of each color, a dither every three frames, after the filter change it waits for.
			'capture:L',
			'capture:L',
			'capture:L',
			'filter:R',
			'dither',
			'capture:R',
			'filter:G',
			'capture:G',
			'filter:B',
			'capture:B',
			'filter:L',
			'dither',
			'capture:L',
			'capture:L',
			// The flip window opened: the flip, then Auto Focus after it, and the turn goes on.
			'flip',
			'autoFocus:L',
			'capture:L',
			'filter:R',
			'dither',
			'capture:R',
			'filter:G',
			'capture:G',
			'filter:B',
			'capture:B',
			'leaveTarget',
			// The second target, guided anew, with Auto Focus an hour after the last one.
			'stopGuiding',
			'slew',
			'center',
			'startGuiding',
			'filter:Ha',
			'capture:Ha',
			'capture:Ha',
			'capture:Ha',
			'dither',
			'capture:Ha',
			'autoFocus:L',
			'capture:Ha',
			'capture:Ha',
			'leaveTarget',
			// The end at once, in the order of a shutdown, with the flats of the lights.
			'beginEnd',
			'stopGuiding',
			'park',
			'matchedFlats',
			'closeCover',
			'warm',
			'endRun',
		])
		expect(runSummary(plan, state)).toMatchObject({
			frames: 18,
			flips: 1,
			autoFocusRuns: 3,
			failures: [],
			targets: [
				{ targetId: 'target', outcome: 'completed', frames: 12 },
				{ targetId: 'second', outcome: 'completed', frames: 6 },
			],
		})
	})
})

describe('fixes', () => {
	const plan = samplePlan({ targets: [sampleTarget(), sampleTarget({ id: 'second', name: 'Second', onArrival: { center: false, startGuiding: false, autoFocus: false } })], triggers: { autoFocus: { afterFlip: true, firstUseOfEachFilter: false }, meridianFlip: true, restoreGuiding: true, dither: false } })

	test('a flip the Executor declined counts no flip and asks no Auto Focus', () => {
		const state = apply(plan, imaging(plan), { kind: 'flip', targetId: 'target' }, { ok: true, declined: true }, { now: 0 })
		expect(state).toMatchObject({ flips: 0, autoFocus: { afterFlip: false } })
		expect(apply(plan, imaging(plan), { kind: 'flip', targetId: 'target' }, OK, { now: 0 })).toMatchObject({ flips: 1, autoFocus: { afterFlip: true } })
	})

	test('leaving a target forgets the guiding it started, so a target without guiding never restores it', () => {
		const left = apply(plan, imaging(plan, { guidingExpected: true }), { kind: 'leaveTarget', targetId: 'target', outcome: 'completed', reason: '' }, OK, { now: 0 })
		expect(left.guidingExpected).toBeFalse()
		const arrived = { ...left, arrival: 5 }
		expect(decide(plan, arrived, facts({ guiding: 'none', flip: { status: 'none' } })).kind).toBe('capture')
	})
})

test('the summary of a run gives each target its frames and exposure per filter, in the order first used', () => {
	const plan = samplePlan({ targets: [sampleTarget({ blocks: [sampleBlock({ id: 'ha', filter: 'Ha', exposure: 300 }), sampleBlock({ id: 'none', filter: undefined, exposure: 60 })] })] })
	const capture = (state: SequencerRunState, blockId: string) => apply(plan, state, { kind: 'capture', targetId: plan.targets[0].id, blockId, turn: 1 }, { ok: true }, { now: 0 })
	const state = capture(capture(capture(imaging(plan), 'ha'), 'none'), 'ha')
	expect(runSummary(plan, state).targets[0]).toMatchObject({
		frames: 3,
		seconds: 660,
		filters: [
			{ filter: 'Ha', frames: 2, seconds: 600 },
			{ frames: 1, seconds: 60 },
		],
	})
})

test('the summary says what the start opened and the end did not undo', () => {
	const plan = samplePlan()
	const ok: SequencerOutcome = { ok: true }
	let state = initialRunState(plan, {})
	for (const kind of ['cool', 'openDome', 'unpark'] as const) state = apply(plan, state, { kind }, ok, facts())
	expect(runSummary(plan, state).left).toEqual(['camera', 'dome', 'mount'])
	state = apply(plan, state, { kind: 'park' }, ok, facts())
	state = apply(plan, state, { kind: 'warm' }, ok, facts())
	expect(runSummary(plan, state).left).toEqual(['dome'])
	state = apply(plan, state, { kind: 'closeDome' }, ok, facts())
	expect(runSummary(plan, state).left).toBeUndefined()
})

describe('forecast', () => {
	// Seconds a frame of the sample block takes with the default overhead.
	const FRAME = 330_000
	const triggers = (patch: Partial<SequencerPlan['triggers']> = {}, autoFocus: Partial<SequencerPlan['triggers']['autoFocus']> = {}): SequencerPlan['triggers'] => ({ autoFocus: { afterFlip: false, firstUseOfEachFilter: false, ...autoFocus }, meridianFlip: false, restoreGuiding: false, dither: false, ...patch })

	test('the next dither and Auto Focus by frames, with the frames before them, then the change of target', () => {
		const plan = samplePlan({ triggers: triggers({ dither: true }, { afterFrames: 4 }) })
		const state = imaging(plan, { lastLight: 'target', framesSinceDither: 1, autoFocus: { frames: 1, at: 0, afterFlip: false, filters: {} } })

		expect(forecast(plan, state, facts(), {})).toEqual([
			{ kind: 'dither', frames: 2, at: 2 * FRAME, every: 3 },
			{ kind: 'autoFocus', trigger: 'frames', frames: 3, at: 3 * FRAME, every: 4 },
			{ kind: 'targetChange', at: 10 * FRAME, reason: 'complete', from: { targetId: 'target', name: 'M 42' } },
		])
	})

	test('an Auto Focus due at the frame of a dither comes first, as decide takes them', () => {
		const plan = samplePlan({ triggers: triggers({ dither: true }, { afterFrames: 4 }) })
		const state = imaging(plan, { lastLight: 'target', framesSinceDither: 0, autoFocus: { frames: 1, at: 0, afterFlip: false, filters: {} } })
		expect(forecast(plan, state, facts(), {}).map((event) => event.kind)).toEqual(['autoFocus', 'dither', 'targetChange'])
	})

	test('Auto Focus by minutes at the first frame boundary after them, and by temperature as a condition with its change', () => {
		const plan = samplePlan({ triggers: triggers({}, { afterMinutes: 30, afterTemperatureDelta: 1 }) })
		const state = imaging(plan, { autoFocus: { frames: 3, at: 0, temperature: 10, afterFlip: false, filters: {} } })
		const events = forecast(plan, state, facts({ now: 1_200_000, temperature: 10.4 }), {})

		// Due at 30 minutes, ten after now: the second boundary of 330 s frames.
		expect(events[0]).toEqual({ kind: 'autoFocus', trigger: 'minutes', frames: 2, at: 1_200_000 + 2 * FRAME, every: 30 })
		expect(events.at(-1)).toEqual({ kind: 'autoFocus', trigger: 'temperature', delta: 1, change: expect.closeTo(0.4, 9) })
	})

	test('the first use of a filter and a flip that asked for one focus at the next frame', () => {
		const firstUse = samplePlan({ triggers: triggers({}, { firstUseOfEachFilter: true }) })
		expect(forecast(firstUse, imaging(firstUse), facts({ equipment: { ...facts().equipment, focusOffsets: false } }), {})[0]).toEqual({ kind: 'autoFocus', trigger: 'firstUse', frames: 0, at: 0 })

		const flipped = samplePlan({ triggers: triggers({}, { afterFlip: true }) })
		expect(forecast(flipped, imaging(flipped, { autoFocus: { frames: 2, afterFlip: true, filters: {} } }), facts(), {})[0]).toEqual({ kind: 'autoFocus', trigger: 'afterFlip', frames: 0, at: 0 })
	})

	test('the flip once its window opens, with the limit, or at the next frame once eligible', () => {
		const plan = samplePlan({ triggers: triggers({ meridianFlip: true }) })
		expect(forecast(plan, imaging(plan), facts({ flip: { status: 'notDue', windowOpensAt: HOUR / 2, limitAt: HOUR } }), {})[0]).toEqual({ kind: 'flip', due: false, at: HOUR / 2, limitAt: HOUR })
		// A window that opens after the target is left is not listed.
		expect(forecast(plan, imaging(plan), facts({ flip: { status: 'notDue', windowOpensAt: 2 * HOUR } }), {}).map((event) => event.kind)).toEqual(['targetChange'])
		expect(forecast(plan, imaging(plan), facts({ flip: { status: 'eligible' } }), {})[0]).toEqual({ kind: 'flip', due: true, at: 0 })
		expect(forecast(plan, imaging(plan), facts({ flip: { status: 'none' } }), {}).map((event) => event.kind)).toEqual(['targetChange'])
	})

	test('a window that ends first leaves the target then, for the next one, and nothing after it is listed', () => {
		const second = sampleTarget({ id: 'second', name: 'M 78' })
		const plan = samplePlan({ targets: [sampleTarget(), second], triggers: triggers({}, { afterFrames: 20 }) })
		const events = forecast(plan, imaging(plan), facts({ windows: { target: { start: 0, end: HOUR / 2 }, second: { start: 0, end: 10 * HOUR } } }), {})
		expect(events).toEqual([{ kind: 'targetChange', at: HOUR / 2, reason: 'windowEnds', from: { targetId: 'target', name: 'M 42' }, to: { targetId: 'second', name: 'M 78' } }])
	})

	test('the end of the darkness is listed, and nothing past sunrise', () => {
		const plan = samplePlan()
		expect(forecast(plan, imaging(plan), facts(), { darknessEnd: 5 * HOUR, sunrise: 6 * HOUR })).toEqual([
			{ kind: 'targetChange', at: 10 * FRAME, reason: 'complete', from: { targetId: 'target', name: 'M 42' } },
			{ kind: 'nightEnd', at: 5 * HOUR },
		])
		expect(forecast(plan, imaging(plan), facts(), { darknessEnd: 0.5 * HOUR, sunrise: 0.6 * HOUR })).toEqual([{ kind: 'nightEnd', at: 0.5 * HOUR }])
	})

	test('a run waiting for the night counts from its start, and an ending run expects nothing', () => {
		const plan = samplePlan({ triggers: triggers({ dither: true }) })
		const starting = initialRunState(plan, {})
		expect(forecast(plan, starting, facts({ startAt: 2 * HOUR }), {})[0]).toEqual({ kind: 'dither', frames: 3, at: 2 * HOUR + 3 * FRAME, every: 3 })
		expect(forecast(plan, { ...imaging(plan), phase: 'ending' }, facts(), { darknessEnd: 5 * HOUR })).toEqual([])
	})

	test('stepping decide and apply frame by frame meets the dither and the Auto Focus at the frames and instants forecast', () => {
		const plan = samplePlan({ triggers: triggers({ dither: true }, { afterFrames: 4 }) })
		let state = imaging(plan)
		const predicted = forecast(plan, state, facts(), {})
		const met: { readonly kind: string; readonly frames: number; readonly at: number }[] = []
		let now = 0
		let frames = 0

		while (met.length < 2 && frames < 20) {
			const action = decide(plan, state, facts({ now }))

			if (action.kind === 'capture') {
				now += FRAME
				frames++
				state = apply(plan, state, action, { ok: true, seconds: FRAME / 1000 }, { now, temperature: 10 })
			} else if (action.kind === 'dither' || action.kind === 'autoFocus') {
				if (!met.some((each) => each.kind === action.kind)) met.push({ kind: action.kind, frames, at: now })
				state = apply(plan, state, action, OK, { now, temperature: 10 })
			} else {
				throw new Error(`unexpected ${action.kind}`)
			}
		}

		const expected = predicted.flatMap((event) => (event.kind === 'dither' || (event.kind === 'autoFocus' && event.trigger === 'frames') ? [{ kind: event.kind, frames: event.frames, at: event.at }] : []))
		expect(met).toEqual(expected)
	})
})

test('the summary of a run sums the time of each kind of action, failures included, and counts each dither once', () => {
	const plan = samplePlan()
	const targetId = plan.targets[0].id
	const steps: [SequencerAction, SequencerOutcome, number, number][] = [
		[{ kind: 'slew', targetId }, OK, 0, 30_000],
		[{ kind: 'capture', targetId, blockId: plan.targets[0].blocks[0].id, turn: 1 }, OK, 30_000, 95_000],
		[{ kind: 'dither', targetId }, OK, 95_000, 105_000],
		[{ kind: 'dither', targetId }, { ok: false, reason: 'Guiding lost' }, 105_000, 110_000],
		[{ kind: 'capture', targetId, blockId: plan.targets[0].blocks[0].id, turn: 2 }, OK, 110_000, 172_000],
		// An action whose start is not known counts no time.
		[{ kind: 'slew', targetId }, OK, Number.NaN, 200_000],
	]
	let state = imaging(plan)
	for (const [action, outcome, startedAt, now] of steps) state = apply(plan, state, action, outcome, { now, ...(Number.isFinite(startedAt) && { startedAt }) })
	const summary = runSummary(plan, state)
	expect(summary.dithers).toBe(1)
	expect(summary.durations).toEqual({ slew: 30_000, capture: 127_000, dither: 15_000 })
	let total = 0
	for (const value of Object.values(summary.durations)) total += value
	expect(total).toBe(172_000)
})

describe('Auto Focus on a rise of the HFD', () => {
	const rise = { percent: 15, frames: 5 }
	const plan = samplePlan({ settings: { ...SAMPLE_SETTINGS, capture: { ...SAMPLE_SETTINGS.capture, measure: true } }, triggers: { autoFocus: { afterHfdIncrease: rise, afterFlip: false, firstUseOfEachFilter: false }, meridianFlip: false, restoreGuiding: false, dither: false } })
	const block = sampleBlock()
	// Window of the block's frames of the sample target.
	const window = { targetId: 'target', filter: 'L', binning: 1 }
	// Light frames of the sample target through L, one a minute from `from`, of the HFDs given, each over 20 stars.
	const lights = (hfds: readonly number[], patch: Partial<SequencerHfdSample> = {}, from = 0): SequencerHfdSample[] => hfds.map((hfd, i) => ({ time: from + i * 60_000, targetId: 'target', filter: 'L', binning: 1, hfd, stars: 20, ...patch }))

	test('is not due before twice the frames of a median were measured', () => {
		const state = imaging(plan)
		expect(hfdTrend(lights([2, 2, 2, 2]), window, 5)).toEqual({ measured: 4 })
		expect(hfdTrend(lights([2, 2, 2, 2, 2, 3, 3, 3, 3]), window, 5)).toEqual({ baseline: 2, measured: 9 })
		expect(autoFocusDue(plan, state, facts({ hfd: lights([2, 2, 2, 2, 2, 3, 3, 3, 3]) }), block)).toBeUndefined()
		expect(autoFocusDue(plan, state, facts({ hfd: lights([2, 2, 2, 2, 2, 3, 3, 3, 3, 3]) }), block)).toEqual({ reason: 'The HFD rose 50 %, from 2.00 to 3.00 px' })
	})

	test('is due above its percent and not below it, a median resisting one bad frame', () => {
		const state = imaging(plan)
		expect(autoFocusDue(plan, state, facts({ hfd: lights([2, 2, 2, 2, 2, 2.32, 2.32, 2.32, 2.32, 2.32]) }), block)).toMatchObject({ reason: 'The HFD rose 16 %, from 2.00 to 2.32 px' })
		expect(autoFocusDue(plan, state, facts({ hfd: lights([2, 2, 2, 2, 2, 2.28, 2.28, 2.28, 2.28, 2.28]) }), block)).toBeUndefined()
		// A cloud or a satellite in one frame of each median moves neither.
		expect(autoFocusDue(plan, state, facts({ hfd: lights([2, 9, 2, 2, 2, 2.1, 2.1, 9, 2.1, 2.1]) }), block)).toBeUndefined()
	})

	test('each filter and binning has its own window, so a filter with larger stars or another binning never trips it', () => {
		const state = imaging(plan)
		// L and R alternate, R's stars 30 % larger by its own focus offset; each filter alone stays flat.
		const alternating = lights([2, 2, 2, 2, 2, 2, 2, 2, 2, 2]).flatMap((sample) => [sample, { ...sample, time: sample.time + 30_000, filter: 'R', hfd: 2.6 }])
		expect(autoFocusDue(plan, state, facts({ hfd: alternating }), block)).toBeUndefined()
		expect(autoFocusDue(plan, state, facts({ hfd: alternating }), sampleBlock({ filter: 'R' }))).toBeUndefined()
		// A binning of 2 starts a window of its own.
		expect(hfdTrend([...lights([2, 2, 2, 2, 2]), ...lights([4, 4, 4, 4, 4], { binning: 2 }, 300_000)], window, 5)).toEqual({ baseline: 2, measured: 5 })
	})

	test('each target has its own window, so another star field or altitude never trips it', () => {
		// The frames of a target imaged before, sharper, are not the baseline of the target imaged now.
		const samples = [...lights([2, 2, 2, 2, 2], { targetId: 'second' }), ...lights([2.6, 2.6, 2.6, 2.6, 2.6], {}, 300_000)]
		expect(hfdTrend(samples, window, 5)).toEqual({ baseline: 2.6, measured: 5 })
		expect(autoFocusDue(plan, imaging(plan), facts({ hfd: samples }), block)).toBeUndefined()
	})

	test('frames not measured, or measured over fewer than 3 stars, do not count', () => {
		const cloudy = [...lights([2, 2, 2, 2, 2]), ...lights([3, 3, 3, 3, 3], { stars: 2 }, 300_000), { time: 600_000, targetId: 'target', filter: 'L', binning: 1, stars: 0 }]
		expect(hfdTrend(cloudy, window, 5)).toEqual({ baseline: 2, measured: 5 })
		expect(autoFocusDue(plan, imaging(plan), facts({ hfd: cloudy }), block)).toBeUndefined()
	})

	test('its window starts again after an Auto Focus, from the frames after it, so it cannot loop', () => {
		const before = lights([2, 2, 2, 2, 2, 3, 3, 3, 3, 3])
		let state = imaging(plan)
		const due = autoFocusDue(plan, state, facts({ hfd: before }), block)
		expect(due).toBeDefined()
		state = apply(plan, state, { kind: 'autoFocus', targetId: 'target', reason: due!.reason }, { ok: true, focus: { position: 5000, temperature: 10 } }, { now: 600_000, temperature: 10 })
		expect(state.autoFocus.focusedAt).toBe(600_000)
		// After it, the stars are smaller; the frames before it no longer count.
		const after = [...before, ...lights([2.1, 2.1, 2.1, 2.1, 2.1, 2.1, 2.1, 2.1, 2.1], {}, 660_000)]
		expect(hfdTrend(after, window, 5, state.autoFocus.focusedAt)).toEqual({ baseline: 2.1, measured: 9 })
		expect(autoFocusDue(plan, state, facts({ now: 1_200_000, hfd: after }), block)).toBeUndefined()
	})

	test('the forecast shows the medians it compares while armed, and nothing without measured frames', () => {
		const events = forecast(plan, imaging(plan), facts({ hfd: lights([2, 2, 2, 2, 2, 2.2]) }), {})
		expect(events).toContainEqual({ kind: 'autoFocus', trigger: 'hfd', percent: 15, over: 5, baseline: 2 })
		const unmeasured = { ...plan, settings: { ...plan.settings, capture: { ...plan.settings.capture, measure: false } } }
		expect(forecast(unmeasured, imaging(unmeasured), facts(), {}).some((event) => event.kind === 'autoFocus')).toBe(false)
	})
})
