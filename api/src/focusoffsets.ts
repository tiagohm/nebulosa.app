import type { WheelCommander } from 'nebulosa/src/devices/commanders/wheel'
import type { Focuser, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationResult, type OperationScope, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceRequest, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { FocuserCommands } from './focusers'
import type { OperationDevice, OperationProgressReporter } from './operations'

// Filter focus offsets: the focuser displacement, in steps of one focuser, that keeps the image in focus when the filter
// changes. Offsets are relative, so only their differences matter: a change from slot a to slot b moves the focuser by
// offset[b] − offset[a] from where it stands, in its logical counter, which assumes the focuser is in focus for the filter
// in place, as Auto Focus and manual focusing leave it. An unknown offset is never zero: a change from or to a slot without
// one changes the filter and leaves the focuser. The offsets travel with each request, as the tab or the composing feature
// resolved them from the Equipment Setup when it started, and the displacement is computed here, from the slot the wheel
// reports once the change holds it. A filter change that applies an offset moves the wheel first, which cannot be stopped
// nor undone, and the focuser only after the wheel arrived; a target outside the travel of the focuser, the backlash
// compensated plan included, refuses the change before anything moves. A stop can leave the offset applied in part, so a
// change back to the filter in place moves the focuser to the absolute position its caller recorded, never by the offsets.

// Focus offsets of the filters of a wheel, sent with a filter change.
export interface FilterFocusOffsets {
	// Focuser moved by the difference of the offsets, whose steps they are in.
	readonly focuser: OperationDevice
	// Offset of each slot in steps of the focuser, by 0-based slot; null when unknown. A slot beyond the list is unknown.
	readonly offsets: readonly (number | null)[]
}

// Focus offsets of a filter change as the device it moves resolved them.
export interface ResolvedFocusOffsets {
	// Focuser moved by the difference of the offsets.
	readonly focuser: Focuser
	// Offset of each slot in steps of the focuser, by 0-based slot; null when unknown.
	readonly offsets: readonly (number | null)[]
}

// Outcome of a filter change.
export interface FilterChangeOutcome {
	// Slot the wheel stood at before the change, 0-based.
	readonly from: number
	// Focuser displacement applied, in steps; 0 when the change moved no focuser or the offsets were equal; undefined
	// when the change carried offsets and one of the two slots had none, so the focuser was left where it stood.
	readonly delta?: number
}

// Where a change back to the filter in place leaves a focuser: the position, in steps of its logical counter, that the focus
// of that filter has, as the caller recorded it around the change it undoes.
export interface FocusReturn {
	// Focuser moved back.
	readonly focuser: Focuser
	// Logical position to move it to, in steps.
	readonly position: number
}

// Positioning of the focusers a filter change uses: their backlash compensated mover and the check of a target.
export type FocusOffsetFocusers = Pick<FocuserCommands, 'mover' | 'reachable'>

// Returns the focuser displacement, in steps (rounded), that keeps focus from slot from to slot to (0-based), or undefined
// when either slot has no offset.
export function focusOffsetDelta(offsets: readonly (number | null)[], from: number, to: number): number | undefined {
	const a = offsets[from]
	const b = offsets[to]
	return a === null || a === undefined || b === null || b === undefined ? undefined : Math.round(b - a)
}

// Returns the name of a slot (0-based) of a wheel: the name it reports, else "Slot n" from 1.
export function slotName(wheel: Pick<Wheel, 'names'>, slot: number): string {
	return wheel.names[slot]?.trim() || `Slot ${slot + 1}`
}

// Returns a displacement in steps with its sign, such as "+35" or "−20".
export function signedSteps(delta: number): string {
	return delta < 0 ? `−${-delta}` : `+${delta}`
}

// Returns the resources a filter change holds: the wheel, and the focuser it moves when it is another physical device.
export function filterChangeResources(wheel: Wheel, focuser?: Focuser): ResourceRequest[] {
	const resources: ResourceRequest[] = [{ key: resourceKey(wheel), device: wheel }]
	if (focuser && resourceKey(focuser) !== resourceKey(wheel)) resources.push({ key: resourceKey(focuser), device: focuser })
	return resources
}

// Filter changes with or without focus offset, over the commander of the wheels and the backlash compensated moves of the
// focusers, inside the scope of their caller: the wheel commands for a manual change, or a composite feature (Flat Wizard,
// Auto Focus, the calibration of the offsets) that already holds the wheel and the focuser.
export class FilterChanger {
	// Creates the changer over the commander of the wheels and the positioning of the focusers.
	constructor(
		readonly wheels: WheelCommander,
		readonly focusers: FocusOffsetFocusers,
	) {}

	// Returns why a filter change to slot (0-based) with focus cannot start now, or undefined when it can: the focuser target
	// of a known, non-zero displacement must be reachable. A check of what the wheel and the focuser report now, repeated by
	// change once it holds them.
	check(wheel: Wheel, slot: number, focus: ResolvedFocusOffsets): string | undefined {
		const delta = focusOffsetDelta(focus.offsets, wheel.position, slot)
		return delta ? this.focusers.reachable(focus.focuser, this.focusers.mover.position(focus.focuser) + delta) : undefined
	}

	// Changes the wheel to slot (0-based) inside scope, which must hold the wheel and, with focus, the focuser, and resolves
	// once the wheel and the focuser stand at their targets. With focus, the displacement is computed from the slot the
	// wheel reports now, and a known, non-zero one is checked against the travel of the focuser before the wheel moves, then
	// applied once the wheel arrived. A failure of the focuser after the wheel moved names the new filter and where the
	// focuser stands. report receives a step for the wheel and one for the focuser.
	async change(scope: OperationScope, wheel: Wheel, slot: number, focus?: ResolvedFocusOffsets, report?: OperationProgressReporter): Promise<OperationResult<FilterChangeOutcome>> {
		const from = wheel.position
		const name = slotName(wheel, slot)
		const delta = focus && focusOffsetDelta(focus.offsets, from, slot)
		// Move of the focuser the change applies: a known, non-zero displacement.
		const shift = focus && delta ? { focuser: focus.focuser, delta, target: this.focusers.mover.position(focus.focuser) + delta } : undefined

		if (shift) {
			const unreachable = this.focusers.reachable(shift.focuser, shift.target)
			if (unreachable) return failedOperationResult('unexpectedState', `the focus offset of ${name} cannot be applied: ${unreachable}`)
		}

		const steps = shift ? 2 : 1
		report?.({ step: 1, steps, message: `Changing to ${name}` })
		const moved = await this.wheels.moveTo(scope, wheel, slot)
		if (!moved.ok) return moved
		if (!shift) return successfulOperationResult({ from, delta: focus && delta === undefined ? undefined : 0 })

		report?.({ step: 2, steps, message: `Focus offset ${signedSteps(shift.delta)}` })
		const focused = await this.focusers.mover.moveTo(scope, shift.focuser, shift.target)
		if (focused.ok) return successfulOperationResult({ from, delta: shift.delta })
		return failedOperationResult(focused.reason, `changed to ${name}; ${shift.focuser.name} stopped at ${this.focusers.mover.position(shift.focuser)} steps before its focus offset: ${focused.error ?? focused.reason}`)
	}

	// Changes the wheel back to slot (0-based) inside scope, which must hold the wheel and, with focus, the focuser, without
	// focus offsets, then moves the focuser of focus to its absolute position, and resolves once both stand there. It undoes
	// a change whose focus offset may have been applied only in part, as a stop leaves it, where the offsets, relative to
	// where the focuser stands, would apply the full difference. A target outside the travel refuses the change before
	// anything moves. report receives a step for the wheel and one for the focuser.
	async changeBack(scope: OperationScope, wheel: Wheel, slot: number, focus?: FocusReturn, report?: OperationProgressReporter): Promise<OperationResult<void>> {
		const name = slotName(wheel, slot)
		const move = focus && this.focusers.mover.position(focus.focuser) !== focus.position ? focus : undefined

		if (move) {
			const unreachable = this.focusers.reachable(move.focuser, move.position)
			if (unreachable) return failedOperationResult('unexpectedState', `the focus of ${name} cannot be restored: ${unreachable}`)
		}

		const steps = move ? 2 : 1
		report?.({ step: 1, steps, message: `Changing to ${name}` })
		const moved = await this.wheels.moveTo(scope, wheel, slot)
		if (!moved.ok) return moved
		if (!move) return successfulOperationResult(undefined)

		report?.({ step: 2, steps, message: `Focus back to ${move.position}` })
		const focused = await this.focusers.mover.moveTo(scope, move.focuser, move.position)
		if (focused.ok) return focused
		return failedOperationResult(focused.reason, `changed to ${name}; ${move.focuser.name} stopped at ${this.focusers.mover.position(move.focuser)} steps before ${move.position}: ${focused.error ?? focused.reason}`)
	}
}
