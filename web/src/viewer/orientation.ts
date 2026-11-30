import type { OverlayView, Point, Rect, Size } from './transform'

// Orientation of an image on screen: the eight ways a viewer can show it turned by quarter turns and mirrored (the
// dihedral group of the square). It is display-only: pixels, analyses, and every coordinate stay in native image
// pixels, and only the mapping from image to screen changes. This module holds the algebra of orientations, applied as
// screen-space operations, and the helpers an overlay uses to keep text and screen-placed aids upright and readable
// while it keeps drawing in image coordinates.

// Orientation of the image on screen: its x axis mirrored first when mirrored, then turned clockwise on screen by
// quarterTurns × 90°. Absent wherever an orientation is optional, it is UPRIGHT.
export interface Orientation {
	// Clockwise quarter turns on screen, after the mirror: 0, 90, 180, or 270 degrees.
	readonly quarterTurns: 0 | 1 | 2 | 3
	// Whether the image's x axis is reversed before the turn.
	readonly mirrored: boolean
}

// Linear part of the mapping from image to screen directions, row-major: screen = (a·x + b·y, c·x + d·y), with x right
// and y down in both spaces. Its entries are -1, 0, or 1 and it is orthogonal, so its inverse is its transpose.
export type OrientationMatrix = readonly [a: number, b: number, c: number, d: number]

// Edge of a rectangle, named in the space it belongs to (image or screen).
export type Edge = 'left' | 'right' | 'top' | 'bottom'

// Corner of the screen.
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

// The image as it is stored: not turned and not mirrored.
export const UPRIGHT: Orientation = { quarterTurns: 0, mirrored: false }

// Matrix of a clockwise quarter turn on screen (y down): image right becomes screen down.
const QUARTER_TURN: OrientationMatrix = [0, -1, 1, 0]

// Matrix that reverses the screen's x axis.
const MIRROR_X: OrientationMatrix = [-1, 0, 0, 1]

// Matrix that reverses the screen's y axis.
const MIRROR_Y: OrientationMatrix = [1, 0, 0, -1]

// Returns the product m × n of two orientation matrices: n applied first, then m.
// Adding 0 turns a -0 entry into 0, so transforms never write "-0".
function multiply(m: OrientationMatrix, n: OrientationMatrix): OrientationMatrix {
	return [m[0] * n[0] + m[1] * n[2] + 0, m[0] * n[1] + m[1] * n[3] + 0, m[2] * n[0] + m[3] * n[2] + 0, m[2] * n[1] + m[3] * n[3] + 0]
}

// Returns the matrix that maps image directions to screen directions under an orientation, UPRIGHT when absent.
export function orientationMatrix(orientation: Orientation = UPRIGHT): OrientationMatrix {
	let m: OrientationMatrix = orientation.mirrored ? MIRROR_X : [1, 0, 0, 1]
	for (let i = 0; i < orientation.quarterTurns; i++) m = multiply(QUARTER_TURN, m)
	return m
}

// Returns the orientation of a matrix made of quarter turns and mirrors; the inverse of orientationMatrix.
export function orientationOf(m: OrientationMatrix): Orientation {
	// A mirror reverses the handedness (determinant -1); undoing it leaves a pure turn, read from where image x goes.
	const mirrored = m[0] * m[3] - m[1] * m[2] < 0
	const turn = mirrored ? multiply(m, MIRROR_X) : m
	const quarterTurns = turn[0] === 1 ? 0 : turn[2] === 1 ? 1 : turn[0] === -1 ? 2 : 3
	return { quarterTurns, mirrored }
}

// Returns an orientation followed by a screen-space operation given as a matrix.
function then(orientation: Orientation | undefined, operation: OrientationMatrix): Orientation {
	return orientationOf(multiply(operation, orientationMatrix(orientation)))
}

// Returns the orientation turned a quarter clockwise on screen.
export function rotateClockwise(orientation?: Orientation): Orientation {
	return then(orientation, QUARTER_TURN)
}

// Returns the orientation turned a quarter counterclockwise on screen.
export function rotateCounterclockwise(orientation?: Orientation): Orientation {
	return then(orientation, multiply(QUARTER_TURN, multiply(QUARTER_TURN, QUARTER_TURN)))
}

// Returns the orientation mirrored left to right on screen, whatever it is turned by.
export function mirrorHorizontally(orientation?: Orientation): Orientation {
	return then(orientation, MIRROR_X)
}

// Returns the orientation mirrored top to bottom on screen, whatever it is turned by.
export function mirrorVertically(orientation?: Orientation): Orientation {
	return then(orientation, MIRROR_Y)
}

// Whether an orientation shows the image as it is stored; an absent one does.
export function isUpright(orientation?: Orientation): boolean {
	return !orientation || (orientation.quarterTurns === 0 && !orientation.mirrored)
}

