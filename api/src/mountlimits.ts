import { equatorialToHorizontal } from 'nebulosa/src/astronomy/coordinates/coordinate'
import type { HorizonSample } from 'nebulosa/src/astronomy/observer/horizon'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { type Time, timeNow } from 'nebulosa/src/astronomy/time/time'
import { SIDEREAL_DRIFT_RATE } from 'nebulosa/src/core/constants'
import type { Mount } from 'nebulosa/src/devices/indi/device'
import { type Angle, deg, normalizePI, toDeg } from 'nebulosa/src/math/units/angle'
import { type ClientResolver, type CommandRefusal, findDevice, refusal } from './commands'
import type { DeviceRegistry } from './devices'
import type { EquipmentRegistry } from './equipment'
import { hasMountLimits, hourAngleOfMinutes, type MountHorizon, mountHorizon, type MountLimitPolicy, mountLimitViolation, type MountPosition, needsAltitude, siteAt } from './mountlimits.policy'
import type { OperationKind, OperationRegistry } from './operations'
import type { ServerEvent } from './websocket'
import type { ObservingSite } from './workspace'

// Mount limits: the limits declared on the equipment of a mount (a minimum and maximum altitude, a declination range, and
// how far a German mount may track past the meridian) and the horizon of the saved site the mount stands at, always in
// force for every connected mount. Before a slew, the
// mount commands, Mount Remote Control, Target Centering, the GoTo dithers, and the pointing sessions ask refusal for the
// target; enabling tracking asks positionRefusal. While a mount tracks, a watcher re-evaluates where it points every
// second and on every report of it, and once it leaves the limits stops its tracking at once, outside the arbiter, as a
// stop is a safety command: whatever holds the mount (a capture, a reservation) is not cancelled and fails on its own.
//
// The site is the one the mount reports, as every server-side caller of a mount uses it: its horizon applies when it is
// within SITE_MATCH_DISTANCE of a saved site, which Send Active Site to Mount guarantees. A mount that reports no site has
// only its declination limits judged; a slew is refused when it has altitude limits to judge. Altitudes are geometric,
// at the host clock.
//
// The limit past the meridian depends on the side of the pier, which the mount chooses when it slews: it is never judged
// for a slew, only for where a mount that reports a site and its pier side, and is neither alt-azimuth nor a fork, points
// now. The Meridian Flip Executor reads it (pastMeridianSeconds) so a flip ends before it.

// Operations during which a mount is moved by a command, so its position is not one it tracks (as the Meridian Flip
// Monitor reads them).
const MOTION_KINDS: ReadonlySet<OperationKind> = new Set<OperationKind>(['mount.slew', 'mount.goto', 'mount.flip', 'mount.park', 'mount.unpark', 'mount.home', 'mount.findHome', 'mount.remoteMove', 'mount.tppa', 'mount.targetCentering', 'mount.pointingModel', 'mount.pointingVerification'])

// Event published when the watcher stops the tracking of a mount at a limit.
export interface MountLimitsStoppedEvent {
	readonly type: 'mountLimits:stopped'
	readonly connectionId: string
	readonly deviceId: string
	// Name of the mount.
	readonly mountName: string
	// The limit it reached, as a phrase ("below the horizon of Home (32.0° at azimuth 112.0°)").
	readonly message: string
	// When the tracking was stopped, Unix milliseconds.
	readonly at: number
}

// What a planner of slews of a mount respects (MountLimits.planConstraints), in radians.
export interface MountPlanConstraints {
	// Declared minimum and maximum geometric altitude.
	readonly minimumAltitude?: Angle
	readonly maximumAltitude?: Angle
	// Declared declination range, of date.
	readonly declination?: readonly [minimum: Angle, maximum: Angle]
	// Horizon of the saved site the mount reports.
	readonly horizon?: readonly HorizonSample[]
}

// Options of the watcher.
export interface MountLimitsOptions {
	// Interval of the evaluation of the watched mounts, in milliseconds.
	readonly tickInterval: number
}

// Default options: an evaluation every second, a tracked target moving at most 15″ meanwhile.
export const DEFAULT_MOUNT_LIMITS_OPTIONS: MountLimitsOptions = { tickInterval: 1000 }

// Equipment lookups the limits need: the record a mount resolves to and its declared limits.
export type MountLimitsEquipment = Pick<EquipmentRegistry, 'equipmentOf' | 'mountLimits'>

