import type { Camera, Device, Dome, Focuser, Mount, Wheel } from 'nebulosa/src/devices/indi/device'
import type { ResourceReservation, ResourceReservationOwner } from 'nebulosa/src/devices/orchestration/resource'
import { toDeg, toHour } from 'nebulosa/src/math/units/angle'
import type { AutoFocusRequest, AutoFocusSessions } from './autofocus'
import type { CameraCooling } from './cameracooling'
import type { CameraCaptures, CaptureSnoop } from './captures'
import { type ClientResolver, type CommandAdmission, type DeviceContext, findDevice } from './commands'
import type { CoverCommands } from './covers'
import type { DeviceRegistry, ManagedDeviceType } from './devices'
import type { CaptureDither, CaptureDitherPlan, CaptureDithering } from './dithering'
import type { DomeCommands } from './domes'
import type { DomeSlavingService } from './domeslaving'
import type { FocusCompensationService } from './focuscompensation'
import type { FocuserCommands } from './focusers'
import { slotName } from './focusoffsets'
import type { FrameMetricsService } from './framemetrics'
import type { GuidingSessions } from './guiding'
import type { MatchedFlatsConfigurationRequest, MatchedFlatsSessions } from './matchedflats'
import type { MeridianFlipService } from './meridianflip'
import type { MeridianFlipExecutionRequest, MeridianFlipExecutor } from './meridianflipexecutor'
import { DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, type ExecutorEligibility } from './meridianflipexecutor.policy'
import type { MountLimits } from './mountlimits'
import type { MountCommands } from './mounts'
import type { OperationDevice, OperationRegistry, ToolInvocation } from './operations'
import type { ProfileEquipmentRole } from './profilesetup'
import { filterKey, type SequencerPlan, type SequencerTarget } from './sequencer.plan'
import { apply, decide, enabledTargets, forecast, initialRunState, nextBlock, runSummary, type SequencerAction, type SequencerFacts, type SequencerFlipFacts, type SequencerForecast, type SequencerGuidingFacts, type SequencerHfdSample, type SequencerOutcome, type SequencerRunState } from './sequencer.policy'
import type { SequencerPlanStore, SequencerRunRecord, SequencerRunStore, SequencerRunSummary } from './sequencer.store'
import { ROLE_TEXT, requiredRoles, type SequencerStartRequest } from './sequencer.validation'
import type { SequencerInterval, SequencerNightWindows } from './sequencer.windows'
import type { TargetCenteringSessions } from './targetcentering'
import { sourceTemperature } from './temperature'
import type { WheelCommands } from './wheels'

// Runner of the Sequencer: one run of a plan under one reservation of the arbiter, holding every device of its equipment
// setup from its start to its end. It loops: collect the facts, ask the policy (sequencer.policy.ts) for the next action,
// carry it out through the admit… method of the service that owns it, under the run's invocation, and apply its outcome.
// Each action awaits the result of exactly what it admitted, never an event; events only wake a run that waits. Each
// light frame is a capture of one frame, so a run decides before every frame and every tool that needs the camera runs
// between two of them. Tokens are deterministic (run, action, count), so a repeated admission never acts twice. Nothing
// survives the process: a restart ends the run, whose row is then recorded as interrupted, and its plan's progress lets the
// next run skip what was done. Instants are Unix milliseconds.

// Kind of owner of the reservation of a run.
export const SEQUENCER_RUN_OWNER_KIND = 'sequencer.run'

// Longest single wait of a run before it decides again, in milliseconds, so a forecast that drifts is followed.
const MAXIMUM_WAIT = 60_000

// Wait of a run whose instant already passed before it decides again, in milliseconds: the facts it waited on, such as the
// view of the meridian flip monitor sampled once a second, are stale until their source samples again.
const STALE_WAIT = 1000

// Wait between two looks at the guide frames while guiding starts, in milliseconds.
const GUIDE_FRAME_POLL = 500

// Guide frames waited for before a star is selected after a motion.
const GUIDE_FRAMES = 2

// Entries of the log of a run kept and published.
const LOG_LIMIT = 200

// Life of a run as published: running, stopping (a stop was asked), or how it ended.
export type SequencerRunLife = 'running' | 'stopping' | Exclude<SequencerRunRecord['state'], 'running'>

// Entry of the log of a run, meant for people.
export interface SequencerLogEntry {
	readonly at: number
	readonly level: 'info' | 'warning' | 'error'
	readonly message: string
}

// Snapshot of a run, published after every action and outcome.
export interface SequencerRunSnapshot {
	readonly runId: string
	readonly planId: string
	readonly planName: string
	readonly planRevision: number
	readonly profileId: string
	readonly siteName: string
	// Camera, guide camera, and focuser of the run, which the run panel follows the frames, guiding, and focus of; runtime
	// ids, never persisted.
	readonly devices: Pick<SequencerRunDevices, 'camera' | 'guideCamera' | 'focuser'>
	readonly state: SequencerRunLife
	readonly phase: SequencerRunState['phase']
	// Action running, meant for people, and since when; absent once ended.
	readonly step?: { readonly kind: SequencerAction['kind']; readonly description: string; readonly startedAt: number; readonly until?: number }
	// Current target with its window tonight, and its block next or in progress with its counts.
	readonly target?: { readonly targetId: string; readonly name: string; readonly window?: SequencerInterval }
	readonly block?: { readonly blockId: string; readonly filter?: string; readonly exposure: number; readonly binning: number; readonly acquired: number; readonly count: number }
	readonly guiding: SequencerGuidingFacts
	// What the run expects next at its target, nearest first, estimated from its latest decision (forecast); empty once it
	// ends, and before its first decision. Kept in memory only.
	readonly forecast: SequencerForecast
	// Last Auto Focus, and the flips and frames of the run.
	readonly lastAutoFocusAt?: number
	readonly summary: SequencerRunSummary
	readonly stop?: { readonly mode: 'afterStep' | 'now'; readonly runEnd: boolean }
	readonly reason?: string
	readonly log: readonly SequencerLogEntry[]
	readonly startedAt: number
	readonly endedAt?: number
	readonly revision: number
}

// Occurrence of a run worth a notification.
export type SequencerNoticeKind = 'started' | 'completed' | 'stopped' | 'targetFailed' | 'autoFocusFailed' | 'endedEarly' | 'flipUncertain' | 'endedBySafety'

// Events of the runs: a snapshot after every change, and the occurrences worth a notification.
export type SequencerRunEvent = { readonly type: 'sequencer:run'; readonly run: SequencerRunSnapshot } | { readonly type: 'sequencer:notice'; readonly runId: string; readonly planId: string; readonly planName: string; readonly notice: SequencerNoticeKind; readonly message: string; readonly at: number }

// Devices of a run, by role, resolved when it started.
export interface SequencerRunDevices {
	readonly camera: OperationDevice
	readonly mount: OperationDevice
	readonly guideCamera?: OperationDevice
	readonly guideOutput?: OperationDevice
	readonly focuser?: OperationDevice
	readonly wheel?: OperationDevice
	readonly rotator?: OperationDevice
	readonly dome?: OperationDevice
	readonly cover?: OperationDevice
	readonly panel?: OperationDevice
}

