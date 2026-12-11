import { tv } from 'tailwind-variants'
import { formatList } from '../format'
import { useNow } from '../useNow'
import { connectionState, reconnectionText } from './connection'
import { useProfileConnections } from './useProfileConnections'

// Top bar indicator of the connections the tab's active profile uses and the real state of their servers: a pulsing
// dot while the server holds every one open, a steady warning dot while only some are open, a fading accent dot while
// connecting or reconnecting a lost one, and a hollow dot while none is open or the profile uses none. Opens the
// connections modal when clicked.

// Styles of the status dot and its pulse ring for each status.
const indicator = tv({
	slots: {
		dot: 'relative inline-flex size-2 rounded-full',
		ring: 'absolute inline-flex size-full rounded-full',
	},
	variants: {
		status: {
			connected: { dot: 'bg-success', ring: 'animate-ping bg-success opacity-60 motion-reduce:hidden' },
			partial: { dot: 'bg-warning', ring: 'hidden' },
			connecting: { dot: 'animate-pulse bg-accent motion-reduce:animate-none', ring: 'hidden' },
			disconnected: { dot: 'border-[1.5px] border-ink-300 box-border', ring: 'hidden' },
		},
	},
})

// Button with the name of the profile's connection, or how many it uses, and the state of their servers.
export function ConnectionIndicator() {
	const { connections, closed, reconnecting, status } = useProfileConnections()
	const now = useNow(reconnecting.length > 0)
	const names = connections.map(({ connection }) => connection.name)
	const [lost] = reconnecting
	const label = lost ? reconnectionText(lost.reconnection, now) : status === 'connecting' ? 'Connecting…' : names.length === 0 ? 'No connection' : names.length === 1 ? names[0] : `${names.length} connections`
	const title =
		names.length === 0
			? 'This profile uses no connection'
			: lost
				? `${formatList(reconnecting.map(({ connection }) => connection.name))} lost; Nebulosa opens ${reconnecting.length === 1 ? 'it' : 'them'} again until closed`
				: status === 'connected'
					? `Connected to ${formatList(names)}`
					: status === 'partial'
						? `Not connected: ${formatList(closed.map((c) => c.name))}`
						: status === 'connecting'
							? `Connecting to ${formatList(closed.map((c) => c.name))}`
							: `${formatList(names)} · Not connected`
	const { dot, ring } = indicator({ status })

	return (
		<button
			type="button"
			title={title}
			onClick={() => (connectionState.open = true)}
			className="flex h-8 max-w-56 cursor-pointer items-center justify-center gap-2 rounded-full border border-line-100 bg-base-100 px-3 text-xs text-ink-200 transition-colors duration-150 hover:border-line-200 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-sm:px-2.5"
		>
			<span className="relative flex size-2 flex-none">
				<span className={ring()} />
				<span className={dot()} />
			</span>
			<span className={status === 'disconnected' ? 'truncate text-ink-300 max-sm:hidden' : 'truncate max-sm:hidden'}>{label}</span>
		</button>
	)
}
