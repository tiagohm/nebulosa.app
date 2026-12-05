import type {
	MinorBodyCatalogFilters,
	MinorBodyCatalogPage,
	MinorBodyCatalogRequest,
	MinorBodyCatalogRow,
	MinorBodyDetailsResponse,
	MinorBodyFinderEnrichment,
	MinorBodyFinderErrorCode,
	MinorBodyFinderFilters,
	MinorBodyFinderNight,
	MinorBodyFinderPage,
	MinorBodyFinderRequest,
	MinorBodyFinderRow,
	MinorBodyFinderSort,
	MinorBodyFinderUncertainty,
	MinorBodyFinderUncertaintyRequest,
	MinorBodyObservabilityRequest,
	MinorBodyObservabilityResponse,
	ObservabilityMagnitudeKind,
	ProvisionalDesignationPeriod,
	SkyPosition,
	SkyPositionResponse,
	SmallBodyOrbitClass,
	SpiceKernelCoverage,
	SpiceKernelSummary,
} from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, fetchJson, jsonInit } from '../../http'
import { type GeographicLocation, type SiteLocation, siteObserver } from '../../location/site'
import { DEFAULT_MINOR_BODY_FINDER_PREFERENCES, MINOR_BODY_FINDER_ELEVATION_RANGE, MINOR_BODY_FINDER_VMAG_RANGE, type MinorBodyFinderPreferences } from '../../profile/schema'
import { navigate, type RouteState, routeState } from '../../shell/route'
import { setSkyTime, type SkyClock, skyClock, skyTime } from '../../sky/clock'
import { createRequestGuard } from '../../sky/selection'
import { browserSkyIo, fetchSkyPosition, type SkyIo, type SkyState, selectSkyObject, skyState } from '../../sky/sky'
import { type CloseApproachFailureNotice, closeApproachFailure, closeApproachFailureNotice } from '../closeapproaches/closeapproaches'
import { addToObservingPlanner, tonight } from '../observingplanner/observingplanner'
import { exploreMinorBody } from '../orbitalmechanics/orbitalmechanics.sources'
import { kernelWindow, MAX_WINDOW_MONTHS } from '../spicekernels/elements'
import { epochOf } from '../spicekernels/format'
import { generateKernelFor, generateSpiceKernelBatch, MAX_BATCH_OBJECTS, spiceKernelsState } from '../spicekernels/spicekernels'

// State of the Minor Bodies tool, tab-lived and never sent anywhere: the filters being edited, those of the list shown,
// the row selected, and what is known of its object. JPL selects and orders the bodies observable during the night, and
// the server keeps the list and pages it, so nothing here sorts or filters rows; a new order or filter asks for page 1
// again. What SBDB says of the rows of a page arrives after the page. Every request is behind a guard of its own, so an
// old answer never replaces a newer one. The list values are JPL's predictions, for the site it was computed for; the
// position of the object selected is computed by the Sky's ephemeris, and every handoff passes its SPK-ID, never a place.
// Times are Unix milliseconds (UTC) until they are formatted in the display zone, angles radians, distances AU. The
// Recent Discoveries mode lists, without a night, the bodies SBDB first observed within a span of days, paged by SBDB
// newest first, and asks JPL on demand whether one of them is observable tonight.

// Rows of a page.
export const MINOR_BODY_FINDER_PAGE_SIZE = 50

// Interval between the two positions of the rate of motion, in milliseconds: the step of the Horizons tables of the Sky,
// so both come from one table.
const MOTION_STEP_MS = 600_000

// Milliseconds per minute.
const MINUTE_MS = 60_000

// Arcseconds per radian.
const ARCSEC_PER_RADIAN = 206_264.80624709636

// Topocentric distance under which the list place of a body is meaningless, AU: its parallax and motion are large.
export const VERY_CLOSE_AU = 0.01

// Orders of a list offered by the filters, in the order offered; the order by first observation is offered only with the
// recent discoveries.
export const MINOR_BODY_FINDER_SORTS: readonly MinorBodyFinderSort[] = ['vmag', 'transit', 'maxObservable', 'topocentric', 'elongation']

// Name of each order.
export const SORT_LABELS: Readonly<Record<MinorBodyFinderSort, string>> = { vmag: 'Brightest first', transit: 'Transit', maxObservable: 'Longest observable', topocentric: 'Nearest first', elongation: 'Farthest from the Sun', firstObserved: 'First observed, newest first' }

// Objects a search takes.
export const KIND_OPTIONS = ['all', 'a', 'c'] as const

// Name of each option of the objects a search takes.
export const KIND_LABELS: Readonly<Record<MinorBodyFinderPreferences['kind'], string>> = { all: 'All', a: 'Asteroids', c: 'Comets' }

// Groups a search takes.
export const GROUP_OPTIONS = ['all', 'neo', 'pha'] as const

// Name of each group.
export const GROUP_LABELS: Readonly<Record<MinorBodyFinderPreferences['group'], string>> = { all: 'All', neo: 'NEOs', pha: 'PHAs' }

// Numbered or unnumbered bodies a search takes.
export const NUMBERED_OPTIONS = ['all', 'n', 'u'] as const

// Name of each option of the numbered bodies.
export const NUMBERED_LABELS: Readonly<Record<MinorBodyFinderPreferences['numbered'], string>> = { all: 'All', n: 'Numbered', u: 'Unnumbered' }

