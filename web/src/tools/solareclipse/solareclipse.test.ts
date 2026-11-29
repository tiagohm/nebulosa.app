import { expect, test } from 'bun:test'
import type { SolarEclipseSummary } from 'api'
import { proxy } from 'valtio'
import type { EclipseIo } from '../eclipse/eclipse'
import {
	centralLineText,
	isStaleLocal,
	contactName,
	eclipseBounds,
	findEclipse,
	findEclipseFrom,
	globalPoints,
	initialSolarEclipseState,
	labelRows,
	limitName,
	nextEclipse,
	openSolarEclipseMap,
	selectEvent,
	selectMapPlace,
	selectPoint,
	setLayer,
	setViewFraction,
	settleViewFraction,
	setViewSettings,
	showEclipse,
	type SolarEclipseState,
	syncPlace,
	visibilityHeadline,
} from './solareclipse'

// Fake API whose responses are released by the test, in any order.
function fakeApi() {
	const pending: { url: string; resolve: (value: unknown, status?: number) => void }[] = []
	const requested: string[] = []

	const io: EclipseIo = {
		time: () => Date.UTC(2026, 0, 1),
		fetch: (input, init) =>
			new Promise<Response>((resolve, reject) => {
				requested.push(input)
				init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
				pending.push({ url: input, resolve: (value, status = 200) => resolve(Response.json(value, { status })) })
			}),
	}

	const release = async (match: (url: string) => boolean, value: unknown, status?: number) => {
		const index = pending.findIndex((e) => match(e.url))
		expect(index).toBeGreaterThanOrEqual(0)
		pending.splice(index, 1)[0].resolve(value, status)
		await Bun.sleep(0)
	}

	return { io, pending, requested, release }
}

function summary(maximum: number, type: SolarEclipseSummary['type'] = 'total'): SolarEclipseSummary {
	return { id: `${maximum}`, type, maximum, magnitude: 1.05, gamma: 0.34, central: type !== 'partial', lunation: 1 }
}

function mapOf(eclipse: SolarEclipseSummary) {
	return { eclipse, deltaT: 69, points: {}, paths: {} }
}

function localOf(eclipse: SolarEclipseSummary, longitude: number) {
	return {
		eclipseId: eclipse.id,
		location: { longitude, latitude: 0 },
		visibility: { kind: 'partialOnlyVisible', text: 'Only the partial phase is visible', hasGeometricEclipse: true, hasObservableEclipse: true, hasCentralPhase: false, centralPhaseKind: 'none', sunMotion: 'none', completeness: { partialContactsComplete: true, centralContactsComplete: true } },
		details: {},
		events: [],
		view: { width: 450, height: 160, shapes: [] },
	}
}

const A = summary(Date.UTC(2026, 7, 12, 17, 46))
const B = summary(Date.UTC(2027, 1, 6, 16, 0), 'annular')

function newState(): SolarEclipseState {
	return proxy<SolarEclipseState>(initialSolarEclipseState())
}

test('opens on the next eclipse after now, from the active site', async () => {
	const state = newState()
	const { io, release } = fakeApi()
	const home = { name: 'Home', latitude: -23.5, longitude: -46.6, elevation: 760, timeZone: 'America/Sao_Paulo' }

	openSolarEclipseMap(state, home, io)
	expect(state.location).toEqual({ mode: 'active' })
	expect(state.place).toEqual({ longitude: -46.6, latitude: -23.5 })
	expect(state.loading).toBe(true)

	await release((url) => url === `/api/eclipses/solar?time=${Date.UTC(2026, 0, 1)}&direction=next`, A)
	expect(state.eclipse).toEqual(A)

	await release((url) => url.startsWith(`/api/eclipses/solar/${A.id}/local?longitude=-46.6&latitude=-23.5&event=MAX`), localOf(A, -46.6))
	await release((url) => url === `/api/eclipses/solar/${A.id}/map`, mapOf(A))
	expect(state.map?.eclipse).toEqual(A)
	expect(state.local?.eclipseId).toBe(A.id)
	expect(state.loading).toBe(false)

	// Opening again keeps what is shown, and a location chosen.
	state.location = { mode: 'saved', siteId: 'other' }
	const { io: again, requested } = fakeApi()
	openSolarEclipseMap(state, home, again)
	expect(requested).toEqual([])
	expect(state.location).toEqual({ mode: 'saved', siteId: 'other' })
})

