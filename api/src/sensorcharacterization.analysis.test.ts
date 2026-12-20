import { describe, expect, test } from 'bun:test'
import type { DigitalImage } from 'nebulosa/src/imaging/model/types'
import { AppDatabase } from './database'
import { lowConfidence, operatingPointKey } from './sensorcharacterization'
import { characterizeFiles, cropDigital, frameLevel, type SensorAnalysisRequest } from './sensorcharacterization.analysis'
import { acceptsLevel, ANALYSIS_SIDE, analysisArea, BIAS_FRAMES, flatOutcome, MAXIMUM_FLAT_EXPOSURE, characterizationPlan, flatLevels, nextFlatExposure, plannedFrames } from './sensorcharacterization.plan'
import { SensorCharacterizationStore } from './sensorcharacterization.store'

// Mulberry32: a small seeded generator, so the synthetic frames are the same on every run.
function random(seed: number) {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

// Standard normal deviate (Box–Muller).
function gaussian(next: () => number) {
	return Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())
}

// Poisson deviate: Knuth below 30, the normal approximation above.
function poisson(mean: number, next: () => number) {
	if (mean <= 0) return 0
	if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * gaussian(next)))
	const limit = Math.exp(-mean)
	let k = 0
	let p = next()
	while (p > limit) {
		k++
		p *= next()
	}
	return k
}

// Sensor of the synthetic frames: conversion gain (e⁻/DN), read noise (e⁻), bias (DN), and size.
const SENSOR = { conversion: 0.8, readNoise: 3, bias: 500, width: 256, height: 256 }

// Returns a 16-bit mono frame of a mean signal in electrons: shot noise, read noise, the bias, and the quantization.
function frame(electrons: number, next: () => number): DigitalImage {
	const { width, height } = SENSOR
	const raw = new Float32Array(width * height)
	for (let i = 0; i < raw.length; i++) raw[i] = Math.min(65535, Math.max(0, Math.round(SENSOR.bias + (poisson(electrons, next) + SENSOR.readNoise * gaussian(next)) / SENSOR.conversion)))
	return {
		sampleScale: 'digital',
		raw,
		digitalRange: [0, 65535],
		quantizationStep: 1,
		header: { SIMPLE: true, BITPIX: 16, NAXIS: 2, NAXIS1: width, NAXIS2: height },
		metadata: { width, height, channels: 1, stride: width, pixelCount: width * height, strideInBytes: width * 4, pixelSizeInBytes: 4, bitpix: 16, bayer: undefined },
	}
}

