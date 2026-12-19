import type { CameraModel, DeviceResolution, DeviceSummary, Equipment, EquipmentIdentity, EquipmentSensor } from 'api'
import { cn } from 'cn'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { calibrationLibraryRuntime } from '../calibrationlibrary/calibrationlibrary'
import { SensorResultsList } from '../camera/SensorCharacterizationPanel'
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
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { List, ListItem } from '../ui/List'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { TextInput } from '../ui/TextInput'
import { DEFAULT_COLOR_CFA, modelCfa } from './cameramodels'
import { CameraModelSearch } from './CameraModelSearch'
import { checkDraft, type Draft, type DraftProblems, draftOf, editorDraft, emptyDraft, followRecord, firstProblem, MONO, numberText, pastMeridianSkipped, sameDraft, sensorBlank } from './draft'
import { EnclosureFields } from './EnclosureFields'
import { deviceState, type InventoryItem, type PhysicalDevice } from './equipment'
import {
	addEquipmentProfile,
	bindEquipment,
	createEquipment,
	deviceResolution,
	equipmentAssignments,
	equipmentOf,
	inventoryOrder,
	inventoryState,
	mergeEquipment,
	profileEquipment,
	removeEquipment,
	removeEquipmentProfile,
	reportedSensor,
	resolutionKey,
	saveEquipment,
	unlinkedDevices,
	unlinkEquipment,
} from './inventory'
import { MountLimitsFields } from './MountLimitsFields'
import { roleDefinition } from './roles'

// Inventory tab of the Equipment Setup, where devices are linked to equipment. Above, the devices of the connection
// linked to no equipment, each linked to the absent equipment the server suggests it most likely is, or to a new one, and
// the devices in conflict. Below, the equipment listed for the active profile (the equipment it uses) or all of it, beside
// the editor of the one chosen or the form of a new one; on a phone the editor or the form takes the place of the list.
// Nothing links a device by itself. An equipment edits its name, notes, declared sensor (a camera's, which completes the
// field of view where the device reports none, filled from the camera model catalog or a connected camera), and archive
// flag; it lists the identities linked to it, the same device reached through several saved connections included, each
// of which is unlinked alone, takes an unlinked device of the connection while it is absent, joins or leaves the
// profile, merges into another equipment of the same device, and is deleted unless the Calibration Library records
// against it. Choosing another equipment, closing the editor, or leaving the tab while it holds changes asks before they
// are lost. Nothing here commands a device.

// Select value of the option that chooses nothing.
const NONE = ''

// CFA select options: mono (or not declared), then every pattern.
const CFA_OPTIONS: readonly (Draft['cfa'] | typeof MONO)[] = [MONO, ...CFA_PATTERNS]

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
	weather: 'Weather station',
	safetyMonitor: 'Safety monitor',
}

// Which equipment the list shows: the equipment the active profile uses, or all of it.
type Listing = 'profile' | 'all'

// Listings in display order.
const LISTINGS: readonly Listing[] = ['profile', 'all']

// Returns the words of a list joined as a sentence: "a", "a and b", "a, b and c".
function listText(items: readonly string[]) {
	return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

// Whether the focus was lost: on no element, on the page or the modal dialog itself, where the browser puts it once the
// control that held it was removed, or on a control no longer shown.
function focusLost() {
	const active = document.activeElement
	return !(active instanceof HTMLElement) || active === document.body || active instanceof HTMLDialogElement || !active.checkVisibility()
}

// Returns a ref that, once its element mounts, scrolls it into the view of its scrolling ancestor, so an editor opened
// under a long list is seen, and focuses it when the focus was lost, as when the row that opened it was hidden on a phone
// or the form before it was replaced.
function useShown<T extends HTMLElement>() {
	const ref = useRef<T>(null)
	useEffect(() => {
		const element = ref.current
		if (!element) return
		element.scrollIntoView({ block: 'nearest' })
		if (focusLost()) element.focus({ preventScroll: true })
	}, [])
	return ref
}

// Reports whether a form holds changes not saved while it is mounted, and that it holds none once it unmounts. The
// report must be a stable function, such as a state setter.
function useDirty(dirty: boolean, onDirtyChange: (dirty: boolean) => void) {
	useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])
	useEffect(() => () => onDirtyChange(false), [onDirtyChange])
}

export interface EquipmentInventoryProps {
	// Runs a navigation of the tab, first asking to discard the changes of the editor or form shown, if it holds any.
	readonly guard: (action: () => void) => void
	// Reports whether the editor or the form shown holds changes not saved; a stable function.
	readonly onDirtyChange: (dirty: boolean) => void
	// Shows the Devices tab, where a linked equipment is assigned to a role.
	readonly onShowDevices: () => void
}

