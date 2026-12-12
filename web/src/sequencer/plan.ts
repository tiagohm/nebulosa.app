import type { SequencerBlock, SequencerPlan, SequencerPlanFile, SequencerSettings, SequencerTarget } from 'api'
import { nanoid } from 'nanoid'
import { DEG2RAD } from 'nebulosa/src/core/constants'

// Editing of a plan of the Sequencer in the tab: new plans, targets, and blocks with fresh ids, their duplicates, their
// order, and the file a plan is exported to. Every function returns a new plan and never changes the one it was given, so
// the editor keeps its draft in React state and saves it whole. The server validates every save and import; block ids are
// stable across edits, since the progress of a block is kept by its id.

// Format of the file of an exported plan, as the server reads it back.
export const SEQUENCER_PLAN_FORMAT = 'nebulosa.sequencer-plan'

// Version of the plan schema this tab writes, the one the server reads.
export const SEQUENCER_PLAN_SCHEMA_VERSION = 1

// Returns a block of ten 300 s frames, through filter when given.
export function newBlock(filter?: string): SequencerBlock {
	return { id: nanoid(), enabled: true, ...(filter !== undefined && { filter }), exposure: 300, count: 10, binning: 1, batch: 1 }
}

// Returns a target at the given ICRS coordinates (radians), above 30° with the horizon of the site and in astronomical
// darkness, centered and guided on arrival, with one block.
export function newTarget(name = 'Target', rightAscension = 0, declination = 0, filter?: string): SequencerTarget {
	return {
		id: nanoid(),
		name,
		enabled: true,
		rightAscension,
		declination,
		window: { minimumAltitude: 30 * DEG2RAD, horizon: true, maximumSunAltitude: -18 * DEG2RAD },
		onArrival: { center: true, startGuiding: true, autoFocus: false },
		ordering: 'sequential',
		blocks: [newBlock(filter)],
	}
}

// Returns an empty plan with the settings given, a start that unparks, and an end that parks, guiding restored when lost.
export function newPlan(name: string, settings: SequencerSettings): SequencerPlan {
	return {
		id: nanoid(),
		name,
		settings,
		start: { cool: false, unpark: true, openCover: false, openDome: false, domeSlaving: false, temperatureCompensation: false },
		targets: [],
		end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false },
		triggers: { autoFocus: { afterFlip: false, firstUseOfEachFilter: false }, meridianFlip: false, restoreGuiding: true, dither: false },
		policies: { onTargetFailure: 'nextTarget', stepAttempts: 2, deviceLossWaitMinutes: 5 },
	}
}

// Returns a deep copy of a plan, a valtio snapshot included, which structuredClone cannot copy.
export function clonePlan(plan: SequencerPlan): SequencerPlan {
	return JSON.parse(JSON.stringify(plan)) as SequencerPlan
}

// Returns a copy of a plan under a new id and name, its targets and blocks keeping their ids: it is another document,
// whose progress starts empty.
export function duplicatePlan(plan: SequencerPlan, name: string): SequencerPlan {
	return { ...clonePlan(plan), id: nanoid(), name }
}

// Returns a copy of a block with a new id.
export function duplicateBlock(block: SequencerBlock): SequencerBlock {
	return { ...block, id: nanoid() }
}

// Returns a copy of a target, named as a copy, with new ids for it and its blocks.
export function duplicateTarget(target: SequencerTarget): SequencerTarget {
	return { ...(JSON.parse(JSON.stringify(target)) as SequencerTarget), id: nanoid(), name: `${target.name} copy`, blocks: target.blocks.map(duplicateBlock) }
}

// Returns a list with the item at from moved to to; out-of-range indexes leave it as it is.
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
	if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return [...items]
	const moved = [...items]
	const [item] = moved.splice(from, 1)
	moved.splice(to, 0, item)
	return moved
}

// Returns a plan with a target replaced by patch applied to it.
export function updateTarget(plan: SequencerPlan, targetId: string, patch: Partial<SequencerTarget>): SequencerPlan {
	return { ...plan, targets: plan.targets.map((target) => (target.id === targetId ? { ...target, ...patch } : target)) }
}

// Returns a plan with a block of a target replaced by patch applied to it.
export function updateBlock(plan: SequencerPlan, targetId: string, blockId: string, patch: Partial<SequencerBlock>): SequencerPlan {
	return { ...plan, targets: plan.targets.map((target) => (target.id === targetId ? { ...target, blocks: target.blocks.map((block) => (block.id === blockId ? { ...block, ...patch } : block)) } : target)) }
}

// Returns a plan with a target inserted after the target of afterId, or at the end.
export function insertTarget(plan: SequencerPlan, target: SequencerTarget, afterId?: string): SequencerPlan {
	const index = afterId === undefined ? -1 : plan.targets.findIndex((each) => each.id === afterId)
	const targets = [...plan.targets]
	targets.splice(index < 0 ? targets.length : index + 1, 0, target)
	return { ...plan, targets }
}

// Returns a plan without a target.
export function removeTarget(plan: SequencerPlan, targetId: string): SequencerPlan {
	return { ...plan, targets: plan.targets.filter((target) => target.id !== targetId) }
}

// Returns a plan with a block inserted after the block of afterId of a target, or at its end.
export function insertBlock(plan: SequencerPlan, targetId: string, block: SequencerBlock, afterId?: string): SequencerPlan {
	return {
		...plan,
		targets: plan.targets.map((target) => {
			if (target.id !== targetId) return target
			const index = afterId === undefined ? -1 : target.blocks.findIndex((each) => each.id === afterId)
			const blocks = [...target.blocks]
			blocks.splice(index < 0 ? blocks.length : index + 1, 0, block)
			return { ...target, blocks }
		}),
	}
}

// Returns a plan without a block of a target.
export function removeBlock(plan: SequencerPlan, targetId: string, blockId: string): SequencerPlan {
	return { ...plan, targets: plan.targets.map((target) => (target.id === targetId ? { ...target, blocks: target.blocks.filter((block) => block.id !== blockId) } : target)) }
}

// Returns the file a plan is exported to; progress never travels with it.
export function exportPlanFile(plan: SequencerPlan): SequencerPlanFile {
	return { format: SEQUENCER_PLAN_FORMAT, schemaVersion: SEQUENCER_PLAN_SCHEMA_VERSION, plan }
}

// Returns the frames a target still wants and the seconds of exposure they take, over its enabled blocks.
export function remainingOf(target: SequencerTarget, acquired: Readonly<Record<string, number>>) {
	let frames = 0
	let seconds = 0

	for (const block of target.blocks) {
		if (!block.enabled) continue
		const missing = Math.max(0, block.count - (acquired[block.id] ?? 0))
		frames += missing
		seconds += missing * block.exposure
	}

	return { frames, seconds }
}
