import type {
	AstroWeatherSunNight,
	MinorBody,
	MinorBodySearchResponse,
	ObservingCandidate,
	ObservingConstraints,
	ObservingDiscoveryPage,
	ObservingDiscoveryRequest,
	ObservingMinorBodyRefresh,
	ObservingMode,
	ObservingPlan,
	ObservingPlanDocument,
	ObservingPlanItem,
	ObservingPlannerPresets,
	ObservingPlanPreview,
	ObservingPlansSnapshot,
	ObservingReasonCode,
	ObservingSample,
	ObservingScheduleConflict,
	ObservingScheduleConflictCode,
	ObservingStatus,
	ObservingTargetRef,
	PlanningSite,
	ServerEvent,
	SkyCatalogClass,
	SkyCatalogEntry,
	SkyCatalogPage,
	TargetAnalysis,
	TargetAnalysisRequest,
} from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { aborted, type ApiFetch, ApiResponseError, browserFetch, fetchJson, jsonInit, responseError } from '../../http'
import type { SiteLocation } from '../../location/site'
import { zonedWallTime } from '../../location/zone'
import { navigate, type RouteState, routeState, shownTool } from '../../shell/route'
import { type SkyClock, skyClock } from '../../sky/clock'
import { showCoordinateInSky, type SkyImageState, skyImageState } from '../../sky/footprint'
import { createRequestGuard } from '../../sky/selection'
import { browserSkyIo, type SkyIo, type SkyState, searchMinorBodies, selectSkyObject, skyState } from '../../sky/sky'
import type { StatusTone } from '../../ui/StatusBadge'
import type { FramingFilter } from './framingfit'

// Observing Planner of the tab: the saved night plans mirrored from the server, and the tab-lived state of the tool
// (night, constraints, discovery, analysis, and preview), which always observes from the active site. Every number here comes from the server; nothing is
// computed locally but labels and lengths. Plans are edited as drafts written whole, one request at a time per plan, from
// the revision they were edited from; a conflict is shown, never overwritten without the operator saying so. Times are
// Unix milliseconds (UTC); angles radians.

// Delay between the latest edit of a plan and its write, in milliseconds.
const SAVE_DELAY_MS = 400

// Milliseconds per hour.
const HOUR_MS = 3_600_000

// Requests of the tool, replaced in tests.
export interface ObservingPlannerIo {
	// Performs HTTP requests to the API.
	readonly fetch: ApiFetch
	// Real current time, Unix milliseconds (UTC).
	readonly time: () => number
	// Schedules a delayed write, returning its cancellation.
	readonly later: (run: () => void, delay: number) => () => void
	// Generates the id of a new plan or item.
	readonly id: () => string
}

// Browser implementation of ObservingPlannerIo.
export const browserObservingPlannerIo: ObservingPlannerIo = {
	fetch: browserFetch,
	time: () => Date.now(),
	later: (run, delay) => {
		const timer = setTimeout(run, delay)
		return () => clearTimeout(timer)
	},
	id: () => nanoid(),
}

// Section of the tool.
export type ObservingPlannerSection = 'discover' | 'analysis' | 'plan'

// Every section, in display order.
export const OBSERVING_PLANNER_SECTIONS: readonly ObservingPlannerSection[] = ['discover', 'analysis', 'plan']

// Label of each section.
export const SECTION_LABELS: Readonly<Record<ObservingPlannerSection, string>> = { discover: 'Discover', analysis: 'Analysis', plan: 'Night Plan' }

// Every mode, in display order.
export const OBSERVING_MODES: readonly ObservingMode[] = ['deepSky', 'visual', 'planetary']

// Label of each mode.
export const MODE_LABELS: Readonly<Record<ObservingMode, string>> = { deepSky: 'Deep-Sky Imaging', visual: 'Visual', planetary: 'Planetary' }

// Every catalog class, in display order.
export const CATALOG_CLASSES: readonly SkyCatalogClass[] = ['galaxy', 'nebula', 'cluster', 'star', 'other']

// Label of each catalog class.
export const CLASS_LABELS: Readonly<Record<SkyCatalogClass | 'solarSystem', string>> = { galaxy: 'Galaxies', nebula: 'Nebulae', cluster: 'Clusters', star: 'Stars', other: 'Other', solarSystem: 'Solar System' }

// Label and tone of each status.
export const STATUS_LABELS: Readonly<Record<ObservingStatus, { readonly label: string; readonly tone: StatusTone }>> = {
	observable: { label: 'Observable', tone: 'success' },
	limitedDuration: { label: 'Limited', tone: 'warning' },
	notObservable: { label: 'Not observable', tone: 'danger' },
	unresolved: { label: 'Unresolved', tone: 'muted' },
	ephemerisUnavailable: { label: 'No ephemeris', tone: 'muted' },
}

