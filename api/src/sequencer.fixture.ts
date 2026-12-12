import { deg, hour } from 'nebulosa/src/math/units/angle'
import type { SequencerBlock, SequencerPlan, SequencerSettings, SequencerTarget } from './sequencer.plan'
import { DEFAULT_STAR_ACCEPTANCE, DEFAULT_STAR_DETECTION_SETTINGS } from './stars'

// Plans of the Sequencer for the tests: settings every tool accepts, a target, and a block, each patched by the test that
// needs something else. Ids are stable strings, so an expected sequence of actions can name them.

// Camera settings of the frames of the tools, full frame and unbinned.
const FRAME = { exposureTime: 2, gain: 0, offset: 0, binX: 1, binY: 1, subframe: false, x: 0, y: 0, width: 0, height: 0, frameFormat: '' }

// Settings of every tool, as a profile would give them.
export const SAMPLE_SETTINGS: SequencerSettings = {
	capture: { format: 'FITS', measure: false },
	autoFocus: { capture: FRAME, detection: { detector: DEFAULT_STAR_DETECTION_SETTINGS, acceptance: DEFAULT_STAR_ACCEPTANCE }, fittingMode: 'HYPERBOLIC', initialOffsetSteps: 4, stepSize: 100, reversed: false, rmsdThreshold: 0, settleDelay: 0, measureTimeout: 30, restoreOnStop: true },
	centering: { capture: FRAME, solving: { strategy: 'assisted' }, tolerance: deg(1 / 60), maximumCorrections: 3, noSolutionRetries: 1, maximumFrames: 6, settleDelay: 2, maximumCorrection: deg(10), blindRetry: false, orientationTolerance: deg(1) },
	guiding: { exposure: 2000, camera: { gain: 0, offset: 0, binX: 1, binY: 1, subframe: false, x: 0, y: 0, width: 0, height: 0, frameFormat: '' }, trackingMode: 'singleStar', settle: { pixels: 1.5, time: 10, timeout: 60 } },
	dither: { method: 'guided', everyFrames: 3, amount: { unit: 'guidePixel', value: 5 }, raOnly: false, settle: { pixels: 1.5, time: 10, timeout: 60 } },
	flip: { recenterAfterFlip: true, autofocusAfterFlip: false, mountSettleSeconds: 5, allowInferredAutoResume: false },
	cooling: { target: -10, rate: 2, tolerance: 0.5, hold: 30, timeout: 1800 },
	warming: { target: 15, rate: 2, tolerance: 1, timeout: 1800 },
	flats: { wizard: { settleTime: 1, maximumTrials: 10, maximumRejections: 3 }, filters: [] },
}

// Returns a block of 300 s light frames through L, 10 wanted, patched.
export function sampleBlock(patch: Partial<SequencerBlock> = {}): SequencerBlock {
	return { id: 'block', enabled: true, filter: 'L', exposure: 300, count: 10, binning: 1, gain: 0, offset: 0, batch: 1, ...patch }
}

// Returns an enabled target in Orion with one block, centered and guided on arrival, patched.
export function sampleTarget(patch: Partial<SequencerTarget> = {}): SequencerTarget {
	return {
		id: 'target',
		name: 'M 42',
		enabled: true,
		rightAscension: hour(5.588),
		declination: deg(-5.39),
		window: { minimumAltitude: deg(30), horizon: false, maximumSunAltitude: deg(-18) },
		onArrival: { center: true, startGuiding: true, autoFocus: false },
		ordering: 'sequential',
		blocks: [sampleBlock()],
		...patch,
	}
}

// Returns a plan with one target, nothing at the start or the end, no trigger, and the default policies, patched.
export function samplePlan(patch: Partial<SequencerPlan> = {}): SequencerPlan {
	return {
		id: 'plan',
		name: 'Plan',
		settings: SAMPLE_SETTINGS,
		start: { cool: false, unpark: false, openCover: false, openDome: false, domeSlaving: false, temperatureCompensation: false },
		targets: [sampleTarget()],
		end: { park: false, closeCover: false, closeDome: false, matchedFlats: false, warm: false },
		triggers: { autoFocus: { afterFlip: false, firstUseOfEachFilter: false }, meridianFlip: false, restoreGuiding: false, dither: false },
		policies: { onTargetFailure: 'nextTarget', stepAttempts: 2, deviceLossWaitMinutes: 5 },
		...patch,
	}
}