// Device of a run of each role, with its managed type: what a run reserves and resolves, and checks for loss.
export const SEQUENCER_ROLE_TYPES: readonly (readonly [keyof SequencerRunDevices, ProfileEquipmentRole, ManagedDeviceType])[] = [
	['camera', 'MAIN_CAMERA', 'camera'],
	['mount', 'MOUNT', 'mount'],
	['guideCamera', 'GUIDE_CAMERA', 'camera'],
	['guideOutput', 'GUIDE_OUTPUT', 'guideOutput'],
	['focuser', 'FOCUSER', 'focuser'],
	['wheel', 'FILTER_WHEEL', 'wheel'],
	['rotator', 'ROTATOR', 'rotator'],
	['dome', 'DOME', 'dome'],
	['cover', 'COVER', 'cover'],
	['panel', 'FLAT_PANEL', 'flatPanel'],
]

// Services a run composes, as far as it uses them.
export interface SequencerRunServices {
	readonly devices: DeviceRegistry
	readonly client: ClientResolver
	readonly operations: OperationRegistry
	readonly captures: Pick<CameraCaptures, 'admit'>
	readonly autoFocus: Pick<AutoFocusSessions, 'admit' | 'interrupt'>
	readonly targetCentering: Pick<TargetCenteringSessions, 'admit' | 'interrupt'>
	readonly guiding: Pick<GuidingSessions, 'admit' | 'admitStartGuiding' | 'admitStopGuiding' | 'summaryOf' | 'clearTarget' | 'selectTarget' | 'rootOf'>
	readonly dithering: Pick<CaptureDithering, 'prepare'>
	readonly mounts: Pick<MountCommands, 'admitGoTo' | 'admitPark' | 'admitUnpark'>
	readonly wheels: Pick<WheelCommands, 'admitMove'>
	readonly focusers: Pick<FocuserCommands, 'admitMoveTo'>
	readonly covers: Pick<CoverCommands, 'admitOpen' | 'admitClose'>
	readonly domes: Pick<DomeCommands, 'admitShutter' | 'admitPark' | 'admitUnpark'>
	readonly domeSlaving: Pick<DomeSlavingService, 'admit' | 'disable' | 'rootOf'>
	readonly focusCompensation: Pick<FocusCompensationService, 'admit' | 'disable'>
	readonly cooling: Pick<CameraCooling, 'admitCool' | 'admitWarm'>
	readonly matchedFlats: Pick<MatchedFlatsSessions, 'admit' | 'planFor' | 'interrupt'>
	readonly flip: Pick<MeridianFlipExecutor, 'admit' | 'decision' | 'cancel'>
	readonly monitor: Pick<MeridianFlipService, 'monitor'>
	readonly limits: Pick<MountLimits, 'stoppedAt' | 'pastMeridianSeconds'>
	// Measurements of the light frames, read only, for the HFD criterion of Auto Focus.
	readonly frameMetrics: Pick<FrameMetricsService, 'samples'>
}

// What a run was started with, frozen.
export interface SequencerRunInput {
	readonly runId: string
	readonly plan: SequencerPlan
	readonly revision: number
	readonly request: SequencerStartRequest
	readonly devices: SequencerRunDevices
	readonly reservation: ResourceReservation
	readonly windows: SequencerNightWindows
	// Frames acquired per block id when it started.
	readonly acquired: Readonly<Record<string, number>>
	// Equipment of its mount and the roof it controls, for the rule of a shared roof.
	readonly mountEquipmentId?: string
	readonly roofEquipmentId?: string
}

// Waits for a promise or an abort, whichever comes first.
async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
	if (signal.aborted) return undefined
	const aborted = Promise.withResolvers<undefined>()
	const onAbort = () => aborted.resolve(undefined)
	signal.addEventListener('abort', onAbort, { once: true })

	try {
		return await Promise.race([promise, aborted.promise])
	} finally {
		signal.removeEventListener('abort', onAbort)
	}
}

// Failure of an action.
function failure(reason: string, code?: string): SequencerOutcome {
	return { ok: false, reason, ...(code !== undefined && { code }) }
}

// Resolves the outcome of a device command admitted under the run: its operation succeeded, or why not.
async function commanded(admitted: CommandAdmission): Promise<SequencerOutcome> {
	if (!admitted.ok) return failure(admitted.error, admitted.code)
	const record = await admitted.admission.finished
	return record.state === 'succeeded' ? { ok: true } : failure(record.error ?? record.reason ?? 'The command failed', record.reason)
}

// One run of a plan.
export class SequencerRun implements DeviceContext {
	readonly devices: DeviceRegistry
	readonly client: ClientResolver
	readonly operations: OperationRegistry
	readonly invocation: ToolInvocation
	readonly owner: ResourceReservationOwner
	readonly startedAt: number
	// Resolved once the run ended and released its reservation.
	readonly ended = Promise.withResolvers<void>()

	#state: SequencerRunState
	#life: SequencerRunLife = 'running'
	#step?: SequencerRunSnapshot['step']
	// Facts of the latest decision, which the forecast of each snapshot reads; absent before the first.
	#decided?: SequencerFacts
	#stop?: { mode: 'afterStep' | 'now'; runEnd: boolean }
	#revoked = false
	#reason?: string
	#endedAt?: number
	#revision = 0
	#tokens = 0
	#log: SequencerLogEntry[] = []
	// Aborted to cut a wait or the step in flight short: by a stop now or a revocation.
	#controller = new AbortController()
	// Wakes the current wait to decide again.
	#wake?: () => void
	// Stops the tool running now: an Auto Focus, a Target Centering, a flip, the flats.
	#interrupt?: () => unknown
	// Whether the step in flight was cut short by a stop now or a revocation; reset before each step.
	#cut = false
	// Drain of the reservation a stop now runs, which the next step waits for, so nothing is admitted while it is closed.
	#draining?: Promise<void>
	// Guiding session of the run, admitted at the first target that guides.
	#guidingSessionId?: string
	// Light frames the run saved and Frame Metrics did not measure yet, by frame id, with their target and the filter and
	// binning of their block, which the HFD criterion of Auto Focus reads their measurements for.
	readonly #lights = new Map<string, Omit<SequencerHfdSample, 'time' | 'hfd' | 'stars'>>()
	// Light frames of the run Frame Metrics measured, by frame id, in the order measured, since the last Auto Focus: kept by
	// the run, since Frame Metrics keeps only the latest frames of a camera.
	readonly #measured = new Map<string, SequencerHfdSample>()
	// Dither plan of the current target.
	#dither?: { readonly targetId: string; readonly plan: CaptureDitherPlan }
	readonly #unwatch: VoidFunction

