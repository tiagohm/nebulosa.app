import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { activeProfile, assignEquipment, newProfile, type ProfileState, selectConnection } from '../profile/profile'
import { DEFAULT_DOME_GEOMETRY } from '../profile/schema'
import { domeGeometryEntry, domeGeometryFromMeasurements, setDomeGeometry, setupDomeGeometry, usableDomeGeometry } from './domegeometry'

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	selectConnection(state, 'c')
	assignEquipment(state, 'DOME', 'dome')
	assignEquipment(state, 'MOUNT', 'mount')
	return state
}

describe('dome geometry', () => {
	test('is kept by the equipment of the dome and of the mount, starting from the defaults', () => {
		const state = load()
		expect(setupDomeGeometry(activeProfile(state))).toBeUndefined()

		setDomeGeometry(state, { radius: 2.5, otaOffset: 0.3 })
		expect(setupDomeGeometry(activeProfile(state))).toEqual({ ...DEFAULT_DOME_GEOMETRY, radius: 2.5, otaOffset: 0.3 })
		expect(domeGeometryEntry(activeProfile(state).settings, 'dome', 'mount')?.radius).toBe(2.5)
		expect(domeGeometryEntry(activeProfile(state).settings, 'dome', 'other')).toBeUndefined()

		assignEquipment(state, 'MOUNT', 'other')
		expect(setupDomeGeometry(activeProfile(state))).toBeUndefined()
	})

	test('needs a radius to be usable, and takes the lengths the driver reports', () => {
		expect(usableDomeGeometry(undefined)).toBeFalse()
		expect(usableDomeGeometry(DEFAULT_DOME_GEOMETRY)).toBeFalse()
		expect(usableDomeGeometry({ ...DEFAULT_DOME_GEOMETRY, radius: 2 })).toBeTrue()
		expect(usableDomeGeometry({ ...DEFAULT_DOME_GEOMETRY, radius: 2, tolerance: 0 })).toBeFalse()

		const measurements = { radius: 3, shutterWidth: 1, northDisplacement: 0.1, eastDisplacement: -0.2, upDisplacement: 0.5, otaOffset: 0.4, otaSide: 'WEST' } as const
		expect(domeGeometryFromMeasurements(measurements)).toEqual({ radius: 3, northDisplacement: 0.1, eastDisplacement: -0.2, upDisplacement: 0.5, otaOffset: 0.4 })
	})
})
