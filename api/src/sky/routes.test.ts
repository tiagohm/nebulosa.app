import { expect, test } from 'bun:test'
import { AppDatabase } from '../database'
import { SatelliteService, satelliteSkyAdapter } from '../satellites'
import { SatelliteEphemeris } from '../satellites.ephemeris'
import { SatelliteStore } from '../satellites.store'
import { SatelliteSync } from '../satellites.sync'
import { SkyEphemeris } from './ephemeris'
import { fixtureCatalog } from './fixture'
import { MinorBodies } from './minorbodies'
import { MAJOR_MOONS } from './naturalsatellites'
import { createSkyLocator, createSkyRoutes } from './routes'
import type { SkyBodyPosition, SkyCatalogObject, SkyNaturalSatellitePosition, SkyPositionResponse, SkySearchResult, SkyStarData } from './types'

const routes = createSkyRoutes({ catalog: fixtureCatalog(), constellations: { lines: [], boundaries: [], labels: [] }, ephemeris: new SkyEphemeris({ observer: () => Promise.reject(new TypeError('offline')) }), minorBodies: new MinorBodies({ fetch: () => Promise.reject(new TypeError('offline')) }) })

test('search lists solar-system bodies before catalog objects', async () => {
	const response = await routes['/api/sky/search'].GET(new Request('http://localhost/api/sky/search?q=an'))
	const results = (await response.json()) as SkySearchResult[]
	expect(results.filter((e) => e.category !== 'naturalSatellite').map((e) => e.name)).toEqual(['Uranus', 'Andromeda Galaxy'])
	expect(results[0].ref).toEqual({ kind: 'body', code: '799' })
})

test('search lists the natural satellites after the solar-system bodies, by name or NAIF code', async () => {
	const search = async (q: string) => (await (await routes['/api/sky/search'].GET(new Request(`http://localhost/api/sky/search?q=${q}`))).json()) as SkySearchResult[]
	const io = await search('io')
	const moons = io.filter((e) => e.category === 'naturalSatellite')

	expect(moons[0]).toEqual({ ref: { kind: 'naturalSatellite', naif: 501 }, name: 'Io', designations: ['NAIF 501'], category: 'naturalSatellite', typeName: 'Natural Satellite' })
	expect(moons.length).toBeLessThanOrEqual(10)
	expect(io.findIndex((e) => e.category === 'naturalSatellite')).toBeLessThan(io.findIndex((e) => e.category !== 'naturalSatellite' && e.category !== 'solarSystem') >>> 0)
	expect((await search('55501')).filter((e) => e.category === 'naturalSatellite').map((e) => e.name)).toEqual(['S/2003 J 2'])
	expect((await search('jupiter')).some((e) => e.category === 'naturalSatellite')).toBeFalse()
})

test('a natural satellite is located by its theory, and one without a theory or a kernel is unavailable, never a failure', async () => {
	const position = (naif: number) => routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'naturalSatellite', naif }, time: Date.UTC(2026, 9, 18, 12), observer: { latitude: -23.5, longitude: -46.6, elevation: 760 } }) }) as never)
	const io = await position(501)
	const { position: place, events } = (await io.json()) as SkyPositionResponse

	expect(io.status).toBe(200)
	expect(place.source).toBe('analytical')
	expect(place.magnitude).toBeWithin(5, 6)
	expect(events).toBeDefined()
	// Amalthea has no theory, and Horizons cannot be reached.
	expect((await position(505)).status).toBe(503)
})

test('the map places the major moons of the giant planets, or the satellites asked, from the theories only', async () => {
	const places = async (codes?: number[]) =>
		(await (await routes['/api/sky/naturalsatellites/positions'].POST(new Request('http://localhost/api/sky/naturalsatellites/positions', { method: 'POST', body: JSON.stringify({ time: Date.UTC(2026, 9, 18, 12), ...(codes && { codes }) }) }) as never)).json()) as SkyNaturalSatellitePosition[]
	const major = await places()

	expect(major.map((e) => e.naif)).toEqual(MAJOR_MOONS.map((e) => e.naif))
	expect(major.map((e) => e.naif)).toEqual([501, 502, 503, 504, 601, 602, 603, 604, 605, 606, 607, 608, 701, 702, 703, 704, 705, 801])
	expect(major.find((e) => e.naif === 606)?.planet).toBe('699')
	expect(major.find((e) => e.naif === 606)?.magnitude).toBeWithin(8, 9)
	expect(major.every((e) => e.magnitude !== undefined)).toBeTrue()
	expect((await places([401, 505])).map((e) => [e.naif, e.planet])).toEqual([[401, '499']])
})