test('a late answer of a superseded search is discarded', async () => {
	const state = newState()
	const { io, release } = fakeApi()

	void findEclipse(state, 0, 'next', io)
	void findEclipseFrom(state, '2027-01-01', io)

	await release((url) => url === `/api/eclipses/solar?time=${Date.UTC(2027, 0, 1) - 1}&direction=next`, B)
	await release((url) => url === '/api/eclipses/solar?time=0&direction=next', A).catch(() => undefined)
	await release((url) => url === `/api/eclipses/solar/${B.id}/map`, mapOf(B))

	expect(state.eclipse).toEqual(B)
	expect(state.map?.eclipse).toEqual(B)
})

test('a linked eclipse replaces the one shown, with its local circumstances', async () => {
	const state = newState()
	state.eclipse = A
	state.map = mapOf(A)
	state.place = { longitude: 10, latitude: 20 }
	const { io, requested, release } = fakeApi()

	void showEclipse(state, B.id, io)
	expect(requested).toEqual([`/api/eclipses/solar/${B.id}/map`])
	expect(state.eclipse).toBeUndefined()
	expect(state.map).toBeUndefined()
	expect(state.loading).toBe(true)

	await release((url) => url.endsWith('/map'), mapOf(B))
	expect(state.eclipse).toEqual(B)
	expect(state.map?.eclipse).toEqual(B)
	expect(state.loading).toBe(false)
	expect(requested.at(-1)).toStartWith(`/api/eclipses/solar/${B.id}/local?longitude=10&latitude=20`)
})

test('the linked eclipse already shown is not loaded again, unless forced', () => {
	const state = newState()
	state.eclipse = A
	state.map = mapOf(A)
	const { io, requested } = fakeApi()

	void showEclipse(state, A.id, io)
	expect(requested).toEqual([])

	// A new kernel generation asks for it again.
	void showEclipse(state, A.id, io, true)
	expect(requested).toEqual([`/api/eclipses/solar/${A.id}/map`])
	expect(state.eclipse).toEqual(A)
})

test('a linked eclipse supersedes a search in progress, and an unknown id is an error', async () => {
	const state = newState()
	const { io, release } = fakeApi()

	void findEclipse(state, 0, 'next', io)
	void showEclipse(state, '42', io)
	await release((url) => url.startsWith('/api/eclipses/solar?'), A).catch(() => undefined)
	await release((url) => url === '/api/eclipses/solar/42/map', { error: 'Solar eclipse not found', code: 'notFound' }, 404)

	expect(state.eclipse).toBeUndefined()
	expect(state.map).toBeUndefined()
	expect(state.error).toBe('Solar eclipse not found')
	expect(state.unknownLink).toBe(true)
	expect(state.loading).toBe(false)
})

