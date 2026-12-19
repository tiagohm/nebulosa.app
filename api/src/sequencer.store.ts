import type { AppDatabase } from './database'
import type { PlanningSite } from './observingplanner.astronomy'
import { enabledBlocks, progressChanges, resetsProgress, SEQUENCER_PLAN_SCHEMA_VERSION, type SequencerBlock, type SequencerPlan } from './sequencer.plan'
import type { SequencerActionKind } from './sequencer.policy'
import type { SequencerLogEntry } from './sequencer.runner'

// Persistence of the Sequencer in the operational database: the plans (sequencer_plans), the progress of their blocks
// (sequencer_progress), the runs (sequencer_runs), and the frames each run saved (sequencer_run_frames). A plan is one
// document with one revision, written whole; a save that changes a block so its frames no longer integrate, or deletes it,
// drops its progress in the same transaction, and the frame of a run and the progress it adds are written in one
// transaction too. Writes are synchronous; the caller publishes its events after they committed. Times are Unix
// milliseconds (UTC).

// Saved plan with its revision.
export interface SequencerPlanRecord {
	readonly plan: SequencerPlan
	// Revision, increased by every save; >= 1.
	readonly revision: number
	readonly createdAt: number
	readonly updatedAt: number
}

// Saved plan as the list of plans shows it.
export interface SequencerPlanSummary {
	readonly id: string
	readonly name: string
	readonly revision: number
	readonly updatedAt: number
	// Targets of the plan, enabled or not.
	readonly targets: number
	// Frames wanted by the enabled blocks of its enabled targets, and how many of them were acquired.
	readonly total: number
	readonly acquired: number
}

// Progress of one block of a plan.
export interface SequencerBlockProgress {
	readonly blockId: string
	// Frames saved, and of them those accepted.
	readonly acquired: number
	readonly accepted: number
	// When the last frame was saved.
	readonly updatedAt: number
}

// Block whose progress a save would drop, with the frames it acquired.
export interface SequencerProgressLoss {
	readonly blockId: string
	readonly acquired: number
}

// Outcome of a save: saved with the blocks whose progress it dropped; refused because another revision was saved since,
// with the current plan (null when it was deleted); or refused because it would drop acquired progress the save did not
// confirm, naming it.
export type SequencerPlanSaveOutcome = { readonly status: 'saved'; readonly record: SequencerPlanRecord; readonly progressReset: readonly string[] } | { readonly status: 'conflict'; readonly current: SequencerPlanRecord | null } | { readonly status: 'progressReset'; readonly blocks: readonly SequencerProgressLoss[] }

// How a run ended, or running; interrupted when the server stopped while it ran.
export type SequencerRunState = 'running' | 'completed' | 'stopped' | 'failed' | 'endedBySafety' | 'interrupted'

// What became of a target in a run:
// - pending: its turn did not come;
// - completed: every enabled block reached its count;
// - windowClosed: its window closed, or it had none that night;
// - failed: a step failed after its attempts;
// - flipImpossible: the mount could not flip for it;
// - stopped: the run ended while it was the current target.
export type SequencerTargetOutcome = 'pending' | 'completed' | 'windowClosed' | 'failed' | 'flipImpossible' | 'stopped'

// A target in the summary of a run.
export interface SequencerTargetSummary {
	readonly targetId: string
	readonly name: string
	readonly outcome: SequencerTargetOutcome
	// Light frames the run saved of it.
	readonly frames: number
	// Exposure of those frames, in seconds.
	readonly seconds: number
	// Its frames and their exposure per filter, in the order the run first used each.
	readonly filters: readonly SequencerFilterSummary[]
}

// Light frames of one filter of a target in the summary of a run.
export interface SequencerFilterSummary {
	// Name of the filter; absent for the frames taken without one.
	readonly filter?: string
	readonly frames: number
	// Exposure of those frames, in seconds.
	readonly seconds: number
}

// A failure of a step of a run, as recorded.
export interface SequencerFailure {
	// Target it happened at; absent outside a target.
	readonly targetId?: string
	// Step that failed, as the action of the policy names it.
	readonly step: string
	// Attempt of the step, from 1.
	readonly attempt: number
	// Why, meant for people.
	readonly reason: string
	// Code of the tool or the service, when it gave one.
	readonly code?: string
	// When it happened.
	readonly at: number
}

