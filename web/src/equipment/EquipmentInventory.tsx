import type { CameraModel, DeviceSummary, Equipment, EquipmentFields, EquipmentIdentity, EquipmentSensor } from 'api'
import type { CfaPattern } from 'nebulosa/src/imaging/model/types'
import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { calibrationLibraryRuntime } from '../calibrationlibrary/calibrationlibrary'
import { connectionState } from '../connection/connection'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { formatAge } from '../format'
import { CFA_PATTERNS } from '../images/display'
import { activeProfile, profileState } from '../profile/profile'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { DataList, DataRow } from '../ui/DataRow'
import { LinkButton } from '../ui/LinkButton'
import { List, ListItem } from '../ui/List'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import { DEFAULT_COLOR_CFA, modelCfa } from './cameramodels'
import { CameraModelSearch } from './CameraModelSearch'
import { deviceState, type InventoryItem, type PhysicalDevice } from './equipment'
import { addEquipmentProfile, bindEquipment, checkEquipmentFields, createEquipment, deviceResolution, equipmentOf, inventoryState, mergeEquipment, profileEquipment, removeEquipment, removeEquipmentProfile, reportedSensor, resolutionKey, saveEquipment, unlinkedDevices, unlinkEquipment } from './inventory'

// Inventory tab of the Equipment Setup, where devices are linked to equipment: every physical device the server knows,
// listed for the active profile (the equipment it uses) or all of it, present on an open connection or not, archived or
// not. New equipment opens its form beside the list: the device of the connection it is linked to, chosen among those
// linked to none, then the same fields as the editor; when the server suggests the absent equipment the device most
// likely is, the form offers to link it there instead. A device whose equipment another present device holds is pointed
// out above the list. Nothing links a device by itself. An equipment edits its name, notes, declared sensor (a camera's,
// which completes the field of view where the device reports none, filled from the camera model catalog or a connected
// camera), and archive flag; it lists the identities linked to it, the same device reached through several saved
// connections included, each of which is unlinked alone, takes an unlinked device of the connection while it is absent,
// joins or leaves the profile, merges into another equipment of the same device, and is deleted unless the Calibration
// Library records against it. Nothing here commands a device.

// Select value of the option that chooses nothing.
const NONE = ''

// CFA select value of a mono sensor, which has no pattern.
const MONO = ''

// CFA select options: mono, then every pattern.
const CFA_OPTIONS: readonly (CfaPattern | typeof MONO)[] = [MONO, ...CFA_PATTERNS]

// Placeholder of a sensor field left blank.
const UNDECLARED = 'Not declared'

// Id checked against the names of the inventory for a new equipment, which no equipment has.
const NEW_ID = ''

// Label of each kind of equipment.
const KIND_LABELS: Readonly<Record<Equipment['kind'], string>> = {
	camera: 'Camera',
	mount: 'Mount',
	focuser: 'Focuser',
	wheel: 'Filter wheel',
	rotator: 'Rotator',
	guideOutput: 'Guide output',
	dome: 'Dome',
	cover: 'Cover',
	flatPanel: 'Flat panel',
	dewHeater: 'Dew heater',
}

// Returns a ref that scrolls its element into the view of its scrolling ancestor once mounted, so an editor opened under
// a long list is seen.
function useRevealed<T extends HTMLElement>() {
	const ref = useRef<T>(null)
	useEffect(() => {
		ref.current?.scrollIntoView({ block: 'nearest' })
	}, [])
	return ref
}

