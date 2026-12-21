import type { SequencerAutoFocusSettings, SequencerCaptureSettings, SequencerDither, SequencerFilterExposure, SequencerFlatsFilter, SequencerPlan, SequencerSettings, StarDetectionRequest } from 'api'
import { cn } from 'cn'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import { type ReactNode, type Ref, useEffect, useState } from 'react'
import { FITTING_MODE_LABELS, FITTING_MODES } from '../camera/autofocus'
import { flatTargetAdu, flatTargetPercent, flatTargetSuffix } from '../camera/flatwizard'
import { formatTemperature } from '../format'
import { AdvancedControls, StrategyControls } from '../platesolving/PlateSolveControls'
import { DEFAULT_FLAT_WIZARD_EFFECTIVE_CLIP, DEFAULT_FLAT_WIZARD_FILTER, DEFAULT_GUIDING_SETTINGS, DEFAULT_GUIDING_WATCHDOG, FLAT_WIZARD_MAXIMUM_FILTERS } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { AcceptanceControls, DetectorSettingsControls } from '../stars/StarRequestControls'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { NumberInput } from '../ui/NumberInput'
import { SectionHeading } from '../ui/SectionHeading'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { NumberField } from './NumberField'
import type { PlanCamera } from './PlanEditor'
import { type DitherKind, ditherKind } from './settings'

// Settings of the tools of a plan of the Sequencer, under Copy from profile, which replaces them with the forms of the
// active profile once confirmed: each tool with its trigger and every setting its own tool lets the operator set, in the
// plan's request shape (Auto Focus with its sweep, frames, exposures by filter, and star detection; the meridian flip;
// guiding with its tracking, calibration, guide algorithm, settle, camera, watchdog, and detector; dithering by each of its
// ways; centering with its frames and plate solving; and the capture output). Where a request leaves a value out, such as
// a watchdog criterion that does not apply, the field shows the default of the tool's form, and a value turned off keeps
// its last setting, which turning it on again restores. A tool nothing in the plan uses
// is folded away. The filters a setting names are chosen among the slots of the setup's wheel when it is known, else typed.
// Angles are kept in radians and shown in degrees or arcseconds, exposures in seconds.

// Words of each way of dithering.
const DITHER_LABELS: Readonly<Record<DitherKind, string>> = { guided: 'Through guiding', slew: 'Slewing the mount', pulse: 'Guide pulses to the mount' }

// Classes of a grid of fields, at least 12 rem a column.
const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2'

// Classes of a grid of the fields of a shared control that puts a note under some of them: the notes span the whole row.
const NOTED_GRID = cn(GRID, '[&>p]:col-span-full')

// Classes of a grid of fields whose unit is a word, such as "frames", which needs 15 rem a column to leave the value room.
const WIDE_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2'

// Settings of the frames of Auto Focus and of centering.
type FrameSettings = SequencerAutoFocusSettings['capture']

// Camera settings of the frames of a tool, without their exposure, as guiding keeps them.
type CameraFields = PlanGuiding['camera']

// Guiding settings of a plan.
type PlanGuiding = SequencerSettings['guiding']

// Thresholds of the guiding watchdog, each criterion present while it applies.
type Watchdog = NonNullable<PlanGuiding['watchdog']>

// DEC backlash compensation of guiding, and its adaptive form.
type Backlash = NonNullable<NonNullable<PlanGuiding['guider']>['decBacklashCompensation']>
type AdaptiveBacklash = Extract<Backlash, { readonly mode: 'adaptive' }>

// Pattern of the successive dithers of the mount.
type DitherPattern = Extract<SequencerDither, { readonly method: 'mount' }>['pattern']

interface ToolSettingsProps {
	readonly plan: SequencerPlan
	readonly onChange: (plan: SequencerPlan) => void
	// Slot names of the setup's wheel, which the filters of the settings are chosen among; absent when they are not known.
	readonly filters?: readonly string[]
	// Camera of the setup: the ranges of its gain and offset and its readout modes, for the frames of the tools.
	readonly camera: PlanCamera
	// Ref of the Dither section, which a remedy of the checks of the plan scrolls into view.
	readonly ditherRef: Ref<HTMLDetailsElement>
	// Name of the active profile, whose forms Copy from profile reads.
	readonly profileName: string
	// Fills the settings from the forms of the active profile.
	readonly onCopySettings: () => void
	// Returns the settings the forms of the active profile give, which Copy from profile would take.
	readonly profileSettings: () => SequencerSettings
	// Returns the dither of each kind from the forms of the active profile, which choosing a kind takes.
	readonly ditherVariants: () => Readonly<Record<DitherKind, SequencerDither>>
}

