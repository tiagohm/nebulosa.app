import type {
	PlanningSite,
	SequencerBlockProgress,
	SequencerNightWindows,
	SequencerPlan,
	SequencerPlanDetail,
	SequencerPlanFile,
	SequencerPlanSaved,
	SequencerPlansSnapshot,
	SequencerPlanSummary,
	SequencerProgressLoss,
	SequencerRunRecord,
	SequencerRunSnapshot,
	SequencerRunsSnapshot,
	SequencerStartRequest,
	SequencerValidationReport,
	ServerEvent,
} from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError, responseErrorBody } from '../http'
import type { StatusTone } from '../ui/StatusBadge'

// Mirror of the Sequencer of the server: the plans with their progress, the runs going on and their history, and the
// requests this tab sends to save, import, reset, validate, start, and stop. The plans and the runs are the server's: this
// mirror is fed by GET /api/sequencer/plans and /api/sequencer/runs and the sequencer:plan, sequencer:progress, and
// sequencer:run events, and no tab, profile, or route change starts or stops a run. A run snapshot replaces an older one
// of the same run by its revision. Requests that act carry a token generated here, so a repeated one never acts twice.

// Plans and runs known to the tab.
export interface SequencerState {
	// Summaries of every plan, most recently changed first.
	plans: SequencerPlanSummary[]
	// Documents and progress of the plans the tab opened, by plan id.
	details: Record<string, SequencerPlanDetail>
	// Runs going on and recently ended, by run id.
	runs: Record<string, SequencerRunSnapshot>
	// Latest rows of the history of runs, newest first.
	history: SequencerRunRecord[]
	// Windows of the targets of a plan tonight, by plan id.
	windows: Record<string, SequencerNightWindows>
	// Whether the first snapshot arrived.
	loaded: boolean
}

// Sequencer of the server, shared by every view of the tab.
export const sequencerState = proxy<SequencerState>({ plans: [], details: {}, runs: {}, history: [], windows: {}, loaded: false })

// Applies a snapshot of the runs, keeping a run whose event is newer.
export function applyRunsSnapshot(state: SequencerState, snapshot: SequencerRunsSnapshot) {
	const runs: Record<string, SequencerRunSnapshot> = {}
	for (const run of snapshot.runs) runs[run.runId] = state.runs[run.runId] && state.runs[run.runId].revision > run.revision ? state.runs[run.runId] : run
	state.runs = runs
	state.history = [...snapshot.history]
}

// Fetches the plans, the runs, and the plans the tab opened again; called on every socket (re)open.
export async function refreshSequencer(state: SequencerState, request: ApiFetch = browserFetch) {
	try {
		const [plans, runs] = await Promise.all([request('/api/sequencer/plans'), request('/api/sequencer/runs')])
		if (plans.ok) state.plans = [...((await plans.json()) as SequencerPlansSnapshot).plans]
		if (runs.ok) applyRunsSnapshot(state, (await runs.json()) as SequencerRunsSnapshot)
		state.loaded = true
		await Promise.all(Object.keys(state.details).map((id) => loadPlan(state, id, request)))
	} catch {
		// The server is unreachable; the next socket open refreshes the Sequencer.
	}
}

// Applies an event of the Sequencer; any other event is ignored.
export function handleSequencerEvent(state: SequencerState, event: ServerEvent) {
	switch (event.type) {
		case 'sequencer:plan': {
			const index = state.plans.findIndex((plan) => plan.id === event.planId)
			if (!event.summary) {
				if (index >= 0) state.plans.splice(index, 1)
				delete state.details[event.planId]
				return
			}
			if (index >= 0) state.plans.splice(index, 1)
			state.plans.unshift(event.summary)
			// A plan saved by another tab is read again, so its editor shows the revision saved.
			const detail = state.details[event.planId]
			if (detail && detail.revision < event.summary.revision) void loadPlan(state, event.planId)
			return
		}
		case 'sequencer:progress': {
			const detail = state.details[event.planId]
			if (detail) state.details[event.planId] = { ...detail, progress: [...event.progress] }
			return
		}
		case 'sequencer:run': {
			const known = state.runs[event.run.runId]
			if (!known || known.revision < event.run.revision) state.runs[event.run.runId] = event.run
			// A run that ended joins the history at its next refresh.
			if (event.run.endedAt !== undefined && !state.history.some((row) => row.runId === event.run.runId)) void refreshHistory(state)
		}
	}
}

