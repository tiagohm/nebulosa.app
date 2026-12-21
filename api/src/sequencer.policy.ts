import { medianBySelectionOf } from 'nebulosa/src/math/numerical/statistics'
import { FLIP_DURATION_SECONDS } from './meridianflipexecutor.policy'
import { filterKey, sameFilter, type SequencerBlock, type SequencerPlan, type SequencerTarget } from './sequencer.plan'
import type { SequencerFailure, SequencerOpened, SequencerRunState as SequencerRunEnd, SequencerRunSummary, SequencerTargetOutcome } from './sequencer.store'
import type { SequencerInterval } from './sequencer.windows'

// Decisions of the Sequencer: given the plan a run froze, the state of the run, and the facts its runner collected, the
// one action to take next (decide), and the state an outcome of that action leaves (apply). Nothing here reads a clock, a
// device, or a service, so a whole night runs on a fake clock in a test, and a later scheduler replaces the choice of the
// next target without touching the runner.
//
// A run starts (cool, wait, open the dome while the mount is parked, unpark, slave the dome, open the cover, compensate the
// focus), takes its enabled targets in plan order, each inside its window, never a later one first, and ends (stop guiding,
// park, release the followers, close the dome, take the flats of its lights, close the cover, warm). At a target it stops
// guiding, slews, centers, starts guiding, and focuses as asked, then takes one frame at a time, deciding before each in
// this order: a Safety revocation or a stop, a lost device, the window closing before the frame would end, a meridian flip,
// guiding to restore, the filter to change, Auto Focus due, a dither due, and otherwise the frame. A failure is retried up
// to the attempts of a step; a target that fails after them is left, and the night goes on or ends as the plan says;
// a failed Auto Focus or dither only warns; a lost device, a failed start, a mount stopped at its limit, or a flip left in
// doubt end the night with only the steps that are safe to command. Instants are Unix milliseconds, durations seconds.
//
// What a run expects next at its target (forecast) is read off the same triggers and the same state, never kept: the next
// dither and Auto Focus, the meridian flip, the change of target, and the end of the night, with the frames before each
// and an estimate of its instant from the exposures and the measured overhead of the frames.

// Steps of the start, in order.
export const START_STEPS = ['cool', 'waitUntil', 'openDome', 'unpark', 'enableSlaving', 'openCover', 'enableCompensation'] as const

// Steps of the arrival at a target, in order.
export const ARRIVAL_STEPS = ['stopGuiding', 'slew', 'center', 'startGuiding', 'autoFocus'] as const

// Steps of the end, in the order of a Safety shutdown and the interlock of a roof.
export const END_STEPS = ['stopGuiding', 'park', 'disableFollowers', 'closeDome', 'matchedFlats', 'closeCover', 'warm'] as const

// Steps of the end a run left in doubt still takes: what parks, closes, and lets go, never the flats nor the warm-up.
const SAFE_END_STEPS: ReadonlySet<string> = new Set(['stopGuiding', 'park', 'disableFollowers', 'closeDome', 'closeCover'])

// Seconds a frame is assumed to need beyond its exposure (transfer, write, the start of the next one) until the run
// measured its own; a planning margin.
export const DEFAULT_FRAME_OVERHEAD = 30

// Frames whose measured overhead the estimate keeps.
const OVERHEAD_SAMPLES = 20

// Wait before a meridian flip is decided again while the monitor settles after a motion, in milliseconds.
const FLIP_SETTLE_WAIT = 10_000

// How a run ended, as the decisions know it: everything but running and interrupted.
export type SequencerEndState = Exclude<SequencerRunEnd, 'running' | 'interrupted'>

// What an end takes: every step the plan asks for, or only those that are safe after a failure that left the setup in doubt.
export type SequencerEndMode = 'full' | 'safe'

// What a wait waits for: its instant, a lost device coming back, the flip window, the window of a target, or the start of
// the night; device events wake a waiting run before its instant.
export type SequencerWaitReason = 'deviceBack' | 'flipWindow' | 'window' | 'start'

// The one thing a run does next.
export type SequencerAction =
	| { readonly kind: 'wait'; readonly until: number; readonly on: SequencerWaitReason; readonly reason: string }
	| { readonly kind: 'cool' | 'openDome' | 'unpark' | 'enableSlaving' | 'openCover' | 'enableCompensation' }
	| { readonly kind: 'stopGuiding'; readonly targetId?: string }
	| { readonly kind: 'slew' | 'center' | 'startGuiding' | 'restoreGuiding' | 'dither' | 'flip'; readonly targetId: string }
	| { readonly kind: 'changeFilter'; readonly targetId: string; readonly filter: string }
	| { readonly kind: 'moveFocuser'; readonly targetId: string; readonly filter: string; readonly position: number }
	| { readonly kind: 'autoFocus'; readonly targetId: string; readonly filter?: string; readonly reason: string }
	| { readonly kind: 'capture'; readonly targetId: string; readonly blockId: string; readonly turn: number }
	| { readonly kind: 'leaveTarget'; readonly targetId: string; readonly outcome: Exclude<SequencerTargetOutcome, 'pending' | 'stopped'>; readonly reason: string }
	| { readonly kind: 'park' | 'disableFollowers' | 'closeDome' | 'matchedFlats' | 'closeCover' | 'warm' }
	| { readonly kind: 'beginEnd'; readonly state: SequencerEndState; readonly mode: SequencerEndMode; readonly reason?: string }
	| { readonly kind: 'endRun'; readonly state: SequencerEndState | 'endedBySafety'; readonly reason?: string }

// Kind of an action.
export type SequencerActionKind = SequencerAction['kind']

// What the meridian flip of the mount allows at a frame boundary, as the runner learned it from the Executor:
// - none: nothing to do (not a German equatorial mount, already flipped, parked, or no passage to follow);
// - eligible: the window is open, flip now;
// - notDue: the window has not opened; it opens and closes at those instants, and the mount stops at limitAt;
// - settling: the mount moves or settles, decide again shortly;
// - impossible: the mount cannot flip for this target, for reason.
export type SequencerFlipFacts = { readonly status: 'none' | 'eligible' | 'settling' } | { readonly status: 'notDue'; readonly windowOpensAt?: number; readonly windowClosesAt?: number; readonly limitAt?: number } | { readonly status: 'impossible'; readonly reason: string; readonly code: string }

// Guiding of the run as its session reports it: no session, a session not guiding, guiding, or lost (its lock lost, or its
// run stopped by itself).
export type SequencerGuidingFacts = 'none' | 'idle' | 'guiding' | 'lost'