// Inventory of the active profile, or of every profile, with the devices in conflict, and the editor of the equipment
// shown or the form of a new one.
export function EquipmentInventory() {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const { inventoryItem, devices } = useSnapshot(deviceState)
	const profileId = activeProfile(useSnapshot(profileState)).id
	const [all, setAll] = useState(false)
	const selected = inventoryItem?.kind === 'equipment' ? equipmentOf(equipment, inventoryItem.id) : undefined
	const present = new Set(Object.values(resolutions).flatMap((resolution) => (resolution.status === 'resolved' && resolution.equipmentId !== undefined ? [resolution.equipmentId] : [])))
	const conflicts = Object.values(resolutions).filter((resolution) => resolution.status === 'conflict')
	const unlinked = unlinkedDevices(devices, { devices: resolutions })
	const listed = profileEquipment(equipment, profileId, all)
	const creating = inventoryItem?.kind === 'new' && unlinked.length > 0 ? inventoryItem : undefined
	// Why New equipment cannot open its form.
	const newReason = unlinked.length > 0 ? undefined : devices.length === 0 ? 'No device on the connection of this profile' : 'Every device of the connection is linked to an equipment'

	// Shows an equipment, the form of a new one, or the list alone.
	function show(item: InventoryItem | undefined) {
		if (item === undefined) delete deviceState.inventoryItem
		else deviceState.inventoryItem = item
	}

	// Secondary line of an equipment of the list: its kind, presence, profile when listing all of them, and archive flag.
	function describe(entry: Equipment) {
		const profile = !all || entry.profiles.includes(profileId) ? '' : entry.profiles.length === 0 ? ' · Not used by any profile' : ' · Not in this profile'
		return `${KIND_LABELS[entry.kind]} · ${present.has(entry.id) ? 'Present' : 'Absent'}${profile}${entry.archived ? ' · Archived' : ''}`
	}

	return (
		<div className="flex flex-col gap-4">
			<section className="flex flex-col gap-2">
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<SectionHeading>Equipment</SectionHeading>
					<div className="flex items-center gap-4">
						<Checkbox label="All equipment" checked={all} onChange={setAll} />
						<Button variant="secondary" disabled={newReason !== undefined} title={newReason} onClick={() => show(creating ?? { kind: 'new' })}>
							New equipment
						</Button>
					</div>
				</div>
				{conflicts.map((resolution) => (
					<Notice key={resolutionKey(resolution.connectionId, resolution.hardwareId)} warning>
						{`${resolution.deviceName} (${KIND_LABELS[resolution.kind]}) is the same equipment as ${equipmentOf(equipment, resolution.equipmentId)?.name ?? 'another device'}, present now. Close one of the two connections, or set distinct INDI nicknames for identical devices.`}
					</Notice>
				))}
				<List emptyText={all ? 'No equipment yet: create one for a device of the connection.' : 'No equipment in this profile yet: create one for a device of the connection, or show all equipment.'}>
					{listed.map((entry) => (
						<ListItem key={entry.id} opens title={entry.name} description={describe(entry)} selected={entry.id === selected?.id} onClick={() => show(entry.id === selected?.id ? undefined : { kind: 'equipment', id: entry.id })} />
					))}
				</List>
			</section>
			{creating && <NewEquipment key={creating.device ? resolutionKey(creating.device.connectionId, creating.device.hardwareId) : 'first'} devices={unlinked} initial={creating.device} profileId={profileId} onDone={(id) => show(id === undefined ? undefined : { kind: 'equipment', id })} />}
			{selected && <EquipmentEditor key={selected.id} record={selected} present={present.has(selected.id)} profileId={profileId} onClosed={() => show(undefined)} />}
		</div>
	)
}

// Fields of an equipment being edited, as typed. A sensor value left blank is one not declared.
interface Draft {
	readonly name: string
	readonly notes: string
	// Unbinned sensor width and height, in pixels, as typed.
	readonly width: string
	readonly height: string
	// Pixel size, in micrometers, as typed.
	readonly pixelSize: string
	// CFA pattern; MONO for a mono sensor.
	readonly cfa: CfaPattern | typeof MONO
	// Bits per sample of the ADC, as typed.
	readonly bits: string
	readonly archived: boolean
}

// Returns the text of an optional number of a field: empty when absent.
function numberText(value: number | undefined) {
	return value === undefined ? '' : `${value}`
}

// Returns the number typed in a field, a comma read as the decimal dot: undefined when blank, NaN when it is not one.
function typedNumber(text: string) {
	const trimmed = text.trim().replace(',', '.')
	return trimmed === '' ? undefined : Number(trimmed)
}