// Fetches the history of the runs again.
async function refreshHistory(state: SequencerState, request: ApiFetch = browserFetch) {
	try {
		const response = await request('/api/sequencer/runs')
		if (response.ok) state.history = [...((await response.json()) as SequencerRunsSnapshot).history]
	} catch {
		// The next socket open refreshes it.
	}
}

// Reads a plan with its progress into the mirror; returns it, or undefined when it does not exist or cannot be read.
export async function loadPlan(state: SequencerState, id: string, request: ApiFetch = browserFetch): Promise<SequencerPlanDetail | undefined> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(id)}`)
		if (!response.ok) return undefined
		const detail = (await response.json()) as SequencerPlanDetail
		state.details[id] = detail
		return detail
	} catch {
		return undefined
	}
}

// Outcome of a save: saved, refused as edited from an outdated revision, refused until the loss of acquired frames is
// confirmed, or failed with why.
export type SaveOutcome = { readonly status: 'saved'; readonly detail: SequencerPlanSaved } | { readonly status: 'conflict' } | { readonly status: 'progressReset'; readonly blocks: readonly SequencerProgressLoss[] } | { readonly status: 'failed'; readonly error: string }

// Saves a whole plan from the revision it was edited from (0 creates it); resetProgress confirms dropping the acquired
// frames of the blocks it changes so they no longer integrate, or deletes.
export async function savePlan(state: SequencerState, plan: SequencerPlan, expectedRevision: number, resetProgress = false, request: ApiFetch = browserFetch): Promise<SaveOutcome> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(plan.id)}`, jsonInit('PUT', { plan, expectedRevision, resetProgress }))

		if (response.ok) {
			const detail = (await response.json()) as SequencerPlanSaved
			state.details[plan.id] = detail
			return { status: 'saved', detail }
		}

		const body = await responseErrorBody(response, 'The plan could not be saved')
		if (body.code === 'conflict') return { status: 'conflict' }
		if (body.code === 'progressReset') return { status: 'progressReset', blocks: (body.details.blocks as readonly SequencerProgressLoss[] | undefined) ?? [] }
		return { status: 'failed', error: body.message }
	} catch {
		return { status: 'failed', error: 'The server could not be reached' }
	}
}

// Deletes a plan with its progress; returns why it could not, or undefined.
export async function deletePlan(state: SequencerState, id: string, request: ApiFetch = browserFetch): Promise<string | undefined> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(id)}`, { method: 'DELETE' })
		if (!response.ok) return await responseError(response, 'The plan could not be deleted')
		delete state.details[id]
		return undefined
	} catch {
		return 'The server could not be reached'
	}
}

// Imports the text of an exported plan; returns the plan imported, or why not.
export async function importPlan(state: SequencerState, text: string, request: ApiFetch = browserFetch): Promise<{ readonly plan: SequencerPlan } | { readonly error: string }> {
	let file: SequencerPlanFile

	try {
		file = JSON.parse(text) as SequencerPlanFile
	} catch {
		return { error: 'The file is not a plan of the Sequencer' }
	}

	try {
		const response = await request('/api/sequencer/plans/import', jsonInit('POST', file))
		if (!response.ok) return { error: await responseError(response, 'The plan could not be imported') }
		const detail = (await response.json()) as SequencerPlanSaved
		state.details[detail.plan.id] = detail
		return { plan: detail.plan }
	} catch {
		return { error: 'The server could not be reached' }
	}
}

// Resets the progress of some blocks of a plan, or of all of them; returns why it could not, or undefined.
export async function resetProgress(state: SequencerState, id: string, blockIds?: readonly string[], request: ApiFetch = browserFetch): Promise<string | undefined> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(id)}/progress/reset`, jsonInit('POST', blockIds ? { blockIds } : {}))
		if (!response.ok) return await responseError(response, 'The progress could not be reset')
		const progress = (await response.json()) as SequencerBlockProgress[]
		const detail = state.details[id]
		if (detail) state.details[id] = { ...detail, progress }
		return undefined
	} catch {
		return 'The server could not be reached'
	}
}

