import { describe, expect, test } from 'bun:test'
import type { PlanetSiteNight, PlanetWindows } from 'api'
import { parseRoute, routePath } from '../../shell/route'
import { elongationVisibility } from './ElongationTable'
import { catalogFeatures } from './mars'
import {
	applyOpening,
	apparitionRange,
	bestAltitudeTime,
	choosePlanet,
	inspectedMoon,
	createPlanetPlannerState,
	loadTrack,
	daylightDays,
	dustSeason,
	isPlannerPlanet,
	marsSeason,
	meridianDelayMinutes,
	moveClock,
	nightLabel,
	openingTime,
	planetPlannerViewEntry,
	restoredSunLimit,
	retreatingCap,
	selectMoon,
	sourceName,
	visualAperture,
} from './planets'
import { globeView } from './PlanetViewer'

const DEG = Math.PI / 180
const MINUTE = 60_000

describe('sun limit', () => {
	test('restores only a limit inside 10° to 45°', () => {
		expect(restoredSunLimit(20)).toBe(20)
		expect(restoredSunLimit(10)).toBe(10)
		expect(restoredSunLimit(45)).toBe(45)
		expect(restoredSunLimit(5)).toBeUndefined()
		expect(restoredSunLimit(60)).toBeUndefined()
		expect(restoredSunLimit('20')).toBeUndefined()
		expect(restoredSunLimit(Number.NaN)).toBeUndefined()
	})

	test('the view entry falls back to 15° and writes only a changed limit', () => {
		const view = { sunLimitDegrees: 30 }
		const entry = planetPlannerViewEntry(view)
		entry.restore({ sunLimitDegrees: 3 })
		expect(view.sunLimitDegrees).toBe(15)
		expect(entry.value()).toBeUndefined()
		entry.restore({ sunLimitDegrees: 25 })
		expect(view.sunLimitDegrees).toBe(25)
		expect(entry.value()).toEqual({ sunLimitDegrees: 25 })
		entry.restore(undefined)
		expect(view.sunLimitDegrees).toBe(15)
	})
})

describe('mars', () => {
	test('names the seasons from Ls', () => {
		expect(marsSeason(10 * DEG)).toBe('northern spring, southern autumn')
		expect(marsSeason(100 * DEG)).toBe('northern summer, southern winter')
		expect(marsSeason(200 * DEG)).toBe('northern autumn, southern spring')
		expect(marsSeason(300 * DEG)).toBe('northern winter, southern summer')
		expect(marsSeason(-10 * DEG)).toBe('northern winter, southern summer')
		expect(dustSeason(250 * DEG)).toBeTrue()
		expect(dustSeason(65 * DEG)).toBeFalse()
		expect(retreatingCap(30 * DEG)).toBe('north')
		expect(retreatingCap(200 * DEG)).toBe('south')
		expect(retreatingCap(120 * DEG)).toBeUndefined()
	})

	test('the same central meridian returns about 40 minutes later each day', () => {
		const rate = 350.89 * DEG
		expect(meridianDelayMinutes(-9.6 * DEG, 2 * Math.PI + -9.6 * DEG)).toBeCloseTo(39.4, 0)
		expect(meridianDelayMinutes(-8.7 * DEG, rate)).toBeCloseTo(35.7, 0)
	})

	test('reads the albedo feature catalog in radians', () => {
		const features = catalogFeatures({ schema: 1, generatedAt: '', features: [[5732, 'Syrtis Major', 8.4, 69.5]] })
		expect(features[0].name).toBe('Syrtis Major')
		expect(features[0].longitude).toBeCloseTo(69.5 * DEG, 12)
		expect(() => catalogFeatures({ schema: 2, generatedAt: '', features: [] })).toThrow('version 2')
	})

	test('the globe view puts the sub-Earth point at the centre and the pole along its position angle', () => {
		const view = globeView(30 * DEG, 20 * DEG, 10 * DEG, 'north')
		const toward = [Math.cos(20 * DEG) * Math.cos(30 * DEG), Math.cos(20 * DEG) * Math.sin(30 * DEG), Math.sin(20 * DEG)]
		const apply = (v: readonly number[]) => [0, 1, 2].map((r) => view[3 * r] * v[0] + view[3 * r + 1] * v[1] + view[3 * r + 2] * v[2])
		const centre = apply(toward)
		expect(centre[0]).toBeCloseTo(0, 12)
		expect(centre[1]).toBeCloseTo(0, 12)
		expect(centre[2]).toBeCloseTo(1, 12)
		// North up and east left: the pole leans toward the east, to the left, by its position angle.
		const pole = apply([0, 0, 1])
		expect(Math.atan2(-pole[0], pole[1])).toBeCloseTo(10 * DEG, 12)
		// Increasing east longitude at the centre runs to the right for a north-up, east-left view of a prograde rotator.
		const east = apply([-Math.sin(30 * DEG), Math.cos(30 * DEG), 0])
		expect(east[0]).toBeGreaterThan(0)
		// Mirrored flips the horizontal axis only.
		const mirrored = globeView(30 * DEG, 20 * DEG, 10 * DEG, 'mirrored')
		expect(mirrored.slice(0, 3).map((v, i) => v + view[i])).toEqual([0, 0, 0])
		expect(mirrored.slice(3)).toEqual(view.slice(3))
	})
})

