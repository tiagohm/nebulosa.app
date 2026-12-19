import type { Database } from 'bun:sqlite'
import { altitudeAtTransit } from 'nebulosa/src/astronomy/formulas'
import { DEG2RAD } from 'nebulosa/src/core/constants'
import { type AstroWeatherNight, type AstroWeatherNightRequest, type AstroWeatherSunNight, sunNight } from './astroweather.night'
import { errorResponse } from './http'
import { LruCache } from './lrucache'
import {
	analyzeTarget,
	ephemerisUnavailableAnalysis,
	MINIMUM_CONTINUOUS_MS,
	OBSERVING_PRESETS,
	OBSERVING_SCORE_MODEL_VERSION,
	type ObservingConstraints,
	type ObservingMode,
	type ObservingReasonCode,
	type ObservingStatus,
	type ObservingTargetRef,
	type ObservingWindow,
	horizonKey,
	PLANNING_BODY_CODES,
	PlanningNight,
	type PlanningSite,
	resolveNight,
	resolveTarget,
	type TargetAnalysis,
	type TargetAnalysisRequest,
	unresolvedAnalysis,
} from './observingplanner.astronomy'
import { type HorizonsVectors, MinorBodyTrajectories } from './observingplanner.minorbodies'
import type { ObservingMinorBodyStore } from './observingplanner.minorbodies.store'
import { diagnoseSchedule, type ScheduleItemDiagnostics, type ScheduleTotals } from './observingplanner.schedule'
import type { ObservingPlan, ObservingPlanDocument, ObservingPlanOutcome, ObservingPlanSaveRequest, ObservingPlanStore } from './observingplanner.store'
import { queryCatalog } from './sky/catalog'
import { type MinorBodies, SbdbUnavailableError } from './sky/minorbodies'
import type { TimeSpan } from './sky/sun'
import type { MinorBody, SkyCatalogClass, SkyCatalogQuery } from './sky/types'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'
import type { SsdRequestQueue } from './ssd'

// Observing Planner: discovery and analysis of observing targets over a night of a site, and the night plans the operator
// saves. The catalog listing, the analysis of one target, the bounded discovery, and the preview of a plan are read-only.
// Catalog objects, major bodies, and coordinates are computed locally from the embedded sky catalog and the toolkit; a
// minor body (asteroid or comet) is asked of the SPK kernels, or of JPL (SBDB and Horizons, through the shared JPL queue)
// when the ephemeris sources are online, never a forecast or a device. Derived results are kept
// only in memory; the orbital elements of the minor bodies of saved plans are kept in the database for offline use.
// Plans are documents of the operational database, written whole with an optimistic revision and published once
// committed; they never command a device or start an operation. Angles are radians and times Unix milliseconds (UTC).

export type { ObservingScheduleConflict, ObservingScheduleConflictCode, ScheduleItemDiagnostics, ScheduleTotals } from './observingplanner.schedule'
export type { ObservingPlan, ObservingPlanDocument, ObservingPlanItem, ObservingPlanSaveRequest } from './observingplanner.store'

export type { ObservingConstraints, ObservingMode, ObservingReasonCode, ObservingSample, ObservingScore, ObservingStatus, ObservingSummary, ObservingTargetRef, ObservingWindow, PlannerEphemerisProvenance, PlanningBodyCode, PlanningSite, TargetAnalysis, TargetAnalysisRequest } from './observingplanner.astronomy'
import { yieldToEventLoop } from './util'
export { MINIMUM_CONTINUOUS_MS, OBSERVING_PRESETS, PLANNING_BODY_CODES } from './observingplanner.astronomy'

// Catalog objects one discovery request evaluates.
const DISCOVERY_BATCH = 100

// Candidates evaluated between two yields to the event loop, so a discovery never stalls other requests.
const DISCOVERY_YIELD_EVERY = 10

// Margin under the minimum altitude below which a fixed target's meridian altitude rejects it without a search, in
// radians (1°): it covers precession and proper motion since J2000, under a degree for decades.
const TRANSIT_PRECHECK_MARGIN = DEG2RAD

// Nights kept in memory.
const NIGHT_CACHE_LIMIT = 8