// Reads the windows of the targets of a plan tonight at a site into the mirror.
export async function loadWindows(state: SequencerState, id: string, site: PlanningSite, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(id)}/windows`, jsonInit('POST', { site }))
		if (response.ok) state.windows[id] = (await response.json()) as SequencerNightWindows
	} catch {
		// Shown again at the next change.
	}
}

// Asks the server to validate a start; returns its report, or why it could not answer.
export async function validateRun(request: Omit<SequencerStartRequest, 'token'>, fetch: ApiFetch = browserFetch): Promise<{ readonly report: SequencerValidationReport } | { readonly error: string }> {
	try {
		const response = await fetch('/api/sequencer/runs/validate', jsonInit('POST', { ...request, token: nanoid() }))
		if (!response.ok) return { error: await responseError(response, 'The start could not be validated') }
		return { report: (await response.json()) as SequencerValidationReport }
	} catch {
		return { error: 'The server could not be reached' }
	}
}

// Starts a run; returns its id, the report that refused it, or why it could not start.
export async function startRun(request: Omit<SequencerStartRequest, 'token'>, fetch: ApiFetch = browserFetch): Promise<{ readonly runId: string } | { readonly report: SequencerValidationReport } | { readonly error: string }> {
	try {
		const response = await fetch('/api/sequencer/runs', jsonInit('POST', { ...request, token: nanoid() }))
		if (response.ok) return (await response.json()) as { readonly runId: string }
		const body = await responseErrorBody(response, 'The run could not start')
		const report = body.details.report as SequencerValidationReport | undefined
		return report ? { report } : { error: body.message }
	} catch {
		return { error: 'The server could not be reached' }
	}
}

// Stops a run after the step in flight or now, with the end of its plan or without; returns why it could not, or
// undefined.
export async function stopRun(runId: string, mode: 'afterStep' | 'now', runEnd: boolean, request: ApiFetch = browserFetch): Promise<string | undefined> {
	try {
		const response = await request(`/api/sequencer/runs/${encodeURIComponent(runId)}/stop`, jsonInit('POST', { mode, runEnd }))
		return response.ok ? undefined : await responseError(response, 'The run could not be stopped')
	} catch {
		return 'The server could not be reached'
	}
}

// Runs that have not ended, oldest first.
export function activeRuns(state: Pick<SequencerState, 'runs'>): SequencerRunSnapshot[] {
	return Object.values(state.runs)
		.filter((run) => run.endedAt === undefined)
		.toSorted((a, b) => a.startedAt - b.startedAt)
}

// Latest run of a plan, active or ended, or undefined.
export function latestRunOf(state: Pick<SequencerState, 'runs'>, planId: string): SequencerRunSnapshot | undefined {
	let latest: SequencerRunSnapshot | undefined
	for (const run of Object.values(state.runs)) if (run.planId === planId && (!latest || run.startedAt > latest.startedAt)) latest = run
	return latest
}

// Frames acquired per block id of a plan detail.
export function acquiredOf(detail: Pick<SequencerPlanDetail, 'progress'> | undefined): Record<string, number> {
	return Object.fromEntries((detail?.progress ?? []).map((entry) => [entry.blockId, entry.acquired]))
}

// Words of the life of a run.
export const RUN_STATE_LABELS: Readonly<Record<SequencerRunSnapshot['state'], string>> = {
	running: 'Running',
	stopping: 'Stopping',
	completed: 'Completed',
	stopped: 'Stopped',
	failed: 'Failed',
	endedBySafety: 'Ended by Safety',
	interrupted: 'Interrupted',
}

// Tone of the life of a run.
export const RUN_STATE_TONES: Readonly<Record<SequencerRunSnapshot['state'], StatusTone>> = {
	running: 'active',
	stopping: 'warning',
	completed: 'success',
	stopped: 'neutral',
	failed: 'danger',
	endedBySafety: 'danger',
	interrupted: 'warning',
}

// Short words of what a run does, for the status bar: waiting while it waits, ending once it ends, else running.
export function runActivity(run: Pick<SequencerRunSnapshot, 'state' | 'phase' | 'step'>): 'running' | 'waiting' | 'ending' | 'stopping' {
	if (run.state === 'stopping') return 'stopping'
	if (run.phase === 'ending') return 'ending'
	return run.step?.kind === 'wait' ? 'waiting' : 'running'
}
