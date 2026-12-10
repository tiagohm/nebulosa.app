import type { Device } from 'nebulosa/src/devices/indi/device'
import { type ResourceReservation, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { CameraCooling, WarmingPlan } from './cameracooling'
import { type ClientResolver, type CommandAdmission, type CommandRefusal, type CommandSettlement, type DeviceContext, findDevice, refusal, resolveConnected } from './commands'
import type { CoverCommands } from './covers'
import type { DeviceRegistry, ManagedDeviceType } from './devices'
import type { DomeCommands } from './domes'
import type { EnclosureDeclaration, EquipmentRegistry } from './equipment'
import type { GuidingSessions } from './guiding'
import { errorResponse } from './http'
import type { MountCommands } from './mounts'
import { type OperationDevice, type OperationRegistry, type ToolInvocation, within } from './operations'
import { armedSafety, evaluateSafety, type SafetyMemory, type SafetyState } from './safety.policy'
import type { ServerEvent } from './websocket'

// Safety of the observatory: a long-lived, process-wide service that watches a safety monitor and, once it has read
// unsafe for the unsafe delay of its policy, shuts the observatory down in order. The monitor is a safety monitor, or a
// weather station that judges its readings itself (WEATHER_STATUS) and so reads safe only while its driver judges them
// safe. It is armed explicitly for one monitor with the devices it guards (the mount, the dome or roll-off roof, the
// cover, and the cameras of the Equipment Setup) and the policy the operator chose, and nothing re-arms it after a
// restart. An unavailable monitor, disconnected or removed, reads unsafe. A connection closed on request disarms the
// monitors it provided; a lost one leaves them armed, reading unsafe.
//
// A shutdown first takes the guarded devices back from whatever holds them, since a stop is a safety command: it stops
// the guiding sessions on them cleanly, then cancels every operation holding one of them and revokes every reservation
// holding one (a capture, Auto Focus, a wizard, the Meridian Flip Executor, a future sequencer run, idle between two of its
// steps or not), until each is free or the preemption time ran out. It then holds the free devices under a reservation of
// its own, so no manual command takes them meanwhile, and runs its steps in order, each awaited once its device came to
// rest: the dome stops following the mount, so it no longer turns after it, the mount stops tracking and parks, the cover
// closes, the dome closes its shutter or roof and parks, and the cameras warm up when the policy says so. A roll-off roof,
// as the equipment of the dome declares it, closes only over mounts that report parked, by its shutter or, without one, by
// parking, and never parks otherwise. A step that fails or cannot run is recorded, the next ones still run, and nothing is
// retried. Shutdowns of arms that guard a device in common run one after the other, never taking it from each other.
// Safe again, the observatory recovers for the safe delay; nothing is reopened or resumed. Delays are seconds and instants
// Unix milliseconds.
//
// The interlocks (SafetyInterlocks) refuse the commands and INDI writes that would open the dome an armed monitor guards
// while its state is not safe, and, always, armed or not, move a roll-off roof the equipment of a dome declares while a
// mount under it is not parked, or unpark such a mount under its roof not open; a manual rotation of a declared roof moves
// the roof, opening it clockwise and closing it counterclockwise as INDI roll-off drivers do, and is judged so. Closing a
// dome that is not a roll-off roof, or rotating it, is never refused.

// What a shutdown does, every action on by default but the warm-up. Delays in seconds.
export interface SafetyPolicy {
	// Time the monitor must read unsafe before the shutdown starts; 0 acts at once.
	readonly unsafeDelay: number
	// Time the monitor must read safe after an unsafe episode before the observatory is safe again.
	readonly safeDelay: number
	// Whether the mount stops tracking and parks.
	readonly parkMount: boolean
	// Whether the cover closes.
	readonly closeCover: boolean
	// Whether the dome closes its shutter, or the roof closes.
	readonly closeEnclosure: boolean
	// Whether the dome parks once closed; never for a roll-off roof declared on the equipment of the dome.
	readonly parkDome: boolean
	// Warm-up of the cameras, when they warm before their cooler is switched off; absent leaves them as they are.
	readonly warm?: WarmingPlan
}

// Devices an armed safety monitor guards, on the connection of the monitor.
export interface SafetyDevices {
	// Mount, which parks.
	readonly mount?: OperationDevice
	// Dome or roll-off roof, which closes.
	readonly dome?: OperationDevice
	// Dust cover, which closes.
	readonly cover?: OperationDevice
	// Cameras whose work is ended, and which warm when the policy warms.
	readonly cameras: readonly OperationDevice[]
}

// Body of POST /api/connections/:id/safety-monitors/:deviceId/safety/arm.
export interface SafetyArmRequest extends SafetyDevices {
	// What a shutdown does.
	readonly policy: SafetyPolicy
}

// Body of PATCH /api/connections/:id/safety-monitors/:deviceId/safety/policy.
export interface SafetyPolicyRequest {
	// New policy.
	readonly policy: SafetyPolicy
	// Revision of the policy the request was edited from.
	readonly expectedRevision: number
}

// Step of a shutdown, in order.
export type SafetyStepKind = 'preempt' | 'stopTracking' | 'parkMount' | 'closeCover' | 'stopSlaving' | 'closeEnclosure' | 'parkDome' | 'warmCamera'

// State of a step of a shutdown: pending, running, done, unneeded (nothing to do, such as a mount that was not tracking),
// failed, or skipped because doing it was not safe (a roll-off roof over a mount that is not parked). Only a failed or
// skipped step makes a shutdown incomplete.
export type SafetyStepState = 'pending' | 'running' | 'done' | 'unneeded' | 'failed' | 'skipped'

// Step of a shutdown as published.
export interface SafetyStep {
	// What the step does.
	readonly kind: SafetyStepKind
	// Device it commands; absent for the preemption, which takes every guarded device.
	readonly device?: OperationDevice
	// Where it stands.
	readonly state: SafetyStepState
	// Why it failed or was skipped, meant for people.
	readonly reason?: string
}

// Armed safety monitor as published.
export interface SafetyArm {
	// Id of this arming.
	readonly armId: string
	// Id of the open connection that provides the monitor and the guarded devices.
	readonly connectionId: string
	// Exact id of the safety monitor.
	readonly deviceId: string
	// Equipment the monitor resolved to when it was last present, absent when it was never linked; it names the arm while
	// the monitor is gone from its connection.
	readonly equipmentId?: string
	// Devices it guards.
	readonly devices: SafetyDevices
	// What a shutdown does.
	readonly policy: SafetyPolicy
	// Revision of the policy, from 1.
	readonly policyRevision: number
	// Whether the monitor is connected and reads safe now.
	readonly safe: boolean
	// Whether the monitor is connected; an unavailable monitor reads unsafe.
	readonly available: boolean
	// State of the observatory.
	readonly state: SafetyState
	// Instant the state was entered, Unix milliseconds.
	readonly since: number
	// Unsafe episodes whose shutdown started, from 0.
	readonly episode: number
	// Whether the shutdown of the latest episode is running.
	readonly shuttingDown: boolean
	// Steps of the shutdown of the latest episode; empty before the first.
	readonly steps: readonly SafetyStep[]
}

// What a transition reports:
// - unsafe: the shutdown of a new episode started;
// - safe: the observatory is safe again after an episode;
// - completed: a shutdown ended with every step done;
// - incomplete: a shutdown ended with a step that failed or was skipped;
// - unavailable: the monitor became unavailable, which reads unsafe;
// - disarmed: the monitor was disarmed because its connection was closed.
export type SafetyTransitionKind = 'unsafe' | 'safe' | 'completed' | 'incomplete' | 'unavailable' | 'disarmed'

// Change of an armed safety monitor, kept in its history and published.
export interface SafetyTransition {
	// Id of the transition.
	readonly transitionId: string
	// Id of the arming.
	readonly armId: string
	// Id of the open connection that provides the monitor.
	readonly connectionId: string
	// Exact id of the safety monitor.
	readonly deviceId: string
	// What happened.
	readonly kind: SafetyTransitionKind
	// Episode it belongs to.
	readonly episode: number
	// Instant it happened, Unix milliseconds.
	readonly at: number
	// Steps that failed or were skipped, for an incomplete shutdown.
	readonly steps?: readonly SafetyStep[]
}

// Body of GET /api/safety.
export interface SafetySnapshot {
	// Every armed safety monitor.
	readonly arms: readonly SafetyArm[]
}

// Notification published when an armed safety monitor changes or is disarmed (arm absent), and on every transition.
export type SafetyEvent = { readonly type: 'safety:updated'; readonly connectionId: string; readonly deviceId: string; readonly arm?: SafetyArm } | { readonly type: 'safety:transition'; readonly transition: SafetyTransition }

// Stable code of a refused safety request; noSafety is a weather station that does not judge its readings.
export type SafetyErrorCode = 'notFound' | 'disconnected' | 'conflict' | 'noSafety'

// Managed types Safety watches: a safety monitor, or a weather station that judges its readings.
export type SafetyMonitorType = Extract<ManagedDeviceType, 'safetyMonitor' | 'weather'>

// Command services a shutdown commands, under its reservation.
export interface SafetyCommands {
	readonly mounts: Pick<MountCommands, 'admitPark' | 'applyTracking'>
	readonly domes: Pick<DomeCommands, 'admitShutter' | 'admitPark' | 'applySlaving'>
	readonly covers: Pick<CoverCommands, 'admitClose'>
	readonly cooling: Pick<CameraCooling, 'admitWarm'>
	readonly guiding: Pick<GuidingSessions, 'snapshot' | 'stop'>
}

// Action of a command or a written vector on a dome or mount that the interlocks may refuse: opening or closing the
// shutter, parking or unparking the dome, a manual rotation of the dome clockwise or counterclockwise, which opens or closes
// a declared roll-off roof, and unparking the mount.
export type SafetyAction = 'openShutter' | 'closeShutter' | 'parkDome' | 'unparkDome' | 'rotateClockwise' | 'rotateCounterClockwise' | 'unparkMount'

// Shutter action a manual rotation stands for on a declared roll-off roof, which INDI roll-off drivers open clockwise and
// close counterclockwise.
const ROOF_ROTATIONS = { rotateClockwise: 'openShutter', rotateCounterClockwise: 'closeShutter' } as const satisfies Partial<Record<SafetyAction, SafetyAction>>

// Equipment lookups of the interlocks: the record a device resolves to, the enclosure a dome record declares, the domes
// whose roof covers a mount record, and the device present for a record.
export type SafetyEquipment = Pick<EquipmentRegistry, 'equipmentOf' | 'enclosureOf' | 'domesCovering' | 'presentInterface'>

// Interlocks the dome, mount, and INDI property commands ask before admitting an action on a device, whoever sends it. The
// mechanical rule of a roll-off roof the equipment of a dome declares is always in force: the roof moves only while every
// mount under it that is connected reports parked (one that reports nothing counts as unparked), and such a mount unparks
// only under its roof connected and open; a mount that is not connected is not judged. The weather rule belongs to an
// armed Safety: created before the services it is asked by, the interlocks are bound to Safety once it exists, since
// Safety commands them; until then no weather rule refuses anything.
export class SafetyInterlocks {
	// Safety, once bound.
	#safety?: Pick<SafetyService, 'refuses'>

	// Creates the interlocks over the devices of every open connection, with the equipment that declares the roll-off roofs.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly equipment: SafetyEquipment,
	) {}

	// Binds the interlocks to Safety.
	bind(safety: Pick<SafetyService, 'refuses'>) {
		this.#safety = safety
	}

	// Returns the refusal of an action on a dome or mount of an open connection, 409 unsafe, or undefined when it may run:
	// the weather rule of an armed monitor first, then the mechanical rule of a roll-off roof. A manual rotation is judged
	// as the opening or closing of a declared roof, and never refused for any other dome.
	refusal(connectionId: string, deviceId: string, action: SafetyAction): CommandRefusal | undefined {
		const judged = action === 'rotateClockwise' || action === 'rotateCounterClockwise' ? this.roofOf(connectionId, deviceId) && ROOF_ROTATIONS[action] : action
		if (!judged) return undefined
		const reason = this.#safety?.refuses(connectionId, deviceId, judged) ?? this.#mechanical(connectionId, deviceId, judged)
		return reason === undefined ? undefined : refusal(reason, 409, 'unsafe')
	}

	// Returns the roll-off roof the equipment of a dome of an open connection declares, or undefined.
	roofOf(connectionId: string, deviceId: string): EnclosureDeclaration | undefined {
		const dome = this.#device(connectionId, 'dome', deviceId)
		const id = dome && this.equipment.equipmentOf(dome, connectionId)
		return id === undefined ? undefined : this.equipment.enclosureOf(id)
	}

	// Returns the name of the first mount under a roof that is connected and does not report parked, or undefined when every
	// one is parked or not connected.
	unparkedMount(roof: EnclosureDeclaration): string | undefined {
		for (const id of roof.mounts) {
			const present = this.equipment.presentInterface(id, 'mount')
			const mount = present && this.#device(present.connectionId, 'mount', present.deviceId)
			if (mount?.connected && mount.parked !== true) return mount.name
		}

		return undefined
	}

	// Returns why the mechanical rule of a roll-off roof refuses an action, or undefined.
	#mechanical(connectionId: string, deviceId: string, action: SafetyAction): string | undefined {
		if (action !== 'unparkMount') {
			const roof = this.roofOf(connectionId, deviceId)
			const unparked = roof && this.unparkedMount(roof)
			return unparked === undefined ? undefined : `A roll-off roof moves only over parked mounts: ${unparked} is not parked`
		}

		const mount = this.#device(connectionId, 'mount', deviceId)
		const id = mount && this.equipment.equipmentOf(mount, connectionId)
		if (!mount || id === undefined) return undefined

		for (const domeId of this.equipment.domesCovering(id)) {
			const present = this.equipment.presentInterface(domeId, 'dome')
			const roof = present && this.#device(present.connectionId, 'dome', present.deviceId)
			const open = roof?.connected === true && (roof.hasShutter ? roof.shutterState === 'OPEN' : !roof.parked && !roof.parking)
			if (!open) return `${mount.name} unparks only under an open roll-off roof`
		}

		return undefined
	}

	// Returns a device of a managed type of an open connection, or undefined.
	#device<T extends ManagedDeviceType>(connectionId: string, type: T, deviceId: string) {
		const owner = this.client(connectionId)
		return owner && this.devices.device(owner, type, deviceId)
	}
}

