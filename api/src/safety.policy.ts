// Pure decisions of Safety (safety.ts): what each safety source of an armed observatory reads, how they combine into one
// reading of the observatory, fail-closed, and how that reading moves the observatory between safe, unsafe, and back,
// with a debounce before acting and a dwell before calling the sky safe again. Nothing here reads a device or a clock;
// instants are Unix milliseconds, and delays, ages, and periods seconds.

// What a safety source reads now, checked in this order:
// - unavailable: absent from its connection, or not connected;
// - unjudged: connected, but publishing no judgement;
// - stale: it has a liveness signal and its last report is older than its staleness bound, or it never reported;
// - unsafe: its judgement is not Ok;
// - safe: otherwise.
export type SafetySourceReading = 'safe' | 'unsafe' | 'unjudged' | 'stale' | 'unavailable'

// Facts of one safety source at one instant.
export interface SafetySourceFacts {
	// Whether the device is present on its connection.
	readonly present: boolean
	// Whether it is connected.
	readonly connected: boolean
	// Whether it publishes a judgement now.
	readonly hasSafety: boolean
	// Whether its judgement is Ok.
	readonly safe: boolean
	// Seconds since its last report; undefined when it never reported. Ignored without staleAfter.
	readonly age?: number
	// Staleness bound, seconds; absent for a source without liveness, such as a plain SAFETY_STATUS, which is sent only
	// when it changes.
	readonly staleAfter?: number
}

// Number of update periods of a weather station after which its readings are stale: two missed reports are tolerated.
const STALE_PERIODS = 3

// Shortest staleness bound of a weather station, seconds, so a driver that reads its sensors every few seconds does not
// read stale on one late report.
const STALE_FLOOR = 60

// Staleness bound of a weather station whose update period is unknown or 0 (periodic updates disabled), seconds.
const STALE_FALLBACK = 300

// Returns what a safety source reads from its facts.
export function readSafetySource({ present, connected, hasSafety, safe, age, staleAfter }: SafetySourceFacts): SafetySourceReading {
	if (!present || !connected) return 'unavailable'
	if (!hasSafety) return 'unjudged'
	if (staleAfter !== undefined && (age === undefined || age > staleAfter)) return 'stale'
	return safe ? 'safe' : 'unsafe'
}

// Returns whether an observatory reads safe: only with at least one source, and every source reading safe.
export function combinedSafe(readings: readonly SafetySourceReading[]) {
	return readings.length > 0 && readings.every((reading) => reading === 'safe')
}

// Returns the staleness bound of a weather station, seconds, from the period its driver re-reads its sensors, seconds,
// undefined when unknown: three periods, at least a minute, or five minutes when the period is unknown or 0.
export function weatherStaleAfter(updatePeriod: number | undefined) {
	return updatePeriod !== undefined && updatePeriod > 0 ? Math.max(STALE_PERIODS * updatePeriod, STALE_FLOOR) : STALE_FALLBACK
}

// State of an armed observatory:
// - safe: its sources read safe, and have for at least the safe delay since the last unsafe episode;
// - unsafePending: a source reads anything but safe, for less than the unsafe delay;
// - unsafe: the unsafe delay elapsed and the shutdown was started for this episode;
// - recovering: every source reads safe again after an unsafe episode, for less than the safe delay.
export type SafetyState = 'safe' | 'unsafePending' | 'unsafe' | 'recovering'
// Delays of the evaluation, in seconds.
export interface SafetyTiming {
	// Time the observatory must read unsafe before the shutdown starts, the debounce of a passing cloud; 0 acts at once.
	readonly unsafeDelay: number
	// Time the observatory must read safe after an unsafe episode before the state is safe again; 0 is safe at once.
	readonly safeDelay: number
}

// What the evaluation remembers between readings.
export interface SafetyMemory {
	// Current state.
	readonly state: SafetyState
	// Instant the current state was entered, Unix milliseconds.
	readonly since: number
	// Number of unsafe episodes whose shutdown started, from 0.
	readonly episode: number
	// State an unsafePending returns to when the observatory reads safe before the unsafe delay: safe, or recovering when the
	// pending began while recovering, so a short unsafe reading never cuts the dwell short. Absent in other states.
	readonly resume?: 'safe' | 'recovering'
}

// Outcome of one evaluation.
export interface SafetyEvaluation {
	// Memory after the reading.
	readonly memory: SafetyMemory
	// Whether this reading started a new unsafe episode, whose shutdown must run now.
	readonly shutdown: boolean
}

// Returns the memory of an observatory armed at now: safe when it reads safe, otherwise waiting the unsafe delay.
export function armedSafety(safe: boolean, now: number): SafetyMemory {
	return safe ? { state: 'safe', since: now, episode: 0 } : { state: 'unsafePending', since: now, episode: 0, resume: 'safe' }
}

// Advances the memory with a reading of the observatory at now. safe is the combined reading of its sources (combinedSafe),
// so a source unavailable, unjudged, or stale reads unsafe. Readings come in time order.
export function evaluateSafety(memory: SafetyMemory, safe: boolean, timing: SafetyTiming, now: number): SafetyEvaluation {
	const elapsed = (now - memory.since) / 1000

	switch (memory.state) {
		case 'safe':
			return safe ? unchanged(memory) : { memory: { state: 'unsafePending', since: now, episode: memory.episode, resume: 'safe' }, shutdown: false }
		case 'unsafePending':
			if (safe) return moved(memory, memory.resume ?? 'safe', now)
			if (elapsed >= timing.unsafeDelay) return { memory: { state: 'unsafe', since: now, episode: memory.episode + 1 }, shutdown: true }
			return unchanged(memory)
		case 'unsafe':
			return safe ? moved(memory, 'recovering', now) : unchanged(memory)
		case 'recovering':
			// Unsafe again while recovering starts a new debounce, so a new episode shuts down again whatever was reopened;
			// a reading safe again before it elapses recovers from the start.
			if (!safe) return { memory: { state: 'unsafePending', since: now, episode: memory.episode, resume: 'recovering' }, shutdown: false }
			return elapsed >= timing.safeDelay ? moved(memory, 'safe', now) : unchanged(memory)
	}
}

// Returns the evaluation that keeps the memory.
function unchanged(memory: SafetyMemory): SafetyEvaluation {
	return { memory, shutdown: false }
}

// Returns the evaluation that enters a state at now, keeping the episode.
function moved(memory: SafetyMemory, state: SafetyState, now: number): SafetyEvaluation {
	return { memory: { state, since: now, episode: memory.episode }, shutdown: false }
}
