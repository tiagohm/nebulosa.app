import type {
	CentralLineSide,
	EclipseDirection,
	LocalCentralPhaseKind,
	LocalEclipseContactKind,
	LocalSolarEclipse,
	LocalSolarEclipseVisibility,
	LocalViewHandedness,
	LocalViewOrientationMode,
	SolarEclipseExtreme,
	SolarEclipseMap,
	SolarEclipseMapPoint,
	SolarEclipsePathKind,
	SolarEclipsePointKind,
	SolarEclipseSummary,
	SolarEclipseType,
} from 'api'
import { proxy } from 'valtio'
import { formatKilometers } from '../../format'
import { aborted, ApiResponseError, fetchJson } from '../../http'
import { ACTIVE_TOOL_LOCATION, type GeographicLocation, type ToolLocation } from '../../location/site'
import { DEFAULT_ZONE_OVERRIDE, type DisplayZoneOverride } from '../../location/zone'
import { createRequestGuard } from '../../sky/selection'
import { type GeoBounds, geoBounds } from '../../ui/worldmap.geometry'
import { browserEclipseIo, type EclipseIo, type EclipsePlace, eclipsePlace, errorMessage, mapLocation, samePlace, utcDateStart } from '../eclipse/eclipse'

// State of the Solar Eclipse Map tool and its requests to /api/eclipses/solar: the eclipse shown and its global
// map, the map layers shown, the location whose local circumstances are shown, the contact drawn in the Local View,
// how it is presented, and the zone of the times. The location follows eclipse.ts: it is the active profile's site
// until another site, coordinates, or a point of the map is chosen, which never changes the profile. The global map
// does not depend on a contact or a place, so neither asks for it again; showing or hiding a layer or choosing a
// zone asks for nothing. The state lives as long as the tab, so leaving and reopening the tool keeps it; nothing is
// stored on the server. Times are Unix milliseconds (UTC), geographic positions degrees, longitude east positive.

// Presentation of the Local View.
export interface SolarEclipseViewSettings {
	// Whether up is the zenith or celestial north.
	orientation: LocalViewOrientationMode
	// Whether east is to the right or to the left.
	handedness: LocalViewHandedness
	// Whether the Moon disks of the other contacts are drawn.
	ghosts: boolean
}

// Layers of the map that can be shown or hidden.
export interface SolarEclipseLayers {
	// Central line, total and annular parts.
	centralLine: boolean
	// Northern and southern limits of the total or annular eclipse.
	umbralLimits: boolean
	// Northern and southern limits of the partial eclipse.
	penumbralLimits: boolean
	// Where the eclipse begins, is greatest, or ends at sunrise or sunset.
	riseSet: boolean
	// Named global points: contacts, ends of the central line and of the partial limits, greatest eclipse and duration.
	points: boolean
	// Names of the global points, beside their markers.
	labels: boolean
}

// State of the tool in the tab.
export interface SolarEclipseState {
	// Eclipse shown.
	eclipse?: SolarEclipseSummary
	// Global map of the eclipse shown, once loaded.
	map?: SolarEclipseMap
	// Whether an eclipse or its map is being loaded.
	loading: boolean
	// Why the eclipse or its map could not be loaded.
	error?: string
	// Whether the error is that the eclipse a link names does not exist, a mistyped or cut link rather than a failure.
	unknownLink: boolean
	// Why a search left the eclipse shown as it was, such as no visible eclipse within the searched range.
	notice?: string
	// Map layers shown.
	layers: SolarEclipseLayers
	// Global point highlighted on the map and detailed in the panel.
	selectedPoint?: GlobalPointKind
	// Contact drawn in the Local View.
	selectedEvent: LocalEclipseContactKind
	// Fraction of the local eclipse drawn in the Local View in place of selectedEvent, 0 being C1 and 1 being C4;
	// absent while a contact is drawn. It is kept for another place or eclipse, so they can be compared at the same
	// stage.
	viewFraction?: number
	// Where the tool observes from; the active profile's site until another is chosen.
	location: ToolLocation
	// Coordinates of the location whose local circumstances are asked for, kept by syncPlace; absent without one.
	place?: EclipsePlace
	// Local circumstances of the eclipse shown from the place, once loaded.
	local?: LocalSolarEclipse
	// Whether the local circumstances are being loaded.
	localLoading: boolean
	// Why the local circumstances could not be loaded.
	localError?: string
	// Presentation of the Local View.
	view: SolarEclipseViewSettings
	// Zone the times are shown in, resolved with the location; it never changes a request.
	zone: DisplayZoneOverride
	// Whether stepping between eclipses skips those whose Sun stays below the place's horizon.
	visibleOnly: boolean
}