// Returns the draft of an equipment.
function draftOf(record: Equipment): Draft {
	return { name: record.name, notes: record.notes ?? '', width: numberText(record.sensor?.width), height: numberText(record.sensor?.height), pixelSize: numberText(record.sensor?.pixelSize), cfa: record.sensor?.cfa ?? MONO, bits: numberText(record.sensor?.bits), archived: record.archived }
}

// Returns the draft of a new equipment named name, with nothing else declared.
function emptyDraft(name: string): Draft {
	return { name, notes: '', width: '', height: '', pixelSize: '', cfa: MONO, bits: '', archived: false }
}

// Returns the editable fields a draft describes, or why it cannot be saved. A sensor is declared by its width and height
// together; the rest needs both.
function fieldsOf(draft: Draft, camera: boolean): EquipmentFields | string {
	const width = typedNumber(draft.width)
	const height = typedNumber(draft.height)
	const pixelSize = typedNumber(draft.pixelSize)
	const bits = typedNumber(draft.bits)
	const declared = camera && (width !== undefined || height !== undefined || pixelSize !== undefined || bits !== undefined || draft.cfa !== MONO)
	if (declared && (width === undefined || height === undefined)) return 'Enter the width and height to declare a sensor, or leave every sensor value blank'
	const sensor = declared && width !== undefined && height !== undefined ? { width, height, ...(pixelSize !== undefined && { pixelSize }), ...(draft.cfa !== MONO && { cfa: draft.cfa }), ...(bits !== undefined && { bits }) } : undefined
	return { name: draft.name, notes: draft.notes, ...(sensor && { sensor }), archived: draft.archived }
}

// Outcome of the check of a draft: the fields to send, or why they cannot be.
type DraftCheck = { readonly fields: EquipmentFields; readonly problem?: undefined } | { readonly fields?: undefined; readonly problem: string }

// Checks a draft of the equipment of id (NEW_ID for a new one) against the names of the inventory.
function checkDraft(equipment: readonly Pick<Equipment, 'id' | 'name'>[], id: string, draft: Draft, camera: boolean): DraftCheck {
	const fields = fieldsOf(draft, camera)
	if (typeof fields === 'string') return { problem: fields }
	const check = checkEquipmentFields({ equipment }, id, fields)
	if (check.ok) return { fields: check.fields }
	return { problem: check.reason === 'name' ? 'Enter a name' : check.reason === 'nameTaken' ? 'Another equipment has this name' : 'A sensor value is out of range' }
}

interface DraftFieldsProps {
	// Draft edited.
	readonly draft: Draft
	// Changes fields of the draft.
	readonly onEdit: (patch: Partial<Draft>) => void
	// Whether the equipment is a camera, which declares a sensor.
	readonly camera: boolean
	// Sensor the connected camera reports, which fills the declared one; undefined while it reports none.
	readonly reported?: EquipmentSensor
	// Whether the name field takes the focus when it mounts.
	readonly autoFocusName?: boolean
}

