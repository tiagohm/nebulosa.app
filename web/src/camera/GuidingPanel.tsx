import type { CaptureSnoop, DeviceSummary, GuidingCalibrationCandidate, GuidingCalibrationFailureSummary, GuidingCommand, GuidingDarkCandidates, GuidingSessionSummary } from 'api'
import { arcsec } from 'nebulosa/src/math/units/angle'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { EquipmentItem, EquipmentList } from '../equipment-control/EquipmentList'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { type EquipmentDevice, EquipmentNotice } from '../equipment/EquipmentNotice'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import type { RoleDevice } from '../equipment/useEquipment'
import { formatArcsec, formatDegrees, formatExposureTime, formatFixed, formatList, formatMillimeters, formatPixelLength, formatPixelPosition, formatPulse, formatSentence, formatTemperature, formatZonedDateTime, MISSING } from '../format'
import { effectiveFocalLength } from '../framing/geometry'
import { useActiveTimeZone } from '../location/useLocation'
import { operationsState } from '../operations'
import { formatPixelScale } from '../platesolving/coordinates'
import { activeProfile, exposureSettings, guidingSettings, profileState, setGuidingSettings, starDetectionSettings } from '../profile/profile'
import { type CameraIdentity, GUIDING_MAXIMUM_PULSE, GUIDING_MAXIMUM_SEARCH_REGION, GUIDING_MINIMUM_PULSE, GUIDING_MINIMUM_SEARCH_REGION, type GuidingDitherMode, type GuidingSettings, type GuidingWatchdogSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { type PanelAction, panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { PanelGroupHeading, PanelState, type PanelStateTone } from '../shell/PanelAnatomy'
import { CameraStarDetectionSection } from '../stars/CameraStarDetectionSection'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Readout } from '../ui/Readout'
import { ReadoutGrid } from '../ui/ReadoutGrid'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { useNow } from '../useNow'
import { CameraAcquisitionSection } from './CameraAcquisitionSection'
import { cameraKey } from './capture'
import { ExposureTimeInput } from './ExposureTimeInput'
import { FrameProgress } from './FrameProgress'
import {
	clearGuidingCalibration,
	clearGuidingTarget,
	ditherGuiding,
	GUIDING_CALIBRATION_PHASE_LABELS,
	GUIDING_STATE_LABELS,
	GUIDING_CALIBRATION_FAILURES,
	guidingBlocker,
	guidingCalibrationBlocker,
	guidingCalibrationPulse,
	guidingCalibrationWarning,
	guidingCalibrationWarningsText,
	guidingCommandErrorText,
	guidingDitherRequest,
	guidingExposureRange,
	guidingPixelScale,
	guidingRequest,
	guidingRunning,
	guidingRuntime,
	guidingStartRequest,
	loadGuidingCalibrationCandidates,
	loadGuidingDarkCandidates,
	pauseGuiding,
	restoreGuidingCalibration,
	resumeGuiding,
	selectGuidingTarget,
	setGuidingDark,
	setGuidingExposure,
	setSavedCalibrationDisabled,
	startGuiding,
	startGuidingSession,
	stopGuiding,
	stopGuidingSession,
	GUIDING_FAILURE_REASONS,
	formatCalibrationAdaptation,
	formatCalibrationPlace,
	formatCalibrationRate,
	GUIDING_WATCHDOG_LABELS,
	GUIDING_WATCHDOG_ORDER,
	guidingWatchdogSettings,
	guidingWatchdogText,
} from './guiding'
import { CalibrationProgress } from './GuidingCalibrationProgress'
import { CALIBRATION_CANDIDATE_LABELS, CALIBRATION_QUALITY_LABELS, CALIBRATION_QUALITY_TONES, CALIBRATION_REJECTION_LABELS, GuidingCalibrationReview, type GuidingCalibrationReviewSource } from './GuidingCalibrationReview'
import { StarProfileSection } from './GuidingStarProfile'
import { SessionStateText } from './SessionStateText'

// Contextual panel sections of Guiding, a camera operation of the Capture camera tabs. The session comes first: the guider
// state in words, the guide exposure, the RMS total as the one Readout of the panel, the legs of a running calibration
// or the failure of the last one with what to do about it, why looping cannot start, and the details: the lock, the
// calibration in use with its review, and the outcome of the latest command. Then the Star Profile of the guide star,
// Saved Calibrations, the guide exposure, and, collapsed with their summaries, the settings: the master dark, the star detection, tracking and
// star search, calibration, corrections, settle and dither, and the equipment. Every solved calibration is saved by the
// server, which restores a matching one at the next Start Guiding when the form allows it, so the start command says
// whether it will calibrate; a calibration the panel knows would fail (the mount at the pole, a zero guide rate) is
// warned of in the session; a calibration that failed released the guide output and the mount. Saved Calibrations lists
// those of the same equipment with how each fits the session, to review, restore while not guiding, or exclude from restoring. Dark subtracts a master dark of the
// Calibration Library from the guide frames: the form's choice is sent at the start and changes the running session too,
// and while it runs a master can be pinned among those matching its frames. The camera is the panel's target and the
// guide output the GUIDE_OUTPUT of the setup, which only the Guide Camera has; a missing or unsuitable one says why. The
// frames take the camera settings of Camera Acquisition without its exposure time, shown under Settings, and
// their stars are detected with the settings of the profile's Star Detection, as
// Auto Focus does; the guide telescope of the Equipment Setup gives the pixel scale and the calibration step. The form is
// the camera's, kept in the profile; while a session runs, only its exposure, its dark, and the settle and dither of its
// commands change it, and the other settings are locked showing the form. The panel follows the order of every operation
// panel (PanelAnatomy): the state of the guider in one line; Run, with the session, the guide exposure, the star, and
// the calibration in use; then, under Settings and collapsed with their summaries, everything set once, the equipment last. The session is the server's, shown here
// whichever tab started it, and keeps running when the panel unmounts; a click on its current frame selects the star
// nearest it. The commands of the session state are actions of the panel header: start and stop looping, start and stop
// guiding, select or clear the star, force a new calibration, clear the calibration, pause the corrections only or the
// exposures too, resume, and dither. Pixel values are guide-camera pixels, pulses milliseconds.

// Camera a guiding panel guides with and the forms it edits.
export interface GuidingTarget {
	// Camera, when present on the watched connection.
	readonly device?: DeviceSummary
	// Whether the camera can take frames now, and why not.
	readonly availability: RoleAvailability
	// Guide output of the equipment setup and its state; absent when the camera is not the Guide Camera.
	readonly guideOutput?: RoleDevice
	// Mount of the equipment setup, for the declination of the calibration step.
	readonly mount: RoleDevice
	// Camera whose forms are edited; absent when the profile has no saved connection, so the defaults are shown and
	// nothing is kept.
	readonly settings?: CameraIdentity
	// Devices snooped into the guide frame headers.
	readonly snoop: CaptureSnoop
	// Rotator of the equipment setup the guide camera may turn with; absent without one.
	readonly rotator?: RoleDevice
	// Whether the guide camera turns with the rotator, as the Equipment Setup answers it; absent while unanswered.
	readonly guideCameraRotates?: boolean
}

// Label of each durable command, as its outcome is reported.
const COMMAND_LABELS: Readonly<Record<GuidingCommand, string>> = { startGuiding: 'Start guiding', stopGuiding: 'Stop guiding', pause: 'Pause', resume: 'Resume', dither: 'Dither' }

// Dither patterns in menu order.
const DITHER_MODES: readonly GuidingDitherMode[] = ['random', 'spiral', 'golden', 'grid']

// Labels of the dither patterns.
const DITHER_MODE_LABELS: Readonly<Record<GuidingDitherMode, string>> = { random: 'Random', spiral: 'Spiral', golden: 'Golden Spiral', grid: 'Grid' }

// Labels of the tracking modes.
const TRACKING_LABELS: Readonly<Record<GuidingSettings['trackingMode'], string>> = { singleStar: 'Single Star', multiStar: 'Multi Star' }

// Guiding panel sections of a camera.
export function GuidingSections({ device, availability, guideOutput, mount, settings: identity, snoop, rotator, guideCameraRotates }: GuidingTarget) {
	const profiles = useSnapshot(profileState)
	const runtime = useSnapshot(guidingRuntime)
	const operations = useSnapshot(operationsState)
	const control = useSnapshot(controlRuntime)
	const profile = activeProfile(profiles)
	const settings = guidingSettings(profile.settings, identity)
	const exposure = exposureSettings(profile.settings, identity)
	const detection = starDetectionSettings(profile.settings).detector
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = guidingRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	// Calibration the Review Calibration dialog shows; absent while it is closed.
	const [review, setReview] = useState<GuidingCalibrationReviewSource>()
	const capabilities = watchedDeviceState(control, 'camera', device)
	const outputState = watchedDeviceState(control, 'guideOutput', guideOutput?.device)
	const mountState = watchedDeviceState(control, 'mount', mount.device)
	const outputAvailability = guideOutput && roleAvailability('GUIDE_OUTPUT', guideOutput, operations, outputState && !outputState.canPulseGuide ? 'The guide output cannot pulse guide.' : undefined)
	const blocker = running ? undefined : guidingBlocker(availability, outputAvailability, settings)
	const focalLength = effectiveFocalLength(profile.settings.guideTelescope)
	const calibrationInputs = { focalLength, pixelSize: capabilities?.sensor?.pixelSize, guideRate: outputState?.hasGuideRate ? outputState.guideRate.rightAscension : undefined, declination: mountState?.declination }
	const calculateBlocker = guidingCalibrationBlocker(calibrationInputs, exposure.binX)
	const calibrationWarning = guidingCalibrationWarning(calibrationInputs, exposure.binX)
	const calibrationPulse =
		calculateBlocker === undefined && focalLength !== undefined && calibrationInputs.pixelSize !== undefined && calibrationInputs.guideRate !== undefined && calibrationInputs.declination !== undefined
			? guidingCalibrationPulse(focalLength, calibrationInputs.pixelSize, exposure.binX, calibrationInputs.guideRate, calibrationInputs.declination)
			: undefined
	// Pixel scale of the guide frames, in arcseconds per pixel: the session's, else the one the guide optics and the
	// camera give, so it stays known once the session stopped.
	const pixelScale = session?.pixelScale ?? (focalLength !== undefined && calibrationInputs.pixelSize !== undefined ? guidingPixelScale(focalLength, calibrationInputs.pixelSize, exposure.binX) : undefined)
	const saved = useCalibrationCandidates(running ? session : undefined)
	const equipmentMissing = !guideOutput || focalLength === undefined || outputAvailability?.status === 'notSelected' || outputAvailability?.status === 'unsupported'

	// Updates fields of the camera's guiding form.
	function update(patch: Partial<GuidingSettings>) {
		setGuidingSettings(profileState, identity, patch)
	}

	// Changes the guide exposure of the form, and of the running session.
	function changeExposure(exposureTime: number) {
		update({ exposureTime })
		if (session && running) void setGuidingExposure(guidingRuntime, session, exposureTime)
	}

	function start() {
		if (!device || !guideOutput?.device) return
		void startGuidingSession(
			guidingRuntime,
			device.connectionId,
			device.id,
			guidingRequest(
				settings,
				exposure,
				{
					guideOutput: { connectionId: guideOutput.device.connectionId, deviceId: guideOutput.device.id },
					...(mount.device && { mount: { connectionId: mount.device.connectionId, deviceId: mount.device.id } }),
					...(rotator?.device && { rotator: { device: { connectionId: rotator.device.connectionId, deviceId: rotator.device.id }, ...(guideCameraRotates !== undefined && { guideCameraRotates }) } }),
				},
				snoop,
				detection,
				focalLength,
				capabilities,
			),
		)
	}

	// State of the guider in one line: its state while a session lives, why looping cannot start, or how the last ended.
	const state: { readonly tone: PanelStateTone; readonly text: string } =
		running && session
			? { tone: session.state === 'lostLock' ? 'failed' : session.state === 'guiding' ? 'done' : 'running', text: sessionSummaryText(session, pixelScale) }
			: blocker
				? { tone: 'blocked', text: `Not ready: ${blocker}` }
				: session
					? { tone: session.lost || session.failure ? 'failed' : 'idle', text: `Idle · last session: ${sessionStateText(session)}` }
					: { tone: 'idle', text: 'Idle' }

	// How Start Guiding gets its calibration, for the summary of Calibration.
	const calibrationPolicy = settings.recalibrateOnEveryStart ? 'Every start' : settings.autoRestoreCalibration ? 'Restore' : 'When needed'

	return (
		<>
			<PanelState tone={state.tone}>{state.text}</PanelState>
			<CollapsibleSection id="images.guiding.session" title="Run" summary={session && sessionSummaryText(session, pixelScale)}>
				{session && <SessionStatus session={session} pixelScale={pixelScale} />}
				{session && running ? (
					<SessionControls session={session} settings={settings} pending={pending} restorable={saved.candidates?.some(usableCandidate)} calibrationWarning={calibrationWarning} />
				) : (
					<PanelActions actions={[{ id: 'loop', icon: 'play', label: 'Start Looping', primary: true, disabled: blocker !== undefined || pending, reason: blocker && panelActionReason(blocker), onClick: start }]} />
				)}
				<ExposureTimeInput value={settings.exposureTime} exposure={guidingExposureRange(capabilities?.exposure)} disabled={pending} onChange={changeExposure} />
				{blocker && <Notice>{blocker}</Notice>}
				{!running && equipmentMissing && <EquipmentSetupButton />}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				{running && <Notice>While the session runs, only the guide exposure, the dark, and the settle and dither change; the other settings are locked.</Notice>}
				{session && <SessionDetails session={session} pixelScale={pixelScale} onReview={() => setReview({ kind: 'session', sessionId: session.sessionId })} />}
			</CollapsibleSection>
			{session?.star && <StarProfileSection star={session.star} pixelScale={session.pixelScale} frameId={session.frame?.frameId} />}
			{session && running && <SavedCalibrations session={session} saved={saved} onReview={(calibrationId) => setReview({ kind: 'saved', calibrationId })} />}
			<PanelGroupHeading>Settings</PanelGroupHeading>
			<CameraAcquisitionSection
				id="images.guiding.acquisition"
				device={device}
				exposure={exposure}
				capabilities={capabilities}
				defaultOpen={false}
				summary={`${formatExposureTime(settings.exposureTime)} · ${exposure.binX}×${exposure.binY}`}
				description="The guide frames are LIGHTs taken with the guide exposure of Run and the camera settings of Camera Acquisition, shown as the latest frame of the camera and never saved."
			/>
			<DarkSection device={device} session={running ? session : undefined} enabled={settings.useCalibrationLibraryDark} disabled={pending} onEnabled={(useCalibrationLibraryDark) => update({ useCalibrationLibraryDark })} />
			<CameraStarDetectionSection id="images.guiding.star-detection" device={device} defaultOpen={false} description={(detector) => <>Stars are detected with the Star Detection settings ({detector} detector), chosen when looping starts; the guider accepts those of 5 sigma or more.</>} />
			<CollapsibleSection id="images.guiding.tracking" title="Tracking" summary={`${TRACKING_LABELS[settings.trackingMode]} · ${settings.searchRegion} px${settings.stickyLockPosition ? ' · sticky' : ''}`} defaultOpen={false}>
				<SegmentedControl label="Tracking" options={['singleStar', 'multiStar'] as const} value={settings.trackingMode} format={(mode) => TRACKING_LABELS[mode]} disabled={running || pending} onChange={(trackingMode) => update({ trackingMode })} />
				<NumberInput label="Search region" value={settings.searchRegion} min={GUIDING_MINIMUM_SEARCH_REGION} max={GUIDING_MAXIMUM_SEARCH_REGION} step={4} suffix="px" disabled={running || pending} onChange={(searchRegion) => update({ searchRegion: Math.round(searchRegion) })} />
				<Checkbox label="Sticky lock position" checked={settings.stickyLockPosition} disabled={running || pending} onChange={(stickyLockPosition) => update({ stickyLockPosition })} />
				<Notice>The guide star is searched in a square of this side around the lock. A sticky lock stays where it is when guiding starts again, instead of moving to the star.</Notice>
			</CollapsibleSection>
			<CollapsibleSection id="images.guiding.calibration" title="Calibration" summary={`${calibrationPolicy} · ${formatPulse(settings.calibrationPulse)}`} defaultOpen={false}>
				<Checkbox label="Restore a saved calibration that matches" checked={settings.autoRestoreCalibration} disabled={running || pending} onChange={(autoRestoreCalibration) => update({ autoRestoreCalibration })} />
				<Checkbox label="Calibrate again on every start" checked={settings.recalibrateOnEveryStart} disabled={running || pending} onChange={(recalibrateOnEveryStart) => update({ recalibrateOnEveryStart })} />
				<Notice>Every calibration is saved. Start Guiding restores the best one of the same equipment, binning, pixel scale and guide rate, adapted to the declination and the side of the pier; without one, it calibrates.</Notice>
				<Checkbox label="Declination compensation" checked={settings.declinationCompensation} disabled={running || pending} onChange={(declinationCompensation) => update({ declinationCompensation })} />
				<Notice>Scales the RA response of a calibration reused at another declination. Turn it off for a mount that scales its RA guide rate by the declination itself, or one that is not equatorial.</Notice>
				<Checkbox label="Assume DEC orthogonal to RA" checked={settings.assumeDecOrthogonalToRa} disabled={running || pending} onChange={(assumeDecOrthogonalToRa) => update({ assumeDecOrthogonalToRa })} />
				<div className="flex flex-col gap-2">
					<NumberInput label="Calibration step" value={settings.calibrationPulse} min={GUIDING_MINIMUM_PULSE} max={GUIDING_MAXIMUM_PULSE} step={50} suffix="ms" disabled={running || pending} onChange={(calibrationPulse) => update({ calibrationPulse })} className="flex-1" />
					<Button
						variant="secondary"
						disabled={running || pending || calibrationPulse === undefined}
						title={running ? 'Stop the session to change the step' : (calculateBlocker ?? (calibrationPulse === undefined ? undefined : formatPulse(calibrationPulse)))}
						onClick={() => calibrationPulse !== undefined && update({ calibrationPulse })}
					>
						Calculate
					</Button>
				</div>
				{!running && calculateBlocker && <Notice warning={calibrationWarning !== undefined}>{calibrationWarning ?? calculateBlocker}</Notice>}
				<Notice>Calculate sizes the step to move the star about 25 px in 12 RA steps at the declination the mount points at.</Notice>
				<Checkbox label="Reverse DEC output after a meridian flip" checked={settings.reverseDecOutputAfterMeridianFlip} disabled={running || pending} onChange={(reverseDecOutputAfterMeridianFlip) => update({ reverseDecOutputAfterMeridianFlip })} />
				<Notice>Applies when a calibration is flipped for the other side of the pier; leave it off for a mount that reverses it itself.</Notice>
			</CollapsibleSection>
			<CollapsibleSection id="images.guiding.corrections" title="Corrections" summary={`RA ${formatFixed(settings.aggressivenessRA, 2)} · DEC ${formatFixed(settings.aggressivenessDEC, 2)}`} defaultOpen={false}>
				<NumberInput label="RA aggressiveness" value={settings.aggressivenessRA} min={0} max={1} step={0.05} disabled={running || pending} onChange={(aggressivenessRA) => update({ aggressivenessRA })} />
				<NumberInput label="DEC aggressiveness" value={settings.aggressivenessDEC} min={0} max={1} step={0.05} disabled={running || pending} onChange={(aggressivenessDEC) => update({ aggressivenessDEC })} />
				<NumberInput label="RA max pulse" value={settings.maximumPulseRA} min={GUIDING_MINIMUM_PULSE} max={GUIDING_MAXIMUM_PULSE} step={100} suffix="ms" disabled={running || pending} onChange={(maximumPulseRA) => update({ maximumPulseRA })} />
				<NumberInput label="DEC max pulse" value={settings.maximumPulseDEC} min={GUIDING_MINIMUM_PULSE} max={GUIDING_MAXIMUM_PULSE} step={100} suffix="ms" disabled={running || pending} onChange={(maximumPulseDEC) => update({ maximumPulseDEC })} />
				<SegmentedControl
					label="DEC backlash compensation"
					options={['off', 'adaptive'] as const}
					value={settings.decBacklash.enabled ? 'adaptive' : 'off'}
					format={(mode) => (mode === 'off' ? 'Off' : 'Adaptive')}
					disabled={running || pending}
					onChange={(mode) => update({ decBacklash: { ...settings.decBacklash, enabled: mode === 'adaptive' } })}
				/>
				{settings.decBacklash.enabled && (
					<>
						<NumberInput label="Initial backlash" value={settings.decBacklash.initialMs} min={0} max={settings.decBacklash.maximumMs} step={50} suffix="ms" disabled={running || pending} onChange={(initialMs) => update({ decBacklash: { ...settings.decBacklash, initialMs } })} />
						<NumberInput
							label="Largest compensation"
							value={settings.decBacklash.maximumMs}
							min={0}
							max={GUIDING_MAXIMUM_PULSE}
							step={50}
							suffix="ms"
							disabled={running || pending}
							onChange={(maximumMs) => update({ decBacklash: { ...settings.decBacklash, maximumMs, initialMs: Math.min(settings.decBacklash.initialMs, maximumMs) } })}
						/>
						<NumberInput label="Adaptation rate" value={settings.decBacklash.adaptationRate} min={0} max={1} step={0.05} disabled={running || pending} onChange={(adaptationRate) => update({ decBacklash: { ...settings.decBacklash, adaptationRate } })} />
						{session?.calibration && session.calibration.backlash > 0 && !running && (
							<Button variant="secondary" className="self-start" disabled={pending} onClick={() => update({ decBacklash: { ...settings.decBacklash, initialMs: Math.min(Math.round(session.calibration!.backlash), settings.decBacklash.maximumMs) } })}>
								{`Start from the calibration's ${formatPulse(session.calibration.backlash)}`}
							</Button>
						)}
						{session?.decBacklashEstimate !== undefined && <DataRow label="Estimate">{formatPulse(session.decBacklashEstimate)}</DataRow>}
					</>
				)}
				<Notice>Lengthens the first DEC pulse after a reversal by the estimated backlash and learns it from the error that follows, up to the largest compensation; separate from the controller's reversal suppression. The calibration's estimate is one measurement, a starting point only.</Notice>
				<Checkbox label="Stop guiding when the mount slews" checked={settings.stopGuidingOnSlew} disabled={running || pending} onChange={(stopGuidingOnSlew) => update({ stopGuidingOnSlew })} />
			</CollapsibleSection>
			<CollapsibleSection id="images.guiding.settle-and-dither" title="Settle and Dither" summary={`${formatFixed(settings.settle.pixels, 1)} px · ${settings.settle.time} s`} defaultOpen={false}>
				<NumberInput label="Settle within" value={settings.settle.pixels} min={0.1} max={50} step={0.1} suffix="px" disabled={pending} onChange={(pixels) => update({ settle: { ...settings.settle, pixels } })} />
				<NumberInput label="Settle for" value={settings.settle.time} min={0} max={600} step={1} suffix="s" disabled={pending} onChange={(time) => update({ settle: { ...settings.settle, time } })} />
				<NumberInput label="Settle timeout" value={settings.settle.timeout} min={1} max={3600} step={5} suffix="s" disabled={pending} onChange={(timeout) => update({ settle: { ...settings.settle, timeout } })} />
				<NumberInput label="Dither" value={settings.ditherPixels} min={0.1} max={100} step={0.5} suffix="px" disabled={pending} onChange={(ditherPixels) => update({ ditherPixels })} />
				<Select label="Dither pattern" options={DITHER_MODES} value={settings.ditherMode} format={(mode) => DITHER_MODE_LABELS[mode]} disabled={running || pending} onChange={(ditherMode) => update({ ditherMode })} />
				<Checkbox label="Dither in RA only" checked={settings.ditherRaOnly} disabled={pending} onChange={(ditherRaOnly) => update({ ditherRaOnly })} />
				<Checkbox label="Fast recenter after calibration or dither" checked={settings.fastRecenter} disabled={running || pending} onChange={(fastRecenter) => update({ fastRecenter })} />
			</CollapsibleSection>
			<WatchdogSection watchdog={guidingWatchdogSettings(settings)} disabled={pending} onChange={(watchdog) => update({ watchdog })} />
			<CollapsibleSection id="images.guiding.equipment" title="Equipment" summary={`${guideOutput ? (guideOutput.device?.name ?? 'No guide output') : 'Guide Camera only'} · ${focalLength !== undefined ? formatMillimeters(focalLength) : 'no focal length'}`} defaultOpen={false}>
				<EquipmentList>
					<EquipmentItem kind="CAMERA" device={device} />
					<EquipmentItem kind="GUIDE_OUTPUT" device={guideOutput?.device} fallback={guideOutput ? undefined : 'Guide Camera only'} />
				</EquipmentList>
				<DataList>
					<DataRow label="Guide focal length">{focalLength !== undefined ? formatMillimeters(focalLength) : 'Not set'}</DataRow>
					{pixelScale !== undefined && <DataRow label="Pixel scale">{formatPixelScale(arcsec(pixelScale))}</DataRow>}
				</DataList>
				{!running && outputAvailability && outputAvailability.status !== 'ready' && outputAvailability.status !== 'busy' && <Notice>{outputAvailability.message}</Notice>}
				{!running && focalLength === undefined && <Notice>Enter the Guide Telescope in Equipment Setup for the pixel scale of the RMS in arcseconds and the calibration step.</Notice>}
			</CollapsibleSection>
			<GuidingCalibrationReview source={review} pixelScale={session?.pixelScale} onClose={() => setReview(undefined)} />
		</>
	)
}

// Returns the guider state of a session in words: its state while it lives; Lost or Stopped once it ended.
function sessionStateText(session: GuidingSessionSummary): string {
	if (!session.active) return session.lost ? 'Lost' : 'Stopped'
	return GUIDING_STATE_LABELS[session.state]
}

// Returns a length of the guide frame in arcseconds when the pixel scale (arcsec/px) is known, else in pixels.
function formatGuideLength(pixels: number, pixelScale: number | undefined): string {
	return pixelScale === undefined ? formatPixelLength(pixels) : formatArcsec(arcsec(pixels * pixelScale), 2)
}

// Returns the one-line summary of the Session section while collapsed: the state, and the RMS total once guided.
function sessionSummaryText(session: GuidingSessionSummary, pixelScale: number | undefined): string {
	const { rms } = session
	return rms && rms.samples > 0 ? `${sessionStateText(session)} · RMS ${formatGuideLength(rms.total, pixelScale)}` : sessionStateText(session)
}

// Returns whether a saved calibration fits the session, as it is or adapted to the mount.
function usableCandidate(candidate: GuidingCalibrationCandidate): boolean {
	return candidate.status === 'direct' || candidate.status === 'transformed'
}

// Saved calibrations of the equipment of a running session and how each fits it, as the server last told; absent while
// the first read runs or no session runs.
interface CalibrationCandidates {
	// The saved calibrations and how each fits the session.
	readonly candidates?: readonly GuidingCalibrationCandidate[]
	// Why the latest read or action failed.
	readonly error?: string
	// Runs an action on a saved calibration, then reads the list again.
	readonly act: (action: Promise<unknown>) => void
}

// Reads the saved calibrations of the equipment of a running session (absent while none runs): once the first frame
// tells the equipment apart, and again whenever the calibration in use, its generation, whether the run holds the guide
// output, or an action changes them.
function useCalibrationCandidates(session: GuidingSessionSummary | undefined): CalibrationCandidates {
	const [candidates, setCandidates] = useState<readonly GuidingCalibrationCandidate[]>()
	const [error, setError] = useState<string>()
	const [generation, setGeneration] = useState(0)
	const sessionId = session?.sessionId

	useEffect(() => {
		if (!sessionId) {
			setCandidates(undefined)
			setError(undefined)
			return
		}

		let current = true
		loadGuidingCalibrationCandidates(sessionId).then(
			(loaded) => {
				if (!current) return
				setCandidates(loaded.candidates)
				setError(undefined)
			},
			(reason: unknown) => current && setError(reason instanceof Error ? reason.message : String(reason)),
		)

		return () => {
			current = false
		}
	}, [sessionId, session?.frame !== undefined, session?.calibration?.calibrationId, session?.calibration?.generation, session?.guideOutputHeld, generation])

	function act(action: Promise<unknown>) {
		void action.then(
			() => setGeneration((value) => value + 1),
			(reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)),
		)
	}

	return { candidates, error, act }
}