// Timing of the service, in milliseconds.
export interface SafetyOptions {
	// Interval of the evaluation while any monitor is armed.
	readonly tickInterval: number
	// Longest time a shutdown waits for the guarded devices to be released by what holds them.
	readonly preemptTimeout: number
	// Interval between two attempts of the preemption, and between two checks while a step waits for its device to rest.
	readonly preemptInterval: number
	// Longest time a step waits for its device to come to rest, such as a dome still turning after the mount it followed.
	readonly restTimeout: number
}

// Timing of a running server: a step waits up to 2 minutes, enough for a dome to turn half a revolution.
export const DEFAULT_SAFETY_OPTIONS: SafetyOptions = { tickInterval: 1000, preemptTimeout: 60000, preemptInterval: 250, restTimeout: 120000 }

// Transitions kept per armed monitor, the latest ones.
const TRANSITION_HISTORY = 100

// Armed safety monitor and what the service keeps of it.
interface ArmEntry {
	readonly armId: string
	readonly connectionId: string
	readonly deviceId: string
	// Managed type of the monitor.
	readonly monitorType: SafetyMonitorType
	// Resource key of the monitor, which no other arming may share.
	readonly key: string
	// Equipment the monitor resolved to when it was last present.
	equipmentId?: string
	readonly devices: SafetyDevices
	policy: SafetyPolicy
	policyRevision: number
	memory: SafetyMemory
	safe: boolean
	available: boolean
	steps: SafetyStep[]
	// Shutdown in progress, which a new episode waits for.
	running?: Promise<void>
	readonly transitions: SafetyTransition[]
}