// Settings of the tools of a plan.
export function ToolSettings({ plan, onChange, filters, camera, ditherRef, profileName, onCopySettings, profileSettings, ditherVariants }: ToolSettingsProps) {
	const { triggers, settings } = plan
	const { capture, autoFocus: focusSettings, centering, flip } = settings
	const autoFocus = triggers.autoFocus
	const set = (patch: Partial<SequencerSettings>) => onChange({ ...plan, settings: { ...settings, ...patch } })
	const setFocus = (patch: Partial<SequencerAutoFocusSettings>) => set({ autoFocus: { ...focusSettings, ...patch } })
	const setCentering = (patch: Partial<SequencerSettings['centering']>) => set({ centering: { ...centering, ...patch } })
	// Whether the settings are those the forms of the active profile give, so Copy from profile would change nothing.
	const unchanged = JSON.stringify(settings) === JSON.stringify(profileSettings())
	const focusTriggers = [
		autoFocus.afterFrames !== undefined && `every ${autoFocus.afterFrames} frames`,
		autoFocus.afterMinutes !== undefined && `every ${autoFocus.afterMinutes} min`,
		autoFocus.afterTemperatureDelta !== undefined && `at a drift of ${autoFocus.afterTemperatureDelta} °C`,
		autoFocus.afterHfdIncrease !== undefined && `when the HFD rises ${autoFocus.afterHfdIncrease.percent} %`,
		autoFocus.firstUseOfEachFilter && 'on each new filter',
	].filter((each) => typeof each === 'string')
	const focusSummary = focusTriggers.length > 0 ? focusTriggers.join(', ').replace(/^./, (letter) => letter.toUpperCase()) : 'No trigger'
	const flipSummary = triggers.meridianFlip ? (flip.recenterAfterFlip ? 'Flips, then recenters' : 'Flips') : 'Off'
	const centeringSummary = `${centering.capture.exposureTime} s exposures, within ${Math.round(centering.tolerance * RAD2DEG * 3600)}″`
	const captureSummary = `${capture.format}${capture.measure ? ', measured' : ''}`
	// Whether anything in the plan runs Auto Focus: a trigger, a flip that refocuses, or an arrival step.
	const focuses =
		autoFocus.afterFrames !== undefined ||
		autoFocus.afterMinutes !== undefined ||
		autoFocus.afterTemperatureDelta !== undefined ||
		autoFocus.afterHfdIncrease !== undefined ||
		autoFocus.firstUseOfEachFilter ||
		(triggers.meridianFlip && (autoFocus.afterFlip || flip.autofocusAfterFlip)) ||
		plan.targets.some((each) => each.onArrival.autoFocus)

	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
				<SectionHeading as="h2">Settings of the tools</SectionHeading>
				<ConfirmButton
					title={`Replace the settings with those of ${profileName}?`}
					message={`The settings of the tools below take the values of the forms of ${profileName}.`}
					confirmLabel="Replace"
					disabled={unchanged}
					tooltip={unchanged ? `Nothing differs from the forms of ${profileName}` : `Takes the settings of the tools below from the forms of ${profileName}`}
					onConfirm={onCopySettings}
				>
					Copy from profile
				</ConfirmButton>
			</div>

			<CollapsibleSection id="sequencer.autofocus" title="Auto Focus" heading="h2" summary={focusSummary} defaultOpen={focuses}>
				<div className={WIDE_GRID}>
					<NumberField label="Auto Focus every" suffix="frames" fallback={30} value={autoFocus.afterFrames} min={1} max={1000} onChange={(afterFrames) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFrames } } })} />
					<NumberField label="Auto Focus after" suffix="min" fallback={60} value={autoFocus.afterMinutes} min={1} max={600} onChange={(afterMinutes) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterMinutes } } })} />
					<NumberField label="Auto Focus at a drift of" suffix="°C" fallback={1} value={autoFocus.afterTemperatureDelta} min={0.1} max={20} step={0.1} onChange={(afterTemperatureDelta) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterTemperatureDelta } } })} />
				</div>
				<HfdRiseCriterion value={autoFocus.afterHfdIncrease} onChange={(afterHfdIncrease) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterHfdIncrease } } })} />
				<Checkbox label="Auto Focus on first use of each filter" title="Used only when the setup has no focus offsets" checked={autoFocus.firstUseOfEachFilter} onChange={(firstUseOfEachFilter) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, firstUseOfEachFilter } } })} />
				<SectionHeading className="pt-2">Sweep</SectionHeading>
				<div className={WIDE_GRID}>
					<Select label="Curve fitting" options={FITTING_MODES} value={focusSettings.fittingMode} format={(mode) => FITTING_MODE_LABELS[mode]} onChange={(fittingMode) => setFocus({ fittingMode })} />
					<NumberInput label="Step size" suffix="steps" value={focusSettings.stepSize} min={1} max={100000} onChange={(stepSize) => setFocus({ stepSize })} />
					<NumberInput label="Positions per side" value={focusSettings.initialOffsetSteps} min={1} max={50} onChange={(initialOffsetSteps) => setFocus({ initialOffsetSteps })} />
					<NumberInput label="Settle time" suffix="s" value={focusSettings.settleDelay} min={0} max={600} step={0.1} onChange={(settleDelay) => setFocus({ settleDelay })} />
					<NumberInput label="Measurement timeout" suffix="s" value={focusSettings.measureTimeout} min={1} max={3600} onChange={(measureTimeout) => setFocus({ measureTimeout })} />
					<NumberInput label="Max RMSD / HFD" value={focusSettings.rmsdThreshold} min={0} max={10} step={0.01} onChange={(rmsdThreshold) => setFocus({ rmsdThreshold })} />
					<FilterChoice label="Focus through" title="Used only when the setup has focus offsets" value={focusSettings.focusFilter} filters={filters} onChange={(focusFilter) => setFocus({ focusFilter })} />
				</div>
				<div className="flex flex-col gap-1">
					<Checkbox label="Start the sweep inward" checked={focusSettings.reversed} onChange={(reversed) => setFocus({ reversed })} />
					<Checkbox label="Start at the last focus" checked={focusSettings.startAtLastFocus === true} onChange={(startAtLastFocus) => setFocus({ startAtLastFocus })} />
					<Checkbox label="Return to the start position when stopped" checked={focusSettings.restoreOnStop} onChange={(restoreOnStop) => setFocus({ restoreOnStop })} />
				</div>
				<SectionHeading className="pt-2">Frames</SectionHeading>
				<FrameFields capture={focusSettings.capture} camera={camera} onChange={(patch) => setFocus({ capture: { ...focusSettings.capture, ...patch } })} />
				<ExposuresByFilter exposures={focusSettings.exposures} filters={filters} fallback={focusSettings.capture.exposureTime} onChange={(exposures) => setFocus({ exposures })} />
				<SectionHeading className="pt-2">Star detection</SectionHeading>
				<div className={NOTED_GRID}>
					<DetectorSettingsControls request={focusSettings.detection} onChange={(detection) => setFocus({ detection })} />
				</div>
				<SectionHeading className="pt-2">Star acceptance</SectionHeading>
				<div className={NOTED_GRID}>
					<AcceptanceControls request={focusSettings.detection} onChange={(detection) => setFocus({ detection })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.flip" title="Meridian flip" heading="h2" summary={flipSummary} defaultOpen={false}>
				<Checkbox label="Flip at the meridian" checked={triggers.meridianFlip} onChange={(meridianFlip) => onChange({ ...plan, triggers: { ...triggers, meridianFlip } })} />
				{triggers.meridianFlip && (
					<div className="flex flex-col gap-1">
						<Checkbox label="Recenter after the flip" checked={flip.recenterAfterFlip} onChange={(recenterAfterFlip) => set({ flip: { ...flip, recenterAfterFlip } })} />
						<Checkbox label="Auto Focus inside the flip" checked={flip.autofocusAfterFlip} onChange={(autofocusAfterFlip) => set({ flip: { ...flip, autofocusAfterFlip } })} />
						<Checkbox label="Auto Focus after a flip that did not refocus" checked={autoFocus.afterFlip} onChange={(afterFlip) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFlip } } })} />
						<Checkbox
							label="Go on after an inferred flip"
							title="A flip the mount did not confirm, only inferred from its pier side or a plate solve; unchecked, it holds the frames until you look"
							checked={flip.allowInferredAutoResume}
							onChange={(allowInferredAutoResume) => set({ flip: { ...flip, allowInferredAutoResume } })}
						/>
						<div className={GRID}>
							<NumberInput label="Mount settle" suffix="s" value={flip.mountSettleSeconds} min={0} max={600} onChange={(mountSettleSeconds) => set({ flip: { ...flip, mountSettleSeconds } })} />
						</div>
					</div>
				)}
			</CollapsibleSection>

			<GuidingSection plan={plan} onChange={onChange} detection={focusSettings.detection} />

			<DitherSection plan={plan} onChange={onChange} sectionRef={ditherRef} ditherVariants={ditherVariants} />

			<CollapsibleSection id="sequencer.centering" title="Centering" heading="h2" summary={centeringSummary} defaultOpen={false}>
				<div className={GRID}>
					<NumberInput label="Tolerance" suffix="″" value={Math.round(centering.tolerance * RAD2DEG * 3600)} min={1} max={3600} onChange={(tolerance) => setCentering({ tolerance: (tolerance / 3600) * DEG2RAD })} />
					<NumberInput label="PA tolerance" suffix="°" value={centering.orientationTolerance * RAD2DEG} min={0.05} max={10} step={0.05} onChange={(tolerance) => setCentering({ orientationTolerance: tolerance * DEG2RAD })} />
					<NumberInput label="Corrections" value={centering.maximumCorrections} min={1} max={10} onChange={(maximumCorrections) => setCentering({ maximumCorrections })} />
					<NumberInput label="Largest correction" suffix="°" value={centering.maximumCorrection * RAD2DEG} min={0.1} max={10} step={0.1} onChange={(correction) => setCentering({ maximumCorrection: correction * DEG2RAD })} />
					<NumberInput label="Frames" value={centering.maximumFrames} min={1} max={30} onChange={(maximumFrames) => setCentering({ maximumFrames })} />
					<NumberInput label="Retries" value={centering.noSolutionRetries} min={0} max={5} onChange={(noSolutionRetries) => setCentering({ noSolutionRetries })} />
					<NumberInput label="Settle time" suffix="s" value={centering.settleDelay} min={0} max={120} step={0.5} onChange={(settleDelay) => setCentering({ settleDelay })} />
					<FilterChoice label="Solve through" value={centering.solveFilter} filters={filters} onChange={(solveFilter) => setCentering({ solveFilter })} />
				</div>
				<Checkbox label="Search the whole sky after an assisted solve finds nothing" checked={centering.blindRetry} onChange={(blindRetry) => setCentering({ blindRetry })} />
				<SectionHeading className="pt-2">Frames</SectionHeading>
				<FrameFields capture={centering.capture} camera={camera} onChange={(patch) => setCentering({ capture: { ...centering.capture, ...patch } })} />
				<SectionHeading className="pt-2">Plate solving</SectionHeading>
				<div className={NOTED_GRID}>
					<StrategyControls request={centering.solving} onChange={(solving) => setCentering({ solving })} />
					<AdvancedControls request={centering.solving} onChange={(solving) => setCentering({ solving })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.capture" title="Capture" heading="h2" summary={captureSummary} defaultOpen={false}>
				<TextInput label="Capture directory" value={capture.directory ?? ''} onChange={(e) => set({ capture: { ...capture, directory: e.currentTarget.value || undefined } })} />
				<TextInput label="File name template" value={capture.filenameTemplate ?? ''} onChange={(e) => set({ capture: { ...capture, filenameTemplate: e.currentTarget.value || undefined } })} />
				<div className={GRID}>
					<Select label="Format" options={CAPTURE_FORMATS} value={capture.format} onChange={(format) => set({ capture: { ...capture, format } })} />
				</div>
				<Checkbox label="Measure frames" checked={capture.measure} onChange={(measure) => set({ capture: { ...capture, measure } })} />
			</CollapsibleSection>

			<CoolingSection plan={plan} onChange={onChange} />

			<FlatsSection plan={plan} onChange={onChange} filters={filters} />
		</>
	)
}