// Inventory of the active profile, or of every profile, with the devices to link and the devices in conflict, and the
// editor of the equipment chosen or the form of a new one.
export function EquipmentInventory({ guard, onDirtyChange, onShowDevices }: EquipmentInventoryProps) {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const { inventoryItem, devices } = useSnapshot(deviceState)
	const profile = activeProfile(useSnapshot(profileState))
	const [listing, setListing] = useState<Listing>('profile')
	// Id of the equipment whose row takes the focus once the editor or form closed; empty for the first row.
	const [refocus, setRefocus] = useState<string>()
	const listRef = useRef<HTMLDivElement>(null)
	const selected = inventoryItem?.kind === 'equipment' ? equipmentOf(equipment, inventoryItem.id) : undefined
	// Device of an open connection that is each equipment now, by equipment id.
	const present = new Map(Object.values(resolutions).flatMap((resolution) => (resolution.status === 'resolved' && resolution.equipmentId !== undefined ? [[resolution.equipmentId, resolution] as const] : [])))
	const conflicts = Object.values(resolutions).filter((resolution) => resolution.status === 'conflict')
	const unlinked = unlinkedDevices(devices, { devices: resolutions })
	const inProfile = equipment.filter((entry) => entry.profiles.includes(profile.id)).length
	const listed = inventoryOrder(profileEquipment(equipment, profile.id, listing === 'all', selected?.id))
	const creating = inventoryItem?.kind === 'new' && unlinked.length > 0 ? inventoryItem : undefined
	const open = creating !== undefined || selected !== undefined

	// Focuses the row of the equipment named by refocus, or the first row, once the editor or form that held the focus
	// closed.
	useEffect(() => {
		if (refocus === undefined) return
		setRefocus(undefined)
		if (!focusLost()) return
		const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('li > button')
		rows?.[
			Math.max(
				0,
				listed.findIndex((entry) => entry.id === refocus),
			)
		]?.focus()
	})

	// Shows an equipment, the form of a new one, or the list alone.
	function show(item: InventoryItem | undefined) {
		if (item === undefined) delete deviceState.inventoryItem
		else deviceState.inventoryItem = item
	}

	// Shows an item after asking to discard the changes of the editor or form shown.
	function navigate(item: InventoryItem | undefined) {
		guard(() => show(item))
	}

	// Closes the editor or the form, giving the focus back to the row of the equipment it showed, or the first row.
	function closeDetail(id = '') {
		show(undefined)
		setRefocus(id)
	}

	// Closes the modal and opens the Connections modal, where a connection is closed.
	function openConnections() {
		deviceState.open = false
		connectionState.open = true
	}

	// Secondary line of an equipment of the list: its kind and presence, with the device that is it now when its name
	// differs, or when a device of it was last seen, then its profile when listing all of them, and its archive flag.
	function describe(entry: Equipment) {
		const resolution = present.get(entry.id)
		const seen = entry.identities[0]
		const presence = resolution ? (resolution.deviceName === entry.name ? ' · Present' : ` · Present as ${resolution.deviceName}`) : seen ? ` · Absent, seen ${formatAge(seen.lastSeenAt, Date.now())}` : ' · Absent, no device linked'
		const usage = entry.profiles.includes(profile.id) ? '' : entry.profiles.length === 0 ? ' · Not used by any profile' : ' · Not in this profile'
		return `${KIND_LABELS[entry.kind]}${presence}${usage}${entry.archived ? ' · Archived' : ''}`
	}

	return (
		<div className="flex flex-col gap-4">
			{conflicts.length > 0 && (
				<div className={cn('flex flex-col gap-1', open && 'max-sm:hidden')}>
					{conflicts.map((resolution) => (
						<Notice key={resolutionKey(resolution.connectionId, resolution.hardwareId)} warning>
							{`${resolution.deviceName} (${KIND_LABELS[resolution.kind]}) is the same equipment as ${equipmentOf(equipment, resolution.equipmentId)?.name ?? 'another device'}, present now, so neither can be assigned. Close one of the two connections, or set distinct INDI nicknames for identical devices. `}
							<LinkButton onClick={openConnections}>Open Connections</LinkButton>
						</Notice>
					))}
				</div>
			)}
			{unlinked.length > 0 && (
				<DevicesToLink className={cn(open && 'max-sm:hidden')} devices={unlinked} profileId={profile.id} onCreate={(device) => navigate({ kind: 'new', device: { connectionId: device.connectionId, hardwareId: device.hardwareId } })} onLinked={(id) => navigate({ kind: 'equipment', id, created: true })} />
			)}
			<div className="grid items-start gap-4 sm:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
				<section className={cn('flex min-w-0 flex-col gap-2', open && 'max-sm:hidden')}>
					<SectionHeading>Equipment</SectionHeading>
					<SegmentedControl options={LISTINGS} value={listing} onChange={setListing} format={(value) => (value === 'profile' ? `This profile (${inProfile})` : `All (${equipment.length})`)} />
					{listed.length === 0 ? (
						<p className="m-0 px-3 py-6 text-center text-sm leading-5 text-pretty text-ink-300">
							{listing === 'profile' && equipment.length > 0 ? (
								<>
									{'This profile lists no equipment yet. '}
									<LinkButton onClick={() => setListing('all')}>Show all equipment</LinkButton>
								</>
							) : unlinked.length > 0 ? (
								'No equipment yet: create one for a device to link above.'
							) : (
								'No equipment yet. Once the connection is open, its devices to link are listed above.'
							)}
						</p>
					) : (
						<div ref={listRef}>
							<List emptyText="">
								{listed.map((entry) => (
									<ListItem key={entry.id} opens icon={<Icon name={entry.kind} className="size-4.5" />} title={entry.name} description={describe(entry)} selected={entry.id === selected?.id} onClick={() => navigate(entry.id === selected?.id ? undefined : { kind: 'equipment', id: entry.id })} />
								))}
							</List>
						</div>
					)}
				</section>
				<div className={cn('min-w-0 sm:border-l sm:border-line-100 sm:pl-4', !open && 'max-sm:hidden')}>
					{creating ? (
						<NewEquipment
							key={creating.device ? resolutionKey(creating.device.connectionId, creating.device.hardwareId) : 'first'}
							devices={unlinked}
							initial={creating.device}
							profileId={profile.id}
							onCancel={() => guard(() => closeDetail())}
							onDone={(id) => show({ kind: 'equipment', id, created: true })}
							onDirtyChange={onDirtyChange}
						/>
					) : selected ? (
						<EquipmentEditor
							key={selected.id}
							record={selected}
							resolution={present.get(selected.id)}
							created={inventoryItem?.kind === 'equipment' && inventoryItem.created === true}
							onClose={() => guard(() => closeDetail(selected.id))}
							onClosed={() => closeDetail()}
							onDirtyChange={onDirtyChange}
							onShowDevices={onShowDevices}
						/>
					) : (
						<p className="m-0 px-3 py-6 text-center text-sm leading-5 text-pretty text-ink-300">Choose an equipment to edit its name, sensor, linked devices, and profile.</p>
					)}
				</div>
			</div>
		</div>
	)
}

