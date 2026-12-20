import type { AutoFocusLastFocus, AutoFocusSessionSummary, CaptureSnoop, DeviceSummary } from 'api'
import { useSnapshot } from 'valtio'
import { controlRuntime, deviceStateOf, watchedDeviceState } from '../equipment-control/control'
import { EquipmentItem, EquipmentList } from '../equipment-control/EquipmentList'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { setupDarkSlot } from '../equipment/darkfilter'
import { DarkFilterGuard } from '../equipment/DarkFilterGuard'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import { filterSlotName, sameFilterName } from '../equipment/filterslots'
import { focusOffsetSnapshot, setupFocusOffsetTable } from '../equipment/focusoffsets'
import { autoFocusTemperature, setupTemperatureCompensation } from '../equipment/temperaturecompensation'
import { type RoleDevice, useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { formatClockDuration, formatExposureTime, formatPixelLength, formatSentence, formatSigned, formatTemperature, formatZonedDateTime, MISSING } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { operationsState } from '../operations'
import { activeProfile, autoFocusSettings, profileState, roleExposureSettings, setAutoFocusSettings, starDetectionSettings } from '../profile/profile'
import type { AutoFocusSettings, CameraIdentity } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { PanelGroupHeading, PanelState, type PanelStateTone } from '../shell/PanelAnatomy'
import { CameraStarDetectionSection } from '../stars/CameraStarDetectionSection'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Readout } from '../ui/Readout'
import { ReadoutGrid } from '../ui/ReadoutGrid'
import { Select } from '../ui/Select'
import { useNow } from '../useNow'
import {
	AUTO_FOCUS_STATE_LABELS,
	autoFocusBlocker,
	autoFocusExposure,
	autoFocusFilter,
	autoFocusFilterBlocker,
	autoFocusFailureText,
	autoFocusLeftAt,
	autoFocusRemedy,
	autoFocusRequest,
	autoFocusRunning,
	autoFocusRuntime,
	autoFocusStepSize,
	autoFocusSummaryText,
	autoFocusSweep,
	FITTING_MODE_LABELS,
	FITTING_MODES,
	startAutoFocus,
	stopAutoFocus,
	VERIFICATION_LABELS,
} from './autofocus'
import { AutoFocusHistorySection } from './AutoFocusHistorySection'
import { CameraAcquisitionSection } from './CameraAcquisitionSection'
import { cameraKey } from './capture'
import { type ExposureUnit, ExposureTimeInput } from './ExposureTimeInput'
import { calibrationRunning, focusOffsetCalibrationRuntime } from './focusoffsetcalibration'
import { FocusOffsetCalibrationSection } from './FocusOffsetCalibrationSection'
import { FrameProgress } from './FrameProgress'
import { SessionStateText } from './SessionStateText'

// Contextual panel sections of Auto Focus, a camera operation of the Capture camera tabs, in the order of every
// operation panel (PanelAnatomy). The state of the session in one line; then Run: the running or last session, with the
// focuser position it reached, how it ended and where it left the focuser, and why a run cannot start, its Start and
// Stop commands being the first action of the panel's header, and what changes at every use, the step size, the
// positions per side with the sweep they plan from where the focuser stands, and the filter it focuses through. Then,
// under Settings and collapsed with their summaries, the rest of the routine the server's runner follows (fitting and
// the advanced settings), the focus offsets, the history, the two sections it only mirrors, and the equipment it uses
// last, each device linked to Equipment Control. The two mirrored sections: the frames are taken with the exposure time of this form
// and the camera settings of the focus frames (Camera Acquisition's, with the fields the role overrides), and measured with the profile's star detection
// request, edited in the viewer → Star Detection. The camera is the panel's target and the focuser the one associated with
// it; a camera without a focuser says how to associate one. The filter wheel of the setup, when assigned, is held by the
// session and moved only to focus through a focus filter, changing to it and back with the focus offsets of the Equipment
// Setup; the Focus Offsets section measures those offsets with Auto Focus (FocusOffsetCalibrationSection).
// The forms are the camera's, kept in the profile; the session is the server's, shown here from the server state
// whichever tab started it, and keeps running when the panel unmounts. Its frames are shown by the latest frame of the
// camera, never by a viewer of its own.