// Equipment of the setup a run uses, as far as the decisions need it.
export interface SequencerEquipmentFacts {
	readonly wheel: boolean
	readonly focuser: boolean
	readonly dome: boolean
	readonly cover: boolean
	readonly panel: boolean
	readonly cooler: boolean
	// Whether the setup has focus offsets for its filters.
	readonly focusOffsets: boolean
	// Change of the best focus with the temperature, steps per °C, from the temperature compensation of the setup; absent
	// without one.
	readonly coefficient?: number
	// Whether the setup has a temperature compensation relation, which the start may enable.
	readonly compensation: boolean
}

// Everything one decision reads besides the plan and the state, collected by the runner just before it.
export interface SequencerFacts {
	readonly now: number
	// Window of each target on the night of the run, by target id; absent when it has none.
	readonly windows: Readonly<Record<string, SequencerInterval | undefined>>
	// Instant the start waits for; absent when it waits for nothing.
	readonly startAt?: number
	// Whether Safety revoked the reservation of the run.
	readonly revoked: boolean
	// Stop the operator asked for, and whether the end still runs.
	readonly stop?: { readonly runEnd: boolean }
	// Names of the devices of the run that are absent or disconnected now.
	readonly lostDevices: readonly string[]
	// Whether the Mount Limits stopped the tracking of the mount.
	readonly mountStoppedAtLimit: boolean
	readonly equipment: SequencerEquipmentFacts
	// Name of the filter in place; absent without a wheel.
	readonly filter?: string
	// Temperature the focus drifts with, °C: of the compensation's thermometer, else the focuser's; absent when unknown.
	readonly temperature?: number
	readonly guiding: SequencerGuidingFacts
	// Meridian flip of the mount; absent when the plan does not flip.
	readonly flip?: SequencerFlipFacts
	// Light frames of the run Frame Metrics measured since the last Auto Focus at least, oldest first, however many; absent or
	// empty when none was, or the plan has no HFD criterion of Auto Focus.
	readonly hfd?: readonly SequencerHfdSample[]
}

// Light frame of a run Frame Metrics measured, for the HFD criterion of Auto Focus.
export interface SequencerHfdSample {
	// Instant its exposure was commanded, Unix milliseconds.
	readonly time: number
	// Id of the target it was taken of.
	readonly targetId: string
	// Name of the filter of its block; absent without a wheel.
	readonly filter?: string
	// Square binning of its block, >= 1.
	readonly binning: number
	// Median half-flux diameter of its stars, in pixels; absent when it could not be measured.
	readonly hfd?: number
	// Stars it was measured over.
	readonly stars: number
}

// Best focus a run found for a filter, without focus offsets.
export interface SequencerFilterFocus {
	// Focuser position, steps; absent when its Auto Focus failed, which still counts as its first use.
	readonly position?: number
	// Temperature at it, °C.
	readonly temperature?: number
	readonly at: number
}

// Auto Focus of a run: the reference its criteria count from, and the focus learned per filter.
export interface SequencerAutoFocusState {
	// Instant and temperature of the last Auto Focus, or of the first frame before any; absent before both.
	readonly at?: number
	readonly temperature?: number
	// Light frames since.
	readonly frames: number
	// Instant the last Auto Focus of the run ended, which the HFD criterion counts its frames from; absent before the first.
	readonly focusedAt?: number
	// Whether a flip asked for one.
	readonly afterFlip: boolean
	// Focus per filter key (filterKey), learned the first time each filter was used.
	readonly filters: Readonly<Record<string, SequencerFilterFocus>>
}

// Turn of a block in roundRobin and balanced: the block and the frames left in its turn.
export interface SequencerCursor {
	readonly blockId: string
	readonly remaining: number
}

// Where the end of a run goes.
export interface SequencerEnding {
	readonly state: SequencerEndState
	readonly mode: SequencerEndMode
	readonly reason?: string
}

// State of a run, in memory only, built anew by each run from the progress of its plan.
export interface SequencerRunState {
	readonly phase: 'starting' | 'targets' | 'ending' | 'ended'
	// Next step of the start or the end to consider (index of START_STEPS or END_STEPS).
	readonly step: number
	// Current enabled target (index among the enabled targets) and its next arrival step (index of ARRIVAL_STEPS; their
	// count once imaging).
	readonly targetIndex: number
	readonly arrival: number
	readonly cursor?: SequencerCursor
	// Light frames since the last dither, and the target of the last light frame.
	readonly framesSinceDither: number
	readonly lastLight?: string
	readonly autoFocus: SequencerAutoFocusState
	// Filter key the focuser was put at its learned position for, since the last filter change.
	readonly positionedFor?: string
	// Whether guiding was started for the current target, so it is restored when lost.
	readonly guidingExpected: boolean
	// Followers the start enabled.
	readonly followers: { readonly slaving: boolean; readonly compensation: boolean }
	// Frames acquired per block id: the stored progress when the run started, and the frames it saved since.
	readonly acquired: Readonly<Record<string, number>>
	// Failed attempts per step key, cleared when the step succeeds.
	readonly attempts: Readonly<Record<string, number>>
	// Instant a device of the run was found lost, while it is.
	readonly lostSince?: number
	// A target to leave at the next decision, after a failure of its steps.
	readonly leave?: { readonly outcome: 'failed' | 'flipImpossible'; readonly reason: string }
	// The end to begin at the next decision.
	readonly pendingEnd?: SequencerEnding
	// The end running, once begun.
	readonly ending?: SequencerEnding
	// Outcome and light frames of each target.
	readonly targets: Readonly<Record<string, SequencerTargetTally>>
	readonly failures: readonly SequencerFailure[]
	readonly autoFocusRuns: number
	readonly flips: number
	// Dithers that succeeded.
	readonly dithers: number
	// Milliseconds spent in the actions of each kind, failed attempts included, from the instant each began to the instant
	// its outcome was applied; a kind absent spent none.
	readonly durations: Readonly<Partial<Record<SequencerActionKind, number>>>
	// Overhead of the recent frames beyond their exposure, in seconds.
	readonly overheads: readonly number[]
	// What the start opened or changed that no end step undid yet, in the order of the start.
	readonly opened: readonly SequencerOpened[]
}

// What each start step that succeeded opens or changes, and each end step that succeeded undoes.
const OPENS: Partial<Record<SequencerAction['kind'], SequencerOpened>> = { cool: 'camera', openDome: 'dome', unpark: 'mount', openCover: 'cover' }
const UNDOES: Partial<Record<SequencerAction['kind'], SequencerOpened>> = { warm: 'camera', closeDome: 'dome', park: 'mount', closeCover: 'cover' }

// What an action came to, as the runner reports it.
export type SequencerOutcome =
	| {
			readonly ok: true
			// Seconds a saved frame took from its admission to its end.
			readonly seconds?: number
			// Focuser position and temperature an Auto Focus ended at.
			readonly focus?: { readonly position?: number; readonly temperature?: number }
			// Whether a flip refocused by itself.
			readonly refocused?: boolean
			// Whether a flip was declined, the passage being flipped already or its window not open: nothing happened.
			readonly declined?: boolean
	  }
	| {
			readonly ok: false
			readonly reason: string
			readonly code?: string
			// What a failed flip leaves: the mount cannot flip for this target, or the flip left it in doubt.
			readonly flip?: 'impossible' | 'uncertain'
	  }

