import type { CameraCapabilities, CameraRange, SequencerBlock, SequencerDither, SequencerNightWindows, SequencerOrdering, SequencerPlan, SequencerPolicies, SequencerSettings, SequencerTarget, SequencerTargetNight } from 'api'
import { cn } from 'cn'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import { formatDEC, formatRA } from 'nebulosa/src/math/units/angle'
import { type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react'
import { formatSpan, formatTemperature } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { collapsibleSections, setSectionOpen } from '../shell/collapsible'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { CenterSearch } from '../tools/framing/CenterSearch'
import { Button } from '../ui/Button'
import { useFrameWidth } from '../ui/chart'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { ContextMenu, type ContextMenuItem } from '../ui/ContextMenu'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { SectionHeading } from '../ui/SectionHeading'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { TONE_TEXT } from '../ui/StatusBadge'
import { Cell, Row, Table } from '../ui/Table'
import { TextInput } from '../ui/TextInput'
import { useNow } from '../useNow'
import { NightTimeline } from './NightTimeline'
import {
	leftOpen,
	applyToFilter,
	type BlockCamera,
	copyBlocks,
	duplicateBlock,
	duplicateTarget,
	endStepsOf,
	insertBlock,
	insertTarget,
	moveBlock,
	moveItem,
	newBlock,
	newTarget,
	overheadTitle,
	plannedSecondsOf,
	removeBlock,
	removeTarget,
	restoreBlock,
	restoreTarget,
	sameFilterBlocks,
	settingsSummaries,
	startStepsOf,
	strictAngle,
	updateBlock,
	updateTarget,
} from './plan'
import { formatNightDuration, loadDraftWindows } from './sequencer'
import { type DitherKind, ditherKind } from './settings'

// Editor of a plan of the Sequencer, in the order of the night and then by tool: its name and notes; what the night does
// at its start, one step per line in the order a run takes them, the cooling temperature beside its switch; its targets
// on the night drawn as a timeline, each with its window tonight (computed for the draft once it changed), the stretch a
// run would image it in plan order, or that the targets before it fill its window, and whether the time it asks with the
// overhead of its frames fits its window, its arrival steps, its order mode, and its blocks; what the night does at its
// end, in its order, the warming temperature beside its switch; then each tool with its trigger and its settings together
// (Auto Focus, the meridian flip, guiding, dithering, centering, capture), the settings of a tool that nothing in the plan
// uses folded away, and what the plan copied from the profile without editing it said in words; and the policies of the
// run. It edits the draft it is given and reports every change; saving is its caller's. Progress never shows here: the
// Progress view follows it. A number that is always set is a stepper field; one that may be absent, such as a trigger, an
// empty field that says what its absence means. A target is added with its name and coordinates, typed or filled by
// picking an object in the sky catalog, its window tonight computed as they change, so none exists without a position.
// Targets and blocks reorder by dragging a target, with Alt+Arrow on a focused row, or from the menu of the row, which
// also duplicates (choosing the copy) and deletes it, a deletion offering its undo for a while where the row was. Copy
// from profile, above the settings of the tools, says each part it would change, as it is and as the profile gives it.
// Blocks are a table where the editor is wide enough, else one line each that opens its form; a new block takes the gain,
// offset, and readout mode of the camera, and a readout mode is chosen among the camera's. A filter is chosen among the
// slots of the setup's wheel when it is known. Angles are kept in radians and shown in degrees, local times as HH:mm.

// Words of each order mode.
const ORDERING_LABELS: Readonly<Record<SequencerOrdering, string>> = { sequential: 'Sequential', roundRobin: 'Round-robin', balanced: 'Balanced' }

// What each order mode does, in words.
const ORDERING_TEXT: Readonly<Record<SequencerOrdering, string>> = {
	sequential: 'Takes each block to its count, in order.',
	roundRobin: 'Takes a batch of each block in turn, in order, so every filter gets frames early.',
	balanced: 'Takes a batch of the block least complete for its count, so the filters stay even.',
}

const FAILURES = ['nextTarget', 'endNight'] as const satisfies SequencerPolicies['onTargetFailure'][]
// Words of each policy after a failed target.
const FAILURE_LABELS: Readonly<Record<SequencerPolicies['onTargetFailure'], string>> = { nextTarget: 'Go to the next target', endNight: 'End the night' }

// Words of each way of dithering.
const DITHER_LABELS: Readonly<Record<DitherKind, string>> = { guided: 'Through guiding', slew: 'Slewing the mount', pulse: 'Guide pulses to the mount' }

// Narrowest width of the editor's content at which the blocks of a target are a table, in CSS pixels: the widths of its
// columns, stepper fields included, at 14 px to the rem, with the room of its frame; without the Batch column of a
// sequential target, narrower.
const BLOCK_TABLE_WIDTH = { withBatch: 1230, withoutBatch: 1120 } as const

// Returns the shape of a plan, its targets and their blocks by id in order, which a deletion's undo is offered for: a change
// of it, such as another deletion, an addition, or a move, ends the offer.
function shapeOf(plan: SequencerPlan) {
	return plan.targets.map((target) => `${target.id}:${target.blocks.map((block) => block.id).join(',')}`).join(';')
}

// Section of the editor a caller can ask to show, such as the one the remedy of a problem is made in.
export type PlanSection = 'start' | 'end' | 'dither'

// Step of the Start or the End a remedy turns on in the draft, named by its field.
export type PlanStepFix = { readonly section: 'start'; readonly field: 'unpark' | 'openDome' } | { readonly section: 'end'; readonly field: 'park' | 'closeDome' | 'closeCover' | 'warm' }

// Field of a section a caller can ask to point at, outlined for a moment: the unpark, the opening, or the wait of the
// Start, or the park, the closings, or the warming of the End.
export type PlanField = 'unpark' | 'openDome' | 'wait' | 'park' | 'closeDome' | 'closeCover' | 'warm'

// Section, and a field of it, or target and block of it, the editor is asked to show; at tells apart two asks of the
// same one (Unix milliseconds).
export type PlanEditorFocus = { readonly section: PlanSection; readonly field?: PlanField; readonly at: number } | { readonly targetId: string; readonly blockId?: string; readonly at: number }

// Id of the collapsible section of each section a caller can ask to show.
const SECTION_IDS: Readonly<Record<PlanSection, string>> = { start: 'sequencer.start', end: 'sequencer.end', dither: 'sequencer.dither' }

// A deletion or a replacement that can still be undone: what it did, in a sentence, how to take it back from the plan as
// it is then (putting back only what it removed, so every edit since stays), and where the row it changed was: among the
// blocks of the target of targetId, or among the targets without it.
interface Undo {
	readonly label: string
	readonly restore: (plan: SequencerPlan) => SequencerPlan
	// Shape of the plan right after it (shapeOf), which the undo is offered for.
	readonly shape: string
	readonly targetId?: string
	// Whether it replaced the target by an object, offered beside the search rather than among the blocks.
	readonly replacement?: boolean
}

// Camera of the setup as the blocks of a plan use it: what a new block takes, and, once the camera is connected, the
// ranges of its gain and offset (camera units) and its readout modes.
export interface PlanCamera {
	readonly defaults: BlockCamera
	readonly gain?: CameraRange
	readonly offset?: CameraRange
	// Readout modes of the camera; absent while it is not connected.
	readonly formats?: CameraCapabilities['frameFormats']
}

interface PlanEditorProps {
	// Draft of the plan.
	readonly plan: SequencerPlan
	// Receives the draft changed.
	readonly onChange: (plan: SequencerPlan) => void
	// Windows of the targets of the draft tonight at the active site, when known.
	readonly windows?: SequencerNightWindows
	// Whether the windows of the draft are being computed, after an edit of what they depend on.
	readonly windowsPending?: boolean
	// Whether the windows of the draft could not be computed; the last ones show dimmed until an edit asks again.
	readonly windowsFailed?: boolean
	// Slot names of the setup's wheel, which the filters of the blocks are chosen among; absent when they are not known.
	readonly filters?: readonly string[]
	// Camera of the setup: a new block takes its gain, offset, and readout mode, and a readout mode is chosen among its
	// modes.
	readonly camera: PlanCamera
	// Section, or target and block, to show; absent for the editor's own choice.
	readonly focus?: PlanEditorFocus
	// Whether a run of the plan goes on, which keeps the version it started with.
	readonly running?: boolean
	// Name of the active profile, whose forms Copy from profile reads.
	readonly profileName: string
	// Fills the settings from the forms of the active profile.
	readonly onCopySettings: () => void
	// Returns the settings the forms of the active profile give, which Copy from profile would take.
	readonly profileSettings: () => SequencerSettings
	// Returns the dither of each kind from the forms of the active profile, which choosing a kind takes.
	readonly ditherVariants: () => Readonly<Record<DitherKind, SequencerDither>>
}

// Editor of a plan.
export function PlanEditor({ plan, onChange, windows, windowsPending = false, windowsFailed = false, filters, camera, focus, running = false, profileName, onCopySettings, profileSettings, ditherVariants }: PlanEditorProps) {
	const [selected, setSelected] = useState<string | undefined>(plan.targets[0]?.id)
	const [undo, setUndo] = useState<Undo>()
	const [marked, setMarked] = useState<PlanField>()
	const [adding, setAdding] = useState(false)
	const target = plan.targets.find((each) => each.id === selected) ?? plan.targets[0]
	const detailRef = useRef<HTMLDivElement>(null)
	const startRef = useRef<HTMLDivElement>(null)
	const endRef = useRef<HTMLDivElement>(null)
	const ditherRef = useRef<HTMLDivElement>(null)
	const [frame, width] = useFrameWidth()
	const zone = useActiveTimeZone()
	const now = useNow(true, 60_000)
	const { start, end, triggers, policies, settings } = plan
	const { capture, autoFocus: focusSettings, centering, guiding, dither, flip, cooling, warming } = settings
	const autoFocus = triggers.autoFocus
	const summaries = settingsSummaries(settings)
	const set = (patch: Partial<SequencerPlan['settings']>) => onChange({ ...plan, settings: { ...settings, ...patch } })
	const sectionRefs: Readonly<Record<PlanSection, RefObject<HTMLDivElement | null>>> = { start: startRef, end: endRef, dither: ditherRef }
	// Whether anything in the plan runs Auto Focus: a trigger, a flip that refocuses, or an arrival step.
	// Whether the settings are those the forms of the active profile give, so Copy from profile would change nothing.
	const unchanged = changedParts(settings, profileSettings()).length === 0
	// What each section does, in a line, shown beside its heading while it is folded.
	const startSummary = startStepsOf(plan).join(' · ') || 'Nothing before the first target'
	// What the start opens or changes that the end leaves so, which the End says.
	const left = leftOpen(plan)
	const endSummary = [endStepsOf(plan).join(' · ') || 'Nothing after the last target', ...(left.length > 0 ? [left.join(', ')] : [])].join(' · ')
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
	const policiesSummary = `${FAILURE_LABELS[policies.onTargetFailure]} · ${policies.stepAttempts} ${policies.stepAttempts === 1 ? 'attempt' : 'attempts'} per step`
	const focuses = autoFocus.afterFrames !== undefined || autoFocus.afterMinutes !== undefined || autoFocus.afterTemperatureDelta !== undefined || autoFocus.firstUseOfEachFilter || (triggers.meridianFlip && (autoFocus.afterFlip || flip.autofocusAfterFlip)) || plan.targets.some((each) => each.onArrival.autoFocus)

	// Shows what was asked for: a section, opened and scrolled into view, or a target, its section opened and its detail
	// scrolled into view.
	useEffect(() => {
		if (!focus) return
		if ('section' in focus) {
			setSectionOpen(collapsibleSections, SECTION_IDS[focus.section], true)
			const ref = sectionRefs[focus.section]
			requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
			setMarked(focus.field)
			return
		}
		setSectionOpen(collapsibleSections, 'sequencer.targets', true)
		setSelected(focus.targetId)
		requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
	}, [focus?.at])

	// Forgets the undo once the targets or blocks change again.
	useEffect(() => {
		if (undo && shapeOf(plan) !== undo.shape) setUndo(undefined)
	}, [plan])

	// A field outlined for a remedy stays so until the operator next presses a key or the pointer anywhere.
	useEffect(() => {
		if (!marked) return undefined
		const clear = () => setMarked(undefined)
		// Armed after the press that asked for the outline, which would end it at once.
		const timer = setTimeout(() => {
			document.addEventListener('pointerdown', clear, { once: true })
			document.addEventListener('keydown', clear, { once: true })
		})
		return () => {
			clearTimeout(timer)
			document.removeEventListener('pointerdown', clear)
			document.removeEventListener('keydown', clear)
		}
	}, [marked])

	// Applies a deletion or a replacement, said in a sentence, offering its undo where the row was: among the targets, or
	// among the blocks of a target.
	function remove(label: string, next: SequencerPlan, restore: Undo['restore'], targetId?: string, replacement = false) {
		setUndo({ label, restore, shape: shapeOf(next), ...(targetId !== undefined && { targetId }), ...(replacement && { replacement }) })
		onChange(next)
	}

	// Chooses a target to edit, bringing its detail into view when it is off the screen, such as below a long list.
	function choose(targetId: string) {
		setSelected(targetId)
		requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
	}

	// Takes back the deletion offered, into the plan as it is now.
	function takeBack() {
		if (!undo) return
		onChange(undo.restore(plan))
		setUndo(undefined)
	}

	return (
		<div ref={frame} className="flex min-h-0 flex-1 flex-col overflow-auto">
			{running && (
				<div className="flex-none border-b border-line-100 px-4 py-2">
					<Notice warning>A run of this plan goes on from the version saved before it started; edits apply to the next run.</Notice>
				</div>
			)}
			<CollapsibleSection id="sequencer.plan" title="Plan" heading="h2" summary={plan.name}>
				<TextInput label="Name" value={plan.name} clearable={false} onChange={(e) => onChange({ ...plan, name: e.currentTarget.value })} onBlur={() => plan.name.trim() === '' && onChange({ ...plan, name: 'Untitled plan' })} />
				<TextInput label="Notes" value={plan.notes ?? ''} onChange={(e) => onChange({ ...plan, notes: e.currentTarget.value || undefined })} />
			</CollapsibleSection>

			<div ref={startRef} className="scroll-mt-2">
				<CollapsibleSection id="sequencer.start" title="Start" heading="h2" summary={startSummary}>
					<div className="flex flex-col gap-1.5">
						<StepRow field={start.cool && <NumberInput suffix="°C" value={cooling.target} min={-60} max={30} step={0.5} onChange={(target) => set({ cooling: { ...cooling, target } })} />}>
							<Checkbox label="Cool the camera" checked={start.cool} onChange={(cool) => onChange({ ...plan, start: { ...start, cool } })} />
						</StepRow>
						<div className={cn('grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2 py-1', markClass(marked === 'wait'))}>
							<NumberField
								label="Wait for the Sun below"
								suffix="°"
								placeholder="No wait"
								value={start.waitUntil?.sunBelow === undefined ? undefined : start.waitUntil.sunBelow * RAD2DEG}
								min={-30}
								max={0}
								onChange={(value) => onChange({ ...plan, start: { ...start, waitUntil: { ...start.waitUntil, sunBelow: value === undefined ? undefined : value * DEG2RAD } } })}
							/>
							<LocalTimeInput label="Wait until, local time" value={start.waitUntil?.notBefore} onChange={(notBefore) => onChange({ ...plan, start: { ...start, waitUntil: { ...start.waitUntil, notBefore } } })} />
						</div>
						<div className={markClass(marked === 'openDome')}>
							<Checkbox label="Open the dome or roof" checked={start.openDome} onChange={(openDome) => onChange({ ...plan, start: { ...start, openDome } })} />
						</div>
						<div className={markClass(marked === 'unpark')}>
							<Checkbox label="Unpark the mount" checked={start.unpark} onChange={(unpark) => onChange({ ...plan, start: { ...start, unpark } })} />
						</div>
						<Checkbox label="Slave the dome" checked={start.domeSlaving} onChange={(domeSlaving) => onChange({ ...plan, start: { ...start, domeSlaving } })} />
						<Checkbox label="Open the cover" checked={start.openCover} onChange={(openCover) => onChange({ ...plan, start: { ...start, openCover } })} />
						<Checkbox label="Compensate the focus for the temperature" checked={start.temperatureCompensation} onChange={(temperatureCompensation) => onChange({ ...plan, start: { ...start, temperatureCompensation } })} />
					</div>
					{start.cool && <Notice>{summaries.cooling}</Notice>}
				</CollapsibleSection>
			</div>

			<CollapsibleSection id="sequencer.targets" title="Targets" heading="h2" summary={plan.targets.length === 0 ? 'No target yet' : `${plan.targets.filter((each) => each.enabled).length} of ${plan.targets.length} enabled`}>
				{windowsFailed && <Notice warning>The windows of the edited plan could not be computed: the timeline shows the last ones, dimmed, until the next edit asks again.</Notice>}
				{windows && plan.targets.length > 0 && (
					<NightTimeline
						windows={windows}
						lanes={plan.targets.map((each) => {
							const night = windows.targets.find((entry) => entry.targetId === each.id)
							const window = night?.window
							return { id: each.id, name: each.name, window, scheduled: night?.scheduled, unreached: night !== undefined && window !== undefined && night.needed > 0 && !night.scheduled, pending: windowsPending, state: each.enabled ? 'planned' : 'off' }
						})}
						zone={zone}
						now={now}
						startAt={windows.startAt}
						onSelect={choose}
						chosen={target?.id}
					/>
				)}
				<TargetList
					plan={plan}
					selected={target?.id}
					onSelect={choose}
					onChange={onChange}
					onRemove={(label, next, restore) => remove(label, next, restore)}
					undo={undo && undo.targetId === undefined ? undo : undefined}
					onUndo={takeBack}
					windows={windows}
					windowsPending={windowsPending}
					windowsFailed={windowsFailed}
					zone={zone}
					adding={adding}
					onAdding={setAdding}
					camera={camera.defaults}
				/>
				{target && (
					<div ref={detailRef} className="scroll-mt-2">
						<TargetDetail
							key={target.id}
							target={target}
							night={windows?.targets.find((each) => each.targetId === target.id)}
							onChange={(patch) => onChange(updateTarget(plan, target.id, patch))}
							plan={plan}
							onPlanChange={onChange}
							onRemove={(label, next, restore, replacement) => remove(label, next, restore, target.id, replacement)}
							searchable={!adding}
							undo={undo?.targetId === target.id ? undo : undefined}
							onUndo={takeBack}
							filters={filters}
							camera={camera}
							highlight={focus && 'targetId' in focus && focus.targetId === target.id ? focus.blockId : undefined}
							width={width}
						/>
					</div>
				)}
			</CollapsibleSection>

			<div ref={endRef} className="scroll-mt-2">
				<CollapsibleSection id="sequencer.end" title="End" heading="h2" summary={endSummary}>
					{left.length > 0 && <Notice warning>{`After the last target ${left.join(', ')}: the start does it and the end does not undo it.`}</Notice>}
					<div className="flex flex-col gap-1.5">
						<div className={markClass(marked === 'park')}>
							<Checkbox label="Park the mount" checked={end.park} onChange={(park) => onChange({ ...plan, end: { ...end, park } })} />
						</div>
						<div className={markClass(marked === 'closeDome')}>
							<Checkbox label="Close the dome or roof" checked={end.closeDome} onChange={(closeDome) => onChange({ ...plan, end: { ...end, closeDome } })} />
						</div>
						<Checkbox label="Take the matched flats" checked={end.matchedFlats} onChange={(matchedFlats) => onChange({ ...plan, end: { ...end, matchedFlats } })} />
						<div className={markClass(marked === 'closeCover')}>
							<Checkbox label="Close the cover" checked={end.closeCover} onChange={(closeCover) => onChange({ ...plan, end: { ...end, closeCover } })} />
						</div>
						<div className={markClass(marked === 'warm')}>
							<StepRow field={end.warm && <NumberInput suffix="°C" value={warming.target} min={-30} max={40} step={0.5} onChange={(target) => set({ warming: { ...warming, target } })} />}>
								<Checkbox label="Warm the camera" checked={end.warm} onChange={(warm) => onChange({ ...plan, end: { ...end, warm } })} />
							</StepRow>
						</div>
					</div>
					{end.matchedFlats && <Notice>Matched flats are taken after the dome closes, with the filters, binning, and settings of the lights of the run; the flat settings name {settings.flats.filters.length === 0 ? 'no filter' : settings.flats.filters.map((filter) => filter.filter).join(', ')}.</Notice>}
				</CollapsibleSection>
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
				<SectionHeading as="h2">Settings of the tools</SectionHeading>
				<ConfirmButton
					title={`Replace the settings with those of ${profileName}?`}
					message={<SettingsChanges current={settings} next={profileSettings} profileName={profileName} />}
					confirmLabel="Replace"
					disabled={unchanged}
					tooltip={unchanged ? `Nothing differs from the forms of ${profileName}` : `Takes the settings of the tools below from the forms of ${profileName}`}
					onConfirm={onCopySettings}
				>
					Copy from profile
				</ConfirmButton>
			</div>
			{filters === undefined && (
				<div className="px-4 pt-2">
					<Notice>The filter wheel of the setup is not known yet: filters are named by its slots until it is connected, and Copy from profile then takes their names.</Notice>
				</div>
			)}

			<CollapsibleSection id="sequencer.autofocus" title="Auto Focus" heading="h2" summary={focusSummary} defaultOpen={focuses}>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<NumberField label="Auto Focus every" suffix="frames" placeholder="Never" integer value={autoFocus.afterFrames} min={1} max={1000} onChange={(afterFrames) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFrames } } })} />
					<NumberField label="Auto Focus after" suffix="min" placeholder="Never" integer value={autoFocus.afterMinutes} min={1} max={600} onChange={(afterMinutes) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterMinutes } } })} />
					<NumberField label="Auto Focus at a drift of" suffix="°C" placeholder="Never" value={autoFocus.afterTemperatureDelta} min={0.1} max={20} step={0.1} onChange={(afterTemperatureDelta) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterTemperatureDelta } } })} />
				</div>
				<div className="flex flex-col gap-1">
					<Checkbox label="Auto Focus on first use of each filter" checked={autoFocus.firstUseOfEachFilter} onChange={(firstUseOfEachFilter) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, firstUseOfEachFilter } } })} />
					{autoFocus.firstUseOfEachFilter && <Notice>Used only when the setup has no focus offsets.</Notice>}
				</div>
				{focuses ? (
					<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
						<NumberInput label="Exposure" suffix="s" value={focusSettings.capture.exposureTime} min={0.001} max={600} step={0.01} onChange={(exposureTime) => set({ autoFocus: { ...focusSettings, capture: { ...focusSettings.capture, exposureTime } } })} />
						<NumberInput label="Step size" suffix="steps" value={focusSettings.stepSize} min={1} max={100000} onChange={(stepSize) => set({ autoFocus: { ...focusSettings, stepSize } })} />
						<NumberInput label="Steps per side" value={focusSettings.initialOffsetSteps} min={1} max={20} onChange={(initialOffsetSteps) => set({ autoFocus: { ...focusSettings, initialOffsetSteps } })} />
					</div>
				) : (
					<Notice>Nothing in the plan runs Auto Focus: no trigger, no flip that refocuses, and no target that focuses on arrival.</Notice>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.flip" title="Meridian flip" heading="h2" summary={flipSummary} defaultOpen={false}>
				<Checkbox label="Flip at the meridian" checked={triggers.meridianFlip} onChange={(meridianFlip) => onChange({ ...plan, triggers: { ...triggers, meridianFlip } })} />
				{triggers.meridianFlip && (
					<div className="flex flex-col gap-1">
						<Checkbox label="Recenter after the flip" checked={flip.recenterAfterFlip} onChange={(recenterAfterFlip) => set({ flip: { ...flip, recenterAfterFlip } })} />
						<Checkbox label="Auto Focus inside the flip" checked={flip.autofocusAfterFlip} onChange={(autofocusAfterFlip) => set({ flip: { ...flip, autofocusAfterFlip } })} />
						<Checkbox label="Auto Focus after a flip that did not refocus" checked={autoFocus.afterFlip} onChange={(afterFlip) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFlip } } })} />
						<Checkbox label="Go on after an inferred flip" checked={flip.allowInferredAutoResume} onChange={(allowInferredAutoResume) => set({ flip: { ...flip, allowInferredAutoResume } })} />
						<Notice>{flip.allowInferredAutoResume ? 'A flip the mount did not confirm, only inferred from its pier side or a plate solve, lets the frames go on unattended.' : 'A flip the mount did not confirm, only inferred, holds the frames until you look; the night does not go on by itself.'}</Notice>
					</div>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.guiding" title="Guiding" heading="h2" summary={guidingSummary} defaultOpen={false}>
				<Checkbox label="Restore guiding when the star is lost" checked={triggers.restoreGuiding} onChange={(restoreGuiding) => onChange({ ...plan, triggers: { ...triggers, restoreGuiding } })} />
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<NumberInput label="Guide exposure" suffix="ms" value={guiding.exposure} min={10} max={60000} step={10} onChange={(exposure) => set({ guiding: { ...guiding, exposure } })} />
				</div>
				<Notice>{summaries.guiding}</Notice>
			</CollapsibleSection>

			<div ref={ditherRef} className="scroll-mt-2">
				<CollapsibleSection id="sequencer.dither" title="Dither" heading="h2" summary={ditherSummary} defaultOpen={false}>
					<Checkbox label="Dither between light frames" checked={triggers.dither} onChange={(on) => onChange({ ...plan, triggers: { ...triggers, dither: on } })} />
					{triggers.dither && (
						<>
							<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
								<Select label="Dither by" options={['guided', 'slew', 'pulse'] as const} value={ditherKind(dither)} format={(kind) => DITHER_LABELS[kind]} onChange={(kind) => set({ dither: { ...ditherVariants()[kind], everyFrames: dither.everyFrames } })} />
								<NumberInput label="Dither every" suffix="frames" value={dither.everyFrames} min={1} max={100} onChange={(everyFrames) => set({ dither: { ...dither, everyFrames } })} />
							</div>
							<Notice>{summaries.dither}</Notice>
						</>
					)}
				</CollapsibleSection>
			</div>

			<CollapsibleSection id="sequencer.centering" title="Centering" heading="h2" summary={centeringSummary} defaultOpen={false}>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<NumberInput label="Exposure" suffix="s" value={centering.capture.exposureTime} min={0.001} max={600} step={0.01} onChange={(exposureTime) => set({ centering: { ...centering, capture: { ...centering.capture, exposureTime } } })} />
					<NumberInput label="Tolerance" suffix="″" value={(centering.tolerance * RAD2DEG * 3600) | 0} min={1} max={3600} onChange={(tolerance) => set({ centering: { ...centering, tolerance: (tolerance / 3600) * DEG2RAD } })} />
				</div>
				<Notice>{summaries.centering}</Notice>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.capture" title="Capture" heading="h2" summary={captureSummary} defaultOpen={false}>
				<TextInput label="Capture directory" value={capture.directory ?? ''} onChange={(e) => set({ capture: { ...capture, directory: e.currentTarget.value || undefined } })} />
				<TextInput label="File name template" value={capture.filenameTemplate ?? ''} onChange={(e) => set({ capture: { ...capture, filenameTemplate: e.currentTarget.value || undefined } })} />
				<Checkbox label="Measure frames" checked={capture.measure} onChange={(measure) => set({ capture: { ...capture, measure } })} />
				<Notice>{summaries.capture}</Notice>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.policies" title="Policies" heading="h2" summary={policiesSummary} defaultOpen={false}>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<Select label="When a target fails" options={FAILURES} value={policies.onTargetFailure} format={(value) => FAILURE_LABELS[value]} onChange={(onTargetFailure) => onChange({ ...plan, policies: { ...policies, onTargetFailure } })} />
					<NumberInput label="Attempts per step" value={policies.stepAttempts} min={1} max={5} onChange={(stepAttempts) => onChange({ ...plan, policies: { ...policies, stepAttempts } })} />
					<NumberInput label="Wait for a lost device" suffix="min" value={policies.deviceLossWaitMinutes} min={0} max={60} onChange={(deviceLossWaitMinutes) => onChange({ ...plan, policies: { ...policies, deviceLossWaitMinutes } })} />
				</div>
			</CollapsibleSection>
		</div>
	)
}

