import type { ConnectionType, DiscoveredAlpacaServer } from 'api'
import { type SubmitEvent, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { deviceState, openEquipmentSetup } from '../equipment/equipment'
import { formatList } from '../format'
import { aborted } from '../http'
import { activeProfile, forgetConnection, profileState, selectConnection } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { List, ListItem } from '../ui/List'
import { Modal, ModalActions } from '../ui/Modal'
import { NumberInput } from '../ui/NumberInput'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import {
	connect,
	type Connection,
	type ConnectionInput,
	type ConnectionRequest,
	connectionState,
	DEFAULT_PORT,
	dependentLabel,
	disconnect,
	discoverAlpacaServers,
	discoveredDevices,
	discoveredEndpoint,
	fillFromDiscovered,
	highlightConnection,
	removeConnection,
	sameEndpoint,
	saveConnection,
	serverOf,
} from './connection'

// Modal that leads with the saved connections: it connects or disconnects the highlighted one on the server, makes it the
// one the active profile works with, and opens its Equipment Setup. Creating, editing, and removing a connection replace
// the list with a form until it is saved or cancelled; for an Alpaca connection, the form can search the network of the
// Nebulosa server for Alpaca servers and fill itself with the one chosen. Opening it highlights the profile's connection.
// A disconnect the server refuses because work depends on the connection asks the operator to confirm it, listing that
// work.

// Initial form values for a new connection: an INDI server on the default port.
const EMPTY_FORM: ConnectionInput = { name: '', host: '', port: DEFAULT_PORT, type: 'INDI' }

// Supported connection backends.
export const CONNECTION_TYPES = ['INDI', 'ALPACA', 'SIMULATOR'] as const

// Display name of each connection backend.
const TYPE_LABELS: Readonly<Record<ConnectionType, string>> = { INDI: 'INDI', ALPACA: 'Alpaca', SIMULATOR: 'Simulator' }

// Returns the display name of a connection backend.
function typeLabel(type: ConnectionType): string {
	return TYPE_LABELS[type]
}

// What the form shows: a new connection, or the saved connection of the given id being edited.
type FormView = { readonly kind: 'new' } | { readonly kind: 'edit'; readonly id: string }

// Status of a saved connection in the list: a word, its tone, and the failure message as its tooltip.
interface ConnectionStatusView {
	// Tone of the badge.
	readonly tone: StatusTone
	// State in words.
	readonly label: string
	// Message of the last failure, when the state is Failed.
	readonly title?: string
}

// Returns the status of a saved connection from its pending request, whether the server holds it open, and its last failure.
function connectionStatus(pending: ConnectionRequest['kind'] | undefined, connected: boolean, error: string | undefined): ConnectionStatusView {
	if (pending === 'connect') return { tone: 'active', label: 'Connecting…' }
	if (pending === 'disconnect') return { tone: 'active', label: 'Disconnecting…' }
	if (connected) return { tone: 'success', label: 'Connected' }
	if (error) return { tone: 'danger', label: 'Failed', title: error }
	return { tone: 'muted', label: 'Disconnected' }
}

// Returns the list description of a saved connection: its backend, its endpoint unless it is the simulator, and whether
// the active profile uses it.
function connectionDescription(connection: Connection, inProfile: boolean): string {
	return [typeLabel(connection.type), connection.type !== 'SIMULATOR' && `${connection.host}:${connection.port}`, inProfile && 'In use'].filter(Boolean).join(' · ')
}

// Returns what to check after a failed connect or disconnect of a saved connection, or undefined for the simulator,
// which runs inside the Nebulosa server.
function recoveryHint(connection: Connection): string | undefined {
	if (connection.type === 'SIMULATOR') return undefined
	return `Check that the ${typeLabel(connection.type)} server is running at ${connection.host}:${connection.port} and reachable from the Nebulosa server, then try again.`
}

// Returns why the form cannot be saved: a blank name, a blank host unless the type is SIMULATOR, or the endpoint of another
// saved connection; undefined when it can.
function saveBlocker(form: ConnectionInput, connections: readonly Connection[], id: string | undefined): string | undefined {
	const { name, host, port, type } = form
	if (name.trim().length === 0) return 'Enter a name'
	if (type !== 'SIMULATOR' && host.trim().length === 0) return 'Enter the host of the server'
	const taken = connections.find((c) => c.id !== id && sameEndpoint(type === 'SIMULATOR' ? { type } : { type, host: host.trim(), port }, c))
	return taken && `${taken.name} already has this endpoint: two saved connections of one server would give its devices two identities`
}

// Returns the confirmation message of removing a saved connection, naming the profiles that lose it and its equipment setup.
function removalMessage(profileNames: readonly string[]): string {
	const loss = profileNames.length === 0 ? 'No profile uses it.' : `${formatList(profileNames.map((name) => `“${name}”`))} ${profileNames.length === 1 ? 'loses' : 'lose'} this connection and its equipment setup.`
	return `${loss} This cannot be undone.`
}

// Connections modal, shown while connectionState.open is true: the saved connections and the actions on the highlighted
// one, or the form that creates or edits one.
export function ConnectionModal() {
	const { open, connections, selected } = useSnapshot(connectionState)
	const [view, setView] = useState<FormView>()
	// Saved connection being edited; undefined for a new one or once another tab removed it.
	const edited = view?.kind === 'edit' ? connections.find((c) => c.id === view.id) : undefined

	// Highlights the active profile's connection each time the modal opens.
	useEffect(() => {
		if (open && profileState.profiles.length > 0) highlightConnection(connectionState, activeProfile(profileState).connectionId)
	}, [open])

	// Returns to the list when the connection being edited is removed, such as by another tab.
	useEffect(() => {
		if (view?.kind === 'edit' && !edited) setView(undefined)
	}, [view, edited])

	// Hides the modal and returns it to the list with nothing highlighted, so it opens on the profile's connection; open
	// connections stay open.
	function handleClose() {
		connectionState.open = false
		connectionState.selected = undefined
		setView(undefined)
	}

	return (
		<Modal open={open} onClose={handleClose} title="Connections" className="max-w-160">
			{view === undefined ? <ConnectionList onNew={() => setView({ kind: 'new' })} onEdit={() => selected !== undefined && setView({ kind: 'edit', id: selected })} /> : <ConnectionForm key={view.kind === 'edit' ? view.id : 'new'} connection={edited} onDone={() => setView(undefined)} />}
			<DisconnectConfirmation />
		</Modal>
	)
}

// Confirmation of a disconnect the server refused because work depends on the connection: it lists that work, for every
// tab and profile, and closes the connection anyway only once confirmed. Cancel keeps it open.
function DisconnectConfirmation() {
	const { guarded, connections } = useSnapshot(connectionState)
	const connection = connections.find((c) => c.id === guarded?.connectionId)

	// Forgets the refused close.
	function handleCancel() {
		connectionState.guarded = undefined
	}

	// Closes the connection, ending the work that depends on it.
	function handleConfirm() {
		const target = connectionState.connections.find((c) => c.id === connectionState.guarded?.connectionId)
		connectionState.guarded = undefined
		if (target) void disconnect(connectionState, target, true)
	}

	return (
		<Modal open={guarded !== undefined && connection !== undefined} onClose={handleCancel} title={`Disconnect “${connection?.name ?? ''}”?`} className="max-w-md">
			<div className="flex flex-col gap-2 text-sm leading-5 text-ink-200">
				<p className="m-0">Disconnecting ends this work, started from any tab or profile:</p>
				<ul className="m-0 flex list-disc flex-col gap-1 ps-5">
					{guarded?.dependents.map((dependent, index) => (
						<li key={index}>{dependentLabel(dependent)}</li>
					))}
				</ul>
			</div>
			<ModalActions>
				<Button variant="secondary" onClick={handleCancel} data-autofocus>
					Cancel
				</Button>
				<Button variant="danger" onClick={handleConfirm}>
					Disconnect anyway
				</Button>
			</ModalActions>
		</Modal>
	)
}

// Properties of the list view of the Connections modal.
interface ConnectionListProps {
	// Opens the form for a new connection.
	readonly onNew: () => void
	// Opens the form on the highlighted connection.
	readonly onEdit: () => void
}

// Saved connections with their status, and the actions on the highlighted one: connect or disconnect, use it in the
// profile, open its Equipment Setup, and edit it.
function ConnectionList({ onNew, onEdit }: ConnectionListProps) {
	const { connections, selected, servers, loading, errors } = useSnapshot(connectionState)
	const profiles = useSnapshot(profileState)
	const profileConnectionId = profiles.profiles.length > 0 ? activeProfile(profiles).connectionId : undefined
	const selectedConnection = connections.find((c) => c.id === selected)
	// Whether the server holds the highlighted connection open, for this or another tab.
	const selectedIsOpen = serverOf(servers, selectedConnection) !== undefined
	// Pending request on the highlighted connection.
	const selectedLoading = loading?.connectionId === selected ? loading?.kind : undefined
	// Failure of the highlighted connection's last connect or disconnect.
	const error = selected === undefined ? undefined : errors[selected]
	const inProfile = selected !== undefined && selected === profileConnectionId
	// Row that takes the focus: the highlighted one, else the profile's, else the first.
	const focusId = selected ?? (connections.some((c) => c.id === profileConnectionId) ? profileConnectionId : connections[0]?.id)
	const empty = connections.length === 0

	// Disconnects the highlighted connection when the server holds it open; otherwise connects it, and makes it the
	// active profile's connection once the server holds it open, so a failed attempt leaves the profile as it was.
	async function handleConnection() {
		const connection = connectionState.connections.find((c) => c.id === selected)
		if (!connection) return

		if (serverOf(connectionState.servers, connection)) {
			await disconnect(connectionState, connection)
		} else {
			await connect(connectionState, connection)
			if (serverOf(connectionState.servers, connection)) selectConnection(profileState, connection.id)
		}
	}

	// Makes the highlighted connection the one the active profile works with, without opening it.
	function handleUse() {
		if (selected !== undefined) selectConnection(profileState, selected)
	}

	// Closes this modal and opens the Equipment Setup of the profile's connection.
	function handleEquipment() {
		connectionState.open = false
		openEquipmentSetup(deviceState)
	}

	const connectBlocker = selected === undefined ? 'Select a connection' : loading !== undefined && selectedLoading === undefined ? 'Wait for the pending request to finish' : undefined

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center gap-4">
				<SectionHeading className="flex-1">Saved connections · {connections.length}</SectionHeading>
				<Button variant={empty ? 'primary' : 'secondary'} data-autofocus={empty || undefined} onClick={onNew}>
					New connection
				</Button>
			</div>
			<div className="max-h-80 overflow-y-auto">
				<List emptyText="No saved connections yet. Add the INDI or Alpaca server of your rig, or the built-in simulator, with New connection.">
					{connections.map((c) => {
						const status = connectionStatus(loading?.connectionId === c.id ? loading.kind : undefined, serverOf(servers, c) !== undefined, errors[c.id])
						return (
							<ListItem
								key={c.id}
								title={c.name}
								description={connectionDescription(c, c.id === profileConnectionId)}
								meta={<StatusBadge tone={status.tone} label={status.label} title={status.title} />}
								selected={c.id === selected}
								autoFocus={c.id === focusId}
								onClick={() => (connectionState.selected = c.id)}
							/>
						)
					})}
				</List>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button variant={selectedIsOpen ? 'secondary' : 'primary'} disabled={connectBlocker !== undefined || selectedLoading !== undefined} title={connectBlocker ?? (selectedIsOpen ? 'Closes this connection for every tab and browser' : undefined)} onClick={() => void handleConnection()}>
					{selectedLoading === 'connect' ? 'Connecting…' : selectedLoading === 'disconnect' ? 'Disconnecting…' : selectedIsOpen ? 'Disconnect' : 'Connect'}
				</Button>
				<Button variant="secondary" disabled={selected === undefined || inProfile} title={selected === undefined ? 'Select a connection' : inProfile ? 'The active profile already uses this connection' : undefined} onClick={handleUse}>
					Use in profile
				</Button>
				<Button variant="secondary" disabled={!inProfile} title={selected === undefined ? 'Select a connection' : inProfile ? undefined : 'Use this connection in the profile to set up its equipment'} onClick={handleEquipment}>
					Equipment Setup
				</Button>
				<Button variant="secondary" className="ml-auto" disabled={selected === undefined || selectedIsOpen} title={selected === undefined ? 'Select a connection' : selectedIsOpen ? 'Disconnect to edit' : undefined} onClick={onEdit}>
					Edit
				</Button>
			</div>
			{error && selectedConnection && (
				<div className="flex flex-col gap-1 text-sm leading-5">
					<p className="m-0 text-danger">{error}</p>
					{recoveryHint(selectedConnection) && <p className="m-0 text-ink-300">{recoveryHint(selectedConnection)}</p>}
				</div>
			)}
		</div>
	)
}