// Trigger of a forecast Auto Focus: the first use of a filter, after a flip, a count of frames, minutes, a change of the
// temperature, or a rise of the HFD.
export type SequencerForecastTrigger = 'firstUse' | 'afterFlip' | 'frames' | 'minutes' | 'temperature' | 'hfd'

// One thing a run expects to do at its current target, or the end of the night. frames is how many light frames it takes
// before (0: at the next frame boundary); at estimates when, as Unix milliseconds, from the exposures and the measured
// overhead of the frames, leaving out the time of the other actions. Each is an estimate, computed again at every decision.
export type SequencerForecastEvent =
	| { readonly kind: 'dither'; readonly frames: number; readonly at: number; readonly every: number }
	| SequencerTimedAutoFocus
	// A change of the temperature by delta °C, which has no instant; change is the one since the last Auto Focus, when known.
	| { readonly kind: 'autoFocus'; readonly trigger: 'temperature'; readonly delta: number; readonly change?: number }
	// A rise of the HFD through the filter and binning of the next block by more than percent, each median over over frames,
	// which has no instant either;
	// baseline and current are the medians it compares (HfdTrend), in pixels, each absent until enough frames were measured.
	| { readonly kind: 'autoFocus'; readonly trigger: 'hfd'; readonly percent: number; readonly over: number; readonly baseline?: number; readonly current?: number }
	// The flip: due at the next frame boundary, or once its window opens at, before the mount reaches its limit at limitAt.
	| { readonly kind: 'flip'; readonly due: boolean; readonly at?: number; readonly limitAt?: number }
	// The run leaves its target, every block complete or its window ending, for the next target, absent after the last one.
	| { readonly kind: 'targetChange'; readonly at: number; readonly reason: 'complete' | 'windowEnds'; readonly from: { readonly targetId: string; readonly name: string }; readonly to?: { readonly targetId: string; readonly name: string } }
	// End of the astronomical darkness of the night.
	| { readonly kind: 'nightEnd'; readonly at: number }

// Auto Focus a forecast gives an instant: after a count of frames or minutes, which every is, or at the first use of a
// filter or after a flip, which have none.
export interface SequencerTimedAutoFocus {
	readonly kind: 'autoFocus'
	readonly trigger: Exclude<SequencerForecastTrigger, 'temperature' | 'hfd'>
	// Light frames before it.
	readonly frames: number
	// Estimated instant, Unix milliseconds.
	readonly at: number
	// Frames or minutes between two, for those triggers.
	readonly every?: number
}

// What a run expects next, nearest first, the conditions without an instant after the others.
export type SequencerForecast = readonly SequencerForecastEvent[]

// Instants of the night a forecast is bounded by, Unix milliseconds: the end of its astronomical darkness and its sunrise;
// each absent when the night has none.
export interface SequencerForecastNight {
	readonly darknessEnd?: number
	readonly sunrise?: number
}

// Order of the kinds at one instant, the order decide takes them in: the flip, then Auto Focus, then the dither.
const FORECAST_ORDER: Readonly<Record<SequencerForecastEvent['kind'], number>> = { flip: 0, autoFocus: 1, dither: 2, targetChange: 3, nightEnd: 4 }

// Forecasts what a run does next at its current target, from the triggers of the plan applied to its state and the facts
// of its latest decision at facts.now: the next dither and Auto Focus with the frames before them, the flip, when the run
// leaves the target, and the end of the night. Frames begin at the latest of now, the start of the night, and the opening
// of the window, and each takes the exposure of the next block and the overhead the run measured (frameOverhead); the time
// of the actions between frames is left out. Nothing that would come after the target is left, or after sunrise, is listed;
// a run that ends lists nothing. Pure.
export function forecast(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts, night: SequencerForecastNight): SequencerForecast {
	if (state.phase !== 'starting' && state.phase !== 'targets') return []
	const { now } = facts
	const events: SequencerForecastEvent[] = []
	const nightEnd = night.darknessEnd !== undefined && night.darknessEnd > now ? night.darknessEnd : undefined
	if (nightEnd !== undefined) events.push({ kind: 'nightEnd', at: nightEnd })

	const targets = enabledTargets(plan)
	const target = targets[state.targetIndex]
	const window = target && facts.windows[target.id]
	const next = target && nextBlock(target, state.acquired, state.cursor)
	if (!target || !window || !next || window.end <= now || state.leave || state.pendingEnd) return events

	const overhead = frameOverhead(state)
	const base = Math.max(now, facts.startAt ?? now, window.start)
	const frame = (next.block.exposure + overhead) * 1000
	const at = (frames: number) => base + frames * frame
	// Seconds the target still needs, every block to its count.
	let needed = 0
	for (const block of target.blocks) if (block.enabled) needed += Math.max(0, block.count - (state.acquired[block.id] ?? 0)) * (block.exposure + overhead)
	const completeAt = base + needed * 1000
	const leaveAt = Math.min(completeAt, window.end)
	// Whether an instant is before the run leaves the target and before sunrise.
	const before = (instant: number) => instant < leaveAt && (night.sunrise === undefined || instant < night.sunrise)
	const following = targets[state.targetIndex + 1]

	if (night.sunrise === undefined || leaveAt <= night.sunrise) events.push({ kind: 'targetChange', at: leaveAt, reason: completeAt <= window.end ? 'complete' : 'windowEnds', from: { targetId: target.id, name: target.name }, ...(following && { to: { targetId: following.id, name: following.name } }) })

	if (plan.triggers.meridianFlip && facts.flip) {
		const { flip } = facts
		if (flip.status === 'eligible') events.push({ kind: 'flip', due: true, at: base })
		else if (flip.status === 'notDue' && flip.windowOpensAt !== undefined && before(flip.windowOpensAt)) events.push({ kind: 'flip', due: false, at: flip.windowOpensAt, ...(flip.limitAt !== undefined && { limitAt: flip.limitAt }) })
	}

	if (facts.equipment.focuser) {
		const triggers = plan.triggers.autoFocus
		const { block } = next
		const perFilter = !facts.equipment.focusOffsets && triggers.firstUseOfEachFilter && block.filter !== undefined
		const learned = perFilter ? state.autoFocus.filters[filterKey(block.filter)] : undefined
		const reference = learned ?? state.autoFocus
		const timed: SequencerTimedAutoFocus[] = []

		if (perFilter && !learned) timed.push({ kind: 'autoFocus', trigger: 'firstUse', frames: 0, at: base })
		else if (triggers.afterFlip && state.autoFocus.afterFlip) timed.push({ kind: 'autoFocus', trigger: 'afterFlip', frames: 0, at: base })
		else {
			if (triggers.afterFrames !== undefined) {
				const frames = Math.max(0, triggers.afterFrames - state.autoFocus.frames)
				timed.push({ kind: 'autoFocus', trigger: 'frames', frames, at: at(frames), every: triggers.afterFrames })
			}

			if (triggers.afterMinutes !== undefined) {
				// Due at the first frame boundary once the minutes passed since the reference, set by the first frame when absent.
				const due = (reference.at ?? base) + triggers.afterMinutes * 60_000
				const frames = Math.max(0, Math.ceil((due - base) / frame))
				timed.push({ kind: 'autoFocus', trigger: 'minutes', frames, at: at(frames), every: triggers.afterMinutes })
			}
		}

		// The soonest criterion, the count of frames on a tie.
		let soonest: SequencerTimedAutoFocus | undefined
		for (const event of timed) if (soonest === undefined || event.frames < soonest.frames) soonest = event
		if (soonest && before(soonest.at)) events.push(soonest)

		if (triggers.afterTemperatureDelta !== undefined) {
			const change = facts.temperature !== undefined && reference.temperature !== undefined ? Math.abs(facts.temperature - reference.temperature) : undefined
			events.push({ kind: 'autoFocus', trigger: 'temperature', delta: triggers.afterTemperatureDelta, ...(change !== undefined && { change }) })
		}

		const rise = triggers.afterHfdIncrease

		if (rise !== undefined && plan.settings.capture.measure) {
			const { baseline, current } = hfdTrend(facts.hfd ?? [], { targetId: target.id, filter: block.filter, binning: block.binning }, rise.frames, state.autoFocus.focusedAt)
			events.push({ kind: 'autoFocus', trigger: 'hfd', percent: rise.percent, over: rise.frames, ...(baseline !== undefined && { baseline }), ...(current !== undefined && { current }) })
		}
	}

	if (plan.triggers.dither) {
		const { everyFrames } = plan.settings.dither
		const frames = Math.max(0, everyFrames - (state.lastLight === target.id ? state.framesSinceDither : 0))
		if (before(at(frames))) events.push({ kind: 'dither', frames, at: at(frames), every: everyFrames })
	}

	// Nearest first, the kinds of one instant in the order decide takes them, the conditions last.
	const instant = (event: SequencerForecastEvent) => ('at' in event && event.at !== undefined ? event.at : Number.POSITIVE_INFINITY)
	return events.sort((a, b) => instant(a) - instant(b) || FORECAST_ORDER[a.kind] - FORECAST_ORDER[b.kind])
}

