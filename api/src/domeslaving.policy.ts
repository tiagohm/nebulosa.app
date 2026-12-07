import { type Angle, deg } from 'nebulosa/src/math/units/angle'
import { domeAzimuthError, domeSlitForEquatorialMount, isDomeMoveRequired } from 'nebulosa/src/observation/dome/slit'

// Pure decisions of dome slaving by Nebulosa (domeslaving.ts): where the slit of a dome has to be for the mount to look
// out through it, whether the dome has to move, and whether it is ready for an exposure. Nothing here reads a device or a
// clock. Angles of positions are radians; the geometry is metres, its tolerance degrees and interval seconds, as the
// operator enters them.

// Geometry of a dome and of the German equatorial mount inside it, as INDI's DOME_MEASUREMENTS states it, with how closely
// and how often the slit is kept on the telescope (the Dome geometry relation of the Equipment Setup).
export interface DomeSlavingGeometry {
	// Radius of the dome, in metres, > 0.
	readonly radius: number
	// Displacement of the intersection of the mount's axes from the centre of the dome, in metres, north, east, and up
	// positive.
	readonly northDisplacement: number
	readonly eastDisplacement: number
	readonly upDisplacement: number
	// Offset of the optical axis from the intersection of the axes along the declination axis, in metres, towards the west
	// of the pier with the tube on the west side; 0 for a tube on the axes, such as a fork or an altazimuth mount.
	readonly otaOffset: number
	// Largest distance of the dome from where the slit has to be before it moves, in degrees, > 0.
	readonly tolerance: number
	// Seconds between two checks of where the slit has to be while nothing reports a change, > 0.
	readonly interval: number
}

// Where a mount points, as the dome follows it.
export interface FollowedMount {
	// Right ascension and declination of date, in radians.
	readonly rightAscension: Angle
	readonly declination: Angle
	// Geodetic latitude of the site it reports, in radians.
	readonly latitude: Angle
	// Local sidereal time at that site, in radians.
	readonly localSiderealTime: Angle
	// Side of the pier it reports; anything but EAST is taken as WEST, the side of a mount that does not tell.
	readonly pierSide: 'EAST' | 'WEST' | 'NEITHER'
}

// Returns the azimuth the slit of the dome has to be at for the mount, in radians north through east, or undefined when its
// optical ray never leaves the dome.
export function slitTarget(mount: Readonly<FollowedMount>, geometry: Readonly<DomeSlavingGeometry>): Angle | undefined {
	const side = mount.pierSide === 'EAST' ? 'EAST' : 'WEST'
	return domeSlitForEquatorialMount({ ...mount, side }, geometry)?.azimuth
}

// Returns whether the dome at azimuth (radians) is further than the tolerance from the target (radians).
export function domeMoveRequired(azimuth: Angle, target: Angle, geometry: Pick<DomeSlavingGeometry, 'tolerance'>): boolean {
	return isDomeMoveRequired(azimuth, target, deg(geometry.tolerance))
}

// Returns the signed distance from the dome at azimuth to the target, in radians in [−π, π], positive eastwards.
export function domeError(azimuth: Angle, target: Angle): Angle {
	return domeAzimuthError(azimuth, target)
}

// Returns whether a dome is ready for an exposure: still, and within the tolerance of the target.
export function domeReady(azimuth: Angle, target: Angle, moving: boolean, geometry: Pick<DomeSlavingGeometry, 'tolerance'>): boolean {
	return !moving && !domeMoveRequired(azimuth, target, geometry)
}
