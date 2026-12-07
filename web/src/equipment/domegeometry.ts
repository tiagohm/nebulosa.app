import type { DomeMeasurements } from 'api'
import { activeProfile, activeSetup, nestedObject, type ProfileState } from '../profile/profile'
import { DEFAULT_DOME_GEOMETRY, type DomeGeometryEntry, type Profile, type ProfileSettings } from '../profile/schema'

// Dome geometry of the Equipment Setup: the measurements of the setup's Dome and of the Mount inside it, with how closely and
// how often Nebulosa keeps the slit on the telescope, kept in the profile by the equipment of the dome and of the mount, so
// it follows the pair whatever connection reaches them. Entered by hand or filled from the measurements the dome's driver
// reports. Dome slaving by Nebulosa sends it when it is enabled; nothing here commands a device.

// Returns the geometry of a dome around a mount, both by equipment id, or undefined when none was entered.
export function domeGeometryEntry(settings: Pick<ProfileSettings, 'domeGeometry'>, domeId: string | undefined, mountId: string | undefined): DomeGeometryEntry | undefined {
	return domeId === undefined || mountId === undefined ? undefined : settings.domeGeometry?.[domeId]?.[mountId]
}

// Returns the geometry of the Dome around the Mount of the active setup of a profile, or undefined without both or an entry.
export function setupDomeGeometry(profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>): DomeGeometryEntry | undefined {
	const setup = activeSetup(profile)
	return domeGeometryEntry(profile.settings, setup.DOME?.equipmentId, setup.MOUNT?.equipmentId)
}

// Returns whether a geometry can turn a dome: a radius, a tolerance, and an interval above 0, every length finite.
export function usableDomeGeometry(entry: DomeGeometryEntry | undefined): entry is DomeGeometryEntry {
	if (!entry) return false
	const lengths = [entry.northDisplacement, entry.eastDisplacement, entry.upDisplacement, entry.otaOffset]
	return entry.radius > 0 && entry.tolerance > 0 && entry.interval > 0 && lengths.every(Number.isFinite)
}

// Returns the lengths of a geometry from the measurements a dome's driver reports, in metres.
export function domeGeometryFromMeasurements(measurements: DomeMeasurements): Pick<DomeGeometryEntry, 'radius' | 'northDisplacement' | 'eastDisplacement' | 'upDisplacement' | 'otaOffset'> {
	const { radius, northDisplacement, eastDisplacement, upDisplacement, otaOffset } = measurements
	return { radius, northDisplacement, eastDisplacement, upDisplacement, otaOffset }
}

// Replaces fields of the geometry of the Dome around the Mount of the active setup, starting from DEFAULT_DOME_GEOMETRY.
// Ignored without both.
export function setDomeGeometry(state: ProfileState, patch: Partial<DomeGeometryEntry>) {
	const profile = activeProfile(state)
	const setup = activeSetup(profile)
	const dome = setup.DOME?.equipmentId
	const mount = setup.MOUNT?.equipmentId
	if (dome === undefined || mount === undefined) return
	profile.settings.domeGeometry ??= {}
	const mounts = nestedObject(profile.settings.domeGeometry, dome)
	mounts[mount] = { ...DEFAULT_DOME_GEOMETRY, ...mounts[mount], ...patch }
}