// Returns the state a run starts with, from the progress of its plan by block id.
export function initialRunState(plan: SequencerPlan, acquired: Readonly<Record<string, number>>): SequencerRunState {
	return {
		phase: 'starting',
		step: 0,
		targetIndex: 0,
		arrival: 0,
		framesSinceDither: 0,
		autoFocus: { frames: 0, afterFlip: false, filters: {} },
		guidingExpected: false,
		followers: { slaving: false, compensation: false },
		acquired,
		attempts: {},
		targets: Object.fromEntries(plan.targets.filter((target) => target.enabled).map((target) => [target.id, { outcome: 'pending' as const, frames: 0, filters: {} }])),
		failures: [],
		autoFocusRuns: 0,
		flips: 0,
		dithers: 0,
		durations: {},
		overheads: [],
		opened: [],
	}
}

// Enabled targets of a plan, in order.
export function enabledTargets(plan: SequencerPlan) {
	return plan.targets.filter((target) => target.enabled)
}

// Whether every enabled block of a target acquired its count.
export function targetComplete(target: SequencerTarget, acquired: Readonly<Record<string, number>>) {
	return target.blocks.every((block) => !block.enabled || (acquired[block.id] ?? 0) >= block.count)
}

// Returns the block a target takes next and the frames of its turn: the first incomplete block in plan order
// (sequential); the block of the current turn while it has frames left, else the next incomplete one after it
// (roundRobin); or the block of the current turn, else the incomplete one least complete in proportion to its count, ties
// to plan order (balanced). A turn takes up to the batch of its block and never more than it lacks. Undefined when every
// enabled block is complete.
export function nextBlock(target: SequencerTarget, acquired: Readonly<Record<string, number>>, cursor: SequencerCursor | undefined): { readonly block: SequencerBlock; readonly turn: number } | undefined {
	const missing = (block: SequencerBlock) => block.count - (acquired[block.id] ?? 0)
	const eligible = target.blocks.filter((block) => block.enabled && missing(block) > 0)
	if (eligible.length === 0) return undefined
	const turnOf = (block: SequencerBlock) => ({ block, turn: Math.min(block.batch, missing(block)) })

	if (target.ordering === 'sequential') return { block: eligible[0], turn: missing(eligible[0]) }

	const current = cursor && eligible.find((block) => block.id === cursor.blockId)
	if (current && cursor.remaining > 0) return { block: current, turn: Math.min(cursor.remaining, missing(current)) }

	if (target.ordering === 'roundRobin') {
		const index = cursor ? target.blocks.findIndex((block) => block.id === cursor.blockId) : -1
		const after = [...target.blocks.slice(index + 1), ...target.blocks.slice(0, index + 1)]
		return turnOf(after.find((block) => eligible.includes(block))!)
	}

	const ratio = (block: SequencerBlock) => (acquired[block.id] ?? 0) / block.count
	let best = eligible[0]
	for (const block of eligible) if (ratio(block) < ratio(best)) best = block
	return turnOf(best)
}

// Seconds a frame is expected to need beyond its exposure: the median the run measured, or DEFAULT_FRAME_OVERHEAD before it
// measured any.
export function frameOverhead(state: Pick<SequencerRunState, 'overheads'>) {
	if (state.overheads.length === 0) return DEFAULT_FRAME_OVERHEAD
	return medianBySelectionOf(state.overheads.slice())
}

// Fewest stars a light frame was measured over for its HFD to count toward the HFD criterion of Auto Focus; below it,
// such as through clouds, the frame does not count and the criterion waits.
export const HFD_MINIMUM_STARS = 3

// Frames the HFD criterion of Auto Focus compares with each other: those of one target, through one filter and binning.
export interface HfdWindow {
	readonly targetId: string
	// Name of the filter; absent without a wheel.
	readonly filter?: string
	// Square binning, >= 1.
	readonly binning: number
}

// Medians the HFD criterion of Auto Focus compares for a window (HfdWindow), in pixels: of the first frames measured
// through them since the last Auto Focus (baseline), and of the latest ones (current), each over frames of the trigger.
// Each is absent until it has its frames, the current one until 2 × frames were measured, so the two never share a frame.
export interface HfdTrend {
	readonly baseline?: number
	readonly current?: number
	// Frames that count.
	readonly measured: number
}