// Classes of a field asked for: outlined in the focus color while marked, the outline fading as it goes.
function markClass(marked: boolean) {
	return cn('-mx-1 rounded-sm px-1 outline-offset-1 transition-[outline-color] duration-500', marked ? 'outline-2 outline-accent' : 'outline-2 outline-transparent')
}

// A step of the start or the end with the value it takes beside its switch, such as a temperature, shown while the step
// is on; the row keeps the height of a field only while it holds one.
function StepRow({ field, children }: { readonly field?: ReactNode; readonly children: ReactNode }) {
	return (
		<div className={cn('flex items-center gap-3', field && 'min-h-9.5')}>
			{children}
			{field && <div className="w-36">{field}</div>}
		</div>
	)
}

// Line offering to take back a deletion, shown where the deleted row was until the targets or blocks change again.
function UndoLine({ undo, onUndo }: { readonly undo: Undo; readonly onUndo: () => void }) {
	return (
		<p className="m-0 flex flex-wrap items-baseline gap-x-2 px-2 text-sm leading-5 text-ink-200">
			{undo.label}
			<LinkButton className="text-ink-100 underline" onClick={onUndo}>
				Undo
			</LinkButton>
		</p>
	)
}

// Point a row menu opens at, and the row it acts on.
interface RowMenu {
	readonly id: string
	readonly at: { readonly x: number; readonly y: number }
}

