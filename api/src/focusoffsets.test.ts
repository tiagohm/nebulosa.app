import { expect, test } from 'bun:test'
import { calibrationResults, calibrationRuns, type FocusOffsetCalibrationRun } from './focusoffsetcalibration'
import { focusOffsetDelta, signedSteps, slotName } from './focusoffsets'

test('the displacement is the difference of two known offsets', () => {
	const offsets = [0, 35, null, -12.4]
	expect(focusOffsetDelta(offsets, 0, 1)).toBe(35)
	expect(focusOffsetDelta(offsets, 1, 0)).toBe(-35)
	expect(focusOffsetDelta(offsets, 1, 3)).toBe(-47)
	expect(focusOffsetDelta(offsets, 0, 0)).toBe(0)
	expect(focusOffsetDelta(offsets, 0, 2)).toBeUndefined()
	expect(focusOffsetDelta(offsets, 2, 0)).toBeUndefined()
	expect(focusOffsetDelta(offsets, 0, 7)).toBeUndefined()
})

test('slots are named by the wheel, else by number, and steps carry their sign', () => {
	expect(slotName({ names: ['L', ' Ha ', ''] }, 1)).toBe('Ha')
	expect(slotName({ names: ['L', ' Ha ', ''] }, 2)).toBe('Slot 3')
	expect(slotName({ names: [] }, 4)).toBe('Slot 5')
	expect(signedSteps(35)).toBe('+35')
	expect(signedSteps(-20)).toBe('−20')
	expect(signedSteps(0)).toBe('+0')
})

test('a calibration runs the reference between every filter of every round', () => {
	const runs = calibrationRuns({ names: ['L', 'R', 'G'] }, 0, [1, 2], 2)
	expect(runs.map(({ slot, round, reference }) => [slot, round, reference])).toEqual([
		[0, 0, true],
		[1, 1, false],
		[0, 1, true],
		[2, 1, false],
		[0, 1, true],
		[1, 2, false],
		[0, 2, true],
		[2, 2, false],
		[0, 2, true],
	])
	expect(runs.every((run) => run.state === 'pending')).toBeTrue()
})

test('the offset of a filter is the median over the rounds of its focus minus the mean of the references around it', () => {
	const positions = [1000, 1040, 1002, 990, 1004, 1046, 1006, 993, 1008]
	const runs: FocusOffsetCalibrationRun[] = calibrationRuns({ names: ['L', 'R', 'G'] }, 0, [1, 2], 2).map((run, index) => Object.assign(run, { state: 'completed', position: positions[index] }))
	expect(calibrationResults(runs, [1, 2])).toEqual([
		{ slot: 1, name: 'R', samples: [39, 41], offset: 40, spread: 2 },
		{ slot: 2, name: 'G', samples: [-13, -14], offset: -13, spread: 1 },
	])

	const failed = runs.with(2, { ...runs[2], state: 'failed', position: undefined })
	expect(calibrationResults(failed, [1, 2])).toEqual([
		{ slot: 1, name: 'R', samples: [41], offset: 41, spread: 0 },
		{ slot: 2, name: 'G', samples: [-14], offset: -14, spread: 0 },
	])
	expect(calibrationResults(calibrationRuns({ names: ['L', 'R'] }, 0, [1], 1), [1])).toEqual([{ slot: 1, name: 'R', samples: [] }])
})
