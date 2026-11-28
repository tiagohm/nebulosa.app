import fs from 'fs/promises'
import { join } from 'path'
import { exit } from 'process'
import { MARS_ALBEDO_DESCRIPTOR, MARS_FEATURE_CATALOG_SCHEMA, type MarsFeatureCatalog, type MarsFeatureRow } from 'api/planets.features'
import { Jpeg } from 'nebulosa/src/bindings/imaging/libturbojpeg'
import { readDbf } from './moon/dbf'
import { normalizeLongitude } from './moon/features'
import { readTiff } from './moon/tiff'
import { readZip } from './moon/zip'

// Generates the Mars assets bundled by the web client for the Planet Observing Planner, into web/assets/mars (not
// committed): an albedo map of Mars at 2048×1024 for the textured globe of the viewer, from the USGS Mars MGS TES Albedo
// Global Mosaic (the Lambert albedo the Thermal Emission Spectrometer of Mars Global Surveyor measured, 7.4 km per
// pixel), tinted from a dark umber to an ochre with the brightest frost toward white, so the classical markings read as
// they do in a telescope; the gzipped JSON catalog of the IAU-adopted albedo features from the USGS Gazetteer of
// Planetary Nomenclature; and a provenance manifest. The map is equirectangular, centered on 0° longitude with east to
// the right and north up, as the Moon's maps. Source files are downloaded once into bin/data/mars and reused. Each output
// is written to a temporary file and only replaces the previous one when generation succeeds. With --empty, small
// placeholders are written without downloading anything, which is enough to build and test.
// Usage: bun make:mars [--force] [--empty]

// Directory of the downloaded source files.
const SOURCE_DIR = join(import.meta.dir, '../data/mars')

// Directory of the generated assets, imported by web/src/tools/planets.
const OUTPUT_DIR = join(import.meta.dir, '../../web/assets/mars')

// Source files and the URL each one is downloaded from when missing.
const SOURCE_FILES = {
	'Mars_MGS_TES_Albedo_mosaic_global_7410m.tif': 'https://planetarymaps.usgs.gov/mosaic/Mars_MGS_TES_Albedo_mosaic_global_7410m.tif',
	'MARS_nomenclature_center_pts.zip': 'https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/MARS_nomenclature_center_pts.zip',
} as const

// Generated files.
const OUTPUT = {
	texture: 'mars.2k.jpg',
	features: 'mars.features.json.gz',
	provenance: 'mars.provenance.json',
} as const

// Size of the map in pixels, width by height.
const TEXTURE = [2048, 1024] as const

// JPEG quality of the map.
const JPEG_QUALITY = 90

// Lambert albedo of the darkest and the brightest bare ground of the tint, a stretch that keeps the classical markings
// apart (Syrtis Major is about 0.1, Arabia about 0.27); brighter values, the polar frost, blend toward FROST.
const ALBEDO_RANGE = [0.1, 0.27] as const

// Albedo span above ALBEDO_RANGE over which the tint reaches FROST.
const FROST_SPAN = 0.15

// Colours of the tint, sRGB: dark ground, bright ground, and frost.
const DARK: readonly [number, number, number] = [56, 40, 32]
const BRIGHT: readonly [number, number, number] = [236, 172, 116]
const FROST: readonly [number, number, number] = [246, 242, 236]

// Albedo given to the samples the mosaic has no value for.
const FILL_ALBEDO = 0.2

// Credit of the albedo map.
const TEXTURE_CREDIT = 'Mars MGS TES Albedo Global Mosaic 7410m, USGS Astrogeology Science Center, from the Mars Global Surveyor Thermal Emission Spectrometer (Christensen et al. 2001, JGR 106, 23823); tinted for display.'

// Credit of the feature names.
const FEATURE_CREDIT = 'Gazetteer of Planetary Nomenclature, USGS Astrogeology Science Center and the International Astronomical Union.'

// Approval status of a name the IAU adopted, as the Gazetteer writes it.
const APPROVED_STATUS = 'Adopted by IAU'

