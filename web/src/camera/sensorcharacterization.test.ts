import { expect, test } from 'bun:test'
import type { SensorCharacterizationRecord } from 'api'
import {
	byOperatingPoint,
	deleteSensorResult,
	handleSensorCharacterizationEvent,
	nextSensorPoint,
	operatingPointText,
	repeatedSensorPoint,
	type SensorResultsState,
	sensorDiagnosticLines,
	sensorFigureNotes,
	sensorFigures,
	sensorOutcome,
	sensorPlanDuration,
	sensorPlanFrames,
	sensorPlanText,
	sensorPointColumn,
	sensorPreflight,
	sensorSummaryFigures,
} from './sensorcharacterization'

function record(patch: Partial<SensorCharacterizationRecord> = {}): SensorCharacterizationRecord {
	return {
		characterizationId: 'c1',
		cameraId: 'cam',
		gain: 100,
		offset: 50,
		readoutMode: 'RAW16',
		binX: 1,
		binY: 1,
		temperature: -10,
		measuredAt: 1,
		result: {
			operatingPoint: {},
			acquisition: {} as never,
			diagnostics: [],
			planes: [
				{
					plane: 'mono',
					bias: { mean: 500.4, drift: 0, sampleCount: 1 },
					gain: { system: 1.25, conversion: 0.8, intercept: 0, fit: {} as never, range: [0, 1] },
					readNoise: { digital: 3.9, totalElectrons: 3.1, sensorElectrons: 3.05, pairCount: 8, deviation: 0.1 },
					saturation: { signal: 50000, capacity: 40000, index: 11, method: 'unclippedLevel', confidence: 1 },
					dynamicRange: { practical: { ratio: 13000, stops: 13.7, decibels: 82 }, emva: { ratio: 1, stops: 0, decibels: 0 } },
					darkCurrent: { mean: 0.002, meanStandardError: 0.0001, meanFit: {} as never, temperature: -10.2 },
					linearity: {
						slope: 1,
						intercept: 0,
						minimum: -0.004,
						maximum: 0.006,
						rms: 0.003,
						error: 0.002,
						points: [
							{ input: 1, measured: 2500, predicted: 2500, error: 0 },
							{ input: 2, measured: 45000, predicted: 45000, error: 0 },
						],
						fit: {} as never,
					},
					photonTransfer: [],
				},
			],
		},
		...patch,
	}
}

test('the figures of a plane read the electronic read noise, the full well, and the linear span', () => {
	expect(sensorFigures(record())).toEqual([
		{ plane: 'mono', conversionGain: 0.8, readNoise: 3.05, readNoiseKind: 'sensor', readNoiseDigital: 3.9, bias: 500.4, fullWell: 40000, fullWellObserved: true, dynamicRange: 13.7, darkCurrent: 0.002, darkCurrentResolved: true, darkTemperature: -10.2, linearity: { error: 0.006, from: 0.05, to: 0.9 } },
	])
	// A saturation no frame reached is the bound of the digital range, never an observed full well.
	const bounded = record({ result: { ...record().result, planes: [{ ...record().result.planes[0], saturation: { signal: 65168, capacity: 49660, index: -1, method: 'digitalRange', confidence: 0.2 } }] } })
	expect(sensorFigures(bounded)[0]).toMatchObject({ fullWell: 49660, fullWellObserved: false })
	// A dark signal within its noise gives the bound the toolkit states, three standard errors, never the clamped mean.
	const unresolved = record({ result: { ...record().result, diagnostics: [{ severity: 'warning', code: 'darkCurrentUnresolved', message: 'Unresolved.', plane: 'mono' }] } })
	expect(sensorFigures(unresolved)[0].darkCurrent).toBeCloseTo(0.0003, 12)
	expect(sensorFigures(unresolved)[0].darkCurrentResolved).toBeFalse()
	const bare = record({ result: { ...record().result, planes: [{ ...record().result.planes[0], gain: undefined, readNoise: { digital: 4, pairCount: 8, deviation: 0 }, saturation: undefined, dynamicRange: undefined, darkCurrent: undefined, linearity: undefined }] } })
	expect(sensorFigures(bare)).toEqual([{ plane: 'mono', readNoiseKind: 'digital', readNoiseDigital: 4, bias: 500.4, fullWellObserved: false }])
})