// Initial state of the tool: every layer, the sunrise/sunset curves included, is shown.
export function initialSolarEclipseState(): SolarEclipseState {
	return {
		loading: false,
		unknownLink: false,
		layers: { centralLine: true, umbralLimits: true, penumbralLimits: true, riseSet: true, points: true, labels: true },
		selectedEvent: 'MAX',
		location: ACTIVE_TOOL_LOCATION,
		localLoading: false,
		view: { orientation: 'zenith', handedness: 'eastRight', ghosts: true },
		zone: DEFAULT_ZONE_OVERRIDE,
		visibleOnly: false,
	}
}

// Solar Eclipse Map state of the tab.
export const solarEclipseState = proxy<SolarEclipseState>(initialSolarEclipseState())

// Requests of the eclipse shown and of its map; a new search supersedes them.
const eclipseGuard = createRequestGuard()

// Requests of the local circumstances; a new place, contact, presentation, or eclipse supersedes them.
const localGuard = createRequestGuard()

// Names of the eclipse types, for people.
export const ECLIPSE_TYPE_NAMES: Readonly<Record<SolarEclipseType, string>> = { total: 'Total', annular: 'Annular', hybrid: 'Hybrid', partial: 'Partial' }

// A global point: a named point of the map, or GD, the greatest duration of the central phase.
export type GlobalPointKind = SolarEclipsePointKind | 'GD'

// Family of a global point, which sets its marker: a contact of the penumbra or of the umbra with the Earth's
// limb, an end of the central line, an end of a partial limit, or an extreme of the eclipse.
export type GlobalPointFamily = 'penumbralContact' | 'umbralContact' | 'centralLineEnd' | 'limitEnd' | 'extreme'

// Description of a global point, for people.
export interface GlobalPointInfo {
	// Short name.
	readonly name: string
	// What the point is.
	readonly description: string
	// Family.
	readonly family: GlobalPointFamily
}

// Descriptions of the global points. They are global: C1 and C2 here are the ends of the central line on the
// Earth, never the contacts of a place, and the umbra stands for the antumbra of an annular eclipse.
export const GLOBAL_POINTS: Readonly<Record<GlobalPointKind, GlobalPointInfo>> = {
	P1: { name: 'Eclipse begins on Earth', description: 'First external contact of the penumbra with the Earth: the partial eclipse begins, at sunrise.', family: 'penumbralContact' },
	P2: { name: 'Penumbra wholly on Earth', description: 'First internal contact of the penumbra: from now on the whole penumbra lies on the Earth.', family: 'penumbralContact' },
	P3: { name: 'Penumbra starts leaving Earth', description: 'Last internal contact of the penumbra: from now on part of the penumbra misses the Earth.', family: 'penumbralContact' },
	P4: { name: 'Eclipse ends on Earth', description: 'Last external contact of the penumbra with the Earth: the partial eclipse ends, at sunset.', family: 'penumbralContact' },
	U1: { name: 'Central shadow reaches Earth', description: 'First external contact of the umbra (the antumbra of an annular eclipse) with the Earth: the central eclipse begins, at sunrise.', family: 'umbralContact' },
	U2: { name: 'Central shadow wholly on Earth', description: 'First internal contact of the umbra: from now on the whole umbra lies on the Earth.', family: 'umbralContact' },
	U3: { name: 'Central shadow starts leaving Earth', description: 'Last internal contact of the umbra: from now on part of the umbra misses the Earth.', family: 'umbralContact' },
	U4: { name: 'Central shadow leaves Earth', description: 'Last external contact of the umbra with the Earth: the central eclipse ends, at sunset.', family: 'umbralContact' },
	C1: { name: 'Central line begins', description: 'Where the shadow axis first meets the Earth: the central line begins, with the Sun on the horizon at sunrise.', family: 'centralLineEnd' },
	C2: { name: 'Central line ends', description: 'Where the shadow axis leaves the Earth: the central line ends, with the Sun on the horizon at sunset.', family: 'centralLineEnd' },
	N1: { name: 'Northern limit begins', description: 'Earlier end of the northern limit of the partial eclipse, on the sunrise/sunset curve: there the Moon just grazes the Sun on the horizon. With a single limit, N1 and S1 are its two ends, in time order.', family: 'limitEnd' },
	N2: { name: 'Northern limit ends', description: 'Later end of the northern limit of the partial eclipse, on the sunrise/sunset curve: there the Moon just grazes the Sun on the horizon.', family: 'limitEnd' },
	S1: { name: 'Southern limit begins', description: 'Earlier end of the southern limit of the partial eclipse, on the sunrise/sunset curve: there the Moon just grazes the Sun on the horizon. With a single limit, S1 is its later end.', family: 'limitEnd' },
	S2: { name: 'Southern limit ends', description: 'Later end of the southern limit of the partial eclipse, on the sunrise/sunset curve: there the Moon just grazes the Sun on the horizon.', family: 'limitEnd' },
	MAX: { name: 'Greatest eclipse', description: 'Where the shadow axis passes closest to the Earth’s center, at the instant of greatest eclipse; for a partial eclipse, the place on the Earth’s limb nearest the axis.', family: 'extreme' },
	GD: { name: 'Greatest duration', description: 'The point of the central line where the total or annular phase lasts longest, generally not the greatest eclipse.', family: 'extreme' },
}

