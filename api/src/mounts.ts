import { equatorialToHorizontal } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import { type MountCommandOptions, MountCommander, type MountFlipExecution, type MountFlipStrategy, type MountMoveDirection, type MountSlewResult } from 'nebulosa/src/devices/commanders/mount'
import type { Client, Mount, MountTargetCoordinate, MountTargetCoordinateType, TrackMode } from 'nebulosa/src/devices/indi/device'
import { mountTargetEquatorial } from 'nebulosa/src/devices/indi/manager/mount'
import { failedOperationResult, type OperationContext, type OperationResult, type OperationScope } from 'nebulosa/src/devices/orchestration/operation'
import { type Angle, deg } from 'nebulosa/src/math/units/angle'
import { meter } from 'nebulosa/src/math/units/distance'
import {
	admissionResponse,
	admitCommand,
	applyCommand,
	busy,
	type CommandAdmission,
	type CommandErrorCode,
	type CommandRefusal,
	type CommandRequest,
	type CommandSettlement,
	disconnected,
	failureResponse,
	findDevice,
	notFound,
	refusal,
	resolveConnected,
	settle,
	settlementResponse,
	startCommand,
	stopResponse,
	unsupported,
	repeatedResponse,
	repeatedAdmission,
} from './commands'
import type { DeviceRegistry } from './devices'
import { type EphemerisAttempt, ephemerisUnavailableResponse } from './ephemeris.chain'
import { errorResponse } from './http'
import { DEFAULT_LEASE_OPTIONS, type LeasedMotion, LeasedMotions, type LeasedPhase, type LeasedSession, type LeasedStartResponse, type LeaseOptions } from './leases'
import type { MountLimits } from './mountlimits'
import type { MountCorrectionPlan, MountCorrections } from './mountpointing.corrections'
import { type OperationAdmission, type OperationRegistry, settledResult, type ToolInvocation } from './operations'
import type { SafetyInterlocks } from './safety'
import { EphemerisUnavailableError, HorizonsEphemerisError, type SkyObserver, type SkyPosition, type SkyPositionSource } from './sky/ephemeris'
import type { SkyLocator } from './sky/routes'
import type { SkyObjectRef } from './sky/types'

// Physical mount commands of the Sky workspace, the Capture nudge, and the Equipment Control page. Besides
// the slew to an object described below, a mount can be sent to, flipped to, or synced on a coordinate
// in any frame the toolkit resolves (a goto or flip is refused below the observer's horizon, like a slew),
// parked, unparked, sent home or made to search for it, have its tracking, tracking rate, home and park
// positions, site, and clock set. Motions run as operations through the shared command contract of
// commands.ts and are answered 202 with their operation id; settings are answered once applied. Mount Remote
// Control (mountremotecontrol.ts) starts gotos and syncs without a request through goToNow and syncNow, which
// refuse them exactly as the goto and sync routes do. An operation that holds the mount itself, such as Target Centering,
// sends its own GoTo through goToWithin, with the same refusals and correction; a service composing tools admits a GoTo,
// a park, an unpark, or a move home of its own through the admit… methods, and switches the tracking and its rate through
// the apply… methods, under the reservation it holds.
//
// A slew to an object resolves the object at the server's real current time, never at a simulated
// instant, refuses targets below the observer's horizon, and runs
// through the toolkit's MountCommander, whose operation checks connection, capability, lease, driver
// alerts, timeout, and arrival, under the process-wide operation registry, so no other operation can
// hold the mount meanwhile. The HTTP response only says the command was accepted; the outcome is
// published later as an operation:updated event (kind mount.slew) from the real operation result, and a request
// repeated with its token answers that slew. Every command addresses one device of one connection by its exact id.
//
// A nudge is manual motion authorized only while a tab keeps renewing it, run by the leased sessions of
// leases.ts as a mount.nudge operation that holds the mount from the start request until both axes were
// released and the mount was observed to stop; an expired lease stops the axes exactly as a release does,
// and a stop delivered before its start keeps the press from ever moving the mount. A diagonal starts one
// direction of each axis inside the same session and is rolled back as a whole when the second axis
// cannot start. The STOP of a nudge only ends its own session; it never cancels a slew or any other
// operation of the mount, which is what the emergency stop endpoint is for.

// What became of a GoTo sent from inside an operation (MountCommands.goToWithin):
// - refused: nothing was commanded, for this reason.
// - sent: the mount was commanded; result is the outcome of the slew, and correction the model that corrected it, if any.
export type MountGoToWithin = { readonly status: 'refused'; readonly error: string; readonly code: CommandErrorCode } | { readonly status: 'sent'; readonly result: OperationResult<MountSlewResult>; readonly correction?: { readonly modelId: string; readonly revisionId: string } }

// Body of POST /api/connections/:id/mounts/:deviceId/slew.
export interface MountSlewRequest extends CommandRequest {
	// Object to point at.
	readonly target: SkyObjectRef
	// Observer whose horizon the target must be above; the mount points from the same site.
	readonly observer: SkyObserver
}

// Response of an accepted slew: the coordinate commanded and where it was for the observer.
export interface MountSlewResponse {
	// Id of the slew operation, repeated by its operation:updated events.
	readonly operationId: string
	// Instant the target was resolved at, Unix milliseconds (UTC); the server's current time.
	readonly time: number
	// Commanded right ascension in radians, true equator and equinox of date (JNOW).
	readonly rightAscension: number
	// Commanded declination in radians, equinox of date.
	readonly declination: number
	// Azimuth of the target from north through east in radians, at time.
	readonly azimuth: number
	// Refracted altitude of the target in radians at time, geometric for a fixed point of the sky; never negative.
	readonly altitude: number
	// Where the target's position came from: the SPK kernels, Horizons, or the analytical theories of the accurate
	// ephemeris chain, the astrometry of a catalog object, or SGP4.
	readonly source: SkyPositionSource
	// Sources of the chain tried before, with why each did not give the position.
	readonly attempts?: readonly EphemerisAttempt[]
}

