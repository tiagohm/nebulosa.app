import type { DeviceSummary } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { indiSnoopGap } from '../camera/capture'
import { connectionState } from '../connection/connection'
import { formatList } from '../format'
import { operationsEndedBy, operationsState } from '../operations'
import { assignEquipment, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { fieldLabelClassName } from '../ui/Field'
import { Icon } from '../ui/Icon'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { type DeviceView, deviceState, openInventory, openNewEquipment, ROLE_STATUS_LABELS, type RoleStatus, roleCandidates, roleDevice, roleStatus, switchDevice, summaryKey } from './equipment'
import { deviceResolution, equipmentOf, inventoryState } from './inventory'
import { conflictingRole, type EquipmentRole, type EquipmentSetup, type RoleDefinition, roleDefinition, ROLE_GROUPS, ROLES } from './roles'

// Devices tab of the Equipment Setup: one table per role group, each row a role with the equipment assigned to it, the
// device of the profile's open connections that is that equipment, its state, and its Connect or Disconnect. A role is
// assigned equipment, the physical device of the inventory, whatever endpoint reaches it: the devices of every open
// connection of the profile are offered by the name they report, followed by the name of their connection when the
// profile uses several, and choosing one assigns the equipment it is linked to. A device linked to none is offered
// disabled, since linking happens in the Inventory, which the row opens. Equipment no device of those connections
// resolves to is shown on the closed connection of the profile it was last seen through, or as not found, and stays
// assigned until the role changes; the row opens it in the Inventory to link a device to it. Selecting a device never
// connects it; a device a change leaves connected and unassigned is pointed out with its Disconnect. While no connection
// of the profile is open, the assignments are shown offline and cannot be changed. When the Main Camera is an INDI device
// and a device it snoops is on another connection, a notice says which header keywords its frames lack.

// Select value of the None option.
const NONE = ''

// Prefix of the select value of assigned equipment no device of the connection resolves to.
const ABSENT = 'equipment:'

// Tone of the status badge of each role status; the label always accompanies it. An unavailable device is a warning,
// except a guide output, which is absent while its mount or camera is disconnected.
const ROLE_TONES: Readonly<Record<RoleStatus, StatusTone>> = {
	notSelected: 'muted',
	unavailable: 'warning',
	connectionClosed: 'muted',
	disconnected: 'neutral',
	connecting: 'active',
	disconnecting: 'active',
	connected: 'success',
	error: 'danger',
}

export interface EquipmentDevicesProps {
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connections.
	readonly runtime: DeviceView
	// Equipment expected on a closed connection of the profile, by equipment id, with that saved connection's id.
	readonly closed: Readonly<Record<string, string>>
	// Why the assignments cannot change while no connection of the profile is open; absent while one is.
	readonly offlineReason?: string
	// Key that resets the rows' messages when the profile changes.
	readonly resetKey: string
}

// Role tables of the active setup, by group, under the notice of the header keywords an INDI Main Camera cannot snoop.
export function EquipmentDevices({ setup, runtime, closed, offlineReason, resetKey }: EquipmentDevicesProps) {
	const { servers } = useSnapshot(connectionState)
	const gap = indiSnoopGap(setup, runtime, (serverId) => servers.find((server) => server.id === serverId)?.type)

	return (
		<div className="flex flex-col gap-4">
			{gap && (
				<Notice warning>
					The Main Camera is an INDI device, which only reads devices of its own server: its frames will lack {formatList([...gap.keywords])} in their headers, since the {formatList(gap.roles.map((role) => roleDefinition(role).label))} {gap.roles.length === 1 ? 'is' : 'are'} on another connection. Nebulosa's
					own records of the frames keep the filter, pier side, and rotator. Chain the INDI servers into one connection to have them in the headers too.
				</Notice>
			)}
			{ROLE_GROUPS.map(({ group, label }) => (
				<section key={group} className="flex flex-col gap-2">
					<SectionHeading>{label}</SectionHeading>
					<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-line-100 bg-base-100 p-0">
						{ROLES.filter((definition) => definition.group === group).map((definition) => {
							const device = roleDevice(setup, definition.role, runtime)

							return <RoleRow key={`${resetKey}:${definition.role}`} definition={definition} setup={setup} runtime={runtime} closed={closed} status={roleStatus(setup, definition.role, runtime, closed)} device={device} error={device && runtime.errors[summaryKey(device)]} offlineReason={offlineReason} />
						})}
					</ul>
				</section>
			))}
		</div>
	)
}

interface RoleRowProps {
	// Role shown by the row.
	readonly definition: RoleDefinition
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connections.
	readonly runtime: DeviceView
	// Equipment expected on a closed connection of the profile, by equipment id, with that saved connection's id.
	readonly closed: Readonly<Record<string, string>>
	// Device of the assigned equipment, when present on an open connection of the profile.
	readonly device?: DeviceSummary
	// Operational state of the role.
	readonly status: RoleStatus
	// Last failure of the device of the role.
	readonly error?: string
	// Why the assignment cannot change while no connection of the profile is open; absent while one is.
	readonly offlineReason?: string
}

// Reason a device of the connection that resolves to no equipment cannot be chosen, by its resolution status; a device
// whose resolution is not known yet is not linked either.
const UNLINKED_REASONS = {
	unresolved: 'Not linked to an equipment: link it in the Inventory',
	conflict: 'Another device present now is the same equipment',
	unidentified: 'This device cannot be identified, so it cannot be linked to an equipment',
} as const

// Returns the keys (summaryKey) of the devices of the roles of a setup present on the open connections.
function setupDeviceKeys(setup: Readonly<EquipmentSetup>, runtime: Pick<DeviceView, 'devices'>) {
	return new Set((Object.keys(setup) as EquipmentRole[]).flatMap((role) => roleDevice(setup, role, runtime) ?? []).map(summaryKey))
}

// Row of one role: icon and name, device selector, status badge, and connect or disconnect action, then the failure or
// hint of the role, with the way to the Inventory when linking is missing, and the note of a device the last change left
// connected without a role. Below 640 px the selector and the action share a second line.
function RoleRow({ definition, setup, runtime, closed, device, status, error, offlineReason }: RoleRowProps) {
	const { role, label, deviceType } = definition
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const { connections, servers } = useSnapshot(connectionState)
	// Name of the saved connection of each open server connection, shown beside the candidates when there are several.
	const serverNames = new Map(runtime.watched.map((serverId) => [serverId, connections.find((c) => c.id === servers.find((server) => server.id === serverId)?.savedConnectionId)?.name]))
	const named = runtime.watched.length > 1
	const serverOpen = offlineReason === undefined
	const assigned = setup[role]?.equipmentId
	const record = equipmentOf(equipment, assigned)
	const candidates = roleCandidates(role, runtime)
	// The assigned equipment stays selectable while no device is it, so the assignment is shown and can be replaced or cleared.
	const absent = assigned !== undefined && !device ? `${ABSENT}${assigned}` : undefined
	const options = [NONE, ...candidates.map(summaryKey), ...(absent ? [absent] : [])]
	const [message, setMessage] = useState<string>()
	// Key (summaryKey) of the connected device the last change took off this role.
	const [released, setReleased] = useState<string>()
	// The released device while it is still connected and no role holds it.
	const orphan = released === undefined || setupDeviceKeys(setup, runtime).has(released) ? undefined : runtime.devices.find((d) => summaryKey(d) === released && d.connected)
	// Saved connection the absent assigned equipment is expected on, closed.
	const expectedOn = status === 'connectionClosed' && assigned !== undefined ? connections.find((c) => c.id === closed[assigned]) : undefined
	const offline = !serverOpen && status === 'unavailable'

	// Returns the equipment a device of the connection is linked to, or undefined while it is linked to none.
	function linkedEquipment(candidate: DeviceSummary) {
		const resolution = deviceResolution({ devices: resolutions }, candidate)
		return resolution ? (resolution.status === 'resolved' ? resolution.equipmentId : undefined) : candidate.equipmentId
	}

	// Whether no device of the role's type on the connection is linked to an equipment.
	const noneLinked = candidates.length > 0 && candidates.every((d) => linkedEquipment(d) === undefined)

	// Assigns the equipment the chosen device is linked to, or clears the role for None, remembering a connected device the
	// change takes off it.
	function handleChange(value: string) {
		if (value === absent) return
		const chosen = candidates.find((d) => summaryKey(d) === value)
		const equipmentId = chosen && linkedEquipment(chosen)
		if (chosen && equipmentId === undefined) return
		const result = assignEquipment(profileState, role, equipmentId)
		setMessage(result.ok ? undefined : `Already used as ${roleDefinition(result.role).label}.`)
		if (result.ok) setReleased(device?.connected && summaryKey(device) !== value ? summaryKey(device) : undefined)
	}

	// Display name of a select option: the name the device reports, with its connection's when the profile uses several,
	// or the name of the assigned equipment not found.
	function format(value: string) {
		if (value === NONE) return 'None'
		if (value === absent) return record?.name ?? 'Unknown equipment'
		const candidate = candidates.find((d) => summaryKey(d) === value)
		if (!candidate) return value
		const connection = named ? serverNames.get(candidate.connectionId) : undefined
		return connection ? `${candidate.name} · ${connection}` : candidate.name
	}

	// Reason an option cannot be chosen: the device is linked to no equipment, or another role that cannot share its
	// equipment already holds it.
	function disabledReason(value: string) {
		if (value === NONE || value === absent || (device && value === summaryKey(device))) return undefined
		const candidate = candidates.find((d) => summaryKey(d) === value)
		if (!candidate) return undefined
		const equipmentId = linkedEquipment(candidate)
		if (equipmentId === undefined) {
			const resolved = deviceResolution({ devices: resolutions }, candidate)?.status
			return UNLINKED_REASONS[resolved === 'conflict' || resolved === 'unidentified' ? resolved : 'unresolved']
		}

		const other = conflictingRole(setup, role, equipmentId)
		return other ? `Used as ${roleDefinition(other).label}` : undefined
	}

	const failure = message ?? error
	const hint = failure === undefined && serverOpen ? roleHint() : undefined

	// Hint of the role, with the way to the Inventory when linking is missing: the absent equipment, to link a device to
	// it, or the form of a new equipment for the first device linked to none.
	function roleHint(): { readonly text: string; readonly link?: { readonly label: string; readonly open: () => void } } | undefined {
		if (status === 'connectionClosed') return { text: `On ${expectedOn?.name ?? 'a connection of this profile'}, which is not connected; ${record?.name ?? 'the equipment'} stays assigned.` }

		if (status === 'unavailable') {
			if (deviceType === 'guideOutput') return { text: 'Appears once its mount or camera connects.' }
			return { text: `Not found on this profile's connections; ${record?.name ?? 'the equipment'} stays assigned until you change it. `, ...(assigned !== undefined && { link: { label: 'Link a device to it', open: () => openInventory(deviceState, assigned) } }) }
		}

		if (candidates.length === 0) return { text: deviceType === 'guideOutput' ? 'None yet: guide outputs appear once their mount or camera connects.' : "No devices of this kind on this profile's connections." }
		if (!noneLinked || device) return undefined
		const text = deviceType === 'guideOutput' ? 'No mount or camera of these guide outputs is linked to an equipment yet. ' : 'No device of this kind is linked to an equipment yet. '
		const unlinked = candidates.find((d) => deviceResolution({ devices: resolutions }, d)?.status === 'unresolved')
		return { text, link: unlinked ? { label: 'Create its equipment', open: () => openNewEquipment(deviceState, unlinked) } : { label: 'Open Inventory', open: () => openInventory(deviceState) } }
	}

	// Classes of a line under the selector.
	const noteClassName = 'col-start-3 -col-end-1 m-0 max-sm:col-start-2'

	return (
		<li className="grid grid-cols-[auto_9rem_minmax(0,1fr)_7.5rem_7rem] items-center gap-x-3 gap-y-1 px-3 py-2 max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-y-2">
			<Icon name={deviceType} className="text-ink-300" />
			<span className={`min-w-0 truncate ${fieldLabelClassName}`}>{label}</span>
			<div title={offlineReason && `${offlineReason} and change the assignment`} className="flex min-w-0 items-center gap-1 max-sm:col-start-2 max-sm:row-start-2">
				<Select className="min-w-0 flex-1" options={options} value={(device && summaryKey(device)) ?? absent ?? NONE} onChange={handleChange} format={format} disabledReason={disabledReason} disabled={!serverOpen} />
			</div>
			<span className="max-sm:col-start-3 max-sm:row-start-1 max-sm:justify-self-end">
				<StatusBadge tone={offline ? 'muted' : status === 'unavailable' && deviceType === 'guideOutput' ? 'neutral' : ROLE_TONES[status]} label={offline ? 'Offline' : ROLE_STATUS_LABELS[status]} title={offlineReason} />
			</span>
			<div className="flex justify-end max-sm:col-start-3 max-sm:row-start-2">{device && <DeviceAction device={device} status={status} />}</div>
			{failure && <p className={`${noteClassName} text-sm leading-5 text-danger`}>{failure}</p>}
			{hint && (
				<p className={`${noteClassName} text-xs leading-4 text-ink-300`}>
					{hint.text}
					{hint.link && <LinkButton onClick={hint.link.open}>{hint.link.label}</LinkButton>}
				</p>
			)}
			{orphan && (
				<p className={`${noteClassName} text-xs leading-4 text-ink-300`}>
					{`${orphan.name} is still connected. `}
					<DisconnectOrphan device={orphan} />
				</p>
			)}
		</li>
	)
}

interface DeviceActionProps {
	// Assigned device present on the connection.
	readonly device: DeviceSummary
	// Operational state of its role.
	readonly status: RoleStatus
}

// Connect or Disconnect button of an assigned device, disabled while a request is pending. Secondary, so Connect all
// stays the one primary action of the modal.
function DeviceAction({ device, status }: DeviceActionProps) {
	const busy = status === 'connecting' || status === 'disconnecting'
	const connected = device.connected
	const ended = operationsEndedBy(useSnapshot(operationsState), [device])

	// A disconnection cancels the operations holding the device, so it asks first while one runs.
	if (connected && !busy && ended.length > 0) {
		return (
			<ConfirmButton title={`Disconnect ${device.name}?`} message={`Disconnecting it ends ${ended.join(', ')}.`} confirmLabel="Disconnect" onConfirm={() => void switchDevice(deviceState, { connectionId: device.connectionId, deviceId: device.id }, false)}>
				Disconnect
			</ConfirmButton>
		)
	}

	return (
		<Button variant="secondary" disabled={busy} onClick={() => void switchDevice(deviceState, { connectionId: device.connectionId, deviceId: device.id }, !connected)}>
			{status === 'connecting' ? 'Connecting…' : status === 'disconnecting' ? 'Disconnecting…' : connected ? 'Disconnect' : 'Connect'}
		</Button>
	)
}

// Disconnects a device no role of the setup names any more; asks first while an operation holds it.
function DisconnectOrphan({ device }: { readonly device: DeviceSummary }) {
	const ended = operationsEndedBy(useSnapshot(operationsState), [device])
	const disconnect = () => void switchDevice(deviceState, { connectionId: device.connectionId, deviceId: device.id }, false)

	return ended.length > 0 ? (
		<ConfirmButton title={`Disconnect ${device.name}?`} message={`Disconnecting it ends ${ended.join(', ')}.`} confirmLabel="Disconnect" onConfirm={disconnect}>
			Disconnect it
		</ConfirmButton>
	) : (
		<LinkButton onClick={disconnect}>Disconnect it</LinkButton>
	)
}
