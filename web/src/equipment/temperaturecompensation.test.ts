import { describe, expect, test } from 'bun:test'
import type { DeviceStateMap, DeviceSummary, ManagedDeviceType } from 'api'
import { proxy } from 'valtio'
import { type ControlStates, newControlRuntime } from '../equipment-control/control'
import { activeProfile, activeSetup, assignEquipment, newProfile, type ProfileState, selectConnection } from '../profile/profile'
import { DEFAULT_TEMPERATURE_COMPENSATION } from '../profile/schema'
import { deviceTemperature, setTemperatureCompensation, setupTemperatureCompensation, temperatureCompensationEntry, temperatureSourceDevice, temperatureSources, usableTemperatureCompensation } from './temperaturecompensation'

function load() {
	const state = proxy<ProfileState>({ profiles: [newProfile('Default')], activeId: '', open: false })
	state.activeId = state.profiles[0].id
	selectConnection(state, 'c')
	assignEquipment(state, 'FOCUSER', 'focuser')
	return state
}

function device(id: string, type: ManagedDeviceType, equipmentId?: string): DeviceSummary {
	return { id, type, name: id, connected: true, connectionId: 'c', hardwareId: id, interfaces: [type], driver: { executable: '', version: '' }, equipmentId }
}

function states(patch: { readonly [T in ManagedDeviceType]?: Record<string, Partial<DeviceStateMap[T]>> }): ControlStates {
	const result = newControlRuntime().states
	for (const [type, byId] of Object.entries(patch)) Object.assign(result[type as ManagedDeviceType], byId)
	return result
}

describe('temperature compensation', () => {
	test('is kept by the equipment of the focuser, starting from the defaults, and needs a coefficient to be usable', () => {
		const state = load()
		expect(setupTemperatureCompensation(activeProfile(state))).toBeUndefined()

		setTemperatureCompensation(state, { minimumMove: 25 })
		expect(setupTemperatureCompensation(activeProfile(state))).toEqual({ ...DEFAULT_TEMPERATURE_COMPENSATION, minimumMove: 25 })
		expect(usableTemperatureCompensation(setupTemperatureCompensation(activeProfile(state)))).toBeFalse()

		setTemperatureCompensation(state, { coefficient: -120, source: { type: 'weather', equipmentId: 'station' } })
		expect(usableTemperatureCompensation(setupTemperatureCompensation(activeProfile(state)))).toBeTrue()
		expect(temperatureCompensationEntry(activeProfile(state).settings, 'focuser')?.source).toEqual({ type: 'weather', equipmentId: 'station' })

		setTemperatureCompensation(state, { source: undefined })
		expect(setupTemperatureCompensation(activeProfile(state))?.source).toBeUndefined()
		expect(setupTemperatureCompensation(activeProfile(state))?.coefficient).toBe(-120)

		assignEquipment(state, 'FOCUSER', 'other')
		expect(setupTemperatureCompensation(activeProfile(state))).toBeUndefined()
	})

	test('lists the thermometers that report, never a cooled camera, focusers and stations first', () => {
		const devices = [device('cooled', 'camera', 'e1'), device('bare', 'camera', 'e2'), device('station', 'weather', 'e3'), device('probe', 'focuser', 'e4'), device('silent', 'focuser', 'e5'), device('unknown', 'focuser')]
		const s = states({
			camera: { cooled: { temperature: -10, canSetTemperature: true }, bare: { temperature: 21, canSetTemperature: false } },
			weather: { station: { temperature: 12 } },
			focuser: { probe: { temperature: 14 }, silent: {}, unknown: { temperature: 9 } },
		})

		expect(temperatureSources(devices, s).map((source) => source.id)).toEqual(['probe', 'station', 'bare'])
		expect(deviceTemperature(s, device('station', 'weather'))).toBe(12)
		expect(deviceTemperature(s, device('silent', 'focuser'))).toBeUndefined()
	})

	test("reads the chosen thermometer, else the focuser's probe, else the setup's Weather Station", () => {
		const state = load()
		assignEquipment(state, 'WEATHER', 'station')
		const setup = activeSetup(activeProfile(state))
		const devices = [device('f', 'focuser', 'focuser'), device('w', 'weather', 'station'), device('c', 'camera', 'camera')]

		expect(temperatureSourceDevice(undefined, setup, devices, states({ focuser: { f: { temperature: 14 } } }))?.id).toBe('f')
		expect(temperatureSourceDevice(undefined, setup, devices, states({ focuser: { f: {} } }))?.id).toBe('w')
		const chosen = { ...DEFAULT_TEMPERATURE_COMPENSATION, source: { type: 'camera' as const, equipmentId: 'camera' } }
		expect(temperatureSourceDevice(chosen, setup, devices, states({ focuser: { f: { temperature: 14 } } }))?.id).toBe('c')
		expect(temperatureSourceDevice({ ...chosen, source: { type: 'camera', equipmentId: 'gone' } }, setup, devices, states({}))).toBeUndefined()
	})
})
