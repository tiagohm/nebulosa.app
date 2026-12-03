import { cn } from 'cn'
import { type KeyboardEvent, type ReactNode, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { connect, connectionState, serverOf } from '../connection/connection'
import { operationsEndedBy, operationsState } from '../operations'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Modal, ModalActions } from '../ui/Modal'
import { moveIndex } from '../ui/navigation'
import { deviceState, type EquipmentTab, roleDevice, switchSetup } from './equipment'
import { EquipmentDevices } from './EquipmentDevices'
import { EquipmentInventory } from './EquipmentInventory'
import { EquipmentRelations } from './EquipmentRelations'
import { inventoryState } from './inventory'
import { unansweredRelations } from './relations'
import { ROLES } from './roles'
import { useWatchedDevices } from './useEquipment'

// Modal of the active profile's Equipment Setup, the one place that says which devices work together and how, and what
// each physical device is. It has three tabs: Devices assigns the equipment of the devices of the profile's connection to
// the equipment roles and connects or disconnects them one by one (EquipmentDevices); Relations holds every setting that
// ties parts of the setup together, such as the telescope a camera looks through (EquipmentRelations), its label counting
// the relations waiting for an answer; and Inventory lists every physical device the server knows, shared by every
// profile, with what is not tied to a role: absent and archived equipment, notes, declared sensors, merges, and splits
// (EquipmentInventory), its label counting the devices waiting for a confirmation. Connect
// all and Disconnect all switch every assigned device; Disconnect all asks first, since it drops the whole rig, and
// closing the modal never disconnects anything. Without a connection, or while its server is not connected, the
// Devices tab says how to fix it, and the relations that need no device stay editable.

// Tabs in display order.
const TABS: readonly EquipmentTab[] = ['devices', 'relations', 'inventory']

// Equipment Setup modal, shown while deviceState.open is true; works on the active profile only.
export function EquipmentModal() {
	const { open, tab } = useSnapshot(deviceState)
	const profiles = useSnapshot(profileState)
	const { connections, servers, loading, errors } = useSnapshot(connectionState)
	const runtime = useWatchedDevices()
	const { devices: resolutions } = useSnapshot(inventoryState)
	const operations = useSnapshot(operationsState)
	const profile = activeProfile(profiles)
	const setup = activeSetup(profile)
	const connection = connections.find((c) => c.id === profile.connectionId)
	const serverOpen = serverOf(servers, connection) !== undefined
	const serverConnecting = connection !== undefined && loading?.kind === 'connect' && loading.connectionId === connection.id
	// Failure of the last connect or disconnect of the profile's connection.
	const connectionError = connection && errors[connection.id]
	// Assigned devices present on the connection, and those without a pending request: the ones Connect all or
	// Disconnect all would switch.
	const assignedIds = new Set(ROLES.flatMap(({ role }) => roleDevice(setup, role, runtime)?.id ?? []))
	const present = runtime.devices.filter((d) => assignedIds.has(d.id))
	const idle = present.filter((d) => !runtime.pending[d.id])
	const toConnect = idle.filter((d) => !d.connected)
	const toDisconnect = idle.filter((d) => d.connected)
	// Roles whose device Disconnect all would disconnect, named by role since devices of one driver can share a name.
	const disconnectRoles = ROLES.filter((definition) => toDisconnect.some((d) => d.id === roleDevice(setup, definition.role, runtime)?.id)).map((definition) => definition.label)
	// Why Connect all or Disconnect all cannot run, as their tooltip.
	const offlineReason = connection && !serverOpen ? `Connect ${connection.name} to list its devices` : undefined
	const connectAllReason = offlineReason ?? (present.length === 0 ? 'No assigned device is on this connection' : toConnect.length === 0 ? 'Every assigned device is connected or switching' : undefined)
	const disconnectAllReason = offlineReason ?? (toDisconnect.length === 0 ? 'No assigned device is connected' : undefined)
	// Operations Disconnect all would end, since a disconnection cancels every operation holding the device.
	const endedByAll = operationsEndedBy(operations, toDisconnect)
	const assignedCount = ROLES.filter(({ role }) => setup[role] !== undefined).length
	const unanswered = unansweredRelations(profile)
	// Devices of the open connections waiting for the operator: a suggestion to confirm, or a conflict.
	const pendingDevices = Object.values(resolutions).filter((resolution) => resolution.suggestion !== undefined || resolution.status === 'conflict').length

	// Closes this modal.
	function close() {
		deviceState.open = false
	}

	// Shows a tab of this modal.
	function show(next: EquipmentTab) {
		deviceState.tab = next
	}

	// Closes this modal and opens the Connections modal, where the profile's connection is chosen.
	function openConnections() {
		deviceState.open = false
		connectionState.open = true
	}

	// Label of each tab, with what it holds: the roles assigned, or the relations waiting for an answer.
	function tabLabel(value: EquipmentTab) {
		if (value === 'devices') return <TabLabel aside={`${assignedCount} of ${ROLES.length}`}>Devices</TabLabel>
		if (value === 'inventory')
			return (
				<TabLabel aside={pendingDevices > 0 ? `${pendingDevices} to confirm` : undefined} warning>
					Inventory
				</TabLabel>
			)
		return (
			<TabLabel aside={unanswered.length > 0 ? `${unanswered.length} to answer` : undefined} warning>
				Relations
			</TabLabel>
		)
	}

	return (
		<Modal open={open} onClose={close} title="Equipment Setup" className="max-w-4xl" fit>
			<div className="flex min-h-0 flex-col gap-4">
				<div className="flex flex-col gap-1">
					<p className="m-0">Choose the devices of this profile and set how they work together.</p>
					<p className="m-0 text-xs leading-5 text-ink-300">
						Profile: <span className="text-ink-200">{profile.name}</span> · Connection: <span className="text-ink-200">{connection?.name ?? 'None'}</span>
						{connection && <> · {serverOpen ? 'Connected' : serverConnecting ? 'Connecting…' : 'Not connected'}</>}
					</p>
				</div>
				<TabStrip tabs={TABS} value={tab} format={tabLabel} onChange={show} />
				<div className="-mr-2 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain pr-2">
					{tab === 'devices' &&
						(!connection ? (
							<ConnectionCallout text="This profile has no connection selected. Choose the server whose devices it uses in Management → Connections.">
								<Button data-autofocus onClick={openConnections}>
									Open Connections
								</Button>
							</ConnectionCallout>
						) : (
							<>
								{!serverOpen && (
									<ConnectionCallout text={`${connection.name} is not connected. The assignments are kept; connect it to list its devices.`}>
										<Button data-autofocus disabled={loading !== undefined} onClick={() => void connect(connectionState, connection)}>
											{serverConnecting ? 'Connecting…' : 'Connect'}
										</Button>
									</ConnectionCallout>
								)}
								{connectionError && !serverOpen && <p className="m-0 text-sm leading-5 text-danger">{connectionError}</p>}
								{serverOpen && runtime.loading && <p className="m-0 text-sm leading-5 text-ink-300">Loading devices…</p>}
								<EquipmentDevices setup={setup} runtime={runtime} offlineReason={offlineReason} resetKey={`${profile.id}:${connection.id}`} />
							</>
						))}
					{tab === 'inventory' && <EquipmentInventory />}
					{tab === 'relations' && <EquipmentRelations profile={profile} setup={setup} runtime={runtime} unanswered={unanswered} onShowDevices={() => show('devices')} />}
				</div>
			</div>
			<ModalActions>
				{connection && (
					<ConfirmButton
						className="mr-auto"
						disabled={disconnectAllReason !== undefined}
						tooltip={disconnectAllReason}
						title="Disconnect all devices?"
						message={`Disconnects ${toDisconnect.length === 1 ? 'the one connected device' : `the ${toDisconnect.length} connected devices`} of this setup, used as ${disconnectRoles.join(', ')}.${endedByAll.length > 0 ? ` It ends ${endedByAll.join(', ')}.` : ''}`}
						confirmLabel="Disconnect all"
						onConfirm={() => void switchSetup(deviceState, setup, false)}
					>
						Disconnect all
					</ConfirmButton>
				)}
				<div className="flex gap-2">
					<Button variant="secondary" onClick={close}>
						Close
					</Button>
					{connection && (
						<Button disabled={connectAllReason !== undefined} title={connectAllReason} onClick={() => void switchSetup(deviceState, setup, true)}>
							Connect all
						</Button>
					)}
				</div>
			</ModalActions>
		</Modal>
	)
}