// Properties of the form view of the Connections modal.
interface ConnectionFormProps {
	// Saved connection to edit; undefined for a new one.
	readonly connection?: Connection
	// Returns to the list, after a save, a removal, or Cancel.
	readonly onDone: () => void
}

// Form that saves a new connection or the edited one, and removes the edited one once confirmed.
function ConnectionForm({ connection, onDone }: ConnectionFormProps) {
	const [form, setForm] = useState<ConnectionInput>(() => (connection ? { name: connection.name, host: connection.host, port: connection.port, type: connection.type } : EMPTY_FORM))
	const { servers, connections } = useSnapshot(connectionState)
	const profiles = useSnapshot(profileState)
	const blocker = saveBlocker(form, connections, connection?.id)
	// Whether the server holds the edited connection open, which blocks its removal.
	const isOpen = serverOf(servers, connection) !== undefined
	// Names of the profiles that select the edited connection or keep an equipment setup for it.
	const affected = connection ? profiles.profiles.filter((p) => p.connectionId === connection.id || connection.id in p.equipment).map((p) => p.name) : []

	// Saves the form as a new connection, or over the edited one, and returns to the list on success. An open connection
	// whose endpoint changed is closed and opened again at the new one; its devices keep their equipment.
	function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
		e.preventDefault()
		const reopen = connection && isOpen && !sameEndpoint(connection.type === 'SIMULATOR' ? { type: 'SIMULATOR' } : connection, form)
		const saved = saveConnection(connectionState, form, connection?.id)
		if (!saved) return
		onDone()
		if (reopen)
			void disconnect(connectionState, saved).then(async (closed) => {
				if (closed) await connect(connectionState, saved)
			})
	}

	// Removes the edited connection; profiles that used it lose their selection and its equipment setup.
	function handleRemove() {
		if (!connection) return
		removeConnection(connectionState, connection.id)
		forgetConnection(profileState, connection.id)
		onDone()
	}

	return (
		<form onSubmit={handleSubmit} className="flex flex-col gap-4">
			<SectionHeading>{connection ? 'Edit connection' : 'New connection'}</SectionHeading>
			<TextInput autoFocus label="Name" placeholder="Observatory" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
			<Select label="Type" className="flex-none" options={CONNECTION_TYPES} format={typeLabel} value={form.type} onChange={(type) => setForm({ ...form, type })} />
			{form.type === 'ALPACA' && <AlpacaDiscovery form={form} onPick={(server) => setForm(fillFromDiscovered(form, server))} />}
			<div className="grid grid-cols-[minmax(0,1fr)_11rem] gap-4">
				<TextInput inputMode="url" disabled={form.type === 'SIMULATOR'} title={form.type === 'SIMULATOR' ? 'The simulator runs inside the Nebulosa server' : undefined} label="Host" placeholder="192.168.0.10" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
				<NumberInput disabled={form.type === 'SIMULATOR'} label="Port" min={1} max={65535} value={form.port} onChange={(port) => setForm({ ...form, port })} />
			</div>
			<div className="mt-1 flex flex-wrap items-center gap-2">
				{connection && (
					<ConfirmButton destructive disabled={isOpen} tooltip={isOpen ? 'Disconnect to remove' : undefined} title={`Remove “${connection.name}”?`} message={removalMessage(affected)} confirmLabel="Remove" onConfirm={handleRemove}>
						Remove
					</ConfirmButton>
				)}
				<div className="ml-auto flex gap-2">
					<Button variant="secondary" onClick={onDone}>
						Cancel
					</Button>
					<Button type="submit" disabled={blocker !== undefined} title={blocker}>
						Save
					</Button>
				</div>
			</div>
		</form>
	)
}

