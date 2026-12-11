import { useSnapshot } from 'valtio'
import { type Connection, connectionState, profileConnections } from '../connection/connection'
import { activeProfile, profileState } from '../profile/profile'

// React binding of what decides which notifications the tab lists and counts: the saved connections of the active
// profile.

// Scope of the notification lists of the tab.
export interface NotificationScope {
	// Saved connections the active profile uses, in its order; empty when it uses none.
	readonly connections: readonly Connection[]
}

// Returns the scope of the notification lists of the tab.
export function useNotificationScope(): NotificationScope {
	const profiles = useSnapshot(profileState)
	const { connections } = useSnapshot(connectionState)
	return { connections: profileConnections(connections, profiles.profiles.length > 0 ? activeProfile(profiles).connectionIds : []) }
}