interface TabStripProps {
	// Tabs in display order.
	readonly tabs: readonly EquipmentTab[]
	// Tab shown.
	readonly value: EquipmentTab
	// Label of a tab.
	readonly format: (value: EquipmentTab) => ReactNode
	// Shows a tab.
	readonly onChange: (value: EquipmentTab) => void
}

// Underlined tabs of the modal, one stop of the Tab order on the tab shown; the arrow keys, Home, and End move to and
// show another one.
function TabStrip({ tabs, value, format, onChange }: TabStripProps) {
	const buttons = useRef<(HTMLButtonElement | null)[]>([])

	// Shows and focuses the tab a navigation key moves to.
	function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
		const next = moveIndex(index, tabs.length, event.key)
		if (next === undefined) return
		event.preventDefault()
		buttons.current[next]?.focus()
		onChange(tabs[next])
	}

	return (
		<div className="flex flex-none gap-1 border-b border-line-100">
			{tabs.map((tab, index) => {
				const active = tab === value

				return (
					<button
						key={tab}
						ref={(button) => {
							buttons.current[index] = button
						}}
						type="button"
						tabIndex={active ? 0 : -1}
						onClick={() => onChange(tab)}
						onKeyDown={(event) => handleKeyDown(event, index)}
						className={cn(
							'-mb-px flex h-9 cursor-pointer items-center border-0 border-b-2 border-solid bg-transparent px-3 font-mono text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
							active ? 'border-accent text-ink-100' : 'border-transparent text-ink-300 hover:text-ink-100',
						)}
					>
						{format(tab)}
					</button>
				)
			})}
		</div>
	)
}

interface TabLabelProps {
	// What the tab holds, in words after its name.
	readonly aside?: string
	// Whether the aside asks for attention.
	readonly warning?: boolean
	// Name of the tab.
	readonly children: ReactNode
}

// Name of a tab followed by what it holds.
function TabLabel({ aside, warning = false, children }: TabLabelProps) {
	return (
		<span className="flex items-center gap-2">
			{children}
			{aside && <span className={cn('text-xs tabular-nums', warning ? 'text-warning' : 'text-ink-300')}>{aside}</span>}
		</span>
	)
}

interface ConnectionCalloutProps {
	// Explanation shown before the action.
	readonly text: string
	// Action that resolves the situation.
	readonly children: ReactNode
}

// Bordered explanation of why devices cannot be shown, with the action that fixes it.
function ConnectionCallout({ text, children }: ConnectionCalloutProps) {
	return (
		<div className="flex flex-wrap items-center gap-4 rounded-md border border-line-100 bg-base-100 px-4 py-3">
			<p className="m-0 min-w-0 flex-[1_1_280px] text-sm leading-5 text-ink-200">{text}</p>
			{children}
		</div>
	)
}