// Logical direction of a nudge: a cardinal moves one axis, a diagonal one direction of each axis. Names
// follow the driver's motion vectors (north/south and west/east), not the orientation of any image.
export type MountNudgeDirection = 'N' | 'S' | 'E' | 'W' | 'NE' | 'NW' | 'SE' | 'SW'

// Life stage of a nudge session (see LeasedPhase); every axis of the direction is commanded before it moves.
export type MountNudgePhase = LeasedPhase

// Body of POST /api/connections/:id/mounts/:deviceId/nudge.
export interface MountNudgeRequest {
	// Identity of this press, generated by the tab and unique per press.
	readonly token: string
	// Direction to move in.
	readonly direction: MountNudgeDirection
}

// Body of POST /api/connections/:id/mounts/:deviceId/slew-rate.
export interface MountSlewRateRequest {
	// Name of one of the speed presets the mount reports (MountState slewRates).
	readonly name: string
}

// Coordinate of a mount target: a frame and its two components as text, sexagesimal or decimal, in
// degrees, except the right ascension of the JNOW and J2000 frames, read in hours. x is the longitude-like
// component (right ascension, azimuth, ecliptic or galactic longitude) and y the latitude-like one.
export interface MountCoordinate {
	// Frame the components are given in.
	readonly frame: MountTargetCoordinateType
	// Longitude-like component.
	readonly x: string
	// Latitude-like component.
	readonly y: string
}

// Body of POST /api/connections/:id/mounts/:deviceId/goto and .../flip.
export interface MountGoToRequest extends CommandRequest {
	// Coordinate to point at.
	readonly target: MountCoordinate
	// Observer whose horizon the target must be above; the mount points from the same site.
	readonly observer: SkyObserver
}

// Meridian flip a service composing tools admits inside the process (MountCommands.admitMeridianFlip).
export interface MountMeridianFlipRequest extends CommandRequest {
	// Target the flip ends on, in the equinox of date, in radians: the frozen target of the flip, never re-read.
	readonly target: { readonly rightAscension: Angle; readonly declination: Angle }
	// Observer whose horizon the target must be above.
	readonly observer: SkyObserver
	// How the flip is commanded; the mount must support it.
	readonly strategy: MountFlipStrategy
	// Time the mount has to show motion or a pier side change after the command, in milliseconds; the toolkit's default
	// when absent.
	readonly motionStartTimeout?: number
	// Time a pier side change may lag the end of the motion, in milliseconds; the toolkit's default when absent.
	readonly pierSideSettleTime?: number
}

// Meridian flip admitted inside the process: its operation, and the evidence it leaves once it ended.
export type MountMeridianFlipAdmission = { readonly ok: true; readonly admission: OperationAdmission; readonly result: Promise<OperationResult<MountFlipExecution>> } | CommandRefusal

// Slew responses remembered by token, so a repeated slew request answers the response of its first one; older ones are
// forgotten, as command tokens are.
const MAX_SLEWS = 256

// Flip results remembered by operation id, so a repeated token still finds the evidence of its flip; older ones are
// forgotten, as command tokens are.
const MAX_FLIP_RESULTS = 32

// Body of POST /api/connections/:id/mounts/:deviceId/sync.
export interface MountSyncRequest {
	// Coordinate the mount is pointing at, by the user's account.
	readonly target: MountCoordinate
}

// Body of POST /api/connections/:id/mounts/:deviceId/tracking.
export interface MountTrackingRequest {
	// Whether tracking is to be on.
	readonly enabled: boolean
}

// Body of POST /api/connections/:id/mounts/:deviceId/track-mode.
export interface MountTrackModeRequest {
	// One of the tracking rates the mount reports (MountState trackModes).
	readonly mode: TrackMode
}

// Body of POST /api/connections/:id/mounts/:deviceId/site.
export interface MountSiteRequest {
	// Site to send: latitude and longitude in degrees, elevation in meters.
	readonly site: SkyObserver
}

// Body of POST /api/connections/:id/mounts/:deviceId/time.
export interface MountTimeRequest {
	// UTC instant, Unix milliseconds.
	readonly utc: number
	// Offset of local time from UTC, in minutes.
	readonly offset: number
}

// Nudge session as published to clients.
export interface MountNudgeSession extends LeasedSession {
	// Direction moved in.
	readonly direction: MountNudgeDirection
	// Name of the speed preset selected when the session started; absent when the driver reports none.
	readonly slewRate?: string
}

// Response of an accepted nudge: the session as it stands after the start, and the lease timing the tab
// has to keep, in milliseconds.
export type MountNudgeStartResponse = LeasedStartResponse<MountNudgeSession>

// Notification published on every change of a nudge session, its end included.
export type MountNudgeEvent = { readonly type: 'mount:nudge'; readonly session: MountNudgeSession }

// Receiver of nudge events.
export type MountNudgeListener = (event: MountNudgeEvent) => void

// Lease timing of the nudge sessions, in milliseconds.
export type MountNudgeOptions = LeaseOptions

// Default lease timing of the nudge sessions (see DEFAULT_LEASE_OPTIONS).
export const DEFAULT_MOUNT_NUDGE_OPTIONS: MountNudgeOptions = DEFAULT_LEASE_OPTIONS

// Axis directions each logical direction commands, north/south first.
const NUDGE_AXES: Readonly<Record<MountNudgeDirection, readonly MountMoveDirection[]>> = {
	N: ['NORTH'],
	S: ['SOUTH'],
	E: ['EAST'],
	W: ['WEST'],
	NE: ['NORTH', 'EAST'],
	NW: ['NORTH', 'WEST'],
	SE: ['SOUTH', 'EAST'],
	SW: ['SOUTH', 'WEST'],
}

// Outcome of a command started without a request: the operation running it, or why it was refused with the
// status and code the matching route would have answered.
export type MountAdmission = { readonly ok: true; readonly operationId?: string } | { readonly ok: false; readonly error: string; readonly status: number; readonly code: CommandErrorCode }

// Returns the toolkit form of a coordinate target.
function targetCoordinate({ frame, x, y }: MountCoordinate): MountTargetCoordinate {
	return { type: frame, [frame]: { x, y } }
}

