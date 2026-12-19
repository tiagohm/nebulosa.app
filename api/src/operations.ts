import type { Device } from 'nebulosa/src/devices/indi/device'
import { DeviceLifecycle } from 'nebulosa/src/devices/orchestration/device.lifecycle'
import { failedOperationResult, OperationCoordinator, type OperationFailureReason, type OperationResult, type OperationScope } from 'nebulosa/src/devices/orchestration/operation'
import { ResourceArbiter, type ResourceKey, type ResourceReservation, type ResourceReservationOwner, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { DeviceRegistry } from './devices'

// Device operations of the whole server process. One resource arbiter grants each physical device to one
// operation at a time, whichever service (the device commands, the camera captures, and the camera operations
// such as Auto Focus, TPPA, and Guiding) or browser tab starts it, and one lifecycle bridge cancels an operation
// when a device it holds disconnects or disappears. Operations are owned here, never by a request or a tab:
// the running ones are listed for any tab that (re)connects, and every start and end is published as an
// operation:updated event naming the exact connection and device ids involved, never a role. An operation
// started for a command token is remembered by it, so a repeated request never commands a device twice.
// A caller inside the process (a service composing tools) can run a tool under a reservation of the arbiter, passed
// as a ToolInvocation: the tool then admits only the devices that reservation holds and runs under its scope, while
// every other operation stays refused on them; and it can await the end of the exact operation it admitted. A safety
// command can revoke such a reservation from outside, its holder idle or not, and with it every reservation that lent it
// devices; a holder asking to be told learns it was revoked.

// Kind of operation, prefixed by the service that runs it.
export type OperationKind =
	| 'mount.slew'
	| 'mount.goto'
	| 'mount.flip'
	| 'mount.park'
	| 'mount.unpark'
	| 'mount.home'
	| 'mount.findHome'
	| 'mount.nudge'
	| 'mount.remoteMove'
	| 'guideOutput.pulse'
	| 'focuser.move'
	| 'wheel.move'
	| 'rotator.move'
	| 'rotator.home'
	| 'cover.open'
	| 'cover.close'
	| 'dome.slew'
	| 'dome.home'
	| 'dome.park'
	| 'dome.unpark'
	| 'dome.shutter'
	| 'dome.move'
	| 'dome.slaving'
	| 'camera.capture'
	| 'camera.cool'
	| 'camera.warm'
	| 'mount.meridianFlipExecutor'
	| 'focuser.autofocus'
	| 'focuser.offsetCalibration'
	| 'focuser.temperatureCompensation'
	| 'mount.tppa'
	| 'camera.ipolar'
	| 'mount.pointingModel'
	| 'mount.pointingVerification'
	| 'mount.targetCentering'
	| 'mount.darv'
	| 'camera.flatWizard'
	| 'camera.matchedFlats'
	| 'camera.darkLibraryWizard'
	| 'camera.sensorCharacterization'
	| 'camera.guiding'
	| 'guideOutput.guiding'
	| 'indi.propertyWrite'

// Life stage of an operation.
export type OperationState = 'running' | 'succeeded' | 'failed'

// Physical device an operation holds.
export interface OperationDevice {
	// Id of the open connection that provides the device.
	readonly connectionId: string
	// Exact id of the device.
	readonly deviceId: string
}

// Progress of a running operation made of several physical steps, such as the waypoints of a backlash
// compensated focuser move.
export interface OperationProgress {
	// Step in execution, 1-based.
	readonly step: number
	// Number of steps of the operation, >= 1.
	readonly steps: number
	// What the step does, meant for people, such as "Moving to 1100".
	readonly message: string
}

// Reports the progress of the operation it was given to, or, with undefined, that the step it reported is over and the
// operation runs without one.
export type OperationProgressReporter = (progress: OperationProgress | undefined) => void

// Operation as published to clients.
export interface OperationRecord {
	// Id of the operation.
	readonly operationId: string
	// Kind of operation.
	readonly kind: OperationKind
	// Devices the operation holds.
	readonly devices: readonly OperationDevice[]
	// Life stage.
	readonly state: OperationState
	// Why the operation failed; present only when state is failed.
	readonly reason?: OperationFailureReason
	// Human-readable detail of the failure, when there is one.
	readonly error?: string
	// Instant the operation started, Unix milliseconds (UTC).
	readonly startedAt: number
	// Latest progress reported while running; absent before the first report, once cleared, and from a finished record.
	readonly progress?: OperationProgress
}

// Authorization under which a caller inside the process runs a tool: a reservation of the registry's arbiter that
// holds every device the tool commands. Never serialized: it exists only in process memory, never in a request,
// an event, or the database. A tool run without one is a manual operation, granted only devices nobody holds.
export interface ToolInvocation {
	// Reservation the tool runs inside, holding each device it commands.
	readonly reservation: ResourceReservation
}

// Operation a command started, as its caller holds it.
export interface OperationAdmission {
	// Running record of the operation, published before its work started.
	readonly record: OperationRecord
	// Final record of the operation, succeeded or failed, once its result settled; never rejects.
	readonly finished: Promise<OperationRecord>
	// Whether the token had already started the operation, which this request did not start again.
	readonly repeated: boolean
}

// Notification published when an operation starts, progresses, or ends.
export type OperationEvent = { readonly type: 'operation:updated'; readonly operation: OperationRecord }

// Receiver of operation events.
export type OperationListener = (event: OperationEvent) => void

// Command tokens remembered so a repeated request is answered with its first operation; older ones are
// forgotten. A request is never repeated after more than a few others, so the most recent are enough.
const MAX_TOKENS = 256

// Resolves the result of an operation of the coordinator, which rejects when its executor threw, as a failure
// (commandFailed, with the message of the error) instead, so a service that follows the end of its operation to end its
// session and free its devices always sees it. Never rejects.
export function settledResult<T>(result: Promise<OperationResult<T>>): Promise<OperationResult<T>> {
	return result.catch((error: unknown) => failedOperationResult('commandFailed', Error.isError(error) ? error.message : String(error)))
}

// Resolves once promise settles or once timeout milliseconds passed, whichever comes first, so work that never ends cannot
// hold its caller; a rejection is reported with failure, what could not be done, meant for people. Never rejects.
export async function within(promise: Promise<unknown>, timeout: number, failure: string) {
	const { promise: timedOut, resolve } = Promise.withResolvers<void>()
	const timer = setTimeout(resolve, Math.max(0, timeout))

	try {
		await Promise.race([promise.catch((error: unknown) => console.error(failure, error)), timedOut])
	} finally {
		clearTimeout(timer)
	}
}

// Devices one reservation lent another (see OperationRegistry.lend), until they are given back.
interface ReservationLoan {
	// Reservation the devices belong to, which takes them back.
	readonly lender: ResourceReservation
	// Reservation holding the devices meanwhile.
	readonly borrower: ResourceReservation
	// Capability keys of the lent devices.
	readonly keys: readonly ResourceKey[]
}

// Answer of giving lent devices back: returned once the lender holds them again, or once it was released by its holder and
// has nothing left to take back; revoked once a revocation took the lender, which then holds nothing and refuses its
// holder; busy while an operation of the borrower, or one that took them once the borrower was released, still holds one.
export type ResourceLoanReturn = 'returned' | 'revoked' | 'busy'

// Devices a reservation lent another, as the lender holds the loan.
export interface ResourceLoan {
	// Moves the lent devices back to the lender at once, from the borrower while it lives, else by reserving them again
	// once the borrower was released, and answers how it went (see ResourceLoanReturn). Busy may be asked again later.
	readonly return: () => ResourceLoanReturn
}

// Whether a reservation was not released yet: extending one by nothing is refused only once it was released.
function live(reservation: ResourceReservation) {
	return reservation.extend([]).ok
}

// Process-wide registry of device operations.
export class OperationRegistry implements Disposable {
	// Arbiter granting each physical device to one operation at a time.
	readonly arbiter = new ResourceArbiter()
	// Coordinator every service starts its operations with.
	readonly coordinator = new OperationCoordinator(this.arbiter)
	// Bridge making devices available only while connected and cancelling operations on disconnect.
	readonly #lifecycle = new DeviceLifecycle(this.arbiter, this.coordinator)
	// Operations still running, by id.
	readonly #running = new Map<string, OperationRecord>()
	// Admission of the operation each recent command token started, oldest first (see MAX_TOKENS).
	readonly #tokens = new Map<string, OperationAdmission>()
	// Stops the lifecycle bridge following the registry's devices.
	readonly #unobserve: VoidFunction
	// Work services run once operations of theirs ended (see follow), until it settles.
	readonly #following = new Set<Promise<void>>()
	// Devices lent between reservations and not given back yet (see lend).
	readonly #loans = new Set<ReservationLoan>()
	// What tells the holders of a reservation that a revocation took it, by reservation owner (see whenRevoked): the holder of
	// the reservation and each tool it composes that asked to be told.
	readonly #revocations = new Map<ResourceReservationOwner, Set<VoidFunction>>()
	// Reservations a revocation took, so a loan they lent answers revoked (see lend).
	readonly #revoked = new WeakSet<ResourceReservation>()

	// Creates the registry over the devices of every open connection; listener receives every operation
	// event synchronously.
	constructor(
		devices: DeviceRegistry,
		readonly listener: OperationListener,
	) {
		this.#unobserve = devices.observe(this.#lifecycle)
	}

	// Returns the operations still running, in start order.
	running(): OperationRecord[] {
		return Array.from(this.#running.values())
	}

	// Whether a device can be granted to a new operation now: connected, at rest, and held by none.
	available(device: Device) {
		return this.arbiter.availability(resourceKey(device)) === 'available'
	}

	// Whether a tool can be granted a device now: without an invocation, when the device is connected, at rest, and
	// held by none (available); with one, when the device is reserved by the invocation's reservation and no operation
	// holds it, so a tool never takes a device outside the reservation it was given.
	admits(device: Device, invocation?: ToolInvocation) {
		if (!invocation) return this.available(device)
		return this.arbiter.availability(resourceKey(device)) === 'reserved' && this.reserves(device, invocation)
	}

	// Whether the reservation of an invocation holds a device, whatever operation of it holds the device now.
	reserves(device: Device, invocation: ToolInvocation) {
		return this.arbiter.reservationOwnerOf(resourceKey(device)) === invocation.reservation.token.owner
	}

	// Scope a tool starts its operations with: the process coordinator for a manual operation, or the scope of the
	// invocation's reservation, whose operations acquire the devices it holds.
	scope(invocation?: ToolInvocation): OperationScope {
		return invocation ? this.coordinator.reservedScope(invocation.reservation) : this.coordinator
	}

	// Returns the running record of the operation a command token started, while the token is remembered.
	started(token: string): OperationRecord | undefined {
		return this.#tokens.get(token)?.record
	}

	// Returns the admission of the operation a command token started, marked repeated, while the token is remembered.
	repeated(token: string): OperationAdmission | undefined {
		const known = this.#tokens.get(token)
		return known && { ...known, repeated: true }
	}

	// Starts and tracks the operation of a command identified by a token the client generated for one
	// request, so a request repeated after a lost response, a retry, or a double submission never commands
	// the device twice: a token already seen returns the admission of its operation, marked repeated, without
	// calling start. start is called once the operation is published as running, and receives a reporter
	// publishing the progress of the operation while it runs, from its first synchronous step on.
	admit(kind: OperationKind, devices: readonly OperationDevice[], token: string, start: (report: OperationProgressReporter) => Promise<OperationResult<unknown>>): OperationAdmission {
		const known = this.repeated(token)
		if (known) return known

		const operationId = Bun.randomUUIDv7()
		const admission = this.#track(operationId, kind, devices, () => start((progress) => this.#progress(operationId, progress)))
		this.#tokens.set(token, admission)
		if (this.#tokens.size > MAX_TOKENS) this.#tokens.delete(this.#tokens.keys().next().value!)
		return admission
	}

	// Starts the operation of a command identified by a token, as admit does, and returns its running record.
	run(kind: OperationKind, devices: readonly OperationDevice[], token: string, start: (report: OperationProgressReporter) => Promise<OperationResult<unknown>>): OperationRecord {
		return this.admit(kind, devices, token, start).record
	}

	// Publishes an operation of a kind holding devices as running, and as succeeded or failed once its
	// result settles; a rejected result fails as settledResult does. Returns the running record, whose
	// id names the operation in every later event.
	track(kind: OperationKind, devices: readonly OperationDevice[], result: Promise<OperationResult<unknown>>): OperationRecord {
		return this.#track(Bun.randomUUIDv7(), kind, devices, () => result).record
	}

	// Publishes the operation operationId as running, then starts it with start, and publishes it as finished once the
	// result settles; a start that throws or rejects fails it as settledResult does. Returns its admission, not repeated.
	#track(operationId: string, kind: OperationKind, devices: readonly OperationDevice[], start: () => Promise<OperationResult<unknown>>): OperationAdmission {
		const record: OperationRecord = { operationId, kind, devices, state: 'running', startedAt: Date.now() }
		this.#running.set(record.operationId, record)
		this.listener({ type: 'operation:updated', operation: record })

		const finished = settledResult(Promise.try(start)).then((outcome) => this.#finish(outcome.ok ? { ...record, state: 'succeeded' } : { ...record, state: 'failed', reason: outcome.reason, error: outcome.error }))

		return { record, finished, repeated: false }
	}

	// Publishes the progress of a running operation, or clears it with undefined; ignored once it finished, and a clear of
	// an operation without progress publishes nothing.
	#progress(operationId: string, progress: OperationProgress | undefined) {
		const record = this.#running.get(operationId)
		if (!record || (progress === undefined && record.progress === undefined)) return
		const { progress: _, ...rest } = record
		const updated: OperationRecord = progress === undefined ? rest : { ...rest, progress }
		this.#running.set(operationId, updated)
		this.listener({ type: 'operation:updated', operation: updated })
	}

	// Forgets a finished operation, publishes its final record, and returns it.
	#finish(record: OperationRecord) {
		this.#running.delete(record.operationId)
		this.listener({ type: 'operation:updated', operation: record })
		return record
	}

	// Follows work a service runs once an operation of its own ended, through commands of its own: a session restoring what
	// it changed (a slew rate, the tracking, a light, a focuser position) or recording how it ended, so stop waits for it as
	// for the operations. A failure of the work is reported, never thrown, since it belongs to no request. Returns a
	// promise of its end that never rejects.
	follow(work: Promise<unknown>): Promise<void> {
		const followed: Promise<void> = work
			.then(
				() => undefined,
				(error: unknown) => console.error('The end of an operation could not be completed', error),
			)
			.finally(() => this.#following.delete(followed))
		this.#following.add(followed)
		return followed
	}

	// Lends devices of the live reservation lender, which no operation holds now, to the live reservation borrower at once,
	// so no instant leaves them available: a session paused for a tool lends what it reserved for its own steps. keys are
	// the capability keys of the devices. Returns the loan, or undefined, having moved nothing, when one cannot move. A
	// revocation of the borrower revokes the lender with it (see revoke).
	lend(lender: ResourceReservation, borrower: ResourceReservation, keys: readonly ResourceKey[]): ResourceLoan | undefined {
		if (!this.arbiter.transfer(lender, borrower, keys).ok) return undefined

		// A loan of a released reservation is over, whether it was given back or not.
		for (const loan of this.#loans) if (!live(loan.lender) || !live(loan.borrower)) this.#loans.delete(loan)

		const loan: ReservationLoan = { lender, borrower, keys }
		this.#loans.add(loan)

		return {
			return: () => {
				const answer: ResourceLoanReturn = !live(lender) ? (this.#revoked.has(lender) ? 'revoked' : 'returned') : (live(borrower) ? this.arbiter.transfer(borrower, lender, keys) : lender.extend(keys.map((key) => ({ key })))).ok ? 'returned' : 'busy'
				if (answer !== 'busy') this.#loans.delete(loan)
				return answer
			},
		}
	}

	// Calls revoked, once and synchronously, when a revocation takes the reservation (see revoke), before the operations
	// started inside it are cancelled, so a run between two of its steps ends instead of starting the next. Several callers
	// may ask for one reservation, such as its holder and a tool it composes, and each is told, in the order they asked.
	// Returns what removes this one, for its caller to call once it no longer needs to know. Kept in process memory only.
	whenRevoked(reservation: ResourceReservation, revoked: VoidFunction): VoidFunction {
		const owner = reservation.token.owner
		const listeners = this.#revocations.get(owner) ?? new Set<VoidFunction>()
		this.#revocations.set(owner, listeners)
		// Wrapped, so the same function asked for twice is told twice and removed once per call.
		const listener = () => revoked()
		listeners.add(listener)

		return () => {
			listeners.delete(listener)
			if (listeners.size === 0 && this.#revocations.get(owner) === listeners) this.#revocations.delete(owner)
		}
	}

	// Takes a device back from the reservation holding it, as a safety command does: tells its holder when it asked to be
	// told (see whenRevoked), cancels every operation started inside that reservation, releases the reservation at once, so
	// a holder idle between two of its steps (a sequence waiting for its next target, a capture between two dithers) gives
	// its devices up too, and resolves once the cancelled operations finished their cleanups. A device an operation still
	// holds while it stops stays held by it until then, while the others are free at once, so a slow cleanup of one device
	// (a frame still downloading) never keeps the others from the caller; everything the holder asks under the reservation
	// afterwards is refused. The reservations that lent it devices (see lend) are revoked with it, since they would
	// otherwise take back as their own what was revoked. Resolves at once when no reservation holds the device.
	async revoke(device: Device) {
		const owner = this.arbiter.reservationOwnerOf(resourceKey(device))
		if (!owner) return

		// Reserving nothing for the owner of a live reservation answers that same reservation, whose handle releases it.
		const reserved = this.arbiter.reserve(owner, [])
		if (!reserved.ok) return

		const loans = this.#loans.values().filter((loan) => loan.borrower === reserved.reservation)
		const revoked = [reserved.reservation, ...loans.map((loan) => loan.lender)]

		for (const { token } of revoked) {
			const listeners = this.#revocations.get(token.owner)
			this.#revocations.delete(token.owner)
			for (const notify of listeners ?? []) notify()
		}

		// Cancelling closes every token for good before its first await, so nothing starts inside the reservations once they
		// are released below.
		const cancelled = Promise.all(revoked.map(({ token }) => this.coordinator.cancelByReservationOwner(token.owner)))
		for (const reservation of revoked) {
			this.#revoked.add(reservation)
			reservation.release()
		}
		await cancelled
	}

	// Cancels every running operation and resolves once each one finished its cleanup, which stops what it commanded (a
	// held motion, a slew, an exposure), and the work services follow after them (see follow) ended, or once timeout
	// milliseconds passed in all, whichever comes first, so a cleanup that never ends cannot hold its caller. Never rejects.
	async stop(timeout: number): Promise<void> {
		const deadline = performance.now() + timeout
		await within(this.coordinator.cancelAll(), timeout, 'The running operations could not be stopped')
		await within(Promise.all(this.#following), deadline - performance.now(), 'The running operations could not be stopped')
	}

	// Cancels every running operation and stops following the devices.
	[Symbol.dispose]() {
		void this.coordinator.cancelAll().catch((error: unknown) => console.error('The running operations could not be stopped', error))
		this.#unobserve()
		this.#lifecycle.dispose()
	}
}

// Routes of the device operations.
export function createOperationRoutes(operations: OperationRegistry) {
	return {
		'/api/operations': {
			// The device operations still running, started by any tab.
			GET: () => Response.json(operations.running()),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
