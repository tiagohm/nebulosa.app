import type { DeviceResolution, DeviceSummary, Equipment } from 'api'
import { useSnapshot } from 'valtio'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { deviceState, openEquipmentSetup } from './equipment'
import { deviceResolution, equipmentName, inventoryState } from './inventory'

// Line of a camera panel that says which equipment of the inventory its frames are recorded against, or its masters
// come from, and, while the device resolves to none the server can create on start (a pending suggestion, a conflict, or
// a device without identity), says why and opens the Equipment Setup. The resolution is read from the mirror of the
// inventory of the server, which is what the wizards and the calibrators use, else from the device summary.

// Camera device of a panel, as its resolution names it.
export type EquipmentDevice = Pick<DeviceSummary, 'connectionId' | 'hardwareId' | 'equipmentId'>

// Returns the equipment a camera device resolves to, followed live, or undefined while it resolves to none.
export function useDeviceEquipment(device: EquipmentDevice | undefined) {
	const resolution = deviceResolution(useSnapshot(inventoryState), device)
	if (resolution) return resolution.status === 'resolved' ? resolution.equipmentId : undefined
	return device?.equipmentId
}

// Returns why the equipment of a camera device must be resolved in the Equipment Setup before something is recorded
// against it, or undefined when it resolves, or the server creates its equipment once it is connected or used.
export function equipmentWarning(resolution: Pick<DeviceResolution, 'status' | 'suggestion'> | undefined, equipment: readonly Pick<Equipment, 'id' | 'name'>[]) {
	switch (resolution?.status) {
		case 'conflict':
			return 'Another device present now is the same equipment'
		case 'unidentified':
			return 'This camera cannot be identified'
		case 'unresolved':
			return resolution.suggestion === undefined ? undefined : `Confirm whether this camera is ${equipmentName(equipment, resolution.suggestion)} in the Equipment Setup`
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
	if (warning === undefined) return <Notice>The camera gets its equipment in the inventory once it is connected or used.</Notice>

	return (
		<Notice warning>
			{`${warning}. `}
			<LinkButton onClick={() => openEquipmentSetup(deviceState, 'devices')}>Open Equipment Setup</LinkButton>
		</Notice>
	)
}
