import type { CameraCapabilities, CaptureFrame, CaptureOutputMode, CaptureRequest, CaptureSession, CaptureSnoop, DeviceSummary } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { campaignAim, cameraCampaigns, campaignsState } from '../campaigns/campaigns'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { darkFilterRequest, darkFilterStatus, setupDarkFilter, setupDarkSlot } from '../equipment/darkfilter'
import { DarkFilterGuard } from '../equipment/DarkFilterGuard'
import { filterSlotName, sameFilterName } from '../equipment/filterslots'
import { setupFocusOffsets } from '../equipment/focusoffsets'
import { inventoryState } from '../equipment/inventory'
import type { RoleDevice } from '../equipment/useEquipment'
import { FileExplorerModal } from '../files/FileExplorerModal'
import { formatClockDuration, formatDuration, formatExposureTime, formatFixed, formatSentence, formatTemperature, formatZonedDateTime } from '../format'
import { effectiveFocalLength } from '../framing/geometry'
import { cameraTabKey, releaseCameraFrame } from '../images/cameratabs'
import { captureFramesState } from '../images/captureframes'
import { imagesState } from '../images/images'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { operationsState } from '../operations'
import { acquisitionSettings, activeProfile, exposureSettings, profileState, setAcquisitionSettings, setExposureSettings } from '../profile/profile'
import type { CameraAcquisitionSettings, CameraExposureSettings, CameraIdentity } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { PanelGroupHeading, PanelState, type PanelStateTone } from '../shell/PanelAnatomy'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { IconButton } from '../ui/IconButton'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { ProgressBar } from '../ui/ProgressBar'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { TextInput } from '../ui/TextInput'
import { useNow } from '../useNow'
import { acquisitionFilterOptions, CURRENT_FILTER, resolveAcquisitionFilter } from './acquisitionfilter'
import { abortCapture, cameraKey, captureDarkFilterText, captureElapsed, captureFilterText, captureFrames, captureRemaining, captureRequest, captureRuntime, captureRunning, captureStatus, FILE_STATE_LABELS, fileState, resumeCapture, startCapture, stopCapture } from './capture'
import { CaptureAimField } from './CaptureAimField'
import { type DitherDevices, DitheringSection, useCaptureDither } from './DitheringSection'
import { CameraGainRow, CameraSettings, ExposureSection } from './ExposureSettings'
import { frameMetricsRuntime } from './framemetrics'
import { loadSensorResults, sensorResults } from './sensorcharacterization'
import { matchingCharacterization, type SensorPoint, skyLimitedHint } from './skylimited'

// Contextual panel sections of Camera Acquisition, the camera operation of the Capture camera tabs, in the order of
// every operation panel (PanelAnatomy): the state of the capture in one line; what changes at every use, the exposure,
// the acquisition mode with why a capture cannot start, its start, stop, and abort commands being actions of the
// panel's header (the exposure with the filter of the Main Camera's frames, the gain, offset, and binning, and the frame
// type; the mode with its frame count and delay), and the output with a server directory chooser; the counts of the running or last capture and the
// header of the latest frame, collapsed, since the frame line under the viewer and Tonight show what is live; then,
// under Settings, the dithering of a fixed or loop capture, the less frequent camera settings, and the template tags. The
// exposure and camera settings are the physical camera's, whose camera settings its other operations share, and the
// rest of the form is its Camera Acquisition form, both kept in the profile; the capture it starts is the server's, run
// on the camera the panel targets when it starts, and shown here from the server state whichever tab started it. A
// capture started here releases a frame its camera tab held for analysis. Controls that would change a running capture
// are disabled; a control the camera does not support is not shown, and the values sent are fitted to the camera's
// reported capabilities. Every capture snoops the devices of its target into its frame headers. A DARK or BIAS capture
// of the Main Camera goes through the dark filter of the Equipment Setup while it designates a usable one, unless the
// operator unchecks it for this capture: the wheel moves there before the first frame and back after the last, and the
// focuser never moves; nothing analyzes the frames for light, so the designation is the operator's word. A LIGHT or
// FLAT capture of the Main Camera is taken through the filter chosen in the form, kept by its name: choosing it moves
// nothing, and the capture changes the wheel, with the focus offsets of the setup, before its first frame; with the
// current filter kept, the wheel is left alone, and the panel warns while it stands at the dark filter.

