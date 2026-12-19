import { describe, expect, test } from 'bun:test'
import { join } from 'path'
import { proxy } from 'valtio'
import { applyNightMode, clampImageBrightness, NIGHT_IMAGE_BRIGHTNESS_DEFAULT, type NightModePage, type NightModeState, nightModeEntry, watchNightMode } from './nightmode'

const WEB = join(import.meta.dir, '..', '..')

// Colour tokens of a block of the stylesheet, by name.
function tokensOf(css: string) {
	return new Map([...css.matchAll(/(--color-[a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
}

// Relative luminance of an sRGB colour of 0 to 255 channels.
function luminance(r: number, g: number, b: number) {
	const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

describe('red palette', async () => {
	const css = await Bun.file(join(WEB, 'src', 'index.css')).text()
	const start = css.indexOf(":root[data-night-mode='red'] {")
	const red = tokensOf(css.slice(start, css.indexOf('}', start)))
	const themed = tokensOf(css.slice(0, start))

	test('overrides every colour token of the themes', () => {
		expect(themed.size).toBeGreaterThan(50)
		for (const name of themed.keys()) expect(red.has(name), name).toBeTrue()
	})

	test('keeps green equal to blue, at most 0.15 of red, and every token under a luminance of 0.25', () => {
		for (const [name, value] of red) {
			const match = /^rgb\((\d+) (\d+) (\d+)\)$/.exec(value)
			expect(match, name).not.toBeNull()
			const [r, g, b] = match!.slice(1).map(Number)
			expect(g, name).toBe(b)
			expect(g, name).toBeLessThanOrEqual(0.15 * r)
			expect(luminance(r, g, b), name).toBeLessThanOrEqual(0.25)
		}
	})

	test('dims image content without dropping the filters of the utilities on the same element', () => {
		const rule = /:root\[data-night-mode='red'\] \.night-image \{\s*filter: ([^;]+);/.exec(css)
		expect(rule).not.toBeNull()
		for (const name of ['blur', 'brightness', 'contrast', 'grayscale', 'hue-rotate', 'invert', 'saturate', 'sepia', 'drop-shadow']) expect(rule![1]).toContain(`var(--tw-${name},)`)
	})
})

test('no colour literal escapes the tokens outside the files allowed', async () => {
	// Files whose colours are not chrome: fallbacks before the tokens are read, the black halos and shadows of the map,
	// the B-V colours of the stars (off in red mode), the tiles of the world map (mapped to red by .night-red), and the theme colour of the browser's chrome.
	const allowed = new Set(['src/framing/palette.ts', 'src/sky/palette.ts', 'src/sky/celestial/options.ts', 'src/sky/celestial/drawing.ts', 'src/sky/celestial/layers.ts', 'src/sky/planetarium.ts', 'src/tools/orbitalmechanics/scene.ts', 'src/ui/worldmap.worker.ts', 'src/shell/nightmode.ts'])
	const found: string[] = []

	for await (const file of new Bun.Glob('src/**/*.{ts,tsx}').scan({ cwd: WEB })) {
		const path = file.replaceAll('\\', '/')
		if (path.includes('.test.') || allowed.has(path)) continue
		// Black shadows and scrims are in the red gamut (all channels 0).
		const text = (await Bun.file(join(WEB, path)).text()).replaceAll(/rgba?\(0[,_\s]+0[,_\s]+0[,_/)\s]/g, '')
		if (/['"`]#[0-9a-fA-F]{3,8}['"`]|rgba?\(|hsla?\(|oklch\(/.test(text)) found.push(path)
	}

	expect(found).toEqual([])
})

describe('state', () => {
	test('is kept per browser, with the image brightness within its limits', () => {
		const state = proxy<NightModeState>({ enabled: false, imageBrightness: NIGHT_IMAGE_BRIGHTNESS_DEFAULT, revision: 0 })
		const entry = nightModeEntry(state)
		expect(entry.value()).toBeUndefined()
		entry.restore({ enabled: true, imageBrightness: 5 })
		expect(state).toMatchObject({ enabled: true, imageBrightness: 1 })
		expect(entry.value()).toEqual({ enabled: true, imageBrightness: 1 })
		expect(clampImageBrightness(0.05)).toBe(0.2)
	})

	test('sets the attribute, the image brightness, and the theme colour, and draws the canvases again on a change', () => {
		const root = {
			dataset: {} as Record<string, string>,
			style: {
				values: new Map<string, string>(),
				setProperty(name: string, value: string) {
					this.values.set(name, value)
				},
			},
		}
		const metas: { name: string; content: string }[] = []
		const page = { documentElement: root, head: { querySelector: () => metas[0] ?? null, append: (meta: { name: string; content: string }) => metas.push(meta) }, createElement: () => ({ name: '', content: '' }) } as unknown as NightModePage
		const state = proxy<NightModeState>({ enabled: false, imageBrightness: 0.5, revision: 0 })
		let redraws = 0
		applyNightMode(state, page)
		expect(root.dataset.nightMode).toBeUndefined()
		expect(root.style.values.get('--night-image-brightness')).toBe('0.5')
		expect(metas[0].content).toBe('#141413')

		const stop = watchNightMode(state, () => redraws++, page)
		state.enabled = true
		return Promise.resolve().then(() => {
			expect(root.dataset.nightMode).toBe('red')
			expect(metas[0].content).toBe('rgb(18 1 1)')
			expect(redraws).toBe(1)
			expect(state.revision).toBe(1)
			stop()
		})
	})
})
