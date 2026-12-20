import { expect, test } from 'bun:test'
import type { SkyPosition } from 'api'
import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { DEC_TAN, RA_TAN } from 'nebulosa/src/astrometry/wcs/fits.wcs'
import { deg } from 'nebulosa/src/math/units/angle'
import { proxy } from 'valtio'
import type { RouteState } from '../../shell/route'
import { ofDateMatrix, toDate } from '../../sky/footprint'
import { framingPreviewEntry, type FramingPreviewState, mountCenter, newFramingDocument, newFramingName, openFramingAt, rotatorTurned, setFramingHidden, setPreviewCenter, setPreviewReference, skySelectionCenter, solvedOrientation } from './framing'

test('a new framing gets the first free name, its colour, and the Equipment Setup or the default optics', () => {
	expect(newFramingName([])).toBe('Framing 1')
	expect(newFramingName(['Framing 2', 'wide'])).toBe('Framing 3')
	expect(newFramingName(['framing 2'])).toBe('Framing 3')
	expect(newFramingDocument('Framing 1', 2)).toMatchObject({ name: 'Framing 1', color: 2, rotation: 0, optics: { telescope: { source: 'manual', focalLength: 600 }, camera: { source: 'manual' } } })

	const sensor = { kind: 'pixels', width: 6248, height: 4176, pixelSize: 3.76 } as const
	expect(newFramingDocument('Framing 2', 0, { focalLength: 800, focalMultiplier: 0.8, aperture: 200, sensor, rotation: 0 })).toEqual({
		name: 'Framing 2',
		color: 0,
		optics: { telescope: { source: 'setup', setupOptics: 'mainTelescope', focalLength: 800, aperture: 200, focalMultiplier: 0.8 }, camera: { source: 'setup', role: 'MAIN_CAMERA', sensor } },
		rotation: 0,
	})
})

test('the mount position of date is centered at J2000', () => {
	const time = Date.UTC(2026, 10, 18)
	const [rightAscension, declination] = toDate(ofDateMatrix(time), [deg(83.8), deg(-5.4)])
	const center = mountCenter({ rightAscension, declination }, time)
	expect(center.rightAscension).toBeCloseTo(deg(83.8), 12)
	expect(center.declination).toBeCloseTo(deg(-5.4), 12)
})

test('the preview keeps its center, background, survey, fit, and hidden framings', () => {
	const state = proxy<FramingPreviewState>({ source: 'sky', survey: 'CDS/P/DSS2/color', fit: 'all', hidden: [] })
	const entry = framingPreviewEntry(state)
	setPreviewCenter(state, { rightAscension: 1.5, declination: -0.1 }, 'M 42')
	state.source = 'survey'
	state.fit = 'selected'
	setFramingHidden(state, 'a', true)
	setFramingHidden(state, 'equipment', true)
	setFramingHidden(state, 'a', true)
	setFramingHidden(state, 'equipment', false)
	expect(entry.value()).toEqual({ center: { rightAscension: 1.5, declination: -0.1 }, centerName: 'M 42', source: 'survey', survey: 'CDS/P/DSS2/color', fit: 'selected', hidden: ['a'] })

	const restored = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	framingPreviewEntry(restored).restore({ center: { rightAscension: 2, declination: 0.2 }, source: 'survey', survey: 'CDS/P/2MASS/color', fit: 'selected', hidden: ['b', 3] })
	expect(restored).toMatchObject({ center: { rightAscension: 2, declination: 0.2 }, source: 'survey', survey: 'CDS/P/2MASS/color', fit: 'selected' })
	expect([...restored.hidden]).toEqual(['b'])
	framingPreviewEntry(restored).restore({ fit: 'sideways' })
	expect(restored.fit).toBe('selected')

	setPreviewCenter(state, undefined)
	expect(state.centerName).toBeUndefined()
})

test('Open in Framing centers the tool on the J2000 position of the Sky selection', () => {
	const time = Date.UTC(2026, 10, 18)
	const position = { rightAscensionJ2000: 1.2, declinationJ2000: -0.3 } as SkyPosition
	const noMount = { target: undefined, state: undefined }
	expect(skySelectionCenter({ ref: { kind: 'coordinates', rightAscension: 1.2, declination: -0.3 }, name: 'Sky Point' }, noMount, true, time)).toBeUndefined()
	expect(skySelectionCenter({ ref: { kind: 'coordinates', rightAscension: 1.2, declination: -0.3 }, name: 'Sky Point', position }, noMount, true, time)).toEqual({ center: { rightAscension: 1.2, declination: -0.3 }, name: 'Sky Point' })
	expect(skySelectionCenter({ ref: { kind: 'catalog', id: 1 }, name: 'M 42', catalog: { rightAscension: 1.46, declination: -0.09 } as never, position }, noMount, true, time)?.center).toEqual({ rightAscension: 1.46, declination: -0.09 })

	const [rightAscension, declination] = toDate(ofDateMatrix(time), [deg(83.8), deg(-5.4)])
	const mount = { target: { connectionId: 'c', id: 'm', name: 'EQ6' }, state: { connected: true, rightAscension, declination } as never }
	const mountRef = { kind: 'mount', connectionId: 'c', id: 'm' } as const
	expect(skySelectionCenter({ ref: mountRef, name: '' }, mount, true, time)?.center.rightAscension).toBeCloseTo(deg(83.8), 12)
	expect(skySelectionCenter({ ref: mountRef, name: '' }, mount, true, time)?.name).toBe('EQ6')
	expect(skySelectionCenter({ ref: mountRef, name: '' }, mount, false, time)).toBeUndefined()

	const state = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	const route = proxy<RouteState>({ route: { workspace: 'sky' }, lastPlaces: {} })
	openFramingAt({ center: { rightAscension: 1.2, declination: -0.3 }, name: 'Sky Point' }, state, route, { pushState: () => undefined })
	expect(state).toMatchObject({ center: { rightAscension: 1.2, declination: -0.3 }, centerName: 'Sky Point' })
	expect(route.route).toEqual({ workspace: 'planner', tool: 'framing' })
})