interface DevicesToLinkProps {
	// Devices of the watched connection linked to no equipment; never empty.
	readonly devices: readonly DeviceSummary[]
	// Active profile, which uses the equipment linked.
	readonly profileId: string
	// Extra classes of the section.
	readonly className?: string
	// Opens the form of a new equipment for a device.
	readonly onCreate: (device: DeviceSummary) => void
	// Shows the equipment a device was linked to.
	readonly onLinked: (id: string) => void
}

// Devices of the connection linked to no equipment, which no role can take until they are: each one linked to the absent
// equipment the server suggests it most likely is, which keeps what was recorded against it, or to a new equipment, and
// every device without a suggestion linked at once to a new equipment named after it. A device the server suspects is a
// device of another INDI connection reached twice says so.
function DevicesToLink({ devices, profileId, className, onCreate, onLinked }: DevicesToLinkProps) {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const [busy, setBusy] = useState(false)
	// Refusal of the last request of each device, by device id.
	const [failures, setFailures] = useState<Readonly<Record<string, string>>>({})
	const suggestionOf = (device: DeviceSummary) => equipmentOf(equipment, deviceResolution({ devices: resolutions }, device)?.suggestion)
	const plain = devices.filter((device) => suggestionOf(device) === undefined)

	// Links a device to the equipment suggested for it, then shows that equipment.
	async function link(device: DeviceSummary, id: string) {
		setBusy(true)
		const refused = await bindEquipment(id, device, profileId)
		setBusy(false)
		setFailures({ ...failures, [device.id]: refused ?? '' })
		if (refused === undefined) onLinked(id)
	}

	// Links every device without a suggestion to a new equipment named after it, keeping the refusals.
	async function createAll() {
		setBusy(true)
		const outcomes = await Promise.all(plain.map((device) => createEquipment(device, profileId)))
		setBusy(false)
		setFailures(Object.fromEntries(plain.flatMap((device, index) => (outcomes[index] && 'error' in outcomes[index] ? [[device.id, outcomes[index].error]] : []))))
	}

	return (
		<section className={cn('flex flex-col gap-2', className)}>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<SectionHeading>Devices to link</SectionHeading>
				{plain.length > 1 && (
					<Button variant="secondary" disabled={busy} title="Links each device without a suggestion to a new equipment named after it" onClick={() => void createAll()}>
						{busy ? 'Creating…' : `New equipment for all ${plain.length}`}
					</Button>
				)}
			</div>
			<Notice>No role can take these devices until each is linked to the equipment it is, or to a new one.</Notice>
			<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-line-100 bg-base-100 p-0">
				{devices.map((device) => {
					const suggestion = suggestionOf(device)
					const failure = failures[device.id]
					// Equipment a device of another INDI connection resolves to that this one may be, reached twice.
					const duplicate = equipmentOf(equipment, deviceResolution({ devices: resolutions }, device)?.suspectedDuplicateOf)

					return (
						<li key={device.id} className="flex flex-col gap-1 px-3 py-2">
							<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
								<Icon name={device.type} className="text-ink-300" />
								<div className="min-w-0 flex-[1_1_12rem]">
									<p className="m-0 truncate text-sm leading-5 text-ink-100">{device.name}</p>
									<p className="m-0 text-xs leading-4 text-ink-300">{suggestion ? `${KIND_LABELS[device.type]} · most likely ${suggestion.name}` : KIND_LABELS[device.type]}</p>
								</div>
								{suggestion ? (
									<div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
										<Button variant="secondary" disabled={busy} title={`Keeps everything recorded against ${suggestion.name}`} onClick={() => void link(device, suggestion.id)}>
											{`Link to ${suggestion.name}`}
										</Button>
										<LinkButton className="text-sm" disabled={busy} onClick={() => onCreate(device)}>
											New equipment
										</LinkButton>
									</div>
								) : (
									<Button variant="secondary" className="ml-auto" disabled={busy} onClick={() => onCreate(device)}>
										New equipment
									</Button>
								)}
							</div>
							{duplicate && <p className="m-0 text-xs leading-4 text-warning">{`It may be ${duplicate.name}, already open through another connection: close one of the two if it is the same device, or link it to a new equipment if it is another one.`}</p>}
							{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
						</li>
					)
				})}
			</ul>
		</section>
	)
}

interface DraftFieldsProps {
	// Draft edited.
	readonly draft: Draft
	// Changes fields of the draft.
	readonly onEdit: (patch: Partial<Draft>) => void
	// Problems shown under their fields.
	readonly problems: DraftProblems
	// Called when the focus leaves a sensor field, after which the problems of the sensor are shown.
	readonly onLeaveSensor: () => void
	// Whether the equipment is a camera, which declares a sensor.
	readonly camera: boolean
	// Whether the equipment is a mount, which declares its limits.
	readonly mount?: boolean
	// Whether the equipment is a dome, which declares its enclosure.
	readonly dome?: boolean
	// Sensor the connected camera reports, which fills the declared one; undefined while it reports none.
	readonly reported?: EquipmentSensor
	// Why the sensor cannot be filled from the device, while it cannot.
	readonly fillReason?: string
	// Whether the name field takes the focus when it mounts.
	readonly autoFocusName?: boolean
	// Why the limit past the meridian of a mount is not judged for its device now, while it is not.
	readonly meridianSkipped?: string
}

// Field with the problem that keeps it from being saved under it.
function Checked({ problem, children }: { readonly problem?: string; readonly children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-1">
			{children}
			{problem && <Notice error>{problem}</Notice>}
		</div>
	)
}

// Editable fields of an equipment, shared by the editor and the form of a new one: name and notes, and for a camera the
// declared sensor, filled from the camera model catalog or the connected camera, each field with its problem under it.
// Its columns follow the width of the editor or form holding it, a container, rather than the viewport.
function DraftFields({ draft, onEdit, problems, onLeaveSensor, camera, mount = false, dome = false, reported, fillReason, autoFocusName, meridianSkipped }: DraftFieldsProps) {
	const [model, setModel] = useState('')
	const [picked, setPicked] = useState(false)
	// Whether no sensor size is typed, so a mono CFA means a sensor not declared rather than a mono one.
	const sizeBlank = draft.width.trim() === '' && draft.height.trim() === ''

	// Fills the sensor from a model of the camera model catalog.
	function fillFrom(picked: CameraModel) {
		onEdit({ width: numberText(picked.width), height: numberText(picked.height), pixelSize: numberText(picked.pixelSize), bits: numberText(picked.bits), cfa: modelCfa(picked, draft.cfa === MONO ? undefined : draft.cfa) ?? MONO })
		setPicked(true)
	}

	return (
		<>
			<div className="grid gap-3 @md:grid-cols-2">
				<Checked problem={problems.name}>
					<TextInput label="Name" autoFocus={autoFocusName} invalid={problems.name !== undefined} value={draft.name} onChange={(e) => onEdit({ name: e.target.value })} />
				</Checked>
				<TextInput label="Notes" value={draft.notes} onChange={(e) => onEdit({ notes: e.target.value })} />
			</div>
			{camera && (
				<>
					<div className="grid items-end gap-3 @md:grid-cols-2">
						<CameraModelSearch label="Fill sensor from model" placeholder="Search model…" value={model} onValueChange={setModel} onPick={fillFrom} />
						<div className="flex">
							<Button variant="secondary" disabled={!reported} title={fillReason} onClick={() => reported && onEdit({ width: numberText(reported.width), height: numberText(reported.height), pixelSize: numberText(reported.pixelSize) })}>
								Fill from the device
							</Button>
						</div>
					</div>
					<div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
						<Checked problem={problems.width}>
							<TextInput label="Width" suffix="px" inputMode="numeric" placeholder={UNDECLARED} invalid={problems.width !== undefined} value={draft.width} onBlur={onLeaveSensor} onChange={(e) => onEdit({ width: e.target.value })} />
						</Checked>
						<Checked problem={problems.height}>
							<TextInput label="Height" suffix="px" inputMode="numeric" placeholder={UNDECLARED} invalid={problems.height !== undefined} value={draft.height} onBlur={onLeaveSensor} onChange={(e) => onEdit({ height: e.target.value })} />
						</Checked>
						<Checked problem={problems.pixelSize}>
							<TextInput label="Pixel size" suffix="µm" inputMode="decimal" placeholder={UNDECLARED} invalid={problems.pixelSize !== undefined} value={draft.pixelSize} onBlur={onLeaveSensor} onChange={(e) => onEdit({ pixelSize: e.target.value })} />
						</Checked>
						<Checked problem={problems.bits}>
							<TextInput label="Bit depth" suffix="bits" inputMode="numeric" placeholder={UNDECLARED} invalid={problems.bits !== undefined} value={draft.bits} onBlur={onLeaveSensor} onChange={(e) => onEdit({ bits: e.target.value })} />
						</Checked>
						<Select label="CFA pattern" options={CFA_OPTIONS} value={draft.cfa} format={(cfa) => (cfa !== MONO ? cfa : sizeBlank ? UNDECLARED : 'Mono')} onChange={(cfa) => onEdit({ cfa })} />
					</div>
					{picked && <Notice warning>AstroBin gives no CFA pattern: a color sensor keeps the one chosen, or {DEFAULT_COLOR_CFA} when it was mono. Check it.</Notice>}
					<Notice>Sizes are unbinned. A declared sensor completes the field of view where the device reports none, and stands for it while it is disconnected.</Notice>
				</>
			)}
			{mount && <MountLimitsFields draft={draft} onEdit={onEdit} problems={problems} onLeave={onLeaveSensor} checked={(problem, field) => <Checked problem={problem}>{field}</Checked>} meridianSkipped={meridianSkipped} />}
			{dome && <EnclosureFields draft={draft} onEdit={onEdit} />}
		</>
	)
}

// Returns the sensor a camera device of the watched connection reports, followed live, or undefined for another kind of
// device, or one that reports none.
function useReportedSensor(device: DeviceSummary | undefined) {
	const control = useSnapshot(controlRuntime)
	return device?.type === 'camera' ? reportedSensor(watchedDeviceState(control, 'camera', device)?.sensor) : undefined
}

// Returns why the limit past the meridian is not judged for a mount device of the watched connection, followed live, or
// undefined for another kind of device, or one for which it is judged.
function useMeridianSkipped(device: DeviceSummary | undefined) {
	const control = useSnapshot(controlRuntime)
	return device?.type === 'mount' ? pastMeridianSkipped(device.name, watchedDeviceState(control, 'mount', device)) : undefined
}

// Returns why the sensor of an equipment cannot be filled from its device: none is it now, it is not connected, or it
// reports no sensor; undefined once it reports one.
function fillReasonOf(device: DeviceSummary | undefined, reported: EquipmentSensor | undefined) {
	if (reported) return undefined
	if (!device) return 'No device of the connection is this equipment now'
	return device.connected ? `${device.name} reports no sensor` : `Connect ${device.name} in Devices to read its sensor`
}

interface NewEquipmentProps {
	// Devices of the watched connection linked to no equipment, the ones it may be linked to; never empty.
	readonly devices: readonly DeviceSummary[]
	// Physical device chosen first; else the first device with a suggestion, else the first device.
	readonly initial?: PhysicalDevice
	// Active profile, which uses the equipment created.
	readonly profileId: string
	// Called when the form is cancelled.
	readonly onCancel: () => void
	// Called with the equipment the device was linked to.
	readonly onDone: (id: string) => void
	// Reports whether the form holds anything typed; a stable function.
	readonly onDirtyChange: (dirty: boolean) => void
}

// Form of a new equipment: the device it is linked to, then its fields, named after the device until a name is typed.
// When the server suggests the absent equipment the device most likely is, linking it there comes first, as the primary
// action, since it keeps what was recorded against it; creating a new equipment stays possible below.
function NewEquipment({ devices, initial, profileId, onCancel, onDone, onDirtyChange }: NewEquipmentProps) {
	const { equipment, devices: resolutions } = useSnapshot(inventoryState)
	const suggestionOf = (device: DeviceSummary) => equipmentOf(equipment, deviceResolution({ devices: resolutions }, device)?.suggestion)
	const first = devices.find((d) => d.connectionId === initial?.connectionId && d.hardwareId === initial.hardwareId) ?? devices.find((d) => suggestionOf(d) !== undefined) ?? devices[0]
	const [chosen, setChosen] = useState(first.id)
	const [draft, setDraft] = useState(() => emptyDraft(first.name))
	const [named, setNamed] = useState(false)
	const [busy, setBusy] = useState<'create' | 'link'>()
	const [failure, setFailure] = useState<string>()
	const [sensorLeft, setSensorLeft] = useState(false)
	const ref = useShown<HTMLElement>()
	const device = devices.find((d) => d.id === chosen) ?? devices[0]
	const camera = device.type === 'camera'
	const reported = useReportedSensor(device)
	const suggestion = suggestionOf(device)
	const { fields, problems } = checkDraft(equipment, NEW_ID, draft, camera)
	useDirty(named || draft.notes.trim() !== '' || (camera && !sensorBlank(draft)), onDirtyChange)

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
	async function run(kind: 'create' | 'link', request: () => Promise<{ readonly equipmentId: string } | { readonly error: string }>) {
		setBusy(kind)
		const outcome = await request()
		setBusy(undefined)
		if ('error' in outcome) setFailure(outcome.error)
		else onDone(outcome.equipmentId)
	}

	// Links the device to the suggested equipment.
	function linkSuggestion(id: string) {
		void run('link', async () => {
			const refused = await bindEquipment(id, device, profileId)
			return refused === undefined ? { equipmentId: id } : { error: refused }
		})
	}

	return (
		<section ref={ref} tabIndex={-1} className="@container flex flex-col gap-3 outline-none px-1">
			<header className="flex items-center gap-2">
				<h3 className="m-0 min-w-0 flex-1 truncate text-sm leading-5 font-medium text-ink-100">New equipment</h3>
				<IconButton icon="close" label="Cancel" disabled={busy !== undefined} onClick={onCancel} className="-my-1.5 -mr-2" />
			</header>
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault()
					if (fields) void run('create', () => createEquipment(device, profileId, { name: fields.name, notes: fields.notes, sensor: fields.sensor }))
				}}
			>
				<Select label="Device" options={devices.map((d) => d.id)} value={device.id} format={(id) => deviceLabel(devices, id, suggestionOf)} onChange={choose} disabled={busy !== undefined} />
				{suggestion && (
					<div className="flex flex-col gap-2 rounded-md border border-line-100 bg-base-100 px-3 py-2">
						<p className="m-0 text-sm leading-5 text-ink-200">{`Most likely ${suggestion.name}, last seen under the same name. Linking to it keeps everything recorded against it; a new equipment starts with nothing.`}</p>
						<div className="flex">
							<Button disabled={busy !== undefined} onClick={() => linkSuggestion(suggestion.id)}>
								{busy === 'link' ? 'Linking…' : `Link to ${suggestion.name}`}
							</Button>
						</div>
					</div>
				)}
				{suggestion && <SectionHeading>Or create a new equipment</SectionHeading>}
				<DraftFields draft={draft} onEdit={edit} problems={sensorLeft ? problems : { name: problems.name }} onLeaveSensor={() => setSensorLeft(true)} camera={camera} reported={reported} fillReason={fillReasonOf(device, reported)} autoFocusName={!suggestion} />
				<Actions>
					<Button type="submit" variant={suggestion ? 'secondary' : 'primary'} disabled={busy !== undefined || fields === undefined} title={firstProblem(problems)}>
						{busy === 'create' ? 'Creating…' : suggestion ? 'Create new equipment' : 'Create'}
					</Button>
					<Button variant="secondary" disabled={busy !== undefined} onClick={onCancel}>
						Cancel
					</Button>
				</Actions>
				{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
			</form>
		</section>
	)
}