// Managed type of the device each step of a shutdown commands.
const STEP_DEVICE_TYPES = { preempt: 'mount', stopTracking: 'mount', parkMount: 'mount', closeCover: 'cover', stopSlaving: 'dome', closeEnclosure: 'dome', parkDome: 'dome', warmCamera: 'camera' } as const satisfies Record<SafetyStepKind, ManagedDeviceType>

// Device of a step, with the managed type it is resolved as.
interface GuardedDevice {
	readonly type: ManagedDeviceType
	readonly device: OperationDevice
}

// Why a guarded device was left out of the reservation of a shutdown, and what that makes of its steps.
interface LeftOut {
	// skipped for a device absent or disconnected, failed for one held by another operation.
	readonly state: SafetyStepState
	// Why, meant for people.
	readonly reason: string
}

// Kind of the reservation owner of a shutdown, whose devices another shutdown waits for instead of taking them.
const SAFETY_OWNER_KIND = 'safety'

// Shutdown in progress and the devices of its arm, which a shutdown guarding one of them waits for.
interface RunningShutdown {
	readonly devices: SafetyDevices
	readonly done: Promise<void>
}

// Returns the devices an arm guards.
function guardedDevices({ mount, dome, cover, cameras }: SafetyDevices): OperationDevice[] {
	return [mount, dome, cover, ...cameras].filter((device) => device !== undefined)
}

