import { cn } from 'cn'
import type { ReactNode } from 'react'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { deviceState, refreshDevices } from '../equipment/equipment'
import { formatList } from '../format'
import { operationsState, refreshOperations } from '../operations'
import { EQUIPMENT_TAB_LABELS, EQUIPMENT_TABS, type EquipmentTabId, navigate, routeState } from '../shell/route'
import { Button } from '../ui/Button'
import { TabStrip } from '../ui/TabStrip'
import { controlRuntime, refreshStates } from './control'

// Page header of Equipment, the same on each of its tabs: the name of the destination, its tabs (Overview, Devices,
// Setup, Observatory), the connections the active profile uses with the real state of their servers, then the actions of
// the tab shown and the way to Connections. The page never opens or closes a connection: changing them is done in
// Connections, and refreshing only fetches the server's state again.

export interface EquipmentHeaderProps {
	// Tab shown.
	readonly tab: EquipmentTabId
	// Actions of the tab shown, before Connections.
	readonly actions?: ReactNode
}

// Header of the Equipment page.
export function EquipmentHeader({ tab, actions }: EquipmentHeaderProps) {
	const { connections, closed, status } = useProfileConnections()
	const names = connections.map(({ connection }) => connection.name)
	const text =
		names.length === 0
			? 'No connection used by this profile'
			: names.length === 1
				? `${names[0]} · ${connections[0].connection.type} · ${status === 'connected' ? 'Connected' : status === 'connecting' ? 'Connecting' : 'Not connected'}`
				: `${formatList(names)} · ${status === 'connected' ? 'Connected' : status === 'partial' ? `${formatList(closed.map((c) => c.name))} not connected` : status === 'connecting' ? 'Connecting' : 'Not connected'}`

	return (
		<header className="flex min-h-12 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-100 bg-base-100 px-4 py-1">
			<h1 data-workspace-title tabIndex={-1} className="m-0 flex-none text-base font-semibold text-ink-100 outline-none">
				Equipment
			</h1>
			<TabStrip<EquipmentTabId> ruled={false} className="min-w-0 shrink" tabs={EQUIPMENT_TABS} value={tab} format={(each) => EQUIPMENT_TAB_LABELS[each]} onChange={(next) => navigate(routeState, next === 'overview' ? { workspace: 'equipment' } : { workspace: 'equipment', tab: next })} />
			<div className="flex min-w-0 items-center gap-2 text-xs text-ink-200 max-lg:hidden">
				<span className={cn('size-1.5 flex-none rounded-full', status === 'connected' ? 'bg-success' : status === 'partial' ? 'bg-warning' : status === 'connecting' ? 'bg-accent' : 'border border-ink-300')} />
				<span className="truncate" title={text}>
					{text}
				</span>
			</div>
			<div className="ml-auto flex flex-none flex-wrap items-center justify-end gap-2">
				{actions}
				<Button variant="secondary" onClick={() => (connectionState.open = true)}>
					Connections
				</Button>
			</div>
		</header>
	)
}

// Refresh of the tabs that show the devices: fetches the devices, their states, and the operations of the server again.
// It changes nothing on the server.
export function RefreshButton() {
	const { status } = useProfileConnections()

	function refresh() {
		void refreshDevices(deviceState)
		void refreshStates(controlRuntime)
		void refreshOperations(operationsState)
	}

	return (
		<Button variant="secondary" onClick={refresh} disabled={status !== 'connected' && status !== 'partial'}>
			Refresh
		</Button>
	)
}