test('a click on the map asks only for the local circumstances, and a contact or layer never for the map', async () => {
	const state = newState()
	state.eclipse = A
	state.map = mapOf(A)
	const { io, requested, release } = fakeApi()

	void selectMapPlace(state, { longitude: 10, latitude: 20 }, io)
	expect(state.location).toEqual({ mode: 'manual', latitude: 20, longitude: 10, elevation: 0, timeZone: 'UTC' })
	expect(requested).toEqual([`/api/eclipses/solar/${A.id}/local?longitude=10&latitude=20&event=MAX&orientation=zenith&handedness=eastRight&ghosts=true`])

	void selectEvent(state, 'C2', io)
	void setViewSettings(state, { orientation: 'north', ghosts: false }, io)
	setLayer(state, 'riseSet', true)
	setLayer(state, 'centralLine', false)
	expect(requested.at(-1)).toBe(`/api/eclipses/solar/${A.id}/local?longitude=10&latitude=20&event=C2&orientation=north&handedness=eastRight&ghosts=false`)
	expect(requested.length).toBe(3)
	expect(requested.every((url) => url.includes('/local?'))).toBe(true)
	expect(state.layers).toEqual({ centralLine: false, umbralLimits: true, penumbralLimits: true, riseSet: true, points: true, labels: true })

	await release((url) => url.includes('ghosts=false'), localOf(A, 10))
	await release((url) => url.includes('event=MAX'), localOf(A, 99)).catch(() => undefined)
	expect(state.local?.location.longitude).toBe(10)
	expect(state.localLoading).toBe(false)
})

test('a visible-only search that finds nothing keeps the eclipse shown and says why', async () => {
	const state = newState()
	state.eclipse = A
	state.place = { longitude: 10, latitude: 80 }
	state.visibleOnly = true
	const { io, release } = fakeApi()

	void nextEclipse(state, io)
	await release((url) => url === `/api/eclipses/solar?time=${A.maximum}&direction=next&longitude=10&latitude=80`, { error: 'No solar eclipse visible here within 48 eclipses', code: 'notFound' }, 404)

	expect(state.eclipse).toEqual(A)
	expect(state.notice).toBe('No solar eclipse visible here within 48 eclipses')
	expect(state.error).toBeUndefined()
	expect(state.loading).toBe(false)
})

test('a fraction moved on the slider is asked for once it rests, or at once when the panel closes', async () => {
	const state = newState()
	state.eclipse = A
	const { io, requested } = fakeApi()

	void syncPlace(state, { latitude: 0, longitude: 10, elevation: 0 }, io)
	const before = requested.length
	void setViewFraction(state, 0.1, io, 5)
	void setViewFraction(state, 0.2, io, 5)
	expect(state.viewFraction).toBe(0.2)
	expect(requested.length).toBe(before)
	await Bun.sleep(20)
	expect(requested.length).toBe(before + 1)
	expect(requested.at(-1)).toContain('&event=0.2&')

	void setViewFraction(state, 0.3, io, 1000)
	void settleViewFraction(state, io)
	expect(requested.at(-1)).toContain('&event=0.3&')
	void settleViewFraction(state, io)
	expect(requested.length).toBe(before + 2)
})

test('the Local View draws a fraction of the eclipse until a contact is chosen, and keeps it for another place', () => {
	const state = newState()
	state.eclipse = A
	const { io, requested } = fakeApi()

	void syncPlace(state, { latitude: 0, longitude: 10, elevation: 0 }, io)
	void setViewFraction(state, 0.25, io, 0)
	expect(requested.at(-1)).toContain('&event=0.25&')
	void setViewFraction(state, 0.25, io, 0)
	expect(requested.length).toBe(2)

	void selectMapPlace(state, { longitude: 30, latitude: 0 }, io)
	expect(requested.at(-1)).toContain('longitude=30&latitude=0&event=0.25&')

	void selectEvent(state, state.selectedEvent, io)
	expect(state.viewFraction).toBeUndefined()
	expect(requested.at(-1)).toContain(`&event=${state.selectedEvent}&`)
	void selectEvent(state, 'C2', io)
	expect(requested.at(-1)).toContain('&event=C2&')
})

