import type { ConnectionDependent, ConnectionDependentKind, ConnectionEntry, ConnectionStatus, ConnectionType, ConnectRequest, DiscoveredAlpacaDevice, DiscoveredAlpacaServer, OperationKind, RemoteConnectRequest, SavedConnectRequest, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, fetchJson, jsonInit, responseError, responseErrorBody } from '../http'
import { OPERATION_LABELS } from '../operations'
import { flushWorkspace } from '../profile/sync'
import { SnapshotRefreshes } from '../refresh'

// Saved connections of the workspace and the connections the server holds open. Saved connections belong to the server
// (sync.ts of the profiles) and are shared by every profile, tab, and browser; the actions here change the tab at once,
// and the synchronization writes what changed. Which ones a tab works with are the active profile's. The open
// connections mirror the server, which shares them between tabs, with those it is opening again after their loss; a
// reconnecting one has no devices, and closing it stops the reconnection. Closing one the server knows work still depends
// on is refused until the operator, shown that work, confirms it.

// Default TCP port of a new connection: the standard INDI server port.
export const DEFAULT_PORT = 7624

// Editable fields of a saved connection. Host and port are ignored for simulator connections.
export interface ConnectionInput extends Omit<RemoteConnectRequest, 'type'> {
	// Display name, trimmed and non-empty once saved.
	readonly name: string
	// Backend the connection opens.
	readonly type: ConnectionType
}

// Connection saved in the workspace.
export interface Connection extends ConnectionInput {
	// Unique id of the saved entry, generated on first save and kept across edits.
	readonly id: string
}

// Pending connect or disconnect request of the tab.
export interface ConnectionRequest {
	// Request kind.
	readonly kind: 'connect' | 'disconnect'
	// Id of the saved connection it acts on.
	readonly connectionId: string
}

// Lost server connection the server is opening again.
export interface Reconnecting {
	// Endpoint and id of the server connection.
	readonly connection: ConnectionStatus
	// Attempt coming, from 1.
	readonly attempt: number
	// Instant of the attempt coming, Unix milliseconds (UTC).
	readonly nextAt: number
}

// Close of a connection the server refused because work still depends on it, waiting for the operator to confirm it.
export interface GuardedDisconnect {
	// Id of the saved connection to close.
	readonly connectionId: string
	// What depends on its server connection, as the server listed it.
	readonly dependents: readonly ConnectionDependent[]
}

// Shared state of the connections modal and the server connections.
export interface ConnectionState {
	// Whether the connections modal is shown.
	open: boolean
	// Saved connections, in insertion order.
	connections: Connection[]
	// Id of the saved connection highlighted in the modal's list; tab memory.
	selected?: string
	// Connections the server holds open, for any tab.
	servers: ConnectionStatus[]
	// Connections the server is opening again after their loss, by server connection id.
	reconnecting: Record<string, Reconnecting>
	// Pending connect or disconnect request; further requests are ignored until it settles.
	loading?: ConnectionRequest
	// Message of the last failed connect or disconnect of each saved connection, by saved connection id;
	// cleared by its next attempt, an edit, or the server opening it for any tab.
	errors: Record<string, string>
	// Close refused because work depends on the connection, until it is confirmed or cancelled.
	guarded?: GuardedDisconnect
}

// Connection state of the tab, starting closed with no saved connections.
export const connectionState = proxy<ConnectionState>({ open: false, connections: [], servers: [], reconnecting: {}, errors: {} })

// Returns the reconnection of the server connection of a saved connection, or undefined while the server is not opening
// it again.
export function reconnectingOf(reconnecting: Readonly<Record<string, Reconnecting>>, connection: (ConnectionInput & { readonly id?: string }) | undefined): Reconnecting | undefined {
	const entries = Object.values(reconnecting)
	const server = serverOf(
		entries.map((entry) => entry.connection),
		connection,
	)
	return server && reconnecting[server.id]
}

// Highlights the given saved connection, such as the one the active profile works with; the current
// highlight stays when it is absent or no longer saved.
export function highlightConnection(state: ConnectionState, connectionId: string | undefined) {
	if (state.connections.some((c) => c.id === connectionId)) state.selected = connectionId
}

