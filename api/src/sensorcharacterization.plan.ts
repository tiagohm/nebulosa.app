import type { FlatExposureObservation } from 'nebulosa/src/imaging/analysis/flat/types'

// Acquisition plan of a Sensor Characterization session (sensorcharacterization.ts): what one operating point of a camera
// is measured from, the policy of the API rather than of the toolkit, whose characterizeSensor only analyzes. Bias pairs at
// the shortest exposure give the pedestal and the read noise; flat pairs at levels spaced geometrically from a few percent
// to most of the full scale give the photon transfer curve, the conversion gain, and the saturation, each with a pair of
// darks at its exposure; darks of several long exposures give the dark current when asked. The geometric spacing samples
// the low levels, where the read noise dominates the variance, as densely as the high ones. The exposure of a level is
// predicted by a fit through the origin of the signals already observed above the bias over their exposures, the sensor
// being linear there; the Flat Wizard's estimate is not used, since it keeps the exposure of the latest frame whenever
// that frame already lands in the range of the next level. Exposures are seconds, levels digital numbers (DN) or fractions of the full scale.

// Bias frames: 8 pairs at the shortest exposure of the camera, the read noise of each pair averaged.
export const BIAS_FRAMES = 16

// Flat levels, and the fractions of the full scale the lowest and the highest aim at, spaced geometrically between.
export const FLAT_LEVELS = 12
export const FLAT_LEVEL_RANGE: readonly [number, number] = [0.05, 0.9]

// Frames of each flat level, a pair whose difference cancels the fixed pattern, and the darks matched to its exposure.
export const FRAMES_PER_LEVEL = 2
export const DARKS_PER_LEVEL = 2

// Exposures of the darks that give the dark current, in seconds, and the frames of each.
export const DARK_CURRENT_EXPOSURES: readonly number[] = [60, 180, 300]
export const DARK_CURRENT_FRAMES = 2

// Relative distance from its target, of the signal above the bias, within which a flat frame is accepted for its level:
// the curve needs levels spread over the range, not exact ones, but the ranges of two neighbouring levels, 1.3 times
// apart, must never overlap, which holds below (1.3 − 1) / (1.3 + 1) ≈ 0.13.
export const LEVEL_TOLERANCE = 0.1

// Frames the search of the exposure of one level may take before it gives up on that level.
export const LEVEL_ATTEMPTS = 6

// Exposure of the first flat frame, in seconds, before any level was observed; clamped to the camera's range.
export const FIRST_FLAT_EXPOSURE = 0.1

// Fraction of the full scale above which a frame counts as clipped, never used to predict an exposure.
export const CLIPPED_LEVEL = 0.97

// Side of the square at the center of the sensor the analysis reads, in pixels: large enough for a variance within a
// fraction of a percent, small enough that every frame of a session fits in the memory of a worker.
export const ANALYSIS_SIDE = 512

// What a session acquires.
export interface SensorCharacterizationPlan {
	// Bias frames and their exposure, the shortest of the camera, in seconds.
	readonly bias: { readonly frames: number; readonly exposure: number }
	// Target of each flat level, a fraction of the full scale, lowest first.
	readonly levels: readonly number[]
	readonly framesPerLevel: number
	readonly darksPerLevel: number
	// Darks of long exposures for the dark current; absent when not asked.
	readonly darkCurrent?: { readonly exposures: readonly number[]; readonly frames: number }
}

// Returns count fractions spaced geometrically from range[0] to range[1], both included.
export function flatLevels(count: number = FLAT_LEVELS, [low, high]: readonly [number, number] = FLAT_LEVEL_RANGE): number[] {
	if (count <= 1) return [high]
	const ratio = (high / low) ** (1 / (count - 1))
	return Array.from({ length: count }, (_, index) => (index === count - 1 ? high : low * ratio ** index))
}

// Returns the plan of a session: the bias at the shortest exposure of the camera (minimumExposure, seconds; 1 ms when it
// reports none), the flat levels, and the darks of the dark current when darkCurrent.
export function characterizationPlan(minimumExposure: number | undefined, darkCurrent: boolean): SensorCharacterizationPlan {
	const exposure = minimumExposure !== undefined && minimumExposure > 0 ? minimumExposure : 0.001
	return { bias: { frames: BIAS_FRAMES, exposure }, levels: flatLevels(), framesPerLevel: FRAMES_PER_LEVEL, darksPerLevel: DARKS_PER_LEVEL, ...(darkCurrent && { darkCurrent: { exposures: DARK_CURRENT_EXPOSURES, frames: DARK_CURRENT_FRAMES } }) }
}