describe('planner', () => {
	test('choosing another planet drops the answers of the previous one', () => {
		const state = createPlanetPlannerState()
		state.highlight = 'phobos'
		state.tab = 'elongations'
		choosePlanet(state, 'venus')
		expect(state.planet).toBe('venus')
		expect(state.highlight).toBeUndefined()
		expect<string>(state.tab).toBe('apparition')
		expect(isPlannerPlanet('pluto')).toBeTrue()
		expect(isPlannerPlanet('jupiter')).toBeFalse()
	})

	test('the apparition spans whole days from a local noon', () => {
		const time = Date.UTC(2027, 1, 19, 3)
		const mercury = apparitionRange('mercury', time, 'America/Sao_Paulo')
		const mars = apparitionRange('mars', time, 'America/Sao_Paulo')
		expect((mercury.end - mercury.start) / 86_400_000).toBe(116)
		expect((mars.end - mars.start) / 86_400_000).toBe(366)
		expect(new Date(mars.start).getUTCHours()).toBe(15)
		expect(apparitionRange('mars', time + 3_600_000, 'America/Sao_Paulo')).toEqual(mars)
	})

	test('an elongation is observable inside a twilight window of the site long enough to observe in', () => {
		const windows = {
			nights: [
				{
					twilight: [
						{ start: 100 * MINUTE, end: 200 * MINUTE },
						{ start: 300 * MINUTE, end: 305 * MINUTE },
					],
				},
			],
		} as unknown as PlanetWindows
		expect(elongationVisibility(150 * MINUTE, windows, true)).toBe('observable')
		expect(elongationVisibility(250 * MINUTE, windows, true)).toBe('notObservable')
		// A 5-minute sliver is thrown away as too short, as in the night summary.
		expect(elongationVisibility(302 * MINUTE, windows, true)).toBe('notObservable')
		expect(elongationVisibility(150 * MINUTE, windows, false)).toBe('unknownNoSite')
	})

	test('names the sources and the apertures', () => {
		expect(sourceName({ modelVersion: 1, planet: 'pluto', scope: 'moons', source: { kind: 'analytical', planetary: 'VSOP87E+Meeus', satellites: 'synchronous', fallbackReason: 'noKernel' }, offline: false, generation: 0 })).toBe('Meeus Pluto + synchronous model')
		expect(visualAperture(13.6)).toBeCloseTo(15.1, 0)
	})

	test('a time outside the period moves the period to its evening', () => {
		const state = createPlanetPlannerState()
		state.eveningDate = '2026-11-28'
		state.following = true
		moveClock(state, Date.UTC(2026, 10, 29, 6), 'America/Sao_Paulo')
		expect(state.eveningDate).toBe('2026-11-28')
		expect(state.following).toBeFalse()
		moveClock(state, Date.UTC(2026, 11, 17, 12), 'America/Sao_Paulo')
		expect(state.eveningDate).toBe('2026-12-16')
		expect(state.time).toBe(Date.UTC(2026, 11, 17, 12))
	})

	test('the best altitude is the transit inside a window, else the window end nearest to it', () => {
		const night = { eveningDate: '2026-11-28', start: 0, end: 1000 * MINUTE, twilight: [{ start: 100 * MINUTE, end: 200 * MINUTE }], transit: { time: 150 * MINUTE, altitude: 1 } } as PlanetSiteNight
		expect(bestAltitudeTime(night)).toBe(150 * MINUTE)
		expect(bestAltitudeTime({ ...night, transit: { time: 300 * MINUTE, altitude: 1 } })).toBe(200 * MINUTE)
		expect(bestAltitudeTime({ ...night, transit: undefined })).toBe(100 * MINUTE)
		expect(bestAltitudeTime({ ...night, twilight: [{ start: 100 * MINUTE, end: 102 * MINUTE }] })).toBeUndefined()
	})

	test('the tool opens on the next best altitude unless real now is inside a window', () => {
		const night = { eveningDate: '2026-11-28', start: 0, end: 1000 * MINUTE, twilight: [{ start: 400 * MINUTE, end: 500 * MINUTE }], transit: { time: 450 * MINUTE, altitude: 1 } } as PlanetSiteNight
		const windows = { planet: 'mars', start: 0, end: 1000 * MINUTE, nights: [night] } as PlanetWindows
		expect(openingTime(windows, 100 * MINUTE)).toBe(450 * MINUTE)
		expect(openingTime(windows, 420 * MINUTE)).toBeUndefined()
		expect(openingTime(windows, 600 * MINUTE)).toBeUndefined()

		const state = createPlanetPlannerState()
		state.opening = true
		state.following = true
		applyOpening(state, windows, 100 * MINUTE)
		expect(state.time).toBe(450 * MINUTE)
		expect(state.opening).toBeFalse()
		state.following = true
		state.time = 0
		applyOpening(state, windows, 100 * MINUTE)
		expect(state.time).toBe(0)
	})

	test('joins the daylight windows split at the Sun transit and names the nights', () => {
		const noon = Date.UTC(2026, 10, 28, 15)
		const windows = {
			planet: 'mercury',
			start: 0,
			end: 0,
			sunLimit: 0.26,
			nights: [
				{ eveningDate: '2026-11-27', start: noon - 86_400_000, end: noon, twilight: [], daylight: [{ start: noon - 200 * MINUTE, end: noon }] },
				{
					eveningDate: '2026-11-28',
					start: noon,
					end: noon + 86_400_000,
					twilight: [],
					daylight: [
						{ start: noon, end: noon + 120 * MINUTE },
						{ start: noon + 130 * MINUTE, end: noon + 134 * MINUTE },
					],
				},
			],
		} as PlanetWindows
		expect(daylightDays(windows, 'America/Sao_Paulo')).toEqual([{ date: '2026-11-28', spans: [{ start: noon - 200 * MINUTE, end: noon + 120 * MINUTE }] }])
		expect(nightLabel('2026-11-28')).toBe('Nov 28→29')
		expect(nightLabel('2026-11-30')).toBe('Nov 30→Dec 1')
		expect(nightLabel('2026-12-31')).toBe('Dec 31→Jan 1')
	})

	test('the route carries the planet', () => {
		expect(parseRoute('/tools/planet-observing-planner/mars')).toEqual({ workspace: 'tools', tool: 'planet-observing-planner', planet: 'mars' })
		expect(routePath({ workspace: 'tools', tool: 'planet-observing-planner', planet: 'uranus' })).toBe('/tools/planet-observing-planner/uranus')
		expect(routePath({ workspace: 'tools', tool: 'planet-observing-planner' })).toBe('/tools/planet-observing-planner')
	})
})

