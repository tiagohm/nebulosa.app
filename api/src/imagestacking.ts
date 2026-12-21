import { mkdir, rename, rm, stat, statfs } from 'fs/promises'
import { basename, join, relative } from 'path'
import type { Writable } from 'nebulosa/src/core/types'
import { type ChannelMixIssueCode, validateChannelMix } from 'nebulosa/src/imaging/processing/channel.composition'
import { composeRegistrationTransforms } from 'nebulosa/src/imaging/processing/registration'
import { frameWeight } from 'nebulosa/src/imaging/processing/stacking.combination'
import type { SubframeQualityMetrics } from 'nebulosa/src/imaging/processing/subframe.selector'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'
import type { CalibrationMasterDetail, ResolvePreview } from './calibrationlibrary'
import { fileDigest } from './calibrationlibrary.analysis'
import { angleSeparation, type CalibrationKind, type CalibrationTarget, type HeaderMetadata, type MasterReference, ROTATOR_ANGLE_TOLERANCE, stableId } from './calibrationlibrary.compatibility'
import { fileIdentity, type FileInspection, inspectFile, scanDirectory } from './calibrationlibrary.sources'
import { MAX_PAGE_SIZE, type Page, type ProductStatus, type SourceFormat, type SourceStatus } from './calibrationlibrary.store'
import { errorResponse } from './http'
import { ANALYSIS_VERSION, type AnalysisCalibration, type AnalysisFrame, type FrameAnalyzer, REFERENCE_MIN_STARS, type RegistrationFrame, type RegistrationGroup, StackingAnalyzer } from './imagestacking.analysis'
import { COMPOSITION_MEMORY_BUDGET, COMPOSITION_VERSION, type CompositionInput, type FrameCompositor, PREVIEW_SIZE, StackingCompositor } from './imagestacking.composition'
import { DEFAULT_STACK_MEMORY_BUDGET, type FrameIntegrator, INTEGRATION_VERSION, type IntegrationFrame, type IntegrationPlan, integrationPlan, type IntegrationWorkerRequest, productHeader, StackingIntegrator, type StagedProduct } from './imagestacking.integration'
import { appliesRelativeSelection, hasRelativeSelection, type StackingGroupMedians, type StackingRejectionReason, stackingGroupMedians, stackingRejectionReasons } from './imagestacking.selection'
import { cohortKeyOf, filterKeyOf, isWithin, lightRoleOf, type StackingRole, stackingSourceId } from './imagestacking.sources'
import {
	COMPOSITE_FILE,
	DEFAULT_STACKING_RECIPE,
	DEFAULT_STACKING_SETTINGS,
	type ImageStackingStore,
	PRODUCT_COVERAGE_FILE,
	type StackingComposite,
	type StackingComposition,
	PRODUCT_MASTER_FILE,
	type StackingCalibration,
	type StackingProduct,
	type StackingProductSource,
	type StackingRecipe,
	type StackingCohortDecision,
	type StackingFrameAnalysis,
	type StackingProject,
	type StackingProjectAnalysis,
	type StackingSettings,
	type StackingSource,
	type StackingSourceFacts,
	type StackingSourceFilter,
	type StackingSourceSummary,
	stackingSourceSummary,
} from './imagestacking.store'
import { errorCode } from './util'

// Image Stacking: projects of light frames saved on the server, grouped by the filter their headers write, for
// integration and color composition. It needs no connection, claims no device, and takes no part in OperationRegistry.
// Frames enter a project only through an import an operator reviewed: a cancellable scan of headers that never reads
// pixels, never writes a file, and never infers anything from a name. A header without a role leaves a frame
// unclassified until an operator declares it a light. A filter is the name its header writes, trimmed and never
// classified, so names spelled differently are different filters; a frame whose header names none belongs to None,
// whose filter an operator may still declare. Lights of a filter that share their acquisition settings form a cohort,
// which is calibrated with the masters of the Calibration Library an operator chose among those matching its settings, or
// not calibrated while none is chosen. An analysis measures every frame calibrated as it will be stacked and registers the stars of each group
// onto its reference and each group reference onto the project reference; a measurement stays valid while its file and the pins of its cohort do. Validation lists what
// blocks a stack, what an operator must accept, and what is only worth knowing. A run integrates every filter group that
// nothing blocks into an immutable linear master on the project grid, published one group at a time as it ends, so a
// cancelled run keeps what it published, and reuses a published master whose inputs are the same. Projects, frames,
// decisions, measurements, runs, and products are rows of the operational database; products are directories of
// products/. A composition mixes masters of one grid into a linear color composite without reading a light frame; a
// master stays while a composite reads it. Jobs live in memory and end with the process.

// Default page size of the lists.
const DEFAULT_PAGE_SIZE = 50

// Files checked at once when comparing the frames with the disk.
const REFRESH_CONCURRENCY = 32

// Ended jobs kept in memory, the latest first.
const KEPT_JOBS = 50

// Files found between two progress events of a scan.
const PROGRESS_STEP = 100

// Shortest time between two progress events of a long step (rows of a strip, frames registered), in milliseconds; a
// change of phase and the last step are always published.
const PROGRESS_INTERVAL = 250

// Returns a gate that lets a progress step through at most every PROGRESS_INTERVAL milliseconds, or when `force` says so.
function progressGate() {
	let last = 0

	return (force: boolean) => {
		const now = performance.now()
		if (!force && now - last < PROGRESS_INTERVAL) return false
		last = now
		return true
	}
}

// Bytes of memory a stack needs per pixel of the project grid and channel: the source frame, its calibration masters, the
// warped frame, its validity, and the normalization reference, in single precision. A planning estimate, not a bound.
const STACK_BYTES_PER_PIXEL = 26

// Kinds of master a light is calibrated with.
const LIGHT_MASTER_KINDS = ['dark', 'flat', 'bias'] as const satisfies readonly CalibrationKind[]

// Kind of master a light is calibrated with.
export type LightMasterKind = (typeof LIGHT_MASTER_KINDS)[number]

// What Image Stacking reads of the Calibration Library: matching, chosen masters, and leases while a job reads them.
export interface StackingMasters {
	// Lists the masters that match a target.
	readonly resolvePreview: (target: CalibrationTarget) => Promise<ResolvePreview>
	// Returns the file of a chosen master while its content is the one chosen.
	readonly pinnedMaster: (reference: MasterReference) => Promise<Pick<CalibrationMasterDetail, 'path' | 'units' | 'fullScaleDn'> | undefined>
	// Holds masters while a job reads them; returns the release.
	readonly lease: (references: readonly Pick<MasterReference, 'masterId'>[]) => () => void
}

// What Image Stacking reads of the captured frames: the equipment of the camera the capture that saved a file
// recorded, or undefined when no capture of this server recorded one at that path.
export interface StackingCaptures {
	readonly cameraOfPath: (path: string) => string | undefined
}

// Captured frames that name no camera, for tests and services composed without the capture frame registry.
const NO_CAPTURED_CAMERAS: StackingCaptures = { cameraOfPath: () => undefined }

// Stable code of a failed request.
export type ImageStackingErrorCode = 'notFound' | 'conflict' | 'jobConflict' | 'managedPath' | 'verifiedMetadata' | 'masterUnavailable' | 'incompatibleMaster' | 'notReady' | 'insufficientMemory' | 'insufficientSpace' | 'productInUse' | 'superseded' | 'processingFailed'

// Failure of a request, with its status and stable code.
class StackingError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly code: ImageStackingErrorCode,
	) {
		super(message)
	}
}

// What a project holds, by counts; its analysis comes only with its detail.
export interface StackingProjectSummary extends Omit<StackingProject, 'analysis'> {
	// Frames, lights among them, and frames waiting for a role.
	readonly frames: number
	readonly lights: number
	readonly unclassified: number
	// Frames left out by an operator, and frames whose file is missing, changed, or unreadable.
	readonly excluded: number
	readonly unavailable: number
	// Filter groups, None among them.
	readonly filters: number
	// Exposure of the included lights whose file is available, in seconds.
	readonly exposure: number
	// Targets their headers name, by name; more than one asks the operator to check the project.
	readonly objects: readonly string[]
}

// Lights of one filter in a project.
export interface StackingFilterGroup {
	// The filter: the name the headers write, trimmed, or NO_FILTER for the lights whose headers name none.
	readonly key: string
	// Lights, those included with an available file, and those whose file is not available.
	readonly frames: number
	readonly usable: number
	readonly unavailable: number
	// Exposure of the usable lights, in seconds.
	readonly exposure: number
	// Distinct acquisition settings among the usable lights.
	readonly cohorts: number
	// Targets their headers name.
	readonly objects: readonly string[]
}

// A project with the outcome of its latest registration.
export interface StackingProjectDetail extends StackingProjectSummary {
	readonly analysis?: StackingProjectAnalysis
}

// A master of the library that matches a cohort and can be chosen for it.
export interface StackingMasterCandidate {
	// Role.
	readonly kind: LightMasterKind
	// Id of the master, incremental and never reused.
	readonly masterId: number
	// SHA-256 of its file, which a choice holds.
	readonly digest: string
	// State in the library.
	readonly status: ProductStatus
	// Frames it integrated.
	readonly frames: number
	// When it was published, Unix milliseconds.
	readonly createdAt: number
}

// Usable lights of one filter group that share their acquisition settings, with what calibrates them.
export interface StackingCohort extends StackingCohortDecision {
	// Included lights with an available file.
	readonly frames: number
	// Name of the camera its headers give, shown and never compared.
	readonly cameraName?: string
	// Camera equipment the captures that saved its lights recorded, which every one of them shares; absent
	// for lights no capture of this server recorded with a camera, whose camera an operator declares (cameraId).
	readonly capturedCameraId?: string
	// What masters are matched against: its camera (the captured one, else the declared one), the geometry and settings of
	// its first frame, its exposure, the median of its sensor temperatures, and its most frequent filter name. Its camera is
	// absent while it is not known, when no master can be listed.
	readonly target: CohortTarget
	// Masters of the library that match it, newest first; only these can be chosen.
	readonly candidates: readonly StackingMasterCandidate[]
}

// Calibration target of a cohort, whose camera equipment is absent while nobody knows it.
export type CohortTarget = Omit<CalibrationTarget, 'cameraId'> & { readonly cameraId?: string }

// Change of a cohort by an operator: the camera of its lights, or the masters chosen.
export interface StackingCohortPatch {
	// Camera equipment an operator declares for lights that name none, which drops the masters chosen for
	// another one; null forgets it. Absent leaves it.
	readonly cameraId?: string | null
	// Masters chosen, which replace the previous choice; each must be a candidate of the cohort, and a bias is dropped with
	// a dark, which already holds it. Absent leaves them.
	readonly calibration?: StackingCalibration
}

// How much a finding stops:
// - blocker: nothing can be stacked until it is solved.
// - review: an operator must accept it.
// - warning: worth knowing; frames it names stay out of the stack.
export type StackingFindingSeverity = 'blocker' | 'review' | 'warning'

// Stable code of a finding.
export type StackingFindingCode = 'noLights' | 'multipleTargets' | 'multipleSetups' | 'unknownCamera' | 'partialCalibration' | 'flatWithoutPedestal' | 'masterUnavailable' | 'masterIncompatible' | 'analysisStale' | 'measurementFailed' | 'registrationFailed' | 'belowThresholds' | 'relativeSelectionSkipped'

// One thing validation found.
export interface StackingFinding {
	readonly severity: StackingFindingSeverity
	readonly code: StackingFindingCode
	// What to do about it, in words.
	readonly message: string
	// Filter group and cohort it concerns.
	readonly groupKey?: string
	readonly cohortId?: string
	// Frames it concerns.
	readonly sourceIds?: readonly string[]
}

// What validation found, and what a stack would cost.
export interface StackingValidation {
	readonly findings: readonly StackingFinding[]
	// Whether nothing blocks a stack.
	readonly ready: boolean
	// Samples of the largest frame (width × height × channels), and the memory a stack is estimated to need, in bytes.
	readonly samples: number
	readonly memoryBytes: number
}

// A frame in a list, with what the latest analysis says of it now.
export interface StackingFrameSummary extends StackingSourceSummary {
	// Whether its measurement no longer describes its file or the calibration of its cohort.
	readonly stale?: boolean
	// Quality thresholds of the project it fails, absolute and relative to its filter group.
	readonly rejected?: readonly StackingRejectionReason[]
}

// State of a job:
// - scanning: reading headers.
// - analyzing: measuring and registering frames.
// - integrating: integrating and publishing filter groups.
// - composing: composing and publishing a composite.
// - completed: did what it could; an import waits for its review.
// - failed, cancelled: ended early; an analysis keeps what it measured, and a run what it published.
export type StackingJobState = 'scanning' | 'analyzing' | 'integrating' | 'composing' | 'completed' | 'failed' | 'cancelled'

// States of a job still working.
const ACTIVE_JOB_STATES: ReadonlySet<StackingJobState> = new Set(['scanning', 'analyzing', 'integrating', 'composing'])

// Stable code of a problem of a composition.
export type StackingCompositionIssueCode = ChannelMixIssueCode | 'unknownProduct' | 'otherGrid' | 'productUnavailable' | 'productStale' | 'invalidLuminance'

// A problem of a composition: a blocker stops it, a warning is worth knowing.
export interface StackingCompositionIssue {
	readonly severity: 'blocker' | 'warning'
	readonly code: StackingCompositionIssueCode
	readonly message: string
}

// What a composition would do.
export interface StackingCompositionValidation {
	readonly issues: readonly StackingCompositionIssue[]
	// Whether nothing blocks it.
	readonly ready: boolean
	// Identity of its inputs, and a published composite with the same one, reused instead of composed again.
	readonly fingerprint: string
	readonly reusedCompositeId?: string
}

// State of a composite now: as a product, stale while a master it mixes is stale.
export interface StackingCompositeSummary extends StackingComposite {
	readonly status: StackingProductStatus
	readonly staleReasons?: readonly string[]
}