// Returns the label of a device of a list in the device select: its name and kind, and the equipment it most likely is,
// or its id when the list lacks it.
function deviceLabel(devices: readonly DeviceSummary[], id: string, suggestionOf: (device: DeviceSummary) => Pick<Equipment, 'name'> | undefined) {
	const device = devices.find((d) => d.id === id)
	if (!device) return id
	const suggestion = suggestionOf(device)
	return `${device.name} · ${KIND_LABELS[device.type]}${suggestion ? ` · likely ${suggestion.name}` : ''}`
}

// Part of the editor a request belongs to, whose refusal is shown there.
type EditorScope = 'save' | 'profile' | 'merge' | 'delete'

interface EquipmentEditorProps {
	// Equipment edited.
	readonly record: Equipment
	// Resolution of the device of an open connection that is it now; undefined while it is absent.
	readonly resolution?: DeviceResolution
	// Whether a device was linked to it in this tab just before, which points to the Devices tab to assign it.
	readonly created: boolean
	// Closes the editor.
	readonly onClose: () => void
	// Called once it was merged or deleted.
	readonly onClosed: () => void
	// Reports whether the editor holds changes not saved; a stable function.
	readonly onDirtyChange: (dirty: boolean) => void
	// Shows the Devices tab.
	readonly onShowDevices: () => void
}

