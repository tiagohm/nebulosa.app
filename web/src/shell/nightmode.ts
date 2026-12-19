import { proxy, subscribe } from 'valtio'
import type { ViewEntry } from '../profile/view'

// Red night mode of this browser: whether the chrome is drawn in the deep red palette of web/src/index.css, which spares
// the dark adaptation of the eyes at the telescope, and how bright image content is drawn meanwhile. The choice belongs
// to the browser beside the rig, kept across its restarts, never to the profile. Images are never tinted, only dimmed by
// the viewer brightness limit; the canvases that read the colour tokens (the Sky, the framings, the orbits) read them
// again when the mode changes.

// Lowest, highest, and default viewer brightness limit of the red mode, as a CSS brightness factor of image content.
export const NIGHT_IMAGE_BRIGHTNESS_MIN = 0.2
export const NIGHT_IMAGE_BRIGHTNESS_MAX = 1
export const NIGHT_IMAGE_BRIGHTNESS_DEFAULT = 0.6

// Red night mode of this browser.
export interface NightModeState {
	// Whether the chrome is drawn in the red palette.
	enabled: boolean
	// Brightness factor image content is drawn with while it is, in [NIGHT_IMAGE_BRIGHTNESS_MIN, NIGHT_IMAGE_BRIGHTNESS_MAX].
	imageBrightness: number
	// Number of changes of the mode, which the canvases that read the colour tokens follow to draw again.
	revision: number
}

// Red night mode of the tab, whose choice is kept by nightModeEntry.
export const nightMode = proxy<NightModeState>({ enabled: false, imageBrightness: NIGHT_IMAGE_BRIGHTNESS_DEFAULT, revision: 0 })

// Returns a brightness factor within the limits of the red mode.
export function clampImageBrightness(value: number) {
	return Number.isFinite(value) ? Math.min(NIGHT_IMAGE_BRIGHTNESS_MAX, Math.max(NIGHT_IMAGE_BRIGHTNESS_MIN, value)) : NIGHT_IMAGE_BRIGHTNESS_DEFAULT
}

// Keeps the red mode of this browser and its viewer brightness limit.
export function nightModeEntry(state: NightModeState): ViewEntry {
	return {
		name: 'nightMode',
		store: state,
		restore: (value) => {
			if (typeof value !== 'object' || value === null) return
			const { enabled, imageBrightness } = value as Partial<NightModeState>
			if (enabled === true) state.enabled = true
			if (typeof imageBrightness === 'number') state.imageBrightness = clampImageBrightness(imageBrightness)
		},
		value: () => (state.enabled || state.imageBrightness !== NIGHT_IMAGE_BRIGHTNESS_DEFAULT ? { enabled: state.enabled, imageBrightness: state.imageBrightness } : undefined),
	}
}

// Page the mode is applied to.
export type NightModePage = Pick<Document, 'documentElement' | 'head' | 'createElement'>

// Applies the mode to a page: the attribute of its root that selects the red palette, the brightness of image content,
// and the theme colour of the browser's chrome (the colour of the base token).
export function applyNightMode(state: Pick<NightModeState, 'enabled' | 'imageBrightness'>, page: NightModePage = document) {
	const root = page.documentElement
	if (state.enabled) root.dataset.nightMode = 'red'
	else delete root.dataset.nightMode
	root.style.setProperty('--night-image-brightness', String(clampImageBrightness(state.imageBrightness)))
	let meta = page.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')

	if (!meta) {
		meta = page.createElement('meta')
		meta.name = 'theme-color'
		page.head.append(meta)
	}

	meta.content = state.enabled ? 'rgb(18 1 1)' : '#141413'
}

// Applies the mode now and on every change, and calls redraw (which reads the colour tokens again) when it is turned on or
// off, after raising the revision the canvases follow. Returns a function that stops following it.
export function watchNightMode(state: NightModeState, redraw: () => void, page: NightModePage = document): () => void {
	let enabled = state.enabled
	applyNightMode(state, page)
	if (enabled) redraw()

	return subscribe(state, () => {
		applyNightMode(state, page)
		if (state.enabled === enabled) return
		enabled = state.enabled
		redraw()
		state.revision++
	})
}
