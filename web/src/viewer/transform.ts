import { isUpright, type Orientation, orientationMatrix, orientedSize } from './orientation'

// View geometry of the image viewer: how image pixels map to viewport pixels, and the zoom and pan
// operations on that mapping. Image coordinates have their origin at the top-left corner of the first
// pixel, with x growing right and y down, in image pixels; viewport coordinates are CSS pixels from the
// top-left corner of the viewport. The image may be shown turned by quarter turns and mirrored (orientation.ts);
// every function here keeps the orientation of the view it is given.

// Width and height, in pixels.
export interface Size {
	// Width, in pixels.
	readonly width: number
	// Height, in pixels.
	readonly height: number
}

// Point, in the pixels of its coordinate space.
export interface Point {
	// Horizontal coordinate, growing right.
	readonly x: number
	// Vertical coordinate, growing down.
	readonly y: number
}

// Axis-aligned rectangle, in the pixels of its coordinate space.
export interface Rect extends Point, Size {}

// What an overlay needs of the current view: the zoom and the part of the image on screen.
export interface OverlayView {
	// Viewport pixels per image pixel; a length of n screen pixels is n / scale image pixels.
	readonly scale: number
	// Region of the image inside the viewport, in image coordinates; it may extend beyond the image. Under a turned
	// orientation it is still a rectangle in image coordinates, whose edges are the edges of the viewport.
	readonly visible: Rect
	// How the image is turned and mirrored on screen; absent when upright. Text and aids placed on screen use the
	// helpers of orientation.ts with it.
	readonly orientation?: Orientation
}

// Mapping from image to viewport coordinates: viewport = M × image × scale + offset, where M is the matrix of the
// orientation (the identity when absent).
export interface ViewTransform {
	// Viewport pixels per image pixel; 1 shows the image at actual size.
	readonly scale: number
	// Viewport x of the image origin, in viewport pixels.
	readonly x: number
	// Viewport y of the image origin, in viewport pixels.
	readonly y: number
	// How the image is turned and mirrored on screen; absent when upright.
	readonly orientation?: Orientation
}

// Smallest scale, in viewport pixels per image pixel: a 64-fold reduction.
export const MIN_SCALE = 1 / 64

// Largest scale, in viewport pixels per image pixel: each image pixel 32 viewport pixels wide.
export const MAX_SCALE = 512

// Scale factor of one zoom-in step; zoom-out divides by it.
export const ZOOM_STEP = 1.25