// Sentence of each reason.
export const REASON_LABELS: Readonly<Record<ObservingReasonCode, string>> = {
	unresolvedTarget: 'The catalog or the Small-Body Database does not know this object.',
	meteorShowerInactive: 'The meteor shower is not active this night.',
	radiantUnknown: 'The catalog gives no radiant for this meteor shower.',
	orbitalSolutionUnavailable: 'No usable orbital elements are known for this body.',
	ephemerisOffline: 'No SPK kernel or saved orbital elements cover this body, and the ephemeris sources are offline.',
	ephemerisSourceUnavailable: 'JPL could not be reached, and no SPK kernel or orbital elements cover this body.',
	trajectoryResolutionExceeded: 'The body moves too fast to be followed over the night.',
	noAstronomicalDarkness: 'The site has no astronomical night on this date.',
	sunTooHigh: 'The Sun never goes below the limit.',
	belowMinimumAltitude: 'The target never reaches the minimum altitude.',
	airmassTooHigh: 'The target never reaches the maximum airmass.',
	notDuringDarkness: 'The target is high enough only while the sky is too bright.',
	moonTooClose: 'The Moon is up and too close whenever the target is otherwise observable.',
	windowTooShort: 'Every window is shorter than the minimum continuous time.',
	shorterThanRequested: 'Every window is shorter than the requested time.',
}

// Sentence of each schedule problem.
const CONFLICT_LABELS: Readonly<Record<ObservingScheduleConflictCode, string>> = {
	unresolvedTarget: 'The catalog or the Small-Body Database does not know this object.',
	ephemerisUnavailable: 'No ephemeris covers this body tonight; its windows are unknown.',
	notObservable: 'Not observable this night.',
	insufficientContiguousTime: 'No window is as long as the requested time.',
	outsideNight: 'The block is outside the night.',
	outsideValidWindow: 'The block does not fit inside one window.',
	overlapsItem: 'Overlaps another block.',
}

// Returns the sentence of a schedule problem, naming the item whose block it overlaps.
export function conflictSentence(conflict: ObservingScheduleConflict, items: readonly Pick<ObservingPlanItem, 'id' | 'targetName'>[]) {
	const other = conflict.code === 'overlapsItem' ? items.find((item) => item.id === conflict.itemId) : undefined
	return other ? `Overlaps the block of ${other.targetName}.` : CONFLICT_LABELS[conflict.code]
}

// Returns the name of a plan with its night, unless its name already says it, such as "Night of 2026-11-16".
export function planLabel(plan: Pick<ObservingPlan, 'name' | 'eveningDate'>) {
	return plan.name.includes(plan.eveningDate) ? plan.name : `${plan.name} · ${plan.eveningDate}`
}

// Static catalog filter of the tool.
export interface CatalogFilter {
	// Text matched against designations and names.
	text: string
	// Classes listed; empty lists every class.
	classes: SkyCatalogClass[]
	// Faintest magnitude listed.
	maximumMagnitude: number
	// Whether objects without a magnitude are listed.
	includeUnknownMagnitude: boolean
	// Whether the Moon, the planets, and Pluto are candidates of a discovery.
	includeBodies: boolean
}

// Target the tab is looking at, with its name.
export interface NamedTarget {
	// Target.
	readonly target: ObservingTargetRef
	// Name.
	readonly name: string
}

// Listing of the catalog, accumulated page by page.
export interface CatalogListing {
	// Entries so far.
	readonly entries: readonly SkyCatalogEntry[]
	// Objects matching the filter.
	readonly total: number
	// Cursor of the next page.
	readonly nextCursor?: string
	// Filter the listing is for (catalogFilterKey); its cursor never pages another filter.
	readonly filter: string
}

// Identity of the filter of the catalog listing, which a cursor belongs to.
export function catalogFilterKey(filter: ObservingPlannerState['filter']) {
	const { text, classes, maximumMagnitude, includeUnknownMagnitude } = filter
	return JSON.stringify([text, classes, maximumMagnitude, includeUnknownMagnitude])
}

// What the Discover section lists: the embedded catalog, or asteroids and comets searched in the Small-Body Database.
export type DiscoverSource = 'catalog' | 'minorBodies'

// Search of asteroids and comets in the Small-Body Database (SBDB), one explicit lookup at a time.
export interface MinorBodySearch {
	// Text searched: a name, a designation, or an SPK-ID.
	text: string
	// Answer of the latest search: one body, candidates to choose from, or none.
	result?: MinorBodySearchResponse
	// Whether a search is in flight.
	loading: boolean
	// Why the latest search failed, such as SBDB being unreachable.
	error?: string
}

// Discovery of the night, accumulated batch by batch and ranked over every batch read.
export interface DiscoveryListing {
	// Key of the night, site, constraints, and filter it was computed for.
	readonly key: string
	// Observable candidates so far, best first.
	readonly candidates: readonly ObservingCandidate[]
	// Objects evaluated so far.
	readonly evaluated: number
	// Objects matching the filter.
	readonly total: number
	// Cursor of the next batch.
	readonly nextCursor?: string
	// Night the candidates were evaluated over, whose light their windows are drawn on.
	readonly night: AstroWeatherSunNight
}

// Order of the best targets: by score with ties broken by how they fit the field of view, or by name, magnitude, apparent
// size, fit in the field, the start of the best window, or the longest window.
export type CandidateSortKey = 'score' | 'name' | 'magnitude' | 'size' | 'framing' | 'best' | 'longest'

// Order of the best targets, and whether it is reversed from its natural direction.
export interface CandidateSort {
	// Quantity ordered by.
	key: CandidateSortKey
	// Whether the natural direction (best score, name A to Z, brightest, largest, best fit, earliest, longest first) is reversed.
	reversed: boolean
}