// Outcome of a run per target, its failures, and its counts.
export interface SequencerRunSummary {
	readonly targets: readonly SequencerTargetSummary[]
	readonly failures: readonly SequencerFailure[]
	// Light frames saved, Auto Focus runs, meridian flips, and dithers of the run.
	readonly frames: number
	readonly autoFocusRuns: number
	readonly flips: number
	readonly dithers: number
	// Milliseconds the run spent in the actions of each kind, failed attempts included; a kind absent spent none. The
	// captures hold the exposures, their downloads, and their saves.
	readonly durations: Readonly<Partial<Record<SequencerActionKind, number>>>
	// What the run's start opened or changed and its end did not undo, in the order of the start; absent when it undid all.
	// Only the run's own steps count: Safety or the operator may have undone them since.
	readonly left?: readonly SequencerOpened[]
}

// What a start step opens or changes and an end step undoes: the dome or roof, the cover, the mount (unparked), the
// camera (cooled).
export type SequencerOpened = 'dome' | 'cover' | 'mount' | 'camera'

// Row of the history of runs.
export interface SequencerRunRecord {
	readonly runId: string
	// Plan it ran; absent once that plan was deleted.
	readonly planId?: string
	readonly planName: string
	readonly planRevision: number
	readonly profileId?: string
	readonly site: PlanningSite
	readonly state: SequencerRunState
	// Why it ended, meant for people.
	readonly reason?: string
	readonly summary?: SequencerRunSummary
	// Warnings and errors of its log, oldest first; absent while running.
	readonly log?: readonly SequencerLogEntry[]
	readonly startedAt: number
	readonly endedAt?: number
}

// Frame a run saved, as recordFrame writes it.
export interface SequencerFrameRecord {
	readonly runId: string
	readonly planId: string
	// Frame of the capture frame registry.
	readonly frameId: string
	readonly targetId: string
	// Block as the run's snapshot holds it.
	readonly block: SequencerBlock
}

// Row of sequencer_plans.
interface PlanRow {
	readonly schema_version: number
	readonly document: string
	readonly revision: number
	readonly created_at: number
	readonly updated_at: number
}

// Row of sequencer_runs.
interface RunRow {
	readonly run_id: string
	readonly plan_id: string | null
	readonly plan_name: string
	readonly plan_revision: number
	readonly profile_id: string | null
	readonly site: string
	readonly state: SequencerRunState
	readonly reason: string | null
	readonly summary: string | null
	readonly log: string | null
	readonly started_at: number
	readonly ended_at: number | null
}

// Returns the record of a plan row, or undefined when its document is of another schema version, which is not read.
function recordOf(row: PlanRow | null): SequencerPlanRecord | undefined {
	if (!row || row.schema_version !== SEQUENCER_PLAN_SCHEMA_VERSION) return undefined
	return { plan: JSON.parse(row.document) as SequencerPlan, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at }
}

// Returns the record of a run row.
function runOf(row: RunRow): SequencerRunRecord {
	return {
		runId: row.run_id,
		...(row.plan_id !== null && { planId: row.plan_id }),
		planName: row.plan_name,
		planRevision: row.plan_revision,
		...(row.profile_id !== null && { profileId: row.profile_id }),
		site: JSON.parse(row.site) as PlanningSite,
		state: row.state,
		...(row.reason !== null && { reason: row.reason }),
		...(row.summary !== null && { summary: JSON.parse(row.summary) as SequencerRunSummary }),
		...(row.log !== null && { log: JSON.parse(row.log) as SequencerLogEntry[] }),
		startedAt: row.started_at,
		...(row.ended_at !== null && { endedAt: row.ended_at }),
	}
}

// Plans of the Sequencer.
export class SequencerPlanStore {
	// Creates the store over database.
	constructor(readonly database: AppDatabase) {}

	// Returns a plan; undefined when it does not exist or is of another schema version.
	get(id: string): SequencerPlanRecord | undefined {
		return recordOf(this.database.db.query<PlanRow, [string]>('SELECT schema_version, document, revision, created_at, updated_at FROM sequencer_plans WHERE id = ?').get(id))
	}

