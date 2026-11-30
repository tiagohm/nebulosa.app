import { describe, expect, test } from 'bun:test'
import type { Orientation } from './orientation'
import { adaptView, centered, centerView, FIT_VIEW, fit, MAX_SCALE, MIN_SCALE, manualView, panBy, type Point, pixelAt, toImage, transformMatrix, type ViewTransform, viewTransform, visibleRegion, withOrientation, zoomAt } from './transform'

describe('fit', () => {
	test('fits the limiting dimension and centers the other', () => {
		expect(fit({ width: 400, height: 200 }, { width: 200, height: 200 })).toEqual({ scale: 0.5, x: 0, y: 50 })
		expect(fit({ width: 100, height: 100 }, { width: 400, height: 200 })).toEqual({ scale: 2, x: 100, y: 0 })
	})

	test('an empty viewport or image falls back to actual size', () => {
		expect(fit({ width: 100, height: 100 }, { width: 0, height: 0 }).scale).toBe(1)
		expect(fit({ width: 0, height: 0 }, { width: 100, height: 100 })).toEqual({ scale: 1, x: 50, y: 50 })
	})

	test('centers at actual size', () => {
		expect(centered({ width: 100, height: 50 }, { width: 300, height: 150 }, 1)).toEqual({ scale: 1, x: 100, y: 50 })
	})
})

describe('zoom and pan', () => {
	test('zooming keeps the image point under the cursor', () => {
		const view = { scale: 1, x: 10, y: 20 }
		const at = { x: 110, y: 70 }
		const before = toImage(view, at)
		const zoomed = zoomAt(view, 2, at)

		expect(zoomed.scale).toBe(2)
		expect(toImage(zoomed, at)).toEqual(before)
	})

	test('the scale stays within its limits', () => {
		expect(zoomAt({ scale: MAX_SCALE, x: 0, y: 0 }, 2, { x: 0, y: 0 }).scale).toBe(MAX_SCALE)
		expect(zoomAt({ scale: MIN_SCALE, x: 0, y: 0 }, 0.5, { x: 0, y: 0 }).scale).toBe(MIN_SCALE)
	})

	test('panning moves the origin', () => {
		expect(panBy({ scale: 2, x: 1, y: 2 }, 10, -5)).toEqual({ scale: 2, x: 11, y: -3 })
	})
})

describe('coordinates', () => {
	test('maps viewport to image pixels', () => {
		const view = { scale: 4, x: 100, y: 50 }
		expect(toImage(view, { x: 110, y: 58 })).toEqual({ x: 2.5, y: 2 })
		expect(pixelAt({ width: 10, height: 10 }, { x: 2.5, y: 2 })).toEqual({ x: 2, y: 2 })
	})

	test('points outside the image have no pixel', () => {
		expect(pixelAt({ width: 10, height: 10 }, { x: -0.1, y: 2 })).toBeUndefined()
		expect(pixelAt({ width: 10, height: 10 }, { x: 10, y: 2 })).toBeUndefined()
	})
})

describe('viewer view', () => {
	const image = { width: 400, height: 200 }

	test('a fit view fits the image', () => {
		expect(viewTransform(FIT_VIEW, image, { width: 200, height: 200 })).toEqual(fit(image, { width: 200, height: 200 }))
	})

	test('a manual view round-trips its transform', () => {
		const viewport = { width: 300, height: 100 }
		const transform = { scale: 2, x: -50, y: 20 }
		expect(viewTransform(manualView(transform, viewport), image, viewport)).toEqual(transform)
	})

	test('a resized viewport keeps the same image point centered', () => {
		const view = manualView({ scale: 2, x: -50, y: 20 }, { width: 300, height: 100 })
		const resized = viewTransform(view, image, { width: 500, height: 300 })
		expect(toImage(resized, { x: 250, y: 150 })).toEqual(view.kind === 'manual' ? view.center : { x: 0, y: 0 })
		expect(resized.scale).toBe(2)
	})

	test('centering keeps the zoom of a fitted and a manual view', () => {
		const viewport = { width: 200, height: 200 }
		const point = { x: 300, y: 40 }
		const fitted = viewTransform(centerView(FIT_VIEW, point), image, viewport)
		expect(fitted.scale).toBe(fit(image, viewport).scale)
		expect(toImage(fitted, { x: 100, y: 100 })).toEqual(point)
		const manual = viewTransform(centerView({ kind: 'manual', scale: 3, center: { x: 0, y: 0 } }, point), image, viewport)
		expect(manual.scale).toBe(3)
		expect(toImage(manual, { x: 100, y: 100 })).toEqual(point)
	})
})