// Calibration policy of a plan whose guiding names none, as the guiding service takes it: restore, calibrate only when
// nothing matches.
const DEFAULT_CALIBRATION_POLICY = { autoRestore: true, recalibrateOnEveryStart: false } as const

// Words of each tracking mode of guiding.
const TRACKING_LABELS: Readonly<Record<PlanGuiding['trackingMode'], string>> = { singleStar: 'Single star', multiStar: 'Multi-star' }

// Words of each pattern of successive dithers.
const PATTERN_LABELS: Readonly<Record<DitherPattern, string>> = { random: 'Random', spiral: 'Spiral', golden: 'Golden spiral', grid: 'Grid' }

// Patterns of successive dithers, in the order they are offered.
const PATTERNS = ['random', 'spiral', 'golden', 'grid'] as const satisfies readonly DitherPattern[]

// Thresholds a watchdog criterion takes when it is checked before it held any: the defaults of the guiding form.
const WATCHDOG_DEFAULTS: Required<Watchdog> = {
	noData: { seconds: DEFAULT_GUIDING_WATCHDOG.noData.seconds },
	error: { arcseconds: DEFAULT_GUIDING_WATCHDOG.error.arcseconds, seconds: DEFAULT_GUIDING_WATCHDOG.error.seconds },
	rms: { arcseconds: DEFAULT_GUIDING_WATCHDOG.rms.arcseconds },
	starMass: { percent: DEFAULT_GUIDING_WATCHDOG.starMass.percent },
	lostFrames: { percent: DEFAULT_GUIDING_WATCHDOG.lostFrames.percent, frames: DEFAULT_GUIDING_WATCHDOG.lostFrames.frames },
}

// Adaptive DEC backlash compensation a plan takes when it is turned on before it held one: that of the guiding form.
const BACKLASH_DEFAULTS: AdaptiveBacklash = { mode: 'adaptive', initialMs: DEFAULT_GUIDING_SETTINGS.decBacklash.initialMs, maxCompensationMs: DEFAULT_GUIDING_SETTINGS.decBacklash.maximumMs, adaptationRate: DEFAULT_GUIDING_SETTINGS.decBacklash.adaptationRate }

interface SectionProps {
	readonly plan: SequencerPlan
	readonly onChange: (plan: SequencerPlan) => void
}

interface GuidingSectionProps extends SectionProps {
	// Star detection of Auto Focus, whose acceptance fills the request the detector controls edit; guiding keeps only its
	// detector.
	readonly detection: StarDetectionRequest
}

