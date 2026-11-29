import type {
	CalibrationGroupDetail,
	CalibrationGroupSummary,
	CalibrationJobSummary,
	CalibrationKind,
	CalibrationLibrarySnapshot,
	CalibrationMasterDetail,
	CalibrationMasterSummary,
	CalibrationSource,
	CalibrationSourceSummary,
	ImportCandidatePage,
	ImportCommit,
	MasterRequest,
	MasterRequestResult,
	OverridableField,
	Page,
	RecipeValidation,
	ServerEvent,
	SourceStatus,
} from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError, tryFetchJson } from '../http'
import type { ViewEntry } from '../profile/view'

// The Calibration Library as this tab knows it. The server owns every frame, master, and job, so this store only mirrors
// them: a snapshot on every socket (re)open and on every change event, jobs as they change (which no list shows: a group
// follows its own build), and pages and details fetched
// when a view asks. A new epoch means a new server process, whose counters start over; a snapshot older than one applied is
// dropped, and a page that arrives after a newer request is ignored. Nothing here decides whether frames are compatible:
// the tool shows the reasons the server gives. The store lives outside the tool because the wizards of the camera tabs show
// the state of their masters too. Whether a removal also deletes files is a preference of this browser, kept in its storage.

// Filters of the lists of frames and groups.
export interface CalibrationFilter {
	// Role.
	readonly kind?: CalibrationKind
	// Camera of the Equipment Catalog.
	readonly cameraId?: string
	// State of the file, for frames.
	readonly status?: SourceStatus
	// Text of a file name, for frames.
	readonly search?: string
}

// Calibration Library state of the tab.
export interface CalibrationLibraryRuntime {
	// Latest snapshot of the server.
	summary?: CalibrationLibrarySnapshot
	// Jobs this tab has seen, by job id.
	jobs: Record<string, CalibrationJobSummary>
	// Change counter, which a view watches to fetch its page again.
	changes: number
	// Pages of the view shown.
	groups?: Page<CalibrationGroupSummary>
	sources?: Page<CalibrationSourceSummary>
	masters?: Page<CalibrationMasterSummary>
	// Group shown in detail, and the master shown.
	group?: CalibrationGroupDetail
	master?: CalibrationMasterDetail
	// Frame shown in detail, with its path.
	source?: CalibrationSource
	// Lists whose page is on its way.
	loading: Partial<Record<CalibrationList, boolean>>
	// Commands of this tab waiting for the server, by key.
	pending: Record<string, boolean>
	// Why a command of this tab failed, by key; cleared by its next command.
	errors: Record<string, string>
}

// Calibration Library state of the tab.
export const calibrationLibraryRuntime = proxy<CalibrationLibraryRuntime>({ jobs: {}, changes: 0, loading: {}, pending: {}, errors: {} })

// How this browser removes frames from the library.
export interface CalibrationLibraryView {
	// Whether removing a frame or a group also deletes its files from the disk; off unless the operator turned it on.
	deleteFiles: boolean
}

// How this browser removes frames, kept across its restarts (calibrationLibraryViewEntry).
export const calibrationLibraryView = proxy<CalibrationLibraryView>({ deleteFiles: false })

// Keeps how this browser removes frames from the library.
export function calibrationLibraryViewEntry(view: CalibrationLibraryView): ViewEntry {
	return {
		name: 'calibrationLibraryView',
		store: view,
		restore: (value) => {
			if (value === true) view.deleteFiles = true
		},
		value: () => (view.deleteFiles ? true : undefined),
	}
}

// Base of the routes of the library.
const BASE_URL = '/api/calibration-library'

// Rows of a page.
export const CALIBRATION_PAGE_SIZE = 50

// Number of the latest request of each list and of each detail, so a late response is dropped.
const requests: Record<string, number> = {}

// States of a job with nothing left to do.
const ENDED_STATES: ReadonlySet<CalibrationJobSummary['state']> = new Set(['completed', 'failed', 'cancelled'])

// Returns whether a job ended.
export function jobEnded(job: Pick<CalibrationJobSummary, 'state'>) {
	return ENDED_STATES.has(job.state)
}

// Returns the latest master job of a group this tab knows, undefined when none.
export function latestGroupJob(jobs: Readonly<Record<string, CalibrationJobSummary>>, groupId: string) {
	let latest: CalibrationJobSummary | undefined

	for (const job of Object.values(jobs)) {
		if (job.type === 'master' && job.groupId === groupId && (!latest || latest.createdAt < job.createdAt)) latest = job
	}

	return latest
}

