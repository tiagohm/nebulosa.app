import type { Angle } from 'nebulosa/src/math/units/angle'
import type { AutoFocusRequest } from './autofocus'
import type { CoolingPlan, WarmingPlan } from './cameracooling'
import type { CaptureFormat } from './captures'
import type { GuidedCaptureDither, PulseCaptureDither, SlewCaptureDither } from './dithering'
import type { GuidingStartGuidingRequest, GuidingStartRequest } from './guiding'
import type { MatchedFlatsFilter, MatchedFlatsRequest } from './matchedflats'
import type { MeridianFlipExecutorPolicy } from './meridianflipexecutor.policy'
import type { TargetCenteringRequest } from './targetcentering'

// Plan of the Sequencer: the document an operator writes and a run executes, owned and versioned by the api, which
// interprets it, unlike the profile forms. A plan is self-contained and portable: it holds how each tool works (its
// settings), the targets with their blocks of exposures, and what to do at the start and the end of the night, never a
// device id nor a hardware relation (focus offsets, the dark filter, dome geometry, temperature compensation, the mount's
// flip strategy and limits, the Safety policy, the site), which the run takes from the equipment setup when it starts.
// Filters are named, never slotted, and compared as the focus offsets compare slot names. The pure rules of a plan live
// here: its structural rules, the blocks whose progress a save resets, and the export format. Angles are radians,
// exposures seconds, local times 'HH:mm'.

// Version of the plan schema; an export of another version is refused, never migrated.
export const SEQUENCER_PLAN_SCHEMA_VERSION = 4

// Name of the export format of a plan file.
export const SEQUENCER_PLAN_FORMAT = 'nebulosa.sequencer-plan'

// Local wall time of the site of a run, 'HH:mm' (24 h); a time from noon on belongs to the evening of the night of the
// run, an earlier one to its morning.
export type LocalTime = string

// Omit distributed over the members of a union.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

// Capture output of every light frame: where it is saved and how it is named, the zone being the run's site, and whether
// Frame Metrics measures it.
export interface SequencerCaptureSettings {
	// Absolute directory of the server the frames are saved into; the default captures directory when absent.
	readonly directory?: string
	// Name template of each frame (see CaptureOutput); the default one when absent.
	readonly filenameTemplate?: string
	// Format the frames are transferred and saved in.
	readonly format: CaptureFormat
	// Whether Frame Metrics measures each frame.
	readonly measure: boolean
}

// Exposure of the Auto Focus frames through a filter, named as the blocks name it.
export interface SequencerFilterExposure {
	// Name of the filter.
	readonly filter: string
	// Exposure, in seconds; > 0.
	readonly exposure: number
}

// Auto Focus settings: the request without the devices and what the setup resolves; focusFilter names the filter every
// Auto Focus runs through when the setup has focus offsets.
export type SequencerAutoFocusSettings = Omit<AutoFocusRequest, 'token' | 'focuser' | 'snoop' | 'focusFilter' | 'coefficient' | 'temperatureSource' | 'exposures'> & {
	// Exposures by filter; absent takes the exposure of capture for every filter.
	readonly exposures?: readonly SequencerFilterExposure[]
	// Filter every Auto Focus runs through, the focus offsets bringing the focus back to the filter in place; absent focuses
	// through the filter in place. Used only when the setup has focus offsets.
	readonly focusFilter?: string
}

// Target Centering settings: the request without the devices, the target, and what the run decides; solveFilter names the
// filter every centering solves through, and orientationTolerance is the tolerance of a target's position angle, in
// radians, > 0.
export type SequencerCenteringSettings = Omit<TargetCenteringRequest, 'token' | 'mount' | 'guideOutput' | 'mode' | 'target' | 'guiding' | 'orientation' | 'rotator' | 'solveFilter'> & {
	// Filter every centering solves through; absent solves through the filter in place.
	readonly solveFilter?: string
	// Accepted difference between the measured and the requested position angle, in radians; > 0.
	readonly orientationTolerance: Angle
}

// Guiding settings: the session request without the devices and the optics the setup gives, and the settle and watchdog of
// each start.
export type SequencerGuidingSettings = Omit<GuidingStartRequest, 'token' | 'guideOutput' | 'mount' | 'rotator' | 'snoop' | 'optics'> & Pick<GuidingStartGuidingRequest, 'settle' | 'watchdog'>