// Editable fields of an equipment, shared by the editor and the form of a new one: name and notes, and for a camera the
// declared sensor, filled from the camera model catalog or the connected camera.
function DraftFields({ draft, onEdit, camera, reported, autoFocusName }: DraftFieldsProps) {
	const [model, setModel] = useState('')
	const [picked, setPicked] = useState(false)

	// Fills the sensor from a model of the camera model catalog.
	function fillFrom(picked: CameraModel) {
		onEdit({ width: numberText(picked.width), height: numberText(picked.height), pixelSize: numberText(picked.pixelSize), bits: numberText(picked.bits), cfa: modelCfa(picked, draft.cfa === MONO ? undefined : draft.cfa) ?? MONO })
		setPicked(true)
	}

	return (
		<>
			<div className="grid gap-3 sm:grid-cols-2">
				<TextInput label="Name" autoFocus={autoFocusName} value={draft.name} onChange={(e) => onEdit({ name: e.target.value })} />
				<TextInput label="Notes" value={draft.notes} onChange={(e) => onEdit({ notes: e.target.value })} />
			</div>
			{camera && (
				<>
					<div className="grid gap-3 sm:grid-cols-2">
						<CameraModelSearch label="Fill sensor from model" placeholder="Search AstroBin…" value={model} onValueChange={setModel} onPick={fillFrom} />
						<div className="flex items-end">
							<Button variant="secondary" disabled={!reported} title={reported ? undefined : 'The device is not connected, or reports no sensor'} onClick={() => reported && onEdit({ width: numberText(reported.width), height: numberText(reported.height), pixelSize: numberText(reported.pixelSize) })}>
								Fill from the device
							</Button>
						</div>
					</div>
					<div className="grid gap-3 sm:grid-cols-3">
						<TextInput label="Width" suffix="px" inputMode="numeric" placeholder={UNDECLARED} value={draft.width} onChange={(e) => onEdit({ width: e.target.value })} />
						<TextInput label="Height" suffix="px" inputMode="numeric" placeholder={UNDECLARED} value={draft.height} onChange={(e) => onEdit({ height: e.target.value })} />
						<TextInput label="Pixel size" suffix="µm" inputMode="decimal" placeholder={UNDECLARED} value={draft.pixelSize} onChange={(e) => onEdit({ pixelSize: e.target.value })} />
						<TextInput label="Bit depth" suffix="bits" inputMode="numeric" placeholder={UNDECLARED} value={draft.bits} onChange={(e) => onEdit({ bits: e.target.value })} />
						<Select label="CFA pattern" options={CFA_OPTIONS} value={draft.cfa} format={(cfa) => (cfa === MONO ? 'Mono' : cfa)} onChange={(cfa) => onEdit({ cfa })} />
					</div>
					{picked && <Notice warning>AstroBin gives no CFA pattern: a color sensor keeps the one chosen, or {DEFAULT_COLOR_CFA} when it was mono. Check it.</Notice>}
					<Notice>Unbinned. The declared sensor completes the field of view where the device reports none, and stands for it while it is disconnected.</Notice>
				</>
			)}
		</>
	)
}

// Returns the sensor a camera device of the watched connection reports, followed live, or undefined for another kind of
// device, or one that reports none.
function useReportedSensor(device: DeviceSummary | undefined) {
	const control = useSnapshot(controlRuntime)
	return device?.type === 'camera' ? reportedSensor(watchedDeviceState(control, 'camera', device)?.sensor) : undefined
}

// Returns the label of a device of a list in the device select: its name and kind, or its id when the list lacks it.
function deviceLabel(devices: readonly DeviceSummary[], id: string) {
	const device = devices.find((d) => d.id === id)
	return device ? `${device.name} · ${KIND_LABELS[device.type]}` : id
}

interface NewEquipmentProps {
	// Devices of the watched connection linked to no equipment, the ones it may be linked to; never empty.
	readonly devices: readonly DeviceSummary[]
	// Physical device chosen first; the first device when it is none of them.
	readonly initial?: PhysicalDevice
	// Active profile, which uses the equipment created.
	readonly profileId: string
	// Called with the equipment the device was linked to, or undefined when the form is cancelled.
	readonly onDone: (id: string | undefined) => void
}