// Returns where a row menu opens: under the button pressed, or at the pointer.
function menuPoint(event: MouseEvent<HTMLElement>) {
	const box = event.currentTarget.getBoundingClientRect()
	return event.detail === 0 ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY }
}

// Returns the index a row moves to for Alt+ArrowUp or Alt+ArrowDown, or undefined for another key.
function reorderKey(event: KeyboardEvent, index: number) {
	if (!event.altKey || event.defaultPrevented) return undefined
	// Alt+Arrow inside a list control, such as the filter of a block, belongs to that control.
	if (event.target instanceof Element && event.target.closest('[role=combobox], [role=listbox]')) return undefined
	if (event.key === 'ArrowUp') return index - 1
	if (event.key === 'ArrowDown') return index + 1
	return undefined
}

// Returns the items of the menu of a row at index of count rows: move it up or down (with the keys that also do it),
// duplicate it, delete it.
function rowItems(noun: string, index: number, count: number, move: (from: number, to: number) => void, duplicate: () => void, remove: () => void): ContextMenuItem[] {
	return [
		{ label: 'Move up (Alt+↑)', onSelect: () => move(index, index - 1), disabledReason: index === 0 ? `It is the first ${noun}` : undefined },
		{ label: 'Move down (Alt+↓)', onSelect: () => move(index, index + 1), disabledReason: index === count - 1 ? `It is the last ${noun}` : undefined },
		{ label: 'Duplicate', onSelect: duplicate },
		{ label: 'Delete', onSelect: remove, danger: true },
	]
}