// Acquisition modes, in display order.
const EXPOSURE_MODES: readonly CaptureRequest['exposureMode'][] = ['single', 'fixed', 'loop']

// Label of each acquisition mode.
const EXPOSURE_MODE_LABELS: Readonly<Record<CaptureRequest['exposureMode'], string>> = { single: 'Single', fixed: 'Fixed', loop: 'Loop' }

// Label of the start command of each acquisition mode.
const START_LABELS: Readonly<Record<CaptureRequest['exposureMode'], string>> = { single: 'Start Capture', fixed: 'Start Sequence', loop: 'Start Loop' }

// Frame types, in display order.
const FRAME_TYPES: readonly CaptureRequest['frameType'][] = ['LIGHT', 'DARK', 'FLAT', 'BIAS']

// Label of each frame type; the request and the files keep the upper-case value.
const FRAME_TYPE_LABELS: Readonly<Record<CaptureRequest['frameType'], string>> = { LIGHT: 'Light', DARK: 'Dark', FLAT: 'Flat', BIAS: 'Bias' }

// Output modes, in display order.
const OUTPUT_MODES: readonly CaptureOutputMode[] = ['preview-save', 'preview-only']

// Label of each output mode.
const OUTPUT_MODE_LABELS: Readonly<Record<CaptureOutputMode, string>> = { 'preview-save': 'Preview + Save', 'preview-only': 'Preview Only' }

// Placeholders of the filename template the server fills (see frameName of the API), with what each one
// becomes; dates, times, and nights are those of the zone of the active observing site at the moment the exposure is
// commanded, or of the server without one.
const FILENAME_TAGS: readonly (readonly [string, string])[] = [
	['camera', 'Camera name'],
	['type', 'Frame type: LIGHT, DARK, FLAT, or BIAS'],
	['date', 'Date the exposure started, as YYYY-MM-DD'],
	['time', 'Time the exposure started, as HH-mm-ss-SSS'],
	['night', 'Date of the evening the night started on, as YYYY-MM-DD; one per night, such as {night}/{object}'],
	['seq', 'Frame number, from 0001, after the numbers the files already in the folder have'],
	['object', 'Object of the capture'],
	['filter', 'Filter of the Filter Wheel'],
	['exposure', 'Exposure time, such as 300s'],
	['gain', 'Gain'],
	['temperature', 'Sensor temperature, such as -10C'],
	['pierSide', 'Side of the pier, EAST or WEST'],
]

// Largest frame count of a fixed capture.
const MAX_FRAME_COUNT = 100000

// Camera an acquisition panel commands and the forms it edits.
export interface CameraAcquisitionTarget {
	// Camera, when present on the watched connection.
	readonly device?: DeviceSummary
	// Whether the camera can take a new capture now, and why not.
	readonly availability: RoleAvailability
	// Camera whose forms are edited; absent when the profile has no saved connection, so the defaults are shown and
	// nothing is kept.
	readonly settings?: CameraIdentity
	// Devices snooped into the frame headers.
	readonly snoop: CaptureSnoop
	// Devices of the setup the dithers of the camera use; absent for a camera that is not the Main Camera, which never dithers.
	readonly dither?: DitherDevices
	// Filter Wheel of the setup, whose filter the frames are taken through and whose dark filter the light-blocked frames go
	// through; absent for a camera that is not the Main Camera, which never moves the wheel.
	readonly wheel?: RoleDevice
	// Focuser of the setup, which a filter change moves by the focus offsets; absent for a camera that is not the Main
	// Camera.
	readonly focuser?: RoleDevice
	// Whether the camera is the Main Camera of the setup, whose frames record the optics of the main telescope.
	readonly main?: boolean
}

