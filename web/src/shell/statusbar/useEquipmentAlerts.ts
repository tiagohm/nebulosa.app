import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../../equipment-control/control'
import { roleDevice } from '../../equipment/equipment'
import { useActiveServerIds, useWatchedDevices } from '../../equipment/useEquipment'
import { useActiveSite } from '../../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { type DeviceError, scopedDeviceErrors, scopedWarnings, type StatusWarning } from './selectors'

// What asks for the operator's attention on the equipment of the active profile, read from the stores of the tab: the
// failures of the devices of its open connections and the warnings of its setup, such as a mount reporting another site
// than the profile's. The status bar lists them, and the navigation rail marks Equipment while there is any.

// Failures and warnings of the equipment of the active profile.
export interface EquipmentAlerts {
	readonly errors: readonly DeviceError[]
	readonly warnings: readonly StatusWarning[]
}

// Returns the failures and warnings of the equipment of the active profile, kept current.
export function useEquipmentAlerts(): EquipmentAlerts {
	const serverIds = useActiveServerIds()
	const devices = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const profiles = useSnapshot(profileState)
	const observer = useActiveSite()
	const mount = roleDevice(activeSetup(activeProfile(profiles)), 'MOUNT', devices)
	const mountState = watchedDeviceState(control, 'mount', mount)
	return { errors: scopedDeviceErrors({ serverIds, devices, control }), warnings: scopedWarnings({ serverIds, mount, mountState, observer }) }
}
