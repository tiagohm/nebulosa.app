import type { FilterFocusOffsets, FocusOffsetCalibrationResult } from 'api'
import { activeProfile, activeSetup, nestedObject, type ProfileState } from '../profile/profile'
import type { FocusOffsetEntry, Profile, ProfileSettings } from '../profile/schema'
import { setupDarkSlot } from './darkfilter'
import { type DeviceView, deviceState, roleDevice } from './equipment'
import { filterSlotName, sameFilterName, type WheelSlots } from './filterslots'

// Focus offsets of the Equipment Setup: the focuser displacement, in steps of the setup's Focuser, that keeps the image in
// focus through each filter of the setup's Filter Wheel, kept in the profile by the equipment of the wheel and of the
// focuser, and slot, so they follow the devices whatever connection reaches them. Only differences matter, and a slot without an offset is unknown, never zero. Each entry keeps the name of the
// slot it was entered for, so an offset whose slot the wheel names otherwise now is stale and unknown until entered again
// or kept for the new name. The dark filter of the Equipment Setup (darkfilter.ts) never has an offset: nothing can be
// focused through an opaque blank, so a change to or from it leaves the focuser, and an offset saved for its slot before it
// was designated is kept hidden until the designation is cleared. The tab only resolves the offsets of each slot from the
// wheel it sees (focusOffsetSnapshot) and sends them with a filter change; the server computes and applies the
// displacement.

// Offsets of one wheel and focuser, by 0-based slot as a string.
export type FocusOffsetTable = Readonly<Record<string, FocusOffsetEntry>>

// One row of the offsets of a wheel, for the Equipment Setup.
export interface FocusOffsetRow {
	// Slot, 0-based.
	readonly slot: number
	// Name the wheel reports for the slot, or the stored one while the wheel does not report it.
	readonly name: string
	// Saved entry; absent when the slot has no offset.
	readonly entry?: FocusOffsetEntry
	// Whether the entry was entered for another name than the one the wheel reports now.
	readonly stale: boolean
	// Whether the slot is the dark filter of the Equipment Setup, which has no offset whatever is saved.
	readonly dark: boolean
}

// Empty table.
const EMPTY_TABLE: FocusOffsetTable = {}

// Returns the table of the equipment of a wheel and of a focuser in settings; empty when none was entered.
export function focusOffsetTable(settings: Pick<ProfileSettings, 'focusOffsets'>, wheelId: string | undefined, focuserId: string | undefined): FocusOffsetTable {
	if (wheelId === undefined || focuserId === undefined) return EMPTY_TABLE
	return settings.focusOffsets?.[wheelId]?.[focuserId] ?? EMPTY_TABLE
}

// Returns the table of the Filter Wheel and Focuser of the active setup of a profile; empty without either.
export function setupFocusOffsetTable(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): FocusOffsetTable {
	const setup = activeSetup(profile)
	return focusOffsetTable(profile.settings, setup.FILTER_WHEEL?.equipmentId, setup.FOCUSER?.equipmentId)
}

// Returns the rows of a table for the slots of a wheel, flagging dark, the dark slot (0-based) when one is designated;
// without a wheel (undefined while it does not report), the rows of the saved slots with their stored names, in slot order.
export function focusOffsetRows(table: FocusOffsetTable, wheel: WheelSlots | undefined, dark?: number): FocusOffsetRow[] {
	if (!wheel) {
		return Object.entries(table)
			.map(([key, entry]) => ({ slot: Number(key), name: entry.name, entry, stale: false, dark: Number(key) === dark }))
			.toSorted((a, b) => a.slot - b.slot)
	}

	return Array.from({ length: wheel.count }, (_, slot) => {
		const name = filterSlotName(wheel, slot)
		const entry = table[slot]
		return { slot, name, entry, stale: entry !== undefined && !sameFilterName(entry.name, name), dark: slot === dark }
	})
}

// Returns the offset of each slot of a wheel in steps, by 0-based slot, as a filter change sends it: the saved offset when
// the wheel names the slot as when it was entered, else null; always null for dark, the dark slot (0-based).
export function focusOffsetSnapshot(table: FocusOffsetTable, wheel: WheelSlots, dark?: number): (number | null)[] {
	return focusOffsetRows(table, wheel, dark).map((row) => (row.entry && !row.stale && !row.dark ? row.entry.offset : null))
}

// Whether a table has an offset usable with a wheel, the dark slot (0-based) dark excluded.
export function hasFocusOffsets(table: FocusOffsetTable, wheel: WheelSlots | undefined, dark?: number): boolean {
	return wheel !== undefined && focusOffsetSnapshot(table, wheel, dark).some((offset) => offset !== null)
}