// Camera Acquisition panel sections of a camera.
export function CameraAcquisitionSections({ device, availability, settings: camera, snoop, dither: ditherDevices, wheel, focuser, main = false }: CameraAcquisitionTarget) {
	// Site the frames are taken at, whose zone names the dates, times, and nights of their files.
	const site = useActiveSite()
	const profiles = useSnapshot(profileState)
	const runtime = useSnapshot(captureRuntime)
	const control = useSnapshot(controlRuntime)
	const operations = useSnapshot(operationsState)
	const profile = activeProfile(profiles)
	const exposure = exposureSettings(profile.settings, camera)
	const settings = acquisitionSettings(profile.settings, camera)
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const capabilities = watchedDeviceState(control, 'camera', device)
	const frame = key ? runtime.frames[key] : undefined
	const running = captureRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const locked = running || pending
	const [choosingDirectory, setChoosingDirectory] = useState(false)
	const dither = useCaptureDither(camera, settings, ditherDevices)
	// Whether the next light-blocked capture goes through the dark filter; transient, checked again for every panel.
	const [useDarkFilter, setUseDarkFilter] = useState(true)
	const wheelAssigned = wheel !== undefined && wheel.status !== 'notSelected'
	const wheelState = wheelAssigned ? watchedDeviceState(control, 'wheel', wheel.device) : undefined
	const wheelSlots = wheelState?.connected && wheelState.count > 0 ? wheelState : undefined
	const darkEntry = wheelAssigned ? setupDarkFilter(profile) : undefined
	const darkStatus = darkFilterStatus(darkEntry, wheelSlots)
	const lightBlocked = settings.frameType === 'DARK' || settings.frameType === 'BIAS'
	// The dark filter is offered for a light-blocked capture while the setup designates one its wheel does not name otherwise.
	const darkOffered = lightBlocked && darkEntry !== undefined && darkStatus !== 'stale'
	const darkFilter = darkOffered && useDarkFilter ? darkFilterRequest(darkEntry, wheelSlots) : undefined
	const wheelAvailability = wheelAssigned ? roleAvailability('FILTER_WHEEL', wheel, operations) : undefined
	const campaigns = useSnapshot(campaignsState)
	const { equipment } = useSnapshot(inventoryState)
	const mainFocalLength = main ? effectiveFocalLength(profile.settings.mainTelescope) : undefined
	// Campaign the LIGHT frames of the Main Camera are meant for; none for another camera, or one since deleted or archived.
	const aimed = main && settings.aim !== undefined ? cameraCampaigns(campaigns, camera?.equipmentId).find((campaign) => campaign.id === settings.aim) : undefined
	const pixelSize = (capabilities?.sensor?.pixelSize ?? 0) > 0 || (equipment.find((item) => item.id === camera?.equipmentId)?.sensor?.pixelSize ?? 0) > 0
	const darkBlocker = darkOffered && useDarkFilter ? (wheelAvailability?.status !== 'ready' ? wheelAvailability?.message : darkFilter ? undefined : 'The Filter Wheel does not report its slots.') : undefined
	// The filter is chosen for the LIGHT and FLAT frames of the Main Camera of a setup with a Filter Wheel; the dark filter
	// of the setup is never one of the choices.
	const filterOffered = main && wheelAssigned && wheelAvailability !== undefined && !lightBlocked
	const darkSlot = setupDarkSlot(profile, wheelSlots)
	const filterOptions = acquisitionFilterOptions(wheelSlots, darkSlot)
	const focusOffsets = filterOffered ? setupFocusOffsets(profile, wheelSlots) : undefined
	const focuserAvailability = focuser && focuser.status !== 'notSelected' ? roleAvailability('FOCUSER', focuser, operations) : undefined
	// Filter the form keeps, which stays a choice while the wheel names it otherwise or reports no slots, so the form shows
	// what it keeps and can always go back to the current filter: a wheel that is away never keeps a capture from starting.
	const keptFilter = settings.filter
	const filterChoices = [CURRENT_FILTER, ...filterOptions, ...(keptFilter !== undefined && !filterOptions.some((name) => sameFilterName(name, keptFilter)) ? [keptFilter] : [])]
	const filter = filterOffered ? resolveAcquisitionFilter({ filter: settings.filter, wheel: wheelSlots, position: wheelSlots?.position, dark: darkSlot, wheelAvailability, focus: focusOffsets, focuserAvailability }) : {}

	// Updates fields of the camera's Camera Acquisition form.
	function update(patch: Partial<CameraAcquisitionSettings>) {
		setAcquisitionSettings(profileState, camera, patch)
	}

	// Updates fields of the camera's exposure and camera settings.
	function updateExposure(patch: Partial<CameraExposureSettings>) {
		setExposureSettings(profileState, camera, patch)
	}

	// Updates fields of the output.
	function updateOutput(patch: Partial<CameraAcquisitionSettings['output']>) {
		update({ output: { ...settings.output, ...patch } })
	}

	// Starts the capture; once accepted, the camera tab stops holding a frame for analysis, so it shows what the capture takes.
	async function start() {
		if (!device || !key) return
		if (dither.blocker) return
		if (darkBlocker || filter.blocker) return
		const wheelDevice = wheel?.device
		await startCapture(captureRuntime, device.connectionId, device.id, {
			...captureRequest(exposure, settings, capabilities, site?.timeZone, mainFocalLength, aimed && campaignAim(aimed)),
			snoop,
			...(dither.dither && { dither: dither.dither }),
			...(darkFilter && wheelDevice && { darkFilter: { wheel: { connectionId: wheelDevice.connectionId, deviceId: wheelDevice.id }, ...darkFilter } }),
			...(filter.request && wheelDevice && { filter: { wheel: { connectionId: wheelDevice.connectionId, deviceId: wheelDevice.id }, ...filter.request, ...(focusOffsets && { focus: focusOffsets }) } }),
		})
		if (!captureRuntime.errors[key]) await releaseCameraFrame(imagesState, cameraTabKey(device.connectionId, device.id), captureFramesState)
	}

	const xisf = capabilities?.transferFormats.includes('XISF') === true
	// Why a new capture cannot start: the camera is not ready, the dither it should do cannot be done, the dark filter it
	// should go through cannot be used, or the filter of the form cannot be changed to.
	const blocker = availability.status !== 'ready' ? availability.message : (dither.blocker ?? (darkBlocker ? `${formatSentence(darkBlocker)} Uncheck Use dark filter to capture without it.` : filter.blocker && `${filter.blocker} Choose Current filter to capture with the wheel as it is.`))
	// A single exposure never dithers, so the Dithering section is left out for it.
	const dithers = (running && session ? session.request.exposureMode : settings.exposureMode) !== 'single'

	// State of the capture in one line: what it does while it runs, why a new one cannot start, or how the last one ended.
	const state: { readonly tone: PanelStateTone; readonly text: string } =
		running && session
			? { tone: 'running', text: `${captureStatus(session)} · ${captureFrames(session)}` }
			: blocker
				? { tone: 'blocked', text: `Not ready: ${blocker}` }
				: session
					? { tone: session.phase === 'failed' ? 'failed' : 'idle', text: `Idle · last capture: ${captureStatus(session)}` }
					: { tone: 'idle', text: 'Idle' }

	return (
		<>
			<PanelState tone={state.tone}>{state.text}</PanelState>
			<ExposureSection settings={exposure} capabilities={capabilities} disabled={locked} onChange={updateExposure}>
				{filterOffered && (
					<Select
						label="Filter"
						options={filterChoices}
						value={keptFilter ?? CURRENT_FILTER}
						format={(name) => (name !== CURRENT_FILTER ? name : wheelSlots ? `Current filter (${filterSlotName(wheelSlots, wheelSlots.position)})` : 'Current filter')}
						disabled={locked || (!wheelSlots && keptFilter === undefined)}
						title={wheelSlots ? 'The capture changes the wheel to this filter before its first frame, with the focus offsets of the setup; choosing it moves nothing' : wheelAvailability.status !== 'ready' ? wheelAvailability.message : 'The Filter Wheel does not report its slots.'}
						onChange={(name) => update({ filter: name === CURRENT_FILTER ? undefined : name })}
					/>
				)}
				<CameraGainRow settings={exposure} capabilities={capabilities} disabled={locked} onChange={updateExposure} />
				<Select label="Frame type" options={FRAME_TYPES} value={settings.frameType} format={(type) => FRAME_TYPE_LABELS[type]} disabled={locked} onChange={(frameType) => update({ frameType })} />
				{darkOffered && darkEntry && (
					<>
						<Checkbox label={`Use dark filter (slot ${darkEntry.slot + 1}: ${wheelSlots ? filterSlotName(wheelSlots, darkEntry.slot) : darkEntry.name})`} checked={useDarkFilter} disabled={locked} onChange={setUseDarkFilter} />
						{useDarkFilter && <Notice>The wheel moves to the dark filter before the first frame and back after the last; the focuser never moves. Nothing checks the frames for light: most wheels are not light-tight.</Notice>}
					</>
				)}
				{lightBlocked && darkStatus === 'stale' && darkEntry && <Notice warning>{`The dark filter of the Equipment Setup was set for ${darkEntry.name}, which the wheel no longer names; set it again in Equipment Setup to use it.`}</Notice>}
				{!lightBlocked && !filter.request && <DarkFilterGuard wheel={wheel} />}
			</ExposureSection>
			<CollapsibleSection id="images.camera-acquisition.acquisition" title="Mode">
				<SegmentedControl label="Mode" options={EXPOSURE_MODES} value={settings.exposureMode} format={(mode) => EXPOSURE_MODE_LABELS[mode]} disabled={locked} onChange={(exposureMode) => update({ exposureMode })} />
				{settings.exposureMode !== 'single' && (
					<div className="grid grid-cols-2 gap-2">
						{settings.exposureMode === 'fixed' && <NumberInput label="Frames" value={settings.count} min={1} max={MAX_FRAME_COUNT} disabled={locked} onChange={(count) => update({ count })} />}
						<NumberInput label="Delay" suffix="s" value={settings.delay} min={0} disabled={locked} onChange={(delay) => update({ delay })} />
					</div>
				)}
				{settings.frameType === 'LIGHT' && <Checkbox label="Measure frames" title="Measure the stars, HFD, FWHM, and background of each frame; a frame arriving while another is measured is skipped" checked={settings.measure} disabled={locked} onChange={(measure) => update({ measure })} />}
				<CaptureCommands
					session={session}
					capabilities={capabilities}
					mode={settings.exposureMode}
					pending={pending}
					startable={device !== undefined && blocker === undefined}
					blocker={blocker}
					onStart={() => void start()}
					onStop={() => device && session && void stopCapture(captureRuntime, device.connectionId, device.id, session.sessionId)}
					onAbort={() => device && session && void abortCapture(captureRuntime, device.connectionId, device.id, session.sessionId)}
					onResume={() => device && session && void resumeCapture(captureRuntime, device.connectionId, device.id, session.sessionId)}
				/>
				{!running && blocker && <Notice warning={availability.status === 'ready'}>{blocker}</Notice>}
				{error && <Notice error>{formatSentence(error)}</Notice>}
			</CollapsibleSection>
			<CollapsibleSection id="images.camera-acquisition.output" title="Output">
				{main && settings.frameType === 'LIGHT' && <CaptureAimField device={device} cameraId={camera?.equipmentId} aim={settings.aim} focalLength={mainFocalLength} pixelSize={pixelSize} disabled={locked} onChange={(aim, object) => update({ aim, ...(object && { object }) })} />}
				<TextInput label="Object" placeholder="Name of the target" value={settings.object ?? ''} disabled={locked} onChange={(e) => update({ object: e.target.value || undefined })} />
				<SegmentedControl options={OUTPUT_MODES} value={settings.output.mode} format={(mode) => OUTPUT_MODE_LABELS[mode]} disabled={locked} onChange={(mode) => updateOutput({ mode })} />
				{settings.output.mode === 'preview-save' && (
					<>
						<div className="flex items-end gap-1">
							<TextInput label="Server directory" className="flex-1" placeholder="~/Nebulosa/captures" value={settings.output.directory ?? ''} disabled={locked} onChange={(e) => updateOutput({ directory: e.target.value.trim() || undefined })} />
							<IconButton icon="folder" label="Choose directory" disabled={locked} onClick={() => setChoosingDirectory(true)} />
						</div>
						<TextInput label="Filename template" placeholder="{date}_{time}_{camera}_{type}_{seq}" value={settings.output.filenameTemplate ?? ''} disabled={locked} onChange={(e) => updateOutput({ filenameTemplate: e.target.value || undefined })} />
						<Notice>Existing files are never replaced. A / in the template starts a folder under the directory.</Notice>
						<Select label="Format" options={xisf ? (['FITS', 'XISF'] as const) : (['FITS'] as const)} value={xisf ? settings.output.format : 'FITS'} disabled={locked} onChange={(format) => updateOutput({ format })} />
					</>
				)}
			</CollapsibleSection>
			{session && <CaptureState session={session} />}
			{frame && <LastFrame frame={frame} cameraId={camera?.equipmentId} {...(session?.sessionId === frame.sessionId && { point: { gain: session.request.gain, offset: session.request.offset, readoutMode: session.request.frameFormat, binX: session.request.binX, binY: session.request.binY } })} />}
			<PanelGroupHeading>Settings</PanelGroupHeading>
			{dithers && <DitheringSection camera={camera} acquisition={settings} devices={ditherDevices} session={session} running={running} locked={locked} outcome={dither} />}
			<CameraSettings device={device} settings={exposure} capabilities={capabilities} disabled={locked} onChange={updateExposure} />
			{settings.output.mode === 'preview-save' && (
				<CollapsibleSection id="images.camera-acquisition.template-tags" title="Template Tags" defaultOpen={false}>
					<dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs leading-4">
						{FILENAME_TAGS.map(([tag, description]) => (
							<div key={tag} className="contents">
								<dt className="font-mono text-ink-100">{`{${tag}}`}</dt>
								<dd className="m-0 text-ink-300">{description}</dd>
							</div>
						))}
					</dl>
					<Notice>An unknown value, such as a filter without a Filter Wheel, is left empty. The object names the frames and their records, but is not written into the file.</Notice>
				</CollapsibleSection>
			)}
			<FileExplorerModal
				open={choosingDirectory}
				mode="directory"
				title="Capture Directory"
				initialPath={settings.output.directory}
				onClose={() => setChoosingDirectory(false)}
				onChoose={(directory) => {
					setChoosingDirectory(false)
					updateOutput({ directory })
				}}
			/>
		</>
	)
}