// Guiding of a plan: restoring it when the star is lost, then every setting the Guiding tool sets, its client, calibration,
// and guider options falling back on the defaults of the guiding form where the plan names none; the camera of the guide
// frames, whose ranges are not known here; the settle of each start; the watchdog, a criterion checked while it applies;
// and the detector of the guide frames.
function GuidingSection({ plan, onChange, detection }: GuidingSectionProps) {
	const { triggers, settings } = plan
	const { guiding } = settings
	const client = guiding.client ?? {}
	const calibration = guiding.calibration ?? {}
	const guider = guiding.guider ?? {}
	const policy = guiding.calibrationPolicy ?? DEFAULT_CALIBRATION_POLICY
	const defaults = DEFAULT_GUIDING_SETTINGS
	const set = (patch: Partial<PlanGuiding>) => onChange({ ...plan, settings: { ...settings, guiding: { ...guiding, ...patch } } })
	const setClient = (patch: Partial<NonNullable<PlanGuiding['client']>>) => set({ client: { ...client, ...patch } })
	const setGuider = (patch: Partial<NonNullable<PlanGuiding['guider']>>) => set({ guider: { ...guider, ...patch } })
	const summary = `${guiding.exposure} ms exposures${triggers.restoreGuiding ? ', restored when lost' : ''}`

	return (
		<CollapsibleSection id="sequencer.guiding" title="Guiding" heading="h2" summary={summary} defaultOpen={false}>
			<Checkbox label="Restore guiding when the star is lost" checked={triggers.restoreGuiding} onChange={(restoreGuiding) => onChange({ ...plan, triggers: { ...triggers, restoreGuiding } })} />
			<div className={GRID}>
				<NumberInput label="Exposure" suffix="ms" value={guiding.exposure} min={10} max={60000} step={10} onChange={(exposure) => set({ exposure })} />
				<SegmentedControl label="Tracking" options={['singleStar', 'multiStar'] as const} value={guiding.trackingMode} format={(mode) => TRACKING_LABELS[mode]} onChange={(trackingMode) => set({ trackingMode })} />
				<NumberInput label="Search region" suffix="px" value={client.searchRegion ?? defaults.searchRegion} min={16} max={128} step={4} onChange={(searchRegion) => setClient({ searchRegion })} />
				<Select label="Dither pattern" options={PATTERNS} value={client.ditherMode ?? defaults.ditherMode} format={(mode) => PATTERN_LABELS[mode]} onChange={(ditherMode) => setClient({ ditherMode })} />
			</div>
			<div className="flex flex-col gap-1">
				<Checkbox label="Sticky lock position" checked={client.stickyLockPosition ?? defaults.stickyLockPosition} onChange={(stickyLockPosition) => setClient({ stickyLockPosition })} />
				<Checkbox label="Fast recenter after calibration or dither" checked={client.fastRecenter ?? defaults.fastRecenter} onChange={(fastRecenter) => setClient({ fastRecenter })} />
				<Checkbox label="Stop guiding when the mount slews" checked={guiding.stopGuidingOnSlew ?? true} onChange={(stopGuidingOnSlew) => set({ stopGuidingOnSlew })} />
				<Checkbox label="Subtract a Calibration Library dark" checked={guiding.dark !== undefined} onChange={(on) => set({ dark: on ? {} : undefined })} />
			</div>
			<SectionHeading className="pt-2">Calibration</SectionHeading>
			<div className={GRID}>
				<NumberInput label="Calibration step" suffix="ms" value={calibration.raPulse ?? defaults.calibrationPulse} min={1} max={10000} step={50} onChange={(pulse) => set({ calibration: { ...calibration, raPulse: pulse, decPulse: pulse } })} />
			</div>
			<div className="flex flex-col gap-1">
				<Checkbox label="Restore a saved calibration that matches" checked={policy.autoRestore} onChange={(autoRestore) => set({ calibrationPolicy: { ...policy, autoRestore } })} />
				<Checkbox label="Calibrate again on every start" checked={policy.recalibrateOnEveryStart} onChange={(recalibrateOnEveryStart) => set({ calibrationPolicy: { ...policy, recalibrateOnEveryStart } })} />
				<Checkbox label="Declination compensation" checked={client.declinationCompensation ?? defaults.declinationCompensation} onChange={(declinationCompensation) => setClient({ declinationCompensation })} />
				<Checkbox label="Assume DEC orthogonal to RA" checked={calibration.assumeDecOrthogonalToRa ?? defaults.assumeDecOrthogonalToRa} onChange={(assumeDecOrthogonalToRa) => set({ calibration: { ...calibration, assumeDecOrthogonalToRa } })} />
				<Checkbox label="Reverse DEC output after a meridian flip" checked={client.reverseDecOutputAfterMeridianFlip ?? defaults.reverseDecOutputAfterMeridianFlip} onChange={(reverseDecOutputAfterMeridianFlip) => setClient({ reverseDecOutputAfterMeridianFlip })} />
			</div>
			<SectionHeading className="pt-2">Guide algorithm</SectionHeading>
			<div className={GRID}>
				<NumberInput label="RA aggressiveness" value={guider.aggressivenessRA ?? defaults.aggressivenessRA} min={0} max={1} step={0.05} onChange={(aggressivenessRA) => setGuider({ aggressivenessRA })} />
				<NumberInput label="DEC aggressiveness" value={guider.aggressivenessDEC ?? defaults.aggressivenessDEC} min={0} max={1} step={0.05} onChange={(aggressivenessDEC) => setGuider({ aggressivenessDEC })} />
				<NumberInput label="RA max pulse" suffix="ms" value={guider.maxPulseMsRA ?? defaults.maximumPulseRA} min={1} max={10000} step={100} onChange={(maxPulseMsRA) => setGuider({ maxPulseMsRA })} />
				<NumberInput label="DEC max pulse" suffix="ms" value={guider.maxPulseMsDEC ?? defaults.maximumPulseDEC} min={1} max={10000} step={100} onChange={(maxPulseMsDEC) => setGuider({ maxPulseMsDEC })} />
			</div>
			<BacklashFields compensation={guider.decBacklashCompensation ?? { mode: 'off' }} onChange={(decBacklashCompensation) => setGuider({ decBacklashCompensation })} />
			<SectionHeading className="pt-2">Settle</SectionHeading>
			<div className={GRID}>
				<NumberInput label="Settle within" suffix="px" value={guiding.settle.pixels} min={0.1} max={50} step={0.1} onChange={(pixels) => set({ settle: { ...guiding.settle, pixels } })} />
				<NumberInput label="Settle for" suffix="s" value={guiding.settle.time} min={0} max={600} onChange={(time) => set({ settle: { ...guiding.settle, time } })} />
				<NumberInput label="Settle timeout" suffix="s" value={guiding.settle.timeout} min={1} max={3600} step={5} onChange={(timeout) => set({ settle: { ...guiding.settle, timeout } })} />
			</div>
			<SectionHeading className="pt-2">Camera</SectionHeading>
			<FrameFields capture={guiding.camera} onChange={(patch) => set({ camera: { ...guiding.camera, ...patch } })} />
			<SectionHeading className="pt-2">Watchdog</SectionHeading>
			<WatchdogFields watchdog={guiding.watchdog} onChange={(watchdog) => set({ watchdog })} />
			{guiding.detection && (
				<>
					<SectionHeading className="pt-2">Star detection</SectionHeading>
					<div className={NOTED_GRID}>
						<DetectorSettingsControls request={{ ...detection, detector: guiding.detection }} onChange={(request) => set({ detection: request.detector })} />
					</div>
				</>
			)}
		</CollapsibleSection>
	)
}

interface BacklashFieldsProps {
	readonly compensation: Backlash
	readonly onChange: (compensation: Backlash) => void
}

// DEC backlash compensation of guiding: off, or adaptive with its initial estimate and its largest compensation
// (milliseconds) and its adaptation rate. Turned off, the fields keep its last values, which turning it on again restores.
function BacklashFields({ compensation, onChange }: BacklashFieldsProps) {
	const [last, setLast] = useState<AdaptiveBacklash>(compensation.mode === 'adaptive' ? compensation : BACKLASH_DEFAULTS)
	const shown = compensation.mode === 'adaptive' ? compensation : last
	const off = compensation.mode === 'off'

	// Keeps the last adaptive compensation set, here or elsewhere, such as by Copy from profile.
	useEffect(() => {
		if (compensation.mode === 'adaptive') setLast(compensation)
	}, [compensation])

	return (
		<div className={GRID}>
			<SegmentedControl label="DEC backlash" options={['off', 'adaptive'] as const} value={compensation.mode} format={(mode) => (mode === 'off' ? 'Off' : 'Adaptive')} onChange={(mode) => onChange(mode === 'off' ? { mode: 'off' } : last)} />
			<NumberInput label="Initial backlash" suffix="ms" value={shown.initialMs} min={0} max={shown.maxCompensationMs} step={50} disabled={off} onChange={(initialMs) => onChange({ ...shown, initialMs })} />
			<NumberInput label="Largest compensation" suffix="ms" value={shown.maxCompensationMs} min={0} max={10000} step={50} disabled={off} onChange={(maxCompensationMs) => onChange({ ...shown, maxCompensationMs, initialMs: Math.min(shown.initialMs, maxCompensationMs) })} />
			<NumberInput label="Adaptation rate" value={shown.adaptationRate} min={0} max={1} step={0.05} disabled={off} onChange={(adaptationRate) => onChange({ ...shown, adaptationRate })} />
		</div>
	)
}

interface WatchdogFieldsProps {
	// Thresholds of the criteria that apply; absent when none does.
	readonly watchdog?: Watchdog
	readonly onChange: (watchdog: Watchdog | undefined) => void
}

