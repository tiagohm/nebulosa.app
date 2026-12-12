import type { SequencerBlock, SequencerNightWindows, SequencerOrdering, SequencerPlan, SequencerPolicies, SequencerTarget } from 'api'
import { cn } from 'cn'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import { formatDEC, formatRA, parseAngle } from 'nebulosa/src/math/units/angle'
import { type DragEvent, type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import { formatDuration, formatSpan } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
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
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { TONE_TEXT } from '../ui/StatusBadge'
import { Cell, Row, Table } from '../ui/Table'
import { TextInput } from '../ui/TextInput'
import { duplicateBlock, duplicateTarget, insertBlock, insertTarget, moveBlock, moveItem, newBlock, newTarget, plannedSecondsOf, removeBlock, removeTarget, updateBlock, updateTarget } from './plan'

// Editor of a plan of the Sequencer: what the night does at its start and its end, its targets with their windows tonight
// and whether the exposure they ask fits them, their arrival steps, their order mode, and their blocks, the triggers and
// the policies of the run, and the settings of the tools. It edits the draft it is given and reports every change; saving
// is its caller's. Progress never shows here: the Progress view follows it. Targets and blocks reorder by dragging a
// target, with Alt+Arrow on a focused row, or from the menu of the row, which also duplicates and deletes it. Blocks are
// a table where the editor is wide enough, else one line each that opens its form. A filter is chosen among the slot
// names of the setup's wheel when they are known. Angles are kept in radians and shown in degrees, local times as HH:mm.

// Words of each order mode.
const ORDERING_LABELS: Readonly<Record<SequencerOrdering, string>> = { sequential: 'Sequential', roundRobin: 'Round-robin', balanced: 'Balanced' }

// What each order mode does, in words.
const ORDERING_TEXT: Readonly<Record<SequencerOrdering, string>> = {
	sequential: 'Takes each block to its count, in order.',
	roundRobin: 'Takes a batch of each block in turn, in order, so every filter gets frames early.',
	balanced: 'Takes a batch of the block least complete for its count, so the filters stay even.',
}

// Words of each policy after a failed target.
const FAILURE_LABELS: Readonly<Record<SequencerPolicies['onTargetFailure'], string>> = { nextTarget: 'Go to the next target', endNight: 'End the night' }

// Narrowest width of the editor's content, in CSS pixels, at which the blocks of a target are a table; narrower, each
// block is one line that opens its form.
const BLOCK_TABLE_WIDTH = 780

// Block or target the editor is asked to show, such as the one a problem of a validation is about; at tells apart two
// asks of the same one (Unix milliseconds).
export interface PlanEditorFocus {
	readonly targetId: string
	readonly blockId?: string
	readonly at: number
}

interface PlanEditorProps {
	// Draft of the plan.
	readonly plan: SequencerPlan
	// Receives the draft changed.
	readonly onChange: (plan: SequencerPlan) => void
	// Windows of the targets tonight at the active site, when known.
	readonly windows?: SequencerNightWindows
	// Slot names of the setup's wheel, which the filters of the blocks are chosen among; absent when they are not known.
	readonly filters?: readonly string[]
	// Target, and block of it, to show; absent for the editor's own choice.
	readonly focus?: PlanEditorFocus
	// Name of the active profile, whose forms Copy from profile reads.
	readonly profileName: string
	// Fills the settings from the forms of the active profile.
	readonly onCopySettings: () => void
}

// Editor of a plan.
export function PlanEditor({ plan, onChange, windows, filters, focus, profileName, onCopySettings }: PlanEditorProps) {
	const [selected, setSelected] = useState<string | undefined>(plan.targets[0]?.id)
	const target = plan.targets.find((each) => each.id === selected) ?? plan.targets[0]
	const detailRef = useRef<HTMLDivElement>(null)
	const [frame, width] = useFrameWidth()
	const { start, end, triggers, policies } = plan
	const autoFocus = triggers.autoFocus

	// Shows the target asked for, opening its section and scrolling its detail into view.
	useEffect(() => {
		if (!focus) return
		setSectionOpen(collapsibleSections, 'sequencer.targets', true)
		setSelected(focus.targetId)
		requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
	}, [focus?.at])

	return (
		<div ref={frame} className="flex min-h-0 flex-1 flex-col overflow-auto">
			<CollapsibleSection id="sequencer.plan" title="Plan" heading="h2" summary={plan.name}>
				<TextInput label="Name" value={plan.name} onChange={(e) => onChange({ ...plan, name: e.currentTarget.value })} />
				<TextInput label="Notes" value={plan.notes ?? ''} onChange={(e) => onChange({ ...plan, notes: e.currentTarget.value || undefined })} />
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.start" title="Start" heading="h2">
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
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
				<div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-1">
					<Checkbox label="Cool the camera" checked={start.cool} onChange={(cool) => onChange({ ...plan, start: { ...start, cool } })} />
					<Checkbox label="Open the dome or roof" checked={start.openDome} onChange={(openDome) => onChange({ ...plan, start: { ...start, openDome } })} />
					<Checkbox label="Unpark the mount" checked={start.unpark} onChange={(unpark) => onChange({ ...plan, start: { ...start, unpark } })} />
					<Checkbox label="Dome slaving" checked={start.domeSlaving} onChange={(domeSlaving) => onChange({ ...plan, start: { ...start, domeSlaving } })} />
					<Checkbox label="Open the cover" checked={start.openCover} onChange={(openCover) => onChange({ ...plan, start: { ...start, openCover } })} />
					<Checkbox label="Temperature compensation" checked={start.temperatureCompensation} onChange={(temperatureCompensation) => onChange({ ...plan, start: { ...start, temperatureCompensation } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.targets" title="Targets" heading="h2" summary={`${plan.targets.filter((each) => each.enabled).length} of ${plan.targets.length} enabled`}>
				<TargetList plan={plan} selected={target?.id} onSelect={setSelected} onChange={onChange} windows={windows} />
				{target && (
					<div ref={detailRef} className="scroll-mt-2">
						<TargetDetail key={target.id} target={target} onChange={(patch) => onChange(updateTarget(plan, target.id, patch))} plan={plan} onPlanChange={onChange} filters={filters} highlight={focus?.targetId === target.id ? focus.blockId : undefined} table={width >= BLOCK_TABLE_WIDTH} />
					</div>
				)}
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.end" title="End" heading="h2">
				<div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-1">
					<Checkbox label="Park the mount" checked={end.park} onChange={(park) => onChange({ ...plan, end: { ...end, park } })} />
					<Checkbox label="Close the dome or roof" checked={end.closeDome} onChange={(closeDome) => onChange({ ...plan, end: { ...end, closeDome } })} />
					<Checkbox label="Matched flats" title="Takes flats with the filters, binning, and settings of the lights of the run, after closing the dome" checked={end.matchedFlats} onChange={(matchedFlats) => onChange({ ...plan, end: { ...end, matchedFlats } })} />
					<Checkbox label="Close the cover" checked={end.closeCover} onChange={(closeCover) => onChange({ ...plan, end: { ...end, closeCover } })} />
					<Checkbox label="Warm the camera" checked={end.warm} onChange={(warm) => onChange({ ...plan, end: { ...end, warm } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.triggers" title="Triggers" heading="h2">
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<NumberField label="Auto Focus every" suffix="frames" placeholder="Never" integer value={autoFocus.afterFrames} min={1} max={1000} onChange={(afterFrames) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFrames } } })} />
					<NumberField label="Auto Focus after" suffix="min" placeholder="Never" integer value={autoFocus.afterMinutes} min={1} max={600} onChange={(afterMinutes) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterMinutes } } })} />
					<NumberField label="Auto Focus at a drift of" suffix="°C" placeholder="Never" value={autoFocus.afterTemperatureDelta} min={0.1} max={20} step={0.1} onChange={(afterTemperatureDelta) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterTemperatureDelta } } })} />
				</div>
				<div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-x-4 gap-y-1">
					<Checkbox label="Auto Focus after the flip" title="After a meridian flip that did not refocus itself" checked={autoFocus.afterFlip} onChange={(afterFlip) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, afterFlip } } })} />
					<Checkbox label="Auto Focus on first use of each filter" checked={autoFocus.firstUseOfEachFilter} title="Used only when the setup has no focus offsets" onChange={(firstUseOfEachFilter) => onChange({ ...plan, triggers: { ...triggers, autoFocus: { ...autoFocus, firstUseOfEachFilter } } })} />
					<Checkbox label="Meridian flip" checked={triggers.meridianFlip} onChange={(meridianFlip) => onChange({ ...plan, triggers: { ...triggers, meridianFlip } })} />
					<Checkbox label="Restore guiding" title="Starts guiding again when the guide star is lost" checked={triggers.restoreGuiding} onChange={(restoreGuiding) => onChange({ ...plan, triggers: { ...triggers, restoreGuiding } })} />
					<Checkbox label="Dither" title="Dithers between light frames, as the Settings section says" checked={triggers.dither} onChange={(dither) => onChange({ ...plan, triggers: { ...triggers, dither } })} />
				</div>
			</CollapsibleSection>

			<CollapsibleSection id="sequencer.policies" title="Policies" heading="h2">
				<Select label="When a target fails" options={['nextTarget', 'endNight'] as const} value={policies.onTargetFailure} format={(value) => FAILURE_LABELS[value]} onChange={(onTargetFailure) => onChange({ ...plan, policies: { ...policies, onTargetFailure } })} />
				<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
					<NumberInput label="Attempts per step" value={policies.stepAttempts} min={1} max={5} onChange={(stepAttempts) => onChange({ ...plan, policies: { ...policies, stepAttempts } })} />
					<NumberInput label="Wait for a lost device" suffix="min" value={policies.deviceLossWaitMinutes} min={0} max={60} onChange={(deviceLossWaitMinutes) => onChange({ ...plan, policies: { ...policies, deviceLossWaitMinutes } })} />
				</div>
			</CollapsibleSection>

			<SettingsSection plan={plan} onChange={onChange} profileName={profileName} onCopySettings={onCopySettings} />
		</div>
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
	if (!event.altKey) return undefined
	if (event.key === 'ArrowUp') return index - 1
	if (event.key === 'ArrowDown') return index + 1
	return undefined
}

