import type { GuidingTelemetrySample } from './guiding'

// Pure evaluators of the guiding watchdog: how the telemetry of a guide run stands against thresholds of no data, a
// large error held for a while, a high RMS, a drop of the guide star's mass, and lost frames. They judge only; nothing
// here reads a device or a clock, and nothing acts on the outcome. A run is the telemetry since guiding started or last
// settled after a dither or a resume. Instants are Unix milliseconds, durations seconds, angles arcseconds, and the
// distances of the samples guide pixels, converted with the pixel scale of the session.

// A criterion of the watchdog.
export type GuidingWatchdogCriterion = 'noData' | 'error' | 'rms' | 'starMass' | 'lostFrames'

// Criteria in the order they are shown and evaluated.
export const GUIDING_WATCHDOG_CRITERIA: readonly GuidingWatchdogCriterion[] = ['noData', 'error', 'rms', 'starMass', 'lostFrames']

// Thresholds of the watchdog; a criterion left out is not watched.
export interface GuidingWatchdogThresholds {
	// No telemetry sample, measured or lost, for this many seconds; > 0.
	readonly noData?: { readonly seconds: number }
	// The total guide error above arcseconds (> 0) on every measured guide step for seconds (> 0).
	readonly error?: { readonly arcseconds: number; readonly seconds: number }
	// The RMS total of the latest measured guide steps above arcseconds; > 0.
	readonly rms?: { readonly arcseconds: number }
	// The mass of the guide star below percent (0 to 100) of its reference.
	readonly starMass?: { readonly percent: number }
	// At least percent (0 to 100) of the latest frames (≥ 1) lost.
	readonly lostFrames?: { readonly percent: number; readonly frames: number }
}

// Why a criterion cannot be judged: the session has no pixel scale for an angle, or the run has too few frames yet.
export type GuidingWatchdogUnknown = 'noPixelScale' | 'fewFrames'

// How one criterion stands.
export interface GuidingWatchdogCriterionState {
	// Within its threshold, beyond it, or not judged.
	readonly status: 'ok' | 'tripped' | 'unknown'
	// Measure of the criterion: seconds without data, the latest total error or the RMS total in arcseconds, the current
	// mass in percent of the reference, or the percentage of lost frames; absent when not judged.
	readonly value?: number
	// Instant the episode began, while tripped.
	readonly since?: number
	// Why it is not judged, while unknown.
	readonly reason?: GuidingWatchdogUnknown
}

// How a guide run stands against the thresholds of the watchdog.
export interface GuidingWatchdogStatus {
	// Thresholds it was judged against.
	readonly thresholds: GuidingWatchdogThresholds
	// State of each watched criterion.
	readonly criteria: Partial<Record<GuidingWatchdogCriterion, GuidingWatchdogCriterionState>>
	// Whether any criterion is tripped.
	readonly tripped: boolean
	// Instant of the evaluation, Unix milliseconds: the seconds without data grow from it until the next one, which a
	// caller publishing only a change of state does not send in between.
	readonly at: number
}

// What the evaluation needs besides the telemetry.
export interface GuidingWatchdogContext {
	// Instant of the evaluation.
	readonly now: number
	// Instant the run began: guiding started, or a dither or a resume settled from; samples before it are not the run's.
	readonly since: number
	// Arcseconds per guide pixel; absent while unknown, which leaves the angular criteria unknown.
	readonly pixelScale?: number
	// Reference mass of the guide star the caller froze for the run (see guideStarMassReference), which the telemetry it
	// keeps may no longer hold once it dropped the oldest samples; absent, it is taken from the samples of the run.
	readonly massReference?: number
}

// Measured guide steps the reference mass of the guide star is the median of, the first of the run.
export const MASS_REFERENCE_FRAMES = 10

// Latest measured guide steps the current mass is the median of, so a single faint frame does not trip.
export const MASS_CURRENT_FRAMES = 3

// Latest measured guide steps the RMS is computed over, as the RMS of the session.
export const WATCHDOG_RMS_STEPS = 50

// Fewest measured guide steps the RMS is judged with.
export const RMS_MINIMUM_STEPS = 10

// Returns the reference mass of the guide star of the run that began at since (Unix ms): the median mass of its first
// MASS_REFERENCE_FRAMES measured guide steps, or undefined while it has fewer. A caller keeping a bounded telemetry freezes
// it once known, so the reference stays the start of the run however long the run lasts.
export function guideStarMassReference(samples: readonly GuidingTelemetrySample[], since: number): number | undefined {
	const measured = samples.filter((sample) => sample.timestamp >= since && sample.phase === 'guiding' && !sample.lost)
	return measured.length < MASS_REFERENCE_FRAMES ? undefined : median(measured.slice(0, MASS_REFERENCE_FRAMES).map((sample) => sample.mass))
}