// Name of each SBDB orbit class.
export const ORBIT_CLASS_LABELS: Readonly<Record<SmallBodyOrbitClass, string>> = {
	IEO: 'Atira',
	ATE: 'Aten',
	APO: 'Apollo',
	AMO: 'Amor',
	MCA: 'Mars-crosser',
	IMB: 'Inner main belt',
	MBA: 'Main belt',
	OMB: 'Outer main belt',
	TJN: 'Jupiter Trojan',
	AST: 'Other asteroid',
	CEN: 'Centaur',
	TNO: 'Trans-Neptunian',
	PAA: 'Parabolic "asteroid"',
	HYA: 'Hyperbolic "asteroid"',
	ETc: 'Encke-type comet',
	JFc: 'Jupiter-family comet',
	JFC: 'Jupiter-family comet (classical)',
	CTc: 'Chiron-type comet',
	HTC: 'Halley-type comet',
	PAR: 'Parabolic comet',
	HYP: 'Hyperbolic comet',
	COM: 'Other comet',
}

// Every orbit class, in the order of the SBDB filter.
export const ORBIT_CLASSES = Object.keys(ORBIT_CLASS_LABELS) as SmallBodyOrbitClass[]

// Failure of a read through the server: its message, the code the server answered it with, and how long JPL asked to wait.
export interface MinorBodyFinderFailure {
	// Message of the server, or of the request that could not reach it.
	readonly message: string
	// Code of the server; absent when the server named none, such as when it could not be reached.
	readonly code?: MinorBodyFinderErrorCode
	// Rest of the pause JPL asked for, milliseconds; only with `rateLimited`.
	readonly retryAfter?: number
}

// Returns the failure of a read from what it threw: the code and pause the server answered, read as Close Approaches reads
// them, whose codes the tool shares, or only the message of a request that never reached it.
function finderFailure(error: unknown): MinorBodyFinderFailure {
	return closeApproachFailure(error)
}

// Mode of the tool: the bodies observable on a night, or the recent discoveries without a night.
export type MinorBodyFinderMode = 'tonight' | 'recent'

// Name of each mode.
export const MODE_LABELS: Readonly<Record<MinorBodyFinderMode, string>> = { tonight: 'Observable', recent: 'Recent Discoveries' }

// Rows of a page of the recent discoveries.
export const MINOR_BODY_CATALOG_PAGE_SIZE = 50

// Filters of the recent discoveries being edited.
export interface MinorBodyCatalogDraft {
	// Days before today of the first observation used in the orbit.
	firstObservedWithinDays: number
	kind: MinorBodyFinderPreferences['kind']
	group: MinorBodyFinderPreferences['group']
	numbered: MinorBodyFinderPreferences['numbered']
}

// Instant the Position section evaluates: the transit of the night, or the real current time.
export type PositionInstant = 'transit' | 'now'

// Filters being edited, which only reach the server through an explicit search.
export interface MinorBodyFinderDraft {
	// Civil date of the evening in the zone of the site, YYYY-MM-DD.
	eveningDate: string
	// Faintest predicted V magnitude.
	vmagMax: number
	// Lowest elevation, degrees.
	elevationMin: number
	// Shortest time above the elevation while dark, minutes.
	minutesMin: number
	kind: MinorBodyFinderPreferences['kind']
	group: MinorBodyFinderPreferences['group']
	numbered: MinorBodyFinderPreferences['numbered']
	classes: SmallBodyOrbitClass[]
	// Days of "first observed in the last N days"; absent when off.
	firstObservedWithinDays?: number
	sort: MinorBodyFinderSort
}

// A draft as a snapshot of the state reads it.
export type MinorBodyFinderDraftView = Readonly<Omit<MinorBodyFinderDraft, 'classes'>> & { readonly classes: readonly SmallBodyOrbitClass[] }

// Search of the list shown: the site it was computed for and its filters.
export interface MinorBodyFinderSearch {
	readonly site: SiteLocation
	readonly filters: MinorBodyFinderFilters
}

// Rate of motion of a body on the sky, from two of its positions.
export interface MinorBodyMotion {
	// Instant of the first position, Unix milliseconds.
	readonly time: number
	// Rate on the sky, radians per minute.
	readonly rate: number
	// Direction of the motion from north through east, radians, [0, 2π).
	readonly positionAngle: number
}

// Minor Bodies state of the tab.
export interface MinorBodyFinderState {
	// Filters being edited.
	draft: MinorBodyFinderDraft
	// Why the filters being edited cannot be searched.
	inputError?: string
	// Search of the list shown; absent before the first one.
	search?: MinorBodyFinderSearch
	// 1-based page.
	page: number
	// Latest page received; a failure keeps it.
	result?: MinorBodyFinderPage
	// Whether a page is being read.
	loading: boolean
	// Why the latest page could not be read.
	error?: MinorBodyFinderFailure
	// What SBDB says of the rows read so far, by designation.
	enrichments: Record<string, MinorBodyFinderEnrichment>
	// Whether what SBDB says of a page is being read.
	enriching: boolean
	// Why what SBDB says of a page could not be read.
	enrichmentError?: string
	// Row selected; it stays selected on the other pages of the same search.
	selected?: MinorBodyFinderRow
	// Designation of the object loaded or being loaded.
	designation?: string
	// Outcome of the lookup of the object.
	object?: MinorBodyDetailsResponse
	objectLoading: boolean
	objectError?: MinorBodyFinderFailure
	// Instant the Position section evaluates.
	positionInstant: PositionInstant
	// Latest position of the object received.
	position?: SkyPositionResponse
	positionLoading: boolean
	positionError?: string
	// Rate of motion of the object at the middle of the night.
	motion?: MinorBodyMotion
	motionLoading: boolean
	motionError?: string
	// 3σ sky-plane uncertainty of the object at the middle of the night.
	uncertainty?: MinorBodyFinderUncertainty
	uncertaintyLoading: boolean
	uncertaintyError?: string
	// Whether the kernels of the library resolve the object at the middle of the night.
	coverage?: SpiceKernelCoverage
	// Designations of the rows checked for Prepare Kernels, in the order checked.
	checked: string[]
	// Mode shown.
	mode: MinorBodyFinderMode
	// Filters of the recent discoveries being edited, those of the page shown, and the page.
	catalogDraft: MinorBodyCatalogDraft
	catalogSearch?: MinorBodyCatalogFilters
	catalogPage: number
	catalogResult?: MinorBodyCatalogPage
	catalogLoading: boolean
	catalogError?: MinorBodyFinderFailure
	// Recent discovery selected.
	catalogSelected?: MinorBodyCatalogRow
	// Whether the recent discovery selected is observable tonight, once asked.
	catalogTonight?: MinorBodyObservabilityResponse
	catalogTonightLoading: boolean
	catalogTonightError?: MinorBodyFinderFailure
}