// Replaces what a new server process makes meaningless.
function adoptEpoch(state: CalibrationLibraryRuntime, epoch: string) {
	if (state.summary && state.summary.epoch !== epoch) {
		state.summary = undefined
		state.jobs = {}
	}
}

// Records a job unless the tab knows a later update of it, and returns whether it did. The events of a job raise the
// revision of the server without changing the summary the tab keeps, so a snapshot taken before a job ended may pass
// the revision of the summary and must not bring that job back.
function recordJob(state: CalibrationLibraryRuntime, job: CalibrationJobSummary): boolean {
	const known = state.jobs[job.jobId]
	if (known && known.updatedAt > job.updatedAt) return false
	state.jobs[job.jobId] = job
	return true
}

// Applies a snapshot, unless a newer one of the same process was applied.
function applySummary(state: CalibrationLibraryRuntime, summary: CalibrationLibrarySnapshot) {
	adoptEpoch(state, summary.epoch)
	if (state.summary && state.summary.revision > summary.revision) return
	state.summary = summary
	for (const job of [...summary.recentJobs, ...summary.activeJobs]) recordJob(state, job)
	state.changes++
}

// Applies a Calibration Library event; any other event is ignored.
export function handleCalibrationLibraryEvent(state: CalibrationLibraryRuntime, event: ServerEvent) {
	if (event.type === 'calibrationLibrary:changed') {
		applySummary(state, event.summary)
	} else if (event.type === 'calibrationLibrary:jobUpdated') {
		adoptEpoch(state, event.epoch)
		if (recordJob(state, event.job) && jobEnded(event.job)) state.changes++
	} else if (event.type === 'calibrationLibrary:masterUpdated') {
		adoptEpoch(state, event.epoch)
		state.changes++
	}
}

// Fetches the snapshot; the server being away leaves what is known.
export async function refreshCalibrationLibrary(state: CalibrationLibraryRuntime, request: ApiFetch = browserFetch) {
	try {
		const response = await request(BASE_URL)
		if (response.ok) applySummary(state, (await response.json()) as CalibrationLibrarySnapshot)
	} catch {
		// The server is unreachable; the next socket open refreshes the snapshot.
	}
}

// Builds the query string of a list.
function query(filter: CalibrationFilter, page: number) {
	const parameters = new URLSearchParams({ offset: String(page * CALIBRATION_PAGE_SIZE), limit: String(CALIBRATION_PAGE_SIZE) })
	for (const [key, value] of Object.entries(filter)) if (value) parameters.set(key, value as string)
	return parameters.toString()
}

// Paged list of the library: the groups, the frames, or the masters.
export type CalibrationList = 'groups' | 'sources' | 'masters'

// Fetches a page of a list, and applies it unless a newer request of that list replaced it; the list is loading until
// its newest request answered, whatever the other lists do.
async function loadPage(state: CalibrationLibraryRuntime, list: CalibrationList, url: string, request: ApiFetch, apply: (page: unknown) => void) {
	const number = (requests[list] = (requests[list] ?? 0) + 1)
	state.loading[list] = true
	const page = await tryFetchJson<unknown>(url, request)
	if (requests[list] !== number) return
	state.loading[list] = false
	if (page) apply(page)
}

// Fetches a page of groups.
export function loadCalibrationGroups(state: CalibrationLibraryRuntime, filter: CalibrationFilter, page: number, request: ApiFetch = browserFetch) {
	return loadPage(state, 'groups', `${BASE_URL}/groups?${query(filter, page)}`, request, (groups) => {
		state.groups = groups as Page<CalibrationGroupSummary>
	})
}

// Fetches a page of frames.
export function loadCalibrationSources(state: CalibrationLibraryRuntime, filter: CalibrationFilter, page: number, request: ApiFetch = browserFetch) {
	return loadPage(state, 'sources', `${BASE_URL}/sources?${query(filter, page)}`, request, (sources) => {
		state.sources = sources as Page<CalibrationSourceSummary>
	})
}

// Fetches a page of masters.
export function loadCalibrationMasters(state: CalibrationLibraryRuntime, filter: CalibrationFilter, page: number, request: ApiFetch = browserFetch) {
	return loadPage(state, 'masters', `${BASE_URL}/masters?${query({ kind: filter.kind, cameraId: filter.cameraId }, page)}`, request, (masters) => {
		state.masters = masters as Page<CalibrationMasterSummary>
	})
}

// Kinds of the masters that can correct a flat.
const FLAT_CORRECTION_KINDS = ['darkFlat', 'bias'] as const

