import { expect, test } from 'bun:test'
import type { SensorCharacterizationRecord } from 'api'
import { deleteSensorResult, handleSensorCharacterizationEvent, operatingPointText, type SensorResultsState, sensorDiagnosticLines, sensorFigures } from './sensorcharacterization'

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
					darkCurrent: { mean: 0.002, meanFit: {} as never, temperature: -10.2 },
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
	expect(sensorFigures(record())).toEqual([{ plane: 'mono', conversionGain: 0.8, readNoise: 3.05, readNoiseDigital: 3.9, bias: 500.4, fullWell: 40000, fullWellObserved: true, dynamicRange: 13.7, darkCurrent: 0.002, darkTemperature: -10.2, linearity: { error: 0.006, from: 0.05, to: 0.9 } }])
	// A saturation no frame reached is the bound of the digital range, never an observed full well.
	const bounded = record({ result: { ...record().result, planes: [{ ...record().result.planes[0], saturation: { signal: 65168, capacity: 49660, index: -1, method: 'digitalRange', confidence: 0.2 } }] } })
	expect(sensorFigures(bounded)[0]).toMatchObject({ fullWell: 49660, fullWellObserved: false })
	const bare = record({ result: { ...record().result, planes: [{ ...record().result.planes[0], gain: undefined, readNoise: { digital: 4, pairCount: 8, deviation: 0 }, saturation: undefined, dynamicRange: undefined, darkCurrent: undefined, linearity: undefined }] } })
	expect(sensorFigures(bare)).toEqual([{ plane: 'mono', readNoiseDigital: 4, bias: 500.4, fullWellObserved: false }])
})

test('the operating point in words leaves out what the camera has not', () => {
	expect(operatingPointText(record())).toBe('Gain 100 · Offset 50 · RAW16 · 1×1 · −10.0 °C')
	expect(operatingPointText({ binX: 2, binY: 2 })).toBe('2×2')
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