// Labels of the states of the master dark of a session.
const DARK_STATE_LABELS: Readonly<Record<NonNullable<GuidingSessionSummary['darkCalibration']>['state'], string>> = {
	pending: 'Waiting for a frame',
	noCompatibleDark: 'No matching dark',
	selected: 'Chosen',
	applied: 'Subtracted',
	failed: 'Not subtracted',
}

interface DarkSectionProps {
	// Guide camera, whose equipment the darks come from.
	readonly device: EquipmentDevice | undefined
	// Running session, whose dark is shown and changed; absent while none runs.
	readonly session?: GuidingSessionSummary
	// Whether the form subtracts a dark.
	readonly enabled: boolean
	// Whether the dark cannot be changed.
	readonly disabled: boolean
	// Changes whether the form subtracts a dark.
	readonly onEnabled: (enabled: boolean) => void
}

// Master dark of the guide frames: whether the form subtracts one, and for a running session, which one, how it went,
// and the masters matching its frames, of which one can be pinned; collapsed, it summarizes whether and how it subtracts.
function DarkSection({ device, session, enabled, disabled, onEnabled }: DarkSectionProps) {
	const [candidates, setCandidates] = useState<GuidingDarkCandidates['candidates']>([])
	const dark = session?.darkCalibration
	const sessionId = session?.sessionId

	useEffect(() => {
		if (!sessionId) return setCandidates([])
		let current = true
		loadGuidingDarkCandidates(sessionId).then(
			(loaded) => current && setCandidates(loaded.candidates),
			() => current && setCandidates([]),
		)

		return () => {
			current = false
		}
	}, [sessionId, session?.exposure, dark?.state])

	// Changes the form, and the dark of the running session.
	function change(next: boolean) {
		onEnabled(next)
		if (session) void setGuidingDark(guidingRuntime, session, { enabled: next })
	}

	const options = ['auto', ...candidates.map(({ masterId }) => String(masterId))]
	const value = dark?.pinned && dark.masterId !== undefined ? String(dark.masterId) : 'auto'

	return (
		<CollapsibleSection id="images.guiding.dark" title="Dark" summary={!enabled ? 'Off' : dark ? DARK_STATE_LABELS[dark.state] : 'Calibration Library'} defaultOpen={false}>
			<Checkbox label="Subtract a Calibration Library dark" checked={enabled} disabled={disabled} onChange={change} />
			{enabled && <EquipmentNotice device={device} lead="Darks come from" />}
			{session && dark && (
				<>
					<DataList>
						<DataRow label="Dark" tone={dark.state === 'applied' ? 'success' : dark.state === 'failed' ? 'danger' : 'default'}>
							{`${DARK_STATE_LABELS[dark.state]}${dark.masterId !== undefined ? ` · master ${dark.masterId}` : ''}${dark.pinned ? ' (pinned)' : ''}`}
						</DataRow>
					</DataList>
					<Select
						label="Master"
						options={options.includes(value) ? options : [...options, value]}
						value={value}
						format={(option) => {
							if (option === 'auto') return 'Best match'
							const candidate = candidates.find(({ masterId }) => String(masterId) === option)
							return candidate ? `${option} · ${candidate.frames} frames${candidate.temperature !== undefined ? ` · ${formatTemperature(candidate.temperature)}` : ''}` : option
						}}
						disabled={disabled}
						onChange={(option) => void setGuidingDark(guidingRuntime, session, option === 'auto' ? { enabled: true } : { enabled: true, masterId: Number(option) })}
					/>
					{dark.reason && <Notice error={dark.state === 'failed'}>{formatSentence(dark.reason)}</Notice>}
				</>
			)}
			<Notice>A master of the Calibration Library is matched to the frames by size, binning, gain, offset, temperature and the exact exposure time; without a match the frames are guided without one. The preview shows the frames as taken.</Notice>
		</CollapsibleSection>
	)
}

