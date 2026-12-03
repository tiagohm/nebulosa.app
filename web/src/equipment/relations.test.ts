import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { activeProfile, assignDevice, newProfile, type ProfileState, selectConnection, setGuideCameraRotates } from '../profile/profile'
import { isRoleEnd, relationEndLabel, unansweredRelations } from './relations'

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	selectConnection(state, 'c')
	return state
}

describe('relations', () => {
	test('ends are named by role or by optics', () => {
		expect(isRoleEnd('ROTATOR')).toBeTrue()
		expect(isRoleEnd('MAIN_TELESCOPE')).toBeFalse()
		expect(relationEndLabel('GUIDE_CAMERA')).toBe('Guide Camera')
		expect(relationEndLabel('GUIDE_TELESCOPE')).toBe('Guide Telescope')
	})

	test('the off-axis guider waits for an answer only while a guide camera and a rotator are assigned', () => {
		const state = load()
		expect(unansweredRelations(activeProfile(state))).toEqual([])

		assignDevice(state, 'GUIDE_CAMERA', { id: 'guide', name: 'Guide' })
		expect(unansweredRelations(activeProfile(state))).toEqual([])

		assignDevice(state, 'ROTATOR', { id: 'rot', name: 'Rotator' })
		expect(unansweredRelations(activeProfile(state))).toEqual(['offAxisGuider'])

		setGuideCameraRotates(state, false)
		expect(unansweredRelations(activeProfile(state))).toEqual([])
	})
})