// Criteria of the guiding watchdog, each a checkbox checked while it applies and its thresholds: no guide data for seconds,
// an error above arcseconds held for seconds, an RMS above arcseconds, a star mass below a percent of its reference, and
// at least a percent of the latest frames lost. Unchecked, a criterion keeps its last thresholds, which checking it again
// restores.
function WatchdogFields({ watchdog = {}, onChange }: WatchdogFieldsProps) {
	const [last, setLast] = useState<Required<Watchdog>>({ ...WATCHDOG_DEFAULTS, ...watchdog })
	const shown: Required<Watchdog> = { ...last, ...watchdog }
	const key = JSON.stringify(watchdog)

	// Keeps the last thresholds of every criterion set, here or elsewhere, such as by Copy from profile.
	useEffect(() => {
		setLast((previous) => ({ ...previous, ...watchdog }))
	}, [key])

	// Turns a criterion on with its last thresholds, or off; the watchdog is absent once no criterion applies.
	function toggle(criterion: keyof Watchdog, on: boolean) {
		const pick = <K extends keyof Watchdog>(name: K) => (name === criterion ? (on ? shown[name] : undefined) : watchdog[name])
		const noData = pick('noData')
		const error = pick('error')
		const rms = pick('rms')
		const starMass = pick('starMass')
		const lostFrames = pick('lostFrames')
		const next: Watchdog = { ...(noData && { noData }), ...(error && { error }), ...(rms && { rms }), ...(starMass && { starMass }), ...(lostFrames && { lostFrames }) }
		onChange(Object.keys(next).length > 0 ? next : undefined)
	}

	return (
		<div className="flex flex-col gap-2">
			<WatchdogCriterion label="Warn without guide data" on={watchdog.noData !== undefined} onToggle={(on) => toggle('noData', on)}>
				<NumberInput label="No frame for" suffix="s" value={shown.noData.seconds} min={5} max={3600} step={5} disabled={watchdog.noData === undefined} onChange={(seconds) => onChange({ ...watchdog, noData: { seconds } })} />
			</WatchdogCriterion>
			<WatchdogCriterion label="Warn on a large error" on={watchdog.error !== undefined} onToggle={(on) => toggle('error', on)}>
				<NumberInput label="Error above" suffix="″" value={shown.error.arcseconds} min={0.1} max={60} step={0.1} disabled={watchdog.error === undefined} onChange={(arcseconds) => onChange({ ...watchdog, error: { ...shown.error, arcseconds } })} />
				<NumberInput label="Held for" suffix="s" value={shown.error.seconds} min={1} max={3600} step={5} disabled={watchdog.error === undefined} onChange={(seconds) => onChange({ ...watchdog, error: { ...shown.error, seconds } })} />
			</WatchdogCriterion>
			<WatchdogCriterion label="Warn on a high RMS" on={watchdog.rms !== undefined} onToggle={(on) => toggle('rms', on)}>
				<NumberInput label="RMS above" suffix="″" value={shown.rms.arcseconds} min={0.1} max={60} step={0.1} disabled={watchdog.rms === undefined} onChange={(arcseconds) => onChange({ ...watchdog, rms: { arcseconds } })} />
			</WatchdogCriterion>
			<WatchdogCriterion label="Warn on a star mass drop" on={watchdog.starMass !== undefined} onToggle={(on) => toggle('starMass', on)}>
				<NumberInput label="Mass below" suffix="%" value={shown.starMass.percent} min={1} max={99} step={5} disabled={watchdog.starMass === undefined} onChange={(percent) => onChange({ ...watchdog, starMass: { percent } })} />
			</WatchdogCriterion>
			<WatchdogCriterion label="Warn on lost frames" on={watchdog.lostFrames !== undefined} onToggle={(on) => toggle('lostFrames', on)}>
				<NumberInput label="Lost at least" suffix="%" value={shown.lostFrames.percent} min={1} max={100} step={5} disabled={watchdog.lostFrames === undefined} onChange={(percent) => onChange({ ...watchdog, lostFrames: { ...shown.lostFrames, percent } })} />
				<NumberInput label="Of the last" suffix="frames" value={shown.lostFrames.frames} min={2} max={500} disabled={watchdog.lostFrames === undefined} onChange={(frames) => onChange({ ...watchdog, lostFrames: { ...shown.lostFrames, frames } })} />
			</WatchdogCriterion>
		</div>
	)
}

// A criterion with thresholds, such as one of the watchdog: its checkbox and, beside it, its thresholds.
function WatchdogCriterion({ label, on, onToggle, children }: { readonly label: string; readonly on: boolean; readonly onToggle: (on: boolean) => void; readonly children: ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<Checkbox label={label} checked={on} onChange={onToggle} />
			<div className={WIDE_GRID}>{children}</div>
		</div>
	)
}

// Rise the HFD criterion of Auto Focus takes when it is turned on for the first time: 15 % over medians of 5 frames, above
// the frame-to-frame scatter of the seeing; the editor offers it, and the plan stores it only once turned on.
const DEFAULT_HFD_RISE = { percent: 15, frames: 5 } as const

// HFD criterion of Auto Focus of a plan.
type HfdRise = NonNullable<SequencerPlan['triggers']['autoFocus']['afterHfdIncrease']>

// Auto Focus on a rise of the HFD: its checkbox and, beside it, the rise in percent and the frames each median takes, which
// keep their last values while it is off.
function HfdRiseCriterion({ value, onChange }: { readonly value?: HfdRise; readonly onChange: (value: HfdRise | undefined) => void }) {
	const [last, setLast] = useState<HfdRise>(value ?? DEFAULT_HFD_RISE)
	const shown = value ?? last

	// Keeps the last value set, here or elsewhere, such as by an import.
	useEffect(() => {
		if (value) setLast(value)
	}, [value])

	return (
		<WatchdogCriterion label="Auto Focus when the HFD rises" on={value !== undefined} onToggle={(on) => onChange(on ? last : undefined)}>
			<NumberInput label="By" suffix="%" value={shown.percent} min={1} max={200} disabled={value === undefined} onChange={(percent) => onChange({ ...shown, percent })} />
			<NumberInput label="Over" suffix="frames" value={shown.frames} min={1} max={50} disabled={value === undefined} onChange={(frames) => onChange({ ...shown, frames })} />
		</WatchdogCriterion>
	)
}

interface DitherSectionProps extends SectionProps {
	// Ref of the section, which a remedy of the checks of the plan scrolls into view.
	readonly sectionRef: Ref<HTMLDetailsElement>
	// Returns the dither of each kind from the forms of the active profile, which choosing a kind takes.
	readonly ditherVariants: () => Readonly<Record<DitherKind, SequencerDither>>
}

