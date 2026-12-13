import type { SequencerAutoFocusSettings, SequencerDither, SequencerFilterExposure, SequencerPlan, SequencerSettings } from 'api'
import { cn } from 'cn'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import type { Ref } from 'react'
import { FITTING_MODE_LABELS, FITTING_MODES } from '../camera/autofocus'
import { AdvancedControls, StrategyControls } from '../platesolving/PlateSolveControls'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { AcceptanceControls, DetectorSettingsControls } from '../stars/StarRequestControls'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { NumberField } from './NumberField'
import { settingsSummaries } from './plan'
import type { PlanCamera } from './PlanEditor'
import { type DitherKind, ditherKind } from './settings'

// Settings of the tools of a plan of the Sequencer, under Copy from profile, which replaces them with the forms of the
// active profile once confirmed: each tool with its trigger and every setting its own tool lets the operator set, in the
// plan's request shape (Auto Focus with its sweep, frames, exposures by filter, and star detection; the meridian flip;
// guiding; dithering; centering with its frames and plate solving; and the capture output). A tool nothing in the plan uses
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

interface ToolSettingsProps {
	readonly plan: SequencerPlan
	readonly onChange: (plan: SequencerPlan) => void
	// Slot names of the setup's wheel, which the filters of the settings are chosen among; absent when they are not known.
	readonly filters?: readonly string[]
	// Camera of the setup: the ranges of its gain and offset and its readout modes, for the frames of the tools.
	readonly camera: PlanCamera
	// Ref of the Dither section, which a remedy of the Run panel scrolls into view.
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
	const { capture, autoFocus: focusSettings, centering, guiding, dither, flip } = settings
	const autoFocus = triggers.autoFocus
	const summaries = settingsSummaries(settings)
	const set = (patch: Partial<SequencerSettings>) => onChange({ ...plan, settings: { ...settings, ...patch } })
	const setFocus = (patch: Partial<SequencerAutoFocusSettings>) => set({ autoFocus: { ...focusSettings, ...patch } })
	const setCentering = (patch: Partial<SequencerSettings['centering']>) => set({ centering: { ...centering, ...patch } })
	// Whether the settings are those the forms of the active profile give, so Copy from profile would change nothing.
	const unchanged = JSON.stringify(settings) === JSON.stringify(profileSettings())
	const focusTriggers = [
		autoFocus.afterFrames !== undefined && `every ${autoFocus.afterFrames} frames`,
		autoFocus.afterMinutes !== undefined && `every ${autoFocus.afterMinutes} min`,
		autoFocus.afterTemperatureDelta !== undefined && `at a drift of ${autoFocus.afterTemperatureDelta} °C`,
		autoFocus.firstUseOfEachFilter && 'on each new filter',
	].filter((each) => typeof each === 'string')
	const focusSummary = focusTriggers.length > 0 ? focusTriggers.join(', ').replace(/^./, (letter) => letter.toUpperCase()) : 'No trigger'
	const flipSummary = triggers.meridianFlip ? (flip.recenterAfterFlip ? 'Flips, then recenters' : 'Flips') : 'Off'
	const guidingSummary = `${guiding.exposure} ms exposures${triggers.restoreGuiding ? ', restored when lost' : ''}`
	const ditherSummary = triggers.dither ? `Every ${dither.everyFrames} frames, ${DITHER_LABELS[ditherKind(dither)].toLowerCase()}` : 'Off'
	const centeringSummary = `${centering.capture.exposureTime} s exposures, within ${Math.round(centering.tolerance * RAD2DEG * 3600)}″`
	const captureSummary = `${capture.format}${capture.measure ? ', measured' : ''}`
	// Whether anything in the plan runs Auto Focus: a trigger, a flip that refocuses, or an arrival step.
	const focuses = autoFocus.afterFrames !== undefined || autoFocus.afterMinutes !== undefined || autoFocus.afterTemperatureDelta !== undefined || autoFocus.firstUseOfEachFilter || (triggers.meridianFlip && (autoFocus.afterFlip || flip.autofocusAfterFlip)) || plan.targets.some((each) => each.onArrival.autoFocus)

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
				<FrameFields capture={focusSettings.capture} camera={camera} onChange={(next) => setFocus({ capture: next })} />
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
					</div>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.guiding" title="Guiding" heading="h2" summary={guidingSummary} defaultOpen={false}>
				<Checkbox label="Restore guiding when the star is lost" checked={triggers.restoreGuiding} onChange={(restoreGuiding) => onChange({ ...plan, triggers: { ...triggers, restoreGuiding } })} />
				<div className={GRID}>
					<NumberInput label="Guide exposure" suffix="ms" value={guiding.exposure} min={10} max={60000} step={10} onChange={(exposure) => set({ guiding: { ...guiding, exposure } })} />
				</div>
				<Notice>{summaries.guiding}</Notice>
			</CollapsibleSection>