// A composite with the path of its file, to open it in Images.
export interface StackingCompositeDetail extends StackingCompositeSummary {
	readonly path: string
}

// Request of a run.
export interface StackingRunRequest {
	// Key of the request, so sending it again answers the same job instead of starting another while this process keeps it.
	readonly token: string
	// Changes to the default recipe.
	readonly recipe?: Partial<StackingRecipe>
	// Keys of the filter groups to integrate; every group nothing blocks when absent.
	readonly groups?: readonly string[]
	// Memory of the integration, in bytes; 2 GiB when absent.
	readonly memoryBudget?: number
}

// What a run of one filter group would do.
export interface StackingPreflightGroup {
	readonly groupKey: string
	readonly name: string
	// Frames it integrates, and their exposure, in seconds.
	readonly frames: number
	readonly exposure: number
	// Published master with the same inputs, reused instead of integrated.
	readonly reusedProductId?: string
	// How it integrates within the memory budget.
	readonly plan: IntegrationPlan
}

// What a run would do, and what stops it.
export interface StackingPreflight {
	readonly recipe: StackingRecipe
	// Memory of the integration and free space of the staging disk, in bytes.
	readonly memoryBudget: number
	readonly freeBytes: number
	readonly groups: readonly StackingPreflightGroup[]
	// Why it cannot start, in words; empty when it can.
	readonly problems: readonly string[]
}

// State of a product now:
// - ready: its files and inputs are what it integrated.
// - stale: a frame or a chosen master changed or went away since; the file is still the one published.
// - unavailable: its file is missing or of another size.
export type StackingProductStatus = 'ready' | 'stale' | 'unavailable'

// A product with its state.
export interface StackingProductSummary extends StackingProduct {
	readonly status: StackingProductStatus
	// Why it is stale.
	readonly staleReasons?: readonly string[]
}

// A product with what is only for one who asks: the paths of its files, to open them in Images, and its frames.
export interface StackingProductDetail extends StackingProductSummary {
	readonly path: string
	readonly coveragePath: string
	readonly sources: readonly StackingProductSource[]
}

// How a run integrates one filter group, with what its publication checks again.
interface GroupPlan extends StackingPreflightGroup {
	readonly frames: number
	// Frames in integration order, the reference of the group first, with the sources a product records.
	readonly integration: readonly IntegrationFrame[]
	readonly sources: readonly StackingProductSource[]
	// Header of the master and identity of its inputs.
	readonly header: IntegrationWorkerRequest['groups'][number]['header']
	readonly fingerprint: string
	// Calibration of each cohort integrated, by cohort id.
	readonly calibration: Readonly<Record<string, StackingCalibration>>
}

// Plan of a run: the preflight with what starting it needs.
interface RunPlan extends StackingPreflight {
	readonly groups: readonly GroupPlan[]
	// Project grid, in pixels, and its reference frame.
	readonly width: number
	readonly height: number
	readonly referenceSourceId: string
	// Masters of each cohort integrated, by cohort id.
	readonly calibrations: Readonly<Record<string, AnalysisCalibration>>
	// Code of the first problem.
	readonly code?: ImageStackingErrorCode
}

// What lists and events show of a job: no paths.
export interface StackingJobSummary {
	readonly jobId: string
	// Project it works for.
	readonly projectId: string
	// What it does.
	readonly type: 'import' | 'analysis' | 'integration' | 'composition'
	readonly state: StackingJobState
	// When it was requested, and last changed, Unix milliseconds (UTC).
	readonly createdAt: number
	readonly updatedAt: number
	// Files found, or frames to measure, and their total size, in bytes.
	readonly found: number
	readonly bytes: number
	// Frames an analysis measured or a run read so far, and those an analysis could not measure.
	readonly measured?: number
	readonly failures?: number
	// Frames an analysis registered so far, of the total it registers.
	readonly registered?: number
	readonly registrationTotal?: number
	// Name of the filter group a run integrates, the rows it or a composition combined of the total, and the masters it
	// published.
	readonly group?: string
	readonly rowsCombined?: number
	readonly rowsTotal?: number
	readonly published?: number
	// Recipe a run integrates with and its memory budget, in bytes, so every tab shows what the run works with.
	readonly recipe?: StackingRecipe
	readonly memoryBudget?: number
	// Whether the limit on files stopped a scan.
	readonly truncated: boolean
	// Frames that entered the project once committed.
	readonly committed?: number
	// Candidates of a completed import that a commit adds: lights, and files whose header names no role.
	readonly lights?: number
	readonly unclassified?: number
	// Why it failed, with a stable code.
	readonly error?: string
	readonly code?: ImageStackingErrorCode
}

// File an import found, for review. Paths are shown because the operator chose where to look.
export interface StackingImportCandidate {
	// Absolute path, and its name under the chosen directory.
	readonly path: string
	readonly name: string
	// Size, in bytes, and modification time, Unix milliseconds.
	readonly bytes: number
	readonly mtimeMillis: number
	// Format, when its header was read.
	readonly format?: SourceFormat
	// Role its header gives it in a project.
	readonly role?: StackingRole
	// Why it cannot join a project.
	readonly rejected?: string
	// Filter, target, and start of its exposure, as its header says.
	readonly filter?: string
	readonly object?: string
	readonly observedAt?: number
	// What is known about it.
	readonly metadata?: HeaderMetadata
	// What should be said about it.
	readonly warnings: readonly string[]
	// Why its header could not be read.
	readonly error?: string
	// Whether the project already holds this file.
	readonly known: boolean
}

// Everything a tab needs to mirror Image Stacking, with no paths.
export interface ImageStackingSnapshot {
	// Id of this process; a new one invalidates everything a tab holds.
	readonly epoch: string
	// Monotonic change counter of this process.
	readonly revision: number
	// Every project, the latest changed first.
	readonly projects: readonly StackingProjectSummary[]
	// Jobs still working, and the latest ended ones.
	readonly jobs: readonly StackingJobSummary[]
}

// Event of Image Stacking.
export type ImageStackingEvent =
	// A project or its frames changed.
	| { readonly type: 'imageStacking:changed'; readonly revision: number; readonly snapshot: ImageStackingSnapshot }
	// A job changed.
	| { readonly type: 'imageStacking:jobUpdated'; readonly epoch: string; readonly revision: number; readonly job: StackingJobSummary }

// Request of an import.
export interface StackingImportRequest {
	// Directories and files of the server to look at.
	readonly paths: readonly string[]
	// Whether directories are entered recursively; true by default.
	readonly recursive?: boolean
}

// Review of an import.
export interface StackingImportCommit {
	// Candidates to add; every usable one when absent.
	readonly paths?: readonly string[]
	// Candidates left out of those added.
	readonly skipped?: readonly string[]
	// Paths of the unclassified candidates an operator declares lights.
	readonly lights?: readonly string[]
}

// Change of a frame by an operator.
export interface StackingSourcePatch {
	// Leaves it out of stacks when true, or includes it again when false.
	readonly excluded?: boolean
	// Declares an unclassified frame a light.
	readonly light?: true
	// Declares the filter of a frame whose header names none.
	readonly filter?: string
}

// A frame with what is only for one who asks: its path, for opening it in Images.
export interface StackingSourceDetail extends StackingSourceSummary {
	readonly path: string
}

// Job of this process, with what only the review of an import reads, and the key a run was requested with.
interface StackingJob extends StackingJobSummary {
	// Files an import found, with their identities, until committed.
	readonly candidates?: readonly (StackingImportCandidate & { readonly identity: string })[]
	// Key of the request of a run, so a repeated request answers the same job while this process keeps it.
	readonly token?: string
}

// Usable lights of a cohort, with what an operator decided about it.
interface CohortFrames {
	readonly cohortId: string
	readonly groupKey: string
	readonly cohortKey: string
	readonly sources: readonly StackingSource[]
}

// A cohort with its usable lights.
type CohortState = StackingCohort & { readonly sources: readonly StackingSource[] }

// Returns whether a candidate of an import can enter its project: read, a light or unclassified, and not already in it.
function isAddable(candidate: StackingImportCandidate): candidate is StackingImportCandidate & Required<Pick<StackingImportCandidate, 'role' | 'metadata' | 'format'>> {
	return candidate.error === undefined && candidate.rejected === undefined && candidate.role !== undefined && candidate.metadata !== undefined && candidate.format !== undefined && !candidate.known
}

// Returns what lists and events show of a job.
function jobSummary({ candidates: _, token: __, ...summary }: StackingJob): StackingJobSummary {
	return summary
}

// Returns the id of a cohort of a project from its filter group and acquisition settings.
export function cohortIdOf(groupKey: string, cohortKey: string) {
	return stableId(`${groupKey}|${cohortKey}`)
}

// Returns the identity of what a measurement of a frame depends on: the measurement version, the file by size and
// modification time, and the masters chosen for its cohort.
export function analysisFingerprint(source: Pick<StackingSource, 'bytes' | 'mtimeMillis'>, calibration: StackingCalibration | undefined) {
	const pins = LIGHT_MASTER_KINDS.map((kind) => (calibration?.[kind] ? `${calibration[kind].masterId}:${calibration[kind].digest}` : ''))
	return stableId(`${ANALYSIS_VERSION}|${source.bytes}|${source.mtimeMillis}|${pins.join('|')}`)
}

// Returns what masters of a cohort taken by the equipment of the camera cameraId (undefined while unknown) are
// matched against.
function cohortTarget(sources: readonly StackingSource[], cameraId: string | undefined): CohortTarget {
	const { metadata } = sources[0]
	const temperatures = sources.flatMap((source) => source.metadata.setTemperature.value ?? source.metadata.sensorTemperature.value ?? []).sort((a, b) => a - b)
	const filter = mostFrequent(sources.flatMap((source) => source.metadata.filter.value ?? []))
	const exposure = metadata.exposure.value
	// The rotator angle of the cohort, when every light records one within the tolerance of the first; otherwise unknown.
	const angles = sources.map((source) => source.metadata.rotatorAngle.value)
	const angle = angles[0] !== undefined && angles.every((other) => other !== undefined && angleSeparation(other, angles[0]!) <= ROTATOR_ANGLE_TOLERANCE) ? angles[0] : undefined

	return {
		...(cameraId !== undefined && { cameraId }),
		width: metadata.width,
		height: metadata.height,
		channels: metadata.channels,
		...(metadata.cfa !== undefined && { cfa: metadata.cfa }),
		...(metadata.binX.value !== undefined && { binX: metadata.binX.value }),
		...(metadata.binY.value !== undefined && { binY: metadata.binY.value }),
		...(metadata.gain.value !== undefined && { gain: metadata.gain.value }),
		...(metadata.offset.value !== undefined && { offset: metadata.offset.value }),
		...(metadata.readoutMode.value !== undefined && { readoutMode: metadata.readoutMode.value }),
		...(exposure !== undefined && { exposure: exposure / 1000000 }),
		...(temperatures.length > 0 && { temperature: medianOf(temperatures), temperatureRange: [temperatures[0], temperatures.at(-1) ?? temperatures[0]] }),
		...(filter !== undefined && { filter }),
		...(angle !== undefined && { rotatorAngle: angle }),
	}
}

// Returns the masters chosen in a calibration, by kind.
function pinsOf(calibration: StackingCalibration | undefined) {
	const pins: [LightMasterKind, MasterReference][] = []
	for (const kind of LIGHT_MASTER_KINDS) if (calibration?.[kind]) pins.push([kind, calibration[kind]])
	return pins
}

// Returns whether a measured frame can be registered.
function measured(analysis: StackingFrameAnalysis | undefined): analysis is StackingFrameAnalysis {
	return analysis?.quality !== undefined && (analysis.stars?.length ?? 0) > 0
}

// Returns how a frame count reads.
function framesText(count: number) {
	return count === 1 ? '1 frame' : `${count} frames`
}

// Returns the word of a count: the singular for one, the plural otherwise.
function counted(count: number, singular: string, plural: string) {
	return count === 1 ? singular : plural
}

// Returns the decision a cohort holds, without what is computed from its frames.
function decisionOf({ cohortId, groupKey, cohortKey, cameraId, calibration }: StackingCohortDecision): StackingCohortDecision {
	return { cohortId, groupKey, cohortKey, ...(cameraId !== undefined && { cameraId }), ...(calibration !== undefined && { calibration }) }
}

// Returns the most frequent value, ties broken by order of first appearance; undefined for none.
function mostFrequent(values: readonly string[]) {
	const counts = new Map<string, number>()
	let best: string | undefined
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
	for (const [value, count] of counts) if (best === undefined || count > counts.get(best)!) best = value
	return best
}

// Groups the lights of a project by filter. Usable lights are included and available. Groups are sorted by filter.
export function filterGroups(facts: readonly StackingSourceFacts[]): StackingFilterGroup[] {
	const groups = new Map<string, StackingSourceFacts[]>()

	for (const fact of facts) {
		if (fact.role !== 'light') continue
		const members = groups.get(fact.filterKey)
		if (members) members.push(fact)
		else groups.set(fact.filterKey, [fact])
	}

	const result: StackingFilterGroup[] = []

	for (const [key, members] of groups) {
		const usable = members.filter((fact) => !fact.excluded && fact.status === 'available')
		const exposure = usable.reduce((sum, fact) => sum + (fact.exposure ?? 0), 0) / 1000000
		result.push({
			key,
			frames: members.length,
			usable: usable.length,
			unavailable: members.filter((fact) => fact.status !== 'available').length,
			exposure,
			cohorts: new Set(usable.map((fact) => fact.cohortKey)).size,
			objects: [...new Set(members.flatMap((fact) => fact.object || []))].sort(),
		})
	}

	return result.sort((a, b) => a.key.localeCompare(b.key))
}

