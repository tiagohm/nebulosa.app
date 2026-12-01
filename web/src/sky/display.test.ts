import { expect, test } from 'bun:test'
import { applySkyDisplay, isSkyLayerAvailable, SKY_LAYERS, type SkyDisplayTarget } from './display'

// Map that records the calls of the display preferences.
function fakeMap() {
	const layers: Record<string, boolean> = {}
	const lines: Record<string, boolean> = {}
	const state = { labels: undefined as boolean | undefined, magnitude: undefined as number | undefined, allSmallBodies: undefined as boolean | undefined }

	const target: SkyDisplayTarget = {
		setLayerVisible: (id, visible) => (layers[id] = visible),
		setReferenceLineVisible: (line, visible) => (lines[line] = visible),
		setStarLabelsVisible: (visible) => (state.labels = visible),
		setMagnitudeLimit: (limit) => (state.magnitude = limit),
		setAllSmallBodiesVisible: (visible) => (state.allSmallBodies = visible),
	}

	return { target, layers, lines, state }
}

test('defaults keep the map as it was', () => {
	const { target, layers, lines, state } = fakeMap()
	applySkyDisplay(target, undefined, true, 7)

	expect(layers).toEqual({ stars: true, deepSky: true, movingBodies: true, satellites: true, constellations: true, constellationBoundaries: false, constellationLabels: true, grid: true, azimuthalGrid: false, eclipticGrid: false })
	expect(lines).toEqual({ celestialEquator: true, ecliptic: true, localMeridian: true })
	expect(state).toEqual({ labels: true, magnitude: 7, allSmallBodies: false })
})

test('preferences are applied, and the local meridian only on the local sky', () => {
	const { target, layers, lines, state } = fakeMap()
	applySkyDisplay(target, { layers: { deepSky: false, satellites: false, starLabels: false, ecliptic: false, constellationBoundaries: true, azimuthalGrid: true, eclipticGrid: true }, magnitudeLimit: 4.5, allSmallBodies: true }, false, 7)

	expect(layers.deepSky).toBe(false)
	expect(layers.satellites).toBe(false)
	expect(layers.movingBodies).toBe(true)
	expect(layers.constellationBoundaries).toBe(true)
	expect(layers.azimuthalGrid).toBe(false)
	expect(layers.eclipticGrid).toBe(true)
	expect(lines).toEqual({ celestialEquator: true, ecliptic: false, localMeridian: false })
	expect(state).toEqual({ labels: false, magnitude: 4.5, allSmallBodies: true })
})

test('only the azimuthal grid and the local meridian are missing from the equatorial chart', () => {
	expect(SKY_LAYERS.filter((layer) => !isSkyLayerAvailable(layer, false)).map((layer) => layer.id)).toEqual(['azimuthalGrid', 'localMeridian'])
	expect(SKY_LAYERS.every((layer) => isSkyLayerAvailable(layer, true))).toBe(true)
})