// Every order of the best targets, in display order.
export const CANDIDATE_SORT_KEYS: readonly CandidateSortKey[] = ['score', 'name', 'magnitude', 'size', 'framing', 'best', 'longest']

// Label of each order of the best targets.
export const CANDIDATE_SORT_LABELS: Readonly<Record<CandidateSortKey, string>> = { score: 'Score', name: 'Name', magnitude: 'Magnitude', size: 'Size', framing: 'Framing', best: 'Best window', longest: 'Longest window' }

// Returns the best targets in an order. `fit` gives the framing factor of a candidate (0..1, 1 a good fit; undefined when
// its size or the field is unknown): scores equal as shown (to the whole number) are ordered by it, an unknown fit counting as a good one so a target is
// never penalized for a size nobody knows, and the Framing order puts unknown fits last. An unknown magnitude or size
// always comes last, and remaining ties keep the server's ranking (score, then longest window).
export function sortCandidates(candidates: readonly ObservingCandidate[], { key, reversed }: CandidateSort, fit: (candidate: ObservingCandidate) => number | undefined = () => undefined) {
	const sign = reversed ? -1 : 1
	// Compares two optional values in the natural direction, unknown last whatever the direction.
	const known = (a: number | undefined, b: number | undefined, ascending: boolean) => (a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : sign * (ascending ? a - b : b - a))
	const compare: Record<CandidateSortKey, (a: ObservingCandidate, b: ObservingCandidate) => number> = {
		score: (a, b) => Math.round(b.score) - Math.round(a.score) || (fit(b) ?? 1) - (fit(a) ?? 1),
		framing: (a, b) => known(fit(a), fit(b), false) || b.score - a.score,
		name: (a, b) => sign * a.name.localeCompare(b.name),
		magnitude: (a, b) => known(a.magnitude, b.magnitude, true),
		size: (a, b) => known(a.majorAxis, b.majorAxis, false),
		best: (a, b) => sign * (a.bestAt - b.bestAt),
		longest: (a, b) => sign * (b.longestWindowMs - a.longestWindowMs),
	}
	const sorted = candidates.toSorted(compare[key])
	return key === 'score' && reversed ? sorted.toReversed() : sorted
}

// Tab-lived state of the tool.
export interface ObservingPlannerState {
	// Section shown.
	section: ObservingPlannerSection
	// Civil date of the evening in the location's zone; absent until a location gives tonight's.
	eveningDate?: string
	// Constraints of the tool; absent until the presets are read.
	constraints?: ObservingConstraints
	// Defaults and limits of the server.
	presets?: ObservingPlannerPresets
	// What the Discover section lists.
	discoverSource: DiscoverSource
	// Static catalog filter.
	filter: CatalogFilter
	// How the targets shown fit the field of view the profile plans with, applied by the tab to what the server listed.
	framingFilter: FramingFilter
	// Search of asteroids and comets.
	minorBodySearch: MinorBodySearch
	// Listing of the catalog.
	catalog?: CatalogListing
	// Whether the catalog is being read.
	catalogLoading: boolean
	// Why the catalog could not be read.
	catalogError?: string
	// Discovery of the night.
	discovery?: DiscoveryListing
	// Order the best targets are shown in.
	candidateSort: CandidateSort
	// Whether a discovery batch is being computed.
	discoveryLoading: boolean
	// Why the discovery failed.
	discoveryError?: string
	// Target analyzed.
	selected?: NamedTarget
	// Analysis of the selected target.
	analysis?: TargetAnalysis
	// Whether the analysis is being computed.
	analysisLoading: boolean
	// Why the analysis failed.
	analysisError?: string
	// Whether the orbital elements of the analyzed minor body are being read again.
	elementsRefreshing: boolean
	// Why reading them again failed.
	elementsError?: string
	// Target the Sky asked to add to a plan.
	pendingTarget?: NamedTarget
	// Preview of the plan shown.
	preview?: { readonly key: string; readonly owner: string; readonly value: ObservingPlanPreview }
	// Whether the preview is being computed.
	previewLoading: boolean
	// Why the preview failed.
	previewError?: string
}

// Default static filter: deep-sky objects with a magnitude down to 10.
const DEFAULT_FILTER: CatalogFilter = { text: '', classes: ['galaxy', 'nebula', 'cluster'], maximumMagnitude: 10, includeUnknownMagnitude: false, includeBodies: true }

// Creates the tab state of the tool.
export function createObservingPlannerState(): ObservingPlannerState {
	return {
		section: 'discover',
		discoverSource: 'catalog',
		filter: structuredClone(DEFAULT_FILTER),
		framingFilter: 'any',
		minorBodySearch: { text: '', loading: false },
		catalogLoading: false,
		candidateSort: { key: 'score', reversed: false },
		discoveryLoading: false,
		analysisLoading: false,
		elementsRefreshing: false,
		previewLoading: false,
	}
}

// Tab state of the tool.
export const observingPlannerState = proxy<ObservingPlannerState>(createObservingPlannerState())

// Guards of the requests of the tool, each superseding its previous one.
const catalogGuard = createRequestGuard()
const discoveryGuard = createRequestGuard()
const analysisGuard = createRequestGuard()
const minorBodyGuard = createRequestGuard()
const previewGuard = createRequestGuard()

// Returns a plain copy of a JSON value, such as a document read from a valtio proxy or snapshot, which structuredClone
// cannot copy.
export function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T
}