interface TargetListProps {
	readonly plan: SequencerPlan
	readonly selected?: string
	readonly onSelect: (targetId: string) => void
	readonly onChange: (plan: SequencerPlan) => void
	// Applies a deletion, said in a sentence, offering its undo, which takes it back from the plan as it is then.
	readonly onRemove: (label: string, plan: SequencerPlan, restore: Undo['restore']) => void
	// Deletion of a target that can still be undone, offered under the targets; absent for none.
	readonly undo?: Undo
	readonly onUndo: () => void
	readonly windows?: SequencerNightWindows
	readonly windowsPending: boolean
	readonly windowsFailed: boolean
	// IANA zone the windows are shown in.
	readonly zone: string
	// Whether a target is being added, which the detail of the chosen one hides its object search for.
	readonly adding: boolean
	readonly onAdding: (adding: boolean) => void
	// Camera settings the block of a new target takes.
	readonly camera: BlockCamera
}

// Targets of a plan in order, each with its enabled switch, its window tonight (or that it is being computed), the
// exposure it asks, in the warning tone when it is longer than its window, and its menu (move, duplicate, delete); the one
// edited below is marked as chosen. Reordered by dragging, by Alt+Arrow on a focused row, or from its menu. A target is
// added with its name and coordinates, typed or picked from the sky catalog.
function TargetList({ plan, selected, onSelect, onChange, onRemove, undo, onUndo, windows, windowsPending, windowsFailed, zone, adding, onAdding, camera }: TargetListProps) {
	const [dragged, setDragged] = useState<number>()
	// Whether an enabled target is not reached tonight, the targets before it filling its window, which the order rule explains.
	const unreachedAny = plan.targets.some((target) => {
		const night = windows?.targets.find((each) => each.targetId === target.id)
		return target.enabled && night?.window !== undefined && night.needed > 0 && !night.scheduled
	})
	const [menu, setMenu] = useState<RowMenu>()
	const setAdding = onAdding
	const index = menu ? plan.targets.findIndex((each) => each.id === menu.id) : -1
	const subject = plan.targets[index]

	function move(from: number, to: number) {
		if (to >= 0 && to < plan.targets.length) onChange({ ...plan, targets: moveItem(plan.targets, from, to) })
	}

	function drop(event: DragEvent, to: number) {
		event.preventDefault()
		if (dragged !== undefined) move(dragged, to)
		setDragged(undefined)
	}

	function add(name: string, rightAscension: number, declination: number) {
		const target = newTarget(name, rightAscension, declination, plan.targets.at(-1)?.blocks.at(-1)?.filter, camera)
		onChange(insertTarget(plan, target))
		onSelect(target.id)
		setAdding(false)
	}

	const items = subject
		? rowItems(
				'target',
				index,
				plan.targets.length,
				move,
				() => {
					const copy = duplicateTarget(subject)
					onChange(insertTarget(plan, copy, subject.id))
					onSelect(copy.id)
				},
				() => onRemove(`Deleted ${subject.name}.`, removeTarget(plan, subject.id), (current) => restoreTarget(current, subject, index)),
			)
		: []

	return (
		<div className="flex flex-col gap-1">
			{plan.targets.map((target, at) => {
				const night = windows?.targets.find((each) => each.targetId === target.id)
				const exposure = plannedSecondsOf(target)
				// Time the plan asks of the window, and what is left of it, with the overheads of the frames and the arrival, as the
				// server counts them.
				const planned = night?.planned ?? exposure
				const needed = night?.needed ?? planned
				const complete = night !== undefined && planned > 0 && needed === 0
				const long = night?.window !== undefined && needed * 1000 > night.window.end - night.window.start
				const asked = needed < planned ? `${formatNightDuration(needed)} left of ${formatNightDuration(planned)}` : formatNightDuration(planned)
				const unreached = night?.window !== undefined && night.needed > 0 && !night.scheduled && target.enabled
				const chosen = target.id === selected
				return (
					<div
						key={target.id}
						draggable
						onDragStart={() => setDragged(at)}
						onDragOver={(e) => e.preventDefault()}
						onDrop={(e) => drop(e, at)}
						onKeyDown={(e) => {
							const to = reorderKey(e, at)
							if (to === undefined) return
							e.preventDefault()
							move(at, to)
						}}
						className={cn('flex items-center gap-2 rounded-md px-2 py-1', chosen ? 'bg-accent-subtle' : 'hover:bg-base-300')}
					>
						<span className="flex cursor-grab text-ink-300" title="Drag, or press Alt+↑ or Alt+↓, to reorder">
							<Icon name="grip" className="size-4" />
						</span>
						<Checkbox label={`Enable ${target.name}`} hideLabel checked={target.enabled} onChange={(enabled) => onChange(updateTarget(plan, target.id, { enabled }))} />
						<button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col items-start border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => onSelect(target.id)}>
							<span className={cn('max-w-full truncate', chosen ? 'text-accent' : 'text-ink-100')}>{target.name}</span>
							<span className="max-w-full text-sm leading-5 text-pretty text-ink-300 tabular-nums">
								{night?.window ? (
									<>
										window {formatSpan(night.window.start, night.window.end, zone)} · {night.scheduled && target.enabled && <>imaged ≈{formatSpan(night.scheduled.start, night.scheduled.end, zone)} · </>}
										<span className={long || unreached ? TONE_TEXT.warning : undefined} title={overheadTitle(windows)}>
											{complete ? 'complete: not imaged tonight' : unreached ? 'not reached: the targets before it fill its window' : long ? `needs ${asked} with overheads, longer than its window` : `${asked} with overheads`}
										</span>
									</>
								) : windowsPending || (windows && !night) ? (
									`${windowsFailed ? 'Its window could not be computed' : 'Computing its window'} · ${formatNightDuration(exposure)} of exposure`
								) : windows ? (
									<span className={TONE_TEXT.warning}>No window tonight</span>
								) : (
									`${formatNightDuration(exposure)} of exposure`
								)}
							</span>
						</button>
						<IconButton icon="more" label={`Actions of ${target.name}`} onClick={(e) => setMenu({ id: target.id, at: menuPoint(e) })} />
					</div>
				)
			})}
			{plan.targets.length === 0 && !undo && <p className="m-0 px-2 text-sm leading-5 text-ink-300">No target yet: add one from the sky catalog or by its coordinates.</p>}
			{undo && <UndoLine undo={undo} onUndo={onUndo} />}
			{unreachedAny && <Notice>A run takes the targets in this order, each once: it never returns to a target whose window has passed.</Notice>}
			{adding ? (
				<AddTarget plan={plan} onAdd={add} onCancel={() => setAdding(false)} />
			) : (
				<div>
					<Button variant="secondary" onClick={() => setAdding(true)}>
						Add target
					</Button>
				</div>
			)}
			<ContextMenu at={menu?.at} title={subject?.name} items={items} onClose={() => setMenu(undefined)} />
		</div>
	)
}

