import { dynamicRange, dynamicRangeInStops, saturationTime, signalToNoiseRatio, skyLimitedExposure } from 'nebulosa/src/astronomy/formulas'
import { newCheck, NON_NEGATIVE, optional, type Outcome, outcome, POSITIVE, ready, required } from './values'

// Camera & Signal calculators. Signal-to-Noise Ratio adds the noise of the signal, the sky background, the dark current,
// and the read noise of one exposure over an aperture of pixels. Dynamic Range compares the full well with the read
// noise. Saturation Time gives how long the brightest pixel takes to fill the full well. Sky-Limited Exposure gives the
// exposure from which the read noise adds less than about 5 % to the noise, from a sky rate or from the background of a
// frame read with its gain. Charges are electrons (e⁻), rates electrons per second, levels of a frame ADU, times seconds.

// Share of the noise the read noise adds at the sky-limited exposure, the criterion of skyLimitedExposure: the sky
// variance is 10 times the read noise variance there, so the noise is √(1 + 1/10) times the sky noise, ≈ 4.9 % more.
export const SKY_LIMITED_EXCESS = Math.sqrt(1 + 1 / 10) - 1

// Fields of Signal-to-Noise Ratio, as typed.
export interface SnrDraft {
	// Signal of the source in the aperture during the exposure, e⁻.
	readonly signal: string
	// Pixels of the aperture.
	readonly pixels: string
	// Sky background per pixel during the exposure, e⁻.
	readonly background: string
	// Dark current per pixel during the exposure, e⁻.
	readonly dark: string
	// Read noise per pixel, e⁻ RMS.
	readonly readNoise: string
}

// Results of Signal-to-Noise Ratio.
export interface SnrResult {
	// Signal-to-noise ratio of the exposure.
	readonly snr: number
	// Total noise, e⁻ RMS.
	readonly noise: number
	// Shares of the noise variance of each source, in [0, 1], summing to 1.
	readonly shares: { readonly signal: number; readonly background: number; readonly dark: number; readonly read: number }
	// How much the read noise adds to the noise of the other sources, as a fraction (0.05 is 5 % more).
	readonly readNoiseExcess: number
}

// Example of Signal-to-Noise Ratio: a faint galaxy of 5000 e⁻ over 20 pixels of a 300 s frame under a suburban sky.
export const SNR_EXAMPLE: SnrDraft = { signal: '5000', pixels: '20', background: '1200', dark: '30', readNoise: '1.6' }

// Computes Signal-to-Noise Ratio; an exposure without any noise has no finite ratio.
export function snr(draft: SnrDraft): Outcome<SnrResult> {
	const check = newCheck()
	const signal = required(check, 'Signal', draft.signal, NON_NEGATIVE)
	const pixels = required(check, 'Aperture pixels', draft.pixels, POSITIVE)
	const background = required(check, 'Sky background', draft.background, NON_NEGATIVE)
	const dark = required(check, 'Dark current', draft.dark, NON_NEGATIVE)
	const readNoise = required(check, 'Read noise', draft.readNoise, NON_NEGATIVE)

	return outcome(check, () => {
		const read = pixels * readNoise * readNoise
		const variance = signal + pixels * (background + dark) + read
		if (!(variance > 0)) return { status: 'unbounded', explanation: 'Without signal, background, dark current, or read noise there is no noise, so the ratio has no limit.' }
		const others = variance - read
		const share = (part: number) => part / variance
		return ready({
			snr: signalToNoiseRatio(signal, pixels, background, dark, readNoise),
			noise: Math.sqrt(variance),
			shares: { signal: share(signal), background: share(pixels * background), dark: share(pixels * dark), read: share(read) },
			readNoiseExcess: others > 0 ? Math.sqrt(variance / others) - 1 : Number.POSITIVE_INFINITY,
		})
	})
}

// Fields of Dynamic Range, as typed.
export interface DynamicRangeDraft {
	// Full well capacity, e⁻.
	readonly fullWell: string
	// Read noise, e⁻ RMS.
	readonly readNoise: string
}

// Results of Dynamic Range.
export interface DynamicRangeResult {
	// Full well over read noise.
	readonly ratio: number
	// The ratio in photographic stops, log₂.
	readonly stops: number
	// The ratio in decibels, 20 log₁₀.
	readonly decibels: number
}

// Example of Dynamic Range: a cooled CMOS camera at its lowest gain.
export const DYNAMIC_RANGE_EXAMPLE: DynamicRangeDraft = { fullWell: '50000', readNoise: '3.2' }

// Computes Dynamic Range.
export function dynamicRangeOf(draft: DynamicRangeDraft): Outcome<DynamicRangeResult> {
	const check = newCheck()
	const fullWell = required(check, 'Full well', draft.fullWell, POSITIVE)
	const readNoise = required(check, 'Read noise', draft.readNoise, POSITIVE)
	return outcome(check, () => ready({ ratio: dynamicRange(fullWell, readNoise), stops: dynamicRangeInStops(fullWell, readNoise), decibels: 20 * Math.log10(dynamicRange(fullWell, readNoise)) }))
}

