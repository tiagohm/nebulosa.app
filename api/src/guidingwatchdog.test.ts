import { describe, expect, test } from 'bun:test'
import type { GuidingTelemetrySample } from './guiding'
import { evaluateGuidingWatchdog, type GuidingWatchdogContext, guideStarMassReference, MASS_REFERENCE_FRAMES } from './guidingwatchdog'

const NONE = { duration: 0, limited: false }

let cursor = 0

// A guide step at time (seconds after 0) with an RA error in pixels, or a lost frame.
function sample(time: number, raDistance: number, patch: Partial<GuidingTelemetrySample> = {}): GuidingTelemetrySample {
	cursor++
	return { cursor, frameId: cursor, timestamp: time * 1000, lost: false, calibrationGeneration: 1, phase: 'guiding', dx: raDistance, dy: 0, raDistance, decDistance: 0, ra: NONE, dec: NONE, snr: 20, mass: 1000, hfd: 3, ...patch }
}

// Steps every second from start to end (seconds), with the same error.
function steps(start: number, end: number, raDistance: number, patch: Partial<GuidingTelemetrySample> = {}) {
	return Array.from({ length: end - start + 1 }, (_, i) => sample(start + i, raDistance, patch))
}

const at = (now: number, since = 0, pixelScale = 1): GuidingWatchdogContext => ({ now: now * 1000, since: since * 1000, pixelScale })

describe('no data', () => {
	test('trips once no sample arrived for the threshold, lost frames counting as data', () => {
		const samples = steps(0, 10, 0.5)
		expect(evaluateGuidingWatchdog(samples, at(39), { noData: { seconds: 30 } }).criteria.noData).toEqual({ status: 'ok', value: 29 })
		expect(evaluateGuidingWatchdog(samples, at(40), { noData: { seconds: 30 } }).criteria.noData).toEqual({ status: 'tripped', value: 30, since: 10000 })
		const lost = [...samples, sample(35, 0, { lost: true })]
		expect(evaluateGuidingWatchdog(lost, at(40), { noData: { seconds: 30 } }).criteria.noData?.status).toBe('ok')
	})

	test('counts from the start of the run before any sample of it', () => {
		const samples = steps(0, 10, 0.5)
		expect(evaluateGuidingWatchdog(samples, at(100, 80), { noData: { seconds: 30 } }).criteria.noData).toEqual({ status: 'ok', value: 20 })
	})
})

describe('error', () => {
	test('trips only when every step was above the threshold for its duration', () => {
		const samples = [...steps(0, 10, 0.5), ...steps(11, 40, 3)]
		const thresholds = { error: { arcseconds: 2, seconds: 30 } }
		expect(evaluateGuidingWatchdog(samples, at(40), thresholds).criteria.error).toEqual({ status: 'ok', value: 3 })
		expect(evaluateGuidingWatchdog(samples, at(41), thresholds).criteria.error).toEqual({ status: 'tripped', value: 3, since: 11000 })
		// One step back within the threshold ends the episode.
		expect(evaluateGuidingWatchdog([...samples, sample(41, 1)], at(41), thresholds).criteria.error?.status).toBe('ok')
	})

	test('converts with the pixel scale and is unknown without it', () => {
		const samples = steps(0, 40, 1.5)
		expect(evaluateGuidingWatchdog(samples, at(40, 0, 2), { error: { arcseconds: 2, seconds: 30 } }).criteria.error).toEqual({ status: 'tripped', value: 3, since: 0 })
		expect(evaluateGuidingWatchdog(samples, { now: 40000, since: 0 }, { error: { arcseconds: 2, seconds: 30 } }).criteria.error).toEqual({ status: 'unknown', reason: 'noPixelScale' })
	})

	test('ignores settling and dithering steps', () => {
		const samples = [...steps(0, 30, 5, { phase: 'dithering' }), ...steps(31, 35, 0.5)]
		expect(evaluateGuidingWatchdog(samples, at(35), { error: { arcseconds: 2, seconds: 10 } }).criteria.error?.status).toBe('ok')
	})
})

