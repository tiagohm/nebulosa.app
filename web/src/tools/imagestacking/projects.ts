import type {
	ImageStackingSnapshot,
	Page,
	ServerEvent,
	SourceStatus,
	StackingCohort,
	StackingCohortPatch,
	StackingCompositeDetail,
	StackingCompositeSummary,
	StackingComposition,
	StackingCompositionValidation,
	StackingFilterGroup,
	StackingFrameSummary,
	StackingImportCandidate,
	StackingImportCommit,
	StackingJobSummary,
	StackingPreflight,
	StackingProductDetail,
	StackingProductSummary,
	StackingProjectDetail,
	StackingRecipe,
	StackingRole,
	StackingRunRequest,
	StackingSettings,
	StackingSourceDetail,
	StackingSourcePatch,
	StackingValidation,
} from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError, tryFetchJson } from '../../http'

// Image Stacking as this tab knows it. The server owns every project, frame, and job, so this store only mirrors them: a
// snapshot on every socket (re)open and on every change event, jobs as they change, and the project, its groups, its
// cohorts, its validation, its products, composites, and runs, what a run or a composition would do, and a page of its
// frames fetched when the view asks. A new epoch means a new server process, whose counters start over; a
// snapshot older than one applied is dropped, and a response that arrives after a newer request of its kind is ignored.
// Nothing here decides a role, a filter, a group, or a calibration: the tool shows what the server answers.

// Filters of the list of frames of a project.
export interface StackingFrameFilter {
	// Key of one filter group; the empty key is the lights without a filter.
	readonly group?: string
	// Role.
	readonly role?: StackingRole
	// State of the file.
	readonly status?: SourceStatus
	// Only included, or only left out, frames.
	readonly included?: boolean
	// Text of a file name.
	readonly search?: string
}

// Image Stacking state of the tab.
export interface ImageStackingRuntime {
	// Latest snapshot of the server.
	snapshot?: ImageStackingSnapshot
	// Jobs this tab has seen, by job id.
	jobs: Record<string, StackingJobSummary>
	// Change counter, which a view watches to fetch what it shows again.
	changes: number
	// Project shown, its filter groups, its cohorts, what blocks its stack, and the page of its frames shown.
	project?: StackingProjectDetail
	groups?: StackingFilterGroup[]
	cohorts?: StackingCohort[]
	validation?: StackingValidation
	// Masters of the project shown, newest first, and what a run would do with the recipe shown.
	products?: StackingProductSummary[]
	preflight?: StackingPreflight
	// Composites of the project shown, newest first, and the validation of the composition shown.
	composites?: StackingCompositeSummary[]
	composition?: StackingCompositionValidation
	frames?: Page<StackingFrameSummary>
	// Frame shown in detail, with its path.
	frame?: StackingSourceDetail
	// Whether the frame asked for in detail is not in the project any more, or could not be read.
	frameMissing?: true
	// Import job another tool started (such as a campaign stacked), whose review the view of its project opens once.
	review?: string
	// Whether a page of frames is on its way.
	loading: boolean
	// Commands of this tab waiting for the server, by key.
	pending: Record<string, boolean>
	// Why a command of this tab failed, by key; cleared by its next command.
	errors: Record<string, string>
	// Recipe and memory an operator edits for the next run of each project, by project id, kept while the tab lives so
	// leaving Integration and coming back keeps them.
	drafts: Record<string, IntegrationDraft>
}

// Recipe and memory of the next run of a project, as an operator edits them.
export interface IntegrationDraft {
	readonly recipe: StackingRecipe
	// Memory of the integration, in GiB (0.25 to 64).
	readonly memory: number
}

// Image Stacking state of the tab.
export const imageStackingRuntime = proxy<ImageStackingRuntime>({ jobs: {}, changes: 0, loading: false, pending: {}, errors: {}, drafts: {} })

// Base of the routes of Image Stacking.
const BASE_URL = '/api/image-stacking'

// Rows of a page of frames.
export const STACKING_PAGE_SIZE = 50

// Number of the latest request of each kind, so a late response is dropped.
const requests: Record<string, number> = {}

// Keeps the recipe and memory an operator edits for the next run of a project.
export function editStackingDraft(state: ImageStackingRuntime, projectId: string, draft: IntegrationDraft) {
	state.drafts[projectId] = draft
}