// Select value of the filter in place, which a session focuses through when the form has no focus filter.
const FILTER_IN_PLACE = ''

// Units of the exposure time of Auto Focus frames: a focusing frame is never shorter than a millisecond.
const EXPOSURE_UNITS: readonly ExposureUnit[] = ['m', 's', 'ms']

// Camera an Auto Focus panel focuses and the forms it edits.
export interface AutoFocusTarget {
	// Camera, when present on the watched connection.
	readonly device?: DeviceSummary
	// Whether the camera can take frames now, and why not.
	readonly availability: RoleAvailability
	// Focuser associated with the camera and its state; absent when the camera has none.
	readonly focuser?: RoleDevice
	// Camera whose forms are edited; absent when the profile has no saved connection, so the defaults are shown and
	// nothing is kept.
	readonly settings?: CameraIdentity
	// Devices snooped into the frame headers; the focuser of the session always is.
	readonly snoop: CaptureSnoop
}

// Auto Focus panel sections of a camera.
export function AutoFocusSections({ device, availability, focuser, settings: identity, snoop }: AutoFocusTarget) {
	const profiles = useSnapshot(profileState)
	const runtime = useSnapshot(autoFocusRuntime)
	const calibrations = useSnapshot(focusOffsetCalibrationRuntime)
	const operations = useSnapshot(operationsState)
	const control = useSnapshot(controlRuntime)
	const wheel = useRoleDevice('FILTER_WHEEL')
	const watched = useWatchedDevices()
	const profile = activeProfile(profiles)
	const settings = autoFocusSettings(profile.settings, identity)
	const detection = starDetectionSettings(profile.settings)
	const exposure = roleExposureSettings(profile.settings, identity, 'focus')
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const capabilities = watchedDeviceState(control, 'camera', device)
	const focuserDevice = focuser?.device
	const focuserState = focuserDevice && deviceStateOf(control.states, 'focuser', focuserDevice.id)
	const wheelState = wheel.device && deviceStateOf(control.states, 'wheel', wheel.device.id)
	const running = autoFocusRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const locked = running || pending
	const stepSize = autoFocusStepSize(settings.stepSize, focuserState)
	// Where the focuser stands, in steps; unknown while it is disconnected or has not reported.
	const position = focuserState?.connected ? focuserState.position.value : undefined
	const sweep = position === undefined ? undefined : autoFocusSweep(position, settings, stepSize)
	const calibrating = key !== undefined && calibrationRunning(calibrations.sessions[key])
	// The setup's Filter Wheel as it reports itself, with the focus offsets of the setup for it.
	const wheelSlots = wheelState?.connected && wheelState.count > 0 ? wheelState : undefined
	// Exposure of the frames of the next session, of the filter it focuses through when it has one.
	const focusExposure = autoFocusExposure(settings, wheelSlots)
	// The dark filter has no offset and is never a focus filter.
	const dark = setupDarkSlot(profile, wheelSlots)
	const offsets = wheelSlots && focuserDevice ? focusOffsetSnapshot(setupFocusOffsetTable(profile), wheelSlots, dark) : undefined
	const focusFilter = wheelSlots && offsets && focuserDevice ? autoFocusFilter(settings, { focuser: { connectionId: focuserDevice.connectionId, deviceId: focuserDevice.id }, offsets }) : undefined
	const baseBlocker = running ? undefined : autoFocusBlocker(availability, focuser && roleAvailability('FOCUSER', focuser, operations), focuserState, sweep)
	const blocker = running ? undefined : (baseBlocker ?? (calibrating ? 'The focus offset calibration is running.' : wheel.device ? autoFocusFilterBlocker(settings.focusFilter, offsets, wheelSlots, dark) : undefined))
	const acquisition = running && session ? session.request.capture : exposure
	// Thermometer and coefficient of the setup's temperature compensation, which the session reads and corrects the last
	// focus with.
	const compensation = setupTemperatureCompensation(profile)
	const temperature = autoFocusTemperature(profile, watched.devices, control.states)

	// Updates fields of the camera's Auto Focus form.
	function update(patch: Partial<AutoFocusSettings>) {
		setAutoFocusSettings(profileState, identity, patch)
	}

	// Auto Focus request of the form, through the filter in place, with the exposures of the filters when filterExposures;
	// the focus offset calibration runs every filter with the form's own.
	function request(filterExposures = true) {
		return focuserDevice && autoFocusRequest(settings, detection, exposure, { connectionId: focuserDevice.connectionId, deviceId: focuserDevice.id }, stepSize, snoop, capabilities, undefined, temperature, filterExposures)
	}

	function start() {
		const body = request()
		if (!device || !body) return
		void startAutoFocus(autoFocusRuntime, device.connectionId, device.id, focusFilter ? { ...body, focusFilter } : body)
	}

	const filter = wheelState?.connected ? wheelState.names[wheelState.position] || `Slot ${wheelState.position + 1}` : undefined
	const filterOptions = [
		FILTER_IN_PLACE,
		...(wheelSlots
			? Array.from({ length: wheelSlots.count }, (_, slot) => slot)
					.filter((slot) => slot !== dark)
					.map(String)
			: []),
	]
	const focusFilterValue = settings.focusFilter === undefined ? FILTER_IN_PLACE : String(settings.focusFilter)
	const direction = settings.reversed ? 'inward' : 'outward'
	// State of the session in one line: its step while it runs, why a run cannot start, or how the last one ended.
	const state: { readonly tone: PanelStateTone; readonly text: string } =
		running && session
			? { tone: 'running', text: AUTO_FOCUS_STATE_LABELS[session.state] }
			: blocker
				? { tone: 'blocked', text: `Not ready: ${blocker}` }
				: session
					? { tone: session.state === 'failed' ? 'failed' : session.state === 'completed' ? 'done' : 'idle', text: `Idle · last run: ${AUTO_FOCUS_STATE_LABELS[session.state]}` }
					: { tone: 'idle', text: 'Idle' }

	return (
		<>
			<PanelState tone={state.tone}>{state.text}</PanelState>
			<CollapsibleSection id="images.auto-focus.current-session" title="Run" summary={session && autoFocusSummaryText(session)}>
				{session && <SessionState session={session} position={position} moving={focuserState?.moving} />}
				<PanelActions
					actions={[
						running
							? session!.state === 'stopping'
								? { id: 'run', icon: 'stop', label: 'Stopping', disabled: true, reason: 'the sweep is stopping', primary: true }
								: {
										id: 'run',
										icon: 'stop',
										label: `Stop Auto Focus (${session!.request.restoreOnStop ? 'stop the sweep and move the focuser back to the start position' : 'stop the sweep and leave the focuser where it stands'})`,
										disabled: pending,
										primary: true,
										onClick: () => void stopAutoFocus(autoFocusRuntime, session!),
									}
							: { id: 'run', icon: 'play', label: 'Start Auto Focus', disabled: blocker !== undefined || pending, reason: panelActionReason(blocker), primary: true, onClick: start },
					]}
				/>
				{blocker && <Notice>{blocker}</Notice>}
				{!running && focuser && <DarkFilterGuard wheel={wheel} />}
				{!running && !focuserDevice && <EquipmentSetupButton />}
				{running && <Notice>{session!.request.restoreOnStop ? 'A stop moves the focuser back to the start position; a second stop leaves it where it stands.' : 'A stop leaves the focuser where it stands.'}</Notice>}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				<NumberInput label="Step size" value={stepSize} min={1} max={focuserState?.connected ? Math.max(1, focuserState.position.max - focuserState.position.min) : undefined} suffix="steps" disabled={locked} onChange={(value) => update({ stepSize: value })} />
				<NumberInput label="Positions per side" value={settings.initialOffsetSteps} min={1} max={50} disabled={locked} onChange={(initialOffsetSteps) => update({ initialOffsetSteps })} />
				<Notice>
					{sweep
						? `The sweep runs from ${sweep.far} to ${sweep.near} steps, then extends until both sides of the minimum have ${settings.initialOffsetSteps} positions.`
						: `The sweep starts ${settings.initialOffsetSteps * stepSize} steps ${direction} of the focuser and extends until both sides of the minimum have ${settings.initialOffsetSteps} positions.`}
				</Notice>
				{wheel.device && (
					<>
						<Select
							label="Focus through"
							options={filterOptions.includes(focusFilterValue) ? filterOptions : [...filterOptions, focusFilterValue]}
							value={focusFilterValue}
							format={(value) => (value === FILTER_IN_PLACE ? 'Filter in place' : wheelSlots ? filterSlotName(wheelSlots, Number(value)) : `Slot ${Number(value) + 1}`)}
							disabled={locked}
							onChange={(value) => update({ focusFilter: value === FILTER_IN_PLACE ? undefined : Number(value) })}
						/>
						{settings.focusFilter !== undefined && <Notice>The wheel changes to the focus filter with its focus offset before the sweep, and back to the filter in place with its offset once the session ends; a stop does so only when it returns to the start position.</Notice>}
					</>
				)}
			</CollapsibleSection>
			<PanelGroupHeading>Settings</PanelGroupHeading>
			<CollapsibleSection id="images.auto-focus.algorithm" summary={FITTING_MODE_LABELS[settings.fittingMode]} title="Algorithm" defaultOpen={false}>
				<Select label="Curve fitting" options={FITTING_MODES} value={settings.fittingMode} format={(mode) => FITTING_MODE_LABELS[mode]} disabled={locked} onChange={(fittingMode) => update({ fittingMode })} />
				<Checkbox label="Return to the start position when stopped" checked={settings.restoreOnStop} disabled={locked} onChange={(restoreOnStop) => update({ restoreOnStop })} />
				<Checkbox label="Start at the last focus" checked={settings.startAtLastFocus === true} disabled={locked} onChange={(startAtLastFocus) => update({ startAtLastFocus })} />
				{settings.startAtLastFocus && (
					<Notice>The focuser first moves to the best focus of the newest run of the History through the same filter{compensation?.coefficient ? ', corrected to the present temperature by the coefficient of the Temperature compensation relation' : ''}, and the sweep runs around it.</Notice>
				)}
			</CollapsibleSection>
			<CollapsibleSection id="images.auto-focus.advanced-settings" title="Advanced Settings" defaultOpen={false}>
				<Checkbox label="Start the sweep inward" checked={settings.reversed} disabled={locked} onChange={(reversed) => update({ reversed })} />
				<NumberInput label="Settle time" value={settings.settleDelay} min={0} max={600} step={0.1} suffix="s" disabled={locked} onChange={(settleDelay) => update({ settleDelay })} />
				<NumberInput label="Measurement timeout" value={settings.measureTimeout} min={1} max={3600} suffix="s" disabled={locked} onChange={(measureTimeout) => update({ measureTimeout })} />
				<NumberInput label="Max RMSD / HFD" value={settings.rmsdThreshold} min={0} max={10} step={0.01} disabled={locked} onChange={(rmsdThreshold) => update({ rmsdThreshold })} />
				<Notice>A fitted curve whose error exceeds this fraction of its best HFD is rejected; 0 accepts any fit. Backlash is compensated as saved for the focuser in Equipment Control.</Notice>
			</CollapsibleSection>
			<FocusOffsetCalibrationSection device={device} wheel={wheelSlots} request={request(false)} blocker={baseBlocker} focusing={running} />
			<AutoFocusHistorySection focuserId={focuserDevice?.equipmentId} />
			<CameraAcquisitionSection
				role={{ role: 'focus', camera: identity, disabled: locked }}
				id="images.auto-focus.acquisition"
				device={device}
				exposure={acquisition}
				capabilities={capabilities}
				defaultOpen={false}
				summary={[formatExposureTime(running && session ? session.request.capture.exposureTime : focusExposure), `${acquisition.binX}×${acquisition.binY}`, ...(filter ? [filter] : [])].join(' · ')}
				description={
					<>
						Frames are LIGHT, taken with the camera settings of the focus frames.
						{wheel.device && ` Filter: ${filter ?? 'not reported'}. ${settings.focusFilter === undefined ? 'The Auto Focus measures through the current filter and never changes it.' : 'The Auto Focus measures through the focus filter of Run.'}`}
					</>
				}
			>
				<ExposureTimeInput value={settings.exposureTime} exposure={capabilities?.exposure} units={EXPOSURE_UNITS} disabled={locked} onChange={(exposureTime) => update({ exposureTime })} />
				{wheelSlots &&
					Array.from({ length: wheelSlots.count }, (_, slot) => slot)
						.filter((slot) => slot !== dark)
						.map((slot) => {
							const name = filterSlotName(wheelSlots, slot)
							const entry = settings.exposures?.[slot]
							const own = entry !== undefined && sameFilterName(entry.name, name)

							// Gives the slot an exposure of its own, or takes the one of the form again.
							function setOwn(exposure: number | undefined) {
								const exposures = { ...settings.exposures }
								if (exposure === undefined) delete exposures[slot]
								else exposures[slot] = { name, exposure }
								update({ exposures })
							}

							return (
								<div key={slot} className="flex flex-col gap-1">
									<Checkbox label={`Own exposure through ${name}`} checked={own} disabled={locked} onChange={(checked) => setOwn(checked ? settings.exposureTime : undefined)} />
									{own && <ExposureTimeInput value={entry.exposure} exposure={capabilities?.exposure} units={EXPOSURE_UNITS} disabled={locked} onChange={(exposure) => setOwn(exposure)} />}
								</div>
							)
						})}
				{wheelSlots && <Notice>{`The next session exposes ${formatExposureTime(focusExposure)} through ${filterSlotName(wheelSlots, settings.focusFilter ?? wheelSlots.position)}; a filter without its own exposure takes the one above.`}</Notice>}
			</CameraAcquisitionSection>
			<CameraStarDetectionSection id="images.auto-focus.star-detection" device={device} defaultOpen={false} description={(detector) => <>Each frame is measured by the median HFD of its accepted stars with the Star Detection settings ({detector} detector). Frames are kept in memory only.</>} />
			<CollapsibleSection id="images.auto-focus.equipment" title="Equipment" summary={focuserDevice?.name ?? 'No focuser'} defaultOpen={false}>
				<EquipmentList>
					<EquipmentItem kind="CAMERA" device={device} />
					<EquipmentItem kind="FOCUSER" device={focuserDevice} />
					{wheel.device && <EquipmentItem kind="FILTER_WHEEL" device={wheel.device} />}
				</EquipmentList>
			</CollapsibleSection>
		</>
	)
}