// Dithering of a plan: whether it dithers between light frames, by which way, every how many frames, and the settings of
// that way: through guiding, its size in guide pixels (or arcseconds), whether it moves RA only, and the settle it waits
// for; by moving the mount, its size in arcseconds, pattern, mechanical settle, and RA only, and for guide pulses the
// direction of each axis and the longest pulse.
function DitherSection({ plan, onChange, sectionRef, ditherVariants }: DitherSectionProps) {
	const { triggers, settings } = plan
	const { dither } = settings
	const set = (next: SequencerDither) => onChange({ ...plan, settings: { ...settings, dither: next } })
	const summary = triggers.dither ? `Every ${dither.everyFrames} frames, ${DITHER_LABELS[ditherKind(dither)].toLowerCase()}` : 'Off'

	return (
		<CollapsibleSection ref={sectionRef} className="scroll-mt-2" id="sequencer.dither" title="Dither" heading="h2" summary={summary} defaultOpen={false}>
			<Checkbox label="Dither between light frames" checked={triggers.dither} onChange={(on) => onChange({ ...plan, triggers: { ...triggers, dither: on } })} />
			{triggers.dither && (
				<>
					<div className={WIDE_GRID}>
						<Select label="Dither by" options={['guided', 'slew', 'pulse'] as const} value={ditherKind(dither)} format={(kind) => DITHER_LABELS[kind]} onChange={(kind) => set({ ...ditherVariants()[kind], everyFrames: dither.everyFrames })} />
						<NumberInput label="Dither every" suffix="frames" value={dither.everyFrames} min={1} max={1000} onChange={(everyFrames) => set({ ...dither, everyFrames })} />
						{dither.method === 'guided' ? (
							dither.amount.unit === 'guidePixel' ? (
								<NumberInput label="Amount" suffix="px" value={dither.amount.value} min={0.1} max={100} step={0.5} onChange={(value) => set({ ...dither, amount: { ...dither.amount, value } })} />
							) : (
								<NumberInput label="Amount" suffix="″" value={dither.amount.value * RAD2DEG * 3600} min={0.1} max={120} step={0.5} onChange={(arcseconds) => set({ ...dither, amount: { ...dither.amount, value: (arcseconds / 3600) * DEG2RAD } })} />
							)
						) : (
							<>
								<NumberInput label="Amount" suffix="″" value={dither.amount} min={0.1} max={120} onChange={(amount) => set({ ...dither, amount })} />
								<Select label="Pattern" options={PATTERNS} value={dither.pattern} format={(pattern) => PATTERN_LABELS[pattern]} onChange={(pattern) => set({ ...dither, pattern })} />
								<NumberInput label="Settle" suffix="s" value={dither.settleTime} min={0} max={120} onChange={(settleTime) => set({ ...dither, settleTime })} />
							</>
						)}
						{dither.method === 'guided' && (
							<>
								<NumberInput label="Settle within" suffix="px" value={dither.settle.pixels} min={0.1} max={50} step={0.1} onChange={(pixels) => set({ ...dither, settle: { ...dither.settle, pixels } })} />
								<NumberInput label="Settle for" suffix="s" value={dither.settle.time} min={0} max={600} onChange={(time) => set({ ...dither, settle: { ...dither.settle, time } })} />
								<NumberInput label="Settle timeout" suffix="s" value={dither.settle.timeout} min={1} max={3600} step={5} onChange={(timeout) => set({ ...dither, settle: { ...dither.settle, timeout } })} />
							</>
						)}
						{dither.method === 'mount' && dither.movement === 'pulse' && (
							<>
								<Select label="+RA pulse" options={['EAST', 'WEST'] as const} value={dither.rightAscensionDirection} format={directionLabel} onChange={(rightAscensionDirection) => set({ ...dither, rightAscensionDirection })} />
								<Select label="+DEC pulse" options={['NORTH', 'SOUTH'] as const} value={dither.declinationDirection} format={directionLabel} onChange={(declinationDirection) => set({ ...dither, declinationDirection })} />
								<NumberInput label="Max pulse" suffix="ms" value={dither.maxPulseDuration} min={1} max={10000} step={100} onChange={(maxPulseDuration) => set({ ...dither, maxPulseDuration })} />
							</>
						)}
					</div>
					<Checkbox label="Dither in RA only" checked={dither.raOnly} onChange={(raOnly) => set({ ...dither, raOnly })} />
				</>
			)}
		</CollapsibleSection>
	)
}

// Returns a guide direction in words, such as "East".
function directionLabel(direction: string) {
	return direction.charAt(0) + direction.slice(1).toLowerCase()
}

// Formats the frames of a plan can be saved in.
const CAPTURE_FORMATS = ['FITS', 'XISF'] as const satisfies readonly SequencerCaptureSettings['format'][]

// Brightness range a brightness search of a flat filter takes when it is limited before it held one, in the panel's
// units; the operator narrows it to the panel.
const BRIGHTNESS_RANGE_FALLBACK: readonly [number, number] = [0, 100]

// Cooling and warming of the camera: the temperature each reaches (also set beside its step of the start and the end), the
// rate the setpoint moves at, absent commanding it at once, the tolerance a reading counts as reached within, the hold of
// the cooling, and the longest wait of each.
function CoolingSection({ plan, onChange }: SectionProps) {
	const { settings } = plan
	const { cooling, warming } = settings
	const setCooling = (patch: Partial<SequencerSettings['cooling']>) => onChange({ ...plan, settings: { ...settings, cooling: { ...cooling, ...patch } } })
	const setWarming = (patch: Partial<SequencerSettings['warming']>) => onChange({ ...plan, settings: { ...settings, warming: { ...warming, ...patch } } })
	const summary = `Cools to ${formatTemperature(cooling.target)}, warms to ${formatTemperature(warming.target)}`

	return (
		<CollapsibleSection id="sequencer.cooling" title="Cooling and warming" heading="h2" summary={summary} defaultOpen={false}>
			<SectionHeading>Cooling</SectionHeading>
			<div className={WIDE_GRID}>
				<NumberInput label="Target" suffix="°C" value={cooling.target} min={-60} max={40} step={0.5} onChange={(target) => setCooling({ target })} />
				<NumberField label="Ramp the setpoint" suffix="°C/min" fallback={1} value={cooling.rate} min={0.1} max={20} step={0.1} onChange={(rate) => setCooling({ rate })} />
				<NumberInput label="Tolerance" suffix="°C" value={cooling.tolerance} min={0.1} max={5} step={0.1} onChange={(tolerance) => setCooling({ tolerance })} />
				<NumberInput label="Hold" suffix="s" value={cooling.hold} min={0} max={3600} onChange={(hold) => setCooling({ hold })} />
				<NumberInput label="Timeout" suffix="s" value={cooling.timeout} min={1} max={14400} onChange={(timeout) => setCooling({ timeout })} />
			</div>
			<SectionHeading className="pt-2">Warming</SectionHeading>
			<div className={WIDE_GRID}>
				<NumberInput label="Target" suffix="°C" value={warming.target} min={-20} max={40} step={0.5} onChange={(target) => setWarming({ target })} />
				<NumberField label="Ramp the setpoint" suffix="°C/min" fallback={1} value={warming.rate} min={0.1} max={20} step={0.1} onChange={(rate) => setWarming({ rate })} />
				<NumberInput label="Tolerance" suffix="°C" value={warming.tolerance} min={0.1} max={5} step={0.1} onChange={(tolerance) => setWarming({ tolerance })} />
				<NumberInput label="Timeout" suffix="s" value={warming.timeout} min={1} max={14400} onChange={(timeout) => setWarming({ timeout })} />
			</div>
		</CollapsibleSection>
	)
}

interface FlatsSectionProps extends SectionProps {
	// Slot names of the setup's wheel, which the flat filters are chosen among; absent when they are not known.
	readonly filters?: readonly string[]
}

