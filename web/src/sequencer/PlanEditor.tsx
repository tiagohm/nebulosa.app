import type { SequencerBlock, SequencerNightWindows, SequencerOrdering, SequencerPlan, SequencerPolicies, SequencerTarget } from 'api'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import { formatDEC, formatRA, parseAngle } from 'nebulosa/src/math/units/angle'
import { type DragEvent, useEffect, useState } from 'react'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { CenterSearch } from '../tools/framing/CenterSearch'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { duplicateBlock, duplicateTarget, insertBlock, insertTarget, moveItem, newBlock, newTarget, removeBlock, removeTarget, updateBlock, updateTarget } from './plan'

// Editor of a plan of the Sequencer: what the night does at its start and its end, its targets with their windows, their
// arrival steps, their order mode, and their blocks, the triggers and the policies of the run, and the settings of the
// tools. It edits the draft it is given and reports every change; saving is its caller's. Progress never shows here: the
// Progress view follows it. Angles are kept in radians and shown in degrees, local times as HH:mm.

// Words of each order mode.
const ORDERING_LABELS: Readonly<Record<SequencerOrdering, string>> = { sequential: 'Sequential', roundRobin: 'Round-robin', balanced: 'Balanced' }

// Words of each policy after a failed target.
const FAILURE_LABELS: Readonly<Record<SequencerPolicies['onTargetFailure'], string>> = { nextTarget: 'Go to the next target', endNight: 'End the night' }

interface PlanEditorProps {
	// Draft of the plan.
	readonly plan: SequencerPlan
	// Receives the draft changed.
	readonly onChange: (plan: SequencerPlan) => void
	// Windows of the targets tonight at the active site, when known.
	readonly windows?: SequencerNightWindows
	// Fills the settings from the forms of the active profile.
	readonly onCopySettings: () => void
}

