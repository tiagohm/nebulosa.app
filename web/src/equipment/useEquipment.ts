import type { ConnectionStatus, DeviceSummary } from 'api'
import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { type Connection, connectionState, serverOf } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { indiDirectory, watchIndiDirectory } from '../equipment-control/indi/directory'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { deviceState, type DeviceView, type RoleStatus, roleDevice, roleStatus, watchServer } from './equipment'
import { closedConnectionEquipment, inventoryState } from './inventory'
import type { EquipmentRole } from './roles'

// React bindings of the equipment runtime: keeping the watched server connections in step with the active profile, and
// resolving the device a role is assigned to for the panels that use it.

// Returns the ids of the open server connections of the saved connections the active profile uses, in the profile's
// order, from the stores or their snapshots; empty when the profile uses none or the server holds none of them open. The
// profiles must be loaded.
export function activeServerIdsOf(connections: { readonly connections: readonly Connection[]; readonly servers: readonly ConnectionStatus[] }, profiles: { readonly profiles: readonly { readonly id: string; readonly connectionIds: readonly string[] }[]; readonly activeId: string }): string[] {
	const ids: string[] = []

	for (const connectionId of activeProfile(profiles).connectionIds) {
		const id = serverOf(
			connections.servers,
			connections.connections.find((c) => c.id === connectionId),
		)?.id
		if (id !== undefined && !ids.includes(id)) ids.push(id)
	}

	return ids
}

// Server connection ids returned for the same set, so a render that finds the same ones keeps the same array.
let lastServerIds: readonly string[] = []

// Returns the ids of the open server connections of the active profile, in its order; the same array while they stay
// the same.
export function useActiveServerIds(): readonly string[] {
	const ids = activeServerIdsOf(useSnapshot(connectionState), useSnapshot(profileState))
	if (ids.length !== lastServerIds.length || ids.some((id, index) => id !== lastServerIds[index])) lastServerIds = ids
	return lastServerIds
}

// Watches the devices and the INDI directory of the active profile's server connections while mounted, switching
// whenever the profile, its connections, or the server state changes. Leaving a connection never disconnects it.
export function useWatchActiveServers() {
	const serverIds = useActiveServerIds()

	useEffect(() => {
		watchServer(deviceState, serverIds)
		watchIndiDirectory(indiDirectory, serverIds)
	}, [serverIds])
}

// Device assigned to a role of the active profile and its state.
export interface RoleDevice {
	// Assigned device, when present on a watched connection.
	readonly device?: DeviceSummary
	// Id of the server connection of the device, which commands to it must target.
	readonly serverId?: string
	// Operational state of the role.
	readonly status: RoleStatus
}

// Resolves the device assigned to a role of the active profile's setup on its open connections, e.g. MAIN_CAMERA for
// capture or MOUNT for slewing. Commands must target serverId, the device's own connection.
export function useRoleDevice(role: EquipmentRole): RoleDevice {
	const profiles = useSnapshot(profileState)
	const runtime = useWatchedDevices()
	const closed = useClosedEquipment()
	const setup = activeSetup(activeProfile(profiles))
	const device = roleDevice(setup, role, runtime)
	return { device, serverId: device?.connectionId, status: roleStatus(setup, role, runtime, closed) }
}

// Returns the equipment expected on a closed connection of the active profile, by equipment id, with the id of that saved
// connection (closedConnectionEquipment), for the connectionClosed status of the roles.
export function useClosedEquipment(): Readonly<Record<string, string>> {
	const { equipment } = useSnapshot(inventoryState)
	const { connections, closed } = useProfileConnections()
	return closedConnectionEquipment(
		equipment,
		connections.map(({ connection }) => connection.id),
		closed.map((connection) => connection.id),
	)
}

// Runtime with no devices, used while the watched connections lag behind the active profile.
const NO_DEVICES: Omit<DeviceView, 'watched' | 'loading'> = { devices: [], pending: {}, errors: {} }

// Returns the device runtime when it tracks the active profile's server connections; otherwise, for the render between a
// profile or connection switch and the watch effect, a runtime with no devices, so the devices of a connection the profile
// does not use are never shown or commanded as the profile's.
export function useWatchedDevices(): DeviceView {
	const serverIds = useActiveServerIds()
	const runtime = useSnapshot(deviceState)
	const current = runtime.watched.length === serverIds.length && runtime.watched.every((id, index) => id === serverIds[index])
	return current ? runtime : { ...NO_DEVICES, watched: serverIds, loading: serverIds.length > 0 }
}