// Gazetteer feature link, whose last path segment is the feature id.
const FEATURE_LINK = /^https?:\/\/planetarynames\.wr\.usgs\.gov\/Feature\/(\d+)$/

// Model tiepoint tag of a GeoTIFF: the raster point and the projected coordinates of its first corner.
const MODEL_TIEPOINT = 33922

// Returns the path of a source file.
function sourceFile(name: keyof typeof SOURCE_FILES) {
	return join(SOURCE_DIR, name)
}

// Returns the path of a generated file.
function outputFile(name: string) {
	return join(OUTPUT_DIR, name)
}

// Writes a file through a temporary one, so a failed run never leaves a truncated asset; an unchanged file is left
// alone, since a running development server keeps the bundled assets open and Windows refuses to replace an open file.
async function writeAtomically(path: string, data: Uint8Array | string) {
	const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
	const current = Bun.file(path)
	if ((await current.exists()) && Buffer.from(await current.arrayBuffer()).equals(bytes)) return
	await Bun.write(`${path}.tmp`, bytes)

	try {
		await fs.rename(`${path}.tmp`, path)
	} catch (error) {
		await fs.rm(`${path}.tmp`, { force: true })
		throw new Error(`Cannot replace ${path}; stop the development server, which keeps it open, and run again`, { cause: error })
	}
}

// Returns the SHA-256 of data, hexadecimal.
function sha256(data: Uint8Array) {
	return new Bun.CryptoHasher('sha256').update(data).digest('hex')
}

// Encodes 8-bit RGB pixels as a JPEG of the given quality with 4:2:0 chroma.
function encodeJpeg(rgb: Uint8Array, width: number, height: number, quality: number) {
	const jpeg = new Jpeg().compress(rgb, width, height, 'RGB', quality, '4:2:0')
	if (!jpeg) throw new Error('JPEG encoding failed')
	return jpeg
}

// The projected x coordinate of the first corner of a GeoTIFF, from its model tiepoint (six doubles), or undefined.
function tiepointX(file: Uint8Array) {
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
	const little = file[0] === 0x49
	const directory = view.getUint32(4, little)

	for (let i = 0, count = view.getUint16(directory, little); i < count; i++) {
		const entry = directory + 2 + i * 12
		if (view.getUint16(entry, little) !== MODEL_TIEPOINT) continue
		const offset = view.getUint32(entry + 8, little)
		return view.getFloat64(offset + 3 * 8, little)
	}

	return undefined
}

// The tinted colour of a Lambert albedo, sRGB.
function tint(albedo: number): readonly [number, number, number] {
	const value = Number.isFinite(albedo) && albedo > 0 && albedo < 1 ? albedo : FILL_ALBEDO
	const ground = Math.max(0, Math.min(1, (value - ALBEDO_RANGE[0]) / (ALBEDO_RANGE[1] - ALBEDO_RANGE[0])))
	const frost = Math.max(0, Math.min(1, (value - ALBEDO_RANGE[1]) / FROST_SPAN))
	const out: [number, number, number] = [0, 0, 0]
	for (let c = 0; c < 3; c++) out[c] = DARK[c] + (BRIGHT[c] - DARK[c]) * ground + (FROST[c] - BRIGHT[c]) * frost
	return out
}

// Resamples an equirectangular albedo map to `width` × `height` by bilinear interpolation, wrapping in longitude, and
// tints it into RGB.
function tintedMap(albedo: Float32Array, sourceWidth: number, sourceHeight: number, width: number, height: number) {
	const rgb = new Uint8Array(width * height * 3)
	const at = (x: number, y: number) => {
		const value = albedo[Math.min(sourceHeight - 1, Math.max(0, y)) * sourceWidth + (((x % sourceWidth) + sourceWidth) % sourceWidth)]
		return Number.isFinite(value) && value > 0 && value < 1 ? value : FILL_ALBEDO
	}

	for (let row = 0; row < height; row++) {
		const y = ((row + 0.5) * sourceHeight) / height - 0.5
		const y0 = Math.floor(y)
		const fy = y - y0

		for (let column = 0; column < width; column++) {
			const x = ((column + 0.5) * sourceWidth) / width - 0.5
			const x0 = Math.floor(x)
			const fx = x - x0
			const value = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
			const [r, g, b] = tint(value)
			const i = (row * width + column) * 3
			rgb[i] = Math.round(r)
			rgb[i + 1] = Math.round(g)
			rgb[i + 2] = Math.round(b)
		}
	}

	return rgb
}