interface TargetListProps {
	readonly plan: SequencerPlan
	readonly selected?: string
	readonly onSelect: (targetId: string) => void
	readonly onChange: (plan: SequencerPlan) => void
	readonly windows?: SequencerNightWindows
}

// Targets of a plan in order, each with its enabled switch, its window tonight in words and as a bar of the night, the
// exposure it asks, in the warning tone when it is longer than its window, and its menu (move, duplicate, delete).
// Reordered by dragging, by Alt+Arrow on a focused row, or from its menu.
function TargetList({ plan, selected, onSelect, onChange, windows }: TargetListProps) {
	const [dragged, setDragged] = useState<number>()
	const [menu, setMenu] = useState<RowMenu>()
	const zone = useActiveTimeZone()
	const index = menu ? plan.targets.findIndex((each) => each.id === menu.id) : -1
	const subject = plan.targets[index]

	function move(from: number, to: number) {
		onChange({ ...plan, targets: moveItem(plan.targets, from, to) })
	}

	function drop(event: DragEvent, to: number) {
		event.preventDefault()
		if (dragged !== undefined) move(dragged, to)
		setDragged(undefined)
	}

	function add() {
		const target = newTarget(`Target ${plan.targets.length + 1}`)
		onChange(insertTarget(plan, target))
		onSelect(target.id)
	}

	const items: ContextMenuItem[] = subject
		? [
				{ label: 'Move up', onSelect: () => move(index, index - 1), disabledReason: index === 0 ? 'It is the first target' : undefined },
				{ label: 'Move down', onSelect: () => move(index, index + 1), disabledReason: index === plan.targets.length - 1 ? 'It is the last target' : undefined },
				{ label: 'Duplicate', onSelect: () => onChange(insertTarget(plan, duplicateTarget(subject), subject.id)) },
				{ label: 'Delete', onSelect: () => onChange(removeTarget(plan, subject.id)) },
			]
		: []

	return (
		<div className="flex flex-col gap-1">
			{plan.targets.map((target, at) => {
				const night = windows?.targets.find((each) => each.targetId === target.id)
				const planned = plannedSecondsOf(target)
				const long = night?.window !== undefined && planned * 1000 > night.window.end - night.window.start
				return (
					<div
						key={target.id}
						draggable
						onDragStart={() => setDragged(at)}
						onDragOver={(e) => e.preventDefault()}
						onDrop={(e) => drop(e, at)}
						onKeyDown={(e) => {
							const to = reorderKey(e, at)
							if (to === undefined || to < 0 || to >= plan.targets.length) return
							e.preventDefault()
							move(at, to)
						}}
						className={cn('flex items-center gap-2 rounded px-2 py-1', target.id === selected ? 'bg-base-200' : 'hover:bg-base-100')}
					>
						<span className="flex cursor-grab text-ink-300" title="Drag, or press Alt+↑ or Alt+↓, to reorder">
							<Icon name="grip" className="size-4" />
						</span>
						<Checkbox label={`Enable ${target.name}`} hideLabel checked={target.enabled} onChange={(enabled) => onChange(updateTarget(plan, target.id, { enabled }))} />
						<button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col items-start border-0 bg-transparent p-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => onSelect(target.id)}>
							<span className="max-w-full truncate text-ink-100">{target.name}</span>
							<span className="max-w-full truncate text-xs leading-4 text-ink-300 tabular-nums">
								{!windows ? (
									`${formatDuration(planned)} of exposure`
								) : !night?.window ? (
									<span className={TONE_TEXT.warning}>No window tonight</span>
								) : (
									<>
										{formatSpan(night.window.start, night.window.end, zone)} · <span className={long ? TONE_TEXT.warning : undefined}>{long ? `needs ${formatDuration(planned)}, longer than its window` : `${formatDuration(planned)} of exposure`}</span>
									</>
								)}
							</span>
						</button>
						{windows && night?.window && <WindowBar windows={windows} start={night.window.start} end={night.window.end} />}
						<IconButton icon="more" label={`Actions of ${target.name}`} onClick={(e) => setMenu({ id: target.id, at: menuPoint(e) })} />
					</div>
				)
			})}
			<div>
				<Button variant="secondary" onClick={add}>
					Add target
				</Button>
			</div>
			<ContextMenu at={menu?.at} title={subject?.name} items={items} onClose={() => setMenu(undefined)} />
		</div>
	)
}

