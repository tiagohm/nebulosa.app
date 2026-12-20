import { cn } from 'cn'
import { type ReactNode, useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { connectAll, connectionState, profileConnections, serverOf } from '../connection/connection'
import { EquipmentHeader } from '../equipment-control/EquipmentHeader'
import { formatList } from '../format'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { EQUIPMENT_SETUP_SECTIONS, navigate, routeState, setLeaveGuard } from '../shell/route'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Modal, ModalActions } from '../ui/Modal'
import { TabStrip } from '../ui/TabStrip'
import { deviceState, type EquipmentTab, roleDevice, switchSetup, summaryKey } from './equipment'
import { EquipmentDevices } from './EquipmentDevices'
import { EquipmentInventory } from './EquipmentInventory'
import { EquipmentRelations } from './EquipmentRelations'
import { inventoryAttention, inventoryState } from './inventory'
import { unansweredRelations } from './relations'
import { ROLES } from './roles'
import { useClosedEquipment, useWatchedDevices } from './useEquipment'

// Setup tab of Equipment: the active profile's Equipment Setup, the one place that says which devices work together and
// how, and what each physical device is. It has three sections, part of its route: Devices assigns the equipment of the
// devices of the profile's open connections to the equipment roles, whatever connection each is on, links the devices
// that are not linked yet, and connects or disconnects them one by one (EquipmentDevices); Relations holds every setting
// that ties parts of the setup together, such as the telescope a camera looks through (EquipmentRelations), its label
// counting the relations waiting for an answer; and Inventory lists every physical device the server knows, shared by
// every profile, where devices are linked to equipment and equipment is edited, merged, archived, and deleted
// (EquipmentInventory), its label counting the suggestions to confirm and the devices in conflict. Below 640 px the
// labels count in figures alone. Connect all, the primary action of the page, and Disconnect all, shown on Devices and
// Relations, switch every assigned device; Disconnect all asks first, since it drops the whole rig, and leaving the page
// never disconnects anything. Without a connection, or while some of the profile's connections are not open, Devices and
// Inventory say how to fix it, and the relations that need no device stay editable. Leaving the Inventory while its
// editor holds changes, for another section or another page, asks before they are lost.

// Introduction of each tab, under the title.
const INTROS: Readonly<Record<EquipmentTab, string>> = {
	devices: 'Choose the devices of this profile and set how they work together.',
	relations: 'Choose the devices of this profile and set how they work together.',
	inventory: 'Every physical device the server knows, shared by every profile. A device is linked to its equipment here before a role can take it.',
}

// Setup tab of Equipment; works on the active profile only.
export function EquipmentSetupTab() {
	const { route } = useSnapshot(routeState)
	const tab: EquipmentTab = (route.workspace === 'equipment' ? route.section : undefined) ?? EQUIPMENT_SETUP_SECTIONS[0]
	const profiles = useSnapshot(profileState)
	const { connections, servers, loading, errors } = useSnapshot(connectionState)
	const runtime = useWatchedDevices()
	const closedEquipment = useClosedEquipment()
	const { devices: resolutions } = useSnapshot(inventoryState)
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
	const assignedCount = ROLES.filter(({ role }) => setup[role] !== undefined).length
	const unanswered = unansweredRelations(profile)
	// What the Inventory asks the operator to settle: suggestions to confirm and devices in conflict.
	const attention = inventoryAttention(runtime.devices, { devices: resolutions })
	// Whether the editor or form of the Inventory holds changes not saved.
	const [dirty, setDirty] = useState(false)
	// Navigation waiting for the operator to discard the changes of the Inventory.
	const [pending, setPending] = useState<() => void>()
	const switches = tab !== 'inventory' && used.length > 0

	// While the Inventory holds changes, leaving the page for another route waits for the operator to discard them.
	useEffect(() => {
		if (!dirty) return
		return setLeaveGuard((proceed) => {
			setPending(() => proceed)
			return false
		})
	}, [dirty])

	// Runs an action that drops what the Inventory edits, first asking to discard its changes, if it holds any.
	function guard(action: () => void) {
		if (dirty) setPending(() => action)
		else action()
	}

	// Discards the changes of the Inventory and runs what waited for it.
	function discard() {
		const action = pending
		setPending(undefined)
		setDirty(false)
		action?.()
	}

	// Shows a section of the Setup; the leave guard asks first while the Inventory holds changes.
	function show(next: EquipmentTab) {
		if (next !== tab) navigate(routeState, { workspace: 'equipment', tab: 'setup', section: next })
	}

	// Opens the Connections modal, where the profile's connections are chosen.
	function openConnections() {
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
				<ConnectionCallout text={tab === 'inventory' ? 'This profile uses no connection, so none of its devices can be linked. Choose the servers whose devices it uses in Connections.' : 'This profile uses no connection. Choose the servers whose devices it uses in Connections.'}>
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
		<>
			<EquipmentHeader
				tab="setup"
				actions={
					switches && (
						<>
							<ConfirmButton
								disabled={disconnectAllReason !== undefined}
								tooltip={disconnectAllReason}
								title="Disconnect all devices?"
								message={`Disconnects ${toDisconnect.length === 1 ? 'the one connected device' : `the ${toDisconnect.length} connected devices`} of this setup, used as ${disconnectRoles.join(', ')}.`}
								confirmLabel="Disconnect all"
								onConfirm={() => void switchSetup(deviceState, setup, false)}
							>
								Disconnect all
							</ConfirmButton>
							<Button disabled={connectAllReason !== undefined} title={connectAllReason} onClick={() => void switchSetup(deviceState, setup, true)}>
								Connect all
							</Button>
						</>
					)
				}
			/>
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				<div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
					<div className="flex flex-col gap-1">
						<p className="m-0 text-sm leading-5 text-ink-200">{INTROS[tab]}</p>
						<p className="m-0 text-xs leading-5 text-ink-300">
							Profile: <span className="text-ink-200">{profile.name}</span> · {used.length === 1 ? 'Connection' : 'Connections'}: <span className="text-ink-200">{used.length === 0 ? 'None' : formatList(used.map((c) => c.name))}</span>
							{used.length > 0 && <> · {closed.length === 0 ? 'Connected' : connecting ? 'Connecting…' : anyOpen ? `${closed.length} not connected` : 'Not connected'}</>}
						</p>
					</div>
					<TabStrip tabs={EQUIPMENT_SETUP_SECTIONS} value={tab} format={tabLabel} onChange={show} />
					{tab !== 'relations' && connectionCallout()}
					{tab !== 'relations' && anyOpen && runtime.loading && <p className="m-0 text-sm leading-5 text-ink-300">Loading devices…</p>}
					{tab === 'devices' && used.length > 0 && <EquipmentDevices setup={setup} runtime={runtime} closed={closedEquipment} offlineReason={offlineReason} profileId={profile.id} />}
					{tab === 'inventory' && <EquipmentInventory guard={guard} onDirtyChange={setDirty} onShowDevices={() => show('devices')} />}
					{tab === 'relations' && <EquipmentRelations profile={profile} setup={setup} runtime={runtime} unanswered={unanswered} onShowDevices={() => show('devices')} />}
				</div>
			</div>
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
		</>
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