// Target analyses kept in memory.
const ANALYSIS_CACHE_LIMIT = 256

// Codes of the Observing Planner errors: an unknown plan or minor body, another revision saved since, a refresh the
// offline switch forbids, or SBDB unavailable.
export type ObservingPlannerErrorCode = 'notFound' | 'conflict' | 'offline' | 'serviceUnavailable'

// Orbital elements of a minor body read again from SBDB on request (POST /minor-bodies/:spkId/refresh).
export interface ObservingMinorBodyRefresh {
	// The body as SBDB answers it now.
	readonly body: MinorBody
	// Epoch of its osculating elements, Julian date (TDB); absent when SBDB publishes none usable.
	readonly orbitEpoch?: number
	// When SBDB answered, Unix milliseconds (UTC).
	readonly fetchedAt: number
}

// Body of POST /api/observing-planner/discover.
export interface ObservingDiscoveryRequest {
	// Site of the night.
	readonly site: PlanningSite
	// Civil date of the evening in the site's zone, YYYY-MM-DD.
	readonly eveningDate: string
	// Constraints the candidates must satisfy.
	readonly constraints: ObservingConstraints
	// Continuous time the observation needs, in milliseconds; absent asks only for the constraints' minimum.
	readonly requestedDurationMs?: number
	// Static catalog filter of the candidates, without paging.
	readonly filter: Omit<SkyCatalogQuery, 'cursor' | 'limit'>
	// Whether the Moon, the planets, and Pluto are candidates too; they are evaluated with the first batch.
	readonly includeBodies: boolean
	// Cursor of the batch, the nextCursor of the previous one; absent for the first.
	readonly cursor?: string
}

// Observable candidate of a discovery, without its display samples.
export interface ObservingCandidate {
	// Target.
	readonly target: ObservingTargetRef
	// Name.
	readonly name: string
	// Object type.
	readonly typeName?: string
	// Broad class, or 'solarSystem' for a major body.
	readonly class: SkyCatalogClass | 'solarSystem'
	// IAU abbreviation of the constellation; absent for bodies.
	readonly constellation?: string
	// Visual magnitude; absent when unknown.
	readonly magnitude?: number
	// Apparent major axis in radians; absent when unknown.
	readonly majorAxis?: number
	// Apparent minor axis in radians; absent when unknown.
	readonly minorAxis?: number
	// Observable or only in shorter windows.
	readonly status: Extract<ObservingStatus, 'observable' | 'limitedDuration'>
	// Why it is only partly observable.
	readonly reasons: readonly ObservingReasonCode[]
	// Best score, 0..100.
	readonly score: number
	// Instant of the best score.
	readonly bestAt: number
	// Windows, chronological.
	readonly windows: readonly ObservingWindow[]
	// Length of the longest window, in milliseconds.
	readonly longestWindowMs: number
	// Total length of the windows, in milliseconds.
	readonly totalUsableMs: number
}

// One batch of a discovery: the observable candidates of the batch, best first, and the coverage so far.
export interface ObservingDiscoveryPage {
	// Observable candidates of this batch, best score first.
	readonly candidates: readonly ObservingCandidate[]
	// Objects evaluated by this batch, observable or not.
	readonly evaluated: number
	// Objects matching the filter over every batch.
	readonly total: number
	// Cursor of the next batch; absent on the last one.
	readonly nextCursor?: string
	// Version of the score model.
	readonly modelVersion: number
	// The night the candidates were evaluated over, without its Moon (sunNight), whose light their windows are drawn on.
	readonly night: AstroWeatherSunNight
}

// Canonical sort key of a target, for deterministic ties: bodies, then catalog objects, then coordinates, then minor
// bodies by SPK-ID.
function targetKey(ref: ObservingTargetRef) {
	switch (ref.kind) {
		case 'body':
			return `0:${ref.code.padStart(4, '0')}`
		case 'catalog':
			return `1:${`${ref.id}`.padStart(12, '0')}`
		case 'coordinates':
			return `2:${ref.name}:${ref.rightAscension}:${ref.declination}`
		case 'minorBody':
			return `3:${ref.spkId.padStart(12, '0')}`
		case 'meteorShower':
			return `4:${ref.id}`
	}
}