// Returns the HFD trend of the frames of samples of a window, taken from since (Unix ms, the end of the last Auto Focus;
// absent counts every frame of the run), over frames frames per median; those with an HFD measured over at least
// HFD_MINIMUM_STARS stars count. Each target, filter, and binning has a window of its own, so another star field and
// altitude, a filter's own focus offset, or the larger stars of another binning, never move it.
export function hfdTrend(samples: readonly SequencerHfdSample[], window: HfdWindow, frames: number, since?: number): HfdTrend {
	const values: number[] = []
	for (const sample of samples) {
		if (sample.hfd === undefined || sample.stars < HFD_MINIMUM_STARS || sample.targetId !== window.targetId || sample.binning !== window.binning || !sameFilter(sample.filter, window.filter)) continue
		if (since === undefined || sample.time >= since) values.push(sample.hfd)
	}
	// Each slice is a copy, which the selection rearranges.
	const baseline = values.length >= frames ? medianBySelectionOf(values.slice(0, frames)) : undefined
	const current = values.length >= 2 * frames ? medianBySelectionOf(values.slice(-frames)) : undefined
	return { ...(baseline !== undefined && { baseline }), ...(current !== undefined && { current }), measured: values.length }
}

// Returns why Auto Focus is due before a frame of block, with the filter it focuses through, or undefined. With focus
// offsets it runs through the focus filter of the settings and the criteria count from the last Auto Focus; without
// them and with firstUseOfEachFilter, the first use of each filter focuses through it, and the time and temperature
// criteria count from the last Auto Focus through that filter. The HFD criterion compares the frames of the current
// target through the filter and binning of block since the last Auto Focus of the run (hfdTrend).
export function autoFocusDue(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts, block: SequencerBlock): { readonly filter?: string; readonly reason: string } | undefined {
	const { equipment, now, temperature } = facts
	if (!equipment.focuser) return undefined
	const triggers = plan.triggers.autoFocus
	const perFilter = !equipment.focusOffsets && triggers.firstUseOfEachFilter && block.filter !== undefined
	const learned = perFilter ? state.autoFocus.filters[filterKey(block.filter)] : undefined
	const filter = equipment.focusOffsets ? plan.settings.autoFocus.focusFilter : perFilter ? block.filter : undefined

	if (perFilter && !learned) return { filter, reason: `First use of ${block.filter}` }
	if (triggers.afterFlip && state.autoFocus.afterFlip) return { filter, reason: 'After the meridian flip' }
	if (triggers.afterFrames !== undefined && state.autoFocus.frames >= triggers.afterFrames) return { filter, reason: `${state.autoFocus.frames} frames since the last Auto Focus` }

	const reference = learned ?? state.autoFocus
	if (triggers.afterMinutes !== undefined && reference.at !== undefined && now - reference.at >= triggers.afterMinutes * 60_000) return { filter, reason: `${triggers.afterMinutes} minutes since the last Auto Focus` }
	if (triggers.afterTemperatureDelta !== undefined && temperature !== undefined && reference.temperature !== undefined && Math.abs(temperature - reference.temperature) >= triggers.afterTemperatureDelta) {
		return { filter, reason: `The temperature changed by ${Math.abs(temperature - reference.temperature).toFixed(1)} °C` }
	}

	const rise = triggers.afterHfdIncrease

	const targetId = enabledTargets(plan)[state.targetIndex]?.id

	if (rise !== undefined && facts.hfd !== undefined && targetId !== undefined) {
		const { baseline, current } = hfdTrend(facts.hfd, { targetId, filter: block.filter, binning: block.binning }, rise.frames, state.autoFocus.focusedAt)
		if (baseline !== undefined && current !== undefined && current > baseline * (1 + rise.percent / 100)) return { filter, reason: `The HFD rose ${Math.round((current / baseline - 1) * 100)} %, from ${baseline.toFixed(2)} to ${current.toFixed(2)} px` }
	}

	return undefined
}

// Key of the attempts of a step.
function attemptKey(action: SequencerAction) {
	return 'targetId' in action && action.targetId !== undefined ? `${action.kind}:${action.targetId}` : action.kind
}

// Whether a start step applies to a plan and its equipment; the wait applies while its instant is ahead.
function startStepApplies(plan: SequencerPlan, facts: SequencerFacts, step: (typeof START_STEPS)[number]) {
	const { start } = plan
	const { equipment } = facts
	switch (step) {
		case 'cool':
			return start.cool && equipment.cooler
		case 'waitUntil':
			return facts.startAt !== undefined && facts.startAt > facts.now
		case 'openDome':
			return start.openDome && equipment.dome
		case 'unpark':
			return start.unpark
		case 'enableSlaving':
			return start.domeSlaving && equipment.dome
		case 'openCover':
			return start.openCover && equipment.cover
		case 'enableCompensation':
			return start.temperatureCompensation && equipment.focuser && equipment.compensation
	}
}

// Whether an end step applies to a run as it ends.
function endStepApplies(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts, step: (typeof END_STEPS)[number], mode: SequencerEndMode) {
	if (mode === 'safe' && !SAFE_END_STEPS.has(step)) return false
	const { end } = plan
	const { equipment } = facts
	switch (step) {
		case 'stopGuiding':
			return facts.guiding === 'guiding' || facts.guiding === 'lost'
		case 'park':
			return end.park
		case 'disableFollowers':
			return state.followers.slaving || state.followers.compensation
		case 'closeDome':
			return end.closeDome && equipment.dome
		case 'matchedFlats':
			return end.matchedFlats && equipment.panel && Object.values(state.targets).some((target) => target.frames > 0)
		case 'closeCover':
			return end.closeCover && equipment.cover
		case 'warm':
			return end.warm && equipment.cooler
	}
}

// Decides what a run does next. Pure: the same plan, state, and facts always give the same action.
export function decide(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts): SequencerAction {
	const { now } = facts

	if (facts.revoked) return { kind: 'endRun', state: 'endedBySafety', reason: 'Safety shut the observatory down' }
	if (facts.stop && !facts.stop.runEnd) return { kind: 'endRun', state: 'stopped', reason: 'Stopped by the operator, without the end: the observatory was left as it was' }
	if (state.phase === 'ending' || state.ending) return decideEnd(plan, state, facts)
	if (facts.stop) return { kind: 'beginEnd', state: 'stopped', mode: 'full', reason: 'Stopped by the operator, then the end ran' }
	if (state.pendingEnd) return { kind: 'beginEnd', ...state.pendingEnd }

	// A lost device is waited for, bounded, wherever the run stands before its end.
	if (facts.lostDevices.length > 0) {
		const since = state.lostSince ?? now
		const limit = since + plan.policies.deviceLossWaitMinutes * 60_000
		if (now >= limit) return { kind: 'beginEnd', state: 'failed', mode: 'safe', reason: `${facts.lostDevices.join(', ')} did not come back` }
		return { kind: 'wait', until: limit, on: 'deviceBack', reason: `Waiting for ${facts.lostDevices.join(', ')} to come back` }
	}

	if (state.phase === 'starting') {
		for (let index = state.step; index < START_STEPS.length; index++) {
			const step = START_STEPS[index]
			if (!startStepApplies(plan, facts, step)) continue
			if (step === 'waitUntil') return { kind: 'wait', until: facts.startAt!, on: 'start', reason: 'Waiting for the start of the night' }
			return { kind: step }
		}
	}

	return decideTarget(plan, state, facts)
}

