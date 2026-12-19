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
	SequencerActionKind,
	SequencerRunRecord,
	SequencerRunSummary,
	SequencerGuidingFacts,
	SequencerRunSnapshot,
	SequencerRunsSnapshot,
	SequencerTargetOutcome,
	SequencerStartRequest,
	SequencerValidationReport,
	ServerEvent,
} from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { formatClockTime, formatDuration } from '../format'
import { type ApiFetch, browserFetch, jsonInit, responseError, responseErrorBody } from '../http'
import type { StatusTone } from '../ui/StatusBadge'

// Mirror of the Sequencer of the server: the plans with their progress, the runs going on and their history, and the
// requests this tab sends to save, import, reset, validate, start, stop, and clear the history. The plans and the runs are the server's: this
// mirror is fed by GET /api/sequencer/plans and /api/sequencer/runs and the sequencer:plan, sequencer:progress, and
// sequencer:run and sequencer:history events, and no tab, profile, or route change starts or stops a run. A run snapshot
// replaces an older one of the same run by its revision. Requests that act carry a token generated here, so a repeated
// one never acts twice; a clear of the history of a plan forgets its ended runs.
// It also holds the words and tones the views show a run in, the latest run of a plan, and the heading of a validation.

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
		case 'sequencer:history':
			forgetHistory(state, event.planId)
			return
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

// Forgets the ended runs of a plan, in the history and among the runs of this server process, as a clear of its history
// does; a run going on stays.
function forgetHistory(state: SequencerState, planId: string) {
	state.history = state.history.filter((row) => row.planId !== planId)
	for (const run of Object.values(state.runs)) if (run.planId === planId && run.endedAt !== undefined) delete state.runs[run.runId]
}

