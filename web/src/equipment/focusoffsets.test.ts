import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { activeProfile, assignDevice, newProfile, type ProfileState, selectConnection } from '../profile/profile'
import { focusOffsetPreview, focusOffsetRows, focusOffsetSnapshot, hasFocusOffsets, relativeOffset, saveCalibratedOffsets, sameFilterName, setFocusOffset, setupFocusOffsets, setupFocusOffsetTable } from './focusoffsets'

const WHEEL = { count: 4, names: ['L', 'Ha', ' oiii ', ''] }

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	selectConnection(state, 'c')
	assignDevice(state, 'FILTER_WHEEL', { id: 'wheel', name: 'Wheel' })
	assignDevice(state, 'FOCUSER', { id: 'focuser', name: 'Focuser' })
	return state
}

describe('focus offsets', () => {
	test('names are compared without case and surrounding blanks', () => {
		expect(sameFilterName(' Ha', 'ha ')).toBeTrue()
		expect(sameFilterName('Ha', 'SII')).toBeFalse()
	})

	test('an offset is saved for the slot name, and a renamed slot makes it stale and unknown', () => {
		const state = load()
		setFocusOffset(state, 0, 'L', 0)
		setFocusOffset(state, 1, 'Ha', 40.4)
		setFocusOffset(state, 2, 'OIII', 25)
		const table = setupFocusOffsetTable(activeProfile(state))
		expect(table).toEqual({ 0: { name: 'L', offset: 0 }, 1: { name: 'Ha', offset: 40 }, 2: { name: 'OIII', offset: 25 } })
		expect(focusOffsetSnapshot(table, WHEEL)).toEqual([0, 40, 25, null])

		const renamed = { count: 4, names: ['L', 'SII', 'OIII', ''] }
		expect(focusOffsetRows(table, renamed)[1]).toMatchObject({ slot: 1, name: 'SII', stale: true })
		expect(focusOffsetSnapshot(table, renamed)).toEqual([0, null, 25, null])

		setFocusOffset(state, 1, 'SII', undefined)
		expect(setupFocusOffsetTable(activeProfile(state))[1]).toBeUndefined()
	})

	test('the rows of an unreported wheel are the saved ones, in slot order', () => {
		const state = load()
		setFocusOffset(state, 2, 'OIII', 25)
		setFocusOffset(state, 0, 'L', 0)
		expect(focusOffsetRows(setupFocusOffsetTable(activeProfile(state)), undefined).map((row) => [row.slot, row.name])).toEqual([
			[0, 'L'],
			[2, 'OIII'],
		])
	})

	test('the offsets of another focuser or without a focuser are not the setup’s', () => {
		const state = load()
		setFocusOffset(state, 1, 'Ha', 40)
		expect(setupFocusOffsets(activeProfile(state), WHEEL, 'server')).toEqual({ focuser: { connectionId: 'server', deviceId: 'focuser' }, offsets: [null, 40, null, null] })
		expect(setupFocusOffsets(activeProfile(state), WHEEL, undefined)).toBeUndefined()

		assignDevice(state, 'FOCUSER', { id: 'other', name: 'Other' })
		expect(hasFocusOffsets(setupFocusOffsetTable(activeProfile(state)), WHEEL)).toBeFalse()
		expect(setupFocusOffsets(activeProfile(state), WHEEL, 'server')).toBeUndefined()
	})

	test('the preview says what the change does to the focuser', () => {
		const offsets = [0, 40, null, -10]
		expect(focusOffsetPreview(offsets, WHEEL, 0, 1)).toBe('The focuser moves +40 steps.')
		expect(focusOffsetPreview(offsets, WHEEL, 1, 3)).toBe('The focuser moves −50 steps.')
		expect(focusOffsetPreview(offsets, WHEEL, 0, 2)).toBe('The focuser does not move: no focus offset for oiii.')
		expect(focusOffsetPreview(offsets, WHEEL, 2, 0)).toBe('The focuser does not move: no focus offset for oiii.')
		expect(focusOffsetPreview(offsets, WHEEL, 1, 1)).toBe('The focuser does not move.')
		expect(focusOffsetPreview([5, 5], WHEEL, 0, 1)).toBe('The focuser does not move: both filters have the same offset.')
	})

	test('offsets are shown relative to a filter, and a calibration keeps the reference', () => {
		const state = load()
		setFocusOffset(state, 0, 'L', 100)
		setFocusOffset(state, 3, 'Slot 4', 130)
		expect(relativeOffset(setupFocusOffsetTable(activeProfile(state)), 0, 3)).toBe(30)
		expect(relativeOffset(setupFocusOffsetTable(activeProfile(state)), 1, 3)).toBeUndefined()

		saveCalibratedOffsets(state, 0, [{ slot: 1, offset: 40 }, { slot: 2 }], WHEEL)
		expect(setupFocusOffsetTable(activeProfile(state))).toEqual({ 0: { name: 'L', offset: 100 }, 1: { name: 'Ha', offset: 140 }, 3: { name: 'Slot 4', offset: 130 } })

		saveCalibratedOffsets(state, 2, [{ slot: 1, offset: -5 }], WHEEL)
		expect(setupFocusOffsetTable(activeProfile(state))).toMatchObject({ 1: { name: 'Ha', offset: -5 }, 2: { name: 'oiii', offset: 0 } })
	})
})
