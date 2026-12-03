import type { DeviceSummary, Equipment } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { operationsEndedBy, operationsState } from '../operations'
import { assignEquipment, profileState } from '../profile/profile'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { fieldLabelClassName } from '../ui/Field'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import { type DeviceView, deviceState, ROLE_STATUS_LABELS, type RoleStatus, roleDevice, roleStatus, switchDevice } from './equipment'
import { bindEquipment, checkEquipmentFields, deviceResolution, ensureEquipment, equipmentOf, inventoryState, saveEquipment } from './inventory'
import { conflictingRole, type EquipmentRole, type EquipmentSetup, type RoleDefinition, roleDefinition, ROLE_GROUPS, ROLES } from './roles'

// Devices tab of the Equipment Setup: one table per role group, each row a role with the equipment assigned to it, the
// device of the connection that is that equipment, its state, and its Connect or Disconnect. A role is assigned
// equipment, the physical device of the inventory shared by every profile, whatever endpoint reaches it: choosing a
// device of the connection assigns its equipment, which the server creates from the device the first time. Equipment no
// device of the connection resolves to is not found on this connection: the row offers to choose which device it is now,
// the one the server suggests preselected, and choosing keeps everything recorded against it. The equipment of a role can
// be renamed in place. Selecting a device never connects it; a device a change leaves connected and unassigned is pointed
// out with its Disconnect. While the server of the connection is not connected, the assignments are shown offline and
// cannot be changed.

// Select value of the None option.
const NONE = ''

// Prefix of the select value of assigned equipment no device of the connection resolves to.
const ABSENT = 'equipment:'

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
							const device = roleDevice(setup, definition.role, runtime)

							return <RoleRow key={`${resetKey}:${definition.role}`} definition={definition} setup={setup} runtime={runtime} status={roleStatus(setup, definition.role, runtime)} device={device} error={device && runtime.errors[device.id]} offlineReason={offlineReason} />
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
	// Device runtime of the watched connection.
	readonly runtime: DeviceView
	// Device of the assigned equipment, when present on the connection.
	readonly device?: DeviceSummary
	// Operational state of the role.
	readonly status: RoleStatus
	// Last failure of the device of the role.
	readonly error?: string
	// Why the assignment cannot change while the server of the connection is not connected; absent while it is.
	readonly offlineReason?: string
}

// Returns the ids of the devices of the roles of a setup present on the connection.
function setupDeviceIds(setup: Readonly<EquipmentSetup>, runtime: Pick<DeviceView, 'devices'>) {
	return new Set((Object.keys(setup) as EquipmentRole[]).flatMap((role) => roleDevice(setup, role, runtime)?.id ?? []))
}

// Row of one role: icon and name, device selector, status badge, and connect or disconnect action, then the failure or
// hint of the role, the choice of the device of equipment not found on this connection, the rename of its equipment, and
// the note of a device the last change left connected without a role. Below 640 px the selector and the action share a
// second line.
function RoleRow({ definition, setup, runtime, device, status, error, offlineReason }: RoleRowProps) {
	const { role, label, deviceType } = definition
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const serverOpen = offlineReason === undefined
	const assigned = setup[role]?.equipmentId
	const record = equipmentOf(equipment, assigned)
	const candidates = runtime.devices.filter((d) => d.type === deviceType)
	// The assigned equipment stays selectable while no device is it, so the assignment is shown and can be replaced or cleared.
	const absent = assigned !== undefined && !device ? `${ABSENT}${assigned}` : undefined
	const options = [NONE, ...candidates.map((d) => d.id), ...(absent ? [absent] : [])]
	const [message, setMessage] = useState<string>()
	const [busy, setBusy] = useState(false)
	const [renaming, setRenaming] = useState(false)
	// Id of the connected device the last change took off this role.
	const [released, setReleased] = useState<string>()
	// The released device while it is still connected and no role holds it.
	const orphan = released === undefined || setupDeviceIds(setup, runtime).has(released) ? undefined : runtime.devices.find((d) => d.id === released && d.connected)
	const offline = !serverOpen && status === 'unavailable'
	// Devices of the connection that may be the absent equipment: those of the type that resolve to none.
	const unresolved = absent ? candidates.filter((d) => deviceResolution({ devices: resolutions }, d)?.status === 'unresolved') : []

	// Assigns the equipment of the chosen device, creating it from the device the first time, or clears the role for None,
	// remembering a connected device the change takes off it.
	async function handleChange(value: string) {
		if (value === absent) return
		const chosen = candidates.find((d) => d.id === value)
		let equipmentId = chosen?.equipmentId

		if (chosen && equipmentId === undefined) {
			setBusy(true)
			const ensured = await ensureEquipment(chosen)
			setBusy(false)

			if ('error' in ensured) {
				setMessage(ensured.error)
				return
			}

			equipmentId = ensured.equipmentId
		}

		const result = assignEquipment(profileState, role, equipmentId)
		setMessage(result.ok ? undefined : result.reason === 'conflict' ? `Already used as ${roleDefinition(result.role).label}.` : 'Select a connection first.')
		if (result.ok) setReleased(device?.connected && device.id !== value ? device.id : undefined)
	}

	// Display name of a select option: the equipment a device is, else the name the device reports.
	function format(value: string) {
		if (value === NONE) return 'None'
		if (value === absent) return record?.name ?? 'Unknown equipment'
		const candidate = candidates.find((d) => d.id === value)
		return equipmentOf(equipment, candidate?.equipmentId)?.name ?? candidate?.name ?? value
	}

	// Reason an option cannot be chosen: another role that cannot share the equipment already holds it, or the device is
	// the same equipment as a device present now.
	function disabledReason(value: string) {
		if (value === NONE || value === absent || value === device?.id) return undefined
		const candidate = candidates.find((d) => d.id === value)
		if (candidate && deviceResolution({ devices: resolutions }, candidate)?.status === 'conflict') return 'Another device present now is the same equipment'
		const other = candidate?.equipmentId && conflictingRole(setup, role, candidate.equipmentId)
		return other ? `Used as ${roleDefinition(other).label}` : undefined
	}

	const failure = message ?? error
	const hint =
		failure === undefined && serverOpen
			? status === 'unavailable'
				? deviceType === 'guideOutput'
					? 'Appears once its mount or camera connects.'
					: `Not found on this connection; ${record?.name ?? 'the equipment'} stays assigned until you change it.`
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
			<div title={offlineReason && `${offlineReason} and change the assignment`} className="flex min-w-0 items-center gap-1 max-sm:col-start-2 max-sm:row-start-2">
				<Select className="min-w-0 flex-1" options={options} value={device?.id ?? absent ?? NONE} onChange={(value) => void handleChange(value)} format={format} disabledReason={disabledReason} disabled={!serverOpen || busy} />
				{record && <IconButton icon="edit" label={`Rename ${record.name}`} pressed={renaming} onClick={() => setRenaming(!renaming)} />}
			</div>
			<span className="max-sm:col-start-3 max-sm:row-start-1 max-sm:justify-self-end">
				<StatusBadge tone={offline ? 'muted' : status === 'unavailable' && deviceType === 'guideOutput' ? 'neutral' : ROLE_TONES[status]} label={offline ? 'Offline' : ROLE_STATUS_LABELS[status]} title={offlineReason} />
			</span>
			<div className="flex justify-end max-sm:col-start-3 max-sm:row-start-2">{device && <DeviceAction device={device} status={status} />}</div>
			{failure && <p className={`${noteClassName} text-sm leading-5 text-danger`}>{failure}</p>}
			{hint && <p className={`${noteClassName} text-xs leading-4 text-ink-300`}>{hint}</p>}
			{record && renaming && <RenameEquipment className={noteClassName} record={record} onDone={() => setRenaming(false)} />}
			{record && serverOpen && unresolved.length > 0 && <ChooseDevice className={noteClassName} record={record} devices={unresolved} suggested={unresolved.find((d) => deviceResolution({ devices: resolutions }, d)?.suggestion === record.id)} />}
			{orphan && (
				<p className={`${noteClassName} text-xs leading-4 text-ink-300`}>
					{`${orphan.name} is still connected. `}
					<DisconnectOrphan device={orphan} />
				</p>
			)}
		</li>
	)
}

