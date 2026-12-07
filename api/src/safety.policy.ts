// Pure decisions of Safety (safety.ts): how the readings of a safety monitor move an armed observatory between safe,
// unsafe, and back, with a debounce before acting and a dwell before calling the sky safe again. Nothing here reads a
// device or a clock; instants are Unix milliseconds and delays seconds.

// State of an armed observatory:
// - safe: the monitor reads safe, and has for at least the safe delay since the last unsafe episode;
// - unsafePending: the monitor reads unsafe, or is unavailable, for less than the unsafe delay;
// - unsafe: the unsafe delay elapsed and the shutdown was started for this episode;
// - recovering: the monitor reads safe again after an unsafe episode, for less than the safe delay.
export type SafetyState = 'safe' | 'unsafePending' | 'unsafe' | 'recovering'

// Delays of the evaluation, in seconds.
export interface SafetyTiming {
	// Time the monitor must read unsafe before the shutdown starts, the debounce of a passing cloud; 0 acts at once.
	readonly unsafeDelay: number
	// Time the monitor must read safe after an unsafe episode before the state is safe again; 0 is safe at once.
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
	// State an unsafePending returns to when the monitor reads safe before the unsafe delay: safe, or recovering when the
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

// Returns the memory of an observatory armed at now: safe when the monitor reads safe, otherwise waiting the unsafe delay.
export function armedSafety(safe: boolean, now: number): SafetyMemory {
	return safe ? { state: 'safe', since: now, episode: 0 } : { state: 'unsafePending', since: now, episode: 0, resume: 'safe' }
}

// Advances the memory with a reading of the monitor at now. safe is true only for a connected monitor reporting an
// explicit safe status: an unavailable monitor reads unsafe. Readings come in time order.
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
