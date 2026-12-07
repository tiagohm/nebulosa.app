import { expect, test } from 'bun:test'
import { compensationMoveRequired, compensationTarget, rebaseCompensation } from './focuscompensation.policy'

test('the target follows the temperature by the coefficient, rounded to a step and bounded by the maximum total', () => {
	const reference = { temperature: 20, position: 50000 }
	expect(compensationTarget(reference, 20, -100, 300)).toBe(50000)
	expect(compensationTarget(reference, 18.5, -100, 300)).toBe(50150)
	expect(compensationTarget(reference, 21.234, -100, 300)).toBe(49877)
	expect(compensationTarget(reference, 10, -100, 300)).toBe(50300)
	expect(compensationTarget(reference, 30, -100, 300)).toBe(49700)
})

test('a move is required from the minimum move on, and never for none', () => {
	expect(compensationMoveRequired(50000, 50009, 10)).toBeFalse()
	expect(compensationMoveRequired(50000, 49990, 10)).toBeTrue()
	expect(compensationMoveRequired(50000, 50000, 0)).toBeFalse()
	expect(compensationMoveRequired(50000, 50001, 0)).toBeTrue()
})

test('a move made by anything else shifts the reference by the same steps', () => {
	const reference = { temperature: 20, position: 50000 }
	expect(rebaseCompensation(reference, 50120, 50120)).toBe(reference)
	expect(rebaseCompensation(reference, 50450, 50150)).toEqual({ temperature: 20, position: 50300 })
})
