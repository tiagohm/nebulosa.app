import { expect, test } from 'bun:test'
import { deg, hour } from 'nebulosa/src/math/units/angle'
import { AstroWeatherNights } from './astroweather.night'
import type { PlanningSite } from './observingplanner.astronomy'
import { samplePlan, sampleTarget } from './sequencer.fixture'
import { localInstant, sequencerNightWindows, targetSeconds } from './sequencer.windows'

const nights = new AstroWeatherNights()
const night = (site: PlanningSite) => (time: number) => nights.night({ observer: site, timeZone: site.timeZone, time })

const SAO_PAULO: PlanningSite = { name: 'São Paulo', latitude: -23.55, longitude: -46.633, elevation: 760, timeZone: 'America/Sao_Paulo' }
const BERLIN: PlanningSite = { name: 'Berlin', latitude: 52.52, longitude: 13.405, elevation: 34, timeZone: 'Europe/Berlin' }

// 21:00 of 2026-12-12 in São Paulo (UTC−3).
const SUMMER_EVENING = Date.UTC(2026, 11, 13, 0, 0)

test('a target of the southern summer clears 30° at night, and one never that high has no window', () => {
	const orion = sampleTarget({ id: 'orion' })
	const polaris = sampleTarget({ id: 'polaris', rightAscension: hour(2.53), declination: deg(89.26) })
	const windows = sequencerNightWindows(samplePlan({ targets: [orion, polaris] }), SAO_PAULO, SUMMER_EVENING, night(SAO_PAULO))

	expect(windows.night).toBe('2026-12-12')
	const [m42, north] = windows.targets
	expect(m42.intervals).toHaveLength(1)
	// The window opens at the end of astronomical twilight, M 42 being above 30° already, near 20:20, and closes with the
	// morning twilight near 03:45, local time; asked at 21:00, the window is still the one of the night.
	expect(m42.window!.start).toBeGreaterThan(Date.UTC(2026, 11, 12, 23, 0))
	expect(m42.window!.start).toBeLessThan(Date.UTC(2026, 11, 12, 23, 40))
	expect(m42.window!.end).toBeGreaterThan(Date.UTC(2026, 11, 13, 6, 30))
	expect(m42.window!.end).toBeLessThan(Date.UTC(2026, 11, 13, 7, 0))
	expect(north).toMatchObject({ targetId: 'polaris', intervals: [] })
	expect(north.window).toBeUndefined()
	expect(north.scheduled).toBeUndefined()
})

test('from sunrise on, the night of a run is the coming one, and before it the one ending', () => {
	const plan = samplePlan({ targets: [sampleTarget({ id: 'orion', window: { minimumAltitude: 0, horizon: false, maximumSunAltitude: deg(-18) } })] })
	// 08:10 of 2026-12-13 in São Paulo, after sunrise: tonight is the evening of 2026-12-13, and M 42 has its window in it.
	const morning = sequencerNightWindows(plan, SAO_PAULO, Date.UTC(2026, 11, 13, 11, 10), night(SAO_PAULO))
	expect(morning.night).toBe('2026-12-13')
	expect(morning.targets[0].window!.start).toBeGreaterThan(Date.UTC(2026, 11, 13, 22, 0))
	expect(morning.targets[0].scheduled).toBeDefined()
	// 04:30, before sunrise and after the astronomical darkness: still the night of 2026-12-12, with nothing left of it.
	const dawn = sequencerNightWindows(plan, SAO_PAULO, Date.UTC(2026, 11, 13, 7, 30), night(SAO_PAULO))
	expect(dawn.night).toBe('2026-12-12')
	expect(dawn.targets[0].window).toBeUndefined()
})

test('a northern night follows the same rules, and the first stretch not ended is the window', () => {
	const vega = sampleTarget({ id: 'vega', rightAscension: hour(18.6156), declination: deg(38.78), window: { minimumAltitude: deg(20), horizon: false, maximumSunAltitude: deg(-12) } })
	const evening = Date.UTC(2026, 6, 1, 20, 0)
	const windows = sequencerNightWindows(samplePlan({ targets: [vega] }), BERLIN, evening, night(BERLIN))
	expect(windows.night).toBe('2026-07-01')
	// Berlin never gets darker than nautical twilight in early July: the window is short and around local midnight.
	const window = windows.targets[0].window!
	expect(window.start).toBeGreaterThan(Date.UTC(2026, 6, 1, 20, 30))
	expect(window.end).toBeLessThan(Date.UTC(2026, 6, 2, 2, 0))

	// Asked after its end, the night has no window left for it.
	expect(sequencerNightWindows(samplePlan({ targets: [vega] }), BERLIN, window.end + 60_000, night(BERLIN)).targets[0].window).toBeUndefined()
})