interface CaptureCommandsProps {
	// Latest session of the camera, running or ended.
	readonly session?: CaptureSession
	// Capabilities of the camera, when known.
	readonly capabilities?: CameraCapabilities
	// Acquisition mode of the form.
	readonly mode: CaptureRequest['exposureMode']
	// Whether a command of this tab is waiting for the server.
	readonly pending: boolean
	// Whether the camera is ready for a new capture.
	readonly startable: boolean
	// Why a new capture cannot start, the reason of the disabled start command; absent when it can.
	readonly blocker?: string
	readonly onStart: () => void
	readonly onStop: () => void
	readonly onAbort: () => void
	readonly onResume: () => void
}

// Commands of the capture, actions of the panel's header: in one place, the start command of the form's mode while the
// camera is idle, disabled with the reason while it cannot start, and Stop while it captures; beside it, Resume for a
// capture a tool paused and gave back to the operator, and Abort when the driver can abort, each saying in its label what
// becomes of the frame in flight.
function CaptureCommands({ session, capabilities, mode, pending, startable, blocker, onStart, onStop, onAbort, onResume }: CaptureCommandsProps) {
	if (!captureRunning(session)) {
		return <PanelActions actions={[{ id: 'run', icon: 'play', label: START_LABELS[mode], disabled: !startable || pending, reason: startable ? undefined : panelActionReason(blocker), primary: true, onClick: onStart }]} />
	}

	const stopping = session!.stopping

	return (
		<PanelActions
			actions={[
				stopping ? { id: 'run', icon: 'stop', label: 'Stopping', disabled: true, reason: 'the capture stops once the frame being exposed is done', primary: true } : { id: 'run', icon: 'stop', label: 'Stop Capture (finish the frame being exposed, then stop)', disabled: pending, primary: true, onClick: onStop },
				...(session!.suspension?.state === 'released' ? [{ id: 'resume', icon: 'play', label: 'Resume Capture (the capture a tool paused)', disabled: pending || stopping, primary: true, onClick: onResume } as const] : []),
				...(capabilities?.canAbort ? [{ id: 'abort', icon: 'abort', label: 'Abort Capture (stop now; the frame being exposed is discarded)', disabled: pending, primary: true, onClick: onAbort } as const] : []),
			]}
		/>
	)
}

