import { equatorialFromJ2000 } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { sameSite } from 'nebulosa/src/astronomy/observer/location'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import { type ResourceRequest, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { deg } from 'nebulosa/src/math/units/angle'
import type { AstroWeatherNight } from './astroweather.night'
import { findDevice } from './commands'
import type { ManagedDeviceType } from './devices'
import type { EnclosureDeclaration } from './equipment'
import { slotName } from './focusoffsets'
import { errorResponse } from './http'
import type { MountLimits } from './mountlimits'
import type { PlanningSite } from './observingplanner.astronomy'
import type { OperationDevice } from './operations'
import { PROFILE_ROLE_TYPES, type ProfileEquipmentRole, type ProfileSetupResolution } from './profilesetup'
import type { SafetySnapshot } from './safety'
import { importSequencerPlan, type SequencerPlan, type SequencerPlanFile, sequencerPlanErrors } from './sequencer.plan'
import { SEQUENCER_ROLE_TYPES, SEQUENCER_RUN_OWNER_KIND, SequencerRun, type SequencerRunDevices, type SequencerRunEvent, type SequencerRunServices, type SequencerRunSnapshot } from './sequencer.runner'
import type { SequencerBlockProgress, SequencerPlanRecord, SequencerPlanStore, SequencerPlanSummary, SequencerProgressLoss, SequencerRunRecord, SequencerRunStore } from './sequencer.store'
import { requiredRoles, type SequencerStartRequest, type SequencerValidationReport, validateStart } from './sequencer.validation'
import { type SequencerNightWindows, sequencerNightWindows } from './sequencer.windows'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'
import { sourceTemperature } from './temperature'
import type { ServerEvent } from './websocket'

// Sequencer: the plans an operator writes, the progress of their blocks across runs and nights, the runs, and their
// routes and events. A plan is saved whole with the revision it was edited from; a save that would drop acquired progress
// is refused naming it until the tab confirms it. A run starts only once its validation passed, reserving every device
// of its equipment setup in one call of the arbiter, so two starts cannot both pass; several runs go on at once on
// disjoint setups, one per plan, and never two under one roll-off roof one of them opens or closes (that would need an
// observatory-level coordinator). Times are Unix milliseconds (UTC).

// Stable code of a refusal of the Sequencer.
export type SequencerErrorCode = 'notFound' | 'conflict' | 'progressReset' | 'invalidPlan' | 'invalidFormat' | 'schemaVersion' | 'running' | 'busy' | 'invalidStart'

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

// Body of POST /api/sequencer/plans/:id/windows.
export interface SequencerWindowsRequest {
	readonly site: PlanningSite
	// Draft of the plan, whose windows are computed in place of the saved plan's, so an editor shows the windows of its edits.
	readonly plan?: SequencerPlan
	// Instant of the night asked for; now when absent.
	readonly at?: number
}

// Body of POST /api/sequencer/runs/:id/stop: after the step in flight or now, then with the end of the plan or without.
export interface SequencerStopRequest {
	readonly mode: 'afterStep' | 'now'
	readonly runEnd: boolean
}

// Answer 202 of POST /api/sequencer/runs.
export interface SequencerRunStarted {
	readonly runId: string
}

// Answer 422 invalidStart of POST /api/sequencer/runs: the validation that refused it.
export interface SequencerStartRefusal {
	readonly report: SequencerValidationReport
}

// Body of GET /api/sequencer/runs: every active and recently ended run, and the latest rows of the history.
export interface SequencerRunsSnapshot {
	readonly runs: readonly SequencerRunSnapshot[]
	readonly history: readonly SequencerRunRecord[]
}

// Notification published when a plan was saved (summary present) or deleted (summary absent), when the progress of a
// plan changed, with its whole progress after the change and the run that added a frame, if one did, when the history of
// the ended runs of a plan was deleted, and by the runs.
export type SequencerEvent =
	| { readonly type: 'sequencer:plan'; readonly planId: string; readonly summary?: SequencerPlanSummary }
	| { readonly type: 'sequencer:progress'; readonly planId: string; readonly runId?: string; readonly progress: readonly SequencerBlockProgress[] }
	| { readonly type: 'sequencer:history'; readonly planId: string }
	| SequencerRunEvent

// What the service reads besides the plans and the runs.
export interface SequencerSources {
	// Services the runs compose.
	readonly services: SequencerRunServices
	// Resolution of the equipment setup of a profile; undefined for an unknown profile.
	readonly setup: (profileId: string) => ProfileSetupResolution | undefined
	// Night of the Astro Weather at an instant for a site.
	readonly night: (site: PlanningSite, time: number) => AstroWeatherNight
	// Kernels the Sun of the windows is taken from.
	readonly kernels?: () => SpiceKernelSnapshot
	// Armed observatories of Safety.
	readonly safety: () => SafetySnapshot
	// Equipment of a device, and the enclosures of the domes.
	readonly equipment: {
		readonly resolvedEquipment: (device: OperationDevice) => string | undefined
		readonly enclosureOf: (equipmentId: string) => EnclosureDeclaration | undefined
		readonly domesCovering: (equipmentId: string) => readonly string[]
	}
	// Whether the plate solver has an index to solve with.
	readonly solverUsable: () => Promise<boolean>
	readonly limits: Pick<MountLimits, 'refusal'>
	// Clock of the service, replaced by tests.
	readonly now?: () => number
}

// Ended runs kept for GET after their end.
const RECENT_RUNS = 20

// Rows of the history answered by GET /api/sequencer/runs.
const HISTORY_ROWS = 20

// Start tokens remembered, so a repeated start answers its run; oldest first out.
const MAX_TOKENS = 256

// Roles of the optical train a run holds whenever the setup has them, so no filter, focus, or angle changes under it.
const TRAIN_ROLES: ReadonlySet<ProfileEquipmentRole> = new Set(['FILTER_WHEEL', 'FOCUSER', 'ROTATOR'])

// Whether two devices are the same.
function same(a: OperationDevice | undefined, b: OperationDevice | undefined) {
	return a !== undefined && b !== undefined && a.connectionId === b.connectionId && a.deviceId === b.deviceId
}

// Plans and runs of the Sequencer.
export class SequencerService implements Disposable {
	// Runs going on, and the latest that ended, by id.
	readonly #runs = new Map<string, SequencerRun>()
	// Run each remembered start token began.
	readonly #tokens = new Map<string, string>()
	readonly #now: () => number

	// Creates the service over the stores of the plans and of the runs; publish receives every event once its write
	// committed, and sources is what the runs read and compose.
	constructor(
		readonly plans: SequencerPlanStore,
		readonly history: SequencerRunStore,
		readonly publish: (event: SequencerEvent) => void,
		readonly sources: SequencerSources,
	) {
		this.#now = sources.now ?? Date.now
	}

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
	// acquired frames it would drop, until resetProgress confirms it. A run of the plan keeps the snapshot it took.
	save(id: string, { plan, expectedRevision, resetProgress }: SequencerPlanSaveRequest): Response {
		const document = { ...plan, id }
		const errors = sequencerPlanErrors(document)
		if (errors.length > 0) return errorResponse(errors[0], 422, 'invalidPlan' satisfies SequencerErrorCode, { errors })

		const outcome = this.plans.save(document, expectedRevision, resetProgress === true)
		if (outcome.status === 'conflict') return errorResponse('The plan was changed by another tab', 409, 'conflict' satisfies SequencerErrorCode, { current: outcome.current })
		if (outcome.status === 'progressReset') return errorResponse('Saving drops frames already acquired', 409, 'progressReset' satisfies SequencerErrorCode, { blocks: outcome.blocks } satisfies SequencerProgressResetRefusal)

		const progress = this.plans.progress(id)
		this.#published(id)
		if (expectedRevision > 0) this.publish({ type: 'sequencer:progress', planId: id, progress })
		return Response.json({ ...outcome.record, progress, progressReset: outcome.progressReset } satisfies SequencerPlanSaved)
	}

	// Deletes a plan with its progress. Responds 204, 404 when it does not exist, and 409 running while a run uses it.
	remove(id: string): Response {
		if (this.running(id)) return errorResponse('The plan is running', 409, 'running' satisfies SequencerErrorCode)
		if (!this.plans.remove(id)) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		this.publish({ type: 'sequencer:plan', planId: id })
		return new Response(null, { status: 204 })
	}

	// Deletes the history of the runs of a plan that ended, forgetting them here too; a run going on stays. Responds with
	// the runs snapshot left (SequencerRunsSnapshot), and 404 for an unknown plan.
	clearHistory(id: string): Response {
		if (!this.plans.get(id)) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		this.history.clear(id)
		for (const run of this.#runs.values()) if (run.planId === id && !run.active) this.#runs.delete(run.runId)
		this.publish({ type: 'sequencer:history', planId: id })
		return Response.json(this.runs())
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

	// Resets the progress of some blocks of a plan, or all. Responds with the progress left, 404 for an unknown plan, and 409
	// running while a run uses it, since the run counts from the progress it started with.
	resetProgress(id: string, { blockIds }: SequencerProgressResetRequest): Response {
		if (!this.plans.get(id)) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		if (this.running(id)) return errorResponse('The plan is running', 409, 'running' satisfies SequencerErrorCode)
		this.plans.resetProgress(id, blockIds)
		const progress = this.plans.progress(id)
		this.publish({ type: 'sequencer:progress', planId: id, progress })
		this.#published(id)
		return Response.json(progress)
	}

	// Responds with the windows of the targets of a plan on the night of an instant at a site, and 404 for an unknown plan.
	windows(id: string, { site, at, plan }: SequencerWindowsRequest): Response {
		const record = this.plans.get(id)
		if (!record) return errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode)
		return Response.json(this.#windows(plan ?? record.plan, site, at ?? this.#now()) satisfies SequencerNightWindows)
	}

	// Whether a run uses a plan now.
	running(planId: string): boolean {
		return this.#active().some((run) => run.planId === planId)
	}

	// Returns every active and recently ended run, with the latest rows of the history.
	runs(): SequencerRunsSnapshot {
		return { runs: Array.from(this.#runs.values(), (run) => run.snapshot()), history: this.history.list(HISTORY_ROWS) }
	}

	// Responds with the validation of a start (SequencerValidationReport), and 404 for an unknown plan or profile.
	async validate(request: SequencerStartRequest): Promise<Response> {
		const prepared = this.#prepare(request, await this.sources.solverUsable())
		return prepared.ok ? Response.json(prepared.report) : prepared.response
	}

	// Starts a run. Responds 202 with SequencerRunStarted (a repeated token answers its run), 404 for an unknown plan or
	// profile, 422 invalidStart with the report when the validation refused it, and 409 busy naming what holds a device of
	// the setup, which leaves nothing reserved. Everything from the validation to the reservation runs in one synchronous step,
	// so two starts never both pass.
	async start(request: SequencerStartRequest): Promise<Response> {
		const solverUsable = await this.sources.solverUsable()
		const known = this.#tokens.get(request.token)
		if (known) return Response.json({ runId: known } satisfies SequencerRunStarted, { status: 202 })

		const prepared = this.#prepare(request, solverUsable)
		if (!prepared.ok) return prepared.response
		const { report, record, devices, windows, mountEquipmentId, roofEquipmentId } = prepared
		if (report.errors.length > 0) return errorResponse(report.errors[0].message, 422, 'invalidStart' satisfies SequencerErrorCode, { report } satisfies SequencerStartRefusal)

		const runId = Bun.randomUUIDv7()
		const { services } = this.sources
		const resources = new Map<string, ResourceRequest>()

		for (const [role, , type] of SEQUENCER_ROLE_TYPES) {
			const device = devices[role] && findDevice(services, devices[role].connectionId, type, devices[role].deviceId)
			if (device) resources.set(resourceKey(device), { key: resourceKey(device), device })
		}

		const reserved = services.operations.arbiter.reserve({ id: runId, kind: SEQUENCER_RUN_OWNER_KIND }, Array.from(resources.values()))

		if (!reserved.ok) {
			const holders = Array.from(new Set(reserved.conflicts.map((conflict) => (conflict.ownerKind === SEQUENCER_RUN_OWNER_KIND ? `Sequencer: ${this.#runs.get(conflict.ownerId)?.input.plan.name ?? 'another plan'}` : conflict.ownerKind))))
			return errorResponse(`A device of the setup is held by ${holders.join(', ')}`, 409, 'busy' satisfies SequencerErrorCode, { holders })
		}

		const acquired = Object.fromEntries(this.plans.progress(record.plan.id).map((entry) => [entry.blockId, entry.acquired]))
		this.history.start({ runId, planId: record.plan.id, planName: record.plan.name, planRevision: record.revision, profileId: request.profileId, site: request.site, startedAt: this.#now() })

		const run = new SequencerRun(
			{ runId, plan: record.plan, revision: record.revision, request, devices, reservation: reserved.reservation, windows, acquired, mountEquipmentId, roofEquipmentId },
			services,
			this.plans,
			this.history,
			(event) => {
				this.publish(event)
				// The summary of the plan counts the frames acquired too.
				if (event.type === 'sequencer:progress') this.#published(event.planId)
			},
			(planId) => this.plans.progress(planId),
			this.#now,
		)

		this.#runs.set(runId, run)
		this.#tokens.set(request.token, runId)
		if (this.#tokens.size > MAX_TOKENS) this.#tokens.delete(this.#tokens.keys().next().value!)
		void run.run().finally(() => this.#trim())
		return Response.json({ runId } satisfies SequencerRunStarted, { status: 202 })
	}

	// Returns a run, for a caller inside the process; undefined for an unknown one.
	run(runId: string): SequencerRun | undefined {
		return this.#runs.get(runId)
	}

	// Stops a run. Responds 202, also when it already ended, and 404 for an unknown run.
	stop(runId: string, { mode, runEnd }: SequencerStopRequest): Response {
		const run = this.#runs.get(runId)
		if (!run) return errorResponse('Run not found', 404, 'notFound' satisfies SequencerErrorCode)
		void run.stop(mode, runEnd)
		return new Response(null, { status: 202 })
	}

	// Wakes the runs that wait when a device connects or disconnects, or a monitor of a meridian flip changes.
	consume(event: ServerEvent) {
		if (event.type === 'device:updated' || event.type === 'device:added' || event.type === 'device:removed' || event.type === 'connection:open' || event.type === 'connection:close' || event.type === 'meridianFlip:updated') {
			for (const run of this.#active()) run.wake()
		}
	}

	// Stops every run now, without its end, and resolves once each one ended and released its reservation; nothing resumes
	// them. Never rejects.
	async stopAll() {
		const active = this.#active()
		for (const run of active) void run.stop('now', false)
		await Promise.all(active.map((run) => run.ended.promise))
	}

	// Stops every run now, without its end; nothing resumes them.
	[Symbol.dispose]() {
		void this.stopAll()
	}

	// Runs that have not ended.
	#active() {
		return Array.from(this.#runs.values()).filter((run) => run.active)
	}

	// Forgets the oldest ended runs beyond RECENT_RUNS.
	#trim() {
		const ended = Array.from(this.#runs.values()).filter((run) => !run.active)
		for (const run of ended.slice(0, Math.max(0, ended.length - RECENT_RUNS))) this.#runs.delete(run.runId)
	}

	// Windows of a plan on the night of an instant, with what each target still needs of the progress of the plan.
	#windows(plan: SequencerPlan, site: PlanningSite, at: number) {
		const acquired = Object.fromEntries(this.plans.progress(plan.id).map((entry) => [entry.blockId, entry.acquired]))
		return sequencerNightWindows(plan, site, at, (time) => this.sources.night(site, time), acquired, this.sources.kernels?.())
	}

	// Reads what the validation of a start needs and validates it, with the devices of the setup it would reserve: the
	// roles the plan needs, and the optical train whenever the setup has it.
	#prepare(request: SequencerStartRequest, solverUsable: boolean) {
		const record = this.plans.get(request.planId)
		if (!record) return { ok: false, response: errorResponse('Plan not found', 404, 'notFound' satisfies SequencerErrorCode) } as const
		const resolution = this.sources.setup(request.profileId)
		if (!resolution) return { ok: false, response: errorResponse('Profile not found', 404, 'notFound' satisfies SequencerErrorCode) } as const

		const { plan } = record
		const { services, equipment } = this.sources
		const required = new Set(requiredRoles(plan))
		const resolved: Partial<Record<keyof SequencerRunDevices, OperationDevice>> = {}

		for (const [role, name] of SEQUENCER_ROLE_TYPES) {
			const role_ = resolution.roles[name]
			if ('device' in role_ && (required.has(name) || TRAIN_ROLES.has(name))) resolved[role] = role_.device
		}

		// Roles the plan needs whose device is there but not connected to its hardware; the mount of a disconnected one reports
		// no site, so its facts are left out.
		const disconnected = [...required].filter((role) => {
			const resolved = resolution.roles[role]
			return 'device' in resolved && findDevice(services, resolved.device.connectionId, PROFILE_ROLE_TYPES[role], resolved.device.deviceId)?.connected !== true
		})
		const devices = resolved as SequencerRunDevices
		const { site } = request
		const windows = this.#windows(plan, site, this.#now())
		const mount = devices.mount && findDevice(services, devices.mount.connectionId, 'mount', devices.mount.deviceId)
		const wheel = devices.wheel && findDevice(services, devices.wheel.connectionId, 'wheel', devices.wheel.deviceId)
		const focuser = devices.focuser && findDevice(services, devices.focuser.connectionId, 'focuser', devices.focuser.deviceId)

		// Safety: an armed arm that guards the dome and the mount of the setup, and the sources the setup has.
		const domeRole = resolution.roles.DOME
		const dome = 'device' in domeRole ? domeRole.device : undefined
		const arms = this.sources.safety().arms.filter((arm) => same(arm.devices.mount, devices.mount) || same(arm.devices.dome, dome))
		const guarded = dome !== undefined && arms.some((arm) => same(arm.devices.dome, dome) && same(arm.devices.mount, devices.mount))
		const sources = 'device' in resolution.roles.WEATHER || arms.some((arm) => arm.sources.length > 0)

		// Targets outside the limits of the mount at the start, the middle, and the end of their window.
		const outsideLimits = new Set<string>()

		if (mount) {
			for (const night of windows.targets) {
				const target = plan.targets.find((each) => each.id === night.targetId)
				if (!target || !night.window) continue
				const { start, end } = night.window
				const refused = [start, (start + end) / 2, end].every((instant) => {
					const time = timeUnix(instant / 1000, true)
					const [rightAscension, declination] = equatorialFromJ2000(target.rightAscension, target.declination, time)
					return this.sources.limits.refusal(mount, rightAscension, declination, time) !== undefined
				})
				if (refused) outsideLimits.add(target.id)
			}
		}

		// Concurrency: one run per plan, and never two runs under one roof one of them opens or closes.
		const mountEquipmentId = devices.mount && equipment.resolvedEquipment(devices.mount)
		const domeEquipmentId = devices.dome && equipment.resolvedEquipment(devices.dome)
		const roof = domeEquipmentId !== undefined ? equipment.enclosureOf(domeEquipmentId) : undefined
		const controls = plan.start.openDome || plan.end.closeDome || plan.start.domeSlaving
		const roofEquipmentId = roof?.kind === 'rollOffRoof' && controls ? domeEquipmentId : undefined
		const active = this.#active()
		const covering = mountEquipmentId !== undefined ? equipment.domesCovering(mountEquipmentId) : []
		const underAnother = active.some((run) => run.input.roofEquipmentId !== undefined && covering.includes(run.input.roofEquipmentId))
		const overAnother = roofEquipmentId !== undefined && active.some((run) => run.input.mountEquipmentId !== undefined && roof!.mounts.includes(run.input.mountEquipmentId))

		// A roll-off roof of the setup over its mount, closed now: the mount unparks only under it open.
		const roofEquipment = dome && equipment.resolvedEquipment(dome)
		const roofState = dome && findDevice(services, dome.connectionId, 'dome', dome.deviceId)
		const coversMount = roofEquipment !== undefined && mountEquipmentId !== undefined && equipment.enclosureOf(roofEquipment)?.kind === 'rollOffRoof' && equipment.domesCovering(mountEquipmentId).includes(roofEquipment)
		const roofClosed = coversMount && !(roofState?.connected === true && (roofState.hasShutter ? roofState.shutterState === 'OPEN' : !roofState.parked && !roofState.parking))

		// An arm over the setup in any state but safe, the unsafe ones first, so a recovering one is told only alone.
		const unsafe = arms.find((arm) => arm.state === 'unsafe' || arm.state === 'unsafePending') ?? arms.find((arm) => arm.state === 'recovering')

		const report = validateStart({
			plan,
			revision: record.revision,
			request,
			roles: resolution.roles,
			...(wheel && { wheelNames: Array.from({ length: wheel.count }, (_, slot) => slotName(wheel, slot)) }),
			disconnected,
			...(mount?.connected && {
				mount: {
					sameSite: sameSite(mount.geographicCoordinate, { latitude: deg(site.latitude), longitude: deg(site.longitude) }),
					gem: mount.mountType === 'EQ_GEM' || (mount.mountType === 'UNKNOWN' && request.relations.flip?.treatUnknownMountAsGem === true),
					monitorEnabled: services.monitor.monitor(devices.mount.connectionId, devices.mount.deviceId) !== undefined,
					parked: mount.parked,
				},
			}),
			safety: { dome: dome !== undefined, guarded, sources },
			...(unsafe && unsafe.state !== 'safe' && { unsafe: { state: unsafe.state, ...(unsafe.state === 'recovering' && { safeAt: unsafe.since + unsafe.policy.safeDelay * 1000 }) } }),
			roofClosed,
			now: this.#now(),
			solverUsable,
			temperatureSource: request.relations.temperatureCompensation ? sourceTemperature(services, request.relations.temperatureCompensation.source) !== undefined : focuser?.hasThermometer === true,
			windows,
			acquired: Object.fromEntries(this.plans.progress(plan.id).map((entry) => [entry.blockId, entry.acquired])),
			outsideLimits,
			planRunning: this.running(plan.id),
			enclosureShared: underAnother || overAnother,
		})

		return { ok: true, report, record, devices, windows, mountEquipmentId, roofEquipmentId } as const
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
		'/api/sequencer/plans/:id/history': {
			// Deletes the history of the ended runs of a plan; answers the runs left (SequencerRunsSnapshot).
			DELETE: (req) => service.clearHistory(req.params.id),
		},
		'/api/sequencer/plans/:id/windows': {
			// Windows of the targets of a plan tonight (SequencerNightWindows) for a site (SequencerWindowsRequest).
			POST: async (req) => service.windows(req.params.id, (await req.json()) as SequencerWindowsRequest),
		},
		'/api/sequencer/runs': {
			// Active and recent runs, and the history (SequencerRunsSnapshot).
			GET: () => Response.json(service.runs()),
			// Starts a run (SequencerStartRequest).
			POST: async (req) => service.start((await req.json()) as SequencerStartRequest),
		},
		'/api/sequencer/runs/validate': {
			// Validation report of a start (SequencerValidationReport); starts nothing.
			POST: async (req) => service.validate((await req.json()) as SequencerStartRequest),
		},
		'/api/sequencer/runs/:id/stop': {
			// Stops a run (SequencerStopRequest).
			POST: async (req) => service.stop(req.params.id, (await req.json()) as SequencerStopRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