// Decides the next step of the end, or the end of the run once none is left.
function decideEnd(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts): SequencerAction {
	const ending = state.ending ?? state.pendingEnd ?? { state: 'completed', mode: 'full' }

	for (let index = state.phase === 'ending' ? state.step : 0; index < END_STEPS.length; index++) {
		const step = END_STEPS[index]
		if (endStepApplies(plan, state, facts, step, ending.mode)) return { kind: step }
	}

	return { kind: 'endRun', state: ending.state, reason: ending.reason }
}

// Decides the next step at the current target, or moves to the next one, or begins the end once none is left.
function decideTarget(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts): SequencerAction {
	const { now } = facts
	const targets = enabledTargets(plan)
	const target = targets[state.targetIndex]
	if (!target) return { kind: 'beginEnd', state: 'completed', mode: 'full' }

	const targetId = target.id
	if (state.leave) return { kind: 'leaveTarget', targetId, ...state.leave }
	if (targetComplete(target, state.acquired)) return { kind: 'leaveTarget', targetId, outcome: 'completed', reason: 'Every block reached its count' }

	const window = facts.windows[targetId]
	if (!window || window.end <= now) return { kind: 'leaveTarget', targetId, outcome: 'windowClosed', reason: window ? 'Its window closed' : 'It has no window tonight' }
	if (now < window.start) return { kind: 'wait', until: window.start, on: 'window', reason: `Waiting for the window of ${target.name}` }
	if (facts.mountStoppedAtLimit) return { kind: 'beginEnd', state: 'failed', mode: 'safe', reason: 'The mount was stopped at its limit' }

	const next = nextBlock(target, state.acquired, state.cursor)!
	const { block } = next

	for (let index = state.arrival; index < ARRIVAL_STEPS.length; index++) {
		const step = ARRIVAL_STEPS[index]

		switch (step) {
			case 'stopGuiding':
				if (facts.guiding === 'guiding' || facts.guiding === 'lost') return { kind: 'stopGuiding', targetId }
				break
			case 'slew':
				return { kind: 'slew', targetId }
			case 'center':
				if (target.onArrival.center) return { kind: 'center', targetId }
				break
			case 'startGuiding':
				if (target.onArrival.startGuiding) return { kind: 'startGuiding', targetId }
				break
			case 'autoFocus':
				if (target.onArrival.autoFocus && facts.equipment.focuser) return { kind: 'autoFocus', targetId, filter: facts.equipment.focusOffsets ? plan.settings.autoFocus.focusFilter : block.filter, reason: 'Arrival at the target' }
				break
		}
	}

	return decideFrame(plan, state, facts, target, block, next.turn)
}

// Decides what comes before the next frame of a target, in the order of precedence, or the frame itself.
function decideFrame(plan: SequencerPlan, state: SequencerRunState, facts: SequencerFacts, target: SequencerTarget, block: SequencerBlock, turn: number): SequencerAction {
	const { now } = facts
	const { triggers } = plan
	const targetId = target.id
	const window = facts.windows[targetId]!
	const frame = (block.exposure + frameOverhead(state)) * 1000

	if (now + frame > window.end) return { kind: 'leaveTarget', targetId, outcome: 'windowClosed', reason: 'The next frame would end after its window' }

	if (triggers.meridianFlip && facts.flip) {
		const flip = facts.flip

		if (flip.status === 'eligible') return { kind: 'flip', targetId }
		if (flip.status === 'settling') return { kind: 'wait', until: now + FLIP_SETTLE_WAIT, on: 'flipWindow', reason: 'Waiting for the mount to settle before deciding the flip' }
		if (flip.status === 'impossible') return { kind: 'leaveTarget', targetId, outcome: 'flipImpossible', reason: flip.reason }

		if (flip.status === 'notDue') {
			// No frame starts that would carry the mount past its limit or the flip past its window.
			const deadlines = [flip.windowClosesAt, flip.limitAt].filter((instant) => instant !== undefined)
			const deadline = deadlines.length > 0 ? Math.min(...deadlines) : undefined
			if (deadline !== undefined && now + frame + FLIP_DURATION_SECONDS * 1000 > deadline) {
				if (flip.windowOpensAt === undefined || flip.windowOpensAt >= deadline) return { kind: 'leaveTarget', targetId, outcome: 'flipImpossible', reason: 'No frame fits before the mount would pass its limit' }
				return { kind: 'wait', until: flip.windowOpensAt, on: 'flipWindow', reason: 'Waiting for the flip window: the next frame would end too close to the limit' }
			}
		}
	}

	if (triggers.restoreGuiding && state.guidingExpected && facts.guiding !== 'guiding') return { kind: 'restoreGuiding', targetId }

	if (block.filter !== undefined && facts.equipment.wheel && !sameFilter(facts.filter, block.filter)) return { kind: 'changeFilter', targetId, filter: block.filter }

	// Without focus offsets, a filter whose focus the run learned is put back at it after a filter change, corrected by the
	// coefficient of the setup for the temperature since.
	if (block.filter !== undefined && !facts.equipment.focusOffsets && state.positionedFor !== filterKey(block.filter)) {
		const learned = state.autoFocus.filters[filterKey(block.filter)]

		if (learned?.position !== undefined) {
			const { coefficient } = facts.equipment
			const drift = coefficient !== undefined && facts.temperature !== undefined && learned.temperature !== undefined ? coefficient * (facts.temperature - learned.temperature) : 0
			return { kind: 'moveFocuser', targetId, filter: block.filter, position: Math.round(learned.position + drift) }
		}
	}

	const focus = autoFocusDue(plan, state, facts, block)
	if (focus) return { kind: 'autoFocus', targetId, ...focus }

	if (triggers.dither && state.lastLight === targetId && state.framesSinceDither >= plan.settings.dither.everyFrames) return { kind: 'dither', targetId }

	return { kind: 'capture', targetId, blockId: block.id, turn }
}