// A global point of an eclipse, with what is known of it.
export interface GlobalPoint extends SolarEclipseMapPoint {
	// Which point.
	readonly kind: GlobalPointKind
	// Circumstances of the greatest eclipse or duration, for MAX and GD.
	readonly extreme?: SolarEclipseExtreme
}

// Returns the global points of a map in time order, the greatest duration among them; points without a time last.
export function globalPoints(map: SolarEclipseMap): GlobalPoint[] {
	const points: GlobalPoint[] = []

	for (const [kind, point] of Object.entries(map.points) as [SolarEclipsePointKind, SolarEclipseMapPoint | undefined][]) {
		if (point) points.push(kind === 'MAX' && map.greatestEclipse ? { ...point, kind, extreme: map.greatestEclipse } : { ...point, kind })
	}

	const duration = map.greatestDuration
	if (duration) points.push({ kind: 'GD', longitude: duration.longitude, latitude: duration.latitude, time: duration.time, sunAltitude: duration.sunAltitude, extreme: duration })

	return points.sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity))
}

// Vertex of SVG path data drawn on the degree plane (x = longitude + 180° in [0, 360], y = 90° − latitude in [0, 180],
// the plane of DEGREE_PLANE_TRANSFORM), as the API writes it: a moveto or lineto and its two coordinates, in degrees.
const PATH_VERTEX = /[ML](-?[\d.]+) (-?[\d.]+)/g

// Paths and point families of the central path: the central line, its limits, the contacts of the umbra, the ends of
// the central line, and the greatest eclipse and duration.
const CENTRAL_PATHS: ReadonlySet<SolarEclipsePathKind> = new Set(['total', 'annular', 'umbraNorth', 'umbraSouth'])
const CENTRAL_FAMILIES: ReadonlySet<GlobalPointFamily> = new Set(['umbralContact', 'centralLineEnd', 'extreme'])

// Returns the geographic box of what the map frames of an eclipse, the shorter way around in longitude: the central
// path (its paths and points) when it has one, where the eclipse is total or annular, otherwise every path and point,
// where it is partial; undefined for a map with neither.
export function eclipseBounds(map: SolarEclipseMap): GeoBounds | undefined {
	const central = !!(map.paths.total || map.paths.annular)
	const points = globalPoints(map)
		.filter((point) => !central || CENTRAL_FAMILIES.has(GLOBAL_POINTS[point.kind].family))
		.map(({ longitude, latitude }) => ({ longitude, latitude }))

	for (const [kind, path] of Object.entries(map.paths) as [SolarEclipsePathKind, string | undefined][]) {
		if (path && (!central || CENTRAL_PATHS.has(kind))) for (const [, x, y] of path.matchAll(PATH_VERTEX)) points.push({ longitude: +x - 180, latitude: 90 - +y })
	}

	return geoBounds(points)
}

// Distance in degrees, along each axis, below which two global points share a stack of labels, so the labels of
// points that nearly coincide on the whole map, such as C1, U1, and U2, do not overlap.
const LABEL_STACK_DISTANCE = 3