interface SavedCalibrationsProps {
	// Living session whose equipment the calibrations are of.
	readonly session: GuidingSessionSummary
	// Saved calibrations of its equipment, as the panel reads them.
	readonly saved: CalibrationCandidates
	// Opens the review of a saved calibration.
	readonly onReview: (calibrationId: string) => void
}

// Saved calibrations of the equipment of a session, newest usable first, each with how it fits the session now.
function SavedCalibrations({ session, saved: { candidates, error, act }, onReview }: SavedCalibrationsProps) {
	const timeZone = useActiveTimeZone()
	const guiding = session.guideOutputHeld
	const usable = candidates?.filter(usableCandidate).length

	return (
		<CollapsibleSection id="images.guiding.saved-calibrations" title="Saved Calibrations" summary={candidates && (candidates.length === 0 ? 'None' : `${usable} of ${candidates.length} fit`)} defaultOpen={false}>
			{candidates?.length === 0 && <Notice>No calibration of this equipment is saved yet{session.frame ? '' : ', or no frame was taken yet to compare it with'}.</Notice>}
			{candidates?.map((candidate) => {
				const fits = usableCandidate(candidate)
				const inUse = session.calibration?.storedId === candidate.calibrationId

				return (
					<div key={candidate.calibrationId} className="flex flex-col gap-1 border-b border-line-100 pb-2 last:border-b-0">
						<span className="text-sm text-ink-100 tabular-nums">{`${formatZonedDateTime(candidate.createdAt, timeZone, false)}${candidate.quality ? ` · ${CALIBRATION_QUALITY_LABELS[candidate.quality]}` : ''}${inUse ? ' · in use' : ''}`}</span>
						<span className={fits ? 'text-xs text-success' : 'text-xs text-ink-300'}>
							{CALIBRATION_CANDIDATE_LABELS[candidate.status]}
							{!fits && candidate.reasons.length > 0 && `: ${formatList(candidate.reasons.map((reason) => CALIBRATION_REJECTION_LABELS[reason]))}`}
						</span>
						<Actions>
							{candidate.status !== 'invalid' && (
								<Button variant="secondary" onClick={() => onReview(candidate.calibrationId)}>
									Review
								</Button>
							)}
							{fits && !inUse && (
								<Button variant="secondary" disabled={guiding} title={guiding ? 'Stop guiding to restore another calibration' : undefined} onClick={() => act(restoreGuidingCalibration(guidingRuntime, session, candidate.calibrationId))}>
									Restore
								</Button>
							)}
							{candidate.status !== 'invalid' && (
								<Button variant="secondary" onClick={() => act(setSavedCalibrationDisabled(candidate.calibrationId, candidate.status !== 'disabled'))}>
									{candidate.status === 'disabled' ? 'Enable' : 'Disable'}
								</Button>
							)}
						</Actions>
					</div>
				)
			})}
			{error && <Notice error>{formatSentence(error)}</Notice>}
		</CollapsibleSection>
	)
}