// Dither between light frames of a target: through guiding, or by moving the unguided mount, without session or device ids.
export type SequencerDither = Omit<GuidedCaptureDither, 'guidingSessionId'> | DistributiveOmit<SlewCaptureDither | PulseCaptureDither, 'mount' | 'guideOutput'>

// Flats taken through one filter at the end of the night, with the Flat Wizard settings of that filter.
export type SequencerFlatsFilter = Omit<MatchedFlatsFilter, 'name'> & {
	// Name of the filter, as the blocks name it.
	readonly filter: string
}

// How each tool works during a run, copied once from a profile and then owned by the plan.
export interface SequencerSettings {
	readonly capture: SequencerCaptureSettings
	readonly autoFocus: SequencerAutoFocusSettings
	readonly centering: SequencerCenteringSettings
	readonly guiding: SequencerGuidingSettings
	readonly dither: SequencerDither
	// Workflow of a meridian flip; how the mount flips and its limits come from the setup.
	readonly flip: Pick<MeridianFlipExecutorPolicy, 'recenterAfterFlip' | 'autofocusAfterFlip' | 'mountSettleSeconds' | 'allowInferredAutoResume'>
	readonly cooling: CoolingPlan
	readonly warming: WarmingPlan
	// Matched Flats at the end of the night: the Flat Wizard settings of every run, and of each filter by name.
	readonly flats: { readonly wizard: MatchedFlatsRequest['wizard']; readonly filters: readonly SequencerFlatsFilter[] }
}

// What a run waits for before it opens the observatory; absent waits for nothing.
export interface SequencerWaitUntil {
	// Geometric altitude of the Sun's center it waits to be below, in radians.
	readonly sunBelow?: Angle
	// Local time of the site it waits for.
	readonly notBefore?: LocalTime
}

// What a run does before its first target, in this order: cool, wait, open the dome, unpark, slave the dome, open the
// cover, and compensate the focus for the temperature.
export interface SequencerStart {
	readonly waitUntil?: SequencerWaitUntil
	readonly cool: boolean
	readonly unpark: boolean
	readonly openCover: boolean
	readonly openDome: boolean
	readonly domeSlaving: boolean
	readonly temperatureCompensation: boolean
}

// When a target may be imaged on the night of a run, in the vocabulary of the Observing Planner; every limit holds at once.
export interface SequencerTargetWindow {
	// Minimum geometric altitude of the target, in radians; absent applies none.
	readonly minimumAltitude?: Angle
	// Whether the local horizon of the site applies too.
	readonly horizon: boolean
	// Maximum geometric altitude of the Sun's center, in radians; absent applies none.
	readonly maximumSunAltitude?: Angle
	// Minimum topocentric separation from the Moon's center, in radians, (0, π]; a Moon below the horizon does not count, as
	// in the Observing Planner, and its phase is not weighed. Absent applies none.
	readonly minimumMoonSeparation?: Angle
	// Local time before which it is not imaged.
	readonly notBefore?: LocalTime
	// Local time after which it is not imaged.
	readonly notAfter?: LocalTime
}

// Orientation of the frames of a target, reached by the rotator of the setup.
export interface SequencerOrientation {
	// Position angle of the image top, ICRS, from north through east, in radians, [0, 2π).
	readonly positionAngle: Angle
	// Whether θ and θ + π frame the same field.
	readonly flipEquivalent: boolean
}

// What a run does as it arrives at a target, in this order.
export interface SequencerArrival {
	readonly center: boolean
	readonly startGuiding: boolean
	readonly autoFocus: boolean
}

// How the blocks of a target take turns:
// - sequential: each block to its count, in plan order.
// - roundRobin: up to batch frames of each block in turn, in plan order.
// - balanced: up to batch frames of the block least complete in proportion to its count.
export type SequencerOrdering = 'sequential' | 'roundRobin' | 'balanced'

// A block of exposures of a target.
export interface SequencerBlock {
	// Id, stable across edits: progress is kept by it.
	readonly id: string
	readonly enabled: boolean
	// Name of the filter; absent when the setup has no wheel.
	readonly filter?: string
	// Exposure, in seconds; > 0.
	readonly exposure: number
	// Frames wanted, >= 1.
	readonly count: number
	// Square binning, >= 1.
	readonly binning: number
	// Gain and offset the frames are taken with, in the camera's units; >= 0.
	readonly gain: number
	readonly offset: number
	// Readout mode; absent leaves the camera's.
	readonly readoutMode?: string
	// Frames per turn in roundRobin and balanced, >= 1; ignored by sequential.
	readonly batch: number
}

