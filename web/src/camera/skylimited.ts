import type { SensorCharacterizationRecord } from 'api'
import { skyLimitedExposure } from 'nebulosa/src/astronomy/formulas'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'

// Sky-limited exposure hint of the last frame of Camera Acquisition: from the background Frame Metrics measured on a light
// and the Sensor Characterization of the same camera equipment and operating point, the exposure from which the sky noise
// swamps the read noise (skyLimitedExposure, read noise adding about 5 % to the noise there). The sky rate is the background
// above the bias in DN, less the dark signal when the dark current was characterized (negligible otherwise, for a cooled
// camera), turned into electrons by the conversion gain, per second of the frame. Both the frames and the characterization
// read the same files in the same digital numbers, so a driver that shifts 12- or 14-bit data into 16-bit words shifts both.
// A color sensor takes the median of its planes. Exposures are seconds, rates electrons per pixel per second.

// Operating point of a frame, which a characterization must match.
export interface SensorPoint {
	readonly gain: number
	readonly offset: number
	// Readout mode of the camera; empty or absent when it has none.
	readonly readoutMode?: string
	readonly binX: number
	readonly binY: number
}

// What the hint reads of a measured light.
export interface SkyLimitedFrame {
	// Background Frame Metrics measured, a fraction of the full scale of the frame's sample format.
	readonly background: number
	// BITPIX of the frame, which gives that full scale: 2^bitpix − 1 for integers, 65535 for floats.
	readonly bitpix: number
	// Exposure of the frame, seconds.
	readonly exposure: number
}

// Hint of a frame.
export interface SkyLimitedHint {
	// Exposure from which the frames are sky-limited, seconds.
	readonly exposure: number
	// Sky rate of the frame, e⁻/s/px.
	readonly skyRate: number
	// Whether the dark signal was subtracted with the characterized dark current, else assumed negligible.
	readonly darkSubtracted: boolean
	// Temperature the dark current was measured at, °C; absent without one.
	readonly darkTemperature?: number
}

// Returns the characterization of a camera's records that matches an operating point: every control it recorded equal
// (one the camera has not is absent from it), and the same binning; undefined without one.
export function matchingCharacterization(records: readonly SensorCharacterizationRecord[] | undefined, point: SensorPoint): SensorCharacterizationRecord | undefined {
	const readoutMode = point.readoutMode || undefined
	return records?.find((record) => (record.gain === undefined || record.gain === point.gain) && (record.offset === undefined || record.offset === point.offset) && record.readoutMode === readoutMode && record.binX === point.binX && record.binY === point.binY)
}

// Returns the median of the defined values, or undefined without one.
function medianOfDefined(values: readonly (number | undefined)[]) {
	const defined = values.filter((value): value is number => value !== undefined && Number.isFinite(value)).toSorted((a, b) => a - b)
	return defined.length > 0 ? medianOf(defined) : undefined
}

// Returns the hint of a measured light from the characterization of its operating point; undefined when the result has no
// conversion gain or read noise in electrons, or when the background is not above the bias and the dark signal, a sign
// of a wrong match.
export function skyLimitedHint({ background, bitpix, exposure }: SkyLimitedFrame, { result }: Pick<SensorCharacterizationRecord, 'result'>): SkyLimitedHint | undefined {
	const { planes } = result
	const conversion = medianOfDefined(planes.map((plane) => plane.gain?.conversion))
	const readNoise = medianOfDefined(planes.map((plane) => plane.readNoise.sensorElectrons ?? plane.readNoise.totalElectrons))
	const bias = medianOfDefined(planes.map((plane) => plane.bias.mean))
	const darkCurrent = planes.every((plane) => plane.darkCurrent !== undefined) ? medianOfDefined(planes.map((plane) => plane.darkCurrent?.mean)) : undefined
	if (conversion === undefined || readNoise === undefined || bias === undefined || !(conversion > 0) || !(exposure > 0)) return undefined

	const fullScale = bitpix > 0 ? 2 ** bitpix - 1 : 65535
	const dark = darkCurrent === undefined ? 0 : (darkCurrent * exposure) / conversion
	const skyRate = ((background * fullScale - bias - dark) * conversion) / exposure
	if (!(skyRate > 0)) return undefined
	const darkTemperature = medianOfDefined(planes.map((plane) => plane.darkCurrent?.temperature))
	return { exposure: skyLimitedExposure(readNoise, skyRate), skyRate, darkSubtracted: darkCurrent !== undefined, ...(darkTemperature !== undefined && { darkTemperature }) }
}