// Orders candidates by score, then longest window, then identity.
function compareCandidates(a: ObservingCandidate, b: ObservingCandidate) {
	return b.score - a.score || b.longestWindowMs - a.longestWindowMs || targetKey(a.target).localeCompare(targetKey(b.target))
}

// Candidate of an analysis; undefined when it has no window.
function candidateOf(analysis: TargetAnalysis, details: Pick<ObservingCandidate, 'class' | 'constellation' | 'magnitude' | 'majorAxis' | 'minorAxis'>): ObservingCandidate | undefined {
	if ((analysis.status !== 'observable' && analysis.status !== 'limitedDuration') || !analysis.score) return undefined
	const { target, name, typeName, status, reasons, windows, summary, score } = analysis
	return { target, name, typeName, ...details, status, reasons, score: score.value, bestAt: score.at, windows, longestWindowMs: summary.longestWindowMs, totalUsableMs: summary.totalUsableMs }
}

// Change of a saved plan, published once its transaction committed.
export type ObservingPlanEvent =
	// A plan was created, edited, or duplicated; carries the whole saved plan.
	| { readonly type: 'observingPlan:updated'; readonly plan: ObservingPlan }
	// A plan was deleted.
	| { readonly type: 'observingPlan:removed'; readonly id: string }

// Body of POST /api/observing-planner/plans/:id/duplicate.
export interface ObservingPlanDuplicateRequest {
	// Id of the copy, generated by the tab.
	readonly id: string
	// Name of the copy.
	readonly name: string
}

// Body of POST /api/observing-planner/preview: a plan document, saved or not.
export type ObservingPlanPreviewRequest = Pick<ObservingPlanDocument, 'site' | 'eveningDate' | 'constraints' | 'items'>

// Preview of one item: its analysis with the constraints of its plan and the problems of its schedule.
export interface ObservingPlanItemPreview extends ScheduleItemDiagnostics {
	// Id of the item.
	readonly itemId: string
	// Analysis of the target with the plan's constraints and the item's replacements.
	readonly analysis: TargetAnalysis
}

// Preview of a plan: the night, each item, and the totals. Computed on request, never stored.
export interface ObservingPlanPreview {
	// The night of the plan, without its Moon (sunNight).
	readonly night: AstroWeatherSunNight
	// Stretches where the Sun is below the plan's limit, the scope of the totals.
	readonly scope: readonly TimeSpan[]
	// Items, in the plan's order.
	readonly items: readonly ObservingPlanItemPreview[]
	// Totals of the schedule.
	readonly totals: ScheduleTotals
}

// Body of GET /api/observing-planner/plans.
export interface ObservingPlansSnapshot {
	// Every plan, most recently changed first.
	readonly plans: readonly ObservingPlan[]
}

// Dependencies of the Observing Planner.
export interface ObservingPlannerOptions {
	// The sky catalog.
	readonly catalog: Database
	// Night of a site containing an instant (Astro Weather's local night).
	readonly night: (request: AstroWeatherNightRequest) => AstroWeatherNight
	// Saved plans.
	readonly store: ObservingPlanStore
	// Receives every committed change of a plan.
	readonly listener?: (event: ObservingPlanEvent) => void
	// SBDB lookups of the process, shared with the Sky and Close Approaches.
	readonly minorBodies: Pick<MinorBodies, 'body' | 'cached'>
	// Kernels of the SPICE Kernel Library and the offline switch.
	readonly kernels: { readonly current: () => SpiceKernelSnapshot }
	// Queue of every request of the process to JPL.
	readonly queue: SsdRequestQueue
	// Orbital elements of the minor bodies of the saved plans.
	readonly minorBodyStore: ObservingMinorBodyStore
	// Analysis of a meteor shower observation over a night (MeteorShowersService.plannerAnalysis); without it a meteor shower
	// item is unresolved.
	readonly meteorShowers?: (request: TargetAnalysisRequest & { readonly target: Extract<ObservingTargetRef, { kind: 'meteorShower' }> }) => Promise<TargetAnalysis>
	// Horizons vector-table client; the nebulosa adapter by default.
	readonly vectors?: HorizonsVectors
}

