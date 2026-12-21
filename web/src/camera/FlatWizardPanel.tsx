import type { CaptureSnoop, DeviceSummary, FlatWizardFilter, FlatWizardSessionSummary, WheelState } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { EquipmentItem, EquipmentList } from '../equipment-control/EquipmentList'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { setupDarkSlot } from '../equipment/darkfilter'
import { DarkFilterGuard } from '../equipment/DarkFilterGuard'
import { EquipmentNotice, useEquipmentWarning } from '../equipment/EquipmentNotice'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import { setupFocusOffsets } from '../equipment/focusoffsets'
import { type RoleDevice, useRoleDevice } from '../equipment/useEquipment'
import { FileExplorerModal } from '../files/FileExplorerModal'
import { formatExposureTime, formatSentence, MISSING } from '../format'
import { effectiveFocalLength } from '../framing/geometry'
import { cameraTabKey } from '../images/cameratabs'
import { imagesState, selectImageTool } from '../images/images'
import { useActiveSite } from '../location/useLocation'
import { operationsState } from '../operations'
import { activeProfile, exposureSettings, flatWizardSettings, profileState, setDarkLibraryWizardSettings, setFlatWizardSettings } from '../profile/profile'
import { type CameraIdentity, DEFAULT_FLAT_WIZARD_EFFECTIVE_CLIP, DEFAULT_FLAT_WIZARD_FILTER, FLAT_WIZARD_MAXIMUM_COUNT, FLAT_WIZARD_MAXIMUM_EXPOSURE, FLAT_WIZARD_MAXIMUM_FILTERS, FLAT_WIZARD_MAXIMUM_REJECTIONS, FLAT_WIZARD_MAXIMUM_TRIALS, type FlatWizardSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { type PanelAction, panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { PanelGroupHeading, PanelState, type PanelStateTone } from '../shell/PanelAnatomy'
import { navigate, routeState } from '../shell/route'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { IconButton } from '../ui/IconButton'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { CameraAcquisitionSection } from './CameraAcquisitionSection'
import { cameraKey } from './capture'
import {
	continueFlatWizard,
	darkFlatGroups,
	FLAT_WIZARD_DIAGNOSTIC_LABELS,
	FLAT_WIZARD_FILTER_STATE_LABELS,
	FLAT_WIZARD_SEARCH_LABELS,
	FLAT_WIZARD_SEARCHES,
	FLAT_WIZARD_PLANE_LABELS,
	FLAT_WIZARD_STABILITY_FRAMES,
	FLAT_WIZARD_STATE_LABELS,
	FLAT_WIZARD_VERDICT_LABELS,
	flatWizardBlocker,
	flatWizardFilterName,
	flatWizardFilterProblems,
	flatWizardPreflight,
	flatWizardRequest,
	flatWizardResultNotes,
	flatWizardRunning,
	flatWizardRuntime,
	flatWizardShowsStep,
	flatWizardStepText,
	flatTargetAdu,
	flatTargetPercent,
	flatTargetSuffix,
	formatFlatTargetRange,
	startFlatWizard,
	stopFlatWizard,
} from './flatwizard'
import { FrameProgress } from './FrameProgress'
import { GroupDisclosure } from './GroupDisclosure'
import { MatchedFlatsSection } from './MatchedFlatsSection'
import { TrainedFlatsSection } from './TrainedFlatsSection'

// Contextual panel sections of Flat Wizard, a camera operation of the Capture camera tabs, in the order of every
// operation panel (PanelAnatomy). The state of the session in one line; then Run: the exposure in flight, the manual
// step it waits for with Continue, the readings of the filter in progress, and, while no session runs, the one sentence
// of what Start will move and ask for, or why it cannot start. Start and Stop share one place among the actions of the
// panel header, followed, once a session saved flats, by what comes next (matching dark-flats, the Calibration Library).
// The results of each filter follow, then what changes at every use: the filter groups as one-line rows that expand for
// editing (slot or name, frame count, exposure bounds, ADU target, panel brightness), and the flats matched to the
// lights already taken. Then, under Settings and collapsed with their summaries, what is set once: the output (directory
// and masters), the limits of the search, the trained values, the camera settings, and, last, the equipment it uses (the
// tab's camera, and the filter wheel, flat panel, and cover of the setup when the camera has a role, else manual filters
// and light and an untouched cover). Frames take the camera settings of Camera
// Acquisition, but never its exposure time, which the wizard searches. Levels are the camera's original digital numbers
// (DN), never the stretched view. The form is the camera's, kept in the profile, and shows the values applied while a
// session runs; the session is the server's, shown here whichever tab started it, and keeps running when the panel
// unmounts. A manual step is confirmed only by its Continue button.

// Camera a Flat Wizard panel acquires with, the devices of its setup, and the forms it edits.
export interface FlatWizardTarget {
	// Camera, when present on the watched connection.
	readonly device?: DeviceSummary
	// Whether the camera can take frames now, and why not.
	readonly availability: RoleAvailability
	// Filter wheel of the setup and its state; absent for a camera without a role.
	readonly wheel?: RoleDevice
	// Flat panel of the setup and its state; absent for a camera without a role.
	readonly flatPanel?: RoleDevice
	// Dust cover of the setup and its state; absent for a camera without a role.
	readonly cover?: RoleDevice
	// Camera whose forms are edited; absent when the profile has no saved connection, so the defaults are shown and
	// nothing is kept.
	readonly settings?: CameraIdentity
	// Devices snooped into the frame headers.
	readonly snoop: CaptureSnoop
	// Whether the camera is the Main Camera of the setup, whose flats record the focal length of the main telescope.
	readonly main?: boolean
}

// Flat Wizard panel sections of a camera.
export function FlatWizardSections({ device, availability, wheel, flatPanel, cover, settings: identity, snoop, main = false }: FlatWizardTarget) {
	// Site the frames are taken at, whose zone names the dates and times of their files.
	const site = useActiveSite()
	const profiles = useSnapshot(profileState)
	const runtime = useSnapshot(flatWizardRuntime)
	const operations = useSnapshot(operationsState)
	const control = useSnapshot(controlRuntime)
	const rotator = useRoleDevice('ROTATOR')
	const [choosingDirectory, setChoosingDirectory] = useState(false)
	// Filter group expanded for editing, by index; the others show as one-line rows.
	const [expanded, setExpanded] = useState<number>()
	const equipmentWarning = useEquipmentWarning(device)
	const profile = activeProfile(profiles)
	const settings = flatWizardSettings(profile.settings, identity)
	const exposure = exposureSettings(profile.settings, identity)
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = flatWizardRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const locked = running || pending
	// While running, the form shows the values the session applied.
	const shown: Readonly<FlatWizardSettings> = running && session ? appliedSettings(session) : settings
	// A wheel or a panel is used when the setup assigns one; an unassigned one makes that step manual.
	const wheelAssigned = wheel !== undefined && wheel.status !== 'notSelected'
	const panelAssigned = flatPanel !== undefined && flatPanel.status !== 'notSelected'
	const wheelAvailability = wheelAssigned ? roleAvailability('FILTER_WHEEL', wheel, operations) : undefined
	const panelAvailability = panelAssigned ? roleAvailability('FLAT_PANEL', flatPanel, operations) : undefined
	const coverAssigned = cover !== undefined && cover.status !== 'notSelected'
	const coverState = coverAssigned ? watchedDeviceState(control, 'cover', cover.device) : undefined
	const coverAvailability = coverAssigned ? roleAvailability('COVER', cover, operations, coverState && !coverState.canPark ? 'The cover cannot be opened and closed.' : undefined) : undefined
	const wheelState = wheelAssigned ? watchedDeviceState(control, 'wheel', wheel.device) : undefined
	// Focus offsets of the setup applied with each filter change, holding the setup's Focuser.
	const focus = wheelAssigned && wheel.device && wheelState?.connected ? setupFocusOffsets(profile, wheelState) : undefined
	// Dark filter of the setup, which is never a flat filter.
	const dark = wheelAssigned ? setupDarkSlot(profile, wheelState?.connected && wheelState.count > 0 ? wheelState : undefined) : undefined
	const blocker = running ? undefined : flatWizardBlocker(availability, wheelAvailability, panelAvailability, settings, wheelState, coverAvailability, dark)
	const panelState = panelAssigned ? watchedDeviceState(control, 'flatPanel', flatPanel.device) : undefined
	const capabilities = watchedDeviceState(control, 'camera', device)
	// Slot names of the wheel the filters are named by; absent without a wheel, when the typed names are used.
	const wheelNames = wheelAssigned ? (wheelState?.names ?? []) : undefined
	const filterNames = shown.filters.map((filter) => flatWizardFilterName(wheelNames, filter.slot, filter.name))
	const frames = shown.filters.reduce((total, filter) => total + filter.count, 0)
	const startBlocker = blocker ?? (equipmentWarning === undefined ? undefined : `${equipmentWarning}.`)
	// After a session saved flats, its follow-ups follow Start.
	const followUp = session !== undefined && !running && session.filters.some((run) => run.accepted > 0)
	// What Start moves and asks for, said in the session.
	const preflight = flatWizardPreflight({ wheel: wheelAssigned ? wheel.device?.name : undefined, panel: panelAssigned ? flatPanel.device?.name : undefined, cover: coverAssigned ? cover.device?.name : undefined }, filterNames, frames)
	const equipment = [wheelAssigned && 'Wheel', panelAssigned && 'Panel', coverAssigned && 'Cover'].filter((name) => name !== false)

	// Updates fields of the camera's Flat Wizard form.
	function update(patch: Partial<FlatWizardSettings>) {
		setFlatWizardSettings(profileState, identity, patch)
	}

	// Fills the Dark Library Wizard with the exposures these flats took, for the operator to review. Moves nothing.
	function prepareDarkFlats() {
		if (!device || !session) return
		const groups = darkFlatGroups(session)
		setDarkLibraryWizardSettings(profileState, identity, { purpose: 'darkFlat', groups })
		selectImageTool(imagesState, cameraTabKey(device.connectionId, device.id), 'dark-library-wizard')
	}

	// Updates fields of one filter group.
	function updateFilter(index: number, patch: Partial<FlatWizardFilter>) {
		update({ filters: settings.filters.map((filter, i) => (i === index ? { ...filter, ...patch } : filter)) })
	}

	// Removes one filter group and collapses the rows, since the indexes after it shift.
	function removeFilter(index: number) {
		update({ filters: settings.filters.filter((_, i) => i !== index) })
		setExpanded(undefined)
	}

	// Appends a filter group after the last one and expands it for editing.
	function addFilter() {
		update({ filters: [...settings.filters, nextFilter(settings.filters, wheelState?.count, dark)] })
		setExpanded(settings.filters.length)
	}

	// Focal length the flats record, that of the main telescope for the Main Camera, as its lights do.
	const focalLength = main ? effectiveFocalLength(profile.settings.mainTelescope) : undefined

	// Wheel, panel, cover, focus offsets, and optics of the setup the sessions use.
	const devices = {
		...(wheelAssigned && wheel.device && { wheel: { connectionId: wheel.device.connectionId, deviceId: wheel.device.id } }),
		...(focus && { focus }),
		...(focalLength !== undefined && { focalLength }),
		...(panelAssigned && flatPanel.device && { panel: { connectionId: flatPanel.device.connectionId, deviceId: flatPanel.device.id } }),
		...(coverAssigned && cover.device && { cover: { connectionId: cover.device.connectionId, deviceId: cover.device.id } }),
	}

	function start() {
		if (!device) return
		void startFlatWizard(flatWizardRuntime, device.connectionId, device.id, flatWizardRequest(settings, exposure, devices, snoop, capabilities, site?.timeZone))
	}

	const actions: PanelAction[] =
		running && session
			? [
					session.state === 'stopping'
						? { id: 'run', icon: 'stop', label: 'Stopping', primary: true, disabled: true }
						: { id: 'run', icon: 'stop', label: 'Stop (the exposure in flight is lost, and the frames already saved stay)', primary: true, disabled: pending, onClick: () => void stopFlatWizard(flatWizardRuntime, session) },
				]
			: [
					{ id: 'run', icon: 'play', label: session ? 'Start Again' : 'Start', primary: true, disabled: startBlocker !== undefined || pending || device === undefined, reason: startBlocker && panelActionReason(startBlocker), onClick: start },
					...(followUp
						? [
								{ id: 'darkFlats', icon: 'darkLibrary', label: 'Prepare Matching Dark Flats (fills the Dark Library Wizard with the exposures of these flats; nothing moves until it is started)', onClick: prepareDarkFlats } as const,
								{ id: 'calibrationLibrary', icon: 'archive', label: 'Open Calibration Library', onClick: () => navigate(routeState, { workspace: 'darkroom', tool: 'calibration-library' }) } as const,
							]
						: []),
				]

	// Filter in progress of the running session, whose saved frames the state line counts.
	const current = running && session ? (session.filters[session.filter] as FlatWizardSessionSummary['filters'][number] | undefined) : undefined
	// State of the session in one line: its step and the flats saved of the filter in progress while it runs, why it
	// cannot start, or how the last one ended.
	const state: { readonly tone: PanelStateTone; readonly text: string } =
		running && session
			? { tone: 'running', text: current ? `${FLAT_WIZARD_STATE_LABELS[session.state]} · ${current.name}, ${current.accepted} of ${current.required}` : FLAT_WIZARD_STATE_LABELS[session.state] }
			: startBlocker
				? { tone: 'blocked', text: `Not ready: ${startBlocker}` }
				: session
					? { tone: session.state === 'failed' ? 'failed' : session.state === 'completed' ? 'done' : 'idle', text: `Idle · last run: ${FLAT_WIZARD_STATE_LABELS[session.state]}` }
					: { tone: 'idle', text: 'Idle' }

	return (
		<>
			<PanelState tone={state.tone}>{state.text}</PanelState>
			<CollapsibleSection id="images.flat-wizard.session" title="Run" summary={session && FLAT_WIZARD_STATE_LABELS[session.state]}>
				{session && <SessionState session={session} />}
				<PanelActions actions={actions} />
				{running && session?.pending && (
					<Actions>
						<Button disabled={pending} onClick={() => void continueFlatWizard(flatWizardRuntime, session, session.pending!.stepId)}>
							Continue
						</Button>
					</Actions>
				)}
				{!running && (blocker ? <Notice>{blocker}</Notice> : equipmentWarning === undefined && <Notice>{preflight}</Notice>)}
				{!running && <DarkFilterGuard wheel={wheel} />}
				{!running && <EquipmentNotice device={device} lead="Frames will be recorded against" />}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				{session && <SessionReadings session={session} />}
			</CollapsibleSection>
			{session && <Results session={session} />}
			<CollapsibleSection id="images.flat-wizard.filters" title="Filters" summary={`${shown.filters.length} ${shown.filters.length === 1 ? 'filter' : 'filters'} · ${frames} frames`}>
				<div className="flex flex-col">
					{shown.filters.map((filter, index) => (
						<FilterRow
							key={index}
							index={index}
							filter={filter}
							name={filterNames[index]}
							wheel={wheelState}
							dark={dark}
							named={!wheelAssigned}
							brightness={panelAssigned ? (panelState?.intensity ?? { value: 0, min: 0, max: 0 }) : undefined}
							open={expanded === index}
							removable={shown.filters.length > 1}
							disabled={locked}
							onToggle={(open) => setExpanded(open ? index : undefined)}
							onChange={(patch) => updateFilter(index, patch)}
							onRemove={() => removeFilter(index)}
						/>
					))}
				</div>
				{shown.filters.length < FLAT_WIZARD_MAXIMUM_FILTERS && (
					<Button variant="secondary" className="self-start" disabled={locked} onClick={addFilter}>
						Add
					</Button>
				)}
			</CollapsibleSection>
			<MatchedFlatsSection
				device={device}
				settings={settings}
				wheelNames={wheelNames}
				equipment={devices}
				rotator={rotator.device && { connectionId: rotator.device.connectionId, deviceId: rotator.device.id }}
				snoop={snoop}
				blocker={running ? 'The Flat Wizard is running.' : panelAvailability && panelAvailability.status !== 'ready' ? panelAvailability.message : undefined}
			/>
			<PanelGroupHeading>Settings</PanelGroupHeading>
			<CollapsibleSection id="images.flat-wizard.output" title="Output" summary={`${shown.directory ?? 'Default directory'}${shown.generateMasters ? ' · masters' : ''}`} defaultOpen={false}>
				<div className="flex items-end gap-1">
					<TextInput label="Server directory" className="flex-1" placeholder="~/Nebulosa/captures" value={shown.directory ?? ''} disabled={locked} onChange={(e) => update({ directory: e.target.value.trim() || undefined })} />
					<IconButton icon="folder" label="Choose directory" className="size-11" disabled={locked} onClick={() => setChoosingDirectory(true)} />
				</div>
				<Notice>Accepted frames are saved in its flats/ folder; existing files are never replaced.</Notice>
				<Checkbox label="Generate masters after acquisition" checked={shown.generateMasters === true} disabled={locked} onChange={(generateMasters) => update({ generateMasters: generateMasters || undefined })} />
				{shown.generateMasters === true && <Notice>Each filter that completes becomes a master flat in the Calibration Library, corrected by the newest master dark-flat, or else the newest master bias, that matches its frames. Without one, its flats wait there for you.</Notice>}
			</CollapsibleSection>
			<CollapsibleSection id="images.flat-wizard.limits" title="Limits" summary={limitsSummary(shown)} defaultOpen={false}>
				<Checkbox label="Known effective clipping" checked={shown.effectiveClip !== undefined} disabled={locked} onChange={(known) => update({ effectiveClip: known ? DEFAULT_FLAT_WIZARD_EFFECTIVE_CLIP : undefined })} />
				{shown.effectiveClip !== undefined && <NumberInput label="Effective clipping" value={shown.effectiveClip} min={1} step={1} suffix="ADU" disabled={locked} onChange={(effectiveClip) => update({ effectiveClip })} />}
				<Notice>
					{shown.effectiveClip === undefined
						? 'Without the level at which the sensor saturates, a frame inside its target is accepted, but the absence of saturation is reported as unknown.'
						: 'Samples at or above this level are clipped; a clipped frame is rejected. Keep it a little below the highest value the camera writes, which can be under the 65535 ADU of the file format.'}
				</Notice>
				{panelAssigned && <NumberInput label="Settle time" value={shown.settleTime} min={0} max={600} step={0.5} suffix="s" disabled={locked} onChange={(settleTime) => update({ settleTime })} />}
				<div className="grid grid-cols-2 gap-2">
					<NumberInput label="Trial frames" value={shown.maximumTrials} min={1} max={FLAT_WIZARD_MAXIMUM_TRIALS} disabled={locked} onChange={(maximumTrials) => update({ maximumTrials })} />
					<NumberInput label="Rejections" value={shown.maximumRejections} min={0} max={FLAT_WIZARD_MAXIMUM_REJECTIONS} disabled={locked} onChange={(maximumRejections) => update({ maximumRejections })} />
				</div>
				<Notice>Trial frames search the exposure of each filter and are never saved; rejected frames are deleted. A filter fails beyond these limits.</Notice>
				<Checkbox label="Start at the trained values" checked={shown.useTrained !== false} disabled={locked} onChange={(useTrained) => update({ useTrained: useTrained ? undefined : false })} />
			</CollapsibleSection>
			<TrainedFlatsSection cameraId={identity?.equipmentId} used={shown.useTrained !== false} />
			<CameraAcquisitionSection
				id="images.flat-wizard.acquisition"
				device={device}
				exposure={running && session ? session.request.capture : exposure}
				capabilities={capabilities}
				defaultOpen={false}
				summary={`${exposure.binX}×${exposure.binY}`}
				description="Frames are FLAT frames taken with the camera settings of Camera Acquisition; the wizard searches their exposure. Levels are the original ADU of each file, not the stretched view."
			/>
			<CollapsibleSection id="images.flat-wizard.equipment" title="Equipment" summary={equipment.length > 0 ? equipment.join(' · ') : 'Manual'} defaultOpen={false}>
				<EquipmentList>
					<EquipmentItem kind="CAMERA" device={device} />
					<EquipmentItem kind="FILTER_WHEEL" device={wheel?.device} fallback={wheelAssigned ? 'Unavailable' : 'Manual'} />
					<EquipmentItem kind="FLAT_PANEL" device={flatPanel?.device} fallback={panelAssigned ? 'Unavailable' : 'Manual'} />
					<EquipmentItem kind="COVER" device={cover?.device} fallback={coverAssigned ? 'Unavailable' : 'Not used'} />
				</EquipmentList>
				{focus && (
					<DataList>
						<DataRow label="Focus offsets">Applied with each filter change</DataRow>
					</DataList>
				)}
				{!running && wheelAvailability && wheelAvailability.status !== 'ready' && <Notice>{wheelAvailability.message}</Notice>}
				{!running && panelAvailability && panelAvailability.status !== 'ready' && <Notice>{panelAvailability.message}</Notice>}
				{!running && coverAvailability && coverAvailability.status !== 'ready' && <Notice>{coverAvailability.message}</Notice>}
				{!running && (!wheelAssigned || !panelAssigned || !coverAssigned || coverAvailability?.status === 'unsupported') && wheel !== undefined && <EquipmentSetupButton />}
				{wheel === undefined && <Notice>Only the Main Camera of the equipment setup uses its filter wheel, flat panel, and cover: with this camera you change the filter and the light yourself, and the cover is left as it is.</Notice>}
			</CollapsibleSection>
			<FileExplorerModal
				open={choosingDirectory}
				mode="directory"
				title="Flat Directory"
				initialPath={settings.directory}
				onClose={() => setChoosingDirectory(false)}
				onChoose={(directory) => {
					setChoosingDirectory(false)
					update({ directory })
				}}
			/>
		</>
	)
}

// Returns the filter group a new row starts with: the settings of the last group at the next slot, wrapping around
// the slots of the wheel when known and passing over dark, the dark filter (0-based), or the default group when there is
// none. A typed name is not carried over.
function nextFilter(filters: readonly FlatWizardFilter[], slots: number | undefined, dark?: number): FlatWizardFilter {
	const last = filters.at(-1)
	if (!last) return DEFAULT_FLAT_WIZARD_FILTER
	const { name: _, ...settings } = last
	const next = (slot: number) => (slots !== undefined && slots > 0 ? (slot + 1) % slots : slot + 1)
	const slot = next(last.slot)
	return { ...settings, slot: slot === dark && slots !== undefined && slots > 1 ? next(slot) : slot }
}

// Returns the form values a session applied, to show while it runs.
function appliedSettings({ request }: Pick<FlatWizardSessionSummary, 'request'>): FlatWizardSettings {
	const { filters, settleTime, directory, effectiveClip, maximumTrials, maximumRejections, generateMasters, useTrained } = request
	return { filters: [...filters], settleTime, directory, effectiveClip, maximumTrials, maximumRejections, generateMasters, useTrained }
}

// Returns the one-line summary of the limits, short enough to fit beside the heading: the clipping level when known,
// and the frame limits.
function limitsSummary(settings: Readonly<FlatWizardSettings>) {
	return [...(settings.effectiveClip === undefined ? [] : [`${settings.effectiveClip} ADU`]), `${settings.maximumTrials} trials`, `${settings.maximumRejections} rejections`].join(' · ')
}

interface FilterRowProps {
	// Position of the group, from 0.
	readonly index: number
	// Group shown.
	readonly filter: Readonly<FlatWizardFilter>
	// Name the filter goes by, as the server will name it.
	readonly name: string
	// Slots and names the assigned wheel reports; absent without a wheel or while its state is unknown, when the slot
	// is typed as a number.
	readonly wheel?: Pick<WheelState, 'count' | 'names'>
	// Dark filter of the Equipment Setup, 0-based, which is not offered as a flat filter; absent when none is designated.
	readonly dark?: number
	// Whether the operator names the filter, since no wheel names it.
	readonly named: boolean
	// Brightness the assigned panel reports and its range, in driver units; absent without a panel. Setting the brightness
	// starts from the reported one, since the maximum would most likely saturate the shortest exposure.
	readonly brightness?: { readonly value: number; readonly min: number; readonly max: number }
	// Whether the row is expanded for editing.
	readonly open: boolean
	// Whether the group can be removed.
	readonly removable: boolean
	// Whether the form is locked.
	readonly disabled: boolean
	// Expands or collapses the row.
	readonly onToggle: (open: boolean) => void
	// Applies changed fields.
	readonly onChange: (patch: Partial<FlatWizardFilter>) => void
	// Removes the group.
	readonly onRemove: () => void
}

// One filter group: a row with its name, frame count, and target, or what to fix, that expands into its fields.
function FilterRow({ index, filter, name, wheel, dark, named, brightness, open, removable, disabled, onToggle, onChange, onRemove }: FilterRowProps) {
	// A slot beyond the wheel, or the dark filter, stays listed while the group holds it, so the form never shows another
	// slot than the one it holds.
	const slots = wheel
		? Array.from({ length: Math.max(wheel.count, filter.slot + 1) }, (_, slot) => slot)
				.filter((slot) => slot !== dark || slot === filter.slot)
				.map(String)
		: undefined
	const problems = flatWizardFilterProblems(filter)
	const invalid = problems.exposure !== undefined || problems.brightness !== undefined || problems.target !== undefined
	// A brightness search needs the panel; without one the form keeps the mode it holds, and the start says to assign one.
	const searchesBrightness = filter.search === 'brightness'
	const range = filter.brightnessRange ?? (brightness ? [Math.max(1, brightness.min), brightness.max] : [1, 255])

	return (
		<GroupDisclosure title={`${index + 1}. ${name}`} status={invalid ? 'Check the fields' : `${filter.count} ${filter.count === 1 ? 'frame' : 'frames'} · ${formatFlatTargetRange(filter.targetRange)}${searchesBrightness ? ' · brightness search' : ''}`} invalid={invalid} open={open} onToggle={onToggle}>
			{named && <TextInput label="Filter name" placeholder={`Filter ${filter.slot + 1}`} value={filter.name ?? ''} disabled={disabled} onChange={(e) => onChange({ name: e.target.value || undefined })} />}
			{slots ? (
				<Select label="Wheel slot" options={slots} value={String(filter.slot)} format={(value) => `${Number(value) + 1}: ${flatWizardFilterName(wheel?.names ?? [], Number(value))}`} disabled={disabled} onChange={(value) => onChange({ slot: Number(value) })} />
			) : (
				<NumberInput label="Filter slot" value={filter.slot + 1} min={1} disabled={disabled} onChange={(slot) => onChange({ slot: slot - 1 })} />
			)}
			<NumberInput label="Frames" value={filter.count} min={1} max={FLAT_WIZARD_MAXIMUM_COUNT} disabled={disabled} onChange={(count) => onChange({ count })} />
			{filter.count < FLAT_WIZARD_STABILITY_FRAMES && <Notice warning>{`With fewer than ${FLAT_WIZARD_STABILITY_FRAMES} frames, the flats are saved but their stability is not assessed.`}</Notice>}
			{(brightness !== undefined || searchesBrightness) && (
				<Select
					label="Search"
					options={FLAT_WIZARD_SEARCHES}
					value={filter.search ?? 'exposure'}
					format={(value) => FLAT_WIZARD_SEARCH_LABELS[value]}
					disabled={disabled}
					onChange={(search) => onChange(search === 'brightness' ? { search, exposure: filter.exposure ?? filter.initialExposure, brightnessRange: range } : { search: undefined })}
				/>
			)}
			{searchesBrightness ? (
				<>
					<NumberInput label="Exposure" value={filter.exposure ?? filter.initialExposure} min={0.001} max={FLAT_WIZARD_MAXIMUM_EXPOSURE} step={0.01} suffix="s" disabled={disabled} onChange={(exposure) => onChange({ exposure })} />
					<NumberInput label="Min brightness" value={range[0]} min={brightness ? Math.max(1, brightness.min) : 1} max={brightness && brightness.max > 0 ? brightness.max : undefined} disabled={disabled} onChange={(minimum) => onChange({ brightnessRange: [minimum, range[1]] })} />
					<NumberInput label="Max brightness" value={range[1]} min={1} max={brightness && brightness.max > 0 ? brightness.max : undefined} disabled={disabled} onChange={(maximum) => onChange({ brightnessRange: [range[0], maximum] })} />
					{problems.brightness && <Notice error>{formatSentence(problems.brightness)}</Notice>}
				</>
			) : (
				<>
					<NumberInput label="First exposure" value={filter.initialExposure} min={filter.minimumExposure} max={filter.maximumExposure} step={0.01} suffix="s" disabled={disabled} onChange={(initialExposure) => onChange({ initialExposure })} />
					<NumberInput label="Min exposure" value={filter.minimumExposure} min={0.001} max={FLAT_WIZARD_MAXIMUM_EXPOSURE} step={0.001} suffix="s" disabled={disabled} onChange={(minimumExposure) => onChange({ minimumExposure })} />
					<NumberInput label="Max exposure" value={filter.maximumExposure} min={0.001} max={FLAT_WIZARD_MAXIMUM_EXPOSURE} step={0.1} suffix="s" disabled={disabled} onChange={(maximumExposure) => onChange({ maximumExposure })} />
				</>
			)}
			{problems.exposure && <Notice error>{formatSentence(problems.exposure)}</Notice>}
			<NumberInput label="Target min" value={flatTargetPercent(filter.targetRange[0])} min={0} max={100} suffix={flatTargetSuffix(filter.targetRange[0])} disabled={disabled} onChange={(minimum) => onChange({ targetRange: [flatTargetAdu(minimum), filter.targetRange[1]] })} />
			<NumberInput label="Target max" value={flatTargetPercent(filter.targetRange[1])} min={0} max={100} suffix={flatTargetSuffix(filter.targetRange[1])} disabled={disabled} onChange={(maximum) => onChange({ targetRange: [filter.targetRange[0], flatTargetAdu(maximum)] })} />
			<Notice error={problems.target !== undefined}>{problems.target ?? 'Percent of the 16-bit range, on the brightest plane; the other planes, and a sensor that saturates lower, are left to the clipping check.'}</Notice>
			{brightness && (
				<>
					<Checkbox label={searchesBrightness ? 'Set the first brightness' : 'Set panel brightness'} checked={filter.brightness !== undefined} disabled={disabled} onChange={(set) => onChange({ brightness: set ? brightness.value : undefined })} />
					{filter.brightness !== undefined && (
						<NumberInput label={searchesBrightness ? 'First brightness' : 'Brightness'} value={filter.brightness} min={brightness.min} max={brightness.max > brightness.min ? brightness.max : undefined} disabled={disabled} onChange={(value) => onChange({ brightness: value })} />
					)}
				</>
			)}
			{removable && (
				<Button variant="secondary" className="self-start" disabled={disabled} onClick={onRemove}>
					Remove
				</Button>
			)}
		</GroupDisclosure>
	)
}

// What the running or last session adds to the state line of the panel: the exposure in flight, its failure, and the
// manual step it waits for, said as the instruction Continue confirms.
function SessionState({ session }: { readonly session: FlatWizardSessionSummary }) {
	const failed = session.state === 'failed'

	return (
		<>
			{session.state === 'exposing' && <FrameProgress exposure={session.exposure} />}
			{failed && session.error && <Notice error>{formatSentence(session.error)}</Notice>}
			{session.pending && <p className="m-0 text-sm leading-5 text-pretty text-ink-100">{flatWizardStepText(session.pending, session.filters, session.panel !== undefined)}</p>}
		</>
	)
}

// Readings of the filter in progress: its position, step, exposure, and accepted frames, and the latest frame with its
// levels while that frame belongs to it.
function SessionReadings({ session }: { readonly session: FlatWizardSessionSummary }) {
	const run = session.filters[session.filter] as FlatWizardSessionSummary['filters'][number] | undefined
	// The latest frame of an earlier filter says nothing about this one.
	const attempt = session.lastAttempt?.filter === session.filter ? session.lastAttempt : undefined
	const notes = attempt?.reasons.flatMap((reason) => FLAT_WIZARD_DIAGNOSTIC_LABELS[reason] ?? []) ?? []
	if (!run || !flatWizardRunning(session)) return null

	return (
		<>
			<DataList>
				<DataRow label="Filter">{`${run.name} (${session.filter + 1} of ${session.filters.length})`}</DataRow>
				{flatWizardShowsStep(session.state) && <DataRow label="Step">{FLAT_WIZARD_FILTER_STATE_LABELS[run.state]}</DataRow>}
				{run.exposure !== undefined ? <DataRow label="Exposure">{formatExposureTime(run.exposure)}</DataRow> : run.candidateExposure !== undefined && <DataRow label="Trying">{formatExposureTime(run.candidateExposure)}</DataRow>}
				{run.candidateBrightness !== undefined && <DataRow label="Trying brightness">{run.candidateBrightness}</DataRow>}
				{run.exposure !== undefined && run.brightness !== undefined && <DataRow label="Brightness">{run.brightness}</DataRow>}
				<DataRow label="Accepted">{`${run.accepted} of ${run.required}`}</DataRow>
				{attempt && <DataRow label="Last frame">{`${FLAT_WIZARD_VERDICT_LABELS[attempt.verdict]}, ${formatExposureTime(attempt.exposure)}`}</DataRow>}
				{attempt?.planes.map((plane) => (
					<DataRow key={plane.plane} label={FLAT_WIZARD_PLANE_LABELS[plane.plane]}>
						{plane.median === undefined ? MISSING : `${Math.round(plane.median)} ADU${plane.upperClipping === 'present' ? ', clipped' : ''}`}
					</DataRow>
				))}
			</DataList>
			{notes.length > 0 && <Notice>{notes.join(' ')}</Notice>}
			{session.previewError && <Notice>{session.previewError}</Notice>}
		</>
	)
}

// Outcome of every filter group: the exposure, the counts, the stability of the saved frames, the masters handed to the
// Calibration Library, and the cleanup. Masters are built in the Calibration Library, and dark-flats are a plan of the
// Dark Library Wizard the operator reviews and starts.
function Results({ session }: { readonly session: FlatWizardSessionSummary }) {
	const completed = session.filters.filter((run) => run.state === 'completed')
	const notes = flatWizardResultNotes(session.filters)

	return (
		<CollapsibleSection id="images.flat-wizard.results" title="Results" summary={`${completed.length} of ${session.filters.length} filters`}>
			<DataList>
				{session.filters.map((run, index) => (
					<DataRow key={index} label={run.name}>
						{run.state === 'pending'
							? FLAT_WIZARD_FILTER_STATE_LABELS.pending
							: `${run.accepted} of ${run.required} saved${run.rejected + run.inconclusive > 0 ? `, ${run.rejected + run.inconclusive} discarded` : ''}${run.exposure !== undefined ? ` at ${formatExposureTime(run.exposure)}` : ''}${run.brightness !== undefined && run.exposure !== undefined ? `, brightness ${run.brightness}` : ''}${run.trained ? (run.trained === 'used' ? ', trained' : ', searched again') : ''}`}
					</DataRow>
				))}
			</DataList>
			{notes.map((note) => (
				<Notice key={`${note.error}:${note.text}`} error={note.error}>{`${note.filters.join(', ')}: ${note.text}`}</Notice>
			))}
			{session.request.generateMasters && session.endedAt !== undefined && completed.length > 0 && <Notice>{`${completed.map((run) => run.name).join(', ')} went to the Calibration Library to become master flats.`}</Notice>}
			{session.cleanupWarning && <Notice error>{formatSentence(session.cleanupWarning)}</Notice>}
		</CollapsibleSection>
	)
}
