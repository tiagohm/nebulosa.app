import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { SimbadObject } from 'nebulosa/src/adapters/catalogs/simbad'
import type { VizierGaiaCatalogEntry } from 'nebulosa/src/adapters/catalogs/vizier'
import type { SkybotObject } from 'nebulosa/src/adapters/orbits/skybot'
import { geocentricToTopocentric } from 'nebulosa/src/astronomy/coordinates/astrometry'
import { Ellipsoid, geodeticLocation } from 'nebulosa/src/astronomy/observer/location'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { deg, toDeg } from 'nebulosa/src/math/units/angle'
import { meter } from 'nebulosa/src/math/units/distance'
import {
	annotationCacheKey,
	type AnnotationEvent,
	type AnnotationImageContext,
	type AnnotationJob,
	type AnnotationRequest,
	AnnotationService,
	type AnnotationServiceOptions,
	type AnnotationSky,
	createAnnotationRoutes,
	type GaiaSearch,
	type SimbadSearch,
	type SolarSystemSearch,
	solarSystemSearchUnavailable,
	observationContext,
} from './annotations'
import { AppDatabase } from './database'
import { ExternalToolsStore } from './externaltools'
import { ImageStore } from './images'
import type { OnlineRequest, OnlineRequestOptions } from './onlineservices'
import { PlateSolvingService, type PlateSolveResult } from './platesolving'
import { fieldConstellations, fieldObjects } from './sky/catalog'
import type { FieldBodies, FieldBody, FieldBodyLayer, FieldBodyQuery } from './sky/fieldbodies'
import { fixtureCatalog } from './sky/fixture'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-annotations-test-'))

afterAll(() => rmSync(root, { recursive: true, force: true }))

// Size of a FITS block, in bytes.
const BLOCK = 2880

// Side of the synthetic images, in pixels.
const SIZE = 100

// Position of M 42 in the fixture catalog, radians.
const M42 = { ra: 1.462971568107605, dec: -0.09409244358539581 }

// Pixel scale of the synthetic images, degrees: 36″/px, so an image spans 1°.
const SCALE = 0.01

const catalog = fixtureCatalog()

// Constellation figures of the stub sky: one through M 42, one far away.
const CONSTELLATIONS = {
	lines: [
		[
			[M42.ra - 0.01, M42.dec],
			[M42.ra + 0.01, M42.dec],
		],
		[
			[3, 0.5],
			[3.1, 0.5],
		],
	],
	boundaries: [],
	labels: [{ name: 'Orion', rightAscension: M42.ra, declination: M42.dec + 0.001 }],
}

let files = 0

// Formats a FITS card of a numeric value.
function card(key: string, value: number) {
	return `${key.padEnd(8)}= ${String(value).padStart(20)}`
}

// Formats a FITS card of a text value.
function text(key: string, value: string) {
	return `${key.padEnd(8)}= '${value}'`
}

// TAN WCS cards centered on a position in radians, rotated by angle degrees, mirrored when flipped.
function wcs(ra: number = M42.ra, dec: number = M42.dec, { angle = 0, flipped = false }: { angle?: number; flipped?: boolean } = {}) {
	const c = Math.cos((angle * Math.PI) / 180) * SCALE
	const s = Math.sin((angle * Math.PI) / 180) * SCALE
	const flip = flipped ? -1 : 1
	return [text('CTYPE1', 'RA---TAN'), text('CTYPE2', 'DEC--TAN'), card('CRVAL1', toDeg(ra)), card('CRVAL2', toDeg(dec)), card('CRPIX1', 50.5), card('CRPIX2', 50.5), card('CD1_1', -c * flip), card('CD1_2', s), card('CD2_1', s * flip), card('CD2_2', c)]
}

// Writes a SIZE×SIZE 8-bit FITS file with extra header cards and returns its path.
function writeImage(extra: readonly string[] = []) {
	const cards = ['SIMPLE  =                    T', card('BITPIX', 8), card('NAXIS', 2), card('NAXIS1', SIZE), card('NAXIS2', SIZE), ...extra, 'END']
	const header = Buffer.alloc(Math.ceil((cards.length * 80) / BLOCK) * BLOCK, ' ')
	for (const [i, line] of cards.entries()) header.write(line.padEnd(80), i * 80, 'latin1')
	const data = Buffer.alloc(Math.ceil((SIZE * SIZE) / BLOCK) * BLOCK, 10)
	const path = join(root, `image-${files++}.fits`)
	writeFileSync(path, Buffer.concat([header, data]))
	return path
}

// Sky over the fixture catalog, recording the epochs of the catalog queries, whose solar-system bodies are those of
// `bodies`.
function sky(times: (number | undefined)[] = [], bodies: AnnotationSky['bodies'] = fieldSearch([])): AnnotationSky {
	return {
		objects: (query) => {
			times.push(query.time)
			return fieldObjects(catalog, query)
		},
		constellations: (ra, dec, radius) => fieldConstellations(CONSTELLATIONS, ra, dec, radius),
		bodies,
	}
}

// Search of the bodies the server computes, answering those of `bodies` of the groups asked for that are on the image,
// and recording its queries.
function fieldSearch(bodies: readonly FieldBody[], queries: FieldBodyQuery[] = [], found: Partial<FieldBodies> = {}): AnnotationSky['bodies'] {
	return (query) => {
		queries.push(query)
		return Promise.resolve({ bodies: bodies.filter((e) => query.layers[e.layer] && query.onImage(e.place.rightAscension, e.place.declination)), missed: 0, loading: false, ...found })
	}
}

// A body the server computed at an offset from M 42 in radians.
function fieldBody(naif: number, layer: FieldBodyLayer, name: string, typeName: string, offset: number, magnitude?: number): FieldBody {
	const place = (shift: number) => ({ rightAscension: M42.ra + offset + shift, declination: M42.dec, distance: 1, ...(magnitude !== undefined && { magnitude }) })
	return { naif, layer, name, typeName, place: place(0), motion: [place(-0.0005), place(0.0005)], source: 'analytical' }
}

