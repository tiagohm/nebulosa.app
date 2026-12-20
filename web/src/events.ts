import type { ClientMessage, ServerEvent } from 'api'
import { nanoid } from 'nanoid'

// Client side of the server event WebSocket: keeps one socket open for the tab and fans parsed events
// out to listeners, reconnecting when the server goes away (e.g. on a dev server restart). Open listeners
// run every time the socket opens, so state missed while it was closed can be fetched again, and close listeners every
// time an open socket closes, so the tab can tell it lost the server. The socket names the
// page with a client id, the same for every reopen while the page lives, so the server keeps what the page holds
// (such as the captured frames its Capture tabs show) while its socket is closed, such as when a phone locks. A
// few views also send control messages over the socket, such as the subscription to the INDI properties of a
// device, which the server ties to the socket itself, so they send them again on every open. A hot reload of this module
// under the development server keeps the connection of the page (see Connection).

// Receiver of server events.
export type ServerEventListener = (event: ServerEvent) => void

// Delay before reopening a dropped socket, in milliseconds.
const RECONNECT_DELAY = 2000

// Receiver of socket opens.
export type OpenListener = () => void

// Receiver of the closes of an open socket.
export type CloseListener = () => void

// Connection of the page to the server events: one per page. A hot reload of this module under the development server
// evaluates it again but only rebinds the imports of the modules that use it, so the listeners they registered stay
// with the connection of the previous run; each run hands the connection to the next one through import.meta.hot,
// which is absent at runtime, in tests, and in the executable. The page thus keeps one socket and one client id.
interface Connection {
	// Id of this page for the server, generated on load: the documents of the page do not survive a reload, so neither
	// does the id.
	readonly clientId: string
	// Listeners registered by this tab.
	readonly listeners: Set<ServerEventListener>
	// Listeners called on every socket open.
	readonly openListeners: Set<OpenListener>
	// Listeners called when an open socket closes; a socket that never opened closes silently.
	readonly closeListeners: Set<CloseListener>
	// Whether the socket was opened once; afterwards it reopens itself.
	started: boolean
	// Socket of the tab while it is open.
	current?: WebSocket
}

// Returns the connection of a page that has not opened its socket yet.
function newConnection(): Connection {
	return { clientId: nanoid(), listeners: new Set(), openListeners: new Set(), closeListeners: new Set(), started: false }
}

// Connection of this page, handed over by the previous run of this module after a hot reload.
const connection: Connection = import.meta.hot ? (import.meta.hot.data.connection ??= newConnection()) : newConnection()

// Id of this page for the server (see Connection).
export const clientId = connection.clientId

// Opens the socket and schedules a reopen when it closes.
function open() {
	const url = new URL('/api/ws', location.href)
	url.searchParams.set('client', clientId)
	url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'

	const socket = new WebSocket(url)

	socket.addEventListener('open', () => {
		connection.current = socket
		for (const listener of connection.openListeners) listener()
	})

	socket.addEventListener('message', (message: MessageEvent<string>) => {
		const event = JSON.parse(message.data) as ServerEvent
		for (const listener of connection.listeners) listener(event)
	})

	socket.addEventListener('close', () => {
		if (connection.current === socket) {
			connection.current = undefined
			for (const listener of connection.closeListeners) listener()
		}

		setTimeout(open, RECONNECT_DELAY)
	})
}

// Opens the socket once.
function start() {
	if (connection.started) return
	connection.started = true
	open()
}

// Registers a listener for server events, opening the socket on first use. Returns a function that
// removes the listener.
export function subscribe(listener: ServerEventListener): () => void {
	connection.listeners.add(listener)
	start()
	return () => connection.listeners.delete(listener)
}

// Registers a listener called whenever the socket opens or reopens, opening it on first use. Returns a
// function that removes the listener.
export function onOpen(listener: OpenListener): () => void {
	connection.openListeners.add(listener)
	start()
	return () => connection.openListeners.delete(listener)
}

// Sends a control message over the socket. Returns false when the socket is not open, so the message was not
// sent; its sender sends it again from an open listener.
export function send(message: ClientMessage): boolean {
	const { current } = connection
	if (current?.readyState !== WebSocket.OPEN) return false
	current.send(JSON.stringify(message))
	return true
}

// Registers a listener called whenever an open socket closes, opening the socket on first use. A failed attempt to
// reopen it is not reported again. Returns a function that removes the listener.
export function onClose(listener: CloseListener): () => void {
	connection.closeListeners.add(listener)
	start()
	return () => connection.closeListeners.delete(listener)
}