// Returns whether two arms guard a device in common, by the ids they were armed with.
function sharesDevice(a: SafetyDevices, b: SafetyDevices) {
	const others = guardedDevices(b)
	return guardedDevices(a).some((device) => others.some((other) => other.connectionId === device.connectionId && other.deviceId === device.deviceId))
}

// Returns the monitor of an arm on an open connection, absent when it is gone, and whether it reads safe now: connected
// and reporting safe, and, for a weather station, judging its readings.
function readMonitor(context: DeviceContext, connectionId: string, type: SafetyMonitorType, deviceId: string): { readonly monitor?: Device; readonly safe: boolean } {
	if (type === 'weather') {
		const weather = findDevice(context, connectionId, 'weather', deviceId)
		return { monitor: weather, safe: weather?.connected === true && weather.hasSafety && weather.safe }
	}

	const monitor = findDevice(context, connectionId, 'safetyMonitor', deviceId)
	return { monitor, safe: monitor?.connected === true && monitor.safe }
}

// Returns the reason of a refusal or of a failed operation record.
function reasonOf(outcome: { readonly error?: string; readonly reason?: string }) {
	return outcome.error ?? outcome.reason ?? 'The command failed'
}

// Safety of the observatories of the open connections.
export class SafetyService implements Disposable {
	// Armed monitors, by resource key of the monitor.
	readonly #arms = new Map<string, ArmEntry>()
	// Shutdowns in progress, of every arm, disarmed ones included.
	readonly #shutdowns = new Set<RunningShutdown>()
	// Evaluates every armed monitor while any is armed.
	#timer?: ReturnType<typeof setInterval>

