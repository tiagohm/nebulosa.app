import type { CameraModel, DeviceResolution, DeviceSummary, Equipment, EquipmentFields } from 'api'
import type { CfaPattern } from 'nebulosa/src/imaging/model/types'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { calibrationLibraryRuntime } from '../calibrationlibrary/calibrationlibrary'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { formatAge } from '../format'
import { CFA_PATTERNS } from '../images/display'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { ConfirmButton } from '../ui/ConfirmButton'
import { DataList, DataRow } from '../ui/DataRow'
import { List, ListItem } from '../ui/List'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import { DEFAULT_COLOR_CFA, modelCfa } from './cameramodels'
import { CameraModelSearch } from './CameraModelSearch'
import { deviceState } from './equipment'
import { bindEquipment, checkEquipmentFields, ensureEquipment, equipmentOf, inventoryState, mergeEquipment, removeEquipment, reportedSensor, resolutionKey, saveEquipment, splitEquipment } from './inventory'

// Inventory tab of the Equipment Setup: every physical device the server knows, shared by every profile, present on an
// open connection or not, archived or not. Devices the server could not resolve alone come first: a device that most
// likely is an absent equipment (renamed, or reached through another connection) is confirmed or given equipment of its
// own, and one whose equipment another present device holds is pointed out. An equipment edits its name, notes, declared
// sensor (a camera's, which completes the field of view where the device reports none, filled from the camera model
// catalog or a connected camera), and archive flag; it lists the fingerprints the protocols reported for it, splits from
// the device that is it now, merges into another equipment of the same device, and is deleted unless the Calibration
// Library records against it. Nothing here commands a device.

// Select value of the option that chooses nothing.
const NONE = ''

// CFA select value of a mono sensor, which has no pattern.
const MONO = ''

// CFA select options: mono, then every pattern.
const CFA_OPTIONS: readonly (CfaPattern | typeof MONO)[] = [MONO, ...CFA_PATTERNS]

// Placeholder of a sensor field left blank.
const UNDECLARED = 'Not declared'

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

// Returns the device of the watched connection of the physical device of a resolution, or undefined.
function deviceOf(devices: readonly DeviceSummary[], resolution: Pick<DeviceResolution, 'connectionId' | 'hardwareId'>) {
	return devices.find((d) => d.connectionId === resolution.connectionId && d.hardwareId === resolution.hardwareId)
}

// Inventory of every physical device, with the devices waiting for a confirmation and the editor of the equipment shown.
export function EquipmentInventory() {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const { inventoryItem, devices } = useSnapshot(deviceState)
	const selected = equipmentOf(equipment, inventoryItem)
	const present = new Set(Object.values(resolutions).flatMap((resolution) => (resolution.status === 'resolved' && resolution.equipmentId !== undefined ? [resolution.equipmentId] : [])))
	const pending = Object.values(resolutions).filter((resolution) => resolution.suggestion !== undefined || resolution.status === 'conflict')

	// Shows an equipment, or the list alone.
	function show(id: string | undefined) {
		if (id === undefined) delete deviceState.inventoryItem
		else deviceState.inventoryItem = id
	}

	return (
		<div className="flex flex-col gap-4">
			{pending.length > 0 && (
				<section className="flex flex-col gap-2">
					<SectionHeading>To Confirm</SectionHeading>
					<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-warning/60 bg-base-100 p-0">
						{pending.map((resolution) => (
							<PendingDevice key={resolutionKey(resolution.connectionId, resolution.hardwareId)} resolution={resolution} device={deviceOf(devices, resolution)} />
						))}
					</ul>
				</section>
			)}
			<section className="flex flex-col gap-2">
				<SectionHeading>Equipment</SectionHeading>
				<List emptyText="No equipment yet: a device joins the inventory the first time it is connected, assigned, or something is recorded against it.">
					{equipment.map((entry) => (
						<ListItem key={entry.id} opens title={entry.name} description={`${KIND_LABELS[entry.kind]} · ${present.has(entry.id) ? 'Present' : 'Absent'}${entry.archived ? ' · Archived' : ''}`} selected={entry.id === selected?.id} onClick={() => show(entry.id === selected?.id ? undefined : entry.id)} />
					))}
				</List>
			</section>
			{selected && <EquipmentEditor key={selected.id} record={selected} present={present.has(selected.id)} device={Object.values(resolutions).find((resolution) => resolution.status === 'resolved' && resolution.equipmentId === selected.id)} onClosed={() => show(undefined)} />}
		</div>
	)
}