// Most masters of each kind offered to correct a flat.
const FLAT_CORRECTIONS_LIMIT = 100

// Fetches the masters that can correct a flat, dark-flats first, then biases; a kind that cannot be fetched offers none.
export async function loadFlatCorrections(request: ApiFetch = browserFetch): Promise<CalibrationMasterSummary[]> {
	const pages = await Promise.all(FLAT_CORRECTION_KINDS.map((kind) => tryFetchJson<Page<CalibrationMasterSummary>>(`${BASE_URL}/masters?kind=${kind}&limit=${FLAT_CORRECTIONS_LIMIT}`, request)))
	return pages.flatMap((page) => page?.items ?? [])
}

// What fetching a detail found.
interface DetailAnswer<T> {
	// The record; absent when it could not be fetched or none was asked for.
	readonly value?: T
	// Whether the server does not know the record (404), which a deletion elsewhere causes; a failure to reach the server is
	// not that.
	readonly gone: boolean
}

// Fetches a detail at url, or none without it. Resolves what it found while it is the latest request of key, and undefined
// once a newer one replaced it: selecting another record before the answer arrives never shows the previous one.
async function loadDetail<T>(key: string, url: string | undefined, request: ApiFetch): Promise<DetailAnswer<T> | undefined> {
	const number = (requests[key] = (requests[key] ?? 0) + 1)
	let answer: DetailAnswer<T> = { gone: false }

	if (url !== undefined) {
		try {
			const response = await request(url)
			answer = response.ok ? { value: (await response.json()) as T, gone: false } : { gone: response.status === 404 }
		} catch {
			// The server is unreachable; the detail is absent, not gone.
		}
	}

	return requests[key] === number ? answer : undefined
}

// Key of the command that deletes a group.
export function groupDeletionKey(groupId: string) {
	return `delete:${groupId}`
}

// Key of the command that deletes a master.
export function masterDeletionKey(masterId: number) {
	return `master:${masterId}`
}

// Key of the command that deletes a frame, apart from the commands that review it, whose changes the frame shown must follow.
export function sourceDeletionKey(sourceId: string) {
	return `delete:source:${sourceId}`
}

// The loaders below skip a record this tab is deleting: the change its deletion causes arrives before the answer of the
// deletion, and fetching the record then only finds it gone. The detail shown stays until the deletion answers. Each
// resolves true when the server no longer knows the record, as after another tab or a wizard deleted it, so the view can
// stop showing it; false otherwise, also when the answer was replaced or the server could not be reached.

// Fetches a group and its frames; absent clears it.
export async function loadCalibrationGroup(state: CalibrationLibraryRuntime, groupId: string | undefined, request: ApiFetch = browserFetch) {
	if (groupId !== undefined && state.pending[groupDeletionKey(groupId)]) return false
	const answer = await loadDetail<CalibrationGroupDetail>('group', groupId === undefined ? undefined : `${BASE_URL}/groups/${encodeURIComponent(groupId)}`, request)
	if (answer) state.group = answer.value
	return answer?.gone === true
}

// Fetches a master; absent clears it.
export async function loadCalibrationMaster(state: CalibrationLibraryRuntime, masterId: number | undefined, request: ApiFetch = browserFetch) {
	if (masterId !== undefined && state.pending[masterDeletionKey(masterId)]) return false
	const answer = await loadDetail<CalibrationMasterDetail>('master', masterId === undefined ? undefined : `${BASE_URL}/masters/${masterId}`, request)
	if (answer) state.master = answer.value
	return answer?.gone === true
}

// Fetches a frame; absent clears it.
export async function loadCalibrationSource(state: CalibrationLibraryRuntime, sourceId: string | undefined, request: ApiFetch = browserFetch) {
	if (sourceId !== undefined && state.pending[sourceDeletionKey(sourceId)]) return false
	const answer = await loadDetail<CalibrationSource>('source', sourceId === undefined ? undefined : `${BASE_URL}/sources/${encodeURIComponent(sourceId)}`, request)
	if (answer) state.source = answer.value
	return answer?.gone === true
}

// Sends a command and records its failure. Resolves its JSON answer, or undefined when it failed.
async function command<T>(state: CalibrationLibraryRuntime, key: string, url: string, init: RequestInit, request: ApiFetch): Promise<T | undefined> {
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

// Explains a recipe, starting nothing. Resolves undefined when the server cannot be reached.
export async function validateRecipe(body: MasterRequest, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`${BASE_URL}/recipes/validate`, jsonInit('POST', body))
		return response.ok ? ((await response.json()) as RecipeValidation) : undefined
	} catch {
		return undefined
	}
}

