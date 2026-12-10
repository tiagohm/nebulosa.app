import { expect, test } from 'bun:test'
import { armedSafety, combinedSafe, evaluateSafety, readSafetySource, type SafetyMemory, type SafetySourceFacts, weatherStaleAfter } from './safety.policy'

const TIMING = { unsafeDelay: 30, safeDelay: 600 }

// Feeds readings at instants in seconds and returns the states and the shutdowns started.
function run(memory: SafetyMemory, readings: readonly (readonly [seconds: number, safe: boolean])[]) {
	const states: string[] = []
	let shutdowns = 0

	for (const [seconds, safe] of readings) {
		const evaluation = evaluateSafety(memory, safe, TIMING, seconds * 1000)
		memory = evaluation.memory
		states.push(memory.state)
		if (evaluation.shutdown) shutdowns++
	}

	return { memory, states, shutdowns }
}

test('an unsafe reading starts the shutdown only once the unsafe delay elapsed, once per episode', () => {
	const { states, shutdowns, memory } = run(armedSafety(true, 0), [
		[10, false],
		[39, false],
		[40, false],
		[41, false],
		[100, false],
	])
	expect(states).toEqual(['unsafePending', 'unsafePending', 'unsafe', 'unsafe', 'unsafe'])
	expect(shutdowns).toBe(1)
	expect(memory.episode).toBe(1)
})

test('a passing unsafe reading shorter than the delay never shuts down', () => {
	const { states, shutdowns } = run(armedSafety(true, 0), [
		[10, false],
		[20, true],
		[25, false],
		[50, true],
	])
	expect(states).toEqual(['unsafePending', 'safe', 'unsafePending', 'safe'])
	expect(shutdowns).toBe(0)
})

test('safe again recovers for the safe delay, and an unsafe reading meanwhile restarts both', () => {
	const unsafe = run(armedSafety(false, 0), [[30, false]])
	expect(unsafe.shutdowns).toBe(1)

	const { states, shutdowns } = run(unsafe.memory, [
		[100, true],
		[400, true],
		[410, false],
		[420, true],
		[1019, true],
		[1020, true],
	])
	expect(states).toEqual(['recovering', 'recovering', 'unsafePending', 'recovering', 'recovering', 'safe'])
	expect(shutdowns).toBe(0)

	const again = run(unsafe.memory, [
		[100, true],
		[200, false],
		[230, false],
	])
	expect(again.states).toEqual(['recovering', 'unsafePending', 'unsafe'])
	expect(again.shutdowns).toBe(1)
	expect(again.memory.episode).toBe(2)
})

test('an observatory armed unsafe, or with an unavailable monitor, shuts down after the delay', () => {
	expect(armedSafety(false, 0)).toEqual({ state: 'unsafePending', since: 0, episode: 0, resume: 'safe' })
	expect(
		run(armedSafety(false, 0), [
			[29, false],
			[30, false],
		]).states,
	).toEqual(['unsafePending', 'unsafe'])
	expect(evaluateSafety(armedSafety(false, 0), false, { unsafeDelay: 0, safeDelay: 0 }, 0).shutdown).toBeTrue()
})

test('a source reads unavailable, unjudged, stale, unsafe, then safe, in that order', () => {
	const judging: SafetySourceFacts = { present: true, connected: true, hasSafety: true, safe: true }
	expect(readSafetySource({ ...judging, present: false })).toBe('unavailable')
	expect(readSafetySource({ ...judging, connected: false, hasSafety: false })).toBe('unavailable')
	expect(readSafetySource({ ...judging, hasSafety: false, age: 1000, staleAfter: 60 })).toBe('unjudged')
	expect(readSafetySource({ ...judging, safe: false, age: 61, staleAfter: 60 })).toBe('stale')
	expect(readSafetySource({ ...judging, staleAfter: 60 })).toBe('stale')
	expect(readSafetySource({ ...judging, safe: false, age: 60, staleAfter: 60 })).toBe('unsafe')
	expect(readSafetySource({ ...judging, age: 60, staleAfter: 60 })).toBe('safe')
	// Without liveness, no age makes a source stale.
	expect(readSafetySource(judging)).toBe('safe')
	expect(readSafetySource({ ...judging, age: 1e6 })).toBe('safe')
})

test('the observatory reads safe only with a source and every source safe', () => {
	expect(combinedSafe([])).toBeFalse()
	expect(combinedSafe(['safe', 'stale'])).toBeFalse()
	expect(combinedSafe(['unjudged'])).toBeFalse()
	expect(combinedSafe(['safe', 'safe'])).toBeTrue()
})

test('a weather station is stale after three update periods, at least a minute, or five minutes without a period', () => {
	expect(weatherStaleAfter(60)).toBe(180)
	expect(weatherStaleAfter(5)).toBe(60)
	expect(weatherStaleAfter(0)).toBe(300)
	expect(weatherStaleAfter(undefined)).toBe(300)
})
