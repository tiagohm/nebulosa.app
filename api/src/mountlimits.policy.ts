import { type HorizonSample, horizonMinimumAltitudeLookup } from 'nebulosa/src/astronomy/observer/horizon'
import { Ellipsoid, geodesicDistance } from 'nebulosa/src/astronomy/observer/location'
import type { PierSide } from 'nebulosa/src/devices/indi/device'
import { type Angle, deg, toDeg } from 'nebulosa/src/math/units/angle'
import { toMeter } from 'nebulosa/src/math/units/distance'
import { evaluateMountLimits } from 'nebulosa/src/observation/mount/limits'
import type { MountLimitDeclaration } from './equipment'
import type { HorizonPoint } from './workspace'

// Pure decisions of the mount limits (mountlimits.ts): whether a position of a mount respects the limits declared on its
// equipment and the horizon of the site it stands at, and which saved site that is. Nothing here reads a device, a
// clock, or the database. Angles of positions are radians; declarations and horizons are degrees, as they are stored.

// Largest distance between the site a mount reports and a saved site for the horizon of that site to apply, in meters:
// a site sent to the mount from the saved one matches exactly, and a hand-typed one rounds well within a kilometer.
export const SITE_MATCH_DISTANCE = 1000

// Position a mount points at, or would point at once slewed.
export interface MountPosition {
	// Geometric altitude, without refraction, in radians.
	readonly altitude: Angle
	// Azimuth, north through east, in radians.
	readonly azimuth: Angle
	// Declination of date, in radians.
	readonly declination: Angle
	// Hour angle, positive west and wrapped to ±π, in radians, with the side of the pier the mount stands on; both present
	// only for where a German mount points now, which the limit past the meridian is judged for.
	readonly hourAngle?: Angle
	readonly pierSide?: PierSide
}

// Horizon of the site a mount stands at, ready for lookups.
export interface MountHorizon {
	// Name of the site, for the messages.
	readonly name: string
	// Points of the horizon, in radians, for the planners that take them.
	readonly samples: readonly HorizonSample[]
	// Minimum altitude the sky is open at an azimuth, both in radians.
	readonly altitudeAt: (azimuth: Angle) => Angle
}

// What a mount is held to: its declared limits and the horizon of its site; either may be absent.
export interface MountLimitPolicy {
	readonly declaration?: MountLimitDeclaration
	readonly horizon?: MountHorizon
}

// Limit a position breaks.
export type MountLimitKind = 'horizon' | 'minimumAltitude' | 'maximumAltitude' | 'minimumDeclination' | 'maximumDeclination' | 'pastMeridian'

// A position outside the limits: which limit, and a phrase saying so for the refusals and notifications, such as
// "below the horizon of Home (32.0° at azimuth 112.0°)".
export interface MountLimitViolation {
	readonly kind: MountLimitKind
	readonly message: string
}

// Returns whether a policy holds a mount to anything: a declared limit or a horizon.
export function hasMountLimits(policy: MountLimitPolicy): boolean {
	return policy.horizon !== undefined || (policy.declaration !== undefined && Object.values(policy.declaration).some((value) => value !== undefined))
}

// Returns whether a policy needs the altitude of a position, which only a site can give: a horizon, or a declared
// altitude limit.
export function needsAltitude(policy: MountLimitPolicy): boolean {
	return policy.horizon !== undefined || policy.declaration?.minimumAltitude !== undefined || policy.declaration?.maximumAltitude !== undefined
}