interface SessionControlsProps {
	// Running session.
	readonly session: GuidingSessionSummary
	// Guiding form, for the settle and dither of the commands.
	readonly settings: Readonly<GuidingSettings>
	// Whether a command of this tab waits for the server.
	readonly pending: boolean
	// Whether a saved calibration fits the session; undefined while unknown.
	readonly restorable?: boolean
	// Why a calibration started now would fail; undefined when nothing says it would.
	readonly calibrationWarning?: string
}

// Commands of a running session, those of its state only, as actions of the panel header: Stop Looping first, then
// Start Guiding or Stop Guiding in one place, and the commands of the state after them; a durable command still running
// disables the others. The start command is named by what it will do: it calibrates when the form asks for it on every
// start, or when the session has no calibration and none of the saved ones will be restored. Clear Calibration asks
// first. Under the session status stay the warning of a calibration that would fail and how to select the star.
function SessionControls({ session, settings, pending, restorable, calibrationWarning }: SessionControlsProps) {
	// Whether the confirmation of Clear Calibration is open.
	const [clearing, setClearing] = useState(false)
	const busy = pending || session.command?.state === 'running'
	const guiding = session.guideOutputHeld
	const paused = session.state === 'paused'
	const calibrates = settings.recalibrateOnEveryStart || (!session.calibrated && !(settings.autoRestoreCalibration && restorable !== false))
	const actions: PanelAction[] = [{ id: 'loop', icon: 'stop', label: 'Stop Looping (stops the guide exposures and ends the session)', primary: true, disabled: pending, onClick: () => void stopGuidingSession(guidingRuntime, session) }]

	if (guiding) {
		actions.push({ id: 'guide', icon: 'stop', badge: 'guideStar', label: 'Stop Guiding (keeps looping)', primary: true, disabled: pending, onClick: () => void stopGuiding(guidingRuntime, session) })

		if (paused) {
			actions.push({ id: 'pause', icon: 'play', label: 'Resume', disabled: busy, onClick: () => void resumeGuiding(guidingRuntime, session, { ...settings.settle }) })
		} else if (session.state !== 'calibrating') {
			actions.push(
				{ id: 'pause', icon: 'pause', badge: 'guideOutput', label: 'Pause Corrections (keeps the exposures)', disabled: busy, onClick: () => void pauseGuiding(guidingRuntime, session, 'corrections') },
				{ id: 'pauseAll', icon: 'pause', label: 'Pause All (pauses the exposures too)', disabled: busy, onClick: () => void pauseGuiding(guidingRuntime, session, 'all') },
				{
					id: 'dither',
					icon: 'move',
					label: 'Dither',
					disabled: busy || session.state !== 'guiding',
					reason: busy ? undefined : session.state === 'lostLock' ? 'available once the star is found again' : 'available while guiding',
					onClick: () => void ditherGuiding(guidingRuntime, session, guidingDitherRequest(settings)),
				},
			)
		}
	} else {
		actions.push({ id: 'guide', icon: 'play', badge: 'guideStar', label: calibrates ? 'Calibrate and Guide' : 'Start Guiding', primary: true, disabled: busy, onClick: () => void startGuiding(guidingRuntime, session, guidingStartRequest(settings)) })
		if (!calibrates) actions.push({ id: 'recalibrate', icon: 'play', badge: 'refresh', label: 'Force Recalibrate', disabled: busy, onClick: () => void startGuiding(guidingRuntime, session, guidingStartRequest(settings, true)) })
		actions.push({ id: 'selectStar', icon: 'guideStar', badge: 'search', label: 'Auto Select Star', disabled: busy, onClick: () => void selectGuidingTarget(guidingRuntime, session) })
		if (session.lockPosition) actions.push({ id: 'clearStar', icon: 'guideStar', badge: 'close', label: 'Clear Star', disabled: busy, onClick: () => void clearGuidingTarget(guidingRuntime, session) })
		if (session.calibrated) actions.push({ id: 'clearCalibration', icon: 'trash', label: 'Clear Calibration', disabled: busy, onClick: () => setClearing(true) })
	}

	// Clears the calibration of the session once confirmed.
	function clearCalibration() {
		setClearing(false)
		void clearGuidingCalibration(guidingRuntime, session)
	}

	return (
		<>
			<PanelActions actions={actions} />
			{!guiding && calibrates && calibrationWarning && <Notice warning>{calibrationWarning}</Notice>}
			{!guiding && <Notice>{session.lockPosition ? 'Click another star on the current frame to move the lock to it.' : 'Click a star on the current frame to select it.'}</Notice>}
			<Modal open={clearing} onClose={() => setClearing(false)} title="Clear the calibration?" className="max-w-md">
				<div className="m-0 text-sm leading-5 text-ink-200">The session forgets the calibration it uses, so the next Start Guiding restores a saved one or calibrates again. The saved calibrations are kept.</div>
				<ModalActions>
					<Button variant="secondary" onClick={() => setClearing(false)} data-autofocus>
						Cancel
					</Button>
					<Button onClick={clearCalibration}>Clear Calibration</Button>
				</ModalActions>
			</Modal>
		</>
	)
}