// Form of a new equipment: the device it is linked to, then its fields, named after the device until a name is typed.
// When the server suggests the absent equipment the device most likely is, it offers to link the device there instead,
// which keeps what was recorded against it.
function NewEquipment({ devices, initial, profileId, onDone }: NewEquipmentProps) {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const first = devices.find((d) => d.connectionId === initial?.connectionId && d.hardwareId === initial.hardwareId) ?? devices[0]
	const [chosen, setChosen] = useState(first.id)
	const [draft, setDraft] = useState(() => emptyDraft(first.name))
	const [named, setNamed] = useState(false)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const ref = useRevealed<HTMLElement>()
	const device = devices.find((d) => d.id === chosen) ?? devices[0]
	const camera = device.type === 'camera'
	const reported = useReportedSensor(device)
	const suggestion = equipmentOf(equipment, deviceResolution({ devices: resolutions }, device)?.suggestion)
	const { fields, problem } = checkDraft(equipment, NEW_ID, draft, camera)

	// Chooses the device, naming the equipment after it until a name was typed.
	function choose(id: string) {
		setChosen(id)
		const next = devices.find((d) => d.id === id)
		if (next && !named) setDraft({ ...draft, name: next.name })
	}

	// Changes fields of the draft.
	function edit(patch: Partial<Draft>) {
		if (patch.name !== undefined) setNamed(true)
		setDraft({ ...draft, ...patch })
	}

	// Runs a link of the device, showing its refusal, then shows the equipment it was linked to.
	async function run(request: () => Promise<{ readonly equipmentId: string } | { readonly error: string }>) {
		setBusy(true)
		const outcome = await request()
		setBusy(false)
		if ('error' in outcome) setFailure(outcome.error)
		else onDone(outcome.equipmentId)
	}

	// Links the device to the suggested equipment.
	function linkSuggestion(id: string) {
		void run(async () => {
			const refused = await bindEquipment(id, device, profileId)
			return refused === undefined ? { equipmentId: id } : { error: refused }
		})
	}

	return (
		<section ref={ref} className="flex flex-col gap-3 rounded-md border border-line-100 bg-base-100 p-3">
			<h3 className="m-0 text-sm leading-5 font-medium text-ink-100">New equipment</h3>
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault()
					if (fields) void run(() => createEquipment(device, profileId, { name: fields.name, notes: fields.notes, sensor: fields.sensor }))
				}}
			>
				<Select label="Device" options={devices.map((d) => d.id)} value={device.id} format={(id) => deviceLabel(devices, id)} onChange={choose} disabled={busy} />
				{suggestion && (
					<Notice warning>
						{`Most likely ${suggestion.name}, last seen under the same name. Linking it there keeps what was recorded against it; a new equipment starts with nothing. `}
						<LinkButton disabled={busy} onClick={() => linkSuggestion(suggestion.id)}>{`Link to ${suggestion.name}`}</LinkButton>
					</Notice>
				)}
				<DraftFields draft={draft} onEdit={edit} camera={camera} reported={reported} autoFocusName />
				<Actions>
					<Button type="submit" disabled={busy || problem !== undefined} title={problem}>
						Create
					</Button>
					<Button variant="secondary" disabled={busy} onClick={() => onDone(undefined)}>
						Cancel
					</Button>
				</Actions>
				{problem && draft.name.trim() !== '' && <Notice error>{problem}</Notice>}
			</form>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</section>
	)
}

interface EquipmentEditorProps {
	// Equipment edited.
	readonly record: Equipment
	// Whether a device of an open connection is it now.
	readonly present: boolean
	// Active profile.
	readonly profileId: string
	// Called once it was merged or deleted.
	readonly onClosed: () => void
}