// Creates a service over its own image store and a real plate solving service, recording its events.
function setup(annotationSky: AnnotationSky = sky(), options?: AnnotationServiceOptions) {
	const images = new ImageStore()
	const tools = new ExternalToolsStore(AppDatabase.memory())
	const plateSolving = new PlateSolvingService(images, tools, () => {})
	const events: AnnotationEvent[] = []
	const service = new AnnotationService(images, plateSolving, annotationSky, (event) => events.push(event), options)
	return { images, service, events }
}

// A minor body of a SkyBoT answer at an offset from M 42 in radians, moving 0.024 rad per day (0.001 rad per hour) in
// right ascension along its parallel.
function skybotObject(name: string, offset: number, patch: Partial<SkybotObject> = {}): SkybotObject {
	return { name, class: 'MB>Inner', rightAscension: M42.ra + offset, declination: M42.dec, magnitude: 18, positionError: 1e-6, motionRightAscension: 0.024 * Math.cos(M42.dec), motionDeclination: 0, ...patch }
}

// Search answering objects and recording its calls; a search that never answers waits for its signal.
function skybot(objects: readonly SkybotObject[] | 'hang' | Error, calls: { args: Parameters<SolarSystemSearch> }[] = []): SolarSystemSearch {
	return (...args) => {
		calls.push({ args })
		if (objects === 'hang')
			return new Promise((_, reject) => {
				args[5]!.addEventListener('abort', () => reject(new Error('aborted')))
			})
		if (objects instanceof Error) return Promise.reject(objects)
		return Promise.resolve(objects)
	}
}

const MINOR: AnnotationRequest = { kind: 'solarSystemBodies', magnitudeLimit: 12 }

const REQUEST: AnnotationRequest = { kind: 'catalog', magnitudeLimit: 12 }

// Waits until a job ended and returns its last event.
async function ended(events: readonly AnnotationEvent[], jobId: string, timeout = 5000) {
	const deadline = performance.now() + timeout

	while (performance.now() < deadline) {
		const last = events.findLast((event) => event.job.jobId === jobId)?.job
		if (last && last.state !== 'queued' && last.state !== 'running') return last
		await Bun.sleep(5)
	}

	throw new Error(`job ${jobId} did not end`)
}

// Submits an annotation that must be accepted and returns its job.
function submit(service: AnnotationService, imageId: string, request: AnnotationRequest = REQUEST): AnnotationJob {
	const outcome = service.submit(imageId, request)
	if (outcome.status !== 'accepted') throw new Error(`not accepted: ${outcome.status}`)
	return outcome.job
}

// Runs an annotation to its completion and returns its result.
async function annotate(service: AnnotationService, events: readonly AnnotationEvent[], imageId: string, request: AnnotationRequest = REQUEST) {
	const job = submit(service, imageId, request)
	expect((await ended(events, job.jobId)).state).toBe('completed')
	return service.result(job.jobId)!
}

type Handler = (req: Request & { params: Record<string, string> }) => Response | Promise<Response>

type AnnotationRoutes = ReturnType<typeof createAnnotationRoutes>