// The albedo features of the Gazetteer's Mars center points: the IAU-adopted names of the albedo descriptor, with their
// id, latitude and east longitude in [-180, 180), sorted by id; a record without an id, a name, or coordinates fails
// the run, so a change of the source is looked at instead of silently changing the catalog.
function albedoFeatures(records: readonly Readonly<Record<string, string>>[]): MarsFeatureRow[] {
	const rows: MarsFeatureRow[] = []

	for (const record of records) {
		if (record.type !== MARS_ALBEDO_DESCRIPTOR || record.approval !== APPROVED_STATUS) continue
		const id = Number(FEATURE_LINK.exec(record.link ?? '')?.[1])
		const latitude = Number(record.center_lat)
		const longitude = Number(record.center_lon)
		if (!Number.isInteger(id) || !record.name || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90) throw new Error(`incomplete albedo feature record ${JSON.stringify(record)}`)
		rows.push([id, record.name, latitude, normalizeLongitude(longitude)])
	}

	return rows.sort((a, b) => a[0] - b[0])
}

const force = process.argv.includes('--force')
const empty = process.argv.includes('--empty')

const exists = await Promise.all(Object.values(OUTPUT).map((name) => Bun.file(outputFile(name)).exists()))

// Whether the assets in place are the placeholders of --empty, which real assets replace without --force.
async function arePlaceholders() {
	try {
		return ((await Bun.file(outputFile(OUTPUT.provenance)).json()) as { readonly empty?: boolean }).empty === true
	} catch {
		return false
	}
}

if (!force && exists.every(Boolean)) {
	if (empty || !(await arePlaceholders())) {
		console.info('Mars assets already exist! Use --force to regenerate them.')
		exit(0)
	}

	console.info('The Mars assets are the empty placeholders; generating the real ones...')
}

await fs.mkdir(OUTPUT_DIR, { recursive: true })

if (empty) {
	// A plain ochre map of 2×1 pixels and no features: the globe is drawn plain and no feature is named.
	const [r, g, b] = tint(0.2).map(Math.round)
	const placeholder = encodeJpeg(new Uint8Array([r, g, b, r, g, b]), 2, 1, JPEG_QUALITY)
	const catalog: MarsFeatureCatalog = { schema: MARS_FEATURE_CATALOG_SCHEMA, generatedAt: new Date().toISOString(), features: [] }
	await writeAtomically(outputFile(OUTPUT.texture), placeholder)
	await writeAtomically(outputFile(OUTPUT.features), Bun.gzipSync(JSON.stringify(catalog)))
	await writeAtomically(outputFile(OUTPUT.provenance), `${JSON.stringify({ empty: true, generatedAt: catalog.generatedAt, command: 'bun make:mars --empty' }, null, '\t')}\n`)
	console.info(`written empty Mars assets to ${OUTPUT_DIR}`)
	exit(0)
}

await fs.mkdir(SOURCE_DIR, { recursive: true })

const acquiredAt: Partial<Record<keyof typeof SOURCE_FILES, string>> = {}

