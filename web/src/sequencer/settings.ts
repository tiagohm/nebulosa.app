import type { SequencerDither, SequencerSettings } from 'api'
import { DEG2RAD } from 'nebulosa/src/core/constants'
import { autoFocusRequest, autoFocusStepSize } from '../camera/autofocus'
import { flatWizardFilterName } from '../camera/flatwizard'
import { guidingRequest, guidingStartRequest } from '../camera/guiding'
import { targetCenteringRequest } from '../camera/targetcentering'
import { filterSlotName } from '../equipment/filterslots'
import {
	acquisitionSettings,
	activeSetup,
	autoFocusSettings,
	cameraCoolingSettings,
	cameraPlateSolving,
	deviceIdentity,
	exposureSettings,
	flatWizardSettings,
	roleExposureSettings,
	guidingSettings,
	meridianFlipExecutorPolicy,
	mountDitherSettings,
	starDetectionSettings,
	targetCenteringSettings,
} from '../profile/profile'
import { DEFAULT_DITHER_SETTINGS, type Profile } from '../profile/schema'

// Copy from profile: the settings of a plan of the Sequencer built from the forms of the active profile, the only place
// that knows both shapes. The forms of the setup's Main Camera give the capture output, Auto Focus and Target Centering
// (their frames with the overrides of the focus and solve frame roles), cooling, and flats, a flat filter named as the
// Flat Wizard names it; those of its Guide Camera give guiding and its dithers; those of its Mount the mount dithers and the
// workflow of a meridian flip. Filters the forms keep by slot are named by the slot names of the wheel, since a plan names
// its filters. Copied once, the settings are then the plan's own; no device id is kept.

// Device a request builder of a form asks for, which the settings of a plan never keep.
const NO_DEVICE = { connectionId: '', deviceId: '' }

// Returns the name of a slot of a wheel, or undefined for an absent slot.
function slotName(names: readonly string[] | undefined, slot: number | undefined) {
	return slot === undefined ? undefined : filterSlotName({ names: names ?? [] }, slot)
}

