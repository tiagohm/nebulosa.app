import { describe, expect, test } from 'bun:test'
import { angleSeparation, type CalibrationMetadata, compareFrames, compatibilityKey, flatCorrectionMismatch, groupReadiness, matchesTarget } from './calibrationlibrary.compatibility'

const unknown = { evidence: 'unknown' } as const
const verified = <T>(value: T) => ({ value, evidence: 'verified' }) as const

function metadata(patch: Partial<CalibrationMetadata> = {}): CalibrationMetadata {
	return {
		cameraId: 'camera-1',
		exposure: verified(180000000),
		setTemperature: verified(-10),
		sensorTemperature: verified(-10.1),
		gain: verified(100),
		offset: verified(50),
		binX: verified(4),
		binY: verified(4),
		readoutMode: verified('RAW16'),
		filter: unknown,
		telescope: unknown,
		focalLength: unknown,
		rotatorAngle: unknown,
		width: 1000,
		height: 700,
		channels: 1,
		bitpix: 16,
		...patch,
	}
}

describe('keys', () => {
	test('every physical property separates frames', () => {
		const base = compatibilityKey('dark', metadata())

		for (const patch of [{ cameraId: 'camera-2' }, { gain: verified(101) }, { offset: verified(51) }, { binX: verified(2) }, { readoutMode: verified('RAW8') }, { originX: 16 }, { cfa: 'RGGB' }, { bitpix: 8 }, { width: 999 }, { exposure: verified(179900000) }, { setTemperature: verified(-5) }]) {
			expect(compatibilityKey('dark', metadata(patch))).not.toBe(base)
		}
	})

	test('an unknown value never equals a known one', () => {
		expect(compatibilityKey('dark', metadata({ gain: unknown }))).not.toBe(compatibilityKey('dark', metadata()))
	})

	test('a bias ignores exposure and temperature, and a flat its filter does not', () => {
		expect(compatibilityKey('bias', metadata())).toBe(compatibilityKey('bias', metadata({ exposure: verified(1), setTemperature: verified(0) })))
		expect(compatibilityKey('flat', metadata({ filter: verified('L') }))).not.toBe(compatibilityKey('flat', metadata({ filter: verified('R') })))
	})

	test('the camera of the catalog separates frames, never the name a header gives', () => {
		expect(compatibilityKey('dark', metadata({ cameraName: 'A' }))).toBe(compatibilityKey('dark', metadata({ cameraName: 'B' })))
		expect(compatibilityKey('bias', metadata({ cameraId: 'camera-2' }))).not.toBe(compatibilityKey('bias', metadata()))
	})
})

describe('findings', () => {
	test('each mismatch has its own explanation', () => {
		const findings = compareFrames('dark', [metadata(), metadata({ gain: verified(120), exposure: verified(60000000) })])
		expect(findings.filter(({ code }) => code === 'incompatibleFrames').map(({ field }) => field)).toEqual(['gain', 'exposure'])
		expect(findings[0].message).toContain('100, 120')
	})

	test('unknown metadata stays visible and asks for a review', () => {
		const findings = compareFrames('dark', [metadata({ gain: unknown }), metadata({ gain: unknown })])
		expect(findings).toContainEqual({ field: 'gain', code: 'unknownMetadata', severity: 'review', message: 'Gain is unknown' })
		expect(groupReadiness(findings, 2, 0, undefined, true)).toBe('needsReview')
	})

	test('frames of known settings have nothing to review', () => {
		expect(compareFrames('dark', [metadata(), metadata()]).filter(({ severity }) => severity !== 'notice')).toEqual([])
	})

	test('known and unknown values of the same field block', () => {
		expect(compareFrames('dark', [metadata(), metadata({ offset: unknown })])[0].severity).toBe('blocker')
	})

	test('a camera with no setpoint is unverified, never at the setpoint', () => {
		const findings = compareFrames('dark', [metadata({ setTemperature: unknown })])
		expect(findings.map(({ code }) => code)).toContain('unverifiedTemperature')
	})

	test('a wide spread of observed temperatures asks for a review', () => {
		const findings = compareFrames('dark', [metadata(), metadata({ sensorTemperature: verified(-7) })])
		expect(findings.map(({ code }) => code)).toContain('temperatureSpread')
	})

	test('an operator value is shown as declared', () => {
		const findings = compareFrames('bias', [metadata({ gain: { value: 100, evidence: 'operatorDeclared' } })])
		expect(findings.map(({ code }) => code)).toContain('operatorMetadata')
	})

	test('a missing filter of a flat asks for a review', () => {
		expect(compareFrames('flat', [metadata()]).map(({ field }) => field)).toContain('filter')
	})
})

describe('readiness', () => {
	const blocker = { field: 'gain', code: 'incompatibleFrames', severity: 'blocker', message: '' } as const

	test('states are explained in order of what stops a master', () => {
		expect(groupReadiness([], 30, 0, 30, true)).toBe('ready')
		expect(groupReadiness([], 29, 0, 30, true)).toBe('incomplete')
		expect(groupReadiness([], 29, 1, 30, true)).toBe('missingFiles')
		expect(groupReadiness([blocker], 29, 1, 30, true)).toBe('incompatible')
		expect(groupReadiness([], 30, 0, 30, false)).toBe('notSupported')
	})
})

