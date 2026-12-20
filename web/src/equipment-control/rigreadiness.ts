import type { RoleStatus } from '../equipment/equipment'
import { formatCount } from '../format'
import { roleAbsent } from '../shell/statusbar/selectors'

// What the readiness strip of the Overview of Equipment says of the devices of the setup, as a pure rule: how many of the
// assigned roles have their device connected, and whether that is fine. Nothing is counted before it is known: while the
// device lists of the profile's open connections are still being read, every role would look absent, so the strip says
// that it is loading instead of raising an alarm it would take back a moment later.

// Tone of an item of the strip: fine, to look at, wrong, or not applicable.
export type ReadinessTone = 'ok' | 'warning' | 'danger' | 'muted'

// What the strip says of the devices of the setup.
export interface DevicesReadiness {
	// The state in words.
	readonly text: string
	// Tone of its dot.
	readonly tone: ReadinessTone
}

// Returns what the strip says of the devices of the setup, from the status of each of its roles: that no role is
// assigned (to look at); that the lists are loading, while a connection is open and its devices are not known yet; else
// the roles connected out of those assigned, muted while no connection of the profile is open, wrong while an assigned
// device is absent, fine once every one is connected, and to look at otherwise, as while one connects.
export function devicesReadiness(statuses: readonly RoleStatus[], open: boolean, loading: boolean): DevicesReadiness {
	const assigned = statuses.filter((status) => status !== 'notSelected')
	if (assigned.length === 0) return { text: 'No role assigned', tone: 'warning' }
	if (open && loading) return { text: 'Loading…', tone: 'muted' }

	const connected = assigned.filter((status) => status === 'connected').length
	const text = `${formatCount(connected)} of ${formatCount(assigned.length)} connected`
	if (!open) return { text, tone: 'muted' }
	if (assigned.some(roleAbsent)) return { text, tone: 'danger' }
	return { text, tone: connected === assigned.length ? 'ok' : 'warning' }
}
