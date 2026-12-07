import { describe, expect, test } from 'bun:test'
import { advanceThermalHold, nextRampCommand, RAMP_STEP, rampSetpoint } from './cameracooling.policy'

describe('ramp', () => {
	test('the setpoint moves at the rate toward the target in either direction and stops there', () => {
		expect(rampSetpoint(18, -10, 2, 0)).toBe(18)
		expect(rampSetpoint(18, -10, 2, 90)).toBe(15)
		expect(rampSetpoint(18, -10, 2, 3600)).toBe(-10)
		expect(rampSetpoint(-10, 15, 1, 120)).toBe(-8)
		expect(rampSetpoint(-10, 15, 1, 6000)).toBe(15)
		expect(rampSetpoint(5, 5, 1, 10)).toBe(5)
	})

	test('a ramped setpoint is rounded to a tenth of a degree, the target never', () => {
		expect(rampSetpoint(0, -10, 1, 10)).toBe(-0.2)
		expect(rampSetpoint(0, -1.234, 60, 60)).toBe(-1.234)
	})

	test('a setpoint is commanded once it moved a step, and the target once reached', () => {
		expect(nextRampCommand(18, undefined, -10)).toBe(18)
		expect(nextRampCommand(17.8, 18, -10)).toBeUndefined()
		expect(nextRampCommand(18 - RAMP_STEP, 18, -10)).toBe(18 - RAMP_STEP)
		expect(nextRampCommand(-10, -9.8, -10)).toBe(-10)
		expect(nextRampCommand(-10, -10, -10)).toBeUndefined()
	})
})

describe('hold', () => {
	test('the hold starts inside the tolerance, survives silence, and restarts when a reading leaves it', () => {
		const hold = (since: number | undefined, temperature: number, now: number) => advanceThermalHold(since, temperature, -10, 0.5, now)
		expect(hold(undefined, -5, 0)).toBeUndefined()
		expect(hold(undefined, -9.6, 1000)).toBe(1000)
		// The driver said nothing for a minute: the reading stands, because it reports only changes.
		expect(hold(1000, -9.6, 61000)).toBe(1000)
		expect(hold(1000, -9, 62000)).toBeUndefined()
	})
})