// Calls a route of the annotation API.
function call(routes: AnnotationRoutes, route: keyof AnnotationRoutes, method: 'GET' | 'POST', params: Record<string, string>, body?: unknown) {
	const handler = (routes[route] as unknown as Record<string, Handler>)[method]
	const req = Object.assign(new Request('http://localhost/', { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params })
	return Promise.resolve(handler(req))
}

describe('observation context', () => {
	const header = (cards: Record<string, string | number>) => cards as FitsHeader

	test('the middle of the exposure from DATE-OBS', () => {
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00' }), 30)).toEqual({ time: Date.UTC(2026, 9, 27, 3, 0, 15), origin: 'dateObs', approximate: false, exposure: 30, start: Date.UTC(2026, 9, 27, 3), end: Date.UTC(2026, 9, 27, 3, 0, 30), center: 'geocentric' })
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00.250' }), undefined)).toEqual({ time: Date.UTC(2026, 9, 27, 3, 0, 0, 250), origin: 'dateObs', approximate: false, center: 'geocentric' })
	})

	test('the start from DATE-END only with the exposure', () => {
		const dateEnd = header({ 'DATE-END': '2026-10-27T03:01:00' })
		expect(observationContext(dateEnd, 60)).toMatchObject({ time: Date.UTC(2026, 9, 27, 3, 0, 30), origin: 'dateEnd', start: Date.UTC(2026, 9, 27, 3) })
		expect(observationContext(dateEnd, undefined)).toBeUndefined()
	})

	test('a date without a time is approximate', () => {
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27' }), undefined)).toMatchObject({ time: Date.UTC(2026, 9, 27), approximate: true })
	})

	test('the site of the header', () => {
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00', SITELAT: 1, SITELONG: 2, SITEELEV: 3 }), undefined)).toMatchObject({ center: 'geocentricCorrected', site: { source: 'siteKeywords' } })
	})

	test('a site at 0° N, 0° E, and 0 m is a placeholder, not a site', () => {
		const placeholder = observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00', SITELAT: 0, SITELONG: 0, SITEELEV: 0 }), undefined)
		expect(placeholder).toMatchObject({ center: 'geocentric' })
		expect(placeholder?.site).toBeUndefined()
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00', SITELAT: 0, SITELONG: 0, SITEELEV: 5 }), undefined)).toMatchObject({ center: 'geocentricCorrected' })
	})

	test('the current time without a date, when given', () => {
		const now = Date.UTC(2026, 9, 28, 12)
		expect(observationContext(header({ 'DATE-OBS': 'yesterday' }), 30)).toBeUndefined()
		expect(observationContext(header({}), 30)).toBeUndefined()
		expect(observationContext(header({}), 30, now)).toEqual({ time: now, origin: 'now', approximate: false, center: 'geocentric' })
		expect(observationContext(header({ 'DATE-OBS': '2026-10-27T03:00:00' }), undefined, now)).toMatchObject({ origin: 'dateObs' })
	})
})

describe('service', () => {
	test('annotates the catalog objects through the WCS of the header', async () => {
		const { images, service, events } = setup()
		const info = await images.open(writeImage(wcs()))
		const result = await annotate(service, events, info.id)

		expect(result.wcs).toEqual({ source: 'header' })
		expect(result.solution.CTYPE1).toBe('RA---TAN')
		expect(result.field.rightAscension).toBeCloseTo(M42.ra, 6)
		expect(result.field.radius).toBeCloseTo((Math.SQRT2 * 0.5 * Math.PI) / 180, 4)
		expect(result.objects.map((e) => e.id)).toEqual(['catalog:1001879'])
		expect(result.objects[0]).toMatchObject({ ref: { kind: 'catalog', id: 1001879 }, layer: 'deepSky', name: 'Great Orion Nebula', typeName: 'HII Region', magnitude: 4 })
		expect(result.counts).toEqual({ star: 0, deepSky: 1, solarSystem: 0, satellite: 0, minorBody: 0 })
		expect(result.constellations.lines).toHaveLength(1)
		expect(result.constellations.labels.map((e) => e.code)).toEqual(['ORI'])
		expect(result).toMatchObject({ width: SIZE, height: SIZE, truncated: false })
	})

	test('keeps a deep-sky object whose extent reaches the image', async () => {
		const { images, service, events } = setup()
		// M 42 reaches 0.75° from its center; the image spans 0.5° on each side of its own.
		const near = await images.open(writeImage(wcs(M42.ra + (1.1 * Math.PI) / 180 / Math.cos(M42.dec))))
		const far = await images.open(writeImage(wcs(M42.ra + (1.4 * Math.PI) / 180 / Math.cos(M42.dec))))

		expect((await annotate(service, events, near.id)).objects.map((e) => e.id)).toEqual(['catalog:1001879'])
		expect((await annotate(service, events, far.id)).objects).toBeEmpty()
	})

	test('rotated and mirrored WCS', async () => {
		const { images, service, events } = setup()
		const info = await images.open(writeImage(wcs(M42.ra, M42.dec, { angle: 37, flipped: true })))
		expect((await annotate(service, events, info.id)).objects.map((e) => e.id)).toEqual(['catalog:1001879'])
	})

	test('moves the stars to the middle of the exposure, seen from the site of the header', async () => {
		const times: (number | undefined)[] = []
		const { images, service, events } = setup(sky(times))
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600), card('SITELAT', -23.55), card('SITELONG', -46.63)]))
		const result = await annotate(service, events, info.id)

		expect(times).toEqual([Date.UTC(2026, 9, 27, 3, 30)])
		expect(result.observation).toMatchObject({ time: Date.UTC(2026, 9, 27, 3, 30), origin: 'dateObs', center: 'geocentricCorrected', site: { source: 'siteKeywords' } })
		expect(result.objects.map((e) => e.layer)).toEqual(['deepSky'])
		expect(result.warnings).toBeEmpty()
	})

	test('moves the stars to the current time without a date', async () => {
		const times: (number | undefined)[] = []
		const { images, service, events } = setup(sky(times))
		const info = await images.open(writeImage(wcs()))
		const before = Date.now()
		const result = await annotate(service, events, info.id)

		expect(result.observation).toMatchObject({ origin: 'now', center: 'geocentric' })
		expect(result.observation.time).toBeGreaterThanOrEqual(before)
		expect(times).toEqual([result.observation.time])
		expect(result.warnings[0]).toContain('current time')
	})

	test('refuses an image without a usable WCS', async () => {
		const { images, service } = setup()
		const info = await images.open(writeImage())
		expect(service.submit(info.id, REQUEST)).toMatchObject({ status: 'contextUnavailable' })
		expect(service.submit('unknown', REQUEST)).toEqual({ status: 'missing' })
	})

	test('uses the solution of a plate solving job of the same image', async () => {
		const images = new ImageStore()
		const info = await images.open(writeImage())
		const header = await images.open(writeImage(wcs()))
		const solution = new PlateSolvingService(images, new ExternalToolsStore(AppDatabase.memory()), () => {}).solutions(header.id)!.header!
		const results: Record<string, PlateSolveResult> = {
			solved: { jobId: 'solved', imageId: info.id, solution } as unknown as PlateSolveResult,
			other: { jobId: 'other', imageId: 'another', solution } as unknown as PlateSolveResult,
			unsolved: { jobId: 'unsolved', imageId: info.id } as unknown as PlateSolveResult,
		}
		const events: AnnotationEvent[] = []
		const service = new AnnotationService(images, { result: (jobId) => results[jobId], solutions: () => ({ jobs: [] }) }, sky(), (event) => events.push(event))

		for (const plateSolveJobId of ['unknown', 'other', 'unsolved']) expect(service.submit(info.id, { ...REQUEST, plateSolveJobId }).status).toBe('contextUnavailable')
		const result = await annotate(service, events, info.id, { ...REQUEST, plateSolveJobId: 'solved' })
		expect(result.wcs).toEqual({ source: 'plateSolve', plateSolveJobId: 'solved' })
		expect(result.objects.map((e) => e.id)).toEqual(['catalog:1001879'])
	})

	test('answers an equivalent request instead of running again', async () => {
		const { images, service, events } = setup()
		const info = await images.open(writeImage(wcs()))
		const job = submit(service, info.id)

		expect(service.submit(info.id, REQUEST)).toEqual({ status: 'active', job: service.job(job.jobId)! })
		await ended(events, job.jobId)
		expect(service.submit(info.id, REQUEST)).toMatchObject({ status: 'cached', job: { jobId: job.jobId } })
		expect(service.submit(info.id, { ...REQUEST, magnitudeLimit: 10 }).status).toBe('accepted')
		expect(annotationCacheKey(info.id, REQUEST)).toBe(annotationCacheKey(info.id, { ...REQUEST, bodies: { solarSystem: false, satellite: true, minorBody: true } }))
		expect(annotationCacheKey(info.id, MINOR)).toBe(annotationCacheKey(info.id, { ...MINOR, magnitudeLimit: 5, bodies: { solarSystem: true, satellite: true, minorBody: true } }))
		expect(annotationCacheKey(info.id, MINOR)).not.toBe(annotationCacheKey(info.id, { ...MINOR, bodies: { solarSystem: true, satellite: false, minorBody: true } }))
	})

	test('cancels a waiting job', async () => {
		const { images, service, events } = setup()
		const info = await images.open(writeImage(wcs()))
		const first = submit(service, info.id)
		const second = submit(service, info.id, { ...REQUEST, magnitudeLimit: 5 })

		expect(service.cancel(second.jobId)).toBeTrue()
		expect(await ended(events, second.jobId)).toMatchObject({ state: 'cancelled', code: 'cancelled' })
		expect((await ended(events, first.jobId)).state).toBe('completed')
		expect(service.cancel(first.jobId)).toBeFalse()
	})

	test('drops the results of a released image', async () => {
		const { images, service, events } = setup()
		const info = await images.open(writeImage(wcs()))
		const { jobId } = await annotate(service, events, info.id)

		images.close(info.id)
		expect(service.result(jobId)).toBeUndefined()
		expect(service.results(info.id)).toBeEmpty()
	})
})

