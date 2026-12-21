import type { FilterFocusOffsets } from 'api'
import type { RoleAvailability } from '../equipment/availability'
import { filterSlotName, sameFilterName, type WheelSlots } from '../equipment/filterslots'
import { focusOffsetDelta } from '../equipment/focusoffsets'

// Filter of the Camera Acquisition form of the Main Camera: the form keeps the name of the filter chosen, as a plan of the
// Sequencer does, and nothing moves until a capture starts, which changes the wheel itself. Here the name is resolved to
// the slot the request sends, with why a capture cannot start with it. Absent, the capture leaves the wheel where it
// stands. The dark filter of the setup is never offered: light-blocked frames go through it by their own rule.

// Value of the select that leaves the wheel where it stands.
export const CURRENT_FILTER = ''

// Returns the filters a capture can be taken through, in slot order: the name of each slot of the wheel but dark, the dark
// slot (0-based), each name once, since a name resolves to the first slot that has it. Empty while the wheel reports no
// slots.
export function acquisitionFilterOptions(wheel: WheelSlots | undefined, dark?: number): string[] {
	const names: string[] = []
	if (!wheel) return names

	for (let slot = 0; slot < wheel.count; slot++) {
		const name = filterSlotName(wheel, slot)
		if (slot !== dark && !names.some((known) => sameFilterName(known, name))) names.push(name)
	}

	return names
}

// Returns the slot (0-based) of the filter named filter on a wheel, the first with that name, never dark, the dark slot;
// undefined when the wheel has no such filter.
export function acquisitionFilterSlot(wheel: WheelSlots, filter: string, dark?: number): number | undefined {
	for (let slot = 0; slot < wheel.count; slot++) if (slot !== dark && sameFilterName(filterSlotName(wheel, slot), filter)) return slot
	return undefined
}

// What resolveAcquisitionFilter reads.
export interface AcquisitionFilterInput {
	// Name of the filter the form keeps; absent leaves the wheel where it stands.
	readonly filter?: string
	// Slots the wheel reports; absent while it reports none.
	readonly wheel?: WheelSlots
	// Slot the wheel stands at, 0-based; absent while unknown.
	readonly position?: number
	// Usable dark slot of the setup, 0-based; absent without one.
	readonly dark?: number
	// Whether the wheel can be commanded now.
	readonly wheelAvailability: RoleAvailability
	// Focus offsets of the setup for the wheel; absent without a Focuser or an offset.
	readonly focus?: FilterFocusOffsets
	// Whether the Focuser of the setup can be commanded now; absent without one.
	readonly focuserAvailability?: RoleAvailability
}

// Filter a capture starts with: the slot it sends, or why it cannot start.
export interface AcquisitionFilter {
	// Slot the request names, 0-based, with the name the wheel reports for it; absent when the wheel is left alone or the
	// capture cannot start.
	readonly request?: { readonly slot: number; readonly name: string }
	// Why a capture cannot start with the filter of the form; absent when it can.
	readonly blocker?: string
}

// Resolves the filter of the form for the next capture: nothing when the form names none, else the slot of that name, or
// the first reason it cannot be changed to, in this order: the wheel is not ready, it has no filter of that name, or the
// focuser its focus offset moves is not ready. The focuser matters only when the change moves it, a known and non-zero
// offset from the filter in place; the server checks all of it again.
export function resolveAcquisitionFilter({ filter, wheel, position, dark, wheelAvailability, focus, focuserAvailability }: AcquisitionFilterInput): AcquisitionFilter {
	if (filter === undefined) return {}
	if (wheelAvailability.status !== 'ready') return { blocker: wheelAvailability.message }
	const slot = wheel && acquisitionFilterSlot(wheel, filter, dark)
	if (!wheel || slot === undefined) return { blocker: `Filter ${filter} is not on the wheel.` }
	const moves = focus !== undefined && position !== undefined && !!focusOffsetDelta(focus.offsets, position, slot)
	if (moves && focuserAvailability && focuserAvailability.status !== 'ready') return { blocker: focuserAvailability.message }
	return { request: { slot, name: filterSlotName(wheel, slot) } }
}
