import type { PlanetApparition, PlanetaryEvent, PlanetaryEventBody, PlanetaryEventsSearch, PlanetaryFallbackReason, PlanetElongation, PlanetElongations, PlanetSignature, PlanetSiteNight, PlanetSourceReport, PlanetSpan, PlanetState, PlanetTrack, PlanetWindows, PlannerMoon, PlannerPlanet } from 'api'
import { MARS_EQUATORIAL_RADIUS_KM, MERCURY_EQUATORIAL_RADIUS_KM, NEPTUNE_EQUATORIAL_RADIUS_KM, PLUTO_RADIUS_KM, URANUS_EQUATORIAL_RADIUS_KM, VENUS_RADIUS_KM } from 'nebulosa/src/core/constants'
import { proxy } from 'valtio'
import { dateTimeFormat, formatDate, formatFixed } from '../../format'
import { aborted, fetchJson, jsonInit } from '../../http'
import { civilDateTime } from '../../location/calendar'
import type { SiteLocation } from '../../location/site'
import type { ViewEntry } from '../../profile/view'
import { navigate, type RouteState, routeState } from '../../shell/route'
import { type SkyClock, skyClock } from '../../sky/clock'
import { createRequestGuard } from '../../sky/selection'
import { planningSite, showTargetInSky } from '../observingplanner/observingplanner'
import { type KernelFileNames, kernelMoonDetail, kernelOrbitRequest, orbitDisplay, majorMoonDetail, type MoonDetail, type MoonSelection, selectedMoon } from '../planetary/moons'
import { browserPlannerIo, errorMessage, eveningOf, interpolateTrack as interpolateMoons, type MoonPosition, type PlanetOrientation, type PlanetPeriod, type PlanetRate, type PlannerIo, playClock, periodRange, scheduleLoad, setTime, syncSkyClock } from '../planetary/planetary'
import { EVENT_KINDS, planetaryEventsState } from '../planetaryevents/planetaryevents'
import type { BodyNames } from '../spicekernels/format'

// Planet Observing Planner of the tab: the planet chosen (Mercury, Venus, Mars, Uranus, Neptune or Pluto), the
// tool-local clock and period, the view, the apparition span, and the answers of the server (the disk, the information
// and the moons at the clock's instant, the moon tracks and greatest elongations of the period, the apparition curves,
// the site's windows of the period, the kernel readiness, and the planet's events of Planetary Events for the
// apparition chart). Every position, phase, window, and event comes from the server; the tab only interpolates the
// sampled tracks for display while the clock moves. The Sun-separation limit of the daylight windows of Mercury and
// Venus is this browser's (planetPlannerViewEntry). Only Show in Sky changes the Sky clock, to the tool's instant;
// nothing here changes a site, the profile, or a device. Times are Unix milliseconds (UTC); angles radians.

// The planets of the planner, in order from the Sun.
export const PLANNER_PLANETS: readonly PlannerPlanet[] = ['mercury', 'venus', 'mars', 'uranus', 'neptune', 'pluto']