interface AddTargetProps {
	// Plan the target joins, whose windows request the window of the coordinates typed is asked through.
	readonly plan: SequencerPlan
	// Adds a target of a name at a J2000 position, radians.
	readonly onAdd: (name: string, rightAscension: number, declination: number) => void
	readonly onCancel: () => void
}

// Pause after the coordinates of a new target change before its window tonight is asked for, in milliseconds.
const PROBE_DELAY_MS = 500

// Adding a target: its name and J2000 coordinates, typed or filled by picking an object in the sky catalog under them, and
// its window tonight at the active site under the limits of a new target, with when a run would image it after the
// targets of the plan, asked shortly after the coordinates change; Add takes them once all three are set, so no target
// exists without a position.
function AddTarget({ plan, onAdd, onCancel }: AddTargetProps) {
	const [name, setName] = useState('')
	const [rightAscension, setRightAscension] = useState<number>()
	const [declination, setDeclination] = useState<number>()
	// Night of the coordinates it was asked for (key), or unknown when it could not be computed.
	const [probed, setProbed] = useState<{ readonly key: string; readonly night: SequencerTargetNight | 'unknown' }>()
	const site = useActiveSite()
	const zone = useActiveTimeZone()
	const ready = name.trim() !== '' && rightAscension !== undefined && declination !== undefined
	// Coordinates typed, which the window shown belongs to; absent until both are set.
	const key = rightAscension === undefined || declination === undefined ? undefined : `${rightAscension}:${declination}`
	const night = key === undefined || !site ? undefined : probed?.key === key ? probed.night : 'loading'

	// Asks for the window of the coordinates shortly after they change, with the plan and the new target last.
	useEffect(() => {
		if (key === undefined || rightAscension === undefined || declination === undefined || !site) return undefined
		const timer = setTimeout(() => {
			const probe = newTarget('Probe', rightAscension, declination)
			void loadDraftWindows({ ...plan, targets: [...plan.targets, probe] }, site).then((windows) => setProbed({ key, night: windows?.targets.find((each) => each.targetId === probe.id) ?? 'unknown' }))
		}, PROBE_DELAY_MS)
		return () => clearTimeout(timer)
	}, [key, site])

	return (
		<div className="flex flex-col gap-2 rounded-md border border-line-100 p-3">
			<SectionHeading>Add a target</SectionHeading>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
				<TextInput label="Name" autoFocus value={name} onChange={(e) => setName(e.currentTarget.value)} />
				<AngleInput label="RA (J2000)" value={rightAscension} hours live onChange={setRightAscension} />
				<AngleInput label="Dec (J2000)" value={declination} live onChange={setDeclination} />
			</div>
			<CenterSearch
				label="Search the sky catalog"
				onPick={(center, picked) => {
					setName(picked)
					setRightAscension(center.rightAscension)
					setDeclination(center.declination)
				}}
			/>
			{night !== undefined && (
				<p className="m-0 text-sm leading-5">
					{night === 'loading' ? (
						<span className="text-ink-300">Computing its window tonight…</span>
					) : night === 'unknown' ? (
						<span className="text-ink-300">Its window tonight could not be computed.</span>
					) : night.window ? (
						<span className={cn('tabular-nums', night.scheduled ? 'text-ink-200' : TONE_TEXT.warning)}>
							Window tonight {formatSpan(night.window.start, night.window.end, zone)} · {night.scheduled ? `imaged ≈${formatSpan(night.scheduled.start, night.scheduled.end, zone)} after the targets before it` : 'not reached: the targets before it fill its window'}
						</span>
					) : (
						<span className={TONE_TEXT.warning}>No window tonight{site ? ` at ${site.name}` : ''}: it never meets the limits of a new target.</span>
					)}
				</p>
			)}
			<div className="flex gap-2">
				<Button variant="primary" disabled={!ready} title={ready ? undefined : 'Type its name, right ascension, and declination, or search the sky catalog'} onClick={() => ready && onAdd(name.trim(), rightAscension, declination)}>
					Add
				</Button>
				<Button variant="secondary" onClick={onCancel}>
					Cancel
				</Button>
			</div>
		</div>
	)
}

interface TargetDetailProps {
	readonly target: SequencerTarget
	// Night of the target tonight, when the windows are known, which says when the window rule needs telling.
	readonly night?: SequencerTargetNight
	readonly onChange: (patch: Partial<SequencerTarget>) => void
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
	// Applies a deletion of a block or a replacement of the target by an object, said in a sentence, offering its undo,
	// which takes it back from the plan as it is then.
	readonly onRemove: (label: string, plan: SequencerPlan, restore: Undo['restore'], replacement?: boolean) => void
	// Deletion of a block of the target, or its replacement, that can still be undone; absent for none.
	readonly undo?: Undo
	readonly onUndo: () => void
	readonly filters?: readonly string[]
	// Block to show marked, such as the one a problem is about.
	readonly highlight?: string
	// Whether the object search that replaces the target is shown; hidden while a target is being added.
	readonly searchable: boolean
	readonly camera: PlanCamera
	// Width of the editor's content, CSS pixels, which chooses between the table and the lines of the blocks.
	readonly width: number
}