for (const [name, url] of Object.entries(SOURCE_FILES) as [keyof typeof SOURCE_FILES, string][]) {
	const file = Bun.file(sourceFile(name))

	if (await file.exists()) {
		acquiredAt[name] = new Date((await fs.stat(sourceFile(name))).mtimeMs).toISOString()
		continue
	}

	console.info(`downloading ${name}...`)
	const response = await fetch(url)
	if (!response.ok) throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`)
	await Bun.write(file, await response.blob())
	acquiredAt[name] = new Date().toISOString()
}

const sources = Object.fromEntries(await Promise.all((Object.keys(SOURCE_FILES) as (keyof typeof SOURCE_FILES)[]).map(async (name) => [name, new Uint8Array(await Bun.file(sourceFile(name)).arrayBuffer())] as const))) as Record<keyof typeof SOURCE_FILES, Uint8Array>
const hashes = Object.fromEntries(Object.entries(sources).map(([name, data]) => [name, sha256(data)])) as Record<keyof typeof SOURCE_FILES, string>

// The albedo map: one float sample per pixel, equirectangular, starting at 180° W (a negative projected x).
const mosaic = sources['Mars_MGS_TES_Albedo_mosaic_global_7410m.tif']
const tiff = readTiff(mosaic)
if (tiff.samplesPerPixel !== 1 || tiff.bitsPerSample !== 32 || tiff.width !== 2 * tiff.height) throw new Error(`the TES mosaic is ${tiff.width}×${tiff.height} with ${tiff.samplesPerPixel} samples of ${tiff.bitsPerSample} bits, not an equirectangular float map`)
const firstX = tiepointX(mosaic)
if (firstX === undefined || !(firstX < 0)) throw new Error('the TES mosaic does not start at 180° W')
const rgb = tintedMap(tiff.data as Float32Array, tiff.width, tiff.height, TEXTURE[0], TEXTURE[1])
const texture = encodeJpeg(rgb, TEXTURE[0], TEXTURE[1], JPEG_QUALITY)
await writeAtomically(outputFile(OUTPUT.texture), texture)
console.info(`written ${OUTPUT.texture}: ${TEXTURE[0]}×${TEXTURE[1]}, ${texture.byteLength} bytes`)

// The albedo feature catalog, from the attribute table of the center-point shapefile.
const archive = readZip(sources['MARS_nomenclature_center_pts.zip'])
const dbf = archive.get('MARS_nomenclature_center_pts.dbf')
if (!dbf) throw new Error('MARS_nomenclature_center_pts.zip has no attribute table')
const encoding = new TextDecoder().decode(archive.get('MARS_nomenclature_center_pts.cpg') ?? new Uint8Array())
const rows = albedoFeatures(readDbf(dbf, encoding).records)
const generatedAt = new Date().toISOString()
const catalog: MarsFeatureCatalog = {
	schema: MARS_FEATURE_CATALOG_SCHEMA,
	generatedAt,
	source: { name: 'MARS_nomenclature_center_pts', url: SOURCE_FILES['MARS_nomenclature_center_pts.zip'], sha256: hashes['MARS_nomenclature_center_pts.zip'], acquiredAt: acquiredAt['MARS_nomenclature_center_pts.zip']!, credit: FEATURE_CREDIT },
	features: rows,
}
const compressed = Bun.gzipSync(JSON.stringify(catalog), { level: 9 })
await writeAtomically(outputFile(OUTPUT.features), compressed)
console.info(`written ${OUTPUT.features}: ${rows.length} albedo features, ${compressed.byteLength} bytes`)

const provenance = {
	generatedAt,
	command: 'bun make:mars --force',
	sources: Object.fromEntries((Object.keys(SOURCE_FILES) as (keyof typeof SOURCE_FILES)[]).map((name) => [name, { url: SOURCE_FILES[name], sha256: hashes[name], bytes: sources[name].byteLength, acquiredAt: acquiredAt[name] }])),
	outputs: {
		[OUTPUT.texture]: { from: 'Mars_MGS_TES_Albedo_mosaic_global_7410m.tif', width: TEXTURE[0], height: TEXTURE[1], bytes: texture.byteLength, jpegQuality: JPEG_QUALITY, albedoRange: ALBEDO_RANGE },
		[OUTPUT.features]: { from: 'MARS_nomenclature_center_pts.dbf', schema: MARS_FEATURE_CATALOG_SCHEMA, features: rows.length, bytes: compressed.byteLength },
	},
	credits: { texture: TEXTURE_CREDIT, features: FEATURE_CREDIT },
}

await writeAtomically(outputFile(OUTPUT.provenance), `${JSON.stringify(provenance, null, '\t')}\n`)
console.info(`written ${OUTPUT.provenance}`)