describe('plan', () => {
	test('twelve flat levels spaced geometrically from 5 % to 90 % of the full scale', () => {
		const levels = flatLevels()
		expect(levels).toHaveLength(12)
		expect(levels[0]).toBeCloseTo(0.05, 12)
		expect(levels.at(-1)).toBe(0.9)
		const ratio = levels[1] / levels[0]
		for (let i = 1; i < levels.length; i++) expect(levels[i] / levels[i - 1]).toBeCloseTo(ratio, 10)
	})

	test('counts the frames it keeps and takes the bias at the shortest exposure', () => {
		const plan = characterizationPlan(0.000032, false)
		expect(plan.bias).toEqual({ frames: BIAS_FRAMES, exposure: 0.000032 })
		expect(plannedFrames(plan)).toBe(16 + 12 * 4)
		expect(plannedFrames(characterizationPlan(undefined, true))).toBe(16 + 12 * 4 + 12)
		expect(characterizationPlan(0, false).bias.exposure).toBe(0.001)
	})

	test('the exposure search scales the observed levels and is forced by the camera range', () => {
		const search = { observations: [], target: 0.5, fullScale: 65535, bias: 500, exposureRange: [0.001, 100] as const }
		expect(nextFlatExposure(search)).toEqual({ status: 'expose', exposure: 0.1 })
		// 0.1 s gave 3000 DN above the bias: half of the full scale, 32267.5 DN above it, wants about 1.0756 s.
		const step = nextFlatExposure({ ...search, observations: [{ exposure: 0.1, level: 3000 }] })
		expect(step.status === 'expose' && step.exposure).toBeCloseTo(1.0756, 3)
		expect(nextFlatExposure({ ...search, exposureRange: [0.001, 0.5], observations: [{ exposure: 0.1, level: 3000 }] })).toEqual({ status: 'expose', exposure: 0.5, bound: 'maximum' })
		expect(nextFlatExposure({ ...search, target: 0.05, exposureRange: [0.5, 10], observations: [{ exposure: 1, level: 30000 }] })).toEqual({ status: 'expose', exposure: 0.5, bound: 'minimum' })
	})

	test('before a usable frame the search scales by ten from a dim or a clipped frame, until an end of the range told nothing', () => {
		const search = { observations: [], target: 0.05, fullScale: 65535, bias: 500, exposureRange: [0.001, 3600] as const }
		expect(nextFlatExposure({ ...search, last: { exposure: 0.1, outcome: 'dim' } })).toEqual({ status: 'expose', exposure: 1 })
		// Flats are never longer than MAXIMUM_FLAT_EXPOSURE, whatever the camera allows.
		expect(nextFlatExposure({ ...search, last: { exposure: 10, outcome: 'dim' } })).toEqual({ status: 'expose', exposure: MAXIMUM_FLAT_EXPOSURE })
		expect(nextFlatExposure({ ...search, last: { exposure: MAXIMUM_FLAT_EXPOSURE, outcome: 'dim' } })).toEqual({ status: 'unreachable' })
		expect(nextFlatExposure({ ...search, last: { exposure: 0.1, outcome: 'clipped' } }).status === 'expose' && nextFlatExposure({ ...search, last: { exposure: 0.1, outcome: 'clipped' } })).toMatchObject({ exposure: expect.closeTo(0.01, 10) })
		expect(nextFlatExposure({ ...search, last: { exposure: 0.001, outcome: 'clipped' } })).toEqual({ status: 'unreachable' })
	})

	test('once levels are fitted, a frame that told nothing is never asked again', () => {
		const search = { observations: [{ exposure: 1, level: 30000 }], target: 0.9, fullScale: 65535, bias: 500, exposureRange: [0.001, 100] as const }
		// The fit asks about 1.95 s; that exposure clipped, so the next one is shorter.
		const fitted = nextFlatExposure(search)
		expect(fitted.status === 'expose' && fitted.exposure).toBeCloseTo(1.9493, 3)
		expect(nextFlatExposure({ ...search, last: { exposure: 1.9493, outcome: 'clipped' } })).toMatchObject({ status: 'expose', exposure: expect.closeTo(1.9493 / 1.5, 3) })
	})

	test('a flat tells its exposure only above a noise floor and under the clip', () => {
		expect(flatOutcome(367.02, 367, 65535)).toBe('dim')
		expect(flatOutcome(367 + 0.006 * 65535, 367, 65535)).toBe('usable')
		expect(flatOutcome(0.98 * 65535, 367, 65535)).toBe('clipped')
	})

	test('the next level of a linear sensor gets its own exposure, never the one of the level before', () => {
		const levels = flatLevels()
		const observations: { exposure: number; level: number }[] = []
		const rate = 30_000
		const exposures: number[] = []

		for (const target of levels) {
			const search = { observations, target, fullScale: 65535, bias: 367, exposureRange: [0.001, 100] as const }
			const step = nextFlatExposure(search)
			if (step.status !== 'expose') throw new Error('unreachable')
			observations.push({ exposure: step.exposure, level: rate * step.exposure })
			if (observations.length > 1) expect(acceptsLevel(rate * step.exposure, search)).toBe(true)
			exposures.push(step.exposure)
		}

		for (let i = 2; i < exposures.length; i++) expect(exposures[i] / exposures[i - 1]).toBeGreaterThan(1.2)
	})

	test('the analysis reads an even square at the center, so a CFA keeps its phase', () => {
		expect(analysisArea(6248, 4176)).toEqual({ x: 2868, y: 1832, width: ANALYSIS_SIDE, height: ANALYSIS_SIDE })
		expect(analysisArea(301, 199)).toEqual({ x: 0, y: 0, width: 300, height: 198 })
	})
})