describe('flat corrections', () => {
	test('a dark-flat needs the exposure of the flats and ignores their filter', () => {
		const flat = metadata({ exposure: verified(2000000), filter: verified('L') })
		expect(flatCorrectionMismatch('darkFlat', metadata({ exposure: verified(2000000) }), [flat])).toBeUndefined()
		expect(flatCorrectionMismatch('darkFlat', metadata(), [flat])).toContain('exposure')
		expect(flatCorrectionMismatch('bias', metadata(), [flat])).toBeUndefined()
		expect(flatCorrectionMismatch('bias', metadata({ gain: verified(0) }), [flat])).toContain('Gain')
		expect(flatCorrectionMismatch('bias', metadata({ cameraId: 'camera-2' }), [flat])).toContain('Camera')
	})
})

describe('matching', () => {
	const target = { cameraId: 'camera-1', width: 1000, height: 700, channels: 1, binX: 4, binY: 4, gain: 100, offset: 50, readoutMode: 'RAW16', exposure: 180, temperature: -10 }

	test('a master of another camera never matches', () => {
		expect(matchesTarget('dark', metadata({ cameraId: 'camera-2' }), target)).toBe(false)
		expect(matchesTarget('bias', metadata({ cameraId: 'camera-2' }), target)).toBe(false)
	})

	test('an exact master matches, and there is no closest match', () => {
		expect(matchesTarget('dark', metadata(), target)).toBe(true)
		expect(matchesTarget('dark', metadata(), { ...target, exposure: 179.9 })).toBe(false)
		expect(matchesTarget('dark', metadata(), { ...target, temperature: -5 })).toBe(false)
		expect(matchesTarget('dark', metadata(), { ...target, width: 999 })).toBe(false)
	})

	test('a dark matches anywhere within the temperatures of lights that vary, widened by the spread limit', () => {
		// Lights of a camera oscillating between 19 and 20.4 °C, with a median of 19.7 °C.
		const warm = { ...target, temperature: 19.7, temperatureRange: [19, 20.4] as const }
		expect(matchesTarget('dark', metadata({ setTemperature: unknown, sensorTemperature: verified(18.2) }), warm)).toBe(true)
		expect(matchesTarget('dark', metadata({ setTemperature: unknown, sensorTemperature: verified(21.3) }), warm)).toBe(true)
		expect(matchesTarget('dark', metadata({ setTemperature: unknown, sensorTemperature: verified(17.9) }), warm)).toBe(false)
		expect(matchesTarget('dark', metadata({ setTemperature: unknown, sensorTemperature: verified(18.2) }), { ...warm, temperatureRange: undefined })).toBe(false)
	})

	test('what either side does not know never refuses a master', () => {
		expect(matchesTarget('dark', metadata({ gain: unknown }), target)).toBe(true)
		expect(matchesTarget('dark', metadata(), { cameraId: 'camera-1', width: 1000, height: 700, channels: 1 })).toBe(true)
	})

	test('a bias ignores exposure, and a flat needs the filter of the target', () => {
		expect(matchesTarget('bias', metadata({ exposure: verified(0) }), target)).toBe(true)
		expect(matchesTarget('flat', metadata({ filter: verified('L') }), { ...target, filter: 'R' })).toBe(false)
		expect(matchesTarget('flat', metadata({ filter: verified('L') }), { ...target, filter: 'L' })).toBe(true)
	})
})

describe('rotation', () => {
	const flat = (angle?: number) => metadata({ filter: verified('L'), telescope: verified('Scope'), focalLength: verified(800), ...(angle !== undefined && { rotatorAngle: verified(angle) }) })
	const target = { cameraId: 'camera-1', width: 1000, height: 700, channels: 1, filter: 'L' }

	test('flats group by the whole degree of their rotator, an unknown angle being ordinary', () => {
		expect(compatibilityKey('flat', flat(30.2))).toBe(compatibilityKey('flat', flat(29.8)))
		expect(compatibilityKey('flat', flat(30.2))).not.toBe(compatibilityKey('flat', flat(60)))
		expect(compatibilityKey('flat', flat(359.8))).toBe(compatibilityKey('flat', flat(0.2)))
		expect(compareFrames('flat', [flat(), flat()])).toEqual([])
		expect(compareFrames('flat', [flat(30.2), flat(29.9)])).toEqual([])
		expect(compareFrames('flat', [flat(30.4), flat(29.6)])).toEqual([expect.objectContaining({ code: 'rotatorSpread', severity: 'review', message: 'Rotator angles span 0.8°' })])
		expect(compatibilityKey('dark', flat(30))).toBe(compatibilityKey('dark', flat(60)))
	})

	test('a flat matches lights within half a degree of its angle, across north, and an unknown angle matches any', () => {
		expect(matchesTarget('flat', flat(30), { ...target, rotatorAngle: 30.4 })).toBeTrue()
		expect(matchesTarget('flat', flat(30), { ...target, rotatorAngle: 31 })).toBeFalse()
		expect(matchesTarget('flat', flat(359.8), { ...target, rotatorAngle: 0.1 })).toBeTrue()
		expect(matchesTarget('flat', flat(), { ...target, rotatorAngle: 90 })).toBeTrue()
		expect(matchesTarget('flat', flat(90), target)).toBeTrue()
		expect(matchesTarget('dark', flat(90), { ...target, rotatorAngle: 0 })).toBeTrue()
		expect(angleSeparation(10, 350)).toBeCloseTo(20, 9)
	})
})