// Evaluates the telemetry of a session against thresholds. samples are in time order; only those of the run count, and
// only those of the guiding phase but for no data. previous is the status of the last evaluation, whose criteria still
// tripped keep the instant their episode began.
export function evaluateGuidingWatchdog(samples: readonly GuidingTelemetrySample[], context: GuidingWatchdogContext, thresholds: GuidingWatchdogThresholds, previous?: GuidingWatchdogStatus): GuidingWatchdogStatus {
	const run = samples.filter((sample) => sample.timestamp >= context.since)
	const guided = run.filter((sample) => sample.phase === 'guiding')
	const measured = guided.filter((sample) => !sample.lost)
	const criteria: Partial<Record<GuidingWatchdogCriterion, GuidingWatchdogCriterionState>> = {}

	// Keeps the beginning of an episode still tripped, or begins one at start.
	const tripped = (criterion: GuidingWatchdogCriterion, value: number, start: number): GuidingWatchdogCriterionState => {
		const before = previous?.criteria[criterion]
		return { status: 'tripped', value, since: before?.status === 'tripped' && before.since !== undefined ? before.since : start }
	}

	if (thresholds.noData) {
		const last = run.at(-1)?.timestamp ?? context.since
		const value = Math.max(0, (context.now - last) / 1000)
		criteria.noData = value >= thresholds.noData.seconds ? tripped('noData', value, last) : { status: 'ok', value }
	}

	if (thresholds.error) criteria.error = errorState(measured, context, thresholds.error, tripped)
	if (thresholds.rms) criteria.rms = rmsState(measured, context, thresholds.rms, tripped)

	if (thresholds.starMass) {
		if (context.massReference === undefined && measured.length < MASS_REFERENCE_FRAMES) criteria.starMass = { status: 'unknown', reason: 'fewFrames' }
		else if (measured.length < MASS_CURRENT_FRAMES) criteria.starMass = { status: 'unknown', reason: 'fewFrames' }
		else {
			const reference = context.massReference ?? median(measured.slice(0, MASS_REFERENCE_FRAMES).map((sample) => sample.mass))
			const current = median(measured.slice(-MASS_CURRENT_FRAMES).map((sample) => sample.mass))
			if (!(reference > 0)) criteria.starMass = { status: 'unknown', reason: 'fewFrames' }
			else {
				const value = (current / reference) * 100
				criteria.starMass = value < thresholds.starMass.percent ? tripped('starMass', value, measured.at(-1)!.timestamp) : { status: 'ok', value }
			}
		}
	}

	if (thresholds.lostFrames) {
		const { percent, frames } = thresholds.lostFrames
		if (guided.length < frames) criteria.lostFrames = { status: 'unknown', reason: 'fewFrames' }
		else {
			const latest = guided.slice(-frames)
			const value = (latest.filter((sample) => sample.lost).length / latest.length) * 100
			criteria.lostFrames = value >= percent ? tripped('lostFrames', value, latest.at(-1)!.timestamp) : { status: 'ok', value }
		}
	}

	return { thresholds, criteria, tripped: Object.values(criteria).some((state) => state.status === 'tripped'), at: context.now }
}

// Returns how the error criterion stands: tripped when the latest measured steps were all above the threshold for at
// least its duration, the episode beginning at the first of them.
function errorState(
	measured: readonly GuidingTelemetrySample[],
	{ now, pixelScale }: GuidingWatchdogContext,
	{ arcseconds, seconds }: NonNullable<GuidingWatchdogThresholds['error']>,
	tripped: (criterion: GuidingWatchdogCriterion, value: number, start: number) => GuidingWatchdogCriterionState,
): GuidingWatchdogCriterionState {
	if (!pixelScale) return { status: 'unknown', reason: 'noPixelScale' }
	const last = measured.at(-1)
	if (!last) return { status: 'unknown', reason: 'fewFrames' }
	const errorOf = (sample: GuidingTelemetrySample) => Math.hypot(sample.raDistance, sample.decDistance) * pixelScale
	const value = errorOf(last)
	let first: GuidingTelemetrySample | undefined

	for (let i = measured.length - 1; i >= 0 && errorOf(measured[i]) > arcseconds; i--) first = measured[i]

	return first && now - first.timestamp >= seconds * 1000 ? tripped('error', value, first.timestamp) : { status: 'ok', value }
}

// Returns how the RMS criterion stands over the latest WATCHDOG_RMS_STEPS measured steps, judged from RMS_MINIMUM_STEPS.
function rmsState(measured: readonly GuidingTelemetrySample[], { pixelScale }: GuidingWatchdogContext, { arcseconds }: NonNullable<GuidingWatchdogThresholds['rms']>, tripped: (criterion: GuidingWatchdogCriterion, value: number, start: number) => GuidingWatchdogCriterionState): GuidingWatchdogCriterionState {
	if (!pixelScale) return { status: 'unknown', reason: 'noPixelScale' }
	if (measured.length < RMS_MINIMUM_STEPS) return { status: 'unknown', reason: 'fewFrames' }
	const latest = measured.slice(-WATCHDOG_RMS_STEPS)
	const squares = latest.reduce((sum, sample) => sum + sample.raDistance * sample.raDistance + sample.decDistance * sample.decDistance, 0)
	const value = Math.sqrt(squares / latest.length) * pixelScale
	return value > arcseconds ? tripped('rms', value, latest.at(-1)!.timestamp) : { status: 'ok', value }
}

// Returns the median of values, which must not be empty.
function median(values: readonly number[]): number {
	const sorted = values.toSorted((a, b) => a - b)
	const middle = sorted.length >> 1
	return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