test('local times fall on the evening from noon and on the next morning before, in the zone of the night, across a change of the clocks', () => {
	// The clocks of Berlin go back from 03:00 CEST to 02:00 CET in the morning of 2026-10-25.
	expect(localInstant('22:00', '2026-10-24', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 24, 20, 0))
	expect(localInstant('05:00', '2026-10-24', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 25, 4, 0))
	expect(localInstant('12:00', '2026-10-24', 'Europe/Berlin')).toBe(Date.UTC(2026, 9, 24, 10, 0))
	expect(localInstant('11:59', '2026-12-12', 'America/Sao_Paulo')).toBe(Date.UTC(2026, 11, 13, 14, 59))
})

test('a not-after before the not-before crosses midnight, and bounds the window', () => {
	const target = sampleTarget({ window: { horizon: false, notBefore: '23:30', notAfter: '01:15' } })
	const windows = sequencerNightWindows(samplePlan({ targets: [target] }), SAO_PAULO, SUMMER_EVENING, night(SAO_PAULO))
	expect(windows.targets[0].window).toEqual({ start: Date.UTC(2026, 11, 13, 2, 30), end: Date.UTC(2026, 11, 13, 4, 15) })
})

test('a horizon cutting the path of a target splits its night, and only the first stretch is its window', () => {
	// M 42 culminates north of the zenith from São Paulo, near azimuth 0°: a tree there hides it around culmination.
	const site: PlanningSite = {
		...SAO_PAULO,
		horizon: [
			{ azimuth: 0, altitude: 85 },
			{ azimuth: 20, altitude: 85 },
			{ azimuth: 30, altitude: 0 },
			{ azimuth: 330, altitude: 0 },
			{ azimuth: 340, altitude: 85 },
		],
	}
	const target = sampleTarget({ window: { minimumAltitude: deg(30), horizon: true, maximumSunAltitude: deg(-18) } })
	const open = sequencerNightWindows(samplePlan({ targets: [{ ...target, window: { ...target.window, horizon: false } }] }), site, SUMMER_EVENING, night(site)).targets[0]
	const hidden = sequencerNightWindows(samplePlan({ targets: [target] }), site, SUMMER_EVENING, night(site)).targets[0]

	expect(open.intervals).toHaveLength(1)
	expect(hidden.intervals).toHaveLength(2)
	expect(hidden.window).toEqual(hidden.intervals[0])
	expect(hidden.intervals[0].start).toBe(open.intervals[0].start)
	expect(hidden.intervals[1].end).toBe(open.intervals[0].end)
})

test('a run waits for the Sun below its limit and for a local time, whichever is later', () => {
	const plan = samplePlan({ start: { waitUntil: { sunBelow: deg(-12), notBefore: '23:00' }, cool: false, unpark: false, openCover: false, openDome: false, domeSlaving: false, temperatureCompensation: false } })
	expect(sequencerNightWindows(plan, SAO_PAULO, SUMMER_EVENING, night(SAO_PAULO)).startAt).toBe(Date.UTC(2026, 11, 13, 2, 0))
	const sun = sequencerNightWindows({ ...plan, start: { ...plan.start, waitUntil: { sunBelow: deg(-12) } } }, SAO_PAULO, Date.UTC(2026, 11, 12, 20, 0), night(SAO_PAULO)).startAt!
	expect(sun).toBeGreaterThan(Date.UTC(2026, 11, 12, 22, 30))
	expect(sun).toBeLessThan(Date.UTC(2026, 11, 13, 0, 0))
	expect(sequencerNightWindows(samplePlan(), SAO_PAULO, SUMMER_EVENING, night(SAO_PAULO)).startAt).toBeUndefined()
})