describe('orientation', () => {
	const ALL: readonly Orientation[] = ([0, 1, 2, 3] as const).flatMap((quarterTurns) => [false, true].map((mirrored) => ({ quarterTurns, mirrored })))
	const image = { width: 400, height: 200 }
	const viewport = { width: 300, height: 500 }

	// Applies the matrix of a transform to an image point, as the viewer draws it.
	function forward(view: ViewTransform, point: Point): Point {
		const [a, b, c, d, e, f] = transformMatrix(view)
		return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f }
	}

	test.each(ALL)('the image point under a viewport point is drawn there with %o', (orientation) => {
		const view = viewTransform({ kind: 'manual', scale: 3, center: { x: 120, y: 80 }, orientation }, image, viewport)
		const point = toImage(view, { x: 40, y: 70 })
		const back = forward(view, point)
		expect(back.x).toBeCloseTo(40, 9)
		expect(back.y).toBeCloseTo(70, 9)
		expect(toImage(view, { x: 150, y: 250 })).toEqual({ x: 120, y: 80 })
	})

	test.each(ALL)('zooming and panning keep %o and the point under the cursor', (orientation) => {
		const view = viewTransform({ kind: 'manual', scale: 2, center: { x: 100, y: 50 }, orientation }, image, viewport)
		const at = { x: 30, y: 400 }
		const zoomed = zoomAt(view, 1.5, at)
		const before = toImage(view, at)
		const after = toImage(zoomed, at)
		expect(after.x).toBeCloseTo(before.x, 9)
		expect(after.y).toBeCloseTo(before.y, 9)
		expect(zoomed.orientation).toEqual(view.orientation)
		expect(panBy(view, 5, 5).orientation).toEqual(view.orientation)
		expect(manualView(zoomed, viewport).orientation).toEqual(view.orientation)
	})

	test('a quarter turn fits the image by its turned size', () => {
		const turned = fit(image, { width: 200, height: 400 }, { quarterTurns: 1, mirrored: false })
		expect(turned.scale).toBe(1)
		expect(visibleRegion(turned, { width: 200, height: 400 })).toEqual({ x: 0, y: 0, width: 400, height: 200 })
	})

	test.each(ALL)('the visible region of %o is the box of the viewport', (orientation) => {
		const view = viewTransform({ kind: 'manual', scale: 2, center: { x: 200, y: 100 }, orientation }, image, viewport)
		const visible = visibleRegion(view, viewport)
		const turned = orientation.quarterTurns % 2 === 1
		expect(visible.width).toBeCloseTo((turned ? viewport.height : viewport.width) / 2, 9)
		expect(visible.height).toBeCloseTo((turned ? viewport.width : viewport.height) / 2, 9)
		expect(visible.x + visible.width / 2).toBeCloseTo(200, 9)
		expect(visible.y + visible.height / 2).toBeCloseTo(100, 9)
	})

	test('an upright orientation is left out of views and transforms', () => {
		expect(withOrientation({ kind: 'fit', orientation: { quarterTurns: 1, mirrored: false } }, { quarterTurns: 0, mirrored: false })).toEqual(FIT_VIEW)
		expect(viewTransform(FIT_VIEW, image, viewport)).not.toHaveProperty('orientation')
	})

	test('changing the orientation keeps the zoom kind and the center', () => {
		const orientation = { quarterTurns: 3, mirrored: true } as const
		expect(withOrientation(FIT_VIEW, orientation)).toEqual({ kind: 'fit', orientation })
		expect(withOrientation({ kind: 'manual', scale: 2, center: { x: 1, y: 2 } }, orientation)).toEqual({ kind: 'manual', scale: 2, center: { x: 1, y: 2 }, orientation })
	})

	test('a new image keeps the orientation of the view', () => {
		const orientation = { quarterTurns: 2, mirrored: false } as const
		expect(adaptView({ kind: 'manual', scale: 2, center: { x: 100, y: 50 }, orientation }, { width: 400, height: 200 }, { width: 200, height: 100 })).toEqual({ kind: 'manual', scale: 4, center: { x: 50, y: 25 }, orientation })
		expect(adaptView({ kind: 'fit', center: { x: 100, y: 50 }, orientation }, { width: 400, height: 200 }, { width: 200, height: 100 })).toEqual({ kind: 'fit', center: { x: 50, y: 25 }, orientation })
	})
})

describe('adaptView', () => {
	const view = { kind: 'manual', scale: 2, center: { x: 100, y: 50 } } as const

	test('keeps a fitted view and a view of an image of the same size', () => {
		expect(adaptView(FIT_VIEW, { width: 400, height: 200 }, { width: 200, height: 100 })).toBe(FIT_VIEW)
		expect(adaptView(view, { width: 400, height: 200 }, { width: 400, height: 200 })).toBe(view)
	})

	test('keeps the relative center and the fraction of the image shown when the size changes', () => {
		expect(adaptView(view, { width: 400, height: 200 }, { width: 200, height: 100 })).toEqual({ kind: 'manual', scale: 4, center: { x: 50, y: 25 } })
	})

	test('keeps the relative center of a centered fitted view', () => {
		expect(adaptView({ kind: 'fit', center: { x: 100, y: 50 } }, { width: 400, height: 200 }, { width: 200, height: 100 })).toEqual({ kind: 'fit', center: { x: 50, y: 25 } })
	})

	test('keeps the scale within its limits', () => {
		expect(adaptView({ kind: 'manual', scale: MAX_SCALE, center: { x: 0, y: 0 } }, { width: 400, height: 200 }, { width: 100, height: 50 })).toMatchObject({ scale: MAX_SCALE })
	})
})