// Detail of a target under its name: its name, coordinates, and position angle, the coordinates applied as they are
// typed so its window is computed again, or filled with the name by picking an object in the sky catalog under them (a
// replacement that offers its undo); its window, its arrival steps, and its blocks with their order mode and what it does.
function TargetDetail({ target, night, onChange, plan, onPlanChange, onRemove, undo, onUndo, filters, highlight, searchable, width, camera }: TargetDetailProps) {
	const { window, onArrival } = target
	const batched = target.ordering !== 'sequential'

	return (
		<div className="flex flex-col gap-2 border-t border-line-100 pt-3">
			<SectionHeading>Chosen target</SectionHeading>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
				<TextInput label="Name" value={target.name} clearable={false} onChange={(e) => onChange({ name: e.currentTarget.value })} onBlur={() => target.name.trim() === '' && onChange({ name: 'Untitled target' })} />
				<AngleInput label="RA (J2000)" value={target.rightAscension} hours live onChange={(rightAscension) => rightAscension !== undefined && onChange({ rightAscension })} />
				<AngleInput label="Dec (J2000)" value={target.declination} live onChange={(declination) => declination !== undefined && onChange({ declination })} />
				<NumberField
					label="Position angle"
					suffix="°"
					placeholder="Any"
					value={target.orientation === undefined ? undefined : target.orientation.positionAngle * RAD2DEG}
					min={0}
					max={359.99}
					step={0.1}
					onChange={(value) => onChange({ orientation: value === undefined ? undefined : { positionAngle: value * DEG2RAD, flipEquivalent: target.orientation?.flipEquivalent ?? true } })}
				/>
			</div>
			{undo?.replacement && <UndoLine undo={undo} onUndo={onUndo} />}
			{searchable && (
				<CenterSearch
					label="Search the sky catalog"
					onPick={(center, name) =>
						onRemove(
							`Replaced ${target.name} by ${name}.`,
							updateTarget(plan, target.id, { name, rightAscension: center.rightAscension, declination: center.declination }),
							(current) => updateTarget(current, target.id, { name: target.name, rightAscension: target.rightAscension, declination: target.declination }),
							true,
						)
					}
				/>
			)}
			<SectionHeading className="pt-2">Window</SectionHeading>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
				<NumberField
					label="Minimum altitude"
					suffix="°"
					placeholder="None"
					value={window.minimumAltitude === undefined ? undefined : window.minimumAltitude * RAD2DEG}
					min={0}
					max={89}
					onChange={(value) => onChange({ window: { ...window, minimumAltitude: value === undefined ? undefined : value * DEG2RAD } })}
				/>
				<NumberField
					label="Image with the Sun below"
					suffix="°"
					placeholder="Any"
					value={window.maximumSunAltitude === undefined ? undefined : window.maximumSunAltitude * RAD2DEG}
					min={-30}
					max={0}
					onChange={(value) => onChange({ window: { ...window, maximumSunAltitude: value === undefined ? undefined : value * DEG2RAD } })}
				/>
				<LocalTimeInput label="Not before" value={window.notBefore} onChange={(notBefore) => onChange({ window: { ...window, notBefore } })} />
				<LocalTimeInput label="Not after" value={window.notAfter} onChange={(notAfter) => onChange({ window: { ...window, notAfter } })} />
			</div>
			<Checkbox label="Above the horizon profile of the site" checked={window.horizon} onChange={(horizon) => onChange({ window: { ...window, horizon } })} />
			{night !== undefined && (!night.window || (night.needed > 0 && !night.scheduled)) && <Notice>The target is imaged only while every limit holds; the run also waits for the Sun limit of the Start of the plan before its first target.</Notice>}
			<SectionHeading className="pt-2">On arrival</SectionHeading>
			<div className="flex flex-wrap gap-x-4 gap-y-1">
				<Checkbox label="Center" checked={onArrival.center} onChange={(center) => onChange({ onArrival: { ...onArrival, center } })} />
				<Checkbox label="Start guiding" checked={onArrival.startGuiding} onChange={(startGuiding) => onChange({ onArrival: { ...onArrival, startGuiding } })} />
				<Checkbox label="Auto Focus" checked={onArrival.autoFocus} onChange={(autoFocus) => onChange({ onArrival: { ...onArrival, autoFocus } })} />
			</div>
			<SectionHeading className="pt-2">Blocks</SectionHeading>
			<div className="flex flex-col gap-1">
				<SegmentedControl label="Order mode" className="self-start" options={['sequential', 'roundRobin', 'balanced'] as const} value={target.ordering} format={(value) => ORDERING_LABELS[value]} onChange={(ordering) => onChange({ ordering })} />
				{target.ordering !== 'sequential' && <Notice>{ORDERING_TEXT[target.ordering]}</Notice>}
			</div>
			<BlockList target={target} plan={plan} onPlanChange={onPlanChange} onRemove={onRemove} undo={undo} onUndo={onUndo} filters={filters} camera={camera} highlight={highlight} batched={batched} table={width >= (batched ? BLOCK_TABLE_WIDTH.withBatch : BLOCK_TABLE_WIDTH.withoutBatch)} />
		</div>
	)
}

interface BlockListProps {
	readonly target: SequencerTarget
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
	readonly onRemove: (label: string, plan: SequencerPlan, restore: Undo['restore']) => void
	// Deletion of a block of the target that can still be undone, offered under the blocks; absent for none.
	readonly undo?: Undo
	readonly onUndo: () => void
	readonly filters?: readonly string[]
	readonly highlight?: string
	// Whether the order mode takes the blocks in batches, which shows their batch.
	readonly batched: boolean
	readonly table: boolean
	// Camera of the setup: the ranges of the gain and offset, the readout modes, and what a new block takes.
	readonly camera: PlanCamera
}

