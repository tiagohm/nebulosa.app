import type { AutoFocusRequest, DeviceSummary, TemperatureSourceType } from 'api'
import { type ControlStates, deviceStateOf } from '../equipment-control/control'
import { activeProfile, activeSetup, type ProfileState } from '../profile/profile'
import { DEFAULT_TEMPERATURE_COMPENSATION, type Profile, type ProfileSettings, type TemperatureCompensationEntry } from '../profile/schema'
import { roleDevice } from './equipment'
import type { EquipmentSetup } from './roles'

// Temperature compensation of the Equipment Setup: how the best focus of the setup's Focuser follows the temperature, in steps
// per °C, which thermometer stands for the temperature of the tube, and the smallest and largest moves Nebulosa makes to
// follow it, kept in the profile by the equipment of the focuser, so it follows the focuser whatever connection reaches it.
// The thermometer is the focuser's own probe unless another device of the equipment is chosen: a focuser, a camera without
// a cooler, or a weather station; without a probe, the setup's Weather Station. Auto Focus records the temperature of that
// thermometer, and temperature compensation by Nebulosa sends the entry when it is enabled; nothing here commands a device.

// Device types a thermometer is read from, in the order the sources are listed.
export const TEMPERATURE_SOURCE_TYPES: readonly TemperatureSourceType[] = ['focuser', 'weather', 'camera']

// Returns the temperature compensation of a focuser, by equipment id, or undefined when none was entered.
export function temperatureCompensationEntry(settings: Pick<ProfileSettings, 'temperatureCompensation'>, focuserId: string | undefined): TemperatureCompensationEntry | undefined {
	return focuserId === undefined ? undefined : settings.temperatureCompensation?.[focuserId]
}

// Returns the temperature compensation of the Focuser of the active setup of a profile, or undefined without one or an entry.
export function setupTemperatureCompensation(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): TemperatureCompensationEntry | undefined {
	return temperatureCompensationEntry(profile.settings, activeSetup(profile).FOCUSER?.equipmentId)
}

// Returns whether an entry can move a focuser: a coefficient other than 0, a minimum move of at least 0, and a positive
// maximum, every value finite.
export function usableTemperatureCompensation(entry: TemperatureCompensationEntry | undefined): entry is TemperatureCompensationEntry {
	if (!entry) return false
	return Number.isFinite(entry.coefficient) && entry.coefficient !== 0 && Number.isFinite(entry.minimumMove) && entry.minimumMove >= 0 && Number.isFinite(entry.maximumTotal) && entry.maximumTotal > 0
}

// Replaces fields of the temperature compensation of the Focuser of the active setup, starting from
// DEFAULT_TEMPERATURE_COMPENSATION; a source of undefined goes back to the default one. Ignored without a Focuser.
export function setTemperatureCompensation(state: ProfileState, patch: Partial<TemperatureCompensationEntry>) {
	const profile = activeProfile(state)
	const focuser = activeSetup(profile).FOCUSER?.equipmentId
	if (focuser === undefined) return
	profile.settings.temperatureCompensation ??= {}
	profile.settings.temperatureCompensation[focuser] = { ...DEFAULT_TEMPERATURE_COMPENSATION, ...profile.settings.temperatureCompensation[focuser], ...patch }
}

// Returns the temperature a device reads, °C: the probe of a focuser, the ambient reading of a weather station, or the
// sensor of a camera; undefined while it reports none.
export function deviceTemperature(states: Readonly<ControlStates>, device: Pick<DeviceSummary, 'type' | 'id'>): number | undefined {
	switch (device.type) {
		case 'focuser':
			return deviceStateOf(states, 'focuser', device.id)?.temperature
		case 'weather':
			return deviceStateOf(states, 'weather', device.id)?.temperature
		case 'camera':
			return deviceStateOf(states, 'camera', device.id)?.temperature
		default:
			return undefined
	}
}

// Returns whether a device's thermometer can stand for the temperature of the tube: a focuser or a weather station, or a
// camera that reports no cooler, since a cooled sensor reads its own temperature, not the air's.
export function isTemperatureSource(states: Readonly<ControlStates>, device: Pick<DeviceSummary, 'type' | 'id'>): boolean {
	if (device.type === 'focuser' || device.type === 'weather') return true
	if (device.type !== 'camera') return false
	const camera = deviceStateOf(states, 'camera', device.id)
	return camera !== undefined && camera.cooler === undefined && !camera.canSetTemperature
}

// Returns the devices of the watched connection whose thermometer can be chosen as a source, that resolve to equipment and
// report a temperature now, in TEMPERATURE_SOURCE_TYPES order.
export function temperatureSources(devices: readonly DeviceSummary[], states: Readonly<ControlStates>): DeviceSummary[] {
	const sources = devices.filter((device) => device.equipmentId !== undefined && isTemperatureSource(states, device) && deviceTemperature(states, device) !== undefined)
	return sources.sort((a, b) => TEMPERATURE_SOURCE_TYPES.indexOf(a.type as TemperatureSourceType) - TEMPERATURE_SOURCE_TYPES.indexOf(b.type as TemperatureSourceType))
}

// Returns the device whose thermometer an entry reads among the watched connection's devices: the chosen one, else the
// setup's Focuser when it reports a temperature, else the setup's Weather Station; undefined when none is present.
export function temperatureSourceDevice(entry: TemperatureCompensationEntry | undefined, setup: Readonly<EquipmentSetup>, devices: readonly DeviceSummary[], states: Readonly<ControlStates>): DeviceSummary | undefined {
	const source = entry?.source
	if (source) return devices.find((device) => device.equipmentId === source.equipmentId && device.type === source.type)
	const focuser = roleDevice(setup, 'FOCUSER', { devices })
	if (focuser && deviceTemperature(states, focuser) !== undefined) return focuser
	return roleDevice(setup, 'WEATHER', { devices })
}

// Returns what an Auto Focus request carries of the temperature compensation of the profile's Equipment Setup
// (autoFocusRequest's temperature): the thermometer it reads among the watched connection's devices
// (temperatureSourceDevice), read at every sample, and the coefficient, in steps per °C, that corrects the last focus the
// session may start at; each is absent when there is none.
export function autoFocusTemperature(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>, devices: readonly DeviceSummary[], states: Readonly<ControlStates>): Pick<AutoFocusRequest, 'temperatureSource' | 'coefficient'> {
	const compensation = setupTemperatureCompensation(profile)
	const thermometer = temperatureSourceDevice(compensation, activeSetup(profile), devices, states)
	return { ...(thermometer && { temperatureSource: { type: thermometer.type as TemperatureSourceType, connectionId: thermometer.connectionId, deviceId: thermometer.id } }), ...(compensation?.coefficient && { coefficient: compensation.coefficient }) }
}