describe('analysis', () => {
	test('the level of a CFA frame is the mean of its brightest phase', () => {
		const image = frame(0, random(1))
		const bayered = { ...image, raw: image.raw.map((_, i) => (((i % SENSOR.width) & 1) === 0 && (Math.floor(i / SENSOR.width) & 1) === 0 ? 4000 : 1000)), metadata: { ...image.metadata, bayer: 'RGGB' as const } }
		expect(frameLevel(bayered)).toBe(4000)
		expect(cropDigital(image).metadata).toMatchObject({ width: 256, height: 256, stride: 256, pixelCount: 65536 })
	})

	test('characterizes synthetic frames of a known gain and read noise within 3 %', async () => {
		const next = random(42)
		const frames = new Map<string, DigitalImage>()
		const set = (name: string, electrons: number, count: number) =>
			Array.from({ length: count }, (_, i) => {
				const path = `${name}-${i}`
				frames.set(path, frame(electrons, next))
				return path
			})
		const full = (65535 - SENSOR.bias) * SENSOR.conversion
		const request: SensorAnalysisRequest = {
			operatingPoint: { gain: 100, offset: 50, binning: [1, 1] },
			bias: { exposure: 0.001, paths: set('bias', 0, 16) },
			flats: flatLevels(10, [0.05, 0.6]).map((fraction, level) => ({ exposure: (level + 1) * 0.1, paths: set(`flat${level}`, fraction * full, 2), darks: set(`dark${level}`, 0, 2) })),
			darks: [],
		}

		const result = await characterizeFiles(request, (path) => Promise.resolve(frames.get(path)!))
		const [plane] = result.planes
		expect(plane.plane).toBe('mono')
		expect(plane.gain?.conversion).toBeGreaterThan(SENSOR.conversion * 0.97)
		expect(plane.gain?.conversion).toBeLessThan(SENSOR.conversion * 1.03)
		expect(plane.readNoise.totalElectrons).toBeGreaterThan(SENSOR.readNoise * 0.97)
		expect(plane.readNoise.totalElectrons).toBeLessThan(SENSOR.readNoise * 1.03 + 0.3)
		expect(plane.bias.mean).toBeCloseTo(SENSOR.bias, 0)
		expect(lowConfidence(result)).toBe(false)
	}, 60_000)
})

test('the operating point leaves out the controls a camera does not have', () => {
	const camera = { gain: { min: 0, max: 600, value: 100, step: 1 }, offset: { min: 0, max: 0, value: 0, step: 1 }, frameFormats: [] }
	expect(operatingPointKey('cam', camera, { frameFormat: 'RAW16', binX: 2, binY: 2 }, { gain: 100, offset: 50 })).toEqual({ cameraId: 'cam', gain: 100, binX: 2, binY: 2 })
})

test('a characterization replaces the one of the same operating point, and absent controls match each other', () => {
	const database = AppDatabase.memory()
	database.db.query("INSERT INTO equipment (equipment_id, kind, name, archived, sort_order, revision, created_at, updated_at) VALUES ('cam', 'camera', 'Camera', 0, 0, 1, 1, 1)").run()
	const store = new SensorCharacterizationStore(database)
	const result = { operatingPoint: {}, planes: [], acquisition: { width: 1, height: 1, roi: { left: 0, top: 0, right: 1, bottom: 1 }, biasFrames: 2, flatLevels: 2, darkLevels: 0, temperatures: undefined }, diagnostics: [] } as never
	const point = { cameraId: 'cam', gain: 100, binX: 1, binY: 1 }
	const first = store.save(point, result, -10, 1)
	const other = store.save({ ...point, gain: 200 }, result, undefined, 2)
	const again = store.save(point, result, -9.5, 3)
	expect(store.list('cam').map((record) => record.characterizationId)).toEqual([again.characterizationId, other.characterizationId])
	expect(store.find(point)).toMatchObject({ temperature: -9.5, measuredAt: 3 })
	expect(store.find({ ...point, offset: 0 })).toBeUndefined()
	expect(store.remove(first.characterizationId)).toBeUndefined()
	expect(store.remove(other.characterizationId)?.gain).toBe(200)
	database.db.query("DELETE FROM equipment WHERE equipment_id = 'cam'").run()
	expect(store.list('cam')).toEqual([])
})