	// Returns every plan with its progress counts, most recently changed first.
	list(): SequencerPlanSummary[] {
		const db = this.database.db
		const acquired = new Map<string, Map<string, number>>()

		for (const { plan_id, block_id, acquired: count } of db.query<{ plan_id: string; block_id: string; acquired: number }, []>('SELECT plan_id, block_id, acquired FROM sequencer_progress').all()) {
			const blocks = acquired.get(plan_id) ?? new Map<string, number>()
			blocks.set(block_id, count)
			acquired.set(plan_id, blocks)
		}

		return db
			.query<PlanRow, []>('SELECT schema_version, document, revision, created_at, updated_at FROM sequencer_plans ORDER BY updated_at DESC, id')
			.all()
			.flatMap((row) => {
				const record = recordOf(row)
				if (!record) return []
				const { plan } = record
				const progress = acquired.get(plan.id)
				const blocks = enabledBlocks(plan)
				return [
					{
						id: plan.id,
						name: plan.name,
						revision: record.revision,
						updatedAt: record.updatedAt,
						targets: plan.targets.length,
						total: blocks.reduce((sum, { block }) => sum + block.count, 0),
						acquired: blocks.reduce((sum, { block }) => sum + Math.min(block.count, progress?.get(block.id) ?? 0), 0),
					},
				]
			})
	}

	// Saves a whole plan in one transaction when expectedRevision is the one stored (0 creates it). The progress of the
	// blocks the save changes so their frames no longer integrate, or deletes, is dropped with it; when any of them acquired
	// frames, the save is refused naming them unless resetProgress confirms it.
	save(plan: SequencerPlan, expectedRevision: number, resetProgress: boolean, now: number = Date.now()): SequencerPlanSaveOutcome {
		return this.database.write((): SequencerPlanSaveOutcome => {
			const current = this.get(plan.id)
			if ((current?.revision ?? 0) !== expectedRevision) return { status: 'conflict', current: current ?? null }

			const changes = current ? progressChanges(current.plan, plan) : { reset: [], removed: [] }
			const dropped = [...changes.reset, ...changes.removed]
			const progress = new Map(this.#progress(plan.id).map((entry) => [entry.blockId, entry.acquired]))
			const losses = dropped.flatMap((blockId) => ((progress.get(blockId) ?? 0) > 0 ? [{ blockId, acquired: progress.get(blockId)! }] : []))
			if (losses.length > 0 && !resetProgress) return { status: 'progressReset', blocks: losses }

			const db = this.database.db
			const revision = current ? current.revision + 1 : 1
			db.query(
				`INSERT INTO sequencer_plans (id, name, schema_version, document, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (id) DO UPDATE SET name = excluded.name, schema_version = excluded.schema_version, document = excluded.document, revision = excluded.revision, updated_at = excluded.updated_at`,
			).run(plan.id, plan.name, SEQUENCER_PLAN_SCHEMA_VERSION, JSON.stringify(plan), revision, current?.createdAt ?? now, now)
			const remove = db.query('DELETE FROM sequencer_progress WHERE plan_id = ? AND block_id = ?')
			for (const blockId of dropped) remove.run(plan.id, blockId)

			return { status: 'saved', record: this.get(plan.id)!, progressReset: changes.reset.filter((blockId) => progress.has(blockId)) }
		})
	}

	// Deletes a plan with its progress; its runs keep its name. Returns whether it existed.
	remove(id: string): boolean {
		return this.database.write(() => this.database.db.query('DELETE FROM sequencer_plans WHERE id = ?').run(id).changes > 0)
	}

	// Returns the progress of the blocks of a plan that acquired a frame since their last reset.
	progress(id: string): SequencerBlockProgress[] {
		return this.#progress(id)
	}

	// Drops the progress of some blocks of a plan, or of all of them when blockIds is absent. Returns the blocks reset.
	resetProgress(id: string, blockIds?: readonly string[]): string[] {
		return this.database.write(() => {
			const reset = this.#progress(id)
				.map((entry) => entry.blockId)
				.filter((blockId) => !blockIds || blockIds.includes(blockId))
			const remove = this.database.db.query('DELETE FROM sequencer_progress WHERE plan_id = ? AND block_id = ?')
			for (const blockId of reset) remove.run(id, blockId)
			return reset
		})
	}

	// Records a frame a run saved and adds it to the progress of its block, in one transaction. A block the plan no longer
	// has, or changed so the frame no longer integrates with its new frames, gets no progress; the frame is still recorded
	// for the run. Returns the progress of the block, or undefined when none was added.
	recordFrame({ runId, planId, frameId, targetId, block }: SequencerFrameRecord, now: number = Date.now()): SequencerBlockProgress | undefined {
		return this.database.write(() => {
			const db = this.database.db
			// A frame the registry did not record (it failed to persist) gives no row, but still counts.
			db.query('INSERT OR IGNORE INTO sequencer_run_frames (run_id, frame_id, target_id, block_id) SELECT ?, frame_id, ?, ? FROM capture_frames WHERE frame_id = ?').run(runId, targetId, block.id, frameId)
			const current = this.get(planId)
				?.plan.targets.flatMap((target) => target.blocks)
				.find((each) => each.id === block.id)
			if (!current || resetsProgress(block, current)) return undefined
			db.query('INSERT INTO sequencer_progress (plan_id, block_id, acquired, accepted, updated_at) VALUES (?, ?, 1, 1, ?) ON CONFLICT (plan_id, block_id) DO UPDATE SET acquired = acquired + 1, accepted = accepted + 1, updated_at = excluded.updated_at').run(planId, block.id, now)
			return this.#progress(planId).find((entry) => entry.blockId === block.id)
		})
	}

	// Returns the progress rows of a plan.
	#progress(id: string): SequencerBlockProgress[] {
		return this.database.db.query<SequencerBlockProgress, [string]>('SELECT block_id AS blockId, acquired, accepted, updated_at AS updatedAt FROM sequencer_progress WHERE plan_id = ? ORDER BY block_id').all(id)
	}
}