test('a moon track answered for a planet no longer chosen is dropped, and a failed one is kept to show', async () => {
	const state = createPlanetPlannerState()
	state.planet = 'mars'
	const answer = Promise.withResolvers<Response>()
	const io = { fetch: () => answer.promise, time: () => 0 }
	const reading = loadTrack(state, { start: 0, end: 86_400_000 }, io)
	choosePlanet(state, 'venus')
	answer.resolve(Response.json({ planet: 'mars', times: [], moons: {} }))
	await reading
	expect(state.track).toBeUndefined()
	expect(state.trackLoading).toBeFalse()

	state.planet = 'mars'
	await loadTrack(state, { start: 0, end: 86_400_000 }, { fetch: () => Promise.resolve(Response.json({ error: 'The ephemeris is unavailable' }, { status: 503 })), time: () => 0 })
	expect(state.trackError).toBe('The ephemeris is unavailable')
})

test('a moon selected in the View is inspected while drawn, toggled by a second click, and dropped with the planet', () => {
	const state = createPlanetPlannerState()
	state.planet = 'pluto'
	const moon = { moon: 'charon', separation: 4e-6, positionAngle: 0, distance: 1.3e-4, depth: 1, disk: 'clear', eclipse: 'none', magnitude: 17 }
	const nix = { code: 902, east: 40, north: 0, depth: 1, separation: 1e-5, positionAngle: 1, distance: 3.2e-4, kernels: ['plu060'] }
	state.state = { planet: 'pluto', moons: { moons: [moon], signature: { source: { kind: 'analytical', planetary: 'VSOP87E+Meeus', satellites: 'synchronous', fallbackReason: 'noKernel' } } }, kernelMoons: { moons: [nix], generation: 1, offline: false } } as never

	selectMoon(state, 902)
	expect(inspectedMoon(state)).toMatchObject({ name: 'Nix', code: 902, source: 'plu060' })
	state.showKernelMoons = false
	expect(inspectedMoon(state)).toBeUndefined()

	selectMoon(state, 'charon')
	expect(inspectedMoon(state)).toMatchObject({ name: 'Charon', code: 901, magnitude: 17 })
	selectMoon(state, 'charon')
	expect(state.selectedMoon).toBeUndefined()

	selectMoon(state, 'charon')
	choosePlanet(state, 'mars')
	expect(state.selectedMoon).toBeUndefined()
})