test('a new place keeps the circumstances shown until its own arrive, and drops them if those fail', async () => {
	const state = newState()
	state.eclipse = A
	const { io, release } = fakeApi()

	void syncPlace(state, { latitude: 0, longitude: 10, elevation: 0 }, io)
	await release((url) => url.includes('longitude=10&latitude=0'), localOf(A, 10))
	expect(isStaleLocal(state.local, state.place)).toBe(false)

	void selectMapPlace(state, { longitude: 30, latitude: 0 }, io)
	expect(state.local?.location.longitude).toBe(10)
	expect(isStaleLocal(state.local, state.place)).toBe(true)
	await release((url) => url.includes('longitude=30&latitude=0'), localOf(A, 30))
	expect(state.local?.location.longitude).toBe(30)
	expect(isStaleLocal(state.local, state.place)).toBe(false)

	void selectMapPlace(state, { longitude: 50, latitude: 0 }, io)
	await release((url) => url.includes('longitude=50&latitude=0'), { error: 'The circumstances failed', code: 'computationFailed' }, 500)
	expect(state.local).toBeUndefined()
	expect(state.localError).toBe('The circumstances failed')
})

test('a new elevation, name, or zone of the same place, or a zone of the times, asks for nothing; a new place asks again', async () => {
	const state = newState()
	state.eclipse = A
	state.map = mapOf(A)
	const { io, requested, release } = fakeApi()

	void syncPlace(state, { latitude: 20, longitude: 10, elevation: 0 }, io)
	await release((url) => url.includes('longitude=10&latitude=20'), localOf(A, 10))
	expect(requested.length).toBe(1)

	state.location = { mode: 'manual', latitude: 20, longitude: 10, elevation: 500, timeZone: 'Asia/Tokyo' }
	void syncPlace(state, { latitude: 20, longitude: 10, elevation: 500 }, io)
	state.zone = { mode: 'zone', zone: 'Europe/Berlin' }
	expect(requested.length).toBe(1)
	expect(state.local?.location.longitude).toBe(10)

	// A click keeps the zone of the coordinates entered.
	void selectMapPlace(state, { longitude: 30, latitude: 20 }, io)
	expect(state.location).toEqual({ mode: 'manual', latitude: 20, longitude: 30, elevation: 0, timeZone: 'Asia/Tokyo' })
	expect(state.local?.location.longitude).toBe(10)
	expect(requested.at(-1)).toStartWith(`/api/eclipses/solar/${A.id}/local?longitude=30&latitude=20`)

	// A location that gives no place, such as a deleted site, drops the request and the circumstances.
	void syncPlace(state, undefined, io)
	expect(state.place).toBeUndefined()
	expect(state.local).toBeUndefined()
	expect(state.localLoading).toBe(false)
	expect(requested.length).toBe(2)
})

test('a failed map is reported as an error', async () => {
	const state = newState()
	const { io, release } = fakeApi()

	void findEclipse(state, 0, 'next', io)
	await release((url) => url.startsWith('/api/eclipses/solar?'), A)
	await release((url) => url.endsWith('/map'), { error: 'The solar eclipse map did not finish within 30 s', code: 'computationFailed' }, 500)

	expect(state.error).toBe('The solar eclipse map did not finish within 30 s')
	expect(state.unknownLink).toBe(false)
	expect(state.notice).toBeUndefined()
	expect(state.loading).toBe(false)
})

test('names local contacts by the central phase of the place, and limits by the eclipse type', () => {
	expect(contactName('C1', 'none')).toBe('Partial eclipse begins')
	expect(contactName('C2', 'total')).toBe('Total eclipse begins')
	expect(contactName('C3', 'annular')).toBe('Annular eclipse ends')
	expect(contactName('C4', 'annular')).toBe('Partial eclipse ends')
	expect(limitName('total')).toBe('Limits of totality')
	expect(limitName('annular')).toBe('Limits of annularity')
	expect(limitName('hybrid')).toBe('Limits of the central path')
})