// Whether a server endpoint is the endpoint of a saved connection. Hostnames compare case-insensitively, as on the
// server.
export function sameEndpoint(endpoint: ConnectRequest, connection: ConnectionInput) {
	if (endpoint.type !== connection.type) return false
	if (endpoint.type === 'SIMULATOR') return true
	return endpoint.host.toLowerCase() === connection.host.toLowerCase() && endpoint.port === connection.port
}

// Returns the open server connection of a saved connection: the one opened for it, else the one of its endpoint.
export function serverOf(servers: readonly ConnectionStatus[], connection: (ConnectionInput & { readonly id?: string }) | undefined): ConnectionStatus | undefined {
	return connection && (servers.find((s) => connection.id !== undefined && s.savedConnectionId === connection.id) ?? servers.find((s) => sameEndpoint(s, connection)))
}

// Adds a connection, or replaces the one with the given id, and selects it.
// Returns undefined when the name is blank, or the host is blank for a non-simulator connection.
export function saveConnection(state: ConnectionState, input: ConnectionInput, id?: string): Connection | undefined {
	const name = input.name.trim()
	const host = input.host.trim()
	if (!name || (!host && input.type !== 'SIMULATOR')) return undefined

	const index = state.connections.findIndex((c) => c.id === id)
	const connection: Connection = { id: index >= 0 && id ? id : nanoid(), name, host, port: input.port, type: input.type }
	if (index >= 0) state.connections[index] = connection
	else state.connections.push(connection)
	// An edit may change the endpoint, so a previous failure no longer applies.
	delete state.errors[connection.id]

	state.selected = connection.id

	return connection
}

// Removes the connection and clears the highlight when it was the highlighted one, so no other connection is
// highlighted for an action meant for the removed one. Profiles referencing it are updated by the caller.
export function removeConnection(state: ConnectionState, id: string) {
	state.connections = state.connections.filter((c) => c.id !== id)
	if (state.selected === id) state.selected = undefined
	delete state.errors[id]
}

// Display name of each Alpaca device type, in the terms of the application (an Alpaca telescope is a mount).
const ALPACA_DEVICE_LABELS: Readonly<Record<DiscoveredAlpacaDevice['type'], string>> = {
	camera: 'Camera',
	telescope: 'Mount',
	focuser: 'Focuser',
	filterwheel: 'Filter wheel',
	rotator: 'Rotator',
	dome: 'Dome',
	switch: 'Switch',
	covercalibrator: 'Cover calibrator',
	observingconditions: 'Weather',
	safetymonitor: 'Safety monitor',
	video: 'Video',
}

// Asks the Nebulosa server to search its own network for Alpaca servers and resolves those that answered, once its listen
// window closed. Rejects with the server's message on failure, or with an AbortError when the signal aborts.
export function discoverAlpacaServers(signal?: AbortSignal, request: ApiFetch = browserFetch): Promise<DiscoveredAlpacaServer[]> {
	return fetchJson<DiscoveredAlpacaServer[]>({ fetch: request }, '/api/connections/alpaca/discover', { signal })
}

// Returns the endpoint of a discovered Alpaca server, host:port.
export function discoveredEndpoint(server: DiscoveredAlpacaServer): string {
	return `${server.host}:${server.port}`
}

// Returns the devices of a discovered Alpaca server in words: their count and their distinct kinds, in the server's order.
export function discoveredDevices(devices: readonly DiscoveredAlpacaDevice[]): string {
	if (devices.length === 0) return 'No devices listed'
	const kinds = [...new Set(devices.map((d) => ALPACA_DEVICE_LABELS[d.type] ?? d.type))]
	return `${devices.length} ${devices.length === 1 ? 'device' : 'devices'}: ${kinds.join(', ')}`
}

// Returns the form filled with a discovered Alpaca server: its host and port, and its name (else its endpoint).
export function fillFromDiscovered(form: ConnectionInput, server: DiscoveredAlpacaServer): ConnectionInput {
	return { ...form, type: 'ALPACA', host: server.host, port: server.port, name: server.name ?? discoveredEndpoint(server) }
}

// Refreshes of the open server connections, ordered against the events and answers that open or close one meanwhile.
const serverRefreshes = new SnapshotRefreshes()

// Records an open server connection, once per id, and clears the failures of the saved connections
// that address it.
function addServer(state: ConnectionState, status: ConnectionStatus) {
	serverRefreshes.updated(status.id)
	if (!state.servers.some((s) => s.id === status.id)) state.servers.push(status)

	for (const connection of state.connections) {
		if (serverOf([status], connection)) delete state.errors[connection.id]
	}
}

