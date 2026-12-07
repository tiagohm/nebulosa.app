import { expect, test } from 'bun:test'
import { type AutoFocusRun, AutoFocusHistoryStore, MAX_AUTOFOCUS_RUNS } from './autofocushistory.store'
import { AppDatabase } from './database'
import { insertEquipment } from './equipment.fixture'

function load() {
	const database = AppDatabase.memory()
	insertEquipment(database, 'focuser', 'focuser')
	insertEquipment(database, 'camera', 'camera')
	insertEquipment(database, 'wheel', 'wheel')
	return { database, store: new AutoFocusHistoryStore(database) }
}

function run(runId: string, endedAt: number, patch: Partial<AutoFocusRun> = {}): AutoFocusRun {
	return {
		runId,
		endedAt,
		focuserId: 'focuser',
		cameraId: 'camera',
		wheelId: 'wheel',
		focuserName: 'Focuser',
		cameraName: 'Camera',
		state: 'completed',
		filter: { slot: 0, name: 'L' },
		bestPosition: 50000,
		estimatedHfd: 2.1,
		verifiedHfd: 2.2,
		temperature: 12.5,
		temperatureSource: 'focuser',
		altitude: 0.7,
		fittingMode: 'HYPERBOLIC',
		stepSize: 100,
		excluded: false,
		samples: [
			[49800, 3.1],
			[50000, null],
		],
		...patch,
	}
}

test('a run reads back as saved, newest first, with its samples apart', () => {
	const { store } = load()
	store.insert(run('a', 1000))
	store.insert(run('b', 2000, { state: 'failed', bestPosition: undefined, error: 'the curve was rejected', wheelId: undefined, filter: undefined, temperature: undefined, temperatureSource: undefined }))

	const runs = store.list('focuser', { limit: 10 })
	expect(runs.map((entry) => entry.runId)).toEqual(['b', 'a'])
	expect(runs[0]).toEqual({ runId: 'b', endedAt: 2000, focuserId: 'focuser', cameraId: 'camera', focuserName: 'Focuser', cameraName: 'Camera', state: 'failed', estimatedHfd: 2.1, verifiedHfd: 2.2, altitude: 0.7, fittingMode: 'HYPERBOLIC', stepSize: 100, error: 'the curve was rejected', excluded: false })
	expect(runs[1]).not.toHaveProperty('samples')
	expect(store.get('a')?.samples).toEqual([
		[49800, 3.1],
		[50000, null],
	])
	expect(store.list('focuser', { since: 1500, limit: 10 }).map((entry) => entry.runId)).toEqual(['b'])
	expect(store.get('missing')).toBeUndefined()
})

test('the last focus is the newest completed run through the same filter of the same wheel that is not excluded', () => {
	const { store } = load()
	store.insert(run('old', 1000, { bestPosition: 49000 }))
	store.insert(run('red', 2000, { filter: { slot: 1, name: 'R' }, bestPosition: 49500 }))
	store.insert(run('new', 3000, { bestPosition: 50500 }))
	store.insert(run('failed', 4000, { state: 'failed', bestPosition: 51000 }))
	store.insert(run('bare', 5000, { wheelId: undefined, filter: undefined, bestPosition: 48000 }))
	store.insert(run('unknown wheel', 6000, { wheelId: undefined, bestPosition: 47000 }))

	expect(store.lastFocus('focuser', 'wheel', { slot: 0, name: 'L' })?.runId).toBe('new')
	expect(store.lastFocus('focuser', 'wheel', { slot: 1, name: 'R' })?.runId).toBe('red')
	expect(store.lastFocus('focuser', 'wheel', { slot: 1, name: 'Ha' })).toBeUndefined()
	expect(store.lastFocus('focuser', undefined, undefined)?.runId).toBe('bare')

	expect(store.setExcluded('new', true)).toMatchObject({ runId: 'new', excluded: true })
	expect(store.lastFocus('focuser', 'wheel', { slot: 0, name: 'L' })?.runId).toBe('old')
	expect(store.setExcluded('new', false)?.excluded).toBeFalse()
	expect(store.setExcluded('missing', true)).toBeUndefined()
})

test('only the newest runs of a focuser are kept, and removing its equipment removes them', () => {
	const { database, store } = load()
	for (let i = 0; i <= MAX_AUTOFOCUS_RUNS; i++) store.insert(run(`run-${i}`, i))
	const runs = store.list('focuser', { limit: MAX_AUTOFOCUS_RUNS + 10 })
	expect(runs).toHaveLength(MAX_AUTOFOCUS_RUNS)
	expect(runs.at(-1)?.runId).toBe('run-1')

	database.db.query("DELETE FROM equipment WHERE equipment_id = 'wheel'").run()
	expect(store.get('run-1')).not.toHaveProperty('wheelId')
	database.db.query("DELETE FROM equipment WHERE equipment_id = 'focuser'").run()
	expect(store.list('focuser', { limit: 10 })).toEqual([])
})