// Whether the image's width runs along the screen's height (an odd number of quarter turns).
export function swapsAxes(orientation?: Orientation): boolean {
	return orientation !== undefined && orientation.quarterTurns % 2 === 1
}

// Returns the size an image takes on screen under an orientation, in the units of the size.
export function orientedSize(size: Size, orientation?: Orientation): Size {
	return swapsAxes(orientation) ? { width: size.height, height: size.width } : size
}

// Returns a short text of an orientation, such as "90°" or "90° mirrored", empty when upright.
export function formatOrientation(orientation?: Orientation): string {
	if (!orientation || isUpright(orientation)) return ''
	const turn = `${orientation.quarterTurns * 90}°`
	return orientation.mirrored ? (orientation.quarterTurns === 0 ? 'Mirrored' : `${turn} mirrored`) : turn
}

// Returns the screen direction of an image direction (both unitless vectors, x right and y down).
export function screenDirection(orientation: Orientation | undefined, vector: Point): Point {
	const [a, b, c, d] = orientationMatrix(orientation)
	return { x: a * vector.x + b * vector.y + 0, y: c * vector.x + d * vector.y + 0 }
}

// Returns the image direction of a screen direction, such as the image step that moves right on screen.
export function imageDirection(orientation: Orientation | undefined, vector: Point): Point {
	const [a, b, c, d] = orientationMatrix(orientation)
	return { x: a * vector.x + c * vector.y + 0, y: b * vector.x + d * vector.y + 0 }
}

// Direction of each edge of a rectangle, outward, x right and y down.
const EDGE_DIRECTIONS: Readonly<Record<Edge, Point>> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } }

// Returns the screen edge an image edge of the visible region becomes under an orientation.
export function screenEdgeOf(orientation: Orientation | undefined, edge: Edge): Edge {
	const { x, y } = screenDirection(orientation, EDGE_DIRECTIONS[edge])
	return x < 0 ? 'left' : x > 0 ? 'right' : y < 0 ? 'top' : 'bottom'
}

// Returns the size of the viewport an overlay view shows, in screen pixels.
export function overlayScreenSize(view: OverlayView): Size {
	const size = orientedSize(view.visible, view.orientation)
	return { width: size.width * view.scale, height: size.height * view.scale }
}

// Returns the screen position of an image point, in viewport pixels from the top-left corner of the viewport.
export function overlayToScreen(view: OverlayView, point: Point): Point {
	const { visible, scale } = view
	const screen = overlayScreenSize(view)
	const direction = screenDirection(view.orientation, { x: point.x - visible.x - visible.width / 2, y: point.y - visible.y - visible.height / 2 })
	return { x: screen.width / 2 + direction.x * scale, y: screen.height / 2 + direction.y * scale }
}

// Returns the image point at a screen position, in viewport pixels from the top-left corner of the viewport; the
// inverse of overlayToScreen.
export function overlayFromScreen(view: OverlayView, point: Point): Point {
	const { visible, scale } = view
	const screen = overlayScreenSize(view)
	const direction = imageDirection(view.orientation, { x: (point.x - screen.width / 2) / scale, y: (point.y - screen.height / 2) / scale })
	return { x: visible.x + visible.width / 2 + direction.x, y: visible.y + visible.height / 2 + direction.y }
}

// Returns the corner of a rectangle in image coordinates that shows at a corner of the screen under an orientation,
// such as the corner of the visible part of an image that is at the top right of the screen.
export function rectCorner(rect: Rect, orientation: Orientation | undefined, corner: Corner): Point {
	const direction = imageDirection(orientation, { x: corner.endsWith('left') ? -1 : 1, y: corner.startsWith('top') ? -1 : 1 })
	return { x: direction.x < 0 ? rect.x : rect.x + rect.width, y: direction.y < 0 ? rect.y : rect.y + rect.height }
}

// Returns the SVG transform that turns content drawn in image coordinates about a pivot so it reads upright and
// unmirrored on screen: around the pivot, x runs right and y down on screen, still in image pixels. A label offset
// from its anchor by (dx, dy) with the anchor as pivot ends up dx to the right and dy below it on screen. Undefined
// when the view is upright, since nothing needs turning.
export function uprightAt(view: Pick<OverlayView, 'orientation'>, pivot: Point): string | undefined {
	if (isUpright(view.orientation)) return undefined
	// The inverse of the orientation is its transpose; SVG matrix(a b c d e f) takes the columns of the matrix.
	const [a, b, c, d] = orientationMatrix(view.orientation)
	return `translate(${pivot.x} ${pivot.y}) matrix(${a} ${b} ${c} ${d} 0 0) translate(${-pivot.x} ${-pivot.y})`
}