interface WindowBarProps {
	readonly windows: SequencerNightWindows
	// Window of the target, Unix milliseconds.
	readonly start: number
	readonly end: number
}

// Bar of the window of a target within the night, the night as its track.
function WindowBar({ windows, start, end }: WindowBarProps) {
	const span = windows.end - windows.start
	const left = ((start - windows.start) / span) * 100
	const width = ((end - start) / span) * 100

	return (
		<span className="relative h-1.5 w-20 flex-none rounded bg-base-300 max-sm:hidden">
			<span className="absolute inset-y-0 rounded bg-ink-200" style={{ left: `${left}%`, width: `${Math.max(1, width)}%` }} />
		</span>
	)
}

interface TargetDetailProps {
	readonly target: SequencerTarget
	readonly onChange: (patch: Partial<SequencerTarget>) => void
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
	readonly filters?: readonly string[]
	// Block to show marked, such as the one a problem is about.
	readonly highlight?: string
	// Whether the blocks are a table rather than one line each.
	readonly table: boolean
}

// Detail of a target: its name and coordinates, typed or picked from the sky catalog, its position angle, its window, its
// arrival steps, its order mode with what it does, and its blocks.
function TargetDetail({ target, onChange, plan, onPlanChange, filters, highlight, table }: TargetDetailProps) {
	const { window, onArrival } = target

	return (
		<div className="flex flex-col gap-2 border-t border-line-100 pt-2">
			<TextInput label="Name" value={target.name} onChange={(e) => onChange({ name: e.currentTarget.value })} />
			<CenterSearch onPick={(center, name) => onChange({ name, rightAscension: center.rightAscension, declination: center.declination })} />
			<div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
				<AngleInput label="RA (J2000)" value={target.rightAscension} hours onChange={(rightAscension) => onChange({ rightAscension })} />
				<AngleInput label="Dec (J2000)" value={target.declination} onChange={(declination) => onChange({ declination })} />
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
					label="Sun below"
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
			<div className="flex flex-wrap gap-x-4 gap-y-1">
				<Checkbox label="Use horizon" title="Keeps the target above the horizon profile of the site" checked={window.horizon} onChange={(horizon) => onChange({ window: { ...window, horizon } })} />
				<Checkbox label="Center on arrival" checked={onArrival.center} onChange={(center) => onChange({ onArrival: { ...onArrival, center } })} />
				<Checkbox label="Start guiding on arrival" checked={onArrival.startGuiding} onChange={(startGuiding) => onChange({ onArrival: { ...onArrival, startGuiding } })} />
				<Checkbox label="Auto Focus on arrival" checked={onArrival.autoFocus} onChange={(autoFocus) => onChange({ onArrival: { ...onArrival, autoFocus } })} />
			</div>
			<div className="flex flex-col gap-1">
				<Select label="Order mode" options={['sequential', 'roundRobin', 'balanced'] as const} value={target.ordering} format={(value) => ORDERING_LABELS[value]} onChange={(ordering) => onChange({ ordering })} />
				<Notice>{ORDERING_TEXT[target.ordering]}</Notice>
			</div>
			<BlockList target={target} plan={plan} onPlanChange={onPlanChange} filters={filters} highlight={highlight} table={table} />
		</div>
	)
}

