import { expect, test } from 'bun:test'
import type { SequencerPlan, SequencerSettings } from 'api'
import {
	applyToFilter,
	leftOpen,
	copyBlocks,
	sameFilterBlocks,
	strictAngle,
	duplicateBlock,
	duplicatePlan,
	duplicateTarget,
	endStepsOf,
	exportPlanFile,
	insertBlock,
	insertTarget,
	moveBlock,
	moveItem,
	newBlock,
	newPlan,
	newTarget,
	plannedSecondsOf,
	remainingOf,
	removeBlock,
	removeTarget,
	startStepsOf,
	updateBlock,
	updateTarget,
	windowKey,
	targetFromCampaign,
	targetFromIntent,
} from './plan'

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
	expect(exportPlanFile(plan)).toEqual({ format: 'nebulosa.sequencer-plan', schemaVersion: 3, plan })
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

test('a new plan waits for darkness, and its window key ignores its name', () => {
	expect(newPlan('Plan', SETTINGS).start.waitUntil?.sunBelow).toBeCloseTo((-12 * Math.PI) / 180)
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

test('a typed angle counts only when it is wholly one', () => {
	expect(strictAngle('13 02 00', true)).toBeCloseTo((13 + 2 / 60) * (Math.PI / 12), 9)
	expect(strictAngle('13:02', true)).toBeCloseTo((13 + 2 / 60) * (Math.PI / 12), 9)
	expect(strictAngle('-72 04 53.2', false)).toBeCloseTo(-(72 + 4 / 60 + 53.2 / 3600) * (Math.PI / 180), 9)
	expect(strictAngle('12.5', false)).toBeCloseTo(12.5 * (Math.PI / 180), 9)
	expect(strictAngle('13 2x 00', true)).toBeUndefined()
	expect(strictAngle('1 2 3 4', true)).toBeUndefined()
	expect(strictAngle('12-5', false)).toBeUndefined()
	expect(strictAngle('', true)).toBeUndefined()
})

test('a block applies its settings to the blocks of its filter in the other targets', () => {
	const source = { ...newBlock('Ha', { gain: 100, offset: 10, readoutMode: 'High' }), exposure: 600, count: 12 }
	const a = { ...newTarget('A'), blocks: [source] }
	const other = { ...newBlock('Ha'), offset: 5 }
	const b = { ...newTarget('B'), blocks: [other, newBlock('OIII')] }
	const plan = { ...newPlan('Plan', SETTINGS), targets: [a, b] }
	expect(sameFilterBlocks(plan, a.id, source)).toBe(1)
	const { plan: applied, changed } = applyToFilter(plan, a.id, source)
	expect(changed).toBe(1)
	const [ha, oiii] = applied.targets[1].blocks
	expect([ha.id, ha.exposure, ha.count, ha.gain, ha.offset, ha.readoutMode]).toEqual([other.id, 600, 12, 100, 10, 'High'])
	expect(oiii).toBe(b.blocks[1])
})

test('what the end leaves open of the start is said', () => {
	const start = { cool: true, unpark: true, openCover: false, openDome: true, domeSlaving: false, temperatureCompensation: false }
	expect(leftOpen({ start, end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false } })).toEqual(['the dome or roof stays open', 'the camera stays cold'])
	expect(leftOpen({ start, end: { park: true, closeCover: false, closeDome: true, matchedFlats: false, warm: true } })).toEqual([])
})

test('the windows of a draft are asked again when its blocks or arrival steps change', () => {
	const target = { ...newTarget('A'), blocks: [newBlock('L')] }
	const plan = { ...newPlan('Plan', SETTINGS), targets: [target] }
	const block = target.blocks[0]
	expect(windowKey(plan)).not.toBe(windowKey(updateBlock(plan, target.id, block.id, { count: block.count + 30 })))
	expect(windowKey(plan)).not.toBe(windowKey(updateBlock(plan, target.id, block.id, { enabled: false })))
	expect(windowKey(plan)).not.toBe(windowKey(updateTarget(plan, target.id, { onArrival: { ...target.onArrival, autoFocus: !target.onArrival.autoFocus } })))
	expect(windowKey(plan)).toBe(windowKey(updateBlock(plan, target.id, block.id, { gain: 100 })))
})

test('a target from a campaign asks each goal what it still lacks, in frames of the camera exposure', () => {
	const campaign = { name: 'M42', rightAscension: 1.46, declination: -0.09, orientation: { positionAngle: 0.5, flipEquivalent: true }, goals: [{ filter: 'Ha', hours: 1 }, { filter: 'OIII', hours: 0.5 }, { hours: 0.1 }], summary: { frames: 6, seconds: 1800, filters: [{ filter: 'ha', frames: 6, seconds: 1800 }] } }
	const target = targetFromCampaign(campaign, 300, { gain: 100, offset: 10 })
	expect(target).toMatchObject({ name: 'M42', rightAscension: 1.46, declination: -0.09, orientation: { positionAngle: 0.5, flipEquivalent: true } })
	expect(target.blocks.map((block) => [block.filter, block.exposure, block.count, block.gain])).toEqual([
		['Ha', 300, 6, 100],
		['OIII', 300, 6, 100],
		[undefined, 300, 2, 100],
	])
	// A goal already met still gets one frame, and a campaign without goals one block of a new target.
	expect(targetFromCampaign({ ...campaign, goals: [{ filter: 'Ha', hours: 0.1 }] }, 300).blocks[0].count).toBe(1)
	expect(targetFromCampaign({ ...campaign, goals: [] }, 120).blocks).toHaveLength(1)
})

test('a handed target keeps its orientation and the Moon limit of the tool it comes from, and has none without them', () => {
	const target = targetFromIntent({ name: 'M 31', rightAscension: 0.19, declination: 0.72, positionAngle: 0.5, minimumMoonSeparation: 0.7 }, 'L', { gain: 100, offset: 10 })
	expect(target).toMatchObject({ name: 'M 31', rightAscension: 0.19, declination: 0.72, orientation: { positionAngle: 0.5, flipEquivalent: true } })
	expect(target.window).toMatchObject({ minimumAltitude: newTarget().window.minimumAltitude, horizon: true, minimumMoonSeparation: 0.7 })
	expect(target.blocks[0]).toMatchObject({ filter: 'L', gain: 100, offset: 10 })

	const bare = targetFromIntent({ name: 'M 42', rightAscension: 1.46, declination: -0.09 })
	expect(bare.orientation).toBeUndefined()
	expect(bare.window.minimumMoonSeparation).toBeUndefined()
})
