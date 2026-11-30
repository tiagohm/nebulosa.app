import { describe, expect, test } from 'bun:test'
import { formatOrientation, imageDirection, isUpright, mirrorHorizontally, mirrorVertically, type Orientation, orientationMatrix, orientationOf, overlayFromScreen, overlayToScreen, rectCorner, rotateClockwise, rotateCounterclockwise, screenDirection, screenEdgeOf, uprightAt, UPRIGHT } from './orientation'
import type { OverlayView } from './transform'

const ALL: readonly Orientation[] = ([0, 1, 2, 3] as const).flatMap((quarterTurns) => [false, true].map((mirrored) => ({ quarterTurns, mirrored })))

describe('algebra', () => {
	test.each(ALL)('the matrix of %o decodes to it', (orientation) => {
		expect(orientationOf(orientationMatrix(orientation))).toEqual(orientation)
	})

	test('the eight orientations have eight distinct matrices', () => {
		expect(new Set(ALL.map((o) => orientationMatrix(o).join())).size).toBe(8)
	})

	test.each(ALL)('four quarter turns and two mirrors of %o are no change', (orientation) => {
		expect(rotateClockwise(rotateClockwise(rotateClockwise(rotateClockwise(orientation))))).toEqual(orientation)
		expect(rotateCounterclockwise(rotateClockwise(orientation))).toEqual(orientation)
		expect(mirrorHorizontally(mirrorHorizontally(orientation))).toEqual(orientation)
		expect(mirrorVertically(mirrorVertically(orientation))).toEqual(orientation)
		expect(mirrorVertically(mirrorHorizontally(orientation))).toEqual(rotateClockwise(rotateClockwise(orientation)))
	})

	test('a clockwise quarter turn sends image right to screen down', () => {
		expect(screenDirection(rotateClockwise(UPRIGHT), { x: 1, y: 0 })).toEqual({ x: 0, y: 1 })
		expect(screenDirection(rotateCounterclockwise(UPRIGHT), { x: 1, y: 0 })).toEqual({ x: 0, y: -1 })
	})

	test('mirrors act on the screen axes after a turn', () => {
		const turned = rotateClockwise(UPRIGHT)
		// Image right shows down; mirroring top to bottom on screen sends it up, mirroring left to right keeps it down.
		expect(screenDirection(mirrorVertically(turned), { x: 1, y: 0 })).toEqual({ x: 0, y: -1 })
		expect(screenDirection(mirrorHorizontally(turned), { x: 1, y: 0 })).toEqual({ x: 0, y: 1 })
		expect(screenDirection(mirrorHorizontally(turned), { x: 0, y: 1 })).toEqual({ x: 1, y: 0 })
	})

	test.each(ALL)('image and screen directions of %o are inverse', (orientation) => {
		const v = { x: 3, y: -2 }
		expect(imageDirection(orientation, screenDirection(orientation, v))).toEqual(v)
	})

	test('upright and its text', () => {
		expect(isUpright(undefined)).toBe(true)
		expect(isUpright(UPRIGHT)).toBe(true)
		expect(isUpright({ quarterTurns: 0, mirrored: true })).toBe(false)
		expect(formatOrientation(UPRIGHT)).toBe('')
		expect(formatOrientation({ quarterTurns: 1, mirrored: false })).toBe('90°')
		expect(formatOrientation({ quarterTurns: 2, mirrored: true })).toBe('180° mirrored')
		expect(formatOrientation({ quarterTurns: 0, mirrored: true })).toBe('Mirrored')
	})
})

describe('overlay helpers', () => {
	const view = (orientation?: Orientation): OverlayView => ({ scale: 2, visible: { x: 100, y: 50, width: 200, height: 100 }, orientation })

	test('the upright mapping is the plain offset and scale', () => {
		expect(overlayToScreen(view(), { x: 150, y: 60 })).toEqual({ x: 100, y: 20 })
	})

	test.each(ALL)('screen and image points of %o round-trip', (orientation) => {
		const point = { x: 123, y: 77 }
		const back = overlayFromScreen(view(orientation), overlayToScreen(view(orientation), point))
		expect(back.x).toBeCloseTo(point.x, 9)
		expect(back.y).toBeCloseTo(point.y, 9)
	})

	test.each(ALL)('the visible region of %o fills the screen', (orientation) => {
		const shown = view(orientation)
		const corners = [rectCorner(shown.visible, orientation, 'top-left'), rectCorner(shown.visible, orientation, 'bottom-right')].map((p) => overlayToScreen(shown, p))
		const screen = orientation.quarterTurns % 2 ? { width: 200, height: 400 } : { width: 400, height: 200 }
		expect(corners[0].x).toBeCloseTo(0, 9)
		expect(corners[0].y).toBeCloseTo(0, 9)
		expect(corners[1].x).toBeCloseTo(screen.width, 9)
		expect(corners[1].y).toBeCloseTo(screen.height, 9)
	})

	test('image edges become the screen edges they show on', () => {
		expect(screenEdgeOf(undefined, 'left')).toBe('left')
		expect(screenEdgeOf({ quarterTurns: 1, mirrored: false }, 'left')).toBe('top')
		expect(screenEdgeOf({ quarterTurns: 1, mirrored: false }, 'bottom')).toBe('left')
		expect(screenEdgeOf({ quarterTurns: 0, mirrored: true }, 'left')).toBe('right')
		expect(screenEdgeOf({ quarterTurns: 2, mirrored: false }, 'top')).toBe('bottom')
	})

	test('upright text needs no transform on an upright view', () => {
		expect(uprightAt({}, { x: 1, y: 2 })).toBeUndefined()
	})

	test.each(ALL.filter((o) => !isUpright(o)))('upright text of %o undoes the orientation about its pivot', (orientation) => {
		const transform = uprightAt({ orientation }, { x: 10, y: 20 })!
		const [a, b, c, d] = transform
			.match(/matrix\(([^)]+)\)/)![1]
			.split(' ')
			.map(Number)
		// The SVG matrix (a b c d) maps (x, y) to (a·x + c·y, b·x + d·y): it must be the inverse of the orientation.
		const [m0, m1, m2, m3] = orientationMatrix(orientation)
		expect([m0 * a + m1 * b, m0 * c + m1 * d, m2 * a + m3 * b, m2 * c + m3 * d].map((v) => v + 0)).toEqual([1, 0, 0, 1])
		expect(transform.startsWith('translate(10 20)')).toBe(true)
		expect(transform.endsWith('translate(-10 -20)')).toBe(true)
	})
})