test('the preview keeps the measured orientation and drops a malformed one', () => {
	const state = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	const reference = { positionAngle: 123.4567, parity: 'FLIPPED', source: 'image M31.fits', observedAt: 1_700_000_000_000, rotatorAngle: 41.5, pierSide: 'WEST' } as const
	setPreviewReference(state, reference)
	expect(framingPreviewEntry(state).value()).toMatchObject({ reference })

	const restored = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	framingPreviewEntry(restored).restore({ reference })
	expect(restored.reference).toEqual(reference)
	framingPreviewEntry(restored).restore({ reference: { positionAngle: 370, source: 'frame', parity: 'SIDEWAYS', pierSide: 'NORTH', observedAt: 'yesterday' } })
	expect(restored.reference).toEqual({ positionAngle: 10, source: 'frame' })

	const empty = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	framingPreviewEntry(empty).restore({ reference: { positionAngle: 'north', source: 'frame' } })
	framingPreviewEntry(empty).restore({ reference: { positionAngle: 10 } })
	expect(empty.reference).toBeUndefined()

	setPreviewReference(state, undefined)
	expect(state.reference).toBeUndefined()
})

test('the orientation of a solved frame is the position angle of its image top at its center, with its header', () => {
	// Image top at PA 30°: the top (−Y) points 30° from north through east, the right (+X) 60° west of north.
	const theta = deg(30)
	const scale = 1 / 3600
	const solution = {
		CTYPE1: RA_TAN,
		CTYPE2: DEC_TAN,
		CRVAL1: 10,
		CRVAL2: 40,
		CRPIX1: 500.5,
		CRPIX2: 400.5,
		CD1_1: -scale * Math.cos(theta),
		CD1_2: -scale * Math.sin(theta),
		CD2_1: scale * Math.sin(theta),
		CD2_2: -scale * Math.cos(theta),
		widthInPixels: 1000,
		heightInPixels: 800,
		parity: 'NORMAL',
	} as unknown as PlateSolution
	const measured = solvedOrientation(solution, 'image M31.fits', { ROTATANG: 12.5, PIERSIDE: 'EAST' }, '2026-11-18T03:00:00Z')!
	expect(measured.positionAngle).toBeCloseTo(30, 6)
	expect(measured).toMatchObject({ parity: 'NORMAL', source: 'image M31.fits', observedAt: Date.UTC(2026, 10, 18, 3), rotatorAngle: 12.5, pierSide: 'EAST' })
	expect(solvedOrientation(solution, 'frame', { PIERSIDE: 'NEITHER' }, 'unknown')).toEqual({ positionAngle: measured.positionAngle, parity: 'NORMAL', source: 'frame' })
})

test('a rotator turned since a frame by more than half its step or 0.1°, across the wrap', () => {
	expect(rotatorTurned({ rotatorAngle: 10 }, 10.05)).toBe(false)
	expect(rotatorTurned({ rotatorAngle: 10 }, 10.2)).toBe(true)
	expect(rotatorTurned({ rotatorAngle: 10 }, 10.2, 1)).toBe(false)
	expect(rotatorTurned({ rotatorAngle: 359.98 }, 0.01)).toBe(false)
	expect(rotatorTurned({ rotatorAngle: 359 }, 1)).toBe(true)
	expect(rotatorTurned({}, 1)).toBe(false)
	expect(rotatorTurned({ rotatorAngle: 1 }, undefined)).toBe(false)
})

test('Open in Framing offers the orientation of a solved image and keeps the framing shown last', () => {
	const state = proxy<FramingPreviewState>({ source: 'sky', survey: 'x', fit: 'all', hidden: [] })
	const route = proxy<RouteState>({ route: { workspace: 'capture' }, lastPlaces: { planner: { workspace: 'planner', tool: 'framing', framing: 'f1' } } })
	const reference = { positionAngle: 30, source: 'image M31.fits' }
	openFramingAt({ center: { rightAscension: 0.2, declination: 0.7 }, name: 'M 31', reference }, state, route, { pushState: () => undefined })
	expect(state).toMatchObject({ center: { rightAscension: 0.2, declination: 0.7 }, centerName: 'M 31', reference })
	expect(route.route).toEqual({ workspace: 'planner', tool: 'framing', framing: 'f1' })

	// The Sky sends no orientation, so the one offered stays.
	openFramingAt({ center: { rightAscension: 1, declination: 0 }, name: 'M 42' }, state, route, { pushState: () => undefined })
	expect(state.reference).toEqual(reference)
})