describe('RMS', () => {
	test('trips above the threshold, once there are enough steps', () => {
		expect(evaluateGuidingWatchdog(steps(0, 8, 3), at(8), { rms: { arcseconds: 2 } }).criteria.rms).toEqual({ status: 'unknown', reason: 'fewFrames' })
		const rms = evaluateGuidingWatchdog(steps(0, 20, 3), at(20), { rms: { arcseconds: 2 } }).criteria.rms
		expect(rms).toMatchObject({ status: 'tripped', since: 20000 })
		expect(rms?.value).toBeCloseTo(3, 9)
		expect(evaluateGuidingWatchdog(steps(0, 20, 3), at(20), { rms: { arcseconds: 3 } }).criteria.rms?.status).toBe('ok')
	})

	test('keeps the beginning of an episode across evaluations, and a new episode begins after it cleared', () => {
		const samples = steps(0, 20, 3)
		const first = evaluateGuidingWatchdog(samples, at(20), { rms: { arcseconds: 2 } })
		const later = [...samples, sample(21, 3)]
		expect(evaluateGuidingWatchdog(later, at(21), { rms: { arcseconds: 2 } }, first).criteria.rms?.since).toBe(20000)
		expect(evaluateGuidingWatchdog(later, at(21), { rms: { arcseconds: 2 } }).criteria.rms?.since).toBe(21000)
	})
})

describe('star mass', () => {
	test('compares the latest steps with the median of the first ones of the run', () => {
		const reference = steps(0, MASS_REFERENCE_FRAMES - 1, 0.5)
		expect(evaluateGuidingWatchdog(reference.slice(0, -1), at(10), { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'unknown', reason: 'fewFrames' })
		const faint = [...reference, ...steps(10, 12, 0.5, { mass: 400 })]
		expect(evaluateGuidingWatchdog(faint, at(12), { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'tripped', value: 40, since: 12000 })
		// A single faint frame is not a drop.
		const one = [...reference, ...steps(10, 11, 0.5), sample(12, 0.5, { mass: 100 })]
		expect(evaluateGuidingWatchdog(one, at(12), { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'ok', value: 100 })
	})

	test('takes its reference again from a new run', () => {
		const samples = [...steps(0, 20, 0.5), ...steps(30, 45, 0.5, { mass: 400 })]
		expect(evaluateGuidingWatchdog(samples, at(45), { starMass: { percent: 50 } }).criteria.starMass?.status).toBe('tripped')
		expect(evaluateGuidingWatchdog(samples, at(45, 30), { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'ok', value: 100 })
	})

	test('a reference frozen for the run still judges a long run whose first steps the telemetry dropped', () => {
		const start = steps(0, 99, 0.5)
		const reference = guideStarMassReference(start, 0)
		expect(reference).toBe(1000)
		expect(guideStarMassReference(start.slice(0, MASS_REFERENCE_FRAMES - 1), 0)).toBeUndefined()
		// The bounded telemetry kept only the faint steps of a slow fade.
		const kept = steps(100, 2099, 0.5, { mass: 400 })
		expect(evaluateGuidingWatchdog(kept, at(2099), { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'ok', value: 100 })
		expect(evaluateGuidingWatchdog(kept, { ...at(2099), massReference: reference }, { starMass: { percent: 50 } }).criteria.starMass).toEqual({ status: 'tripped', value: 40, since: 2099000 })
	})
})

describe('lost frames', () => {
	test('trips at the percentage of the latest frames', () => {
		const samples = [...steps(0, 9, 0.5), ...steps(10, 14, 0, { lost: true })]
		expect(evaluateGuidingWatchdog(samples, at(14), { lostFrames: { percent: 50, frames: 20 } }).criteria.lostFrames).toEqual({ status: 'unknown', reason: 'fewFrames' })
		expect(evaluateGuidingWatchdog(samples, at(14), { lostFrames: { percent: 50, frames: 10 } }).criteria.lostFrames).toEqual({ status: 'tripped', value: 50, since: 14000 })
		expect(evaluateGuidingWatchdog(samples, at(14), { lostFrames: { percent: 60, frames: 10 } }).criteria.lostFrames).toEqual({ status: 'ok', value: 50 })
	})
})

test('watches only the criteria given and tells whether any tripped', () => {
	const samples = steps(0, 20, 3)
	const status = evaluateGuidingWatchdog(samples, at(20), { noData: { seconds: 30 }, rms: { arcseconds: 2 } })
	expect(Object.keys(status.criteria)).toEqual(['noData', 'rms'])
	expect(status.tripped).toBeTrue()
	expect(evaluateGuidingWatchdog(samples, at(20), { noData: { seconds: 30 } }).tripped).toBeFalse()
})