describe('online catalogs', () => {
	const SIMBAD: AnnotationRequest = { ...REQUEST, catalog: 'simbad' }
	const GAIA: AnnotationRequest = { ...REQUEST, catalog: 'gaia' }

	// A SIMBAD object at an offset from M 42 in radians.
	function simbadObject(id: number, name: string, offset: number, patch: Partial<SimbadObject> = {}): SimbadObject {
		return { id, name, rightAscension: M42.ra + offset, declination: M42.dec, ...patch }
	}

	// A Gaia DR3 source at an offset from M 42 in radians.
	function gaiaStar(id: string, offset: number, magnitude: number, patch: Partial<VizierGaiaCatalogEntry> = {}): VizierGaiaCatalogEntry {
		return { id, epoch: 2000, rightAscension: M42.ra + offset, declination: M42.dec, magnitude, ...patch }
	}

	// Search answering objects and recording its calls; a search that never answers waits for its signal.
	function search<A extends unknown[], T>(objects: readonly T[] | 'hang' | Error, calls: A[], signalOf: (args: A) => AbortSignal) {
		return (...args: A): Promise<readonly T[]> => {
			calls.push(args)
			if (objects === 'hang')
				return new Promise((_, reject) => {
					signalOf(args).addEventListener('abort', () => reject(new Error('aborted')))
				})
			if (objects instanceof Error) return Promise.reject(objects)
			return Promise.resolve(objects)
		}
	}

	// SIMBAD search stub.
	function simbad(objects: readonly SimbadObject[] | 'hang' | Error, calls: Parameters<SimbadSearch>[] = []): SimbadSearch {
		return search<Parameters<SimbadSearch>, SimbadObject>(objects, calls, (args) => args[3]!.signal!)
	}

	// Gaia search stub.
	function gaia(objects: readonly VizierGaiaCatalogEntry[] | 'hang' | Error, calls: Parameters<GaiaSearch>[] = []): GaiaSearch {
		return search<Parameters<GaiaSearch>, VizierGaiaCatalogEntry>(objects, calls, (args) => args[3].signal)
	}

	test('annotates with SIMBAD: deep-sky objects by their extent, then stars, by position', async () => {
		const times: (number | undefined)[] = []
		const calls: Parameters<SimbadSearch>[] = []
		const objects = [
			simbadObject(1, '* tet01 Ori C', 0.001, { type: 'SB*', magnitude: 5.1 }),
			simbadObject(2, 'NGC 1977', 0.002, { type: 'RNe', magnitude: 7, majorAxis: 0.006, minorAxis: 0.003, orientation: 0.5 }),
			simbadObject(3, 'far galaxy', 0.02, { type: 'G', majorAxis: 0.004 }),
			simbadObject(4, 'big galaxy', 0.012 / Math.cos(M42.dec), { type: 'G', majorAxis: 0.01 }),
			simbadObject(5, 'odd', -0.001, { type: 'X' as SimbadObject['type'] }),
		]
		const { images, service, events } = setup(sky(times), { simbad: simbad(objects, calls) })
		const info = await images.open(writeImage(wcs()))
		const result = await annotate(service, events, info.id, SIMBAD)
		const [ra, dec, radius, options] = calls[0]

		expect(times).toBeEmpty()
		expect(ra).toBeCloseTo(M42.ra, 6)
		expect(dec).toBeCloseTo(M42.dec, 6)
		expect(radius).toBeGreaterThan(result.field.radius)
		expect(options).toMatchObject({ magnitudeLimit: 12, limit: 4000 })
		expect(result.objects.map((e) => e.id)).toEqual(['simbad:2', 'simbad:4', 'simbad:5', 'simbad:1'])
		expect(result.objects[0]).toMatchObject({ layer: 'deepSky', name: 'NGC 1977', designations: [], typeName: 'Reflection Nebula', magnitude: 7, majorAxis: 0.006, minorAxis: 0.003, orientation: 0.5, ref: { kind: 'coordinates', rightAscension: M42.ra + 0.002, declination: M42.dec } })
		expect(result.objects[2]).toMatchObject({ layer: 'deepSky', typeName: 'X-ray Source' })
		expect(result.objects[3]).toMatchObject({ layer: 'star', typeName: 'Spectroscopic Binary', magnitude: 5.1 })
		expect(result.counts).toEqual({ star: 1, deepSky: 3, solarSystem: 0, satellite: 0, minorBody: 0 })
		expect(result.constellations.labels.map((e) => e.code)).toEqual(['ORI'])
		expect(result.truncated).toBeFalse()
		expect(result.warnings[0]).toContain('SIMBAD')
	})

	test('moves the stars of an online catalog by their proper motion to the observation instant', async () => {
		// 1 rad per century in right ascension and half of it in declination, from J2000 to 2026-10-27 03:30 UTC.
		const star = gaiaStar('42', 0, 9, { pmRA: 0.0001, pmDEC: 0.00005, rightAscension: M42.ra - 0.0026872, declination: M42.dec - 0.0013436 })
		const { images, service, events } = setup(sky(), { gaia: gaia([star]) })
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600)]))
		const result = await annotate(service, events, info.id, GAIA)
		const years = (Date.UTC(2026, 9, 27, 3, 30) - Date.UTC(2000, 0, 1, 12)) / 86400000 / 365.25

		expect(result.objects).toHaveLength(1)
		expect(result.objects[0]).toMatchObject({ id: 'gaia:42', layer: 'star', name: 'Gaia DR3 42', typeName: 'Star', magnitude: 9 })
		expect(result.objects[0].rightAscension).toBeCloseTo(star.rightAscension + 0.0001 * years, 6)
		expect(result.objects[0].declination).toBeCloseTo(star.declination + 0.00005 * years, 6)
		expect(result.objects[0].ref).toEqual({ kind: 'coordinates', rightAscension: result.objects[0].rightAscension, declination: result.objects[0].declination })
	})

	test('asks Gaia DR3 for the brightest stars and says when the field had more', async () => {
		const calls: Parameters<GaiaSearch>[] = []
		const stars = Array.from({ length: 2000 }, (_, i) => gaiaStar(`${i}`, ((i % 40) - 20) * 0.0002, 10 + i / 1000))
		const { images, service, events } = setup(sky(), { gaia: gaia(stars, calls) })
		const info = await images.open(writeImage(wcs()))
		const result = await annotate(service, events, info.id, GAIA)

		expect(calls[0][3]).toMatchObject({ magnitudeLimit: 12, limit: 2000 })
		expect(result.counts.star).toBe(2000)
		expect(result.truncated).toBeTrue()
		expect(result.warnings.some((e) => e.includes('only the brightest'))).toBeTrue()
	})

	test('fails as the service failed, timed out, or was cancelled', async () => {
		const failing = setup(sky(), { simbad: simbad(new Error('HTTP 500')) })
		const slow = setup(sky(), { gaia: gaia('hang'), catalogTimeout: 50 })
		const hanging = setup(sky(), { simbad: simbad('hang') })
		const [one, two, three] = await Promise.all([failing.images.open(writeImage(wcs())), slow.images.open(writeImage(wcs())), hanging.images.open(writeImage(wcs()))])

		expect(await ended(failing.events, submit(failing.service, one.id, SIMBAD).jobId)).toMatchObject({ state: 'failed', code: 'providerFailed', error: 'SIMBAD could not be used: HTTP 500' })
		expect(await ended(slow.events, submit(slow.service, two.id, GAIA).jobId)).toMatchObject({ state: 'failed', code: 'timeout', error: 'VizieR did not answer within 0.05 s' })

		const job = submit(hanging.service, three.id, SIMBAD)
		while (hanging.service.job(job.jobId)?.state !== 'running') await Bun.sleep(5)
		expect(hanging.service.cancel(job.jobId)).toBeTrue()
		expect(await ended(hanging.events, job.jobId)).toMatchObject({ state: 'cancelled', code: 'cancelled' })
	})

	test('the hosts of SIMBAD share the time a catalog job may take', async () => {
		const requests: { id: string; options?: OnlineRequestOptions }[] = []
		const online: OnlineRequest = (id, _attempt, options) => {
			requests.push({ id, options })
			return Promise.reject(new Error('down'))
		}
		const { images, service, events } = setup(sky(), { online, catalogTimeout: 5000 })
		const info = await images.open(writeImage(wcs()))

		expect(await ended(events, submit(service, info.id, SIMBAD).jobId)).toMatchObject({ state: 'failed', code: 'providerFailed' })
		expect(requests).toHaveLength(1)
		expect(requests[0].id).toBe('simbad')
		expect(requests[0].options?.budget).toBe(5000)
		expect(requests[0].options?.signal).toBeInstanceOf(AbortSignal)
	})

	test('a catalog job of another catalog is another annotation', async () => {
		const { images, service, events } = setup(sky(), { simbad: simbad([]) })
		const info = await images.open(writeImage(wcs()))
		await annotate(service, events, info.id)

		expect(annotationCacheKey(info.id, REQUEST)).toBe(annotationCacheKey(info.id, { ...REQUEST, catalog: 'local' }))
		expect(annotationCacheKey(info.id, SIMBAD)).not.toBe(annotationCacheKey(info.id, REQUEST))
		expect(annotationCacheKey(info.id, SIMBAD)).not.toBe(annotationCacheKey(info.id, GAIA))
		expect(annotationCacheKey(info.id, MINOR)).toBe(annotationCacheKey(info.id, { ...MINOR, catalog: 'simbad' }))
		expect(service.submit(info.id, SIMBAD).status).toBe('accepted')
	})
})