test('tells what a place sees with its central phase, never the whole eclipse outside the path', () => {
	expect(visibilityHeadline({ kind: 'completelyVisible', hasCentralPhase: false, centralPhaseKind: 'none' })).toBe('Partial eclipse here, all of it visible')
	expect(visibilityHeadline({ kind: 'completelyVisible', hasCentralPhase: true, centralPhaseKind: 'annular' })).toBe('Annular eclipse here, all of it visible')
	expect(visibilityHeadline({ kind: 'centralPhaseVisible', hasCentralPhase: true, centralPhaseKind: 'total' })).toBe('Totality visible, but not the whole eclipse')
	expect(visibilityHeadline({ kind: 'partiallyVisible', hasCentralPhase: true, centralPhaseKind: 'annular' })).toBe('Only the partial phase is visible: annularity is below the horizon')
	expect(visibilityHeadline({ kind: 'notVisible', hasCentralPhase: false, centralPhaseKind: 'none' })).toBe('The eclipse does not reach this place')
})

test('tells the distance from the central line with its side, or that the place is on it', () => {
	expect(centralLineText(46.36, 'northwest')).toBe('46 km, north-west side')
	expect(centralLineText(1391.8, 'south')).toBe('1,392 km, south side')
	expect(centralLineText(0.4, undefined)).toBe('On the line')
})

test('lists every global point in time order, the greatest duration among them', () => {
	const map = {
		...mapOf(A),
		points: { P4: { longitude: 0, latitude: 0, time: 40 }, MAX: { longitude: 10, latitude: 10, time: 20, sunAltitude: 70 }, P1: { longitude: 0, latitude: 0, time: 0 }, N1: { longitude: 50, latitude: 50 } },
		greatestEclipse: { longitude: 10, latitude: 10, time: 20, sunAltitude: 70, sunAzimuth: 150 },
		greatestDuration: { longitude: 12, latitude: 11, time: 21, sunAltitude: 69, sunAzimuth: 160, centralDuration: 268, pathWidth: 197, kind: 'total' as const },
	}

	const points = globalPoints(map)
	expect(points.map((point) => point.kind)).toEqual(['P1', 'MAX', 'GD', 'P4', 'N1'])
	expect(points[1].extreme).toEqual(map.greatestEclipse)
	expect(points[2]).toMatchObject({ longitude: 12, latitude: 11, extreme: { centralDuration: 268 } })
})

test('frames the central path of a central eclipse, and every path and point of a partial one', () => {
	expect(eclipseBounds(mapOf(A))).toBeUndefined()
	const points = { MAX: { longitude: -160, latitude: 20, time: 20 }, N1: { longitude: 60, latitude: 70 } }
	const partial = { ...mapOf(A), points, paths: { penumbraNorth: 'M10 40L30 50', riseSet: 'M350 80L355 85' } }
	expect(eclipseBounds(partial)).toEqual({ west: 60, east: 210, south: 5, north: 70 })
	const central = { ...mapOf(A), points, paths: { ...partial.paths, total: 'M15 60L25 70', umbraNorth: 'M15 58L25 68' } }
	expect(eclipseBounds(central)).toEqual({ west: -165, east: -155, south: 20, north: 32 })
})

test('stacks the labels of points that nearly coincide, across the antimeridian too', () => {
	const point = (longitude: number, latitude: number) => ({ kind: 'P1' as const, longitude, latitude })
	expect(labelRows([point(10, 10), point(11, 10.5), point(40, 10), point(10.5, 9), point(179.5, 0), point(-179.5, 1)])).toEqual([0, 1, 0, 2, 0, 1])
})

test('choosing the highlighted point again clears it, and a new eclipse clears it too', async () => {
	const state = newState()
	selectPoint(state, 'MAX')
	expect(state.selectedPoint).toBe('MAX')
	selectPoint(state, 'MAX')
	expect(state.selectedPoint).toBeUndefined()

	selectPoint(state, 'N1')
	const { io, release } = fakeApi()
	void findEclipse(state, 0, 'next', io)
	await release((url) => url.startsWith('/api/eclipses/solar?'), B)
	expect(state.selectedPoint).toBeUndefined()
})