// What apply reads besides the outcome: the instant the outcome is applied, the temperature then, and the instant the
// action began (Unix ms), which counts its time toward its kind; absent counts none.
export interface SequencerApplyFacts extends Pick<SequencerFacts, 'now' | 'temperature'> {
	readonly startedAt?: number
}

// Returns the state an outcome of an action leaves.
export function apply(plan: SequencerPlan, state: SequencerRunState, action: SequencerAction, outcome: SequencerOutcome, facts: SequencerApplyFacts): SequencerRunState {
	const { now } = facts
	const spent = facts.startedAt === undefined ? 0 : Math.max(0, now - facts.startedAt)
	const durations = spent > 0 ? { ...state.durations, [action.kind]: (state.durations[action.kind] ?? 0) + spent } : state.durations
	// Any decision but a wait for a lost device means it is back.
	const base: SequencerRunState = action.kind === 'wait' && action.on === 'deviceBack' ? { ...state, durations, lostSince: state.lostSince ?? now } : { ...state, durations, lostSince: undefined }
	const targets = enabledTargets(plan)
	const target = targets[state.targetIndex]

	if (!outcome.ok) return failed(plan, base, action, outcome, now, target)

	const key = attemptKey(action)
	const { [key]: _, ...attempts } = base.attempts
	const opens = OPENS[action.kind]
	const undoes = UNDOES[action.kind]
	const opened = opens && !base.opened.includes(opens) ? [...base.opened, opens] : undoes ? base.opened.filter((each) => each !== undoes) : base.opened
	const next: SequencerRunState = { ...base, attempts, opened }

	switch (action.kind) {
		case 'wait':
			return next
		case 'cool':
		case 'openDome':
		case 'unpark':
		case 'openCover':
			return startStep(next, action.kind)
		case 'enableSlaving':
			return { ...startStep(next, action.kind), followers: { ...next.followers, slaving: true } }
		case 'enableCompensation':
			return { ...startStep(next, action.kind), followers: { ...next.followers, compensation: true } }
		case 'stopGuiding':
			return next.phase === 'ending' ? endStep(next, 'stopGuiding') : { ...arrivalStep(next, 'stopGuiding'), guidingExpected: false }
		case 'slew':
			return { ...arrivalStep(next, 'slew'), positionedFor: undefined }
		case 'center':
			return arrivalStep(next, 'center')
		case 'startGuiding':
			return { ...arrivalStep(next, 'startGuiding'), guidingExpected: true }
		case 'restoreGuiding':
			return next
		case 'changeFilter':
			return { ...next, positionedFor: undefined }
		case 'moveFocuser':
			return { ...next, positionedFor: filterKey(action.filter) }
		case 'autoFocus':
			return focused(plan, next, action, outcome.focus, now, facts.temperature)
		case 'dither':
			return { ...next, framesSinceDither: 0, dithers: next.dithers + 1 }
		case 'flip':
			if (outcome.declined) return next
			return { ...next, flips: next.flips + 1, autoFocus: outcome.refocused ? { ...next.autoFocus, at: now, temperature: facts.temperature, frames: 0, afterFlip: false } : { ...next.autoFocus, afterFlip: plan.triggers.autoFocus.afterFlip } }
		case 'capture':
			return captured(plan, next, action, outcome.seconds, now, facts.temperature)
		case 'leaveTarget':
			return left(plan, next, action)
		case 'park':
		case 'disableFollowers':
		case 'closeDome':
		case 'matchedFlats':
		case 'closeCover':
		case 'warm':
			return { ...endStep(next, action.kind), ...(action.kind === 'disableFollowers' && { followers: { slaving: false, compensation: false } }) }
		case 'beginEnd':
			return { ...next, phase: 'ending', step: 0, pendingEnd: undefined, ending: { state: action.state, mode: action.mode, reason: action.reason } }
		case 'endRun':
			return { ...next, phase: 'ended', targets: stoppedTargets(next, targets[next.targetIndex]?.id) }
	}
}

// State once a start step succeeded: the next one is considered.
function startStep(state: SequencerRunState, step: (typeof START_STEPS)[number]): SequencerRunState {
	return { ...state, step: START_STEPS.indexOf(step) + 1 }
}

// State once an end step ended, whether it succeeded or not: the next one is considered.
function endStep(state: SequencerRunState, step: (typeof END_STEPS)[number]): SequencerRunState {
	return { ...state, step: END_STEPS.indexOf(step) + 1 }
}

// State once an arrival step succeeded: the run is at the target, and the next one is considered.
function arrivalStep(state: SequencerRunState, step: (typeof ARRIVAL_STEPS)[number]): SequencerRunState {
	return { ...state, phase: 'targets', arrival: ARRIVAL_STEPS.indexOf(step) + 1 }
}

// State once an Auto Focus ended, completed or not: its criteria count from now, and without focus offsets the filter it
// focused through remembers where.
function focused(plan: SequencerPlan, state: SequencerRunState, action: Extract<SequencerAction, { kind: 'autoFocus' }>, focus: { readonly position?: number; readonly temperature?: number } | undefined, now: number, temperature: number | undefined): SequencerRunState {
	const arrival = state.arrival === ARRIVAL_STEPS.indexOf('autoFocus') ? arrivalStep(state, 'autoFocus') : { ...state, phase: 'targets' as const }
	const measured = focus?.temperature ?? temperature
	const perFilter = action.filter !== undefined && plan.triggers.autoFocus.firstUseOfEachFilter
	const filters = perFilter ? { ...state.autoFocus.filters, [filterKey(action.filter)]: { position: focus?.position, temperature: measured, at: now } } : state.autoFocus.filters

	return {
		...arrival,
		autoFocusRuns: state.autoFocusRuns + 1,
		autoFocus: { at: now, temperature: measured, frames: 0, focusedAt: now, afterFlip: false, filters },
		positionedFor: perFilter && focus?.position !== undefined ? filterKey(action.filter) : state.positionedFor,
	}
}

// Light frames a target got in a run, and its frames and exposure seconds per filter name ("" without a filter).
export interface SequencerTargetTally {
	readonly outcome: SequencerTargetOutcome
	readonly frames: number
	readonly filters: Readonly<Record<string, { readonly frames: number; readonly seconds: number }>>
}

// Returns the tally of a target with one more light frame of a block (exposure in seconds), still pending unless it
// already ended.
function tallied(target: SequencerTargetTally | undefined, block: SequencerBlock | undefined): SequencerTargetTally {
	const key = block?.filter ?? ''
	const filters = target?.filters ?? {}
	const filter = filters[key] ?? { frames: 0, seconds: 0 }
	return { outcome: target?.outcome ?? 'pending', frames: (target?.frames ?? 0) + 1, filters: { ...filters, [key]: { frames: filter.frames + 1, seconds: filter.seconds + (block?.exposure ?? 0) } } }
}