interface SessionStatusProps {
	readonly session: GuidingSessionSummary
	// Pixel scale of the guide frames, in arcseconds per pixel; absent while unknown.
	readonly pixelScale?: number
}

// Status of a session, under the state line of the panel: the progress of the guide exposure, the RMS total
// as the panel's Readout once it guided, the legs of a running calibration, or, while the session lives, the failure of
// the last one with what to do about it, and why the session stopped guiding or ended.
function SessionStatus({ session, pixelScale }: SessionStatusProps) {
	const { rms, calibrationFailure } = session
	const calibrating = session.state === 'calibrating'

	return (
		<>
			{session.active && <FrameProgress exposure={session.exposureProgress} />}
			{session.watchdog && <WatchdogStatus watchdog={session.watchdog} />}
			{rms && rms.samples > 0 && !calibrating && <GuidingReadouts session={session} pixelScale={pixelScale} />}
			{calibrating && session.calibrating && (
				<>
					<DataList>
						<DataRow label="Step">{GUIDING_CALIBRATION_PHASE_LABELS[session.calibrating.phase]}</DataRow>
					</DataList>
					<CalibrationProgress progress={session.calibrating} />
				</>
			)}
			{session.active && !calibrating && calibrationFailure && <CalibrationFailure failure={calibrationFailure} />}
			{session.interruption && <Notice error>The mount slewed while guiding, commanded outside Nebulosa, so guiding stopped and the star was cleared. Select a star and start guiding again.</Notice>}
			{session.failure && <Notice error>{session.failure.error ? guidingCommandErrorText(session.failure.error) : `The session ended: ${GUIDING_FAILURE_REASONS[session.failure.reason]}.`}</Notice>}
		</>
	)
}