	// Creates the service over the devices of every open connection: operations holds and frees the guarded devices,
	// commands are the services a shutdown commands, enclosures tells a declared roll-off roof and its unparked mount and
	// the equipment a monitor resolves to, publish receives every event synchronously, and options sets the timing.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly commands: SafetyCommands,
		readonly enclosures: Pick<SafetyInterlocks, 'roofOf' | 'unparkedMount' | 'equipment'>,
		readonly publish: (event: SafetyEvent) => void,
		readonly options: SafetyOptions = DEFAULT_SAFETY_OPTIONS,
	) {}

	// Returns every armed safety monitor.
	snapshot(): SafetySnapshot {
		return { arms: Array.from(this.#arms.values(), (entry) => this.#arm(entry)) }
	}

	// Arms a connected safety monitor, or weather station, with the devices it guards and its policy, and responds 200 with
	// SafetyArm. A monitor already armed through the same ids answers itself unchanged. Responds 404 for an unknown monitor,
	// 409 disconnected, 409 noSafety for a weather station that does not judge its readings, and 409 conflict when the same
	// physical monitor is armed through another connection or id, a weather station and its safety monitor included.
	arm(connectionId: string, deviceId: string, { policy, ...devices }: SafetyArmRequest, now: number = Date.now()): Response {
		const monitorType: SafetyMonitorType = findDevice(this, connectionId, 'weather', deviceId) ? 'weather' : 'safetyMonitor'
		const resolved = resolveConnected(this, connectionId, monitorType, deviceId, monitorType === 'weather' ? 'Weather station' : 'Safety monitor')
		if (!resolved.ok) return errorResponse(resolved.error, resolved.status, resolved.code)
		const monitor = resolved.device
		if (monitorType === 'weather' && 'hasSafety' in monitor && !monitor.hasSafety) return errorResponse('This weather station does not judge its readings', 409, 'noSafety' satisfies SafetyErrorCode)
		const key = resourceKey(monitor)
		const armed = this.#arms.get(key)

		if (armed) {
			if (armed.connectionId === connectionId && armed.deviceId === deviceId) return Response.json(this.#arm(armed))
			return errorResponse('This safety monitor is already armed through another connection', 409, 'conflict' satisfies SafetyErrorCode)
		}

		const { safe } = readMonitor(this, connectionId, monitorType, deviceId)
		const equipmentId = this.enclosures.equipment.equipmentOf(monitor, connectionId)
		const entry: ArmEntry = { armId: Bun.randomUUIDv7(), connectionId, deviceId, monitorType, key, ...(equipmentId !== undefined && { equipmentId }), devices, policy, policyRevision: 1, memory: armedSafety(safe, now), safe, available: monitor.connected, steps: [], transitions: [] }
		this.#arms.set(key, entry)
		this.#timer ??= setInterval(() => this.#tick(), this.options.tickInterval)
		this.#publishArm(entry)
		this.#evaluate(entry, now)
		return Response.json(this.#arm(entry))
	}

	// Disarms a safety monitor. A shutdown in progress completes. Responds 204, also when it was not armed.
	disarm(connectionId: string, deviceId: string): Response {
		const entry = this.#find(connectionId, deviceId)
		if (entry) this.#remove(entry)
		return new Response(null, { status: 204 })
	}

	// Replaces the policy of an armed monitor; responds 200 with SafetyArm, 404 when it is not armed, and 409 conflict with
	// the current arm when expectedRevision is outdated. A shutdown in progress keeps the policy it started with.
	updatePolicy(connectionId: string, deviceId: string, { policy, expectedRevision }: SafetyPolicyRequest): Response {
		const entry = this.#find(connectionId, deviceId)
		if (!entry) return errorResponse('This safety monitor is not armed', 404, 'notFound' satisfies SafetyErrorCode)
		if (entry.policyRevision !== expectedRevision) return errorResponse('The policy was changed by another tab', 409, 'conflict' satisfies SafetyErrorCode, { arm: this.#arm(entry) })
		entry.policy = policy
		entry.policyRevision++
		this.#publishArm(entry)
		return Response.json(this.#arm(entry))
	}

	// Responds with the recent transitions of an armed monitor, oldest first, or 404.
	transitions(connectionId: string, deviceId: string): Response {
		const entry = this.#find(connectionId, deviceId)
		if (!entry) return errorResponse('This safety monitor is not armed', 404, 'notFound' satisfies SafetyErrorCode)
		return Response.json({ transitions: entry.transitions })
	}

	// Returns why an armed monitor refuses an action on the dome it guards, or undefined when nothing refuses it: opening its
	// shutter, or unparking a declared roll-off roof, while the state is not safe. Closing is never refused, and nothing is
	// refused for a device no arm guards; the mechanical rule of a roll-off roof is the interlocks' own, armed or not.
	refuses(connectionId: string, deviceId: string, action: SafetyAction): string | undefined {
		if (action === 'unparkMount') return undefined

		for (const entry of this.#arms.values()) {
			if (entry.connectionId !== connectionId || entry.devices.dome?.deviceId !== deviceId) continue
			const opening = action === 'openShutter' || (action === 'unparkDome' && this.enclosures.roofOf(connectionId, deviceId) !== undefined)
			if (opening && entry.memory.state !== 'safe') return 'The safety monitor reads unsafe: the enclosure stays closed until it is safe again'
		}

		return undefined
	}

	// Observes the events of the process: the readings of a monitor and its connection state evaluate its arm, and a
	// connection closed on request disarms the monitors it provided.
	consume(event: ServerEvent) {
		switch (event.type) {
			case 'safetyMonitor:updated':
			case 'weather:updated': {
				const entry = this.#find(event.state.connectionId, event.state.id)
				if (entry) this.#evaluate(entry)
				break
			}
			case 'device:updated':
			case 'device:removed': {
				const entry = this.#find(event.connectionId, event.id)
				if (entry) this.#evaluate(entry)
				break
			}
			case 'connection:close':
				for (const entry of Array.from(this.#arms.values())) {
					if (entry.connectionId !== event.id) continue
					if (event.cause === 'requested') {
						this.#transition(entry, 'disarmed')
						this.#remove(entry)
					} else {
						this.#evaluate(entry)
					}
				}
				break
		}
	}

	// Stops the evaluations and forgets every arm; a shutdown in progress completes on its own.
	[Symbol.dispose]() {
		clearInterval(this.#timer)
		this.#timer = undefined
		this.#arms.clear()
	}

	// Evaluates every armed monitor, so the delays elapse without events.
	#tick() {
		const now = Date.now()
		for (const entry of this.#arms.values()) this.#evaluate(entry, now)
	}

	// Reads the monitor of an arm and advances its state; a new unsafe episode starts its shutdown.
	#evaluate(entry: ArmEntry, now: number = Date.now()) {
		const { monitor, safe } = readMonitor(this, entry.connectionId, entry.monitorType, entry.deviceId)
		const available = monitor?.connected === true
		// A present monitor names its equipment as it resolves now; a gone one keeps the last it resolved to.
		const equipmentId = monitor ? this.enclosures.equipment.equipmentOf(monitor, entry.connectionId) : entry.equipmentId
		const { memory, shutdown } = evaluateSafety(entry.memory, safe, entry.policy, now)
		const changed = memory !== entry.memory || safe !== entry.safe || available !== entry.available || equipmentId !== entry.equipmentId
		const wasAvailable = entry.available
		const previous = entry.memory.state
		entry.memory = memory
		entry.safe = safe
		entry.available = available
		entry.equipmentId = equipmentId

		if (wasAvailable && !available) this.#transition(entry, 'unavailable')
		// Only the end of a recovery is safe again: an unsafe reading shorter than the unsafe delay after it changed nothing.
		if (previous === 'recovering' && memory.state === 'safe') this.#transition(entry, 'safe')
		if (changed) this.#publishArm(entry)

		if (shutdown) {
			this.#transition(entry, 'unsafe')
			// The previous shutdown of the arm, and every shutdown guarding a device in common, end first.
			const first = Array.from(
				this.#shutdowns.values().filter((running) => sharesDevice(running.devices, entry.devices)),
				(running) => running.done,
			)
			if (entry.running) first.push(entry.running)
			const run = Promise.allSettled(first).then(() => this.#shutdown(entry, memory.episode))
			const running: RunningShutdown = { devices: entry.devices, done: run }
			entry.running = run
			this.#shutdowns.add(running)
			void run
				.catch((error: unknown) => console.error('safety: the shutdown failed', error))
				.finally(() => {
					this.#shutdowns.delete(running)
					if (entry.running === run) entry.running = undefined
					this.#publishArm(entry)
				})
		}
	}

	// Shuts the observatory of an arm down, recording each step.
	async #shutdown(entry: ArmEntry, episode: number) {
		const policy = entry.policy
		const { connectionId } = entry
		const { mount, dome, cover, cameras } = entry.devices
		const steps: SafetyStep[] = [{ kind: 'preempt', state: 'pending' }]
		const parksDome = dome !== undefined && policy.parkDome && !this.enclosures.roofOf(dome.connectionId, dome.deviceId)

		// The driver stops slaving the dome first, so it does not turn after the parking mount, which would keep it from
		// closing and parking.
		if (dome && (policy.closeEnclosure || parksDome)) steps.push({ kind: 'stopSlaving', device: dome, state: 'pending' })
		if (mount && policy.parkMount) steps.push({ kind: 'stopTracking', device: mount, state: 'pending' }, { kind: 'parkMount', device: mount, state: 'pending' })
		if (cover && policy.closeCover) steps.push({ kind: 'closeCover', device: cover, state: 'pending' })
		if (dome && policy.closeEnclosure) steps.push({ kind: 'closeEnclosure', device: dome, state: 'pending' })
		if (dome && parksDome) steps.push({ kind: 'parkDome', device: dome, state: 'pending' })
		if (policy.warm) for (const camera of cameras) steps.push({ kind: 'warmCamera', device: camera, state: 'pending' })

		entry.steps = steps
		this.#publishArm(entry)

		// Records the outcome of a step and publishes it.
		const mark = (index: number, state: SafetyStepState, reason?: string) => {
			entry.steps = entry.steps.map((step, at) => (at === index ? { ...step, state, ...(reason !== undefined && { reason }) } : step))
			this.#publishArm(entry)
		}

		const guarded: GuardedDevice[] = [...(mount ? [{ type: 'mount' as const, device: mount }] : []), ...(dome ? [{ type: 'dome' as const, device: dome }] : []), ...(cover ? [{ type: 'cover' as const, device: cover }] : []), ...cameras.map((device) => ({ type: 'camera' as const, device }))]

		mark(0, 'running')
		const held = await this.#preempt(connectionId, guarded)
		mark(0, held.length === 0 ? 'done' : 'failed', held.length === 0 ? undefined : `Still held by another operation: ${held.join(', ')}`)

		const owner = { id: `safety:${entry.armId}:${episode}`, kind: SAFETY_OWNER_KIND }
		// Every guarded device nothing holds is reserved, also one still moving, which its step waits for; why each other one
		// was left out is recorded now, by device id, since it may reconnect or be freed before its step.
		const free: Device[] = []
		const left = new Map<string, LeftOut>()

		for (const { type, device } of guarded) {
			const found = findDevice(this, device.connectionId, type, device.deviceId)
			const why = this.#leftOut(type, found)
			if (why) left.set(device.deviceId, why)
			else if (found) free.push(found)
		}

		const reserved = this.operations.arbiter.reserve(
			owner,
			free.map((device) => ({ key: resourceKey(device), device })),
		)
		const reservation: ResourceReservation | undefined = reserved.ok ? reserved.reservation : undefined
		const invocation: ToolInvocation | undefined = reservation && { reservation }
		const token = (kind: SafetyStepKind, deviceId = '') => `${owner.id}:${kind}:${deviceId}`

		try {
			for (const [index, step] of steps.entries()) {
				if (index === 0) continue
				const device = step.device!

				if (!invocation) {
					mark(index, 'failed', 'The devices could not be reserved')
					continue
				}

				const found = free.find((candidate) => candidate.id === device.deviceId)

				if (!found) {
					const why = left.get(device.deviceId) ?? { state: 'failed', reason: 'The device could not be reserved' }
					mark(index, why.state, why.reason)
					continue
				}

				mark(index, 'running')

				if (!(await this.#rest(found, invocation))) {
					mark(index, 'failed', `The ${STEP_DEVICE_TYPES[step.kind]} did not come to rest`)
					continue
				}

				const outcome = await this.#run(step.kind, device, policy, invocation, token(step.kind, device.deviceId))
				mark(index, outcome.state, outcome.reason)
			}
		} finally {
			reservation?.release()
		}

		// The outcome belongs to the episode this shutdown serves, even when a later one started meanwhile.
		const incomplete = entry.steps.filter((step) => step.state === 'failed' || step.state === 'skipped')
		this.#transition(entry, incomplete.length === 0 ? 'completed' : 'incomplete', incomplete.length === 0 ? undefined : incomplete, episode)
	}

	// Returns why a guarded device of a type, as found now, is left out of the shutdown's reservation, or undefined when it
	// is free to reserve: absent or disconnected, which skips its steps (the hardware may still be open, so the shutdown
	// stays incomplete), or held by an operation or a reservation, which fails them.
	#leftOut(type: ManagedDeviceType, device: Device | undefined): LeftOut | undefined {
		if (!device) return { state: 'skipped', reason: `The ${type} is not present` }
		if (!device.connected) return { state: 'skipped', reason: `The ${type} is disconnected` }
		if (this.#held(device)) return { state: 'failed', reason: 'The device is held by another operation' }
		return undefined
	}

	// Whether an operation or a reservation holds a device; one that only moves or exposes is not held.
	#held(device: Device) {
		const { owner, reservationOwner } = this.operations.arbiter.snapshot(resourceKey(device))
		return owner !== undefined || reservationOwner !== undefined
	}

	// Waits until the shutdown's reservation can grant a device to a step: at rest, such as a dome no longer turning after
	// the mount it followed, or disconnected, which the step reports. Resolves false once the rest time ran out.
	async #rest(device: Device, invocation: ToolInvocation) {
		const deadline = performance.now() + this.options.restTimeout

		while (device.connected && !this.operations.admits(device, invocation)) {
			if (performance.now() >= deadline) return false
			await Bun.sleep(this.options.preemptInterval)
		}

		return true
	}

	// Runs one step under the shutdown's reservation and resolves its outcome.
	async #run(kind: SafetyStepKind, device: OperationDevice, policy: SafetyPolicy, invocation: ToolInvocation, token: string): Promise<{ readonly state: SafetyStepState; readonly reason?: string }> {
		const { connectionId, deviceId } = device
		const { mounts, domes, covers, cooling } = this.commands

		switch (kind) {
			case 'stopTracking': {
				const mount = findDevice(this, connectionId, 'mount', deviceId)
				if (!mount?.connected) return { state: 'skipped', reason: 'The mount is disconnected' }
				if (!mount.tracking || !mount.canTracking) return { state: 'unneeded', reason: 'The mount was not tracking' }
				return settled(await mounts.applyTracking(connectionId, deviceId, { enabled: false }, invocation))
			}
			case 'parkMount': {
				const mount = findDevice(this, connectionId, 'mount', deviceId)
				if (!mount?.connected) return { state: 'skipped', reason: 'The mount is disconnected' }
				if (mount.parked) return { state: 'done' }
				return await finished(mounts.admitPark(connectionId, deviceId, { token }, invocation))
			}
			case 'closeCover': {
				const cover = findDevice(this, connectionId, 'cover', deviceId)
				if (!cover?.connected) return { state: 'skipped', reason: 'The cover is disconnected' }
				if (cover.parked && !cover.parking) return { state: 'done' }
				return await finished(covers.admitClose(connectionId, deviceId, { token }, invocation))
			}
			case 'stopSlaving': {
				const dome = findDevice(this, connectionId, 'dome', deviceId)
				if (!dome?.slaved) return { state: 'unneeded', reason: 'The dome was not following the mount' }
				return settled(await domes.applySlaving(connectionId, deviceId, { enabled: false }, invocation))
			}
			case 'closeEnclosure': {
				const dome = findDevice(this, connectionId, 'dome', deviceId)
				if (!dome?.connected) return { state: 'skipped', reason: 'The dome is disconnected' }
				// A roll-off roof without a shutter of its own, as INDI roll-off drivers have it, closes by parking.
				const roof = this.enclosures.roofOf(connectionId, deviceId)
				const byPark = roof !== undefined && (!dome.hasShutter || !dome.canSetShutter)
				if (byPark ? !dome.canPark : !dome.hasShutter || !dome.canSetShutter) return { state: 'unneeded', reason: 'The dome has no shutter or roof it can close' }
				if (byPark ? dome.parked && !dome.parking : dome.shutterState === 'CLOSED') return { state: 'done' }

				const unparked = roof && this.enclosures.unparkedMount(roof)
				if (unparked !== undefined) return { state: 'skipped', reason: `A roll-off roof closes only over parked mounts: ${unparked} is not parked` }

				return await finished(byPark ? domes.admitPark(connectionId, deviceId, { token }, invocation) : domes.admitShutter(connectionId, deviceId, { token, open: false }, invocation))
			}
			case 'parkDome': {
				const dome = findDevice(this, connectionId, 'dome', deviceId)
				if (!dome?.connected) return { state: 'skipped', reason: 'The dome is disconnected' }
				if (dome.parked) return { state: 'done' }
				if (!dome.canPark) return { state: 'unneeded', reason: 'The dome cannot park' }
				return await finished(domes.admitPark(connectionId, deviceId, { token }, invocation))
			}
			case 'warmCamera': {
				const camera = findDevice(this, connectionId, 'camera', deviceId)
				if (!camera?.connected) return { state: 'skipped', reason: 'The camera is disconnected' }
				if (!camera.canSetTemperature || !policy.warm) return { state: 'unneeded', reason: 'The camera has no cooler to warm' }
				return await finished(cooling.admitWarm(connectionId, deviceId, { token, ...policy.warm }, invocation))
			}
			case 'preempt':
				return { state: 'done' }
		}
	}

	// Takes the guarded devices back from whatever holds them: stops the guiding sessions on them, then cancels every
	// operation holding one of them and revokes every reservation holding one, again until none is held or the preemption
	// time ran out; a device that only moves or exposes is not held, and its step waits for it. Each stop, cancellation, and
	// revocation is awaited only for what is left of the preemption time, so a cleanup that never ends cannot keep the
	// steps from running. Returns the names of the devices still held.
	async #preempt(connectionId: string, guarded: readonly GuardedDevice[]): Promise<string[]> {
		const devices = guarded.flatMap(({ type, device }) => findDevice(this, device.connectionId, type, device.deviceId) ?? [])
		const ids = new Set(guarded.map(({ device }) => device.deviceId))
		const { guiding } = this.commands
		const deadline = performance.now() + this.options.preemptTimeout

		for (const session of guiding.snapshot().sessions) {
			const touches = session.camera.connectionId === connectionId && (ids.has(session.camera.deviceId) || (session.mount !== undefined && ids.has(session.mount.deviceId)))
			if (session.active && touches) await within(guiding.stop(session.sessionId), deadline - performance.now(), 'safety: a guiding session could not be stopped')
		}

		for (;;) {
			const held = devices.filter((device) => device.connected && this.#held(device))
			if (held.length === 0 || performance.now() >= deadline) return held.map((device) => device.name)
			await within(Promise.all(held.map((device) => this.#release(device))), deadline - performance.now(), 'safety: a device could not be taken back')
			if (held.every((device) => !device.connected || !this.#held(device))) continue
			await Bun.sleep(this.options.preemptInterval)
		}
	}

	// Revokes the reservation holding a device, if any, and cancels every operation holding it, and resolves once their
	// cleanups ran. A device another shutdown holds is left to it, and waited for.
	async #release(device: Device) {
		const key = resourceKey(device)
		if (this.operations.arbiter.reservationOwnerOf(key)?.kind === SAFETY_OWNER_KIND) return
		await this.operations.revoke(device)
		await this.operations.coordinator.cancelByDevice(key)
	}

	// Returns the arm of a monitor, by the ids it was armed with.
	#find(connectionId: string, deviceId: string) {
		for (const entry of this.#arms.values()) if (entry.connectionId === connectionId && entry.deviceId === deviceId) return entry
		return undefined
	}

	// Records a transition of an arm in an episode, the arm's current one by default, and publishes it.
	#transition(entry: ArmEntry, kind: SafetyTransitionKind, steps?: readonly SafetyStep[], episode: number = entry.memory.episode) {
		const transition: SafetyTransition = { transitionId: Bun.randomUUIDv7(), armId: entry.armId, connectionId: entry.connectionId, deviceId: entry.deviceId, kind, episode, at: Date.now(), ...(steps && { steps }) }
		entry.transitions.push(transition)
		if (entry.transitions.length > TRANSITION_HISTORY) entry.transitions.shift()
		this.publish({ type: 'safety:transition', transition })
	}

	// Forgets an arm and publishes its removal; the timer stops with the last one.
	#remove(entry: ArmEntry) {
		if (this.#arms.get(entry.key) !== entry) return
		this.#arms.delete(entry.key)

		if (this.#arms.size === 0) {
			clearInterval(this.#timer)
			this.#timer = undefined
		}

		this.publish({ type: 'safety:updated', connectionId: entry.connectionId, deviceId: entry.deviceId })
	}

	// Publishes the state of an arm, when it is still armed.
	#publishArm(entry: ArmEntry) {
		if (this.#arms.get(entry.key) !== entry) return
		this.publish({ type: 'safety:updated', connectionId: entry.connectionId, deviceId: entry.deviceId, arm: this.#arm(entry) })
	}

	// Returns an arm as published.
	#arm(entry: ArmEntry): SafetyArm {
		const { armId, connectionId, deviceId, equipmentId, devices, policy, policyRevision, safe, available, memory, steps, running } = entry
		return { armId, connectionId, deviceId, ...(equipmentId !== undefined && { equipmentId }), devices, policy, policyRevision, safe, available, state: memory.state, since: memory.since, episode: memory.episode, shuttingDown: running !== undefined, steps }
	}
}

// Returns the outcome of an immediate command.
function settled(settlement: CommandSettlement): { readonly state: SafetyStepState; readonly reason?: string } {
	return settlement.ok ? { state: 'done' } : { state: 'failed', reason: settlement.error }
}

// Resolves the outcome of an admitted command once its operation ended.
async function finished(admitted: CommandAdmission): Promise<{ readonly state: SafetyStepState; readonly reason?: string }> {
	if (!admitted.ok) return { state: 'failed', reason: admitted.error }
	const record = await admitted.admission.finished
	return record.state === 'succeeded' ? { state: 'done' } : { state: 'failed', reason: reasonOf(record) }
}

// Routes of Safety.
export function createSafetyRoutes(safety: SafetyService) {
	return {
		'/api/safety': {
			// Every armed safety monitor; their changes arrive as safety:updated events.
			GET: () => Response.json(safety.snapshot()),
		},
		'/api/connections/:id/safety-monitors/:deviceId/safety/arm': {
			// Arms a safety monitor with the devices it guards and its policy (SafetyArmRequest); idempotent.
			POST: async (req) => safety.arm(req.params.id, req.params.deviceId, (await req.json()) as SafetyArmRequest),
		},
		'/api/connections/:id/safety-monitors/:deviceId/safety/disarm': {
			// Disarms a safety monitor; idempotent, commands nothing.
			POST: (req) => safety.disarm(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/safety-monitors/:deviceId/safety/policy': {
			// Replaces the policy of an armed monitor, 409 conflict when it changed meanwhile.
			PATCH: async (req) => safety.updatePolicy(req.params.id, req.params.deviceId, (await req.json()) as SafetyPolicyRequest),
		},
		'/api/connections/:id/safety-monitors/:deviceId/safety/transitions': {
			// Recent transitions of an armed monitor, oldest first, kept in memory only.
			GET: (req) => safety.transitions(req.params.id, req.params.deviceId),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
