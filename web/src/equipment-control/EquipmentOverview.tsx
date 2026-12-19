import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { deviceState, type DeviceView, openEquipmentSetup, ROLE_STATUS_LABELS } from '../equipment/equipment'
import { roleDefinition, roleIcon } from '../equipment/roles'
import { useClosedEquipment } from '../equipment/useEquipment'
import { OPERATION_LABELS, operationsState, runningOn } from '../operations'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { EmptyState } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { Icon, type IconName } from '../ui/Icon'
import { List, ListItem } from '../ui/List'
import { ReadoutFigure } from '../ui/Readout'
import { SectionHeading } from '../ui/SectionHeading'
import { controlRuntime } from './control'
import { useActivity } from './DeviceSidebar'
import { focuserBacklashKey, focuserBacklashRuntime } from './focuserBacklash'
import { type ActivityTone, type DeviceActivity, type DeviceGroup, groupTypes } from './groups'
import { readoutOf } from './header'
import { type OverviewCard, overviewCards } from './overview'
import { TONE_COLORS } from './parts'

// Overview of the Equipment Control page, in place of a device detail while none is selected: a card for each device of
// the roles of the active profile's Equipment Setup, in the order of the roles, with its name, its roles, what it is
// doing in words, and the live reading of its main interface the header of its detail shows; then the connected devices
// no role names, as rows. Choosing a card or a row selects the device, which shows its detail. It is not a status surface:
// it repeats nothing of the status bar and raises nothing, and it never connects, disconnects, or commands a device.

export interface EquipmentOverviewProps {
	// Physical devices of the profile's open connections.
	readonly groups: readonly DeviceGroup[]
	// Device runtime of the connections.
	readonly runtime: DeviceView
	// Shows the detail of a device.
	readonly onSelect: (group: DeviceGroup) => void
}

// Overview of the devices of the roles.
export function EquipmentOverview({ groups, runtime, onSelect }: EquipmentOverviewProps) {
	const profiles = useSnapshot(profileState)
	const closed = useClosedEquipment()
	const activityOf = useActivity(runtime)
	const { cards, others } = overviewCards(activeSetup(activeProfile(profiles)), groups, runtime, closed)

	if (cards.length === 0) {
		return (
			<EmptyState
				title="No roles assigned"
				description="Assign the devices of this profile to their roles in Equipment Setup, or select a device to control it."
				action={
					<Button variant="secondary" onClick={() => openEquipmentSetup(deviceState, 'devices')}>
						Open Equipment Setup
					</Button>
				}
			/>
		)
	}

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
			<SectionHeading as="h2">Roles</SectionHeading>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
				{cards.map((card) => (
					<RoleCard key={card.key} card={card} activity={card.group && activityOf(card.group)} onSelect={onSelect} />
				))}
			</div>
			{others.length > 0 && (
				<>
					<SectionHeading as="h2">Other devices</SectionHeading>
					<List emptyText="No other devices.">
						{others.map((group) => {
							const activity = activityOf(group)
							const description = (
								<>
									{groupTypes(group)} · <span className={TONE_COLORS[activity.tone]}>{activity.label}</span>
								</>
							)
							return <ListItem key={group.hardwareId} opens title={group.name} description={description} onClick={() => onSelect(group)} />
						})}
					</List>
				</>
			)}
		</div>
	)
}

// Props of a card of the overview.
interface RoleCardProps {
	// Card shown.
	readonly card: OverviewCard
	// What its device is doing; absent without a device.
	readonly activity?: DeviceActivity
	// Shows the detail of its device.
	readonly onSelect: (group: DeviceGroup) => void
}

// Card of the device of one or more roles: a button that selects the device, or, while no device of the profile's
// connections resolves to the assigned equipment, a plain card that says why.
function RoleCard({ card, activity, onSelect }: RoleCardProps) {
	const { group, roles } = card
	const roleNames = roles.map((role) => roleDefinition(role).label).join(' · ')
	const className = 'flex min-w-0 flex-col gap-2 rounded-md border border-line-100 bg-base-000 p-3 text-left font-mono'

	if (!group) {
		return (
			<div className={className}>
				<CardHeading icon={roleIcon(roles[0])} name={roleNames} detail="Assigned equipment" state={ROLE_STATUS_LABELS[card.status]} tone="off" />
			</div>
		)
	}

	return (
		<button type="button" onClick={() => onSelect(group)} title={`Show ${group.name}`} className={cn(className, 'cursor-pointer hover:border-line-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent')}>
			<CardHeading icon={roleIcon(roles[0])} name={group.name} detail={roleNames} state={activity?.label ?? ''} tone={activity?.tone ?? 'off'} device={group} />
			{group.primary?.connected && <CardReadout group={group} />}
		</button>
	)
}

// Props of the heading of a card.
interface CardHeadingProps {
	// Icon of the first role.
	readonly icon: IconName
	// Name of the device, or of the roles of a card without one.
	readonly name: string
	// Line under the name: the roles, or what the card is.
	readonly detail: string
	// What the device is doing, in words.
	readonly state: string
	// Tone of the state.
	readonly tone: ActivityTone
	// Device of the card, whose running operation a Busy state names; absent without one.
	readonly device?: DeviceGroup
}

// Heading of a card: the icon of its first role, the name and the roles, and the state in words on the right, a Busy
// state naming the operation that holds the device.
function CardHeading({ icon, name, detail, state, tone, device }: CardHeadingProps) {
	const operations = useSnapshot(operationsState)
	const running = device && state === 'Busy' ? device.devices.flatMap((device) => runningOn(operations, device.connectionId, device.id))[0] : undefined

	return (
		<div className="flex min-w-0 items-start gap-2">
			<Icon name={icon} className="mt-0.5 flex-none text-ink-300" />
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm leading-5 font-medium text-ink-100">{name}</span>
				<span className="truncate text-xs leading-4 text-ink-300">{detail}</span>
			</div>
			<span className={cn('flex-none text-xs leading-5', TONE_COLORS[tone])}>{running ? `Busy: ${OPERATION_LABELS[running.kind][1]}` : state}</span>
		</div>
	)
}

// Live reading of the main interface of a connected device, as the header of its detail shows it.
function CardReadout({ group }: { readonly group: DeviceGroup }) {
	const control = useSnapshot(controlRuntime)
	const backlash = useSnapshot(focuserBacklashRuntime)
	const primary = group.primary!
	const offset = primary.type === 'focuser' ? (backlash.states[focuserBacklashKey(primary.connectionId, primary.id)]?.offset ?? 0) : 0
	const readout = readoutOf(primary, control.states, offset)
	if (!readout) return null

	return (
		<div className="flex min-w-0 flex-col gap-0.5">
			<ReadoutFigure>{readout.value}</ReadoutFigure>
			{readout.caption && <span className="text-xs leading-4 text-ink-300 tabular-nums">{readout.caption}</span>}
		</div>
	)
}
