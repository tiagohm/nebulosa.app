import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../../equipment-control/control'
import { roleDevice, roleStatus } from '../../equipment/equipment'
import { type EquipmentRole, ROLES } from '../../equipment/roles'
import { useActiveServerIds, useClosedEquipment, useWatchedDevices } from '../../equipment/useEquipment'
import { useActiveSite } from '../../location/useLocation'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { type DeviceError, roleAbsent, scopedDeviceErrors, scopedWarnings, type StatusWarning } from './selectors'

// What asks for the operator's attention on the equipment of the active profile, read from the stores of the tab: the
// failures of the devices of its open connections, the roles of its setup whose device is assigned but not connected, and
// the warnings of its setup, such as a mount reporting another site than the profile's. The status bar lists the
// failures and the warnings and draws the chip of an absent device in red, and the navigation rail marks Equipment while
// there is any of the three.

// Failures and warnings of the equipment of the active profile.
export interface EquipmentAlerts {
	readonly errors: readonly DeviceError[]
	// Roles whose device is assigned but not connected, known only once the device lists of the profile's open connections
	// are, so nothing is said before them or while no connection is open.
	readonly absent: readonly EquipmentRole[]
	readonly warnings: readonly StatusWarning[]
}

// Returns the failures and warnings of the equipment of the active profile, kept current.
export function useEquipmentAlerts(): EquipmentAlerts {
	const serverIds = useActiveServerIds()
	const devices = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const profiles = useSnapshot(profileState)
	const observer = useActiveSite()
	const closed = useClosedEquipment()
	const setup = activeSetup(activeProfile(profiles))
	const mount = roleDevice(setup, 'MOUNT', devices)
	const mountState = watchedDeviceState(control, 'mount', mount)
	const absent = serverIds.length > 0 && !devices.loading ? ROLES.map(({ role }) => role).filter((role) => roleAbsent(roleStatus(setup, role, devices, closed))) : []
	return { errors: scopedDeviceErrors({ serverIds, devices, control }), absent, warnings: scopedWarnings({ serverIds, mount, mountState, observer }) }
}