// Editor of one equipment: its fields, saved together; the identities linked to it, each unlinked alone, and the device
// of the connection to link while it is absent; what the Calibration Library records against it; whether the active
// profile lists it; and, apart, its merge and deletion. Each refusal is shown with the part that asked.
function EquipmentEditor({ record, resolution, created, onClose, onClosed, onDirtyChange, onShowDevices }: EquipmentEditorProps) {
	const { equipment } = useSnapshot(inventoryState)
	const { devices } = useSnapshot(deviceState)
	const profiles = useSnapshot(profileState)
	const profile = activeProfile(profiles)
	const { summary } = useSnapshot(calibrationLibraryRuntime)
	const [taken, setEditor] = useState(() => editorDraft(record))
	const editor = followRecord(taken, record)
	if (editor !== taken) setEditor(editor)
	const { draft } = editor
	const [busy, setBusy] = useState<EditorScope>()
	const [failure, setFailure] = useState<{ readonly scope: EditorScope; readonly text: string }>()
	// Whether the last save succeeded and nothing was edited since.
	const [saved, setSaved] = useState(false)
	const [sensorLeft, setSensorLeft] = useState(false)
	const [into, setInto] = useState(NONE)
	const ref = useShown<HTMLElement>()
	const present = resolution !== undefined
	const camera = record.kind === 'camera'
	const mount = record.kind === 'mount'
	const dome = record.kind === 'dome'
	const kind = KIND_LABELS[record.kind].toLowerCase()
	const { fields, problems } = checkDraft(equipment, record.id, draft, camera, mount, dome)
	const dirty = !sameDraft(draft, draftOf(record))
	useDirty(dirty, onDirtyChange)
	const usage = summary?.cameras.find((entry) => entry.cameraId === record.id)
	const frames = usage?.frames ?? 0
	const masters = usage?.masters ?? 0
	const used = frames > 0 || masters > 0
	const runtimeDevice = resolution && devices.find((d) => d.connectionId === resolution.connectionId && d.hardwareId === resolution.hardwareId && d.type === record.kind)
	const uses = record.profiles.includes(profile.id)
	// Whether the equipment setup of the active profile assigns it, which keeps the profile using it.
	const assigned = Object.values(profile.equipment).some((assignment) => assignment?.equipmentId === record.id)
	// Roles of every profile it is assigned to, as "Profile · Role".
	const roles = equipmentAssignments(profiles.profiles, record.id).map((entry) => `${entry.profile} · ${roleDefinition(entry.role).label}`)
	const reported = useReportedSensor(runtimeDevice)
	const meridianSkipped = useMeridianSkipped(runtimeDevice)
	const merges = inventoryOrder(equipment.filter((entry) => entry.id !== record.id && entry.kind === record.kind))
	const target = equipmentOf(merges, into)?.name ?? 'the equipment chosen'

	// Changes fields of the draft.
	function edit(patch: Partial<Draft>) {
		setSaved(false)
		setEditor({ ...editor, draft: { ...draft, ...patch } })
	}

	// Runs a request of a part of the editor, showing its refusal there; done runs once it succeeded.
	async function run(scope: EditorScope, request: () => Promise<string | undefined>, done?: () => void) {
		setBusy(scope)
		const refused = await request()
		setBusy(undefined)
		setFailure(refused ? { scope, text: refused } : undefined)
		if (!refused) done?.()
	}

	// Refusal of a part of the editor, shown there.
	function refusal(scope: EditorScope) {
		return failure?.scope === scope && <p className="m-0 text-sm leading-5 text-danger">{failure.text}</p>
	}

	return (
		<section ref={ref} tabIndex={-1} className="@container flex flex-col gap-4 outline-none">
			<header className="flex flex-wrap items-center gap-2">
				<Icon name={record.kind} className="text-ink-300" />
				<h3 className="m-0 min-w-0 flex-1 truncate text-sm leading-5 font-medium text-ink-100">{record.name}</h3>
				<StatusBadge tone={present ? 'success' : 'muted'} label={present ? 'Present' : 'Absent'} title={present ? `${resolution.deviceName} is it now` : 'No device of an open connection is it now'} />
				{record.archived && <StatusBadge tone="muted" label="Archived" title="No longer offered in the Equipment Setup and the imports" />}
				<IconButton icon="close" label="Close" onClick={onClose} className="-my-1.5 -mr-2" />
			</header>
			{created && (
				<Notice>
					{assigned ? (
						`${record.name} is linked, and keeps its roles in this profile.`
					) : (
						<>
							{`${record.name} is linked. Assign it to a role in `}
							<LinkButton onClick={onShowDevices}>Devices</LinkButton>.
						</>
					)}
				</Notice>
			)}
			<form
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault()
					setSensorLeft(true)
					if (fields)
						void run(
							'save',
							() => saveEquipment(record.id, fields, editor.revision),
							() => {
								// The server saved it under the next revision.
								const next = draftOf(fields)
								setEditor({ draft: next, origin: next, revision: editor.revision + 1 })
								setSaved(true)
							},
						)
				}}
			>
				<DraftFields draft={draft} onEdit={edit} problems={sensorLeft ? problems : { name: problems.name }} onLeaveSensor={() => setSensorLeft(true)} camera={camera} mount={mount} dome={dome} reported={reported} fillReason={fillReasonOf(runtimeDevice, reported)} meridianSkipped={meridianSkipped} />
				<div className="flex flex-col gap-1">
					<Checkbox label="Archived" checked={draft.archived} onChange={(archived) => edit({ archived })} />
					<Notice>An archived equipment is no longer offered in the Equipment Setup and the imports; what refers to it keeps it.</Notice>
				</div>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<Button type="submit" disabled={busy !== undefined || !dirty || fields === undefined} title={firstProblem(problems) ?? (dirty ? undefined : 'No changes to save')}>
						{busy === 'save' ? 'Saving…' : 'Save'}
					</Button>
					<Button variant="secondary" disabled={!dirty || busy !== undefined} onClick={() => setEditor(editorDraft(record))}>
						Revert
					</Button>
					{saved && !dirty && <span className="text-xs leading-4 text-success">Saved</span>}
				</div>
				{refusal('save')}
			</form>
			<section className="flex flex-col gap-2">
				<SectionHeading>Linked devices</SectionHeading>
				{record.identities.length === 0 ? (
					<Notice>No device is linked to it.</Notice>
				) : (
					<ul className="m-0 flex list-none flex-col divide-y divide-line-100 rounded-md border border-line-100 p-0">
						{record.identities.map((identity) => (
							<LinkedIdentity key={identity.fingerprint} record={record} identity={identity} present={resolution?.fingerprint === identity.fingerprint} roles={roles} />
						))}
					</ul>
				)}
				{!present && <LinkDevice record={record} profileId={profile.id} kind={kind} />}
			</section>
			{camera && (
				<DataList>
					<DataRow label="Calibration Library">
						{frames} frames · {masters} masters
					</DataRow>
				</DataList>
			)}
			{camera && (
				<section className="flex flex-col gap-2">
					<SectionHeading>Sensor characterizations</SectionHeading>
					<SensorResultsList cameraId={record.id} />
				</section>
			)}
			<section className="flex flex-col gap-2">
				<SectionHeading>Profile</SectionHeading>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<p className="m-0 min-w-0 flex-[1_1_16rem] text-sm leading-5 text-ink-200">{uses ? `Listed in ${profile.name}.` : `Not listed in ${profile.name}.`}</p>
					{uses ? (
						<Button variant="secondary" disabled={busy !== undefined || assigned} title={assigned ? `An equipment setup of ${profile.name} assigns it` : undefined} onClick={() => void run('profile', () => removeEquipmentProfile(record.id, profile.id))}>
							{busy === 'profile' ? 'Removing…' : 'Remove from this profile'}
						</Button>
					) : (
						<Button variant="secondary" disabled={busy !== undefined} onClick={() => void run('profile', () => addEquipmentProfile(record.id, profile.id))}>
							{busy === 'profile' ? 'Adding…' : 'Add to this profile'}
						</Button>
					)}
				</div>
				<Notice>{assigned ? `An equipment setup of ${profile.name} assigns it, which keeps it listed there.` : 'Every profile can use it; this only sets where the Inventory lists it.'}</Notice>
				{refusal('profile')}
			</section>
			<section className="flex flex-col gap-3 border-t border-line-100 pt-4">
				<SectionHeading>Merge or delete</SectionHeading>
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-end gap-2">
						<Select
							label="Merge into"
							className="min-w-0 flex-[1_1_14rem]"
							options={[NONE, ...merges.map((entry) => entry.id)]}
							value={into}
							format={(id) => (id === NONE ? (merges.length === 0 ? `No other ${kind}` : `Choose a ${kind}…`) : (equipmentOf(merges, id)?.name ?? id))}
							onChange={setInto}
							disabled={busy !== undefined || merges.length === 0}
						/>
						<ConfirmButton
							disabled={busy !== undefined || into === NONE}
							tooltip={merges.length === 0 ? `No other ${kind} in the inventory to merge into` : into === NONE ? `Choose the ${kind} to merge into` : undefined}
							title={`Merge ${record.name} into ${target}?`}
							message={`${record.name} is deleted. Its linked devices${camera ? `, its ${frames} calibration frames and ${masters} masters,` : ''} and everything else recorded against it move to ${target}. Where both hold a setting, the one of ${target} is kept. This cannot be undone.`}
							confirmLabel="Merge"
							onConfirm={() => void run('merge', () => mergeEquipment(record.id, into), onClosed)}
						>
							{busy === 'merge' ? 'Merging…' : 'Merge'}
						</ConfirmButton>
					</div>
					<Notice>{merges.length === 0 ? `No other ${kind} is in the inventory to merge into.` : `For two equipment that are the same device: ${record.name} moves into the one chosen and is deleted.`}</Notice>
					{refusal('merge')}
				</div>
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
						<ConfirmButton
							destructive
							disabled={busy !== undefined || used}
							tooltip={used ? 'Calibration frames or masters are recorded against it; archive it instead' : undefined}
							title={`Delete ${record.name}?`}
							message={`${roles.length > 0 ? `It is taken off ${listText(roles)}. ` : ''}Its forms and learned values are deleted with it, and the frames captured with it will name no equipment. A device that is it now resolves to none. This cannot be undone.`}
							confirmLabel="Delete"
							onConfirm={() => void run('delete', () => removeEquipment(record.id), onClosed)}
						>
							{busy === 'delete' ? 'Deleting…' : 'Delete'}
						</ConfirmButton>
						{used && <Notice>Calibration frames or masters are recorded against it: archive it instead.</Notice>}
					</div>
					{refusal('delete')}
				</div>
			</section>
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
	// Roles of every profile the equipment is assigned to, as "Profile · Role".
	readonly roles: readonly string[]
}

