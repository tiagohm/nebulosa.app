import { cn } from 'cn'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { deviceState, openEquipmentSetup, refreshDevices } from '../equipment/equipment'
import { formatList } from '../format'
import { operationsState, refreshOperations } from '../operations'
import { Button } from '../ui/Button'
import { controlRuntime, refreshStates } from './control'

// Header of Equipment, the Equipment Control page: the connections the active profile uses and the real state of their
// servers, then the ways to what prepares the rig, the Equipment Setup and Connections. The page never opens or closes a
// connection: changing them is done in Connections, and refreshing only fetches the server's state again.

// Header with the connections of the page.
export function ConnectionHeader() {
	const { connections, closed, status } = useProfileConnections()
	const names = connections.map(({ connection }) => connection.name)
	const text =
		names.length === 0
			? 'No connection used by this profile'
			: names.length === 1
				? `${names[0]} · ${connections[0].connection.type} · ${status === 'connected' ? 'Connected' : status === 'connecting' ? 'Connecting' : 'Not connected'}`
				: `${formatList(names)} · ${status === 'connected' ? 'Connected' : status === 'partial' ? `${formatList(closed.map((c) => c.name))} not connected` : status === 'connecting' ? 'Connecting' : 'Not connected'}`

	function refresh() {
		void refreshDevices(deviceState)
		void refreshStates(controlRuntime)
		void refreshOperations(operationsState)
	}

	return (
		<header className="flex min-h-12 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-100 bg-base-100 px-4 py-1.5">
			<h1 className="m-0 flex-none text-base font-semibold text-ink-100">Equipment</h1>
			<div className="flex min-w-0 items-center gap-2 text-xs text-ink-200">
				<span className={cn('size-1.5 flex-none rounded-full', status === 'connected' ? 'bg-success' : status === 'partial' ? 'bg-warning' : status === 'connecting' ? 'bg-accent' : 'border border-ink-300')} />
				<span className="truncate" title={text}>
					{text}
				</span>
			</div>
			<div className="ml-auto flex flex-none items-center gap-2">
				<Button variant="secondary" onClick={refresh} disabled={status !== 'connected' && status !== 'partial'}>
					Refresh
				</Button>
				<Button variant="secondary" onClick={() => openEquipmentSetup(deviceState)}>
					Equipment Setup
				</Button>
				<Button variant="secondary" onClick={() => (connectionState.open = true)}>
					Connections
				</Button>
			</div>
		</header>
	)
}