// Properties of the search for Alpaca servers of the connection form.
interface AlpacaDiscoveryProps {
	// Current values of the form, whose endpoint marks the server it matches.
	readonly form: ConnectionInput
	// Fills the form with the chosen server.
	readonly onPick: (server: DiscoveredAlpacaServer) => void
}

// What the search for Alpaca servers shows: nothing searched yet, a search running, the servers found, or its failure.
type DiscoveryView = { readonly kind: 'idle' } | { readonly kind: 'searching' } | { readonly kind: 'found'; readonly servers: readonly DiscoveredAlpacaServer[] } | { readonly kind: 'failed'; readonly message: string }

// Search, run on demand by the Nebulosa server on its own network, for the Alpaca servers that answer discovery, and the
// list of those found; choosing one fills the form. The results live only while the form shows an Alpaca connection, and
// a running search is abandoned when it stops showing one.
function AlpacaDiscovery({ form, onPick }: AlpacaDiscoveryProps) {
	const [view, setView] = useState<DiscoveryView>({ kind: 'idle' })
	const { connections } = useSnapshot(connectionState)
	// Request of the running search, aborted when the form closes or leaves the Alpaca type.
	const request = useRef<AbortController>(undefined)

	// Abandons the running search on unmount.
	useEffect(() => () => request.current?.abort(), [])

	// Runs a search, replacing the servers of the previous one.
	async function handleSearch() {
		const controller = new AbortController()
		request.current = controller
		setView({ kind: 'searching' })

		try {
			setView({ kind: 'found', servers: await discoverAlpacaServers(controller.signal) })
		} catch (error) {
			if (!aborted(error)) setView({ kind: 'failed', message: error instanceof Error ? error.message : 'Unable to search the network' })
		}
	}

	const searching = view.kind === 'searching'
	const status = searching ? 'Searching the network of the Nebulosa server…' : view.kind === 'found' ? `${view.servers.length} ${view.servers.length === 1 ? 'server' : 'servers'} found` : 'Search the network of the Nebulosa server for Alpaca servers to fill in this connection.'

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-4">
				<p className="m-0 min-w-0 flex-1 text-sm leading-5 text-ink-300">{status}</p>
				<Button variant="secondary" className="flex-none" disabled={searching} onClick={() => void handleSearch()}>
					{searching ? 'Searching…' : view.kind === 'idle' ? 'Find servers' : 'Search again'}
				</Button>
			</div>
			{view.kind === 'found' && (
				<div className="max-h-56 overflow-y-auto">
					<List className="pe-1" emptyText="No Alpaca server answered. The search reaches only the network of the Nebulosa server, and only servers with discovery turned on and UDP port 32227 open in their firewall.">
						{view.servers.map((server) => {
							const endpoint = discoveredEndpoint(server)
							const saved = connections.find((c) => sameEndpoint({ type: 'ALPACA', host: server.host, port: server.port }, c))
							return (
								<ListItem
									key={endpoint}
									title={server.name ?? endpoint}
									description={[server.manufacturer, server.name && endpoint, discoveredDevices(server.devices)].filter(Boolean).join(' · ')}
									meta={saved && `Saved as “${saved.name}”`}
									selected={sameEndpoint({ type: 'ALPACA', host: server.host, port: server.port }, form)}
									onClick={() => onPick(server)}
								/>
							)
						})}
					</List>
				</div>
			)}
			{view.kind === 'failed' && <p className="m-0 text-sm leading-5 text-danger">{view.message}</p>}
		</div>
	)
}