// Replaces the open server connections with the server's current list, but for a connection an event or an answer opened
// or closed while the list was fetched, which stays as that left it. Failures leave them unchanged.
export async function refreshServers(state: ConnectionState, request: ApiFetch = browserFetch) {
	const token = serverRefreshes.start()

	try {
		const response = await request('/api/connections')
		if (!response.ok || !serverRefreshes.current(token)) return
		const listed = (await response.json()) as ConnectionEntry[]
		if (!serverRefreshes.current(token)) return
		const kept = state.servers.filter(({ id }) => serverRefreshes.changed(id))
		const open = listed.flatMap((entry) => (entry.state === 'open' ? [statusOf(entry)] : []))
		state.servers = [...open.filter(({ id }) => !serverRefreshes.changed(id)), ...kept]
		const keptReconnecting = Object.values(state.reconnecting).filter(({ connection }) => serverRefreshes.changed(connection.id))
		const reconnecting = listed.flatMap((entry) => (entry.state === 'reconnecting' && !serverRefreshes.changed(entry.id) ? [{ connection: statusOf(entry), attempt: entry.attempt, nextAt: entry.nextAt }] : []))
		state.reconnecting = Object.fromEntries([...reconnecting, ...keptReconnecting].map((entry) => [entry.connection.id, entry]))
	} catch {
		// The server is unreachable; its events resynchronize the list once the socket reopens.
	} finally {
		serverRefreshes.end(token)
	}
}

// Forgets an open server connection that closed.
function removeServer(state: ConnectionState, id: string) {
	serverRefreshes.updated(id)
	state.servers = state.servers.filter((s) => s.id !== id)
}

// Returns the endpoint and id of a listed server connection, without its state.
function statusOf(entry: ConnectionEntry): ConnectionStatus {
	const { id, type, savedConnectionId } = entry
	const saved = savedConnectionId !== undefined ? { savedConnectionId } : {}
	return type === 'SIMULATOR' ? { id, type, ...saved } : { id, type, host: entry.host, port: entry.port, ...saved }
}

// Connection events a store applied: how many, and the number of the latest one about each server connection, so the
// answer to a connect or a disconnect never undoes an event that arrived after the request was sent.
interface ConnectionEvents {
	// Events applied so far.
	count: number
	// Number of the latest event about each server connection, by its id.
	readonly latest: Map<string, number>
}

// Connection events applied by each store.
const connectionEvents = new WeakMap<ConnectionState, ConnectionEvents>()

// Returns the connection events a store applied.
function eventsOf(state: ConnectionState): ConnectionEvents {
	let events = connectionEvents.get(state)

	if (!events) {
		events = { count: 0, latest: new Map() }
		connectionEvents.set(state, events)
	}

	return events
}

// Whether an event about a server connection arrived after the given count of events, so it is newer than an answer.
function eventSince(state: ConnectionState, id: string, count: number) {
	return (eventsOf(state).latest.get(id) ?? 0) > count
}

// Opens the server connection of a saved connection, or reuses it when another tab opened it. The server reads the
// endpoint of the saved connection, so what the tab changed of the workspace is written first. Ignored while another
// request is pending. A failure is stored under the connection's id in state.errors.
export async function connect(state: ConnectionState, connection: Connection) {
	if (state.loading) return

	state.loading = { kind: 'connect', connectionId: connection.id }
	delete state.errors[connection.id]
	const sent = eventsOf(state).count

	try {
		await flushWorkspace()
		const response = await fetch('/api/connections', jsonInit('POST', { savedConnectionId: connection.id } satisfies SavedConnectRequest))

		if (response.ok) {
			const status = (await response.json()) as ConnectionStatus
			// Its open event, or the close of another tab after it, already says where it stands.
			if (!eventSince(state, status.id, sent)) addServer(state, status)
		} else state.errors[connection.id] = await responseError(response)
	} catch (error) {
		state.errors[connection.id] = error instanceof Error ? error.message : 'Unable to connect'
	} finally {
		state.loading = undefined
	}
}

// Opens the server connections of several saved connections, one after the other, since the tab sends one request at a
// time. A failure of one is stored under its id in state.errors and never keeps the next from opening.
export async function connectAll(state: ConnectionState, connections: readonly Connection[]) {
	for (const connection of connections) {
		if (serverOf(state.servers, connection) === undefined) await connect(state, connection)
	}
}