// Returns whether a job ended.
export function jobEnded(job: Pick<StackingJobSummary, 'state'>) {
	return job.state !== 'scanning' && job.state !== 'analyzing' && job.state !== 'integrating' && job.state !== 'composing'
}

// Replaces what a new server process makes meaningless.
function adoptEpoch(state: ImageStackingRuntime, epoch: string) {
	if (state.snapshot && state.snapshot.epoch !== epoch) {
		state.snapshot = undefined
		state.jobs = {}
	}
}

// Records a job unless the tab knows a later update of it. The events of a job raise the revision of the server without
// changing the snapshot the tab keeps, so a snapshot taken before a job ended may pass the revision of the snapshot and
// must not bring that job back.
function recordJob(state: ImageStackingRuntime, job: StackingJobSummary) {
	const known = state.jobs[job.jobId]
	if (!known || known.updatedAt <= job.updatedAt) state.jobs[job.jobId] = job
}

// Applies a snapshot, unless a newer one of the same process was applied.
function applySnapshot(state: ImageStackingRuntime, snapshot: ImageStackingSnapshot) {
	adoptEpoch(state, snapshot.epoch)
	if (state.snapshot && state.snapshot.revision > snapshot.revision) return
	state.snapshot = snapshot
	for (const job of snapshot.jobs) recordJob(state, job)
	state.changes++
}

// Applies an Image Stacking event; any other event is ignored.
export function handleImageStackingEvent(state: ImageStackingRuntime, event: ServerEvent) {
	if (event.type === 'imageStacking:changed') {
		applySnapshot(state, event.snapshot)
	} else if (event.type === 'imageStacking:jobUpdated') {
		adoptEpoch(state, event.epoch)
		recordJob(state, event.job)
	}
}

// Fetches the snapshot; the server being away leaves what is known.
export async function refreshImageStacking(state: ImageStackingRuntime, request: ApiFetch = browserFetch) {
	try {
		const response = await request(BASE_URL)
		if (response.ok) applySnapshot(state, (await response.json()) as ImageStackingSnapshot)
	} catch {
		// The server is unreachable; the next socket open refreshes the snapshot.
	}
}

// Awaits the answer of a request of a kind, wrapped, or undefined when a newer request of that kind was made meanwhile.
async function latest<T>(key: string, answer: Promise<T>): Promise<{ readonly value: T } | undefined> {
	const number = (requests[key] = (requests[key] ?? 0) + 1)
	const value = await answer
	return requests[key] === number ? { value } : undefined
}

// Builds the query string of a page of frames.
export function framesQuery(filter: StackingFrameFilter, page: number) {
	const parameters = new URLSearchParams({ offset: String(page * STACKING_PAGE_SIZE), limit: String(STACKING_PAGE_SIZE) })
	if (filter.group !== undefined) parameters.set('group', filter.group)
	if (filter.role) parameters.set('role', filter.role)
	if (filter.status) parameters.set('status', filter.status)
	if (filter.included !== undefined) parameters.set('included', String(filter.included))
	if (filter.search) parameters.set('search', filter.search)
	return parameters.toString()
}

// Path of a project.
function projectUrl(projectId: string) {
	return `${BASE_URL}/projects/${encodeURIComponent(projectId)}`
}

// Fetches a project with its filter groups, cohorts, validation, products, and runs; absent, or one the server does not
// know, clears them.
export async function loadStackingProject(state: ImageStackingRuntime, projectId: string | undefined, request: ApiFetch = browserFetch) {
	if (projectId === undefined) {
		for (const key of ['project', 'groups', 'cohorts', 'validation', 'products', 'composites']) requests[key] = (requests[key] ?? 0) + 1
		state.project = undefined
		state.groups = undefined
		state.cohorts = undefined
		state.validation = undefined
		state.products = undefined
		state.composites = undefined
		return
	}

	// Another project drops what the previous one showed and asked for, so nothing of it is shown or edited under this one.
	if (state.project?.projectId !== projectId) {
		for (const key of ['preflight', 'frames', 'frame', 'composition']) requests[key] = (requests[key] ?? 0) + 1
		state.preflight = undefined
		state.frames = undefined
		state.frame = undefined
		delete state.frameMissing
		state.composition = undefined
	}

	const url = projectUrl(projectId)
	const [project, groups, cohorts, validation, products, composites] = await Promise.all([
		latest('project', tryFetchJson<StackingProjectDetail>(url, request)),
		latest('groups', tryFetchJson<StackingFilterGroup[]>(`${url}/groups`, request)),
		latest('cohorts', tryFetchJson<StackingCohort[]>(`${url}/cohorts`, request)),
		latest('validation', tryFetchJson<StackingValidation>(`${url}/validation`, request)),
		latest('products', tryFetchJson<StackingProductSummary[]>(`${url}/products`, request)),
		latest('composites', tryFetchJson<StackingCompositeSummary[]>(`${url}/composites`, request)),
	])
	if (project) state.project = project.value
	if (groups) state.groups = groups.value
	if (cohorts) state.cohorts = cohorts.value
	if (validation) state.validation = validation.value
	if (products) state.products = products.value
	if (composites) state.composites = composites.value
}