// Editor of one equipment: its fields, saved together; the identities linked to it, each unlinked alone, and the device
// of the connection to link while it is absent; what the Calibration Library records against it; whether the active
// profile uses it; and its merge and deletion.
function EquipmentEditor({ record, present, profileId, onClosed }: EquipmentEditorProps) {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const { devices } = useSnapshot(deviceState)
	const profile = activeProfile(useSnapshot(profileState))
	const { summary } = useSnapshot(calibrationLibraryRuntime)
	const [draft, setDraft] = useState(() => draftOf(record))
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const [into, setInto] = useState(NONE)
	const ref = useRevealed<HTMLElement>()
	const camera = record.kind === 'camera'
	const { fields, problem } = checkDraft(equipment, record.id, draft, camera)
	const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(record))
	const usage = summary?.cameras.find((entry) => entry.cameraId === record.id)
	const used = (usage?.frames ?? 0) > 0 || (usage?.masters ?? 0) > 0
	const device = Object.values(resolutions).find((resolution) => resolution.status === 'resolved' && resolution.equipmentId === record.id)
	const runtimeDevice = device && devices.find((d) => d.connectionId === device.connectionId && d.hardwareId === device.hardwareId && d.type === record.kind)
	const uses = record.profiles.includes(profileId)
	// Whether an equipment setup of the active profile assigns it, which keeps the profile using it.
	const assigned = Object.values(profile.equipment).some((setup) => Object.values(setup).some((assignment) => assignment?.equipmentId === record.id))
	const reported = useReportedSensor(runtimeDevice)
	const merges = equipment.filter((entry) => entry.id !== record.id && entry.kind === record.kind)

	// Changes fields of the draft.
	function edit(patch: Partial<Draft>) {
		setDraft({ ...draft, ...patch })
	}

	// Runs a request of the inventory, showing its refusal; done runs once it succeeded.
	async function run(request: () => Promise<string | undefined>, done?: () => void) {
		setBusy(true)
		const refused = await request()
		setBusy(false)
		setFailure(refused)
		if (!refused) done?.()
	}

	return (
		<section ref={ref} className="flex flex-col gap-3 rounded-md border border-line-100 bg-base-100 p-3">
			<header className="flex flex-wrap items-center gap-2">
				<h3 className="m-0 min-w-0 flex-1 truncate text-sm leading-5 font-medium text-ink-100">{record.name}</h3>
				<StatusBadge tone={present ? 'success' : 'muted'} label={present ? 'Present' : 'Absent'} />
				{record.archived && <StatusBadge tone="muted" label="Archived" title="No longer offered in the Equipment Setup and the imports" />}
			</header>
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault()
					if (fields) void run(() => saveEquipment(record.id, fields, record.revision))
				}}
			>
				<DraftFields draft={draft} onEdit={edit} camera={camera} reported={reported} />
				<Checkbox label="Archived" checked={draft.archived} onChange={(archived) => edit({ archived })} />
				<Actions>
					<Button type="submit" disabled={busy || !dirty || problem !== undefined} title={problem ?? (dirty ? undefined : 'No changes to save')}>
						Save
					</Button>
					<Button variant="secondary" disabled={!dirty} onClick={() => setDraft(draftOf(record))}>
						Cancel
					</Button>
				</Actions>
				{dirty && problem && <Notice error>{problem}</Notice>}
			</form>
			<section className="flex flex-col gap-2">
				<SectionHeading>Linked Devices</SectionHeading>
				{record.identities.length === 0 ? (
					<p className="m-0 text-xs leading-4 text-ink-300">No device is linked to it.</p>
				) : (
					<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-line-100 p-0">
						{record.identities.map((identity) => (
							<LinkedIdentity key={identity.fingerprint} record={record} identity={identity} present={device?.fingerprint === identity.fingerprint} />
						))}
					</ul>
				)}
				{!present && <LinkDevice record={record} profileId={profileId} />}
			</section>
			{camera && (
				<DataList>
					<DataRow label="Calibration Library">
						{usage?.frames ?? 0} frames · {usage?.masters ?? 0} masters
					</DataRow>
				</DataList>
			)}
			<Actions>
				{uses ? (
					<Button variant="secondary" disabled={busy || assigned} title={assigned ? 'An equipment setup of this profile assigns it' : undefined} onClick={() => void run(() => removeEquipmentProfile(record.id, profileId))}>
						Remove from this profile
					</Button>
				) : (
					<Button variant="secondary" disabled={busy} onClick={() => void run(() => addEquipmentProfile(record.id, profileId))}>
						Add to this profile
					</Button>
				)}
				<Select label="Merge into" className="w-56" options={[NONE, ...merges.map((entry) => entry.id)]} value={into} format={(id) => (id === NONE ? 'Choose an equipment…' : (equipmentOf(merges, id)?.name ?? id))} onChange={setInto} disabled={busy || merges.length === 0} />
				<ConfirmButton
					disabled={busy || into === NONE}
					tooltip={into === NONE ? 'Choose the equipment to merge into' : undefined}
					title={`Merge ${record.name}?`}
					message={`${record.name} and ${equipmentOf(merges, into)?.name ?? 'the other equipment'} become one: its identities and what was recorded against it move there, a setting both hold keeps the one of the other, and ${record.name} is deleted. This cannot be undone.`}
					confirmLabel="Merge"
					onConfirm={() => void run(() => mergeEquipment(record.id, into), onClosed)}
				>
					Merge
				</ConfirmButton>
				<ConfirmButton
					destructive
					disabled={busy || used}
					tooltip={used ? 'Calibration frames or masters are recorded against it; archive it instead' : undefined}
					title={`Delete ${record.name}?`}
					message="Its assignments, forms, and learned values are deleted with it, and the frames captured with it will name no equipment. A device that is it now resolves to none. This cannot be undone."
					confirmLabel="Delete"
					onConfirm={() => void run(() => removeEquipment(record.id), onClosed)}
				>
					Delete
				</ConfirmButton>
			</Actions>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</section>
	)
}