// Side effects of the tool, replaced in tests.
export interface MinorBodyFinderIo {
	// Fetch of the API.
	readonly fetch: ApiFetch
	// Real current time, Unix milliseconds.
	readonly now: () => number
}

// Browser implementation of the side effects.
const browserIo: MinorBodyFinderIo = { fetch: browserFetch, now: () => Date.now() }

// Requests of the page of the recent discoveries shown, and of whether one is observable tonight.
const catalogGuard = createRequestGuard()
const catalogTonightGuard = createRequestGuard()

// Requests of the page shown, and of what SBDB says of it.
const listGuard = createRequestGuard()
const enrichmentGuard = createRequestGuard()

// Requests of the object selected and of its place.
const objectGuard = createRequestGuard()
const positionGuard = createRequestGuard()
const motionGuard = createRequestGuard()
const uncertaintyGuard = createRequestGuard()
const coverageGuard = createRequestGuard()

// Filters a new tab starts with: tonight in the zone of the site, and the filters of the profile.
export function initialDraft(now: number, timeZone: string, preferences: MinorBodyFinderPreferences = DEFAULT_MINOR_BODY_FINDER_PREFERENCES): MinorBodyFinderDraft {
	const { vmagMax, elevationMin, minutesMin, kind, group, numbered, classes, firstObservedWithinDays, sort } = preferences
	return { eveningDate: tonight(now, timeZone), vmagMax, elevationMin, minutesMin, kind, group, numbered, classes: [...classes], firstObservedWithinDays, sort: sort === 'firstObserved' && firstObservedWithinDays === undefined ? 'vmag' : sort }
}

// Initial state of the tool.
export function initialMinorBodyFinderState(): MinorBodyFinderState {
	return {
		draft: initialDraft(Date.now(), 'UTC'),
		page: 1,
		loading: false,
		enrichments: {},
		enriching: false,
		objectLoading: false,
		positionInstant: 'transit',
		positionLoading: false,
		motionLoading: false,
		uncertaintyLoading: false,
		checked: [],
		mode: 'tonight',
		catalogDraft: { firstObservedWithinDays: 30, kind: 'all', group: 'all', numbered: 'all' },
		catalogPage: 1,
		catalogLoading: false,
		catalogTonightLoading: false,
	}
}

// Minor Bodies state of the tab.
export const minorBodyFinderState = proxy<MinorBodyFinderState>(initialMinorBodyFinderState())

// Returns the filters of a draft, or why they cannot be searched. The server takes the filters as valid, so this is where
// the budget of a search is held.
export function draftFilters(draft: MinorBodyFinderDraftView): MinorBodyFinderFilters | string {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.eveningDate)) return 'Enter the evening of the night.'
	const [vmagLow, vmagHigh] = MINOR_BODY_FINDER_VMAG_RANGE
	if (!(draft.vmagMax >= vmagLow && draft.vmagMax <= vmagHigh)) return `The faintest magnitude must be from ${vmagLow} to ${vmagHigh}.`
	const [elevationLow, elevationHigh] = MINOR_BODY_FINDER_ELEVATION_RANGE
	if (!(draft.elevationMin >= elevationLow && draft.elevationMin <= elevationHigh)) return `The lowest elevation must be from ${elevationLow}° to ${elevationHigh}°.`
	if (!(draft.minutesMin >= 0)) return 'The shortest observable time cannot be negative.'
	if (draft.sort === 'firstObserved' && draft.firstObservedWithinDays === undefined) return 'Order by first observation needs "First observed in the last".'

	return {
		eveningDate: draft.eveningDate,
		vmagMax: draft.vmagMax,
		elevationMin: draft.elevationMin,
		minutesMin: Math.round(draft.minutesMin),
		kind: draft.kind === 'all' ? undefined : draft.kind,
		group: draft.group === 'all' ? undefined : draft.group,
		numbered: draft.numbered === 'all' ? undefined : draft.numbered,
		classes: draft.classes.length > 0 ? [...draft.classes] : undefined,
		firstObservedWithinDays: draft.firstObservedWithinDays,
		sort: draft.sort,
	}
}

// Preferences a search remembers: its filters, never its evening.
export function draftPreferences(draft: MinorBodyFinderDraftView): MinorBodyFinderPreferences {
	const { vmagMax, elevationMin, minutesMin, kind, group, numbered, classes, firstObservedWithinDays, sort } = draft
	return { vmagMax, elevationMin, minutesMin, kind, group, numbered, classes: [...classes], firstObservedWithinDays, sort }
}