test('the operating point in words leaves out what the camera has not, and the temperature, which is not part of it', () => {
	expect(operatingPointText(record())).toBe('Gain 100 · Offset 50 · RAW16 · 1×1')
	expect(operatingPointText({ binX: 2, binY: 2 })).toBe('2×2')
})

test('the qualifiers of the figures are said once: a bound full well, the linear span, the dark temperature, a total read noise', () => {
	const [mono] = sensorFigures(record())
	expect(sensorFigureNotes([mono])).toBe('Linearity is measured from 5% to 90% of saturation. Dark current at ≈ -10.2 °C.')
	expect(sensorFigureNotes([{ ...mono, fullWellObserved: false, readNoiseKind: 'total', linearity: undefined, darkCurrent: undefined }])).toBe(
		'≤ marks a bound: no frame reached saturation, so the full well is the charge at the limit of the digital range, which the well may fill below. Read noise includes the quantization, which could not be told apart from it.',
	)
	expect(sensorFigureNotes([{ ...mono, darkCurrentResolved: false, linearity: undefined }])).toBe('Dark current at ≈ -10.2 °C. A dark current after ≤ is a bound: its signal did not rise above the noise of the darks.')
	expect(sensorFigureNotes([{ plane: 'mono', readNoiseKind: 'sensor', readNoiseDigital: 1, bias: 1, fullWellObserved: false }])).toBeUndefined()
})

test('the preflight says what Start measures, with what light and darkness, how long, and the results it replaces', () => {
	const zero = { gain: 0, offset: 0 }
	expect(sensorPreflight({ points: [zero], shared: '1×1', light: 'panel', brightness: 255, cover: true, darkCurrent: false, equipment: 'ASI2600MM', replaces: [] })).toBe(
		'Start measures Gain 0 · Offset 0 · 1×1 with the flat panel at 255 behind the closed cover: 64 frames, about 10 to 30 min. The result is kept for ASI2600MM.',
	)
	expect(sensorPreflight({ points: [zero], shared: 'RAW16 · 1×1', light: 'manual', cover: true, temperature: -10, darkCurrent: true, equipment: 'ASI2600MM', replaces: [{ point: zero, measured: '2026-12-19 21:59' }] })).toBe(
		'Start cools the sensor to -10.0 °C, then measures Gain 0 · Offset 0 · RAW16 · 1×1 with your light source and the cover for the bias and darks: 76 frames, about 35 to 55 min plus cooling. The result is kept for ASI2600MM, replacing the one measured 2026-12-19 21:59.',
	)
	expect(sensorPreflight({ points: [zero], shared: '1×1', light: 'panel', cover: false, darkCurrent: false, replaces: [] })).toBe('Start measures Gain 0 · Offset 0 · 1×1 with the flat panel and your cap for the bias and darks: 64 frames, about 10 to 30 min.')
	const points = [zero, { gain: 100, offset: 0 }, { gain: 200, offset: 10 }]
	expect(sensorPreflight({ points, shared: '1×1', light: 'panel', brightness: 255, cover: true, darkCurrent: false, equipment: 'ASI2600MM', replaces: [{ point: zero, measured: 'yesterday' }] })).toBe(
		'Start measures 3 operating points at 1×1 in turn, Gain 0 · Offset 0, Gain 100 · Offset 0, and Gain 200 · Offset 10, with the flat panel at 255 behind the closed cover: 64 frames each, about 30 to 90 min. The results are kept for ASI2600MM, replacing those of Gain 0 · Offset 0.',
	)
})

test('the plan lists its frames and lasts longer with each point, and an ended session says what it kept', () => {
	expect(sensorPlanFrames(false)).toBe(64)
	expect(sensorPlanFrames(true)).toBe(76)
	expect(sensorPlanText(true)).toBe('16 bias frames, then 12 flat levels from 5% to 90% of the full scale, each with 2 flats and 2 darks at its exposure; finding the exposure of a level adds a few frames. The dark current adds 2 darks at each of 10, 30, 60, 120, 180, and 300 s.')
	expect(sensorPlanDuration(false, false, 2)).toBe('about 20 to 60 min')
	expect(sensorPlanDuration(true, true, 3)).toBe('about 1.8 to 2.8 h plus cooling')
	expect(sensorOutcome('completed', 'ASI2600MM', 1, 1)).toStartWith('Kept for ASI2600MM.')
	expect(sensorOutcome('completed', 'ASI2600MM', 3, 3)).toStartWith('Kept for ASI2600MM at 3 operating points.')
	expect(sensorOutcome('cancelled', 'ASI2600MM', 0, 2)).toBe('Nothing was kept, and the frames were deleted.')
	expect(sensorOutcome('failed', 'ASI2600MM', 1, 3)).toBe('Kept for ASI2600MM at 1 of 3 operating points; the frames of the point in progress were deleted.')
	expect(sensorOutcome('flats', 'ASI2600MM', 0, 1)).toBeUndefined()
})