// Readouts of a session that guided: the RMS total, RA, and DEC of its last steps, and the pulses of its last step.
function GuidingReadouts({ session, pixelScale }: SessionStatusProps) {
	const last = useSnapshot(guidingRuntime).telemetry[session.sessionId]?.at(-1)
	const { rms } = session
	if (!rms) return null

	return (
		<ReadoutGrid>
			<Readout label="RMS total" caption={`last ${rms.samples === 1 ? 'step' : `${rms.samples} steps`}`}>
				{formatGuideLength(rms.total, pixelScale)}
			</Readout>
			<Readout label="Last pulse" caption={last ? `RA ${last.ra.direction ?? 'none'} · DEC ${last.dec.direction ?? 'none'}` : undefined}>
				{last ? `${formatPulse(last.ra.duration)} · ${formatPulse(last.dec.duration)}` : MISSING}
			</Readout>
			<Readout label="RMS RA">{formatGuideLength(rms.ra, pixelScale)}</Readout>
			<Readout label="RMS DEC">{formatGuideLength(rms.dec, pixelScale)}</Readout>
		</ReadoutGrid>
	)
}

// How the run stands against each criterion its watchdog watches, a tripped one in the warning tone.
function WatchdogStatus({ watchdog }: { readonly watchdog: NonNullable<GuidingSessionSummary['watchdog']> }) {
	// The seconds without data grow between the evaluations the server publishes.
	const now = useNow(watchdog.criteria.noData?.value !== undefined)
	const elapsed = (now - watchdog.at) / 1000

	return (
		<DataList>
			{GUIDING_WATCHDOG_ORDER.map((criterion) => {
				const state = watchdog.criteria[criterion]
				if (!state) return null
				return (
					<DataRow key={criterion} label={GUIDING_WATCHDOG_LABELS[criterion]} tone={state.status === 'tripped' ? 'warning' : 'default'}>
						{guidingWatchdogText(criterion, state, elapsed)}
					</DataRow>
				)
			})}
		</DataList>
	)
}

