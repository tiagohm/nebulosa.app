import { describe, expect, test } from 'bun:test'
import { MISSING } from '../format'
import { frameFullScale, frameReadings, frameScale } from './framereadings'

const METRICS = { stars: 1240, hfd: 2.41, fwhm: 2.2, background: 0.0189, noise: 0.001 }
const OPTICS = { focalLength: 400, pixelSize: { x: 3.76, y: 3.76 } }

// Returns the texts of the readings by label.
function texts(...args: Parameters<typeof frameReadings>) {
	return Object.fromEntries(frameReadings(...args).map((reading) => [reading.label, reading.text]))
}

describe('frame readings', () => {
	test('read pixels only while the optics are unknown, and the background in percent of an unknown full scale', () => {
		expect(texts(METRICS)).toEqual({ HFD: '2.41 px', FWHM: '2.20 px', Stars: '1,240', Bkg: '1.89 %' })
		expect(texts(METRICS, { optics: { focalLength: 400 }, binning: { x: 1, y: 1 } }).FWHM).toBe('2.20 px')
	})

	test('add arcseconds from the optics and the binning of the frame', () => {
		// 206.265 × 3.76 µm / 400 mm = 1.939″ per unbinned pixel.
		expect(frameScale({ optics: OPTICS })).toBeCloseTo(1.939, 3)
		expect(texts(METRICS, { optics: OPTICS, binning: { x: 1, y: 1 } })).toMatchObject({ HFD: '2.41 px · 4.7″', FWHM: '4.3″' })
		expect(texts(METRICS, { optics: OPTICS, binning: { x: 2, y: 2 } })).toMatchObject({ HFD: '2.41 px · 9.3″', FWHM: '8.5″' })
		const fwhm = frameReadings(METRICS, { optics: OPTICS, binning: { x: 2, y: 2 } })[1]
		expect(fwhm).toMatchObject({ unit: '″', digits: 1 })
		expect(fwhm.value).toBeCloseTo(2.2 * 2 * 1.939, 2)
	})

	test('read the background in ADU of an integer frame, and in percent of a floating-point one', () => {
		expect(frameFullScale({ bitpix: 16 })).toBe(65535)
		expect(frameFullScale({ bitpix: 8 })).toBe(255)
		expect(frameFullScale({ bitpix: -32 })).toBeUndefined()
		expect(texts(METRICS, { bitpix: 16 }).Bkg).toBe('1,239 ADU')
		expect(texts(METRICS, { bitpix: 8 }).Bkg).toBe('5 ADU')
		expect(texts(METRICS, { bitpix: -32 }).Bkg).toBe('1.89 %')
		expect(frameReadings(METRICS, { bitpix: 16 })[3]).toMatchObject({ unit: ' ADU', relative: true })
	})

	test('a frame without stars has no HFD nor FWHM', () => {
		expect(texts({ stars: 0, background: 0.01, noise: 0.001 }, { optics: OPTICS })).toMatchObject({ HFD: MISSING, FWHM: MISSING, Stars: '0' })
	})
})
