// Text an overlay writes over an image (labels of objects, grid lines, measurements, markers, and their readouts): one
// label size and one dark outline that keeps it legible over stars and nebulosity, in screen pixels, which an overlay
// scales by its unit (image pixels per screen pixel) so the text keeps its size at every zoom.

// Size of an overlay label, in screen pixels.
export const OVERLAY_LABEL_PX = 11

// Width of the dark outline drawn under overlay text, in screen pixels.
export const OVERLAY_HALO_PX = 3

// Returns the attributes of the outline of overlay text at `unit` image pixels per screen pixel: the darkest base,
// mostly opaque, drawn under the fill with round joins so it never spikes at the corners of a glyph.
export function overlayHalo(unit: number) {
	return { stroke: 'var(--color-base-000)', strokeOpacity: 0.85, strokeWidth: OVERLAY_HALO_PX * unit, strokeLinejoin: 'round', paintOrder: 'stroke' } as const
}
