// Outline colour of each framing, read once from the `frame-*` design tokens of `web/src/index.css`, for the canvases that
// draw framings (the Framing preview and the Sky), with the swatch class that shows the same colour in a legend. A
// saved framing keeps the colour it was given when created (its `color`), so renaming one or adding another never
// repaints it; the pseudo-framings of the Equipment Setup draw in neutrals, the Main Camera's in Starlight Cream
// (`ink-100`) and the Guide Camera's in a dimmer gray (`ink-300`). Outside a document (tests) every token reads a
// neutral gray.

// Number of framing colours, the `frame-1` to `frame-6` tokens (FRAMING_COLOR_COUNT of the API, which checks the range).
export const FRAME_COLOR_COUNT = 6

// Swatch class of each framing colour, in token order; written out so Tailwind emits them.
export const FRAME_SWATCHES = ['bg-frame-1', 'bg-frame-2', 'bg-frame-3', 'bg-frame-4', 'bg-frame-5', 'bg-frame-6'] as const

// Colour of a pseudo-framing of the Equipment Setup: its Main Camera or its Guide Camera.
export type SetupFrameColor = 'main' | 'guide'

// Colour of a framing: the index of a `frame-*` token for a saved one, or that of a camera of the Equipment Setup.
export type FrameColor = number | SetupFrameColor

// Swatch class of each pseudo-framing of the Equipment Setup.
const SETUP_SWATCHES: Readonly<Record<SetupFrameColor, string>> = { main: 'bg-ink-100', guide: 'bg-ink-300' }

// Value a token reads when no document defines it.
const FALLBACK = '#9c9a92'

// Colours read on first use, the framing tokens then those of the Main Camera and the Guide Camera, and again after
// invalidateFrameColors, as when the red night mode changes the tokens.
let colors: readonly string[] | undefined

// Forgets the colours read, so the next drawing reads the tokens of the document again.
export function invalidateFrameColors() {
	colors = undefined
}

// Returns the index, 0 to FRAME_COLOR_COUNT − 1, of a stored colour, folding one out of range into it.
export function frameColorIndex(color: number) {
	const index = Math.trunc(color)
	return ((index % FRAME_COLOR_COUNT) + FRAME_COLOR_COUNT) % FRAME_COLOR_COUNT
}

// Returns the CSS colour of a framing colour, reading the tokens of the document on first use.
export function frameColor(color: FrameColor) {
	if (!colors) {
		const style = typeof document === 'undefined' ? undefined : getComputedStyle(document.documentElement)
		const read = (token: string) => style?.getPropertyValue(token).trim() || FALLBACK
		colors = [...Array.from({ length: FRAME_COLOR_COUNT }, (_, i) => read(`--color-frame-${i + 1}`)), read('--color-ink-100'), read('--color-ink-300')]
	}

	return colors[color === 'main' ? FRAME_COLOR_COUNT : color === 'guide' ? FRAME_COLOR_COUNT + 1 : frameColorIndex(color)]
}

// Returns the swatch class of a framing colour.
export function frameSwatch(color: FrameColor) {
	return typeof color === 'number' ? FRAME_SWATCHES[frameColorIndex(color)] : SETUP_SWATCHES[color]
}

// Returns the colour to give a new framing: the first of the least used by the framings there are, so the first six
// framings never share one and later ones repeat the rarest.
export function nextFrameColor(used: readonly number[]) {
	const counts = Array.from({ length: FRAME_COLOR_COUNT }, () => 0)
	for (const color of used) counts[frameColorIndex(color)]++
	return counts.indexOf(Math.min(...counts))
}