test('object details and 404', async () => {
	const found = routes['/api/sky/objects/:id'].GET(Object.assign(new Request('http://localhost/api/sky/objects/32263'), { params: { id: '32263' } }) as never)
	expect(((await found.json()) as SkyCatalogObject).name).toBe('Sirius')

	const missing = routes['/api/sky/objects/:id'].GET(Object.assign(new Request('http://localhost/api/sky/objects/5'), { params: { id: '5' } }) as never)
	expect(missing.status).toBe(404)
})

test('star data is the J2000 catalog with proper motion, up to a magnitude', async () => {
	const response = routes['/api/sky/catalog/stars'].GET(new Request('http://localhost/api/sky/catalog/stars'))
	const stars = (await response.json()) as SkyStarData
	expect(stars.ids).toHaveLength(4)
	expect(stars.pmRA).toHaveLength(4)
	expect((await routes['/api/sky/catalog/stars'].GET(new Request('http://localhost/api/sky/catalog/stars?magnitude=1')).json()) as SkyStarData).toMatchObject({ ids: [32263, 27919] })
})

test('position of a catalog object with events', async () => {
	const body = { target: { kind: 'catalog', id: 32263 }, time: Date.UTC(2026, 9, 18, 12), observer: { latitude: -23.5, longitude: -46.6, elevation: 760 } }
	const response = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify(body) }) as never)
	const { position, events } = (await response.json()) as SkyPositionResponse
	expect(position.source).toBe('catalog')
	expect(position.altitude).toBeDefined()
	expect(events?.state).toBe('normal')
})

test('a fast position of a body has its events too', async () => {
	const body = { target: { kind: 'body', code: '499' }, time: Date.UTC(2026, 9, 18, 12), observer: { latitude: -23.5, longitude: -46.6, elevation: 760 }, mode: 'fast' }
	const response = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify(body) }) as never)
	const { position, events } = (await response.json()) as SkyPositionResponse
	expect(position.source).toBe('analytical')
	expect(events).toBeDefined()
})

test('position errors', async () => {
	const unknown = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'catalog', id: 5 }, time: 0 }) }) as never)
	expect(unknown.status).toBe(404)

	// SBDB and Horizons are both offline, and without elements there is no local model.
	const minor = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'minorBody', spkId: '20000001', designation: '1' }, time: 0 }) }) as never)
	expect(minor.status).toBe(503)
})

test('minor body search is unavailable offline', async () => {
	const response = await routes['/api/sky/minorbodies/search'].GET(new Request('http://localhost/api/sky/minorbodies/search?q=ceres'))
	expect(response.status).toBe(503)
	expect(((await response.json()) as { error: string }).error).toBe('SBDB cannot be reached')
})

test('local positions of the major bodies', async () => {
	const response = await routes['/api/sky/bodies'].POST(new Request('http://localhost/api/sky/bodies', { method: 'POST', body: JSON.stringify({ time: Date.UTC(2026, 9, 18, 12) }) }) as never)
	const bodies = (await response.json()) as SkyBodyPosition[]
	expect(bodies.map((e) => e.code)).toEqual(['10', '301', '199', '299', '499', '599', '699', '799', '899', '999'])
	expect(bodies[0].magnitude).toBe(-26.74)
})