// Returns the frames a plan keeps, the searched flat frames that were discarded left out.
export function plannedFrames(plan: SensorCharacterizationPlan): number {
	const darks = plan.darkCurrent ? plan.darkCurrent.exposures.length * plan.darkCurrent.frames : 0
	return plan.bias.frames + plan.levels.length * (plan.framesPerLevel + plan.darksPerLevel) + darks
}

// Returns the exposure time a plan spends at least, in seconds: its darks of the dark current and the bias; the flats are
// left out, their exposures being found as they are taken.
export function plannedDarkExposure(plan: SensorCharacterizationPlan): number {
	let seconds = plan.bias.frames * plan.bias.exposure
	if (plan.darkCurrent) for (const exposure of plan.darkCurrent.exposures) seconds += exposure * plan.darkCurrent.frames
	return seconds
}

// Next exposure of a flat level: the exposure to take, with the end of the camera's range that forces it (its frame is then
// kept whatever its level, the level asked lying beyond what the camera can expose), or that no exposure can be estimated.
export type FlatExposureStep = { readonly status: 'expose'; readonly exposure: number; readonly bound?: 'minimum' | 'maximum' } | { readonly status: 'unreachable' }

// What the search of a level reads: the observed levels above the bias (approved, unclipped), the target of the level as a
// fraction of the full scale, the full scale and the bias in DN, and the exposure range of the camera in seconds.
export interface FlatExposureSearch {
	readonly observations: readonly FlatExposureObservation[]
	readonly target: number
	readonly fullScale: number
	readonly bias: number
	readonly exposureRange: readonly [number, number]
}

// Returns the signal range above the bias, in DN, a frame of a level is accepted within.
export function levelRange({ target, fullScale, bias }: Pick<FlatExposureSearch, 'target' | 'fullScale' | 'bias'>): readonly [number, number] {
	const signal = Math.max(0, target * fullScale - bias)
	return [signal * (1 - LEVEL_TOLERANCE), signal * (1 + LEVEL_TOLERANCE)]
}

// Returns the next exposure of a level from what was observed: FIRST_FLAT_EXPOSURE (clamped) before any observation, else
// the exposure the least-squares fit through the origin of the observed signals over their exposures gives the target of
// the level. A level beyond the camera's range is taken at the end it reaches, the shortest exposure giving a brighter
// frame than asked and the longest a dimmer one; observations that give no positive response make it unreachable.
export function nextFlatExposure(search: FlatExposureSearch): FlatExposureStep {
	const [minimum, maximum] = search.exposureRange
	const usable = search.observations.filter((observation) => observation.level > 0 && observation.exposure > 0)
	if (usable.length === 0) return { status: 'expose', exposure: Math.min(maximum, Math.max(minimum, FIRST_FLAT_EXPOSURE)) }

	let products = 0
	let squares = 0

	for (const { exposure, level } of usable) {
		products += exposure * level
		squares += exposure * exposure
	}

	const slope = products / squares
	const [low, high] = levelRange(search)
	if (!(slope > 0) || !(high > 0)) return { status: 'unreachable' }
	const exposure = (low + high) / 2 / slope
	if (exposure < minimum) return { status: 'expose', exposure: minimum, bound: 'minimum' }
	if (exposure > maximum) return { status: 'expose', exposure: maximum, bound: 'maximum' }
	return { status: 'expose', exposure }
}

// Whether a frame's signal above the bias, in DN, is accepted for a level.
export function acceptsLevel(signal: number, search: Pick<FlatExposureSearch, 'target' | 'fullScale' | 'bias'>) {
	const [low, high] = levelRange(search)
	return signal >= low && signal <= high
}

// Returns the even origin and the size of the square of side at most ANALYSIS_SIDE at the center of a frame of width by
// height pixels, so a CFA keeps the phase of its pattern.
export function analysisArea(width: number, height: number, side: number = ANALYSIS_SIDE): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
	const w = Math.max(2, Math.min(side, width) & ~1)
	const h = Math.max(2, Math.min(side, height) & ~1)
	return { x: ((width - w) >> 1) & ~1, y: ((height - h) >> 1) & ~1, width: w, height: h }
}
