import type { DeviceResolution, DeviceSummary, Equipment } from 'api'
import { useSnapshot } from 'valtio'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { deviceState, openInventory } from './equipment'
import { deviceResolution, equipmentName, inventoryState } from './inventory'

// Line of a camera panel that says which equipment of the inventory its frames are recorded against, or its masters
// come from, and, while the device resolves to none (not linked yet, a conflict, or a device without identity), says why
// and opens the Inventory of the Equipment Setup, where devices are linked. The resolution is read from the mirror of the
// inventory of the server, which is what the wizards and the calibrators use, else from the device summary.

// Camera device of a panel, as its resolution names it.
export type EquipmentDevice = Pick<DeviceSummary, 'connectionId' | 'hardwareId' | 'equipmentId'>

// Returns the equipment a camera device resolves to, followed live, or undefined while it resolves to none.
export function useDeviceEquipment(device: EquipmentDevice | undefined) {
	const resolution = deviceResolution(useSnapshot(inventoryState), device)
	if (resolution) return resolution.status === 'resolved' ? resolution.equipmentId : undefined
	return device?.equipmentId
}

// Returns why a camera device must be linked to an equipment in the Inventory of the Equipment Setup before something is
// recorded against it, or undefined when it resolves to one, or when its resolution is not known yet.
export function equipmentWarning(resolution: Pick<DeviceResolution, 'status' | 'suggestion'> | undefined, equipment: readonly Pick<Equipment, 'id' | 'name'>[]) {
	switch (resolution?.status) {
		case 'conflict':
			return 'Another device present now is the same equipment'
		case 'unidentified':
			return 'This camera cannot be identified'
		case 'unresolved':
			return resolution.suggestion === undefined ? 'This camera is not linked to an equipment: link it in the Inventory' : `Link this camera in the Inventory: it is most likely ${equipmentName(equipment, resolution.suggestion)}`
		default:
			return undefined
	}
}

// Returns the warning of equipmentWarning for a camera device, followed live, or undefined.
export function useEquipmentWarning(device: EquipmentDevice | undefined) {
	const inventory = useSnapshot(inventoryState)
	return equipmentWarning(deviceResolution(inventory, device), inventory.equipment)
}

export interface EquipmentNoticeProps {
	// Camera device of the panel.
	readonly device: EquipmentDevice | undefined
	// What is recorded against the equipment, or comes from it, such as "Frames will be recorded against".
	readonly lead: string
}

// Equipment of a camera device, or why it has none yet.
export function EquipmentNotice({ device, lead }: EquipmentNoticeProps) {
	const { equipment } = useSnapshot(inventoryState)
	const equipmentId = useDeviceEquipment(device)
	const warning = useEquipmentWarning(device)

	if (equipmentId !== undefined) return <Notice>{`${lead} ${equipmentName(equipment, equipmentId)}.`}</Notice>
	if (warning === undefined) return null

	return (
		<Notice warning>
			{`${warning}. `}
			<LinkButton onClick={() => openInventory(deviceState)}>Open Inventory</LinkButton>
		</Notice>
	)
}
