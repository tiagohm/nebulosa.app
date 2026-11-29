import type { AnalysisJob, AnalysisJobState } from 'api'

// Bookkeeping shared by the mirrors of the image analyses of the server (star detection, streak detection, plate
// solving, annotation): the jobs the tab knows, the latest job of each image (or of each kind of an image, as its
// store keys it), and the fetched results of completed jobs, bounded so a long session keeps a constant footprint. The
// state of a known job only moves forward, so a snapshot fetched before an event, or the answer to a submission
// arriving after the events of a fast job, never takes an ended job back to waiting or running.

// Jobs kept at most; the oldest ended ones beyond it are forgotten, those that are the latest of an image last.
const MAX_JOBS = 256

// Fetched results kept at most beyond those of the latest jobs.
const MAX_RESULTS = 8

// Ids of the images the tab shows, whose jobs and results pruning never forgets; none until the image store gives them
// (see setAnalysisImagesInUse).
let imagesInUse: () => Iterable<string> = () => []

// Gives pruning the images the tab shows, read when something is to be forgotten.
export function setAnalysisImagesInUse(images: () => Iterable<string>) {
	imagesInUse = images
}

// Most images whose kept jobs or context a store remembers having fetched: every frame a camera tab shows asks for its
// own, so the oldest are forgotten, and asked for again if shown again.
export const MAX_FETCHED_IMAGES = 64

// Ids of the images a store fetched something of, or is fetching, the least recently added first, at most
// MAX_FETCHED_IMAGES.
export class FetchedImages {
	// Ids in the order they were added.
	readonly #ids = new Set<string>()

	// Whether an image was fetched, or is being fetched.
	has(imageId: string) {
		return this.#ids.has(imageId)
	}

	// Records an image as fetched, forgetting the images added longest ago beyond MAX_FETCHED_IMAGES; returns the ids
	// forgotten, whose fetched data the store may drop.
	add(imageId: string): string[] {
		this.#ids.delete(imageId)
		this.#ids.add(imageId)
		const forgotten = [...this.#ids].slice(0, Math.max(0, this.#ids.size - MAX_FETCHED_IMAGES))
		for (const id of forgotten) this.#ids.delete(id)
		return forgotten
	}

	// Forgets an image, so the next request fetches it again.
	delete(imageId: string) {
		this.#ids.delete(imageId)
	}
}

// Order of the states of a job: waiting, running, then ended.
const STATE_ORDER: Readonly<Record<AnalysisJobState, number>> = { queued: 0, running: 1, completed: 2, failed: 2, cancelled: 2 }

// Jobs of one analysis as the tab mirrors them; J is the published job, R its full result.
export interface AnalysisJobs<J extends AnalysisJob, R> {
	// Known jobs, by job id.
	jobs: Record<string, J>
	// Latest job of each image, or of each kind of an image, by the key its store gives it.
	latest: Record<string, string>
	// Fetched results of completed jobs, by job id; kept out of the proxy by the stores.
	results: Record<string, R>
	// Why the result of a completed job could not be fetched, by job id.
	resultErrors: Record<string, string>
}

// Display name of each state of a job.
export const ANALYSIS_STATE_LABELS: Readonly<Record<AnalysisJobState, string>> = { queued: 'Queued', running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }

// Returns how long a job has taken, in milliseconds: the duration its summary reports once it has one, the time from its
// start to its end, or to `now` (Unix milliseconds) while it runs, and 0 before it starts.
export function analysisElapsed(job: AnalysisJob & { readonly summary?: { readonly elapsed: number } }, now: number): number {
	if (job.summary) return job.summary.elapsed
	if (job.startedAt === undefined) return 0
	return (job.endedAt ?? now) - job.startedAt
}

// Whether a job is waiting or running.
export function isActive(job: Pick<AnalysisJob, 'state'> | undefined): boolean {
	return job?.state === 'queued' || job?.state === 'running'
}

// Returns the job recorded as the latest under key, if any.
export function latestOf<J extends AnalysisJob, R>(state: Pick<AnalysisJobs<J, R>, 'jobs' | 'latest'>, key: string): J | undefined {
	const jobId = state.latest[key]
	return jobId === undefined ? undefined : state.jobs[jobId]
}

// Records a job, then forgets what exceeds the bounds. A known job is replaced only by a state at least as far along,
// so the latest values of a running job are kept and an ended job stays ended. A job seen for the first time becomes
// the latest under key unless a newer one is known; a job already known never takes it back, so an update or a
// snapshot cannot undo a submission. submitted makes the job the latest whatever its age, as the answer to a submission
// of this tab, which may be an equivalent earlier job. shown, when given, names the jobs the store shows beside the latest
// ones, such as the older solution of an image whose latest solve did not solve, which pruning keeps as it keeps them.
export function trackJob<J extends AnalysisJob, R>(state: AnalysisJobs<J, R>, job: J, key: string, submitted = false, shown?: (state: AnalysisJobs<J, R>) => Iterable<string>) {
	const known = state.jobs[job.jobId]
	if (!known || STATE_ORDER[job.state] >= STATE_ORDER[known.state]) state.jobs[job.jobId] = job
	const latest = latestOf(state, key)
	if (submitted || !latest || (!known && latest.queuedAt <= job.queuedAt)) state.latest[key] = job.jobId
	pruneJobs(state, shown)
}

// Forgets the oldest ended jobs beyond MAX_JOBS, those that are the latest of an image or shown (see trackJob) only once
// no other is left, as when every frame of a camera is an image of its own, and never those of an image the tab shows
// (setAnalysisImagesInUse); the oldest results beyond MAX_RESULTS, never those of a latest or shown job; and the latest
// entries of forgotten jobs. An image whose latest job was forgotten is analyzed again when asked. What is shown is asked
// for only when something is to be forgotten.
function pruneJobs<J extends AnalysisJob, R>(state: AnalysisJobs<J, R>, shown?: (state: AnalysisJobs<J, R>) => Iterable<string>) {
	const ids = Object.keys(state.jobs)
	if (ids.length <= MAX_JOBS && Object.keys(state.results).length <= MAX_RESULTS) return
	const latest = new Set([...Object.values(state.latest), ...(shown?.(state) ?? [])])
	const inUse = new Set(imagesInUse())

	if (ids.length > MAX_JOBS) {
		const forgettable = ids.filter((id) => !isActive(state.jobs[id]) && !inUse.has(state.jobs[id].imageId)).sort((a, b) => Number(latest.has(a)) - Number(latest.has(b)) || state.jobs[a].queuedAt - state.jobs[b].queuedAt)

		for (const id of forgettable.slice(0, ids.length - MAX_JOBS)) {
			delete state.jobs[id]
			delete state.results[id]
			delete state.resultErrors[id]
		}
	}

	const extra = Object.keys(state.results).filter((id) => !latest.has(id))
	for (const id of extra.slice(0, Math.max(0, extra.length - MAX_RESULTS))) delete state.results[id]

	for (const [key, jobId] of Object.entries(state.latest)) if (!state.jobs[jobId]) delete state.latest[key]
}