// Blocks of a target, each with its enabled switch, filter, exposure, count, binning, gain, offset, readout mode, its
// batch when the order mode takes batches, the exposure time it takes in all, and its menu (move, duplicate, delete): a
// table, or one line each that opens its form. A new block takes the gain, offset, and readout mode of the camera. It
// shows no progress.
function BlockList({ target, plan, onPlanChange, onRemove, undo, onUndo, filters, camera, highlight, batched, table }: BlockListProps) {
	const [menu, setMenu] = useState<RowMenu>()
	const [open, setOpen] = useState<string>()
	// Point the menu of the targets to copy the blocks of opens at; absent while it is closed.
	const [copying, setCopying] = useState<RowMenu['at']>()
	const sources = plan.targets.filter((each) => each.id !== target.id && each.blocks.length > 0)
	const copyItems = sources.map((source) => ({ label: `${source.name} · ${source.blocks.length} ${source.blocks.length === 1 ? 'block' : 'blocks'}`, onSelect: () => onPlanChange(copyBlocks(plan, target.id, source.id)) }))
	const change = (block: SequencerBlock, patch: Partial<SequencerBlock>) => onPlanChange(updateBlock(plan, target.id, block.id, patch))
	const index = menu ? target.blocks.findIndex((each) => each.id === menu.id) : -1
	const subject = target.blocks[index]

	function move(from: number, to: number) {
		if (to >= 0 && to < target.blocks.length) onPlanChange(moveBlock(plan, target.id, from, to))
	}

	// Opens the form of a block a problem is about.
	useEffect(() => {
		if (highlight !== undefined) setOpen(highlight)
	}, [highlight])

	const items = subject
		? rowItems(
				'block',
				index,
				target.blocks.length,
				move,
				() => onPlanChange(insertBlock(plan, target.id, duplicateBlock(subject), subject.id)),
				() => onRemove(`Deleted the block ${blockSentence(subject, batched)} of ${target.name}.`, removeBlock(plan, target.id, subject.id), (current) => restoreBlock(current, target.id, subject, index)),
			).toSpliced(3, 0, applyItem(subject))
		: []

	// Item of the menu of a block that gives its settings to the blocks of its filter in the other targets, said with its
	// undo; unavailable when no other target has a block of that filter.
	function applyItem(block: SequencerBlock): ContextMenuItem {
		const filter = block.filter ?? 'unfiltered'
		const others = sameFilterBlocks(plan, target.id, block)
		return {
			label: `Apply to every ${filter} block`,
			disabledReason: others === 0 ? `No other target has a ${filter} block` : undefined,
			onSelect: () => {
				const before = new Map(plan.targets.flatMap((each) => (each.id === target.id ? [] : each.blocks.map((one) => [one.id, one] as const))))
				const { plan: next, changed } = applyToFilter(plan, target.id, block)
				onRemove(`Applied ${block.count} × ${block.exposure} s to ${changed} ${filter} ${changed === 1 ? 'block' : 'blocks'} of the other targets.`, next, (current) => ({ ...current, targets: current.targets.map((each) => ({ ...each, blocks: each.blocks.map((one) => before.get(one.id) ?? one) })) }))
			},
		}
	}

	// Moves a block with Alt+Arrow pressed inside its row.
	function reorder(event: KeyboardEvent, at: number) {
		const to = reorderKey(event, at)
		if (to === undefined) return
		event.preventDefault()
		move(at, to)
	}

	const menuButton = (block: SequencerBlock, at: number) => <IconButton icon="more" label={`Actions of block ${at + 1}`} onClick={(e) => setMenu({ id: block.id, at: menuPoint(e) })} />
	const columns = [
		{ key: 'enabled', label: '', className: 'w-10' },
		{ key: 'filter', label: 'Filter', className: 'w-36' },
		{ key: 'exposure', label: 'Exposure', numeric: true, className: 'w-36' },
		{ key: 'count', label: 'Count', numeric: true, className: 'w-32' },
		{ key: 'binning', label: 'Bin', numeric: true, className: 'w-28' },
		{ key: 'gain', label: 'Gain', numeric: true, className: 'w-32' },
		{ key: 'offset', label: 'Offset', numeric: true, className: 'w-32' },
		{ key: 'readout', label: 'Readout', className: 'w-32' },
		...(batched ? [{ key: 'batch', label: 'Batch', numeric: true, className: 'w-28' }] : []),
		{ key: 'time', label: 'Total', numeric: true, className: 'w-24' },
		{ key: 'menu', label: '', className: 'w-10' },
	]

	return (
		<div className="flex flex-col gap-2">
			{target.blocks.length > 0 &&
				(table ? (
					<div
						className="flex min-h-0 flex-col"
						onKeyDown={(e) => {
							const row = e.target instanceof Element ? e.target.closest('tbody > tr') : null
							if (row instanceof HTMLTableRowElement) reorder(e, row.sectionRowIndex)
						}}
					>
						<Table columns={columns} className="shrink-0">
							{target.blocks.map((block, at) => (
								<Row key={block.id} selected={block.id === highlight}>
									<Cell>
										<Checkbox label={`Enable block ${at + 1}`} hideLabel checked={block.enabled} onChange={(enabled) => change(block, { enabled })} />
									</Cell>
									<Cell>
										<FilterField block={block} filters={filters} onChange={(filter) => change(block, { filter })} />
									</Cell>
									<Cell>
										<NumberInput suffix="s" value={block.exposure} min={0.001} max={36000} step={0.01} onChange={(exposure) => change(block, { exposure })} />
									</Cell>
									<Cell>
										<NumberInput value={block.count} min={1} max={10000} onChange={(count) => change(block, { count })} />
									</Cell>
									<Cell>
										<NumberInput value={block.binning} min={1} max={16} onChange={(binning) => change(block, { binning })} />
									</Cell>
									<Cell>
										<NumberInput value={block.gain} min={camera.gain?.min ?? 0} max={camera.gain?.max ?? 100000} onChange={(gain) => change(block, { gain })} />
									</Cell>
									<Cell>
										<NumberInput value={block.offset} min={camera.offset?.min ?? 0} max={camera.offset?.max ?? 100000} onChange={(offset) => change(block, { offset })} />
									</Cell>
									<Cell>
										<ReadoutField block={block} formats={camera.formats} onChange={(readoutMode) => change(block, { readoutMode })} />
									</Cell>
									{batched && (
										<Cell>
											<NumberInput value={block.batch} min={1} max={1000} onChange={(batch) => change(block, { batch })} />
										</Cell>
									)}
									<Cell numeric className={block.enabled ? 'whitespace-nowrap text-ink-200' : 'whitespace-nowrap text-ink-300'}>
										{formatNightDuration(block.count * block.exposure)}
									</Cell>
									<Cell className="text-right">{menuButton(block, at)}</Cell>
								</Row>
							))}
						</Table>
					</div>
				) : (
					<ul className="m-0 flex list-none flex-col gap-1 p-0">
						{target.blocks.map((block, at) => (
							<li key={block.id} onKeyDown={(e) => reorder(e, at)} className={cn('flex flex-col gap-2 rounded px-2 py-1', block.id === highlight && 'bg-accent-subtle')}>
								<div className="flex items-center gap-2">
									<Checkbox label={`Enable block ${at + 1}`} hideLabel checked={block.enabled} onChange={(enabled) => change(block, { enabled })} />
									<button
										type="button"
										onClick={() => setOpen(open === block.id ? undefined : block.id)}
										className={cn('flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent', block.enabled ? 'text-ink-100' : 'text-ink-300')}
									>
										<Icon name="stepForward" className={cn('size-3.5 flex-none text-ink-300 transition-transform duration-150 motion-reduce:transition-none', open === block.id && 'rotate-90')} />
										<span className="min-w-0 text-pretty">{blockSentence(block, batched)}</span>
									</button>
									{menuButton(block, at)}
								</div>
								{open === block.id && (
									<div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2 pb-2 pl-6">
										<FilterField label="Filter" block={block} filters={filters} onChange={(filter) => change(block, { filter })} />
										<NumberInput label="Exposure" suffix="s" value={block.exposure} min={0.001} max={36000} step={0.01} onChange={(exposure) => change(block, { exposure })} />
										<NumberInput label="Count" value={block.count} min={1} max={10000} onChange={(count) => change(block, { count })} />
										<NumberInput label="Bin" value={block.binning} min={1} max={16} onChange={(binning) => change(block, { binning })} />
										<NumberInput label="Gain" value={block.gain} min={camera.gain?.min ?? 0} max={camera.gain?.max ?? 100000} onChange={(gain) => change(block, { gain })} />
										<NumberInput label="Offset" value={block.offset} min={camera.offset?.min ?? 0} max={camera.offset?.max ?? 100000} onChange={(offset) => change(block, { offset })} />
										<ReadoutField label="Readout" block={block} formats={camera.formats} onChange={(readoutMode) => change(block, { readoutMode })} />
										{batched && <NumberInput label="Batch" value={block.batch} min={1} max={1000} onChange={(batch) => change(block, { batch })} />}
									</div>
								)}
							</li>
						))}
					</ul>
				))}
			{undo && !undo.replacement && <UndoLine undo={undo} onUndo={onUndo} />}
			{batched && target.blocks.length > 0 && open !== undefined && <Notice>Batch is the frames a block takes in its turn.</Notice>}
			<div className="flex flex-wrap gap-2">
				<Button variant="secondary" onClick={() => onPlanChange(insertBlock(plan, target.id, newBlock(target.blocks.at(-1)?.filter, camera.defaults)))}>
					Add block
				</Button>
				{sources.length > 0 && (
					<Button variant="secondary" onClick={(e) => setCopying(menuPoint(e))}>
						Copy blocks from…
					</Button>
				)}
			</div>
			<ContextMenu at={copying} title={`Copy blocks to ${target.name}`} items={copyItems} onClose={() => setCopying(undefined)} />
			<ContextMenu at={menu?.at} title={subject ? blockSentence(subject, batched) : undefined} items={items} onClose={() => setMenu(undefined)} />
		</div>
	)
}

// Returns a block in one line: "10 × 300 s · Hα · bin 1 · gain 100 · offset 10 · 50 min", with the readout mode when set, its
// batch when the order mode takes batches, and "disabled" when it is.
function blockSentence(block: SequencerBlock, batched: boolean) {
	const parts = [`${block.count} × ${block.exposure} s`, block.filter ?? 'No filter', `bin ${block.binning}`, `gain ${block.gain}`, `offset ${block.offset}`]
	if (block.readoutMode) parts.push(block.readoutMode)
	if (batched) parts.push(`batches of ${block.batch}`)
	parts.push(formatNightDuration(block.count * block.exposure))
	if (!block.enabled) parts.push('disabled')
	return parts.join(' · ')
}

interface FilterFieldProps {
	readonly label?: string
	readonly block: SequencerBlock
	// Name of every slot of the setup's wheel; absent when they are not known, which leaves the name typed.
	readonly filters?: readonly string[]
	readonly onChange: (filter: string | undefined) => void
}

// Filter of a block: one of the slots of the setup's wheel, or none; the name typed while the wheel is not known. A name
// the wheel does not have stays among the choices, so it shows as it is until another is chosen.
function FilterField({ label, block, filters, onChange }: FilterFieldProps) {
	if (!filters) return <TextInput label={label} placeholder="No filter" value={block.filter ?? ''} clearable={false} className="min-w-0" onChange={(e) => onChange(e.currentTarget.value === '' ? undefined : e.currentTarget.value)} />
	const missing = block.filter !== undefined && !filters.includes(block.filter)
	const options = ['', ...(missing ? [block.filter] : []), ...filters]
	return <Select label={label} options={options} value={block.filter ?? ''} format={(value) => (value === '' ? 'No filter' : value === block.filter && missing ? `${value} (not on the wheel)` : value)} onChange={(value) => onChange(value === '' ? undefined : value)} className="min-w-0" />
}

interface ReadoutFieldProps {
	readonly label?: string
	readonly block: SequencerBlock
	// Readout modes of the camera; absent while it is not connected, which leaves only the default and the mode held.
	readonly formats?: CameraCapabilities['frameFormats']
	readonly onChange: (readoutMode: string | undefined) => void
}

// Readout mode of a block: the camera's default, or one of its readout modes by its label. A mode the camera does not
// have, or that is not known while it is not connected, stays among the choices, so it shows as it is until another is
// chosen.
function ReadoutField({ label, block, formats = [], onChange }: ReadoutFieldProps) {
	const held = block.readoutMode
	const missing = held !== undefined && !formats.some((format) => format.name === held)
	const options = ['', ...(missing ? [held] : []), ...formats.map((format) => format.name)]
	const format = (name: string) => (name === '' ? 'Camera default' : formats.find((each) => each.name === name)?.label || name)
	return <Select label={label} options={options} value={held ?? ''} format={format} onChange={(value) => onChange(value === '' ? undefined : value)} className="min-w-0" />
}

interface NumberFieldProps {
	// Label above the field.
	readonly label: string
	readonly value?: number
	readonly min: number
	readonly max: number
	readonly step?: number
	// Unit drawn inside the field's right end.
	readonly suffix?: string
	// Shown while the field is empty: what an absent value means, such as "Never".
	readonly placeholder?: string
	// Whether the value is rounded to a whole number.
	readonly integer?: boolean
	readonly onChange: (value: number | undefined) => void
}

