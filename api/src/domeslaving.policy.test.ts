import { describe, expect, test } from 'bun:test'
import { equatorialToHorizontal } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { deg } from 'nebulosa/src/math/units/angle'
import { domeError, domeMoveRequired, domeReady, slitTarget } from './domeslaving.policy'

const CENTRED = { radius: 2.5, northDisplacement: 0, eastDisplacement: 0, upDisplacement: 0, otaOffset: 0, tolerance: 2, interval: 5 }
const POINTED = { rightAscension: deg(70), declination: deg(-10), latitude: deg(-23.5), localSiderealTime: deg(100) }

describe('slit target', () => {
	test('is the azimuth of the target for a centred mount, on either side or none', () => {
		const [azimuth] = equatorialToHorizontal(POINTED.rightAscension, POINTED.declination, POINTED.latitude, POINTED.localSiderealTime)
		expect(slitTarget({ ...POINTED, pierSide: 'WEST' }, CENTRED)).toBeCloseTo(azimuth, 9)
		expect(slitTarget({ ...POINTED, pierSide: 'EAST' }, CENTRED)).toBeCloseTo(azimuth, 9)
		expect(slitTarget({ ...POINTED, pierSide: 'NEITHER' }, CENTRED)).toBeCloseTo(azimuth, 9)
	})

	test('moves with the offset of the tube, a mount that reports no side taken as west', () => {
		const offset = { ...CENTRED, otaOffset: 0.5 }
		expect(slitTarget({ ...POINTED, pierSide: 'NEITHER' }, offset)).toBe(slitTarget({ ...POINTED, pierSide: 'WEST' }, offset))
		expect(Math.abs(domeError(slitTarget({ ...POINTED, pierSide: 'WEST' }, offset)!, slitTarget({ ...POINTED, pierSide: 'EAST' }, offset)!))).toBeGreaterThan(deg(5))
	})
})

describe('following', () => {
	test('moves beyond the tolerance, across north too, and is ready only still and within it', () => {
		expect(domeMoveRequired(deg(10), deg(11.5), CENTRED)).toBeFalse()
		expect(domeMoveRequired(deg(10), deg(13), CENTRED)).toBeTrue()
		expect(domeMoveRequired(deg(359), deg(0.5), CENTRED)).toBeFalse()
		expect(domeError(deg(350), deg(10))).toBeCloseTo(deg(20), 12)
		expect(domeReady(deg(10), deg(11), false, CENTRED)).toBeTrue()
		expect(domeReady(deg(10), deg(11), true, CENTRED)).toBeFalse()
		expect(domeReady(deg(10), deg(20), false, CENTRED)).toBeFalse()
	})
})