// Identity linked to an equipment: the device name it was last seen with, how it is reached (the saved connection of an
// INDI device, which names it), whether it is present now, and its Unlink.
function LinkedIdentity({ record, identity, present, roles }: LinkedIdentityProps) {
	const { connections } = useSnapshot(connectionState)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const reach = identity.protocol === 'INDI' ? `INDI · ${connections.find((c) => c.id === identity.savedConnectionId)?.name ?? 'Deleted connection'}` : identity.protocol === 'ALPACA' ? 'Alpaca' : 'Simulator'
	const kept = roles.length > 0 && present ? ` ${listText(roles)} keep ${record.name}, with no device until one is linked to it again.` : ''

	return (
		<li className="flex flex-col gap-1 px-3 py-2">
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-0 flex-1">
					<p className="m-0 truncate text-sm leading-5 text-ink-100">{identity.deviceName}</p>
					<p className="m-0 text-xs leading-4 text-ink-300">{`${reach} · ${present ? 'Present' : `seen ${formatAge(identity.lastSeenAt, Date.now())}`}`}</p>
				</div>
				<ConfirmButton
					title={`Unlink ${identity.deviceName}?`}
					message={`${identity.deviceName} is no longer ${record.name}, and must be linked again before it can be assigned. What was recorded against ${record.name} stays there.${kept}`}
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
					{busy ? 'Unlinking…' : 'Unlink'}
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
	// Kind of the equipment in words, lowercase.
	readonly kind: string
}

// Choice of which unlinked device of the connection of the profile is an absent equipment, as after a rename or a move to
// another connection, the one the server suggests preselected: the device chosen takes the equipment, with everything
// recorded against it. While no such device is there, it says when one can be linked.
function LinkDevice({ record, profileId, kind }: LinkDeviceProps) {
	const { devices: resolutions } = useSnapshot(inventoryState)
	const { devices } = useSnapshot(deviceState)
	const unlinked = unlinkedDevices(devices, { devices: resolutions }).filter((d) => d.type === record.kind)
	const suggested = unlinked.find((d) => deviceResolution({ devices: resolutions }, d)?.suggestion === record.id)
	const [chosen, setChosen] = useState(suggested?.id ?? NONE)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<string>()
	const device = unlinked.find((d) => d.id === chosen)

	if (unlinked.length === 0) return <Notice>{`A renamed or moved device of ${record.name} can be linked here once it is on the connection of this profile, as a ${kind} linked to no equipment.`}</Notice>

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
					className="min-w-0 flex-[1_1_14rem]"
					options={[NONE, ...unlinked.map((d) => d.id)]}
					value={chosen}
					format={(value) => (value === NONE ? 'Choose a device…' : `${unlinked.find((d) => d.id === value)?.name ?? value}${value === suggested?.id ? ' (suggested)' : ''}`)}
					onChange={setChosen}
					disabled={busy}
				/>
				<Button variant="secondary" disabled={!device || busy} title={device ? undefined : 'Choose a device first'} onClick={() => void link()}>
					{busy ? 'Linking…' : `This is ${record.name}`}
				</Button>
			</div>
			{failure && <p className="m-0 text-sm leading-5 text-danger">{failure}</p>}
		</div>
	)
}