interface CaptureStateProps {
	// Session shown.
	readonly session: CaptureSession
}

// State of the camera's latest capture: what it does, its progress, its counts, and, for a fixed capture, the least
// time it still takes; once it ended, when it ended. Once the capture ended it is titled as the last acquisition, so its
// counts are not read as the form's. The status line is an output, so assistive technologies announce it as it changes.
// Only an actual failure is shown in the danger colour; an abort is the operator's own command.
function CaptureState({ session }: CaptureStateProps) {
	const running = captureRunning(session)
	// Only the elapsed time is refreshed here; the capture itself runs on the server.
	const now = useNow(running)
	const timeZone = useActiveTimeZone()

	const progress = session.phase === 'exposing' ? session.exposure?.progress : session.phase === 'waiting' ? session.delay?.progress : undefined
	const { dither, darkFilter, filter } = session
	const status = captureStatus(session)
	const frames = captureFrames(session)
	const remaining = captureRemaining(session)

	return (
		<CollapsibleSection id="images.camera-acquisition.status" title={running ? 'Acquisition Status' : 'Last Acquisition'} summary={`${status} · ${frames}`} defaultOpen={false}>
			<output className={session.phase === 'failed' ? 'block text-danger' : 'block text-ink-100'}>{status}</output>
			{running && <ProgressBar fraction={progress === undefined ? undefined : progress / 100} />}
			<DataList>
				<DataRow label="Frames">{frames}</DataRow>
				<DataRow label="Saved">{session.request.output.mode === 'preview-save' ? String(session.saved) : 'Preview only'}</DataRow>
				<DataRow label="Elapsed">{formatClockDuration(captureElapsed(session, now))}</DataRow>
				{remaining !== undefined && <DataRow label="Time left">{`at least ${formatClockDuration(remaining)}`}</DataRow>}
				{session.endedAt !== undefined && <DataRow label="Ended">{formatZonedDateTime(session.endedAt, timeZone)}</DataRow>}
				{dither && <DataRow label="Dithers">{String(dither.completed)}</DataRow>}
				{filter && (
					<DataRow label="Filter" tone={filter.state === 'failed' ? 'danger' : undefined}>
						{captureFilterText(filter)}
					</DataRow>
				)}
				{darkFilter && <DataRow label="Dark filter">{captureDarkFilterText(darkFilter)}</DataRow>}
			</DataList>
			{dither?.error && <Notice error>{formatSentence(dither.error)}</Notice>}
			{darkFilter?.state === 'notRestored' && <Notice warning>{`The Filter Wheel stayed at the dark filter (slot ${darkFilter.slot + 1})${darkFilter.error ? `: ${darkFilter.error}` : ''}.`}</Notice>}
			{session.phase === 'failed' && session.captured > 0 && (
				<Notice>
					The capture did not complete: {session.captured} frames taken, {session.saved} saved.
				</Notice>
			)}
			{session.previewError && <Notice error>{formatSentence(session.previewError)}</Notice>}
		</CollapsibleSection>
	)
}