// Returns the row of each point's label in its stack, 0 for the first point of a stack; points are taken in order,
// and a point joins the stack of the first earlier point within LABEL_STACK_DISTANCE of it.
export function labelRows(points: readonly GlobalPoint[]): number[] {
	const rows: number[] = []
	const anchors: { readonly point: GlobalPoint; size: number }[] = []

	for (const point of points) {
		const anchor = anchors.find(({ point: other }) => Math.abs(other.latitude - point.latitude) < LABEL_STACK_DISTANCE && Math.abs(((other.longitude - point.longitude + 540) % 360) - 180) < LABEL_STACK_DISTANCE)

		if (anchor) {
			rows.push(anchor.size++)
		} else {
			anchors.push({ point, size: 1 })
			rows.push(0)
		}
	}

	return rows
}

// Returns the name of a local contact for people; C2 and C3 name the central phase of the place, total or annular.
export function contactName(kind: LocalEclipseContactKind, centralPhaseKind: LocalCentralPhaseKind): string {
	const central = centralPhaseKind === 'annular' ? 'Annular' : 'Total'

	switch (kind) {
		case 'C1':
			return 'Partial eclipse begins'
		case 'C2':
			return `${central} eclipse begins`
		case 'MAX':
			return 'Greatest eclipse'
		case 'C3':
			return `${central} eclipse ends`
		case 'C4':
			return 'Partial eclipse ends'
	}
}

// Returns what a place sees of an eclipse, in one line for people: the toolkit's visibility kind told with the
// central phase of the place, so a place outside the central path never reads as seeing the whole eclipse, and a
// place inside it says whether its total or annular phase is up.
export function visibilityHeadline({ kind, hasCentralPhase, centralPhaseKind }: Pick<LocalSolarEclipseVisibility, 'kind' | 'hasCentralPhase' | 'centralPhaseKind'>): string {
	const phase = centralPhaseKind === 'annular' ? 'Annularity' : 'Totality'

	switch (kind) {
		case 'notVisible':
			return 'The eclipse does not reach this place'
		case 'geometricOnlyBelowHorizon':
			return 'Not visible: the Sun is below the horizon throughout'
		case 'completelyVisible':
			return hasCentralPhase ? `${centralPhaseKind === 'annular' ? 'Annular' : 'Total'} eclipse here, all of it visible` : 'Partial eclipse here, all of it visible'
		case 'centralPhaseVisible':
			return `${phase} visible, but not the whole eclipse`
		case 'partialOnlyVisible':
			return 'Partial eclipse here, part of it visible'
		case 'partiallyVisible':
			return `Only the partial phase is visible: ${phase.toLowerCase()} is below the horizon`
	}
}

// Names of the sides of the central line, for people.
const CENTRAL_LINE_SIDE_NAMES: Readonly<Record<CentralLineSide, string>> = { north: 'north', northeast: 'north-east', east: 'east', southeast: 'south-east', south: 'south', southwest: 'south-west', west: 'west', northwest: 'north-west' }

// Returns where a place lies from the central line, for people: the distance in whole kilometers and the side of the
// line, such as "46 km, north-west side", or "On the line" without a side, within about 1 km of it.
export function centralLineText(distanceKm: number, side: CentralLineSide | undefined): string {
	return side ? `${formatKilometers(distanceKm)}, ${CENTRAL_LINE_SIDE_NAMES[side]} side` : 'On the line'
}

// Returns the name of the limits of the central path of an eclipse type, for people.
export function limitName(type: SolarEclipseType): string {
	return type === 'total' ? 'Limits of totality' : type === 'annular' ? 'Limits of annularity' : 'Limits of the central path'
}

// Searches the eclipse nearest an instant (Unix milliseconds) in a direction and shows it with its map. With a
// place, only eclipses whose Sun is above its horizon during the local eclipse count; when none is found the
// eclipse shown stays and notice says why. A newer search discards this one's late answers.
async function searchEclipse(state: SolarEclipseState, time: number, direction: EclipseDirection, place: EclipsePlace | undefined, io: EclipseIo) {
	const request = eclipseGuard.begin()
	const query = place ? `&longitude=${place.longitude}&latitude=${place.latitude}` : ''

	state.loading = true
	state.error = undefined
	state.unknownLink = false
	state.notice = undefined

	try {
		const eclipse = await fetchJson<SolarEclipseSummary>(io, `/api/eclipses/solar?time=${time}&direction=${direction}${query}`, { signal: request.signal })
		if (!request.current()) return

		state.eclipse = eclipse
		state.map = undefined
		state.selectedPoint = undefined
		state.local = undefined
		void loadLocal(state, io)

		const map = await fetchJson<SolarEclipseMap>(io, `/api/eclipses/solar/${eclipse.id}/map`, { signal: request.signal })
		if (!request.current()) return
		state.map = map
		state.loading = false
	} catch (error) {
		if (!request.current() || aborted(error)) return
		if (place && error instanceof ApiResponseError && error.status === 404) state.notice = error.message
		else state.error = errorMessage(error)
		state.loading = false
	}
}