// Geometric altitude, in radians, of a coordinate target for an observer now. The target is resolved to
// the equinox of date as the mount itself resolves it; NaN when a component cannot be parsed.
function targetAltitude(mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver) {
	const time = timeNow(true)
	const [rightAscension, declination] = mountTargetEquatorial(mount, target, time)
	return equatorialToHorizontal(rightAscension, declination, deg(observer.latitude), localSiderealTime(time, deg(observer.longitude)))[1]
}

// Returns why a mount cannot move in a direction, with the status to respond with, or undefined when it can.
function nudgeRefusal(mount: Mount, direction: MountNudgeDirection): readonly [string, number, CommandErrorCode] | undefined {
	if (!mount.connected) return ['The mount is disconnected', 409, 'disconnected']
	if (!mount.canMove) return ['The mount cannot move manually', 422, 'unsupported']
	for (const axis of NUDGE_AXES[direction]) if (!(axis === 'NORTH' || axis === 'SOUTH' ? mount.canMoveNS : mount.canMoveWE)) return [`The mount cannot move ${axis.toLowerCase()}`, 422, 'unsupported']
	if (mount.parked || mount.parking) return ['The mount is parked', 409, 'unsupported']
	return undefined
}

// Returns why a connected mount cannot go to or flip to a target seen by an observer, with the status to respond
// with, or undefined when it can. Shared by the goto and flip routes and by remote control, so they refuse alike.
function slewRefusal(kind: 'mount.goto' | 'mount.flip', mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver): readonly [string, number, CommandErrorCode] | undefined {
	if (kind === 'mount.goto' ? !mount.canGoTo : !mount.canFlip) return [kind === 'mount.goto' ? 'The mount cannot go to a target' : 'The mount cannot flip', 422, 'unsupported']
	if (mount.parked || mount.parking) return ['The mount is parked', 409, 'unsupported']
	// Inverted so that an unparsable coordinate, whose altitude is NaN, is refused as well.
	if (!(targetAltitude(mount, target, observer) >= 0)) return ['The target is below the horizon or is not a valid coordinate', 422, 'invalidParameter']
	return undefined
}

// Returns a refusal as an admission.
function refused([error, status, code]: readonly [string, number, CommandErrorCode]): MountAdmission {
	return { ok: false, error, status, code }
}

// Mount commands over the devices of every open connection.
export class MountCommands implements Disposable {
	// Commander driving the mounts and observing their state.
	readonly #commander: MountCommander
	// Nudge sessions of every mount.
	readonly #nudges: LeasedMotions<MountNudgeSession>
	// Evidence of the recent in-process meridian flips, by operation id, oldest first (see MAX_FLIP_RESULTS).
	readonly #flips = new Map<string, Promise<OperationResult<MountFlipExecution>>>()
	// Response of each recent slew to an object, by the token of its request, oldest first (see MAX_SLEWS).
	readonly #slews = new Map<string, MountSlewResponse>()

