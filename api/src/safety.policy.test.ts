import { expect, test } from 'bun:test'
import { armedSafety, evaluateSafety, type SafetyMemory } from './safety.policy'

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