interface ChooseDeviceProps {
	// Classes placing the line in the row.
	readonly className: string
	// Equipment not found on this connection.
	readonly record: Equipment
	// Devices of the connection of the role's type that resolve to no equipment.
	readonly devices: readonly DeviceSummary[]
	// Device the server suggests the equipment is, preselected.
	readonly suggested?: DeviceSummary
}

// Choice of which device of the connection is an equipment not found on it, as after a rename or a move to another
// connection: the device chosen takes the equipment, with everything recorded against it.
function ChooseDevice({ className, record, devices, suggested }: ChooseDeviceProps) {
	const [chosen, setChosen] = useState(suggested?.id ?? NONE)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const device = devices.find((d) => d.id === chosen)

	async function choose() {
		if (!device) return
		setBusy(true)
		setFailure(await bindEquipment(record.id, device))
		setBusy(false)
	}

	return (
		<div className={`${className} flex flex-col gap-1`}>
			<div className="flex flex-wrap items-end gap-2">
				<Select
					label={`Choose which device is ${record.name}`}
					className="min-w-0 flex-1"
					options={[NONE, ...devices.map((d) => d.id)]}
					value={chosen}
					format={(value) => (value === NONE ? 'Choose a device…' : `${devices.find((d) => d.id === value)?.name ?? value}${value === suggested?.id ? ' (suggested)' : ''}`)}
					onChange={setChosen}
					disabled={busy}
				/>
				<Button variant="secondary" disabled={!device || busy} title={device ? undefined : 'Choose a device first'} onClick={() => void choose()}>
					This is {record.name}
				</Button>
			</div>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</div>
	)
}

interface RenameEquipmentProps {
	// Classes placing the line in the row.
	readonly className: string
	// Equipment renamed.
	readonly record: Equipment
	// Called once saved or cancelled.
	readonly onDone: () => void
}

// Rename of the equipment of a role, shared by every profile.
function RenameEquipment({ className, record, onDone }: RenameEquipmentProps) {
	const { equipment } = useSnapshot(inventoryState)
	const [name, setName] = useState(record.name)
	const [failure, setFailure] = useState<string>()
	const check = checkEquipmentFields({ equipment }, record.id, { ...record, name })
	const problem = check.ok ? undefined : check.reason === 'name' ? 'Enter a name' : 'Another equipment has this name'

	async function save() {
		if (!check.ok) return
		const refused = await saveEquipment(record.id, check.fields, record.revision)
		if (refused) setFailure(refused)
		else onDone()
	}

	return (
		<form
			className={`${className} flex flex-col gap-1`}
			onSubmit={(e) => {
				e.preventDefault()
				void save()
			}}
		>
			<div className="flex flex-wrap items-end gap-2">
				<TextInput label="Equipment name" className="min-w-0 flex-1" value={name} onChange={(e) => setName(e.target.value)} />
				<Button type="submit" disabled={problem !== undefined || name.trim() === record.name} title={problem}>
					Save
				</Button>
				<Button variant="secondary" onClick={onDone}>
					Cancel
				</Button>
			</div>
			{(failure ?? (name.trim() === record.name ? undefined : problem)) && <p className="m-0 text-sm leading-5 text-danger">{failure ?? problem}</p>}
		</form>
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
