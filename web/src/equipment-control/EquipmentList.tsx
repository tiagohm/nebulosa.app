import type { DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { type EquipmentRole, roleDefinition, roleIcon } from '../equipment/roles'
import { Icon } from '../ui/Icon'
import { DeviceLink } from './DeviceLink'

// The one list of the devices a panel works with, such as the Equipment section of an Images camera tool or of a Tools
// panel: a row per device, the icon of its role in place of the role's name, which the row gives as its tooltip, then
// the device that opens it in Equipment Control, or muted text without one.

// What a row lists: a role of the Equipment Setup, or the camera a tool runs on, whatever its role.
export type EquipmentKind = EquipmentRole | 'CAMERA'

// Returns the name of a kind: the label of its role, or Camera for the camera of a tool.
export function equipmentKindLabel(kind: EquipmentKind): string {
	return kind === 'CAMERA' ? 'Camera' : roleDefinition(kind).label
}

interface EquipmentIconProps {
	// Kind whose icon is drawn.
	readonly kind: EquipmentKind
	// Classes of the icon, such as its size and color.
	readonly className?: string
}

// Icon of a kind of equipment, with its badge.
export function EquipmentIcon({ kind, className }: EquipmentIconProps) {
	const name = kind === 'CAMERA' ? 'camera' : roleIcon(kind)
	const badge = kind === 'MAIN_CAMERA' ? 'sky' : kind === 'GUIDE_CAMERA' ? 'guideOutput' : undefined
	return <Icon name={name} badge={badge} className={className} />
}

// Rows of a list of equipment, spaced as one block.
export function EquipmentList({ children }: { readonly children: ReactNode }) {
	return <div className="flex flex-col gap-1">{children}</div>
}

interface EquipmentItemProps {
	// Kind of the row, which picks its icon and its tooltip.
	readonly kind: EquipmentKind
	// Device of the row; absent when there is none, so the fallback is shown.
	readonly device?: DeviceSummary
	// Muted text shown without a device; Not assigned by default.
	readonly fallback?: ReactNode
	// Tooltip of the row in place of the name of its kind, such as Dome or roof.
	readonly label?: string
	// Called after the device was opened, such as to close the panel holding the list.
	readonly onNavigate?: () => void
}

// One device of a list: the icon of its kind, then its name that opens it in Equipment Control, or the fallback.
export function EquipmentItem({ kind, device, fallback = 'Not assigned', label, onNavigate }: EquipmentItemProps) {
	return (
		<div title={label ?? equipmentKindLabel(kind)} className="flex min-w-0 items-center gap-2 text-sm leading-5">
			<EquipmentIcon kind={kind} className="size-5 text-ink-300" />
			{device ? <DeviceLink device={device} className="min-w-0" onNavigate={onNavigate} /> : <span className="min-w-0 truncate text-ink-300">{fallback}</span>}
		</div>
	)
}