// A target of a plan.
export interface SequencerTarget {
	readonly id: string
	readonly name: string
	readonly enabled: boolean
	// ICRS (J2000) right ascension in [0, 2π) and declination in [−π/2, π/2], in radians.
	readonly rightAscension: Angle
	readonly declination: Angle
	readonly orientation?: SequencerOrientation
	readonly window: SequencerTargetWindow
	readonly onArrival: SequencerArrival
	readonly ordering: SequencerOrdering
	readonly blocks: readonly SequencerBlock[]
}

// What a run does after its last target, in the order of a Safety shutdown: park, close the dome, take the flats of its
// lights, close the cover, and warm the camera.
export interface SequencerEnd {
	readonly park: boolean
	readonly closeCover: boolean
	readonly closeDome: boolean
	readonly matchedFlats: boolean
	readonly warm: boolean
}

// Criteria of Auto Focus since the last one of the run; any one makes it due.
export interface SequencerAutoFocusTriggers {
	// Light frames since; absent applies none.
	readonly afterFrames?: number
	// Minutes since; absent applies none.
	readonly afterMinutes?: number
	// Change of the temperature since, in °C; absent applies none.
	readonly afterTemperatureDelta?: number
	// Rise of the half-flux diameter of the light frames through one filter and binning since: the median of the latest
	// frames over the median of the first ones, by more than percent (> 0); frames is how many each median takes (>= 1).
	// Only frames Frame Metrics measured count, so it needs capture.measure. Absent applies none.
	readonly afterHfdIncrease?: { readonly percent: number; readonly frames: number }
	// After a meridian flip that did not refocus itself.
	readonly afterFlip: boolean
	// At the first use of each filter in the run, when the setup has no focus offsets.
	readonly firstUseOfEachFilter: boolean
}

// What a run keeps doing between frames.
export interface SequencerTriggers {
	readonly autoFocus: SequencerAutoFocusTriggers
	readonly meridianFlip: boolean
	readonly restoreGuiding: boolean
	// Dither between light frames, by settings.dither.
	readonly dither: boolean
}

// What a run does after a failure.
export interface SequencerPolicies {
	// After a target failed: go on with the next one, or end the night.
	readonly onTargetFailure: 'nextTarget' | 'endNight'
	// Attempts of each step, 1 to 5.
	readonly stepAttempts: number
	// Longest wait for a lost device to come back, in minutes, 0 to 60.
	readonly deviceLossWaitMinutes: number
}

// Plan of the Sequencer.
export interface SequencerPlan {
	readonly id: string
	readonly name: string
	readonly notes?: string
	readonly settings: SequencerSettings
	readonly start: SequencerStart
	readonly targets: readonly SequencerTarget[]
	readonly end: SequencerEnd
	readonly triggers: SequencerTriggers
	readonly policies: SequencerPolicies
}

// File a plan is exported to and imported from.
export interface SequencerPlanFile {
	readonly format: typeof SEQUENCER_PLAN_FORMAT
	readonly schemaVersion: number
	readonly plan: SequencerPlan
}

// Pattern of a local time.
const LOCAL_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/

// Returns the key two filter names are compared by: case and surrounding blanks ignored, as the focus offsets compare
// slot names.
export function filterKey(name: string) {
	return name.trim().toLowerCase()
}

// Whether two filter names name the same filter (see filterKey); two absent names do.
export function sameFilter(a: string | undefined, b: string | undefined) {
	return a === undefined || b === undefined ? a === b : filterKey(a) === filterKey(b)
}

