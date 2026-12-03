import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { activeProfile, assignDevice, newProfile, type ProfileState, selectConnection } from '../profile/profile'
import { clearDarkFilter, darkFilterRequest, darkFilterStatus, proposedDarkSlot, setDarkFilter, setupDarkFilter, setupDarkSlot } from './darkfilter'

const WHEEL = { count: 4, names: ['L', 'Ha', 'OIII', ' Dark '] }

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	selectConnection(state, 'c')
	assignDevice(state, 'FILTER_WHEEL', { id: 'wheel', name: 'Wheel' })
	return state
}

describe('dark filter', () => {
	test('a designation keeps the name of its slot and is usable while the wheel names the slot so', () => {
		const state = load()
		expect(setupDarkFilter(activeProfile(state))).toBeUndefined()
		expect(darkFilterStatus(undefined, WHEEL)).toBe('none')

		setDarkFilter(state, 3, ' Dark ')
		const entry = setupDarkFilter(activeProfile(state))
		expect(entry).toEqual({ slot: 3, name: 'Dark' })
		expect(darkFilterStatus(entry, WHEEL)).toBe('usable')
		expect(darkFilterStatus(entry, { count: 4, names: ['L', 'Ha', 'OIII', 'dark'] })).toBe('usable')
		expect(darkFilterRequest(entry, WHEEL)).toEqual({ slot: 3, name: 'Dark' })
		expect(setupDarkSlot(activeProfile(state), WHEEL)).toBe(3)
	})

	test('a renamed or missing slot makes the designation stale, and an unreported wheel offline', () => {
		const entry = { slot: 3, name: 'Dark' }
		expect(darkFilterStatus(entry, { count: 4, names: ['L', 'Ha', 'OIII', 'SII'] })).toBe('stale')
		expect(darkFilterStatus(entry, { count: 3, names: ['L', 'Ha', 'OIII'] })).toBe('stale')
		expect(darkFilterStatus(entry, undefined)).toBe('offline')
		expect(darkFilterRequest(entry, { count: 4, names: ['L', 'Ha', 'OIII', 'SII'] })).toBeUndefined()
		expect(darkFilterRequest(entry, undefined)).toBeUndefined()
		// An unnamed slot is "Slot n", as the wheel commands name it.
		expect(darkFilterStatus({ slot: 1, name: 'Slot 2' }, { count: 2, names: [] })).toBe('usable')
	})

	test('a designation belongs to its wheel and is cleared', () => {
		const state = load()
		setDarkFilter(state, 3, 'Dark')
		assignDevice(state, 'FILTER_WHEEL', { id: 'other', name: 'Other' })
		expect(setupDarkFilter(activeProfile(state))).toBeUndefined()

		assignDevice(state, 'FILTER_WHEEL', { id: 'wheel', name: 'Wheel' })
		expect(setupDarkFilter(activeProfile(state))).toEqual({ slot: 3, name: 'Dark' })
		clearDarkFilter(state)
		expect(setupDarkFilter(activeProfile(state))).toBeUndefined()
	})

	test('a slot named as opaque is proposed, never chosen', () => {
		expect(proposedDarkSlot(['L', 'R', 'G', 'B', 'Ha', 'SII', 'OIII', 'Dark'])).toBe(7)
		expect(proposedDarkSlot(['L', 'Blank', 'Opaque'])).toBe(1)
		expect(proposedDarkSlot(['L', 'Shutter'])).toBe(1)
		expect(proposedDarkSlot(['L', 'Darkness'])).toBeUndefined()
		expect(proposedDarkSlot(['L', 'R'])).toBeUndefined()
	})
})
