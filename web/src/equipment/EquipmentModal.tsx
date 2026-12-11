import { cn } from 'cn'
import { type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { connectAll, connectionState, profileConnections, serverOf } from '../connection/connection'
import { formatList } from '../format'
import { operationsEndedBy, operationsState } from '../operations'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Modal, ModalActions } from '../ui/Modal'
import { moveIndex } from '../ui/navigation'
import { deviceState, type EquipmentTab, roleDevice, switchSetup, summaryKey } from './equipment'
import { EquipmentDevices } from './EquipmentDevices'
import { EquipmentInventory } from './EquipmentInventory'
import { EquipmentRelations } from './EquipmentRelations'
import { inventoryAttention, inventoryState } from './inventory'
import { unansweredRelations } from './relations'
import { ROLES } from './roles'
import { useClosedEquipment, useWatchedDevices } from './useEquipment'

// Modal of the active profile's Equipment Setup, the one place that says which devices work together and how, and what
// each physical device is. It has three tabs: Devices assigns the equipment of the devices of the profile's open
// connections to the equipment roles, whatever connection each is on, and connects or disconnects them one by one
// (EquipmentDevices); Relations holds every setting that
// ties parts of the setup together, such as the telescope a camera looks through (EquipmentRelations), its label counting
// the relations waiting for an answer; and Inventory lists every physical device the server knows, shared by every
// profile, where devices are linked to equipment and equipment is edited, merged, archived, and deleted
// (EquipmentInventory), its label counting the suggestions to confirm and the devices in conflict. Below 640 px the tab
// labels count in figures alone. Connect all and Disconnect all, shown on the Devices and Relations tabs, switch every
// assigned device; Disconnect all asks first, since it drops the whole rig, and closing the modal never disconnects
// anything. Without a connection, or while some of the profile's connections are not open, the Devices and Inventory tabs
// say how to fix it, and the relations that need no device stay editable. Leaving the Inventory while its editor holds
// changes asks before they are lost.

// Tabs in display order.
const TABS: readonly EquipmentTab[] = ['devices', 'relations', 'inventory']

// Introduction of each tab, under the title.
const INTROS: Readonly<Record<EquipmentTab, string>> = {
	devices: 'Choose the devices of this profile and set how they work together.',
	relations: 'Choose the devices of this profile and set how they work together.',
	inventory: 'Every physical device the server knows, shared by every profile. A device is linked to its equipment here before a role can take it.',
}

