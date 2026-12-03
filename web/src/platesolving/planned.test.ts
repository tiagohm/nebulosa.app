import { describe, expect, test } from 'bun:test'
import { DEC_TAN, RA_TAN } from 'nebulosa/src/astrometry/wcs/fits.wcs'
import { imageTopPositionAngle } from 'nebulosa/src/astrometry/wcs/orientation'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { deg, toDeg } from 'nebulosa/src/math/units/angle'
import { imageCenter, plannedFrame } from './planned'

const WIDTH = 1200
const HEIGHT = 800
// Plate scale, degrees per pixel (2″).
const SCALE = 2 / 3600
const IMAGE = { width: WIDTH, height: HEIGHT }

// TAN header of a WIDTH×HEIGHT frame centred on CRPIX whose image top (decreasing row) is at a position angle (degrees)
// and whose right (+X) is at that angle − 90°, or + 90° when mirrored.
function header(positionAngle: number, mirrored: boolean = false, declination: number = 35): FitsHeader {
	const theta = deg(positionAngle)
	const sign = mirrored ? -1 : 1
	return {
		CTYPE1: RA_TAN,
		CTYPE2: DEC_TAN,
		CRVAL1: 120,
		CRVAL2: declination,
		CRPIX1: (WIDTH + 1) / 2,
		CRPIX2: (HEIGHT + 1) / 2,
		CD1_1: -sign * SCALE * Math.cos(theta),
		CD1_2: -SCALE * Math.sin(theta),
		CD2_1: sign * SCALE * Math.sin(theta),
		CD2_2: -SCALE * Math.cos(theta),
		NAXIS1: WIDTH,
		NAXIS2: HEIGHT,
	}
}

// Angular size of n pixels on the tangent plane, radians.
function field(pixels: number) {
	return 2 * Math.atan(Math.tan(deg(SCALE)) * (pixels / 2))
}

describe('planned frame', () => {
	test('a framing at the image orientation and field covers the image, its top edge on the top row', () => {
		for (const mirrored of [false, true]) {
			const solution = header(30, mirrored)
			expect(toDeg(imageTopPositionAngle(solution, (WIDTH + 1) / 2, (HEIGHT + 1) / 2)!)).toBeCloseTo(30, 6)

			const planned = plannedFrame(solution, IMAGE, { width: field(WIDTH), height: field(HEIGHT), rotation: 30 }, imageCenter(solution, IMAGE)!)
			expect(planned.outline).toHaveLength(1)
			const [outline] = planned.outline
			expect(outline[0].x).toBeCloseTo(outline.at(-1)!.x, 6)
			expect(outline[0].y).toBeCloseTo(outline.at(-1)!.y, 6)

			for (const point of outline) expect(Math.min(Math.abs(point.x), Math.abs(point.x - WIDTH), Math.abs(point.y), Math.abs(point.y - HEIGHT))).toBeLessThan(1e-3)
			for (const point of planned.top!) expect(point.y).toBeCloseTo(0, 3)
			expect(Math.abs(planned.top![0].x - planned.top!.at(-1)!.x)).toBeCloseTo(WIDTH, 3)
			expect(planned.margin).toBeCloseTo(0, 3)
			expect(toDeg(planned.halfTurnError!)).toBeCloseTo(0, 6)
			expect(toDeg(planned.fullTurnError!)).toBeCloseTo(0, 6)
		}
	})

	test('a half turn keeps the footprint and moves the top edge to the bottom row', () => {
		const solution = header(30)
		const planned = plannedFrame(solution, IMAGE, { width: field(WIDTH), height: field(HEIGHT), rotation: 210 }, imageCenter(solution, IMAGE)!)
		for (const point of planned.top!) expect(point.y).toBeCloseTo(HEIGHT, 3)
		expect(toDeg(planned.halfTurnError!)).toBeCloseTo(0, 6)
		expect(Math.abs(toDeg(planned.fullTurnError!))).toBeCloseTo(180, 6)
	})

	test('the difference is planned minus measured, on a half turn and on a whole turn', () => {
		const solution = header(350)
		const at = (rotation: number) => plannedFrame(solution, IMAGE, { width: field(100), height: field(100), rotation }, imageCenter(solution, IMAGE)!)
		expect(toDeg(at(10).halfTurnError!)).toBeCloseTo(20, 6)
		expect(toDeg(at(10).fullTurnError!)).toBeCloseTo(20, 6)
		expect(toDeg(at(100).halfTurnError!)).toBeCloseTo(-70, 6)
		expect(toDeg(at(100).fullTurnError!)).toBeCloseTo(110, 6)
		expect(toDeg(at(255).halfTurnError!)).toBeCloseTo(85, 6)
		expect(toDeg(at(255).fullTurnError!)).toBeCloseTo(-95, 6)
	})

	test('a smaller framing fits with its margin, a larger or shifted one does not', () => {
		const solution = header(0)
		const center = imageCenter(solution, IMAGE)!
		const inside = plannedFrame(solution, IMAGE, { width: field(WIDTH - 200), height: field(HEIGHT - 200), rotation: 0 }, center)
		expect(inside.fits).toBe(true)
		expect(inside.margin).toBeCloseTo(100, 3)

		const larger = plannedFrame(solution, IMAGE, { width: field(WIDTH + 200), height: field(HEIGHT), rotation: 0 }, center)
		expect(larger.fits).toBe(false)
		expect(larger.margin).toBeCloseTo(-100, 3)
	})

	test('near the pole the outline closes and the orientation stays defined', () => {
		const solution = header(75, false, 89.5)
		const planned = plannedFrame(solution, IMAGE, { width: field(WIDTH - 20), height: field(HEIGHT - 20), rotation: 75 }, imageCenter(solution, IMAGE)!)
		expect(planned.outline).toHaveLength(1)
		expect(planned.margin).toBeCloseTo(10, 3)
		expect(toDeg(planned.measured!)).toBeCloseTo(75, 4)
		expect(toDeg(planned.halfTurnError!)).toBeCloseTo(0, 4)
		expect(planned.fits).toBe(true)
	})
})