// Summarizes a project from the facts of its frames.
function projectSummary({ analysis: _, ...project }: StackingProject, facts: readonly StackingSourceFacts[]): StackingProjectSummary {
	const groups = filterGroups(facts)
	const lights = facts.filter((fact) => fact.role === 'light')

	return {
		...project,
		frames: facts.length,
		lights: lights.length,
		unclassified: facts.length - lights.length,
		excluded: facts.filter((fact) => fact.excluded).length,
		unavailable: facts.filter((fact) => fact.status !== 'available').length,
		filters: groups.length,
		exposure: groups.reduce((sum, group) => sum + group.exposure, 0),
		objects: [...new Set(lights.flatMap((fact) => fact.object || []))].sort(),
	}
}

// The service. Work waits for the first open, so importing this module touches no file.
export class ImageStacking implements Disposable {
	// Id of this process.
	readonly #epoch = Bun.randomUUIDv7()
	// Change counter.
	#revision = 0
	// First comparison of the frames with the disk.
	#opened?: Promise<void>
	// Jobs of this process, by id.
	readonly #jobs = new Map<string, StackingJob>()
	// Scans and analyses running, by job.
	readonly #scans = new Map<string, AbortController>()
	// Work of the jobs running in the background, by job, with the project it belongs to (see #background).
	readonly #running = new Map<string, { readonly projectId: string; readonly done: Promise<void> }>()
	// Kinds of job whose start is being set up (see #settingUp).
	readonly #starting = new Set<'work' | 'composition'>()
	// Runs being set up, by project and token, so a request sent again meanwhile answers the same job.
	readonly #runStarts = new Map<string, Promise<StackingJobSummary>>()

	// Creates the service. listener receives every change synchronously; masters is the Calibration Library; managed lists
	// the directories whose files belong to the application, which an import never reads; analyzer measures frames and
	// integrator integrates them, compositor mixes masters, and captures says the equipment of the camera the
	// capture that saved a light recorded.
	constructor(
		readonly store: ImageStackingStore,
		readonly listener: (event: ImageStackingEvent) => void,
		readonly masters: StackingMasters,
		readonly managed: readonly string[] = [store.directory],
		readonly analyzer: FrameAnalyzer = new StackingAnalyzer(),
		readonly integrator: FrameIntegrator = new StackingIntegrator(),
		readonly compositor: FrameCompositor = new StackingCompositor(),
		readonly captures: StackingCaptures = NO_CAPTURED_CAMERAS,
	) {}

	// Preview being computed, aborted by the next one.
	#preview?: AbortController
	// Masters a composition or a preview is reading, with how many readers.
	readonly #reading = new Map<string, number>()

	// Finishes what the end of the last process interrupted and compares the frames with the disk, once. A failure leaves
	// the next request to try again.
	ready() {
		this.#opened ??= this.#recoverProducts()
			.then(() => this.#refreshFiles())
			.then(
				() => this.#changed(),
				(error: unknown) => {
					this.#opened = undefined
					throw error
				},
			)
		return this.#opened
	}

	// Builds the snapshot.
	snapshot(): ImageStackingSnapshot {
		const projects = this.store.projects().map((project) => projectSummary(project, this.store.facts(project.projectId)))
		const jobs = this.#jobs
			.values()
			.map(jobSummary)
			.toArray()
			.sort((a, b) => b.createdAt - a.createdAt)
		return { epoch: this.#epoch, revision: this.#revision, projects, jobs }
	}

	// Publishes a change of the projects.
	#changed() {
		const revision = ++this.#revision
		this.listener({ type: 'imageStacking:changed', revision, snapshot: this.snapshot() })
	}

	// Saves a job, keeps only the latest ended ones, and publishes it.
	#saveJob(job: StackingJob, patch: Partial<StackingJob> = {}) {
		// The update instant always moves forward, even within one millisecond, so a client that keeps the later of two copies of
		// a job by updatedAt never takes an earlier state for the latest one.
		const next: StackingJob = { ...job, ...patch, updatedAt: Math.max(Date.now(), job.updatedAt + 1) }
		this.#jobs.set(next.jobId, next)

		const ended = this.#jobs
			.values()
			.filter((other) => !ACTIVE_JOB_STATES.has(other.state))
			.toArray()
			.sort((a, b) => b.updatedAt - a.updatedAt)
		for (const old of ended.slice(KEPT_JOBS)) this.#jobs.delete(old.jobId)

		this.listener({ type: 'imageStacking:jobUpdated', epoch: this.#epoch, revision: ++this.#revision, job: jobSummary(next) })
		return next
	}

	// Returns a project. Throws when unknown.
	#project(projectId: string) {
		const project = this.store.project(projectId)
		if (!project) throw new StackingError('Unknown project', 404, 'notFound')
		return project
	}

	// Returns a frame. Throws when unknown.
	#source(sourceId: string) {
		const source = this.store.source(sourceId)
		if (!source) throw new StackingError('Unknown frame', 404, 'notFound')
		return source
	}

