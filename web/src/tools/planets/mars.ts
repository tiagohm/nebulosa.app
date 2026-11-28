import type { MarsFeatureCatalog } from 'api/planets.features'
import { proxy, ref } from 'valtio'
import { type ApiFetch, browserFetch } from '../../http'

// The classical albedo features of Mars named on the globe of the Planet Observing Planner: the catalog of
// web/assets/mars/mars.features.json.gz (bin/src/mars.assets.ts), loaded once per tab when Mars is first drawn as a
// globe. Positions are planetocentric, east longitude positive, converted to radians on load.

// Version of the catalog layout the client reads.
export const SUPPORTED_MARS_CATALOG_SCHEMA = 1

// An albedo feature of Mars.
export interface MarsFeature {
	// Gazetteer feature id.
	readonly id: number
	// Official name.
	readonly name: string
	// Planetocentric latitude, radians.
	readonly latitude: number
	// Planetocentric east longitude, radians.
	readonly longitude: number
}

// The features of the tab, once loaded.
export interface MarsFeaturesState {
	features?: readonly MarsFeature[]
	loading: boolean
	error?: string
}

// The features of the tab.
export const marsFeaturesState = proxy<MarsFeaturesState>({ loading: false })

// The features of a catalog; throws for a layout the client does not read.
export function catalogFeatures(catalog: MarsFeatureCatalog): MarsFeature[] {
	if (catalog.schema !== SUPPORTED_MARS_CATALOG_SCHEMA) throw new Error(`Unsupported Mars feature catalog version ${catalog.schema}`)
	return catalog.features.map(([id, name, latitude, longitude]) => ({ id, name, latitude: (latitude * Math.PI) / 180, longitude: (longitude * Math.PI) / 180 }))
}

// Loads the catalog at `url` once; a failure is kept and the globe is drawn without names.
export async function loadMarsFeatures(state: MarsFeaturesState, url: string, fetcher: ApiFetch = browserFetch) {
	if (state.features || state.loading) return
	state.loading = true

	try {
		const response = await fetcher(url)
		if (!response.ok) throw new Error(`The Mars feature catalog could not be loaded (${response.status})`)
		const bytes = new Uint8Array(await response.arrayBuffer())
		// The server may already have decoded it; a gzip stream starts with 1f 8b.
		const text = bytes[0] === 0x1f && bytes[1] === 0x8b ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(bytes)
		state.features = ref(catalogFeatures(JSON.parse(text) as MarsFeatureCatalog))
		state.error = undefined
	} catch (error) {
		state.error = error instanceof Error ? error.message : String(error)
	} finally {
		state.loading = false
	}
}
