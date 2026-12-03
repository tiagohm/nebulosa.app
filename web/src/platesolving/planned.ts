import { imageTopPositionAngle, positionAngleError } from 'nebulosa/src/astrometry/wcs/orientation'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { deg } from 'nebulosa/src/math/units/angle'
import { type FramePoint, framePolygon } from '../framing/geometry'
import type { Point, Size } from '../viewer/transform'
import { pointAt, skyAt } from './wcs'

// Planned frame of a solved image: a saved framing's outline drawn over the image at a sky position (the target of Target
// Offset, else the solved center), and how the image's own orientation compares with the framing's rotation. Both are
// the position angle of the image top, from north through east, ICRS; the image's is read at its center, where it holds
// for any target on the same pier side of an equatorial mount. A rectangle covers the same footprint at θ and θ + 180°
// and on a mirrored image, so the outline needs no conversion and the difference is given wrapped to a half turn first.
// Pure: angles are radians unless named in degrees, points are viewer coordinates (image pixels, origin at the top-left
// corner of the first pixel).

// Points interpolated along each edge of the outline, so its sides follow the distortion of the solution.
const SAMPLES_PER_EDGE = 16

// Field of view and rotation of the framing planned.
export interface PlannedFraming {
	// Angular width of the sensor, radians, below π.
	readonly width: number
	// Angular height of the sensor, radians, below π.
	readonly height: number
	// Position angle of the sensor's top edge, degrees from north through east, [0, 360).
	readonly rotation: number
}

// Planned frame over an image.
export interface PlannedFrame {
	// Outline in viewer coordinates, one polyline per run of points the solution projects, closed when unbroken.
	readonly outline: readonly (readonly Point[])[]
	// Top edge in viewer coordinates, from its left to its right corner; absent when a point of it cannot be projected.
	readonly top?: readonly Point[]
	// Center of the outline in viewer coordinates; absent when it cannot be projected.
	readonly center?: Point
	// Position angle of the image top at the image center, radians, [0, 2π); absent when the solution gives none there.
	readonly measured?: number
	// Planned minus measured position angle wrapped to (−π/2, π/2], the difference of the footprints; absent without a
	// measured one. Positive turns the field from north towards east.
	readonly halfTurnError?: number
	// Planned minus measured position angle wrapped to (−π, π], the difference of the physical orientations; absent
	// without a measured one.
	readonly fullTurnError?: number
	// Whether every point of the outline projects inside the image.
	readonly fits: boolean
	// Smallest distance from a point of the outline to the border of the image, in pixels, negative for a point outside;
	// absent when a point cannot be projected.
	readonly margin?: number
}

// Returns the sky position of the center of an image, [right ascension, declination] in radians, through its solution;
// undefined when it cannot be unprojected.
export function imageCenter(solution: FitsHeader, image: Size): readonly [number, number] | undefined {
	return skyAt(solution, { x: image.width / 2, y: image.height / 2 })
}

// Returns the planned frame of a framing over an image of a size through its solution, centered at a sky position
// ([right ascension, declination] in radians, in the frame of the solution).
export function plannedFrame(solution: FitsHeader, image: Size, framing: PlannedFraming, center: readonly [number, number]): PlannedFrame {
	const point: FramePoint = { rightAscension: center[0], declination: center[1] }
	const points = framePolygon(point, framing.width, framing.height, deg(framing.rotation), SAMPLES_PER_EDGE).map(({ rightAscension, declination }) => pointAt(solution, rightAscension, declination))
	const outline: Point[][] = []
	let run: Point[] = []
	let fits = true
	let margin: number | undefined = Number.POSITIVE_INFINITY

	for (const each of points) {
		if (!each) {
			fits = false
			margin = undefined
			if (run.length > 1) outline.push(run)
			run = []
			continue
		}

		run.push(each)
		const distance = Math.min(each.x, image.width - each.x, each.y, image.height - each.y)
		if (distance < 0) fits = false
		if (margin !== undefined) margin = Math.min(margin, distance)
	}

	// The outline is closed, so a break leaves its last run continuing into its first.
	if (outline.length > 0 && run.length > 1 && points[0]) outline[0] = [...run, ...outline[0].slice(1)]
	else if (run.length > 1) outline.push(run)
	const edge = points.slice(0, SAMPLES_PER_EDGE + 1)
	const top = edge.filter((each): each is Point => each !== undefined)
	const measured = imageTopPositionAngle(solution, (image.width + 1) / 2, (image.height + 1) / 2)
	const planned = deg(framing.rotation)
	const middle = pointAt(solution, center[0], center[1])

	return {
		outline,
		...(top.length === edge.length && { top }),
		...(middle && { center: middle }),
		...(measured !== undefined && { measured, halfTurnError: positionAngleError(planned, measured, true), fullTurnError: positionAngleError(planned, measured, false) }),
		fits,
		...(margin !== undefined && Number.isFinite(margin) && { margin }),
	}
}
