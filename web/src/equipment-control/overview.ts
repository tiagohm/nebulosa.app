import { type DeviceView, type RoleStatus, roleDevice, roleStatus } from '../equipment/equipment'
import { type EquipmentRole, type EquipmentSetup, ROLES } from '../equipment/roles'
import { type DeviceGroup, groupConnected } from './groups'

// What the Equipment Control page shows while no device is selected: the devices of the roles of the active profile's
// Equipment Setup, one card per physical device in the order of the roles, a device that fills several roles once with
// all of them, and a card for an assigned equipment no device of the profile's connections resolves to, with why; then
// the connected devices no role names. It only arranges what the device runtime and the setup say, never a status of its
// own.

// Card of the overview.
export interface OverviewCard {
	// Key of the card: the hardware id of its device, or the equipment of a role whose device is absent.
	readonly key: string
	// Roles of the setup the device fills, in the order of ROLES.
	readonly roles: readonly EquipmentRole[]
	// Physical device of the roles; absent when no device of the profile's connections resolves to their equipment.
	readonly group?: DeviceGroup
	// State of the first role, which says why a card has no device (Not Found, Not Connected, Reached Twice).
	readonly status: RoleStatus
}

// Cards and other devices of the overview.
export interface EquipmentOverview {
	// Cards of the assigned roles, in the order of their first role.
	readonly cards: readonly OverviewCard[]
	// Connected devices no role of the setup names, in the order of the groups.
	readonly others: readonly DeviceGroup[]
}

// Returns the overview of the devices of a setup: groups are the physical devices of the profile's connections, runtime
// the device runtime the roles resolve against, and closed the equipment expected on a closed connection of the profile
// (useClosedEquipment), by equipment id.
export function overviewCards(setup: Readonly<EquipmentSetup>, groups: readonly DeviceGroup[], runtime: Pick<DeviceView, 'devices' | 'pending' | 'errors'>, closed: Readonly<Record<string, string>> = {}): EquipmentOverview {
	const cards = new Map<string, { roles: EquipmentRole[]; group?: DeviceGroup; status: RoleStatus }>()

	for (const { role } of ROLES) {
		const assigned = setup[role]
		if (assigned === undefined) continue
		const device = roleDevice(setup, role, runtime)
		const group = device && groups.find((candidate) => candidate.hardwareId === device.hardwareId)
		const key = group ? group.hardwareId : `equipment:${assigned.equipmentId}`
		const card = cards.get(key)
		if (card) card.roles.push(role)
		else cards.set(key, { roles: [role], group, status: roleStatus(setup, role, runtime, closed) })
	}

	const shown = new Set(cards.keys())
	const others = groups.filter((group) => !shown.has(group.hardwareId) && groupConnected(group) === true)
	return { cards: Array.from(cards, ([key, card]) => ({ key, ...card })), others }
}