// Returns the displacement in steps keeping focus from slot from to slot to (0-based), or undefined when either has no
// offset; the server computes it again from the slot it reads.
export function focusOffsetDelta(offsets: readonly (number | null)[], from: number, to: number): number | undefined {
	const a = offsets[from]
	const b = offsets[to]
	return a === null || a === undefined || b === null || b === undefined ? undefined : Math.round(b - a)
}

// Returns what a filter change from slot from to slot to does to the focuser, for people: the displacement, or why the
// focuser stays. dark is the dark slot (0-based), which never has an offset: a change to it leaves the focuser as a matter
// of course, and a change from it leaves the focuser at the focus of the filter in place before the dark filter.
export function focusOffsetPreview(offsets: readonly (number | null)[], wheel: Pick<WheelSlots, 'names'>, from: number, to: number, dark?: number): string {
	if (from === to) return 'The focuser does not move.'
	if (to === dark) return 'The focuser stays: dark filter.'
	if (from === dark) return 'The focuser stays: the dark filter has no focus offset. The focus is still the one of the filter you focused in.'
	const delta = focusOffsetDelta(offsets, from, to)
	if (delta === undefined) return `The focuser does not move: no focus offset for ${filterSlotName(wheel, offsets[to] === null || offsets[to] === undefined ? to : from)}.`
	if (delta === 0) return 'The focuser does not move: both filters have the same offset.'
	return `The focuser moves ${delta > 0 ? '+' : '−'}${Math.abs(delta)} steps.`
}

// Returns the focus offsets a filter change of the active setup sends, the focuser named on server (the id of the open
// connection of the profile's saved connection) by the device of the Focuser among the devices of runtime, or undefined
// without a server, a Focuser present, or an offset for the wheel it reports. The dark filter of the setup has none.
export function setupFocusOffsets(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>, wheel: WheelSlots | undefined, server: string | undefined, runtime: Pick<DeviceView, 'devices'> = deviceState): FilterFocusOffsets | undefined {
	const setup = activeSetup(profile)
	const focuser = roleDevice(setup, 'FOCUSER', runtime)
	if (!server || !focuser || !wheel) return undefined
	const table = setupFocusOffsetTable(profile)
	const dark = setupDarkSlot(profile, wheel)
	if (!hasFocusOffsets(table, wheel, dark)) return undefined
	return { focuser: { connectionId: server, deviceId: focuser.id }, offsets: focusOffsetSnapshot(table, wheel, dark) }
}

// Returns the offsets of a table re-expressed so the slot reference reads 0, for display only; undefined when the
// reference has no offset.
export function relativeOffset(table: FocusOffsetTable, reference: number, slot: number): number | undefined {
	const base = table[reference]
	const entry = table[slot]
	return base && entry ? entry.offset - base.offset : undefined
}

// Returns the table of the active setup to edit, created when absent; undefined without a Filter Wheel or a Focuser.
function editableTable(state: ProfileState): Record<string, FocusOffsetEntry> | undefined {
	const profile = activeProfile(state)
	const setup = activeSetup(profile)
	if (!setup.FILTER_WHEEL || !setup.FOCUSER) return undefined
	profile.settings.focusOffsets ??= {}
	return nestedObject(nestedObject(profile.settings.focusOffsets, setup.FILTER_WHEEL.equipmentId), setup.FOCUSER.equipmentId)
}

// Saves the offset of a slot (0-based) of the active setup for the slot name, in steps (rounded); undefined removes it.
// Ignored without a Filter Wheel and a Focuser.
export function setFocusOffset(state: ProfileState, slot: number, name: string, offset: number | undefined) {
	const table = editableTable(state)
	if (!table) return
	if (offset === undefined || !Number.isFinite(offset)) delete table[slot]
	else table[slot] = { name: name.trim(), offset: Math.round(offset) }
}

// Saves the offsets a calibration measured against reference (0-based slot) into the table of the active setup: the
// reference keeps its offset, or takes 0 when it has none, and each measured filter takes the reference's plus the
// median measured, so the offsets of the other filters keep their differences to the reference. names are the slot
// names the wheel reports.
export function saveCalibratedOffsets(state: ProfileState, reference: number, results: readonly Pick<FocusOffsetCalibrationResult, 'slot' | 'offset'>[], wheel: Pick<WheelSlots, 'names'>) {
	const table = editableTable(state)
	if (!table) return
	const known = table[reference]
	const base = known && sameFilterName(known.name, filterSlotName(wheel, reference)) ? known.offset : 0
	table[reference] = { name: filterSlotName(wheel, reference), offset: base }
	for (const { slot, offset } of results) if (offset !== undefined) table[slot] = { name: filterSlotName(wheel, slot), offset: base + offset }
}