interface BlockListProps {
	readonly target: SequencerTarget
	readonly plan: SequencerPlan
	readonly onPlanChange: (plan: SequencerPlan) => void
	readonly filters?: readonly string[]
	readonly highlight?: string
	readonly table: boolean
}

// Columns of the table of the blocks; the numbers aligned to the end, the less common settings explained by a tooltip.
const BLOCK_COLUMNS = [
	{ key: 'enabled', label: '', className: 'w-10' },
	{ key: 'filter', label: 'Filter', className: 'w-36' },
	{ key: 'exposure', label: 'Exposure', numeric: true, className: 'w-28' },
	{ key: 'count', label: 'Count', numeric: true, className: 'w-24' },
	{ key: 'binning', label: 'Bin', numeric: true, className: 'w-18' },
	{ key: 'gain', label: <span title="Empty leaves the camera's gain">Gain</span>, numeric: true, className: 'w-24' },
	{ key: 'offset', label: <span title="Empty leaves the camera's offset">Offset</span>, numeric: true, className: 'w-24' },
	{ key: 'readout', label: <span title="Readout mode of the camera; empty leaves the camera's">Readout</span>, className: 'w-28' },
	{ key: 'batch', label: <span title="Frames taken per turn in Round-robin and Balanced; Sequential ignores it">Batch</span>, numeric: true, className: 'w-20' },
	{ key: 'time', label: 'Time', numeric: true, className: 'w-24' },
	{ key: 'menu', label: '', className: 'w-10' },
] as const