// Fetches what a composition of a project would do; absent clears it, and a failure leaves the last answer.
export async function loadCompositionValidation(state: ImageStackingRuntime, projectId: string, composition: StackingComposition | undefined, request: ApiFetch = browserFetch) {
	if (!composition) {
		requests.composition = (requests.composition ?? 0) + 1
		state.composition = undefined
		return
	}

	const answer = await latest(
		'composition',
		request(`${projectUrl(projectId)}/compositions/validate`, jsonInit('POST', composition)).then(
			async (response) => (response.ok ? ((await response.json()) as StackingCompositionValidation) : undefined),
			() => undefined,
		),
	)
	if (answer?.value) state.composition = answer.value
}

// Answer of a preview of a composition: its JPEG, a refusal with why, or superseded by a newer preview, of this tab or
// another, since the server computes only the latest.
export type CompositionPreviewAnswer = { readonly status: 'ok'; readonly blob: Blob } | { readonly status: 'superseded' } | { readonly status: 'failed'; readonly error: string }

// Fetches the preview of a composition as a JPEG; undefined when the request was aborted.
export async function loadCompositionPreview(projectId: string, composition: StackingComposition, signal?: AbortSignal, request: ApiFetch = browserFetch): Promise<CompositionPreviewAnswer | undefined> {
	try {
		const response = await request(`${projectUrl(projectId)}/compositions/preview`, jsonInit('POST', composition, signal))
		if (response.ok) return { status: 'ok', blob: await response.blob() }
		const body = (await response
			.clone()
			.json()
			.catch(() => undefined)) as { readonly code?: string } | undefined
		return body?.code === 'superseded' ? { status: 'superseded' } : { status: 'failed', error: await responseError(response) }
	} catch (error) {
		return signal?.aborted ? undefined : { status: 'failed', error: error instanceof Error ? error.message : 'The preview failed' }
	}
}

// Fetches a composite with the path of its file.
export function loadStackingComposite(compositeId: string, request: ApiFetch = browserFetch) {
	return tryFetchJson<StackingCompositeDetail>(`${BASE_URL}/composites/${encodeURIComponent(compositeId)}`, request)
}

// Fetches what a run of a project would do with a recipe; a failure leaves the last answer.
export async function loadStackingPreflight(state: ImageStackingRuntime, projectId: string, body: Omit<StackingRunRequest, 'token'>, request: ApiFetch = browserFetch) {
	const answer = await latest(
		'preflight',
		request(`${projectUrl(projectId)}/preflight`, jsonInit('POST', body)).then(
			async (response) => (response.ok ? ((await response.json()) as StackingPreflight) : undefined),
			() => undefined,
		),
	)
	if (answer?.value) state.preflight = answer.value
}

// Fetches a product with the paths of its files.
export function loadStackingProduct(productId: string, request: ApiFetch = browserFetch) {
	return tryFetchJson<StackingProductDetail>(`${BASE_URL}/products/${encodeURIComponent(productId)}`, request)
}

// Fetches a page of frames of a project.
export async function loadStackingFrames(state: ImageStackingRuntime, projectId: string, filter: StackingFrameFilter, page: number, request: ApiFetch = browserFetch) {
	state.loading = true
	const frames = await latest('frames', tryFetchJson<Page<StackingFrameSummary>>(`${projectUrl(projectId)}/frames?${framesQuery(filter, page)}`, request))
	if (!frames) return
	state.loading = false
	if (frames.value) state.frames = frames.value
}

