import { expect, test } from 'bun:test'
import { arcmin, arcsec, deg, hour, parseAngle } from 'nebulosa/src/math/units/angle'
import { MISSING } from '../format'
import { strictAngle } from '../sequencer/plan'
import { formatApparentSize, formatDeclination, formatMagnitude, formatRightAscension, formatSolarSystemDistance, formatStellarDistance, PRECISE_COORDINATE_DIGITS } from './format'
import { formatSelenographic } from './moon/MoonPhysicalSection'

// AU per light-year, as the module converts them.
const LY = 63_241.077

test('equatorial coordinates name the unit of each field', () => {
	expect(formatRightAscension(1.7677953696021995)).toBe('06h 45m 08.9s')
	expect(formatRightAscension(hour(-1))).toBe('23h 00m 00.0s')
	expect(formatDeclination(-0.291751258517685)).toBe('−16° 42′ 58″')
	expect(formatDeclination(deg(41.27))).toBe('+41° 16′ 12″')
	expect(formatRightAscension(1.7677953696021995, PRECISE_COORDINATE_DIGITS.rightAscension)).toBe('06h 45m 08.93s')
	expect(formatDeclination(-0.291751258517685, PRECISE_COORDINATE_DIGITS.declination)).toBe('−16° 42′ 58.0″')
	expect(formatRightAscension(Number.NaN)).toBe(MISSING)
	expect(formatDeclination(Number.NaN)).toBe(MISSING)
})

test('equatorial coordinates carry a rounded 60 and keep the sign of a declination that rounds to zero', () => {
	expect(formatRightAscension(hour(23 + 59 / 60 + 59.97 / 3600))).toBe('00h 00m 00.0s')
	expect(formatDeclination(deg(-(59 / 60 + 59.7 / 3600)))).toBe('−01° 00′ 00″')
	expect(formatDeclination(deg(-30 / 3600))).toBe('−00° 00′ 30″')
	expect(formatDeclination(-1e-9)).toBe('−00° 00′ 00″')
})

test('the coordinate inputs read back what the formatters write', () => {
	for (const angle of [hour(6.7525), hour(23.99), 0]) expect(Math.abs(parseAngle(formatRightAscension(angle, 2), true)! - angle)).toBeLessThan(hour(0.01 / 3600))
	for (const angle of [deg(-16.716), deg(41.27), deg(-30 / 3600)]) expect(Math.abs(parseAngle(formatDeclination(angle, 1))! - angle)).toBeLessThan(arcsec(0.1))
	expect(strictAngle(formatRightAscension(hour(6.7525), 2), true)).toBeCloseTo(hour(6.7525), 9)
	expect(strictAngle(formatDeclination(deg(-16.716), 1), false)).toBeCloseTo(deg(-16.716), 6)
})

test('apparent sizes are arcminutes, or whole arcseconds below one, chosen after rounding', () => {
	expect(formatApparentSize(deg(189.1 / 60))).toBe('189.10′')
	expect(formatApparentSize(deg(45 / 3600))).toBe('45″')
	expect(formatApparentSize(arcmin(0.9999))).toBe('1.00′')
	expect(formatApparentSize(Number.NaN)).toBe(MISSING)
})

test('distances choose their decimals after rounding', () => {
	expect(formatSolarSystemDistance(0.002714)).toBe('406,009 km')
	expect(formatSolarSystemDistance(1.538688)).toBe('1.5387 AU')
	expect(formatSolarSystemDistance(9.99999)).toBe('10.00 AU')
	expect(formatSolarSystemDistance(30.1)).toBe('30.10 AU')
	expect(formatSolarSystemDistance(Number.NaN)).toBe(MISSING)
	expect(formatStellarDistance(543940.92)).toBe('8.6 ly')
	expect(formatStellarDistance(99.96 * LY)).toBe('100 ly')
	expect(formatStellarDistance(84981100)).toBe('1,344 ly')
	expect(formatStellarDistance(999_999.9 * LY)).toBe('1.0 Mly')
	expect(formatStellarDistance(160474019260)).toBe('2.5 Mly')
	expect(formatStellarDistance(99.96e6 * LY)).toBe('100 Mly')
	expect(formatStellarDistance(Number.NaN)).toBe(MISSING)
})

test('magnitudes', () => {
	expect(formatMagnitude(-1.4)).toBe('-1.40')
	expect(formatMagnitude(-0.001)).toBe('0.00')
	expect(formatMagnitude(Number.NaN)).toBe(MISSING)
})

test('selenographic angles name their hemisphere, the positive one once they round to zero', () => {
	expect(formatSelenographic(deg(3.214), 'E', 'W')).toBe('3.21° E')
	expect(formatSelenographic(deg(-3.214), 'E', 'W')).toBe('3.21° W')
	expect(formatSelenographic(deg(-0.001), 'E', 'W')).toBe('0.00° E')
})
