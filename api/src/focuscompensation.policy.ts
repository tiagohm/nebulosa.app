// Pure rules of temperature compensation by Nebulosa: where the focuser has to be for a temperature, from the reference
// Auto Focus or the operator left it at and the coefficient of the focuser, bounded by a largest total; whether a move is
// worth making; and how a move made by anything else shifts the reference, so it is kept rather than undone. Positions are
// steps of the focuser's logical counter, temperatures °C, coefficients steps per °C.

// Where the focuser was in focus, and at what temperature.
export interface CompensationReference {
	// Temperature the focus was found or the compensation started at, °C.
	readonly temperature: number
	// Logical position in focus then, steps.
	readonly position: number
}

// Returns where the focuser has to be at temperature: the reference position moved by the coefficient times the change of
// temperature, rounded to a step, and by at most maximumTotal steps either way.
export function compensationTarget(reference: CompensationReference, temperature: number, coefficient: number, maximumTotal: number): number {
	const shift = Math.round(coefficient * (temperature - reference.temperature))
	return reference.position + Math.max(-maximumTotal, Math.min(maximumTotal, shift))
}

// Returns whether the focuser has to move from current to target: a distance of at least minimumMove steps, never none.
export function compensationMoveRequired(current: number, target: number, minimumMove: number): boolean {
	const distance = Math.abs(target - current)
	return distance > 0 && distance >= minimumMove
}

// Returns the reference after the focuser was found at current instead of lastCommanded, where the compensation left it:
// the reference position moves by the same steps, so the move of the operator or of a filter change is kept.
export function rebaseCompensation(reference: CompensationReference, current: number, lastCommanded: number): CompensationReference {
	return current === lastCommanded ? reference : { temperature: reference.temperature, position: reference.position + current - lastCommanded }
}