test('constellations are located at their label', async () => {
	const withLabels = createSkyRoutes({ catalog: fixtureCatalog(), constellations: { lines: [], boundaries: [], labels: [{ name: 'Orion', rightAscension: 1.45, declination: 0.05 }] }, ephemeris: new SkyEphemeris(), minorBodies: new MinorBodies() })
	const details = withLabels['/api/sky/constellations/:code'].GET(Object.assign(new Request('http://localhost/api/sky/constellations/ori'), { params: { code: 'ori' } }) as never)
	expect(((await details.json()) as { name: string }).name).toBe('Orion')

	const body = { target: { kind: 'constellation', code: 'ORI' }, time: Date.UTC(2026, 9, 18, 12) }
	const response = await withLabels['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify(body) }) as never)
	const { position } = (await response.json()) as SkyPositionResponse
	expect(position.source).toBe('catalog')
	expect(position.rightAscensionJ2000).toBe(1.45)
	expect(position.distance).toBeUndefined()
	expect(position.constellationName).toBe('Orion')
})

test('satellites are searched and located through the satellite catalog, without events', async () => {
	const store = new SatelliteStore(AppDatabase.memory())
	const satellites = new SatelliteService(store, new SatelliteSync(store, () => undefined), new SatelliteEphemeris(() => ({ status: 'covered' })), () => undefined)
	satellites.import('ISS (ZARYA)\n1 25544U 98067A   23231.51768399  .00014050  00000+0  25837-3 0  9996\n2 25544  51.6415  14.7889 0003559 325.3396 149.4637 15.49477580411611')
	store.publish({ sourceKey: 'satcat:CATNR:5', objects: [{ noradId: '5', name: 'VANGUARD 1', cosparId: '1958-002B', catalog: { objectType: 'payload' } }], elements: [], at: 0 })
	const sky = createSkyRoutes({ catalog: fixtureCatalog(), constellations: { lines: [], boundaries: [], labels: [] }, ephemeris: new SkyEphemeris(), minorBodies: new MinorBodies(), satellites: satelliteSkyAdapter(satellites) })

	const found = (await (await sky['/api/sky/search'].GET(new Request('http://localhost/api/sky/search?q=zarya'))).json()) as SkySearchResult[]
	expect(found).toEqual([{ ref: { kind: 'satellite', noradId: '25544' }, name: 'ISS (ZARYA)', designations: ['NORAD 25544', '1998-067A'], category: 'satellite', typeName: 'Artificial satellite' }])
	expect(((await (await sky['/api/sky/search'].GET(new Request('http://localhost/api/sky/search?q=5'))).json()) as SkySearchResult[]).map((result) => result.name)).toContain('VANGUARD 1')

	const locate = (noradId: string, observer?: object) => sky['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'satellite', noradId }, time: Date.UTC(2023, 7, 19, 13), observer }) }) as never)
	const response = await locate('25544', { latitude: -23.5, longitude: -46.6, elevation: 760 })
	const { position, events } = (await response.json()) as SkyPositionResponse
	expect(position).toMatchObject({ source: 'sgp4', center: 'topocentric', time: Date.UTC(2023, 7, 19, 13) })
	expect(position.distance! * 149_597_870.7).toBeGreaterThan(400)
	expect(position.constellationName).toBeString()
	expect(position.magnitude).toBeUndefined()
	expect(events).toBeUndefined()
	expect(((await (await locate('25544')).json()) as SkyPositionResponse).position.center).toBe('geocentric')

	const noElements = await locate('5')
	expect(noElements.status).toBe(404)
	expect(((await noElements.json()) as { code: string }).code).toBe('noElements')
	expect((await locate('1')).status).toBe(404)
	// Without a satellite catalog a satellite is unknown.
	expect((await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'satellite', noradId: '25544' }, time: 0 }) }) as never)).status).toBe(404)
})

test('a meteor shower radiant is a direction the position route refuses and a mount never locates', async () => {
	const response = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target: { kind: 'meteorShower', id: 'iau:4' }, time: 0 }) }) as never)
	expect(response.status).toBe(422)
	expect(((await response.json()) as { code: string }).code).toBe('unsupportedTarget')
	const locate = createSkyLocator({ catalog: fixtureCatalog(), constellations: { lines: [], boundaries: [], labels: [] }, ephemeris: new SkyEphemeris({ observer: () => Promise.reject(new TypeError('offline')) }), minorBodies: new MinorBodies({ fetch: () => Promise.reject(new TypeError('offline')) }) })
	expect(await locate({ kind: 'meteorShower', id: 'iau:4' }, { time: 0 })).toBeUndefined()
})

test('fixed coordinates are located as a J2000 point, with events, by the route and the locator of the mounts', async () => {
	const target = { kind: 'coordinates', rightAscension: 1.45, declination: -0.1 } as const
	const observer = { latitude: -23.5, longitude: -46.6, elevation: 760 }
	const response = await routes['/api/sky/position'].POST(new Request('http://localhost/api/sky/position', { method: 'POST', body: JSON.stringify({ target, time: Date.UTC(2026, 9, 18, 12), observer }) }) as never)
	const { position, events } = (await response.json()) as SkyPositionResponse
	expect(position.source).toBe('catalog')
	expect(position.rightAscensionJ2000).toBeCloseTo(1.45, 12)
	expect(position.declinationJ2000).toBeCloseTo(-0.1, 12)
	expect(position.altitude).toBeNumber()
	expect(events).toBeDefined()
	const locate = createSkyLocator({ catalog: fixtureCatalog(), constellations: { lines: [], boundaries: [], labels: [] }, ephemeris: new SkyEphemeris(), minorBodies: new MinorBodies() })
	expect((await locate(target, { time: Date.UTC(2026, 9, 18, 12), observer }))?.rightAscensionJ2000).toBeCloseTo(1.45, 12)
})