interface PendingDeviceProps {
	// Resolution waiting for the operator.
	readonly resolution: DeviceResolution
	// Device of the watched connection, when it lists it.
	readonly device?: DeviceSummary
}

// Device the server could not resolve alone: confirmed as the equipment it suggests, given equipment of its own, or, in
// conflict, pointed out.
function PendingDevice({ resolution, device }: PendingDeviceProps) {
	const { equipment } = useSnapshot(inventoryState)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const suggestion = equipmentOf(equipment, resolution.suggestion)
	const holder = equipmentOf(equipment, resolution.status === 'conflict' ? resolution.equipmentId : undefined)

	// Runs a request of the inventory, showing its refusal.
	async function run(request: () => Promise<string | undefined>) {
		setBusy(true)
		setFailure(await request())
		setBusy(false)
	}

	return (
		<li className="flex flex-col gap-2 px-3 py-2">
			<p className="m-0 text-sm leading-5 text-ink-100">
				{resolution.deviceName}
				<span className="text-ink-300"> · {KIND_LABELS[resolution.kind]}</span>
			</p>
			{holder ? (
				<p className="m-0 text-xs leading-4 text-warning">Another device present now is {holder.name}. Close one of the two connections, or set distinct INDI nicknames for identical devices.</p>
			) : (
				suggestion && (
					<>
						<p className="m-0 text-xs leading-4 text-ink-300">{`This is most likely ${suggestion.name}, last seen under the same name. Confirm it to keep what was recorded against it.`}</p>
						<Actions>
							<Button disabled={busy || !device} title={device ? undefined : 'The device is not on the connection of this profile'} onClick={() => device && void run(() => bindEquipment(suggestion.id, device))}>
								This is {suggestion.name}
							</Button>
							<Button variant="secondary" disabled={busy || !device} title={device ? undefined : 'The device is not on the connection of this profile'} onClick={() => device && void run(() => newEquipment(device))}>
								A new device
							</Button>
						</Actions>
					</>
				)
			)}
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</li>
	)
}

