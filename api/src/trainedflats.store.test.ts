import { expect, test } from 'bun:test'
import { AppDatabase } from './database'
import { insertEquipment } from './equipment.fixture'
import { type TrainedFlatKey, TrainedFlatStore } from './trainedflats.store'

function load() {
	const database = AppDatabase.memory()
	insertEquipment(database, 'camera', 'camera')
	insertEquipment(database, 'panel', 'flatPanel')
	return { database, store: new TrainedFlatStore(database) }
}

const KEY: TrainedFlatKey = { cameraId: 'camera', panelId: 'panel', filterName: 'L', binX: 1, binY: 1, gain: 100, offset: 10, readoutMode: '', search: 'exposure', fixed: 40 }

test('a configuration is trained once, replaced by the next training, and found only by its whole key', () => {
	const { store } = load()
	expect(store.find(KEY)).toBeUndefined()

	const first = store.save(KEY, 0.24, 25000, 1000)
	expect(store.find(KEY)).toEqual(first)
	const second = store.save(KEY, 0.3, 26000, 2000)
	expect(store.find(KEY)).toMatchObject({ trainedId: second.trainedId, found: 0.3, level: 26000, updatedAt: 2000 })
	expect(store.list('camera')).toHaveLength(1)

	expect(store.find({ ...KEY, fixed: 41 })).toBeUndefined()
	expect(store.find({ ...KEY, gain: 0 })).toBeUndefined()
	expect(store.find({ ...KEY, search: 'brightness' })).toBeUndefined()

	// Without a panel nothing stays fixed in an exposure search: an absent panel and brightness match only themselves.
	const bare: TrainedFlatKey = { ...KEY, panelId: undefined, fixed: undefined }
	expect(store.find(bare)).toBeUndefined()
	store.save(bare, 0.5, 24000)
	expect(store.find(bare)).toMatchObject({ found: 0.5 })
	expect(store.find(bare)).not.toHaveProperty('panelId')
	const found = store.list('camera').map((entry) => entry.found)
	expect(found.toSorted((a, b) => a - b)).toEqual([0.3, 0.5])
})

test('a value is forgotten by its id, and the deletion of its camera or panel removes it', () => {
	const { database, store } = load()
	const saved = store.save(KEY, 0.24, 25000)
	expect(store.remove('missing')).toBeUndefined()
	expect(store.remove(saved.trainedId)).toEqual(saved)
	expect(store.find(KEY)).toBeUndefined()

	store.save(KEY, 0.24, 25000)
	database.db.query("DELETE FROM equipment WHERE equipment_id = 'panel'").run()
	expect(store.list('camera')).toEqual([])
})
