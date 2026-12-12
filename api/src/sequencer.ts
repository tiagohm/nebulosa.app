import { errorResponse } from './http'
import { importSequencerPlan, type SequencerPlan, type SequencerPlanFile, sequencerPlanErrors } from './sequencer.plan'
import type { SequencerBlockProgress, SequencerPlanRecord, SequencerPlanStore, SequencerPlanSummary, SequencerProgressLoss } from './sequencer.store'

// Sequencer: the plans an operator writes, the progress of their blocks across runs and nights, and their routes and
// events. A plan is saved whole with the revision it was edited from; a save that would drop acquired progress is refused
// naming it until the tab confirms it. Times are Unix milliseconds (UTC).

// Stable code of a refusal of the Sequencer.
export type SequencerErrorCode = 'notFound' | 'conflict' | 'progressReset' | 'invalidPlan' | 'invalidFormat' | 'schemaVersion' | 'running'

// Body of GET /api/sequencer/plans.
export interface SequencerPlansSnapshot {
	// Every plan, most recently changed first.
	readonly plans: readonly SequencerPlanSummary[]
}

// Body of GET /api/sequencer/plans/:id: the plan, its revision, and the progress of its blocks.
export interface SequencerPlanDetail extends SequencerPlanRecord {
	readonly progress: readonly SequencerBlockProgress[]
}

// Body of PUT /api/sequencer/plans/:id.
export interface SequencerPlanSaveRequest {
	// Whole plan, its id the one of the route.
	readonly plan: SequencerPlan
	// Revision the tab edited; 0 creates the plan.
	readonly expectedRevision: number
	// Whether the tab confirmed dropping the acquired progress of the blocks the save changes or deletes.
	readonly resetProgress?: boolean
}

// Answer of a save: the plan saved and the blocks whose progress it reset.
export interface SequencerPlanSaved extends SequencerPlanDetail {
	readonly progressReset: readonly string[]
}

// Answer 409 progressReset of a save: the blocks whose acquired frames it would drop.
export interface SequencerProgressResetRefusal {
	readonly blocks: readonly SequencerProgressLoss[]
}

// Body of POST /api/sequencer/plans/:id/progress/reset.
export interface SequencerProgressResetRequest {
	// Blocks to reset; absent resets every block.
	readonly blockIds?: readonly string[]
}

// Notification published when a plan was saved (summary present) or deleted (summary absent), and when the progress of a
// plan changed, with its whole progress after the change and the run that added a frame, if one did.
export type SequencerEvent = { readonly type: 'sequencer:plan'; readonly planId: string; readonly summary?: SequencerPlanSummary } | { readonly type: 'sequencer:progress'; readonly planId: string; readonly runId?: string; readonly progress: readonly SequencerBlockProgress[] }

// Plans and runs of the Sequencer.
export class SequencerService {
	// Creates the service over the store of the plans; publish receives every event once its write committed.
	constructor(
		readonly plans: SequencerPlanStore,
		readonly publish: (event: SequencerEvent) => void,
	) {}

	// Returns every plan.
	snapshot(): SequencerPlansSnapshot {
		return { plans: this.plans.list() }
	}

	// Returns a plan with its progress, or undefined.
	detail(id: string): SequencerPlanDetail | undefined {
		const record = this.plans.get(id)
		return record && { ...record, progress: this.plans.progress(id) }
	}

	// Saves a plan. Responds with SequencerPlanSaved; 422 invalidPlan naming what breaks its rules; 409 conflict with the
	// current plan (null when deleted) when another revision was saved since; 409 progressReset naming the blocks whose
	// acquired frames it would drop, until resetProgress confirms it.
	save(id: string, { plan, expectedRevision, resetProgress }: SequencerPlanSaveRequest): Response {
		const document = { ...plan, id }
		const errors = sequencerPlanErrors(document)
		if (errors.length > 0) return errorResponse(errors[0], 422, 'invalidPlan' satisfies SequencerErrorCode, { errors })

		const outcome = this.plans.save(document, expectedRevision, resetProgress === true)
		if (outcome.status === 'conflict') return errorResponse('The plan was changed by another tab', 409, 'conflict' satisfies SequencerErrorCode, { current: outcome.current })
		if (outcome.status === 'progressReset') return errorResponse('Saving drops frames already acquired', 409, 'progressReset' satisfies SequencerErrorCode, { blocks: outcome.blocks } satisfies SequencerProgressResetRefusal)

		const progress = this.plans.progress(id)
		this.#published(id)
		if (outcome.progressReset.length > 0 || expectedRevision > 0) this.publish({ type: 'sequencer:progress', planId: id, progress })
		return Response.json({ ...outcome.record, progress, progressReset: outcome.progressReset } satisfies SequencerPlanSaved)
	}