// Fetches a frame with its path; absent clears it.
export async function loadStackingFrame(state: ImageStackingRuntime, sourceId: string | undefined, request: ApiFetch = browserFetch) {
	if (sourceId === undefined) {
		requests.frame = (requests.frame ?? 0) + 1
		state.frame = undefined
		delete state.frameMissing
		return
	}

	const frame = await latest('frame', tryFetchJson<StackingSourceDetail>(`${BASE_URL}/frames/${encodeURIComponent(sourceId)}`, request))
	if (!frame) return
	state.frame = frame.value
	if (frame.value) delete state.frameMissing
	else state.frameMissing = true
}

// Sends a command and records its failure. Resolves its JSON answer, or undefined when it failed.
async function command<T>(state: ImageStackingRuntime, key: string, url: string, init: RequestInit, request: ApiFetch): Promise<T | undefined> {
	if (state.pending[key]) return undefined
	state.pending[key] = true
	delete state.errors[key]

	try {
		const response = await request(url, init)

		if (!response.ok) {
			state.errors[key] = await responseError(response)
			return undefined
		}

		return (await response.json()) as T
	} catch {
		state.errors[key] = 'Unable to reach the server.'
		return undefined
	} finally {
		delete state.pending[key]
	}
}

// Creates a project.
export function createStackingProject(state: ImageStackingRuntime, name: string, request: ApiFetch = browserFetch) {
	return command<StackingProjectDetail>(state, 'project', `${BASE_URL}/projects`, jsonInit('POST', { name }), request)
}

// Renames a project from the revision it was edited from.
export function renameStackingProject(state: ImageStackingRuntime, projectId: string, name: string, revision: number, request: ApiFetch = browserFetch) {
	return command<StackingProjectDetail>(state, 'project', projectUrl(projectId), jsonInit('PATCH', { name, revision }), request)
}

// Deletes a project; its frames stay on the disk.
export function deleteStackingProject(state: ImageStackingRuntime, projectId: string, request: ApiFetch = browserFetch) {
	return command(state, 'project', projectUrl(projectId), { method: 'DELETE' }, request)
}

// Compares the frames of a project with the disk.
export function refreshStackingProject(state: ImageStackingRuntime, projectId: string, request: ApiFetch = browserFetch) {
	return command(state, 'refresh', `${projectUrl(projectId)}/refresh`, jsonInit('POST'), request)
}

// Starts looking at directories and files of the server for a project, and records the job it answers; its progress
// arrives as events. A recorded job leaves the tab only with a new epoch, so an import whose job is gone ended with the
// server process that ran it.
export async function startStackingImport(state: ImageStackingRuntime, projectId: string, paths: readonly string[], recursive: boolean, request: ApiFetch = browserFetch) {
	const job = await command<StackingJobSummary>(state, 'import', `${projectUrl(projectId)}/imports`, jsonInit('POST', { paths, recursive }), request)
	if (job) recordJob(state, job)
	return job
}

// Records an import another tool started for a project and asks the view of that project to open its review.
export function reviewStackingImport(state: ImageStackingRuntime, job: StackingJobSummary) {
	recordJob(state, job)
	state.review = job.jobId
}

// Fetches what an import found.
export function loadStackingCandidates(jobId: string, page: number, request: ApiFetch = browserFetch) {
	return tryFetchJson<Page<StackingImportCandidate>>(`${BASE_URL}/imports/${encodeURIComponent(jobId)}/candidates?offset=${page * STACKING_PAGE_SIZE}&limit=${STACKING_PAGE_SIZE}`, request)
}

// Cancels the scan of an import.
export function cancelStackingImport(state: ImageStackingRuntime, jobId: string, request: ApiFetch = browserFetch) {
	return command(state, `import:${jobId}`, `${BASE_URL}/imports/${encodeURIComponent(jobId)}/cancel`, jsonInit('POST'), request)
}

// Adds reviewed files to the project of an import.
export function commitStackingImport(state: ImageStackingRuntime, jobId: string, body: StackingImportCommit, request: ApiFetch = browserFetch) {
	return command<{ readonly committed: number }>(state, 'import', `${BASE_URL}/imports/${encodeURIComponent(jobId)}/commit`, jsonInit('POST', body), request)
}

// Changes what an operator decides about a frame.
export function updateStackingFrame(state: ImageStackingRuntime, sourceId: string, patch: StackingSourcePatch, request: ApiFetch = browserFetch) {
	return command<StackingSourceDetail>(state, `frame:${sourceId}`, `${BASE_URL}/frames/${encodeURIComponent(sourceId)}`, jsonInit('PATCH', patch), request)
}

