// Contract of the Mars albedo feature catalog of the Planet Observing Planner: the classical albedo features of Mars
// (Syrtis Major, Mare Acidalium, Solis Lacus…), the bright and dark markings a telescope shows, as the USGS Gazetteer of
// Planetary Nomenclature (with the IAU) names them, normalized by bin/src/mars.assets.ts into
// web/assets/mars/mars.features.json.gz. Positions are the Gazetteer's center points, planetocentric, latitude north
// positive and longitude east positive in [-180, 180) degrees; they are labels, never outlines. The generator and the
// web client share these types; the web imports them as types only.

// Version of the catalog layout; the generator writes it and a reader of another version rejects the file.
export const MARS_FEATURE_CATALOG_SCHEMA = 1

// Gazetteer descriptor of an albedo feature, the only kind the catalog keeps.
export const MARS_ALBEDO_DESCRIPTOR = 'Albedo Feature'

// One albedo feature, as a compact row: Gazetteer feature id (its page is
// https://planetarynames.wr.usgs.gov/Feature/<id>), official name, latitude and east longitude in degrees.
export type MarsFeatureRow = readonly [id: number, name: string, latitude: number, longitude: number]

// Where the catalog comes from.
export interface MarsFeatureCatalogSource {
	// Dataset name, as the Gazetteer publishes it.
	readonly name: string
	// URL the archive was downloaded from.
	readonly url: string
	// SHA-256 of the downloaded archive, hexadecimal.
	readonly sha256: string
	// When the archive was downloaded, ISO 8601.
	readonly acquiredAt: string
	// Credit the Gazetteer asks for.
	readonly credit: string
}

// The catalog file.
export interface MarsFeatureCatalog {
	// MARS_FEATURE_CATALOG_SCHEMA of the generator.
	readonly schema: number
	// When it was generated, ISO 8601.
	readonly generatedAt: string
	// Where the rows come from; absent for the empty placeholder.
	readonly source?: MarsFeatureCatalogSource
	// Rows sorted by id.
	readonly features: readonly MarsFeatureRow[]
}