	// Deletes a plan with its progress. Responds 204, 404 when it does not exist, and 409 running while a run uses it.
	remove(id: string): Response {
		if (this.running(id)) return errorResponse('The plan is running', 409, 'running' satisfies SequencerErrorCode)
		if (!this.plans.remove(id)) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		this.publish({ type: 'sequencer:plan', planId: id })
		return new Response(null, { status: 204 })
	}

	// Imports an exported plan under a new id, keeping the ids of its targets and blocks; progress never travels. Responds
	// 201 with SequencerPlanSaved, and 422 invalidFormat, schemaVersion, or invalidPlan.
	import(file: SequencerPlanFile): Response {
		const imported = importSequencerPlan(file, Bun.randomUUIDv7())
		if (!imported.ok) return errorResponse(imported.error, 422, imported.code satisfies SequencerErrorCode)
		const errors = sequencerPlanErrors(imported.plan)
		if (errors.length > 0) return errorResponse(errors[0], 422, 'invalidPlan' satisfies SequencerErrorCode, { errors })

		const outcome = this.plans.save(imported.plan, 0, false)
		if (outcome.status !== 'saved') return errorResponse('The plan could not be imported', 409, 'conflict' satisfies SequencerErrorCode)
		this.#published(imported.plan.id)
		return Response.json({ ...outcome.record, progress: [], progressReset: [] } satisfies SequencerPlanSaved, { status: 201 })
	}

	// Resets the progress of some blocks of a plan, or all. Responds with the progress left, and 404 for an unknown plan.
	resetProgress(id: string, { blockIds }: SequencerProgressResetRequest): Response {
		if (!this.plans.get(id)) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		this.plans.resetProgress(id, blockIds)
		const progress = this.plans.progress(id)
		this.publish({ type: 'sequencer:progress', planId: id, progress })
		this.#published(id)
		return Response.json(progress)
	}

	// Whether a run uses a plan now.
	running(_planId: string): boolean {
		return false
	}

	// Publishes the summary of a saved plan.
	#published(id: string) {
		const summary = this.plans.list().find((plan) => plan.id === id)
		if (summary) this.publish({ type: 'sequencer:plan', planId: id, summary })
	}
}

// Routes of the Sequencer.
export function createSequencerRoutes(service: SequencerService) {
	return {
		'/api/sequencer/plans': {
			// Every plan (SequencerPlansSnapshot).
			GET: () => Response.json(service.snapshot()),
		},
		'/api/sequencer/plans/import': {
			// Imports an exported plan (SequencerPlanFile) under a new id.
			POST: async (req) => service.import((await req.json()) as SequencerPlanFile),
		},
		'/api/sequencer/plans/:id': {
			// A plan with its progress (SequencerPlanDetail); 404 notFound.
			GET: (req) => {
				const detail = service.detail(req.params.id)
				return detail ? Response.json(detail) : errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
			},
			// Creates or saves a plan (SequencerPlanSaveRequest).
			PUT: async (req) => service.save(req.params.id, (await req.json()) as SequencerPlanSaveRequest),
			// Deletes a plan and its progress.
			DELETE: (req) => service.remove(req.params.id),
		},
		'/api/sequencer/plans/:id/progress/reset': {
			// Resets the progress of blocks of a plan (SequencerProgressResetRequest).
			POST: async (req) => service.resetProgress(req.params.id, (await req.json()) as SequencerProgressResetRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
