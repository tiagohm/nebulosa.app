import { expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { formatViewField, type ScreenUnprojection, viewFieldWidth } from './viewfield'

// A toy chart: x pixels map to right ascension along the equator, `scale` radians per pixel, centred on
// RA 0; points beyond `limit` radians from the center are outside the projected sky.
function equator(width: number, scale: number, limit: number = Math.PI): ScreenUnprojection {
	return (x) => {
		const angle = (x - width / 2) * scale
		return Math.abs(angle) <= limit ? { rightAscension: angle, declination: 0 } : null
	}
}

test('the field is the angular width of the sky across the middle of the view', () => {
	expect(viewFieldWidth(equator(800, deg(0.01)), 800, 600)).toBeCloseTo(deg(8), 9)
	// Wider than half the sky: the row is summed along its length, never taken as one separation.
	expect(viewFieldWidth(equator(800, deg(0.3)), 800, 600)).toBeCloseTo(deg(240), 9)
})

test('only the part of the row that shows the sky counts, its edges located between samples', () => {
	expect(viewFieldWidth(equator(800, deg(1), deg(90)), 800, 600)).toBeCloseTo(deg(180), 2)
	expect(viewFieldWidth(() => null, 800, 600)).toBe(0)
	expect(viewFieldWidth(equator(800, deg(0.01)), 0, 600)).toBe(0)
})

test('the field is written in degrees from 1°, else in arcminutes or arcseconds', () => {
	expect(formatViewField(deg(62.4))).toBe('62.40°')
	expect(formatViewField(deg(12.35 / 60))).toBe('12.35′')
	expect(formatViewField(deg(45 / 3600))).toBe('45″')
})