// Name of each planet.
export const PLANET_LABELS: Readonly<Record<PlannerPlanet, string>> = { mercury: 'Mercury', venus: 'Venus', mars: 'Mars', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto' }

// NAIF code of each planet, as the Sky and Planetary Events name it.
export const PLANET_CODES: Readonly<Record<PlannerPlanet, PlanetaryEventBody>> = { mercury: '199', venus: '299', mars: '499', uranus: '799', neptune: '899', pluto: '999' }

// Planet of each NAIF code the Sky selects, for the handoff of the Object Inspector.
export const PLANNER_PLANET_OF_CODE: Readonly<Record<string, PlannerPlanet>> = { '199': 'mercury', '299': 'venus', '499': 'mars', '799': 'uranus', '899': 'neptune', '999': 'pluto' }

// Name of each moon.
export const MOON_LABELS: Readonly<Record<PlannerMoon, string>> = { phobos: 'Phobos', deimos: 'Deimos', miranda: 'Miranda', ariel: 'Ariel', umbriel: 'Umbriel', titania: 'Titania', oberon: 'Oberon', triton: 'Triton', charon: 'Charon' }

// NAIF code of each moon.
export const MOON_CODES: Readonly<Record<PlannerMoon, number>> = { phobos: 401, deimos: 402, miranda: 705, ariel: 701, umbriel: 702, titania: 703, oberon: 704, triton: 801, charon: 901 }

// Equatorial radius of each planet, kilometres (IAU), which expresses the moons' distances in planet radii.
export const PLANET_RADIUS_KM: Readonly<Record<PlannerPlanet, number>> = { mercury: MERCURY_EQUATORIAL_RADIUS_KM, venus: VENUS_RADIUS_KM, mars: MARS_EQUATORIAL_RADIUS_KM, uranus: URANUS_EQUATORIAL_RADIUS_KM, neptune: NEPTUNE_EQUATORIAL_RADIUS_KM, pluto: PLUTO_RADIUS_KM }

// Short label of each moon, drawn beside it.
export const MOON_INITIALS: Readonly<Record<PlannerMoon, string>> = { phobos: 'Ph', deimos: 'De', miranda: 'Mi', ariel: 'Ar', umbriel: 'Um', titania: 'Ti', oberon: 'Ob', triton: 'Tr', charon: 'Ch' }

// Colour of each moon's marker, orbit, and curve: the moon tokens of web/src/index.css.
export const MOON_COLORS: Readonly<Record<PlannerMoon, string>> = {
	phobos: 'var(--color-moon-phobos)',
	deimos: 'var(--color-moon-deimos)',
	miranda: 'var(--color-moon-miranda)',
	ariel: 'var(--color-moon-ariel)',
	umbriel: 'var(--color-moon-umbriel)',
	titania: 'var(--color-moon-titania)',
	oberon: 'var(--color-moon-oberon)',
	triton: 'var(--color-moon-triton)',
	charon: 'var(--color-moon-charon)',
}

// Colour of each planet's disk: the planet tokens of web/src/index.css.
export const PLANET_COLORS: Readonly<Record<PlannerPlanet, string>> = {
	mercury: 'var(--color-planet-mercury)',
	venus: 'var(--color-planet-venus)',
	mars: 'var(--color-planet-mars)',
	uranus: 'var(--color-planet-uranus)',
	neptune: 'var(--color-planet-neptune)',
	pluto: 'var(--color-planet-pluto)',
}

// Whether each planet has major moons, known before the server answers.
export const PLANET_HAS_MOONS: Readonly<Record<PlannerPlanet, boolean>> = { mercury: false, venus: false, mars: true, uranus: true, neptune: true, pluto: true }

// Half-width of the close-up of each planet in the viewer, in planet radii.
export const PLANET_HALF_WIDTH = 1.9

// Widest half-width of the viewer, in planet radii: the outermost major moon with a margin (Deimos at 6.9 Mars radii,
// Oberon at 22.8 Uranus radii, Triton at 14.3 Neptune radii, Charon at 16.5 Pluto radii); the close-up for Mercury and
// Venus.
export const SYSTEM_HALF_WIDTH: Readonly<Record<PlannerPlanet, number>> = { mercury: 2, venus: 2, mars: 17, uranus: 52, neptune: 34, pluto: 38 }

// Half-width the viewer opens each planet with, in planet radii: the close-up where the disk is the subject (Mercury,
// Venus, and Mars, whose two moons are faint and close beside its glare), the whole system where the moons are.
export const OPENING_HALF_WIDTH: Readonly<Record<PlannerPlanet, number>> = { mercury: SYSTEM_HALF_WIDTH.mercury, venus: SYSTEM_HALF_WIDTH.venus, mars: PLANET_HALF_WIDTH, uranus: SYSTEM_HALF_WIDTH.uranus, neptune: SYSTEM_HALF_WIDTH.neptune, pluto: SYSTEM_HALF_WIDTH.pluto }

// Above this ratio of the minor to the major axis of the apparent orbits, the moons' orbits are seen nearly face-on and
// a time-down chart of one axis would mislead, so it is not drawn.
export const FACE_ON_RATIO = 0.6

// Planets whose time-down moon chart may be drawn (Mars and Neptune), while their orbits are not seen face-on.
export const MOON_CHART_PLANETS: ReadonlySet<PlannerPlanet> = new Set(['mars', 'neptune'])

// Sentence of each reason the kernels were not used.
export const FALLBACK_LABELS: Readonly<Record<PlanetaryFallbackReason, string>> = {
	noKernel: 'no SPICE kernel is enabled',
	loading: 'the kernels are still being opened',
	targetMissing: 'no enabled kernel has every body needed',
	missingCenter: 'a body is relative to a center no kernel has',
	outOfCoverage: 'the kernels do not cover the whole range',
	unsupportedFrame: 'a selected segment uses an unsupported frame',
	unsupportedType: 'a selected segment uses an unsupported data type',
	cycle: 'a kernel chain never reaches the barycenter',
	kernelReadFailed: 'a kernel could not be read',
}

// Name of each analytical theory, as the badges give it.
const THEORY_LABELS: Readonly<Record<string, string>> = { VSOP87E: 'VSOP87E', 'VSOP87E+Meeus': 'Meeus Pluto', MARSSAT: 'MARSSAT', GUST86: 'GUST86', synchronous: 'synchronous model' }

// Smallest, default, and largest Sun separation of the daylight windows a browser may keep, degrees.
export const SUN_LIMIT_DEGREES = { min: 10, default: 15, max: 45 } as const

// Steps of the Mars central meridian table, minutes.
export const MERIDIAN_STEPS = [15, 30, 60] as const

// A step of the Mars central meridian table, minutes.
export type MeridianStep = (typeof MERIDIAN_STEPS)[number]

// The panel below the viewer: the apparition curves, or the greatest elongations of the moons.
export type PlanetTab = 'apparition' | 'elongations'

// Milliseconds per day.
const DAY_MS = 86_400_000

// Half-span of the apparition chart, days: six months, or half of Mercury's 116-day synodic period.
const APPARITION_HALF_DAYS: Readonly<Record<PlannerPlanet, number>> = { mercury: 58, venus: 183, mars: 183, uranus: 183, neptune: 183, pluto: 183 }

// Planetary Events kinds of each planet drawn on its apparition chart.
const MARKER_KINDS = EVENT_KINDS.filter((kind) => kind !== 'planetaryConjunction' && kind !== 'planetaryAppulse')

// How this browser plans the inner planets in daylight, kept across its restarts (planetPlannerViewEntry).
export interface PlanetPlannerView {
	// Smallest Sun separation of the daylight windows of Mercury and Venus, degrees, in [10, 45].
	sunLimitDegrees: number
}

// How this browser plans the inner planets in daylight.
export const planetPlannerView = proxy<PlanetPlannerView>({ sunLimitDegrees: SUN_LIMIT_DEGREES.default })

// The Sun limit a stored value restores, or undefined: a number inside [10, 45]; anything else, out of range included,
// is rejected rather than clamped, so a stored value can never lower the safety bound.
export function restoredSunLimit(value: unknown) {
	return typeof value === 'number' && value >= SUN_LIMIT_DEGREES.min && value <= SUN_LIMIT_DEGREES.max ? value : undefined
}

// Keeps how this browser plans the inner planets in daylight: the Sun limit, when it is not the default.
export function planetPlannerViewEntry(view: PlanetPlannerView): ViewEntry {
	return {
		name: 'planetPlannerView',
		store: view,
		restore: (value) => {
			const limit = restoredSunLimit((value as { readonly sunLimitDegrees?: unknown } | undefined)?.sunLimitDegrees)
			view.sunLimitDegrees = limit ?? SUN_LIMIT_DEGREES.default
		},
		value: () => (view.sunLimitDegrees === SUN_LIMIT_DEGREES.default ? undefined : { sunLimitDegrees: view.sunLimitDegrees }),
	}
}

// Tab-lived state of the tool.
export interface PlanetPlannerState {
	// Planet shown.
	planet: PlannerPlanet
	// Civil date of the first evening of the period, in the zone that names the dates; absent until the tool opens.
	eveningDate?: string
	// Days of the period.
	period: PlanetPeriod
	// Instant of the tool's clock; absent until the tool opens, then real now.
	time?: number
	playing: boolean
	following: boolean
	// Whether the tool still waits for the first windows of the site to open on tonight's best altitude (openingTime);
	// cleared by that answer, and never set again in the tab.
	opening: boolean
	rate: PlanetRate
	// Orientation of the viewer.
	orientation: PlanetOrientation
	// Whether apparent orbits are drawn at all; while off, no orbit is drawn, not even the selected moon's.
	showOrbits: boolean
	// Whether the apparent orbit of every drawn moon is drawn, not only the selected moon's.
	showAllOrbits: boolean
	// Whether the Mars albedo map is drawn on the disk.
	showMap: boolean
	// Whether the Mars albedo features are named on the disk.
	showFeatures: boolean
	// Panel below the viewer.
	tab: PlanetTab
	// Step of the Mars central meridian table, minutes.
	meridianStep: MeridianStep
	// Moon of the elongation chosen last, which the viewer rings.
	highlight?: PlannerMoon
	// Moon selected in the View for the inspector: a major moon or the NAIF code of a moon the kernels place.
	selectedMoon?: MoonSelection
	// Whether the other moons the kernels place are drawn.
	showKernelMoons: boolean
	// Id of the elongation selected.
	selected?: string
	// Answers at the clock's instant, the latest answered.
	state?: PlanetState
	stateError?: string
	track?: PlanetTrack
	trackLoading: boolean
	trackError?: string
	elongations?: PlanetElongations
	elongationsError?: string
	apparition?: PlanetApparition
	apparitionLoading: boolean
	apparitionError?: string
	windows?: PlanetWindows
	windowsLoading: boolean
	windowsError?: string
	// The planet's events of Planetary Events over the apparition span.
	events?: PlanetaryEventsSearch
	source?: PlanetSourceReport
}

// Creates the tab state of the tool.
export function createPlanetPlannerState(): PlanetPlannerState {
	return {
		planet: 'mars',
		period: 3,
		playing: false,
		following: false,
		opening: false,
		rate: 600,
		orientation: 'north',
		showOrbits: true,
		showAllOrbits: false,
		showKernelMoons: true,
		showMap: true,
		showFeatures: true,
		tab: 'apparition',
		meridianStep: 30,
		trackLoading: false,
		apparitionLoading: false,
		windowsLoading: false,
	}
}

// Tab state of the tool.
export const planetPlannerState = proxy<PlanetPlannerState>(createPlanetPlannerState())

// Guards of the requests of the tool, each superseding its previous one.
const stateGuard = createRequestGuard()
const trackGuard = createRequestGuard()
const elongationsGuard = createRequestGuard()
const apparitionGuard = createRequestGuard()
const windowsGuard = createRequestGuard()
const sourceGuard = createRequestGuard()
const eventsGuard = createRequestGuard()

// A range of instants, Unix milliseconds.
export interface Range {
	readonly start: number
	readonly end: number
}

// Whether a route segment names a planet of the planner.
export function isPlannerPlanet(value: string | undefined): value is PlannerPlanet {
	return value !== undefined && (PLANNER_PLANETS as readonly string[]).includes(value)
}

// Chooses the planet shown: the answers of the previous one are dropped, the moon highlight and the selected elongation
// cleared; the clock and the period are kept.
export function choosePlanet(state: PlanetPlannerState, planet: PlannerPlanet) {
	if (state.planet === planet) return
	state.planet = planet
	state.state = undefined
	state.track = undefined
	state.trackError = undefined
	state.trackLoading = false
	state.elongations = undefined
	state.elongationsError = undefined
	state.apparition = undefined
	state.windows = undefined
	state.events = undefined
	state.source = undefined
	state.highlight = undefined
	state.selected = undefined
	state.selectedMoon = undefined
	if (planet === 'mercury' || planet === 'venus') state.tab = 'apparition'
}

// The span of the apparition chart around an instant: whole days from the local noon of an evening, ±6 months or one
// synodic period of Mercury, so the server's cache is reused while the clock moves within a day.
export function apparitionRange(planet: PlannerPlanet, time: number, timeZone: string): Range {
	const half = APPARITION_HALF_DAYS[planet]
	const { start } = periodRange(eveningOf(time - half * DAY_MS, timeZone), 1, timeZone)
	return { start, end: start + 2 * half * DAY_MS }
}

// Posts a request and keeps its answer in the state when it is still the latest, or its failure; returns the answer.
async function load<T>(guard: ReturnType<typeof createRequestGuard>, path: string, body: unknown, io: PlannerIo, done: (answer: T | undefined, error?: string) => void): Promise<T | undefined> {
	const request = guard.begin()

	try {
		const answer = await fetchJson<T>(io, path, jsonInit('POST', body, request.signal))
		if (request.current()) done(answer)
		return answer
	} catch (error) {
		if (aborted(error) || !request.current()) return
		done(undefined, errorMessage(error))
	}

	return undefined
}

// Reads the disk, the information and the moons at the clock's instant.
export async function loadState(state: PlanetPlannerState, io: PlannerIo = browserPlannerIo) {
	if (state.time === undefined) return
	const planet = state.planet
	await load<PlanetState>(stateGuard, '/api/planets/state', { planet, time: state.time, kernelOrbits: kernelOrbitRequest(state.selectedMoon, orbitDisplay(state.showOrbits, state.showAllOrbits), state.showKernelMoons) }, io, (answer, error) => {
		if (state.planet !== planet) return
		if (answer) state.state = answer
		state.stateError = error
	})
}

// Reads the moon tracks of a period; an answer for a planet no longer chosen is dropped.
export async function loadTrack(state: PlanetPlannerState, range: Range, io: PlannerIo = browserPlannerIo) {
	const planet = state.planet
	state.trackLoading = true
	await load<PlanetTrack>(trackGuard, '/api/planets/track', { planet, ...range }, io, (answer, error) => {
		if (state.planet !== planet) return
		state.track = answer
		state.trackError = error
		state.trackLoading = false
	})
}

// Reads the greatest elongations of a period; an answer for a planet no longer chosen is dropped.
export async function loadElongations(state: PlanetPlannerState, range: Range, io: PlannerIo = browserPlannerIo) {
	const planet = state.planet
	await load<PlanetElongations>(elongationsGuard, '/api/planets/elongations', { planet, ...range }, io, (answer, error) => {
		if (state.planet !== planet) return
		state.elongations = answer
		state.elongationsError = error
	})
}

// Reads the apparition curves of a span, with the site's best altitude when there is a site.
export async function loadApparition(state: PlanetPlannerState, range: Range, site: SiteLocation | undefined, io: PlannerIo = browserPlannerIo) {
	state.apparitionLoading = true
	await load<PlanetApparition>(apparitionGuard, '/api/planets/apparition', { planet: state.planet, ...range, ...(site && { site: planningSite(site) }) }, io, (answer, error) => {
		state.apparition = answer
		state.apparitionError = error
		state.apparitionLoading = false
	})
}

// Reads the site's windows of a period, with this browser's Sun limit for the daylight windows (radians) and the step
// of the Mars central meridian table.
export async function loadWindows(state: PlanetPlannerState, range: Range, site: SiteLocation, sunLimitDegrees: number, io: PlannerIo = browserPlannerIo) {
	state.windowsLoading = true
	const body = { planet: state.planet, ...range, site: planningSite(site), sunLimit: (sunLimitDegrees * Math.PI) / 180, meridianStep: state.meridianStep }
	await load<PlanetWindows>(windowsGuard, '/api/planets/windows', body, io, (answer, error) => {
		state.windows = answer
		state.windowsError = error
		state.windowsLoading = false
	})
}

// Forgets the windows of a site that is gone.
export function clearWindows(state: PlanetPlannerState) {
	windowsGuard.begin()
	state.windows = undefined
	state.windowsError = undefined
	state.windowsLoading = false
}

// Reads the readiness of the kernels over a period.
export async function loadSource(state: PlanetPlannerState, range: Range, io: PlannerIo = browserPlannerIo) {
	await load<PlanetSourceReport>(sourceGuard, '/api/planets/source', { planet: state.planet, ...range }, io, (answer) => {
		if (answer) state.source = answer
	})
}

// Reads the planet's events of Planetary Events over a span, for the markers of the apparition chart; the planner never
// computes them itself.
export async function loadPlanetEvents(state: PlanetPlannerState, range: Range, io: PlannerIo = browserPlannerIo) {
	const code = PLANET_CODES[state.planet]
	await load<PlanetaryEventsSearch>(eventsGuard, '/api/planetary-events/search', { ...range, bodies: [code], kinds: MARKER_KINDS, appulseThreshold: (5 * Math.PI) / 180 }, io, (answer) => {
		state.events = answer
	})
}

// The planet's events drawn on the apparition chart: its own single-planet events inside the span.
export function apparitionMarkers(events: PlanetaryEventsSearch | undefined, range: Range | undefined): PlanetaryEvent[] {
	if (!events || !range) return []
	return events.events.filter((e) => e.bodies.length === 1 && e.time >= range.start && e.time < range.end)
}

// Id of an elongation.
export function elongationId(event: Pick<PlanetElongation, 'moon' | 'time'>) {
	return `${event.moon}|${event.time}`
}

// The next greatest elongation of a moon after an instant, from the period's listing.
export function nextElongation(elongations: PlanetElongations | undefined, moon: PlannerMoon, time: number) {
	return elongations?.elongations.find((e) => e.moon === moon && e.time > time)
}

// Selects an elongation, moves the tool's clock to it, and rings its moon in the viewer.
export function selectElongation(state: PlanetPlannerState, event: PlanetElongation) {
	state.selected = elongationId(event)
	state.highlight = event.moon
	state.time = event.time
	state.playing = false
	state.following = false
}

// Moves the tool's clock to an instant chosen on the page (a chart, a table, the night summary), stopping play and the
// following of real now, and moves the period to that instant's evening when the instant lies outside it, so the
// windows, the moon tracks and the elongations always describe the instant shown. `timeZone` names the evenings.
export function moveClock(state: PlanetPlannerState, time: number, timeZone: string) {
	setTime(state, time)
	if (!state.eveningDate) return
	const range = periodRange(state.eveningDate, state.period, timeZone)
	if (time < range.start || time >= range.end) state.eveningDate = eveningOf(time, timeZone)
}

// Shortest twilight or daylight window the planner lists, milliseconds (10 min): a shorter one, such as the minutes
// Venus may clear 25° just before sunrise, leaves no time to observe.
export const MIN_WINDOW_MS = 600_000

// Gap under which two daylight windows are one, milliseconds (1 min): the server splits a window at the Sun's upper
// transit, where one night ends and the next begins.
const JOIN_MS = 60_000

// The windows of a list long enough to observe in (MIN_WINDOW_MS at least), in order.
export function usableWindows(spans: readonly PlanetSpan[] | undefined): PlanetSpan[] {
	return (spans ?? []).filter((span) => span.end - span.start >= MIN_WINDOW_MS)
}

// The night of the windows holding an instant (Unix milliseconds), else the first one after it; undefined when the
// instant is past the period.
export function nightOf(windows: PlanetWindows, time: number): PlanetSiteNight | undefined {
	return windows.nights.find((night) => time >= night.start && time < night.end) ?? windows.nights.find((night) => night.start > time)
}

// The instant of a night's highest altitude inside its usable twilight windows (Unix milliseconds): the transit when a
// window holds it, else the end of a window nearest to it, since the altitude only falls away from the transit; the
// start of the first window when the night has no transit; undefined without a usable window.
export function bestAltitudeTime(night: PlanetSiteNight): number | undefined {
	const spans = usableWindows(night.twilight)
	if (spans.length === 0) return undefined
	const transit = night.transit?.time
	if (transit === undefined) return spans[0].start
	let best = spans[0].start
	let distance = Number.POSITIVE_INFINITY

	for (const span of spans) {
		const nearest = Math.max(span.start, Math.min(span.end, transit))
		if (Math.abs(nearest - transit) < distance) {
			best = nearest
			distance = Math.abs(nearest - transit)
		}
	}

	return best
}

// The instant the tool opens on instead of real now (Unix milliseconds): the best altitude of the first usable twilight
// window still to come in the period, so the viewer shows what the site will see tonight. Undefined while real now is
// already inside a usable window, or when no window is left, and the clock keeps following real now.
export function openingTime(windows: PlanetWindows, now: number): number | undefined {
	for (const night of windows.nights) {
		if (night.end <= now) continue
		const spans = usableWindows(night.twilight).filter((span) => span.end > now)
		if (spans.some((span) => now >= span.start)) return undefined
		const best = bestAltitudeTime({ ...night, twilight: spans })
		if (best !== undefined) return Math.max(now, best)
	}

	return undefined
}

// Opens the tool on tonight's best altitude once the first windows of the site arrive: while the clock still follows
// real now, it moves to openingTime, and stays on real now when the site is already inside a window or has none left.
// The opening happens once; a clock set by hand before the answer is left alone.
export function applyOpening(state: PlanetPlannerState, windows: PlanetWindows, now: number) {
	if (!state.opening) return
	state.opening = false
	if (!state.following) return
	const time = openingTime(windows, now)
	if (time !== undefined) setTime(state, time)
}

// The central meridians of Mars (west longitudes, radians) at the start and the end of a window, from the night's table;
// undefined when the table has no entry inside the window.
export function meridianSpan(night: PlanetSiteNight, span: PlanetSpan): readonly [number, number] | undefined {
	const inside = (night.centralMeridians ?? []).filter((entry) => entry.time >= span.start && entry.time <= span.end)
	return inside.length > 0 ? [inside[0].value, inside.at(-1)!.value] : undefined
}

// Daylight windows of one civil day of the display zone.
export interface DaylightDay {
	// Civil date, YYYY-MM-DD.
	readonly date: string
	readonly spans: readonly PlanetSpan[]
}

// The daylight windows of a period by civil day of a zone: the windows the server splits at the Sun's upper transit
// joined again, then those shorter than MIN_WINDOW_MS left out, so a day reads as its mornings and afternoons in order.
export function daylightDays(windows: PlanetWindows, timeZone: string): DaylightDay[] {
	const joined: PlanetSpan[] = []

	for (const span of windows.nights.flatMap((night) => night.daylight ?? []).toSorted((a, b) => a.start - b.start)) {
		const last = joined.at(-1)
		if (last && span.start - last.end <= JOIN_MS) joined[joined.length - 1] = { start: last.start, end: Math.max(last.end, span.end) }
		else joined.push(span)
	}

	const days: { date: string; spans: PlanetSpan[] }[] = []

	for (const span of usableWindows(joined)) {
		const date = formatDate(span.start, timeZone)
		const day = days.at(-1)
		if (day?.date === date) day.spans.push(span)
		else days.push({ date, spans: [span] })
	}

	return days
}

// Name of the night that begins on the evening of a civil date (YYYY-MM-DD): the evening's month and day, then the
// morning's day, with its month when the month changes: "Nov 28→29", "Nov 30→Dec 1".
export function nightLabel(eveningDate: string) {
	const evening = civilDateTime(eveningDate)
	const morning = evening + DAY_MS
	const short = dateTimeFormat({ timeZone: 'UTC', month: 'short', day: 'numeric' })
	const sameMonth = new Date(morning).getUTCMonth() === new Date(evening).getUTCMonth()
	return `${short.format(evening)}→${sameMonth ? new Date(morning).getUTCDate() : short.format(morning)}`
}

// Positions of the moons at an instant by linear interpolation between the samples of the tracks, for display only;
// undefined outside the tracks.
export function interpolateTrack(track: PlanetTrack | undefined, time: number): Partial<Record<PlannerMoon, MoonPosition>> | undefined {
	if (!track) return undefined
	const moons = Object.keys(track.moons) as PlannerMoon[]
	return interpolateMoons({ times: track.times, moons: track.moons as Record<PlannerMoon, NonNullable<PlanetTrack['moons'][PlannerMoon]>> }, time, moons)
}

// Short name of the source of an answer, as the badges give it.
export function sourceName(signature: PlanetSignature | undefined) {
	if (!signature) return undefined
	const { source } = signature
	if (source.kind === 'spk') return 'SPICE kernels'
	return source.satellites ? `${THEORY_LABELS[source.planetary]} + ${THEORY_LABELS[source.satellites]}` : THEORY_LABELS[source.planetary]
}

// The other moons the kernels place in the view, when they are shown; empty otherwise.
export function shownKernelMoons(state: Readonly<Pick<PlanetPlannerState, 'state' | 'showKernelMoons' | 'planet'>>) {
	const answer = state.state?.planet === state.planet ? state.state : undefined
	return state.showKernelMoons ? (answer?.kernelMoons?.moons ?? []) : []
}

// The inspector's details of the moon selected in the View: a major moon or a shown kernel moon, named by `names` when
// a kernel names it; undefined without a selection or when the view does not draw it.
// Its kernels are named by `files`.
export function inspectedMoon(state: Readonly<Pick<PlanetPlannerState, 'state' | 'selectedMoon' | 'showKernelMoons' | 'planet'>>, names?: BodyNames, files?: KernelFileNames): MoonDetail | undefined {
	const answer = state.state?.planet === state.planet ? state.state : undefined
	if (!answer) return undefined
	const moon = selectedMoon(state.selectedMoon, answer.moons?.moons, shownKernelMoons(state))
	if (!moon) return undefined
	if ('code' in moon) return kernelMoonDetail(moon, names, files)
	const planet = PLANET_LABELS[answer.planet]
	return majorMoonDetail(moon.moon, MOON_LABELS[moon.moon], MOON_CODES[moon.moon], moon, planet, answer.moons!.signature.source, sourceName(answer.moons!.signature) ?? 'Analytical theories', files)
}

// Selects a moon of the View for the inspector, or clears the selection when the moon is selected already.
export function selectMoon(state: PlanetPlannerState, moon: MoonSelection) {
	state.selectedMoon = state.selectedMoon === moon ? undefined : moon
}

// One-line description of the source of an answer.
export function describeSource(signature: PlanetSignature | undefined) {
	if (!signature) return undefined
	const { source } = signature
	if (source.kind === 'spk') {
		const files = new Set(Object.values(source.kernels).flat())
		return `SPICE kernels (${files.size} file${files.size === 1 ? '' : 's'}, generation ${signature.generation})`
	}
	return `${sourceName(signature)}, because ${FALLBACK_LABELS[source.fallbackReason]}`
}

// Name of the hemisphere season of Mars at an areocentric solar longitude (radians).
export function marsSeason(solarLongitude: number) {
	const degrees = ((((solarLongitude * 180) / Math.PI) % 360) + 360) % 360
	if (degrees < 90) return 'northern spring, southern autumn'
	if (degrees < 180) return 'northern summer, southern winter'
	if (degrees < 270) return 'northern autumn, southern spring'
	return 'northern winter, southern summer'
}

// Whether an areocentric solar longitude (radians) lies in the dust-storm season, Ls 180° to 360°: the perihelic
// southern spring and summer, when global dust events cluster. Climatology, not a forecast.
export function dustSeason(solarLongitude: number) {
	return Math.sin(solarLongitude) < 0
}

// Which polar cap is in its spring retreat at an areocentric solar longitude (radians): the north cap in northern
// spring (Ls 0° to 90°), the south cap in southern spring (Ls 180° to 270°), none otherwise.
export function retreatingCap(solarLongitude: number): 'north' | 'south' | undefined {
	const degrees = ((((solarLongitude * 180) / Math.PI) % 360) + 360) % 360
	return degrees < 90 ? 'north' : degrees >= 180 && degrees < 270 ? 'south' : undefined
}

// Minutes the same central meridian of Mars faces the Earth later each day, from the daily drift (radians, negative)
// and the rate (radians per day) of the central meridian.
export function meridianDelayMinutes(drift: number, rate: number) {
	return (-drift / rate) * 1440
}

// Schedules the request of the exact view after the clock settles, returning its cancellation.
export function scheduleState(state: PlanetPlannerState, io: PlannerIo = browserPlannerIo, delay?: number) {
	return scheduleLoad(() => loadState(state, io), delay)
}

// Advances a playing clock at its rate, asking for the exact view at intervals (see playClock). Returns the stop of the loop.
export function play(state: PlanetPlannerState, reducedMotion: boolean, io: PlannerIo = browserPlannerIo) {
	return playClock(state, reducedMotion, () => loadState(state, io))
}

// Shows the planet in the Sky at the tool's instant, through the Observing Planner's handoff.
export function showPlanetInSky(state: Readonly<Pick<PlanetPlannerState, 'time' | 'following' | 'planet'>>, site: SiteLocation | undefined, sky: SkyClock = skyClock, show: typeof showTargetInSky = showTargetInSky, io: Pick<PlannerIo, 'time'> = browserPlannerIo) {
	syncSkyClock(state, sky, io.time())
	show({ target: { kind: 'body', code: PLANET_CODES[state.planet] }, name: PLANET_LABELS[state.planet] }, site)
}

// Opens Planetary Events on the planet's almanac from the tool's instant, for twelve months.
export function openPlanetaryEvents(state: Readonly<Pick<PlanetPlannerState, 'time' | 'planet'>>, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history, io: Pick<PlannerIo, 'time'> = browserPlannerIo) {
	planetaryEventsState.bodies = [PLANET_CODES[state.planet]]
	planetaryEventsState.start = state.time ?? io.time()
	planetaryEventsState.months = 12
	planetaryEventsState.selected = undefined
	navigate(route, { workspace: 'tools', tool: 'planetary-events' }, history)
}

// Opens the planner on a planet, from another tool or the Sky.
export function openPlanetPlanner(planet: PlannerPlanet, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	choosePlanet(planetPlannerState, planet)
	navigate(route, { workspace: 'tools', tool: 'planet-observing-planner', planet }, history)
}

// Aperture in centimetres whose visual limiting magnitude under a dark sky reaches a magnitude, by the common rule of
// thumb m = 2.7 + 5 log10(D in mm); a moon beside a bright planet needs more, and a camera reaches fainter.
export function visualAperture(magnitude: number) {
	return 10 ** ((magnitude - 2.7) / 5) / 10
}
