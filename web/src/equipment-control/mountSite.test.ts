import { expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { mountReportsNoSite, mountSiteDiffers } from './mountSite'

test('a mount at latitude and longitude 0 reports no site', () => {
	expect(mountReportsNoSite({ site: { latitude: 0, longitude: 0 } })).toBeTrue()
	expect(mountReportsNoSite({ site: { latitude: deg(-20.25), longitude: 0 } })).toBeFalse()
	expect(mountReportsNoSite({ site: { latitude: 0, longitude: deg(-43.8) } })).toBeFalse()
})

test('the site a mount reports is compared with the observing site in degrees', () => {
	const site = { latitude: deg(-20.25), longitude: deg(-43.8) }
	expect(mountSiteDiffers(site, { latitude: -20.25, longitude: -43.8 })).toBeFalse()
	expect(mountSiteDiffers(site, { latitude: -22.4, longitude: -45.45 })).toBeTrue()
	expect(mountSiteDiffers({ latitude: 0, longitude: 0 }, { latitude: -20.25, longitude: -43.8 })).toBeTrue()
})
