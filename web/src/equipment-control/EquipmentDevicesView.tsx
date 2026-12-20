import { useMemo } from 'react'
import { useSnapshot } from 'valtio'
import { connectionState } from '../connection/connection'
import { useProfileConnections } from '../connection/useProfileConnections'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatList, formatSentence } from '../format'
import { navigate, routeState } from '../shell/route'
import { useMediaQuery, WIDE_SCREEN } from '../shell/useMediaQuery'
import { EmptyState } from '../shell/WorkspaceLayout'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { controlRuntime } from './control'
import { DeviceDetail } from './DeviceDetail'
import { DeviceSelect, DeviceSidebar } from './DeviceSidebar'
import { EquipmentHeader, RefreshButton } from './EquipmentHeader'
import { EquipmentOverview } from './EquipmentOverview'
import { type DeviceGroup, findGroup, groupDevices } from './groups'
import { useWatchedIndiDevices } from './indi/useIndi'
import { ReadinessStrip } from './ReadinessStrip'

// Devices of Equipment, behind two of its tabs. Devices is the manual control of every device the active profile's open
// connections discovered, whether or not the equipment setup assigns it a role, and of every device their INDI servers
// report, even one Nebulosa does not manage, which shows its INDI properties only, listed by connection: a list and the
// detail of the device chosen, which is part of the URL, so a reload shows it again; a device of a connection the
// profile does not use is never shown in its place. Overview is the readiness of the rig over a tile for each device of
// the profile's roles, and choosing one shows it in Devices. Both say what is missing while the profile has no open
// connection. Opening, leaving, or switching devices here never connects, disconnects, or stops anything, and every
// command goes through the server.

// Opens the connections modal.
function openConnections() {
	connectionState.open = true
}

// Button opening the connections modal.
const CONNECTIONS_ACTION = (
	<Button variant="secondary" onClick={openConnections}>
		Open Connections
	</Button>
)

// Overview or Devices tab of Equipment.
export function EquipmentDevicesView({ tab }: { readonly tab: 'overview' | 'devices' }) {
	const { route } = useSnapshot(routeState)
	const { connections } = useSnapshot(connectionState)
	const { connections: used, closed, status } = useProfileConnections()
	const runtime = useWatchedDevices()
	const indiDevices = useWatchedIndiDevices()
	const control = useSnapshot(controlRuntime)
	const wide = useMediaQuery(WIDE_SCREEN)
	// Name and type of each open connection of the profile, by server connection id, in the profile's order.
	const open = used.filter(({ serverId }) => serverId !== undefined)
	const connectionNames = Object.fromEntries(open.map(({ serverId, connection }) => [serverId!, connection.name]))
	const order = open.map(({ serverId }) => serverId!)
	const grouped = useMemo(() => groupDevices(runtime.devices, indiDevices), [runtime.devices, indiDevices])
	const groups = grouped.toSorted((a, b) => order.indexOf(a.connectionId) - order.indexOf(b.connectionId))
	const names = formatList(used.map(({ connection }) => connection.name))
	const deviceId = route.workspace === 'equipment' ? route.device : undefined
	const view = route.workspace === 'equipment' ? route.view : undefined
	const selected = findGroup(groups, deviceId)

	function select(group: DeviceGroup) {
		// A device no interface manages only has its INDI properties.
		navigate(routeState, { workspace: 'equipment', tab: 'devices', device: group.id, view: group.primary ? undefined : 'indi' })
	}

	function body() {
		if (connections.length === 0) return <EmptyState title="No connections" description="Add the server of your equipment in Connections." action={CONNECTIONS_ACTION} />
		if (used.length === 0) return <EmptyState title="No connection used" description="Choose the connections of this profile in Connections." action={CONNECTIONS_ACTION} />
		if (status === 'connecting') return <EmptyState title={`Connecting to ${formatList(closed.map((c) => c.name))}…`} />
		if (status === 'disconnected') return <EmptyState title={`${names} ${used.length === 1 ? 'is' : 'are'} not connected`} description="Connect in Connections. This page never opens or closes a connection." action={CONNECTIONS_ACTION} />
		if (groups.length === 0) return <EmptyState title={runtime.loading ? 'Loading devices…' : 'No devices discovered'} description={runtime.loading ? undefined : `${formatList(open.map(({ connection }) => connection.name))} ${open.length === 1 ? 'has' : 'have'} not reported any device yet.`} />

		const detail = selected ? (
			<DeviceDetail key={selected.hardwareId} group={selected} view={view} messages={open.find(({ serverId }) => serverId === selected.connectionId)?.connection.type === 'INDI'} />
		) : deviceId ? (
			<EmptyState title="Device not found" description="No open connection of this profile has such a device. It may have been removed." />
		) : (
			<EmptyState title="No device chosen" description="Choose a device to control it. Overview shows the devices of the roles of this profile at a glance." />
		)

		if (tab === 'overview') return <EquipmentOverview groups={groups} runtime={runtime} onSelect={select} />

		return wide ? (
			<div className="flex min-h-0 flex-1">
				<DeviceSidebar groups={groups} connectionNames={connectionNames} runtime={runtime} selected={selected} onSelect={select} />
				{detail}
			</div>
		) : (
			<div className="flex min-h-0 flex-1 flex-col">
				<DeviceSelect groups={groups} connectionNames={connectionNames} runtime={runtime} selected={selected} onSelect={select} />
				{detail}
			</div>
		)
	}

	return (
		<>
			<EquipmentHeader tab={tab} actions={<RefreshButton />} />
			{tab === 'overview' && <ReadinessStrip />}
			{control.loadError && (status === 'connected' || status === 'partial') && (
				<div className="flex-none border-b border-line-100 px-4 py-2">
					<Notice error>{formatSentence(`The device states could not be loaded: ${control.loadError}`)}</Notice>
				</div>
			)}
			<div className="relative flex min-h-0 flex-1 flex-col">{body()}</div>
		</>
	)
}
