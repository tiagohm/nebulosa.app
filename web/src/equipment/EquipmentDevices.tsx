import type { DeviceSummary } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { operationsEndedBy, operationsState } from '../operations'
import { assignDevice, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { fieldLabelClassName } from '../ui/Field'
import { Icon } from '../ui/Icon'
import { LinkButton } from '../ui/LinkButton'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { type DeviceView, deviceState, ROLE_STATUS_LABELS, type RoleStatus, roleDevice, roleStatus, switchDevice } from './equipment'
import { conflictingRole, type EquipmentSetup, type RoleDefinition, roleDefinition, ROLE_GROUPS, ROLES } from './roles'

// Devices tab of the Equipment Setup: one table per role group, each row a role with the device of the connection that
// fills it, its state, and its Connect or Disconnect. Selecting a device never connects it; a device a change leaves
// connected and unassigned is pointed out with its Disconnect. While the server of the connection is not connected, the
// assignments are shown offline and cannot be changed.

// Select value of the None option.
const NONE = ''

// Tone of the status badge of each role status; the label always accompanies it. An unavailable device is a warning,
// except a guide output, which is absent while its mount or camera is disconnected.
const ROLE_TONES: Readonly<Record<RoleStatus, StatusTone>> = {
	notSelected: 'muted',
	unavailable: 'warning',
	disconnected: 'neutral',
	connecting: 'active',
	disconnecting: 'active',
	connected: 'success',
	error: 'danger',
}

export interface EquipmentDevicesProps {
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connection.
	readonly runtime: DeviceView
	// Why the assignments cannot change while the server of the connection is not connected; absent while it is.
	readonly offlineReason?: string
	// Key that resets the rows' messages when the profile or the connection changes.
	readonly resetKey: string
}

// Role tables of the active setup, by group.
export function EquipmentDevices({ setup, runtime, offlineReason, resetKey }: EquipmentDevicesProps) {
	return (
		<div className="flex flex-col gap-4">
			{ROLE_GROUPS.map(({ group, label }) => (
				<section key={group} className="flex flex-col gap-2">
					<SectionHeading>{label}</SectionHeading>
					<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-line-100 bg-base-100 p-0">
						{ROLES.filter((definition) => definition.group === group).map((definition) => {
							const assigned = setup[definition.role]

							return (
								<RoleRow
									key={`${resetKey}:${definition.role}`}
									definition={definition}
									setup={setup}
									devices={runtime.devices}
									status={roleStatus(setup, definition.role, runtime)}
									device={roleDevice(setup, definition.role, runtime)}
									error={assigned && runtime.errors[assigned.id]}
									offlineReason={offlineReason}
								/>
							)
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
	// Devices of the watched connection.
	readonly devices: readonly DeviceSummary[]
	// Assigned device, when present on the connection.
	readonly device?: DeviceSummary
	// Operational state of the role.
	readonly status: RoleStatus
	// Last failure of the assigned device.
	readonly error?: string
	// Why the assignment cannot change while the server of the connection is not connected; absent while it is.
	readonly offlineReason?: string
}

// Row of one role: icon and name, device selector, status badge, and connect or disconnect action, then the failure or
// hint of the role and the note of a device the last change left connected without a role. Below 640 px the selector
// and the action share a second line.
function RoleRow({ definition, setup, devices, device, status, error, offlineReason }: RoleRowProps) {
	const { role, label, deviceType } = definition
	const serverOpen = offlineReason === undefined
	const assignment = setup[role]
	const assigned = assignment?.id
	const candidates = devices.filter((d) => d.type === deviceType)
	// The saved device stays selectable while missing, so the assignment is shown and can be replaced or cleared.
	const options = [NONE, ...candidates.map((d) => d.id), ...(assigned && !candidates.some((d) => d.id === assigned) ? [assigned] : [])]
	const [message, setMessage] = useState<string>()
	// Id of the connected device the last change took off this role.
	const [released, setReleased] = useState<string>()
	// The released device while it is still connected and no role holds it.
	const orphan = released === undefined || Object.values(setup).some((entry) => entry?.id === released) ? undefined : devices.find((d) => d.id === released && d.connected)
	const offline = !serverOpen && status === 'unavailable'

	// Assigns the chosen device, or clears the role for None, remembering a connected device the change takes off it.
	function handleChange(value: string) {
		const chosen = candidates.find((d) => d.id === value)
		const result = assignDevice(profileState, role, chosen && { id: chosen.id, name: chosen.name })
		setMessage(result.ok ? undefined : result.reason === 'conflict' ? `Already used as ${roleDefinition(result.role).label}.` : 'Select a connection first.')
		if (result.ok) setReleased(device?.connected && device.id !== value ? device.id : undefined)
	}

	// Display name of a select option.
	function format(value: string) {
		if (value === NONE) return 'None'
		// A missing saved device keeps the name stored with its assignment; assignments saved before names
		// were stored have none.
		return candidates.find((d) => d.id === value)?.name ?? (value === assigned && assignment?.name ? assignment.name : 'Saved device')
	}

	// Reason an option cannot be chosen: another role that cannot share the device already holds it.
	function disabledReason(value: string) {
		if (value === NONE || value === assigned) return undefined
		const other = conflictingRole(setup, role, value)
		return other && `Used as ${roleDefinition(other).label}`
	}

	const failure = message ?? error
	const hint =
		failure === undefined && serverOpen
			? status === 'unavailable'
				? deviceType === 'guideOutput'
					? 'Appears once its mount or camera connects.'
					: 'The saved device is not on this connection; it stays assigned until you change it.'
				: candidates.length === 0
					? deviceType === 'guideOutput'
						? 'None yet: guide outputs appear once their mount or camera connects.'
						: 'No devices of this kind on this connection.'
					: undefined
			: undefined
	// Classes of a line under the selector.
	const noteClassName = 'col-start-3 -col-end-1 m-0 max-sm:col-start-2'

	return (
		<li className="grid grid-cols-[auto_9rem_minmax(0,1fr)_7.5rem_7rem] items-center gap-x-3 gap-y-1 px-3 py-2 max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-y-2">
			<Icon name={deviceType} className="text-ink-300" />
			<span className={`min-w-0 truncate ${fieldLabelClassName}`}>{label}</span>
			<div title={offlineReason && `${offlineReason} and change the assignment`} className="min-w-0 max-sm:col-start-2 max-sm:row-start-2">
				<Select options={options} value={assigned ?? NONE} onChange={handleChange} format={format} disabledReason={disabledReason} disabled={!serverOpen} />
			</div>
			<span className="max-sm:col-start-3 max-sm:row-start-1 max-sm:justify-self-end">
				<StatusBadge tone={offline ? 'muted' : status === 'unavailable' && deviceType === 'guideOutput' ? 'neutral' : ROLE_TONES[status]} label={offline ? 'Offline' : ROLE_STATUS_LABELS[status]} title={offlineReason} />
			</span>
			<div className="flex justify-end max-sm:col-start-3 max-sm:row-start-2">{device && <DeviceAction device={device} status={status} />}</div>
			{failure && <p className={`${noteClassName} text-sm leading-5 text-danger`}>{failure}</p>}
			{hint && <p className={`${noteClassName} text-xs leading-4 text-ink-300`}>{hint}</p>}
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
			<ConfirmButton title={`Disconnect ${device.name}?`} message={`Disconnecting it ends ${ended.join(', ')}.`} confirmLabel="Disconnect" onConfirm={() => void switchDevice(deviceState, device.id, false)}>
				Disconnect
			</ConfirmButton>
		)
	}

	return (
		<Button variant="secondary" disabled={busy} onClick={() => void switchDevice(deviceState, device.id, !connected)}>
			{status === 'connecting' ? 'Connecting…' : status === 'disconnecting' ? 'Disconnecting…' : connected ? 'Disconnect' : 'Connect'}
		</Button>
	)
}

// Disconnects a device no role of the setup names any more; asks first while an operation holds it.
function DisconnectOrphan({ device }: { readonly device: DeviceSummary }) {
	const ended = operationsEndedBy(useSnapshot(operationsState), [device])
	const disconnect = () => void switchDevice(deviceState, device.id, false)

	return ended.length > 0 ? (
		<ConfirmButton title={`Disconnect ${device.name}?`} message={`Disconnecting it ends ${ended.join(', ')}.`} confirmLabel="Disconnect" onConfirm={disconnect}>
			Disconnect it
		</ConfirmButton>
	) : (
		<LinkButton onClick={disconnect}>Disconnect it</LinkButton>
	)
}