interface WatchdogSectionProps {
	// Watchdog of the guiding form.
	readonly watchdog: GuidingWatchdogSettings
	// Whether the form cannot be changed now.
	readonly disabled: boolean
	// Replaces the watchdog of the form.
	readonly onChange: (watchdog: GuidingWatchdogSettings) => void
}

// Watchdog section of the guiding form: each criterion with its checkbox and thresholds, applied from the next Start
// Guiding.
function WatchdogSection({ watchdog, disabled, onChange }: WatchdogSectionProps) {
	const { noData, error, rms, starMass, lostFrames } = watchdog
	const enabled = GUIDING_WATCHDOG_ORDER.filter((criterion) => watchdog[criterion].enabled).length

	// Replaces fields of one criterion.
	function change<K extends keyof GuidingWatchdogSettings>(criterion: K, patch: Partial<GuidingWatchdogSettings[K]>) {
		onChange({ ...watchdog, [criterion]: { ...watchdog[criterion], ...patch } })
	}

	return (
		<CollapsibleSection id="images.guiding.watchdog" title="Watchdog" summary={enabled === 0 ? 'Off' : `${enabled} of ${GUIDING_WATCHDOG_ORDER.length} on`} defaultOpen={false}>
			<Checkbox label="Warn without guide data" checked={noData.enabled} disabled={disabled} onChange={(on) => change('noData', { enabled: on })} />
			{noData.enabled && <NumberInput label="No frame for" value={noData.seconds} min={5} max={3600} step={5} suffix="s" disabled={disabled} onChange={(seconds) => change('noData', { seconds })} />}
			<Checkbox label="Warn on a large error" checked={error.enabled} disabled={disabled} onChange={(on) => change('error', { enabled: on })} />
			{error.enabled && (
				<>
					<NumberInput label="Error above" value={error.arcseconds} min={0.1} max={60} step={0.1} suffix="″" disabled={disabled} onChange={(arcseconds) => change('error', { arcseconds })} />
					<NumberInput label="Held for" value={error.seconds} min={1} max={3600} step={5} suffix="s" disabled={disabled} onChange={(seconds) => change('error', { seconds })} />
				</>
			)}
			<Checkbox label="Warn on a high RMS" checked={rms.enabled} disabled={disabled} onChange={(on) => change('rms', { enabled: on })} />
			{rms.enabled && <NumberInput label="RMS above" value={rms.arcseconds} min={0.1} max={60} step={0.1} suffix="″" disabled={disabled} onChange={(arcseconds) => change('rms', { arcseconds })} />}
			<Checkbox label="Warn on a star mass drop" checked={starMass.enabled} disabled={disabled} onChange={(on) => change('starMass', { enabled: on })} />
			{starMass.enabled && <NumberInput label="Mass below" value={starMass.percent} min={1} max={99} step={5} suffix="%" disabled={disabled} onChange={(percent) => change('starMass', { percent })} />}
			<Checkbox label="Warn on lost frames" checked={lostFrames.enabled} disabled={disabled} onChange={(on) => change('lostFrames', { enabled: on })} />
			{lostFrames.enabled && (
				<>
					<NumberInput label="Lost at least" value={lostFrames.percent} min={1} max={100} step={5} suffix="%" disabled={disabled} onChange={(percent) => change('lostFrames', { percent })} />
					<NumberInput label="Of the last" value={lostFrames.frames} min={2} max={500} step={1} suffix="frames" disabled={disabled} onChange={(frames) => change('lostFrames', { frames: Math.round(frames) })} />
				</>
			)}
			<Notice>The watchdog only warns, once per episode, and stops nothing. It judges the run while guiding, after each dither settles; the mass is compared with the star's when guiding settled. Error and RMS need the guide telescope of the Equipment Setup. Changes apply from the next Start Guiding.</Notice>
		</CollapsibleSection>
	)
}