// Gives a device equipment of its own, rather than the one suggested. Returns the error message of a refusal.
async function newEquipment(device: DeviceSummary): Promise<string | undefined> {
	const ensured = await ensureEquipment(device)
	return 'error' in ensured ? ensured.error : undefined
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

interface EquipmentEditorProps {
	// Equipment edited.
	readonly record: Equipment
	// Whether a device of an open connection is it now.
	readonly present: boolean
	// Resolution of the device that is it now; absent while none is.
	readonly device?: DeviceResolution
	// Called once it was merged or deleted.
	readonly onClosed: () => void
}

// Editor of one equipment: its fields, saved together; its fingerprints; what the Calibration Library records against it;
// and its split, merge, and deletion.
function EquipmentEditor({ record, present, device, onClosed }: EquipmentEditorProps) {
	const { equipment } = useSnapshot(inventoryState)
	const { devices } = useSnapshot(deviceState)
	const control = useSnapshot(controlRuntime)
	const { summary } = useSnapshot(calibrationLibraryRuntime)
	const [draft, setDraft] = useState(() => draftOf(record))
	const [model, setModel] = useState('')
	const [picked, setPicked] = useState(false)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const [into, setInto] = useState(NONE)
	const camera = record.kind === 'camera'
	const fields = fieldsOf(draft, camera)
	const check = typeof fields === 'string' ? undefined : checkEquipmentFields({ equipment }, record.id, fields)
	const problem = typeof fields === 'string' ? fields : check && !check.ok ? (check.reason === 'name' ? 'Enter a name' : check.reason === 'nameTaken' ? 'Another equipment has this name' : 'A sensor value is out of range') : undefined
	const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(record))
	const usage = summary?.cameras.find((entry) => entry.cameraId === record.id)
	const used = (usage?.frames ?? 0) > 0 || (usage?.masters ?? 0) > 0
	const runtimeDevice = device && devices.find((d) => d.connectionId === device.connectionId && d.hardwareId === device.hardwareId && d.type === record.kind)
	const reported = camera && runtimeDevice ? reportedSensor(watchedDeviceState(control, 'camera', runtimeDevice)?.sensor) : undefined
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

	// Fills the sensor from a model of the camera model catalog.
	function fillFrom(picked: CameraModel) {
		edit({ width: numberText(picked.width), height: numberText(picked.height), pixelSize: numberText(picked.pixelSize), bits: numberText(picked.bits), cfa: modelCfa(picked, draft.cfa === MONO ? undefined : draft.cfa) ?? MONO })
		setPicked(true)
	}

	return (
		<section className="flex flex-col gap-3 rounded-md border border-line-100 bg-base-100 p-3">
			<header className="flex flex-wrap items-center gap-2">
				<h3 className="m-0 min-w-0 flex-1 truncate text-sm leading-5 font-medium text-ink-100">{record.name}</h3>
				<StatusBadge tone={present ? 'success' : 'muted'} label={present ? 'Present' : 'Absent'} />
				{record.archived && <StatusBadge tone="muted" label="Archived" title="No longer offered in the Equipment Setup and the imports" />}
			</header>
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault()
					if (check?.ok) void run(() => saveEquipment(record.id, check.fields, record.revision))
				}}
			>
				<div className="grid gap-3 sm:grid-cols-2">
					<TextInput label="Name" value={draft.name} onChange={(e) => edit({ name: e.target.value })} />
					<TextInput label="Notes" value={draft.notes} onChange={(e) => edit({ notes: e.target.value })} />
				</div>
				{camera && (
					<>
						<div className="grid gap-3 sm:grid-cols-2">
							<CameraModelSearch label="Fill sensor from model" placeholder="Search AstroBin…" value={model} onValueChange={setModel} onPick={fillFrom} />
							<div className="flex items-end">
								<Button variant="secondary" disabled={!reported} title={reported ? undefined : 'The device is not connected, or reports no sensor'} onClick={() => reported && edit({ width: numberText(reported.width), height: numberText(reported.height), pixelSize: numberText(reported.pixelSize) })}>
									Fill from the device
								</Button>
							</div>
						</div>
						<div className="grid gap-3 sm:grid-cols-3">
							<TextInput label="Width" suffix="px" inputMode="numeric" placeholder={UNDECLARED} value={draft.width} onChange={(e) => edit({ width: e.target.value })} />
							<TextInput label="Height" suffix="px" inputMode="numeric" placeholder={UNDECLARED} value={draft.height} onChange={(e) => edit({ height: e.target.value })} />
							<TextInput label="Pixel size" suffix="µm" inputMode="decimal" placeholder={UNDECLARED} value={draft.pixelSize} onChange={(e) => edit({ pixelSize: e.target.value })} />
							<TextInput label="Bit depth" suffix="bits" inputMode="numeric" placeholder={UNDECLARED} value={draft.bits} onChange={(e) => edit({ bits: e.target.value })} />
							<Select label="CFA pattern" options={CFA_OPTIONS} value={draft.cfa} format={(cfa) => (cfa === MONO ? 'Mono' : cfa)} onChange={(cfa) => edit({ cfa })} />
						</div>
						{picked && <Notice warning>AstroBin gives no CFA pattern: a color sensor keeps the one chosen, or {DEFAULT_COLOR_CFA} when it was mono. Check it.</Notice>}
						<Notice>Unbinned. The declared sensor completes the field of view where the device reports none, and stands for it while it is disconnected.</Notice>
					</>
				)}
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
			<DataList>
				{record.identities.map((identity) => (
					<DataRow key={identity.fingerprint} label={identity.deviceName}>
						{`${identity.protocol} · seen ${formatAge(identity.lastSeenAt, Date.now())}`}
					</DataRow>
				))}
				{camera && (
					<DataRow label="Calibration Library">
						{usage?.frames ?? 0} frames · {usage?.masters ?? 0} masters
					</DataRow>
				)}
			</DataList>
			<Actions>
				{runtimeDevice && (
					<ConfirmButton
						title={`Split ${runtimeDevice.name} from ${record.name}?`}
						message={`From now on ${runtimeDevice.name} is a new equipment of its own. What was recorded against ${record.name} stays there.`}
						confirmLabel="Split"
						disabled={busy}
						onConfirm={() => void run(() => splitEquipment(runtimeDevice))}
					>
						Split device
					</ConfirmButton>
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
