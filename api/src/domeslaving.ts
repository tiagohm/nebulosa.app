import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import { DomeCommander } from 'nebulosa/src/devices/commanders/dome'
import type { Camera, Dome, Mount } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type FailedOperationResult, type OperationContext, type OperationHandle, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { deg } from 'nebulosa/src/math/units/angle'
import { type ClientResolver, type CommandRefusal, findDevice, refusal, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import { type DomeSlavingGeometry, domeError, domeMoveRequired, domeReady, slitTarget } from './domeslaving.policy'
import type { OperationDevice, OperationRegistry, ToolInvocation } from './operations'
import type { ServerEvent } from './websocket'

// Dome slaving by Nebulosa: a long-lived, process-wide service that turns a dome so its slit stays on the telescope of a
// German equatorial mount, from where the mount points, the side of its pier, the site it reports, and the geometry of the
// Dome geometry relation of the Equipment Setup. It is enabled explicitly per dome, with the mount it follows and the
// cameras it gates, and nothing re-enables it after a restart.
//
// While it follows, one operation holds the dome: manual commands find it busy, and the moves of the slaving run inside
// that operation. Stop on the dome, a cancellation of the operation, Safety's shutdown taking the dome back, a disconnection,
// or a removal end the slaving, as disabling it does. The dome moves only while none of its cameras exposes, so a frame is
// never taken through a moving slit, and every frame of those cameras, whatever tool takes it, waits first until the dome is
// within the tolerance of where the slit has to be (the dome-ready gate, registered on the capturer of the captures). A
// mount that is parked, disconnected, or reports no site leaves the dome where it is.
//
// A caller inside the process, such as a sequence that holds the dome for the whole night, can admit it under its
// reservation instead: the operation that holds the dome then runs inside that reservation, and the slaving ends
// (released) once the reservation no longer holds the dome, since releasing a reservation leaves its operations running;
// it checks for that every release poll, so the dome is free again soon after the reservation. rootOf names the root a drain
// of that reservation preserves, so the dome keeps following through a pause of the caller's other work.
// Angles are radians unless said otherwise; instants are Unix milliseconds.

// Body of POST /api/connections/:id/domes/:deviceId/slaving/enable.
export interface DomeSlavingEnableRequest {
	// Mount the dome follows, of the same connection as the dome.
	readonly mount: OperationDevice
	// Cameras whose exposures hold the dome still and wait for it: the Main Camera of the Equipment Setup.
	readonly cameras: readonly OperationDevice[]
	// Geometry of the dome around the mount.
	readonly geometry: DomeSlavingGeometry
}

// Where a followed dome stands:
// - ready: still, within the tolerance of where the slit has to be;
// - moving: turning to the slit, or still settling;
// - holding: away from the slit while a gated camera exposes, waiting for the frame to end;
// - waiting: no slit to follow, the mount parked, disconnected, without a site, or looking past the dome.
export type DomeSlavingPhase = 'ready' | 'moving' | 'holding' | 'waiting'

// Dome that Nebulosa turns with a mount, as published.
export interface DomeSlaving {
	// Id of this enabling, which changes each time it is enabled.
	readonly slavingId: string
	readonly connectionId: string
	// Exact id of the dome.
	readonly deviceId: string
	readonly mount: OperationDevice
	readonly cameras: readonly OperationDevice[]
	readonly geometry: DomeSlavingGeometry
	readonly phase: DomeSlavingPhase
	// Azimuth the slit has to be at, in radians north through east; absent while waiting.
	readonly target?: number
	// Signed distance from the dome to the target, in radians, positive eastwards; absent while waiting.
	readonly error?: number
	// Why the last move of the dome failed; absent once one succeeds.
	readonly moveError?: string
	// When it was enabled.
	readonly startedAt: number
}

// Why a slaving ended: disabled on request; stopped by a stop, a cancellation, or Safety; disconnected with its dome;
// released with the reservation it was admitted under.
export type DomeSlavingEndReason = 'disabled' | 'stopped' | 'disconnected' | 'released'

// Outcome of asking for a slaving inside the process: the slaving, or why it was refused, with the status and code its route
// answers.
export type DomeSlavingAdmission = { readonly ok: true; readonly slaving: DomeSlaving } | CommandRefusal<string>

// Events of dome slaving: a slaving changed, or ended (its slaving absent), and the end with its reason.
export type DomeSlavingEvent =
	| { readonly type: 'domeSlaving:updated'; readonly connectionId: string; readonly deviceId: string; readonly slaving?: DomeSlaving }
	| { readonly type: 'domeSlaving:ended'; readonly connectionId: string; readonly deviceId: string; readonly domeName: string; readonly slavingId: string; readonly reason: DomeSlavingEndReason; readonly at: number }

// Snapshot of every followed dome.
export interface DomeSlavingSnapshot {
	readonly slavings: readonly DomeSlaving[]
}

// Timing of the service, in milliseconds.
export interface DomeSlavingOptions {
	// Longest a frame waits for the dome before it fails.
	readonly gateTimeout: number
	// Interval the gate checks the dome at while a frame waits.
	readonly gatePoll: number
	// Longest wait between two checks while the dome holds for an exposure.
	readonly holdPoll: number
	// Interval a slaving admitted under a reservation checks that the reservation still holds the dome, which no event says.
	readonly releasePoll: number
}

// Default timing: a frame waits up to 3 minutes for the dome, checked every quarter second, a held dome checks every
// second whether the exposure ended, and a slaving under a reservation checks it every quarter second.
export const DEFAULT_DOME_SLAVING_OPTIONS: DomeSlavingOptions = { gateTimeout: 180_000, gatePoll: 250, holdPoll: 1000, releasePoll: 250 }

// Followed dome and what the service keeps of it.
interface SlavingEntry {
	readonly slavingId: string
	readonly connectionId: string
	readonly deviceId: string
	// Resource key of the dome, which no other slaving may share.
	readonly key: string
	readonly dome: Dome
	readonly request: DomeSlavingEnableRequest
	readonly startedAt: number
	phase: DomeSlavingPhase
	target?: number
	error?: number
	moveError?: string
	// Operation holding the dome while it follows.
	handle?: OperationHandle<void>
	// Whether it ends because it was disabled.
	disabling: boolean
	// Reservation it was admitted under, which its operation runs inside; absent for one enabled by a person.
	readonly invocation?: ToolInvocation
	// Whether it ends because its reservation no longer holds the dome.
	releasing: boolean
	// Checks that the reservation still holds the dome, for a slaving admitted under one.
	releaseWatch?: ReturnType<typeof setInterval>
	// Wakes the loop before its next check.
	wake?: VoidFunction
	// Last state published, to publish only changes.
	published: string
}

// Dome slaving of every open connection.
export class DomeSlavingService implements Disposable {
	// Followed domes, by resource key of the dome.
	readonly #entries = new Map<string, SlavingEntry>()
	// Commander of the moves of the slavings.
	readonly #commander: DomeCommander

	// Creates the service over the devices of every open connection: operations holds the followed domes, and publish receives
	// every event synchronously.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly publish: (event: DomeSlavingEvent) => void,
		readonly options: DomeSlavingOptions = DEFAULT_DOME_SLAVING_OPTIONS,
	) {
		this.#commander = new DomeCommander(devices.domes)
	}

	// Returns every followed dome.
	snapshot(): DomeSlavingSnapshot {
		return { slavings: Array.from(this.#entries.values(), (entry) => this.#slaving(entry)) }
	}

	// Starts following a mount with a connected dome and responds 200 with DomeSlaving; the same dome through the same ids
	// answers itself. Responds 404 for an unknown dome or mount, 409 disconnected, busy, conflict (the dome followed through
	// another id), or slaved (the driver slaves it), and 422 when the dome cannot turn to an azimuth or the mount reports no
	// site.
	enable(connectionId: string, deviceId: string, request: DomeSlavingEnableRequest, now: number = Date.now()): Response {
		const admitted = this.admit(connectionId, deviceId, request, undefined, now)
		return admitted.ok ? Response.json(admitted.slaving) : refusalResponse(admitted)
	}

	// Starts following a mount with a dome as enable does, under the reservation of invocation when given: the dome must
	// then be held by that reservation and free of any operation (409 busy otherwise), and the operation holding it runs
	// inside the reservation. The same dome through the same ids and the same reservation, or none, answers itself; any
	// other slaving of it is refused with 409 conflict.
	admit(connectionId: string, deviceId: string, request: DomeSlavingEnableRequest, invocation?: ToolInvocation, now: number = Date.now()): DomeSlavingAdmission {
		const resolvedDome = resolveConnected(this, connectionId, 'dome', deviceId, 'Dome')
		if (!resolvedDome.ok) return resolvedDome
		const dome = resolvedDome.device
		const key = resourceKey(dome)
		const current = this.#entries.get(key)

		if (current) {
			// A slaving whose reservation was released is ending and still holds the dome for a moment.
			if (this.#released(current)) return refusal('The dome is busy', 409, 'busy')
			if (current.connectionId === connectionId && current.deviceId === deviceId && current.invocation?.reservation === invocation?.reservation) return { ok: true, slaving: this.#slaving(current) }
			return refusal(current.connectionId === connectionId && current.deviceId === deviceId ? 'This dome already follows a mount; disable it first' : 'This dome already follows a mount through another connection', 409, 'conflict')
		}

		if (!dome.canSetAzimuth) return refusal('The dome cannot turn to an azimuth', 422, 'unsupported')
		if (dome.slaved) return refusal('The driver slaves the dome; switch driver slaving off first', 409, 'slaved')
		const resolvedMount = resolveConnected(this, request.mount.connectionId, 'mount', request.mount.deviceId, 'Mount')
		if (!resolvedMount.ok) return resolvedMount
		if (!located(resolvedMount.device)) return refusal(`${resolvedMount.device.name} reports no site; send the active site to it`, 422, 'unsupported')
		if (!this.operations.admits(dome, invocation)) return refusal('The dome is busy', 409, 'busy')

		const entry: SlavingEntry = { slavingId: Bun.randomUUIDv7(), connectionId, deviceId, key, dome, request: structuredClone(request), startedAt: now, phase: 'waiting', disabling: false, releasing: false, published: '', ...(invocation && { invocation }) }
		this.#entries.set(key, entry)
		const handle = this.operations.scope(invocation).start('dome.slaving', [{ key, device: dome }], (context) => this.#follow(entry, context))
		entry.handle = handle
		this.operations.track('dome.slaving', [{ connectionId, deviceId }], handle.result)
		if (invocation) entry.releaseWatch = setInterval(() => this.#released(entry), this.options.releasePoll)
		void handle.result.then((result) => this.#ended(entry, result))
		this.#publish(entry, true)
		return { ok: true, slaving: this.#slaving(entry) }
	}

	// Stops following a mount with a dome, which stays where it is; responds 204 once it stopped, also when it was not
	// followed.
	async disable(connectionId: string, deviceId: string): Promise<Response> {
		const entry = this.#find(connectionId, deviceId)

		if (entry?.handle) {
			entry.disabling = true
			await entry.handle.cancel()
			await entry.handle.result
		}

		return new Response(null, { status: 204 })
	}

	// Returns the id of the root operation that holds a followed dome, or undefined when Nebulosa does not follow it: the root
	// a caller that admitted the slaving under its reservation preserves when it drains the reservation
	// (drainByReservationOwner), so the dome keeps following through the interruption of the other work.
	rootOf(connectionId: string, deviceId: string): string | undefined {
		return this.#find(connectionId, deviceId)?.handle?.id
	}

	// Returns whether a followed dome is ready for an exposure, or undefined when Nebulosa does not follow it.
	ready(connectionId: string, deviceId: string): boolean | undefined {
		const entry = this.#find(connectionId, deviceId)
		return entry && this.#ready(entry)
	}

	// Waits until a followed dome is ready, waking its loop meanwhile; resolves the failure of a wait past the gate timeout,
	// or undefined once it is ready, no longer followed, or signal aborted.
	async waitReady(connectionId: string, deviceId: string, signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		const entry = this.#find(connectionId, deviceId)
		return entry ? await this.#waitReady([entry], signal) : undefined
	}

	// Dome-ready gate of a frame of camera: waits until every dome that holds for the camera is ready. Resolves the failure of
	// a wait past the gate timeout, or undefined to let the frame go.
	async gate(camera: Camera, signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		const gated = Array.from(this.#entries.values()).filter((entry) => entry.request.cameras.some((device) => findDevice(this, device.connectionId, 'camera', device.deviceId) === camera))
		return gated.length === 0 ? undefined : await this.#waitReady(gated, signal)
	}

	// Observes the events of the process: a report of a followed dome or of the mount it follows wakes its loop, and every
	// change of an operation ends a slaving whose reservation no longer holds its dome, as a run releases it when it ends.
	consume(event: ServerEvent) {
		if (event.type === 'operation:updated') {
			for (const entry of Array.from(this.#entries.values())) this.#released(entry)
			return
		}

		if (event.type !== 'mount:updated' && event.type !== 'dome:updated') return

		for (const entry of this.#entries.values()) {
			const { connectionId, id } = event.state
			const concerned = event.type === 'dome:updated' ? connectionId === entry.connectionId && id === entry.deviceId : connectionId === entry.request.mount.connectionId && id === entry.request.mount.deviceId
			if (concerned) entry.wake?.()
		}
	}

	// Stops following every dome.
	[Symbol.dispose]() {
		for (const entry of this.#entries.values()) {
			entry.disabling = true
			void entry.handle?.cancel()
		}
	}

	// Follows the mount with the dome until the operation holding it is cancelled: works out where the slit has to be,
	// turns the dome there when it is out of the tolerance and no gated camera exposes, and waits for the next report or
	// check.
	async #follow(entry: SlavingEntry, context: OperationContext): Promise<OperationResult<void>> {
		const { signal } = context

		while (!signal.aborted && !this.#released(entry)) {
			const decision = this.#evaluate(entry)
			this.#publish(entry)

			if (decision === 'move' && entry.target !== undefined) {
				entry.phase = 'moving'
				this.#publish(entry)
				const moved = await this.#commander.moveTo(context, entry.dome, entry.target, { arrivalTolerance: deg(entry.request.geometry.tolerance) })
				if (signal.aborted) break
				entry.moveError = moved.ok ? undefined : (moved.error ?? `The dome could not turn (${moved.reason})`)
				this.#evaluate(entry)
				this.#publish(entry)
				if (moved.ok) continue
			}

			await this.#sleep(entry, entry.phase === 'holding' ? this.options.holdPoll : entry.request.geometry.interval * 1000, signal)
		}

		return successfulOperationResult(undefined)
	}

	// Reads where the slit has to be and where the dome stands, records the phase, and returns whether the dome has to move
	// now.
	#evaluate(entry: SlavingEntry): 'move' | 'stay' {
		const target = this.#target(entry)
		const { dome } = entry
		entry.target = target

		if (target === undefined || !dome.connected) {
			entry.error = undefined
			entry.phase = 'waiting'
			return 'stay'
		}

		const azimuth = dome.azimuth.value
		entry.error = domeError(azimuth, target)

		if (domeMoveRequired(azimuth, target, entry.request.geometry)) {
			if (this.#exposing(entry)) {
				entry.phase = 'holding'
				return 'stay'
			}

			return 'move'
		}

		entry.phase = dome.slewing || dome.moving ? 'moving' : 'ready'
		return 'stay'
	}

	// Returns where the slit has to be for the followed mount now, or undefined when there is none to follow.
	#target(entry: SlavingEntry) {
		const { mount } = entry.request
		const followed = findDevice(this, mount.connectionId, 'mount', mount.deviceId)
		if (!followed?.connected || followed.parked || !located(followed)) return undefined
		const { rightAscension, declination } = followed.equatorialCoordinate
		const { latitude, longitude } = followed.geographicCoordinate
		return slitTarget({ rightAscension, declination, latitude, localSiderealTime: localSiderealTime(timeNow(true), longitude), pierSide: followed.pierSide }, entry.request.geometry)
	}

	// Returns whether a gated camera of a slaving exposes now.
	#exposing(entry: SlavingEntry) {
		return entry.request.cameras.some((device) => findDevice(this, device.connectionId, 'camera', device.deviceId)?.exposuring === true)
	}

	// Returns whether a followed dome is ready: no slit to follow, or still within the tolerance of the slit.
	#ready(entry: SlavingEntry) {
		const target = this.#target(entry)
		if (target === undefined) return true
		const { dome } = entry
		return dome.connected && domeReady(dome.azimuth.value, target, dome.slewing || dome.moving, entry.request.geometry)
	}

	// Waits until every slaving is ready or ended, waking their loops so a dome held for the exposure that ended turns now.
	async #waitReady(entries: readonly SlavingEntry[], signal: AbortSignal): Promise<FailedOperationResult | undefined> {
		const deadline = Date.now() + this.options.gateTimeout

		while (!signal.aborted) {
			const pending = entries.filter((entry) => this.#entries.get(entry.key) === entry && !this.#ready(entry))
			if (pending.length === 0) return undefined
			if (Date.now() >= deadline) return failedOperationResult('timeout', `${pending[0].dome.name} did not reach the telescope in ${Math.round(this.options.gateTimeout / 1000)} s`)
			for (const entry of pending) entry.wake?.()
			await abortableSleep(this.options.gatePoll, signal)
		}

		return undefined
	}

	// Sleeps until ms elapsed, the loop is woken, or signal aborted.
	async #sleep(entry: SlavingEntry, ms: number, signal: AbortSignal) {
		const { promise, resolve } = Promise.withResolvers<void>()
		const timer = setTimeout(resolve, ms)
		const onAbort = () => resolve()
		entry.wake = resolve
		signal.addEventListener('abort', onAbort, { once: true })
		await promise
		clearTimeout(timer)
		signal.removeEventListener('abort', onAbort)
		if (entry.wake === resolve) entry.wake = undefined
	}

	// Ends a slaving admitted under a reservation that no longer holds its dome, cancelling the operation that still holds
	// it, and returns whether it did.
	#released(entry: SlavingEntry) {
		if (!entry.invocation || entry.releasing || this.operations.reserves(entry.dome, entry.invocation)) return entry.releasing
		entry.releasing = true
		void entry.handle?.cancel()
		return true
	}

	// Forgets a slaving whose operation ended and publishes why.
	#ended(entry: SlavingEntry, result: OperationResult<void>) {
		clearInterval(entry.releaseWatch)
		if (this.#entries.get(entry.key) !== entry) return
		this.#entries.delete(entry.key)
		const reason: DomeSlavingEndReason = entry.disabling ? 'disabled' : entry.releasing ? 'released' : !result.ok && (result.reason === 'disconnected' || result.reason === 'removed') ? 'disconnected' : 'stopped'
		this.publish({ type: 'domeSlaving:updated', connectionId: entry.connectionId, deviceId: entry.deviceId })
		this.publish({ type: 'domeSlaving:ended', connectionId: entry.connectionId, deviceId: entry.deviceId, domeName: entry.dome.name, slavingId: entry.slavingId, reason, at: Date.now() })
	}

	// Returns the slaving of a dome, by the ids it was enabled with.
	#find(connectionId: string, deviceId: string) {
		for (const entry of this.#entries.values()) if (entry.connectionId === connectionId && entry.deviceId === deviceId) return entry
		return undefined
	}

	// Publishes the state of a slaving when it changed, or always when force.
	#publish(entry: SlavingEntry, force: boolean = false) {
		if (this.#entries.get(entry.key) !== entry) return
		const slaving = this.#slaving(entry)
		// The error of a dome that is ready changes with every tick of the tracking; it is published with the phase.
		const published = JSON.stringify([slaving.phase, slaving.moveError, slaving.phase === 'ready' ? undefined : Math.round(((slaving.error ?? 0) * 180) / Math.PI)])
		if (!force && published === entry.published) return
		entry.published = published
		this.publish({ type: 'domeSlaving:updated', connectionId: entry.connectionId, deviceId: entry.deviceId, slaving })
	}

	// Returns a slaving as published.
	#slaving(entry: SlavingEntry): DomeSlaving {
		const { slavingId, connectionId, deviceId, request, phase, target, error, moveError, startedAt } = entry
		return { slavingId, connectionId, deviceId, mount: request.mount, cameras: request.cameras, geometry: request.geometry, phase, startedAt, ...(target !== undefined && { target }), ...(error !== undefined && { error }), ...(moveError !== undefined && { moveError }) }
	}
}

// Returns whether a mount reports a site; latitude and longitude both zero stand for none, as drivers leave them.
function located(mount: Mount) {
	const { latitude, longitude } = mount.geographicCoordinate
	return mount.hasGeographicCoordinate && !(latitude === 0 && longitude === 0)
}

// Resolves after ms, or at once when signal aborts; the listener on signal is removed either way, since the signal of a
// capture outlives many waits.
async function abortableSleep(ms: number, signal: AbortSignal) {
	const { promise, resolve } = Promise.withResolvers<void>()
	const timer = setTimeout(resolve, ms)
	const onAbort = () => resolve()
	signal.addEventListener('abort', onAbort, { once: true })

	try {
		await promise
	} finally {
		clearTimeout(timer)
		signal.removeEventListener('abort', onAbort)
	}
}

// Routes of dome slaving.
export function createDomeSlavingRoutes(slaving: DomeSlavingService) {
	return {
		'/api/dome-slaving': {
			// Every dome Nebulosa turns with a mount; their changes arrive as domeSlaving:updated events.
			GET: () => Response.json(slaving.snapshot()),
		},
		'/api/connections/:id/domes/:deviceId/slaving/enable': {
			// Starts turning a dome with a mount (DomeSlavingEnableRequest); idempotent.
			POST: async (req) => slaving.enable(req.params.id, req.params.deviceId, (await req.json()) as DomeSlavingEnableRequest),
		},
		'/api/connections/:id/domes/:deviceId/slaving/disable': {
			// Stops turning a dome; idempotent.
			POST: (req) => slaving.disable(req.params.id, req.params.deviceId),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
