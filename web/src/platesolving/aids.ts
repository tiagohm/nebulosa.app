import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { sphericalSeparation } from 'nebulosa/src/math/numerical/geometry'
import { imageDirection, orientedSize, rectCorner } from '../viewer/orientation'
import type { OverlayView, Point, Rect, Size } from '../viewer/transform'
import { MAX_ANISOTROPY, skyAt } from './wcs'

// Geometry of the passive astrometric aids drawn over a solved image, in viewer coordinates (image pixels): the
// angular scale bar, measured through the WCS where it is drawn, and the anchor of the compact north and east arrows
// in a corner of the visible image. Corners and the direction of the bar are those of the screen, whatever the
// orientation of the view. Sizes given in screen pixels are converted with the zoom of the view, so the aids keep
// their size on screen.

// Lengths a scale bar may stand for, radians: 1″ to 5°.
const SCALE_BAR_ANGLES = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 18000].map((arcsec) => (arcsec * Math.PI) / 648000)

// Range of the length of the scale bar on screen, in screen pixels.
const SCALE_BAR_LENGTH = [60, 180] as const

// Distance of the scale bar from the bottom-left corner of the visible image on screen, in screen pixels.
const SCALE_BAR_INSET = 24

// Bisection steps of the end of the scale bar.
const BISECTION_STEPS = 32

// Scale bar: a horizontal segment on screen whose ends are separated by an angle on the sky.
export interface ScaleBar {
	// Left end on screen, in viewer coordinates.
	readonly from: Point
	// Right end on screen, in viewer coordinates.
	readonly to: Point
	// Length of the bar, in image pixels.
	readonly length: number
	// Separation of the ends on the sky, radians.
	readonly angle: number
}

// Returns the scale bar of a solution near the bottom-left corner on screen of the visible part of an image, running
// right on screen: the longest round angle (1″ to 5°) whose length on screen falls within SCALE_BAR_LENGTH, its right
// end found by bisection on the separation through the WCS, so it is exact where it is drawn whatever the distortion
// elsewhere. Undefined when no part of the image is visible, the WCS cannot unproject there, the scales along the two
// image axes differ by more than MAX_ANISOTROPY (a single bar would mislead), or the bar does not fit the visible image.
export function scaleBar(solution: FitsHeader, image: Size, view: OverlayView): ScaleBar | undefined {
	const visible = visibleImage(image, view)
	if (!visible) return undefined

	const inset = SCALE_BAR_INSET / view.scale
	// Room on screen of the visible image, in image pixels, and the image steps that go right and up on screen.
	const shown = orientedSize(visible, view.orientation)
	const right = imageDirection(view.orientation, { x: 1, y: 0 })
	const up = imageDirection(view.orientation, { x: 0, y: -1 })
	const corner = rectCorner(visible, view.orientation, 'bottom-left')
	const from = { x: corner.x + (right.x + up.x) * inset, y: corner.y + (right.y + up.y) * inset }
	const room = shown.width - 2 * inset
	if (room <= 0 || shown.height <= inset) return undefined

	const origin = skyAt(solution, from)
	const alongX = skyAt(solution, { x: from.x + 1, y: from.y })
	const alongY = skyAt(solution, { x: from.x, y: from.y + 1 })
	if (!origin || !alongX || !alongY) return undefined

	const scaleX = sphericalSeparation(origin[0], origin[1], alongX[0], alongX[1])
	const scaleY = sphericalSeparation(origin[0], origin[1], alongY[0], alongY[1])
	if (!(scaleX > 0) || Math.abs(scaleX - scaleY) > MAX_ANISOTROPY * ((scaleX + scaleY) / 2)) return undefined

	// Length on screen of an angle at the local scale, screen pixels.
	const length = (angle: number) => (angle / scaleX) * view.scale
	const angle = SCALE_BAR_ANGLES.findLast((candidate) => length(candidate) >= SCALE_BAR_LENGTH[0] && length(candidate) <= SCALE_BAR_LENGTH[1])
	if (angle === undefined) return undefined

	// Separation from the left end of the point t image pixels to its right on screen, radians; undefined when not unprojected.
	const separation = (t: number) => {
		const sky = skyAt(solution, { x: from.x + right.x * t, y: from.y + right.y * t })
		return sky && sphericalSeparation(origin[0], origin[1], sky[0], sky[1])
	}

	let low = 0
	let high = (2 * angle) / scaleX

	for (let i = 0; i < BISECTION_STEPS; i++) {
		const middle = (low + high) / 2
		const value = separation(middle)
		if (value === undefined) return undefined
		if (value < angle) low = middle
		else high = middle
	}

	const t = (low + high) / 2
	return t <= room ? { from, to: { x: from.x + right.x * t, y: from.y + right.y * t }, length: t, angle } : undefined
}

// Returns the anchor of the compact north and east arrows: inset screen pixels inside the top-right corner on screen of
// the visible part of an image, or undefined when it is too small on screen to hold them.
export function cornerAnchor(image: Size, view: OverlayView, inset: number): Point | undefined {
	const visible = visibleImage(image, view)
	if (!visible || visible.width * view.scale < 2 * inset || visible.height * view.scale < 2 * inset) return undefined
	// The image step that goes left and down on screen, by the inset.
	const step = imageDirection(view.orientation, { x: -inset / view.scale, y: inset / view.scale })
	const corner = rectCorner(visible, view.orientation, 'top-right')
	return { x: corner.x + step.x, y: corner.y + step.y }
}

// Returns the part of an image inside the visible region of a view, or undefined when none is.
export function visibleImage(image: Size, view: OverlayView): Rect | undefined {
	const x = Math.max(0, view.visible.x)
	const y = Math.max(0, view.visible.y)
	const right = Math.min(image.width, view.visible.x + view.visible.width)
	const bottom = Math.min(image.height, view.visible.y + view.visible.height)
	return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined
}