// Fields of Saturation Time, as typed.
export interface SaturationDraft {
	// Full well capacity, e⁻.
	readonly fullWell: string
	// Rate of the brightest pixel (star, sky, and dark current together), e⁻/s.
	readonly rate: string
	// Exposure in seconds; optional, for how full the well gets.
	readonly exposure: string
}

// Results of Saturation Time.
export interface SaturationResult {
	// Exposure that fills the full well, in seconds.
	readonly time: number
	// Fraction of the full well the exposure fills, which saturates above 1; absent without an exposure.
	readonly fill: number | undefined
}

// Example of Saturation Time: the core of a bright star at 400 e⁻/s, in a 60 s frame.
export const SATURATION_EXAMPLE: SaturationDraft = { fullWell: '50000', rate: '400', exposure: '60' }

// Computes Saturation Time.
export function saturation(draft: SaturationDraft): Outcome<SaturationResult> {
	const check = newCheck()
	const fullWell = required(check, 'Full well', draft.fullWell, POSITIVE)
	const rate = required(check, 'Pixel rate', draft.rate, POSITIVE)
	const exposure = optional(check, 'Exposure', draft.exposure, POSITIVE)
	return outcome(check, () => ready({ time: saturationTime(fullWell, rate), fill: exposure === undefined ? undefined : (rate * exposure) / fullWell }))
}

// Where Sky-Limited Exposure takes the sky rate from: typed in e⁻/s, or read from the background of a frame.
export type SkySource = 'rate' | 'frame'

// Fields of Sky-Limited Exposure, as typed.
export interface SkyLimitedDraft {
	// Where the sky rate comes from.
	readonly source: SkySource
	// Read noise, e⁻ RMS.
	readonly readNoise: string
	// Sky rate per pixel, e⁻/s; read from a typed rate.
	readonly skyRate: string
	// Median background of a frame, ADU; read from a frame.
	readonly background: string
	// Bias level (offset) of the camera, ADU; read from a frame.
	readonly bias: string
	// Exposure of that frame in seconds; read from a frame.
	readonly frameExposure: string
	// Conversion gain at the frame's gain setting, e⁻/ADU; read from a frame.
	readonly gain: string
	// Exposure in seconds the operator plans; optional, for what the read noise adds to it.
	readonly planned: string
}

// Results of Sky-Limited Exposure.
export interface SkyLimitedResult {
	// Exposure from which the frames are sky-limited, in seconds.
	readonly exposure: number
	// Sky rate per pixel, e⁻/s, typed or read from the frame.
	readonly skyRate: number
	// How much the read noise adds to the sky noise at the planned exposure, as a fraction; absent without one.
	readonly plannedExcess: number | undefined
}

// Example of Sky-Limited Exposure: a 120 s frame whose background is 520 ADU over a bias of 500 ADU at 0.25 e⁻/ADU.
export const SKY_LIMITED_EXAMPLE: SkyLimitedDraft = { source: 'frame', readNoise: '1.6', skyRate: '0.5', background: '820', bias: '500', frameExposure: '120', gain: '0.25', planned: '180' }

// Computes Sky-Limited Exposure from its source of the sky rate; a background at or below the bias leaves no sky signal.
export function skyLimited(draft: SkyLimitedDraft): Outcome<SkyLimitedResult> {
	const check = newCheck()
	const readNoise = required(check, 'Read noise', draft.readNoise, POSITIVE)
	const typed = draft.source === 'rate' ? required(check, 'Sky rate', draft.skyRate, POSITIVE) : Number.NaN
	const background = draft.source === 'frame' ? required(check, 'Background', draft.background, NON_NEGATIVE) : Number.NaN
	const bias = draft.source === 'frame' ? required(check, 'Bias', draft.bias, NON_NEGATIVE) : Number.NaN
	const frameExposure = draft.source === 'frame' ? required(check, 'Frame exposure', draft.frameExposure, POSITIVE) : Number.NaN
	const gain = draft.source === 'frame' ? required(check, 'Gain', draft.gain, POSITIVE) : Number.NaN
	const planned = optional(check, 'Planned exposure', draft.planned, POSITIVE)

	return outcome(check, () => {
		if (draft.source === 'frame' && !(background > bias)) {
			const reason = 'Background must be above the bias, or the frame holds no sky signal.'
			return { status: 'invalid', reason, issues: [{ field: 'Background', reason }] }
		}

		const skyRate = draft.source === 'rate' ? typed : ((background - bias) * gain) / frameExposure
		return ready({ exposure: skyLimitedExposure(readNoise, skyRate), skyRate, plannedExcess: planned === undefined ? undefined : Math.sqrt(1 + (readNoise * readNoise) / (skyRate * planned)) - 1 })
	})
}
