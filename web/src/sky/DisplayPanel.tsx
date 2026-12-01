import { cn } from 'cn'
import type { ReactNode } from 'react'
import { profileState, setSkyLayerVisible, setSkyMagnitudeLimit } from '../profile/profile'
import type { SkySettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { Slider } from '../ui/Slider'
import { isSkyLayerAvailable, isSkyLayerVisible, MAP_STAR_MAGNITUDE_LIMIT, MIN_MAGNITUDE_LIMIT, SKY_LAYERS, type SkyLayerId, STARS_LAYER } from './display'

// Display settings of the Sky workspace: the layers the star map shows, grouped into objects, names, and lines, and the
// faintest stars it draws, set right under the Stars layer, kept in the active profile. Changes apply to the map in
// place, keeping its center and zoom. Every layer drawn in a colour of its own shows its map symbol beside its name, in
// one column, and the horizon of the local sky is keyed too, so the panel is also the map's legend. The equatorial grid is
// shown at first, the azimuthal and ecliptic ones on request. A layer of the local sky only, on the equatorial chart, is unchecked, disabled, and left out of its section's count, with the way to set
// the observing site that brings it back.

// Group of layers shown as one collapsible section.
interface LayerGroup {
	// Id of the section, which keeps its collapsed state.
	readonly id: string
	// Heading of the section.
	readonly title: string
	// Layers of the group, in display order.
	readonly layers: readonly SkyLayerId[]
	// Whether the section starts expanded, before the operator toggles it.
	readonly defaultOpen: boolean
}

// Sections of the layers: what is drawn, what is named, and the lines drawn over the sky. Every layer of SKY_LAYERS is in
// exactly one. Names start collapsed: they are rarely changed during a night.
const LAYER_GROUPS: readonly LayerGroup[] = [
	{ id: 'sky.display.objects', title: 'Objects', layers: ['stars', 'deepSky', 'movingBodies', 'satellites', 'meteorRadiants'], defaultOpen: true },
	{ id: 'sky.display.names', title: 'Names', layers: ['starLabels', 'constellationLabels'], defaultOpen: false },
	{ id: 'sky.display.lines', title: 'Lines', layers: ['constellations', 'constellationBoundaries', 'grid', 'azimuthalGrid', 'eclipticGrid', 'celestialEquator', 'ecliptic', 'localMeridian'], defaultOpen: true },
]

// What a layer draws when its name alone does not say it, shown as the tooltip of its row.
const LAYER_HINTS: Partial<Record<SkyLayerId, string>> = {
	movingBodies: 'The Sun, the Moon, the planets, asteroids, and comets',
	satellites: 'The selected satellite and the favorite satellites only',
	meteorRadiants: 'The radiants of the meteor showers active at the time shown',
	grid: 'Lines every 1 h of right ascension and 10° of declination',
	azimuthalGrid: 'Lines every 15° of azimuth and 10° of altitude',
	eclipticGrid: 'Lines every 15° of ecliptic longitude and 10° of ecliptic latitude',
	localMeridian: 'The meridian of the observing site, from north to south through the zenith',
}

// Map symbol of a legend row: a layer drawn in a colour of its own, or the horizon, which is always drawn.
type SwatchId = SkyLayerId | 'horizon'

// Legend symbols in a 28 × 12 box (CSS pixels of the SVG view box), drawn like the map draws them with the same tokens
// (./palette and ./celestial/layers): an outlined deep-sky marker, one disc per kind of Solar System body (Sun, Moon,
// planet, asteroid, comet), a satellite with its panels, a radiant with its rays, constellation lines solid and their
// boundaries dashed in the faint line colour, the grids fainter and thinner (the azimuthal and ecliptic ones in the hue of
// the horizon and the ecliptic), and each reference line in its hue.
const SWATCHES: Partial<Record<SwatchId, ReactNode>> = {
	deepSky: <circle cx="14" cy="6" r="3.5" className="fill-none stroke-map-deep-sky" strokeWidth="1" />,
	movingBodies: (
		<>
			<circle cx="3" cy="6" r="2" className="fill-map-sun" />
			<circle cx="8.5" cy="6" r="2" className="fill-map-moon" />
			<circle cx="14" cy="6" r="2" className="fill-map-planet" />
			<circle cx="19.5" cy="6" r="2" className="fill-map-asteroid" />
			<circle cx="25" cy="6" r="2" className="fill-map-comet" />
		</>
	),
	satellites: (
		<g className="fill-ink-200 stroke-ink-200">
			<rect x="12" y="4" width="4" height="4" strokeWidth="0" />
			<path d="M8 6h12" strokeWidth="1" />
		</g>
	),
	meteorRadiants: (
		<g className="fill-map-radiant stroke-map-radiant" strokeWidth="1" strokeLinecap="round">
			<circle cx="14" cy="6" r="1.5" strokeWidth="0" />
			<path d="M17 6h2.5M11 6H8.5M14 3V1M14 9v2M16.1 3.9l1.5-1.5M11.9 8.1l-1.5 1.5M16.1 8.1l1.5 1.5M11.9 3.9l-1.5-1.5" />
		</g>
	),
	constellations: <path d="M1 6h26" className="stroke-line-200" strokeWidth="1.25" />,
	constellationBoundaries: <path d="M1 6h26" className="stroke-line-200" strokeWidth="1" strokeDasharray="3 3" />,
	grid: <path d="M1 6h26" className="stroke-line-200" strokeOpacity="0.55" strokeWidth="0.75" />,
	azimuthalGrid: <path d="M1 6h26" className="stroke-map-horizon" strokeOpacity="0.55" strokeWidth="0.75" />,
	eclipticGrid: <path d="M1 6h26" className="stroke-map-ecliptic" strokeOpacity="0.55" strokeWidth="0.75" />,
	celestialEquator: <path d="M1 6h26" className="stroke-map-equator" strokeWidth="1.5" />,
	ecliptic: <path d="M1 6h26" className="stroke-map-ecliptic" strokeWidth="1.5" />,
	localMeridian: <path d="M1 6h26" className="stroke-map-meridian" strokeWidth="1.5" />,
	horizon: <path d="M1 6h26" className="stroke-map-horizon" strokeWidth="1.5" />,
}

export interface DisplayPanelProps {
	// Sky preferences of the active profile.
	readonly sky: Readonly<SkySettings>
	// Whether the map is the observer's local sky, where the local meridian exists.
	readonly local: boolean
	// Opens Settings → Observing Sites to choose or add a site.
	readonly onSetObserver: () => void
}

// Display settings form.
export function DisplayPanel({ sky, local, onSetObserver }: DisplayPanelProps) {
	const display = sky.display
	const starsShown = isSkyLayerVisible(display, STARS_LAYER)

	return (
		<>
			{LAYER_GROUPS.map((group) => {
				const layers = SKY_LAYERS.filter((layer) => group.layers.includes(layer.id))
				const available = layers.filter((layer) => isSkyLayerAvailable(layer, local))
				const shown = available.filter((layer) => isSkyLayerVisible(display, layer)).length
				const unavailable = layers.some((layer) => !isSkyLayerAvailable(layer, local))

				return (
					<CollapsibleSection key={group.id} id={group.id} title={group.title} summary={`${shown} of ${available.length} shown`} defaultOpen={group.defaultOpen}>
						{layers.map((layer) => {
							const enabled = isSkyLayerAvailable(layer, local)

							return (
								<div key={layer.id} className="flex flex-col gap-2">
									<LegendRow swatch={layer.id} dimmed={!enabled}>
										<Checkbox
											label={layer.label}
											title={enabled ? LAYER_HINTS[layer.id] : `${layer.label} (needs an observing site)`}
											checked={enabled && isSkyLayerVisible(display, layer)}
											disabled={!enabled}
											onChange={(visible) => setSkyLayerVisible(profileState, layer.id, visible)}
											className="min-w-0 flex-1"
										/>
									</LegendRow>
									{layer.id === 'stars' && (
										<div className="flex flex-col gap-2 pl-5.5">
											<Slider label="Faintest magnitude" value={display?.magnitudeLimit ?? MAP_STAR_MAGNITUDE_LIMIT} min={MIN_MAGNITUDE_LIMIT} max={MAP_STAR_MAGNITUDE_LIMIT} step={0.5} disabled={!starsShown} onChange={(limit) => setSkyMagnitudeLimit(profileState, limit)} />
											<Notice>The map holds stars down to magnitude {MAP_STAR_MAGNITUDE_LIMIT}; fainter stars are still found by the search.</Notice>
										</div>
									)}
								</div>
							)
						})}
						{group.layers.includes('localMeridian') && local && (
							<LegendRow swatch="horizon">
								<span title="Always drawn on the local sky" className="flex min-w-0 flex-1 items-center pl-5.5 text-sm text-ink-300">
									Horizon
								</span>
							</LegendRow>
						)}
						{unavailable && (
							<>
								<Notice>The azimuthal grid and the local meridian need an observing site.</Notice>
								<Button variant="secondary" className="self-start" onClick={onSetObserver}>
									Set Location
								</Button>
							</>
						)}
					</CollapsibleSection>
				)
			})}
		</>
	)
}

// Content of a legend row.
interface LegendRowProps {
	// Map symbol shown at the end of the row; none for a layer without a colour of its own.
	readonly swatch: SwatchId
	// Whether the symbol is faded, for a layer the map does not have.
	readonly dimmed?: boolean
	// Control or name of the row.
	readonly children: ReactNode
}

// Row of the panel with its map symbol in a fixed column at the end, so every symbol lines up whatever the name's width.
function LegendRow({ swatch, dimmed = false, children }: LegendRowProps) {
	const symbol = SWATCHES[swatch]

	return (
		<div className="flex items-center gap-2">
			{children}
			<svg viewBox="0 0 28 12" className={cn('h-3 w-7 flex-none', dimmed && 'opacity-40')}>
				{symbol}
			</svg>
		</div>
	)
}
