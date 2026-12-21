import { expect, test } from 'bun:test'
import type { SubframeQualityMetrics } from 'nebulosa/src/imaging/processing/subframe.selector'
import { stackingGroupMedians, stackingRejectionReasons } from './imagestacking.selection'

// Quality of a frame with 100 stars, an HFD of hfd px, a little eccentric, on a dark sky, patched.
function quality(hfd: number, patch: Partial<SubframeQualityMetrics> = {}): SubframeQualityMetrics {
	return { starCount: 100, medianSNR: 30, medianHFD: hfd, medianEccentricity: 0.3, qualityScore: 1, estimatedBackground: 0.02, noise: 0.001, normalizedScore: 0.8, ...patch }
}

test('a relative threshold compares a frame with the median of its own filter group, whatever the seeing of another', () => {
	// L was taken in good seeing, Ha in poor seeing; each group has its own median.
	const l = stackingGroupMedians([2, 2.1, 1.9, 2, 2.2].map((hfd) => quality(hfd)))
	const ha = stackingGroupMedians([4, 4.2, 3.9, 4.1, 4].map((hfd) => quality(hfd)))
	expect(l).toEqual({ frames: 5, hfd: 2, eccentricity: 0.3, stars: 100, background: 0.02 })
	expect(ha.hfd).toBe(4)

	const selection = { relative: { maxHfdRatio: 1.3 } }
	expect(stackingRejectionReasons(quality(2.7), selection, l)).toEqual(['hfd-above-group'])
	expect(stackingRejectionReasons(quality(4.5), selection, ha)).toEqual([])
	expect(stackingRejectionReasons(quality(2.5), selection, l)).toEqual([])
})

test('stars, eccentricity, and background have relative thresholds of their own', () => {
	const medians = stackingGroupMedians([quality(2), quality(2), quality(2), quality(2), quality(2)])
	const selection = { relative: { minStarsRatio: 0.5, maxEccentricityRatio: 1.3, maxBackgroundRatio: 2 } }
	expect(stackingRejectionReasons(quality(2, { starCount: 40, medianEccentricity: 0.45, estimatedBackground: 0.05 }), selection, medians)).toEqual(['eccentricity-above-group', 'stars-below-group', 'background-above-group'])
	expect(stackingRejectionReasons(quality(2, { starCount: 60, medianEccentricity: 0.35, estimatedBackground: 0.03 }), selection, medians)).toEqual([])
})

test('absolute and relative thresholds both apply, the absolute ones named first', () => {
	const medians = stackingGroupMedians([2.4, 2.4, 2.4, 2.4, 2.4].map((hfd) => quality(hfd)))
	const selection = { maxMedianHFD: 2.5, relative: { maxHfdRatio: 1.3 } }
	// 2.6 px passes 1.3 × 2.4 but not the absolute 2.5 px; 3.2 px fails both.
	expect(stackingRejectionReasons(quality(2.6), selection, medians)).toEqual(['median-hfd-too-high'])
	expect(stackingRejectionReasons(quality(3.2), selection, medians)).toEqual(['median-hfd-too-high', 'hfd-above-group'])
})

test('a group of fewer than five measured frames applies no relative threshold', () => {
	const few = stackingGroupMedians([2, 2, 2, 2].map((hfd) => quality(hfd)))
	expect(few.frames).toBe(4)
	expect(stackingRejectionReasons(quality(9), { relative: { maxHfdRatio: 1.3 } }, few)).toEqual([])
	expect(stackingRejectionReasons(quality(9), { maxMedianHFD: 3, relative: { maxHfdRatio: 1.3 } }, few)).toEqual(['median-hfd-too-high'])
	expect(stackingRejectionReasons(quality(9), { relative: { maxHfdRatio: 1.3 } }, undefined)).toEqual([])
})

test('a frame without an HFD or an eccentricity fails no relative rule on it', () => {
	const medians = stackingGroupMedians([2, 2, 2, 2, 2].map((hfd) => quality(hfd)))
	expect(stackingRejectionReasons(quality(Infinity, { medianEccentricity: undefined }), { relative: { maxHfdRatio: 1.3, maxEccentricityRatio: 1.3 } }, medians)).toEqual([])
})
