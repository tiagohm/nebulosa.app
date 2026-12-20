import type { CaptureSnoop, DeviceSummary, SensorCharacterizationRecord, SensorCharacterizationSessionSummary, SensorCharacterizationState, SensorGainSetting, SensorLightSource } from 'api'
import { nanoid } from 'nanoid'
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
import { PanelGroupHeading, PanelState, type PanelStateTone } from '../shell/PanelAnatomy'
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
import { Cell, Row, Table } from '../ui/Table'
import { useNow } from '../useNow'
import { cameraKey, fitExposure, frameProgress } from './capture'
import { FrameProgress } from './FrameProgress'
import {
	byOperatingPoint,
	continueSensorCharacterization,
	deleteSensorResult,
	gainSettingText,
	loadSensorResults,
	lowConfidence,
	nextSensorPoint,
	operatingPointText,
	repeatedSensorPoint,
	SENSOR_MAXIMUM_POINTS,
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
	sensorPointColumn,
	sensorPreflight,
	sensorResults,
	sensorSummaryFigures,
	startSensorCharacterization,
	stopSensorCharacterization,
} from './sensorcharacterization'
import { matchingCharacterization } from './skylimited'

// Contextual panel sections of Sensor Characterization, a camera operation of the Capture camera tabs: it measures the
// conversion gain, read noise, full well, dark current, and linearity of the tab's camera at one or more operating points
// in turn, the first at the gain and offset of Camera Acquisition and the others at gains and offsets added here, all at
// its readout mode and binning, and keeps the result of each for the camera's equipment. It follows the order of every
// operation panel (PanelAnatomy). The state of the session in one line; then Run: before Start, the one sentence of what
// Start measures with what light and darkness, how long it takes, and the results it replaces, or why it cannot start;
// while it runs, the point in progress, the manual step it waits for with Continue, its progress and the time elapsed;
// then what it kept, with the results of its points. Then what changes at every use, the operating points with the
// temperature of a cooled camera and the plan, and the other results kept for this camera. Then, under Settings and
// collapsed with its summary, the equipment, which holds what is set once: the light (the setup's flat panel at a
// brightness, or a source the operator sets up) and the darkness (the setup's cover, or a cap the operator puts on). The
// operating points and the equipment are read-only with the values a running session applied. Several results compare
// in a table of their main figures, whose rows open their cards. A point takes 10 to 30 minutes, longer with the darks
// of the dark current; Stop discards the frames of the point in progress, so it asks first once that point took any.

// Operating point added in the panel, with the key that keeps its fields in place when another one is removed.
interface AddedPoint extends SensorGainSetting {
	readonly id: string
}

// Sources of the light of the flats in display order.
const LIGHT_SOURCES: readonly SensorLightSource[] = ['panel', 'manual']

// Shortest exposure, in seconds, whose own progress the session shows: shorter frames, such as the bias, end before a bar
// could tell anything.
const FRAME_PROGRESS_MINIMUM = 1