	// Creates a run of input over the services; now is the clock; publish receives its events; record writes its end.
	constructor(
		readonly input: SequencerRunInput,
		readonly services: SequencerRunServices,
		readonly plans: Pick<SequencerPlanStore, 'recordFrame'>,
		readonly runs: Pick<SequencerRunStore, 'end'>,
		readonly publish: (event: SequencerRunEvent | { readonly type: 'sequencer:progress'; readonly planId: string; readonly runId: string; readonly progress: readonly ReturnType<SequencerPlanStore['progress']>[number][] }) => void,
		readonly progress: (planId: string) => ReturnType<SequencerPlanStore['progress']>,
		readonly now: () => number = Date.now,
	) {
		this.devices = services.devices
		this.client = services.client
		this.operations = services.operations
		this.invocation = { reservation: input.reservation }
		this.owner = input.reservation.token.owner
		this.startedAt = now()
		this.#state = initialRunState(input.plan, input.acquired)
		this.#unwatch = services.operations.whenRevoked(input.reservation, () => {
			this.#revoked = true
			this.#cutShort()
		})
	}

	get runId() {
		return this.input.runId
	}

	get planId() {
		return this.input.plan.id
	}

	// Whether the run has not ended.
	get active() {
		return this.#endedAt === undefined
	}

	// Snapshot of the run.
	snapshot(): SequencerRunSnapshot {
		const { plan, runId, revision, request } = this.input
		const target = enabledTargets(plan)[this.#state.targetIndex]
		const next = target && this.#state.phase !== 'ending' && this.#state.phase !== 'ended' ? nextBlock(target, this.#state.acquired, this.#state.cursor) : undefined

		return {
			runId,
			planId: plan.id,
			planName: plan.name,
			planRevision: revision,
			profileId: request.profileId,
			siteName: request.site.name,
			devices: { camera: this.input.devices.camera, ...(this.input.devices.guideCamera && { guideCamera: this.input.devices.guideCamera }), ...(this.input.devices.focuser && { focuser: this.input.devices.focuser }) },
			state: this.#life,
			phase: this.#state.phase,
			...(this.#step && { step: this.#step }),
			...(target && this.#state.phase !== 'ending' && this.#state.phase !== 'ended' && { target: { targetId: target.id, name: target.name, window: this.input.windows.targets.find((night) => night.targetId === target.id)?.window } }),
			...(next && { block: { blockId: next.block.id, filter: next.block.filter, exposure: next.block.exposure, binning: next.block.binning, acquired: this.#state.acquired[next.block.id] ?? 0, count: next.block.count } }),
			guiding: this.#guiding(),
			forecast: this.#decided && this.active ? forecast(plan, this.#state, { ...this.#decided, now: this.now() }, { darknessEnd: this.input.windows.darkness.at(-1)?.end, sunrise: this.input.windows.sunrise }) : [],
			lastAutoFocusAt: this.#state.autoFocusRuns > 0 ? this.#state.autoFocus.at : undefined,
			summary: runSummary(plan, this.#state),
			...(this.#stop && { stop: this.#stop }),
			...(this.#reason !== undefined && { reason: this.#reason }),
			log: this.#log,
			startedAt: this.startedAt,
			...(this.#endedAt !== undefined && { endedAt: this.#endedAt }),
			revision: this.#revision,
		}
	}

	// Asks the run to stop: after the step in flight, or now, cancelling it and draining the reservation while keeping guiding
	// and the dome that follows the mount; then with the end of the plan or without it.
	// A run whose end is decided already (ended, or failed) finishes as decided: a stop then changes nothing.
	async stop(mode: 'afterStep' | 'now', runEnd: boolean) {
		if (!this.active || (this.#life !== 'running' && this.#life !== 'stopping')) return
		this.#stop = { mode, runEnd }
		this.#life = 'stopping'
		this.#info(mode === 'now' ? `Stopping now${runEnd ? ', then running the end' : ''}` : `Stopping after the current step${runEnd ? ', then running the end' : ''}`)

		if (mode === 'now') {
			this.#cutShort()
			const preserve = [this.#guidingSessionId && this.services.guiding.rootOf(this.#guidingSessionId), this.input.devices.dome && this.services.domeSlaving.rootOf(this.input.devices.dome.connectionId, this.input.devices.dome.deviceId)].filter((id) => id !== undefined)
			// Set before anything awaits, so the loop waits for the drain before it admits the end.
			const draining = this.services.operations.coordinator.drainByReservationOwner(this.owner, 'aborted', preserve).then(() => {
				this.#controller = new AbortController()
				if (this.#draining === draining) this.#draining = undefined
			})
			this.#draining = draining
			await draining
		} else {
			this.#wake?.()
		}

		this.#publish()
	}

	// Wakes the run when it waits for a device or the flip window.
	wake() {
		this.#wake?.()
	}

	// Runs the plan to its end, then releases the reservation and records the end. Never rejects.
	async run() {
		this.#notice('started', `${this.input.plan.name} started.`)
		this.#publish()

		try {
			while (this.#state.phase !== 'ended') {
				// A stop now drains the reservation first; nothing of the end is admitted while it is closed.
				if (this.#draining) await this.#draining
				this.#cut = false
				const facts = this.#facts()
				this.#decided = facts
				const action = decide(this.input.plan, this.#state, facts)
				const description = describe(this.input.plan, action)
				// The log names each new step, but not every frame of a block, which would crowd out what matters.
				if (action.kind !== this.#step?.kind || (action.kind !== 'capture' && description !== this.#step.description)) this.#append('info', description)
				const startedAt = this.now()
				this.#step = { kind: action.kind, description, startedAt, ...(action.kind === 'wait' && { until: action.until }) }
				this.#publish()

				let outcome: SequencerOutcome

				try {
					outcome = await this.#execute(action, facts)
				} catch (error) {
					outcome = failure(Error.isError(error) ? error.message : String(error))
				}

				// A step cut short by a stop now or a revocation neither failed nor succeeded: it leaves the state as it was, and the
				// next decision ends the run.
				if (this.#cut && action.kind !== 'endRun' && action.kind !== 'beginEnd') {
					this.#info(`${describe(this.input.plan, action)}: cut short`)
					continue
				}

				const before = this.#state
				this.#state = apply(this.input.plan, this.#state, action, outcome, { now: this.now(), temperature: this.#temperature(), startedAt })
				this.#report(action, outcome, before)
			}
		} catch (error) {
			this.#reason = `The run failed: ${Error.isError(error) ? error.message : String(error)}`
			this.#error(this.#reason)
			this.#life = 'failed'
		} finally {
			try {
				await this.#finish()
			} catch (error) {
				console.error('A Sequencer run could not end cleanly', error)
			} finally {
				this.#endedAt ??= this.now()
				this.ended.resolve()
			}
		}
	}

	// Cuts the wait or the step in flight short.
	#cutShort() {
		this.#cut = true
		this.#controller.abort()
		this.#wake?.()
		this.#interrupt?.()
	}

	// Collects the facts of the next decision.
	#facts(): SequencerFacts {
		const { plan, devices, windows, request } = this.input
		const now = this.now()
		const camera = this.#device('camera', devices.camera)
		const wheel = devices.wheel && this.#device('wheel', devices.wheel)
		const compensation = request.relations.temperatureCompensation

		return {
			now,
			windows: Object.fromEntries(windows.targets.map((night) => [night.targetId, night.window])),
			...(windows.startAt !== undefined && { startAt: windows.startAt }),
			revoked: this.#revoked,
			...(this.#stop && { stop: { runEnd: this.#stop.runEnd } }),
			lostDevices: this.#lost(),
			mountStoppedAtLimit: this.services.limits.stoppedAt(devices.mount.connectionId, devices.mount.deviceId) !== undefined,
			equipment: {
				wheel: devices.wheel !== undefined,
				focuser: devices.focuser !== undefined,
				dome: devices.dome !== undefined,
				cover: devices.cover !== undefined,
				panel: devices.panel !== undefined,
				cooler: camera?.hasCooler === true || camera?.canSetTemperature === true,
				focusOffsets: request.relations.focusOffsets !== undefined,
				...(compensation && { coefficient: compensation.coefficient }),
				compensation: compensation !== undefined,
			},
			...(wheel && { filter: slotName(wheel, wheel.position) }),
			temperature: this.#temperature(),
			guiding: this.#guiding(),
			...(plan.triggers.meridianFlip && this.#state.phase === 'targets' && { flip: this.#flipFacts() }),
			...(plan.triggers.autoFocus.afterHfdIncrease && plan.settings.capture.measure && { hfd: this.#hfdSamples() }),
		}
	}

	// Returns the light frames of the run Frame Metrics measured since the last Auto Focus, in the order measured, with
	// their target and the filter and binning of their block: those Frame Metrics measured since the last call join the
	// ones the run kept, and those exposed before the last Auto Focus are let go.
	#hfdSamples(): SequencerHfdSample[] {
		const { camera } = this.input.devices

		for (const sample of this.services.frameMetrics.samples(camera.connectionId, camera.deviceId)) {
			const light = this.#lights.get(sample.frameId)
			if (!light) continue
			this.#lights.delete(sample.frameId)
			this.#measured.set(sample.frameId, { ...light, time: sample.time, ...(sample.metrics.hfd !== undefined && { hfd: sample.metrics.hfd }), stars: sample.metrics.stars })
		}

		const since = this.#state.autoFocus.focusedAt
		if (since !== undefined) for (const [frameId, sample] of this.#measured) if (sample.time < since) this.#measured.delete(frameId)
		return this.#measured.values().toArray()
	}

	// Device of the run, by role; undefined when absent.
	#device<T extends ManagedDeviceType>(type: T, device: OperationDevice) {
		return findDevice(this, device.connectionId, type, device.deviceId)
	}

	// Names of the devices the plan needs (requiredRoles) that are absent or disconnected now; a device of the setup the plan
	// only snoops, such as a rotator without an orientation, never stops the run.
	#lost() {
		const lost: string[] = []
		const { devices } = this.input
		const needed = new Set(requiredRoles(this.input.plan))

		for (const [key, role, type] of SEQUENCER_ROLE_TYPES) {
			const device = devices[key]
			if (!device || !needed.has(role)) continue
			const found = findDevice(this, device.connectionId, type, device.deviceId)
			if (!found?.connected) lost.push(found?.name ?? ROLE_TEXT[role])
		}

		return lost
	}

	// Temperature the focus drifts with: of the compensation's thermometer, else the focuser's; undefined when unknown.
	#temperature() {
		const source = this.input.request.relations.temperatureCompensation?.source
		if (source) return sourceTemperature(this, source)
		const focuser = this.input.devices.focuser && this.#device('focuser', this.input.devices.focuser)
		return focuser?.connected && focuser.hasThermometer && Number.isFinite(focuser.temperature) ? focuser.temperature : undefined
	}

	// Guiding of the run, as its session reports it.
	#guiding(): SequencerGuidingFacts {
		const summary = this.#guidingSessionId === undefined ? undefined : this.services.guiding.summaryOf(this.#guidingSessionId)
		if (!summary?.active) return 'none'
		if (summary.state === 'guiding') return 'guiding'
		if (summary.state === 'lostLock') return 'lost'
		return this.#state.guidingExpected ? 'lost' : 'idle'
	}

	// Meridian flip of the mount at this boundary, as the Executor would decide it for the run.
	#flipFacts(): SequencerFlipFacts {
		const { mount } = this.input.devices
		const decision = this.services.flip.decision(mount.connectionId, mount.deviceId, this.#flipRequest(`${this.runId}:flipDecision`), 'run')
		if (!decision) return { status: 'none' }
		return flipFacts(decision, this.services.monitor.monitor(mount.connectionId, mount.deviceId)?.timing, this.#limitAt())
	}

	// Instant the mount reaches the earlier of the firmware limit and its declared limit past the meridian, when known.
	#limitAt() {
		const { mount } = this.input.devices
		const device = this.#device('mount', mount)
		const transitAt = this.services.monitor.monitor(mount.connectionId, mount.deviceId)?.timing.transitAt
		if (!device || transitAt === undefined) return undefined
		const limits = [this.input.request.relations.flip?.firmwareLimitSeconds, this.services.limits.pastMeridianSeconds(device)].filter((seconds) => seconds !== undefined)
		return limits.length === 0 ? undefined : transitAt + Math.min(...limits) * 1000
	}

	// Next token of an action.
	#token(kind: string) {
		return `${this.runId}:${kind}:${++this.#tokens}`
	}

	// Current target of the run.
	#target(targetId: string): SequencerTarget {
		return this.input.plan.targets.find((target) => target.id === targetId)!
	}

	// Snoop of every frame: the mount, the focuser, the wheel, and the rotator of the setup.
	#snoop(): CaptureSnoop {
		const { mount, focuser, wheel, rotator } = this.input.devices
		return { mount, ...(focuser && { focuser }), ...(wheel && { wheel }), ...(rotator && { rotator }) }
	}

	// Slot of the wheel named as a filter, or undefined.
	#slot(filter: string) {
		const wheel = this.input.devices.wheel && this.#device('wheel', this.input.devices.wheel)
		if (!wheel) return undefined
		const key = filterKey(filter)
		for (let slot = 0; slot < wheel.count; slot++) if (filterKey(slotName(wheel, slot)) === key) return slot
		return undefined
	}

	// Focus offsets of the setup by slot of the wheel, for its changes; undefined without offsets.
	#offsets() {
		const { focusOffsets } = this.input.request.relations
		const { wheel, focuser } = this.input.devices
		const device = wheel && this.#device('wheel', wheel)
		if (!focusOffsets || !device || !focuser) return undefined
		const offsets = Array.from({ length: device.count }, (_, slot) => focusOffsets.offsets.find((entry) => filterKey(entry.filter) === filterKey(slotName(device, slot)))?.offset ?? null)
		return { focuser, offsets }
	}

	// Carries an action out and resolves its outcome.
	async #execute(action: SequencerAction, facts: SequencerFacts): Promise<SequencerOutcome> {
		const { devices, plan, request } = this.input
		const { invocation } = this
		const s = this.services

		switch (action.kind) {
			case 'wait':
				return await this.#wait(action.until)
			case 'cool':
				return await commanded(s.cooling.admitCool(devices.camera.connectionId, devices.camera.deviceId, { token: this.#token('cool'), ...plan.settings.cooling }, invocation))
			case 'openDome':
				return await this.#openDome()
			case 'unpark': {
				const mount = this.#device('mount', devices.mount)
				if (!mount?.parked) return { ok: true }
				return await commanded(s.mounts.admitUnpark(devices.mount.connectionId, devices.mount.deviceId, { token: this.#token('unpark') }, invocation))
			}
			case 'enableSlaving': {
				const { dome } = devices
				if (!dome || !request.relations.domeGeometry) return failure('The setup has no dome geometry')
				const admitted = s.domeSlaving.admit(dome.connectionId, dome.deviceId, { mount: devices.mount, cameras: [devices.camera], geometry: request.relations.domeGeometry }, invocation)
				return admitted.ok ? { ok: true } : failure(admitted.error, admitted.code)
			}
			case 'openCover':
				return await commanded(s.covers.admitOpen(devices.cover!.connectionId, devices.cover!.deviceId, { token: this.#token('openCover') }, invocation))
			case 'enableCompensation': {
				const compensation = request.relations.temperatureCompensation
				if (!compensation || !devices.focuser) return failure('The setup has no temperature compensation')
				const admitted = s.focusCompensation.admit(devices.focuser.connectionId, devices.focuser.deviceId, { ...compensation, camera: devices.camera }, invocation)
				return admitted.ok ? { ok: true } : failure(admitted.error, admitted.code)
			}
			case 'stopGuiding':
				return await this.#stopGuiding()
			case 'slew':
				return await this.#slew(this.#target(action.targetId))
			case 'center':
				return await this.#center(this.#target(action.targetId))
			case 'startGuiding':
			case 'restoreGuiding':
				return await this.#startGuiding()
			case 'changeFilter':
				return await this.#changeFilter(action.filter, true)
			case 'moveFocuser':
				return await commanded(s.focusers.admitMoveTo(devices.focuser!.connectionId, devices.focuser!.deviceId, { token: this.#token('moveFocuser'), position: action.position }, invocation))
			case 'autoFocus':
				return await this.#autoFocus(action.filter, facts)
			case 'dither':
				return await this.#ditherOnce(action.targetId)
			case 'flip':
				return await this.#flip(this.#target(action.targetId))
			case 'capture':
				return await this.#capture(this.#target(action.targetId), action.blockId)
			case 'leaveTarget':
				await this.#finishDither()
				return { ok: true }
			case 'park': {
				const mount = this.#device('mount', devices.mount)
				if (mount?.parked) return { ok: true }
				return await commanded(s.mounts.admitPark(devices.mount.connectionId, devices.mount.deviceId, { token: this.#token('park') }, invocation))
			}
			case 'disableFollowers':
				if (devices.dome) await s.domeSlaving.disable(devices.dome.connectionId, devices.dome.deviceId)
				if (devices.focuser) s.focusCompensation.disable(devices.focuser.connectionId, devices.focuser.deviceId)
				return { ok: true }
			case 'closeDome':
				return await this.#closeDome()
			case 'matchedFlats':
				return await this.#matchedFlats()
			case 'closeCover':
				return await commanded(s.covers.admitClose(devices.cover!.connectionId, devices.cover!.deviceId, { token: this.#token('closeCover') }, invocation))
			case 'warm':
				return await commanded(s.cooling.admitWarm(devices.camera.connectionId, devices.camera.deviceId, { token: this.#token('warm'), ...plan.settings.warming }, invocation))
			case 'beginEnd':
				await this.#finishDither()
				return { ok: true }
			case 'endRun':
				return { ok: true }
		}
	}

	// Waits until an instant, at most MAXIMUM_WAIT, or STALE_WAIT when it already passed, or until woken or cut short.
	async #wait(until: number): Promise<SequencerOutcome> {
		const remaining = until - this.now()
		const delay = remaining > 0 ? Math.min(MAXIMUM_WAIT, remaining) : STALE_WAIT
		const { promise, resolve } = Promise.withResolvers<void>()
		const timer = setTimeout(resolve, delay)
		this.#wake = resolve

		try {
			await abortable(promise, this.#controller.signal)
		} finally {
			clearTimeout(timer)
			this.#wake = undefined
		}

		return { ok: true }
	}

	// Opens the dome: unparks it, then opens its shutter or roof.
	async #openDome(): Promise<SequencerOutcome> {
		const { dome } = this.input.devices
		const device = dome && this.#device('dome', dome)
		if (!dome || !device) return failure('The dome is not available')

		if (device.canPark && device.parked) {
			const unparked = await commanded(this.services.domes.admitUnpark(dome.connectionId, dome.deviceId, { token: this.#token('unparkDome') }, this.invocation))
			if (!unparked.ok) return unparked
		}

		if (device.hasShutter && device.shutterState !== 'OPEN') return await commanded(this.services.domes.admitShutter(dome.connectionId, dome.deviceId, { token: this.#token('openShutter'), open: true }, this.invocation))
		return { ok: true }
	}

	// Closes the dome: its shutter or roof, then parks it.
	async #closeDome(): Promise<SequencerOutcome> {
		const { dome } = this.input.devices
		const device = dome && this.#device('dome', dome)
		if (!dome || !device) return failure('The dome is not available')

		if (device.hasShutter && device.shutterState !== 'CLOSED') {
			const closed = await commanded(this.services.domes.admitShutter(dome.connectionId, dome.deviceId, { token: this.#token('closeShutter'), open: false }, this.invocation))
			if (!closed.ok) return closed
		}

		if (device.canPark && !device.parked) return await commanded(this.services.domes.admitPark(dome.connectionId, dome.deviceId, { token: this.#token('parkDome') }, this.invocation))
		return { ok: true }
	}

	// Slews to a target, at its ICRS coordinates.
	async #slew(target: SequencerTarget): Promise<SequencerOutcome> {
		const { mount } = this.input.devices
		const { latitude, longitude, elevation } = this.input.request.site
		const coordinate = { frame: 'J2000' as const, x: toHour(target.rightAscension).toFixed(8), y: toDeg(target.declination).toFixed(8) }
		return await commanded(this.services.mounts.admitGoTo(mount.connectionId, mount.deviceId, { token: this.#token('slew'), target: coordinate, observer: { latitude, longitude, elevation } }, this.invocation))
	}

	// Centers a target with Target Centering, with its orientation when it has one and the setup a rotator; guiding is
	// stopped and restored around its motions.
	async #center(target: SequencerTarget): Promise<SequencerOutcome> {
		const { devices, plan } = this.input
		const { solveFilter, orientationTolerance, ...centering } = plan.settings.centering
		const slot = solveFilter === undefined ? undefined : this.#slot(solveFilter)
		const offsets = this.#offsets()
		const orientation = target.orientation && devices.rotator ? { positionAngle: target.orientation.positionAngle, tolerance: orientationTolerance, halfTurn: target.orientation.flipEquivalent } : undefined

		const admitted = await this.services.targetCentering.admit(
			devices.camera.connectionId,
			devices.camera.deviceId,
			{
				...centering,
				token: this.#token('center'),
				mount: devices.mount,
				...(devices.guideOutput && { guideOutput: devices.guideOutput }),
				mode: 'center',
				target: { frame: 'J2000', rightAscension: target.rightAscension, declination: target.declination, label: target.name },
				guiding: 'coordinate',
				...(orientation && { orientation, rotator: devices.rotator }),
				...(slot !== undefined && devices.wheel && { solveFilter: { wheel: devices.wheel, slot, ...(offsets && { focus: offsets }) } }),
			},
			this.invocation,
		)

		if (!admitted.ok) return failure(admitted.error, admitted.code)
		this.#interrupt = () => this.services.targetCentering.interrupt(admitted.sessionId)
		const ended = await admitted.ended
		this.#interrupt = undefined
		return ended.state === 'completed' && ended.readyForImaging ? { ok: true } : failure(ended.error ?? ended.reason ?? 'The target could not be centered', ended.state)
	}

	// Starts guiding, admitting the session of the run first when there is none: waits for guide frames taken after the last
	// motion, selects the best star, and starts guiding with the settle and the watchdog of the plan.
	async #startGuiding(): Promise<SequencerOutcome> {
		const { devices, plan } = this.input
		const { guideCamera, guideOutput } = devices
		if (!guideCamera || !guideOutput) return failure('The setup has no guide camera or guide output')
		const { settle, watchdog, ...settings } = plan.settings.guiding
		const s = this.services

		let summary = this.#guidingSessionId === undefined ? undefined : s.guiding.summaryOf(this.#guidingSessionId)

		if (!summary?.active) {
			// A setup that did not answer whether the guide camera turns with the rotator is taken as turning, as the camera
			// tools take it, so its calibration is checked after a rotation instead of trusted.
			const rotator = devices.rotator ? { device: devices.rotator, guideCameraRotates: this.input.request.relations.guideCameraRotates !== false } : undefined
			const { guideFocalLength } = this.input.request.relations
			const admitted = s.guiding.admit(
				guideCamera.connectionId,
				guideCamera.deviceId,
				{ ...settings, token: this.#token('guiding'), guideOutput, mount: devices.mount, ...(rotator && { rotator }), ...(guideFocalLength !== undefined && { optics: { focalLength: guideFocalLength } }), snoop: this.#snoop() },
				this.invocation,
			)
			if (!admitted.ok) return failure(admitted.error, admitted.code)
			this.#guidingSessionId = admitted.sessionId
			summary = s.guiding.summaryOf(admitted.sessionId)
		}

		const sessionId = this.#guidingSessionId!

		if (summary?.state === 'guiding') return { ok: true }

		if (summary?.state === 'lostLock') {
			const stopped = s.guiding.admitStopGuiding(sessionId, { token: this.#token('stopGuiding') })
			if (stopped.ok) await stopped.settled
		}

		// Frames taken after the motion, so the star selected is where the mount points now.
		const first = s.guiding.summaryOf(sessionId)?.frame?.frameId ?? 0
		const deadline = this.now() + 60_000 + (GUIDE_FRAMES + 1) * settings.exposure

		while ((s.guiding.summaryOf(sessionId)?.frame?.frameId ?? 0) < first + GUIDE_FRAMES) {
			if (!s.guiding.summaryOf(sessionId)?.active) return failure('The guiding session ended')
			if (this.now() > deadline) return failure('No guide frame arrived')
			if ((await abortable(Bun.sleep(GUIDE_FRAME_POLL), this.#controller.signal)) === undefined && this.#controller.signal.aborted) return failure('Cancelled')
		}

		s.guiding.clearTarget(sessionId)
		const selected = s.guiding.selectTarget(sessionId, {})
		if (!selected.ok) return failure('No guide star could be selected', 'noStar')

		const started = s.guiding.admitStartGuiding(sessionId, { token: this.#token('startGuiding'), recalibrate: false, settle, ...(watchdog && { watchdog }) })
		if (!started.ok) return failure(started.error, started.code)
		const status = await started.settled
		return status.state === 'succeeded' ? { ok: true } : failure(status.error ?? 'Guiding did not start', status.reason)
	}

	// Stops guiding, keeping its session looping.
	async #stopGuiding(): Promise<SequencerOutcome> {
		const sessionId = this.#guidingSessionId
		const summary = sessionId === undefined ? undefined : this.services.guiding.summaryOf(sessionId)
		if (!sessionId || !summary?.active || (summary.state !== 'guiding' && summary.state !== 'lostLock' && summary.state !== 'calibrating')) return { ok: true }
		const stopped = this.services.guiding.admitStopGuiding(sessionId, { token: this.#token('stopGuiding') })
		if (!stopped.ok) return failure(stopped.error, stopped.code)
		const status = await stopped.settled
		return status.state === 'succeeded' ? { ok: true } : failure(status.error ?? 'Guiding did not stop', status.reason)
	}

	// Changes the filter by name, with the focus offsets of the setup when withOffsets.
	async #changeFilter(filter: string, withOffsets: boolean): Promise<SequencerOutcome> {
		const { wheel, camera } = this.input.devices
		const slot = this.#slot(filter)
		if (!wheel || slot === undefined) return failure(`${filter} is not on the filter wheel`)
		const offsets = withOffsets ? this.#offsets() : undefined
		return await commanded(this.services.wheels.admitMove(wheel.connectionId, wheel.deviceId, { token: this.#token('changeFilter'), slot, ...(offsets && { focus: { ...offsets, camera } }) }, this.invocation))
	}

	// Runs Auto Focus through a filter: with focus offsets, through it as the focus filter, the offsets bringing the focus
	// back; without them, the wheel changes to it first.
	async #autoFocus(filter: string | undefined, facts: SequencerFacts): Promise<SequencerOutcome> {
		const { focuser, camera } = this.input.devices
		if (!focuser) return failure('The setup has no focuser')
		const offsets = this.#offsets()
		const slot = filter === undefined ? undefined : this.#slot(filter)

		if (filter !== undefined && !offsets && facts.filter !== undefined && filterKey(facts.filter) !== filterKey(filter)) {
			const changed = await this.#changeFilter(filter, false)
			if (!changed.ok) return changed
		}

		const autoFocus = this.#autoFocusRequest(offsets && slot !== undefined ? { slot, offsets: offsets.offsets } : undefined)
		const admitted = this.services.autoFocus.admit(camera.connectionId, camera.deviceId, { ...autoFocus, token: this.#token('autoFocus'), focuser }, this.invocation)
		if (!admitted.ok) return failure(admitted.error, admitted.code)
		this.#interrupt = () => this.services.autoFocus.interrupt(admitted.sessionId)
		const ended = await admitted.ended
		this.#interrupt = undefined
		return ended.state === 'completed' ? { ok: true, focus: { position: ended.finalPosition, temperature: this.#temperature() } } : failure(ended.error ?? ended.reason ?? 'Auto Focus did not complete', ended.reason)
	}

	// Auto Focus request of the plan for the setup, without its token and focuser; focusFilter is the filter of the wheel it
	// focuses through with the offsets, when it does.
	#autoFocusRequest(focusFilter?: AutoFocusRequest['focusFilter']): Omit<AutoFocusRequest, 'token' | 'focuser'> {
		const { plan, request, devices } = this.input
		const { exposures, focusFilter: _, ...settings } = plan.settings.autoFocus
		const compensation = request.relations.temperatureCompensation
		const wheel = devices.wheel && this.#device('wheel', devices.wheel)
		const byName = exposures?.flatMap(({ filter, exposure }) => {
			const slot = this.#slot(filter)
			return slot === undefined || !wheel ? [] : [{ slot, name: slotName(wheel, slot), exposure }]
		})

		return {
			...settings,
			snoop: { mount: devices.mount, ...(devices.wheel && { wheel: devices.wheel }), ...(devices.rotator && { rotator: devices.rotator }) },
			...(focusFilter && { focusFilter }),
			...(compensation && { temperatureSource: compensation.source, coefficient: compensation.coefficient }),
			...(byName && byName.length > 0 && { exposures: byName }),
		}
	}

	// Dithers once between two light frames of a target, through the dither plan of the target, prepared at its first dither.
	async #ditherOnce(targetId: string): Promise<SequencerOutcome> {
		if (this.#dither?.targetId !== targetId) {
			await this.#finishDither()
			const dither = this.#captureDither()
			if (!dither) return failure('The dithers need guiding or a mount')
			const prepared = this.services.dithering.prepare(dither, this.invocation)
			if (!prepared.ok) return failure(prepared.error, prepared.code)
			this.#dither = { targetId, plan: prepared }
		}

		const result = await this.#dither.plan.dither(this.#token('dither'), this.#controller.signal, () => {})
		return result.ok ? { ok: true } : failure(result.error ?? result.reason, result.reason)
	}

	// Dither of the plan for the setup: through the guiding session of the run, or moving its mount.
	#captureDither(): CaptureDither | undefined {
		const { dither } = this.input.plan.settings
		const { mount, guideOutput } = this.input.devices
		if (dither.method === 'guided') return this.#guidingSessionId === undefined ? undefined : { ...dither, guidingSessionId: this.#guidingSessionId }
		if (dither.movement === 'pulse') return guideOutput ? { ...dither, mount, guideOutput } : undefined
		return { ...dither, mount, ...(guideOutput && { guideOutput }) }
	}

	// Gives back what the dither plan of the current target holds.
	async #finishDither() {
		const dither = this.#dither
		this.#dither = undefined
		await dither?.plan.finish()
	}

	// Request of the Meridian Flip Executor for the run, with its token: the next one of the run for a flip, a fixed one for a
	// decision, which starts nothing.
	#flipRequest(token: string, target?: SequencerTarget): MeridianFlipExecutionRequest {
		const { devices, plan, request } = this.input
		const { solveFilter, orientationTolerance: _, ...centering } = plan.settings.centering
		const slot = solveFilter === undefined ? undefined : this.#slot(solveFilter)
		const offsets = this.#offsets()

		return {
			token,
			setup: { camera: devices.camera, ...(devices.guideOutput && { guideOutput: devices.guideOutput }), ...(devices.focuser && { focuser: devices.focuser }), ...(devices.rotator && { rotator: devices.rotator }), ...(devices.dome && { dome: devices.dome }) },
			...(target && { target: { rightAscension: target.rightAscension, declination: target.declination, label: target.name } }),
			policy: { ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, ...request.relations.flip, ...plan.settings.flip, autofocusAfterFlip: plan.settings.flip.autofocusAfterFlip && devices.focuser !== undefined },
			centering: { ...centering, ...(slot !== undefined && devices.wheel && { solveFilter: { wheel: devices.wheel, slot, ...(offsets && { focus: offsets }) } }) },
			...(devices.focuser && { autoFocus: this.#autoFocusRequest() }),
		}
	}

	// Flips the mount between two frames through the Executor under the run's reservation.
	async #flip(target: SequencerTarget): Promise<SequencerOutcome> {
		const { mount } = this.input.devices
		const request = this.#flipRequest(this.#token('flip'), target)
		const admitted = this.services.flip.admit(mount.connectionId, mount.deviceId, request, this.invocation)

		// A refused flip never moved the mount: nothing to do for a passage already flipped, else the target cannot go on past
		// the meridian and is left.
		if (!admitted.ok) {
			if (admitted.code === 'alreadyFlipped' || admitted.code === 'alreadyServiced' || admitted.code === 'notDue') return { ok: true, declined: true }
			return { ok: false, reason: admitted.error, code: admitted.code, flip: 'impossible' }
		}

		this.#interrupt = () => this.services.flip.cancel(admitted.sessionId)
		const execution = await admitted.ended
		this.#interrupt = undefined
		if (execution.state === 'completed') return { ok: true, refocused: execution.outcome?.autofocus === 'completed' }
		// Only a flip whose motion was sent may have left the mount in doubt.
		const dispatched = execution.state === 'blocked' || execution.steps.some((step) => step.step === 'flipping' && step.outcome !== 'skipped')
		return { ok: false, reason: execution.error ?? `The flip ended ${execution.state}`, code: execution.code, flip: dispatched ? 'uncertain' : 'impossible' }
	}

	// Takes one light frame of a block, meant for the field of its target as the plan froze it and through the optics of the
	// main telescope, and records it with its progress once it was saved.
	async #capture(target: SequencerTarget, blockId: string): Promise<SequencerOutcome> {
		const { devices, plan, request } = this.input
		const block = target.blocks.find((each) => each.id === blockId)!
		const camera = this.#device('camera', devices.camera)
		if (!camera) return failure('The camera is not available')
		const { capture } = plan.settings
		const started = this.now()

		const admitted = this.services.captures.admit(
			devices.camera.connectionId,
			devices.camera.deviceId,
			{
				token: this.#token(`capture:${blockId}`),
				exposureMode: 'single',
				count: 1,
				delay: 0,
				exposureTime: block.exposure,
				frameType: 'LIGHT',
				gain: block.gain,
				offset: block.offset,
				binX: block.binning,
				binY: block.binning,
				subframe: false,
				x: 0,
				y: 0,
				width: camera.frame.width.max,
				height: camera.frame.height.max,
				frameFormat: block.readoutMode ?? '',
				output: { mode: 'preview-save', ...(capture.directory && { directory: capture.directory }), ...(capture.filenameTemplate && { filenameTemplate: capture.filenameTemplate }), timeZone: request.site.timeZone, format: capture.format },
				object: target.name,
				measure: capture.measure,
				snoop: this.#snoop(),
				aim: { rightAscension: target.rightAscension, declination: target.declination, ...(target.orientation && { positionAngle: target.orientation.positionAngle, flipEquivalent: target.orientation.flipEquivalent }), source: 'sequencer' },
				...(request.relations.mainFocalLength !== undefined && { focalLength: request.relations.mainFocalLength }),
			},
			{ invocation: this.invocation },
		)

		if (!admitted.ok) return failure(admitted.error, admitted.code)
		const session = await admitted.ended
		if (session.saved < 1) return failure(session.error ?? `The frame was not saved (${session.phase})`, session.reason)

		const frameId = `${session.sessionId}:1`
		this.#lights.set(frameId, { targetId: target.id, ...(block.filter !== undefined && { filter: block.filter }), binning: block.binning })
		const progress = this.plans.recordFrame({ runId: this.runId, planId: plan.id, frameId, targetId: target.id, block })
		if (progress) this.publish({ type: 'sequencer:progress', planId: plan.id, runId: this.runId, progress: this.progress(plan.id) })
		return { ok: true, seconds: (this.now() - started) / 1000 }
	}

	// Takes the flats of the lights the run saved with the settings of the plan: one configuration per binning, gain,
	// offset, readout mode, and rotator angle of its lights, each filter with the Flat Wizard settings of its name.
	async #matchedFlats(): Promise<SequencerOutcome> {
		const { devices, plan } = this.input
		const { panel, camera, wheel, cover, rotator } = devices
		if (!panel) return failure('The setup has no flat panel')
		const planned = await this.services.matchedFlats.planFor(camera.connectionId, camera.deviceId, this.startedAt)
		if ('ok' in planned) return failure(planned.error, planned.code)

		const { flats } = plan.settings
		const configurations: MatchedFlatsConfigurationRequest[] = []

		for (const configuration of planned.configurations) {
			const filters = configuration.filters.flatMap((filter) => {
				const form = filter.name === undefined ? flats.filters[0] : (flats.filters.find((entry) => filterKey(entry.filter) === filterKey(filter.name!)) ?? flats.filters[0])
				if (!form) return []
				const { filter: __, ...values } = form
				return [{ ...values, ...(filter.name !== undefined && { name: filter.name }) }]
			})

			if (filters.length === 0) continue
			const { key, binX, binY, gain, offset, readoutMode } = configuration
			configurations.push({ key, binX, binY, gain, offset, readoutMode, ...(configuration.rotator && { rotatorAngle: configuration.rotator.angle }), filters })
		}

		if (configurations.length === 0) {
			this.#warn('No flats were taken: the plan has no flat settings for the filters of the lights')
			return { ok: true }
		}

		const offsets = this.#offsets()
		// The flats record the optics the lights of the run recorded, so the library groups them alike.
		const { mainFocalLength } = this.input.request.relations
		const admitted = this.services.matchedFlats.admit(
			camera.connectionId,
			camera.deviceId,
			{
				token: this.#token('matchedFlats'),
				configurations,
				wizard: flats.wizard,
				panel,
				...(wheel && { wheel }),
				...(wheel && offsets && { focus: offsets }),
				...(mainFocalLength !== undefined && { focalLength: mainFocalLength }),
				...(cover && { cover }),
				...(rotator && { rotator }),
				snoop: this.#snoop(),
			},
			this.invocation,
		)

		if (!admitted.ok) return failure(admitted.error, admitted.code)
		this.#interrupt = () => this.services.matchedFlats.interrupt(admitted.sessionId)
		const ended = await admitted.ended
		this.#interrupt = undefined
		return ended.state === 'completed' ? { ok: true } : failure(ended.error ?? `The flats ended ${ended.state}`)
	}

	// Logs what an action came to, and notifies what deserves it.
	#report(action: SequencerAction, outcome: SequencerOutcome, before: SequencerRunState) {
		const plan = this.input.plan
		const name = (targetId: string) => plan.targets.find((target) => target.id === targetId)?.name ?? 'A target'

		if (!outcome.ok) {
			const attempt = this.#state.failures.at(-1)?.attempt ?? 1
			this.#warn(`${describe(plan, action)} failed (attempt ${attempt}): ${outcome.reason}`)
			if (action.kind === 'autoFocus' && !this.#state.attempts[`autoFocus:${action.targetId}`]) this.#notice('autoFocusFailed', `Auto Focus failed during ${plan.name}; the run keeps the current focus.`)
			if (action.kind === 'flip' && outcome.flip === 'uncertain') this.#notice('flipUncertain', `The meridian flip of ${plan.name} left the mount in doubt: ${outcome.reason}.`)
			return
		}

		switch (action.kind) {
			case 'leaveTarget':
				this.#info(`${name(action.targetId)}: ${action.reason}`)
				if (action.outcome === 'failed' || action.outcome === 'flipImpossible') this.#notice('targetFailed', `${name(action.targetId)} of ${plan.name} was left: ${action.reason}.`)
				break
			case 'beginEnd':
				this.#reason = action.reason
				this.#info(action.reason ? `Ending: ${action.reason}` : 'Every target is done; ending')
				break
			case 'endRun':
				this.#reason = action.reason ?? this.#state.ending?.reason
				this.#life = action.state
				break
			case 'wait':
				break
			default:
				if (before.phase !== this.#state.phase || action.kind !== 'capture') this.#info(`${describe(plan, action)}: done`)
		}
	}

	// Ends the run: gives back what it took, records its end, and publishes it.
	async #finish() {
		await this.#finishDither()

		if (this.#guidingSessionId !== undefined && !this.#revoked) {
			const summary = this.services.guiding.summaryOf(this.#guidingSessionId)
			if (summary?.active && summary.state === 'guiding') await this.#stopGuiding()
		}

		// The reservation of a run that ended releases what still runs inside it, the looping guide camera and the followers
		// included.
		await this.services.operations.coordinator.cancelByReservationOwner(this.owner)
		this.#unwatch()
		this.input.reservation.release()

		if (this.#life === 'running' || this.#life === 'stopping') this.#life = this.#state.ending?.state ?? 'failed'
		this.#endedAt = this.now()
		this.#step = undefined
		const summary = runSummary(this.input.plan, this.#state)
		const state = this.#life as Exclude<SequencerRunLife, 'running' | 'stopping' | 'interrupted'>

		try {
			this.runs.end(
				this.runId,
				state,
				this.#reason,
				summary,
				this.#log.filter((entry) => entry.level !== 'info'),
				this.#endedAt,
			)
		} catch (error) {
			// The database of a server stopping may be closed already; its row is recorded as interrupted at the next start.
			console.error('The end of a Sequencer run could not be recorded', error)
		}

		const { name } = this.input.plan
		if (state === 'completed') this.#notice('completed', `${name} completed: ${summary.frames} frames.`)
		else if (state === 'endedBySafety') this.#notice('endedBySafety', `Safety ended ${name}; its progress is kept.`)
		else if (state === 'stopped') this.#notice('stopped', `${name} stopped${this.#reason ? `: ${this.#reason}` : ''}.`)
		else this.#notice('endedEarly', `${name} ended early (${state})${this.#reason ? `: ${this.#reason}` : ''}.`)

		this.#publish()
	}

	// Publishes the snapshot.
	#publish() {
		this.#revision++
		this.publish({ type: 'sequencer:run', run: this.snapshot() })
	}

	// Publishes an occurrence worth a notification and logs it.
	#notice(notice: SequencerNoticeKind, message: string) {
		this.publish({ type: 'sequencer:notice', runId: this.runId, planId: this.input.plan.id, planName: this.input.plan.name, notice, message, at: this.now() })
	}

	#info(message: string) {
		this.#append('info', message)
	}

	#warn(message: string) {
		this.#append('warning', message)
	}

	#error(message: string) {
		this.#append('error', message)
	}

	// Appends to the log, keeping its latest entries.
	#append(level: SequencerLogEntry['level'], message: string) {
		this.#log = [...this.#log, { at: this.now(), level, message }].slice(-LOG_LIMIT)
	}
}

// Maps a decision of the Executor at a frame boundary to what the policy reads: an open window, one to wait for with its
// timing and the limit of the mount, a mount that moves, nothing to do, or a flip that cannot be made for this target.
export function flipFacts(decision: ExecutorEligibility, timing: { readonly windowOpensAt?: number; readonly windowClosesAt?: number } | undefined, limitAt: number | undefined): SequencerFlipFacts {
	if (decision.decision === 'eligible') return { status: 'eligible' }
	if (decision.decision === 'wait') return decision.code === 'notDue' ? { status: 'notDue', windowOpensAt: decision.reevaluateAt ?? timing?.windowOpensAt, windowClosesAt: timing?.windowClosesAt, limitAt } : { status: 'settling' }

	switch (decision.code) {
		case 'notDue':
			return { status: 'notDue', windowOpensAt: timing?.windowOpensAt, windowClosesAt: timing?.windowClosesAt, limitAt }
		// A mount that does not track a settled target (stopped, or parked by its firmware) is not settling: the wait for one
		// moving or settling is a wait decision, never this refusal.
		case 'notTracking':
		case 'unsafeWindow':
		case 'nearPole':
		case 'nonSidereal':
			return { status: 'impossible', reason: decision.reason, code: decision.code }
		default:
			return { status: 'none' }
	}
}

// Describes an action for people.
export function describe(plan: SequencerPlan, action: SequencerAction): string {
	const name = (targetId: string) => plan.targets.find((target) => target.id === targetId)?.name ?? 'the target'

	switch (action.kind) {
		case 'wait':
			return action.reason
		case 'cool':
			return 'Cooling the camera'
		case 'openDome':
			return 'Opening the dome'
		case 'unpark':
			return 'Unparking the mount'
		case 'enableSlaving':
			return 'Slaving the dome'
		case 'openCover':
			return 'Opening the cover'
		case 'enableCompensation':
			return 'Compensating the focus for the temperature'
		case 'stopGuiding':
			return 'Stopping guiding'
		case 'slew':
			return `Slewing to ${name(action.targetId)}`
		case 'center':
			return `Centering ${name(action.targetId)}`
		case 'startGuiding':
			return 'Starting guiding'
		case 'restoreGuiding':
			return 'Restoring guiding'
		case 'changeFilter':
			return `Changing to ${action.filter}`
		case 'moveFocuser':
			return `Moving the focuser to the focus of ${action.filter}`
		case 'autoFocus':
			return `Auto Focus${action.filter ? ` through ${action.filter}` : ''}: ${action.reason}`
		case 'dither':
			return 'Dithering'
		case 'flip':
			return 'Flipping the mount'
		case 'capture': {
			const block = plan.targets.flatMap((target) => target.blocks).find((each) => each.id === action.blockId)
			return `Taking ${block?.filter ?? 'a'} frame of ${name(action.targetId)}${block ? ` (${block.exposure} s)` : ''}`
		}
		case 'leaveTarget':
			return `Leaving ${name(action.targetId)}`
		case 'park':
			return 'Parking the mount'
		case 'disableFollowers':
			return 'Stopping the followers'
		case 'closeDome':
			return 'Closing the dome'
		case 'matchedFlats':
			return 'Taking the flats of the lights'
		case 'closeCover':
			return 'Closing the cover'
		case 'warm':
			return 'Warming the camera'
		case 'beginEnd':
			return 'Ending the night'
		case 'endRun':
			return 'Ended'
	}
}