	// Returns a job. Throws when unknown.
	#job(jobId: string) {
		const job = this.#jobs.get(jobId)
		if (!job) throw new StackingError('Unknown job', 404, 'notFound')
		return job
	}

	// Lists every project.
	async projects() {
		await this.ready()
		return this.snapshot().projects
	}

	// Returns a project. Throws when unknown.
	async project(projectId: string): Promise<StackingProjectDetail> {
		await this.ready()
		const project = this.#project(projectId)
		const detail = projectSummary(project, this.store.facts(projectId))
		return project.analysis ? { ...detail, analysis: project.analysis } : detail
	}

	// Creates an empty project.
	async createProject({ name }: { readonly name: string }) {
		await this.ready()
		const now = Date.now()
		const project: StackingProject = { projectId: Bun.randomUUIDv7(), name: name.trim(), revision: 1, createdAt: now, updatedAt: now, settings: DEFAULT_STACKING_SETTINGS }
		this.store.putProject(project)
		this.#changed()
		return this.project(project.projectId)
	}

	// Returns the paths of the files of the frames of a project, compared with other files on the server and never sent to a
	// client; undefined when the project does not exist.
	projectSourcePaths(projectId: string): Set<string> | undefined {
		return this.store.project(projectId) ? this.store.sourcePaths(projectId) : undefined
	}

	// Renames a project from the revision it was edited from. Throws 409 with the current project when another edit came first.
	async updateProject(projectId: string, { name, revision }: { readonly name: string; readonly revision: number }) {
		await this.ready()
		const project = this.#project(projectId)
		if (project.revision !== revision) throw new StackingError('The project changed meanwhile', 409, 'conflict')
		this.store.putProject({ ...project, name: name.trim(), revision: revision + 1, updatedAt: Date.now() })
		this.#changed()
		return this.project(projectId)
	}

	// Replaces the reference pins and quality thresholds of a project. Its revision, which guards its name, stays.
	async updateSettings(projectId: string, settings: StackingSettings) {
		await this.ready()
		const project = this.#project(projectId)
		this.store.putProject({ ...project, settings: { ...DEFAULT_STACKING_SETTINGS, ...settings }, updatedAt: Date.now() })
		this.#changed()
		return this.project(projectId)
	}

	// Deletes a project with its products and stops its jobs; its frames stay on the disk.
	async deleteProject(projectId: string) {
		await this.ready()
		this.#project(projectId)

		for (const job of this.#jobs.values()) {
			if (job.projectId === projectId) this.#scans.get(job.jobId)?.abort(new DOMException('Project deleted', 'AbortError'))
		}

		// A job publishing a product or composite finishes it first, so the deletion below finds its row and its directory.
		await Promise.all(Array.from(this.#running.values()).flatMap(({ projectId: owner, done }) => (owner === projectId ? [done] : [])))

		for (const { compositeId } of this.store.composites(projectId)) {
			this.store.setCompositePublication(compositeId, 'deleting')
			await rm(this.store.compositeDirectory(compositeId), { recursive: true, force: true })
		}

		for (const { productId } of this.store.products(projectId)) {
			this.store.setPublication(productId, 'deleting')
			await rm(this.store.productDirectory(productId), { recursive: true, force: true })
		}

		this.store.deleteProject(projectId)
		this.#changed()
		return { deleted: projectId }
	}

	// Lists frames of a project; `group`, when given, is the key of one filter group.
	async frames(projectId: string, filter: Omit<StackingSourceFilter, 'filterKey'> & { readonly group?: string }, offset: number, limit: number): Promise<Page<StackingFrameSummary>> {
		await this.ready()
		const project = this.#project(projectId)
		const { group, ...rest } = filter
		const { items, total } = this.store.sources(projectId, { ...rest, filterKey: group }, offset, limit)
		const medians = groupMediansOf(this.#cohortFrames(projectId).values())
		const decisions = new Map(this.store.cohorts(projectId).map((decision) => [decision.cohortId, decision]))
		const frames: StackingFrameSummary[] = []

		for (const source of items) {
			const summary = stackingSourceSummary(source)
			const { analysis } = source

			if (!analysis) {
				frames.push(summary)
				continue
			}

			const cohortId = cohortIdOf(source.filterKey, source.cohortKey)
			const stale = analysis.fingerprint !== analysisFingerprint(source, decisions.get(cohortId)?.calibration)
			const rejected = analysis.quality ? stackingRejectionReasons(analysis.quality, project.settings.selection, medians.get(source.filterKey)) : []
			frames.push({ ...summary, ...(stale && { stale }), ...(rejected.length > 0 && { rejected }) })
		}

		return { items: frames, total }
	}

	// Returns a frame with its path. Throws when unknown.
	async frame(sourceId: string): Promise<StackingSourceDetail> {
		await this.ready()
		const source = this.#source(sourceId)
		return { ...stackingSourceSummary(source), path: source.path }
	}

	// Changes what an operator decides about a frame: its exclusion, its role, or its filter when its header names none.
	// Declarations are recorded among its warnings, and never written to its file.
	async updateFrame(sourceId: string, patch: StackingSourcePatch) {
		await this.ready()
		const source = this.#source(sourceId)
		let next: StackingSource = source

		if (patch.excluded !== undefined) {
			const { excluded: _, ...rest } = next
			next = patch.excluded ? { ...rest, excluded: true } : rest
		}

		if (patch.light) {
			if (next.role === 'light') throw new StackingError('This frame is already a light', 409, 'conflict')
			next = { ...next, role: 'light', warnings: [...next.warnings, 'Declared a light by an operator'] }
		}

		if (patch.filter !== undefined) {
			if (next.metadata.filter.evidence !== 'unknown') throw new StackingError('Only a filter the header does not name can be declared', 409, 'verifiedMetadata')
			const metadata = { ...next.metadata, filter: { value: patch.filter.trim(), evidence: 'operatorDeclared' as const } }
			next = { ...next, metadata, filterKey: filterKeyOf(metadata.filter.value), warnings: [...next.warnings, 'Filter declared by an operator'] }
		}

		this.store.putSources(source.projectId, [next], Date.now())
		this.#changed()
		return this.frame(sourceId)
	}

	// Takes a frame out of its project; its file stays where it is.
	async removeFrame(sourceId: string) {
		await this.ready()
		const source = this.#source(sourceId)
		this.store.removeSource(source.projectId, sourceId, Date.now())
		this.#changed()
		return { removed: sourceId }
	}

	// Lists the filter groups of a project.
	async groups(projectId: string) {
		await this.ready()
		this.#project(projectId)
		return filterGroups(this.store.facts(projectId))
	}

	// Groups the usable lights of the filter groups of a project by cohort: included lights with an available file and a
	// filter, by their filter and their acquisition settings.
	#cohortFrames(projectId: string) {
		const cohorts = new Map<string, CohortFrames & { readonly sources: StackingSource[] }>()

		for (const source of this.store.sourcesOf(projectId)) {
			if (source.role !== 'light' || source.excluded !== undefined || source.status !== 'available') continue
			const groupKey = source.filterKey
			const cohortId = cohortIdOf(groupKey, source.cohortKey)
			const cohort = cohorts.get(cohortId)
			if (cohort) cohort.sources.push(source)
			else cohorts.set(cohortId, { cohortId, groupKey, cohortKey: source.cohortKey, sources: [source] })
		}

		return cohorts
	}

	// Lists the light masters of the library that match a target, newest first; none while its camera is unknown.
	async #candidates({ cameraId, ...target }: CohortTarget) {
		const candidates: StackingMasterCandidate[] = []
		if (cameraId === undefined) return candidates

		for (const { kind, masterId, contentDigest, status, frames, createdAt } of (await this.masters.resolvePreview({ ...target, cameraId })).candidates) {
			if (kind !== 'darkFlat') candidates.push({ kind, masterId, digest: contentDigest, status, frames, createdAt })
		}

		return candidates
	}

	// Lists the cohorts of a project with their choices and the matching masters of the library, sorted by filter.
	async #cohorts(projectId: string): Promise<CohortState[]> {
		const decisions = new Map(this.store.cohorts(projectId).map((decision) => [decision.cohortId, decision]))
		const cohorts: CohortState[] = []

		for (const { cohortId, groupKey, cohortKey, sources } of this.#cohortFrames(projectId).values()) {
			const decision = decisions.get(cohortId)
			// The camera is part of the acquisition key, so every light of a cohort records the same one.
			const capturedCameraId = sources[0].cameraId
			const cameraId = capturedCameraId ?? decision?.cameraId
			const target = cohortTarget(sources, cameraId)
			const { cameraName } = sources[0].metadata
			cohorts.push({ ...decision, cohortId, groupKey, cohortKey, frames: sources.length, ...(cameraName !== undefined && { cameraName }), ...(capturedCameraId !== undefined && { capturedCameraId }), target, candidates: await this.#candidates(target), sources })
		}

		return cohorts.sort((a, b) => a.groupKey.localeCompare(b.groupKey) || a.cohortKey.localeCompare(b.cohortKey))
	}

	// Lists the cohorts of a project.
	async cohorts(projectId: string): Promise<StackingCohort[]> {
		await this.ready()
		this.#project(projectId)
		const cohorts: StackingCohort[] = []
		for (const { sources: _, ...cohort } of await this.#cohorts(projectId)) cohorts.push(cohort)
		return cohorts
	}

	// Records the equipment of the camera an operator declares for the lights of a cohort that name none, which
	// drops the masters chosen for another camera; throws 409 when its lights name their camera. Then records the masters
	// an operator chose for it, replacing the previous choice; none at all leaves it uncalibrated. Each must be a master the
	// library finds matching for the cohort with the content it has now; throws 409 otherwise. A bias is dropped with a
	// dark, which already holds it.
	async updateCohort(projectId: string, cohortId: string, { cameraId, calibration }: StackingCohortPatch) {
		await this.ready()
		this.#project(projectId)
		let cohort = (await this.#cohorts(projectId)).find((candidate) => candidate.cohortId === cohortId)
		if (!cohort) throw new StackingError('Unknown cohort', 404, 'notFound')

		if (cameraId !== undefined) {
			if (cohort.capturedCameraId !== undefined) throw new StackingError('These lights name the camera that took them', 409, 'conflict')
			const { cameraId: declared, calibration: chosen, ...decision } = decisionOf(cohort)
			const kept = cameraId === (declared ?? null) && chosen !== undefined ? { calibration: chosen } : {}
			this.store.putCohort(projectId, { ...decision, ...(cameraId !== null && { cameraId }), ...kept }, Date.now())
			cohort = (await this.#cohorts(projectId)).find((candidate) => candidate.cohortId === cohortId)!
		}

		if (calibration === undefined) {
			this.#changed()
			return (await this.cohorts(projectId)).find((candidate) => candidate.cohortId === cohortId)!
		}

		const { dark, flat, bias } = calibration
		const chosen: StackingCalibration = { ...(dark && { dark }), ...(flat && { flat }), ...(bias && !dark && { bias }) }

		for (const [kind, pin] of pinsOf(chosen)) {
			if (!cohort.candidates.some((candidate) => candidate.kind === kind && candidate.masterId === pin.masterId && candidate.digest === pin.digest)) {
				throw new StackingError(`This ${kind} does not match these frames`, 409, 'incompatibleMaster')
			}
		}

		const { calibration: _, ...decision } = decisionOf(cohort)
		this.store.putCohort(projectId, pinsOf(chosen).length === 0 ? decision : { ...decision, calibration: chosen }, Date.now())
		this.#changed()
		return (await this.cohorts(projectId)).find((candidate) => candidate.cohortId === cohortId)!
	}

	// Starts measuring the frames of a project whose measurement is missing or stale, then registers every group. Only one
	// analysis runs at a time. A cohort with no master chosen is measured uncalibrated, and every chosen master must still be
	// the one chosen; those masters are leased until the analysis ends, so none of them can be deleted meanwhile.
	async startAnalysis(projectId: string) {
		await this.ready()
		this.#project(projectId)
		this.#ensureIdle()
		return await this.#settingUp('work', () => this.#startAnalysis(projectId))
	}

	// Sets up and starts an analysis once startAnalysis admitted it.
	async #startAnalysis(projectId: string) {
		const cohorts = await this.#cohorts(projectId)
		if (cohorts.length === 0) throw new StackingError('No included light with an available file belongs to a filter group', 409, 'conflict')

		// The masters chosen are leased before they are checked, so none can be deleted between its check and the analysis.
		const release = this.masters.lease(cohorts.flatMap((cohort) => pinsOf(cohort.calibration).map(([, pin]) => pin)))

		try {
			return this.#analysisStarted(projectId, cohorts, await this.#analysisCalibrations(cohorts), release)
		} catch (error) {
			release()
			throw error
		}
	}

	// Reads the masters chosen for the cohorts of an analysis, as the worker reads them. Throws masterUnavailable for a master
	// no longer available.
	async #analysisCalibrations(cohorts: readonly CohortState[]) {
		const calibrations: Record<string, AnalysisCalibration> = {}

		for (const cohort of cohorts) {
			const calibration: Writable<AnalysisCalibration> = {}

			for (const [kind, pin] of pinsOf(cohort.calibration)) {
				const master = await this.masters.pinnedMaster(pin)
				if (!master) throw new StackingError(`The ${kind} chosen for the ${cohort.groupKey} frames is no longer available`, 409, 'masterUnavailable')
				calibration[kind] = { path: master.path, fullScale: master.units === 'dimensionless' ? 1 : master.fullScaleDn }
			}

			calibrations[cohort.cohortId] = calibration
		}

		return calibrations
	}

	// Starts the analysis of the frames of the cohorts measured with other inputs, with the masters it leased (release).
	#analysisStarted(projectId: string, cohorts: readonly CohortState[], calibrations: Record<string, AnalysisCalibration>, release: () => void) {
		const frames: AnalysisFrame[] = []
		const fingerprints = new Map<string, string>()

		for (const cohort of cohorts) {
			for (const source of cohort.sources) {
				const fingerprint = analysisFingerprint(source, cohort.calibration)
				// A measurement of the same inputs is kept, unless it failed: a failure may be passing (an I/O error, a master
				// read while it was replaced), so a new analysis measures the frame again.
				if (source.analysis?.fingerprint === fingerprint && source.analysis.error === undefined) continue
				frames.push({ sourceId: source.sourceId, path: source.path, bytes: source.bytes, mtimeMillis: source.mtimeMillis, cohortId: cohort.cohortId })
				fingerprints.set(source.sourceId, fingerprint)
			}
		}

		const now = Date.now()
		const job = this.#saveJob({ jobId: Bun.randomUUIDv7(), projectId, type: 'analysis', state: 'analyzing', createdAt: now, updatedAt: now, found: frames.length, bytes: frames.reduce((sum, frame) => sum + frame.bytes, 0), truncated: false, measured: 0, failures: 0 })
		const controller = new AbortController()
		this.#scans.set(job.jobId, controller)
		this.#background(job, this.#analyze(job, { jobId: job.jobId, frames, calibrations }, fingerprints, controller.signal).finally(release))
		return jobSummary(job)
	}

	// Runs an analysis to its end, saving each measurement as it arrives, so an interrupted analysis resumes where it
	// stopped; a failure ends in its job.
	async #analyze(job: StackingJob, request: Parameters<FrameAnalyzer['analyze']>[0], fingerprints: ReadonlyMap<string, string>, signal: AbortSignal) {
		let current = job
		let count = 0
		let failures = 0

		try {
			if (request.frames.length > 0) {
				await this.analyzer.analyze(
					request,
					(sourceId, measurement) => {
						this.store.setAnalyses([{ sourceId, analysis: { fingerprint: fingerprints.get(sourceId)!, analyzedAt: Date.now(), ...measurement } }])
						count++
						if (measurement.error !== undefined) failures++
						current = this.#saveJob(current, { measured: count, failures })
					},
					signal,
				)
			}

			signal.throwIfAborted()
			const gate = progressGate()

			await this.#register(job.projectId, signal, (registered, registrationTotal) => {
				if (gate(registered === registrationTotal)) current = this.#saveJob(current, { registered, registrationTotal })
			})
			this.#saveJob(current, { state: 'completed' })
		} catch (error) {
			if (signal.aborted) this.#saveJob(current, { state: 'cancelled' })
			else this.#saveJob(current, { state: 'failed', code: 'processingFailed', error: Error.isError(error) ? error.message : 'The analysis failed' })
		} finally {
			this.#scans.delete(job.jobId)
			this.#changed()
		}
	}

	// Registers the frames of a project whose measurement is current on the worker, and saves each transform and the
	// project outcome. `onProgress` hears the frames registered of the total.
	async #register(projectId: string, signal: AbortSignal, onProgress: (registered: number, total: number) => void) {
		const project = this.store.project(projectId)
		if (!project) return
		const decisions = new Map(this.store.cohorts(projectId).map((decision) => [decision.cohortId, decision]))
		const groups = new Map<string, RegistrationFrame[]>()

		for (const { cohortId, groupKey, sources } of this.#cohortFrames(projectId).values()) {
			const calibration = decisions.get(cohortId)?.calibration
			let frames = groups.get(groupKey)

			if (!frames) {
				frames = []
				groups.set(groupKey, frames)
			}

			for (const source of sources) if (source.analysis?.fingerprint === analysisFingerprint(source, calibration)) frames.push({ sourceId: source.sourceId, analysis: source.analysis })
		}

		const input: RegistrationGroup[] = []
		for (const [key, frames] of groups) input.push({ key, frames, reference: project.settings.references[key] })
		const outcome = await this.analyzer.register({ jobId: Bun.randomUUIDv7(), groups: input, ...(project.settings.referenceGroup !== undefined && { referenceGroup: project.settings.referenceGroup }), now: Date.now() }, onProgress, signal)
		if (!this.store.project(projectId)) return
		const updates: { sourceId: string; analysis: StackingFrameAnalysis }[] = []
		const registered = new Set<string>()

		for (const { frames } of input) {
			for (const { sourceId, analysis } of frames) {
				const { registration: _, ...rest } = analysis
				const registration = outcome.frames.get(sourceId)
				updates.push({ sourceId, analysis: registration ? { ...rest, registration } : rest })
				registered.add(sourceId)
			}
		}

		// A frame left out (excluded, missing, or measured for another calibration) loses a transform onto a reference that may
		// have changed, so it registers again before it can be stacked.
		for (const { sourceId, analysis } of this.store.sourcesOf(projectId)) {
			if (analysis?.registration === undefined || registered.has(sourceId)) continue
			const { registration: _, ...rest } = analysis
			updates.push({ sourceId, analysis: rest })
		}

		this.store.setAnalyses(updates)
		this.store.setProjectAnalysis(projectId, outcome.project)
	}

	// Throws while an analysis or a run works, since both read and write the measurements of frames.
	#ensureIdle() {
		if (this.#starting.has('work') || this.#jobs.values().some((job) => (job.type === 'analysis' || job.type === 'integration') && ACTIVE_JOB_STATES.has(job.state))) throw new StackingError('Another analysis or integration is running', 409, 'jobConflict')
	}

	// Runs setUp, which creates a job of kind after awaiting what it needs, as the one start of kind in progress: until it
	// returned, #ensureIdle (work) or startComposition (composition) refuses another start, which would otherwise find no job
	// yet and start a second one.
	async #settingUp<T>(kind: 'work' | 'composition', setUp: () => Promise<T>): Promise<T> {
		this.#starting.add(kind)

		try {
			return await setUp()
		} finally {
			this.#starting.delete(kind)
		}
	}

	// Finishes what a crash interrupted, from the disk: a product or composite being published becomes published when its
	// directory holds the files it recorded, and is forgotten otherwise; one being deleted loses its directory and its row. A product
	// directory without a row is moved to orphaned/ and reported, never adopted nor deleted. Runs still running were
	// interrupted, and staging holds nothing anyone owns. What cannot be finished is reported and tried again next start.
	async #recoverProducts() {
		for (const { product, publication } of this.store.pendingProducts()) {
			const { productId } = product

			try {
				if (publication === 'publishing' && (await this.#intact(product))) {
					this.store.setPublication(productId, 'published')
				} else {
					await rm(this.store.productDirectory(productId), { recursive: true, force: true })
					this.store.discardProduct(productId)
				}
			} catch (error) {
				console.error('image stacking: unable to finish product', productId, error)
			}
		}

		for (const { composite, publication } of this.store.pendingComposites()) {
			const { compositeId } = composite
			const path = join(this.store.compositeDirectory(compositeId), COMPOSITE_FILE)

			try {
				if (publication === 'publishing' && (await stat(path).catch(() => undefined))?.size === composite.bytes && (await fileDigest(path)) === composite.contentDigest) {
					this.store.setCompositePublication(compositeId, 'published')
				} else {
					await rm(this.store.compositeDirectory(compositeId), { recursive: true, force: true })
					this.store.discardComposite(compositeId)
				}
			} catch (error) {
				console.error('image stacking: unable to finish composite', compositeId, error)
			}
		}

		for (const composites of [false, true]) {
			for (const name of await this.store.productDirectories(composites)) {
				if (composites ? this.store.hasComposite(name) : this.store.hasProduct(name)) continue
				const target = join(this.store.orphanedDirectory, `${name}-${Bun.randomUUIDv7()}`)

				try {
					await mkdir(this.store.orphanedDirectory, { recursive: true })
					await rename(composites ? this.store.compositeDirectory(name) : this.store.productDirectory(name), target)
					console.warn(`image stacking: ${name} has no record and was moved to ${target}`)
				} catch (error) {
					console.error('image stacking: unable to move an orphaned product', name, error)
				}
			}
		}

		await this.store.clearStaging()
	}

	// Returns whether the files of a product are the ones it recorded: the master by size and SHA-256, its coverage by size.
	async #intact(product: StackingProduct) {
		const directory = this.store.productDirectory(product.productId)
		const master = await stat(join(directory, PRODUCT_MASTER_FILE)).catch(() => undefined)
		const coverage = await stat(join(directory, PRODUCT_COVERAGE_FILE)).catch(() => undefined)
		return master?.size === product.bytes && coverage?.size === product.coverageBytes && (await fileDigest(join(directory, PRODUCT_MASTER_FILE))) === product.contentDigest
	}

	// Describes a product now: unavailable while a file is missing or of another size, stale while a frame it integrated
	// left the project, is not available, or was measured with another SHA-256, or while a chosen master is no longer
	// available.
	async #productSummary(product: StackingProduct): Promise<StackingProductSummary> {
		const directory = this.store.productDirectory(product.productId)
		const master = await stat(join(directory, PRODUCT_MASTER_FILE)).catch(() => undefined)
		const coverage = await stat(join(directory, PRODUCT_COVERAGE_FILE)).catch(() => undefined)
		if (master?.size !== product.bytes || coverage?.size !== product.coverageBytes) return { ...product, status: 'unavailable' }
		const reasons = new Set<string>()

		for (const { sourceId, digest } of this.store.productSources(product.productId)) {
			const source = this.store.source(sourceId)
			if (!source) reasons.add('A frame it integrated left the project')
			else if (source.status !== 'available') reasons.add('A frame it integrated is missing or changed')
			else if (source.analysis?.digest !== undefined && source.analysis.digest !== digest) reasons.add('A frame it integrated was measured with other content')
		}

		for (const calibration of Object.values(product.calibration)) {
			for (const [, pin] of pinsOf(calibration)) if (!(await this.masters.pinnedMaster(pin))) reasons.add('A master it was calibrated with is no longer available')
		}

		return reasons.size === 0 ? { ...product, status: 'ready' } : { ...product, status: 'stale', staleReasons: [...reasons] }
	}

	// Lists the products of a project, newest first, with their state.
	async products(projectId: string) {
		await this.ready()
		this.#project(projectId)
		const products: StackingProductSummary[] = []
		for (const product of this.store.products(projectId)) products.push(await this.#productSummary(product))
		return products
	}

	// Returns a product with the paths of its files and its frames. Throws when unknown.
	async product(productId: string): Promise<StackingProductDetail> {
		await this.ready()
		const product = this.store.product(productId)
		if (!product) throw new StackingError('Unknown product', 404, 'notFound')
		const directory = this.store.productDirectory(productId)
		return { ...(await this.#productSummary(product)), path: join(directory, PRODUCT_MASTER_FILE), coveragePath: join(directory, PRODUCT_COVERAGE_FILE), sources: this.store.productSources(productId) }
	}

	// Deletes a product with its directory. It is recorded as deleting before its directory goes, so a crash between them
	// is finished on the next start.
	async deleteProduct(productId: string) {
		await this.ready()
		if (!this.store.product(productId)) throw new StackingError('Unknown product', 404, 'notFound')
		if (this.store.compositesOf(productId) > 0 || this.#reading.has(productId)) throw new StackingError('A composite is mixed from this master; delete the composite first', 409, 'productInUse')
		this.store.setPublication(productId, 'deleting')
		await rm(this.store.productDirectory(productId), { recursive: true, force: true })
		this.store.discardProduct(productId)
		this.#changed()
		return { deleted: productId }
	}

	// Checks a composition of masters of a project: every source must be a published master of the project with the plane
	// named, every master on one grid and available, and the mix and luminance composable. A stale master is only a
	// warning. Answers the fingerprint of the inputs and a published composite with the same one.
	async validateComposition(projectId: string, composition: StackingComposition): Promise<StackingCompositionValidation> {
		await this.ready()
		this.#project(projectId)
		const issues: StackingCompositionIssue[] = []
		const products: StackingProductSummary[] = []

		for (const [index, source] of composition.sources.entries()) {
			const product = this.store.product(source.productId)

			if (product?.projectId !== projectId) {
				issues.push({ severity: 'blocker', code: 'unknownProduct', message: `Source ${index + 1} is not a master of this project` })
				continue
			}

			const summary = await this.#productSummary(product)
			products.push(summary)
			if (source.plane >= product.channels) issues.push({ severity: 'blocker', code: 'unknownPlane', message: `${product.name} has no channel ${source.plane + 1}` })
			if (summary.status === 'unavailable') issues.push({ severity: 'blocker', code: 'productUnavailable', message: `The master of ${product.name} is not available` })
			if (summary.status === 'stale') issues.push({ severity: 'warning', code: 'productStale', message: `The master of ${product.name} is stale: ${summary.staleReasons?.join('; ')}` })
		}

		if (products.some((product) => product.width !== products[0].width || product.height !== products[0].height || product.referenceSourceId !== products[0].referenceSourceId)) {
			issues.push({ severity: 'blocker', code: 'otherGrid', message: 'The masters are not on one grid; integrate them in one run of this project' })
		}

		for (const issue of validateChannelMix(composition.mix, composition.sources)) {
			const channel = issue.channel === undefined ? '' : ` of ${issue.channel}`
			const source = issue.plane === undefined ? '' : ` (source ${issue.plane + 1})`
			const messages: Readonly<Record<ChannelMixIssueCode, string>> = {
				emptyChannel: `The channel${channel} has no source with a positive weight`,
				invalidWeight: `A weight${channel}${source} is not a finite non-negative number`,
				unknownPlane: `A term${channel} names no source${source}`,
				invalidGain: `The gain${source} must be positive`,
				invalidOffset: `The offset${source} must be finite`,
			}
			issues.push({ severity: 'blocker', code: issue.code, message: messages[issue.code] })
		}

		const { luminance } = composition
		if (luminance && (!Number.isInteger(luminance.source) || luminance.source < 0 || luminance.source >= composition.sources.length || !(luminance.alpha >= 0 && luminance.alpha <= 1)))
			issues.push({ severity: 'blocker', code: 'invalidLuminance', message: 'The luminance must name a source and a weight between 0 and 1' })

		const digests = composition.sources.map((source) => this.store.product(source.productId)?.contentDigest ?? '')
		const fingerprint = stableId(JSON.stringify({ version: COMPOSITION_VERSION, composition: { ...composition, preset: undefined }, digests }))
		const published = this.store.compositeByFingerprint(projectId, fingerprint)
		const reused = published && (await this.#compositeSummary(published)).status === 'ready' ? published : undefined
		return { issues, ready: !issues.some((issue) => issue.severity === 'blocker'), fingerprint, ...(reused && { reusedCompositeId: reused.compositeId }) }
	}

	// Returns what the worker reads of a composition: the grid and the file of each source. Throws while it is not ready.
	async #compositionInput(projectId: string, composition: StackingComposition, jobId: string) {
		const validation = await this.validateComposition(projectId, composition)
		const blocker = validation.issues.find((issue) => issue.severity === 'blocker')
		if (blocker) throw new StackingError(blocker.message, 409, 'notReady')
		const products = composition.sources.map((source) => this.store.product(source.productId)!)
		const planes = composition.sources.map((source) => ({ path: join(this.store.productDirectory(source.productId), PRODUCT_MASTER_FILE), plane: source.plane, gain: source.gain, offset: source.offset }))
		const input: CompositionInput = { jobId, width: products[0].width, height: products[0].height, planes, mix: composition.mix, ...(composition.luminance && { luminance: composition.luminance }) }
		return { validation, products, input }
	}

	// Holds masters while a composition or a preview reads them, so none of them can be deleted meanwhile. Returns the
	// release, which is safe to call more than once.
	#read(productIds: readonly string[]) {
		for (const productId of productIds) this.#reading.set(productId, (this.#reading.get(productId) ?? 0) + 1)
		let released = false

		return () => {
			if (released) return
			released = true

			for (const productId of productIds) {
				const count = (this.#reading.get(productId) ?? 1) - 1
				if (count > 0) this.#reading.set(productId, count)
				else this.#reading.delete(productId)
			}
		}
	}

	// Previews a composition as a JPEG at most PREVIEW_SIZE pixels on its longest side. Only the latest preview is
	// computed: a newer request aborts this one, which then answers 409 superseded.
	async previewComposition(projectId: string, composition: StackingComposition) {
		await this.ready()
		// The newest request supersedes the others as soon as it arrives, whichever of them validates first.
		this.#preview?.abort(new DOMException('Superseded', 'AbortError'))
		const controller = new AbortController()
		this.#preview = controller
		// The masters are held before they are validated, so none can be deleted between its check and the preview.
		const release = this.#read(composition.sources.map((source) => source.productId))

		try {
			const { input } = await this.#compositionInput(projectId, composition, Bun.randomUUIDv7())
			controller.signal.throwIfAborted()
			return await this.compositor.preview({ ...input, size: PREVIEW_SIZE }, controller.signal)
		} catch (error) {
			if (controller.signal.aborted) throw new StackingError('A newer preview was asked for', 409, 'superseded')
			throw error
		} finally {
			release()
			if (this.#preview === controller) this.#preview = undefined
		}
	}

	// Starts composing a composition of a project, or answers the published composite with the same inputs. One
	// composition runs at a time; its masters cannot be deleted until it ends.
	async startComposition(projectId: string, composition: StackingComposition) {
		await this.ready()
		const project = this.#project(projectId)
		if (this.#starting.has('composition') || this.#jobs.values().some((job) => job.type === 'composition' && ACTIVE_JOB_STATES.has(job.state))) throw new StackingError('Another composition is running', 409, 'jobConflict')
		return await this.#settingUp('composition', () => this.#startComposition(project, composition))
	}

	// Sets up and starts a composition once startComposition admitted it. Its masters are held before they are validated,
	// so none can be deleted between its check and the composition.
	async #startComposition(project: StackingProject, composition: StackingComposition) {
		const release = this.#read(composition.sources.map((source) => source.productId))

		try {
			return await this.#compositionStarted(project, composition, release)
		} catch (error) {
			release()
			throw error
		}
	}

	// Starts a composition with the masters it holds (release), or answers the composite it reuses, which releases them.
	async #compositionStarted(project: StackingProject, composition: StackingComposition, release: () => void) {
		const { projectId } = project
		const jobId = Bun.randomUUIDv7()
		const { validation, products, input } = await this.#compositionInput(projectId, composition, jobId)

		if (validation.reusedCompositeId !== undefined) {
			release()
			return { composite: await this.#compositeSummary(this.store.composite(validation.reusedCompositeId)!), reused: true }
		}

		const objects = [...new Set(this.store.facts(projectId).flatMap((fact) => (fact.role === 'light' && fact.object ? fact.object : [])))]
		const channels = (['red', 'green', 'blue'] as const).map((channel) => `${channel[0].toUpperCase()} = ${composition.mix[channel].flatMap(({ plane, weight }) => (weight > 0 ? `${weight}·${products[plane].name}` : [])).join(' + ')}`)
		const header = {
			SOFTWARE: 'Nebulosa',
			...(objects.length === 1 && { OBJECT: objects[0] }),
			COLORSPC: 'linear RGB',
			HISTORY: `Linear color composite (${composition.preset}) of the masters of ${project.name}: ${channels.join(', ')}${composition.luminance && composition.luminance.alpha > 0 ? `, luminance ${products[composition.luminance.source].name} at ${composition.luminance.alpha}` : ''}`,
		}
		const now = Date.now()
		const job = this.#saveJob({ jobId, projectId, type: 'composition', state: 'composing', createdAt: now, updatedAt: now, found: products.length, bytes: 0, truncated: false, rowsCombined: 0, rowsTotal: input.height * 2 })
		const controller = new AbortController()
		this.#scans.set(jobId, controller)
		const staging = this.store.stagingDirectory(jobId)
		this.#background(job, this.#compose(job, composition, validation.fingerprint, { ...input, header, staging, memoryBudget: COMPOSITION_MEMORY_BUDGET }, controller.signal).finally(release))
		return { job: jobSummary(job) }
	}

	// Runs a composition to its end and publishes it like a product: recorded as publishing, renamed into composites/,
	// then published; a failure ends in its job.
	async #compose(job: StackingJob, composition: StackingComposition, fingerprint: string, request: Parameters<FrameCompositor['compose']>[0], signal: AbortSignal) {
		let current = job

		try {
			const gate = progressGate()

			const image = await this.compositor.compose(
				request,
				({ rows, rowsTotal }) => {
					if (gate(rows === rowsTotal)) current = this.#saveJob(current, { rowsCombined: rows, rowsTotal })
				},
				signal,
			)
			if (!this.store.project(job.projectId)) throw new Error('The project was deleted')
			const compositeId = Bun.randomUUIDv7()
			const composite: StackingComposite = { compositeId, projectId: job.projectId, fingerprint, createdAt: Date.now(), contentDigest: image.contentDigest, bytes: image.bytes, width: image.width, height: image.height, left: image.left, top: image.top, composition, diagnostics: image.diagnostics }
			this.store.beginComposite(composite)

			try {
				await mkdir(this.store.compositesDirectory, { recursive: true })
				await rename(image.directory, this.store.compositeDirectory(compositeId))
			} catch {
				this.store.discardComposite(compositeId)
				throw new Error('The composite could not be published')
			}

			this.store.setCompositePublication(compositeId, 'published')
			this.#saveJob(current, { state: 'completed', published: 1 })
		} catch (error) {
			if (signal.aborted) this.#saveJob(current, { state: 'cancelled' })
			else this.#saveJob(current, { state: 'failed', code: 'processingFailed', error: Error.isError(error) ? error.message : 'The composition failed' })
		} finally {
			this.#scans.delete(job.jobId)
			await rm(request.staging, { recursive: true, force: true }).catch(() => undefined)
			this.#changed()
		}
	}

	// Describes a composite now: unavailable while its file is missing or of another size, stale while a master it mixes
	// is not ready.
	async #compositeSummary(composite: StackingComposite): Promise<StackingCompositeSummary> {
		const info = await stat(join(this.store.compositeDirectory(composite.compositeId), COMPOSITE_FILE)).catch(() => undefined)
		if (info?.size !== composite.bytes) return { ...composite, status: 'unavailable' }
		const reasons = new Set<string>()

		for (const { productId } of composite.composition.sources) {
			const product = this.store.product(productId)
			if (!product) reasons.add('A master it mixes is gone')
			else if ((await this.#productSummary(product)).status !== 'ready') reasons.add(`The master of ${product.name} is not ready`)
		}

		return reasons.size === 0 ? { ...composite, status: 'ready' } : { ...composite, status: 'stale', staleReasons: [...reasons] }
	}

	// Lists the composites of a project, newest first, with their state.
	async composites(projectId: string) {
		await this.ready()
		this.#project(projectId)
		const composites: StackingCompositeSummary[] = []
		for (const composite of this.store.composites(projectId)) composites.push(await this.#compositeSummary(composite))
		return composites
	}

	// Returns a composite with the path of its file. Throws when unknown.
	async composite(compositeId: string): Promise<StackingCompositeDetail> {
		await this.ready()
		const composite = this.store.composite(compositeId)
		if (!composite) throw new StackingError('Unknown composite', 404, 'notFound')
		return { ...(await this.#compositeSummary(composite)), path: join(this.store.compositeDirectory(compositeId), COMPOSITE_FILE) }
	}

	// Deletes a composite with its directory, recorded as deleting first; the masters it mixed stay.
	async deleteComposite(compositeId: string) {
		await this.ready()
		if (!this.store.composite(compositeId)) throw new StackingError('Unknown composite', 404, 'notFound')
		this.store.setCompositePublication(compositeId, 'deleting')
		await rm(this.store.compositeDirectory(compositeId), { recursive: true, force: true })
		this.store.discardComposite(compositeId)
		this.#changed()
		return { deleted: compositeId }
	}

	// Plans a run: every filter group nothing blocks, or those asked for, with the frames that stay in after the analysis
	// and the thresholds, the reference of each group first, each with the transform from the project grid to its pixels
	// and its weight; a published master with the same inputs is reused. Reports what stops it: a blocker of validation,
	// a group that does not fit the memory budget, or a spill larger than the free space of the staging disk.
	async #planRun(project: StackingProject, request: Omit<StackingRunRequest, 'token'>): Promise<RunPlan> {
		const { projectId, analysis, settings } = project
		const recipe: StackingRecipe = { ...DEFAULT_STACKING_RECIPE, ...request.recipe }
		const memoryBudget = request.memoryBudget ?? DEFAULT_STACK_MEMORY_BUDGET
		await mkdir(this.store.directory, { recursive: true })
		const { bavail, bsize } = await statfs(this.store.directory)
		const freeBytes = bavail * bsize
		const problems: string[] = []
		let code: ImageStackingErrorCode | undefined
		const problem = (message: string, problemCode: ImageStackingErrorCode) => {
			problems.push(message)
			code ??= problemCode
		}

		for (const finding of (await this.validate(projectId)).findings) if (finding.severity === 'blocker') problem(finding.message, 'notReady')
		const reference = analysis?.referenceSourceId === undefined ? undefined : this.store.source(analysis.referenceSourceId)
		const empty = { recipe, memoryBudget, freeBytes, groups: [], width: 0, height: 0, referenceSourceId: '', calibrations: {} }
		if (!analysis || !reference) return { ...empty, problems: problems.length > 0 ? problems : ['Analyze the project first'], code: code ?? 'notReady' }

		const { width, height } = reference.metadata
		const cohorts = await this.#cohorts(projectId)
		const calibrations: Record<string, AnalysisCalibration> = {}
		const groups: GroupPlan[] = []
		const keys = [...new Set(cohorts.map((cohort) => cohort.groupKey))].filter((key) => request.groups === undefined || request.groups.includes(key))
		const medians = groupMediansOf(cohorts)

		for (const key of keys) {
			const outcome = analysis.groups[key]
			const toProject = outcome?.toProject
			if (!outcome?.referenceSourceId || !toProject?.success) continue
			const members = cohorts.filter((cohort) => cohort.groupKey === key)
			const frames: { source: StackingSource; cohortId: string; inverse: IntegrationFrame['inverse'] }[] = []

			for (const cohort of members) {
				for (const source of cohort.sources) {
					const measured = source.analysis
					if (measured?.fingerprint !== analysisFingerprint(source, cohort.calibration) || !measured.quality || !measured.digest || !measured.registration?.success) continue
					if (stackingRejectionReasons(measured.quality, settings.selection, medians.get(key)).length > 0) continue
					const composed = composeRegistrationTransforms(measured.registration.transform, toProject.transform)
					if (composed) frames.push({ source, cohortId: cohort.cohortId, inverse: composed.inverseTransform })
				}
			}

			if (frames.length === 0) continue
			frames.sort((a, b) => (a.source.sourceId === outcome.referenceSourceId ? -1 : b.source.sourceId === outcome.referenceSourceId ? 1 : (a.source.observedAt ?? 0) - (b.source.observedAt ?? 0) || a.source.sourceId.localeCompare(b.source.sourceId)))
			if (frames[0].source.sourceId !== outcome.referenceSourceId) continue

			const name = members[0].groupKey
			const calibration: Record<string, StackingCalibration> = {}
			const integration: IntegrationFrame[] = []
			const sources: StackingProductSource[] = []
			const exposures = new Set<number>()
			let exposure = 0

			for (const { source, cohortId, inverse } of frames) {
				const weight = frameWeight(1, source.analysis!.quality!, recipe.weighting, settings.selection.minStars ?? REFERENCE_MIN_STARS)
				integration.push({ sourceId: source.sourceId, path: source.path, bytes: source.bytes, mtimeMillis: source.mtimeMillis, cohortId, inverse, weight })
				sources.push({ sourceId: source.sourceId, digest: source.analysis!.digest!, weight })
				const seconds = (source.metadata.exposure.value ?? 0) / 1000000
				exposures.add(seconds)
				exposure += seconds
				calibration[cohortId] = members.find((cohort) => cohort.cohortId === cohortId)!.calibration ?? {}
			}

			const metadata = frames[0].source.metadata
			const channels = frames.some(({ source }) => source.metadata.cfa !== undefined) ? 3 : metadata.channels
			const objects = [...new Set(frames.flatMap(({ source }) => source.object ?? []))]
			const fingerprint = stableId(JSON.stringify({ version: INTEGRATION_VERSION, key, grid: [width, height, reference.sourceId], frames: integration.map(({ sourceId, weight, inverse }, index) => [sourceId, sources[index].digest, weight, inverse]), calibration, recipe }))
			const published = this.store.productByFingerprint(projectId, fingerprint)
			const reused = published && (await this.#productSummary(published)).status === 'ready' ? published : undefined
			const plan = integrationPlan(width, height, channels, frames.length, recipe.method, memoryBudget)
			if (!reused && !plan.fits) problem(`${name} needs about ${Math.ceil(plan.memoryBytes / 1024 ** 2)} MiB of memory; raise the memory budget or choose an average`, 'insufficientMemory')
			if (!reused && plan.diskBytes > freeBytes) problem(`${name} spills about ${Math.ceil(plan.diskBytes / 1024 ** 2)} MiB to a disk with ${Math.floor(freeBytes / 1024 ** 2)} MiB free`, 'insufficientSpace')

			if (!reused) {
				for (const [cohortId, cohortCalibration] of Object.entries(calibration)) {
					if (calibrations[cohortId]) continue
					const masters: Writable<AnalysisCalibration> = {}

					for (const [kind, pin] of pinsOf(cohortCalibration)) {
						const master = await this.masters.pinnedMaster(pin)
						if (!master) problem(`The ${kind} chosen for the ${name} frames is no longer available`, 'masterUnavailable')
						else masters[kind] = { path: master.path, fullScale: master.units === 'dimensionless' ? 1 : master.fullScaleDn }
					}

					calibrations[cohortId] = masters
				}
			}

			const header = productHeader(metadata, name, frames.length, { each: exposures.size === 1 ? [...exposures][0] : undefined, total: exposure }, objects.length === 1 ? objects[0] : undefined)
			groups.push({ groupKey: key, name, frames: frames.length, exposure, ...(reused && { reusedProductId: reused.productId }), plan, integration, sources, header, fingerprint, calibration })
		}

		if (groups.length === 0 && problems.length === 0) problem('No filter group has a frame to integrate', 'notReady')
		return { recipe, memoryBudget, freeBytes, groups, problems, width, height, referenceSourceId: reference.sourceId, calibrations, code }
	}

	// Answers what a run of a project would do, without starting it.
	async preflight(projectId: string, request: Omit<StackingRunRequest, 'token'>): Promise<StackingPreflight> {
		await this.ready()
		const { recipe, memoryBudget, freeBytes, groups, problems } = await this.#planRun(this.#project(projectId), request)
		const summaries: StackingPreflightGroup[] = []
		for (const { groupKey, name, frames, exposure, reusedProductId, plan } of groups) summaries.push({ groupKey, name, frames, exposure, ...(reusedProductId !== undefined && { reusedProductId }), plan })
		return { recipe, memoryBudget, freeBytes, groups: summaries, problems }
	}

	// Starts integrating a project as a job of this process; runs are not stored, only the masters they publish. A request
	// sent again with its token answers the job it started while this process keeps it. Refuses while another analysis or
	// run works, and while preflight reports a problem. Groups already published with the same inputs are reused; the
	// others are integrated on the worker, and each is published as soon as it is staged. The chosen masters are leased
	// until the run ends. Returns the job.
	async startRun(projectId: string, request: StackingRunRequest) {
		await this.ready()
		const project = this.#project(projectId)
		const known = this.#jobs.values().find((job) => job.type === 'integration' && job.projectId === projectId && job.token === request.token)
		if (known) return jobSummary(known)
		const key = `${projectId}:${request.token}`
		const starting = this.#runStarts.get(key)
		if (starting) return await starting
		this.#ensureIdle()

		const started = this.#settingUp('work', () => this.#startRun(project, request))
		this.#runStarts.set(key, started)

		try {
			return await started
		} finally {
			this.#runStarts.delete(key)
		}
	}

	// Plans and starts a run once startRun admitted it. The masters chosen are leased before the plan checks them, so none
	// can be deleted between its check and the run.
	async #startRun(project: StackingProject, request: StackingRunRequest) {
		const release = this.masters.lease(this.store.cohorts(project.projectId).flatMap((decision) => pinsOf(decision.calibration).map(([, pin]) => pin)))

		try {
			const plan = await this.#planRun(project, request)
			if (plan.problems.length > 0) throw new StackingError(plan.problems[0], 409, plan.code ?? 'notReady')
			return this.#runStarted(project, request, plan, release)
		} catch (error) {
			release()
			throw error
		}
	}

	// Starts the run of a plan with the masters it leased (release), or ends it at once when every group reuses its master.
	#runStarted(project: StackingProject, request: StackingRunRequest, plan: RunPlan, release: () => void) {
		const { projectId } = project

		const now = Date.now()
		const jobId = Bun.randomUUIDv7()
		const pending = plan.groups.filter((group) => group.reusedProductId === undefined)
		const job = this.#saveJob({
			jobId,
			projectId,
			type: 'integration',
			token: request.token,
			state: 'integrating',
			createdAt: now,
			updatedAt: now,
			found: pending.reduce((sum, group) => sum + group.frames, 0),
			bytes: 0,
			truncated: false,
			measured: 0,
			published: 0,
			recipe: plan.recipe,
			memoryBudget: plan.memoryBudget,
		})

		if (pending.length === 0) {
			release()
			const ended = this.#saveJob(job, { state: 'completed' })
			this.#changed()
			return jobSummary(ended)
		}

		const staging = this.store.stagingDirectory(jobId)
		const work: IntegrationWorkerRequest = {
			jobId,
			width: plan.width,
			height: plan.height,
			groups: pending.map((group, index) => ({ key: group.groupKey, frames: group.integration, header: group.header, staging: join(staging, String(index)) })),
			calibrations: plan.calibrations,
			recipe: plan.recipe,
			memoryBudget: plan.memoryBudget,
		}

		const controller = new AbortController()
		this.#scans.set(jobId, controller)
		this.#background(job, this.#integrate(job, plan, work, controller.signal).finally(release))
		return jobSummary(job)
	}

	// Runs an integration to its end, publishing each staged group in order; a failure ends in its job, whose error names
	// each filter group that failed and why, and the groups published before stay.
	async #integrate(job: StackingJob, plan: RunPlan, request: IntegrationWorkerRequest, signal: AbortSignal) {
		const byKey = new Map(plan.groups.map((group) => [group.groupKey, group]))
		const offsets = new Map<string, number>()
		let offset = 0
		let current = job
		// Master published, or why it failed, of each filter group integrated, by key.
		const outcomes = new Map<string, { readonly productId?: string; readonly error?: string }>()
		let published = 0
		let publishing = Promise.resolve()
		const gate = progressGate()

		for (const group of request.groups) {
			offsets.set(group.key, offset)
			offset += group.frames.length
		}

		const handlers = {
			onProgress: ({ group, frames, rowsCombined, rowsTotal }: { group: string; frames: number; rowsCombined: number; rowsTotal: number }) => {
				const measured = (offsets.get(group) ?? 0) + frames
				if (gate(measured !== current.measured || rowsCombined === rowsTotal)) current = this.#saveJob(current, { group: byKey.get(group)?.name, measured, rowsCombined, rowsTotal })
			},
			onStaged: (staged: StagedProduct) => {
				const group = byKey.get(staged.group)!
				// Publications run one after another; each one's failure stays in its group.
				publishing = publishing
					.then(async () => {
						outcomes.set(group.groupKey, { productId: await this.#publishProduct(job.projectId, plan, group, staged) })
						current = this.#saveJob(current, { published: ++published })
					})
					.catch((error: unknown) => {
						outcomes.set(group.groupKey, { error: Error.isError(error) ? error.message : 'The master could not be published' })
					})
			},
			onGroupFailed: (group: string, error: string) => outcomes.set(group, { error }),
		}

		let error: string | undefined

		try {
			await this.integrator.integrate(request, handlers, signal)
		} catch (failure) {
			if (!signal.aborted) error = Error.isError(failure) ? failure.message : 'The integration failed'
		} finally {
			await publishing
			this.#scans.delete(job.jobId)
			await rm(this.store.stagingDirectory(job.jobId), { recursive: true, force: true }).catch(() => undefined)
		}

		const complete = request.groups.every((group) => outcomes.get(group.key)?.productId !== undefined)
		const ended = signal.aborted ? 'cancelled' : error === undefined && complete ? 'completed' : 'failed'
		const groupErrors = plan.groups.flatMap((group) => {
			const reason = outcomes.get(group.groupKey)?.error
			return reason === undefined ? [] : [`${group.name}: ${reason}`]
		})
		const failed = error ?? (ended === 'failed' ? groupErrors.join('; ') || 'A filter group could not be integrated' : undefined)
		this.#saveJob(current, { state: ended, ...(failed !== undefined && { code: 'processingFailed' as const, error: failed }) })
		this.#changed()
	}

	// Makes a staged master visible: its frames and chosen masters are compared with what the run planned, the product is
	// recorded as publishing, the rename moves its directory into products/, and only then is it published. A crash between
	// them is finished on the next start from what the directory holds. Returns the product id; throws with a message that
	// holds no path, leaving what is published untouched.
	async #publishProduct(projectId: string, plan: RunPlan, group: GroupPlan, staged: StagedProduct) {
		for (const frame of group.integration) {
			const info = await stat(frame.path).catch(() => undefined)
			if (info?.size !== frame.bytes || info.mtimeMs !== frame.mtimeMillis) throw new Error('A frame changed while it was integrated')
		}

		for (const calibration of Object.values(group.calibration)) {
			for (const [, pin] of pinsOf(calibration)) if (!(await this.masters.pinnedMaster(pin))) throw new Error('A chosen master changed while it was integrated')
		}

		if (!this.store.project(projectId)) throw new Error('The project was deleted')
		const productId = Bun.randomUUIDv7()

		const product: StackingProduct = {
			productId,
			projectId,
			groupKey: group.groupKey,
			name: group.name,
			fingerprint: group.fingerprint,
			createdAt: Date.now(),
			contentDigest: staged.contentDigest,
			bytes: staged.bytes,
			coverageDigest: staged.coverageDigest,
			coverageBytes: staged.coverageBytes,
			width: plan.width,
			height: plan.height,
			channels: staged.channels,
			referenceSourceId: plan.referenceSourceId,
			frames: group.frames,
			exposure: group.exposure,
			recipe: plan.recipe,
			calibration: group.calibration,
			diagnostics: staged.diagnostics,
		}

		this.store.beginProduct(product, group.sources)

		try {
			await mkdir(this.store.productsDirectory, { recursive: true })
			await rename(staged.directory, this.store.productDirectory(productId))
		} catch {
			this.store.discardProduct(productId)
			throw new Error('The master could not be published')
		}

		this.store.setPublication(productId, 'published')
		this.#changed()
		return productId
	}

	// Lists what blocks a stack of a project, what an operator must accept, and what is worth knowing, with the memory a
	// stack is estimated to need. Reads no pixel.
	async validate(projectId: string): Promise<StackingValidation> {
		await this.ready()
		const project = this.#project(projectId)
		const findings: StackingFinding[] = []
		const facts = this.store.facts(projectId)
		const groups = filterGroups(facts)
		const cohorts = await this.#cohorts(projectId)
		const objects = [...new Set(facts.flatMap((fact) => (fact.role === 'light' && fact.object ? fact.object : [])))].sort()

		if (cohorts.length === 0) findings.push({ severity: 'blocker', code: 'noLights', message: 'No included light with an available file belongs to a filter group' })
		if (objects.length > 1) findings.push({ severity: 'review', code: 'multipleTargets', message: `Headers name ${objects.join(', ')}; check that every frame shows the same field` })

		for (const group of groups) {
			if (group.cohorts > 1) findings.push({ severity: 'warning', code: 'multipleSetups', groupKey: group.key, message: `${group.key} frames were taken with ${group.cohorts} acquisition settings, each calibrated with its own masters` })
		}

		for (const cohort of cohorts) {
			const where = { groupKey: cohort.groupKey, cohortId: cohort.cohortId }
			const exposure = cohort.sources[0].metadata.exposure.value
			const label = `${cohort.groupKey} frames${exposure === undefined ? '' : ` of ${exposure / 1000000} s`}`
			if (cohort.target.cameraId === undefined) findings.push({ severity: 'warning', code: 'unknownCamera', ...where, message: `No capture of this server recorded the camera of the ${label}; declare the equipment of the camera that took them to list their masters` })
			if (!cohort.calibration?.flat) findings.push({ severity: 'warning', code: 'partialCalibration', ...where, message: `The ${label} have no flat; vignetting and dust stay in the stack` })
			// A flat divides what is left once the pedestal is removed: dividing a pedestal by it imprints its dust and
			// vignetting inverted, so a flat without a dark or a bias blocks the stack instead of being a partial calibration.
			if (!cohort.calibration?.dark && !cohort.calibration?.bias) {
				if (cohort.calibration?.flat) findings.push({ severity: 'blocker', code: 'flatWithoutPedestal', ...where, message: `The ${label} have a flat but no dark or bias; their pedestal divided by the flat would imprint its dust and vignetting inverted, so choose a dark or a bias` })
				else findings.push({ severity: 'warning', code: 'partialCalibration', ...where, message: `The ${label} have no dark or bias; their pedestal stays in the stack` })
			}

			for (const [kind, pin] of pinsOf(cohort.calibration)) {
				if (!(await this.masters.pinnedMaster(pin))) findings.push({ severity: 'blocker', code: 'masterUnavailable', ...where, message: `The ${kind} chosen for the ${label} is no longer available; choose another` })
				else if (!cohort.candidates.some((candidate) => candidate.kind === kind && candidate.masterId === pin.masterId)) findings.push({ severity: 'blocker', code: 'masterIncompatible', ...where, message: `The ${kind} chosen for the ${label} no longer matches them; choose another` })
			}
		}

		findings.push(...this.#analysisFindings(project, cohorts))
		let samples = 0
		for (const { sources } of cohorts) samples = Math.max(samples, sources[0].metadata.width * sources[0].metadata.height * sources[0].metadata.channels)
		return { findings, ready: !findings.some((finding) => finding.severity === 'blocker'), samples, memoryBytes: samples * STACK_BYTES_PER_PIXEL }
	}

	// Lists what the latest analysis of a project leaves to do or out, by filter group: frames to measure, groups to
	// register again because frames or reference pins changed since, frames that could not be measured or registered, and
	// frames failing the quality thresholds.
	#analysisFindings(project: StackingProject, cohorts: readonly CohortState[]) {
		const findings: StackingFinding[] = []
		const groups = new Map<string, { name: string; sources: StackingSource[]; stale: string[] }>()

		for (const cohort of cohorts) {
			let group = groups.get(cohort.groupKey)

			if (!group) {
				group = { name: cohort.groupKey, sources: [], stale: [] }
				groups.set(cohort.groupKey, group)
			}

			for (const source of cohort.sources) {
				group.sources.push(source)
				if (source.analysis?.fingerprint !== analysisFingerprint(source, cohort.calibration)) group.stale.push(source.sourceId)
			}
		}

		const { analysis, settings } = project
		const projectReference = analysis?.referenceSourceId
		const usable = new Set(cohorts.flatMap((cohort) => cohort.sources.map((source) => source.sourceId)))
		const pinnedGroup = settings.referenceGroup
		const movedGroup = pinnedGroup !== undefined && analysis?.groups[pinnedGroup]?.referenceSourceId !== undefined && analysis.referenceGroup !== pinnedGroup
		const lostReference = projectReference === undefined || !usable.has(projectReference)
		const medians = groupMediansOf(cohorts)

		for (const [groupKey, { name, sources, stale }] of groups) {
			if (stale.length > 0) {
				findings.push({ severity: 'blocker', code: 'analysisStale', groupKey, sourceIds: stale, message: `Analyze the project: ${framesText(stale.length)} of ${name} ${counted(stale.length, 'was', 'were')} not measured as ${counted(stale.length, 'it is', 'they are')} now calibrated` })
				continue
			}

			const outcome = analysis?.groups[groupKey]
			const pinned = settings.references[groupKey]
			const pinnedFrame = pinned === undefined ? undefined : sources.find((source) => source.sourceId === pinned)
			const movedReference = pinnedFrame !== undefined && measured(pinnedFrame.analysis) && outcome?.referenceSourceId !== pinned
			const unregistered = sources.some((source) => measured(source.analysis) && (!source.analysis.registration || source.analysis.analyzedAt > analysis!.analyzedAt))

			if (!analysis || !outcome || (outcome.referenceSourceId !== undefined && !usable.has(outcome.referenceSourceId)) || movedReference || movedGroup || lostReference || unregistered) {
				findings.push({ severity: 'blocker', code: 'analysisStale', groupKey, message: `Analyze the project: ${name} must be registered again` })
				continue
			}

			const failed = sources.filter((source) => source.analysis?.error !== undefined).map((source) => source.sourceId)
			const unmatched = sources.filter((source) => source.analysis?.registration?.success === false).map((source) => source.sourceId)
			const groupMedians = medians.get(groupKey)
			const rejected = sources.filter((source) => source.analysis?.quality && stackingRejectionReasons(source.analysis.quality, settings.selection, groupMedians).length > 0).map((source) => source.sourceId)
			if (hasRelativeSelection(settings.selection) && !appliesRelativeSelection(groupMedians)) findings.push({ severity: 'warning', code: 'relativeSelectionSkipped', groupKey, message: `${name} has ${framesText(groupMedians?.frames ?? 0)} measured, too few for a median: its relative thresholds do not apply` })
			if (failed.length > 0) findings.push({ severity: 'warning', code: 'measurementFailed', groupKey, sourceIds: failed, message: `${framesText(failed.length)} of ${name} could not be measured and ${counted(failed.length, 'stays', 'stay')} out` })

			if (outcome.toProject?.success === false) {
				findings.push({ severity: 'blocker', code: 'registrationFailed', groupKey, message: `${name} does not register onto the project reference (${outcome.toProject.reason}); pin another reference` })
				continue
			}

			if (unmatched.length > 0)
				findings.push({ severity: 'warning', code: 'registrationFailed', groupKey, sourceIds: unmatched, message: `${framesText(unmatched.length)} of ${name} did not register onto ${counted(unmatched.length, 'its', 'their')} reference and ${counted(unmatched.length, 'stays', 'stay')} out` })
			if (rejected.length > 0) findings.push({ severity: 'warning', code: 'belowThresholds', groupKey, sourceIds: rejected, message: `${framesText(rejected.length)} of ${name} ${counted(rejected.length, 'fails', 'fail')} the quality thresholds and ${counted(rejected.length, 'stays', 'stay')} out` })
			const left = new Set([...failed, ...unmatched, ...rejected])
			if (sources.every((source) => left.has(source.sourceId))) findings.push({ severity: 'blocker', code: 'noLights', groupKey, message: `No frame of ${name} is left to stack` })
		}

		return findings
	}

	// Compares the frames of a project, or of every project, with the disk.
	async refresh(projectId?: string) {
		await this.ready()
		if (projectId !== undefined) this.#project(projectId)
		await this.#refreshFiles(projectId)
		this.#changed()
		return this.snapshot()
	}

	// Marks each frame available, missing, or changed by the size and modification time of its file; an unreadable
	// header stays corrupt.
	async #refreshFiles(projectId?: string) {
		const sources = this.store.sourcesOf(projectId)
		const changed = new Map<string, { sourceId: string; status: SourceStatus }[]>()
		let next = 0

		const check = async () => {
			for (let index = next++; index < sources.length; index = next++) {
				const source = sources[index]
				if (source.status === 'corrupt') continue
				const info = await stat(source.path).catch(() => undefined)
				const status: SourceStatus = !info ? 'missing' : info.size === source.bytes && info.mtimeMs === source.mtimeMillis ? 'available' : 'changed'
				if (status === source.status) continue
				const list = changed.get(source.projectId)
				const updated = { sourceId: source.sourceId, status }
				if (list) list.push(updated)
				else changed.set(source.projectId, [updated])
			}
		}

		await Promise.all(Array.from({ length: REFRESH_CONCURRENCY }, check))
		const now = Date.now()
		for (const [project, list] of changed) this.store.setStatuses(project, list, now)
	}

	// Starts looking at directories and files of the server for a project. The scan keeps running after this returns,
	// reports through its job, and leaves candidates to review. Throws when a path is missing or managed by the application.
	async startImport(projectId: string, { paths, recursive = true }: StackingImportRequest) {
		await this.ready()
		this.#project(projectId)

		for (const path of paths) {
			if (isWithin(path, this.managed)) throw new StackingError('This directory holds files of Nebulosa, not frames to stack', 400, 'managedPath')
			if (!(await stat(path).catch(() => undefined))) throw new StackingError(`${basename(path)} cannot be read`, 404, 'notFound')
		}

		const now = Date.now()
		const job = this.#saveJob({ jobId: Bun.randomUUIDv7(), projectId, type: 'import', state: 'scanning', createdAt: now, updatedAt: now, found: 0, bytes: 0, truncated: false })
		const controller = new AbortController()
		this.#scans.set(job.jobId, controller)
		this.#background(job, this.#scan(job, paths, recursive, controller.signal))
		return jobSummary(job)
	}

	// Runs a scan to its end; a failure ends in its job.
	async #scan(job: StackingJob, paths: readonly string[], recursive: boolean, signal: AbortSignal) {
		let current = job
		let reported = 0
		const candidates: (StackingImportCandidate & { readonly identity: string })[] = []
		const seen = new Set<string>()
		let truncated = false
		let found = 0
		let bytes = 0

		// Adds a file once, whichever path found it first.
		const add = (root: string, path: string, size: number, mtimeMillis: number, identity: string, inspection?: FileInspection, error?: string) => {
			if (seen.has(identity)) return
			seen.add(identity)
			candidates.push(this.#candidate(job.projectId, root, path, size, mtimeMillis, identity, inspection, error))
		}

		try {
			for (const root of paths) {
				const info = await stat(root)

				if (info.isDirectory()) {
					const scan = await scanDirectory({
						path: root,
						recursive: recursive,
						signal,
						progress: (files, size) => {
							if (found + files - reported < PROGRESS_STEP) return
							reported = found + files
							current = this.#saveJob(current, { found: found + files, bytes: bytes + size })
						},
					})

					truncated ||= scan.truncated
					for (const candidate of scan.candidates) add(root, candidate.path, candidate.bytes, candidate.mtimeMillis, candidate.identity, candidate.inspection, candidate.error)
				} else {
					signal.throwIfAborted()
					const identity = await fileIdentity(root)
					const inspection = await inspectFile(root).catch((error: unknown) => (Error.isError(error) ? error.message : String(error)))
					if (typeof inspection === 'string') add(root, root, info.size, info.mtimeMs, identity, undefined, inspection)
					else add(root, root, info.size, info.mtimeMs, identity, inspection, inspection ? undefined : 'The file holds no image')
				}

				found = candidates.length
				bytes = candidates.reduce((sum, candidate) => sum + candidate.bytes, 0)
			}

			const addable = candidates.filter((candidate) => isAddable(candidate))
			const lights = addable.filter((candidate) => candidate.role === 'light').length
			this.#saveJob(current, { state: 'completed', found, bytes, truncated, candidates, lights, unclassified: addable.length - lights })
		} catch (error) {
			if (signal.aborted) this.#saveJob(current, { state: 'cancelled' })
			else this.#saveJob(current, { state: 'failed', code: 'processingFailed', error: `The files could not be read (${errorCode(error) ?? 'unexpected error'})` })
		} finally {
			this.#scans.delete(job.jobId)
		}
	}

	// Describes a file found for review: its role in a project, or why it cannot join one.
	#candidate(projectId: string, root: string, path: string, bytes: number, mtimeMillis: number, identity: string, inspection?: FileInspection, error?: string) {
		const name = path === root ? basename(path) : relative(root, path)
		const known = this.store.hasIdentity(projectId, identity)
		const base = { path, name, bytes, mtimeMillis, identity, known, warnings: inspection?.warnings ?? [] }
		if (!inspection) return { ...base, error: error ?? 'The header could not be read' }

		const outcome = lightRoleOf(inspection)
		const managed = isWithin(path, this.managed)
		const rejected = managed ? 'A file of Nebulosa, not a frame to stack' : 'rejected' in outcome ? outcome.rejected : inspection.metadata.bitpix === 64 ? 'Frames with BITPIX 64 are not supported' : undefined
		return {
			...base,
			format: inspection.format,
			...('role' in outcome && { role: outcome.role }),
			...(rejected !== undefined && { rejected }),
			...(inspection.metadata.filter.value !== undefined && { filter: inspection.metadata.filter.value }),
			...(inspection.object !== undefined && { object: inspection.object }),
			...(inspection.observedAt !== undefined && Number.isFinite(inspection.observedAt) && { observedAt: inspection.observedAt }),
			metadata: inspection.metadata,
		}
	}

	// Returns a job.
	async job(jobId: string) {
		await this.ready()
		return jobSummary(this.#job(jobId))
	}

	// Lists what an import found.
	importCandidates(jobId: string, offset: number, limit: number): Page<StackingImportCandidate> {
		const candidates = this.#job(jobId).candidates ?? []
		const items: StackingImportCandidate[] = []

		for (const { identity: _, ...candidate } of candidates.slice(offset, offset + Math.min(limit, MAX_PAGE_SIZE))) items.push(candidate)

		return { items, total: candidates.length }
	}

	// Stops a server in place: aborts every job and the composition preview, so their workers end with the run that
	// started them instead of writing beside the next one. Resolves once the jobs ended, publications included, so the
	// database can be closed and the next run recover from the disk. Never rejects.
	async close() {
		for (const scan of this.#scans.values()) scan.abort(new DOMException('Stopped', 'AbortError'))
		this.#preview?.abort(new DOMException('Stopped', 'AbortError'))
		await Promise.all(Array.from(this.#running.values(), ({ done }) => done))
	}

	// Stops a server in place (close); stopServer awaits the end of the jobs first.
	[Symbol.dispose]() {
		void this.close()
	}

	// Follows the work of a job running in the background until it ends, so a deletion of its project and close can wait for
	// it. The work ends its job itself; a rejection that escapes it is logged.
	#background(job: StackingJob, work: Promise<unknown>) {
		const done = work.then(
			() => undefined,
			(error: unknown) => console.error(`The image stacking job ${job.jobId} failed`, error),
		)
		this.#running.set(job.jobId, { projectId: job.projectId, done: done.finally(() => this.#running.delete(job.jobId)) })
	}

	// Cancels the scan of an import or an analysis. Throws when it already ended.
	cancel(jobId: string) {
		const job = this.#job(jobId)
		const scan = this.#scans.get(jobId)
		if (!scan) throw new StackingError('This job has ended', 409, 'jobConflict')
		scan.abort(new DOMException('Cancelled', 'AbortError'))
		return jobSummary(job)
	}

	// Adds reviewed files to the project of an import: lights, and unclassified files either declared lights or kept
	// unclassified for later. Rejected, unreadable, already known, and skipped files stay out. Returns how many frames
	// entered.
	async commitImport(jobId: string, { paths, skipped = [], lights = [] }: StackingImportCommit) {
		await this.ready()
		const job = this.#job(jobId)
		if (job.type !== 'import' || job.state !== 'completed' || job.committed !== undefined) throw new StackingError('This import cannot be committed', 409, 'jobConflict')
		this.#project(job.projectId)

		const chosen = paths && new Set(paths)
		const left = new Set(skipped)
		const declaredLights = new Set(lights)
		const sources: StackingSource[] = []
		const identities = new Set<string>()

		for (const candidate of job.candidates ?? []) {
			if ((chosen && !chosen.has(candidate.path)) || left.has(candidate.path)) continue
			if (!isAddable(candidate) || identities.has(candidate.identity) || this.store.hasIdentity(job.projectId, candidate.identity)) continue
			identities.add(candidate.identity)

			const declared = candidate.role === 'unclassified' && declaredLights.has(candidate.path)
			const warnings = declared ? [...candidate.warnings, 'Declared a light by an operator'] : candidate.warnings
			const cameraId = this.captures.cameraOfPath(candidate.path)

			sources.push({
				sourceId: stackingSourceId(job.projectId, candidate.path),
				projectId: job.projectId,
				path: candidate.path,
				format: candidate.format,
				identity: candidate.identity,
				bytes: candidate.bytes,
				mtimeMillis: candidate.mtimeMillis,
				status: 'available',
				role: declared ? 'light' : candidate.role,
				filterKey: filterKeyOf(candidate.metadata.filter.value),
				...(cameraId !== undefined && { cameraId }),
				cohortKey: cohortKeyOf(candidate.metadata, cameraId),
				...(candidate.object !== undefined && { object: candidate.object }),
				...(candidate.observedAt !== undefined && { observedAt: candidate.observedAt }),
				metadata: candidate.metadata,
				warnings,
			})
		}

		this.store.putSources(job.projectId, sources, Date.now())
		this.#saveJob(job, { candidates: undefined, committed: sources.length })
		this.#changed()
		return { committed: sources.length }
	}
}

// Answers a failure of a route with its status and code.
function failure(error: unknown) {
	if (error instanceof StackingError) return errorResponse(error.message, error.status, error.code)
	return errorResponse(Error.isError(error) ? error.message : String(error), 500, 'processingFailed')
}

// Runs a handler, answering its result as JSON.
async function answer(handler: () => unknown, status = 200) {
	try {
		return Response.json(await handler(), { status })
	} catch (error) {
		return failure(error)
	}
}

// Reads a page of a query string.
function pageOf(request: Request) {
	const { searchParams } = new URL(request.url)
	return { searchParams, offset: Number(searchParams.get('offset')) || 0, limit: Number(searchParams.get('limit')) || DEFAULT_PAGE_SIZE }
}

// Routes of Image Stacking. None of them needs a connection or touches a device.
export function createImageStackingRoutes(stacking: ImageStacking) {
	return {
		'/api/image-stacking': {
			GET: () =>
				answer(async () => {
					await stacking.ready()
					return stacking.snapshot()
				}),
		},
		'/api/image-stacking/refresh': {
			POST: () => answer(() => stacking.refresh()),
		},
		'/api/image-stacking/projects': {
			GET: () => answer(() => stacking.projects()),
			POST: async (request) => {
				const body = (await request.json()) as { readonly name: string }
				return answer(() => stacking.createProject(body), 201)
			},
		},
		'/api/image-stacking/projects/:projectId': {
			GET: ({ params }) => answer(() => stacking.project(params.projectId)),
			PATCH: async (request) => {
				const body = (await request.json()) as { readonly name: string; readonly revision: number }
				return answer(() => stacking.updateProject(request.params.projectId, body))
			},
			DELETE: ({ params }) => answer(() => stacking.deleteProject(params.projectId)),
		},
		'/api/image-stacking/projects/:projectId/settings': {
			PUT: async (request) => {
				const body = (await request.json()) as StackingSettings
				return answer(() => stacking.updateSettings(request.params.projectId, body))
			},
		},
		'/api/image-stacking/projects/:projectId/cohorts': {
			GET: ({ params }) => answer(() => stacking.cohorts(params.projectId)),
		},
		'/api/image-stacking/projects/:projectId/cohorts/:cohortId': {
			PATCH: async (request) => {
				const body = (await request.json()) as StackingCohortPatch
				return answer(() => stacking.updateCohort(request.params.projectId, request.params.cohortId, body))
			},
		},
		'/api/image-stacking/projects/:projectId/analyses': {
			POST: ({ params }) => answer(() => stacking.startAnalysis(params.projectId), 202),
		},
		'/api/image-stacking/projects/:projectId/validation': {
			GET: ({ params }) => answer(() => stacking.validate(params.projectId)),
		},
		'/api/image-stacking/projects/:projectId/refresh': {
			POST: ({ params }) => answer(() => stacking.refresh(params.projectId)),
		},
		'/api/image-stacking/projects/:projectId/imports': {
			POST: async (request) => {
				const body = (await request.json()) as StackingImportRequest
				return answer(() => stacking.startImport(request.params.projectId, body), 202)
			},
		},
		'/api/image-stacking/projects/:projectId/frames': {
			GET: (request) => {
				const { searchParams, offset, limit } = pageOf(request)
				const included = searchParams.get('included')
				const filter = {
					group: searchParams.get('group') ?? undefined,
					role: (searchParams.get('role') as StackingRole | null) ?? undefined,
					status: (searchParams.get('status') as SourceStatus | null) ?? undefined,
					included: included === null ? undefined : included === 'true',
					search: searchParams.get('search') || undefined,
				}
				return answer(() => stacking.frames(request.params.projectId, filter, offset, limit))
			},
		},
		'/api/image-stacking/projects/:projectId/groups': {
			GET: ({ params }) => answer(() => stacking.groups(params.projectId)),
		},
		'/api/image-stacking/frames/:sourceId': {
			GET: ({ params }) => answer(() => stacking.frame(params.sourceId)),
			PATCH: async (request) => {
				const body = (await request.json()) as StackingSourcePatch
				return answer(() => stacking.updateFrame(request.params.sourceId, body))
			},
			DELETE: ({ params }) => answer(() => stacking.removeFrame(params.sourceId)),
		},
		'/api/image-stacking/imports/:jobId': {
			GET: ({ params }) => answer(() => stacking.job(params.jobId)),
		},
		'/api/image-stacking/imports/:jobId/candidates': {
			GET: (request) => {
				const { offset, limit } = pageOf(request)
				return answer(() => stacking.importCandidates(request.params.jobId, offset, limit))
			},
		},
		'/api/image-stacking/imports/:jobId/cancel': {
			POST: ({ params }) => answer(() => stacking.cancel(params.jobId)),
		},
		'/api/image-stacking/projects/:projectId/preflight': {
			POST: async (request) => {
				const body = (await request.json()) as Omit<StackingRunRequest, 'token'>
				return answer(() => stacking.preflight(request.params.projectId, body))
			},
		},
		'/api/image-stacking/projects/:projectId/runs': {
			POST: async (request) => {
				const body = (await request.json()) as StackingRunRequest
				return answer(() => stacking.startRun(request.params.projectId, body), 202)
			},
		},
		'/api/image-stacking/projects/:projectId/products': {
			GET: ({ params }) => answer(() => stacking.products(params.projectId)),
		},
		'/api/image-stacking/products/:productId': {
			GET: ({ params }) => answer(() => stacking.product(params.productId)),
			DELETE: ({ params }) => answer(() => stacking.deleteProduct(params.productId)),
		},
		'/api/image-stacking/projects/:projectId/compositions/validate': {
			POST: async (request) => {
				const body = (await request.json()) as StackingComposition
				return answer(() => stacking.validateComposition(request.params.projectId, body))
			},
		},
		'/api/image-stacking/projects/:projectId/compositions/preview': {
			POST: async (request) => {
				const body = (await request.json()) as StackingComposition

				try {
					return new Response(await stacking.previewComposition(request.params.projectId, body), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })
				} catch (error) {
					return failure(error)
				}
			},
		},
		'/api/image-stacking/projects/:projectId/compositions': {
			POST: async (request) => {
				const body = (await request.json()) as StackingComposition
				return answer(() => stacking.startComposition(request.params.projectId, body), 202)
			},
		},
		'/api/image-stacking/projects/:projectId/composites': {
			GET: ({ params }) => answer(() => stacking.composites(params.projectId)),
		},
		'/api/image-stacking/composites/:compositeId': {
			GET: ({ params }) => answer(() => stacking.composite(params.compositeId)),
			DELETE: ({ params }) => answer(() => stacking.deleteComposite(params.compositeId)),
		},
		'/api/image-stacking/compositions/:jobId/cancel': {
			POST: ({ params }) => answer(() => stacking.cancel(params.jobId)),
		},
		'/api/image-stacking/runs/:runId/cancel': {
			POST: ({ params }) => answer(() => stacking.cancel(params.runId)),
		},
		'/api/image-stacking/analyses/:jobId/cancel': {
			POST: ({ params }) => answer(() => stacking.cancel(params.jobId)),
		},
		'/api/image-stacking/imports/:jobId/commit': {
			POST: async (request) => {
				const body = (await request.json()) as StackingImportCommit
				return answer(() => stacking.commitImport(request.params.jobId, body))
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}

// Returns the medians of the measured frames of each filter group of cohorts, by group key.
function groupMediansOf(cohorts: Iterable<{ readonly groupKey: string; readonly sources: readonly Pick<StackingSource, 'analysis'>[] }>): Map<string, StackingGroupMedians> {
	const qualities = new Map<string, SubframeQualityMetrics[]>()

	for (const { groupKey, sources } of cohorts) {
		const group = qualities.get(groupKey) ?? []
		for (const source of sources) if (source.analysis?.quality) group.push(source.analysis.quality)
		qualities.set(groupKey, group)
	}

	return new Map(Array.from(qualities, ([key, group]) => [key, stackingGroupMedians(group)]))
}