// Whether the filters being edited differ from those of the list shown, or cannot be searched.
export function minorBodyDraftPending(state: { readonly draft: MinorBodyFinderDraftView; readonly search?: Pick<MinorBodyFinderSearch, 'filters'> }) {
	const shown = state.search?.filters
	if (!shown) return false
	const draft = draftFilters(state.draft)
	return typeof draft === 'string' || JSON.stringify(draft) !== JSON.stringify(shown)
}

// Returns the filters of a search in one line, such as "2026-12-05 · V ≤ 14 · ≥ 30° for 30 min · Comets · NEOs".
export function describeMinorBodyFilters(filters: MinorBodyFinderFilters) {
	const classes = filters.classes?.length ? filters.classes.join(', ') : undefined
	const recent = filters.firstObservedWithinDays === undefined ? undefined : `first observed in ${filters.firstObservedWithinDays} days`
	return [filters.eveningDate, `V ≤ ${filters.vmagMax}`, `≥ ${filters.elevationMin}° for ${filters.minutesMin} min`, filters.kind && KIND_LABELS[filters.kind], filters.group && GROUP_LABELS[filters.group], filters.numbered && NUMBERED_LABELS[filters.numbered], classes, recent].filter(Boolean).join(' · ')
}

// How a failure of the tool is shown: the night without darkness and the order it refused have their own words, and every
// failure of JPL is worded as in Close Approaches.
export function minorBodyFailureNotice(failure: MinorBodyFinderFailure): CloseApproachFailureNotice {
	const { code } = failure
	const said = /[.!?]$/.test(failure.message) ? failure.message : `${failure.message}.`
	if (code === 'noNight') return { title: 'No night to search', description: `${said} Choose another evening.`, retry: false, offline: false }
	if (code === 'tooManyRecent') return { title: 'Too many recent discoveries to order', description: `${said} Shorten "First observed in the last", or order another way.`, retry: false, offline: false }
	return closeApproachFailureNotice({ ...failure, code })
}

// What SBDB says of a row: with the row, or read for its page.
export function rowEnrichment(state: Pick<MinorBodyFinderState, 'enrichments'>, row: MinorBodyFinderRow) {
	return row.enrichment ?? state.enrichments[row.designation]
}

// Forgets the row selected and what is known of its object, abandoning their requests.
export function clearMinorBodySelection(state: MinorBodyFinderState) {
	for (const guard of [objectGuard, positionGuard, motionGuard, uncertaintyGuard, coverageGuard]) guard.cancel()
	state.selected = undefined
	state.designation = undefined
	state.object = undefined
	state.objectLoading = false
	state.objectError = undefined
	clearObjectPlace(state)
}

// Forgets the place, motion, uncertainty, and kernel coverage of the object.
function clearObjectPlace(state: MinorBodyFinderState) {
	state.position = undefined
	state.positionLoading = false
	state.positionError = undefined
	state.motion = undefined
	state.motionLoading = false
	state.motionError = undefined
	state.uncertainty = undefined
	state.uncertaintyLoading = false
	state.uncertaintyError = undefined
	state.coverage = undefined
}

// Searches the filters being edited for a site, from page 1; a search forgets the selection and the rows checked, and
// filters it cannot read change nothing but the reason shown. Returns whether it ran.
export async function searchMinorBodyFinder(state: MinorBodyFinderState, site: SiteLocation, io: MinorBodyFinderIo = browserIo) {
	const filters = draftFilters(state.draft)

	if (typeof filters === 'string') {
		state.inputError = filters
		return false
	}

	state.inputError = undefined
	state.search = { site: { latitude: site.latitude, longitude: site.longitude, elevation: site.elevation, timeZone: site.timeZone, name: site.name }, filters }
	state.page = 1
	state.result = undefined
	state.checked = []
	clearMinorBodySelection(state)
	await loadMinorBodyFinder(state, false, io)
	return true
}

