import type { CaptureFrameSummary, FrameMetrics } from 'api'
import { pixelScale } from 'nebulosa/src/astronomy/formulas'
import { formatCount, formatFixed, MISSING } from '../format'

// Readings of a measured light frame in the units an operator compares: the half-flux diameter in pixels and, once the
// optics of the frame are known, in arcseconds; the FWHM in arcseconds, else in pixels; the stars; and the background in
// ADU of an integer frame, else in percent of its full scale, which is what a floating-point frame holds. The HFD is
// never called FWHM: the two are equal only for a Gaussian star, whose half-flux radius is FWHM/2. The frame line of a
// camera tab, the run console of Tonight, and its frame strip read them here.

// What a frame says of its scales: the optics and binning its capture used, and its FITS BITPIX.
export type FrameFacts = Partial<Pick<CaptureFrameSummary, 'optics' | 'binning' | 'bitpix'>>

// One reading of a measured frame.
export interface FrameReading {
	// Name of the quantity.
	readonly label: 'HFD' | 'FWHM' | 'Stars' | 'Bkg'
	// Value with its unit, such as "2.41 px · 3.1″"; MISSING when the frame has none.
	readonly text: string
	// Value a deviation from a median is taken over, in the unit of unit; undefined when the frame has none.
	readonly value?: number
	// Decimals of a deviation in the unit of the value.
	readonly digits: number
	// Unit of the value and of its deviation, with the space before it when it takes one; empty for a count.
	readonly unit: string
	// Whether a deviation reads relative, in percent of the median, rather than in the unit.
	readonly relative: boolean
}

// Returns the image scale of a frame in arcseconds per pixel: its unbinned pixel size times its binning over its focal
// length, a pixel that is not square taking the mean of its sides; undefined when the optics or the pixel size are
// unknown.
export function frameScale(frame: FrameFacts | undefined): number | undefined {
	const optics = frame?.optics
	if (!optics?.pixelSize) return undefined
	const binning = frame?.binning ?? { x: 1, y: 1 }
	return pixelScale((optics.pixelSize.x * binning.x + optics.pixelSize.y * binning.y) / 2, optics.focalLength)
}

// Returns the full scale of a frame in ADU, the value a background fraction of 1 stands for: 2^BITPIX − 1 for an
// integer frame (BITPIX 8, 16, or 32); undefined for a floating-point frame (BITPIX −32 or −64), normalized to 1, or one
// whose BITPIX is unknown.
export function frameFullScale(frame: FrameFacts | undefined): number | undefined {
	const bitpix = frame?.bitpix
	return bitpix !== undefined && bitpix > 0 ? 2 ** bitpix - 1 : undefined
}

// Returns the readings of a measurement of a frame: HFD, FWHM, stars, and background, in the units the frame's facts
// allow (see the module description). Every value of a frame of the same facts is in the same unit, so the deviations of
// a session are taken over the readings of its frames.
export function frameReadings(metrics: FrameMetrics, frame?: FrameFacts): readonly FrameReading[] {
	const scale = frameScale(frame)
	const fullScale = frameFullScale(frame)
	const { hfd, fwhm, stars, background } = metrics
	const hfdText = hfd === undefined ? MISSING : scale === undefined ? `${formatFixed(hfd, 2)} px` : `${formatFixed(hfd, 2)} px · ${formatFixed(hfd * scale, 1)}″`
	const fwhmValue = fwhm === undefined ? undefined : scale === undefined ? fwhm : fwhm * scale
	const fwhmText = fwhmValue === undefined ? MISSING : scale === undefined ? `${formatFixed(fwhmValue, 2)} px` : `${formatFixed(fwhmValue, 1)}″`
	const backgroundValue = fullScale === undefined ? background * 100 : background * fullScale
	const backgroundText = fullScale === undefined ? `${formatFixed(backgroundValue, 2)} %` : `${formatCount(Math.round(backgroundValue))} ADU`

	return [
		{ label: 'HFD', text: hfdText, value: hfd, digits: 2, unit: ' px', relative: false },
		{ label: 'FWHM', text: fwhmText, value: fwhmValue, digits: scale === undefined ? 2 : 1, unit: scale === undefined ? ' px' : '″', relative: false },
		{ label: 'Stars', text: formatCount(stars), value: stars, digits: 0, unit: '', relative: true },
		{ label: 'Bkg', text: backgroundText, value: backgroundValue, digits: fullScale === undefined ? 2 : 0, unit: fullScale === undefined ? ' %' : ' ADU', relative: true },
	]
}
