import type { MountState } from 'api'
import { sameSite, geodesicDistance } from 'nebulosa/src/astronomy/observer/location'
import { deg } from 'nebulosa/src/math/units/angle'
import { toKilometer } from 'nebulosa/src/math/units/distance'

// Comparison of the site a mount reports with the observing site of the profile: a mount converts coordinates with its
// own site, so a mount that never received the active site points and reports altitude for another place, and one that
// reports none keeps the operations that need its site from starting.

export type Site = Pick<MountState['site'], 'latitude' | 'longitude'>

// Returns the observing site (latitude and longitude in degrees) in radians.
function observerRadians(observer: Site) {
	return { latitude: deg(observer.latitude), longitude: deg(observer.longitude) }
}

// Returns whether a mount reports no site: a site at latitude and longitude 0 is one the driver never reported, as the
// server reads it.
export function mountReportsNoSite({ site }: { readonly site: Site }): boolean {
	return site.latitude === 0 && site.longitude === 0
}

// Returns whether the site a mount reports (latitude and longitude in radians) is another place than the observing
// site (latitude and longitude in degrees), by the toolkit's tolerance (sameSite).
export function mountSiteDiffers(site: Site, observer: Site): boolean {
	return !sameSite(site, observerRadians(observer))
}

// Returns the distance in kilometers along the ground between the site a mount reports (latitude and longitude in
// radians) and the observing site (latitude and longitude in degrees), the geodesic on the reference ellipsoid;
// elevations are ignored.
export function mountSiteDistance(site: Site, observer: Site): number {
	return toKilometer(geodesicDistance(site, observerRadians(observer)))
}
