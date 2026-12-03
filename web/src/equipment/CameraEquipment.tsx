import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { type DeviceView, deviceState, openInventory, roleDevice } from './equipment'
import { equipmentOf, inventoryState, sensorMismatch } from './inventory'
import { type CameraRole, type EquipmentSetup, roleDefinition } from './roles'

// Field of a camera relation of the Equipment Setup that names the equipment of the camera role: the physical camera its
// frames and calibration masters are recorded against, shared by every profile, whatever connection reaches it. The
// equipment is the one the role is assigned, so there is no separate binding step; its declared sensor, kept in the
// Inventory, completes the field of view, and a device that reports another sensor is only warned about. The edit button
// opens the equipment in the Inventory tab. Nothing here commands a device.

// Class names of the notes under the field.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-4 text-ink-300'

export interface CameraEquipmentProps {
	// Camera role shown.
	readonly role: CameraRole
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connection.
	readonly runtime: DeviceView
	// Shows the Devices tab, where the role is assigned.
	readonly onShowDevices: () => void
}

// Equipment of a camera role, with its declared sensor checked against what the device reports.
export function CameraEquipment({ role, setup, runtime, onShowDevices }: CameraEquipmentProps) {
	const { equipment } = useSnapshot(inventoryState)
	const control = useSnapshot(controlRuntime)
	const assigned = setup[role]?.equipmentId

	if (assigned === undefined) {
		return (
			<p className={NOTE_CLASS_NAME}>
				Assign a {roleDefinition(role).label} in <LinkButton onClick={onShowDevices}>Devices</LinkButton>; its frames and masters are recorded against its equipment.
			</p>
		)
	}

	const camera = equipmentOf(equipment, assigned)
	const device = roleDevice(setup, role, runtime)
	const mismatch = device && sensorMismatch(camera, watchedDeviceState(control, 'camera', device)?.sensor)
	const sensor = camera?.sensor ? `Declares a ${camera.sensor.width} × ${camera.sensor.height} sensor.` : 'Declares no sensor; the field of view needs the one the device reports.'

	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center gap-2">
				<span className="min-w-0 flex-1 truncate text-sm leading-5 text-ink-100" title={camera?.name}>
					{camera?.name ?? 'Unknown equipment'}
				</span>
				<IconButton icon="edit" label={`Edit ${camera?.name ?? 'the equipment'} in the Inventory`} disabled={!camera} onClick={() => openInventory(deviceState, assigned)} />
			</div>
			<p className={mismatch ? 'm-0 text-xs leading-4 text-warning' : NOTE_CLASS_NAME}>{mismatch ?? sensor}</p>
		</div>
	)
}