// State once a frame was saved: its block, its turn, its target, and the counters of the triggers advance.
function captured(plan: SequencerPlan, state: SequencerRunState, action: Extract<SequencerAction, { kind: 'capture' }>, seconds: number | undefined, now: number, temperature: number | undefined): SequencerRunState {
	const block = plan.targets.flatMap((target) => target.blocks).find((each) => each.id === action.blockId)
	const overheads = seconds !== undefined && block ? [...state.overheads, Math.max(0, seconds - block.exposure)].slice(-OVERHEAD_SAMPLES) : state.overheads
	const target = state.targets[action.targetId]

	return {
		...state,
		phase: 'targets',
		arrival: ARRIVAL_STEPS.length,
		acquired: { ...state.acquired, [action.blockId]: (state.acquired[action.blockId] ?? 0) + 1 },
		cursor: { blockId: action.blockId, remaining: action.turn - 1 },
		framesSinceDither: state.framesSinceDither + 1,
		lastLight: action.targetId,
		autoFocus: { ...state.autoFocus, frames: state.autoFocus.frames + 1, at: state.autoFocus.at ?? now, temperature: state.autoFocus.temperature ?? temperature },
		targets: { ...state.targets, [action.targetId]: tallied(target, block) },
		overheads,
	}
}

// State once a target was left: its outcome is recorded, the next target comes, and the night ends when the plan says so
// after a failure.
function left(plan: SequencerPlan, state: SequencerRunState, action: Extract<SequencerAction, { kind: 'leaveTarget' }>): SequencerRunState {
	const previous = state.targets[action.targetId]
	const failure = action.outcome === 'failed' || action.outcome === 'flipImpossible'
	const endNight = failure && plan.policies.onTargetFailure === 'endNight'

	return {
		...state,
		phase: 'targets',
		targetIndex: state.targetIndex + 1,
		arrival: 0,
		cursor: undefined,
		framesSinceDither: 0,
		positionedFor: undefined,
		// Guiding is restored only for a target that started it.
		guidingExpected: false,
		leave: undefined,
		attempts: {},
		targets: { ...state.targets, [action.targetId]: { frames: previous?.frames ?? 0, filters: previous?.filters ?? {}, outcome: action.outcome } },
		...(endNight && { pendingEnd: { state: 'failed', mode: 'full', reason: `${plan.targets.find((target) => target.id === action.targetId)?.name ?? 'A target'} failed: ${action.reason}` } }),
	}
}

// Targets of a run as it ended: the current one, still pending, was stopped.
function stoppedTargets(state: SequencerRunState, currentId: string | undefined) {
	const current = currentId === undefined ? undefined : state.targets[currentId]
	return current && current.outcome === 'pending' && current.frames > 0 ? { ...state.targets, [currentId!]: { ...current, outcome: 'stopped' as const } } : state.targets
}

// State once an action failed: the failure is recorded, the step is tried again until its attempts are spent, and then
// what its failure means: a start that cannot complete ends the night safely; a target fails and is left; a failed Auto
// Focus or dither only warns; an end step is passed; a flip that cannot be made leaves the target, and one left in doubt
// ends the night safely.
function failed(plan: SequencerPlan, state: SequencerRunState, action: SequencerAction, outcome: Extract<SequencerOutcome, { ok: false }>, now: number, target: SequencerTarget | undefined): SequencerRunState {
	const key = attemptKey(action)
	const attempt = (state.attempts[key] ?? 0) + 1
	const failure: SequencerFailure = { ...('targetId' in action && action.targetId !== undefined && { targetId: action.targetId }), step: action.kind, attempt, reason: outcome.reason, ...(outcome.code !== undefined && { code: outcome.code }), at: now }
	const recorded: SequencerRunState = { ...state, failures: [...state.failures, failure], attempts: { ...state.attempts, [key]: attempt } }

	if (action.kind === 'flip') {
		if (outcome.flip === 'impossible') return { ...recorded, leave: { outcome: 'flipImpossible', reason: outcome.reason } }
		return { ...recorded, pendingEnd: { state: 'failed', mode: 'safe', reason: `The meridian flip left the mount in doubt: ${outcome.reason}` } }
	}

	if (state.phase === 'ending' || action.kind === 'beginEnd' || action.kind === 'endRun') return END_STEPS.includes(action.kind as (typeof END_STEPS)[number]) ? endStep(recorded, action.kind as (typeof END_STEPS)[number]) : recorded
	if (attempt < plan.policies.stepAttempts) return recorded

	switch (action.kind) {
		case 'cool':
		case 'openDome':
		case 'unpark':
		case 'enableSlaving':
		case 'openCover':
		case 'enableCompensation':
			return { ...recorded, pendingEnd: { state: 'failed', mode: 'safe', reason: `The start could not ${START_TEXT[action.kind]}: ${outcome.reason}` } }
		case 'autoFocus':
			return focused(plan, { ...recorded, autoFocusRuns: recorded.autoFocusRuns - 1, attempts: withoutKey(recorded.attempts, key) }, action, undefined, now, undefined)
		case 'dither':
			return { ...recorded, framesSinceDither: 0, attempts: withoutKey(recorded.attempts, key) }
		default:
			return target ? { ...recorded, leave: { outcome: 'failed', reason: outcome.reason } } : recorded
	}
}

// What each start step does, completing "The start could not …".
const START_TEXT: Readonly<Record<'cool' | 'openDome' | 'unpark' | 'enableSlaving' | 'openCover' | 'enableCompensation', string>> = {
	cool: 'cool the camera',
	openDome: 'open the dome',
	unpark: 'unpark the mount',
	enableSlaving: 'slave the dome',
	openCover: 'open the cover',
	enableCompensation: 'compensate the focus',
}

// Returns attempts without a key.
function withoutKey(attempts: Readonly<Record<string, number>>, key: string) {
	const { [key]: _, ...rest } = attempts
	return rest
}

// Returns the summary of a run from its state.
export function runSummary(plan: SequencerPlan, state: SequencerRunState): SequencerRunSummary {
	const targets = enabledTargets(plan).map((target) => {
		const tally = state.targets[target.id]
		const filters = Object.entries(tally?.filters ?? {}).map(([filter, { frames, seconds }]) => (filter === '' ? { frames, seconds } : { filter, frames, seconds }))
		return { targetId: target.id, name: target.name, outcome: tally?.outcome ?? 'pending', frames: tally?.frames ?? 0, seconds: filters.reduce((sum, each) => sum + each.seconds, 0), filters }
	})
	return { targets, failures: state.failures, frames: targets.reduce((sum, target) => sum + target.frames, 0), autoFocusRuns: state.autoFocusRuns, flips: state.flips, dithers: state.dithers, durations: state.durations, ...(state.opened.length > 0 && { left: state.opened }) }
}