// Mount limits of every open connection, and the watcher that stops tracking at them.
export class MountLimits implements Disposable {
	// Mounts reported since they connected, by key, re-evaluated by every tick.
	readonly #watched = new Map<string, { readonly connectionId: string; readonly deviceId: string }>()
	// Keys of the mounts whose tracking was stopped and that still report tracking, so a crossing is stopped and
	// published once.
	readonly #stopping = new Set<string>()
	// Horizons of the saved sites ready for lookups, by site id and revision.
	readonly #horizons = new Map<string, MountHorizon | undefined>()
	// Evaluates the watched mounts.
	readonly #timer: ReturnType<typeof setInterval>

	// Creates the limits over the devices of every open connection: equipment resolves the declared limits, sites lists the
	// saved observing sites, operations tells which mounts a command moves, and publish receives every event synchronously.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly equipment: MountLimitsEquipment,
		readonly sites: () => readonly ObservingSite[],
		readonly operations: OperationRegistry,
		readonly publish: (event: MountLimitsStoppedEvent) => void,
		readonly options: MountLimitsOptions = DEFAULT_MOUNT_LIMITS_OPTIONS,
	) {
		this.#timer = setInterval(() => this.#tick(), options.tickInterval)
	}

	// Returns the refusal of a slew of a mount of an open connection to a target of date (right ascension and declination
	// in radians, JNOW) at time, 422 outsideLimits, or undefined when its limits allow it.
	refusal(mount: Mount, rightAscension: Angle, declination: Angle, time: Time = timeNow(true)): CommandRefusal | undefined {
		const policy = this.#policy(mount)
		if (!hasMountLimits(policy)) return undefined
		const located = locatedAt(mount)
		if (!located && needsAltitude(policy)) return refusal(`${mount.name} reports no site, so its altitude limits cannot be judged; send the active site to it`, 422, 'outsideLimits')
		const violation = mountLimitViolation(position(mount, rightAscension, declination, time), policy, located)
		return violation && refusal(`The target is ${violation.message}`, 422, 'outsideLimits')
	}

	// Returns what a planner of slews of a mount respects: the declared altitude and declination limits, in radians, and
	// the horizon of the saved site it reports; each absent when it does not apply.
	planConstraints(mount: Mount): MountPlanConstraints {
		const { declaration = {}, horizon } = this.#policy(mount)
		const { minimumAltitude, maximumAltitude, minimumDeclination, maximumDeclination } = declaration
		return {
			...(minimumAltitude !== undefined && { minimumAltitude: deg(minimumAltitude) }),
			...(maximumAltitude !== undefined && { maximumAltitude: deg(maximumAltitude) }),
			...((minimumDeclination !== undefined || maximumDeclination !== undefined) && { declination: [deg(minimumDeclination ?? -90), deg(maximumDeclination ?? 90)] as const }),
			...(horizon && { horizon: horizon.samples }),
		}
	}

	// Returns the limit past the meridian declared on the equipment of a mount, in clock seconds after the transit of a
	// target tracked at the sidereal rate, or undefined when none is declared.
	pastMeridianSeconds(mount: Mount): number | undefined {
		const minutes = this.#policy(mount).declaration?.pastMeridianMinutes
		return minutes === undefined ? undefined : hourAngleOfMinutes(minutes) / SIDEREAL_DRIFT_RATE
	}

	// Returns the refusal of tracking where a mount of an open connection points now, 422 outsideLimits, or undefined when
	// its limits allow it.
	positionRefusal(mount: Mount): CommandRefusal | undefined {
		const violation = this.#violation(mount)
		return violation === undefined ? undefined : refusal(`${mount.name} points ${violation}; slew it inside its limits first`, 422, 'outsideLimits')
	}

	// Observes the events of the process: a reported mount is watched and evaluated at once, and one that is removed or
	// whose connection closed is forgotten.
	consume(event: ServerEvent) {
		switch (event.type) {
			case 'mount:updated': {
				const key = keyOf(event.state.connectionId, event.state.id)
				if (!this.#watched.has(key)) this.#watched.set(key, { connectionId: event.state.connectionId, deviceId: event.state.id })
				this.#evaluate(key)
				break
			}
			case 'device:removed':
				this.#forget(keyOf(event.connectionId, event.id))
				break
			case 'connection:close':
				for (const [key, watched] of this.#watched) if (watched.connectionId === event.id) this.#forget(key)
				break
		}
	}

	// Stops the watcher.
	[Symbol.dispose]() {
		clearInterval(this.#timer)
		this.#watched.clear()
		this.#stopping.clear()
	}

	// Evaluates every watched mount; a failure of one is logged and the others still are.
	#tick() {
		for (const key of Array.from(this.#watched.keys())) {
			try {
				this.#evaluate(key)
			} catch (error) {
				console.warn('mount limits: a mount could not be evaluated', error)
			}
		}
	}

	// Stops the tracking of a watched mount that tracks outside its limits, once per crossing.
	#evaluate(key: string) {
		const watched = this.#watched.get(key)
		if (!watched) return
		const mount = findDevice(this, watched.connectionId, 'mount', watched.deviceId)

		if (!mount?.connected || !mount.tracking) {
			this.#stopping.delete(key)
			return
		}

		if (this.#stopping.has(key) || mount.parked || mount.parking || mount.slewing || mount.moving || mount.homing || this.#moved(watched.connectionId, watched.deviceId)) return
		const violation = this.#violation(mount)
		if (violation === undefined) return

		this.#stopping.add(key)
		this.devices.mounts.tracking(mount, false)
		this.publish({ type: 'mountLimits:stopped', connectionId: watched.connectionId, deviceId: watched.deviceId, mountName: mount.name, message: violation, at: Date.now() })
	}

	// Returns the limit where a mount points now breaks, as a phrase, or undefined; the limit past the meridian is judged
	// with the side of the pier it reports.
	#violation(mount: Mount) {
		const policy = this.#policy(mount)
		if (!hasMountLimits(policy) || !mount.hasEquatorialCoordinate) return undefined
		const { rightAscension, declination } = mount.equatorialCoordinate
		return mountLimitViolation(position(mount, rightAscension, declination, timeNow(true), true), policy, locatedAt(mount))?.message
	}

	// Returns what a mount is held to: the limits declared on its equipment and the horizon of the saved site it reports.
	#policy(mount: Mount): MountLimitPolicy {
		const connectionId = this.devices.connectionOf(mount)
		const equipmentId = connectionId === undefined ? undefined : this.equipment.equipmentOf(mount, connectionId)
		const declaration = equipmentId === undefined ? undefined : this.equipment.mountLimits(equipmentId)
		const horizon = locatedAt(mount) ? this.#horizonAt(toDeg(mount.geographicCoordinate.latitude), toDeg(mount.geographicCoordinate.longitude)) : undefined
		return { declaration, horizon }
	}

	// Returns the horizon of the saved site at a position in degrees, or undefined when no saved site is there or it has no
	// horizon.
	#horizonAt(latitude: number, longitude: number) {
		const site = siteAt(this.sites(), latitude, longitude)
		if (!site) return undefined
		const key = `${site.id}:${site.revision}`
		if (!this.#horizons.has(key)) this.#horizons.set(key, mountHorizon(site.name, site.horizon))
		return this.#horizons.get(key)
	}

	// Returns whether a motion operation moves a mount now.
	#moved(connectionId: string, deviceId: string) {
		return this.operations.running().some((operation) => MOTION_KINDS.has(operation.kind) && operation.devices.some((device) => device.connectionId === connectionId && device.deviceId === deviceId))
	}

	// Forgets a watched mount.
	#forget(key: string) {
		this.#watched.delete(key)
		this.#stopping.delete(key)
	}
}