interface LinkedIdentityProps {
	// Equipment the identity is linked to.
	readonly record: Equipment
	// Identity shown.
	readonly identity: EquipmentIdentity
	// Whether the device of the identity is present now.
	readonly present: boolean
}

// Identity linked to an equipment: the device name it was last seen with, how it is reached (the saved connection of an
// INDI device, which names it), whether it is present now, and its Unlink.
function LinkedIdentity({ record, identity, present }: LinkedIdentityProps) {
	const { connections } = useSnapshot(connectionState)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const reach = identity.protocol === 'INDI' ? `INDI · ${connections.find((c) => c.id === identity.savedConnectionId)?.name ?? 'Deleted connection'}` : identity.protocol === 'ALPACA' ? 'Alpaca' : 'Simulator'

	return (
		<li className="flex flex-col gap-1 px-3 py-2">
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-0 flex-1">
					<p className="m-0 truncate text-sm leading-5 text-ink-100">{identity.deviceName}</p>
					<p className="m-0 text-xs leading-4 text-ink-300">{`${reach} · ${present ? 'Present' : `seen ${formatAge(identity.lastSeenAt, Date.now())}`}`}</p>
				</div>
				<ConfirmButton
					title={`Unlink ${identity.deviceName}?`}
					message={`${identity.deviceName} is no longer ${record.name}, and must be linked again before it can be assigned. What was recorded against ${record.name} stays there.`}
					confirmLabel="Unlink"
					disabled={busy}
					onConfirm={() => {
						setBusy(true)
						void unlinkEquipment(record.id, identity.fingerprint).then((refused) => {
							setFailure(refused)
							setBusy(false)
						})
					}}
				>
					Unlink
				</ConfirmButton>
			</div>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</li>
	)
}

interface LinkDeviceProps {
	// Absent equipment.
	readonly record: Equipment
	// Active profile, which uses the equipment once linked.
	readonly profileId: string
}

// Choice of which unlinked device of the connection of the profile is an absent equipment, as after a rename or a move to
// another connection, the one the server suggests preselected: the device chosen takes the equipment, with everything
// recorded against it. Nothing while no such device is there.
function LinkDevice({ record, profileId }: LinkDeviceProps) {
	const { devices: resolutions } = useSnapshot(inventoryState)
	const { devices } = useSnapshot(deviceState)
	const unlinked = unlinkedDevices(devices, { devices: resolutions }).filter((d) => d.type === record.kind)
	const suggested = unlinked.find((d) => deviceResolution({ devices: resolutions }, d)?.suggestion === record.id)
	const [chosen, setChosen] = useState(suggested?.id ?? NONE)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const device = unlinked.find((d) => d.id === chosen)

	if (unlinked.length === 0) return null

	// Links the chosen device to the equipment.
	async function link() {
		if (!device) return
		setBusy(true)
		setFailure(await bindEquipment(record.id, device, profileId))
		setBusy(false)
	}

	return (
		<div className="flex flex-col gap-1">
			<div className="flex flex-wrap items-end gap-2">
				<Select
					label="Link a device"
					className="min-w-0 flex-1"
					options={[NONE, ...unlinked.map((d) => d.id)]}
					value={chosen}
					format={(value) => (value === NONE ? 'Choose a device…' : `${unlinked.find((d) => d.id === value)?.name ?? value}${value === suggested?.id ? ' (suggested)' : ''}`)}
					onChange={setChosen}
					disabled={busy}
				/>
				<Button variant="secondary" disabled={!device || busy} title={device ? undefined : 'Choose a device first'} onClick={() => void link()}>
					This is {record.name}
				</Button>
			</div>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</div>
	)
}
