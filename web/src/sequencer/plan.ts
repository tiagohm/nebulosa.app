import type { SequencerBlock, SequencerNightWindows, SequencerPlan, SequencerPlanFile, SequencerSettings, SequencerTarget } from 'api'
import { nanoid } from 'nanoid'
import { DEG2RAD, PIOVERTWO, TAU } from 'nebulosa/src/core/constants'
import { parseAngle } from 'nebulosa/src/math/units/angle'
import { formatTemperature } from '../format'

// Editing of a plan of the Sequencer in the tab: new plans, targets, and blocks with fresh ids, their duplicates, their
// order, the exposure time a target asks of its window, the words of what a run does at its start and its end, and
// the file a plan is exported to. Every function returns a new plan and never changes the one it was given, so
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

// Altitude of the Sun a new plan waits to be below before its start opens or unparks anything, in radians: -12°, nautical
// darkness, so a plan started in the afternoon never opens the observatory in daylight.
export const DEFAULT_START_SUN_ALTITUDE = -12 * DEG2RAD

// Returns an empty plan with the settings given, a start that waits for the Sun below DEFAULT_START_SUN_ALTITUDE and
// unparks, and an end that parks, guiding restored when lost.
export function newPlan(name: string, settings: SequencerSettings): SequencerPlan {
	return {
		id: nanoid(),
		name,
		settings,
		start: { waitUntil: { sunBelow: DEFAULT_START_SUN_ALTITUDE }, cool: false, unpark: true, openCover: false, openDome: false, domeSlaving: false, temperatureCompensation: false },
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

// Returns a plan with the block at from of a target moved to to; out-of-range indexes leave its blocks as they are.
export function moveBlock(plan: SequencerPlan, targetId: string, from: number, to: number): SequencerPlan {
	return { ...plan, targets: plan.targets.map((target) => (target.id === targetId ? { ...target, blocks: moveItem(target.blocks, from, to) } : target)) }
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

// Returns the seconds of exposure the enabled blocks of a target take in all, whatever they acquired already: the time
// the plan asks of its window, which the editor compares it with.
export function plannedSecondsOf(target: SequencerTarget) {
	let seconds = 0
	for (const block of target.blocks) if (block.enabled) seconds += block.count * block.exposure
	return seconds
}

// Returns what a run of a plan does before its first target, in the order the run takes them and in words, such as "Cool the
// camera to -10.0 °C": cooling names the target temperature of the plan's settings, in °C, and wait, when given, is the
// words of the wait for the night, which comes after the cooling. A step whose device the setup lacks is skipped by the run.
export function startStepsOf(plan: Pick<SequencerPlan, 'start' | 'settings'>, wait?: string): string[] {
	const { start, settings } = plan
	const steps: string[] = []
	if (start.cool) steps.push(`Cool the camera to ${formatTemperature(settings.cooling.target)}`)
	if (wait) steps.push(wait)
	if (start.openDome) steps.push('Open the dome or roof')
	if (start.unpark) steps.push('Unpark the mount')
	if (start.domeSlaving) steps.push('Slave the dome')
	if (start.openCover) steps.push('Open the cover')
	if (start.temperatureCompensation) steps.push('Compensate the focus for the temperature')
	return steps
}

// Returns what a run of a plan does after its last target, in the order of a Safety shutdown and in words; warming names
// the target temperature of the plan's settings, in °C.
export function endStepsOf(plan: Pick<SequencerPlan, 'end' | 'settings'>): string[] {
	const { end, settings } = plan
	const steps: string[] = []
	if (end.park) steps.push('Park the mount')
	if (end.closeDome) steps.push('Close the dome or roof')
	if (end.matchedFlats) steps.push('Take the flats of the lights')
	if (end.closeCover) steps.push('Close the cover')
	if (end.warm) steps.push(`Warm the camera to ${formatTemperature(settings.warming.target)}`)
	return steps
}

// Returns what the windows of a plan depend on, as text: the wait of its start, and its targets with their position, limits,
// arrival steps, and the blocks that set the time each needs (their switch, count, exposure, and batch). Two plans with
// the same key have the same windows, so an editor asks for the windows of its draft only once the key differs from the
// saved plan's.
export function windowKey(plan: Pick<SequencerPlan, 'targets' | 'start'>) {
	return JSON.stringify([plan.start.waitUntil ?? null, plan.targets.map((target) => [target.id, target.enabled, target.rightAscension, target.declination, target.window, target.onArrival, target.blocks.map((block) => [block.id, block.enabled, block.count, block.exposure, block.batch])])])
}

// Returns the instant (Unix milliseconds) a run of a plan started at now would open the dome, the roof, or the cover with
// the Sun up, or undefined when it opens nothing or the Sun is down by then: the run opens them once its wait is over,
// at startAt, or at once without a wait.
export function sunUpOpening(start: Pick<SequencerPlan['start'], 'openDome' | 'openCover'>, windows: Pick<SequencerNightWindows, 'startAt' | 'sunset' | 'sunrise'>, now: number) {
	if (!start.openDome && !start.openCover) return undefined
	const at = windows.startAt ?? now
	const up = (windows.sunset !== undefined && at < windows.sunset) || (windows.sunrise !== undefined && at >= windows.sunrise)
	return up ? at : undefined
}

// Returns the settings of a plan copied from the profile that the editor does not edit, in words, by the section they
// belong to, so the operator can read what the night will do: how a dither moves and settles, how guiding settles and is
// watched, how centering solves, the format of the frames, and how the camera cools and warms.
export function settingsSummaries(settings: SequencerSettings): { readonly dither: string; readonly guiding: string; readonly centering: string; readonly capture: string; readonly cooling: string } {
	const { dither, guiding, centering, capture, cooling, warming } = settings
	const ditherText =
		dither.method === 'guided'
			? `${dither.amount.unit === 'guidePixel' ? `${dither.amount.value} guide px` : `${Math.round(dither.amount.value * (648000 / Math.PI) * 10) / 10}″`}${dither.raOnly ? ', RA only' : ''}, settling within ${dither.settle.pixels} px for ${dither.settle.time} s (at most ${dither.settle.timeout} s)`
			: `${dither.amount}″ ${dither.pattern} pattern${dither.raOnly ? ', RA only' : ''}, then ${dither.settleTime} s to settle`
	const { watchdog } = guiding
	const limits = watchdog
		? [watchdog.noData && `no guide data for ${watchdog.noData.seconds} s`, watchdog.error && `an error above ${watchdog.error.arcseconds}″ for ${watchdog.error.seconds} s`, watchdog.rms && `an RMS above ${watchdog.rms.arcseconds}″`, watchdog.starMass && `a star mass below ${watchdog.starMass.percent} %`].filter(
				(limit) => typeof limit === 'string',
			)
		: []
	const watched = limits.length > 0 ? `and counts guiding as lost after ${limits.join(', or ')}` : 'and never counts guiding as lost on its own'
	return {
		dither: `Each dither: ${ditherText}.`,
		guiding: `Settles within ${guiding.settle.pixels} px for ${guiding.settle.time} s (at most ${guiding.settle.timeout} s), ${watched}.`,
		centering: `Up to ${centering.maximumCorrections} corrections, orientation within ${Math.round(centering.orientationTolerance * (180 / Math.PI) * 10) / 10}°.`,
		capture: `Frames saved as ${capture.format}.`,
		cooling: `Cooling ${cooling.rate === undefined ? 'at once' : `at ${cooling.rate} °C/min`}, reached within ${cooling.tolerance} °C held ${cooling.hold} s, at most ${cooling.timeout} s; warming ${warming.rate === undefined ? 'at once' : `at ${warming.rate} °C/min`}.`,
	}
}

// Returns what the overheads of the times of the targets count, for a tooltip: the seconds of each frame beyond its
// exposure the server adds for download, dithering, and settling, and the arrival at each target; absent while the
// windows are not known.
export function overheadTitle(windows: Pick<SequencerNightWindows, 'overhead'> | undefined) {
	return windows && `With ${windows.overhead} s per frame beyond its exposure, for download, dithering, and settling, and the arrival at the target: the slew, and its centering, start of guiding, and Auto Focus when it asks for them`
}

// Returns a plan whose target of targetId gets copies of the blocks of the target of fromId at its end, each with a new
// id and no frame of its own yet; unchanged when either target is unknown.
export function copyBlocks(plan: SequencerPlan, targetId: string, fromId: string): SequencerPlan {
	const from = plan.targets.find((target) => target.id === fromId)
	if (!from) return plan
	return { ...plan, targets: plan.targets.map((target) => (target.id === targetId ? { ...target, blocks: [...target.blocks, ...from.blocks.map(duplicateBlock)] } : target)) }
}

// Characters a typed angle may hold: digits, a sign, a decimal point, and the separators of its parts.
const ANGLE_CHARACTERS = /^[\d\s.:+\-hdms°'"′″]+$/

// Separators between the parts of a typed angle: spaces, colons, and the units h, d, m, s, °, ′ or ', ″ or ".
const ANGLE_SEPARATORS = /[\s:hdms°'"′″]+/

// Integer or floating-point value without sign char.
const NUMERIC_ANGLE = /^\d+(\.\d+)?$/

// Returns the angle (radians) of a text that is wholly one, typed as one to three parts of degrees, or of hours when hours
// is set ("13 02 00", "13:02", "-72 04 53.2", "12.5"); undefined for anything else, such as "13 2x 00", which never yields
// the angle of its leading parts. A right ascension is brought into [0, 2π), a declination into [−π/2, π/2].
export function strictAngle(text: string, hours: boolean): number | undefined {
	const trimmed = text.trim()
	if (!ANGLE_CHARACTERS.test(trimmed)) return undefined
	const parts = trimmed
		.replace(/^[+-]/, '')
		.split(ANGLE_SEPARATORS)
		.filter((part) => part !== '')
	if (parts.length === 0 || parts.length > 3 || parts.some((part) => !NUMERIC_ANGLE.test(part))) return undefined
	if (/[+-]/.test(trimmed.slice(1))) return undefined
	const parsed = parseAngle(trimmed, { isHour: hours })
	if (parsed === undefined || !Number.isFinite(parsed)) return undefined
	return hours ? ((parsed % TAU) + TAU) % TAU : Math.max(-PIOVERTWO, Math.min(PIOVERTWO, parsed))
}

// Returns a plan with a target put back at an index of its targets (clamped to their count), such as the undo of its
// deletion, keeping every other edit since.
export function restoreTarget(plan: SequencerPlan, target: SequencerTarget, index: number): SequencerPlan {
	const targets = [...plan.targets]
	targets.splice(Math.min(index, targets.length), 0, target)
	return { ...plan, targets }
}

// Returns a plan with a block put back at an index of the blocks of the target of targetId (clamped to their count), such
// as the undo of its deletion, keeping every other edit since; unchanged when the target is gone.
export function restoreBlock(plan: SequencerPlan, targetId: string, block: SequencerBlock, index: number): SequencerPlan {
	return {
		...plan,
		targets: plan.targets.map((target) => {
			if (target.id !== targetId) return target
			const blocks = [...target.blocks]
			blocks.splice(Math.min(index, blocks.length), 0, block)
			return { ...target, blocks }
		}),
	}
}

// Returns what changed between the blocks of a target as saved and as drafted, in words named by the target: blocks added
// or deleted, counted, then that the rest were reordered or changed; empty when they are the same.
function blockChanges(saved: readonly SequencerBlock[], draft: readonly SequencerBlock[], name: string): string[] {
	const savedIds = new Set(saved.map((block) => block.id))
	const draftIds = new Set(draft.map((block) => block.id))
	const added = draft.filter((block) => !savedIds.has(block.id)).length
	const deleted = saved.filter((block) => !draftIds.has(block.id)).length
	const kept = (blocks: readonly SequencerBlock[], ids: ReadonlySet<string>) => blocks.filter((block) => ids.has(block.id))
	const before = kept(saved, draftIds)
	const after = kept(draft, savedIds)
	const changes: string[] = []
	const count = (n: number) => (n === 1 ? 'a block' : `${n} blocks`)
	if (added > 0) changes.push(`added ${count(added)} to ${name}`)
	if (deleted > 0) changes.push(`deleted ${count(deleted)} of ${name}`)
	if (before.map((block) => block.id).join() !== after.map((block) => block.id).join()) changes.push(`reordered the blocks of ${name}`)
	if (after.some((block) => JSON.stringify(block) !== JSON.stringify(before.find((each) => each.id === block.id)))) changes.push(`changed the blocks of ${name}`)
	return changes
}

// Returns what a draft changed of the plan as saved, in words, the edits Revert discards, such as "added M 42",
// "reordered the targets", "edited 47 Tuc", "changed the start"; empty when they are the same.
export function draftChanges(saved: SequencerPlan, draft: SequencerPlan): string[] {
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
	const changes: string[] = []
	if (saved.name !== draft.name) changes.push(`renamed it ${draft.name}`)
	if ((saved.notes ?? '') !== (draft.notes ?? '')) changes.push('changed its notes')
	const savedIds = new Set(saved.targets.map((target) => target.id))
	const draftIds = new Set(draft.targets.map((target) => target.id))
	for (const target of draft.targets) if (!savedIds.has(target.id)) changes.push(`added ${target.name}`)
	for (const target of saved.targets) if (!draftIds.has(target.id)) changes.push(`deleted ${target.name}`)
	const kept = (targets: readonly SequencerTarget[], ids: ReadonlySet<string>) => targets.filter((target) => ids.has(target.id)).map((target) => target.id)
	if (!same(kept(saved.targets, draftIds), kept(draft.targets, savedIds))) changes.push('reordered the targets')
	for (const target of draft.targets) {
		const before = saved.targets.find((each) => each.id === target.id)
		if (!before || same(before, target)) continue
		const name = before.name === target.name ? target.name : `${before.name} (now ${target.name})`
		changes.push(...blockChanges(before.blocks, target.blocks, name))
		if (!same({ ...before, blocks: [] }, { ...target, blocks: [] })) changes.push(`edited ${name}`)
	}
	if (!same(saved.start, draft.start)) changes.push('changed the start')
	if (!same(saved.end, draft.end)) changes.push('changed the end')
	if (!same(saved.triggers, draft.triggers) || !same(saved.settings, draft.settings)) changes.push('changed the settings of the tools')
	if (!same(saved.policies, draft.policies)) changes.push('changed the policies')
	return changes
}

// Returns a plan whose blocks of the same filter as a block, in every other target, take its exposure (seconds), count,
// binning, gain, offset, and readout mode, keeping their ids, switch, and batch; and how many blocks changed.
export function applyToFilter(plan: SequencerPlan, targetId: string, block: SequencerBlock): { readonly plan: SequencerPlan; readonly changed: number } {
	const { exposure, count, binning, gain, offset, readoutMode } = block
	let changed = 0
	const targets = plan.targets.map((target) => {
		if (target.id === targetId) return target
		const blocks = target.blocks.map((each) => {
			if (each.filter !== block.filter) return each
			changed++
			const { gain: _gain, offset: _offset, readoutMode: _readout, ...rest } = each
			return { ...rest, exposure, count, binning, ...(gain !== undefined && { gain }), ...(offset !== undefined && { offset }), ...(readoutMode !== undefined && { readoutMode }) }
		})
		return { ...target, blocks }
	})
	return { plan: { ...plan, targets }, changed }
}

// Returns how many blocks of other targets than targetId share the filter of a block, which applyToFilter would change.
export function sameFilterBlocks(plan: SequencerPlan, targetId: string, block: SequencerBlock) {
	return plan.targets.reduce((sum, target) => sum + (target.id === targetId ? 0 : target.blocks.filter((each) => each.filter === block.filter).length), 0)
}

// Returns what the start of a plan opens or changes that its end leaves so, in words, such as "the dome or roof stays
// open"; empty when the end undoes every step of the start.
export function leftOpen(plan: Pick<SequencerPlan, 'start' | 'end'>): string[] {
	const { start, end } = plan
	const left: string[] = []
	if (start.openDome && !end.closeDome) left.push('the dome or roof stays open')
	if (start.openCover && !end.closeCover) left.push('the cover stays open')
	if (start.unpark && !end.park) left.push('the mount stays unparked')
	if (start.cool && !end.warm) left.push('the camera stays cold')
	return left
}