// The last calibration that failed: what went wrong, where, the legs as it left them, and what to do about it. The
// progress of its last step reports the failed phase, so the legs are drawn at the phase it failed in.
function CalibrationFailure({ failure }: { readonly failure: GuidingCalibrationFailureSummary }) {
	const { problem, remedy } = GUIDING_CALIBRATION_FAILURES[failure.code]
	const label = failure.phase === 'idle' || failure.phase === 'completed' || failure.phase === 'failed' ? undefined : GUIDING_CALIBRATION_PHASE_LABELS[failure.phase]
	// The phase label in the middle of a sentence: its first letter lowercased, the axis names kept.
	const phase = label && label[0].toLowerCase() + label.slice(1)

	return (
		<>
			<Notice error>{`Calibration failed${phase ? ` while ${phase}` : ''}: ${problem}`}</Notice>
			{failure.progress && <CalibrationProgress progress={{ ...failure.progress, phase: failure.phase }} failed />}
			<Notice>{remedy}</Notice>
		</>
	)
}

interface SessionDetailsProps {
	readonly session: GuidingSessionSummary
	// Pixel scale of the guide frames, in arcseconds per pixel; absent while unknown.
	readonly pixelScale?: number
	// Opens the review of the calibration the session uses.
	readonly onReview: () => void
}

// Details of a session under its status: the settling, the lock, the calibration in use with its review, and the
// outcome of the latest command; a failed start whose calibration failed is told by the failure above, not again here.
function SessionDetails({ session, pixelScale, onReview }: SessionDetailsProps) {
	const { calibration, command } = session
	const failureShown = command?.state === 'failed' && command.command === 'startGuiding' && session.calibrationFailure !== undefined

	return (
		<>
			<DataList>
				{session.settling && session.state !== 'calibrating' && <DataRow label="Settling">{session.dithering ? 'After a dither' : 'Yes'}</DataRow>}
				{session.lockPosition && <DataRow label="Lock">{formatPixelPosition(session.lockPosition[0], session.lockPosition[1])}</DataRow>}
				{calibration && (
					<>
						<DataRow label="Calibration" tone={CALIBRATION_QUALITY_TONES[calibration.assessment.quality]}>
							{`${calibration.origin === 'restored' ? 'Restored' : 'Solved'} · ${CALIBRATION_QUALITY_LABELS[calibration.assessment.quality]}`}
						</DataRow>
						<DataRow label="Calibrated at">{formatCalibrationPlace(calibration.source)}</DataRow>
						{calibration.transformations.length > 0 && <DataRow label="Adapted">{formatCalibrationAdaptation(calibration)}</DataRow>}
						<DataRow label="RA rate">{`${formatCalibrationRate(calibration.raRate, pixelScale)} at ${formatDegrees(calibration.raAngle, 1)}`}</DataRow>
						<DataRow label="DEC rate">{`${formatCalibrationRate(calibration.decRate, pixelScale)} at ${formatDegrees(calibration.decAngle, 1)}`}</DataRow>
						{calibration.backlash > 0 && <DataRow label="DEC backlash">{formatPulse(calibration.backlash)}</DataRow>}
					</>
				)}
				{command && (
					<DataRow label={COMMAND_LABELS[command.command]} tone={command.state === 'failed' ? 'danger' : command.state === 'succeeded' ? 'success' : 'default'}>
						{command.state === 'running' ? 'Running' : command.state === 'succeeded' ? 'Done' : 'Failed'}
					</DataRow>
				)}
			</DataList>
			{command?.state === 'failed' && command.error && !failureShown && <Notice error>{guidingCommandErrorText(command.error)}</Notice>}
			{calibration && calibration.warnings.length > 0 && <Notice>{guidingCalibrationWarningsText(calibration.warnings)}</Notice>}
			{calibration && (
				<Button variant="secondary" className="self-start" onClick={onReview}>
					Review Calibration
				</Button>
			)}
			{calibration && !calibration.saved && <Notice error>{formatSentence(`The calibration was not saved for later sessions${calibration.saveError ? `: ${calibration.saveError}` : ''}`)}</Notice>}
		</>
	)
}
