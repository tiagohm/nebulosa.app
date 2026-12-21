import { describe, expect, test } from 'bun:test'
import type { RoleAvailability } from '../equipment/availability'
import { acquisitionFilterOptions, acquisitionFilterSlot, type AcquisitionFilterInput, resolveAcquisitionFilter } from './acquisitionfilter'

const WHEEL = { count: 6, names: ['L', 'R', ' Ha ', 'Dark', 'ha'] }
const DARK = 3
const READY: RoleAvailability = { status: 'ready' }
const BUSY: RoleAvailability = { status: 'busy', operations: [], message: 'The Filter Wheel is busy.' }
const FOCUS = { focuser: { connectionId: 'c', deviceId: 'focuser' }, offsets: [0, 10, 35, null, null, null] }

function resolve(patch: Partial<AcquisitionFilterInput>) {
	return resolveAcquisitionFilter({ filter: 'Ha', wheel: WHEEL, position: 0, dark: DARK, wheelAvailability: READY, ...patch })
}

describe('options', () => {
	test('name each slot once, an unnamed one by its number, and never the dark filter', () => {
		expect(acquisitionFilterOptions(WHEEL, DARK)).toEqual(['L', 'R', 'Ha', 'Slot 6'])
		expect(acquisitionFilterOptions(WHEEL)).toEqual(['L', 'R', 'Ha', 'Dark', 'Slot 6'])
		expect(acquisitionFilterOptions(undefined, DARK)).toEqual([])
	})

	test('a name is the first slot that has it, whatever the case and the blanks, and never the dark slot', () => {
		expect(acquisitionFilterSlot(WHEEL, 'ha', DARK)).toBe(2)
		expect(acquisitionFilterSlot(WHEEL, 'Slot 6', DARK)).toBe(5)
		expect(acquisitionFilterSlot(WHEEL, 'Dark', DARK)).toBeUndefined()
		expect(acquisitionFilterSlot(WHEEL, 'OIII', DARK)).toBeUndefined()
	})
})

describe('filter of the next capture', () => {
	test('the current filter sends nothing and never blocks', () => {
		expect(resolve({ filter: undefined, wheelAvailability: BUSY, wheel: undefined })).toEqual({})
	})

	test('a name resolves to its slot, with the name the wheel reports', () => {
		expect(resolve({})).toEqual({ request: { slot: 2, name: 'Ha' } })
		expect(resolve({ filter: 'r' })).toEqual({ request: { slot: 1, name: 'R' } })
	})

	test('the blockers come in order: the wheel, the name, then the focuser its offset moves', () => {
		const focuserAvailability: RoleAvailability = { status: 'disconnected', message: 'The Focuser is disconnected.' }
		expect(resolve({ filter: 'OIII', wheelAvailability: BUSY, focus: FOCUS, focuserAvailability })).toEqual({ blocker: 'The Filter Wheel is busy.' })
		expect(resolve({ filter: 'OIII', focus: FOCUS, focuserAvailability })).toEqual({ blocker: 'Filter OIII is not on the wheel.' })
		expect(resolve({ filter: 'Dark' })).toEqual({ blocker: 'Filter Dark is not on the wheel.' })
		expect(resolve({ wheel: undefined })).toEqual({ blocker: 'Filter Ha is not on the wheel.' })
		expect(resolve({ focus: FOCUS, focuserAvailability })).toEqual({ blocker: 'The Focuser is disconnected.' })
	})

	test('a focuser that is not ready blocks only a change that moves it', () => {
		const focuserAvailability: RoleAvailability = { status: 'busy', operations: [], message: 'The Focuser is busy.' }
		// The wheel already stands at the filter.
		expect(resolve({ position: 2, focus: FOCUS, focuserAvailability })).toEqual({ request: { slot: 2, name: 'Ha' } })
		// The filter in place, or the one chosen, has no offset.
		expect(resolve({ position: 5, focus: FOCUS, focuserAvailability })).toEqual({ request: { slot: 2, name: 'Ha' } })
		expect(resolve({ filter: 'Slot 6', focus: FOCUS, focuserAvailability })).toEqual({ request: { slot: 5, name: 'Slot 6' } })
		// No offsets, or a focuser ready.
		expect(resolve({ focuserAvailability })).toEqual({ request: { slot: 2, name: 'Ha' } })
		expect(resolve({ focus: FOCUS, focuserAvailability: READY })).toEqual({ request: { slot: 2, name: 'Ha' } })
	})
})
