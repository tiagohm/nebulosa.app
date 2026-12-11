import type { IndiDeviceEvent, IndiDeviceSummary, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch } from '../../http'
import { ConnectionSnapshots } from '../../refresh'

// Mirror of the INDI device directory of the watched connections: every physical device each connection reports,
// managed by Nebulosa or not, without any property value. Fed by GET /api/connections/:id/indi/devices and the
// indi:device* events, it follows the same connections as the device runtime, so a device of a connection the profile
// does not use is never listed. A refused listing lists none of its connection.

// INDI directory state.
export interface IndiDirectoryState {
	// Ids of the server connections whose devices are listed, in the profile's order; empty when the profile has no open
	// connection.
	watched: string[]
	// Physical devices of the watched connections, grouped by connection in the order of watched, each in the order the
	// server reported them.
	devices: IndiDeviceSummary[]
	// Whether the list of a watched connection is being fetched.
	loading: boolean
}

// INDI directory of the tab.
export const indiDirectory = proxy<IndiDirectoryState>({ watched: [], devices: [], loading: false })

// Fetches of each watched connection, with its directory events queued while its fetch is in flight.
const snapshots = new ConnectionSnapshots<IndiDeviceEvent>()

// Returns the devices of the watched connections with those of one connection replaced, grouped in the order of watched.
function withConnectionDevices(state: IndiDirectoryState, connectionId: string, devices: readonly IndiDeviceSummary[]): IndiDeviceSummary[] {
	const order = (id: string) => state.watched.indexOf(id)
	return [...state.devices.filter((device) => device.connectionId !== connectionId), ...devices].sort((a, b) => order(a.connectionId) - order(b.connectionId))
}

// Fetches the directories of watched connections, every one by default; a response is dropped when its connection is no
// longer watched or another fetch of it started meanwhile.
export async function refreshIndiDirectory(state: IndiDirectoryState, request: ApiFetch = browserFetch, connectionIds: readonly string[] = state.watched) {
	await Promise.all(connectionIds.map((connectionId) => refreshConnection(state, connectionId, request)))
}

// Fetches the directory of one watched connection; see refreshIndiDirectory.
async function refreshConnection(state: IndiDirectoryState, connectionId: string, request: ApiFetch) {
	if (!state.watched.includes(connectionId)) return
	const token = snapshots.start(connectionId)
	state.loading = true

	try {
		const response = await request(`/api/connections/${encodeURIComponent(connectionId)}/indi/devices`)
		const devices = response.ok ? ((await response.json()) as IndiDeviceSummary[]) : []
		if (!snapshots.current(connectionId, token) || !state.watched.includes(connectionId)) return
		state.devices = withConnectionDevices(state, connectionId, devices)
		for (const event of snapshots.replay(connectionId)) applyIndiDirectoryEvent(state, event)
	} catch {
		// The server is unreachable; the next socket open refreshes the list.
	} finally {
		// Events queued for a listing that failed are never replayed onto a later one, which lists the devices of its own time.
		snapshots.end(connectionId, token)
		state.loading = snapshots.anyLoading()
	}
}

// Forgets the devices of a connection and its fetch in flight.
function forgetConnection(state: IndiDirectoryState, connectionId: string) {
	if (state.devices.some((device) => device.connectionId === connectionId)) state.devices = state.devices.filter((device) => device.connectionId !== connectionId)
	snapshots.forget(connectionId)
	state.loading = snapshots.anyLoading()
}

// Lists the devices of another set of connections, in the given order: a connection no longer watched is forgotten, and
// one newly watched is fetched.
export function watchIndiDirectory(state: IndiDirectoryState, connectionIds: readonly string[], request: ApiFetch = browserFetch) {
	if (state.watched.length === connectionIds.length && state.watched.every((id, index) => id === connectionIds[index])) return
	const added = connectionIds.filter((id) => !state.watched.includes(id))
	for (const id of state.watched) if (!connectionIds.includes(id)) forgetConnection(state, id)
	state.watched = [...connectionIds]
	state.devices = withConnectionDevices(state, '', [])
	void refreshIndiDirectory(state, request, added)
}

// Applies a server event: the directory events of a watched connection, and a watched connection opening again or
// closing.
export function handleIndiDirectoryEvent(state: IndiDirectoryState, event: ServerEvent, request: ApiFetch = browserFetch) {
	switch (event.type) {
		case 'connection:open':
			if (state.watched.includes(event.connection.id)) void refreshIndiDirectory(state, request, [event.connection.id])
			return
		case 'connection:close':
			if (state.watched.includes(event.id)) forgetConnection(state, event.id)
			return
		case 'indi:deviceAdded':
		case 'indi:deviceUpdated':
		case 'indi:deviceRemoved': {
			const connectionId = event.type === 'indi:deviceRemoved' ? event.connectionId : event.device.connectionId
			if (!state.watched.includes(connectionId)) return
			snapshots.queue(connectionId, event)
			applyIndiDirectoryEvent(state, event)
		}
	}
}

// Applies a directory event of a watched connection.
function applyIndiDirectoryEvent(state: IndiDirectoryState, event: IndiDeviceEvent) {
	const connectionId = event.type === 'indi:deviceRemoved' ? event.connectionId : event.device.connectionId
	const hardwareId = event.type === 'indi:deviceRemoved' ? event.hardwareId : event.device.hardwareId
	const matches = (device: IndiDeviceSummary) => device.connectionId === connectionId && device.hardwareId === hardwareId

	if (event.type === 'indi:deviceRemoved') {
		state.devices = state.devices.filter((device) => !matches(device))
	} else if (state.devices.some(matches)) {
		state.devices = state.devices.map((device) => (matches(device) ? event.device : device))
	} else {
		state.devices = withConnectionDevices(state, connectionId, [...state.devices.filter((device) => device.connectionId === connectionId), event.device])
	}
}
