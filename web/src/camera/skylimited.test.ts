import { expect, test } from 'bun:test'
import type { SensorCharacterizationRecord } from 'api'
import { matchingCharacterization, skyLimitedHint } from './skylimited'

function record(patch: Partial<SensorCharacterizationRecord> = {}, dark?: number): SensorCharacterizationRecord {
	return {
		characterizationId: 'c1',
		cameraId: 'cam',
		gain: 100,
		offset: 50,
		binX: 1,
		binY: 1,
		measuredAt: 1,
		result: {
			operatingPoint: {},
			acquisition: {} as never,
			diagnostics: [],
			planes: [
				{
					plane: 'mono',
					bias: { mean: 500, drift: 0, sampleCount: 1 },
					gain: { system: 4, conversion: 0.25, intercept: 0, fit: {} as never, range: [0, 1] },
					readNoise: { digital: 6.4, totalElectrons: 1.6, pairCount: 8, deviation: 0 },
					...(dark !== undefined && { darkCurrent: { mean: dark, meanStandardError: 0, meanFit: {} as never, temperature: -10 } }),
					photonTransfer: [],
				},
			],
		},
		...patch,
	}
}

test('a worked example: 820 DN of background over a 500 DN bias at 0.25 e⁻/DN in 120 s', () => {
	// Background 820 / 65535 of the full scale of a 16-bit frame; sky = 320 × 0.25 / 120 = 0.6667 e⁻/s/px; t = 10 × 1.6² / 0.6667 = 38.4 s.
	const hint = skyLimitedHint({ background: 820 / 65535, bitpix: 16, exposure: 120 }, record())
	expect(hint?.skyRate).toBeCloseTo(0.6667, 4)
	expect(hint?.exposure).toBeCloseTo(38.4, 6)
	expect(hint?.darkSubtracted).toBe(false)
})

test('a characterized dark current is subtracted from the sky', () => {
	// 0.1 e⁻/s/px over 120 s is 12 e⁻, 48 DN: the sky is (320 − 48) × 0.25 / 120 = 0.5667 e⁻/s/px.
	const hint = skyLimitedHint({ background: 820 / 65535, bitpix: 16, exposure: 120 }, record({}, 0.1))
	expect(hint?.skyRate).toBeCloseTo(0.5667, 4)
	expect(hint).toMatchObject({ darkSubtracted: true, darkTemperature: -10 })
})

test('a background at or under the bias hides the hint, and so does a result without a gain', () => {
	expect(skyLimitedHint({ background: 480 / 65535, bitpix: 16, exposure: 120 }, record())).toBeUndefined()
	const noGain = record({ result: { ...record().result, planes: [{ ...record().result.planes[0], gain: undefined }] } })
	expect(skyLimitedHint({ background: 820 / 65535, bitpix: 16, exposure: 120 }, noGain)).toBeUndefined()
})

test('only a characterization of the same operating point matches', () => {
	const records = [record(), record({ characterizationId: 'c2', gain: 200 }), record({ characterizationId: 'c3', gain: undefined, offset: undefined, binX: 2, binY: 2 })]
	expect(matchingCharacterization(records, { gain: 100, offset: 50, binX: 1, binY: 1 })?.characterizationId).toBe('c1')
	expect(matchingCharacterization(records, { gain: 100, offset: 60, binX: 1, binY: 1 })).toBeUndefined()
	expect(matchingCharacterization(records, { gain: 100, offset: 50, readoutMode: 'HCG', binX: 1, binY: 1 })).toBeUndefined()
	// A camera without gain and offset controls records neither, so any setting of them matches.
	expect(matchingCharacterization(records, { gain: 0, offset: 0, readoutMode: '', binX: 2, binY: 2 })?.characterizationId).toBe('c3')
})