// Returns what breaks the structural rules of a plan, meant for people; empty when none. A plan without targets, or with
// every target disabled, is a valid draft.
export function sequencerPlanErrors(plan: SequencerPlan): string[] {
	const errors: string[] = []
	if (plan.name.trim().length === 0) errors.push('The plan has no name')

	const { stepAttempts, deviceLossWaitMinutes } = plan.policies
	if (!Number.isInteger(stepAttempts) || stepAttempts < 1 || stepAttempts > 5) errors.push('The attempts per step must be 1 to 5')
	if (!(deviceLossWaitMinutes >= 0 && deviceLossWaitMinutes <= 60)) errors.push('The wait for a lost device must be 0 to 60 minutes')
	if (plan.start.waitUntil?.notBefore !== undefined && !LOCAL_TIME_REGEX.test(plan.start.waitUntil.notBefore)) errors.push('The time to wait until must be HH:mm')

	const targets = new Set<string>()
	const blocks = new Set<string>()

	for (const target of plan.targets) {
		const name = target.name.trim() || 'A target'
		if (target.name.trim().length === 0) errors.push('A target has no name')
		if (targets.has(target.id)) errors.push(`${name} repeats the id of another target`)
		targets.add(target.id)
		if (!(target.rightAscension >= 0 && target.rightAscension < 2 * Math.PI)) errors.push(`The right ascension of ${name} is out of range`)
		if (!(target.declination >= -Math.PI / 2 && target.declination <= Math.PI / 2)) errors.push(`The declination of ${name} is out of range`)
		for (const time of [target.window.notBefore, target.window.notAfter]) if (time !== undefined && !LOCAL_TIME_REGEX.test(time)) errors.push(`The times of ${name} must be HH:mm`)

		for (const block of target.blocks) {
			if (blocks.has(block.id)) errors.push(`A block of ${name} repeats the id of another block`)
			blocks.add(block.id)
			if (!(block.exposure > 0)) errors.push(`A block of ${name} has no exposure`)
			if (!Number.isInteger(block.count) || block.count < 1) errors.push(`A block of ${name} wants no frame`)
			if (!Number.isInteger(block.binning) || block.binning < 1) errors.push(`A block of ${name} has an invalid binning`)
			if (!Number.isInteger(block.batch) || block.batch < 1) errors.push(`A block of ${name} has an invalid batch`)
			if (!(block.gain >= 0) || !(block.offset >= 0)) errors.push(`A block of ${name} has an invalid gain or offset`)
		}
	}

	return errors
}

// Whether a change of a block leaves its frames unable to integrate with the new ones: another filter, binning, or readout
// mode. Exposure, gain, offset, count, batch, and enabled keep its progress.
export function resetsProgress(previous: SequencerBlock, next: SequencerBlock) {
	return !sameFilter(previous.filter, next.filter) || previous.binning !== next.binning || (previous.readoutMode ?? '') !== (next.readoutMode ?? '')
}

// Blocks a save of next over previous drops the progress of: those changed so their frames no longer integrate (reset),
// and those deleted (removed), by id.
export function progressChanges(previous: SequencerPlan, next: SequencerPlan): { readonly reset: readonly string[]; readonly removed: readonly string[] } {
	const kept = new Map(next.targets.flatMap((target) => target.blocks.map((block) => [block.id, block] as const)))
	const reset: string[] = []
	const removed: string[] = []

	for (const target of previous.targets) {
		for (const block of target.blocks) {
			const after = kept.get(block.id)
			if (!after) removed.push(block.id)
			else if (resetsProgress(block, after)) reset.push(block.id)
		}
	}

	return { reset, removed }
}

// Returns the file a plan is exported to.
export function exportSequencerPlan(plan: SequencerPlan): SequencerPlanFile {
	return { format: SEQUENCER_PLAN_FORMAT, schemaVersion: SEQUENCER_PLAN_SCHEMA_VERSION, plan }
}

// Returns the plan of an imported file under a new id, keeping the ids of its targets and blocks, or why it cannot be
// imported: not a plan file, or a plan of another schema version, which is never migrated.
export function importSequencerPlan(file: SequencerPlanFile, id: string): { readonly ok: true; readonly plan: SequencerPlan } | { readonly ok: false; readonly code: 'invalidFormat' | 'schemaVersion'; readonly error: string } {
	if (file.format !== SEQUENCER_PLAN_FORMAT) return { ok: false, code: 'invalidFormat', error: 'The file is not a plan of the Sequencer' }
	if (file.schemaVersion !== SEQUENCER_PLAN_SCHEMA_VERSION) return { ok: false, code: 'schemaVersion', error: 'The plan was made by another version of Nebulosa' }
	return { ok: true, plan: { ...file.plan, id } }
}

// Enabled blocks of the enabled targets of a plan, with their target.
export function enabledBlocks(plan: SequencerPlan) {
	return plan.targets.filter((target) => target.enabled).flatMap((target) => target.blocks.filter((block) => block.enabled).map((block) => ({ target, block })))
}