// Returns the saved connections of the given ids, in their order, leaving out an id no longer saved.
export function profileConnections<C extends { readonly id: string }>(connections: readonly C[], ids: readonly string[]): C[] {
	return ids.flatMap((id) => connections.find((c) => c.id === id) ?? [])
}

// Closes the server connection of a saved connection, for every tab sharing it. A connection the server
// no longer has (404) is treated as closed. Unless forced, a close the server refuses because work still depends on the
// connection is kept in state.guarded with that work, for the operator to confirm; any other failure is stored under the
// connection's id in state.errors. Resolves whether the connection closed.
export async function disconnect(state: ConnectionState, connection: Connection, force: boolean = false): Promise<boolean> {
	const server = serverOf(state.servers, connection) ?? reconnectingOf(state.reconnecting, connection)?.connection
	if (state.loading || !server) return false

	state.loading = { kind: 'disconnect', connectionId: connection.id }
	state.guarded = undefined
	delete state.errors[connection.id]
	const sent = eventsOf(state).count

	try {
		const response = await fetch(`/api/connections/${encodeURIComponent(server.id)}${force ? '?force=true' : ''}`, { method: 'DELETE' })

		if (response.ok || response.status === 404) {
			// Its close event, or an open of another tab after it, already says where it stands.
			if (!eventSince(state, server.id, sent)) {
				removeServer(state, server.id)
				delete state.reconnecting[server.id]
			}

			return true
		}

		const { message, code, details } = await responseErrorBody(response)
		if (code === 'dependents') state.guarded = { connectionId: connection.id, dependents: details.dependents as ConnectionDependent[] }
		else state.errors[connection.id] = message
	} catch (error) {
		state.errors[connection.id] = error instanceof Error ? error.message : 'Unable to disconnect'
	} finally {
		state.loading = undefined
	}

	return false
}

// Returns the state of a reconnection in words at now (Unix milliseconds): "Reconnecting (attempt 3, next in 8 s)".
export function reconnectionText({ attempt, nextAt }: Pick<Reconnecting, 'attempt' | 'nextAt'>, now: number): string {
	const seconds = Math.ceil((nextAt - now) / 1000)
	return seconds > 0 ? `Reconnecting (attempt ${attempt}, next in ${seconds} s)` : `Reconnecting (attempt ${attempt})`
}

// What each kind of dependent of a connection is, in words, when it is not an operation or a reservation.
const DEPENDENT_LABELS: Readonly<Record<Exclude<ConnectionDependentKind, 'operation' | 'reservation'>, string>> = {
	safety: 'Safety',
	domeSlaving: 'Dome slaving',
	focusCompensation: 'Temperature compensation',
	meridianFlipMonitor: 'Meridian Flip Monitor',
	mountRemoteControl: 'Mount Remote Control',
}

// Returns a dependent of a connection in words: what it is, then the devices of the connection it uses, such as
// "Capture: CCD Simulator". A reservation of an unknown category is named by the category itself.
export function dependentLabel({ kind, activity, devices }: ConnectionDependent): string {
	const what = kind === 'operation' || kind === 'reservation' ? (OPERATION_LABELS[activity as OperationKind]?.[1] ?? (activity === 'safety' ? 'Safety shutdown' : (activity ?? 'Session'))) : DEPENDENT_LABELS[kind]
	return `${what}: ${devices.join(', ')}`
}

// Applies a server event: an open or close from any tab, or from the server itself, updates the open server connections,
// and a reconnection of a lost one keeps it apart, with its attempt, until it opens or is closed.
export function handleConnectionEvent(state: ConnectionState, event: ServerEvent) {
	if (event.type === 'connection:reconnecting') {
		serverRefreshes.updated(event.connection.id)
		state.reconnecting[event.connection.id] = { connection: event.connection, attempt: event.attempt, nextAt: event.nextAt }
		return
	}

	if (event.type !== 'connection:open' && event.type !== 'connection:close') return
	const events = eventsOf(state)
	const id = event.type === 'connection:open' ? event.connection.id : event.id
	events.latest.set(id, ++events.count)
	delete state.reconnecting[id]
	if (event.type === 'connection:open') addServer(state, event.connection)
	else removeServer(state, event.id)
}
