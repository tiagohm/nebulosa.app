import { expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { samplePlan, sampleBlock, sampleTarget } from './sequencer.fixture'
import { exportSequencerPlan, importSequencerPlan, progressChanges, SEQUENCER_PLAN_SCHEMA_VERSION, sameFilter, sequencerPlanErrors } from './sequencer.plan'

test('a draft without targets is valid, and broken ranges, times, and repeated ids are named', () => {
	expect(sequencerPlanErrors(samplePlan({ targets: [] }))).toEqual([])
	expect(sequencerPlanErrors(samplePlan())).toEqual([])

	const errors = sequencerPlanErrors(
		samplePlan({
			name: ' ',
			policies: { onTargetFailure: 'nextTarget', stepAttempts: 6, deviceLossWaitMinutes: 61 },
			targets: [sampleTarget({ rightAscension: 7, declination: 2, window: { horizon: false, notBefore: '25:00' }, blocks: [sampleBlock({ exposure: 0, count: 0, binning: 0, batch: 0 })] }), sampleTarget({ name: '', blocks: [sampleBlock()] })],
		}),
	)

	expect(errors).toEqual([
		'The plan has no name',
		'The attempts per step must be 1 to 5',
		'The wait for a lost device must be 0 to 60 minutes',
		'The right ascension of M 42 is out of range',
		'The declination of M 42 is out of range',
		'The times of M 42 must be HH:mm',
		'A block of M 42 has no exposure',
		'A block of M 42 wants no frame',
		'A block of M 42 has an invalid binning',
		'A block of M 42 has an invalid batch',
		'A target has no name',
		'A target repeats the id of another target',
		'A block of A target repeats the id of another block',
	])
})

test('filters are compared ignoring case and surrounding blanks', () => {
	expect(sameFilter(' Ha ', 'ha')).toBeTrue()
	expect(sameFilter('Ha', 'OIII')).toBeFalse()
	expect(sameFilter(undefined, undefined)).toBeTrue()
	expect(sameFilter('L', undefined)).toBeFalse()
})

test('another filter, binning, or readout mode resets a block, other changes keep it, and a deleted block is removed', () => {
	const previous = samplePlan({ targets: [sampleTarget({ blocks: [sampleBlock({ id: 'a' }), sampleBlock({ id: 'b' }), sampleBlock({ id: 'c' }), sampleBlock({ id: 'd' }), sampleBlock({ id: 'e' })] })] })
	const next = samplePlan({
		targets: [sampleTarget({ blocks: [sampleBlock({ id: 'a', filter: 'R' }), sampleBlock({ id: 'b', binning: 2 }), sampleBlock({ id: 'c', readoutMode: 'High' }), sampleBlock({ id: 'd', exposure: 60, gain: 100, offset: 10, count: 30, batch: 3, enabled: false, filter: ' l ' })] })],
	})

	expect(progressChanges(previous, next)).toEqual({ reset: ['a', 'b', 'c'], removed: ['e'] })
})

test('an exported plan imports under a new id with the ids of its targets and blocks, and another schema version is refused', () => {
	const target = sampleTarget()
	const plan = samplePlan({ targets: [{ ...target, window: { ...target.window, minimumMoonSeparation: deg(40) } }], triggers: { ...samplePlan().triggers, autoFocus: { afterHfdIncrease: { percent: 15, frames: 5 }, afterFlip: false, firstUseOfEachFilter: false } } })
	const file = exportSequencerPlan(plan)
	expect(file).toEqual({ format: 'nebulosa.sequencer-plan', schemaVersion: 4, plan })

	const imported = importSequencerPlan(JSON.parse(JSON.stringify(file)), 'new')
	expect(imported).toEqual({ ok: true, plan: { ...plan, id: 'new' } })

	// A plan of schema 3 has no HFD criterion of Auto Focus; it is refused, never migrated.
	expect(importSequencerPlan({ ...file, schemaVersion: 3 }, 'new')).toMatchObject({ ok: false, code: 'schemaVersion', error: 'The plan was made by another version of Nebulosa' })
	expect(importSequencerPlan({ ...file, schemaVersion: SEQUENCER_PLAN_SCHEMA_VERSION + 1 }, 'new')).toMatchObject({ ok: false, code: 'schemaVersion' })
	expect(importSequencerPlan({ ...file, format: 'other' } as never, 'new')).toMatchObject({ ok: false, code: 'invalidFormat' })
})