test('a point added takes a tenth of the gain range above the last, and a repeated point is told', () => {
	expect(nextSensorPoint([{ gain: 0, offset: 50 }], { min: 0, max: 570 })).toEqual({ gain: 57, offset: 50 })
	expect(nextSensorPoint([{ gain: 560, offset: 50 }], { min: 0, max: 570 })).toEqual({ gain: 570, offset: 50 })
	expect(
		repeatedSensorPoint([
			{ gain: 0, offset: 0 },
			{ gain: 100, offset: 0 },
		]),
	).toBe(false)
	expect(
		repeatedSensorPoint([
			{ gain: 100, offset: 0 },
			{ gain: 100, offset: 0 },
		]),
	).toBe(true)
})

test('the table of results names a point by its gain alone unless the points differ in more', () => {
	expect(sensorPointColumn([record(), record({ gain: 200 })])).toEqual({ header: 'Gain', labels: ['100', '200'] })
	expect(sensorPointColumn([record(), record({ gain: 200, binX: 2, binY: 2 })])).toEqual({ header: 'Point', labels: ['Gain 100 · 1×1', 'Gain 200 · 2×2'] })
	expect([record({ gain: 200 }), record({ gain: 0 })].toSorted(byOperatingPoint).map((each) => each.gain)).toEqual([0, 200])
	// A color sensor shows the median of its planes, and a bound full well of any plane marks the row.
	const [mono] = record().result.planes
	const color = record({
		result: {
			...record().result,
			planes: [
				{ ...mono, plane: 'red', readNoise: { ...mono.readNoise, sensorElectrons: 3 } },
				{ ...mono, plane: 'green1', readNoise: { ...mono.readNoise, sensorElectrons: 2 } },
				{ ...mono, plane: 'blue', readNoise: { ...mono.readNoise, sensorElectrons: 1 }, saturation: { signal: 65168, capacity: 49660, index: -1, method: 'digitalRange', confidence: 0.2 } },
			],
		},
	})
	expect(sensorSummaryFigures(color)).toMatchObject({ conversionGain: 0.8, readNoise: 2, fullWell: 40000, fullWellObserved: false })
})

test('a stored event reads the camera again only when a view asked for it, and a deletion drops the record', async () => {
	const requested: string[] = []
	const state: SensorResultsState = { results: { cam: [record(), record({ characterizationId: 'c2' })] }, errors: {} }
	handleSensorCharacterizationEvent({ sessions: {}, pending: {}, errors: {} }, { type: 'sensorCharacterization:stored', cameraId: 'other' }, state)
	expect(requested).toEqual([])
	await deleteSensorResult({ characterizationId: 'c2', cameraId: 'cam' }, state, (url, init) => {
		requested.push(`${init?.method} ${url}`)
		return Promise.resolve(new Response(null, { status: 204 }))
	})
	expect(state.results.cam.map((each) => each.characterizationId)).toEqual(['c1'])
	expect(requested).toEqual(['DELETE /api/sensor-characterization/results/c2'])
})

test('the diagnostics of a card list each message once, errors first, without the information notes', () => {
	const repeated = { severity: 'warning' as const, code: 'negativeCorrectedVariance' as const, message: 'Dark correction produced non-positive temporal variance.', plane: 'mono' as const }
	const diagnostics = [repeated, { ...repeated, level: 1 }, { severity: 'info' as const, code: 'quantizationCorrectionUnavailable' as const, message: 'Electronic read noise could not be separated.' }, { severity: 'error' as const, code: 'poorGainFit' as const, message: 'No gain.', plane: 'red' as const }]
	expect(sensorDiagnosticLines(record({ result: { ...record().result, diagnostics } }))).toEqual([
		{ severity: 'error', text: 'Red: No gain.', count: 1 },
		{ severity: 'warning', text: 'Dark correction produced non-positive temporal variance.', count: 2 },
	])
})