// Searches the eclipse nearest an instant (Unix milliseconds) in a direction and shows it with its map; with
// visibleOnly, only eclipses whose Sun is above the place's horizon during the local eclipse count.
export function findEclipse(state: SolarEclipseState, time: number, direction: EclipseDirection, io: EclipseIo = browserEclipseIo) {
	return searchEclipse(state, time, direction, state.visibleOnly ? state.place : undefined, io)
}

// Loads again the eclipse shown and its map after a failure, or the next eclipse after now when none is shown.
export function retryEclipse(state: SolarEclipseState, io: EclipseIo = browserEclipseIo) {
	return state.eclipse ? searchEclipse(state, state.eclipse.maximum - 1, 'next', undefined, io) : searchEclipse(state, io.time(), 'next', undefined, io)
}

// Shows the next eclipse after the one shown, or the first one after now when none is shown.
export function nextEclipse(state: SolarEclipseState, io: EclipseIo = browserEclipseIo) {
	return findEclipse(state, state.eclipse?.maximum ?? io.time(), 'next', io)
}

// Shows the eclipse before the one shown, or the last one before now when none is shown.
export function previousEclipse(state: SolarEclipseState, io: EclipseIo = browserEclipseIo) {
	return findEclipse(state, state.eclipse?.maximum ?? io.time(), 'previous', io)
}

// Shows the first eclipse on or after a UTC calendar date (YYYY-MM-DD).
export function findEclipseFrom(state: SolarEclipseState, date: string, io: EclipseIo = browserEclipseIo) {
	return findEclipse(state, utcDateStart(date) - 1, 'next', io)
}

// Shows the eclipse an id names with its map, as a link to it asks; does nothing when it is already shown, unless
// forced, as a new kernel generation does, which may change the contacts, the map, and the local circumstances. The
// eclipse shown before is cleared at once, so an id that names no eclipse shows the error, never another eclipse. A
// newer search or id discards this one's late answers.
export async function showEclipse(state: SolarEclipseState, id: string, io: EclipseIo = browserEclipseIo, force = false) {
	if (!force && state.eclipse?.id === id && state.map && !state.loading) return

	const request = eclipseGuard.begin()

	state.loading = true
	state.error = undefined
	state.unknownLink = false
	state.notice = undefined

	if (state.eclipse?.id !== id) {
		state.eclipse = undefined
		state.map = undefined
		state.selectedPoint = undefined
		state.local = undefined
	}

	try {
		const map = await fetchJson<SolarEclipseMap>(io, `/api/eclipses/solar/${encodeURIComponent(id)}/map`, { signal: request.signal })
		if (!request.current()) return
		state.eclipse = map.eclipse
		state.map = map
		state.loading = false
		void loadLocal(state, io)
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.error = errorMessage(error)
		state.unknownLink = error instanceof ApiResponseError && error.status === 404
		state.loading = false
	}
}

// Opens the tool: takes the place of location, the one state.location gives now, and on the first visit shows the
// next eclipse after now; later visits keep what was shown, and the location chosen is never reset.
export function openSolarEclipseMap(state: SolarEclipseState, location: GeographicLocation | undefined, io: EclipseIo = browserEclipseIo) {
	void syncPlace(state, location, io)
	if (!state.eclipse && !state.loading) void findEclipse(state, io.time(), 'next', io)
}

// Loads the local circumstances of the eclipse shown from the place, with the Local View of the selected contact;
// does nothing without both. A newer request discards this one's late answer. Those of the previous place stay shown
// until the answer arrives (see isStaleLocal), and are cleared if it fails, so they never pass for this place's.
export async function loadLocal(state: SolarEclipseState, io: EclipseIo = browserEclipseIo) {
	const { eclipse, place, view } = state

	if (!eclipse || !place) {
		localGuard.cancel()
		state.localLoading = false
		return
	}

	const request = localGuard.begin()
	state.localLoading = true
	state.localError = undefined

	try {
		const query = `longitude=${place.longitude}&latitude=${place.latitude}&event=${state.viewFraction ?? state.selectedEvent}&orientation=${view.orientation}&handedness=${view.handedness}&ghosts=${view.ghosts}`
		const local = await fetchJson<LocalSolarEclipse>(io, `/api/eclipses/solar/${eclipse.id}/local?${query}`, { signal: request.signal })
		if (!request.current()) return
		state.local = local
		state.localLoading = false
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.localError = errorMessage(error)
		state.localLoading = false
		if (isStaleLocal(state.local, place)) state.local = undefined
	}
}