// Editor of a plan.
export function PlanEditor({ plan, onChange, windows, onCopySettings }: PlanEditorProps) {
	const [selected, setSelected] = useState<string | undefined>(plan.targets[0]?.id)
	const target = plan.targets.find((each) => each.id === selected) ?? plan.targets[0]
	const { start, end, triggers, policies } = plan
	const autoFocus = triggers.autoFocus

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-auto">
			<CollapsibleSection id="sequencer.plan" title="Plan" summary={plan.name}>
				<TextInput label="Name" value={plan.name} onChange={(e) => onChange({ ...plan, name: e.currentTarget.value })} />
				<TextInput label="Notes" value={plan.notes ?? ''} onChange={(e) => onChange({ ...plan, notes: e.currentTarget.value || undefined })} />
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.start" title="Start">
				<div className="grid grid-cols-2 gap-2">
					<OptionalNumber
						label="Wait for the Sun below (°)"
						value={start.waitUntil?.sunBelow === undefined ? undefined : start.waitUntil.sunBelow * RAD2DEG}
						min={-30}
						max={0}
						onChange={(value) => onChange({ ...plan, start: { ...start, waitUntil: { ...start.waitUntil, sunBelow: value === undefined ? undefined : value * DEG2RAD } } })}
					/>
					<LocalTimeInput label="Wait until (local time)" value={start.waitUntil?.notBefore} onChange={(notBefore) => onChange({ ...plan, start: { ...start, waitUntil: { ...start.waitUntil, notBefore } } })} />
				</div>
				<div className="grid grid-cols-2 gap-x-4 gap-y-1">
					<Checkbox label="Cool the camera" checked={start.cool} onChange={(cool) => onChange({ ...plan, start: { ...start, cool } })} />
					<Checkbox label="Open the dome or roof" checked={start.openDome} onChange={(openDome) => onChange({ ...plan, start: { ...start, openDome } })} />
					<Checkbox label="Unpark the mount" checked={start.unpark} onChange={(unpark) => onChange({ ...plan, start: { ...start, unpark } })} />
					<Checkbox label="Dome slaving" checked={start.domeSlaving} onChange={(domeSlaving) => onChange({ ...plan, start: { ...start, domeSlaving } })} />
					<Checkbox label="Open the cover" checked={start.openCover} onChange={(openCover) => onChange({ ...plan, start: { ...start, openCover } })} />
					<Checkbox label="Temperature compensation" checked={start.temperatureCompensation} onChange={(temperatureCompensation) => onChange({ ...plan, start: { ...start, temperatureCompensation } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.targets" title="Targets" summary={`${plan.targets.filter((each) => each.enabled).length} of ${plan.targets.length} enabled`}>
				<TargetList plan={plan} selected={target?.id} onSelect={setSelected} onChange={onChange} windows={windows} />
				{target && <TargetDetail key={target.id} target={target} onChange={(patch) => onChange(updateTarget(plan, target.id, patch))} plan={plan} onPlanChange={onChange} />}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.end" title="End">
				<div className="grid grid-cols-2 gap-x-4 gap-y-1">
					<Checkbox label="Park the mount" checked={end.park} onChange={(park) => onChange({ ...plan, end: { ...end, park } })} />
					<Checkbox label="Close the dome or roof" checked={end.closeDome} onChange={(closeDome) => onChange({ ...plan, end: { ...end, closeDome } })} />
					<Checkbox label="Matched flats" checked={end.matchedFlats} onChange={(matchedFlats) => onChange({ ...plan, end: { ...end, matchedFlats } })} />
					<Checkbox label="Close the cover" checked={end.closeCover} onChange={(closeCover) => onChange({ ...plan, end: { ...end, closeCover } })} />
					<Checkbox label="Warm the camera" checked={end.warm} onChange={(warm) => onChange({ ...plan, end: { ...end, warm } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.triggers" title="Triggers">
				<div className="grid grid-cols-3 gap-2">
					<OptionalNumber label="Auto Focus after frames" value={autoFocus.afterFrames} min={1} max={1000} onChange={(afterFrames) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFrames } } })} />
					<OptionalNumber label="After minutes" value={autoFocus.afterMinutes} min={1} max={600} onChange={(afterMinutes) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterMinutes } } })} />
					<OptionalNumber label="After ΔT (°C)" value={autoFocus.afterTemperatureDelta} min={0.1} max={20} step={0.1} onChange={(afterTemperatureDelta) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterTemperatureDelta } } })} />
				</div>
				<div className="grid grid-cols-2 gap-x-4 gap-y-1">
					<Checkbox label="Auto Focus after the flip" checked={autoFocus.afterFlip} onChange={(afterFlip) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFlip } } })} />
					<Checkbox label="Auto Focus on first use of each filter" checked={autoFocus.firstUseOfEachFilter} title="Used only when the setup has no focus offsets" onChange={(firstUseOfEachFilter) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, firstUseOfEachFilter } } })} />
					<Checkbox label="Meridian flip" checked={triggers.meridianFlip} onChange={(meridianFlip) => onChange({ ...plan, triggers: { ...triggers, meridianFlip } })} />
					<Checkbox label="Restore guiding" checked={triggers.restoreGuiding} onChange={(restoreGuiding) => onChange({ ...plan, triggers: { ...triggers, restoreGuiding } })} />
					<Checkbox label="Dither" checked={triggers.dither} onChange={(dither) => onChange({ ...plan, triggers: { ...triggers, dither } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.policies" title="Policies">
				<Select label="When a target fails" options={['nextTarget', 'endNight'] as const} value={policies.onTargetFailure} format={(value) => FAILURE_LABELS[value]} onChange={(onTargetFailure) => onChange({ ...plan, policies: { ...policies, onTargetFailure } })} />
				<div className="grid grid-cols-2 gap-2">
					<NumberInput label="Attempts per step" value={policies.stepAttempts} min={1} max={5} onChange={(stepAttempts) => onChange({ ...plan, policies: { ...policies, stepAttempts } })} />
					<NumberInput label="Wait for a lost device" suffix="min" value={policies.deviceLossWaitMinutes} min={0} max={60} onChange={(deviceLossWaitMinutes) => onChange({ ...plan, policies: { ...policies, deviceLossWaitMinutes } })} />
				</div>
			</CollapsibleSection>

			<SettingsSection plan={plan} onChange={onChange} onCopySettings={onCopySettings} />
		</div>
	)
}

interface TargetListProps {
	readonly plan: SequencerPlan
	readonly selected?: string
	readonly onSelect: (targetId: string) => void
	readonly onChange: (plan: SequencerPlan) => void
	readonly windows?: SequencerNightWindows
}

// Targets of a plan in order, reordered by dragging, each with its enabled switch, a bar of its window tonight, and its
// duplicate and delete.
function TargetList({ plan, selected, onSelect, onChange, windows }: TargetListProps) {
	const [dragged, setDragged] = useState<number>()

	function drop(event: DragEvent, index: number) {
		event.preventDefault()
		if (dragged !== undefined) onChange({ ...plan, targets: moveItem(plan.targets, dragged, index) })
		setDragged(undefined)
	}

	function add() {
		const target = newTarget(`Target ${plan.targets.length + 1}`)
		onChange(insertTarget(plan, target))
		onSelect(target.id)
	}

	return (
		<div className="flex flex-col gap-1">
			{plan.targets.map((target, index) => (
				<div key={target.id} draggable onDragStart={() => setDragged(index)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => drop(e, index)} className={`flex items-center gap-2 rounded px-2 py-1 ${target.id === selected ? 'bg-base-200' : 'hover:bg-base-100'}`}>
					<span className="flex cursor-grab text-ink-300" title="Drag to reorder">
						<Icon name="grip" className="size-4" />
					</span>
					<Checkbox label={`Enable ${target.name}`} hideLabel checked={target.enabled} onChange={(enabled) => onChange(updateTarget(plan, target.id, { enabled }))} />
					<button type="button" className="min-w-0 flex-1 truncate text-left text-ink-100" onClick={() => onSelect(target.id)}>
						{target.name}
					</button>
					<WindowBar windows={windows} targetId={target.id} />
					<IconButton icon="duplicate" label={`Duplicate ${target.name}`} onClick={() => onChange(insertTarget(plan, duplicateTarget(target), target.id))} />
					<IconButton icon="trash" label={`Delete ${target.name}`} onClick={() => onChange(removeTarget(plan, target.id))} />
				</div>
			))}
			<div>
				<Button variant="secondary" onClick={add}>
					Add target
				</Button>
			</div>
		</div>
	)
}

// Bar of the window of a target within the night, or why it has none.
function WindowBar({ windows, targetId }: { readonly windows?: SequencerNightWindows; readonly targetId: string }) {
	const night = windows?.targets.find((each) => each.targetId === targetId)
	if (!windows || !night) return null
	if (!night.window) return <span className="text-xs text-ink-300">No window</span>
	const span = windows.end - windows.start
	const left = ((night.window.start - windows.start) / span) * 100
	const width = ((night.window.end - night.window.start) / span) * 100
	const title = `${new Date(night.window.start).toLocaleTimeString()} – ${new Date(night.window.end).toLocaleTimeString()}`

	return (
		<span className="relative h-1.5 w-20 flex-none rounded bg-base-200" title={title}>
			<span className="absolute inset-y-0 rounded bg-accent" style={{ left: `${left}%`, width: `${Math.max(1, width)}%` }} />
		</span>
	)
}

interface TargetDetailProps {
	readonly target: SequencerTarget
	readonly onChange: (patch: Partial<SequencerTarget>) => void
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
}

// Detail of a target: its name and coordinates, typed or picked from the sky catalog, its position angle, its window, its
// arrival steps, its order mode, and its blocks.
function TargetDetail({ target, onChange, plan, onPlanChange }: TargetDetailProps) {
	const { window, onArrival } = target

	return (
		<div className="flex flex-col gap-2 border-t border-line-100 pt-2">
			<TextInput label="Name" value={target.name} onChange={(e) => onChange({ name: e.currentTarget.value })} />
			<CenterSearch onPick={(center, name) => onChange({ name, rightAscension: center.rightAscension, declination: center.declination })} />
			<div className="grid grid-cols-3 gap-2">
				<AngleInput label="RA (J2000)" value={target.rightAscension} hours onChange={(rightAscension) => onChange({ rightAscension })} />
				<AngleInput label="Dec (J2000)" value={target.declination} onChange={(declination) => onChange({ declination })} />
				<OptionalNumber
					label="Position angle (°)"
					value={target.orientation === undefined ? undefined : target.orientation.positionAngle * RAD2DEG}
					min={0}
					max={359.99}
					step={0.1}
					onChange={(value) => onChange({ orientation: value === undefined ? undefined : { positionAngle: value * DEG2RAD, flipEquivalent: target.orientation?.flipEquivalent ?? true } })}
				/>
			</div>
			<div className="grid grid-cols-3 gap-2">
				<OptionalNumber label="Minimum altitude (°)" value={window.minimumAltitude === undefined ? undefined : window.minimumAltitude * RAD2DEG} min={0} max={89} onChange={(value) => onChange({ window: { ...window, minimumAltitude: value === undefined ? undefined : value * DEG2RAD } })} />
				<OptionalNumber label="Sun below (°)" value={window.maximumSunAltitude === undefined ? undefined : window.maximumSunAltitude * RAD2DEG} min={-30} max={0} onChange={(value) => onChange({ window: { ...window, maximumSunAltitude: value === undefined ? undefined : value * DEG2RAD } })} />
				<Checkbox label="Use horizon" checked={window.horizon} onChange={(horizon) => onChange({ window: { ...window, horizon } })} />
				<LocalTimeInput label="Not before" value={window.notBefore} onChange={(notBefore) => onChange({ window: { ...window, notBefore } })} />
				<LocalTimeInput label="Not after" value={window.notAfter} onChange={(notAfter) => onChange({ window: { ...window, notAfter } })} />
			</div>
			<div className="flex flex-wrap gap-x-4 gap-y-1">
				<Checkbox label="Center on arrival" checked={onArrival.center} onChange={(center) => onChange({ onArrival: { ...onArrival, center } })} />
				<Checkbox label="Start guiding on arrival" checked={onArrival.startGuiding} onChange={(startGuiding) => onChange({ onArrival: { ...onArrival, startGuiding } })} />
				<Checkbox label="Auto Focus on arrival" checked={onArrival.autoFocus} onChange={(autoFocus) => onChange({ onArrival: { ...onArrival, autoFocus } })} />
			</div>
			<Select label="Order mode" options={['sequential', 'roundRobin', 'balanced'] as const} value={target.ordering} format={(value) => ORDERING_LABELS[value]} onChange={(ordering) => onChange({ ordering })} />
			<BlockTable target={target} plan={plan} onPlanChange={onPlanChange} />
		</div>
	)
}

interface BlockTableProps {
	readonly target: SequencerTarget
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
}

// Blocks of a target: enabled, filter, exposure, count, binning, gain, offset, readout mode, and batch, each with its
// duplicate and delete. It shows no progress.
function BlockTable({ target, plan, onPlanChange }: BlockTableProps) {
	const change = (block: SequencerBlock, patch: Partial<SequencerBlock>) => onPlanChange(updateBlock(plan, target.id, block.id, patch))

	return (
		<div className="flex flex-col gap-1 overflow-x-auto">
			<div className="grid min-w-[44rem] grid-cols-[2rem_6rem_6rem_5rem_4rem_5rem_5rem_6rem_4rem_4rem] items-center gap-1 text-xs text-ink-300">
				<span />
				<span>Filter</span>
				<span>Exposure (s)</span>
				<span>Count</span>
				<span>Bin</span>
				<span>Gain</span>
				<span>Offset</span>
				<span>Readout</span>
				<span>Batch</span>
				<span />
			</div>
			{target.blocks.map((block) => (
				<div key={block.id} className="grid min-w-[44rem] grid-cols-[2rem_6rem_6rem_5rem_4rem_5rem_5rem_6rem_4rem_4rem] items-center gap-1">
					<Checkbox label="Enabled" hideLabel checked={block.enabled} onChange={(enabled) => change(block, { enabled })} />
					<TextInput value={block.filter ?? ''} clearable={false} onChange={(e) => change(block, { filter: e.currentTarget.value === '' ? undefined : e.currentTarget.value })} />
					<NumberInput value={block.exposure} min={0.001} max={36000} step={1} onChange={(exposure) => change(block, { exposure })} />
					<NumberInput value={block.count} min={1} max={10000} onChange={(count) => change(block, { count: Math.round(count) })} />
					<NumberInput value={block.binning} min={1} max={16} onChange={(binning) => change(block, { binning: Math.round(binning) })} />
					<OptionalNumber value={block.gain} min={0} max={100000} onChange={(gain) => change(block, { gain })} />
					<OptionalNumber value={block.offset} min={0} max={100000} onChange={(offset) => change(block, { offset })} />
					<TextInput value={block.readoutMode ?? ''} clearable={false} onChange={(e) => change(block, { readoutMode: e.currentTarget.value === '' ? undefined : e.currentTarget.value })} />
					<NumberInput value={block.batch} min={1} max={1000} onChange={(batch) => change(block, { batch: Math.round(batch) })} />
					<span className="flex">
						<IconButton icon="duplicate" label="Duplicate block" onClick={() => onPlanChange(insertBlock(plan, target.id, duplicateBlock(block), block.id))} />
						<IconButton icon="trash" label="Delete block" onClick={() => onPlanChange(removeBlock(plan, target.id, block.id))} />
					</span>
				</div>
			))}
			<div>
				<Button variant="secondary" onClick={() => onPlanChange(insertBlock(plan, target.id, newBlock(target.blocks.at(-1)?.filter)))}>
					Add block
				</Button>
			</div>
		</div>
	)
}

interface SettingsSectionProps {
	readonly plan: SequencerPlan
	readonly onChange: (plan: SequencerPlan) => void
	readonly onCopySettings: () => void
}

// Settings of the tools of a plan: copied once from the forms of the active profile, then the plan's own, the fields a
// night most often changes editable here.
function SettingsSection({ plan, onChange, onCopySettings }: SettingsSectionProps) {
	const { settings } = plan
	const { capture, autoFocus, centering, guiding, dither, flip, cooling, warming } = settings
	const set = (patch: Partial<SequencerPlan['settings']>) => onChange({ ...plan, settings: { ...settings, ...patch } })

	return (
		<CollapsibleSection
			id="sequencer.settings"
			title="Settings"
			defaultOpen={false}
			actions={
				<Button variant="secondary" size="sm" onClick={onCopySettings}>
					Copy from profile
				</Button>
			}
		>
			<TextInput label="Capture directory" value={capture.directory ?? ''} onChange={(e) => set({ capture: { ...capture, directory: e.currentTarget.value || undefined } })} />
			<TextInput label="File name template" value={capture.filenameTemplate ?? ''} onChange={(e) => set({ capture: { ...capture, filenameTemplate: e.currentTarget.value || undefined } })} />
			<Checkbox label="Measure frames" checked={capture.measure} onChange={(measure) => set({ capture: { ...capture, measure } })} />
			<div className="grid grid-cols-3 gap-2">
				<NumberInput label="Auto Focus exposure" suffix="s" value={autoFocus.capture.exposureTime} min={0.001} max={600} onChange={(exposureTime) => set({ autoFocus: { ...autoFocus, capture: { ...autoFocus.capture, exposureTime } } })} />
				<NumberInput label="Step size" value={autoFocus.stepSize} min={1} max={100000} onChange={(stepSize) => set({ autoFocus: { ...autoFocus, stepSize } })} />
				<NumberInput label="Steps per side" value={autoFocus.initialOffsetSteps} min={1} max={20} onChange={(initialOffsetSteps) => set({ autoFocus: { ...autoFocus, initialOffsetSteps } })} />
				<NumberInput label="Centering exposure" suffix="s" value={centering.capture.exposureTime} min={0.001} max={600} onChange={(exposureTime) => set({ centering: { ...centering, capture: { ...centering.capture, exposureTime } } })} />
				<NumberInput label="Centering tolerance" suffix="″" value={(centering.tolerance * RAD2DEG * 3600) | 0} min={1} max={3600} onChange={(tolerance) => set({ centering: { ...centering, tolerance: (tolerance / 3600) * DEG2RAD } })} />
				<NumberInput label="Guide exposure" suffix="ms" value={guiding.exposure} min={10} max={60000} onChange={(exposure) => set({ guiding: { ...guiding, exposure } })} />
				<NumberInput label="Dither every" suffix="frames" value={dither.everyFrames} min={1} max={100} onChange={(everyFrames) => set({ dither: { ...dither, everyFrames } })} />
				<NumberInput label="Cooling target" suffix="°C" value={cooling.target} min={-60} max={30} onChange={(target) => set({ cooling: { ...cooling, target } })} />
				<NumberInput label="Warming target" suffix="°C" value={warming.target} min={-30} max={40} onChange={(target) => set({ warming: { ...warming, target } })} />
			</div>
			<div className="flex flex-wrap gap-x-4 gap-y-1">
				<Checkbox label="Recenter after the flip" checked={flip.recenterAfterFlip} onChange={(recenterAfterFlip) => set({ flip: { ...flip, recenterAfterFlip } })} />
				<Checkbox label="Auto Focus inside the flip" checked={flip.autofocusAfterFlip} onChange={(autofocusAfterFlip) => set({ flip: { ...flip, autofocusAfterFlip } })} />
				<Checkbox label="Go on after an inferred flip" checked={flip.allowInferredAutoResume} onChange={(allowInferredAutoResume) => set({ flip: { ...flip, allowInferredAutoResume } })} />
			</div>
			<p className="m-0 text-xs text-ink-300">
				Dithers {dither.method === 'guided' ? 'through guiding' : `by moving the mount (${dither.movement})`}; flats for {settings.flats.filters.length === 0 ? 'no filter' : settings.flats.filters.map((filter) => filter.filter).join(', ')}.
			</p>
		</CollapsibleSection>
	)
}

interface OptionalNumberProps {
	readonly label?: string
	readonly value?: number
	readonly min: number
	readonly max: number
	readonly step?: number
	readonly onChange: (value: number | undefined) => void
}

// Number that may be absent: an empty field absents it.
function OptionalNumber({ label, value, min, max, step, onChange }: OptionalNumberProps) {
	// Shown to a millionth, so a value converted from radians reads as typed.
	const shown = (input: number | undefined) => (input === undefined ? '' : String(Math.round(input * 1e6) / 1e6))
	const [text, setText] = useState(shown(value))

	// A value set elsewhere, such as by Revert or Copy from profile, is shown; one typed here keeps the text as typed.
	useEffect(() => {
		const typed = text.trim() === '' ? undefined : Number(text)
		const same = typed === undefined ? value === undefined : value !== undefined && Number.isFinite(typed) && Math.abs(Math.min(max, Math.max(min, typed)) - value) < 1e-6
		if (!same) setText(shown(value))
	}, [value])

	function commit(input: string) {
		setText(input)
		if (input.trim() === '') return onChange(undefined)
		const parsed = Number(input)
		if (Number.isFinite(parsed)) onChange(Math.min(max, Math.max(min, parsed)))
	}

	return <TextInput label={label} inputMode="decimal" step={step} value={text} onChange={(e) => commit(e.currentTarget.value)} />
}

interface LocalTimeInputProps {
	readonly label: string
	readonly value?: string
	readonly onChange: (value: string | undefined) => void
}

// Local time HH:mm that may be absent.
function LocalTimeInput({ label, value, onChange }: LocalTimeInputProps) {
	return <TextInput label={label} type="time" value={value ?? ''} onChange={(e) => onChange(e.currentTarget.value || undefined)} />
}

interface AngleInputProps {
	readonly label: string
	// Angle, radians.
	readonly value: number
	// Whether it is typed in hours (a right ascension).
	readonly hours?: boolean
	readonly onChange: (value: number) => void
}

// Sexagesimal angle, applied once it parses.
function AngleInput({ label, value, hours = false, onChange }: AngleInputProps) {
	const [text, setText] = useState(hours ? formatRA(value) : formatDEC(value))

	// A value set elsewhere, such as by the catalog search, is shown; one typed here keeps the text as typed.
	useEffect(() => {
		const parsed = parseAngle(text.trim(), { isHour: hours })
		if (parsed === undefined || Math.abs(parsed - value) > 1e-9) setText(hours ? formatRA(value) : formatDEC(value))
	}, [value])

	function commit(input: string) {
		setText(input)
		const parsed = parseAngle(input.trim(), { isHour: hours })
		if (parsed !== undefined && Number.isFinite(parsed)) onChange(hours ? ((parsed % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, parsed)))
	}

	return <TextInput label={label} value={text} onChange={(e) => commit(e.currentTarget.value)} />
}
