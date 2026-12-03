// Slots of a filter wheel as the relations of the Equipment Setup read them: how a slot is named, and when two names are the
// same filter. A relation that keeps something per slot (the focus offsets, the dark filter) keeps the name the slot had,
// and is stale once the wheel names the slot otherwise.

// Slots and names a wheel reports.
export interface WheelSlots {
	// Number of slots.
	readonly count: number
	// Name of each slot, by 0-based slot; a missing or blank one is unnamed.
	readonly names: readonly string[]
}

// Returns the name of a slot (0-based) as the wheel reports it, trimmed: "Slot n" when it reports none.
export function filterSlotName(wheel: Pick<WheelSlots, 'names'>, slot: number): string {
	return wheel.names[slot]?.trim() || `Slot ${slot + 1}`
}

// Whether two slot names are the same filter, ignoring case and surrounding blanks.
export function sameFilterName(a: string, b: string) {
	return a.trim().toLowerCase() === b.trim().toLowerCase()
}
