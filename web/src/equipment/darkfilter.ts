import { activeProfile, activeSetup, nestedObject, type ProfileState } from '../profile/profile'
import type { DarkFilterEntry, Profile, ProfileSettings } from '../profile/schema'
import { filterSlotName, sameFilterName, type WheelSlots } from './filterslots'

// Dark filter of the Equipment Setup: the slot of the setup's Filter Wheel the operator designated as holding an opaque
// blank, kept in the profile by saved connection and wheel with the name the slot had. It is the operator's assertion,
// never inferred: a slot whose name says it is dark is only proposed. The light-blocked frames of the Main Camera (Camera
// Acquisition DARK and BIAS, the Dark Library Wizard) move the wheel there and back, and the slot never has a focus offset.
// A designation whose slot the wheel names otherwise now is stale and unusable until designated again or kept for the new
// name; while the wheel does not report its slots, the designation is shown with its stored name and cannot be used.

// Where the designation of a wheel stands: none designated; usable with the slots the wheel reports; stale, its slot named
// otherwise or gone; offline, the wheel reporting no slots.
export type DarkFilterStatus = 'none' | 'usable' | 'stale' | 'offline'

// Dark filter a light-blocked operation sends: the slot and the name the tab saw for it, which the server checks again.
export interface DarkFilterSlot {
	// Slot, 0-based.
	readonly slot: number
	// Name the wheel reports for the slot.
	readonly name: string
}

// Name of a filter that says its slot blocks the light: dark, opaque, blank, shutter, or block, in any case.
export const OPAQUE_FILTER_NAME = /\b(dark|opaque|blank|shutter|block(ed|er)?)\b/i

// Returns the designation of a wheel of a saved connection in settings, or undefined when none.
export function darkFilterEntry(settings: Pick<ProfileSettings, 'darkFilter'>, connectionId: string | undefined, wheelId: string | undefined): DarkFilterEntry | undefined {
	return connectionId && wheelId ? settings.darkFilter?.[connectionId]?.[wheelId] : undefined
}

// Returns the designation of the Filter Wheel of the active setup of a profile, or undefined without a wheel or a
// designation.
export function setupDarkFilter(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): DarkFilterEntry | undefined {
	return darkFilterEntry(profile.settings, profile.connectionId, activeSetup(profile).FILTER_WHEEL?.id)
}

// Returns where a designation stands with the slots a wheel reports (undefined while it reports none).
export function darkFilterStatus(entry: DarkFilterEntry | undefined, wheel: WheelSlots | undefined): DarkFilterStatus {
	if (!entry) return 'none'
	if (!wheel) return 'offline'
	return entry.slot < wheel.count && sameFilterName(entry.name, filterSlotName(wheel, entry.slot)) ? 'usable' : 'stale'
}

// Returns the dark filter a light-blocked operation sends, or undefined unless the designation is usable with the wheel.
export function darkFilterRequest(entry: DarkFilterEntry | undefined, wheel: WheelSlots | undefined): DarkFilterSlot | undefined {
	return entry && wheel && darkFilterStatus(entry, wheel) === 'usable' ? { slot: entry.slot, name: filterSlotName(wheel, entry.slot) } : undefined
}

// Returns the usable dark slot of the active setup of a profile with the slots its wheel reports, 0-based, or undefined.
export function setupDarkSlot(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>, wheel: WheelSlots | undefined): number | undefined {
	return darkFilterRequest(setupDarkFilter(profile), wheel)?.slot
}

// Returns the first slot (0-based) whose name says it blocks the light, proposed to the operator, or undefined.
export function proposedDarkSlot(names: readonly string[]): number | undefined {
	const slot = names.findIndex((name) => OPAQUE_FILTER_NAME.test(name))
	return slot >= 0 ? slot : undefined
}

// Designates slot (0-based) of the Filter Wheel of the active setup, under the name the wheel reports for it. Ignored without
// a saved connection or a Filter Wheel.
export function setDarkFilter(state: ProfileState, slot: number, name: string) {
	const profile = activeProfile(state)
	const wheel = activeSetup(profile).FILTER_WHEEL
	if (!profile.connectionId || !wheel) return
	profile.settings.darkFilter ??= {}
	nestedObject(profile.settings.darkFilter, profile.connectionId)[wheel.id] = { slot, name: name.trim() }
}

// Clears the designation of the Filter Wheel of the active setup.
export function clearDarkFilter(state: ProfileState) {
	const profile = activeProfile(state)
	const wheel = activeSetup(profile).FILTER_WHEEL
	if (!profile.connectionId || !wheel) return
	const wheels = profile.settings.darkFilter?.[profile.connectionId]
	if (wheels) delete wheels[wheel.id]
}