// Runs of the Sequencer.
export class SequencerRunStore {
	// Creates the store over database.
	constructor(readonly database: AppDatabase) {}

	// Records a run that started.
	start(run: Pick<SequencerRunRecord, 'runId' | 'planId' | 'planName' | 'planRevision' | 'profileId' | 'site' | 'startedAt'>) {
		this.database.write(() => {
			this.database.db
				.query("INSERT INTO sequencer_runs (run_id, plan_id, plan_name, plan_revision, profile_id, site, state, started_at) VALUES (?, (SELECT id FROM sequencer_plans WHERE id = ?), ?, ?, ?, ?, 'running', ?)")
				.run(run.runId, run.planId ?? null, run.planName, run.planRevision, run.profileId ?? null, JSON.stringify(run.site), run.startedAt)
		})
	}

	// Records how a run ended, with the warnings and errors of its log.
	end(runId: string, state: Exclude<SequencerRunState, 'running' | 'interrupted'>, reason: string | undefined, summary: SequencerRunSummary, log: readonly SequencerLogEntry[], endedAt: number) {
		this.database.write(() => {
			this.database.db.query('UPDATE sequencer_runs SET state = ?, reason = ?, summary = ?, log = ?, ended_at = ? WHERE run_id = ?').run(state, reason ?? null, JSON.stringify(summary), JSON.stringify(log), endedAt, runId)
		})
	}

	// Returns the latest runs, newest first.
	// Returns the runs started at from or later and before to (Unix ms), oldest first.
	between(from: number, to: number): SequencerRunRecord[] {
		return this.database.db.query<RunRow, [number, number]>('SELECT * FROM sequencer_runs WHERE started_at >= ? AND started_at < ? ORDER BY started_at, run_id').all(from, to).map(runOf)
	}

	list(limit: number): SequencerRunRecord[] {
		return this.database.db.query<RunRow, [number]>('SELECT * FROM sequencer_runs ORDER BY started_at DESC, run_id LIMIT ?').all(limit).map(runOf)
	}

	// Deletes the rows of the runs of a plan that ended, with the frames they recorded (the files on disk and the progress
	// of the plan stay); a run going on keeps its row. Returns the ids of the runs deleted.
	clear(planId: string): string[] {
		return this.database.write(() =>
			this.database.db
				.query<{ run_id: string }, [string]>("DELETE FROM sequencer_runs WHERE plan_id = ? AND state != 'running' RETURNING run_id")
				.all(planId)
				.map((row) => row.run_id),
		)
	}

	// Records the runs a previous server left running as interrupted, at now; nothing resumes them.
	interruptRunning(now: number = Date.now()) {
		this.database.write(() => {
			this.database.db.query("UPDATE sequencer_runs SET state = 'interrupted', reason = 'The server stopped while the run was going on', ended_at = ? WHERE state = 'running'").run(now)
		})
	}

	// Returns the frames a run saved, by block id, with their frame ids.
	frames(runId: string): { readonly frameId: string; readonly targetId: string; readonly blockId: string }[] {
		return this.database.db.query<{ frameId: string; targetId: string; blockId: string }, [string]>('SELECT frame_id AS frameId, target_id AS targetId, block_id AS blockId FROM sequencer_run_frames WHERE run_id = ?').all(runId)
	}
}