// Deletes the history of the ended runs of a plan; the files on disk and its progress stay. Returns why it could not, or
// undefined.
export async function clearHistory(state: SequencerState, planId: string, request: ApiFetch = browserFetch): Promise<string | undefined> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(planId)}/history`, { method: 'DELETE' })
		if (!response.ok) return await responseError(response, 'The history could not be cleared')
		forgetHistory(state, planId)
		return undefined
	} catch {
		return 'The server could not be reached'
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

// Words of the state of guiding during a run.
export const GUIDING_LABELS: Readonly<Record<SequencerGuidingFacts, string>> = { none: 'Not guiding', idle: 'Idle', guiding: 'Guiding', lost: 'Lost' }

// Tone of the state of guiding during a run: a lost star warns.
export const GUIDING_TONES: Readonly<Record<SequencerGuidingFacts, StatusTone>> = { none: 'muted', idle: 'neutral', guiding: 'active', lost: 'warning' }

// Words of what became of a target in a run.
export const OUTCOME_LABELS: Readonly<Record<SequencerTargetOutcome, string>> = { pending: 'Not started', completed: 'Completed', windowClosed: 'Window closed', failed: 'Failed', flipImpossible: 'Flip impossible', stopped: 'Stopped' }

// Tone of what became of a target in a run.
export const OUTCOME_TONES: Readonly<Record<SequencerTargetOutcome, StatusTone>> = { pending: 'muted', completed: 'success', windowClosed: 'neutral', failed: 'danger', flipImpossible: 'danger', stopped: 'neutral' }

// Latest run of a plan as the tab knows it: the snapshot of a run of this server process, which a live run always has, or
// the newest row of the history, which outlives a restart; undefined when the plan never ran.
export function lastRunOf(state: Pick<SequencerState, 'runs'> & { readonly history: readonly SequencerRunRecord[] }, planId: string): SequencerRunSnapshot | SequencerRunRecord | undefined {
	const snapshot = latestRunOf(state, planId)
	let record: SequencerRunRecord | undefined
	for (const row of state.history) if (row.planId === planId && (!record || row.startedAt > record.startedAt)) record = row
	return snapshot && (!record || snapshot.startedAt >= record.startedAt) ? snapshot : record
}

// What a validation report answers: a check of the plan, made on its own as the plan or the world changes, or a press of
// Start that the report refused.
export type ReportSource = 'validate' | 'start'

// Returns a length of a night, such as an exposure total or a window, in seconds: as formatDuration below 10 min, then in
// whole minutes ("50 min") and hours and minutes ("1 h 40 min"), the seconds no longer meaning anything at that scale.
export function formatNightDuration(seconds: number) {
	if (!Number.isFinite(seconds) || seconds < 600) return formatDuration(seconds)
	const minutes = Math.round(seconds / 60)
	return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

// Whether a run, of this server process or of the history, is going on; only a snapshot of this process has a phase.
export function isLive(run: SequencerRunSnapshot | SequencerRunRecord): run is SequencerRunSnapshot {
	return 'phase' in run && run.endedAt === undefined
}

// Words and tone of what a run going on does, which the status bar shows too.
const ACTIVITY_BADGES: Readonly<Record<ReturnType<typeof runActivity>, { readonly label: string; readonly tone: StatusTone }>> = {
	running: { label: 'Running', tone: 'active' },
	waiting: { label: 'Waiting', tone: 'neutral' },
	ending: { label: 'Ending', tone: 'warning' },
	stopping: { label: 'Stopping', tone: 'warning' },
}

// Returns the badge of a run: what it does while it goes on (waiting, running, ending, stopping), else how it ended.
export function runBadge(run: SequencerRunSnapshot | SequencerRunRecord): { readonly label: string; readonly tone: StatusTone } {
	return isLive(run) ? ACTIVITY_BADGES[runActivity(run)] : { label: RUN_STATE_LABELS[run.state], tone: RUN_STATE_TONES[run.state] }
}

// Returns a run by its id, from this server process or the history, or undefined.
export function findRun(state: Pick<SequencerState, 'runs'> & { readonly history: readonly SequencerRunRecord[] }, runId: string): SequencerRunSnapshot | SequencerRunRecord | undefined {
	return state.runs[runId] ?? state.history.find((row) => row.runId === runId)
}

// Asks for the windows of the targets of a draft of a plan tonight at a site; returns them, or undefined when they could
// not be computed. Nothing is kept in the mirror, which holds the windows of the saved plans.
export async function loadDraftWindows(plan: SequencerPlan, site: PlanningSite, request: ApiFetch = browserFetch): Promise<SequencerNightWindows | undefined> {
	try {
		const response = await request(`/api/sequencer/plans/${encodeURIComponent(plan.id)}/windows`, jsonInit('POST', { site, plan }))
		return response.ok ? ((await response.json()) as SequencerNightWindows) : undefined
	} catch {
		return undefined
	}
}

// Returns the messages of devices that are not ready gathered by what is wrong with them, one line each, such as "Not
// connected: Main Camera, Mount" from "The Main Camera of the setup is not connected" and "The Mount of the setup is not
// connected"; a message of another form stays as it is.
export function deviceLines(messages: readonly string[]): string[] {
	const byState = new Map<string, string[]>()
	const others: string[] = []

	for (const message of messages) {
		const match = /^The (.+) of the setup (?:is )?(.+)$/.exec(message)
		if (!match) others.push(message)
		else byState.set(match[2], [...(byState.get(match[2]) ?? []), match[1]])
	}

	return [...byState.entries().map(([state, roles]) => `${state.replace(/^./, (letter) => letter.toUpperCase())}: ${roles.join(', ')}`), ...others]
}

// Words of each step a run takes, by the kind the server names it with, for its failures.
export const STEP_WORDS: Readonly<Record<string, string>> = {
	cool: 'Cool the camera',
	waitUntil: 'Wait',
	openDome: 'Open the dome or roof',
	unpark: 'Unpark the mount',
	enableSlaving: 'Slave the dome',
	openCover: 'Open the cover',
	enableCompensation: 'Compensate the focus',
	slew: 'Slew to the target',
	center: 'Center the target',
	startGuiding: 'Start guiding',
	stopGuiding: 'Stop guiding',
	restoreGuiding: 'Restore guiding',
	changeFilter: 'Change the filter',
	moveFocuser: 'Move the focuser',
	autoFocus: 'Auto Focus',
	dither: 'Dither',
	flip: 'Meridian flip',
	capture: 'Capture a frame',
	park: 'Park the mount',
	disableFollowers: 'Stop the dome slaving and the focus compensation',
	closeDome: 'Close the dome or roof',
	matchedFlats: 'Take the matched flats',
	closeCover: 'Close the cover',
	warm: 'Warm the camera',
}

// Returns a step in words as a run does it, third person and lowercase, such as "parks the mount" from "Park the mount".
export function doesStep(step: string) {
	return step.replace(/^(\S+)/, (verb) => `${verb.toLowerCase()}s`)
}

// Words of the time a run spent in the actions of each kind, as its time breakdown lists them.
export const TIME_WORDS: Readonly<Record<SequencerActionKind, string>> = {
	wait: 'Waiting',
	cool: 'Cooling the camera',
	openDome: 'Opening the dome or roof',
	unpark: 'Unparking the mount',
	enableSlaving: 'Slaving the dome',
	openCover: 'Opening the cover',
	enableCompensation: 'Compensating the focus',
	stopGuiding: 'Stopping guiding',
	slew: 'Slews',
	center: 'Centering',
	startGuiding: 'Starting guiding',
	restoreGuiding: 'Restoring guiding',
	dither: 'Dithers and settling',
	flip: 'Meridian flips',
	changeFilter: 'Filter changes',
	moveFocuser: 'Focuser moves',
	autoFocus: 'Auto Focus',
	capture: 'Exposures, downloads, and saves',
	leaveTarget: 'Leaving targets',
	park: 'Parking the mount',
	disableFollowers: 'Stopping the followers',
	closeDome: 'Closing the dome or roof',
	matchedFlats: 'Matched flats',
	closeCover: 'Closing the cover',
	warm: 'Warming the camera',
	beginEnd: 'Beginning the end',
	endRun: 'Ending the run',
}

// Time of a run spent in one kind of action, or outside any (kind absent: the time between the actions).
export interface RunTimeShare {
	// Kind of action; absent for the time no action accounts for.
	readonly kind?: SequencerActionKind
	readonly label: string
	// Milliseconds spent.
	readonly ms: number
	// Share of the length of the run, in [0, 1].
	readonly share: number
}

// Least share of the length of a run a kind of action keeps a row of its own with in where the time went, in [0, 1]: two
// or more below it are folded into one Other row, so actions of a few milliseconds do not crowd the table.
export const RUN_TIME_MIN_SHARE = 0.005

// Where the time of an ended run went: its length (ms), the exposure of its light frames (s), its efficiency (exposure over
// length, in [0, 1]), and the time of each kind of action, the longest first, with the time no action accounts for after
// them and the kinds below RUN_TIME_MIN_SHARE folded into an Other row last.
export interface RunTime {
	readonly length: number
	readonly exposure: number
	readonly efficiency: number
	readonly shares: readonly RunTimeShare[]
}

// Returns where the time of a run went, from its summary and its start and end (Unix ms); undefined for a run that has not
// ended, or ended at once.
export function runTime(summary: Pick<SequencerRunSummary, 'targets' | 'durations'>, startedAt: number, endedAt: number | undefined): RunTime | undefined {
	if (endedAt === undefined || endedAt <= startedAt) return undefined
	const length = endedAt - startedAt
	let exposure = 0
	for (const target of summary.targets) exposure += target.seconds
	const shares: RunTimeShare[] = []
	let accounted = 0

	for (const [kind, ms] of Object.entries(summary.durations) as [SequencerActionKind, number][]) {
		if (!(ms > 0)) continue
		accounted += ms
		shares.push({ kind, label: TIME_WORDS[kind], ms, share: ms / length })
	}

	shares.sort((a, b) => b.ms - a.ms)
	const between = length - accounted
	if (between > 0) shares.push({ label: 'Between the steps', ms: between, share: between / length })
	const small = shares.filter((share) => share.share < RUN_TIME_MIN_SHARE)
	if (small.length < 2) return { length, exposure, efficiency: Math.min(1, (exposure * 1000) / length), shares }
	let other = 0
	for (const share of small) other += share.ms
	const kept = shares.filter((share) => share.share >= RUN_TIME_MIN_SHARE)
	return { length, exposure, efficiency: Math.min(1, (exposure * 1000) / length), shares: [...kept, { label: 'Other', ms: other, share: other / length }] }
}

// Returns a run in one sentence: how and when it ended, after how long, and what it got; then why, as the run says it. A
// run going on reads its state and what it got so far. Times are of an IANA zone.
export function runVerdict(run: { readonly state: SequencerRunSnapshot['state']; readonly startedAt: number; readonly endedAt?: number; readonly summary?: Pick<SequencerRunSummary, 'frames' | 'targets'>; readonly reason?: string }, zone: string) {
	const { summary } = run
	let seconds = 0
	for (const target of summary?.targets ?? []) seconds += target.seconds
	const ended = run.endedAt === undefined ? '' : ` at ${formatClockTime(run.endedAt, zone)}, after ${formatNightDuration((run.endedAt - run.startedAt) / 1000)}`
	const got = summary === undefined || summary.frames === 0 ? 'no frame' : `${summary.frames} ${summary.frames === 1 ? 'frame' : 'frames'} and ${formatNightDuration(seconds)} of exposure`
	return `${RUN_STATE_LABELS[run.state]}${ended}, with ${got}.${run.reason ? ` ${run.reason.replace(/\.?$/, '.')}` : ''}`
}