// Takes a frame out of its project; its file stays where it is.
export function removeStackingFrame(state: ImageStackingRuntime, sourceId: string, request: ApiFetch = browserFetch) {
	return command(state, `frame:${sourceId}`, `${BASE_URL}/frames/${encodeURIComponent(sourceId)}`, { method: 'DELETE' }, request)
}

// Records what an operator decides about a cohort: its camera, or its calibration.
export function updateStackingCohort(state: ImageStackingRuntime, projectId: string, cohortId: string, patch: StackingCohortPatch, request: ApiFetch = browserFetch) {
	return command<StackingCohort>(state, `cohort:${cohortId}`, `${projectUrl(projectId)}/cohorts/${encodeURIComponent(cohortId)}`, jsonInit('PATCH', patch), request)
}

// Replaces the reference pins and quality thresholds of a project.
export function updateStackingSettings(state: ImageStackingRuntime, projectId: string, settings: StackingSettings, request: ApiFetch = browserFetch) {
	return command<StackingProjectDetail>(state, 'settings', `${projectUrl(projectId)}/settings`, jsonInit('PUT', settings), request)
}

// Starts measuring and registering the frames of a project; its progress arrives as events.
export function startStackingAnalysis(state: ImageStackingRuntime, projectId: string, request: ApiFetch = browserFetch) {
	return command<StackingJobSummary>(state, 'analysis', `${projectUrl(projectId)}/analyses`, jsonInit('POST'), request)
}

// Cancels an analysis; what it measured stays.
export function cancelStackingAnalysis(state: ImageStackingRuntime, jobId: string, request: ApiFetch = browserFetch) {
	return command(state, `analysis:${jobId}`, `${BASE_URL}/analyses/${encodeURIComponent(jobId)}/cancel`, jsonInit('POST'), request)
}

// Starts integrating a project and answers its job; its progress arrives as events. The token makes a repeated request answer the same job.
export function startStackingRun(state: ImageStackingRuntime, projectId: string, body: StackingRunRequest, request: ApiFetch = browserFetch) {
	return command<StackingJobSummary>(state, 'run', `${projectUrl(projectId)}/runs`, jsonInit('POST', body), request)
}

// Cancels a run; the masters it published stay.
export function cancelStackingRun(state: ImageStackingRuntime, runId: string, request: ApiFetch = browserFetch) {
	return command(state, `run:${runId}`, `${BASE_URL}/runs/${encodeURIComponent(runId)}/cancel`, jsonInit('POST'), request)
}

// Deletes a product with its files.
export function deleteStackingProduct(state: ImageStackingRuntime, productId: string, request: ApiFetch = browserFetch) {
	return command(state, `product:${productId}`, `${BASE_URL}/products/${encodeURIComponent(productId)}`, { method: 'DELETE' }, request)
}

// Starts composing a composition; its progress arrives as events, or the published composite with its inputs answers.
export function startStackingComposition(state: ImageStackingRuntime, projectId: string, composition: StackingComposition, request: ApiFetch = browserFetch) {
	return command<{ readonly job?: StackingJobSummary; readonly composite?: StackingCompositeSummary; readonly reused?: boolean }>(state, 'compose', `${projectUrl(projectId)}/compositions`, jsonInit('POST', composition), request)
}

// Cancels a composition.
export function cancelStackingComposition(state: ImageStackingRuntime, jobId: string, request: ApiFetch = browserFetch) {
	return command(state, `compose:${jobId}`, `${BASE_URL}/compositions/${encodeURIComponent(jobId)}/cancel`, jsonInit('POST'), request)
}

// Deletes a composite with its file; its masters stay.
export function deleteStackingComposite(state: ImageStackingRuntime, compositeId: string, request: ApiFetch = browserFetch) {
	return command(state, `composite:${compositeId}`, `${BASE_URL}/composites/${encodeURIComponent(compositeId)}`, { method: 'DELETE' }, request)
}

// Returns the latest job of a type of a project this tab has seen, or undefined before one.
export function latestJob(jobs: Readonly<Record<string, StackingJobSummary>>, projectId: string, type: StackingJobSummary['type']) {
	let latest: StackingJobSummary | undefined
	for (const job of Object.values(jobs)) if (job.type === type && job.projectId === projectId && (!latest || job.createdAt > latest.createdAt)) latest = job
	return latest
}