interface SessionStateProps {
	// Session shown.
	readonly session: AutoFocusSessionSummary
	// Logical position the focuser reports now, in steps; undefined while unknown.
	readonly position?: number
	// Whether the focuser reports a motion.
	readonly moving?: boolean
}

// Returns the words of where a session asked to start at the last focus started.
function lastFocusText(lastFocus: AutoFocusLastFocus) {
	switch (lastFocus.status) {
		case 'moved':
			return `${lastFocus.position} steps${lastFocus.correction === 0 ? '' : `, ${formatSigned(lastFocus.correction, 0)} steps for the temperature`}`
		case 'none':
			return 'None through this filter; started in place'
		case 'outOfRange':
			return `${lastFocus.position} steps is outside the travel; started in place`
	}
}

// State of the running or last session, under the state line of the panel: the focuser position while it runs or
// the best focus it reached, with the HFD verified there; a session that did not complete says why and where it left
// the focuser. Then the start position, the samples, the best focus the curve estimated, and the times.
function SessionState({ session, position, moving }: SessionStateProps) {
	const running = autoFocusRunning(session)
	// Only the elapsed time is refreshed here; the session itself runs on the server.
	const now = useNow(running)
	const timeZone = useActiveTimeZone()

	const last = session.lastMeasurement
	const failed = session.state === 'failed'
	const completed = session.state === 'completed'
	const remedy = failed ? autoFocusRemedy(session) : undefined
	const leftAt = autoFocusLeftAt(session, position)
	// Samples of the first pass of the sweep: the far end, then one per step back to one step past the start.
	const firstPass = session.request.initialOffsetSteps + 2
	const { estimatedPosition, estimatedHfd } = session

	return (
		<>
			{(session.state === 'exposing' || session.state === 'verifying') && <FrameProgress exposure={session.exposure} />}
			{running && <Readout caption={`Focuser position${moving ? `, moving${session.target === undefined ? '' : ` to ${session.target} steps`}` : ''}`}>{position === undefined ? MISSING : `${position} steps`}</Readout>}
			{completed && session.finalPosition !== undefined && (
				<ReadoutGrid>
					<Readout label="Best focus" caption={session.verification === 'measured' && session.verifiedHfd !== undefined ? 'Verified there' : `${VERIFICATION_LABELS[session.verification]}.`}>{`${session.finalPosition} steps`}</Readout>
					<Readout label="HFD" caption={session.verification === 'measured' && session.verifiedHfd !== undefined ? 'Measured at the best focus' : 'Estimated by the curve'}>
						{formatPixelLength(session.verification === 'measured' && session.verifiedHfd !== undefined ? session.verifiedHfd : estimatedHfd)}
					</Readout>
					{session.temperature !== undefined && <Readout label="Temperature">{formatTemperature(session.temperature)}</Readout>}
					<Readout label="Samples">{session.measurementCount}</Readout>
				</ReadoutGrid>
			)}
			{failed && <Notice error>{autoFocusFailureText(session)}</Notice>}
			{remedy && <Notice>{remedy}</Notice>}
			{leftAt && <Notice>{leftAt}</Notice>}
			{session.returnFilter && session.returnFilter.returned !== true && !running && session.filter && (
				<Notice>{session.returnFilter.returned === false ? `The wheel could not return to ${session.returnFilter.name} and stays at ${session.filter.name}.` : `The wheel stays at ${session.filter.name}; ${session.returnFilter.name} was in place before.`}</Notice>
			)}
			<DataList>
				{session.filter && <DataRow label="Filter">{session.returnFilter ? `${session.filter.name}, focus filter${session.returnFilter.returned ? `, back at ${session.returnFilter.name}` : ''}` : session.filter.name}</DataRow>}
				{session.lastFocus && <DataRow label="Last focus">{lastFocusText(session.lastFocus)}</DataRow>}
				{session.initialPosition !== undefined && <DataRow label="Start position">{`${session.initialPosition} steps`}</DataRow>}
				{session.temperature !== undefined && <DataRow label="Temperature">{formatTemperature(session.temperature)}</DataRow>}
				<DataRow label="Samples">{running && session.measurementCount < firstPass ? `${session.measurementCount} of ${firstPass} in the first pass` : session.measurementCount}</DataRow>
				{running && last && <DataRow label="Last HFD">{`${formatPixelLength(last.hfd)} at ${last.requestedPosition} steps`}</DataRow>}
				{running && last && <DataRow label="Accepted stars">{`${last.acceptedCount} of ${last.detectedCount}`}</DataRow>}
				{(running || estimatedPosition !== undefined) && <DataRow label="Estimated best">{estimatedPosition === undefined ? MISSING : `${estimatedPosition} steps${estimatedHfd === undefined ? '' : `, ${formatPixelLength(estimatedHfd)}`}`}</DataRow>}
				{session.endedAt !== undefined && <DataRow label="Ended">{formatZonedDateTime(session.endedAt, timeZone)}</DataRow>}
				<DataRow label={running ? 'Elapsed' : 'Duration'}>{formatClockDuration(((session.endedAt ?? now) - session.startedAt) / 1000)}</DataRow>
			</DataList>
			{running && last && last.warnings.length > 0 && <Notice>{last.warnings.join(' ')}</Notice>}
			{session.verificationError && <Notice>{session.verificationError}</Notice>}
		</>
	)
}
