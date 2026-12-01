import type { ResolvedReferenceLinesOptions } from './celestial/celestial'

// What the star map shows: the layers the map really has that a user may turn on and off, and the
// faintest stars drawn. Preferences are kept in the profile and applied to the map in place, so changing
// them never recreates the map, reloads its data, or moves its view. Every moving body (Sun, Moon,
// planets, asteroids, and comets) shares one layer of the map, so they are shown or hidden together. Artificial
// satellites have a layer of their own: hidden, no satellite is drawn, neither the selected one nor the favorites. The
// radiants of the active meteor showers are custom shapes the map draws apart (meteors.sky.ts): hidden, none is drawn and
// none is asked for, and a selected radiant is still drawn. Asteroids and comets are drawn within a magnitude limit of
// the zoom, or all of them (their disks; their names keep the limit) when the preference asks.

// Layer of the star map a user can show or hide.
export type SkyLayerId = 'stars' | 'starLabels' | 'deepSky' | 'movingBodies' | 'satellites' | 'meteorRadiants' | 'constellations' | 'constellationBoundaries' | 'constellationLabels' | 'grid' | 'azimuthalGrid' | 'eclipticGrid' | 'celestialEquator' | 'ecliptic' | 'localMeridian'

// Display preferences of the star map.
export interface SkyDisplaySettings {
	// Visibility chosen for each layer; an absent layer has its default.
	layers: Partial<Record<SkyLayerId, boolean>>
	// Faintest star magnitude drawn, [MIN_MAGNITUDE_LIMIT, MAP_STAR_MAGNITUDE_LIMIT]; absent draws every
	// star downloaded.
	magnitudeLimit?: number
	// Whether every asteroid and comet is drawn whatever its magnitude and the zoom; absent draws those within the limit
	// of the zoom.
	allSmallBodies?: boolean
}

// Definition of a layer.
export interface SkyLayerDefinition {
	// Layer identifier.
	readonly id: SkyLayerId
	// Display name.
	readonly label: string
	// Visibility before the user changes it.
	readonly visible: boolean
	// Whether the layer exists only on the observer's local sky.
	readonly localOnly?: boolean
}

// Map operations the preferences are applied through; the Celestial map implements them.
export interface SkyDisplayTarget {
	// Shows or hides a map layer by id.
	readonly setLayerVisible: (layerId: string, visible: boolean) => void
	// Shows or hides one reference line.
	readonly setReferenceLineVisible: (line: keyof ResolvedReferenceLinesOptions, visible: boolean) => void
	// Shows or hides star names.
	readonly setStarLabelsVisible: (visible: boolean) => void
	// Sets the faintest star magnitude drawn.
	readonly setMagnitudeLimit: (limit: number) => void
	// Draws every asteroid and comet, or only those within the limit of the zoom.
	readonly setAllSmallBodiesVisible: (visible: boolean) => void
}

// Layer of the stars, whose faintest magnitude drawn is a preference of its own.
export const STARS_LAYER: SkyLayerDefinition = { id: 'stars', label: 'Stars', visible: true }

// Layer of the bodies of the Solar System: the Sun, the Moon, the planets, asteroids, and comets.
export const MOVING_BODIES_LAYER: SkyLayerDefinition = { id: 'movingBodies', label: 'Solar System bodies', visible: true }

// Layer of the artificial satellites: the selected satellite and the profile's favorites.
export const SATELLITES_LAYER: SkyLayerDefinition = { id: 'satellites', label: 'Artificial satellites', visible: true }

// Layer of the radiants of the meteor showers active at the instant shown.
export const METEOR_RADIANTS_LAYER: SkyLayerDefinition = { id: 'meteorRadiants', label: 'Meteor shower radiants', visible: true }

// Layers in display order, with their defaults (the map's look before preferences existed).
export const SKY_LAYERS: readonly SkyLayerDefinition[] = [
	STARS_LAYER,
	{ id: 'starLabels', label: 'Star names', visible: true },
	{ id: 'deepSky', label: 'Deep-sky objects', visible: true },
	MOVING_BODIES_LAYER,
	SATELLITES_LAYER,
	METEOR_RADIANTS_LAYER,
	{ id: 'constellations', label: 'Constellation lines', visible: true },
	{ id: 'constellationBoundaries', label: 'Constellation boundaries', visible: false },
	{ id: 'constellationLabels', label: 'Constellation names', visible: true },
	{ id: 'grid', label: 'Equatorial grid', visible: true },
	{ id: 'azimuthalGrid', label: 'Azimuthal grid', visible: false, localOnly: true },
	{ id: 'eclipticGrid', label: 'Ecliptic grid', visible: false },
	{ id: 'celestialEquator', label: 'Celestial equator', visible: true },
	{ id: 'ecliptic', label: 'Ecliptic', visible: true },
	{ id: 'localMeridian', label: 'Local meridian', visible: true, localOnly: true },
]

// Most satellites drawn at once, the selected one first: the most the server samples in one request.
export const SATELLITE_TRACKS_LIMIT = 50

// Faintest star magnitude downloaded for the map, and so the faintest that can be drawn; fainter stars
// are still found by search.
export const MAP_STAR_MAGNITUDE_LIMIT = 8

// Brightest choice of the faintest star magnitude drawn.
export const MIN_MAGNITUDE_LIMIT = 1

// Whether a layer is shown under the preferences.
export function isSkyLayerVisible(display: Readonly<SkyDisplaySettings> | undefined, layer: SkyLayerDefinition) {
	return display?.layers[layer.id] ?? layer.visible
}

// Whether a layer exists on the map: a layer of the local sky only on a map of the observer's local sky (`local`).
export function isSkyLayerAvailable(layer: SkyLayerDefinition, local: boolean) {
	return local || !layer.localOnly
}

// Applies display preferences to a map of the observer's local sky or of the whole sky, starting from
// a faintest magnitude of `maxMagnitude` when none is chosen.
export function applySkyDisplay(target: SkyDisplayTarget, display: Readonly<SkyDisplaySettings> | undefined, local: boolean, maxMagnitude: number) {
	for (const layer of SKY_LAYERS) {
		const visible = isSkyLayerVisible(display, layer) && isSkyLayerAvailable(layer, local)

		switch (layer.id) {
			case 'starLabels':
				target.setStarLabelsVisible(visible)
				break
			case 'celestialEquator':
			case 'ecliptic':
			case 'localMeridian':
				target.setReferenceLineVisible(layer.id, visible)
				break
			// Drawn by the map apart from the Celestial layers (meteors.sky.ts), which follows the preference itself.
			case 'meteorRadiants':
				break
			default:
				target.setLayerVisible(layer.id, visible)
		}
	}

	target.setMagnitudeLimit(display?.magnitudeLimit ?? maxMagnitude)
	target.setAllSmallBodiesVisible(display?.allSmallBodies === true)
}