// Number field of the editor that may be empty, such as a trigger or a limit: compact, without steppers, right-aligned in
// tabular figures, applied as it is typed while it is within its range; an empty field absents the value, which its
// placeholder names. A number outside the range is kept as typed and says the range, and leaving the field sets the
// nearest allowed value and says so. A number that is always set is a NumberInput instead.
function NumberField({ label, value, min, max, step, suffix, placeholder, integer = false, onChange }: NumberFieldProps) {
	// Shown to a millionth, so a value converted from radians reads as typed.
	const shown = (input: number | undefined) => (input === undefined ? '' : String(Math.round(input * 1e6) / 1e6))
	const [text, setText] = useState(shown(value))
	// What leaving the field changed of the number typed, said until the next keystroke; absent when it changed nothing.
	const [note, setNote] = useState<string>()
	const typed = text.trim() === '' ? undefined : Number(text)
	const outside = typed !== undefined && Number.isFinite(typed) && (typed < min || typed > max)
	// The range in words, with the minus sign of typography and the unit.
	const range = `between ${signed(min)} and ${signed(max)}${suffix ? ` ${suffix}` : ''}`

	// A value set elsewhere, such as by Copy from profile or an undo, is shown; one typed here keeps the text as typed.
	useEffect(() => {
		const same = typed === undefined ? value === undefined : value !== undefined && Number.isFinite(typed) && Math.abs(Math.min(max, Math.max(min, typed)) - value) < 1e-6
		if (same) return
		setText(shown(value))
		setNote(undefined)
	}, [value])

	function commit(input: string) {
		setText(input)
		setNote(undefined)
		if (input.trim() === '') return onChange(undefined)
		const parsed = Number(input)
		if (Number.isFinite(parsed) && parsed >= min && parsed <= max) onChange(integer ? Math.round(parsed) : parsed)
	}

	// Leaves the field: a number outside the range takes the nearest allowed value, said beside it; anything else shows
	// the value held.
	function settle() {
		if (!outside) return setText(shown(value))
		const nearest = Math.min(max, Math.max(min, integer ? Math.round(typed) : typed))
		onChange(nearest)
		setText(shown(nearest))
		setNote(`Set to ${signed(nearest)}: ${range}`)
	}

	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<TextInput label={label} inputMode="decimal" step={step} suffix={text === '' && placeholder ? undefined : suffix} placeholder={placeholder} clearable={false} invalid={outside} value={text} className="min-w-0" style={{ textAlign: 'right' }} onBlur={settle} onChange={(e) => commit(e.currentTarget.value)} />
			{outside ? <FieldNote tone="danger">{`Allowed ${range}`}</FieldNote> : note && <FieldNote>{note}</FieldNote>}
		</div>
	)
}

// Returns a number with the minus sign of typography, such as "−30".
function signed(input: number) {
	return String(Math.round(input * 1e6) / 1e6).replace('-', '−')
}

// Line under a field: why what is typed is not taken (danger), or what leaving it changed.
function FieldNote({ tone, children }: { readonly tone?: 'danger'; readonly children: ReactNode }) {
	return <span className={cn('text-xs leading-4 text-pretty', tone === 'danger' ? 'text-danger' : 'text-ink-300')}>{children}</span>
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
	// Angle, radians; absent for a field still empty.
	readonly value?: number
	// Whether it is typed in hours (a right ascension).
	readonly hours?: boolean
	// Whether it is applied as it is typed, such as where nothing changes until a button; else on leaving it or Enter.
	readonly live?: boolean
	// Receives the angle typed once it is wholly one (radians), or undefined for an empty field.
	readonly onChange: (value: number | undefined) => void
}

// Sexagesimal angle, applied only when the text is wholly an angle: while it is not, the field says so and the value
// held stays, so what the field shows and what the plan holds never disagree unseen.
function AngleInput({ label, value, hours = false, live = false, onChange }: AngleInputProps) {
	const shown = (angle: number | undefined) => (angle === undefined ? '' : hours ? formatRA(angle) : formatDEC(angle))
	const [text, setText] = useState(shown(value))
	const parsed = strictAngle(text, hours)
	const invalid = text.trim() !== '' && parsed === undefined

	// A value set elsewhere, such as by the catalog search, is shown; one typed here keeps the text as typed.
	useEffect(() => {
		if (value === undefined) return
		if (parsed === undefined || Math.abs(parsed - value) > 1e-9) setText(shown(value))
	}, [value])

	// Applies a text: an empty one absents the angle, a whole angle is taken when it differs from the value held.
	function apply(input: string) {
		if (input.trim() === '') return onChange(undefined)
		const angle = strictAngle(input, hours)
		if (angle !== undefined && (value === undefined || Math.abs(angle - value) > 1e-9)) onChange(angle)
	}

	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<TextInput
				label={label}
				value={text}
				invalid={invalid}
				onChange={(e) => {
					setText(e.currentTarget.value)
					if (live) apply(e.currentTarget.value)
				}}
				onBlur={() => apply(text)}
				onKeyDown={(e) => e.key === 'Enter' && apply(text)}
			/>
			{invalid && <FieldNote tone="danger">{`Not an angle: type it as ${hours ? 'HH MM SS' : '±DD MM SS'}`}</FieldNote>}
		</div>
	)
}

// Words of each part of the settings of a plan.
const SETTINGS_PARTS: Readonly<Record<keyof SequencerSettings, string>> = {
	capture: 'Capture',
	autoFocus: 'Auto Focus',
	centering: 'Centering',
	guiding: 'Guiding',
	dither: 'Dithering',
	flip: 'Meridian flip',
	cooling: 'Cooling',
	warming: 'Warming',
	flats: 'Flats',
}

// Returns a part of the settings in words, to set its value now beside the one the profile gives.
function partWords(settings: SequencerSettings, part: keyof SequencerSettings) {
	const summaries = settingsSummaries(settings)
	const { autoFocus, flip, warming, flats } = settings

	switch (part) {
		case 'capture':
			return `${summaries.capture.replace(/\.$/, '')}${settings.capture.measure ? ', measured' : ''}${settings.capture.directory ? `, in ${settings.capture.directory}` : ''}`
		case 'autoFocus':
			return `${autoFocus.capture.exposureTime} s exposures, steps of ${autoFocus.stepSize}, ${autoFocus.initialOffsetSteps} per side`
		case 'centering':
			return `${settings.centering.capture.exposureTime} s exposures, within ${Math.round(settings.centering.tolerance * RAD2DEG * 3600)}″. ${summaries.centering}`
		case 'guiding':
			return `${settings.guiding.exposure} ms exposures. ${summaries.guiding}`
		case 'dither':
			return summaries.dither
		case 'flip':
			return [flip.recenterAfterFlip && 'recenters', flip.autofocusAfterFlip && 'refocuses', flip.allowInferredAutoResume && 'goes on after an inferred flip'].filter((each) => typeof each === 'string').join(', ') || 'Nothing after the flip'
		case 'cooling':
			return `To ${formatTemperature(settings.cooling.target)}. ${summaries.cooling}`
		case 'warming':
			return `To ${formatTemperature(warming.target)}${warming.rate === undefined ? ', at once' : `, at ${warming.rate} °C/min`}`
		case 'flats':
			return flats.filters.length === 0 ? 'No filter' : flats.filters.map((filter) => filter.filter).join(', ')
	}
}

// Returns the parts of the settings whose values differ from those the profile gives, in the order of SETTINGS_PARTS;
// empty when Copy from profile would change nothing.
function changedParts(current: SequencerSettings, profile: SequencerSettings) {
	return (Object.keys(SETTINGS_PARTS) as (keyof SequencerSettings)[]).filter((part) => JSON.stringify(current[part]) !== JSON.stringify(profile[part]))
}

// What Copy from profile would change: the parts of the settings whose values differ from those the profile gives, read
// when the confirmation shows.
function SettingsChanges({ current, next, profileName }: { readonly current: SequencerSettings; readonly next: () => SequencerSettings; readonly profileName: string }) {
	const profile = next()
	const changed = changedParts(current, profile)
	if (changed.length === 0) return <>Nothing differs from the forms of the profile.</>

	return (
		<div className="flex flex-col gap-2">
			<p className="m-0">Changes these parts to the forms of {profileName}.</p>
			<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5">
				{changed.map((part) => {
					const now = partWords(current, part)
					const then = partWords(profile, part)
					return (
						<li key={part} className="flex flex-col">
							<span className="text-ink-100">{SETTINGS_PARTS[part]}</span>
							{now === then ? (
								<span className="text-ink-300">Differs in settings the editor does not show</span>
							) : (
								<>
									<span className="text-ink-300">Now: {now}</span>
									<span className="text-ink-200">Profile: {then}</span>
								</>
							)}
						</li>
					)
				})}
			</ul>
		</div>
	)
}
