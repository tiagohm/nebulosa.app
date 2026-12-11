import { useSnapshot } from 'valtio'
import { activeProfile, profileState } from '../profile/profile'
import { type Connection, connectionState, profileConnections, serverOf } from './connection'

// React binding of the saved connections the tab's active profile uses and the real state of their servers, aggregated
// for the top bar indicator, the Equipment Control header, and the status bar.

// State of the profile's connections: every one held open, some of them only, one being opened by this tab while none
// is open, or none open (also when the profile uses none).
export type ProfileConnectionsStatus = 'connected' | 'partial' | 'connecting' | 'disconnected'

// Saved connection of the profile and its open server connection.
export interface ProfileConnection {
	// Saved connection.
	readonly connection: Connection
	// Id of its open server connection; absent while the server does not hold it open.
	readonly serverId?: string
}

// Connections the active profile uses and their aggregate state.
export interface ProfileConnections {
	// Saved connections the profile uses, in its order, with their server connection.
	readonly connections: readonly ProfileConnection[]
	// Those the server does not hold open.
	readonly closed: readonly Connection[]
	// Aggregate state.
	readonly status: ProfileConnectionsStatus
}

// Returns the aggregate state of the profile's connections from how many are open and whether one is being opened.
export function profileConnectionsStatus(total: number, open: number, connecting: boolean): ProfileConnectionsStatus {
	if (total > 0 && open === total) return 'connected'
	if (open > 0) return 'partial'
	return connecting ? 'connecting' : 'disconnected'
}

// Returns the saved connections the active profile uses and the state of their servers.
export function useProfileConnections(): ProfileConnections {
	const { connections, servers, loading } = useSnapshot(connectionState)
	const profiles = useSnapshot(profileState)
	const ids = profiles.profiles.length > 0 ? activeProfile(profiles).connectionIds : []
	const used = profileConnections(connections, ids).map((connection): ProfileConnection => ({ connection, serverId: serverOf(servers, connection)?.id }))
	const closed = used.filter(({ serverId }) => serverId === undefined).map(({ connection }) => connection)
	const connecting = loading?.kind === 'connect' && closed.some((c) => c.id === loading.connectionId)
	return { connections: used, closed, status: profileConnectionsStatus(used.length, used.length - closed.length, connecting) }
}