interface LastFrameProps {
	// Latest previewed frame of the camera.
	readonly frame: CaptureFrame
	// Equipment of the camera, whose characterizations give the sky-limited exposure; absent when it has none.
	readonly cameraId?: string
	// Operating point the frame was taken at, by its capture; absent when it is not known.
	readonly point?: SensorPoint
}

// State and metadata of the camera's latest frame, as its header and the capture report them; a datum the
// frame does not carry is not shown. The frame and its file keep their own states whatever the outcome of
// the capture, so the last frame of an aborted capture is still shown as saved. The frame itself is shown by the
// Capture camera tab, and its measurements by the frame line under it and by Tonight; of them the section keeps only
// the sky-limited exposure, when the camera's operating point was characterized.
function LastFrame({ frame, cameraId, point }: LastFrameProps) {
	const timeZone = useActiveTimeZone()
	const { cameras } = useSnapshot(frameMetricsRuntime)
	const { results } = useSnapshot(sensorResults)
	// Measurements of the frames of the frame's session, the baseline its own is read against.
	const session = (cameras[cameraKey(frame.connectionId, frame.deviceId)]?.samples ?? []).filter((sample) => sample.sessionId === frame.sessionId)
	const measured = session.find((sample) => sample.generation === frame.generation)?.metrics
	const { acquisition } = frame
	const light = frame.frameType === 'LIGHT'
	const record = light && cameraId !== undefined && point ? matchingCharacterization(results[cameraId], point) : undefined
	const hint = measured && record && acquisition.exposure !== undefined && frame.bitpix !== undefined ? skyLimitedHint({ background: measured.background, bitpix: frame.bitpix, exposure: acquisition.exposure }, record) : undefined

	// Reads the characterizations of the camera once a light shows, which the stored events keep current.
	useEffect(() => {
		if (light && cameraId !== undefined && sensorResults.results[cameraId] === undefined) void loadSensorResults(cameraId)
	}, [light, cameraId])
	const file = fileState(frame)
	const rows: [string, string, boolean?][] = [
		['Frame', `#${frame.generation} · ${frame.frameType}`],
		['File', FILE_STATE_LABELS[file], file === 'failed'],
		['Dimensions', `${frame.width} × ${frame.height}${frame.channels === 3 ? ' RGB' : frame.cfa ? ` ${frame.cfa}` : ''}`],
	]

	if (acquisition.camera) rows.push(['Camera', acquisition.camera])
	if (acquisition.exposure !== undefined) rows.push(['Exposure', formatExposureTime(acquisition.exposure)])
	if (acquisition.gain !== undefined) rows.push(['Gain', String(acquisition.gain)])
	if (acquisition.offset !== undefined) rows.push(['Offset', String(acquisition.offset)])
	if (acquisition.binning) rows.push(['Binning', `${acquisition.binning.x} × ${acquisition.binning.y}`])
	if (frame.bitpix !== undefined) rows.push(['Bit depth', frame.bitpix < 0 ? `${-frame.bitpix}-bit float` : `${frame.bitpix}-bit`])
	if (acquisition.temperature !== undefined) rows.push(['Temperature', formatTemperature(acquisition.temperature)])
	rows.push(['Acquired', formatZonedDateTime(frame.time, timeZone)])
	const skyLimited = hint && `≈ ${hint.exposure < 600 ? `${Math.round(hint.exposure)} s` : formatDuration(hint.exposure)}`

	return (
		<CollapsibleSection id="images.camera-acquisition.last-frame" title="Last Frame" summary={`#${frame.generation} · ${FILE_STATE_LABELS[file]}`} defaultOpen={false}>
			<DataList>
				{rows.map(([label, value, danger]) => (
					<DataRow key={label} label={label} tone={danger ? 'danger' : undefined}>
						{value}
					</DataRow>
				))}
				{hint && skyLimited && (
					<DataRow
						label="Sky-limited from"
						title={`From this exposure the read noise adds less than about 5 % to the noise of the sky of this frame (${formatFixed(hint.skyRate, 2)} e⁻/s/px), by the Sensor Characterization of this operating point; ${hint.darkSubtracted ? `its dark current${hint.darkTemperature === undefined ? '' : `, measured at ≈ ${formatTemperature(hint.darkTemperature)},`} is subtracted` : 'the dark current was not characterized and is taken as negligible'}. Tracking, seeing, satellites, and saturation may call for shorter exposures.`}
					>
						{skyLimited}
					</DataRow>
				)}
			</DataList>
			{frame.path && (
				<p className="m-0 truncate font-mono text-xs leading-4 text-ink-300" title={frame.path}>
					{frame.path}
				</p>
			)}
		</CollapsibleSection>
	)
}