// Blocks of a target, each with its enabled switch, filter, exposure, count, binning, gain, offset, readout mode, batch,
// the exposure time it takes in all, and its menu (move, duplicate, delete): a table, or one line each that opens its form.
// It shows no progress.
function BlockList({ target, plan, onPlanChange, filters, highlight, table }: BlockListProps) {
	const [menu, setMenu] = useState<RowMenu>()
	const [open, setOpen] = useState<string>()
	const change = (block: SequencerBlock, patch: Partial<SequencerBlock>) => onPlanChange(updateBlock(plan, target.id, block.id, patch))
	const index = menu ? target.blocks.findIndex((each) => each.id === menu.id) : -1
	const subject = target.blocks[index]
	const move = (from: number, to: number) => to >= 0 && to < target.blocks.length && onPlanChange(moveBlock(plan, target.id, from, to))
	// Opens the form of a block a problem is about.
	useEffect(() => {
		if (highlight !== undefined) setOpen(highlight)
	}, [highlight])

	const items: ContextMenuItem[] = subject
		? [
				{ label: 'Move up', onSelect: () => void move(index, index - 1), disabledReason: index === 0 ? 'It is the first block' : undefined },
				{ label: 'Move down', onSelect: () => void move(index, index + 1), disabledReason: index === target.blocks.length - 1 ? 'It is the last block' : undefined },
				{ label: 'Duplicate', onSelect: () => onPlanChange(insertBlock(plan, target.id, duplicateBlock(subject), subject.id)) },
				{ label: 'Delete', onSelect: () => onPlanChange(removeBlock(plan, target.id, subject.id)) },
			]
		: []

	// Moves a block with Alt+Arrow pressed inside its row.
	const reorder = (event: KeyboardEvent, at: number) => {
		const to = reorderKey(event, at)
		if (to === undefined) return
		event.preventDefault()
		move(at, to)
	}

	const menuButton = (block: SequencerBlock, at: number) => <IconButton icon="more" label={`Actions of block ${at + 1}`} onClick={(e) => setMenu({ id: block.id, at: menuPoint(e) })} />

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
						<Table columns={BLOCK_COLUMNS} className="shrink-0">
							{target.blocks.map((block, at) => (
								<Row key={block.id} selected={block.id === highlight}>
									<Cell>
										<Checkbox label={`Enable block ${at + 1}`} hideLabel checked={block.enabled} onChange={(enabled) => change(block, { enabled })} />
									</Cell>
									<Cell>
										<FilterField block={block} filters={filters} onChange={(filter) => change(block, { filter })} />
									</Cell>
									<Cell>
										<NumberField label="" suffix="s" required value={block.exposure} min={0.001} max={36000} onChange={(exposure) => exposure !== undefined && change(block, { exposure })} />
									</Cell>
									<Cell>
										<NumberField label="" required integer value={block.count} min={1} max={10000} onChange={(count) => count !== undefined && change(block, { count })} />
									</Cell>
									<Cell>
										<NumberField label="" required integer value={block.binning} min={1} max={16} onChange={(binning) => binning !== undefined && change(block, { binning })} />
									</Cell>
									<Cell>
										<NumberField label="" placeholder="Camera" value={block.gain} min={0} max={100000} onChange={(gain) => change(block, { gain })} />
									</Cell>
									<Cell>
										<NumberField label="" placeholder="Camera" value={block.offset} min={0} max={100000} onChange={(offset) => change(block, { offset })} />
									</Cell>
									<Cell>
										<TextInput placeholder="Camera" value={block.readoutMode ?? ''} clearable={false} className="min-w-0" onChange={(e) => change(block, { readoutMode: e.currentTarget.value === '' ? undefined : e.currentTarget.value })} />
									</Cell>
									<Cell>
										<NumberField label="" required integer value={block.batch} min={1} max={1000} onChange={(batch) => batch !== undefined && change(block, { batch })} />
									</Cell>
									<Cell numeric className={block.enabled ? 'whitespace-nowrap text-ink-200' : 'whitespace-nowrap text-ink-300'}>
										{formatDuration(block.count * block.exposure)}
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
										<span className="min-w-0 text-pretty">{blockSentence(block)}</span>
									</button>
									{menuButton(block, at)}
								</div>
								{open === block.id && (
									<div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2 pb-2 pl-6">
										<FilterField label="Filter" block={block} filters={filters} onChange={(filter) => change(block, { filter })} />
										<NumberField label="Exposure" suffix="s" required value={block.exposure} min={0.001} max={36000} onChange={(exposure) => exposure !== undefined && change(block, { exposure })} />
										<NumberField label="Count" required integer value={block.count} min={1} max={10000} onChange={(count) => count !== undefined && change(block, { count })} />
										<NumberField label="Bin" required integer value={block.binning} min={1} max={16} onChange={(binning) => binning !== undefined && change(block, { binning })} />
										<NumberField label="Gain" placeholder="Camera" value={block.gain} min={0} max={100000} onChange={(gain) => change(block, { gain })} />
										<NumberField label="Offset" placeholder="Camera" value={block.offset} min={0} max={100000} onChange={(offset) => change(block, { offset })} />
										<TextInput label="Readout" placeholder="Camera" value={block.readoutMode ?? ''} clearable={false} className="min-w-0" onChange={(e) => change(block, { readoutMode: e.currentTarget.value === '' ? undefined : e.currentTarget.value })} />
										<NumberField label="Batch" title="Frames taken per turn in Round-robin and Balanced; Sequential ignores it" required integer value={block.batch} min={1} max={1000} onChange={(batch) => batch !== undefined && change(block, { batch })} />
									</div>
								)}
							</li>
						))}
					</ul>
				))}
			<div>
				<Button variant="secondary" onClick={() => onPlanChange(insertBlock(plan, target.id, newBlock(target.blocks.at(-1)?.filter)))}>
					Add block
				</Button>
			</div>
			<ContextMenu at={menu?.at} title={subject ? blockSentence(subject) : undefined} items={items} onClose={() => setMenu(undefined)} />
		</div>
	)
}