	// Creates the commands over the device registry. client resolves an open connection id to its client,
	// locate resolves sky objects, operations runs and publishes every mount operation, listener receives
	// every nudge event synchronously, nudge sets the lease timing of the nudge sessions, and corrections, when given, decides
	// what a GoTo does with its target, interlocks, when given, lets an armed safety monitor refuse unparking the mount it
	// guards, and limits, when given, holds every slew and the enabling of tracking to the limits of the mount. Every GoTo a person or a client asks for goes through it, once, here; the sessions that
	// measure a mount use the commander directly, so no model is in their way.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: (connectionId: string) => Client | undefined,
		readonly locate: SkyLocator,
		readonly operations: OperationRegistry,
		readonly listener: MountNudgeListener,
		readonly nudge: MountNudgeOptions = DEFAULT_MOUNT_NUDGE_OPTIONS,
		readonly corrections?: Pick<MountCorrections, 'plan' | 'suspend' | 'observed'>,
		readonly interlocks?: Pick<SafetyInterlocks, 'refusal'>,
		readonly limits?: Pick<MountLimits, 'refusal' | 'positionRefusal'>,
	) {
		this.#commander = new MountCommander(devices.mounts)
		this.#nudges = new LeasedMotions<MountNudgeSession>(operations, 'mount.nudge', 'mountNudge', { motion: 'nudge', device: 'mount' }, (session) => listener({ type: 'mount:nudge', session }), nudge)
	}

	// Commander of the mounts, shared with the services that compose mount motions (TPPA), so the manual
	// motion they open is the one the nudge and stop endpoints of the same mount see.
	get commander(): MountCommander {
		return this.#commander
	}

	// Returns the nudge sessions still running, in start order.
	nudges(): MountNudgeSession[] {
		return this.#nudges.sessions()
	}

	// Starts a nudge of a mount in a direction and resolves once every axis was commanded. Responds 202
	// with MountNudgeStartResponse, whose session is moving, or already ended when it was stopped while
	// starting; a repeated start of a running press answers the same session. Responds 404 for an unknown
	// mount; 409 when it is disconnected, parked, or busy, or when the press was already stopped; 422 when
	// it cannot move along an axis of the direction; and 502 when a motion command could not be sent.
	async startNudge(connectionId: string, deviceId: string, { token, direction }: MountNudgeRequest): Promise<Response> {
		const client = this.client(connectionId)
		const mount = client && this.devices.mount(client, deviceId)
		if (!mount) return notFound('Mount')

		const refuse = () => {
			const refusal = nudgeRefusal(mount, direction)
			return refusal && errorResponse(...refusal)
		}

		return await this.#nudges.start(mount, { token, connectionId, deviceId, direction, slewRate: mount.slewRate }, refuse, (context, motion) => this.#nudge(context, mount, direction, motion))
	}

	// Renews the lease of a running press. Responds 204, and 404 when the press is no longer running, so
	// the tab ends it.
	heartbeatNudge(token: string): Response {
		return this.#nudges.heartbeat(token)
	}

	// Ends a press and resolves once its mount stopped. Never refused: a press that already ended, or was
	// not started yet, is recorded as ended so it can no longer start. Responds 204, and 409 when the
	// mount could not be observed to stop.
	async stopNudge(token: string): Promise<Response> {
		return await this.#nudges.stop(token)
	}

	// Selects the speed preset of manual motion. Responds 204 once sent (the new preset arrives as a
	// mount:updated event), 404 for an unknown mount, 409 when it is disconnected or busy, such as during
	// a nudge, and 422 for a preset the mount does not report.
	async setSlewRate(connectionId: string, deviceId: string, { name }: MountSlewRateRequest): Promise<Response> {
		const client = this.client(connectionId)
		const mount = client && this.devices.mount(client, deviceId)
		if (!mount) return notFound('Mount')
		if (!mount.connected) return errorResponse('The mount is disconnected', 409, 'disconnected')
		if (!mount.slewRates.some((rate) => rate.name === name)) return errorResponse('Unknown slew rate', 422, 'invalidParameter')

		const result = await this.#commander.setSlewRate(this.operations.coordinator, mount, name)
		if (result.ok) return new Response(null, { status: 204 })
		return failureResponse(result, 'Selecting the slew rate')
	}

	// Responds with the state of a mount, or 404 when the connection is not open or has no such mount.
	state(connectionId: string, deviceId: string): Response {
		const client = this.client(connectionId)
		const state = client && this.devices.mountState(client, deviceId)
		return state ? Response.json(state) : notFound('Mount')
	}

	// Slews a mount to an object resolved now. Responds 202 with MountSlewResponse once the command
	// started, and a request repeated with the same token, even while the first one is still locating the object, with the
	// response of the first slew, without locating or commanding again; 404 for an unknown mount or object, 409 when the mount is disconnected, parked, or busy,
	// 422 when it cannot go to a target or the target is below the horizon, 502 rejected when Horizons rejects the
	// target, and 503 with the code of the ephemeris chain (ephemeris.chain.ts) when no source can compute it.
	async slew(connectionId: string, deviceId: string, { token, target, observer }: MountSlewRequest, signal?: AbortSignal): Promise<Response> {
		const repeated = this.#repeatedSlew(token)
		if (repeated) return repeated

		const client = this.client(connectionId)
		const mount = client && this.devices.mount(client, deviceId)
		if (!mount) return notFound('Mount')
		if (!mount.connected) return errorResponse('The mount is disconnected', 409, 'disconnected')
		if (!mount.canGoTo) return errorResponse('The mount cannot go to a target', 422, 'unsupported')
		if (mount.parked || mount.parking) return errorResponse('The mount is parked', 409, 'unsupported')
		if (!this.operations.available(mount)) return errorResponse('The mount is busy', 409, 'busy')

		const time = Date.now()
		let position: SkyPosition | undefined

		try {
			position = await this.locate(target, { time, observer, mode: 'accurate', signal })
		} catch (error) {
			if (error instanceof EphemerisUnavailableError) return ephemerisUnavailableResponse(error)
			if (error instanceof HorizonsEphemerisError) return errorResponse(error.message, 502, 'rejected')
			throw error
		}

		// The same request, sent twice, may have started its slew while this one located the object.
		const raced = this.#repeatedSlew(token)
		if (raced) return raced

		if (!position) return errorResponse('Object not found', 404, 'notFound')

		const { rightAscension, declination, azimuth, altitude } = position
		if (azimuth === undefined || altitude === undefined) return errorResponse('An observer is required', 422, 'invalidParameter')
		if (altitude < 0) return errorResponse('The target is below the horizon', 422, 'invalidParameter')

		// Locating the object may take seconds, during which the mount may have been parked or taken by another operation; both
		// are refused before the plan, whose audit would otherwise name a GoTo that never ran.
		if (mount.parked || mount.parking) return errorResponse('The mount is parked', 409, 'unsupported')
		if (!this.operations.available(mount)) return errorResponse('The mount is busy', 409, 'busy')
		const planned = this.#planned(mount, { type: 'JNOW', JNOW: { x: rightAscension, y: declination } })
		if (planned.status === 'refused') return errorResponse(planned.error, 422, 'correctionRefused')
		// A corrected target is refused as any GoTo is; the located one already cleared the horizon above, and is only held to
		// the limits of the mount.
		const below = planned.status === 'corrected' ? this.#slewRefusal('mount.goto', mount, planned.target, observer) : this.#limitsRefusal(mount, planned.target)
		if (below) return errorResponse(...below)

		const { operationId } = this.operations.run('mount.slew', [{ connectionId, deviceId: mount.id }], token, () => this.#goTo(mount, planned))
		const response: MountSlewResponse = { operationId, time, rightAscension, declination, azimuth, altitude, source: position.source, ...(position.attempts && { attempts: position.attempts }) }
		this.#slews.set(token, response)
		if (this.#slews.size > MAX_SLEWS) this.#slews.delete(this.#slews.keys().next().value!)

		return Response.json(response, { status: 202 })
	}

	// Responds 202 with the response of the slew a token already started, or undefined for a new token.
	#repeatedSlew(token: string): Response | undefined {
		const known = this.#slews.get(token)
		return known && Response.json(known, { status: 202 })
	}

	// Cancels the operation holding a mount and stops its motion, resolving once it has stopped. Responds
	// 204 when stopped, 404 for an unknown mount, and 409 when it could not be stopped.
	async stop(connectionId: string, deviceId: string): Promise<Response> {
		const mount = findDevice(this, connectionId, 'mount', deviceId)
		if (!mount) return notFound('Mount')
		return await stopResponse(this.operations, mount, () => this.#commander.stopMotion(mount))
	}

	// Starts a goto to a coordinate. Responds 202 with the operation id, or with why the mount cannot go
	// there: 404 unknown mount; 409 disconnected, parked, or busy; 422 when it cannot go to a target or the
	// target is below the observer's horizon or not a valid coordinate.
	goTo(connectionId: string, deviceId: string, request: MountGoToRequest): Response {
		return admissionResponse(this.admitGoTo(connectionId, deviceId, request))
	}

	// Admits a goto to a coordinate, under the invocation's reservation when given, with the refusals and the single
	// correction of the model in force the goto route applies, and returns its operation, or its refusal (as goTo answers).
	admitGoTo(connectionId: string, deviceId: string, request: MountGoToRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device

		const coordinate = targetCoordinate(request.target)
		const refused = this.#slewRefusal('mount.goto', mount, coordinate, request.observer)
		if (refused) return refusal(...refused)
		// Refused before the plan, whose audit would otherwise name a GoTo that never ran.
		if (!this.operations.admits(mount, invocation)) return refusal('The device is busy', 409, 'busy')

		const planned = this.#planned(mount, coordinate)
		if (planned.status === 'refused') return refusal(planned.error, 422, 'correctionRefused')
		const below = planned.status === 'corrected' ? this.#slewRefusal('mount.goto', mount, planned.target, request.observer) : undefined
		if (below) return refusal(...below)

		return admitCommand(this.operations, 'mount.goto', connectionId, mount, request, (scope) => this.#goTo(mount, planned, scope), invocation)
	}

	// Starts a meridian flip to a coordinate; answered like goTo, with 422 when the mount cannot flip. A flip is never
	// corrected: its transition between pier sides was not proven safe, so it goes as asked.
	flip(connectionId: string, deviceId: string, request: MountGoToRequest): Response {
		const repeated = repeatedResponse(this.operations, request)
		if (repeated) return repeated
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount

		const coordinate = targetCoordinate(request.target)
		const refused = this.#slewRefusal('mount.flip', mount, coordinate, request.observer)
		if (refused) return errorResponse(...refused)

		return startCommand(this.operations, 'mount.flip', connectionId, mount, request, () => this.#commander.flip(this.operations.coordinator, mount, coordinate))
	}

	// Switches the tracking of a mount on under the reservation of a tool that left it not tracking, such as a meridian flip, and
	// resolves once the mount reports it; a command that failed or threw resolves as a failure. Never rejects.
	async startTracking(mount: Mount, invocation: ToolInvocation): Promise<OperationResult<void>> {
		return await settledResult(this.#commander.setTracking(this.operations.scope(invocation), mount, true))
	}

	// Admits a meridian flip with an explicit strategy, under the invocation's reservation when given, as a mount.flip
	// operation, and returns it with the evidence it leaves (MountCommander.executeMeridianFlip), or its refusal: 404 unknown
	// mount; 409 disconnected, parked or busy; 422 when the mount does not support the strategy or the target is below the
	// observer's horizon. The command is always sent, even toward the coordinate the mount holds, and never corrected by a
	// pointing model: the first motion of a flip is the one that decides the pier side, so it goes exactly as frozen.
	admitMeridianFlip(connectionId: string, deviceId: string, request: MountMeridianFlipRequest, invocation?: ToolInvocation): MountMeridianFlipAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated?.ok) return this.#flipAdmission(repeated.admission)

		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device

		const coordinate: MountTargetCoordinate<number> = { type: 'JNOW', JNOW: { x: request.target.rightAscension, y: request.target.declination } }
		const refused = this.#slewRefusal(request.strategy === 'nativeFlip' ? 'mount.flip' : 'mount.goto', mount, coordinate, request.observer)
		if (refused) return refusal(...refused)

		let result: Promise<OperationResult<MountFlipExecution>> | undefined
		const options = { strategy: request.strategy, motionStartTimeout: request.motionStartTimeout, pierSideSettleTime: request.pierSideSettleTime }

		const admitted = admitCommand(
			this.operations,
			'mount.flip',
			connectionId,
			mount,
			request,
			(scope) => {
				result = this.#commander.executeMeridianFlip(scope, mount, coordinate, options)
				return result
			},
			invocation,
		)

		if (!admitted.ok) return admitted

		const { operationId } = admitted.admission.record

		if (result) {
			this.#flips.set(operationId, result)
			if (this.#flips.size > MAX_FLIP_RESULTS) this.#flips.delete(this.#flips.keys().next().value!)
		}

		return this.#flipAdmission(admitted.admission)
	}

	// Admission of a meridian flip with the evidence its operation leaves, remembered by operation id, so a repeated token
	// still finds it.
	#flipAdmission(admission: OperationAdmission): MountMeridianFlipAdmission {
		return { ok: true, admission, result: this.#flips.get(admission.record.operationId) ?? Promise.resolve(failedOperationResult('unexpectedState', 'The evidence of this flip is no longer known')) }
	}

	// Redefines where the mount points. Responds 204 once applied, 404 unknown mount, 409 disconnected or
	// busy, and 422 when the mount cannot sync or the target is not a valid coordinate.
	async sync(connectionId: string, deviceId: string, { target }: MountSyncRequest): Promise<Response> {
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount
		if (!mount.canSync) return unsupported('The mount cannot sync')

		const coordinate = targetCoordinate(target)
		if (!mountTargetEquatorial(mount, coordinate).every(Number.isFinite)) return errorResponse('The target is not a valid coordinate', 422, 'invalidParameter')

		// A Sync moves what the mount calls a position, so a model fitted before it no longer speaks for the mount; a Sync
		// refused because another operation holds the mount changes nothing, so it leaves the model alone.
		if (!this.operations.available(mount)) return busy()
		this.corrections?.suspend(mount, 'The mount was synced')
		return await settle(this.#commander.sync(this.operations.coordinator, mount, coordinate), 'The sync')
	}

	// Starts parking the mount. Responds 202 with the operation id; 404, 409 disconnected or busy, 422 when
	// the mount cannot park.
	park(connectionId: string, deviceId: string, request: CommandRequest): Response {
		return admissionResponse(this.admitPark(connectionId, deviceId, request))
	}

	// Admits parking the mount, under the invocation's reservation when given (which must then hold the mount), and returns
	// its operation, or its refusal as park answers it.
	admitPark(connectionId: string, deviceId: string, request: CommandRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.canPark) return refusal('The mount cannot park', 422, 'unsupported')
		return admitCommand(this.operations, 'mount.park', connectionId, mount, request, (scope) => this.#commander.park(scope, mount), invocation)
	}

	// Starts unparking the mount; answered like park.
	unpark(connectionId: string, deviceId: string, request: CommandRequest): Response {
		return admissionResponse(this.admitUnpark(connectionId, deviceId, request))
	}

	// Admits unparking the mount, under the invocation's reservation when given (which must then hold the mount), and
	// returns its operation, or its refusal as unpark answers it.
	admitUnpark(connectionId: string, deviceId: string, request: CommandRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.canPark) return refusal('The mount cannot unpark', 422, 'unsupported')
		const unsafe = this.interlocks?.refusal(connectionId, deviceId, 'unparkMount')
		if (unsafe) return unsafe
		return admitCommand(this.operations, 'mount.unpark', connectionId, mount, request, (scope) => this.#commander.unpark(scope, mount), invocation)
	}

	// Starts a slew to the home position the mount knows. Responds 202 with the operation id; 404, 409
	// disconnected, parked, or busy, 422 when the mount has no home command.
	home(connectionId: string, deviceId: string, request: CommandRequest): Response {
		return admissionResponse(this.admitHome(connectionId, deviceId, request))
	}

	// Admits a slew to the home position, under the invocation's reservation when given (which must then hold the mount),
	// and returns its operation, or its refusal as home answers it.
	admitHome(connectionId: string, deviceId: string, request: CommandRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.canHome) return refusal('The mount cannot go home', 422, 'unsupported')
		if (mount.parked || mount.parking) return refusal('The mount is parked', 409, 'unsupported')
		return admitCommand(this.operations, 'mount.home', connectionId, mount, request, (scope) => this.#commander.home(scope, mount), invocation)
	}

	// Starts the search for the home position by the mount's sensors; answered like home.
	findHome(connectionId: string, deviceId: string, request: CommandRequest): Response {
		return admissionResponse(this.admitFindHome(connectionId, deviceId, request))
	}

	// Admits the search for the home position, under the invocation's reservation when given (which must then hold the
	// mount), and returns its operation, or its refusal as findHome answers it.
	admitFindHome(connectionId: string, deviceId: string, request: CommandRequest, invocation?: ToolInvocation): CommandAdmission {
		const repeated = repeatedAdmission(this.operations, request)
		if (repeated) return repeated
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.canFindHome) return refusal('The mount cannot search its home position', 422, 'unsupported')
		if (mount.parked || mount.parking) return refusal('The mount is parked', 409, 'unsupported')
		return admitCommand(this.operations, 'mount.findHome', connectionId, mount, request, (scope) => this.#commander.findHome(scope, mount), invocation)
	}

	// Stores the current position as the home position. Responds 204 once applied; 404, 409 disconnected or
	// busy, 422 when the mount cannot.
	async setHome(connectionId: string, deviceId: string): Promise<Response> {
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount
		if (!mount.canSetHome) return unsupported('The mount cannot store its home position')
		return await settle(this.#commander.setHome(this.operations.coordinator, mount), 'Setting the home position')
	}

	// Stores the current position as the park position; answered like setHome.
	async setPark(connectionId: string, deviceId: string): Promise<Response> {
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount
		if (!mount.canSetPark) return unsupported('The mount cannot store its park position')
		return await settle(this.#commander.setPark(this.operations.coordinator, mount), 'Setting the park position')
	}

	// Switches tracking and responds 204 once the mount reports the requested state; 404, 409 disconnected,
	// parked, or busy, 422 when tracking cannot be switched, 504 when the mount did not report it in time.
	async setTracking(connectionId: string, deviceId: string, request: MountTrackingRequest): Promise<Response> {
		return settlementResponse(await this.applyTracking(connectionId, deviceId, request))
	}

	// Switches tracking under the invocation's reservation when given (which must then hold the mount), and resolves once
	// the mount reports the requested state, or with its refusal as setTracking answers it. Never rejects.
	async applyTracking(connectionId: string, deviceId: string, { enabled }: MountTrackingRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.canTracking) return refusal('The mount cannot switch tracking', 422, 'unsupported')
		if (enabled && (mount.parked || mount.parking)) return refusal('The mount is parked', 409, 'unsupported')
		const outside = enabled ? this.limits?.positionRefusal(mount) : undefined
		if (outside) return outside
		return await applyCommand(this.operations, mount, 'Switching tracking', (scope) => this.#commander.setTracking(scope, mount, enabled), invocation)
	}

	// Selects the tracking rate. Responds 204 once sent (the new rate arrives as a mount:updated event); 404,
	// 409 disconnected or busy, 422 for a rate the mount does not offer.
	async setTrackMode(connectionId: string, deviceId: string, request: MountTrackModeRequest): Promise<Response> {
		return settlementResponse(await this.applyTrackMode(connectionId, deviceId, request))
	}

	// Selects the tracking rate under the invocation's reservation when given (which must then hold the mount), and
	// resolves once sent, or with its refusal as setTrackMode answers it. Never rejects.
	async applyTrackMode(connectionId: string, deviceId: string, { mode }: MountTrackModeRequest, invocation?: ToolInvocation): Promise<CommandSettlement> {
		const resolved = resolveConnected(this, connectionId, 'mount', deviceId, 'Mount')
		if (!resolved.ok) return resolved
		const mount = resolved.device
		if (!mount.trackModes.includes(mode)) return refusal('Unknown tracking rate', 422, 'invalidParameter')
		return await applyCommand(this.operations, mount, 'Selecting the tracking rate', (scope) => this.#commander.setTrackMode(scope, mount, mode), invocation)
	}

	// Sends a site to the mount, which uses it for its own coordinate conversions. Responds 204 once the driver reports it, 504 when it never does;
	// 404, 409 disconnected or busy.
	async setSite(connectionId: string, deviceId: string, { site }: MountSiteRequest): Promise<Response> {
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount
		const coordinate = { latitude: deg(site.latitude), longitude: deg(site.longitude), elevation: meter(site.elevation) }
		return await settle(this.#commander.setGeographicCoordinate(this.operations.coordinator, mount, coordinate), 'Sending the site')
	}

	// Sends a clock to the mount. Responds 204 once the driver reports it, 504 when it never does; 404, 409 disconnected or busy.
	async setTime(connectionId: string, deviceId: string, { utc, offset }: MountTimeRequest): Promise<Response> {
		const mount = this.#connected(connectionId, deviceId)
		if (mount instanceof Response) return mount
		// The clock of the mount moves its sense of the sky, like a Sync, and like a Sync a refused clock leaves the model alone.
		if (!this.operations.available(mount)) return busy()
		this.corrections?.suspend(mount, 'The clock of the mount was changed')
		return await settle(this.#commander.setTime(this.operations.coordinator, mount, { utc, offset }), 'Sending the time')
	}

	// Returns the connected mount with this id on an open connection, or the response refusing it.
	#connected(connectionId: string, deviceId: string): Mount | Response {
		const mount = findDevice(this, connectionId, 'mount', deviceId)
		if (!mount) return notFound('Mount')
		if (!mount.connected) return disconnected('Mount')
		return mount
	}

	// Starts a goto of a mount of a connection to a target seen by an observer, without a request token, refusing it
	// as the goto route does: disconnected, unable to go to a target, parked, below the horizon, or busy. The check
	// and the start happen in one call, so when it is admitted the operation already holds the mount; its outcome is
	// published as operation:updated events (kind mount.goto).
	goToNow(connectionId: string, mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver): MountAdmission {
		if (!mount.connected) return refused(['The mount is disconnected', 409, 'disconnected'])
		const refusal = this.#slewRefusal('mount.goto', mount, target, observer)
		if (refusal) return refused(refusal)
		if (!this.operations.available(mount)) return refused(['The mount is busy', 409, 'busy'])

		const planned = this.#planned(mount, target)
		if (planned.status === 'refused') return refused([planned.error, 422, 'correctionRefused'])
		const below = planned.status === 'corrected' ? this.#slewRefusal('mount.goto', mount, planned.target, observer) : undefined
		if (below) return refused(below)

		const { operationId } = this.operations.track('mount.goto', [{ connectionId, deviceId: mount.id }], this.#goTo(mount, planned))
		return { ok: true, operationId }
	}

	// Syncs a mount on a target without a request, refusing it as the sync route does: disconnected, unable to
	// sync, an invalid coordinate, or busy. The sync is applied when admitted; a failure after admission, which
	// only a vanishing device can cause, is logged.
	syncNow(mount: Mount, target: MountTargetCoordinate<string | number>): MountAdmission {
		if (!mount.connected) return refused(['The mount is disconnected', 409, 'disconnected'])
		if (!mount.canSync) return refused(['The mount cannot sync', 422, 'unsupported'])
		if (!mountTargetEquatorial(mount, target).every(Number.isFinite)) return refused(['The target is not a valid coordinate', 422, 'invalidParameter'])
		if (!this.operations.available(mount)) return refused(['The mount is busy', 409, 'busy'])

		this.corrections?.suspend(mount, 'The mount was synced')
		void this.#commander.sync(this.operations.coordinator, mount, target).then(
			(result) => {
				if (!result.ok) console.warn('mount: the sync failed', result.reason, result.error)
			},
			(error: unknown) => console.error('mount: the sync failed', error),
		)

		return { ok: true }
	}

	// Returns why a connected mount cannot go or flip to a target seen by an observer (slewRefusal), then why its limits
	// refuse the target, with the status to respond with, or undefined when it can.
	#slewRefusal(kind: 'mount.goto' | 'mount.flip', mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver): readonly [string, number, CommandErrorCode] | undefined {
		return slewRefusal(kind, mount, target, observer) ?? this.#limitsRefusal(mount, target)
	}

	// Returns why the limits of a mount refuse a target, with the status to respond with, or undefined when they allow it
	// or no limits are given.
	#limitsRefusal(mount: Mount, target: MountTargetCoordinate<string | number>): readonly [string, number, CommandErrorCode] | undefined {
		if (!this.limits) return undefined
		const time = timeNow(true)
		const [rightAscension, declination] = mountTargetEquatorial(mount, target, time)
		const outside = this.limits.refusal(mount, rightAscension, declination, time)
		return outside && [outside.error, outside.status, outside.code]
	}

	// Asks what a GoTo does with its target.
	#planned(mount: Mount, target: MountTargetCoordinate<string | number>): MountCorrectionPlan {
		return this.corrections?.plan(mount, target) ?? { status: 'uncorrected', target }
	}

	// Returns why a connected mount cannot go to a target seen by an observer, with the status to respond with, or undefined
	// when it can. A caller that sends its own motions checks each one against the same refusals as the goto route.
	refusal(mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver) {
		return this.#slewRefusal('mount.goto', mount, target, observer)
	}

	// Sends a mount to a target from inside an operation that already holds it, where the goto route would find it busy: the same
	// refusals, once, and the same single correction of the model in force. Resolves what became of the GoTo; a refusal commands
	// nothing. options bounds the slew, in milliseconds.
	async goToWithin(scope: OperationScope, mount: Mount, target: MountTargetCoordinate<string | number>, observer: SkyObserver, options?: Pick<MountCommandOptions, 'timeout' | 'settleTimeout'>): Promise<MountGoToWithin> {
		const refusal = this.refusal(mount, target, observer)
		if (refusal) return { status: 'refused', error: refusal[0], code: refusal[2] }

		const planned = this.#planned(mount, target)
		if (planned.status === 'refused') return { status: 'refused', error: planned.error, code: 'correctionRefused' }

		const below = planned.status === 'corrected' ? this.refusal(mount, planned.target, observer) : undefined
		if (below) return { status: 'refused', error: below[0], code: below[2] }

		const correction = planned.status === 'corrected' ? { modelId: planned.modelId, revisionId: planned.revisionId } : undefined
		return { status: 'sent', result: await this.#goTo(mount, planned, scope, options), ...(correction && { correction }) }
	}

	// Sends a GoTo as planned, once, under the coordinator unless a scope is given. A corrected one goes exactly, however close the
	// mount stands, and its pier side is compared with the one it was corrected for.
	#goTo(mount: Mount, planned: Exclude<MountCorrectionPlan, { readonly status: 'refused' }>, scope: OperationScope = this.operations.coordinator, options?: Pick<MountCommandOptions, 'timeout' | 'settleTimeout'>) {
		if (planned.status === 'uncorrected') return this.#commander.goTo(scope, mount, planned.target, options)

		const result = this.#commander.goTo(scope, mount, planned.target, { ...options, ...planned.options })

		// Only observes the pier side; the caller of the GoTo handles its failure, this branch only keeps it from going unhandled.
		void result.then(
			(outcome) => {
				if (outcome.ok) this.corrections?.observed(mount, planned.pierSide, outcome.value.pierSide)
			},
			() => undefined,
		)

		return result
	}

	// Runs the motion of a nudge: commands every axis of the direction through a nested manual motion, which
	// inherits the mount, and keeps it until the session is asked to end. A diagonal whose second axis cannot
	// start is stopped as a whole. The commander's cleanup releases the axes and waits for the mount.
	async #nudge(context: OperationContext, mount: Mount, direction: MountNudgeDirection, motion: LeasedMotion): Promise<OperationResult<void>> {
		const [first, second] = NUDGE_AXES[direction]
		const started = await this.#commander.startManualMove(context, mount, first)

		// A command that failed to send may still have reached the driver, so the end has to verify the stop.
		if (started.ok || started.reason === 'commandFailed') motion.commanded()
		if (!started.ok) return started

		const handle = started.value

		if (second !== undefined) {
			const joined = await handle.move(second, true)

			if (!joined.ok) {
				await handle.stop()
				return joined
			}
		}

		motion.moving()
		await motion.ending
		return await handle.stop()
	}

	// Stops observing the mounts and the nudge leases; their operations belong to the operation registry,
	// whose disposal cancels them, stopping every nudge.
	[Symbol.dispose]() {
		this.#nudges[Symbol.dispose]()
		this.#commander.dispose()
	}
}

// Routes of the mount commands and nudge sessions.
export function createMountRoutes(mounts: MountCommands) {
	return {
		'/api/connections/:id/mounts/:deviceId': {
			// Pointing and motion state of a mount; 404 when the connection is not open or has no such mount.
			GET: (req) => mounts.state(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/mounts/:deviceId/slew': {
			// Slews a mount to an object resolved at the current time; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.slew(req.params.id, req.params.deviceId, (await req.json()) as MountSlewRequest, req.signal),
		},
		'/api/connections/:id/mounts/:deviceId/stop': {
			// Cancels the operation of a mount and stops its motion.
			POST: (req) => mounts.stop(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/mounts/:deviceId/slew-rate': {
			// Selects the speed preset of manual motion; the new preset arrives as a mount:updated event.
			POST: async (req) => mounts.setSlewRate(req.params.id, req.params.deviceId, (await req.json()) as MountSlewRateRequest),
		},
		'/api/connections/:id/mounts/:deviceId/nudge': {
			// Starts a nudge held by a lease; its changes arrive as mount:nudge and operation:updated events.
			POST: async (req) => mounts.startNudge(req.params.id, req.params.deviceId, (await req.json()) as MountNudgeRequest),
		},
		'/api/connections/:id/mounts/:deviceId/goto': {
			// Starts a goto to a coordinate; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.goTo(req.params.id, req.params.deviceId, (await req.json()) as MountGoToRequest),
		},
		'/api/connections/:id/mounts/:deviceId/flip': {
			// Starts a meridian flip to a coordinate; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.flip(req.params.id, req.params.deviceId, (await req.json()) as MountGoToRequest),
		},
		'/api/connections/:id/mounts/:deviceId/sync': {
			// Redefines where the mount points.
			POST: async (req) => mounts.sync(req.params.id, req.params.deviceId, (await req.json()) as MountSyncRequest),
		},
		'/api/connections/:id/mounts/:deviceId/park': {
			// Starts parking; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.park(req.params.id, req.params.deviceId, (await req.json()) as CommandRequest),
		},
		'/api/connections/:id/mounts/:deviceId/unpark': {
			// Starts unparking; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.unpark(req.params.id, req.params.deviceId, (await req.json()) as CommandRequest),
		},
		'/api/connections/:id/mounts/:deviceId/home': {
			// Starts a slew to the home position; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.home(req.params.id, req.params.deviceId, (await req.json()) as CommandRequest),
		},
		'/api/connections/:id/mounts/:deviceId/find-home': {
			// Starts the search for the home position; the outcome arrives as operation:updated events.
			POST: async (req) => mounts.findHome(req.params.id, req.params.deviceId, (await req.json()) as CommandRequest),
		},
		'/api/connections/:id/mounts/:deviceId/set-home': {
			// Stores the current position as the home position.
			POST: (req) => mounts.setHome(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/mounts/:deviceId/set-park': {
			// Stores the current position as the park position.
			POST: (req) => mounts.setPark(req.params.id, req.params.deviceId),
		},
		'/api/connections/:id/mounts/:deviceId/tracking': {
			// Switches tracking, answered once the mount reports it.
			POST: async (req) => mounts.setTracking(req.params.id, req.params.deviceId, (await req.json()) as MountTrackingRequest),
		},
		'/api/connections/:id/mounts/:deviceId/track-mode': {
			// Selects the tracking rate; the new rate arrives as a mount:updated event.
			POST: async (req) => mounts.setTrackMode(req.params.id, req.params.deviceId, (await req.json()) as MountTrackModeRequest),
		},
		'/api/connections/:id/mounts/:deviceId/site': {
			// Sends a site to the mount.
			POST: async (req) => mounts.setSite(req.params.id, req.params.deviceId, (await req.json()) as MountSiteRequest),
		},
		'/api/connections/:id/mounts/:deviceId/time': {
			// Sends a clock to the mount.
			POST: async (req) => mounts.setTime(req.params.id, req.params.deviceId, (await req.json()) as MountTimeRequest),
		},
		'/api/mounts/nudges': {
			// The nudge sessions still running, started by any tab.
			GET: () => Response.json(mounts.nudges()),
		},
		'/api/mounts/nudges/:token/heartbeat': {
			// Renews the lease of a running nudge.
			POST: (req) => mounts.heartbeatNudge(req.params.token),
		},
		'/api/mounts/nudges/:token/stop': {
			// Ends a nudge, or records a press that has not started yet as ended; idempotent.
			POST: (req) => mounts.stopNudge(req.params.token),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