// Restricts a scale to [MIN_SCALE, MAX_SCALE].
export function clampScale(scale: number): number {
	return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

// Returns the transform that shows an image at a scale, centered in the viewport, with an orientation.
export function centered(image: Size, viewport: Size, scale: number, orientation?: Orientation): ViewTransform {
	return around({ x: image.width / 2, y: image.height / 2 }, clampScale(scale), viewport, orientation)
}

// Returns the transform that fits the whole image in the viewport, centered, with an orientation: a turned image
// fits by the size it takes on screen. An empty image or viewport gives the actual size.
export function fit(image: Size, viewport: Size, orientation?: Orientation): ViewTransform {
	if (image.width <= 0 || image.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return centered(image, viewport, 1, orientation)
	const shown = orientedSize(image, orientation)
	return centered(image, viewport, Math.min(viewport.width / shown.width, viewport.height / shown.height), orientation)
}

// Scales the view by factor around a viewport point, which keeps showing the same image point.
export function zoomAt(view: ViewTransform, factor: number, at: Point): ViewTransform {
	const scale = clampScale(view.scale * factor)
	const ratio = scale / view.scale
	return { ...view, scale, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio }
}

// Moves the image by a distance in viewport pixels.
export function panBy(view: ViewTransform, dx: number, dy: number): ViewTransform {
	return { ...view, x: view.x + dx, y: view.y + dy }
}

// Returns the image point under a viewport point.
export function toImage(view: ViewTransform, point: Point): Point {
	const [a, b, c, d] = orientationMatrix(view.orientation)
	const x = (point.x - view.x) / view.scale
	const y = (point.y - view.y) / view.scale
	// The orientation matrix is orthogonal: its inverse is its transpose.
	return { x: a * x + c * y, y: b * x + d * y }
}

// Returns the region of the image a viewport shows, in image coordinates: the box of the viewport's corners, exact
// since an orientation only turns by quarter turns.
export function visibleRegion(view: ViewTransform, viewport: Size): Rect {
	const a = toImage(view, { x: 0, y: 0 })
	const b = toImage(view, { x: viewport.width, y: viewport.height })
	const x = Math.min(a.x, b.x)
	const y = Math.min(a.y, b.y)
	return { x, y, width: Math.max(a.x, b.x) - x, height: Math.max(a.y, b.y) - y }
}

// Returns the six values (a, b, c, d, e, f) of the CSS or SVG matrix() of a transform, which maps an image point
// (x, y) to the viewport point (a·x + c·y + e, b·x + d·y + f).
export function transformMatrix(view: ViewTransform): readonly [number, number, number, number, number, number] {
	const [a, b, c, d] = orientationMatrix(view.orientation)
	const s = view.scale
	return [a * s, c * s, b * s, d * s, view.x, view.y]
}

// Returns the integer coordinates of the image pixel containing an image point, or undefined when the
// point is outside the image.
export function pixelAt(image: Size, point: Point): Point | undefined {
	const x = Math.floor(point.x)
	const y = Math.floor(point.y)
	return x >= 0 && y >= 0 && x < image.width && y < image.height ? { x, y } : undefined
}

// View of an image as its owner keeps it: fitted to the viewport, or a scale and the image point at the
// viewport center. A fitted view may also keep an image point at the viewport center, at the scale that fits
// the image, such as an object centered without changing the zoom. Keeping the center in image pixels, rather
// than the offset in viewport pixels, keeps the same part of the image centered when the viewport is resized.
// Either may turn and mirror the image on screen (orientation, absent when upright), which every change of zoom,
// pan, or image keeps.
export type ViewerView = { readonly kind: 'fit'; readonly center?: Point; readonly orientation?: Orientation } | { readonly kind: 'manual'; readonly scale: number; readonly center: Point; readonly orientation?: Orientation }

// View of an image just opened: fitted to the viewport.
export const FIT_VIEW: ViewerView = { kind: 'fit' }

// Returns the transform that shows an image with a view in a viewport.
export function viewTransform(view: ViewerView, image: Size, viewport: Size): ViewTransform {
	if (view.kind === 'manual') return around(view.center, clampScale(view.scale), viewport, view.orientation)
	const fitted = fit(image, viewport, view.orientation)
	return view.center ? around(view.center, fitted.scale, viewport, view.orientation) : fitted
}

// Returns the transform that shows an image point at the viewport center at a scale (viewport pixels per image
// pixel), with an orientation; an upright one is left out of the transform.
function around(center: Point, scale: number, viewport: Size, orientation?: Orientation): ViewTransform {
	const [a, b, c, d] = orientationMatrix(orientation)
	const x = viewport.width / 2 - (a * center.x + b * center.y) * scale
	const y = viewport.height / 2 - (c * center.x + d * center.y) * scale
	return isUpright(orientation) ? { scale, x, y } : { scale, x, y, orientation }
}

// Returns a view that keeps the zoom of another and shows an image point at the viewport center.
export function centerView(view: ViewerView, center: Point): ViewerView {
	return { ...view, center }
}

// Returns a view that keeps the zoom and center of another and shows the image with an orientation; an upright one
// is left out of the view.
export function withOrientation(view: ViewerView, orientation: Orientation): ViewerView {
	const { orientation: _, ...rest } = view
	return isUpright(orientation) ? rest : { ...rest, orientation }
}

// Returns the manual view of a transform shown in a viewport, with its orientation.
export function manualView(view: ViewTransform, viewport: Size): ViewerView {
	const center = toImage(view, { x: viewport.width / 2, y: viewport.height / 2 })
	return isUpright(view.orientation) ? { kind: 'manual', scale: view.scale, center } : { kind: 'manual', scale: view.scale, center, orientation: view.orientation }
}

// Returns the view of an image of size to that replaces one of size from in the same viewer, such as the next
// frame of a camera. A fitted view stays fitted, and a view of an image of the same size is kept as it is. Otherwise
// the center keeps its position relative to the image size, and the scale of a manual view changes by the ratio of
// the widths, so the viewer shows the same fraction of the image (the same field after a change of binning); it
// stays within [MIN_SCALE, MAX_SCALE]. The orientation is kept. An empty size keeps the view.
export function adaptView(view: ViewerView, from: Size, to: Size): ViewerView {
	if (!view.center || (from.width === to.width && from.height === to.height)) return view
	if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) return view
	const center = { x: (view.center.x / from.width) * to.width, y: (view.center.y / from.height) * to.height }
	if (view.kind === 'fit') return { ...view, center }
	return { ...view, scale: clampScale((view.scale * from.width) / to.width), center }
}