describe('solar-system bodies', () => {
	// An image of M 42 with a known start and a one-hour exposure.
	const exposed = () => writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600)])

	test('searches the cone at the middle of the exposure and keeps the bodies on the image, brightest first', async () => {
		const calls: { args: Parameters<SolarSystemSearch> }[] = []
		const { images, service, events } = setup(sky(), { skybot: skybot([skybotObject('far', 0.1), skybotObject('2003 QW37', 0.001, { number: 172438, magnitude: 20 }), skybotObject('2017 YJ66', -0.001)], calls) })
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600)]))
		const result = await annotate(service, events, info.id, MINOR)
		const [time, ra, dec, radius, options, signal] = calls[0].args

		expect(time).toBe(Date.UTC(2026, 9, 27, 3, 30))
		expect(ra).toBeCloseTo(M42.ra, 6)
		expect(dec).toBeCloseTo(M42.dec, 6)
		expect(radius).toBeGreaterThan(result.field.radius)
		expect(options).toEqual({ observer: '500', objects: { asteroids: true, planets: true, comets: true } })
		expect(signal).toBeInstanceOf(AbortSignal)
		expect(result.objects.map((e) => e.id)).toEqual(['skybot:2017 YJ66', 'skybot:172438'])
		expect(result.objects[1]).toMatchObject({ layer: 'minorBody', name: '(172438) 2003 QW37', designations: ['2003 QW37'], typeName: 'MB>Inner', magnitude: 20, positionError: 1e-6, center: 'geocentric', rightAscension: M42.ra + 0.001 })
		expect(result.objects[1].ref).toBeUndefined()
		expect(result.objects[1].motion!.start[0]).toBeCloseTo(M42.ra + 0.001 - 0.0005, 9)
		expect(result.objects[1].motion!.end[0]).toBeCloseTo(M42.ra + 0.001 + 0.0005, 9)
		expect(result.counts).toEqual({ star: 0, deepSky: 0, solarSystem: 0, satellite: 0, minorBody: 2 })
		expect(result.observation).toMatchObject({ center: 'geocentric' })
		expect(result.observation?.site).toBeUndefined()
		expect(result.constellations).toEqual({ lines: [], labels: [] })
	})

	test('moves the geocentric positions by the parallax of the site of the header', async () => {
		const { images, service, events } = setup(sky(), { skybot: skybot([skybotObject('near', 0.001, { distance: 0.01 }), skybotObject('unknown distance', -0.001)]) })
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600), card('SITELAT', -23.55), card('SITELONG', -46.63), card('SITEELEV', 760)]))
		const result = await annotate(service, events, info.id, MINOR)
		const location = geodeticLocation(deg(-46.63), deg(-23.55), meter(760), Ellipsoid.WGS84)
		const at = (time: number) => timeUnix(time / 1000, true)
		const [near, unknown] = result.objects
		const expected = geocentricToTopocentric(M42.ra + 0.001, M42.dec, 0.01, at(Date.UTC(2026, 9, 27, 3, 30)), location)

		expect(result.observation).toMatchObject({ center: 'geocentricCorrected', site: { source: 'siteKeywords' } })
		expect(result.observation.site!.latitude).toBeCloseTo(-23.55, 9)
		expect(result.observation.site!.longitude).toBeCloseTo(-46.63, 9)
		expect(result.observation.site!.elevation).toBeCloseTo(760, 6)
		expect(near.center).toBe('geocentricCorrected')
		expect(near.rightAscension).toBeCloseTo(expected[0], 12)
		expect(near.declination).toBeCloseTo(expected[1], 12)
		// 0.01 AU away, the parallax of a site on the Earth is about a third of a degree.
		expect(Math.hypot((near.rightAscension - (M42.ra + 0.001)) * Math.cos(M42.dec), near.declination - M42.dec)).toBeGreaterThan(0.001)
		expect(near.motion!.start).toEqual(geocentricToTopocentric(M42.ra + 0.001 - 0.0005, M42.dec, 0.01, at(Date.UTC(2026, 9, 27, 3)), location))
		expect(unknown).toMatchObject({ center: 'geocentric', rightAscension: M42.ra - 0.001 })
		expect(result.warnings.some((e) => e.includes('no distance'))).toBeTrue()
	})

	test('the context of an image: its observation date and site', async () => {
		const { images, service } = setup(sky(), { skybot: skybot([]) })
		const dated = await images.open(writeImage([text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 60), card('SITELAT', 10), card('SITELONG', 20), card('SITEELEV', 30)]))
		const undated = await images.open(writeImage([card('SITELAT', 10), card('SITELONG', 20)]))
		const routes = createAnnotationRoutes(service)

		expect(service.context(dated.id)).toMatchObject({ observation: { time: Date.UTC(2026, 9, 27, 3, 0, 30), origin: 'dateObs', center: 'geocentricCorrected' }, site: { source: 'siteKeywords' } })
		expect(service.context(undated.id)!.observation).toBeUndefined()
		expect(service.context(undated.id)!.site).toBeDefined()
		const response = await call(routes, '/api/images/:id/annotations/context', 'GET', { id: dated.id })
		expect(((await response.json()) as AnnotationImageContext).site!.latitude).toBeCloseTo(10, 9)
		expect((await call(routes, '/api/images/:id/annotations/context', 'GET', { id: 'unknown' })).status).toBe(404)
	})

	test('sees the bodies from the center of the Earth without a site', async () => {
		const calls: { args: Parameters<SolarSystemSearch> }[] = []
		const { images, service, events } = setup(sky(), { skybot: skybot([], calls) })
		const info = await images.open(exposed())
		const result = await annotate(service, events, info.id, MINOR)

		expect(calls[0].args[4]?.observer).toBe('500')
		expect(result.observation?.center).toBe('geocentric')
		expect(result.warnings.some((e) => e.includes('center of the Earth'))).toBeTrue()
	})

	test('refuses a search without a date, outside the epochs of SkyBoT, wider than its cone, or of no group', async () => {
		const { images, service } = setup(sky(), { skybot: skybot([]) })
		const timeless = await images.open(writeImage(wcs()))
		const future = await images.open(writeImage([...wcs(), text('DATE-OBS', '2100-01-01T00:00:00')]))
		const exposedImage = await images.open(exposed())
		const field = { rightAscension: 0, declination: 0, radius: 0.01, scale: 1e-5 }
		const observation = { time: Date.UTC(2026, 0, 1), origin: 'dateObs', approximate: false, center: 'geocentric' } as const

		expect(service.submit(timeless.id, MINOR)).toMatchObject({ status: 'contextUnavailable', error: expect.stringContaining('no observation date') })
		expect(service.submit(future.id, MINOR)).toMatchObject({ status: 'contextUnavailable', error: expect.stringContaining('1889') })
		expect(service.submit(exposedImage.id, { ...MINOR, bodies: { solarSystem: false, satellite: false, minorBody: false } })).toMatchObject({ status: 'contextUnavailable', error: expect.stringContaining('at least one group') })
		expect(solarSystemSearchUnavailable({ ...field, radius: 0.2 }, observation)).toContain('10°')
		expect(solarSystemSearchUnavailable(field, observation)).toBeUndefined()
	})

	test('sorts the Sun, the Moon, the planets, and their satellites into their groups, keeping those asked for', async () => {
		const calls: { args: Parameters<SolarSystemSearch> }[] = []
		const found = [
			skybotObject('Jupiter', 0.0005, { number: 5, class: 'Planet', magnitude: -2 }),
			skybotObject('Io', 0.0006, { number: 501, class: 'Satellite', magnitude: 5.5 }),
			skybotObject('Moon', -0.0005, { number: 10, class: 'Satellite', magnitude: -10 }),
			skybotObject('Sun', 0.0002, { number: 11, class: 'Star', magnitude: -26.7 }),
			skybotObject('Astraea', -0.0002, { number: 5, magnitude: 10 }),
		]
		const { images, service, events } = setup(sky(), { skybot: skybot(found, calls) })
		const info = await images.open(exposed())
		const all = await annotate(service, events, info.id, MINOR)

		expect(all.objects.map((e) => [e.id, e.layer, e.name])).toEqual([
			['body:10', 'solarSystem', 'Sun'],
			['body:301', 'solarSystem', 'Moon'],
			['body:599', 'solarSystem', 'Jupiter'],
			['satellite:501', 'satellite', 'Io'],
			['skybot:5', 'minorBody', '(5) Astraea'],
		])
		expect(all.objects[2]).toMatchObject({ ref: { kind: 'body', code: '599' }, typeName: 'Planet', designations: [] })
		expect(all.objects[3]).toMatchObject({ typeName: 'Natural Satellite', designations: [] })
		expect(all.objects[3].ref).toEqual({ kind: 'naturalSatellite', naif: 501 })
		expect(all.counts).toEqual({ star: 0, deepSky: 0, solarSystem: 3, satellite: 1, minorBody: 1 })

		const majors = await annotate(service, events, info.id, { ...MINOR, bodies: { solarSystem: true, satellite: false, minorBody: false } })
		expect(calls[1].args[4]?.objects).toEqual({ asteroids: false, planets: true, comets: false })
		expect(majors.objects.map((e) => e.layer)).toEqual(['solarSystem', 'solarSystem', 'solarSystem'])

		await annotate(service, events, info.id, { ...MINOR, bodies: { solarSystem: false, satellite: false, minorBody: true } })
		expect(calls[2].args[4]?.objects).toEqual({ asteroids: true, planets: false, comets: true })
	})

	test('a failure or a timeout of SkyBoT fails the search alone', async () => {
		const failing = setup(sky(), { skybot: skybot(new Error('HTTP 500')) })
		const info = await failing.images.open(exposed())
		const local = await annotate(failing.service, failing.events, info.id)
		const failed = submit(failing.service, info.id, MINOR)

		expect(await ended(failing.events, failed.jobId)).toMatchObject({ state: 'failed', code: 'providerFailed', error: expect.stringContaining('HTTP 500') })
		expect(failing.service.result(local.jobId)).toBe(local)

		const slow = setup(sky(), { skybot: skybot('hang'), skybotTimeout: 50 })
		const image = await slow.images.open(exposed())
		const timedOut = submit(slow.service, image.id, MINOR)
		expect(await ended(slow.events, timedOut.jobId)).toMatchObject({ state: 'failed', code: 'timeout' })
	})

	test('keeps the asteroids and comets when SkyBoT fails for the planets', async () => {
		const calls: { args: Parameters<SolarSystemSearch> }[] = []
		const search: SolarSystemSearch = (...args) => {
			calls.push({ args })
			if (args[4]?.objects?.planets) return Promise.reject(new Error('SkyBoT answered: planetary_ephem'))
			return Promise.resolve([skybotObject('2017 YJ66', 0.001)])
		}
		const { images, service, events } = setup(sky(), { skybot: search })
		const info = await images.open(exposed())
		const job = submit(service, info.id, MINOR)

		expect((await ended(events, job.jobId)).state).toBe('completed')
		const result = service.result(job.jobId)!
		expect(result.objects.map((e) => e.id)).toEqual(['skybot:2017 YJ66'])
		expect(result.warnings).toContainEqual(expect.stringContaining('only the asteroids and comets'))
		expect(calls.map((e) => e.args[4]?.objects?.planets)).toEqual([true, false])

		const planets = setup(sky(), { skybot: search })
		const image = await planets.images.open(exposed())
		const failed = submit(planets.service, image.id, { ...MINOR, bodies: { solarSystem: true, satellite: true, minorBody: false } })
		expect(await ended(planets.events, failed.jobId)).toMatchObject({ state: 'failed', code: 'providerFailed', error: expect.stringContaining('planetary_ephem') })
	})

	test('a running search does not hold the local annotation back, and cancelling it aborts the request', async () => {
		const { images, service, events } = setup(sky(), { skybot: skybot('hang') })
		const info = await images.open(exposed())
		const search = submit(service, info.id, MINOR)
		await Bun.sleep(10)

		expect((await annotate(service, events, info.id)).counts.deepSky).toBe(1)
		expect(service.cancel(search.jobId)).toBeTrue()
		expect(await ended(events, search.jobId)).toMatchObject({ state: 'cancelled', code: 'cancelled' })
	})
})