// Returns the limit a position breaks, or undefined when it respects them all. The minimum altitude is the higher of the
// declared one (0° when absent) and the horizon at the azimuth of the position; the maximum altitude and the declination
// range are the declared ones. withAltitude false judges the declination only, for a mount that reports no site. The
// limit past the meridian is judged only for a position with an hour angle and a pier side of EAST or WEST: on the west
// side, where a German mount points east of the meridian, the hour angle past it is the hour angle itself, and on the
// east side its opposite.
export function mountLimitViolation(position: MountPosition, { declaration = {}, horizon }: MountLimitPolicy, withAltitude: boolean = true): MountLimitViolation | undefined {
	if (withAltitude) {
		const floor = deg(declaration.minimumAltitude ?? 0)
		const obstruction = horizon?.altitudeAt(position.azimuth)

		if (!(position.altitude >= floor && (obstruction === undefined || position.altitude >= obstruction))) {
			if (horizon && obstruction !== undefined && obstruction > floor) return { kind: 'horizon', message: `below the horizon of ${horizon.name} (${degrees(obstruction)}° at azimuth ${degrees(position.azimuth)}°)` }
			return { kind: 'minimumAltitude', message: `below the minimum altitude of ${degrees(floor)}°` }
		}
	}

	const side = position.hourAngle !== undefined && (position.pierSide === 'EAST' || position.pierSide === 'WEST') ? position.pierSide : undefined
	const pastMeridian = side === undefined || declaration.pastMeridianMinutes === undefined ? undefined : side === 'WEST' ? position.hourAngle : -position.hourAngle!

	const { violations } = evaluateMountLimits(
		{ hourAngle: pastMeridian, altitude: withAltitude ? position.altitude : undefined, declination: position.declination },
		{
			hourAngle: declaration.pastMeridianMinutes === undefined ? undefined : [-Math.PI, hourAngleOfMinutes(declaration.pastMeridianMinutes)],
			altitude: declaration.maximumAltitude === undefined ? undefined : [-Math.PI / 2, deg(declaration.maximumAltitude)],
			declination: declaration.minimumDeclination === undefined && declaration.maximumDeclination === undefined ? undefined : [deg(declaration.minimumDeclination ?? -90), deg(declaration.maximumDeclination ?? 90)],
		},
	)

	for (const { axis, value, minimum, maximum } of violations) {
		if (axis === 'hourAngle') return { kind: 'pastMeridian', message: `${minutesOf(value)} min past the meridian on the ${side === 'WEST' ? 'west' : 'east'} side of the pier, beyond the limit of ${minutesOf(maximum)} min` }
		if (axis === 'altitude') return { kind: 'maximumAltitude', message: `above the maximum altitude of ${degrees(maximum)}°` }
		if (axis === 'declination') return value < minimum ? { kind: 'minimumDeclination', message: `below the minimum declination of ${degrees(minimum)}°` } : { kind: 'maximumDeclination', message: `above the maximum declination of ${degrees(maximum)}°` }
	}

	return undefined
}

// Returns the horizon of a saved site ready for lookups, or undefined when it has none.
export function mountHorizon(name: string, points: readonly HorizonPoint[] | undefined): MountHorizon | undefined {
	if (!points || points.length === 0) return undefined
	const samples = points.map(({ azimuth, altitude }) => ({ azimuth: deg(azimuth), minimumAltitude: deg(altitude) }))
	return { name, samples, altitudeAt: horizonMinimumAltitudeLookup(samples) }
}

// Returns the saved site at a position, in degrees: the nearest one within SITE_MATCH_DISTANCE along the WGS84
// geodesic, the ellipsoid the sites are kept on, or undefined.
export function siteAt<S extends { readonly latitude: number; readonly longitude: number }>(sites: readonly S[], latitude: number, longitude: number): S | undefined {
	let nearest: S | undefined
	let distance = SITE_MATCH_DISTANCE

	for (const site of sites) {
		const d = toMeter(geodesicDistance({ latitude: deg(site.latitude), longitude: deg(site.longitude) }, { latitude: deg(latitude), longitude: deg(longitude) }, Ellipsoid.WGS84))
		if (d <= distance) {
			nearest = site
			distance = d
		}
	}

	return nearest
}

// Returns the hour angle of minutes of time, in radians: 1 min is 15′.
export function hourAngleOfMinutes(minutes: number): Angle {
	return deg(minutes / 4)
}

// Formats an hour angle in radians as minutes of time with one decimal, for the messages.
function minutesOf(hourAngle: Angle) {
	return (toDeg(hourAngle) * 4).toFixed(1)
}

// Formats an angle in radians as degrees with one decimal, for the messages.
function degrees(angle: Angle) {
	return toDeg(angle).toFixed(1)
}
