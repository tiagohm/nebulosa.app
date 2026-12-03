import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AppDatabase } from './database'
import { insertEquipment } from './equipment.fixture'
import { DEFAULT_FOCUSER_BACKLASH, FocuserBacklashStore } from './focuserbacklash'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-backlash-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

// A database in memory with the focusers 'f' and 'g'.
function focusers(database = AppDatabase.memory()) {
	insertEquipment(database, 'f', 'focuser')
	insertEquipment(database, 'g', 'focuser')
	return database
}

test('a focuser never saved, or without equipment, has the compensation disabled', () => {
	const store = new FocuserBacklashStore(focusers())
	expect(store.get('f')).toEqual(DEFAULT_FOCUSER_BACKLASH)
	expect(store.get(undefined)).toEqual(DEFAULT_FOCUSER_BACKLASH)
})

test('saved settings survive a restart and belong to the equipment of one focuser', () => {
	const file = join(root, 'restart', 'nebulosa.sqlite')
	const database = focusers(new AppDatabase(file))
	const outcome = new FocuserBacklashStore(database).save('f', { enabled: true, mode: 'ABSOLUTE', backlashIn: 40, backlashOut: 25 }, 0)
	expect(outcome).toEqual({ status: 'saved', settings: { enabled: true, mode: 'ABSOLUTE', backlashIn: 40, backlashOut: 25, revision: 1 } })
	database.close()

	const reopened = new AppDatabase(file)
	const restarted = new FocuserBacklashStore(reopened)
	expect(restarted.get('f')).toEqual({ enabled: true, mode: 'ABSOLUTE', backlashIn: 40, backlashOut: 25, revision: 1 })
	expect(restarted.get('g')).toEqual(DEFAULT_FOCUSER_BACKLASH)
	reopened.close()
})

test('the settings of a focuser are deleted with its equipment', () => {
	const database = focusers()
	const store = new FocuserBacklashStore(database)
	store.save('f', { enabled: true, mode: 'OVERSHOOT', backlashIn: 10, backlashOut: 10 }, 0)
	database.db.query("DELETE FROM equipment WHERE equipment_id = 'f'").run()
	expect(store.get('f')).toEqual(DEFAULT_FOCUSER_BACKLASH)
})

test('a save from an outdated revision is refused', () => {
	const store = new FocuserBacklashStore(focusers())
	store.save('f', { enabled: true, mode: 'OVERSHOOT', backlashIn: 10, backlashOut: 10 }, 0)
	const outcome = store.save('f', { enabled: false, mode: 'OVERSHOOT', backlashIn: 0, backlashOut: 0 }, 0)
	expect(outcome).toEqual({ status: 'conflict', settings: { enabled: true, mode: 'OVERSHOOT', backlashIn: 10, backlashOut: 10, revision: 1 } })
})

test('a save that cannot be written throws and changes nothing', () => {
	const database = focusers()
	const store = new FocuserBacklashStore(database)
	database.db.run('PRAGMA query_only = ON')
	expect(() => store.save('f', { enabled: true, mode: 'OVERSHOOT', backlashIn: 10, backlashOut: 10 }, 0)).toThrow()
	expect(store.get('f')).toEqual(DEFAULT_FOCUSER_BACKLASH)
})
