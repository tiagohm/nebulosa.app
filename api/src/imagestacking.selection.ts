import { type SubframeQualityMetrics, type SubframeRejectionReason, type SubframeSelectionOptions, subframeRejectionReasons } from 'nebulosa/src/imaging/processing/subframe.selector'
import { medianBySelectionOf } from 'nebulosa/src/math/numerical/statistics'

// Quality selection of the frames of an Image Stacking project: the absolute thresholds of the toolkit's subframe
// selector, and thresholds relative to the median of the frame's filter group, which keep a rule independent of the
// rig and of the night (an HFD of 3 px is sharp at one focal length and soft at another). A relative threshold is a
// ratio to the group median: a frame fails it when its value lies beyond ratio × median, on the side the rule guards.
// Both kinds apply at once; a group of fewer than RELATIVE_SELECTION_MINIMUM_FRAMES measured frames has no median worth
// comparing with, and applies none of its relative thresholds.

// Fewest measured frames of a filter group for its relative thresholds to apply.
export const RELATIVE_SELECTION_MINIMUM_FRAMES = 5

// Thresholds relative to the median of the frame's filter group; each absent applies none, each > 0.
export interface StackingRelativeSelection {
	// Largest median HFD, as a multiple of the group's.
	readonly maxHfdRatio?: number
	// Largest median eccentricity, as a multiple of the group's.
	readonly maxEccentricityRatio?: number
	// Fewest stars, as a fraction of the group's.
	readonly minStarsRatio?: number
	// Largest background, as a multiple of the group's.
	readonly maxBackgroundRatio?: number
}

// Quality thresholds of a project: the absolute ones of the toolkit, and the relative ones.
export type StackingSelection = Pick<SubframeSelectionOptions, 'minStars' | 'minMedianSNR' | 'maxMedianHFD' | 'maxMedianEccentricity' | 'maxBackground'> & {
	// Thresholds relative to the median of the filter group; absent applies none.
	readonly relative?: StackingRelativeSelection
}

// Reason a frame fails a relative threshold.
export type StackingRelativeRejection = 'hfd-above-group' | 'eccentricity-above-group' | 'stars-below-group' | 'background-above-group'

// Reason a frame fails a quality threshold: an absolute one of the toolkit, or a relative one.
export type StackingRejectionReason = SubframeRejectionReason | StackingRelativeRejection

// Medians of the measured frames of a filter group; each absent when no frame measured it.
export interface StackingGroupMedians {
	// Frames measured.
	readonly frames: number
	// Median of the median HFDs, pixels.
	readonly hfd?: number
	// Median of the median eccentricities.
	readonly eccentricity?: number
	// Median star count.
	readonly stars?: number
	// Median of the estimated backgrounds, in the sample scale of the frames.
	readonly background?: number
}

// Returns the median of the finite values given, or undefined without one; the values are copied, never reordered.
function finiteMedian(values: readonly (number | undefined)[]) {
	const finite = values.filter((value): value is number => value !== undefined && Number.isFinite(value))
	return finite.length === 0 ? undefined : medianBySelectionOf(finite)
}

// Returns the medians of the qualities of the measured frames of one filter group.
export function stackingGroupMedians(qualities: readonly SubframeQualityMetrics[]): StackingGroupMedians {
	const hfd = finiteMedian(qualities.map((quality) => quality.medianHFD))
	const eccentricity = finiteMedian(qualities.map((quality) => quality.medianEccentricity))
	const stars = finiteMedian(qualities.map((quality) => quality.starCount))
	const background = finiteMedian(qualities.map((quality) => quality.estimatedBackground))
	return { frames: qualities.length, ...(hfd !== undefined && { hfd }), ...(eccentricity !== undefined && { eccentricity }), ...(stars !== undefined && { stars }), ...(background !== undefined && { background }) }
}

// Whether the relative thresholds of a selection ask for anything.
export function hasRelativeSelection(selection: StackingSelection) {
	return Object.values(selection.relative ?? {}).some((ratio) => ratio !== undefined)
}

// Whether a group of the medians given applies the relative thresholds.
export function appliesRelativeSelection(medians: StackingGroupMedians | undefined) {
	return medians !== undefined && medians.frames >= RELATIVE_SELECTION_MINIMUM_FRAMES
}

// Returns every threshold a frame of the quality given fails: the absolute ones in the toolkit's order, then the relative
// ones against the medians of its filter group, which apply only from RELATIVE_SELECTION_MINIMUM_FRAMES measured frames.
export function stackingRejectionReasons(quality: SubframeQualityMetrics, selection: StackingSelection, medians: StackingGroupMedians | undefined): StackingRejectionReason[] {
	const { relative, ...absolute } = selection
	const reasons: StackingRejectionReason[] = subframeRejectionReasons(quality, absolute)
	if (!relative || !medians || !appliesRelativeSelection(medians)) return reasons
	const { maxHfdRatio, maxEccentricityRatio, minStarsRatio, maxBackgroundRatio } = relative

	if (maxHfdRatio !== undefined && medians.hfd !== undefined && Number.isFinite(quality.medianHFD) && quality.medianHFD > maxHfdRatio * medians.hfd) reasons.push('hfd-above-group')
	if (maxEccentricityRatio !== undefined && medians.eccentricity !== undefined && quality.medianEccentricity !== undefined && quality.medianEccentricity > maxEccentricityRatio * medians.eccentricity) reasons.push('eccentricity-above-group')
	if (minStarsRatio !== undefined && medians.stars !== undefined && quality.starCount < minStarsRatio * medians.stars) reasons.push('stars-below-group')
	if (maxBackgroundRatio !== undefined && medians.background !== undefined && quality.estimatedBackground > maxBackgroundRatio * medians.background) reasons.push('background-above-group')
	return reasons
}
