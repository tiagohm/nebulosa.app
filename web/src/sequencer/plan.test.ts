import { expect, test } from 'bun:test'
import type { SequencerPlan, SequencerSettings } from 'api'
import { copyBlocks, duplicateBlock, duplicatePlan, duplicateTarget, endStepsOf, exportPlanFile, insertBlock, insertTarget, moveBlock, moveItem, newBlock, newPlan, newTarget, plannedSecondsOf, remainingOf, removeBlock, removeTarget, startStepsOf, sunUpOpening, updateBlock, updateTarget, windowKey } from './plan'

const SETTINGS = {} as SequencerSettings

test('a duplicate target and its blocks get new ids, and a duplicate block too, the original left as it was', () => {
	const target = newTarget('M 42', 1, 0.5, 'L')
	const copy = duplicateTarget(target)
	expect(copy.id).not.toBe(target.id)
	expect(copy.name).toBe('M 42 copy')
	expect(copy.blocks[0].id).not.toBe(target.blocks[0].id)
	expect(copy.blocks[0]).toMatchObject({ filter: 'L', exposure: 300, count: 10 })
	const block = duplicateBlock(target.blocks[0])
	expect(block).toEqual({ ...target.blocks[0], id: block.id })
	expect(block.id).not.toBe(target.blocks[0].id)
})

test('targets and blocks are inserted after another, moved, updated, and removed without changing the plan given', () => {
	const a = newTarget('A')
	const b = newTarget('B')
	const c = newTarget('C')
	const plan = insertTarget(insertTarget(insertTarget(newPlan('Plan', SETTINGS), a), c), b, a.id)
	expect(plan.targets.map((target) => target.name)).toEqual(['A', 'B', 'C'])
	expect(moveItem(plan.targets, 2, 0).map((target) => target.name)).toEqual(['C', 'A', 'B'])
	expect(moveItem(plan.targets, 0, 5).map((target) => target.name)).toEqual(['A', 'B', 'C'])

	const renamed = updateTarget(plan, b.id, { name: 'Bee' })
	expect(plan.targets[1].name).toBe('B')
	expect(renamed.targets[1].name).toBe('Bee')
	expect(removeTarget(plan, b.id).targets.map((target) => target.name)).toEqual(['A', 'C'])

	const red = newBlock('R')
	const withBlock = insertBlock(plan, a.id, red, a.blocks[0].id)
	expect(withBlock.targets[0].blocks.map((block) => block.filter)).toEqual([undefined, 'R'])
	expect(updateBlock(withBlock, a.id, red.id, { count: 3 }).targets[0].blocks[1].count).toBe(3)
	expect(removeBlock(withBlock, a.id, red.id).targets[0].blocks).toHaveLength(1)
	expect(moveBlock(withBlock, a.id, 1, 0).targets[0].blocks.map((block) => block.filter)).toEqual(['R', undefined])
	expect(withBlock.targets[0].blocks.map((block) => block.filter)).toEqual([undefined, 'R'])
})

test('a duplicated plan is another document under a new id, and an export carries the plan without progress', () => {
	const plan = insertTarget(newPlan('Plan', SETTINGS), newTarget('A'))
	const copy = duplicatePlan(plan, 'Copy')
	expect(copy.id).not.toBe(plan.id)
	expect(copy).toMatchObject({ name: 'Copy', targets: [{ id: plan.targets[0].id }] })
	expect(exportPlanFile(plan)).toEqual({ format: 'nebulosa.sequencer-plan', schemaVersion: 1, plan })
})

test('what a target still wants counts its enabled blocks only', () => {
	const target = {
		...newTarget('A'),
		blocks: [
			{ ...newBlock('L'), id: 'l', count: 4, exposure: 60 },
			{ ...newBlock('R'), id: 'r', count: 2, exposure: 120, enabled: false },
		],
	}
	expect(remainingOf(target, { l: 1 })).toEqual({ frames: 3, seconds: 180 })
	expect(plannedSecondsOf(target)).toBe(240)
})

test('the start and the end of a plan are named in the order a run takes them, with their temperatures', () => {
	const plan = { ...newPlan('Plan', { cooling: { target: -10 }, warming: { target: 5 } } as SequencerSettings), start: { cool: true, unpark: true, openCover: true, openDome: true, domeSlaving: false, temperatureCompensation: false } }
	expect(startStepsOf(plan, 'Wait until 19:42')).toEqual(['Cool the camera to -10.0 °C', 'Wait until 19:42', 'Open the dome or roof', 'Unpark the mount', 'Open the cover'])
	expect(endStepsOf({ ...plan, end: { park: true, closeCover: true, closeDome: true, matchedFlats: true, warm: true } })).toEqual(['Park the mount', 'Close the dome or roof', 'Take the flats of the lights', 'Close the cover', 'Warm the camera to 5.0 °C'])
})

test('a new plan waits for darkness, and an opening with the Sun up is found', () => {
	expect(newPlan('Plan', SETTINGS).start.waitUntil?.sunBelow).toBeCloseTo((-12 * Math.PI) / 180)
	const night = { sunset: 100, sunrise: 900 }
	expect(sunUpOpening({ openDome: true, openCover: false }, night, 50)).toBe(50)
	expect(sunUpOpening({ openDome: true, openCover: false }, { ...night, startAt: 200 }, 50)).toBeUndefined()
	expect(sunUpOpening({ openDome: false, openCover: false }, night, 50)).toBeUndefined()
	expect(sunUpOpening({ openDome: false, openCover: true }, night, 950)).toBe(950)
	const plan = insertTarget(newPlan('Plan', SETTINGS), newTarget('A'))
	const renamed: SequencerPlan = { ...plan, name: 'Renamed' }
	expect(windowKey(plan)).toBe(windowKey(renamed))
	expect(windowKey(plan)).not.toBe(windowKey(updateTarget(plan, plan.targets[0].id, { rightAscension: 1 })))
})

test('copying the blocks of a target appends copies with new ids', () => {
	const plan = newPlan('Plan', SETTINGS)
	const a = { ...newTarget('A', 0, 0), blocks: [newBlock('L'), newBlock('R')] }
	const b = { ...newTarget('B', 1, 1), blocks: [newBlock('Ha')] }
	const copied = copyBlocks({ ...plan, targets: [a, b] }, b.id, a.id)
	const blocks = copied.targets[1].blocks
	expect(blocks.map((block) => block.filter)).toEqual(['Ha', 'L', 'R'])
	expect(blocks[1].id).not.toBe(a.blocks[0].id)
	expect(copied.targets[0]).toBe(a)
})