// Returns the settings of a plan from the forms of a profile; wheelNames are the slot names of the setup's wheel, absent
// without one.
export function settingsFromProfile(profile: Pick<Profile, 'equipment' | 'settings'>, wheelNames?: readonly string[]): SequencerSettings {
	const setup = activeSetup(profile)
	const { settings } = profile
	const main = deviceIdentity(setup.MAIN_CAMERA)
	const guide = deviceIdentity(setup.GUIDE_CAMERA)
	const mount = deviceIdentity(setup.MOUNT)
	// Frames of Auto Focus and of plate solving take the overrides of their frame role, as the tools take them.
	const focusExposure = roleExposureSettings(settings, main, 'focus')
	const solveExposure = roleExposureSettings(settings, main, 'solve')
	const acquisition = acquisitionSettings(settings, main)
	const detection = starDetectionSettings(settings)

	const focus = autoFocusSettings(settings, main)
	const { focuser: _, snoop: __, focusFilter: ___, temperatureSource: ____, coefficient: _____, exposures: ______, ...autoFocus } = autoFocusRequest(focus, detection, focusExposure, NO_DEVICE, autoFocusStepSize(focus.stepSize, undefined), {}, undefined, undefined, undefined, false)
	const exposures = Object.entries(focus.exposures ?? {}).map(([slot, entry]) => ({ filter: entry.name || slotName(wheelNames, Number(slot))!, exposure: entry.exposure }))
	const focusFilter = slotName(wheelNames, focus.focusFilter)

	const centeringForm = targetCenteringSettings(settings, main)
	const { mount: _m, guideOutput: _g, mode: _mode, target: _t, guiding: _gd, orientation: _o, rotator: _r, solveFilter: _s, ...centering } = targetCenteringRequest('center', { rightAscension: 0, declination: 0 }, centeringForm, solveExposure, cameraPlateSolving(settings, main), { mount: NO_DEVICE })
	const solveFilter = slotName(wheelNames, centeringForm.solveFilter)

	const guidingForm = guidingSettings(settings, guide)
	// The optics of the guide telescope are the setup's, sent with the start (SequencerRelations), never kept in the plan.
	const { guideOutput: _go, mount: _gm, rotator: _gr, snoop: _gs, optics: _op, ...guiding } = guidingRequest(guidingForm, exposureSettings(settings, guide), { guideOutput: NO_DEVICE }, {}, detection.detector, undefined)
	const { settle, watchdog } = guidingStartRequest(guidingForm)

	const ditherForm = acquisition.dither ?? DEFAULT_DITHER_SETTINGS
	const dither = dithersFromProfile(profile)[ditherForm.method === 'guided' ? 'guided' : ditherForm.movement === 'slew' ? 'slew' : 'pulse']

	const { recenterAfterFlip, autofocusAfterFlip, mountSettleSeconds, allowInferredAutoResume } = meridianFlipExecutorPolicy(settings, mount)
	const cooling = cameraCoolingSettings(settings, main)
	const flats = flatWizardSettings(settings, main)
	const { settleTime, directory, effectiveClip, maximumTrials, maximumRejections, generateMasters, useTrained } = flats

	return {
		capture: { ...(acquisition.output.directory && { directory: acquisition.output.directory }), ...(acquisition.output.filenameTemplate && { filenameTemplate: acquisition.output.filenameTemplate }), format: acquisition.output.format, measure: acquisition.measure === true },
		autoFocus: { ...autoFocus, ...(exposures.length > 0 && { exposures }), ...(focusFilter !== undefined && { focusFilter }) },
		centering: { ...centering, ...(solveFilter !== undefined && { solveFilter }), orientationTolerance: centeringForm.orientationTolerance * DEG2RAD },
		guiding: { ...guiding, settle, ...(watchdog && { watchdog }) },
		dither,
		flip: { recenterAfterFlip, autofocusAfterFlip, mountSettleSeconds, allowInferredAutoResume },
		cooling: { target: cooling.target, ...(cooling.rate !== undefined && { rate: cooling.rate }), tolerance: cooling.tolerance, hold: cooling.hold, timeout: cooling.timeout },
		warming: { target: cooling.warmTarget, ...(cooling.rate !== undefined && { rate: cooling.rate }), tolerance: cooling.tolerance, timeout: cooling.timeout },
		flats: {
			wizard: { settleTime, maximumTrials, maximumRejections, ...(directory && { directory }), ...(effectiveClip !== undefined && { effectiveClip }), ...(generateMasters && { generateMasters }), ...(useTrained === false && { useTrained }) },
			filters: flats.filters.map(({ slot, name, ...values }) => Object.assign(values, { filter: flatWizardFilterName(wheelNames, slot, name) })),
		},
	}
}

// How a plan dithers: through guiding, or by moving the mount with a slew or with guide pulses.
export type DitherKind = 'guided' | 'slew' | 'pulse'

// Returns the dither of each kind from the forms of a profile: the guided one from the guiding form of its Guide Camera,
// the mount ones from the dither form of its Main Camera and the pulses of its Mount; every one keeps the frames between
// dithers of the dither form.
export function dithersFromProfile(profile: Pick<Profile, 'equipment' | 'settings'>): Readonly<Record<DitherKind, SequencerDither>> {
	const setup = activeSetup(profile)
	const { settings } = profile
	const main = deviceIdentity(setup.MAIN_CAMERA)
	const guidingForm = guidingSettings(settings, deviceIdentity(setup.GUIDE_CAMERA))
	const ditherForm = acquisitionSettings(settings, main).dither ?? DEFAULT_DITHER_SETTINGS
	const pulses = mountDitherSettings(settings, deviceIdentity(setup.MOUNT))
	const mountDither = { method: 'mount', everyFrames: ditherForm.everyFrames, amount: ditherForm.amount, raOnly: ditherForm.raOnly, pattern: ditherForm.pattern, settleTime: ditherForm.settleTime } as const

	return {
		guided: { method: 'guided', everyFrames: ditherForm.everyFrames, amount: { unit: 'guidePixel', value: guidingForm.ditherPixels }, raOnly: guidingForm.ditherRaOnly, settle: { ...guidingForm.settle } },
		slew: { ...mountDither, movement: 'slew' },
		pulse: { ...mountDither, movement: 'pulse', maxPulseDuration: pulses.maxPulseDuration, rightAscensionDirection: pulses.rightAscensionDirection, declinationDirection: pulses.declinationDirection },
	}
}

// Returns the kind of a dither.
export function ditherKind(dither: SequencerDither): DitherKind {
	return dither.method === 'guided' ? 'guided' : dither.movement
}