// Matched flats at the end of the night: the Flat Wizard settings of every filter (directory, masters, effective clipping,
// panel settle, trials, rejections, and starting at the trained values), then each filter with its frames and search, up
// to FLAT_WIZARD_MAXIMUM_FILTERS, added and removed here. Exposures in seconds, levels in DN, brightness in the panel's
// units.
function FlatsSection({ plan, onChange, filters }: FlatsSectionProps) {
	const { settings } = plan
	const { flats } = settings
	const { wizard } = flats
	const setFlats = (patch: Partial<SequencerSettings['flats']>) => onChange({ ...plan, settings: { ...settings, flats: { ...flats, ...patch } } })
	const setWizard = (patch: Partial<SequencerSettings['flats']['wizard']>) => setFlats({ wizard: { ...wizard, ...patch } })
	const setFilter = (index: number, patch: Partial<SequencerFlatsFilter>) => setFlats({ filters: flats.filters.map((each, at) => (at === index ? { ...each, ...patch } : each)) })
	const summary = flats.filters.length === 0 ? 'No filter' : flats.filters.map((each) => each.filter).join(', ')
	const used = new Set(flats.filters.map((each) => each.filter))
	// Filter a new group takes: the first of the wheel no group names yet, else a numbered one.
	const nextFilter = filters?.find((name) => !used.has(name)) ?? `Filter ${flats.filters.length + 1}`

	return (
		<CollapsibleSection id="sequencer.flats" title="Matched flats" heading="h2" summary={summary} defaultOpen={false}>
			<TextInput label="Server directory" value={wizard.directory ?? ''} onChange={(e) => setWizard({ directory: e.currentTarget.value.trim() || undefined })} />
			<div className={WIDE_GRID}>
				<NumberInput label="Panel settle" suffix="s" value={wizard.settleTime} min={0} max={600} step={0.5} onChange={(settleTime) => setWizard({ settleTime })} />
				<NumberInput label="Trial frames" value={wizard.maximumTrials} min={1} max={20} onChange={(maximumTrials) => setWizard({ maximumTrials })} />
				<NumberInput label="Rejections" value={wizard.maximumRejections} min={0} max={100} onChange={(maximumRejections) => setWizard({ maximumRejections })} />
				<NumberField label="Effective clipping" suffix="ADU" fallback={DEFAULT_FLAT_WIZARD_EFFECTIVE_CLIP} value={wizard.effectiveClip} min={1} max={1000000} onChange={(effectiveClip) => setWizard({ effectiveClip })} />
			</div>
			<div className="flex flex-col gap-1">
				<Checkbox label="Generate masters after acquisition" checked={wizard.generateMasters === true} onChange={(generateMasters) => setWizard({ generateMasters: generateMasters || undefined })} />
				<Checkbox label="Start at the trained values" checked={wizard.useTrained !== false} onChange={(useTrained) => setWizard({ useTrained: useTrained ? undefined : false })} />
			</div>
			{flats.filters.map((filter, index) => (
				<FlatFilterFields key={`${filter.filter}-${index}`} filter={filter} filters={filters} onChange={(patch) => setFilter(index, patch)} onRemove={() => setFlats({ filters: flats.filters.filter((_, at) => at !== index) })} />
			))}
			<div>
				<Button
					variant="secondary"
					disabled={flats.filters.length >= FLAT_WIZARD_MAXIMUM_FILTERS}
					title={flats.filters.length >= FLAT_WIZARD_MAXIMUM_FILTERS ? `At most ${FLAT_WIZARD_MAXIMUM_FILTERS} filters` : undefined}
					onClick={() => setFlats({ filters: [...flats.filters, { ...NEW_FLAT_FILTER, filter: nextFilter }] })}
				>
					Add filter
				</Button>
			</div>
		</CollapsibleSection>
	)
}

// Flat filter a new group starts as, but for its name: the Flat Wizard's first group.
const { slot: _slot, ...NEW_FLAT_FILTER } = DEFAULT_FLAT_WIZARD_FILTER

interface FlatFilterFieldsProps {
	readonly filter: SequencerFlatsFilter
	// Slot names of the setup's wheel; absent when they are not known, which leaves the name typed.
	readonly filters?: readonly string[]
	readonly onChange: (patch: Partial<SequencerFlatsFilter>) => void
	readonly onRemove: () => void
}

// A filter of the matched flats: its name, the frames to save, what its search finds, with the exposures of an exposure
// search (seconds) or the fixed exposure and brightness range of a brightness search, the levels the median must reach
// (DN), and the brightness of the panel, absent keeping the one it reports.
function FlatFilterFields({ filter, filters, onChange, onRemove }: FlatFilterFieldsProps) {
	const search = filter.search ?? 'exposure'
	const missing = filters !== undefined && !filters.includes(filter.filter)

	return (
		<div className="flex flex-col gap-2 rounded-md border border-line-100 p-3">
			<div className={WIDE_GRID}>
				{filters ? (
					<Select label="Filter" options={missing ? [filter.filter, ...filters] : filters} value={filter.filter} format={(name) => (name === filter.filter && missing ? `${name} (not on the wheel)` : name)} onChange={(name) => onChange({ filter: name })} />
				) : (
					<TextInput label="Filter" value={filter.filter} clearable={false} onChange={(e) => onChange({ filter: e.currentTarget.value })} onBlur={(e) => e.currentTarget.value.trim() === '' && onChange({ filter: 'Filter' })} />
				)}
				<NumberInput label="Frames" value={filter.count} min={1} max={500} onChange={(count) => onChange({ count })} />
				<SegmentedControl label="Search" options={['exposure', 'brightness'] as const} value={search} format={(each) => (each === 'exposure' ? 'Exposure' : 'Brightness')} onChange={(next) => onChange({ search: next === 'exposure' ? undefined : next })} />
				{search === 'exposure' ? (
					<>
						<NumberInput label="First exposure" suffix="s" value={filter.initialExposure} min={filter.minimumExposure} max={filter.maximumExposure} step={0.01} onChange={(initialExposure) => onChange({ initialExposure })} />
						<NumberInput label="Min exposure" suffix="s" value={filter.minimumExposure} min={0.001} max={600} step={0.001} onChange={(minimumExposure) => onChange({ minimumExposure })} />
						<NumberInput label="Max exposure" suffix="s" value={filter.maximumExposure} min={0.001} max={600} step={0.1} onChange={(maximumExposure) => onChange({ maximumExposure })} />
					</>
				) : (
					<>
						<NumberInput label="Exposure" suffix="s" value={filter.exposure ?? filter.initialExposure} min={0.001} max={600} step={0.01} onChange={(exposure) => onChange({ exposure })} />
						<NumberField
							label="Min brightness"
							fallback={(filter.brightnessRange ?? BRIGHTNESS_RANGE_FALLBACK)[0]}
							value={filter.brightnessRange?.[0]}
							min={0}
							max={1000000}
							onChange={(minimum) => onChange({ brightnessRange: minimum === undefined ? undefined : [minimum, Math.max(minimum, filter.brightnessRange?.[1] ?? BRIGHTNESS_RANGE_FALLBACK[1])] })}
						/>
						<NumberField
							label="Max brightness"
							fallback={(filter.brightnessRange ?? BRIGHTNESS_RANGE_FALLBACK)[1]}
							value={filter.brightnessRange?.[1]}
							min={0}
							max={1000000}
							onChange={(maximum) => onChange({ brightnessRange: maximum === undefined ? undefined : [Math.min(maximum, filter.brightnessRange?.[0] ?? BRIGHTNESS_RANGE_FALLBACK[0]), maximum] })}
						/>
					</>
				)}
				<NumberInput label="Target min" suffix={flatTargetSuffix(filter.targetRange[0])} value={flatTargetPercent(filter.targetRange[0])} min={0} max={Math.floor(flatTargetPercent(filter.targetRange[1]))} onChange={(minimum) => onChange({ targetRange: [flatTargetAdu(minimum), filter.targetRange[1]] })} />
				<NumberInput label="Target max" suffix={flatTargetSuffix(filter.targetRange[1])} value={flatTargetPercent(filter.targetRange[1])} min={Math.ceil(flatTargetPercent(filter.targetRange[0]))} max={100} onChange={(maximum) => onChange({ targetRange: [filter.targetRange[0], flatTargetAdu(maximum)] })} />
				<NumberField label={search === 'brightness' ? 'First brightness' : 'Panel brightness'} fallback={0} value={filter.brightness} min={0} max={1000000} onChange={(brightness) => onChange({ brightness })} />
			</div>
			<div>
				<Button variant="secondary" onClick={onRemove}>
					Remove {filter.filter}
				</Button>
			</div>
		</div>
	)
}

