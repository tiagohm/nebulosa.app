import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { activeProfile, profileState } from '../profile/profile'
import { Notice } from '../ui/Notice'
import { setupDarkSlot } from './darkfilter'
import { filterSlotName } from './filterslots'
import type { RoleDevice } from './useEquipment'

// Guard of the tools that need light: a warning while the Filter Wheel of the Equipment Setup stands at its dark filter,
// which a failed restore after light-blocked frames, a server restart, or a manual change can leave it at. It only warns:
// the operator may mean it, and the tool decides nothing from it.

export interface DarkFilterGuardProps {
	// Filter Wheel of the setup as the tool resolves it; absent or unassigned shows nothing.
	readonly wheel?: Pick<RoleDevice, 'device' | 'status'>
}

// Warning that the setup's wheel stands at the dark filter, or nothing.
export function DarkFilterGuard({ wheel }: DarkFilterGuardProps) {
	const control = useSnapshot(controlRuntime)
	const profiles = useSnapshot(profileState)
	const state = wheel && wheel.status !== 'notSelected' ? watchedDeviceState(control, 'wheel', wheel.device) : undefined
	const slots = state?.connected && state.count > 0 ? state : undefined
	const dark = setupDarkSlot(activeProfile(profiles), slots)
	if (!slots || dark === undefined || slots.position !== dark) return null
	return <Notice warning>{`The Filter Wheel stands at the dark filter (slot ${dark + 1}: ${filterSlotName(slots, dark)}), which blocks the light.`}</Notice>
}
