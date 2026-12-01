import type { EquatorialCoordinate } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { sphericalSeparation } from 'nebulosa/src/math/numerical/geometry'
import { formatDegrees } from '../format'
import { formatApparentSize } from './format'

// Field of view of the Sky map: the angular width of the sky shown across the middle row of the view, measured along that
// row on the map's own projection, so it holds at any zoom, past 180° when the whole sky disk is shown, and where part of
// the row falls outside the projected sky (off the disk, or below the horizon of the local sky). Pure functions over the
// map's unprojection; angles are radians, screen positions map-local pixels.

// Points sampled along the middle row of the view; the sky between two neighbours is taken along the great circle that
// joins them, which this close differs from the curve the row traces on the sky by far less than a percent.
const ROW_SAMPLES = 64

// Halvings that locate where the row enters or leaves the projected sky between two samples, to a 2⁻¹² part of their
// spacing.
const EDGE_HALVINGS = 12

// Unprojection of map-local screen pixels to the sky (Celestial.screenToEquatorial): null outside the projected sky.
export type ScreenUnprojection = (x: number, y: number) => EquatorialCoordinate | null

// Angular distance in radians between two coordinates.
function separation(a: EquatorialCoordinate, b: EquatorialCoordinate) {
	return sphericalSeparation(a.rightAscension, a.declination, b.rightAscension, b.declination)
}

// Returns the sky point nearest to `outside` on the segment from x `inside` (projected) to x `outside` (not projected) of
// row y, located by EDGE_HALVINGS halvings; the last projected point found.
function edgePoint(unproject: ScreenUnprojection, inside: number, outside: number, y: number, found: EquatorialCoordinate) {
	let point = found

	for (let i = 0; i < EDGE_HALVINGS; i++) {
		const middle = (inside + outside) / 2
		const sky = unproject(middle, y)

		if (sky) {
			inside = middle
			point = sky
		} else {
			outside = middle
		}
	}

	return point
}

// Returns the angular width in radians of the sky across the middle row of a view `width` × `height` pixels, the length
// along that row of the parts that show the sky; 0 when none does.
export function viewFieldWidth(unproject: ScreenUnprojection, width: number, height: number) {
	if (!(width > 0 && height > 0)) return 0

	const y = height / 2
	let total = 0
	let previousX = 0
	let previous = unproject(0, y)

	for (let i = 1; i <= ROW_SAMPLES; i++) {
		const x = (width * i) / ROW_SAMPLES
		const point = unproject(x, y)

		if (previous && point) total += separation(previous, point)
		else if (previous) total += separation(previous, edgePoint(unproject, previousX, x, y, previous))
		else if (point) total += separation(edgePoint(unproject, x, previousX, y, point), point)

		previous = point
		previousX = x
	}

	return total
}

// Formats a field of view as the framings show their fields (formatFieldSize): degrees with two decimals from 1°, else
// arcminutes or arcseconds ("62.40°", "12.35′", "45″").
export function formatViewField(angle: number) {
	return angle >= Math.PI / 180 ? formatDegrees(angle, 2) : formatApparentSize(angle)
}