// Returns a block in one line: "10 × 300 s · Hα · bin 1 · 50 min", with the gain, offset, and readout mode when set.
function blockSentence(block: SequencerBlock) {
	const parts = [`${block.count} × ${block.exposure} s`, block.filter ?? 'No filter', `bin ${block.binning}`]
	if (block.gain !== undefined) parts.push(`gain ${block.gain}`)
	if (block.offset !== undefined) parts.push(`offset ${block.offset}`)
	if (block.readoutMode) parts.push(block.readoutMode)
	parts.push(formatDuration(block.count * block.exposure))
	return parts.join(' · ')
}

interface FilterFieldProps {
	readonly label?: string
	readonly block: SequencerBlock
	// Slot names of the setup's wheel; absent when they are not known, which leaves the name typed.
	readonly filters?: readonly string[]
	readonly onChange: (filter: string | undefined) => void
}

// Filter of a block: one of the slot names of the setup's wheel, or none; the name typed while the names are not known. A
// name the wheel does not have stays among the choices, so it shows as it is until another is chosen.
function FilterField({ label, block, filters, onChange }: FilterFieldProps) {
	if (!filters) return <TextInput label={label} placeholder="No filter" value={block.filter ?? ''} clearable={false} className="min-w-0" onChange={(e) => onChange(e.currentTarget.value === '' ? undefined : e.currentTarget.value)} />
	const missing = block.filter !== undefined && !filters.includes(block.filter)
	const options = ['', ...(missing ? [block.filter] : []), ...filters]
	return <Select label={label} options={options} value={block.filter ?? ''} format={(value) => (value === '' ? 'No filter' : value === block.filter && missing ? `${value} (not on the wheel)` : value)} onChange={(value) => onChange(value === '' ? undefined : value)} className="min-w-0" />
}