test('targets are scheduled in plan order, each after the one before, and one whose window the others fill is not reached', () => {
	const first = sampleTarget({ id: 'first' })
	const second = sampleTarget({ id: 'second' })
	const block = first.blocks[0]
	// A third that needs more than the whole window, so a fourth with the same window is never reached.
	const long = sampleTarget({ id: 'long', blocks: [{ ...block, id: 'long', count: 1000 }] })
	const last = sampleTarget({ id: 'last' })
	const windows = sequencerNightWindows(samplePlan({ targets: [first, second, long, last] }), SAO_PAULO, SUMMER_EVENING, night(SAO_PAULO), { [block.id]: 0 })
	const [a, b, c, d] = windows.targets

	expect(a.needed).toBe(a.planned)
	expect(a.scheduled!.start).toBe(Math.max(SUMMER_EVENING, a.window!.start))
	expect(a.scheduled!.end - a.scheduled!.start).toBe(a.needed * 1000)
	expect(b.scheduled!.start).toBe(a.scheduled!.end)
	expect(c.scheduled!.end).toBe(c.window!.end)
	expect(d.window).toBeDefined()
	expect(d.scheduled).toBeUndefined()
})

test('a target counts its arrival steps once it has frames left, and nothing once complete', () => {
	const target = sampleTarget({ onArrival: { center: false, startGuiding: false, autoFocus: false } })
	const bare = targetSeconds(target)
	expect(targetSeconds({ ...target, onArrival: { center: true, startGuiding: true, autoFocus: true } }) - bare).toBe(90 + 60 + 180)
	const done = Object.fromEntries(target.blocks.map((block) => [block.id, block.count]))
	expect(targetSeconds(target, done)).toBe(0)
})

// 21:00 in São Paulo on the evenings of a new Moon (2026-12-09), a first quarter (2026-12-16), and a full Moon (2026-12-24).
const NEW_MOON_EVENING = Date.UTC(2026, 11, 10, 0, 0)
const FIRST_QUARTER_EVENING = Date.UTC(2026, 11, 17, 0, 0)
const FULL_MOON_EVENING = Date.UTC(2026, 11, 25, 0, 0)

test('a Moon limit shortens the window while the Moon is up and near, and the stretch it rules out says how near', () => {
	const free = sampleTarget({ id: 'free' })
	// The first-quarter Moon, near RA 23.3 h, is about 95° from M 42 and sets near midnight.
	const limited = sampleTarget({ id: 'limited', window: { ...free.window, minimumMoonSeparation: deg(100) } })
	const [open, shut] = sequencerNightWindows(samplePlan({ targets: [free, limited] }), SAO_PAULO, FIRST_QUARTER_EVENING, night(SAO_PAULO)).targets

	expect(open.moon).toEqual([])
	expect(shut.window!.end).toBe(open.window!.end)
	expect(shut.window!.start).toBeGreaterThan(open.window!.start + 3_600_000)
	expect(shut.moon).toHaveLength(1)
	expect(shut.moon[0].start).toBe(open.window!.start)
	expect(shut.moon[0].end).toBe(shut.window!.start)
	expect(shut.moon[0].closest).toBeGreaterThan(deg(85))
	expect(shut.moon[0].closest).toBeLessThan(deg(100))
})

test('a Moon below the horizon never rules a target out', () => {
	const free = sampleTarget({ id: 'free' })
	// Even 179° away, the new Moon, below the horizon all through the darkness, leaves the window whole.
	const limited = sampleTarget({ id: 'limited', window: { ...free.window, minimumMoonSeparation: deg(179) } })
	const [open, shut] = sequencerNightWindows(samplePlan({ targets: [free, limited] }), SAO_PAULO, NEW_MOON_EVENING, night(SAO_PAULO)).targets

	expect(shut.intervals).toEqual(open.intervals)
	expect(shut.moon).toEqual([])
})

test('a full Moon near a target all night leaves it no window, and the whole of its night is ruled out by the Moon', () => {
	const free = sampleTarget({ id: 'free' })
	// The full Moon, near RA 7.2 h and Dec +26°, stays within about 40° of M 42 all night.
	const limited = sampleTarget({ id: 'limited', window: { ...free.window, minimumMoonSeparation: deg(60) } })
	const [open, shut] = sequencerNightWindows(samplePlan({ targets: [free, limited] }), SAO_PAULO, FULL_MOON_EVENING, night(SAO_PAULO)).targets

	expect(shut.intervals).toEqual([])
	expect(shut.window).toBeUndefined()
	expect(shut.moon.map(({ start, end }): { start: number; end: number } => ({ start, end }))).toEqual([...open.intervals])
})
