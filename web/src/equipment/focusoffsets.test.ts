import { describe, expect, test } from 'bun:test'
import type { DeviceSummary } from 'api'
import { proxy } from 'valtio'
import { activeProfile, assignEquipment, newProfile, type ProfileState } from '../profile/profile'
import { clearDarkFilter, setDarkFilter } from './darkfilter'
import { sameFilterName } from './filterslots'
import { focusOffsetPreview, focusOffsetRows, focusOffsetSnapshot, hasFocusOffsets, relativeOffset, saveCalibratedOffsets, setFocusOffset, setupFocusOffsets, setupFocusOffsetTable } from './focusoffsets'

const WHEEL = { count: 4, names: ['L', 'Ha', ' oiii ', ''] }

function focuser(id: string, equipmentId: string): DeviceSummary {
	return { id, type: 'focuser', name: id, connected: true, connectionId: 'server', hardwareId: id, interfaces: ['focuser'], driver: { executable: '', version: '' }, equipmentId }
}

const RUNTIME = { devices: [focuser('focuser-1', 'focuser'), focuser('other-1', 'other')] }

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	assignEquipment(state, 'FILTER_WHEEL', 'wheel')
	assignEquipment(state, 'FOCUSER', 'focuser')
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
		expect(setupFocusOffsets(activeProfile(state), WHEEL, RUNTIME)).toEqual({ focuser: { connectionId: RUNTIME.devices[0].connectionId, deviceId: 'focuser-1' }, offsets: [null, 40, null, null] })
		expect(setupFocusOffsets(activeProfile(state), WHEEL, { devices: [] })).toBeUndefined()
		// The focuser is named on its own connection, whatever connection the wheel is on.
		expect(setupFocusOffsets(activeProfile(state), WHEEL, { devices: [{ ...RUNTIME.devices[0], connectionId: 'focuser-server' }] })?.focuser).toEqual({ connectionId: 'focuser-server', deviceId: 'focuser-1' })

		assignEquipment(state, 'FOCUSER', 'other')
		expect(hasFocusOffsets(setupFocusOffsetTable(activeProfile(state)), WHEEL)).toBeFalse()
		expect(setupFocusOffsets(activeProfile(state), WHEEL, RUNTIME)).toBeUndefined()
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

	test('the dark filter has no offset, even one saved before it was designated, and the preview says why the focuser stays', () => {
		const state = load()
		setFocusOffset(state, 0, 'L', 0)
		setFocusOffset(state, 1, 'Ha', 40)
		setFocusOffset(state, 2, 'OIII', 25)
		const table = setupFocusOffsetTable(activeProfile(state))
		expect(focusOffsetSnapshot(table, WHEEL, 2)).toEqual([0, 40, null, null])
		expect(focusOffsetRows(table, WHEEL, 2)[2]).toMatchObject({ slot: 2, dark: true, entry: { offset: 25 } })
		expect(hasFocusOffsets(table, WHEEL, 0)).toBeTrue()

		setDarkFilter(state, 2, 'oiii')
		expect(setupFocusOffsets(activeProfile(state), WHEEL, RUNTIME)?.offsets).toEqual([0, 40, null, null])
		// Clearing the designation brings the hidden offset back.
		clearDarkFilter(state)
		expect(setupFocusOffsets(activeProfile(state), WHEEL, RUNTIME)?.offsets).toEqual([0, 40, 25, null])

		const offsets = [0, 40, null, null]
		expect(focusOffsetPreview(offsets, WHEEL, 0, 2, 2)).toBe('The focuser stays: dark filter.')
		expect(focusOffsetPreview(offsets, WHEEL, 2, 1, 2)).toBe('The focuser stays: the dark filter has no focus offset. The focus is still the one of the filter you focused in.')
		expect(focusOffsetPreview(offsets, WHEEL, 0, 1, 2)).toBe('The focuser moves +40 steps.')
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