// Listing, analysis, discovery, and saved plans of the Observing Planner, with the in-memory caches of the derived results.
export class ObservingPlannerService {
	readonly #nights = new LruCache<PlanningNight>(NIGHT_CACHE_LIMIT)
	readonly #analyses = new LruCache<TargetAnalysis>(ANALYSIS_CACHE_LIMIT)
	readonly #trajectories: MinorBodyTrajectories

	constructor(readonly options: ObservingPlannerOptions) {
		const { minorBodies, kernels, queue, minorBodyStore, vectors } = options
		this.#trajectories = new MinorBodyTrajectories({ minorBodies, kernels, queue, store: minorBodyStore, vectors })
	}

	// Every saved plan.
	plans(): ObservingPlansSnapshot {
		return { plans: this.options.store.list() }
	}

	// A saved plan; undefined when it does not exist.
	plan(id: string) {
		return this.options.store.get(id)
	}

	// Saves a whole plan when the revision matches, publishing it once committed.
	savePlan(id: string, request: ObservingPlanSaveRequest) {
		return this.#published(this.options.store.save(id, request))
	}

	// Copies a plan under a new id and name, publishing the copy once committed.
	duplicatePlan(id: string, { id: newId, name }: ObservingPlanDuplicateRequest) {
		return this.#published(this.options.store.duplicate(id, newId, name))
	}

	// Deletes a plan when the revision matches, publishing the removal once committed.
	removePlan(id: string, revision: number) {
		const outcome = this.options.store.remove(id, revision)

		if (outcome.status === 'removed') {
			this.#reconcileMinorBodies()
			this.options.listener?.({ type: 'observingPlan:removed', id })
		}

		return outcome
	}

	// Reads the orbital elements of a minor body again from SBDB and saves them, so later analyses use them; the plans
	// naming it are not changed. Refused while the ephemeris sources are offline, which forbids asking JPL; notFound when
	// SBDB does not know the body. Rejects with SbdbUnavailableError when SBDB times out, cannot be reached, or the JPL
	// queue refuses the request.
	async refreshMinorBody(spkId: string, signal?: AbortSignal): Promise<{ readonly status: 'refreshed'; readonly refresh: ObservingMinorBodyRefresh } | { readonly status: 'offline' | 'notFound' }> {
		if (this.options.kernels.current().offline) return { status: 'offline' }
		const resolved = await this.options.minorBodies.body(spkId, signal, true)
		if (!resolved) return { status: 'notFound' }
		this.options.minorBodyStore.put(resolved)
		return { status: 'refreshed', refresh: { body: resolved.body, orbitEpoch: resolved.elements?.epoch, fetchedAt: resolved.fetchedAt } }
	}

