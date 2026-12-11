import type { MountState } from 'api'
import { sameSite, siteDistance } from 'nebulosa/src/astronomy/observer/location'
import { deg } from 'nebulosa/src/math/units/angle'
import { toKilometer } from 'nebulosa/src/math/units/distance'

// Comparison of the site a mount reports with the observing site of the profile: a mount converts coordinates with its
// own site, so a mount that never received the active site points and reports altitude for another place. The rule is the
// toolkit's (sameSite, siteDistance), which the server holds runs and iPolar to as well.

// Returns the observing site (latitude and longitude in degrees) in radians.
function observerRadians(observer: { readonly latitude: number; readonly longitude: number }) {
	return { latitude: deg(observer.latitude), longitude: deg(observer.longitude) }
}

// Returns whether the site a mount reports (latitude and longitude in radians) is another place than the observing
// site (latitude and longitude in degrees), by the toolkit's tolerance (sameSite).
export function mountSiteDiffers(site: Pick<MountState['site'], 'latitude' | 'longitude'>, observer: { readonly latitude: number; readonly longitude: number }): boolean {
	return !sameSite(site, observerRadians(observer))
}

// Returns the distance in kilometers along the ground between the site a mount reports (latitude and longitude in
// radians) and the observing site (latitude and longitude in degrees), the geodesic on the reference ellipsoid;
// elevations are ignored.
export function mountSiteDistance(site: Pick<MountState['site'], 'latitude' | 'longitude'>, observer: { readonly latitude: number; readonly longitude: number }): number {
	return toKilometer(siteDistance(site, observerRadians(observer)))
}