describe('solar-system bodies of the ephemeris', () => {
	const EPHEMERIS: AnnotationRequest = { ...MINOR, source: 'ephemeris' }

	const BODIES = [fieldBody(20000001, 'minorBody', '(1) Ceres', 'Asteroid', 0.001, 8), fieldBody(599, 'solarSystem', 'Jupiter', 'Planet', 0.0005, -2), fieldBody(501, 'satellite', 'Io', 'Natural Satellite', 0.0006), fieldBody(699, 'solarSystem', 'Saturn', 'Planet', 0.1, 0.5)]

	test('places the bodies at the middle of the exposure from the site, without SkyBoT, brightest first', async () => {
		const calls: { args: Parameters<SolarSystemSearch> }[] = []
		const queries: FieldBodyQuery[] = []
		const { images, service, events } = setup(sky([], fieldSearch(BODIES, queries)), { skybot: skybot([], calls) })
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00'), card('EXPTIME', 3600), card('SITELAT', -23.55), card('SITELONG', -46.63), card('SITEELEV', 760)]))
		const result = await annotate(service, events, info.id, EPHEMERIS)

		expect(calls).toEqual([])
		expect(queries[0]).toMatchObject({ layers: { solarSystem: true, satellite: true, minorBody: true }, time: Date.UTC(2026, 9, 27, 3, 30), start: Date.UTC(2026, 9, 27, 3), end: Date.UTC(2026, 9, 27, 4) })
		expect(queries[0].location!.latitude).toBeCloseTo(deg(-23.55), 9)
		expect(result.observation.center).toBe('topocentric')
		expect(result.objects.map((e) => e.id)).toEqual(['body:599', 'minorBody:20000001', 'satellite:501'])
		expect(result.objects[0]).toMatchObject({ ref: { kind: 'body', code: '599' }, layer: 'solarSystem', name: 'Jupiter', typeName: 'Planet', magnitude: -2, center: 'topocentric' })
		expect(result.objects[1]).toMatchObject({ ref: { kind: 'minorBody', spkId: '20000001', designation: '(1) Ceres' }, typeName: 'Asteroid' })
		expect(result.objects[1].motion!.start[0]).toBeCloseTo(M42.ra + 0.001 - 0.0005, 12)
		expect(result.objects[2].ref).toEqual({ kind: 'naturalSatellite', naif: 501 })
		expect(result.counts).toEqual({ star: 0, deepSky: 0, solarSystem: 1, satellite: 1, minorBody: 1 })
		expect(result.warnings).toContainEqual(expect.stringContaining('installed SPK kernels'))
		expect(result.warnings.some((e) => e.includes('center of the Earth'))).toBeFalse()
	})

	test('an image without a date is searched at the current time, from the center of the Earth', async () => {
		const queries: FieldBodyQuery[] = []
		const { images, service, events } = setup(sky([], fieldSearch(BODIES, queries, { missed: 2 })))
		const info = await images.open(writeImage(wcs()))
		const before = Date.now()
		const result = await annotate(service, events, info.id, { ...EPHEMERIS, bodies: { solarSystem: true, satellite: false, minorBody: false } })

		expect(queries[0].time).toBeGreaterThanOrEqual(before)
		expect(queries[0].start).toBeUndefined()
		expect(queries[0].location).toBeUndefined()
		expect(result.observation).toMatchObject({ origin: 'now', center: 'geocentric' })
		expect(result.objects.map((e) => e.id)).toEqual(['body:599'])
		expect(result.warnings).toContainEqual(expect.stringContaining('current time'))
		expect(result.warnings).toContainEqual(expect.stringContaining('center of the Earth'))
		expect(result.warnings).toContainEqual(expect.stringContaining('2 bodies'))
		expect(result.warnings.some((e) => e.includes('installed SPK kernels'))).toBeFalse()
	})

	test('is a search apart from SkyBoT, and needs a group', async () => {
		const { images, service, events } = setup(sky([], fieldSearch(BODIES)), { skybot: skybot([skybotObject('2017 YJ66', 0.001)]) })
		const info = await images.open(writeImage([...wcs(), text('DATE-OBS', '2026-10-27T03:00:00')]))

		expect(annotationCacheKey(info.id, EPHEMERIS)).not.toBe(annotationCacheKey(info.id, MINOR))
		expect(annotationCacheKey(info.id, MINOR)).toBe(annotationCacheKey(info.id, { ...MINOR, source: 'skybot' }))
		expect((await annotate(service, events, info.id, MINOR)).objects.map((e) => e.id)).toEqual(['skybot:2017 YJ66'])
		expect((await annotate(service, events, info.id, EPHEMERIS)).objects.map((e) => e.id)).toEqual(['body:599', 'minorBody:20000001', 'satellite:501'])
		expect(service.submit(info.id, { ...EPHEMERIS, bodies: { solarSystem: false, satellite: false, minorBody: false } })).toMatchObject({ status: 'contextUnavailable', error: expect.stringContaining('at least one group') })
	})
})

