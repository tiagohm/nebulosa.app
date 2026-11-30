import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { useMemo } from 'react'
import { type Orientation, uprightAt } from '../viewer/orientation'
import { OVERLAY_LABEL_PX, overlayHalo } from '../viewer/overlayText'
import type { OverlayView, Point, Size } from '../viewer/transform'
import { skyDirections } from './wcs'

// Solved centre of a plate solution over the shared image viewer, used by the Images workspace for files and camera
// frames alike: a marker at the centre of the image and, when the orientation is drawn at the centre, arrows towards
// north and east from the WCS there (so they follow
// its rotation and parity). The directions are computed once per solution; zoom and pan only change sizes kept constant
// on screen. The grid is drawn apart (WcsGridOverlay), so it shows whether or not the centre does. It draws in image
// pixel coordinates and is a pure function of the solution and the image shown, which the caller guarantees is the
// image it solved; the letters read upright whatever the orientation of the view.

// Length of the direction arrows, in screen pixels.
const ARROW_LENGTH = 56

// Size of the centre marker, in screen pixels.
const MARKER_SIZE = 10

// Longest arrow as a fraction of the image's smaller dimension. When zoomed out past it, the arrows, marker, and labels
// shrink with the image instead of staying constant on screen; their strokes keep their width.
const MAX_ARROW_FRACTION = 0.25

// Width of the marker and arrow strokes, in screen pixels.
const SYMBOL_STROKE = 1.5

export interface WcsOverlayProps {
	// Solution drawn, of the image shown.
	readonly solution: PlateSolution
	// Size of the image shown, in pixels.
	readonly image: Size
	// Zoom and visible region of the viewer.
	readonly view: OverlayView
	// Whether the centre marker is drawn.
	readonly marker: boolean
	// Whether the north and east arrows are drawn from the centre.
	readonly arrows: boolean
}

// Centre and directions of a plate solution.
export function WcsOverlay({ solution, image, view, marker, arrows }: WcsOverlayProps) {
	const center = useMemo(() => ({ x: image.width / 2, y: image.height / 2 }), [image.width, image.height])
	const { north, east } = useMemo(() => skyDirections(solution, center), [solution, center])
	// Image pixels per screen pixel, capped so the arrows fit the image.
	const unit = Math.min(1 / view.scale, (MAX_ARROW_FRACTION * Math.min(image.width, image.height)) / ARROW_LENGTH)

	return (
		<g fill="none">
			{marker && (
				<g stroke="var(--color-ink-100)" strokeWidth={SYMBOL_STROKE}>
					<line x1={center.x - MARKER_SIZE * unit} y1={center.y} x2={center.x + MARKER_SIZE * unit} y2={center.y} vectorEffect="non-scaling-stroke" />
					<line x1={center.x} y1={center.y - MARKER_SIZE * unit} x2={center.x} y2={center.y + MARKER_SIZE * unit} vectorEffect="non-scaling-stroke" />
				</g>
			)}
			{arrows && north && <Arrow from={center} direction={north} unit={unit} orientation={view.orientation} label="N" color="var(--color-ink-100)" />}
			{arrows && east && <Arrow from={center} direction={east} unit={unit} orientation={view.orientation} label="E" color="var(--color-ink-200)" />}
		</g>
	)
}

interface ArrowProps {
	// Start of the arrow, in image pixels.
	readonly from: Point
	// Unit direction, in image pixels.
	readonly direction: Point
	// Image pixels per screen pixel of the symbol, at most the viewer's.
	readonly unit: number
	// Orientation of the view, which the letter is turned against to read upright; absent when upright.
	readonly orientation?: Orientation
	// Letter drawn past the tip.
	readonly label: string
	// Stroke and text color.
	readonly color: string
}

// Arrow of a sky direction, constant in length on screen unless capped by the image, with its letter.
function Arrow({ from, direction, unit, orientation, label, color }: ArrowProps) {
	const length = ARROW_LENGTH * unit
	const tip = { x: from.x + direction.x * length, y: from.y + direction.y * length }
	const head = 7 * unit
	// The two barbs of the head, 25° off the shaft.
	const barb = (angle: number) => {
		const cos = Math.cos(angle)
		const sin = Math.sin(angle)
		return `${tip.x - head * (direction.x * cos - direction.y * sin)} ${tip.y - head * (direction.x * sin + direction.y * cos)}`
	}
	const text = { x: from.x + direction.x * (length + OVERLAY_LABEL_PX * unit), y: from.y + direction.y * (length + OVERLAY_LABEL_PX * unit) }

	return (
		<g stroke={color}>
			<path d={`M${from.x} ${from.y}L${tip.x} ${tip.y}M${barb(0.44)}L${tip.x} ${tip.y}L${barb(-0.44)}`} strokeWidth={SYMBOL_STROKE} vectorEffect="non-scaling-stroke" />
			<text x={text.x} y={text.y} transform={uprightAt({ orientation }, text)} fill={color} {...overlayHalo(unit)} fontSize={OVERLAY_LABEL_PX * unit} textAnchor="middle" dominantBaseline="central">
				{label}
			</text>
		</g>
	)
}