	// Saves the elements SBDB answered for the minor bodies the plans name, and forgets those no plan names any more.
	#reconcileMinorBodies() {
		this.options.minorBodyStore.reconcile((spkId) => this.options.minorBodies.cached(spkId))
	}

	// Analyzes every item of a plan with the constraints of the plan and diagnoses the schedule; nothing is stored. Minor
	// bodies are prepared one after the other; an item without a trajectory is diagnosed as such and the others go on.
	async preview({ site, eveningDate, constraints, items }: ObservingPlanPreviewRequest, signal?: AbortSignal): Promise<ObservingPlanPreview> {
		const night = this.planningNight(site, eveningDate)
		const analyses: TargetAnalysis[] = []
		for (const item of items) analyses.push(await this.analyze({ target: item.target, site, eveningDate, constraints, requestedDurationMs: item.requestedDurationMs }, signal))
		const scope = night.sunWindows(constraints.maximumSunAltitude)
		const entries = items.map((item, i) => ({ id: item.id, requestedDurationMs: item.requestedDurationMs, scheduledStartAt: item.scheduledStartAt, status: analyses[i].status, windows: analyses[i].windows }))
		const { items: diagnostics, totals } = diagnoseSchedule(entries, night.night.sun, scope)
		return { night: sunNight(night.night), scope, items: items.map((item, i) => ({ itemId: item.id, analysis: analyses[i], ...diagnostics.get(item.id)! })), totals }
	}

	// Publishes a saved plan, after saving the elements of the minor bodies it names.
	#published(outcome: ObservingPlanOutcome) {
		if (outcome.status === 'saved') {
			this.#reconcileMinorBodies()
			this.options.listener?.({ type: 'observingPlan:updated', plan: outcome.plan })
		}

		return outcome
	}

	// Lists the catalog.
	catalog(query: SkyCatalogQuery) {
		return queryCatalog(this.options.catalog, query)
	}

	// Night of a site whose evening falls on a civil date, shared by every analysis of it over one kernel generation.
	planningNight(site: PlanningSite, eveningDate: string) {
		const snapshot = this.options.kernels.current()
		const key = `${site.latitude}|${site.longitude}|${site.elevation}|${site.timeZone}|${eveningDate}|${snapshot.generation}|${horizonKey(site)}`
		let night = this.#nights.get(key)

		if (!night) {
			night = new PlanningNight(site, resolveNight(this.options.night, site, eveningDate), snapshot)
			this.#nights.set(key, night)
		}

		return night
	}

	// Analyzes one target over a night; an unknown catalog id or SPK-ID is unresolved, and a minor body no source covers
	// over the night is ephemerisUnavailable, never an error. A minor body is first prepared from its ephemeris source,
	// which may ask JPL; its analysis is cached with the identity of that source, so a new kernel set, offline switch, or orbit
	// solution analyzes it again. Rejects only when `signal` aborts.
	async analyze(request: TargetAnalysisRequest, signal?: AbortSignal): Promise<TargetAnalysis> {
		const { target, site, eveningDate, constraints, requestedDurationMs } = request
		if (target.kind === 'meteorShower') return this.options.meteorShowers ? this.options.meteorShowers({ ...request, target }) : unresolvedAnalysis(this.planningNight(site, eveningDate), target, constraints, requestedDurationMs)
		if (target.kind !== 'minorBody') return this.#analyzeLocal({ ...request, target })

		const night = this.planningNight(site, eveningDate)
		const preparation = await this.#trajectories.prepare(target, night, signal)
		if (preparation.kind === 'unresolved') return unresolvedAnalysis(night, target, constraints, requestedDurationMs)
		if (preparation.kind === 'unavailable') return ephemerisUnavailableAnalysis(night, target, preparation.reason, constraints, requestedDurationMs, preparation.name, preparation.typeName)

		const key = JSON.stringify([OBSERVING_SCORE_MODEL_VERSION, target, night.key, constraints, requestedDurationMs, preparation.revision])
		const cached = this.#analyses.get(key)
		if (cached) return cached

		const analysis = analyzeTarget(night, { ...preparation.target, ref: target }, constraints, requestedDurationMs)
		this.#analyses.set(key, analysis)
		return analysis
	}

	// Analyzes a target computed locally (a catalog object, a major body, or coordinates) over a night, synchronously.
	#analyzeLocal({ target, site, eveningDate, constraints, requestedDurationMs }: TargetAnalysisRequest & { readonly target: Exclude<ObservingTargetRef, { kind: 'minorBody' | 'meteorShower' }> }): TargetAnalysis {
		const night = this.planningNight(site, eveningDate)
		const key = JSON.stringify([OBSERVING_SCORE_MODEL_VERSION, target, night.key, constraints, requestedDurationMs])
		const cached = this.#analyses.get(key)
		if (cached) return cached

		const resolved = resolveTarget(this.options.catalog, night, target)
		const analysis = resolved ? analyzeTarget(night, resolved, constraints, requestedDurationMs) : unresolvedAnalysis(night, target, constraints, requestedDurationMs)
		this.#analyses.set(key, analysis)
		return analysis
	}

	// Evaluates the next batch of candidates matching a filter over a night and returns the observable ones, best first.
	// A fixed target whose meridian altitude stays under the minimum is rejected without a search. Stops with the
	// signal's reason as soon as it is aborted, yielding to the event loop between candidates.
	async discover(request: ObservingDiscoveryRequest, signal?: AbortSignal): Promise<ObservingDiscoveryPage> {
		const { site, eveningDate, constraints, requestedDurationMs, filter, includeBodies, cursor } = request
		const night = this.planningNight(site, eveningDate)
		const page = queryCatalog(this.options.catalog, { ...filter, cursor, limit: DISCOVERY_BATCH })
		const bodies = includeBodies ? PLANNING_BODY_CODES : []
		const candidates: ObservingCandidate[] = []
		const latitude = night.location.latitude
		let evaluated = 0

		const evaluate = async (target: Exclude<ObservingTargetRef, { kind: 'minorBody' | 'meteorShower' }>, details: Pick<ObservingCandidate, 'class' | 'constellation' | 'magnitude' | 'majorAxis' | 'minorAxis'>) => {
			if (++evaluated % DISCOVERY_YIELD_EVERY === 0) await yieldToEventLoop()
			signal?.throwIfAborted()
			const candidate = candidateOf(this.#analyzeLocal({ target, site, eveningDate, constraints, requestedDurationMs }), details)
			if (candidate) candidates.push(candidate)
		}

		if (!cursor) for (const code of bodies) await evaluate({ kind: 'body', code }, { class: 'solarSystem' })

		for (const entry of page.entries) {
			if (altitudeAtTransit(latitude, entry.declination) < constraints.minimumAltitude - TRANSIT_PRECHECK_MARGIN) {
				evaluated++
				continue
			}

			await evaluate(entry.ref, { class: entry.class, constellation: entry.constellation, magnitude: entry.magnitude, majorAxis: entry.majorAxis, minorAxis: entry.minorAxis })
		}

		return { candidates: candidates.sort(compareCandidates), evaluated, total: page.total + bodies.length, nextCursor: page.nextCursor, modelVersion: OBSERVING_SCORE_MODEL_VERSION, night: sunNight(night.night) }
	}
}