// Returns whether local circumstances are those of another place than the one asked for, shown only while the new
// ones load; false without either.
export function isStaleLocal(local: { readonly location: EclipsePlace } | undefined, place: EclipsePlace | undefined): boolean {
	return local !== undefined && place !== undefined && !samePlace(local.location, place)
}

// Takes the place of location, the one state.location gives now (undefined when it gives none), and asks for its
// local circumstances; does nothing when its longitude and latitude are those asked for already, so a new elevation,
// name, or zone of the same place asks for nothing.
export function syncPlace(state: SolarEclipseState, location: GeographicLocation | undefined, io: EclipseIo = browserEclipseIo) {
	const place = eclipsePlace(location)
	if (samePlace(state.place, place)) return
	state.place = place
	// The circumstances of the previous place stay until the new ones arrive, so the panel keeps its sections and its
	// scroll; without a place there are none.
	if (!place) state.local = undefined
	state.localError = undefined
	return loadLocal(state, io)
}

// Observes from a point clicked on the map or a global point chosen (degrees, east positive): coordinates typed in,
// in the zone of the coordinates before or UTC (see mapLocation). The profile is never changed.
export function selectMapPlace(state: SolarEclipseState, point: EclipsePlace, io: EclipseIo = browserEclipseIo) {
	const location = mapLocation(state.location, point)
	state.location = location
	return syncPlace(state, location, io)
}

// Draws a contact in the Local View; the global map is not loaded again. A fraction drawn before gives way to the
// contact.
export function selectEvent(state: SolarEclipseState, kind: LocalEclipseContactKind, io: EclipseIo = browserEclipseIo) {
	if (state.selectedEvent === kind && state.viewFraction === undefined) return
	state.selectedEvent = kind
	state.viewFraction = undefined
	return loadLocal(state, io)
}

// Time the instant of the Local View rests before it is asked for, milliseconds: a slider being dragged asks once.
const VIEW_FRACTION_DELAY_MS = 500

// Request of the Local View at the fraction held, waiting for the fraction to rest; undefined when none waits.
let viewFractionTimer: ReturnType<typeof setTimeout> | undefined

// Draws the Local View at a fraction of the local eclipse, 0 being C1 and 1 being C4, between its contacts. The
// fraction is held at once; only the local circumstances are asked for again, once it has rested for delay
// milliseconds (at once for 0), a newer fraction replacing the request still waiting.
export function setViewFraction(state: SolarEclipseState, fraction: number, io: EclipseIo = browserEclipseIo, delay: number = VIEW_FRACTION_DELAY_MS) {
	if (state.viewFraction === fraction) return
	state.viewFraction = fraction
	clearTimeout(viewFractionTimer)
	viewFractionTimer = undefined
	if (delay <= 0) return loadLocal(state, io)
	viewFractionTimer = setTimeout(() => {
		viewFractionTimer = undefined
		void loadLocal(state, io)
	}, delay)
}

// Asks at once for the Local View of a fraction still waiting to rest, as when the panel closes, so no timer outlives
// the panel and the view drawn matches the fraction held; nothing is asked when none waits.
export function settleViewFraction(state: SolarEclipseState, io: EclipseIo = browserEclipseIo) {
	if (viewFractionTimer === undefined) return
	clearTimeout(viewFractionTimer)
	viewFractionTimer = undefined
	return loadLocal(state, io)
}

// Changes the presentation of the Local View.
export function setViewSettings(state: SolarEclipseState, settings: Partial<SolarEclipseViewSettings>, io: EclipseIo = browserEclipseIo) {
	Object.assign(state.view, settings)
	return loadLocal(state, io)
}

// Shows or hides a map layer; nothing is asked of the API.
export function setLayer(state: SolarEclipseState, layer: keyof SolarEclipseLayers, shown: boolean) {
	state.layers[layer] = shown
}

// Highlights a global point on the map and details it in the panel; choosing the highlighted one again clears it.
// Nothing is asked of the API.
export function selectPoint(state: SolarEclipseState, kind: GlobalPointKind | undefined) {
	state.selectedPoint = state.selectedPoint === kind ? undefined : kind
}