interface SettingsSectionProps {
	readonly plan: SequencerPlan
	readonly onChange: (plan: SequencerPlan) => void
	readonly profileName: string
	readonly onCopySettings: () => void
}

// Settings of the tools of a plan: copied once from the forms of the active profile, then the plan's own, the fields a
// night most often changes editable here. Copying them again asks first, since it replaces every one.
function SettingsSection({ plan, onChange, profileName, onCopySettings }: SettingsSectionProps) {
	const { settings } = plan
	const { capture, autoFocus, centering, guiding, dither, flip, cooling, warming } = settings
	const set = (patch: Partial<SequencerPlan['settings']>) => onChange({ ...plan, settings: { ...settings, ...patch } })

	return (
		<CollapsibleSection
			id="sequencer.settings"
			title="Settings"
			heading="h2"
			defaultOpen={false}
			actions={
				<ConfirmButton title={`Replace the settings with those of ${profileName}?`} message="Every setting of the tools of the plan is copied again from the forms of the profile; the edits made here are lost." confirmLabel="Replace" onConfirm={onCopySettings}>
					Copy from profile
				</ConfirmButton>
			}
		>
			<TextInput label="Capture directory" value={capture.directory ?? ''} onChange={(e) => set({ capture: { ...capture, directory: e.currentTarget.value || undefined } })} />
			<TextInput label="File name template" value={capture.filenameTemplate ?? ''} onChange={(e) => set({ capture: { ...capture, filenameTemplate: e.currentTarget.value || undefined } })} />
			<Checkbox label="Measure frames" checked={capture.measure} onChange={(measure) => set({ capture: { ...capture, measure } })} />
			<div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
				<NumberInput label="Auto Focus exposure" suffix="s" value={autoFocus.capture.exposureTime} min={0.001} max={600} onChange={(exposureTime) => set({ autoFocus: { ...autoFocus, capture: { ...autoFocus.capture, exposureTime } } })} />
				<NumberInput label="Step size" suffix="steps" value={autoFocus.stepSize} min={1} max={100000} onChange={(stepSize) => set({ autoFocus: { ...autoFocus, stepSize } })} />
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
				<Checkbox label="Auto Focus inside the flip" title="The Meridian Flip Executor focuses after the flip, before the frames go on" checked={flip.autofocusAfterFlip} onChange={(autofocusAfterFlip) => set({ flip: { ...flip, autofocusAfterFlip } })} />
				<Checkbox
					label="Go on after an inferred flip"
					title="A flip the mount did not confirm, only inferred from its pier side or a plate solve, lets the frames go on by themselves; off, the run waits for the operator"
					checked={flip.allowInferredAutoResume}
					onChange={(allowInferredAutoResume) => set({ flip: { ...flip, allowInferredAutoResume } })}
				/>
			</div>
			<Notice>
				Dithers {dither.method === 'guided' ? 'through guiding' : `by moving the mount (${dither.movement})`}; flats for {settings.flats.filters.length === 0 ? 'no filter' : settings.flats.filters.map((filter) => filter.filter).join(', ')}.
			</Notice>
		</CollapsibleSection>
	)
}

interface NumberFieldProps {
	// Label above the field; empty or absent for a field named by its column.
	readonly label?: string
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
	// Whether the value cannot be absent: an empty field changes nothing, and shows the value again once left.
	readonly required?: boolean
	// Tooltip of the field.
	readonly title?: string
	readonly onChange: (value: number | undefined) => void
}

// Compact number field without steppers, right-aligned in tabular figures, applied as it is typed, clamped to its range;
// an empty field absents the value unless it is required.
function NumberField({ label, value, min, max, step, suffix, placeholder, integer = false, required = false, title, onChange }: NumberFieldProps) {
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
		if (input.trim() === '') return required ? undefined : onChange(undefined)
		const parsed = Number(input)
		if (Number.isFinite(parsed)) onChange(Math.min(max, Math.max(min, integer ? Math.round(parsed) : parsed)))
	}

	return <TextInput label={label || undefined} title={title} inputMode="decimal" step={step} suffix={suffix} placeholder={placeholder} clearable={false} value={text} className="min-w-0" style={{ textAlign: 'right' }} onBlur={() => setText(shown(value))} onChange={(e) => commit(e.currentTarget.value)} />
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
