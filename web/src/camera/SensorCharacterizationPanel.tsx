import type { CaptureSnoop, DeviceSummary, SensorCharacterizationRecord, SensorCharacterizationSessionSummary, SensorCharacterizationState, SensorLightSource } from 'api'
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { EquipmentItem, EquipmentList } from '../equipment-control/EquipmentList'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { EquipmentNotice, useEquipmentWarning } from '../equipment/EquipmentNotice'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import { equipmentName, inventoryState } from '../equipment/inventory'
import type { RoleDevice } from '../equipment/useEquipment'
import { formatDateTime, formatDuration, formatFixed, formatPercent, formatSentence, formatTemperature, MISSING } from '../format'
import { cameraTabKey } from '../images/cameratabs'
import { imagesState, selectImageTool } from '../images/images'
import { useActiveTimeZone } from '../location/useLocation'
import { operationsState } from '../operations'
import { activeProfile, exposureSettings, profileState } from '../profile/profile'
import type { CameraIdentity } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { type PanelAction, panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { Actions } from '../ui/Actions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { IconButton } from '../ui/IconButton'
import { Modal, ModalActions } from '../ui/Modal'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { ProgressBar } from '../ui/ProgressBar'
import { SegmentedControl } from '../ui/SegmentedControl'
import { useNow } from '../useNow'
import { cameraKey, fitExposure, frameProgress } from './capture'
import { FrameProgress } from './FrameProgress'
import {
	continueSensorCharacterization,
	deleteSensorResult,
	loadSensorResults,
	lowConfidence,
	operatingPointText,
	SENSOR_PLANE_LABELS,
	SENSOR_STATE_LABELS,
	sensorCharacterizationRunning,
	sensorCharacterizationRuntime,
	sensorDiagnosticLines,
	sensorFigureNotes,
	sensorFigures,
	sensorOutcome,
	sensorPlanDuration,
	sensorPlanFrames,
	sensorPlanText,
	type SensorPlaneFigures,
	sensorPreflight,
	sensorResults,
	startSensorCharacterization,
	stopSensorCharacterization,
} from './sensorcharacterization'
import { SessionStateText } from './SessionStateText'
import { matchingCharacterization, type SensorPoint } from './skylimited'

// Contextual panel sections of Sensor Characterization, a camera operation of the Images camera tabs: it measures the
// conversion gain, read noise, full well, dark current, and linearity of the tab's camera at the gain, offset, binning,
// and readout mode of Camera Acquisition, and keeps the result for the camera's equipment. The session leads: before
// Start, the one sentence of what Start measures with what light and darkness, how long it takes, and the result it
// replaces, or why it cannot start; while it runs, its state, the manual step it waits for with Continue, its progress
// and the time elapsed; once it ended, what it kept, with the result itself when it completed. Then the light (the setup's
// flat panel at a brightness, or a source the operator sets up), the darkness (the setup's cover, or a cap the operator
// puts on), the operating point with the temperature of a cooled camera and the plan, both read-only with the values a
// running session applied, and the other results kept for this camera. A run takes 10 to 30 minutes, longer with the
// darks of the dark current; Stop discards its frames, so it asks first once the session took any.

// Sources of the light of the flats in display order.
const LIGHT_SOURCES: readonly SensorLightSource[] = ['panel', 'manual']

// Shortest exposure, in seconds, whose own progress the session shows: shorter frames, such as the bias, end before a bar
// could tell anything.
const FRAME_PROGRESS_MINIMUM = 1

// Text of the Results section of a camera that has none.
const NO_RESULT = 'No result yet: Start measures the operating point above.'

// Properties of the panel.
export interface SensorCharacterizationTarget {
	// Camera, when present on the watched connection.
	readonly device?: DeviceSummary
	// Whether the camera can take frames now, and why not.
	readonly availability: RoleAvailability
	// Flat panel and cover of the setup and their state; absent for a camera without a role.
	readonly flatPanel?: RoleDevice
	readonly cover?: RoleDevice
	// Camera whose Camera Acquisition settings the frames take.
	readonly settings?: CameraIdentity
	// Devices snooped into the frame headers.
	readonly snoop: CaptureSnoop
}

// Sensor Characterization panel sections of a camera.
export function SensorCharacterizationSections({ device, availability, flatPanel, cover, settings: identity, snoop }: SensorCharacterizationTarget) {
	const runtime = useSnapshot(sensorCharacterizationRuntime)
	const control = useSnapshot(controlRuntime)
	const operations = useSnapshot(operationsState)
	const inventory = useSnapshot(inventoryState)
	const timeZone = useActiveTimeZone()
	const profile = activeProfile(useSnapshot(profileState))
	const form = exposureSettings(profile.settings, identity)
	const capabilities = watchedDeviceState(control, 'camera', device)
	// Settings the frames are taken at: those of Camera Acquisition fitted to the camera, as its captures are, so a result
	// is kept for the operating point the lights of Camera Acquisition match.
	const exposure = fitExposure(form, capabilities)
	const panelAssigned = flatPanel !== undefined && flatPanel.status !== 'notSelected'
	const coverAssigned = cover !== undefined && cover.status !== 'notSelected'
	const panelState = panelAssigned ? watchedDeviceState(control, 'flatPanel', flatPanel.device) : undefined
	const coverState = coverAssigned ? watchedDeviceState(control, 'cover', cover.device) : undefined
	const [light, setLight] = useState<SensorLightSource>('panel')
	const [brightness, setBrightness] = useState<number>()
	const [useCover, setUseCover] = useState(true)
	const [cool, setCool] = useState(false)
	const [temperature, setTemperature] = useState(-10)
	const [darkCurrent, setDarkCurrent] = useState(false)
	const [keepFrames, setKeepFrames] = useState(false)
	const [confirmingStop, setConfirmingStop] = useState(false)
	// Readout of the session, which takes the focus of a control the start of a session replaced.
	const readout = useRef<HTMLDivElement>(null)
	const equipmentWarning = useEquipmentWarning(device)
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = sensorCharacterizationRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const { records, error: resultsError } = useSensorResults(device?.equipmentId, session?.characterizationId)
	// Values the running session applied, shown read-only in place of the form.
	const applied = running ? session : undefined
	// The panel lights the flats only when the setup assigns one; otherwise the light is the operator's.
	const usePanel = panelAssigned && light === 'panel'
	const source: SensorLightSource = usePanel ? 'panel' : 'manual'
	const coverUsed = useCover && coverAssigned
	const cooling = cool && capabilities?.canSetTemperature === true
	// Brightness the flats take: the one chosen, else the panel's own, or its brightest when it is dark, which lights nothing.
	const shownBrightness = brightness ?? (panelState && (panelState.intensity.value > panelState.intensity.min ? panelState.intensity.value : panelState.intensity.max))
	const panelAvailability = usePanel ? roleAvailability('FLAT_PANEL', flatPanel, operations) : undefined
	const coverAvailability = coverUsed ? roleAvailability('COVER', cover, operations, coverState && !coverState.canPark ? 'The cover cannot be opened and closed.' : undefined) : undefined
	const point: SensorPoint = { gain: exposure.gain, offset: exposure.offset, ...(exposure.frameFormat && { readoutMode: exposure.frameFormat }), binX: exposure.binX, binY: exposure.binY }
	const shownPoint: SensorPoint = applied ? { gain: applied.capture.gain, offset: applied.capture.offset, ...(applied.capture.frameFormat && { readoutMode: applied.capture.frameFormat }), binX: applied.capture.binX, binY: applied.capture.binY } : point
	const pointText = operatingPointText(shownPoint)
	// Result of this operating point a new one replaces.
	const replaced = matchingCharacterization(records, point)
	const blocker = running
		? undefined
		: availability.status !== 'ready'
			? availability.message
			: panelAvailability && panelAvailability.status !== 'ready'
				? panelAvailability.message
				: coverAvailability && coverAvailability.status !== 'ready'
					? coverAvailability.message
					: point.binX !== point.binY
						? 'Use the same binning on both axes in Camera Acquisition.'
						: undefined
	// A camera linked to no equipment cannot keep a result; EquipmentNotice says why and opens the Inventory when it knows.
	const unlinked = device?.equipmentId === undefined ? 'Link the camera to an equipment in the Inventory of the Equipment Setup: the result is kept for it.' : undefined
	const startBlocker = blocker ?? (equipmentWarning === undefined ? unlinked : `${equipmentWarning}.`)
	const preflight = sensorPreflight({
		point: pointText,
		light: source,
		...(usePanel && shownBrightness !== undefined && { brightness: shownBrightness }),
		cover: coverUsed,
		...(cooling && { temperature }),
		darkCurrent,
		...(device?.equipmentId !== undefined && { equipment: equipmentName(inventory.equipment, device.equipmentId) }),
		...(replaced && { replaces: formatDateTime(replaced.measuredAt, timeZone, false) }),
	})
	// Result a completed session stored, shown with it; the Results section lists the others.
	const latest = session?.state === 'completed' ? records?.find((record) => record.characterizationId === session.characterizationId) : undefined
	const others = records?.filter((record) => record !== latest)
	const shownSource = applied?.light ?? source
	const shownCover = applied ? applied.cover !== undefined : coverUsed

	// Starts a session at the settings of Camera Acquisition.
	function start() {
		if (!device) return
		const { gain, offset, frameFormat, binX, binY } = exposure
		void startSensorCharacterization(sensorCharacterizationRuntime, device.connectionId, device.id, {
			capture: { gain, offset, frameFormat, binX, binY },
			light: source,
			...(usePanel && flatPanel.device && { panel: { connectionId: flatPanel.device.connectionId, deviceId: flatPanel.device.id } }),
			...(usePanel && shownBrightness !== undefined && { brightness: shownBrightness }),
			...(coverUsed && cover.device && { cover: { connectionId: cover.device.connectionId, deviceId: cover.device.id } }),
			...(cooling && { temperature }),
			darkCurrent,
			keepFrames,
			snoop,
		})
	}

	// Stops the session: at once before its first frame, else once the operator confirms discarding its frames.
	function stop() {
		if (!session) return
		if (session.frames > 0) setConfirmingStop(true)
		else void stopSensorCharacterization(sensorCharacterizationRuntime, session)
	}

	const ending = session?.state === 'stopping' || session?.state === 'restoring'
	const actions: PanelAction[] =
		running && session
			? [session.state === 'stopping' ? { id: 'run', icon: 'stop', label: 'Stopping', primary: true, disabled: true } : { id: 'run', icon: 'stop', label: 'Stop (nothing is kept, and the frames are deleted)', primary: true, disabled: pending || ending, onClick: stop }]
			: [{ id: 'run', icon: 'play', label: session ? 'Start Again' : 'Start', primary: true, disabled: startBlocker !== undefined || pending || device === undefined, reason: startBlocker && panelActionReason(startBlocker), onClick: start }]

	return (
		<>
			<CollapsibleSection id="images.sensor-characterization.session" title={running ? 'Current Session' : session ? 'Last Session' : 'Session'} summary={session && SENSOR_STATE_LABELS[session.state]}>
				{session && <SessionState session={session} readout={readout} equipment={equipmentName(inventory.equipment, session.cameraId)} result={latest} />}
				<PanelActions actions={actions} />
				{running && session?.pending && (
					<Actions>
						<Button disabled={pending} onClick={() => void continueSensorCharacterization(sensorCharacterizationRuntime, session, session.pending!.stepId)}>
							Continue
						</Button>
					</Actions>
				)}
				{!running && (blocker ? <Notice>{blocker}</Notice> : equipmentWarning === undefined && <Notice>{unlinked ?? preflight}</Notice>)}
				{!running && equipmentWarning !== undefined && <EquipmentNotice device={device} lead="The result will be kept for" />}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				<Modal open={confirmingStop && running} onClose={() => setConfirmingStop(false)} title="Stop and discard the frames?" className="max-w-md">
					<div className="m-0 text-sm leading-5 text-ink-200">{session && `The ${session.frames} ${session.frames === 1 ? 'frame' : 'frames'} taken so far are deleted, and nothing is kept for ${pointText}.`}</div>
					<ModalActions>
						<Button variant="secondary" onClick={() => setConfirmingStop(false)} data-autofocus>
							Cancel
						</Button>
						<Button
							variant="danger"
							onClick={() => {
								setConfirmingStop(false)
								if (session) void stopSensorCharacterization(sensorCharacterizationRuntime, session)
							}}
						>
							Stop and Discard
						</Button>
					</ModalActions>
				</Modal>
			</CollapsibleSection>
			<CollapsibleSection id="images.sensor-characterization.equipment" title="Equipment" summary={`${shownSource === 'panel' ? 'Panel' : 'Your source'} · ${shownCover ? 'Cover' : 'Cap'}`}>
				<EquipmentList>
					<EquipmentItem kind="CAMERA" device={device} />
					<EquipmentItem kind="FLAT_PANEL" device={flatPanel?.device} fallback={panelAssigned ? 'Unavailable' : flatPanel === undefined ? 'Not used' : undefined} />
					<EquipmentItem kind="COVER" device={cover?.device} fallback={coverAssigned ? 'Unavailable' : cover === undefined ? 'Not used' : undefined} />
				</EquipmentList>
				{!running && (!panelAssigned || !coverAssigned) && flatPanel !== undefined && <EquipmentSetupButton />}
				{applied ? (
					<DataList>
						<DataRow label="Light">{applied.light === 'panel' ? `Flat panel${applied.brightness === undefined ? '' : ` at ${applied.brightness}`}` : 'Your source'}</DataRow>
						<DataRow label="Darkness">{applied.cover === undefined ? 'Your cap' : applied.light === 'panel' ? 'Cover, always closed' : 'Cover for the darks'}</DataRow>
					</DataList>
				) : (
					<FormControls readout={readout}>
						<SegmentedControl
							label="Light of the flats"
							options={LIGHT_SOURCES}
							value={source}
							disabled={pending}
							format={(option) => (option === 'panel' ? 'Flat panel' : 'Your source')}
							disabledReason={(option) => (option === 'panel' && !panelAssigned ? (flatPanel === undefined ? 'Only the Main Camera of the equipment setup uses its flat panel' : 'No flat panel is assigned in the Equipment Setup') : undefined)}
							onChange={setLight}
						/>
						{usePanel && panelState && <NumberInput label="Panel brightness" min={panelState.intensity.min} max={panelState.intensity.max} step={panelState.intensity.step || 1} value={shownBrightness ?? panelState.intensity.min} disabled={pending} onChange={setBrightness} />}
						<Notice>{usePanel ? 'The exposure sets each level at this brightness, from a few percent to most of the full scale.' : 'When asked, light the telescope with a steady, even source, such as your own panel or an evenly lit screen.'}</Notice>
						{coverAssigned && <Checkbox label={usePanel ? 'Close the cover for the whole session' : 'Use the cover for the bias and darks'} checked={useCover} disabled={pending} onChange={setUseCover} />}
						<Notice>{darknessText(source, coverUsed)}</Notice>
					</FormControls>
				)}
				{flatPanel === undefined && <Notice>Only the Main Camera of the equipment setup uses its flat panel and cover: with this camera you light the telescope and cap it yourself.</Notice>}
			</CollapsibleSection>
			<CollapsibleSection id="images.sensor-characterization.plan" title="Operating Point" summary={pointText}>
				<DataList>
					<DataRow label="Gain">{shownPoint.gain}</DataRow>
					<DataRow label="Offset">{shownPoint.offset}</DataRow>
					{shownPoint.readoutMode && <DataRow label="Readout mode">{shownPoint.readoutMode}</DataRow>}
					<DataRow label="Binning">{`${shownPoint.binX}×${shownPoint.binY}`}</DataRow>
				</DataList>
				{applied ? (
					<DataList>
						{applied.targetTemperature !== undefined && <DataRow label="Cooled to">{formatTemperature(applied.targetTemperature)}</DataRow>}
						<DataRow label="Dark current">{applied.darkCurrent ? 'Measured' : 'Not measured'}</DataRow>
						<DataRow label="Frames">{applied.keepFrames ? 'Kept once analyzed' : 'Deleted once analyzed'}</DataRow>
					</DataList>
				) : (
					<>
						<Notice>Camera Acquisition sets these, and each operating point keeps its own result.</Notice>
						{device && (
							<Actions>
								<Button variant="secondary" onClick={() => selectImageTool(imagesState, cameraTabKey(device.connectionId, device.id), 'camera-acquisition')}>
									Change in Camera Acquisition
								</Button>
							</Actions>
						)}
						<FormControls readout={readout}>
							{capabilities?.canSetTemperature && (
								<>
									<Checkbox label="Cool the sensor first" checked={cool} disabled={pending} onChange={setCool} />
									{cool && <NumberInput label="Temperature" suffix="°C" min={-50} max={30} step={1} value={temperature} disabled={pending} onChange={setTemperature} />}
								</>
							)}
							<Checkbox label="Measure the dark current" checked={darkCurrent} disabled={pending} onChange={setDarkCurrent} />
							<Checkbox label="Keep the frames" checked={keepFrames} disabled={pending} onChange={setKeepFrames} />
						</FormControls>
						<DataList>
							<DataRow label="Frames">{sensorPlanFrames(darkCurrent)}</DataRow>
							<DataRow label="Duration">{sensorPlanDuration(darkCurrent, cooling)}</DataRow>
						</DataList>
						<Notice>{sensorPlanText(darkCurrent)}</Notice>
					</>
				)}
			</CollapsibleSection>
			{device?.equipmentId !== undefined && (latest === undefined || (others !== undefined && others.length > 0) || resultsError !== undefined) && (
				<CollapsibleSection id="images.sensor-characterization.results" title={latest ? 'Other Results' : 'Results'} summary={others && `${others.length} ${others.length === 1 ? 'operating point' : 'operating points'}`}>
					<SensorResultCards records={others} error={resultsError} empty={records?.length === 0 ? NO_RESULT : undefined} />
				</CollapsibleSection>
			)}
		</>
	)
}

// Returns how the bias and darks are kept dark, in a sentence: by the cover, closed for the whole session behind the panel
// or for the dark frames only around the operator's light, or by the operator's cap.
function darknessText(light: SensorLightSource, cover: boolean) {
	if (cover) return light === 'panel' ? 'The cover stays closed, so the bias and darks need no cap.' : 'The cover closes for the bias and darks and opens when you light the telescope.'
	return light === 'panel' ? 'Without the cover, you cap the telescope for the bias and darks and uncap it for the panel when asked.' : 'Without the cover, you cap the telescope for the bias and darks when asked.'
}

// Controls of the form while no session runs. A session that starts replaces them with the values it applied, which would
// drop the focus of a control to the page: unmounting with the focus inside, they hand it to the readout of the session.
function FormControls({ readout, children }: { readonly readout: RefObject<HTMLDivElement | null>; readonly children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null)

	// Its cleanup runs before the controls leave the page, while the focus is still among them.
	useLayoutEffect(() => {
		const element = ref.current
		return () => {
			if (element?.contains(document.activeElement)) requestAnimationFrame(() => readout.current?.focus({ preventScroll: true }))
		}
	}, [readout])

	return (
		<div ref={ref} className="contents">
			{children}
		</div>
	)
}

// Tone of the progress bar of a session: the accent while it runs, success once completed, danger once failed, and neutral
// once stopped.
function progressTone(state: SensorCharacterizationState) {
	return state === 'completed' ? 'success' : state === 'failed' ? 'danger' : state === 'cancelled' ? 'neutral' : 'accent'
}

interface SessionStateProps {
	readonly session: SensorCharacterizationSessionSummary
	// Readout of the session, focusable by the panel.
	readonly readout: RefObject<HTMLDivElement | null>
	// Name of the equipment the result is kept for.
	readonly equipment: string
	// Result the session stored, once it completed and was read.
	readonly result?: SensorCharacterizationRecord
}

// State of a session: its state, the step it waits for, its progress and time, what it kept, and its result.
function SessionState({ session, readout, equipment, result }: SessionStateProps) {
	const running = sensorCharacterizationRunning(session)
	const now = useNow(running)
	const levels = session.levels.filter((level) => level.state === 'done').length
	const current = session.levels.find((level) => level.state === 'searching')
	const frame = frameProgress(session.exposure)
	const outcome = sensorOutcome(session.state, equipment)
	const elapsed = ((session.endedAt ?? now) - session.startedAt) / 1000

	return (
		<div ref={readout} tabIndex={-1} className="flex flex-col gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
			<SessionStateText failed={session.state === 'failed'} succeeded={session.state === 'completed'}>
				{SENSOR_STATE_LABELS[session.state]}
			</SessionStateText>
			{session.pending && <p className="m-0 text-sm leading-5 text-pretty text-ink-100">{session.pending.message}</p>}
			<ProgressBar fraction={session.state === 'analyzing' ? undefined : session.frames / session.plannedFrames} tone={progressTone(session.state)} />
			<DataList>
				<DataRow label="Frames">{`${session.frames} of ${session.plannedFrames}`}</DataRow>
				<DataRow label="Flat levels">{`${levels} of ${session.levels.length}`}</DataRow>
				{current && <DataRow label="Searching">{`${formatPercent(current.target)} of the full scale`}</DataRow>}
				{current?.level !== undefined && <DataRow label="Last frame">{formatPercent(current.level, 1)}</DataRow>}
				<DataRow label={running ? 'Elapsed' : 'Duration'}>{formatDuration(Math.max(0, elapsed))}</DataRow>
				{running && <DataRow label="Expected">{sensorPlanDuration(session.darkCurrent, session.targetTemperature !== undefined)}</DataRow>}
				{session.bias !== undefined && <DataRow label="Bias">{`${formatFixed(session.bias, 1)} ADU`}</DataRow>}
				{session.temperature !== undefined && <DataRow label="Sensor">{formatTemperature(session.temperature)}</DataRow>}
			</DataList>
			{running && frame && frame.elapsed + frame.remaining >= FRAME_PROGRESS_MINIMUM && <FrameProgress exposure={session.exposure} />}
			{session.state === 'failed' && session.error && <Notice error>{formatSentence(session.error)}</Notice>}
			{outcome && <Notice>{outcome}</Notice>}
			{session.lowConfidence && <Notice warning>The analysis reported an error: part of the result is uncertain. See its diagnostics below.</Notice>}
			{session.keptIn && <p className="m-0 text-xs leading-5 break-all text-ink-300">{`Frames kept in ${session.keptIn}`}</p>}
			{session.previewError && <Notice warning>{formatSentence(session.previewError)}</Notice>}
			{session.cleanupWarnings.map((warning) => (
				<Notice key={warning} warning>
					{formatSentence(warning)}
				</Notice>
			))}
			{result && <SensorResultCard record={result} />}
		</div>
	)
}

// Characterizations kept for a camera equipment, newest first, read when a view shows them and again when latest (the
// result a session just stored) changes, with why the latest read or deletion failed; nothing for no equipment.
function useSensorResults(cameraId: string | undefined, latest?: string): { readonly records?: readonly SensorCharacterizationRecord[]; readonly error?: string } {
	const { results, errors } = useSnapshot(sensorResults)

	useEffect(() => {
		if (cameraId !== undefined) void loadSensorResults(cameraId)
	}, [cameraId, latest])

	return cameraId === undefined ? {} : { records: results[cameraId], error: errors[cameraId] }
}

interface SensorResultCardsProps {
	// Characterizations to show, newest first; absent until read.
	readonly records?: readonly SensorCharacterizationRecord[]
	// Why the latest read or deletion failed.
	readonly error?: string
	// Text shown in place of the cards, such as when the camera has none.
	readonly empty?: string
}

// Cards of characterizations, with why they could not be read, or a text in their place.
function SensorResultCards({ records, error, empty }: SensorResultCardsProps) {
	return (
		<>
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{empty && <p className="m-0 text-sm leading-5 text-ink-300">{empty}</p>}
			{records?.map((record) => (
				<SensorResultCard key={record.characterizationId} record={record} />
			))}
		</>
	)
}

// Characterizations kept for a camera equipment, newest first, as the Inventory of the Equipment Setup lists them.
export function SensorResultsList({ cameraId }: { readonly cameraId: string }) {
	const { records, error } = useSensorResults(cameraId)
	return <SensorResultCards records={records} error={error} empty={records?.length === 0 ? 'No operating point of this camera was characterized yet: the Sensor Characterization of its camera tab measures one.' : undefined} />
}

// Figure of a result as a card shows it.
interface Figure {
	readonly label: string
	// Unit of its values, joined to them in a row and named once by the figure among planes.
	readonly unit: string
	// What it means, the tooltip of its row.
	readonly title: string
	// Its value in a plane without the unit, MISSING when that plane has none, and the unit when it is another one; undefined
	// when the result never has the figure, which leaves its row out.
	readonly value: (plane: SensorPlaneFigures) => { readonly text: string; readonly unit?: string } | undefined
}

// Figures of a result in reading order.
const FIGURES: readonly Figure[] = [
	{ label: 'Conversion gain', unit: 'e⁻/ADU', title: 'Electrons per ADU at this gain, the slope of the photon transfer curve; Camera Acquisition turns the sky background into electrons with it.', value: (plane) => ({ text: formatFixed(plane.conversionGain, 3) }) },
	{ label: 'Read noise', unit: 'e⁻', title: 'Noise of a zero-length frame, in electrons when the conversion gain was fitted.', value: (plane) => (plane.readNoise === undefined ? { text: formatFixed(plane.readNoiseDigital, 2), unit: 'ADU' } : { text: formatFixed(plane.readNoise, 2) }) },
	{ label: 'Full well', unit: 'e⁻', title: 'Charge at saturation; ≤ marks the charge at the limit of the digital range when no frame reached saturation.', value: (plane) => ({ text: plane.fullWell === undefined ? MISSING : `${plane.fullWellObserved ? '' : '≤ '}${formatFixed(plane.fullWell, 0)}` }) },
	{ label: 'Dynamic range', unit: 'stops', title: 'Full well over read noise, in doublings.', value: (plane) => (plane.dynamicRange === undefined ? undefined : { text: `${plane.fullWellObserved ? '' : '≤ '}${formatFixed(plane.dynamicRange, 1)}` }) },
	{ label: 'Dark current', unit: 'e⁻/s/px', title: 'Thermal electrons each pixel collects per second, at the temperature of the darks.', value: (plane) => (plane.darkCurrent === undefined ? undefined : { text: formatFixed(plane.darkCurrent, 4) }) },
	{ label: 'Linearity', unit: '%', title: 'Largest departure from a straight response over the levels fitted.', value: (plane) => (plane.linearity === undefined ? undefined : { text: `±${formatFixed(plane.linearity.error * 100, 1)}` }) },
	{ label: 'Bias', unit: 'ADU', title: 'Mean level of a zero-length frame, the pedestal the offset sets.', value: (plane) => ({ text: formatFixed(plane.bias, 1) }) },
]

// Returns a value with its unit, the percent sign joined to the number as everywhere in the app.
function withUnit({ text, unit }: { readonly text: string; readonly unit?: string }, fallback: string) {
	const shown = unit ?? fallback
	return text === MISSING ? MISSING : shown === '%' ? `${text}%` : `${text} ${shown}`
}

// Figures of a mono result as label and value rows, after the temperature of its frames.
function PlaneFigures({ plane, temperature }: { readonly plane: SensorPlaneFigures; readonly temperature?: number }) {
	return (
		<DataList>
			{temperature !== undefined && <DataRow label="Sensor">{formatTemperature(temperature)}</DataRow>}
			{FIGURES.map((figure) => {
				const value = figure.value(plane)
				return (
					value && (
						<DataRow key={figure.label} label={figure.label} title={figure.title}>
							{withUnit(value, figure.unit)}
						</DataRow>
					)
				)
			})}
		</DataList>
	)
}

// Figures of a color result side by side, a column for each CFA plane and the name of each figure on its own line over its
// values, so the planes compare at a glance in the width of a panel.
function PlanesGrid({ planes, temperature }: { readonly planes: readonly SensorPlaneFigures[]; readonly temperature?: number }) {
	const figures = FIGURES.filter((figure) => planes.some((plane) => figure.value(plane) !== undefined))
	const columns = { gridTemplateColumns: `repeat(${planes.length}, minmax(0, 1fr))` }

	return (
		<>
			{temperature !== undefined && (
				<DataList>
					<DataRow label="Sensor">{formatTemperature(temperature)}</DataRow>
				</DataList>
			)}
			<div className="grid rounded-md border border-line-100 text-sm leading-5 tabular-nums" style={columns}>
				{planes.map((plane) => (
					<span key={plane.plane} className="truncate px-1.5 py-1 text-right text-xs font-medium text-ink-300">
						{SENSOR_PLANE_LABELS[plane.plane]}
					</span>
				))}
				{figures.map((figure) => (
					<div key={figure.label} title={figure.title} className="col-span-full grid border-t border-line-100" style={columns}>
						<span className="col-span-full px-1.5 pt-1 text-ink-300">{`${figure.label}, ${figure.unit}`}</span>
						{planes.map((plane) => {
							const value = figure.value(plane) ?? { text: MISSING }
							return (
								<span key={plane.plane} className="px-1.5 pb-1 text-right whitespace-nowrap text-ink-100">
									{value.unit === undefined || value.text === MISSING ? value.text : `${value.text} ${value.unit}`}
								</span>
							)
						})}
					</div>
				))}
			</div>
		</>
	)
}

// Card of one characterization: its operating point and when it was measured, the figures of each plane with their
// qualifiers, the diagnostics in words, and its deletion, which asks first.
export function SensorResultCard({ record }: { readonly record: SensorCharacterizationRecord }) {
	const timeZone = useActiveTimeZone()
	const [deleting, setDeleting] = useState(false)
	const planes = sensorFigures(record)
	const notes = sensorFigureNotes(planes)
	const diagnostics = sensorDiagnosticLines(record)
	const point = operatingPointText(record)

	return (
		<div className="flex flex-col gap-2 rounded-sm border border-line-100 p-2">
			<div className="flex items-start gap-1">
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="text-sm leading-5 text-ink-100">{point}</span>
					<span className="text-xs leading-4 text-ink-300">{formatDateTime(record.measuredAt, timeZone)}</span>
				</div>
				<IconButton icon="trash" label="Delete this result" onClick={() => setDeleting(true)} />
			</div>
			{lowConfidence(record) && <Notice warning>Low confidence: the analysis reported an error below.</Notice>}
			{planes.length === 1 ? <PlaneFigures plane={planes[0]} temperature={record.temperature} /> : <PlanesGrid planes={planes} temperature={record.temperature} />}
			{notes && <Notice>{notes}</Notice>}
			{diagnostics.length > 0 && (
				<ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs leading-5">
					{diagnostics.map((line) => (
						<li key={`${line.severity}:${line.text}`} className={line.severity === 'error' ? 'text-danger' : 'text-ink-300'}>
							{`${line.severity === 'error' ? 'Error' : 'Warning'}: ${line.text}${line.count > 1 ? ` (${line.count} levels)` : ''}`}
						</li>
					))}
				</ul>
			)}
			<Modal open={deleting} onClose={() => setDeleting(false)} title={`Delete the result of ${point}?`} className="max-w-md">
				<div className="m-0 text-sm leading-5 text-ink-200">It is forgotten, and Camera Acquisition no longer gives the sky-limited exposure of the lights at this operating point.</div>
				<ModalActions>
					<Button variant="secondary" onClick={() => setDeleting(false)} data-autofocus>
						Cancel
					</Button>
					<Button
						variant="danger"
						onClick={() => {
							setDeleting(false)
							void deleteSensorResult(record)
						}}
					>
						Delete
					</Button>
				</ModalActions>
			</Modal>
		</div>
	)
}