// Reads an optional number of a query parameter.
function numberParam(params: URLSearchParams, name: string) {
	const value = params.get(name)
	return value ? +value : undefined
}

// Reads the catalog query of GET /api/observing-planner/catalog: text, classes (comma-separated), constellation,
// minimumMagnitude, maximumMagnitude, includeUnknownMagnitude ('false' leaves them out), minimumSize and maximumSize
// (radians), cursor, and limit.
function catalogQuery(params: URLSearchParams): SkyCatalogQuery {
	const classes = params.get('classes')
	return {
		text: params.get('text') ?? undefined,
		classes: classes ? (classes.split(',') as SkyCatalogClass[]) : undefined,
		constellation: params.get('constellation') ?? undefined,
		minimumMagnitude: numberParam(params, 'minimumMagnitude'),
		maximumMagnitude: numberParam(params, 'maximumMagnitude'),
		includeUnknownMagnitude: params.get('includeUnknownMagnitude') !== 'false',
		minimumSize: numberParam(params, 'minimumSize'),
		maximumSize: numberParam(params, 'maximumSize'),
		cursor: params.get('cursor') ?? undefined,
		limit: numberParam(params, 'limit'),
	}
}

// Defaults and limits the client builds its constraints from.
export interface ObservingPlannerPresets {
	// Default constraints of each mode.
	readonly presets: Readonly<Record<ObservingMode, ObservingConstraints>>
	// Shortest continuous duration a window may require, in milliseconds.
	readonly minimumContinuousMs: number
	// Version of the score model.
	readonly modelVersion: number
}

// Answers a write of a plan: the saved plan, 409 conflict with the current plan, or 404.
function planResponse(outcome: ObservingPlanOutcome): Response {
	if (outcome.status === 'saved') return Response.json(outcome.plan)
	if (outcome.status === 'conflict') return errorResponse('The plan was changed by another tab', 409, 'conflict' satisfies ObservingPlannerErrorCode, { plan: outcome.current })
	return errorResponse('Observing plan not found', 404, 'notFound' satisfies ObservingPlannerErrorCode)
}

