import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, deviceStateOf } from '../equipment-control/control'
import { profileState } from '../profile/profile'
import type { Profile } from '../profile/schema'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { setupDarkFilter, setupDarkSlot } from './darkfilter'
import { roleDevice } from './equipment'
import { type FocusOffsetRow, focusOffsetRows, relativeOffset, setFocusOffset, setupFocusOffsetTable } from './focusoffsets'
import { equipmentName, inventoryState } from './inventory'
import type { EquipmentSetup } from './roles'
import { useWatchedDevices } from './useEquipment'

// Focus offsets relation of the Equipment Setup: one row per slot of the setup's Filter Wheel with its offset in steps of
// the setup's Focuser, entered by hand or saved by the calibration of Auto Focus. Slots and names come from the wheel while
// it reports them; otherwise the saved rows are shown read-only with the names they were entered for. A slot without an
// offset is added explicitly, from 0, and a row whose slot the wheel now names otherwise is flagged until it is cleared or
// kept for the new name. The dark filter of the setup has no offset and no field: an offset saved for its slot before it
// was designated stays hidden, and returns when the designation is cleared. The offsets can be shown relative to one
// filter, for reading only: what is saved never depends on it.

// Select value showing the offsets as saved.
const AS_SAVED = ''

// Classes of a note of the relation.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-5 text-ink-300'

export interface FocusOffsetsRelationProps {
	// Active profile.
	readonly profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>
	// Active setup of the profile, with its Filter Wheel and Focuser assigned.
	readonly setup: Readonly<EquipmentSetup>
}

// Offsets of the filters of the setup's Filter Wheel in steps of its Focuser.
export function FocusOffsetsRelation({ profile, setup }: FocusOffsetsRelationProps) {
	const control = useSnapshot(controlRuntime)
	const { equipment } = useSnapshot(inventoryState)
	const [reference, setReference] = useState(AS_SAVED)
	const wheelDevice = roleDevice(setup, 'FILTER_WHEEL', useWatchedDevices())
	const wheelState = wheelDevice && deviceStateOf(control.states, 'wheel', wheelDevice.id)
	const wheel = wheelState?.connected && wheelState.count > 0 ? wheelState : undefined
	const table = setupFocusOffsetTable(profile)
	// While the wheel does not report its slots, the saved designation still marks its row.
	const dark = wheel ? setupDarkSlot(profile, wheel) : setupDarkFilter(profile)?.slot
	const rows = focusOffsetRows(table, wheel, dark)
	const editable = wheel !== undefined
	const referenceSlot = reference === AS_SAVED ? undefined : Number(reference)
	const references = [AS_SAVED, ...rows.filter((row) => row.entry && !row.stale && !row.dark).map((row) => String(row.slot))]
	const focuserName = setup.FOCUSER ? equipmentName(equipment, setup.FOCUSER.equipmentId) : 'the Focuser'

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-end justify-between gap-2">
				<p className="m-0 text-sm leading-5 text-ink-100">Steps of {focuserName}</p>
				<Select
					label="Show relative to"
					className="w-44"
					options={references.includes(reference) ? references : [AS_SAVED]}
					value={references.includes(reference) ? reference : AS_SAVED}
					format={(value) => (value === AS_SAVED ? 'As saved' : (rows.find((row) => row.slot === Number(value))?.name ?? value))}
					onChange={setReference}
				/>
			</div>
			{rows.length === 0 ? (
				<p className={NOTE_CLASS_NAME}>Connect the Filter Wheel to list its filters.</p>
			) : (
				<div className="grid grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,14rem)] items-center gap-x-3 gap-y-1.5 text-sm">
					{rows.map((row) => (
						<OffsetRow key={row.slot} row={row} editable={editable} shown={referenceSlot === undefined ? row.entry?.offset : relativeOffset(table, referenceSlot, row.slot)} relative={referenceSlot !== undefined} />
					))}
				</div>
			)}
			{!editable && rows.length > 0 && <p className={NOTE_CLASS_NAME}>Connect the Filter Wheel to edit the offsets of its filters.</p>}
			<p className={NOTE_CLASS_NAME}>
				A filter change in Equipment Control, the Flat Wizard, and Auto Focus through a focus filter moves the focuser by the difference of the offsets of the two filters; positive moves it to increasing positions. Only differences matter. A filter without an offset changes without moving the focuser. Auto
				Focus can measure the offsets.
			</p>
		</div>
	)
}

interface OffsetRowProps {
	// Row shown.
	readonly row: FocusOffsetRow
	// Whether the wheel reports its slots, so the row can be edited.
	readonly editable: boolean
	// Offset shown, in steps: the saved one, or relative to the chosen filter; undefined when unknown.
	readonly shown?: number
	// Whether the offsets are shown relative to a filter, which makes them read-only.
	readonly relative: boolean
}

// Slot number, filter name, and offset of one slot: a field while editable and shown as saved, the value otherwise; a slot
// without an offset adds one, and a stale one is cleared or kept for the new name. The dark filter has none.
function OffsetRow({ row: { slot, name, entry, stale, dark }, editable, shown, relative }: OffsetRowProps) {
	if (dark) {
		return (
			<>
				<span className="text-ink-300 tabular-nums">{slot + 1}</span>
				<span className="truncate text-ink-100" title={name}>
					{name}
				</span>
				<span className="truncate text-right text-ink-300" title="The dark filter has no focus offset">
					Dark filter, no offset
				</span>
			</>
		)
	}

	return (
		<>
			<span className="text-ink-300 tabular-nums">{slot + 1}</span>
			<span className="truncate text-ink-100" title={name}>
				{name}
			</span>
			<div className="flex min-w-0 items-center justify-end gap-1">
				{stale && entry ? (
					<>
						<span className="min-w-0 flex-1 truncate text-xs text-warning" title={`${entry.offset} steps, set for ${entry.name}`}>
							Set for {entry.name}
						</span>
						<Button variant="secondary" disabled={!editable} onClick={() => setFocusOffset(profileState, slot, name, entry.offset)}>
							Keep
						</Button>
						<IconButton icon="trash" label={`Clear the offset of ${name}`} disabled={!editable} onClick={() => setFocusOffset(profileState, slot, name, undefined)} />
					</>
				) : entry && editable && !relative ? (
					<>
						<NumberInput className="min-w-0 flex-1" value={entry.offset} step={1} suffix="steps" onChange={(offset) => setFocusOffset(profileState, slot, name, offset)} />
						<IconButton icon="trash" label={`Clear the offset of ${name}`} onClick={() => setFocusOffset(profileState, slot, name, undefined)} />
					</>
				) : entry ? (
					<span className="text-ink-100 tabular-nums">{shown === undefined ? 'No offset' : `${shown} steps`}</span>
				) : (
					<>
						<span className="text-ink-300">No offset</span>
						{editable && !relative && (
							<Button variant="secondary" title={`Enter the offset of ${name}, from 0`} onClick={() => setFocusOffset(profileState, slot, name, 0)}>
								Add
							</Button>
						)}
					</>
				)}
			</div>
		</>
	)
}