// Key of a watched mount.
function keyOf(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Returns whether a mount reports a site; latitude and longitude both zero stand for none, as drivers leave them.
function locatedAt(mount: Mount) {
	const { latitude, longitude } = mount.geographicCoordinate
	return mount.hasGeographicCoordinate && !(latitude === 0 && longitude === 0)
}

// Returns the altitude of where a mount points at time, radians, from the site it reports; undefined when it reports none.
export function mountAltitude(mount: Mount, time: Time = timeNow(true)): Angle | undefined {
	if (!locatedAt(mount)) return undefined
	const { rightAscension, declination } = mount.equatorialCoordinate
	return position(mount, rightAscension, declination, time).altitude
}

// Returns the position of a target of date (radians, JNOW) for a mount at time, from the site it reports. pointed adds the
// hour angle and the side of the pier where the mount points now, when it reports a site and its pier side and is neither
// alt-azimuth nor a fork.
function position(mount: Mount, rightAscension: Angle, declination: Angle, time: Time, pointed: boolean = false): MountPosition {
	const { latitude, longitude } = mount.geographicCoordinate
	const lst = localSiderealTime(time, longitude)
	const [azimuth, altitude] = equatorialToHorizontal(rightAscension, declination, latitude, lst)
	const sided = pointed && locatedAt(mount) && mount.hasPierSide && mount.mountType !== 'ALTAZ' && mount.mountType !== 'EQ_FORK'
	return { altitude, azimuth, declination, ...(sided && { hourAngle: normalizePI(lst - rightAscension), pierSide: mount.pierSide }) }
}
