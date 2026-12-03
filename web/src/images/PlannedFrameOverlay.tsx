import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { useMemo } from 'react'
import { isFraming } from '../framing/geometry'
import { frameColor } from '../framing/palette'
import { isSetupFraming, useResolvedFramings } from '../framing/resolve'
import { type AstrometricMarker, type AstrometryTarget, targetPosition } from '../platesolving/measurement'
import { imageCenter, plannedFrame } from '../platesolving/planned'
import { uprightAt } from '../viewer/orientation'
import { OVERLAY_LABEL_PX, overlayHalo } from '../viewer/overlayText'
import type { OverlayView, Point, Size } from '../viewer/transform'

// Planned framing of Target Offset over the shared image viewer: the outline of the saved framing chosen, dashed in its
// colour, at the target of Target Offset or at the solved centre without one, with its top edge solid and marked by a
// triangle pointing out of it, so a half turn shows, and its name above that mark. The outline may extend beyond the
// image. Sizes are constant on screen, and the name reads upright whatever the orientation of the view.

// Size of the triangle that marks the top edge, in screen pixels.
const TOP_MARK = 7

// Gap between the triangle and the name of the framing, in screen pixels.
const LABEL_GAP = 6

export interface PlannedFrameOverlayProps {
	// Selected solution of the image shown.
	readonly solution: PlateSolution
	// Size of the image shown, in pixels.
	readonly image: Size
	// Zoom and visible region of the viewer.
	readonly view: OverlayView
	// Id of the saved framing planned.
	readonly framingId: string
	// Target of the document; absent without one.
	readonly target?: AstrometryTarget
	// Markers of the document, for a marker target.
	readonly markers: readonly AstrometricMarker[]
}

// Planned framing over the image; nothing when the framing is gone, has no field, or cannot be placed.
export function PlannedFrameOverlay({ solution, image, view, framingId, target, markers }: PlannedFrameOverlayProps) {
	const framing = useResolvedFramings().find((each) => each.id === framingId && !isSetupFraming(each.id))
	const field = framing?.field
	const width = field && isFraming(field) ? field.width : undefined
	const height = field && isFraming(field) ? field.height : undefined
	const rotation = framing?.optics.rotation
	const planned = useMemo(() => {
		if (width === undefined || height === undefined || rotation === undefined) return undefined
		const center = targetPosition(target, markers, solution) ?? imageCenter(solution, image)
		return center && plannedFrame(solution, { width: image.width, height: image.height }, { width, height, rotation }, center)
	}, [solution, image.width, image.height, width, height, rotation, target, markers])
	if (!framing || !planned) return null

	const unit = 1 / view.scale
	const color = frameColor(framing.color)
	const mark = planned.top && planned.center && topMark(planned.top, planned.center, unit)
	const text = { fill: color, ...overlayHalo(unit), fontSize: OVERLAY_LABEL_PX * unit, className: 'font-mono' }

	return (
		<g fill="none" stroke={color}>
			{planned.outline.map((run) => (
				<polyline key={`${run[0].x} ${run[0].y}`} points={polylinePoints(run)} strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
			))}
			{planned.top && <polyline points={polylinePoints(planned.top)} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
			{mark && (
				<>
					<path d={`M${mark.left.x} ${mark.left.y}L${mark.tip.x} ${mark.tip.y}L${mark.right.x} ${mark.right.y}Z`} fill={color} stroke="none" />
					<text x={mark.label.x} y={mark.label.y} transform={uprightAt(view, mark.label)} textAnchor="middle" dominantBaseline="central" {...text}>
						{framing.name}
					</text>
				</>
			)}
		</g>
	)
}

// Returns the points of a polyline as the attribute of an SVG polyline.
function polylinePoints(points: readonly Point[]) {
	return points.map(({ x, y }) => `${x},${y}`).join(' ')
}

// Triangle at the middle of the top edge (viewer points from its left to its right corner) pointing away from the center
// of the outline, TOP_MARK screen pixels from its base to its tip, and where the name goes beyond it; unit is the viewer
// pixels of a screen pixel. Undefined when the edge and the center coincide.
function topMark(top: readonly Point[], center: Point, unit: number) {
	const middle = top[Math.floor(top.length / 2)]
	const dx = middle.x - center.x
	const dy = middle.y - center.y
	const length = Math.hypot(dx, dy)
	if (!(length > 0)) return undefined
	const ux = dx / length
	const uy = dy / length
	const size = TOP_MARK * unit
	const beyond = (TOP_MARK + LABEL_GAP + OVERLAY_LABEL_PX / 2) * unit
	return {
		left: { x: middle.x - uy * size, y: middle.y + ux * size },
		right: { x: middle.x + uy * size, y: middle.y - ux * size },
		tip: { x: middle.x + ux * size, y: middle.y + uy * size },
		label: { x: middle.x + ux * beyond, y: middle.y + uy * beyond },
	}
}