// Equipment Setup modal, shown while deviceState.open is true; works on the active profile only.
export function EquipmentModal() {
	const { open, tab } = useSnapshot(deviceState)
	const profiles = useSnapshot(profileState)
	const { connections, servers, loading, errors } = useSnapshot(connectionState)
	const runtime = useWatchedDevices()
	const closedEquipment = useClosedEquipment()
	const { devices: resolutions } = useSnapshot(inventoryState)
	const operations = useSnapshot(operationsState)
	const profile = activeProfile(profiles)
	const setup = activeSetup(profile)
	// Saved connections the profile uses, and those of them the server does not hold open.
	const used = profileConnections(connections, profile.connectionIds)
	const closed = used.filter((c) => serverOf(servers, c) === undefined)
	const anyOpen = closed.length < used.length
	const connecting = loading?.kind === 'connect' && closed.some((c) => c.id === loading.connectionId)
	// Failures of the last connect or disconnect of the profile's closed connections.
	const connectionErrors = closed.flatMap((c) => (errors[c.id] ? [`${c.name}: ${errors[c.id]}`] : []))
	// Assigned devices present on the connections, and those without a pending request: the ones Connect all or
	// Disconnect all would switch.
	const assignedKeys = new Set(ROLES.flatMap(({ role }) => roleDevice(setup, role, runtime) ?? []).map(summaryKey))
	const present = runtime.devices.filter((d) => assignedKeys.has(summaryKey(d)))
	const idle = present.filter((d) => !runtime.pending[summaryKey(d)])
	const toConnect = idle.filter((d) => !d.connected)
	const toDisconnect = idle.filter((d) => d.connected)
	// Roles whose device Disconnect all would disconnect, named by role since devices of one driver can share a name.
	const disconnectRoles = ROLES.filter((definition) => toDisconnect.some((d) => summaryKey(d) === summaryKey(roleDevice(setup, definition.role, runtime) ?? { connectionId: '', id: '' }))).map((definition) => definition.label)
	// Why Connect all or Disconnect all cannot run, as their tooltip.
	const offlineReason = used.length > 0 && !anyOpen ? `Connect ${formatList(used.map((c) => c.name))} to list ${used.length === 1 ? 'its' : 'their'} devices` : undefined
	const connectAllReason = offlineReason ?? (present.length === 0 ? "No assigned device is on the profile's open connections" : toConnect.length === 0 ? 'Every assigned device is connected or switching' : undefined)
	const disconnectAllReason = offlineReason ?? (toDisconnect.length === 0 ? 'No assigned device is connected' : undefined)
	// Operations Disconnect all would end, since a disconnection cancels every operation holding the device.
	const endedByAll = operationsEndedBy(operations, toDisconnect)
	const assignedCount = ROLES.filter(({ role }) => setup[role] !== undefined).length
	const unanswered = unansweredRelations(profile)
	// What the Inventory asks the operator to settle: suggestions to confirm and devices in conflict.
	const attention = inventoryAttention(runtime.devices, { devices: resolutions })
	// Whether the editor or form of the Inventory holds changes not saved.
	const [dirty, setDirty] = useState(false)
	// Navigation waiting for the operator to discard the changes of the Inventory.
	const [pending, setPending] = useState<() => void>()
	const switches = tab !== 'inventory' && used.length > 0

	// Closes this modal; the Inventory keeps its editor and its changes while it is closed.
	function close() {
		deviceState.open = false
	}

	// Runs a navigation, first asking to discard the changes of the Inventory, if it holds any.
	function guard(action: () => void) {
		if (dirty) setPending(() => action)
		else action()
	}

	// Discards the changes of the Inventory and runs the navigation that waited for it.
	function discard() {
		const action = pending
		setPending(undefined)
		setDirty(false)
		action?.()
	}

	// Shows a tab of this modal.
	function show(next: EquipmentTab) {
		if (next !== tab) guard(() => (deviceState.tab = next))
	}

	// Closes this modal and opens the Connections modal, where the profile's connections are chosen.
	function openConnections() {
		deviceState.open = false
		connectionState.open = true
	}

	// Label of each tab, with what it holds: the roles assigned, the relations waiting for an answer, or the suggestions
	// to confirm and the devices in conflict.
	function tabLabel(value: EquipmentTab) {
		if (value === 'devices')
			return (
				<TabLabel aside={`${assignedCount} of ${ROLES.length}`} short={`${assignedCount}/${ROLES.length}`}>
					Devices
				</TabLabel>
			)
		if (value === 'inventory') {
			const parts = [attention.suggested > 0 && `${attention.suggested} to confirm`, attention.conflicts > 0 && `${attention.conflicts} in conflict`].filter((part) => part !== false)
			return (
				<TabLabel aside={parts.length > 0 ? parts.join(' · ') : undefined} short={`${attention.suggested + attention.conflicts}`} warning>
					Inventory
				</TabLabel>
			)
		}
		return (
			<TabLabel aside={unanswered.length > 0 ? `${unanswered.length} to answer` : undefined} short={`${unanswered.length}`} warning>
				Relations
			</TabLabel>
		)
	}

	// Explanation of why devices of the profile's connections cannot be shown, with its fix, on the tabs that list them.
	function connectionCallout() {
		if (used.length === 0)
			return (
				<ConnectionCallout text={tab === 'inventory' ? 'This profile uses no connection, so none of its devices can be linked. Choose the servers whose devices it uses in Management → Connections.' : 'This profile uses no connection. Choose the servers whose devices it uses in Management → Connections.'}>
					<Button data-autofocus onClick={openConnections}>
						Open Connections
					</Button>
				</ConnectionCallout>
			)
		if (closed.length === 0) return undefined
		const names = formatList(closed.map((c) => c.name))
		const verb = closed.length === 1 ? 'is' : 'are'
		return (
			<>
				<ConnectionCallout text={tab === 'inventory' ? `${names} ${verb} not connected. The equipment stays listed; connect to link ${closed.length === 1 ? 'its' : 'their'} devices.` : `${names} ${verb} not connected. The assignments are kept; connect to list ${closed.length === 1 ? 'its' : 'their'} devices.`}>
					<Button data-autofocus disabled={loading !== undefined} onClick={() => void connectAll(connectionState, closed)}>
						{connecting ? 'Connecting…' : closed.length === 1 ? 'Connect' : 'Connect all'}
					</Button>
				</ConnectionCallout>
				{connectionErrors.map((error) => (
					<p key={error} className="m-0 text-sm leading-5 text-danger">
						{error}
					</p>
				))}
			</>
		)
	}

	return (
		<Modal open={open} onClose={close} title="Equipment Setup" className="max-w-4xl" fit>
			<div className="flex min-h-0 flex-col gap-4">
				<div className="flex flex-col gap-1">
					<p className="m-0">{INTROS[tab]}</p>
					<p className="m-0 text-xs leading-5 text-ink-300">
						Profile: <span className="text-ink-200">{profile.name}</span> · {used.length === 1 ? 'Connection' : 'Connections'}: <span className="text-ink-200">{used.length === 0 ? 'None' : formatList(used.map((c) => c.name))}</span>
						{used.length > 0 && <> · {closed.length === 0 ? 'Connected' : connecting ? 'Connecting…' : anyOpen ? `${closed.length} not connected` : 'Not connected'}</>}
					</p>
				</div>
				<TabStrip tabs={TABS} value={tab} format={tabLabel} onChange={show} />
				<div className="-mr-2 flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain pr-2 sm:min-h-[min(24rem,50vh)]">
					{tab !== 'relations' && connectionCallout()}
					{tab !== 'relations' && anyOpen && runtime.loading && <p className="m-0 text-sm leading-5 text-ink-300">Loading devices…</p>}
					{tab === 'devices' && used.length > 0 && <EquipmentDevices setup={setup} runtime={runtime} closed={closedEquipment} offlineReason={offlineReason} resetKey={profile.id} />}
					{tab === 'inventory' && <EquipmentInventory guard={guard} onDirtyChange={setDirty} onShowDevices={() => show('devices')} />}
					{tab === 'relations' && <EquipmentRelations profile={profile} setup={setup} runtime={runtime} unanswered={unanswered} onShowDevices={() => show('devices')} />}
				</div>
			</div>
			<ModalActions>
				{switches && (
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
					{switches && (
						<Button disabled={connectAllReason !== undefined} title={connectAllReason} onClick={() => void switchSetup(deviceState, setup, true)}>
							Connect all
						</Button>
					)}
				</div>
			</ModalActions>
			<Modal open={pending !== undefined} onClose={() => setPending(undefined)} title="Discard the changes?" className="max-w-md">
				<div className="m-0 text-sm leading-5 text-ink-200">The equipment being edited in the Inventory has changes that are not saved. Discarding them cannot be undone.</div>
				<ModalActions>
					<Button variant="secondary" onClick={() => setPending(undefined)} data-autofocus>
						Keep editing
					</Button>
					<Button variant="danger" onClick={discard}>
						Discard
					</Button>
				</ModalActions>
			</Modal>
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
// show another one. A strip wider than the modal scrolls by itself, so the modal never scrolls sideways.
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
		<div className="flex flex-none overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line-100)] [scrollbar-width:none] sm:gap-1">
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
							'flex h-9 flex-none cursor-pointer items-center border-0 border-b-2 border-solid bg-transparent px-2.5 font-mono text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-3',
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
	// What the tab holds in figures alone, shown in place of the aside below 640 px whenever the aside is.
	readonly short?: string
	// Whether the aside asks for attention.
	readonly warning?: boolean
	// Name of the tab.
	readonly children: ReactNode
}

// Name of a tab followed by what it holds, in words, or in figures below 640 px.
function TabLabel({ aside, short, warning = false, children }: TabLabelProps) {
	const tone = warning ? 'text-warning' : 'text-ink-300'

	return (
		<span className="flex items-center gap-1.5 whitespace-nowrap sm:gap-2">
			{children}
			{aside && <span className={cn('text-xs tabular-nums max-sm:hidden', tone)}>{aside}</span>}
			{aside && <span className={cn('text-xs tabular-nums sm:hidden', tone)}>{short ?? aside}</span>}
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