			<CollapsibleSection ref={ditherRef} className="scroll-mt-2" id="sequencer.dither" title="Dither" heading="h2" summary={ditherSummary} defaultOpen={false}>
				<Checkbox label="Dither between light frames" checked={triggers.dither} onChange={(on) => onChange({ ...plan, triggers: { ...triggers, dither: on } })} />
				{triggers.dither && (
					<>
						<div className={GRID}>
							<Select label="Dither by" options={['guided', 'slew', 'pulse'] as const} value={ditherKind(dither)} format={(kind) => DITHER_LABELS[kind]} onChange={(kind) => set({ dither: { ...ditherVariants()[kind], everyFrames: dither.everyFrames } })} />
							<NumberInput label="Dither every" suffix="frames" value={dither.everyFrames} min={1} max={1000} onChange={(everyFrames) => set({ dither: { ...dither, everyFrames } })} />
						</div>
						<Notice>{summaries.dither}</Notice>
					</>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.centering" title="Centering" heading="h2" summary={centeringSummary} defaultOpen={false}>
				<div className={GRID}>
					<NumberInput label="Tolerance" suffix="″" value={Math.round(centering.tolerance * RAD2DEG * 3600)} min={1} max={3600} onChange={(tolerance) => setCentering({ tolerance: (tolerance / 3600) * DEG2RAD })} />
					<NumberInput label="PA tolerance" suffix="°" value={centering.orientationTolerance * RAD2DEG} min={0.05} max={10} step={0.05} onChange={(tolerance) => setCentering({ orientationTolerance: tolerance * DEG2RAD })} />
					<NumberInput label="Corrections" value={centering.maximumCorrections} min={1} max={10} onChange={(maximumCorrections) => setCentering({ maximumCorrections })} />
					<NumberInput label="Largest correction" suffix="°" value={centering.maximumCorrection * RAD2DEG} min={0.1} max={10} step={0.1} onChange={(correction) => setCentering({ maximumCorrection: correction * DEG2RAD })} />
					<NumberInput label="Frames" value={centering.maximumFrames} min={1} max={30} onChange={(maximumFrames) => setCentering({ maximumFrames })} />
					<NumberInput label="Retries without a solution" value={centering.noSolutionRetries} min={0} max={5} onChange={(noSolutionRetries) => setCentering({ noSolutionRetries })} />
					<NumberInput label="Settle time" suffix="s" value={centering.settleDelay} min={0} max={120} step={0.5} onChange={(settleDelay) => setCentering({ settleDelay })} />
					<FilterChoice label="Solve through" value={centering.solveFilter} filters={filters} onChange={(solveFilter) => setCentering({ solveFilter })} />
				</div>
				<Checkbox label="Search the whole sky after an assisted solve finds nothing" checked={centering.blindRetry} onChange={(blindRetry) => setCentering({ blindRetry })} />
				<SectionHeading className="pt-2">Frames</SectionHeading>
				<FrameFields capture={centering.capture} camera={camera} onChange={(next) => setCentering({ capture: next })} />
				<SectionHeading className="pt-2">Plate solving</SectionHeading>
				<div className={NOTED_GRID}>
					<StrategyControls request={centering.solving} onChange={(solving) => setCentering({ solving })} />
					<AdvancedControls request={centering.solving} onChange={(solving) => setCentering({ solving })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.capture" title="Capture" heading="h2" summary={captureSummary} defaultOpen={false}>
				<TextInput label="Capture directory" value={capture.directory ?? ''} onChange={(e) => set({ capture: { ...capture, directory: e.currentTarget.value || undefined } })} />
				<TextInput label="File name template" value={capture.filenameTemplate ?? ''} onChange={(e) => set({ capture: { ...capture, filenameTemplate: e.currentTarget.value || undefined } })} />
				<Checkbox label="Measure frames" checked={capture.measure} onChange={(measure) => set({ capture: { ...capture, measure } })} />
				<Notice>{summaries.capture}</Notice>
			</CollapsibleSection>
		</>
	)
}

interface FrameFieldsProps {
	readonly capture: FrameSettings
	// Camera of the setup, whose ranges bound the gain and offset and whose readout modes are offered.
	readonly camera: PlanCamera
	readonly onChange: (capture: FrameSettings) => void
}

// Camera settings of the frames of a tool: exposure (seconds), gain and offset (camera units), binning (both axes),
// readout mode, and an optional subframe in unbinned sensor pixels.
function FrameFields({ capture, camera, onChange }: FrameFieldsProps) {
	const edit = (patch: Partial<FrameSettings>) => onChange({ ...capture, ...patch })

	return (
		<>
			<div className={GRID}>
				<NumberInput label="Exposure" suffix="s" value={capture.exposureTime} min={0.001} max={3600} step={0.01} onChange={(exposureTime) => edit({ exposureTime })} />
				<NumberInput label="Gain" value={capture.gain} min={camera.gain?.min ?? 0} max={camera.gain?.max ?? 100000} onChange={(gain) => edit({ gain })} />
				<NumberInput label="Offset" value={capture.offset} min={camera.offset?.min ?? 0} max={camera.offset?.max ?? 100000} onChange={(offset) => edit({ offset })} />
				<NumberInput label="Bin" value={capture.binX} min={1} max={16} onChange={(bin) => edit({ binX: bin, binY: bin })} />
				<ReadoutChoice value={capture.frameFormat} formats={camera.formats} onChange={(frameFormat) => edit({ frameFormat })} />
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