// Text of the Results section of a camera that has none.
const NO_RESULT = 'No result yet: Start measures the operating points above.'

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
	// Operating points measured after the one of Camera Acquisition, in order.
	const [extraPoints, setExtraPoints] = useState<readonly AddedPoint[]>([])
	const [confirmingStop, setConfirmingStop] = useState(false)
	// Readout of the session, which takes the focus of a control the start of a session replaced.
	const readout = useRef<HTMLDivElement>(null)
	const equipmentWarning = useEquipmentWarning(device)
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = sensorCharacterizationRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const { records, error: resultsError } = useSensorResults(device?.equipmentId, session?.points.findLast((point) => point.characterizationId !== undefined)?.characterizationId)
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
	// Operating points a session measures: the one of Camera Acquisition first, then those added here, all at its readout
	// mode and binning.
	const points: readonly SensorGainSetting[] = [{ gain: exposure.gain, offset: exposure.offset }, ...extraPoints.map(({ gain, offset }) => ({ gain, offset }))]
	const shownCapture = applied?.capture ?? exposure
	const shownPoints = applied?.points ?? points
	const shared = [shownCapture.frameFormat, `${shownCapture.binX}×${shownCapture.binY}`].filter(Boolean).join(' · ')
	const pointsText = shownPoints.length === 1 ? `${gainSettingText(shownPoints[0])} · ${shared}` : `${shownPoints.length} points · ${shared}`
	// Results of these operating points the new ones replace, with when each was measured.
	const replaces = points.flatMap((point) => {
		const replaced = matchingCharacterization(records, { ...point, ...(exposure.frameFormat && { readoutMode: exposure.frameFormat }), binX: exposure.binX, binY: exposure.binY })
		return replaced ? [{ point, measured: formatDateTime(replaced.measuredAt, timeZone, false) }] : []
	})
	// Range more points take their gain from; absent for a camera without a gain control, whose points would all be one.
	const gainRange = capabilities?.gain && capabilities.gain.max > capabilities.gain.min ? capabilities.gain : undefined
	const blocker = running
		? undefined
		: availability.status !== 'ready'
			? availability.message
			: panelAvailability && panelAvailability.status !== 'ready'
				? panelAvailability.message
				: coverAvailability && coverAvailability.status !== 'ready'
					? coverAvailability.message
					: exposure.binX !== exposure.binY
						? 'Use the same binning on both axes in Camera Acquisition.'
						: repeatedSensorPoint(points)
							? 'Two operating points have the same gain and offset: change one.'
							: undefined
	// A camera linked to no equipment cannot keep a result; EquipmentNotice says why and opens the Inventory when it knows.
	const unlinked = device?.equipmentId === undefined ? 'Link the camera to an equipment in the Inventory of the Equipment Setup: the result is kept for it.' : undefined
	const startBlocker = blocker ?? (equipmentWarning === undefined ? unlinked : `${equipmentWarning}.`)
	const preflight = sensorPreflight({
		points,
		shared,
		light: source,
		...(usePanel && shownBrightness !== undefined && { brightness: shownBrightness }),
		cover: coverUsed,
		...(cooling && { temperature }),
		darkCurrent,
		...(device?.equipmentId !== undefined && { equipment: equipmentName(inventory.equipment, device.equipmentId) }),
		replaces,
	})
	// Results the session stored, in the order of its points, shown with it; the Results section lists the others.
	const stored = session ? session.points.flatMap((point) => records?.find((record) => record.characterizationId === point.characterizationId) ?? []) : []
	const others = records?.filter((record) => !stored.includes(record))
	// Point in progress of the running session.
	const current = applied?.points[applied.point]
	const shownSource = applied?.light ?? source
	const shownCover = applied ? applied.cover !== undefined : coverUsed

	// Starts a session at the operating points, sharing the readout mode and binning of Camera Acquisition.
	function start() {
		if (!device) return
		const { frameFormat, binX, binY } = exposure
		void startSensorCharacterization(sensorCharacterizationRuntime, device.connectionId, device.id, {
			capture: { frameFormat, binX, binY },
			points,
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

	// Updates one of the points added after the one of Camera Acquisition.
	function updatePoint(id: string, patch: Partial<SensorGainSetting>) {
		setExtraPoints(extraPoints.map((point) => (point.id === id ? { ...point, ...patch } : point)))
	}

	// Removes one of the points added after the one of Camera Acquisition; the points after it take its place.
	function removePoint(id: string) {
		setExtraPoints(extraPoints.filter((point) => point.id !== id))
	}

	// Stops the session: at once before the point in progress took a frame, else once the operator confirms discarding them.
	function stop() {
		if (!session) return
		if (session.frames > 0) setConfirmingStop(true)
		else void stopSensorCharacterization(sensorCharacterizationRuntime, session)
	}

	const ending = session?.state === 'stopping' || session?.state === 'restoring'
	const actions: PanelAction[] =
		running && session
			? [session.state === 'stopping' ? { id: 'run', icon: 'stop', label: 'Stopping', primary: true, disabled: true } : { id: 'run', icon: 'stop', label: 'Stop (nothing is kept for the point in progress, and its frames are deleted)', primary: true, disabled: pending || ending, onClick: stop }]
			: [{ id: 'run', icon: 'play', label: session ? 'Start Again' : 'Start', primary: true, disabled: startBlocker !== undefined || pending || device === undefined, reason: startBlocker && panelActionReason(startBlocker), onClick: start }]

	// State of the session in one line: its step, the point in progress when it measures several, and the frames taken of
	// that point while it runs, why it cannot start, or how the last one ended.
	const state: { readonly tone: PanelStateTone; readonly text: string } =
		running && session
			? { tone: 'running', text: [SENSOR_STATE_LABELS[session.state], session.points.length > 1 && `point ${session.point + 1} of ${session.points.length}`, `${session.frames} of ${session.plannedFrames} frames`].filter(Boolean).join(' · ') }
			: startBlocker
				? { tone: 'blocked', text: `Not ready: ${startBlocker}` }
				: session
					? { tone: session.state === 'failed' ? 'failed' : session.state === 'completed' ? 'done' : 'idle', text: `Idle · last run: ${SENSOR_STATE_LABELS[session.state]}` }
					: { tone: 'idle', text: 'Idle' }

	return (
		<>
			<PanelState tone={state.tone}>{state.text}</PanelState>
			<CollapsibleSection id="images.sensor-characterization.session" title="Run" summary={session && SENSOR_STATE_LABELS[session.state]}>
				{session && <SessionState session={session} readout={readout} equipment={equipmentName(inventory.equipment, session.cameraId)} results={stored} />}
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
					<div className="m-0 text-sm leading-5 text-ink-200">{session && current && stopText(session.frames, current, session.points.filter((point) => point.state === 'stored').length)}</div>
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
			<CollapsibleSection id="images.sensor-characterization.plan" title="Operating Points" summary={pointsText}>
				<DataList>
					{shownPoints.length === 1 ? (
						<>
							<DataRow label="Gain">{shownPoints[0].gain}</DataRow>
							<DataRow label="Offset">{shownPoints[0].offset}</DataRow>
						</>
					) : (
						shownPoints.slice(0, applied ? undefined : 1).map((point, index) => (
							<DataRow key={index} label={`Point ${index + 1}`}>
								{gainSettingText(point)}
							</DataRow>
						))
					)}
					{shownCapture.frameFormat && <DataRow label="Readout mode">{shownCapture.frameFormat}</DataRow>}
					<DataRow label="Binning">{`${shownCapture.binX}×${shownCapture.binY}`}</DataRow>
				</DataList>
				{applied ? (
					<DataList>
						{applied.targetTemperature !== undefined && <DataRow label="Cooled to">{formatTemperature(applied.targetTemperature)}</DataRow>}
						<DataRow label="Dark current">{applied.darkCurrent ? 'Measured' : 'Not measured'}</DataRow>
						<DataRow label="Frames">{applied.keepFrames ? 'Kept once analyzed' : 'Deleted once analyzed'}</DataRow>
					</DataList>
				) : (
					<>
						<FormControls readout={readout}>
							{extraPoints.map((point, index) => (
								<div key={point.id} className="flex flex-col gap-1 bg-neutral-300/5 p-2 rounded-md">
									<div className="flex items-center justify-between gap-2">
										<span className="text-sm leading-5 text-ink-200">{`Point ${index + 2}`}</span>
										<IconButton icon="trash" label={`Remove point ${index + 2}`} disabled={pending} onClick={() => removePoint(point.id)} />
									</div>
									<div className="grid grid-cols-2 gap-1">
										<NumberInput label="Gain" className="min-w-0" min={gainRange?.min} max={gainRange?.max} value={point.gain} disabled={pending} onChange={(gain) => updatePoint(point.id, { gain })} />
										<NumberInput label="Offset" className="min-w-0" min={capabilities?.offset?.min} max={capabilities?.offset?.max} value={point.offset} disabled={pending} onChange={(offset) => updatePoint(point.id, { offset })} />
									</div>
								</div>
							))}
						</FormControls>
						<Notice>{gainRange ? 'Camera Acquisition sets the first point, the readout mode, and the binning; Add Gain measures more points in the same session, each keeping its own result.' : 'Camera Acquisition sets these, and each operating point keeps its own result.'}</Notice>
						{device && (
							<Actions>
								{gainRange && points.length < SENSOR_MAXIMUM_POINTS && (
									<Button variant="secondary" disabled={pending} onClick={() => setExtraPoints([...extraPoints, { id: nanoid(), ...nextSensorPoint(points, gainRange) }])}>
										Add Gain
									</Button>
								)}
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
							<DataRow label={points.length === 1 ? 'Frames' : 'Frames per point'}>{sensorPlanFrames(darkCurrent)}</DataRow>
							<DataRow label="Duration">{sensorPlanDuration(darkCurrent, cooling, points.length)}</DataRow>
						</DataList>
						<Notice>{sensorPlanText(darkCurrent)}</Notice>
					</>
				)}
			</CollapsibleSection>
			{device?.equipmentId !== undefined && (stored.length === 0 || (others !== undefined && others.length > 0) || resultsError !== undefined) && (
				<CollapsibleSection id="images.sensor-characterization.results" title={stored.length > 0 ? 'Other Results' : 'Results'} summary={others && `${others.length} ${others.length === 1 ? 'operating point' : 'operating points'}`}>
					<SensorResults records={others} error={resultsError} empty={records?.length === 0 ? NO_RESULT : undefined} />
				</CollapsibleSection>
			)}
			<PanelGroupHeading>Settings</PanelGroupHeading>
			<CollapsibleSection id="images.sensor-characterization.equipment" title="Equipment" summary={`${shownSource === 'panel' ? 'Panel' : 'Your source'} · ${shownCover ? 'Cover' : 'Cap'}`} defaultOpen={false}>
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

// Returns what Stop discards, said by the dialog that confirms it: the frames the point in progress took, and that the
// points already stored keep their results.
function stopText(frames: number, point: SensorGainSetting, stored: number) {
	const kept = stored === 0 ? '' : ` The ${stored === 1 ? 'operating point' : `${stored} operating points`} already measured keep their results.`
	return `The ${frames} ${frames === 1 ? 'frame' : 'frames'} of ${gainSettingText(point)} taken so far are deleted, and nothing is kept for it.${kept}`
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
	// Name of the equipment the results are kept for.
	readonly equipment: string
	// Results the session stored and that were read, in the order of its points.
	readonly results: readonly SensorCharacterizationRecord[]
}

// What a session adds to the state line of the panel: the step it waits for, its progress, the point in progress and
// its counts and time, what it kept, and the results of its points.
function SessionState({ session, readout, equipment, results }: SessionStateProps) {
	const running = sensorCharacterizationRunning(session)
	const now = useNow(running)
	const levels = session.levels.filter((level) => level.state === 'done').length
	const current = session.levels.find((level) => level.state === 'searching')
	const frame = frameProgress(session.exposure)
	const total = session.points.length
	const stored = session.points.filter((point) => point.state === 'stored').length
	const outcome = sensorOutcome(session.state, equipment, stored, total)
	const elapsed = ((session.endedAt ?? now) - session.startedAt) / 1000
	// Share of the whole session done: the points stored and the frames of the point in progress.
	const fraction = session.state === 'completed' ? 1 : (session.point + session.frames / session.plannedFrames) / total

	return (
		<div ref={readout} tabIndex={-1} className="flex flex-col gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
			{session.pending && <p className="m-0 text-sm leading-5 text-pretty text-ink-100">{session.pending.message}</p>}
			<ProgressBar fraction={session.state === 'analyzing' ? undefined : fraction} tone={progressTone(session.state)} />
			<DataList>
				{running && total > 1 && <DataRow label={`Point ${session.point + 1} of ${total}`}>{gainSettingText(session.points[session.point])}</DataRow>}
				<DataRow label="Frames">{`${session.frames} of ${session.plannedFrames}`}</DataRow>
				<DataRow label="Flat levels">{`${levels} of ${session.levels.length}`}</DataRow>
				{current && <DataRow label="Searching">{`${formatPercent(current.target)} of the full scale`}</DataRow>}
				{current?.level !== undefined && <DataRow label="Last frame">{formatPercent(current.level, 1)}</DataRow>}
				<DataRow label={running ? 'Elapsed' : 'Duration'}>{formatDuration(Math.max(0, elapsed))}</DataRow>
				{running && <DataRow label="Expected">{sensorPlanDuration(session.darkCurrent, session.targetTemperature !== undefined, total)}</DataRow>}
				{session.bias !== undefined && <DataRow label="Bias">{`${formatFixed(session.bias, 1)} ADU`}</DataRow>}
				{session.temperature !== undefined && <DataRow label="Sensor">{formatTemperature(session.temperature)}</DataRow>}
			</DataList>
			{running && frame && frame.elapsed + frame.remaining >= FRAME_PROGRESS_MINIMUM && <FrameProgress exposure={session.exposure} />}
			{session.state === 'failed' && session.error && <Notice error>{formatSentence(session.error)}</Notice>}
			{outcome && <Notice>{outcome}</Notice>}
			{session.points.some((point) => point.lowConfidence) && <Notice warning>The analysis reported an error: part of a result is uncertain. See its diagnostics below.</Notice>}
			{session.keptIn && <p className="m-0 text-xs leading-5 break-all text-ink-300">{`Frames kept in ${session.keptIn}`}</p>}
			{session.previewError && <Notice warning>{formatSentence(session.previewError)}</Notice>}
			{session.cleanupWarnings.map((warning) => (
				<Notice key={warning} warning>
					{formatSentence(warning)}
				</Notice>
			))}
			{results.length > 0 && <SensorResultsBrowser records={results} />}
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

interface SensorResultsProps {
	// Characterizations to show; absent until read.
	readonly records?: readonly SensorCharacterizationRecord[]
	// Why the latest read or deletion failed.
	readonly error?: string
	// Text shown in place of the results, such as when the camera has none.
	readonly empty?: string
}

// Characterizations, with why they could not be read, or a text in their place.
function SensorResults({ records, error, empty }: SensorResultsProps) {
	return (
		<>
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{empty && <p className="m-0 text-sm leading-5 text-ink-300">{empty}</p>}
			{records && records.length > 0 && <SensorResultsBrowser records={records} />}
		</>
	)
}

// Characterizations kept for a camera equipment, as the Inventory of the Equipment Setup lists them.
export function SensorResultsList({ cameraId }: { readonly cameraId: string }) {
	const { records, error } = useSensorResults(cameraId)
	return <SensorResults records={records} error={error} empty={records?.length === 0 ? 'No operating point of this camera was characterized yet: the Sensor Characterization of its camera tab measures one.' : undefined} />
}

// Results of operating points to compare: one shows its card at once; several are a table of their main figures, ordered
// by operating point, whose row opens the card of its result under it.
function SensorResultsBrowser({ records }: { readonly records: readonly SensorCharacterizationRecord[] }) {
	const [selected, setSelected] = useState<string>()
	if (records.length === 1) return <SensorResultCard record={records[0]} />
	const ordered = records.toSorted(byOperatingPoint)
	const shown = ordered.find((record) => record.characterizationId === selected)

	return (
		<>
			<SensorResultsTable records={ordered} selected={selected} onSelect={(id) => setSelected(id === selected ? undefined : id)} />
			{shown ? <SensorResultCard record={shown} /> : <Notice>Choose an operating point to read its whole result.</Notice>}
		</>
	)
}

// Columns of the table of results after the operating point: the main figures, each with its unit, named in full by its
// tooltip. Charges of the full well are thousands of electrons.
const RESULT_COLUMNS = [
	{ key: 'conversionGain', label: <span title="Conversion gain, e⁻/ADU">e⁻/ADU</span>, numeric: true, className: 'px-1.5' },
	{ key: 'readNoise', label: <span title="Read noise, e⁻">RN e⁻</span>, numeric: true, className: 'px-1.5' },
	{ key: 'fullWell', label: <span title="Full well, thousands of e⁻; ≤ marks the limit of the digital range">FW ke⁻</span>, numeric: true, className: 'px-1.5' },
	{ key: 'dynamicRange', label: <span title="Dynamic range, stops">DR</span>, numeric: true, className: 'px-1.5' },
] as const

interface SensorResultsTableProps {
	// Characterizations, one per row, in the order shown.
	readonly records: readonly SensorCharacterizationRecord[]
	// Characterization whose card is open; absent when none is.
	readonly selected?: string
	// Opens or closes the card of a characterization.
	readonly onSelect: (characterizationId: string) => void
}

// Table of the main figures of characterizations: a color sensor shows the medians of its planes.
function SensorResultsTable({ records, selected, onSelect }: SensorResultsTableProps) {
	const { header, labels } = sensorPointColumn(records)

	return (
		<Table columns={[{ key: 'point', label: header, numeric: header === 'Gain', className: 'px-1.5' }, ...RESULT_COLUMNS]}>
			{records.map((record, index) => {
				const figures = sensorSummaryFigures(record)
				const bound = figures.fullWellObserved ? '' : '≤ '
				return (
					<Row key={record.characterizationId} selected={record.characterizationId === selected} onSelect={() => onSelect(record.characterizationId)} title={`${operatingPointText(record)}${lowConfidence(record) ? ' · low confidence' : ''}`}>
						<Cell numeric={header === 'Gain'} className="px-1.5">
							{labels[index]}
						</Cell>
						<Cell numeric className="px-1.5">
							{formatFixed(figures.conversionGain, 3)}
						</Cell>
						<Cell numeric className="px-1.5">
							{formatFixed(figures.readNoise, 2)}
						</Cell>
						<Cell numeric className="px-1.5">
							{figures.fullWell === undefined ? MISSING : `${bound}${formatFixed(figures.fullWell / 1000, 1)}`}
						</Cell>
						<Cell numeric className="px-1.5">
							{figures.dynamicRange === undefined ? MISSING : `${bound}${formatFixed(figures.dynamicRange, 1)}`}
						</Cell>
					</Row>
				)
			})}
		</Table>
	)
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
	{
		label: 'Dark current',
		unit: 'e⁻/s/px',
		title: 'Thermal electrons each pixel collects per second, at the temperature of the darks; ≤ marks a bound when the dark signal stayed within its noise.',
		value: (plane) => (plane.darkCurrent === undefined ? undefined : { text: `${plane.darkCurrentResolved === false ? '≤ ' : ''}${formatFixed(plane.darkCurrent, 4)}` }),
	},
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