interface FrameFieldsProps {
	// Camera settings, with the exposure of the frames when the tool sets one here (not guiding, whose exposure is its own).
	readonly capture: CameraFields & { readonly exposureTime?: number }
	// Camera whose ranges bound the gain and offset and whose readout modes are offered; absent for one not known here,
	// such as the guide camera.
	readonly camera?: PlanCamera
	// Receives the fields changed.
	readonly onChange: (patch: Partial<FrameSettings>) => void
}

// Camera settings of the frames of a tool: exposure (seconds) when it has one here, gain and offset (camera units),
// binning (both axes), readout mode, and an optional subframe in unbinned sensor pixels.
function FrameFields({ capture, camera, onChange }: FrameFieldsProps) {
	const edit = onChange

	return (
		<>
			<div className={GRID}>
				{capture.exposureTime !== undefined && <NumberInput label="Exposure" suffix="s" value={capture.exposureTime} min={0.001} max={3600} step={0.01} onChange={(exposureTime) => edit({ exposureTime })} />}
				<NumberInput label="Gain" value={capture.gain} min={camera?.gain?.min ?? 0} max={camera?.gain?.max ?? 100000} onChange={(gain) => edit({ gain })} />
				<NumberInput label="Offset" value={capture.offset} min={camera?.offset?.min ?? 0} max={camera?.offset?.max ?? 100000} onChange={(offset) => edit({ offset })} />
				<NumberInput label="Bin" value={capture.binX} min={1} max={16} onChange={(bin) => edit({ binX: bin, binY: bin })} />
				<ReadoutChoice value={capture.frameFormat} formats={camera?.formats} onChange={(frameFormat) => edit({ frameFormat })} />
			</div>
			<Checkbox label="Subframe" checked={capture.subframe} onChange={(subframe) => edit({ subframe })} />
			{capture.subframe && (
				<div className={GRID}>
					<NumberInput label="X" suffix="px" value={capture.x} min={0} max={100000} onChange={(x) => edit({ x })} />
					<NumberInput label="Y" suffix="px" value={capture.y} min={0} max={100000} onChange={(y) => edit({ y })} />
					<NumberInput label="Width" suffix="px" value={capture.width} min={0} max={100000} onChange={(width) => edit({ width })} />
					<NumberInput label="Height" suffix="px" value={capture.height} min={0} max={100000} onChange={(height) => edit({ height })} />
				</div>
			)}
		</>
	)
}

interface ReadoutChoiceProps {
	// Readout mode by its name; empty leaves the camera's.
	readonly value: string
	// Readout modes of the camera; absent while it is not connected, which leaves only the camera's and the mode held.
	readonly formats?: PlanCamera['formats']
	readonly onChange: (value: string) => void
}

// Readout mode of the frames of a tool: the camera's, or one of its readout modes by its label. A mode not known stays
// among the choices, so it shows as it is until another is chosen.
function ReadoutChoice({ value, formats = [], onChange }: ReadoutChoiceProps) {
	const missing = value !== '' && !formats.some((format) => format.name === value)
	const options = ['', ...(missing ? [value] : []), ...formats.map((format) => format.name)]
	return <Select label="Readout" options={options} value={value} format={(name) => (name === '' ? 'Camera default' : formats.find((each) => each.name === name)?.label || name)} onChange={onChange} className="min-w-0" />
}

interface FilterChoiceProps {
	readonly label: string
	// Tooltip of the field, such as when it is used.
	readonly title?: string
	// Name of the filter; absent for the filter in place.
	readonly value?: string
	// Slot names of the setup's wheel; absent when they are not known, which leaves the name typed.
	readonly filters?: readonly string[]
	readonly onChange: (value: string | undefined) => void
}

// Filter a tool works through: the filter in place, or one of the slots of the setup's wheel; the name typed while the
// wheel is not known. A name the wheel does not have stays among the choices, so it shows as it is until another is chosen.
function FilterChoice({ label, title, value, filters, onChange }: FilterChoiceProps) {
	if (!filters) return <TextInput label={label} title={title} placeholder="Filter in place" value={value ?? ''} className="min-w-0" onChange={(e) => onChange(e.currentTarget.value.trim() === '' ? undefined : e.currentTarget.value)} />
	const missing = value !== undefined && !filters.includes(value)
	const options = ['', ...(missing ? [value] : []), ...filters]
	return <Select label={label} title={title} options={options} value={value ?? ''} format={(name) => (name === '' ? 'Filter in place' : name === value && missing ? `${name} (not on the wheel)` : name)} onChange={(name) => onChange(name === '' ? undefined : name)} className="min-w-0" />
}

interface ExposuresByFilterProps {
	readonly exposures?: readonly SequencerFilterExposure[]
	// Slot names of the setup's wheel; absent when they are not known, which lists only the filters that have an exposure.
	readonly filters?: readonly string[]
	// Exposure a filter takes when it is checked, in seconds: that of the frames.
	readonly fallback: number
	// Receives the exposures, absent when no filter has its own.
	readonly onChange: (exposures: readonly SequencerFilterExposure[] | undefined) => void
}

// Exposure of the Auto Focus frames through each filter, in seconds: one optional field per filter of the wheel, and per
// filter that has one, checked while the filter has its own exposure instead of that of the frames.
function ExposuresByFilter({ exposures = [], filters = [], fallback, onChange }: ExposuresByFilterProps) {
	const names = [...new Set([...filters, ...exposures.map((each) => each.filter)])]
	if (names.length === 0) return null

	// Sets or clears the exposure of a filter, keeping the order of the others.
	function edit(filter: string, exposure: number | undefined) {
		const next = exposure === undefined ? exposures.filter((each) => each.filter !== filter) : exposures.some((each) => each.filter === filter) ? exposures.map((each) => (each.filter === filter ? { filter, exposure } : each)) : [...exposures, { filter, exposure }]
		onChange(next.length > 0 ? next : undefined)
	}

	return (
		<>
			<SectionHeading className="pt-2">Exposure by filter</SectionHeading>
			<div className={GRID}>
				{names.map((name) => (
					<NumberField key={name} label={name} suffix="s" fallback={fallback} value={exposures.find((each) => each.filter === name)?.exposure} min={0.001} max={3600} step={0.01} onChange={(exposure) => edit(name, exposure)} />
				))}
			</div>
		</>
	)
}