describe('routes', () => {
	test('submit, job, result, snapshot, and cancel', async () => {
		const { images, service, events } = setup()
		const routes = createAnnotationRoutes(service)
		const info = await images.open(writeImage(wcs()))

		const submitted = await call(routes, '/api/images/:id/annotations', 'POST', { id: info.id }, REQUEST)
		expect(submitted.status).toBe(202)
		const job = (await submitted.json()) as AnnotationJob
		await ended(events, job.jobId)

		expect((await call(routes, '/api/images/:id/annotations', 'POST', { id: info.id }, REQUEST)).status).toBe(200)
		expect(((await (await call(routes, '/api/images/:id/annotations', 'GET', { id: info.id })).json()) as AnnotationJob[]).map((e) => e.jobId)).toEqual([job.jobId])
		expect(((await (await call(routes, '/api/annotations/:jobId', 'GET', { jobId: job.jobId })).json()) as AnnotationJob).state).toBe('completed')
		expect(((await (await call(routes, '/api/annotations/:jobId/result', 'GET', { jobId: job.jobId })).json()) as { objects: unknown[] }).objects).toHaveLength(1)
		expect(((await (await call(routes, '/api/annotations', 'GET', {})).json()) as { jobs: AnnotationJob[] }).jobs.map((e) => e.jobId)).toContain(job.jobId)
		expect((await call(routes, '/api/annotations/:jobId/cancel', 'POST', { jobId: job.jobId })).status).toBe(404)
		expect(events.every((e) => e.type === 'annotations:updated' && !('objects' in e.job))).toBeTrue()
	})

	test('errors', async () => {
		const { images, service } = setup()
		const routes = createAnnotationRoutes(service)
		const info = await images.open(writeImage())

		expect((await call(routes, '/api/images/:id/annotations', 'POST', { id: 'unknown' }, REQUEST)).status).toBe(404)
		const unavailable = await call(routes, '/api/images/:id/annotations', 'POST', { id: info.id }, REQUEST)
		expect(unavailable.status).toBe(422)
		expect(((await unavailable.json()) as { code: string }).code).toBe('contextUnavailable')
		expect((await call(routes, '/api/annotations/:jobId', 'GET', { jobId: 'unknown' })).status).toBe(404)
		const expired = await call(routes, '/api/annotations/:jobId/result', 'GET', { jobId: 'unknown' })
		expect(expired.status).toBe(404)
		expect(((await expired.json()) as { code: string }).code).toBe('expired')
	})
})