// Requests a new master, and its token keeps a retried request from starting another; its progress arrives as events.
export function buildMaster(state: CalibrationLibraryRuntime, key: string, body: MasterRequest, request: ApiFetch = browserFetch) {
	return command<MasterRequestResult>(state, key, `${BASE_URL}/masters`, jsonInit('POST', { ...body, token: nanoid() } satisfies MasterRequest), request)
}

// Deletes a master and its file.
export function deleteCalibrationMaster(state: CalibrationLibraryRuntime, masterId: number, request: ApiFetch = browserFetch) {
	return command(state, masterDeletionKey(masterId), `${BASE_URL}/masters/${masterId}`, { method: 'DELETE' }, request)
}

// Removes a frame from the library, and deletes its file from the disk when files is true.
export function deleteCalibrationSource(state: CalibrationLibraryRuntime, sourceId: string, files: boolean, request: ApiFetch = browserFetch) {
	return command<{ readonly deleted: number }>(state, sourceDeletionKey(sourceId), `${BASE_URL}/sources/${encodeURIComponent(sourceId)}?files=${files}`, { method: 'DELETE' }, request)
}

// Removes a group from the library, and deletes the files of its frames from the disk when files is true.
export function deleteCalibrationGroup(state: CalibrationLibraryRuntime, groupId: string, files: boolean, request: ApiFetch = browserFetch) {
	return command<{ readonly deleted: number }>(state, groupDeletionKey(groupId), `${BASE_URL}/groups/${encodeURIComponent(groupId)}?files=${files}`, { method: 'DELETE' }, request)
}

// Cancels a build that has not started publishing its master; the job reports the end as an event.
export function cancelCalibrationBuild(state: CalibrationLibraryRuntime, jobId: string, request: ApiFetch = browserFetch) {
	return command<CalibrationJobSummary>(state, `build:${jobId}`, `${BASE_URL}/builds/${encodeURIComponent(jobId)}/cancel`, jsonInit('POST'), request)
}

// Cancels the scan of an import.
export function cancelCalibrationImport(state: CalibrationLibraryRuntime, jobId: string, request: ApiFetch = browserFetch) {
	return command(state, `import:${jobId}`, `${BASE_URL}/imports/${encodeURIComponent(jobId)}/cancel`, jsonInit('POST'), request)
}

// Starts scanning a directory of the server; its progress arrives as events.
export function startCalibrationImport(state: CalibrationLibraryRuntime, paths: readonly string[], recursive: boolean, request: ApiFetch = browserFetch) {
	return command<CalibrationJobSummary>(state, 'import', `${BASE_URL}/imports`, jsonInit('POST', { paths, recursive }), request)
}

// Fetches what an import found.
export function loadImportCandidates(jobId: string, page: number, request: ApiFetch = browserFetch) {
	return tryFetchJson<ImportCandidatePage>(`${BASE_URL}/imports/${encodeURIComponent(jobId)}/candidates?${query({}, page)}`, request)
}

// Adds reviewed files to the library.
export function commitCalibrationImport(state: CalibrationLibraryRuntime, jobId: string, body: ImportCommit, request: ApiFetch = browserFetch) {
	return command<{ readonly committed: number }>(state, 'import', `${BASE_URL}/imports/${encodeURIComponent(jobId)}/commit`, jsonInit('POST', body), request)
}

// Declares a value a frame does not state.
export function overrideCalibrationSource(state: CalibrationLibraryRuntime, sourceId: string, field: OverridableField, value: string | number, request: ApiFetch = browserFetch) {
	return command(state, `source:${sourceId}`, `${BASE_URL}/sources/${encodeURIComponent(sourceId)}/overrides`, jsonInit('POST', { field, value }), request)
}

// Leaves a frame out of masters, or brings it back.
export function excludeCalibrationSource(state: CalibrationLibraryRuntime, sourceId: string, excluded: boolean, request: ApiFetch = browserFetch) {
	return command(state, `source:${sourceId}`, `${BASE_URL}/sources/${encodeURIComponent(sourceId)}/exclusion`, jsonInit('POST', { excluded }), request)
}

// Compares every indexed file with the disk.
export function refreshCalibrationFiles(state: CalibrationLibraryRuntime, request: ApiFetch = browserFetch) {
	return command(state, 'refresh', `${BASE_URL}/refresh`, jsonInit('POST'), request)
}
