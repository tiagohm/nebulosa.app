import type { Device } from 'nebulosa/src/devices/indi/device'
import { type ResourceReservation, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { CameraCooling, WarmingPlan } from './cameracooling'
import { type ClientResolver, type CommandAdmission, type CommandRefusal, type CommandSettlement, type DeviceContext, findDevice, refusal } from './commands'
import type { CoverCommands } from './covers'
import type { DeviceRegistry, ManagedDeviceMap, ManagedDeviceType } from './devices'
import type { DomeCommands } from './domes'
import type { EnclosureDeclaration, EquipmentRegistry } from './equipment'
import type { GuidingSessions } from './guiding'
import { errorResponse } from './http'
import type { MountCommands } from './mounts'
import { type OperationDevice, type OperationRegistry, type ToolInvocation, within } from './operations'
import { armedSafety, combinedSafe, evaluateSafety, readSafetySource, type SafetyMemory, type SafetySourceFacts, type SafetySourceReading, type SafetyState, weatherStaleAfter } from './safety.policy'
import type { SafetyArmStore, StoredSafetyArm } from './safety.store'
import type { ServerEvent } from './websocket'

// Safety of the observatory: a long-lived, process-wide service that watches the safety sources of an observatory and,
// once it has read unsafe for the unsafe delay of its policy, shuts the observatory down in order. A source is any device
// that judges safety itself (the SafetyJudge capability of the toolkit): a safety monitor, or a weather station that
// judges its readings (WEATHER_STATUS). Safety never compares a reading with a threshold. The observatory reads safe only
// while it has a source and every source reads safe: a source unavailable (disconnected or removed), not judging, or, for
// a weather station, whose readings stopped arriving for longer than its staleness bound, reads unsafe. An arm protects
// one observatory, anchored to the mount it guards, or the dome when it guards no mount; it is armed explicitly with its
// sources, the devices it guards (the mount, the dome or roll-off roof, the cover, and the cameras of the Equipment
// Setup), and the policy the operator chose. Every device and source of an arm must be linked to equipment, since an arm
// is kept by equipment (safety.store.ts) and restored when the server starts again: a restored arm waits, restoring, until
// its anchor and the devices its policy commands are present again, then guards them under their new runtime ids; one still
// restoring after the restore window is reported unprotected. The operator chooses the sources in the Safety tool, since
// Safety only reads them; the devices a shutdown commands come from the Equipment Setup. Sources and guarded devices may
// each be on any open connection, each found on its own, and a source gone from its connection is followed by its
// equipment. A connection closed on request disarms the arms that guard or read a device of it; a lost one leaves them
// armed, a source on it reading unsafe, until it comes back.
//
// A shutdown first takes the guarded devices back from whatever holds them, since a stop is a safety command: it stops
// the guiding sessions on them cleanly, then cancels every operation holding one of them and revokes every reservation
// holding one (a capture, Auto Focus, a wizard, the Meridian Flip Executor, a future sequencer run, idle between two of its
// steps or not), until each is free or the preemption time ran out. It then holds the free devices under a reservation of
// its own, so no manual command takes them meanwhile, and runs its steps in order, each awaited once its device came to
// rest: the dome stops following the mount, so it no longer turns after it, the mount stops tracking and parks, the cover
// closes, the dome closes its shutter or roof and parks, and the cameras warm up when the policy says so. A roll-off roof,
// as the equipment of the dome declares it, closes only over mounts that report parked, by its shutter or, without one, by
// parking, and never parks otherwise. A step that fails or cannot run is recorded and the next ones still run; a step that
// could not run because its device was gone (absent, disconnected, or lost meanwhile) waits for its device and runs again,
// in the shutdown order, once it is back during the same unsafe episode; every other failure is final, and so is a step
// run again that still cannot run although its device is back, so a step never runs again in a loop. Shutdowns of arms that guard a device in common run one after the other, never taking it from
// each other.
// Safe again, the observatory recovers for the safe delay; nothing is reopened or resumed. Delays are seconds and instants
// Unix milliseconds.
//
// The interlocks (SafetyInterlocks) refuse the commands and INDI writes that would open the dome an arm guards while its
// state is not safe, and, always, armed or not, move a roll-off roof the equipment of a dome declares while a mount under
// it is not parked, or unpark such a mount under its roof not open; a manual rotation of a declared roof moves the roof,
// opening it clockwise and closing it counterclockwise as INDI roll-off drivers do, and is judged so. Closing a dome that
// is not a roll-off roof, or rotating it, is never refused.

// What a shutdown does, every action on by default but the warm-up. Delays in seconds.
export interface SafetyPolicy {
	// Time the observatory must read unsafe before the shutdown starts; 0 acts at once.
	readonly unsafeDelay: number
	// Time the observatory must read safe after an unsafe episode before it is safe again.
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

// Devices an arm guards, each on its own connection.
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

// Managed types a safety source may be: the devices that judge safety themselves.
export type SafetySourceType = Extract<ManagedDeviceType, 'safetyMonitor' | 'weather'>

// Safety source of an arm, on its own connection.
export interface SafetySourceRef extends OperationDevice {
	// Managed type it is read as.
	readonly type: SafetySourceType
}

// Safety source of an arm as published.
export interface SafetySource extends SafetySourceRef {
	// Equipment the source resolved to when it was last present, absent when it was never linked; it names the source
	// while it is gone from its connection.
	readonly equipmentId?: string
	// What it reads now.
	readonly reading: SafetySourceReading
	// Instant it entered that reading, Unix milliseconds.
	readonly since: number
	// Instant of its last report, Unix milliseconds, for a source with liveness (a weather station) that reported; it is
	// republished only when a new report arrives, so a client counts the age up from it.
	readonly reportedAt?: number
}

// Body of POST /api/safety/arms.
export interface SafetyArmRequest extends SafetyDevices {
	// Sources the observatory watches, at least one, each a different physical device.
	readonly sources: readonly SafetySourceRef[]
	// What a shutdown does.
	readonly policy: SafetyPolicy
}

// Body of PATCH /api/safety/arms/:armId/policy.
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
	// onReturn: it could not run because its device was gone, and runs again once the device is back during the same unsafe
	// episode; absent for a step that is final.
	readonly retry?: 'onReturn'
}

// Armed observatory as published.
export interface SafetyArm {
	// Id of this arming.
	readonly armId: string
	// Id of the open connection of the anchor.
	readonly connectionId: string
	// Sources it watches, in the order they were armed.
	readonly sources: readonly SafetySource[]
	// Device the arm is anchored to: the guarded mount, or the guarded dome when it guards no mount.
	readonly anchor: OperationDevice
	// Equipment the anchor resolved to when it was last present, absent when it was never linked; a client finds the arm
	// of its Equipment Setup by it.
	readonly anchorEquipmentId?: string
	// Devices it guards.
	readonly devices: SafetyDevices
	// What a shutdown does.
	readonly policy: SafetyPolicy
	// Revision of the policy, from 1.
	readonly policyRevision: number
	// Whether the observatory reads safe now: every source reads safe.
	readonly safe: boolean
	// State of the observatory.
	readonly state: SafetyState
	// Instant the state was entered, Unix milliseconds.
	readonly since: number
	// Unsafe episodes whose shutdown started, from 0.
	readonly episode: number
	// Sources that did not read safe when the shutdown of the latest episode started; absent before the first.
	readonly tripped?: readonly SafetySourceRef[]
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
// - unavailable: a source became unavailable or stale, which reads unsafe;
// - retried: steps whose device was gone run again now that it is back, followed by completed or incomplete;
// - disarmed: the observatory was disarmed because a connection of one of its devices or sources was closed on request.
export type SafetyTransitionKind = 'unsafe' | 'safe' | 'completed' | 'incomplete' | 'unavailable' | 'retried' | 'disarmed'

// Change of an armed observatory, kept in its history and published.
export interface SafetyTransition {
	// Id of the transition.
	readonly transitionId: string
	// Id of the arming.
	readonly armId: string
	// Id of the open connection of the anchor.
	readonly connectionId: string
	// Device the arm is anchored to, which names the observatory.
	readonly anchor: OperationDevice
	// What happened.
	readonly kind: SafetyTransitionKind
	// Episode it belongs to.
	readonly episode: number
	// Instant it happened, Unix milliseconds.
	readonly at: number
	// Sources involved: for unsafe, those not reading safe when the shutdown started; for unavailable, the source that
	// became unavailable or stale.
	readonly sources?: readonly SafetySourceRef[]
	// Steps that failed or were skipped, for an incomplete shutdown.
	readonly steps?: readonly SafetyStep[]
}

// Armed observatory restored at startup that waits for its devices, as published.
export interface SafetyRestoringArm {
	// Id of the arming.
	readonly armId: string
	// Equipment of the anchor, by which a client finds the arm of its Equipment Setup.
	readonly anchorEquipmentId: string
	// Name of the equipment of the anchor.
	readonly anchorName: string
	// What a shutdown does.
	readonly policy: SafetyPolicy
	// Revision of the policy, from 1.
	readonly policyRevision: number
	// Instant it started restoring, Unix milliseconds.
	readonly since: number
	// Names of the equipment it waits for: the anchor and the devices its policy commands that are not present.
	readonly missing: readonly string[]
	// Whether it is still restoring after the restore window, leaving the observatory unprotected.
	readonly unprotected: boolean
}

// Body of GET /api/safety.
export interface SafetySnapshot {
	// Every armed observatory.
	readonly arms: readonly SafetyArm[]
	// Every observatory restored at startup that still waits for its devices.
	readonly restoring: readonly SafetyRestoringArm[]
}

// Notification published when an armed observatory changes or is disarmed (arm absent), on every transition, when a
// restoring one changes or leaves restoring, armed or disarmed (arm absent), and once when one is still restoring after
// the restore window.
export type SafetyEvent =
	| { readonly type: 'safety:updated'; readonly armId: string; readonly connectionId: string; readonly arm?: SafetyArm }
	| { readonly type: 'safety:transition'; readonly transition: SafetyTransition }
	| { readonly type: 'safety:restoring'; readonly armId: string; readonly arm?: SafetyRestoringArm }
	| { readonly type: 'safety:unprotected'; readonly arm: SafetyRestoringArm }

// Stable code of a refused safety request: noSafety is a source that publishes no judgement, duplicate two sources that
// are the same physical device (a weather station and the safety monitor of its SAFETY_STATUS), nothingGuarded an arm
// with neither a mount nor a dome, noSource an arm without a source, conflict an anchor another arm already has, and
// unidentified a guarded device or a source not linked to equipment.
export type SafetyErrorCode = 'notFound' | 'disconnected' | 'conflict' | 'noSafety' | 'duplicate' | 'nothingGuarded' | 'noSource' | 'unidentified'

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

// Equipment lookups of the interlocks and Safety: the record a device resolves to or claims (claimedEquipmentOf), the
// enclosure a dome record declares, the domes whose roof covers a mount record, the device present for a record, and the
// name of a record.
export type SafetyEquipment = Pick<EquipmentRegistry, 'equipmentOf' | 'claimedEquipmentOf' | 'enclosureOf' | 'domesCovering' | 'presentInterface' | 'equipmentName'>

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
	// the weather rule of an arm first, then the mechanical rule of a roll-off roof. A manual rotation is judged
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
		const id = dome && this.equipment.claimedEquipmentOf(dome, connectionId)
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
		const id = mount && this.equipment.claimedEquipmentOf(mount, connectionId)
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
	// Interval of the evaluation while any observatory is armed.
	readonly tickInterval: number
	// Longest time a shutdown waits for the guarded devices to be released by what holds them.
	readonly preemptTimeout: number
	// Interval between two attempts of the preemption, and between two checks while a step waits for its device to rest.
	readonly preemptInterval: number
	// Longest time a step waits for its device to come to rest, such as a dome still turning after the mount it followed.
	readonly restTimeout: number
	// Time an arm restored at startup may wait for its devices before it is reported unprotected; SAFETY_RESTORE_WINDOW
	// when absent.
	readonly restoreWindow?: number
}

// Time an arm restored at startup waits for its devices before it is reported unprotected, in milliseconds: 5 minutes,
// enough for an INDI server and its drivers to start with the machine.
export const SAFETY_RESTORE_WINDOW = 300000

// Timing of a running server: a step waits up to 2 minutes, enough for a dome to turn half a revolution.
export const DEFAULT_SAFETY_OPTIONS: SafetyOptions = { tickInterval: 1000, preemptTimeout: 60000, preemptInterval: 250, restTimeout: 120000 }

// Transitions kept per arm, the latest ones.
const TRANSITION_HISTORY = 100

// Liveness of a source: the seconds since its last report, undefined when it never reported, and its staleness bound in
// seconds.
interface SafetyLiveness {
	readonly age?: number
	readonly staleAfter: number
}

// How Safety reads each source type beyond its judgement: its liveness, or undefined for a type without a liveness signal
// (a plain SAFETY_STATUS is sent only when it changes). A new source type is a manager implementing the SafetyJudge
// capability of the toolkit, and an entry here.
const SAFETY_SOURCE_TYPES: { readonly [T in SafetySourceType]: ((device: ManagedDeviceMap[T], devices: DeviceRegistry) => SafetyLiveness) | undefined } = {
	safetyMonitor: undefined,
	weather: (weather, devices) => {
		const elapsed = devices.weathers.lastElapsedSince(weather)
		return { age: elapsed === undefined ? undefined : elapsed / 1000, staleAfter: weatherStaleAfter(weather.updatePeriod?.value) }
	},
}

// Shift of the last report of a source that republishes its arm, in milliseconds: a new report moves it by at least the
// update period of its station, while the clock jitter of the estimate stays far below.
const REPORT_SHIFT = 1000

// Source of an arm and what the service last read of it. Its ids follow its equipment when it is gone from its connection
// and present on another, or after a restart; a source restored while absent has empty ids until it appears.
interface SourceEntry {
	readonly type: SafetySourceType
	connectionId: string
	deviceId: string
	// Equipment the source resolved to when it was last present.
	equipmentId?: string
	reading: SafetySourceReading
	since: number
	reportedAt?: number
}

// Armed observatory and what the service keeps of it.
interface ArmEntry {
	readonly armId: string
	readonly sources: readonly SourceEntry[]
	readonly anchor: OperationDevice
	// Managed type of the anchor.
	readonly anchorType: 'mount' | 'dome'
	// Equipment the anchor resolved to when it was last present.
	anchorEquipmentId?: string
	readonly devices: SafetyDevices
	policy: SafetyPolicy
	policyRevision: number
	memory: SafetyMemory
	safe: boolean
	tripped?: readonly SafetySourceRef[]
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

// Outcome of a step: its state, why, and whether it waits for its device to come back.
interface StepOutcome {
	readonly state: SafetyStepState
	// Why it failed or was skipped, meant for people.
	readonly reason?: string
	// Whether it could not run because its device was gone, so it runs again once the device is back.
	readonly retry?: boolean
}

// Why a guarded device was left out of the reservation of a shutdown, and what that makes of its steps.
interface LeftOut extends StepOutcome {
	// skipped for a device absent or disconnected, failed for one held by another operation.
	readonly state: SafetyStepState
	// Why, meant for people.
	readonly reason: string
}

// Arm restored at startup that waits for its devices.
interface RestoringEntry {
	// The arm as kept.
	readonly stored: StoredSafetyArm
	// Instant it started restoring, Unix milliseconds.
	readonly since: number
	// Names of the equipment it waits for, as last published.
	missing: readonly string[]
	// Whether it was reported unprotected.
	unprotected: boolean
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

// Returns whether a device is the one a reference names.
function sameDevice(a: OperationDevice, b: OperationDevice) {
	return a.connectionId === b.connectionId && a.deviceId === b.deviceId
}

// Returns the key of a device by its connection and device ids, since device ids belong to their connection.
function deviceKeyOf({ connectionId, deviceId }: OperationDevice) {
	return `${connectionId}:${deviceId}`
}

// Returns whether an arm guards or reads a device of a connection.
function involves({ anchor, devices, sources }: Pick<ArmEntry, 'anchor' | 'devices' | 'sources'>, connectionId: string) {
	return [anchor, ...guardedDevices(devices), ...sources].some((device) => device.connectionId === connectionId)
}

// Returns whether two arms guard a device in common, by the ids they were armed with.
function sharesDevice(a: SafetyDevices, b: SafetyDevices) {
	const others = guardedDevices(b)
	return guardedDevices(a).some((device) => others.some((other) => sameDevice(other, device)))
}

// Returns the source of an arm on its open connection, absent when it is gone, and its facts now.
function readSource(context: DeviceContext, { type, connectionId, deviceId }: SafetySourceRef): { readonly device?: Device; readonly facts: SafetySourceFacts } {
	const device = findDevice(context, connectionId, type, deviceId)
	if (!device) return { facts: { present: false, connected: false, hasSafety: false, safe: false } }
	const liveness = (SAFETY_SOURCE_TYPES[type] as ((device: Device, devices: DeviceRegistry) => SafetyLiveness) | undefined)?.(device, context.devices)
	return { device, facts: { present: true, connected: device.connected, hasSafety: device.hasSafety, safe: device.safe, ...liveness } }
}

// Returns the reference of a source.
function sourceRef({ type, connectionId, deviceId }: SafetySourceRef): SafetySourceRef {
	return { type, connectionId, deviceId }
}

// Returns the reason of a refusal or of a failed operation record.
function reasonOf(outcome: { readonly error?: string; readonly reason?: string }) {
	return outcome.error ?? outcome.reason ?? 'The command failed'
}

// Safety of the observatories of the open connections.
export class SafetyService implements Disposable {
	// Armed observatories, by arm id.
	readonly #arms = new Map<string, ArmEntry>()
	// Arms restored at startup that wait for their devices, by arm id.
	readonly #restoring = new Map<string, RestoringEntry>()
	// Shutdowns in progress, of every arm, disarmed ones included.
	readonly #shutdowns = new Set<RunningShutdown>()
	// Evaluates every arm while any is armed.
	#timer?: ReturnType<typeof setInterval>

	// Creates the service over the devices of every open connection: operations holds and frees the guarded devices,
	// commands are the services a shutdown commands, enclosures tells a declared roll-off roof and its unparked mount and
	// the equipment a device resolves to, publish receives every event synchronously, options sets the timing, and store, when
	// given, keeps the arms so they are restored at the next start.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly commands: SafetyCommands,
		readonly enclosures: Pick<SafetyInterlocks, 'roofOf' | 'unparkedMount' | 'equipment'>,
		readonly publish: (event: SafetyEvent) => void,
		readonly options: SafetyOptions = DEFAULT_SAFETY_OPTIONS,
		readonly store?: SafetyArmStore,
	) {}

	// Returns every armed observatory, and those restored at startup still waiting for their devices.
	snapshot(): SafetySnapshot {
		return { arms: Array.from(this.#arms.values(), (entry) => this.#arm(entry)), restoring: Array.from(this.#restoring.values(), (entry) => this.#restoringArm(entry)) }
	}

	// Restores the arms kept by the store when the server starts, each restoring until its anchor and the devices its policy
	// commands are present, and armed then with their runtime ids.
	restore(arms: readonly StoredSafetyArm[], now: number = Date.now()) {
		for (const stored of arms) {
			if (this.#arms.has(stored.armId) || this.#restoring.has(stored.armId)) continue
			const entry: RestoringEntry = { stored, since: now, missing: [], unprotected: false }
			this.#restoring.set(stored.armId, entry)
			this.#restoreArm(entry, now)
		}

		if (this.#restoring.size > 0) this.#timer ??= setInterval(() => this.#tick(), this.options.tickInterval)
	}

	// Arms an observatory with its sources, the devices it guards, and its policy, each on its own open connection, and
	// responds 200 with SafetyArm. Responds 404 for an unknown source or one of a closed connection, 422 noSource without a
	// source, 409 disconnected for a source not connected, 409 noSafety for a source that publishes no judgement, 422
	// duplicate for two sources that are the same physical device, 422 nothingGuarded with neither a mount nor a dome, 422
	// unidentified for a guarded device or a source not linked to equipment, since the arm is kept by equipment, and 409
	// conflict, with the arm, when another arm is anchored to the same mount, or dome without a mount, restoring or not. The
	// guarded devices are not checked further. A source may be shared by several arms.
	arm({ sources, policy, ...devices }: SafetyArmRequest, now: number = Date.now()): Response {
		if (sources.length === 0) return errorResponse('Choose at least one safety source', 422, 'noSource' satisfies SafetyErrorCode)
		const keys = new Set<string>()

		for (const source of sources) {
			const device = findDevice(this, source.connectionId, source.type, source.deviceId)
			if (!device) return errorResponse(`Safety source ${source.deviceId} not found`, 404, 'notFound' satisfies SafetyErrorCode)
			if (!device.connected) return errorResponse(`${device.name} is disconnected`, 409, 'disconnected' satisfies SafetyErrorCode)
			if (!device.hasSafety) return errorResponse(`${device.name} does not judge safety`, 409, 'noSafety' satisfies SafetyErrorCode)
			const key = resourceKey(device)
			if (keys.has(key)) return errorResponse(`${device.name} is chosen twice`, 422, 'duplicate' satisfies SafetyErrorCode)
			keys.add(key)
		}

		const anchorType = devices.mount ? 'mount' : 'dome'
		const anchor = devices.mount ?? devices.dome
		if (!anchor) return errorResponse('Safety guards a mount or a dome', 422, 'nothingGuarded' satisfies SafetyErrorCode)

		for (const armed of this.#arms.values()) {
			if (sameDevice(armed.anchor, anchor)) return errorResponse('This observatory is already armed', 409, 'conflict' satisfies SafetyErrorCode, { arm: this.#arm(armed) })
		}

		// Every device and source by its equipment, as the store keeps them.
		const linked = (type: ManagedDeviceType, device: OperationDevice) => {
			const found = findDevice(this, device.connectionId, type, device.deviceId)
			return found && this.enclosures.equipment.equipmentOf(found, device.connectionId)
		}
		const unlinked = (type: ManagedDeviceType, device: OperationDevice) => errorResponse(`The ${type} ${findDevice(this, device.connectionId, type, device.deviceId)?.name ?? device.deviceId} is not linked to equipment; link it in the Inventory`, 422, 'unidentified' satisfies SafetyErrorCode)
		const guarded: [ManagedDeviceType, OperationDevice | undefined][] = [['mount', devices.mount], ['dome', devices.dome], ['cover', devices.cover], ...devices.cameras.map((camera): [ManagedDeviceType, OperationDevice] => ['camera', camera])]
		const ids = new Map<OperationDevice, string>()

		for (const [type, device] of [...guarded, ...sources.map((source): [ManagedDeviceType, OperationDevice] => [source.type, source])]) {
			if (!device) continue
			const equipmentId = linked(type, device)
			if (equipmentId === undefined) return unlinked(type, device)
			ids.set(device, equipmentId)
		}

		const anchorId = ids.get(anchor)!
		if (this.#restoring.values().some(({ stored }) => stored.anchorEquipmentId === anchorId)) return errorResponse('This observatory is already armed and restoring', 409, 'conflict' satisfies SafetyErrorCode)

		const entries = sources.map((source): SourceEntry => {
			const { device, facts } = readSource(this, source)
			const equipmentId = device && this.enclosures.equipment.equipmentOf(device, source.connectionId)
			const reportedAt = facts.staleAfter !== undefined && facts.age !== undefined ? now - facts.age * 1000 : undefined
			return { ...sourceRef(source), ...(equipmentId !== undefined && { equipmentId }), reading: readSafetySource(facts), since: now, ...(reportedAt !== undefined && { reportedAt }) }
		})
		const safe = combinedSafe(entries.map((entry) => entry.reading))
		const anchorDevice = findDevice(this, anchor.connectionId, anchorType, anchor.deviceId)
		const anchorEquipmentId = anchorDevice && this.enclosures.equipment.equipmentOf(anchorDevice, anchor.connectionId)
		const entry: ArmEntry = { armId: Bun.randomUUIDv7(), sources: entries, anchor, anchorType, ...(anchorEquipmentId !== undefined && { anchorEquipmentId }), devices, policy, policyRevision: 1, memory: armedSafety(safe, now), safe, steps: [], transitions: [] }
		const kept = (device: OperationDevice | undefined) => (device ? ids.get(device) : undefined)
		this.store?.insert({
			armId: entry.armId,
			anchorEquipmentId: anchorId,
			anchorType,
			devices: { mount: kept(devices.mount), dome: kept(devices.dome), cover: kept(devices.cover), cameras: devices.cameras.map((camera) => ids.get(camera)!), sources: sources.map((source) => ({ equipmentId: ids.get(source)!, type: source.type })) },
			policy,
			policyRevision: 1,
			armedAt: now,
		})
		this.#arms.set(entry.armId, entry)
		this.#timer ??= setInterval(() => this.#tick(), this.options.tickInterval)
		this.#publishArm(entry)
		this.#evaluate(entry, now)
		return Response.json(this.#arm(entry))
	}

	// Disarms an observatory, restoring or not. A shutdown in progress completes. Responds 204, also when it was not armed.
	disarm(armId: string): Response {
		const entry = this.#arms.get(armId)
		if (entry) this.#remove(entry)

		if (this.#restoring.delete(armId)) {
			this.store?.remove(armId)
			this.publish({ type: 'safety:restoring', armId })
			this.#stopTimer()
		}

		return new Response(null, { status: 204 })
	}

	// Replaces the policy of an arm; responds 200 with SafetyArm, 404 when it is not armed, and 409 conflict with the
	// current arm when expectedRevision is outdated. A shutdown in progress keeps the policy it started with.
	updatePolicy(armId: string, { policy, expectedRevision }: SafetyPolicyRequest): Response {
		const entry = this.#arms.get(armId)
		if (!entry) return errorResponse('This observatory is not armed', 404, 'notFound' satisfies SafetyErrorCode)
		if (entry.policyRevision !== expectedRevision) return errorResponse('The policy was changed by another tab', 409, 'conflict' satisfies SafetyErrorCode, { arm: this.#arm(entry) })
		entry.policy = policy
		entry.policyRevision++
		this.store?.updatePolicy(entry.armId, policy, entry.policyRevision)
		this.#publishArm(entry)
		return Response.json(this.#arm(entry))
	}

	// Responds with the recent transitions of an arm, oldest first, or 404.
	transitions(armId: string): Response {
		const entry = this.#arms.get(armId)
		if (!entry) return errorResponse('This observatory is not armed', 404, 'notFound' satisfies SafetyErrorCode)
		return Response.json({ transitions: entry.transitions })
	}

	// Returns why an arm refuses an action on the dome it guards, or undefined when nothing refuses it: opening its
	// shutter, or unparking a declared roll-off roof, while the state of any arm guarding it is not safe. Closing is never
	// refused, and nothing is refused for a device no arm guards; the mechanical rule of a roll-off roof is the interlocks'
	// own, armed or not. The guarded dome is matched by its device, or by the equipment both sides resolve to or claim, so
	// the same dome reached through another connection is refused too.
	refuses(connectionId: string, deviceId: string, action: SafetyAction): string | undefined {
		if (action === 'unparkMount') return undefined
		const claimed = this.#claimedDome(connectionId, deviceId)

		for (const entry of this.#arms.values()) {
			const dome = entry.devices.dome
			if (!dome || !(sameDevice(dome, { connectionId, deviceId }) || (claimed !== undefined && claimed === this.#claimedDome(dome.connectionId, dome.deviceId)))) continue
			const opening = action === 'openShutter' || (action === 'unparkDome' && this.enclosures.roofOf(connectionId, deviceId) !== undefined)
			if (opening && entry.memory.state !== 'safe') return 'The observatory reads unsafe: the enclosure stays closed until it is safe again'
		}

		return undefined
	}

	// Returns the equipment a dome of an open connection resolves to or claims, or undefined.
	#claimedDome(connectionId: string, deviceId: string): string | undefined {
		const dome = findDevice(this, connectionId, 'dome', deviceId)
		return dome && this.enclosures.equipment.claimedEquipmentOf(dome, connectionId)
	}
	// Observes the events of the process: the readings of a source and its connection state evaluate every arm watching
	// it, and a connection closed on request disarms the arms that guard or read a device of it, while a lost one
	// evaluates them. A device or connection that comes back, or a device that resolves to equipment, restores the arms
	// waiting for it and runs again the steps of a shutdown that waited for it. A source that goes stale reports nothing;
	// the tick catches it.
	consume(event: ServerEvent) {
		switch (event.type) {
			case 'safetyMonitor:updated':
			case 'weather:updated':
				this.#evaluateWatching(event.state.connectionId, event.state.id)
				break
			case 'device:updated':
			case 'device:removed':
				this.#evaluateWatching(event.connectionId, event.id)
				if (event.type === 'device:updated') this.#retryReturned()
				break
			case 'device:added':
			case 'connection:open':
			case 'equipment:resolved':
				this.#restoreAll()
				this.#retryReturned()
				break
			case 'connection:close':
				for (const entry of Array.from(this.#arms.values())) {
					if (!involves(entry, event.id)) continue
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

	// Stops the evaluations and forgets every arm, which the store keeps for the next start; a shutdown in progress
	// completes on its own.
	[Symbol.dispose]() {
		clearInterval(this.#timer)
		this.#timer = undefined
		this.#arms.clear()
		this.#restoring.clear()
	}

	// Evaluates every arm, so the delays elapse and stale sources are caught without events.
	#tick() {
		const now = Date.now()
		for (const entry of this.#arms.values()) this.#evaluate(entry, now)
		this.#restoreAll(now)
	}

	// Stops the timer once nothing is armed or restoring.
	#stopTimer() {
		if (this.#arms.size > 0 || this.#restoring.size > 0) return
		clearInterval(this.#timer)
		this.#timer = undefined
	}

	// Tries to restore every arm waiting for its devices.
	#restoreAll(now: number = Date.now()) {
		for (const entry of Array.from(this.#restoring.values())) this.#restoreArm(entry, now)
	}

	// Arms a restored arm once its anchor and the devices its policy commands are present: each device and source by the
	// interface its equipment has now, a guarded camera the policy does not command only when present, and a source not
	// present by its equipment alone, reading unavailable, so unsafe, until it appears. Otherwise publishes what it waits
	// for when that changed, and reports it unprotected once, after the restore window.
	#restoreArm(entry: RestoringEntry, now: number) {
		const { stored } = entry
		const { equipment } = this.enclosures
		const present = (id: string | undefined, type: ManagedDeviceType) => (id === undefined ? undefined : equipment.presentInterface(id, type))
		const anchor = present(stored.anchorEquipmentId, stored.anchorType)
		const { policy, devices } = stored
		const dome = present(devices.dome, 'dome')
		const cover = present(devices.cover, 'cover')
		const mount = present(devices.mount, 'mount')
		const cameras = devices.cameras.map((id) => present(id, 'camera'))
		const name = (id: string) => equipment.equipmentName(id) ?? id
		const missing: string[] = []

		if (!anchor) missing.push(name(stored.anchorEquipmentId))
		if (devices.mount !== undefined && policy.parkMount && !mount && devices.mount !== stored.anchorEquipmentId) missing.push(name(devices.mount))
		if (devices.dome !== undefined && (policy.closeEnclosure || policy.parkDome) && !dome && devices.dome !== stored.anchorEquipmentId) missing.push(name(devices.dome))
		if (devices.cover !== undefined && policy.closeCover && !cover) missing.push(name(devices.cover))
		if (policy.warm) for (const [index, id] of devices.cameras.entries()) if (!cameras[index]) missing.push(name(id))

		if (missing.length > 0 || !anchor) {
			const changed = missing.join('\n') !== entry.missing.join('\n')
			entry.missing = missing

			if (!entry.unprotected && now - entry.since >= (this.options.restoreWindow ?? SAFETY_RESTORE_WINDOW)) {
				entry.unprotected = true
				this.publish({ type: 'safety:unprotected', arm: this.#restoringArm(entry) })
			} else if (!changed && entry.since !== now) {
				return
			}

			this.publish({ type: 'safety:restoring', armId: stored.armId, arm: this.#restoringArm(entry) })
			return
		}

		const sources = stored.devices.sources.map(({ equipmentId, type }): SourceEntry => {
			const found = present(equipmentId, type)
			return { type, connectionId: found?.connectionId ?? '', deviceId: found?.deviceId ?? '', equipmentId, reading: 'unavailable', since: now }
		})
		const guarded: SafetyDevices = { ...(mount && { mount }), ...(dome && { dome }), ...(cover && { cover }), cameras: cameras.filter((camera) => camera !== undefined) }
		const armed: ArmEntry = { armId: stored.armId, sources, anchor, anchorType: stored.anchorType, anchorEquipmentId: stored.anchorEquipmentId, devices: guarded, policy, policyRevision: stored.policyRevision, memory: armedSafety(false, now), safe: false, steps: [], transitions: [] }

		this.#restoring.delete(stored.armId)
		this.publish({ type: 'safety:restoring', armId: stored.armId })
		this.#arms.set(armed.armId, armed)
		this.#timer ??= setInterval(() => this.#tick(), this.options.tickInterval)
		this.#publishArm(armed)
		this.#evaluate(armed, now)
	}

	// Returns a restoring arm as published.
	#restoringArm({ stored, since, missing, unprotected }: RestoringEntry): SafetyRestoringArm {
		const { armId, anchorEquipmentId, policy, policyRevision } = stored
		return { armId, anchorEquipmentId, anchorName: this.enclosures.equipment.equipmentName(anchorEquipmentId) ?? anchorEquipmentId, policy, policyRevision, since, missing, unprotected }
	}

	// Evaluates every arm that watches a device of a connection.
	#evaluateWatching(connectionId: string, deviceId: string) {
		for (const entry of this.#arms.values()) {
			if (entry.sources.some((source) => sameDevice(source, { connectionId, deviceId }))) this.#evaluate(entry)
		}
	}

	// Reads the sources of an arm and advances its state; a source that became unavailable or stale is reported, and a
	// new unsafe episode starts its shutdown. The arm is republished only when a reading, the state, an equipment, or the
	// last report of a source changed, never for an age alone.
	#evaluate(entry: ArmEntry, now: number = Date.now()) {
		let changed = false
		const lost: SafetySourceRef[] = []

		for (const source of entry.sources) {
			// A source gone from its connection, or restored while absent, is followed by its equipment.
			if (source.equipmentId !== undefined && !findDevice(this, source.connectionId, source.type, source.deviceId)) {
				const found = this.enclosures.equipment.presentInterface(source.equipmentId, source.type)

				if (found) {
					source.connectionId = found.connectionId
					source.deviceId = found.deviceId
					changed = true
				}
			}

			const { device, facts } = readSource(this, source)
			const reading = readSafetySource(facts)
			// A present source names its equipment as it resolves now; a gone one keeps the last it resolved to.
			const equipmentId = device ? this.enclosures.equipment.equipmentOf(device, source.connectionId) : source.equipmentId
			const reportedAt = facts.staleAfter !== undefined && facts.age !== undefined ? now - facts.age * 1000 : undefined

			if (reading !== source.reading) {
				if ((reading === 'unavailable' || reading === 'stale') && source.reading !== 'unavailable' && source.reading !== 'stale') lost.push(sourceRef(source))
				source.reading = reading
				source.since = now
				changed = true
			}

			if (equipmentId !== source.equipmentId) {
				source.equipmentId = equipmentId
				changed = true
			}

			if ((reportedAt === undefined) !== (source.reportedAt === undefined) || (reportedAt !== undefined && source.reportedAt !== undefined && Math.abs(reportedAt - source.reportedAt) >= REPORT_SHIFT)) {
				source.reportedAt = reportedAt
				changed = true
			}
		}

		const safe = combinedSafe(entry.sources.map((source) => source.reading))
		const anchor = findDevice(this, entry.anchor.connectionId, entry.anchorType, entry.anchor.deviceId)
		const anchorEquipmentId = anchor ? this.enclosures.equipment.equipmentOf(anchor, entry.anchor.connectionId) : entry.anchorEquipmentId
		const { memory, shutdown } = evaluateSafety(entry.memory, safe, entry.policy, now)
		changed ||= memory !== entry.memory || safe !== entry.safe || anchorEquipmentId !== entry.anchorEquipmentId
		const previous = entry.memory.state
		entry.memory = memory
		entry.safe = safe
		entry.anchorEquipmentId = anchorEquipmentId
		if (shutdown) entry.tripped = entry.sources.filter((source) => source.reading !== 'safe').map(sourceRef)

		// Steps waiting for their device wait only during the unsafe episode they belong to.
		if (memory.state !== 'unsafe' && entry.steps.some((step) => step.retry !== undefined)) {
			entry.steps = entry.steps.map(({ retry: _, ...step }) => step)
			changed = true
		}

		for (const source of lost) this.#transition(entry, 'unavailable', { sources: [source] })
		// Only the end of a recovery is safe again: an unsafe reading shorter than the unsafe delay after it changed nothing.
		if (previous === 'recovering' && memory.state === 'safe') this.#transition(entry, 'safe')
		if (changed) this.#publishArm(entry)

		if (shutdown) {
			this.#transition(entry, 'unsafe', { sources: entry.tripped })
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
					// A device a step waited for that came back while the shutdown ran is caught here.
					this.#retryReturned()
				})
		}
	}

	// Shuts the observatory of an arm down, recording each step.
	async #shutdown(entry: ArmEntry, episode: number) {
		const policy = entry.policy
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

		const guarded: GuardedDevice[] = [...(mount ? [{ type: 'mount' as const, device: mount }] : []), ...(dome ? [{ type: 'dome' as const, device: dome }] : []), ...(cover ? [{ type: 'cover' as const, device: cover }] : []), ...cameras.map((device) => ({ type: 'camera' as const, device }))]
		await this.#execute(entry, episode, policy, guarded, steps.keys().drop(1).toArray(), `safety:${entry.armId}:${episode}`, true)
	}

	// Runs again, during the unsafe episode they belong to, the steps of the last shutdown of each arm that waited for a
	// device now present and connected. An arm whose shutdown, or retry, is running is left to it; the next event or tick
	// that finds the device back tries again.
	#retryReturned() {
		for (const entry of this.#arms.values()) {
			if (entry.running || entry.memory.state !== 'unsafe') continue
			const returned = entry.steps.keys().filter((index) => {
				const { retry, device, kind } = entry.steps[index]
				return retry !== undefined && device !== undefined && findDevice(this, device.connectionId, STEP_DEVICE_TYPES[kind], device.deviceId)?.connected === true
			})
			const indices = returned.toArray()
			if (indices.length === 0) continue

			const episode = entry.memory.episode
			const run = this.#retry(entry, episode, indices)
			const running: RunningShutdown = { devices: entry.devices, done: run }
			entry.running = run
			this.#shutdowns.add(running)
			void run
				.catch((error: unknown) => console.error('safety: the retry of a shutdown failed', error))
				.finally(() => {
					this.#shutdowns.delete(running)
					if (entry.running === run) entry.running = undefined
					this.#publishArm(entry)
					// A device that came back while the retry ran waits for the next event, or is caught here.
					this.#retryReturned()
				})
		}
	}

	// Runs again, in the shutdown order, the steps of indices whose device came back, after every shutdown guarding a device
	// in common ended, under a reservation of its own, as the shutdown did; a roof waiting for its mounts runs after them.
	async #retry(entry: ArmEntry, episode: number, indices: readonly number[]) {
		await Promise.allSettled(
			Array.from(
				this.#shutdowns.values().filter((running) => running.done !== entry.running && sharesDevice(running.devices, entry.devices)),
				(running) => running.done,
			),
		)
		const retried = indices.map((index) => entry.steps[index])
		this.#transition(entry, 'retried', { steps: retried }, episode)
		entry.steps = entry.steps.map((step, index) => (indices.includes(index) ? { kind: step.kind, ...(step.device && { device: step.device }), state: 'pending' } : step))
		this.#publishArm(entry)

		const guarded = retried.flatMap(({ kind, device }): GuardedDevice[] => (device ? [{ type: STEP_DEVICE_TYPES[kind], device }] : []))
		const unique = guarded.filter((candidate, at) => guarded.findIndex((other) => sameDevice(other.device, candidate.device)) === at)
		await this.#execute(entry, episode, entry.policy, unique, indices, `safety:${entry.armId}:${episode}:retry:${Bun.randomUUIDv7()}`, false, true)
	}

	// Takes the guarded devices back from whatever holds them, holds the free ones under a reservation of ownerId, and runs
	// the steps of indices in order, each awaited once its device came to rest; then reports the shutdown completed or
	// incomplete. With withPreempt, the first step of the shutdown records the preemption. With retrying, a step that still
	// cannot run while its device is connected is final, so it never runs again in a loop.
	async #execute(entry: ArmEntry, episode: number, policy: SafetyPolicy, guarded: readonly GuardedDevice[], indices: readonly number[], ownerId: string, withPreempt: boolean, retrying: boolean = false) {
		// Records the outcome of a step and publishes it.
		const mark = (index: number, outcome: StepOutcome) => {
			const { state, reason } = outcome
			const device = entry.steps[index].device
			const back = retrying && device !== undefined && findDevice(this, device.connectionId, STEP_DEVICE_TYPES[entry.steps[index].kind], device.deviceId)?.connected === true
			const retry = outcome.retry === true && !back
			entry.steps = entry.steps.map((step, at) => (at === index ? { kind: step.kind, ...(step.device && { device: step.device }), state, ...(reason !== undefined && { reason }), ...(retry && { retry: 'onReturn' as const }) } : step))
			this.#publishArm(entry)
		}

		if (withPreempt) mark(0, { state: 'running' })
		const held = await this.#preempt(guarded)
		if (withPreempt) mark(0, held.length === 0 ? { state: 'done' } : { state: 'failed', reason: `Still held by another operation: ${held.join(', ')}` })

		const owner = { id: ownerId, kind: SAFETY_OWNER_KIND }
		// Every guarded device nothing holds is reserved, also one still moving, which its step waits for; why each other one
		// was left out is recorded now, by device id, since it may reconnect or be freed before its step.
		const free: Device[] = []
		const left = new Map<string, LeftOut>()

		for (const { type, device } of guarded) {
			const found = findDevice(this, device.connectionId, type, device.deviceId)
			const why = this.#leftOut(type, found)
			if (why) left.set(deviceKeyOf(device), why)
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
			for (const index of indices) {
				const step = entry.steps[index]
				const device = step.device!

				if (!invocation) {
					mark(index, { state: 'failed', reason: 'The devices could not be reserved' })
					continue
				}

				const found = free.find((candidate) => candidate.id === device.deviceId && this.devices.connectionOf(candidate) === device.connectionId)

				if (!found) {
					mark(index, left.get(deviceKeyOf(device)) ?? { state: 'failed', reason: 'The device could not be reserved' })
					continue
				}

				mark(index, { state: 'running' })

				if (!(await this.#rest(found, invocation))) {
					mark(index, found.connected ? { state: 'failed', reason: `The ${STEP_DEVICE_TYPES[step.kind]} did not come to rest` } : { state: 'skipped', reason: `The ${STEP_DEVICE_TYPES[step.kind]} is disconnected`, retry: true })
					continue
				}

				mark(index, await this.#run(step.kind, device, policy, invocation, token(step.kind, device.deviceId)))
			}
		} finally {
			reservation?.release()
		}

		// The outcome belongs to the episode this shutdown serves, even when a later one started meanwhile.
		const incomplete = entry.steps.filter((step) => step.state === 'failed' || step.state === 'skipped')
		this.#transition(entry, incomplete.length === 0 ? 'completed' : 'incomplete', incomplete.length === 0 ? {} : { steps: incomplete }, episode)
	}

	// Returns why a guarded device of a type, as found now, is left out of the shutdown's reservation, or undefined when it
	// is free to reserve: absent or disconnected, which skips its steps until the device comes back (the hardware may still
	// be open, so the shutdown stays incomplete), or held by an operation or a reservation, which fails them.
	#leftOut(type: ManagedDeviceType, device: Device | undefined): LeftOut | undefined {
		if (!device) return { state: 'skipped', reason: `The ${type} is not present`, retry: true }
		if (!device.connected) return { state: 'skipped', reason: `The ${type} is disconnected`, retry: true }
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
	async #run(kind: SafetyStepKind, device: OperationDevice, policy: SafetyPolicy, invocation: ToolInvocation, token: string): Promise<StepOutcome> {
		const { connectionId, deviceId } = device
		const { mounts, domes, covers, cooling } = this.commands

		switch (kind) {
			case 'stopTracking': {
				const mount = findDevice(this, connectionId, 'mount', deviceId)
				if (!mount?.connected) return { state: 'skipped', reason: 'The mount is disconnected', retry: true }
				if (!mount.tracking || !mount.canTracking) return { state: 'unneeded', reason: 'The mount was not tracking' }
				return settled(await mounts.applyTracking(connectionId, deviceId, { enabled: false }, invocation))
			}
			case 'parkMount': {
				const mount = findDevice(this, connectionId, 'mount', deviceId)
				if (!mount?.connected) return { state: 'skipped', reason: 'The mount is disconnected', retry: true }
				if (mount.parked) return { state: 'done' }
				return await finished(mounts.admitPark(connectionId, deviceId, { token }, invocation))
			}
			case 'closeCover': {
				const cover = findDevice(this, connectionId, 'cover', deviceId)
				if (!cover?.connected) return { state: 'skipped', reason: 'The cover is disconnected', retry: true }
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
				if (!dome?.connected) return { state: 'skipped', reason: 'The dome is disconnected', retry: true }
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
				if (!dome?.connected) return { state: 'skipped', reason: 'The dome is disconnected', retry: true }
				if (dome.parked) return { state: 'done' }
				if (!dome.canPark) return { state: 'unneeded', reason: 'The dome cannot park' }
				return await finished(domes.admitPark(connectionId, deviceId, { token }, invocation))
			}
			case 'warmCamera': {
				const camera = findDevice(this, connectionId, 'camera', deviceId)
				if (!camera?.connected) return { state: 'skipped', reason: 'The camera is disconnected', retry: true }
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
	async #preempt(guarded: readonly GuardedDevice[]): Promise<string[]> {
		const devices = guarded.flatMap(({ type, device }) => findDevice(this, device.connectionId, type, device.deviceId) ?? [])
		const guards = (device: OperationDevice | undefined) => device !== undefined && guarded.some((entry) => sameDevice(entry.device, device))
		const { guiding } = this.commands
		const deadline = performance.now() + this.options.preemptTimeout

		for (const session of guiding.snapshot().sessions) {
			const touches = guards(session.camera) || guards(session.mount)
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

	// Records a transition of an arm in an episode, the arm's current one by default, with the sources and steps involved,
	// and publishes it.
	#transition(entry: ArmEntry, kind: SafetyTransitionKind, { sources, steps }: { readonly sources?: readonly SafetySourceRef[]; readonly steps?: readonly SafetyStep[] } = {}, episode: number = entry.memory.episode) {
		const transition: SafetyTransition = { transitionId: Bun.randomUUIDv7(), armId: entry.armId, connectionId: entry.anchor.connectionId, anchor: entry.anchor, kind, episode, at: Date.now(), ...(sources && { sources }), ...(steps && { steps }) }
		entry.transitions.push(transition)
		if (entry.transitions.length > TRANSITION_HISTORY) entry.transitions.shift()
		this.publish({ type: 'safety:transition', transition })
	}

	// Forgets an arm, here and in the store, and publishes its removal; the timer stops with the last one.
	#remove(entry: ArmEntry) {
		if (this.#arms.get(entry.armId) !== entry) return
		this.#arms.delete(entry.armId)
		this.store?.remove(entry.armId)
		this.#stopTimer()
		this.publish({ type: 'safety:updated', armId: entry.armId, connectionId: entry.anchor.connectionId })
	}

	// Publishes the state of an arm, when it is still armed.
	#publishArm(entry: ArmEntry) {
		if (this.#arms.get(entry.armId) !== entry) return
		this.publish({ type: 'safety:updated', armId: entry.armId, connectionId: entry.anchor.connectionId, arm: this.#arm(entry) })
	}

	// Returns an arm as published.
	#arm(entry: ArmEntry): SafetyArm {
		const { armId, anchor, anchorEquipmentId, devices, policy, policyRevision, safe, memory, tripped, steps, running } = entry
		const sources = entry.sources.map(({ type, connectionId, deviceId, equipmentId, reading, since, reportedAt }): SafetySource => ({ type, connectionId, deviceId, ...(equipmentId !== undefined && { equipmentId }), reading, since, ...(reportedAt !== undefined && { reportedAt }) }))
		return { armId, connectionId: anchor.connectionId, sources, anchor, ...(anchorEquipmentId !== undefined && { anchorEquipmentId }), devices, policy, policyRevision, safe, state: memory.state, since: memory.since, episode: memory.episode, ...(tripped && { tripped }), shuttingDown: running !== undefined, steps }
	}
}

// Codes of a refusal that mean the device was gone, which a step waits to come back from.
const GONE_CODES: ReadonlySet<string> = new Set(['notFound', 'disconnected', 'connectionLost'])

// Returns the outcome of an immediate command.
function settled(settlement: CommandSettlement): StepOutcome {
	return settlement.ok ? { state: 'done' } : { state: 'failed', reason: settlement.error, ...(GONE_CODES.has(settlement.code) && { retry: true }) }
}

// Resolves the outcome of an admitted command once its operation ended; an operation that ended because its device
// disconnected or was removed waits for it to come back.
async function finished(admitted: CommandAdmission): Promise<StepOutcome> {
	if (!admitted.ok) return { state: 'failed', reason: admitted.error, ...(GONE_CODES.has(admitted.code) && { retry: true }) }
	const record = await admitted.admission.finished
	return record.state === 'succeeded' ? { state: 'done' } : { state: 'failed', reason: reasonOf(record), ...((record.reason === 'disconnected' || record.reason === 'removed') && { retry: true }) }
}

// Routes of Safety.
export function createSafetyRoutes(safety: SafetyService) {
	return {
		'/api/safety': {
			// Every armed observatory; their changes arrive as safety:updated events.
			GET: () => Response.json(safety.snapshot()),
		},
		'/api/safety/arms': {
			// Arms an observatory with its sources, the devices it guards, and its policy, each on its own connection
			// (SafetyArmRequest).
			POST: async (req) => safety.arm((await req.json()) as SafetyArmRequest),
		},
		'/api/safety/arms/:armId/disarm': {
			// Disarms an observatory; idempotent, commands nothing.
			POST: (req) => safety.disarm(req.params.armId),
		},
		'/api/safety/arms/:armId/policy': {
			// Replaces the policy of an arm, 409 conflict when it changed meanwhile.
			PATCH: async (req) => safety.updatePolicy(req.params.armId, (await req.json()) as SafetyPolicyRequest),
		},
		'/api/safety/arms/:armId/transitions': {
			// Recent transitions of an arm, oldest first, kept in memory only.
			GET: (req) => safety.transitions(req.params.armId),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