// Reads the page of the search shown, then what SBDB says of its rows; `refresh` asks JPL again. A failure keeps the rows
// shown.
export async function loadMinorBodyFinder(state: MinorBodyFinderState, refresh = false, io: MinorBodyFinderIo = browserIo) {
	const { search } = state
	if (!search) return

	const request = listGuard.begin()
	enrichmentGuard.cancel()
	state.loading = true
	state.error = undefined
	const { latitude, longitude, elevation, timeZone } = search.site
	const body: MinorBodyFinderRequest = { site: { latitude, longitude, elevation, timeZone }, filters: search.filters, page: state.page, pageSize: MINOR_BODY_FINDER_PAGE_SIZE, refresh }

	try {
		const result = await fetchJson<MinorBodyFinderPage>(io, '/api/minor-body-finder/search', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.result = result
		state.loading = false
		await enrichMinorBodyPage(state, io)
	} catch (error) {
		if (!request.current()) return
		state.error = finderFailure(error)
		state.loading = false
	}
}

// Reads what SBDB says of the rows of the page shown that do not carry it yet.
export async function enrichMinorBodyPage(state: MinorBodyFinderState, io: MinorBodyFinderIo = browserIo) {
	const designations = (state.result?.rows ?? []).filter((row) => !rowEnrichment(state, row)).map((row) => row.designation)
	if (designations.length === 0) return

	const request = enrichmentGuard.begin()
	state.enriching = true
	state.enrichmentError = undefined

	try {
		const answer = await fetchJson<Record<string, MinorBodyFinderEnrichment>>(io, '/api/minor-body-finder/enrich', jsonInit('POST', { designations }, request.signal))
		if (!request.current()) return
		Object.assign(state.enrichments, answer)
	} catch (error) {
		if (!request.current()) return
		state.enrichmentError = error instanceof Error ? error.message : String(error)
	}

	state.enriching = false
}

// Moves to a page of the same search.
export async function pageMinorBodyFinder(state: MinorBodyFinderState, page: number, io: MinorBodyFinderIo = browserIo) {
	state.page = page
	await loadMinorBodyFinder(state, false, io)
}

// Reads an object by its exact designation.
export async function loadMinorBodyObject(state: MinorBodyFinderState, designation: string, io: MinorBodyFinderIo = browserIo) {
	const request = objectGuard.begin()
	state.designation = designation
	state.object = undefined
	state.objectLoading = true
	state.objectError = undefined

	try {
		const object = await fetchJson<MinorBodyDetailsResponse>(io, `/api/minor-body-finder/objects?designation=${encodeURIComponent(designation)}`, { signal: request.signal })
		if (!request.current()) return
		state.object = object
	} catch (error) {
		if (!request.current()) return
		state.objectError = finderFailure(error)
	}

	state.objectLoading = false
}

// Selects a row and reads its object; the same object selected again keeps what is known of it.
export async function selectMinorBodyRow(state: MinorBodyFinderState, row: MinorBodyFinderRow, io: MinorBodyFinderIo = browserIo) {
	const same = state.designation === row.designation && !state.objectError
	state.selected = row
	if (same) return
	for (const guard of [positionGuard, motionGuard, uncertaintyGuard, coverageGuard]) guard.cancel()
	clearObjectPlace(state)
	await loadMinorBodyObject(state, row.designation, io)
}

// Identity of the object selected for the handoffs: from its details once read, else from SBDB's word on its row;
// undefined while its SPK-ID is unknown.
export function selectedIdentity(state: Pick<MinorBodyFinderState, 'selected' | 'object' | 'enrichments'>): { readonly spkId: string; readonly designation: string; readonly name: string } | undefined {
	const { selected, object } = state
	if (!selected) return undefined
	if (object?.kind === 'found') return { spkId: object.body.spkId, designation: object.body.designation, name: object.body.name }
	const enrichment = rowEnrichment(state, selected)
	return enrichment && { spkId: enrichment.spkId, designation: selected.designation, name: selected.fullName }
}

// Middle of the night of a list, the instant JPL was asked about.
export function nightMiddle(night: MinorBodyFinderNight) {
	return night.time
}

// Instant the Position section evaluates: the transit of the row, or the real current time; the middle of the night
// when the row has no transit.
export function positionTime(row: Pick<MinorBodyFinderRow, 'transit'>, night: MinorBodyFinderNight, instant: PositionInstant, now: number) {
	return instant === 'now' ? now : (row.transit?.time ?? night.time)
}

// Reads the accurate position of the object at the instant chosen, from the site of the search, through the route of the
// Sky; only the place of the site is sent.
export async function loadMinorBodyPosition(state: MinorBodyFinderState, body: { readonly spkId: string; readonly designation: string }, time: number, site: GeographicLocation, io: MinorBodyFinderIo & { readonly skyTime?: () => number } = browserIo) {
	const request = positionGuard.begin()
	state.positionLoading = true
	state.positionError = undefined

	try {
		const position = await fetchSkyPosition({ kind: 'minorBody', spkId: body.spkId, designation: body.designation }, time, siteObserver(site), 'accurate', request.signal, { fetch: io.fetch, time: io.skyTime ?? (() => skyTime(skyClock, Date.now())) })
		if (!request.current()) return
		state.position = position
	} catch (error) {
		if (!request.current()) return
		state.position = undefined
		state.positionError = error instanceof Error ? error.message : String(error)
	}

	state.positionLoading = false
}

// Rate and direction of the motion of a body on the sky between two apparent positions of date, radians per minute and
// radians from north through east in [0, 2π); undefined when they are at the same instant.
export function motionBetween(a: Pick<SkyPosition, 'time' | 'rightAscension' | 'declination'>, b: Pick<SkyPosition, 'time' | 'rightAscension' | 'declination'>): MinorBodyMotion | undefined {
	const minutes = (b.time - a.time) / MINUTE_MS
	if (minutes === 0) return undefined
	const dra = b.rightAscension - a.rightAscension
	const sinDec1 = Math.sin(a.declination)
	const cosDec1 = Math.cos(a.declination)
	const sinDec2 = Math.sin(b.declination)
	const cosDec2 = Math.cos(b.declination)
	const y = Math.sin(dra) * cosDec2
	const x = cosDec1 * sinDec2 - sinDec1 * cosDec2 * Math.cos(dra)
	const separation = Math.atan2(Math.hypot(y, x), sinDec1 * sinDec2 + cosDec1 * cosDec2 * Math.cos(dra))
	const positionAngle = Math.atan2(y, x)
	return { time: a.time, rate: separation / Math.abs(minutes), positionAngle: positionAngle < 0 ? positionAngle + 2 * Math.PI : positionAngle }
}

// Longest exposure in seconds that keeps the trail of a body under one pixel, for its rate (radians per minute) and an
// image scale (arcseconds per pixel); undefined without a rate or a scale.
export function untrailedExposure(rate: number, scale: number | undefined) {
	if (!(rate > 0) || !(scale !== undefined && scale > 0)) return undefined
	return scale / ((rate * ARCSEC_PER_RADIAN) / 60)
}

// Writes an angle in radians in arcseconds.
export function arcseconds(angle: number) {
	return angle * ARCSEC_PER_RADIAN
}

// Formats an angle in radians as arcseconds with the digits its size means: "0.04″", "1.6″", "312″".
export function formatArcseconds(angle: number) {
	const value = arcseconds(angle)
	return `${value.toFixed(value < 1 ? 2 : value < 100 ? 1 : 0)}″`
}

// Reads the rate of motion of the object at the middle of the night from two accurate positions of the Sky's chain,
// MOTION_STEP_MS apart, from the site of the search.
export async function loadMinorBodyMotion(state: MinorBodyFinderState, body: { readonly spkId: string; readonly designation: string }, time: number, site: GeographicLocation, io: MinorBodyFinderIo = browserIo) {
	const request = motionGuard.begin()
	const ref = { kind: 'minorBody', spkId: body.spkId, designation: body.designation } as const
	const skyIo = { fetch: io.fetch, time: () => skyTime(skyClock, Date.now()) }
	state.motionLoading = true
	state.motionError = undefined

	try {
		const first = await fetchSkyPosition(ref, time, siteObserver(site), 'accurate', request.signal, skyIo)
		const second = await fetchSkyPosition(ref, time + MOTION_STEP_MS, siteObserver(site), 'accurate', request.signal, skyIo)
		if (!request.current()) return
		state.motion = motionBetween(first.position, second.position)
	} catch (error) {
		if (!request.current()) return
		state.motion = undefined
		state.motionError = error instanceof Error ? error.message : String(error)
	}

	state.motionLoading = false
}

// Reads the 3σ sky-plane uncertainty of the object at an instant from the site of the search.
export async function loadMinorBodyUncertainty(state: MinorBodyFinderState, spkId: string, time: number, site: GeographicLocation, io: MinorBodyFinderIo = browserIo) {
	const request = uncertaintyGuard.begin()
	state.uncertaintyLoading = true
	state.uncertaintyError = undefined

	try {
		const body: MinorBodyFinderUncertaintyRequest = { spkId, time, observer: siteObserver(site) }
		const uncertainty = await fetchJson<MinorBodyFinderUncertainty>(io, '/api/minor-body-finder/uncertainty', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.uncertainty = uncertainty
	} catch (error) {
		if (!request.current()) return
		state.uncertainty = undefined
		state.uncertaintyError = finderFailure(error).message
	}

	state.uncertaintyLoading = false
}

// Reads whether the kernels of the library resolve the object at an instant; nothing is asked of JPL.
export async function loadMinorBodyCoverage(state: MinorBodyFinderState, spkId: string, time: number, io: MinorBodyFinderIo = browserIo) {
	const request = coverageGuard.begin()

	try {
		const coverage = await fetchJson<SpiceKernelCoverage>(io, `/api/spice-kernels/coverage?target=${encodeURIComponent(spkId)}&time=${Math.round(time)}`, { signal: request.signal })
		if (request.current()) state.coverage = coverage
	} catch {
		if (request.current()) state.coverage = undefined
	}
}

// Span of a night a kernel must cover for the night to be observed from it, Unix milliseconds: the longest darkness, else
// from sunset to sunrise, else the whole night.
export function observingSpan(night: MinorBodyFinderNight) {
	return { start: night.darkStart ?? night.sunset ?? night.start, end: night.darkEnd ?? night.sunrise ?? night.end }
}

// The kernels of the library that name a body by its SPK-ID, newest first.
export function bodyKernels(kernels: readonly SpiceKernelSummary[] | undefined, spkId: string | undefined) {
	if (!kernels || spkId === undefined) return []
	const code = Number(spkId)
	return kernels.filter((e) => e.targets.includes(code)).toSorted((a, b) => b.createdAt - a.createdAt)
}

// What the kernels of a body say about a night: one enabled kernel covers it, kernels are installed that do not, or none.
export type KernelNightStatus = 'covers' | 'outside' | 'none'

// Whether an enabled kernel of the body covers the whole observing span of the night (TDB seconds of its segments, under
// the approximation of the library's epochs).
export function kernelNightStatus(kernels: readonly SpiceKernelSummary[], span: { readonly start: number; readonly end: number }): KernelNightStatus {
	if (kernels.length === 0) return 'none'
	const start = epochOf(span.start)
	const end = epochOf(span.end)
	return kernels.some((e) => e.enabled && e.readiness !== 'invalid' && e.readiness !== 'missing' && e.start !== undefined && e.end !== undefined && e.start <= start && e.end >= end) ? 'covers' : 'outside'
}

// Whether a kernel was made before the current JPL orbit of its body was solved, so it freezes an older orbit; false when
// SBDB gives no solution date, as for an orbit from the MPC.
export function kernelOutdated(kernel: Pick<SpiceKernelSummary, 'createdAt'>, enrichment: Pick<MinorBodyFinderEnrichment, 'solutionDate'> | undefined) {
	return enrichment?.solutionDate !== undefined && kernel.createdAt < enrichment.solutionDate
}

// Why an older kernel of a body answers the night instead of its newest one: the newest is disabled, does not cover the
// instant, or the body prefers another kernel.
export type OlderKernelReason = 'disabled' | 'coverage' | 'preference'

// Whether the kernel the library selects at an instant (coverage) is not the newest of the body, and why; undefined when
// the newest is used or no kernel of the body answers.
export function olderKernelUsed(coverage: SpiceKernelCoverage | undefined, kernels: readonly SpiceKernelSummary[]): OlderKernelReason | undefined {
	const newest = kernels[0]
	if (!coverage?.available || !newest || coverage.kernels?.includes(newest.id)) return undefined
	if (!kernels.some((e) => coverage.kernels?.includes(e.id))) return undefined
	if (!newest.enabled) return 'disabled'
	const time = epochOf(coverage.time)
	if (newest.start === undefined || newest.end === undefined || time < newest.start || time > newest.end) return 'coverage'
	return 'preference'
}

// The window of a kernel suggested for a night at `now` (Unix milliseconds): the fewest whole months after today, and before
// it when the night is past, that contain the night's observing span, within MAX_WINDOW_MONTHS.
export function suggestedKernelWindow(now: number, span: { readonly start: number; readonly end: number }) {
	let months = 1
	while (months < MAX_WINDOW_MONTHS && kernelWindow(now, months, 0).end < span.end) months++
	let monthsBefore = 0
	while (monthsBefore < MAX_WINDOW_MONTHS && kernelWindow(now, months, monthsBefore).start > span.start) monthsBefore++
	return { months, monthsBefore }
}

// What a kernel generated today freezes of a poorly determined orbit, for the generation form.
export const POORLY_DETERMINED_KERNEL_NOTE = 'The orbit of this object is poorly determined. A kernel freezes the orbit of today: generate it again just before the session.'

// Opens the SPICE Kernel Library on its generation form with the body, Horizons, and the shortest window holding the night.
export function generateMinorBodyKernel(body: { readonly spkId: string; readonly designation: string; readonly name: string }, night: MinorBodyFinderNight, poorlyDetermined: boolean, now: number = Date.now()) {
	const { months, monthsBefore } = suggestedKernelWindow(now, observingSpan(night))
	generateKernelFor({ body, months, monthsBefore, source: 'horizons', note: poorlyDetermined ? POORLY_DETERMINED_KERNEL_NOTE : undefined })
}

// Checks or unchecks a row for Prepare Kernels; at most MAX_BATCH_OBJECTS stay checked.
export function toggleMinorBodyChecked(state: MinorBodyFinderState, designation: string) {
	const index = state.checked.indexOf(designation)
	if (index >= 0) state.checked.splice(index, 1)
	else if (state.checked.length < MAX_BATCH_OBJECTS) state.checked.push(designation)
}

// Submits one library job generating the kernels of bodies by Horizons over the window holding the night. Returns its job,
// or undefined when it could not be started (the reason is in the errors of the library's mirror).
export async function prepareMinorBodyKernels(bodies: readonly { readonly spkId: string; readonly designation: string; readonly name: string }[], night: MinorBodyFinderNight, eveningDate: string, now: number = Date.now(), request: ApiFetch = browserFetch) {
	const { months, monthsBefore } = suggestedKernelWindow(now, observingSpan(night))
	return await generateSpiceKernelBatch(spiceKernelsState, { label: `Minor Bodies ${eveningDate}`, bodies, months, monthsBefore, source: 'horizons' }, request)
}

// Places the Sky changes when a body is shown, replaced in tests.
export interface MinorBodySkyHandoff {
	readonly sky: SkyState
	readonly clock: SkyClock
	readonly route: RouteState
	readonly io: SkyIo
	readonly history: Pick<History, 'pushState'>
}

// Returns the Sky of the tab.
function browserSkyHandoff(): MinorBodySkyHandoff {
	return { sky: skyState, clock: skyClock, route: routeState, io: browserSkyIo, history: window.history }
}

// Shows a body in the Sky, selected through the Sky's own path from `site` by its SPK-ID, located by the Sky's own
// ephemeris. With `time` (Unix milliseconds) the clock of the Sky moves there first; without it the clock is left alone.
export function showMinorBodyInSky(body: { readonly spkId: string; readonly designation: string; readonly name: string }, site: GeographicLocation | undefined, time?: number, handoff: MinorBodySkyHandoff = browserSkyHandoff()) {
	if (time !== undefined) setSkyTime(handoff.clock, time)
	selectSkyObject(handoff.sky, { ref: { kind: 'minorBody', spkId: body.spkId, designation: body.designation }, source: 'search', name: body.name, category: 'minorBody' }, site, handoff.io)
	navigate(handoff.route, { workspace: 'sky' }, handoff.history)
}

// Opens the Observing Planner with the body, where the operator chooses the plan.
export function planMinorBody(body: { readonly spkId: string; readonly designation: string; readonly name: string }) {
	addToObservingPlanner({ target: { kind: 'minorBody', spkId: body.spkId, designation: body.designation }, name: body.name })
}

// Opens the Orbital Mechanics Explorer on the body's published orbit.
export function exploreMinorBodyOrbit(body: { readonly spkId: string; readonly name: string }) {
	exploreMinorBody({ spkId: body.spkId, name: body.name })
}

// Formats a predicted magnitude with the kind of a comet's: "13.80 T" total, "14.30 N" nuclear.
export function formatPredictedMagnitude(magnitude: number | undefined, kind: ObservabilityMagnitudeKind) {
	if (magnitude === undefined) return undefined
	const value = magnitude.toFixed(2)
	return kind === 'total' ? `${value} T` : kind === 'nuclear' ? `${value} N` : value
}

// Words of the kind of a predicted magnitude.
export const MAGNITUDE_KIND_NOTES: Readonly<Record<ObservabilityMagnitudeKind, string>> = {
	V: 'Predicted V magnitude, from the H-G law of the asteroid.',
	total: 'Predicted total magnitude of the comet, coma included. Comet forecasts commonly miss by a magnitude or more.',
	nuclear: 'Predicted nuclear magnitude of the comet; the coma may be much brighter. Comet forecasts commonly miss by a magnitude or more.',
}

// Formats a time of the night in minutes as "5 h 09 min".
export function formatMinutes(minutes: number) {
	const hours = Math.floor(minutes / 60)
	const rest = Math.round(minutes - hours * 60)
	return hours > 0 ? `${hours} h ${String(rest).padStart(2, '0')} min` : `${rest} min`
}

// Shows a mode, forgetting the selection of the other, whose object the inspector would otherwise mix up.
export function setMinorBodyFinderMode(state: MinorBodyFinderState, mode: MinorBodyFinderMode) {
	if (state.mode === mode) return
	state.mode = mode
	clearMinorBodySelection(state)
	clearMinorBodyCatalogSelection(state)
}

// Filters of the recent discoveries of a draft.
export function catalogFilters(draft: Readonly<MinorBodyCatalogDraft>, classes: readonly SmallBodyOrbitClass[] = []): MinorBodyCatalogFilters {
	return { firstObservedWithinDays: draft.firstObservedWithinDays, kind: draft.kind === 'all' ? undefined : draft.kind, group: draft.group === 'all' ? undefined : draft.group, numbered: draft.numbered === 'all' ? undefined : draft.numbered, classes: classes.length > 0 ? [...classes] : undefined }
}

// Forgets the recent discovery selected and what is known of it.
export function clearMinorBodyCatalogSelection(state: MinorBodyFinderState) {
	catalogTonightGuard.cancel()
	objectGuard.cancel()
	state.catalogSelected = undefined
	state.catalogTonight = undefined
	state.catalogTonightLoading = false
	state.catalogTonightError = undefined
	state.designation = undefined
	state.object = undefined
	state.objectLoading = false
	state.objectError = undefined
}

// Searches the recent discoveries being edited, from page 1, forgetting the selection.
export async function searchMinorBodyCatalog(state: MinorBodyFinderState, io: MinorBodyFinderIo = browserIo) {
	state.catalogSearch = catalogFilters(state.catalogDraft, state.draft.classes)
	state.catalogPage = 1
	state.catalogResult = undefined
	clearMinorBodyCatalogSelection(state)
	await loadMinorBodyCatalog(state, false, io)
}

// Reads the page of the recent discoveries shown; `refresh` asks SBDB again. A failure keeps the rows shown.
export async function loadMinorBodyCatalog(state: MinorBodyFinderState, refresh = false, io: MinorBodyFinderIo = browserIo) {
	const filters = state.catalogSearch
	if (!filters) return

	const request = catalogGuard.begin()
	state.catalogLoading = true
	state.catalogError = undefined
	const body: MinorBodyCatalogRequest = { filters, page: state.catalogPage, pageSize: MINOR_BODY_CATALOG_PAGE_SIZE, refresh }

	try {
		const result = await fetchJson<MinorBodyCatalogPage>(io, '/api/minor-body-finder/catalog', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.catalogResult = result
	} catch (error) {
		if (!request.current()) return
		state.catalogError = finderFailure(error)
	}

	state.catalogLoading = false
}

// Moves to a page of the same recent discoveries; class counts come with the first page only, so they are kept.
export async function pageMinorBodyCatalog(state: MinorBodyFinderState, page: number, io: MinorBodyFinderIo = browserIo) {
	const counts = state.catalogResult?.classCounts
	state.catalogPage = page
	await loadMinorBodyCatalog(state, false, io)
	if (state.catalogResult && !state.catalogResult.classCounts && counts) state.catalogResult = { ...state.catalogResult, classCounts: counts }
}

// Selects a recent discovery and reads its object.
export async function selectMinorBodyCatalogRow(state: MinorBodyFinderState, row: MinorBodyCatalogRow, io: MinorBodyFinderIo = browserIo) {
	const same = state.catalogSelected?.designation === row.designation && !state.objectError
	state.catalogSelected = row
	if (same) return
	catalogTonightGuard.cancel()
	state.catalogTonight = undefined
	state.catalogTonightLoading = false
	state.catalogTonightError = undefined
	await loadMinorBodyObject(state, row.designation, io)
}

// Asks JPL whether the recent discovery selected is observable from a site on an evening above an elevation (degrees).
export async function checkMinorBodyTonight(state: MinorBodyFinderState, designation: string, site: SiteLocation, eveningDate: string, elevationMin: number, io: MinorBodyFinderIo = browserIo) {
	const request = catalogTonightGuard.begin()
	state.catalogTonightLoading = true
	state.catalogTonightError = undefined
	const body: MinorBodyObservabilityRequest = { site: { latitude: site.latitude, longitude: site.longitude, elevation: site.elevation, timeZone: site.timeZone }, eveningDate, elevationMin, designation }

	try {
		const answer = await fetchJson<MinorBodyObservabilityResponse>(io, '/api/minor-body-finder/observability', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.catalogTonight = answer
	} catch (error) {
		if (!request.current()) return
		state.catalogTonight = undefined
		state.catalogTonightError = finderFailure(error)
	}

	state.catalogTonightLoading = false
}

// Short names of the months.
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

// Formats the half-month of a provisional designation, such as "2026 Dec 1–15".
export function formatDesignated({ year, month, firstDay, lastDay }: ProvisionalDesignationPeriod) {
	return `${year} ${MONTH_NAMES[month - 1]} ${firstDay}–${lastDay}`
}