// Routes of the Observing Planner.
export function createObservingPlannerRoutes(service: ObservingPlannerService) {
	return {
		'/api/observing-planner/plans': {
			// Every saved plan (ObservingPlansSnapshot).
			GET: () => Response.json(service.plans()),
		},
		'/api/observing-planner/plans/:id': {
			// A saved plan (ObservingPlan); 404 notFound.
			GET: (req) => {
				const plan = service.plan(req.params.id)
				return plan ? Response.json(plan) : errorResponse('Observing plan not found', 404, 'notFound' satisfies ObservingPlannerErrorCode)
			},
			// Saves the whole plan of the body (ObservingPlanSaveRequest, revision 0 creating it); 409 conflict with the
			// current plan (null when it was deleted) when another revision was saved since.
			PUT: async (req) => planResponse(service.savePlan(req.params.id, (await req.json()) as ObservingPlanSaveRequest)),
			// Deletes the plan of ?revision; 409 conflict with the current plan when another revision was saved since; 404.
			DELETE: (req) => {
				const outcome = service.removePlan(req.params.id, +new URL(req.url).searchParams.get('revision')!)
				if (outcome.status === 'removed') return new Response(undefined, { status: 204 })
				return planResponse(outcome)
			},
		},
		'/api/observing-planner/plans/:id/duplicate': {
			// Copies the plan under the id and name of the body (ObservingPlanDuplicateRequest); 404 when it does not exist.
			POST: async (req) => planResponse(service.duplicatePlan(req.params.id, (await req.json()) as ObservingPlanDuplicateRequest)),
		},
		'/api/observing-planner/preview': {
			// Analysis and schedule diagnostics of the plan document of the body (ObservingPlanPreviewRequest); a request that
			// left stops preparing its minor bodies and is not answered.
			POST: async (req) => Response.json((await service.preview((await req.json()) as ObservingPlanPreviewRequest, req.signal)) satisfies ObservingPlanPreview),
		},
		'/api/observing-planner/presets': {
			// Defaults and limits of the constraints (ObservingPlannerPresets).
			GET: () => Response.json({ presets: OBSERVING_PRESETS, minimumContinuousMs: MINIMUM_CONTINUOUS_MS, modelVersion: OBSERVING_SCORE_MODEL_VERSION } satisfies ObservingPlannerPresets),
		},
		'/api/observing-planner/catalog': {
			// One page of the catalog listing (SkyCatalogPage).
			GET: (req) => Response.json(service.catalog(catalogQuery(new URL(req.url).searchParams))),
		},
		'/api/observing-planner/analyze': {
			// Analysis of one target over a night (TargetAnalysis) for the body (TargetAnalysisRequest); a minor body without a
			// trajectory is answered with its status, never an error. A request that left is not answered.
			POST: async (req) => Response.json((await service.analyze((await req.json()) as TargetAnalysisRequest, req.signal)) satisfies TargetAnalysis),
		},
		'/api/observing-planner/minor-bodies/:spkId/refresh': {
			// Reads the orbital elements of a minor body again from SBDB and saves them (ObservingMinorBodyRefresh); 404
			// notFound, 503 offline when the ephemeris sources are offline, 503 serviceUnavailable when SBDB is unavailable.
			POST: async (req) => {
				try {
					const outcome = await service.refreshMinorBody(req.params.spkId, req.signal)
					if (outcome.status === 'refreshed') return Response.json(outcome.refresh satisfies ObservingMinorBodyRefresh)
					if (outcome.status === 'offline') return errorResponse('The ephemeris sources are offline, so JPL is not asked', 503, 'offline' satisfies ObservingPlannerErrorCode)
					return errorResponse('SBDB does not know this minor body', 404, 'notFound' satisfies ObservingPlannerErrorCode)
				} catch (error) {
					if (error instanceof SbdbUnavailableError) return errorResponse(error.message, 503, 'serviceUnavailable' satisfies ObservingPlannerErrorCode)
					throw error
				}
			},
		},
		'/api/observing-planner/discover': {
			// Next batch of a discovery (ObservingDiscoveryPage) for the body (ObservingDiscoveryRequest); a request that left
			// stops the batch and is not answered.
			POST: async (req) => Response.json((await service.discover((await req.json()) as ObservingDiscoveryRequest, req.signal)) satisfies ObservingDiscoveryPage),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
