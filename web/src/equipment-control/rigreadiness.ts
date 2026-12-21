import type { RoleStatus } from '../equipment/equipment'
import { formatCount, formatList } from '../format'
import { type DeviceError, roleAbsent, type StatusWarning } from '../shell/statusbar/selectors'

// What the readiness strip of the Overview of Equipment says of the devices of the setup and of what asks for attention,
// as pure rules. Of the devices: how many of the assigned roles have their device connected, and whether that is fine.
// Nothing is counted before it is known: while the device lists of the profile's open connections are still being read,
// every role would look absent, so the strip says that it is loading instead of raising an alarm it would take back a
// moment later. Of the attention: how many failures and warnings there are, the devices they concern, and the device the
// item opens, so the operator lands on what needs them instead of an empty Devices tab.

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

// What the strip says of what asks for attention.
export interface AttentionReadiness {
	// The counts in words, then the names of the devices concerned, such as "1 failure · ZWO ASI294MC Pro".
	readonly text: string
	// Tone of its dot: wrong with a failure, to look at with only warnings, fine with neither.
	readonly tone: ReadinessTone
	// Id of the device the item opens: that of the first failure, else of the first warning; absent with neither.
	readonly deviceId?: string
	// Name of that device.
	readonly deviceName?: string
	// Each failure, then each warning, as "device: message", in the order they were given.
	readonly details: readonly string[]
}

// Returns what the strip says of the failures and warnings of the equipment of the active profile, as the status bar
// lists them: "Nothing" while there is neither, else their counts and the devices they concern, each named once, the
// device of the first failure, or of the first warning without one, as the one the item opens.
export function attentionReadiness(errors: readonly Pick<DeviceError, 'deviceId' | 'name' | 'message'>[], warnings: readonly Pick<StatusWarning, 'device' | 'message'>[]): AttentionReadiness {
	const concerned = [...errors.map(({ deviceId, name }) => ({ id: deviceId, name })), ...warnings.map(({ device }) => device)]
	const first = concerned[0]
	if (!first) return { text: 'Nothing', tone: 'ok', details: [] }

	const counts = [errors.length > 0 && `${formatCount(errors.length)} ${errors.length === 1 ? 'failure' : 'failures'}`, warnings.length > 0 && `${formatCount(warnings.length)} ${warnings.length === 1 ? 'warning' : 'warnings'}`].filter((part) => part !== false)
	const names = Array.from(new Map(concerned.map(({ id, name }) => [id, name])).values())
	const details = [...errors.map(({ name, message }) => `${name}: ${message}`), ...warnings.map(({ device, message }) => `${device.name}: ${message}`)]
	return { text: [...counts, formatList(names)].join(' · '), tone: errors.length > 0 ? 'danger' : 'warning', deviceId: first.id, deviceName: first.name, details }
}