// Returns the message of a failure.
function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

// Returns the planning site of a location.
export function planningSite(location: SiteLocation): PlanningSite {
	const horizon = location.horizon && location.horizon.length > 0 ? location.horizon.map(({ azimuth, altitude }) => ({ azimuth, altitude })) : undefined
	return { name: location.name ?? 'Coordinates entered', latitude: location.latitude, longitude: location.longitude, elevation: location.elevation, timeZone: location.timeZone, ...(horizon && { horizon }) }
}

// Returns the civil date of tonight's evening in a zone: the date of twelve hours ago, since a night belongs to the evening
// of the Sun's transit before it (near the civil noon). Only the default of the date picker.
export function tonight(time: number, timeZone: string) {
	const { year, month, day } = zonedWallTime(time - 12 * HOUR_MS, timeZone)
	return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// Step between the instants hourLabels reads the clock at, in milliseconds: 15 minutes, of which every time zone offset in
// use is a whole multiple.
const LABEL_PROBE_MS = 15 * 60_000

// Returns the labels of a time axis from start to end (Unix milliseconds, end excluded) in a time zone: the instants at
// which its wall clock reads a whole hour that is a multiple of `hours` (a divisor of 24), so a zone with a half-hour
// offset or an odd one is labeled on its own even hours, not on those of UTC.
export function hourLabels(start: number, end: number, hours: number, timeZone: string): number[] {
	const labels: number[] = []

	for (let time = Math.ceil(start / LABEL_PROBE_MS) * LABEL_PROBE_MS; time < end; time += LABEL_PROBE_MS) {
		const { hour, minute } = zonedWallTime(time, timeZone)
		if (minute === 0 && hour % hours === 0) labels.push(time)
	}

	return labels
}

// Reads the presets once, and gives the tool the constraints of its default mode when it has none.
export async function loadPresets(state: ObservingPlannerState, io: ObservingPlannerIo = browserObservingPlannerIo) {
	if (state.presets) return
	try {
		const presets = await fetchJson<ObservingPlannerPresets>(io, '/api/observing-planner/presets')
		state.presets = presets
		state.constraints ??= { ...presets.presets.deepSky }
	} catch {
		// Retried on the next opening of the tool.
	}
}

// Switches the tool to a mode with its default constraints.
export function selectMode(state: ObservingPlannerState, mode: ObservingMode) {
	if (state.presets) state.constraints = { ...state.presets.presets[mode] }
}

// Key of what a night's results depend on: the place, its zone, its horizon, the evening, and the constraints, either of
// them absent until known; never the display zone.
export function nightKey(site: PlanningSite, eveningDate: string | undefined, constraints: ObservingConstraints | undefined) {
	return JSON.stringify([site.latitude, site.longitude, site.elevation, site.timeZone, site.horizon ?? [], eveningDate, constraints])
}

// Reads the first page of the catalog for the filter, or the next one with `more` while the listing shown is for the
// same filter; a filter changed since reads its first page.
export async function listCatalog(state: ObservingPlannerState, more: boolean = false, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const request = catalogGuard.begin()
	const { text, classes, maximumMagnitude, includeUnknownMagnitude } = state.filter
	const filter = catalogFilterKey(state.filter)
	const params = new URLSearchParams({ text, maximumMagnitude: String(maximumMagnitude), includeUnknownMagnitude: String(includeUnknownMagnitude), limit: '50' })
	if (classes.length > 0) params.set('classes', classes.join(','))
	const cursor = more && state.catalog?.filter === filter ? state.catalog.nextCursor : undefined
	if (cursor) params.set('cursor', cursor)
	state.catalogLoading = true
	state.catalogError = undefined

	try {
		const page = await fetchJson<SkyCatalogPage>(io, `/api/observing-planner/catalog?${params}`, { signal: request.signal })
		if (!request.current()) return
		state.catalog = { entries: [...(cursor ? (state.catalog?.entries ?? []) : []), ...page.entries], total: page.total, nextCursor: page.nextCursor, filter }
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.catalogError = errorMessage(error)
	}

	state.catalogLoading = false
}

// Ranks candidates by score, then longest window.
function rank(candidates: readonly ObservingCandidate[]) {
	return candidates.toSorted((a, b) => b.score - a.score || b.longestWindowMs - a.longestWindowMs)
}

// Key of what a discovery depends on for the tool as it is now (the location, the night, the constraints, and the filter);
// undefined until the night and the constraints are known.
function discoveryKey(state: Pick<ObservingPlannerState, 'eveningDate' | 'constraints' | 'filter'>, location: SiteLocation) {
	const { eveningDate, constraints, filter } = state
	if (!eveningDate || !constraints) return undefined
	return JSON.stringify([nightKey(planningSite(location), eveningDate, constraints), filter])
}

// Returns whether the discovery shown was computed for another location, night, constraints, or filter than the tool's
// now, so its ranking no longer answers them and its next batch cannot be read; false without a discovery.
export function discoveryStale(state: Pick<ObservingPlannerState, 'eveningDate' | 'constraints' | 'filter' | 'discovery'>, location: SiteLocation | undefined) {
	return !!state.discovery && (!location || state.discovery.key !== discoveryKey(state, location))
}

// Computes the first discovery batch of the night for the filter, or the next one with `more`; batches add up and are
// ranked together, so the ranking covers every object evaluated so far.
export async function discover(state: ObservingPlannerState, location: SiteLocation, more: boolean = false, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const { eveningDate, constraints, filter } = state
	const key = discoveryKey(state, location)
	if (!eveningDate || !constraints || !key) return
	const site = planningSite(location)
	const previous = more && state.discovery?.key === key ? state.discovery : undefined
	if (more && !previous?.nextCursor) return

	const request = discoveryGuard.begin()
	const body: ObservingDiscoveryRequest = {
		site,
		eveningDate,
		constraints,
		filter: { text: filter.text, classes: filter.classes, maximumMagnitude: filter.maximumMagnitude, includeUnknownMagnitude: filter.includeUnknownMagnitude },
		includeBodies: filter.includeBodies,
		cursor: previous?.nextCursor,
	}
	state.discoveryLoading = true
	state.discoveryError = undefined
	if (!previous) state.discovery = undefined

	try {
		const page = await fetchJson<ObservingDiscoveryPage>(io, '/api/observing-planner/discover', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.discovery = { key, candidates: rank([...(previous?.candidates ?? []), ...page.candidates]), evaluated: (previous?.evaluated ?? 0) + page.evaluated, total: page.total, nextCursor: page.nextCursor, night: page.night }
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.discoveryError = errorMessage(error)
	}

	state.discoveryLoading = false
}

// Stops a discovery batch in progress; the server stops computing it.
export function stopDiscovery(state: ObservingPlannerState) {
	discoveryGuard.cancel()
	state.discoveryLoading = false
}

// Searches asteroids and comets in SBDB by a name, a designation, or an SPK-ID, superseding the previous search; the
// targets already chosen are kept whatever it answers. A query shorter than two characters clears the answer.
export async function searchMinorBody(state: ObservingPlannerState, text: string, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const search = state.minorBodySearch
	const query = text.trim()
	search.text = text
	search.error = undefined

	if (query.length < 2) {
		minorBodyGuard.cancel()
		search.result = undefined
		search.loading = false
		return
	}

	const request = minorBodyGuard.begin()
	search.loading = true

	try {
		const result = await searchMinorBodies(query, request.signal, io)
		if (!request.current()) return
		search.result = result
	} catch (error) {
		if (!request.current() || aborted(error)) return
		search.result = undefined
		search.error = errorMessage(error)
	}

	search.loading = false
}

// Target of a minor body SBDB found: its canonical identity and its full name.
export function minorBodyTarget(body: Pick<MinorBody, 'spkId' | 'designation' | 'name'>): NamedTarget {
	return { target: { kind: 'minorBody', spkId: body.spkId, designation: body.designation }, name: body.name }
}

// Reads the orbital elements of the analyzed minor body again from SBDB, then analyzes it again with them for the
// location `location` gives once they arrived.
export async function refreshOrbitalElements(state: ObservingPlannerState, location: () => SiteLocation | undefined, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const target = state.selected?.target
	if (target?.kind !== 'minorBody' || state.elementsRefreshing) return
	state.elementsRefreshing = true
	state.elementsError = undefined

	try {
		await fetchJson<ObservingMinorBodyRefresh>(io, `/api/observing-planner/minor-bodies/${encodeURIComponent(target.spkId)}/refresh`, { method: 'POST' })
		state.elementsRefreshing = false
		// The location of now, which may have changed while the elements were read.
		const current = location()
		if (current) await refreshAnalysis(state, current, io)
	} catch (error) {
		state.elementsRefreshing = false
		state.elementsError = errorMessage(error)
	}
}

// Analyzes a target over the tool's night and shows the Analysis section.
export async function analyze(state: ObservingPlannerState, location: SiteLocation, target: NamedTarget, io: ObservingPlannerIo = browserObservingPlannerIo) {
	// The analysis of another target is never shown beside the actions of this one.
	if (state.selected && !sameTarget(state.selected.target, target.target)) state.analysis = undefined
	state.selected = target
	state.section = 'analysis'
	await refreshAnalysis(state, location, io)
}

// Computes the analysis of the selected target again for the tool's location, night, and constraints.
export async function refreshAnalysis(state: ObservingPlannerState, location: SiteLocation, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const { selected, eveningDate, constraints } = state
	if (!selected || !eveningDate || !constraints) return
	const request = analysisGuard.begin()
	const body: TargetAnalysisRequest = { target: selected.target, site: planningSite(location), eveningDate, constraints }
	state.analysisLoading = true
	state.analysisError = undefined

	try {
		const analysis = await fetchJson<TargetAnalysis>(io, '/api/observing-planner/analyze', jsonInit('POST', body, request.signal))
		if (!request.current()) return
		state.analysis = analysis
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.analysis = undefined
		state.analysisError = errorMessage(error)
	}

	state.analysisLoading = false
}

// Returns the index of the sample nearest an instant (Unix milliseconds); 0 without samples.
export function nearestSample(samples: readonly Pick<ObservingSample, 'time'>[], time: number) {
	let nearest = 0
	for (let i = 1; i < samples.length; i++) if (Math.abs(samples[i].time - time) < Math.abs(samples[nearest].time - time)) nearest = i
	return nearest
}

// Returns the sample an analysis opens on: now (Unix milliseconds) while its night is shown, else the best instant of its
// best window, else its culmination, else the first sample; so the readout answers "where is it now" at the telescope
// and "when is it best" while planning.
export function defaultSampleIndex(analysis: Pick<TargetAnalysis, 'samples' | 'night' | 'windows' | 'summary'>, now: number) {
	const { samples, night, windows, summary } = analysis
	if (now >= night.display.start && now <= night.display.end) return nearestSample(samples, now)
	let best = windows[0]
	for (const window of windows) if ((window.bestScore ?? -1) > (best.bestScore ?? -1)) best = window
	const time = best?.bestAt ?? summary.culminationAt
	return time === undefined ? 0 : nearestSample(samples, time)
}

// Key of what a plan's preview depends on.
export function previewKey(document: Pick<ObservingPlanDocument, 'site' | 'eveningDate' | 'constraints' | 'items'>) {
	return JSON.stringify([document.site, document.eveningDate, document.constraints, document.items])
}

// Computes the preview of a plan document of a plan (`owner`, its id); a document already previewed is not asked again,
// and the preview of another document still asked for, which no longer answers the one shown, is abandoned.
export async function previewPlan(state: ObservingPlannerState, owner: string, document: Pick<ObservingPlanDocument, 'site' | 'eveningDate' | 'constraints' | 'items'>, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const key = previewKey(document)

	if (state.preview?.key === key && state.preview.owner === owner) {
		previewGuard.cancel()
		state.previewLoading = false
		return
	}

	const request = previewGuard.begin()
	state.previewLoading = true
	state.previewError = undefined

	try {
		const { site, eveningDate, constraints, items } = document
		const value = await fetchJson<ObservingPlanPreview>(io, '/api/observing-planner/preview', jsonInit('POST', { site, eveningDate, constraints, items }, request.signal))
		if (!request.current()) return
		state.preview = { key, owner, value }
	} catch (error) {
		if (!request.current() || aborted(error)) return
		state.previewError = errorMessage(error)
	}

	state.previewLoading = false
}

// Saved plans of the server as the tab knows them, with the drafts the tab is writing.
export interface ObservingPlansState {
	// Saved plans, by id.
	plans: Record<string, ObservingPlan>
	// Whether the plans were read once.
	loaded: boolean
	// Plan documents edited and not yet saved, by plan id, with the revision they were edited from.
	drafts: Record<string, { document: ObservingPlanDocument; revision: number }>
	// Plans whose write is in flight.
	saving: Record<string, true>
	// Plans whose last write found another revision: what the server kept (null when it was deleted).
	conflicts: Record<string, ObservingPlan | null>
	// Why the last write of a plan failed.
	errors: Record<string, string>
}

// Mirror of the saved plans of the tab.
export const observingPlansState = proxy<ObservingPlansState>({ plans: {}, loaded: false, drafts: {}, saving: {}, conflicts: {}, errors: {} })

// Generation of the latest read of the plans, so an older answer never replaces a newer one.
let plansGeneration = 0

// Ids of the plans removed since the latest read started, which its answer may still list.
let removedSinceRead = new Set<string>()

// Plans an event, a creation, or a duplication of this tab brought since the latest read started, which its snapshot,
// taken before, may not list yet.
let appliedSinceRead = new Set<string>()

// Keeps a plan unless the tab already knows a newer revision of it.
function applyPlan(state: ObservingPlansState, plan: ObservingPlan) {
	appliedSinceRead.add(plan.id)
	const known = state.plans[plan.id]
	if (!known || known.revision <= plan.revision) state.plans[plan.id] = plan
}

// Reads every saved plan, keeping the newer revisions and the plans events or this tab brought while the read was in
// flight and leaving out the plans removed meanwhile, then writes again the drafts whose last write failed, since the
// server answers again. Called on every socket (re)open.
export async function refreshObservingPlans(state: ObservingPlansState, io: Pick<ObservingPlannerIo, 'fetch'> = browserObservingPlannerIo) {
	const generation = ++plansGeneration
	removedSinceRead = new Set()
	appliedSinceRead = new Set()

	try {
		const { plans } = await fetchJson<ObservingPlansSnapshot>(io, '/api/observing-planner/plans')
		if (generation !== plansGeneration) return
		const listed = new Set(plans.map((plan) => plan.id))
		for (const id of Object.keys(state.plans)) if (!listed.has(id) && !state.drafts[id] && !appliedSinceRead.has(id)) delete state.plans[id]
		for (const plan of plans) if (!removedSinceRead.has(plan.id)) applyPlan(state, plan)
		state.loaded = true
	} catch {
		// Read again on the next socket open.
		return
	}

	await Promise.all(
		Object.keys(state.drafts)
			.filter((id) => state.errors[id])
			.map((id) => flushPlan(state, id, io)),
	)
}

// Applies an event of the saved plans. A plan another tab deleted while this one holds a draft of it stays, as a read of
// the plans keeps it, so the save of the draft meets the deletion as a conflict the operator answers.
export function handleObservingPlanEvent(state: ObservingPlansState, event: ServerEvent) {
	if (event.type === 'observingPlan:updated') applyPlan(state, event.plan)
	else if (event.type === 'observingPlan:removed') {
		removedSinceRead.add(event.id)
		if (!state.drafts[event.id]) delete state.plans[event.id]
	}
}

// Returns the document of a plan as the tab shows it: its draft, or what the server saved.
export function planDocument(state: Pick<ObservingPlansState, 'plans' | 'drafts'>, id: string): ObservingPlanDocument | undefined {
	return state.drafts[id]?.document ?? state.plans[id]
}

// Returns the plans, most recently changed first.
export function sortedPlans(state: Pick<ObservingPlansState, 'plans'>): ObservingPlan[] {
	return Object.values(state.plans).toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

// Returns the plan a target is added to by default: the most recently changed plan of the tool's night at the tool's place,
// else of the tool's night anywhere, else none (a new plan), so a target never lands silently in another night.
export function defaultPlanFor(plans: readonly ObservingPlan[], location: SiteLocation | undefined, eveningDate: string | undefined) {
	if (!eveningDate) return undefined
	const night = plans.filter((plan) => plan.eveningDate === eveningDate)
	const here = location && night.find(({ site }) => site.latitude === location.latitude && site.longitude === location.longitude && site.elevation === location.elevation && site.timeZone === location.timeZone)
	return (here ?? night[0])?.id
}

// Whether a plan's edits reached the server: saved, being written (or waiting to be), refused by another revision, or failed.
export type PlanSaveStatus = 'saved' | 'saving' | 'conflict' | 'failed'

// Returns how far the edits of a plan got.
export function planSaveStatus(state: Pick<ObservingPlansState, 'drafts' | 'saving' | 'conflicts' | 'errors'>, id: string): PlanSaveStatus {
	if (id in state.conflicts) return 'conflict'
	if (state.errors[id]) return 'failed'
	return state.drafts[id] || state.saving[id] ? 'saving' : 'saved'
}

// Pending writes of the plans, by id.
const scheduled = new Map<string, () => void>()

// Changes the document of a saved plan and writes it a moment later; edits made meanwhile go in the same write.
export function editPlan(state: ObservingPlansState, id: string, change: (document: ObservingPlanDocument) => ObservingPlanDocument, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const current = state.drafts[id] ?? (state.plans[id] && { document: state.plans[id], revision: state.plans[id].revision })
	if (!current) return
	state.drafts[id] = { document: change(plain(current.document)), revision: current.revision }
	scheduled.get(id)?.()
	scheduled.set(
		id,
		io.later(() => {
			scheduled.delete(id)
			void flushPlan(state, id, io)
		}, SAVE_DELAY_MS),
	)
}

// The fields of a plan document, without what the server adds.
function documentOf({ name, eveningDate, observingSiteId, site, constraints, items }: ObservingPlanDocument): ObservingPlanDocument {
	return { name, eveningDate, observingSiteId, site, constraints, items }
}

// Writes the draft of a plan, one write at a time; a draft changed during the write is written again after it.
async function flushPlan(state: ObservingPlansState, id: string, io: Pick<ObservingPlannerIo, 'fetch'> = browserObservingPlannerIo) {
	const draft = state.drafts[id]
	if (!draft || state.saving[id] || id in state.conflicts) return
	const sent = draft.document
	state.saving[id] = true
	delete state.errors[id]

	try {
		const response = await io.fetch(`/api/observing-planner/plans/${encodeURIComponent(id)}`, jsonInit('PUT', { ...documentOf(sent), revision: draft.revision }))

		if (response.status === 409) {
			state.conflicts[id] = ((await response.json()) as { plan: ObservingPlan | null }).plan
		} else if (!response.ok) {
			state.errors[id] = await responseError(response)
		} else {
			const plan = (await response.json()) as ObservingPlan
			applyPlan(state, plan)
			const latest = state.drafts[id]
			if (latest && latest.document !== sent) latest.revision = plan.revision
			else delete state.drafts[id]
		}
	} catch (error) {
		state.errors[id] = errorMessage(error)
	}

	delete state.saving[id]
	if (state.drafts[id] && !(id in state.conflicts) && !state.errors[id]) await flushPlan(state, id, io)
}

// Ends a conflict by keeping what the server saved, dropping the tab's draft.
export function discardDraft(state: ObservingPlansState, id: string) {
	delete state.drafts[id]
	delete state.conflicts[id]
	delete state.errors[id]
}

// Ends a conflict by writing the tab's draft over what the server saved, as the operator asked.
export async function overwritePlan(state: ObservingPlansState, id: string, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const draft = state.drafts[id]
	if (!draft || !(id in state.conflicts)) return
	draft.revision = state.conflicts[id]?.revision ?? 0
	delete state.conflicts[id]
	await flushPlan(state, id, io)
}

// Outcome of creating or copying a plan: the id of the new plan, or why the server refused it.
export type PlanCreation = { readonly id: string; readonly error?: undefined } | { readonly id?: undefined; readonly error: string }

// Creates a plan and answers its id, or why the server refused it.
export async function createPlan(state: ObservingPlansState, document: ObservingPlanDocument, io: ObservingPlannerIo = browserObservingPlannerIo): Promise<PlanCreation> {
	const id = io.id()

	try {
		const plan = await fetchJson<ObservingPlan>(io, `/api/observing-planner/plans/${encodeURIComponent(id)}`, jsonInit('PUT', { ...documentOf(document), revision: 0 }))
		applyPlan(state, plan)
		return { id }
	} catch (error) {
		return { error: errorMessage(error) }
	}
}

// Copies a plan under a new name and answers the id of the copy, or why the server refused it; the plan copied is left
// as it is, its own save status included.
export async function duplicatePlan(state: ObservingPlansState, id: string, name: string, io: ObservingPlannerIo = browserObservingPlannerIo): Promise<PlanCreation> {
	const copy = io.id()

	try {
		const plan = await fetchJson<ObservingPlan>(io, `/api/observing-planner/plans/${encodeURIComponent(id)}/duplicate`, jsonInit('POST', { id: copy, name }))
		applyPlan(state, plan)
		return { id: copy }
	} catch (error) {
		return { error: errorMessage(error) }
	}
}

// Deletes a plan at the revision the tab knows; a newer revision is a conflict.
export async function deletePlan(state: ObservingPlansState, id: string, io: ObservingPlannerIo = browserObservingPlannerIo) {
	const plan = state.plans[id]
	if (!plan) return

	try {
		const response = await io.fetch(`/api/observing-planner/plans/${encodeURIComponent(id)}?revision=${plan.revision}`, { method: 'DELETE' })
		if (response.status === 409) state.conflicts[id] = ((await response.json()) as { plan: ObservingPlan | null }).plan
		else if (!response.ok && response.status !== 404) throw new ApiResponseError(await responseError(response), response.status)
		else {
			delete state.plans[id]
			delete state.drafts[id]
		}
	} catch (error) {
		state.errors[id] = errorMessage(error)
	}
}

// Returns a new item of a target with the plan's minimum continuous time as its request, unscheduled.
export function newItem(target: NamedTarget, constraints: ObservingConstraints, io: Pick<ObservingPlannerIo, 'id'> = browserObservingPlannerIo): ObservingPlanItem {
	return { id: io.id(), target: target.target, targetName: target.name, priority: 3, requestedDurationMs: Math.max(constraints.minimumContinuousMs, HOUR_MS), notes: '' }
}

// Returns a new plan document for the tool's location, night, and constraints, with its first items.
export function newPlanDocument(name: string, location: SiteLocation, observingSiteId: string | undefined, eveningDate: string, constraints: ObservingConstraints, items: readonly ObservingPlanItem[] = []): ObservingPlanDocument {
	return { name, eveningDate, observingSiteId, site: planningSite(location), constraints, items: [...items] }
}

// Opens a plan in the tool.
export function openPlan(state: ObservingPlannerState, id: string | undefined, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.section = 'plan'
	navigate(route, { workspace: 'planner', tool: 'observing-planner', plan: id }, history)
}

// Opens the tool with a target the Sky asked to add to a plan; nothing is added until the operator chooses the plan.
export function addToObservingPlanner(target: NamedTarget, state: ObservingPlannerState = observingPlannerState, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.pendingTarget = { target: plain(target.target), name: target.name }
	navigate(route, { workspace: 'planner', tool: 'observing-planner', plan: route.route.workspace === 'planner' && shownTool(route.route) === 'observing-planner' ? route.route.plan : undefined }, history)
}

// Places the Sky changes when a target is shown, replaced in tests.
export interface SkyHandoff {
	// Sky workspace state.
	readonly sky: SkyState
	// Handoffs of positions to the map.
	readonly images: SkyImageState
	// Simulation clock, which a handoff never changes.
	readonly clock: SkyClock
	// Route of the tab.
	readonly route: RouteState
	// Requests of the selection.
	readonly io: SkyIo
	// History of the tab.
	readonly history: Pick<History, 'pushState'>
}

// Returns the Sky of the tab.
function browserHandoff(): SkyHandoff {
	return { sky: skyState, images: skyImageState, clock: skyClock, route: routeState, io: browserSkyIo, history: window.history }
}

// Shows a target in the Sky at the Sky's own time: a catalog object, a body, a minor body, or a meteor shower's radiant
// is selected through the Sky's path from the active site (a minor body by its SPK-ID, located by the Sky's own ephemeris,
// never the planner's; a radiant by its shower id, never targeted), fixed coordinates are marked and panned to. The clock,
// the mount, the profile, and the site are left alone.
export function showTargetInSky({ target, name }: NamedTarget, site: SiteLocation | undefined, handoff: SkyHandoff = browserHandoff()) {
	if (target.kind === 'coordinates') showCoordinateInSky(handoff.images, [target.rightAscension, target.declination], name)
	else selectSkyObject(handoff.sky, { ref: plain(target), source: 'search', name, category: target.kind === 'body' ? 'solarSystem' : target.kind === 'minorBody' ? 'minorBody' : target.kind === 'meteorShower' ? 'meteorShower' : undefined }, site, handoff.io)
	navigate(handoff.route, { workspace: 'sky' }, handoff.history)
}

// Returns whether two targets are the same. Minor bodies are the same by SPK-ID alone, whatever designation named them,
// and meteor shower observations by shower id.
export function sameTarget(a: ObservingTargetRef, b: ObservingTargetRef) {
	if (a.kind === 'catalog' && b.kind === 'catalog') return a.id === b.id
	if (a.kind === 'body' && b.kind === 'body') return a.code === b.code
	if (a.kind === 'minorBody' && b.kind === 'minorBody') return a.spkId === b.spkId
	if (a.kind === 'meteorShower' && b.kind === 'meteorShower') return a.id === b.id
	return a.kind === 'coordinates' && b.kind === 'coordinates' && a.rightAscension === b.rightAscension && a.declination === b.declination && a.name === b.name
}
