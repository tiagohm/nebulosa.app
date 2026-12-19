import type { CaptureSnoop, DeviceSummary, SensorCharacterizationRecord, SensorCharacterizationSessionSummary, SensorLightSource } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { EquipmentItem, EquipmentList } from '../equipment-control/EquipmentList'
import { type RoleAvailability, roleAvailability } from '../equipment/availability'
import { EquipmentNotice, useEquipmentWarning } from '../equipment/EquipmentNotice'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import type { RoleDevice } from '../equipment/useEquipment'
import { formatDateTime, formatFixed, formatPercent, formatSentence, formatTemperature } from '../format'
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
import { ConfirmButton } from '../ui/ConfirmButton'
import { DataList, DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { ProgressBar } from '../ui/ProgressBar'
import { SegmentedControl } from '../ui/SegmentedControl'
import { cameraKey, fitExposure } from './capture'
import { FrameProgress } from './FrameProgress'
import {
	continueSensorCharacterization,
	deleteSensorResult,
	loadSensorResults,
	lowConfidence,
	operatingPointText,
	SENSOR_PLANE_LABELS,
	SENSOR_STATE_LABELS,
	sensorDiagnosticLines,
	sensorCharacterizationRunning,
	sensorCharacterizationRuntime,
	sensorFigures,
	sensorResults,
	startSensorCharacterization,
	stopSensorCharacterization,
} from './sensorcharacterization'
import { SessionStateText } from './SessionStateText'

// Contextual panel sections of Sensor Characterization, a camera operation of the Images camera tabs: it measures the
// conversion gain, read noise, full well, dark current, and linearity of the tab's camera at the gain, offset, binning,
// and readout mode of Camera Acquisition, and keeps the result for the camera's equipment. The session leads, with the
// manual step it waits for and Continue; then the light (the setup's flat panel at a brightness, or a source the operator
// sets up), the darkness (the setup's cover, or a cap the operator puts on), the temperature of a cooled camera, the plan,
// and the results kept for this camera. A run takes 10 to 30 minutes, longer with the darks of the dark current.

// Sources of the light of the flats in display order.
const LIGHT_SOURCES: readonly SensorLightSource[] = ['panel', 'manual']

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
	const profile = activeProfile(useSnapshot(profileState))
	const form = exposureSettings(profile.settings, identity)
	const capabilities = watchedDeviceState(control, 'camera', device)
	// Settings the frames are taken at: those of Camera Acquisition fitted to the camera, as its captures are, so a result
	// is kept for the operating point the lights of Camera Acquisition match.
	const exposure = fitExposure(form, capabilities)
	const panelAssigned = flatPanel !== undefined && flatPanel.status !== 'notSelected'
	const coverAssigned = cover !== undefined && cover.status !== 'notSelected'
	const panelState = panelAssigned ? watchedDeviceState(control, 'flatPanel', flatPanel.device) : undefined
	const [light, setLight] = useState<SensorLightSource>(panelAssigned ? 'panel' : 'manual')
	const [brightness, setBrightness] = useState<number>()
	const [useCover, setUseCover] = useState(true)
	const [cool, setCool] = useState(false)
	const [temperature, setTemperature] = useState(-10)
	const [darkCurrent, setDarkCurrent] = useState(false)
	const [keepFrames, setKeepFrames] = useState(false)
	const equipmentWarning = useEquipmentWarning(device)
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = sensorCharacterizationRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const locked = running || pending
	const usePanel = light === 'panel' && panelAssigned
	const coverUsed = useCover && coverAssigned
	// Brightness the flats take: the one chosen, else the panel's own, or its brightest when it is dark, which lights nothing.
	const shownBrightness = brightness ?? (panelState && (panelState.intensity.value > panelState.intensity.min ? panelState.intensity.value : panelState.intensity.max))
	const binned = exposure.binX !== exposure.binY
	const blocker = running
		? undefined
		: availability.status !== 'ready'
			? availability.message
			: device?.equipmentId === undefined
				? 'Link the camera to an equipment in the Inventory of the Equipment Setup: the result is kept for it.'
				: light === 'panel' && !panelAssigned
					? 'Assign a flat panel in the Equipment Setup, or choose your own light source.'
					: usePanel && roleAvailability('FLAT_PANEL', flatPanel, operations).status !== 'ready'
						? 'The flat panel is not available.'
						: coverUsed && roleAvailability('COVER', cover, operations).status !== 'ready'
							? 'The cover is not available.'
							: binned
								? 'Use the same binning on both axes.'
								: undefined
	const startBlocker = blocker ?? (equipmentWarning === undefined ? undefined : `${equipmentWarning}.`)

	// Starts a session at the settings of Camera Acquisition.
	function start() {
		if (!device) return
		const { gain, offset, frameFormat, binX, binY } = exposure
		void startSensorCharacterization(sensorCharacterizationRuntime, device.connectionId, device.id, {
			capture: { gain, offset, frameFormat, binX, binY },
			light,
			...(usePanel && flatPanel.device && { panel: { connectionId: flatPanel.device.connectionId, deviceId: flatPanel.device.id } }),
			...(usePanel && shownBrightness !== undefined && { brightness: shownBrightness }),
			...(coverUsed && cover.device && { cover: { connectionId: cover.device.connectionId, deviceId: cover.device.id } }),
			...(cool && capabilities?.canSetTemperature && { temperature }),
			darkCurrent,
			keepFrames,
			snoop,
		})
	}

	const ending = session?.state === 'stopping' || session?.state === 'restoring'
	const actions: PanelAction[] =
		running && session
			? [
					session.state === 'stopping'
						? { id: 'run', icon: 'stop', label: 'Stopping', primary: true, disabled: true }
						: { id: 'run', icon: 'stop', label: 'Stop (nothing is kept, and the frames are deleted)', primary: true, disabled: pending || ending, onClick: () => void stopSensorCharacterization(sensorCharacterizationRuntime, session) },
				]
			: [{ id: 'run', icon: 'play', label: session ? 'Start Again' : 'Start', primary: true, disabled: startBlocker !== undefined || pending || device === undefined, reason: startBlocker && panelActionReason(startBlocker), onClick: start }]

	return (
		<>
			<CollapsibleSection id="images.sensor-characterization.session" title={running ? 'Current Session' : session ? 'Last Session' : 'Session'} summary={session && SENSOR_STATE_LABELS[session.state]}>
				{session && <SessionState session={session} />}
				<PanelActions actions={actions} />
				{running && session?.pending && (
					<Actions>
						<Button disabled={pending} onClick={() => void continueSensorCharacterization(sensorCharacterizationRuntime, session, session.pending!.stepId)}>
							Continue
						</Button>
					</Actions>
				)}
				{!running && blocker && <Notice>{blocker}</Notice>}
				{!running && <EquipmentNotice device={device} lead="The result will be kept for" />}
				{error && <Notice error>{formatSentence(error)}</Notice>}
			</CollapsibleSection>
			<CollapsibleSection id="images.sensor-characterization.light" title="Light and Darkness" summary={`${usePanel ? 'Panel' : 'Your source'} · ${coverUsed ? 'Cover' : 'Cap'}`}>
				<EquipmentList>
					<EquipmentItem kind="CAMERA" device={device} />
					<EquipmentItem kind="FLAT_PANEL" device={flatPanel?.device} fallback={panelAssigned ? 'Unavailable' : undefined} />
					<EquipmentItem kind="COVER" device={cover?.device} fallback={coverAssigned ? 'Unavailable' : undefined} />
				</EquipmentList>
				{!running && (!panelAssigned || !coverAssigned) && flatPanel !== undefined && <EquipmentSetupButton />}
				<SegmentedControl label="Light of the flats" options={LIGHT_SOURCES} value={light} disabled={locked} format={(source) => (source === 'panel' ? 'Flat panel' : 'Your source')} onChange={setLight} />
				{usePanel && panelState && <NumberInput label="Panel brightness" min={panelState.intensity.min} max={panelState.intensity.max} step={panelState.intensity.step || 1} value={shownBrightness ?? panelState.intensity.min} disabled={locked} onChange={setBrightness} />}
				{coverAssigned && <Checkbox label="Close the cover for the whole session" checked={useCover} disabled={locked} onChange={setUseCover} />}
				<Notice>
					{usePanel
						? 'The panel lights the flats at this brightness, the same for every level: the exposure sets the level, from a few percent to most of the full scale.'
						: 'You light the telescope with a steady, even source when asked, such as a panel of your own or an evenly lit screen; the session waits for you to continue.'}{' '}
					{coverUsed ? 'The cover stays closed, so the bias and the darks need no cap.' : 'Without the cover, you cap the telescope for the bias and the darks when asked.'}
				</Notice>
			</CollapsibleSection>
			<CollapsibleSection id="images.sensor-characterization.plan" title="Operating Point" summary={operatingPointText({ gain: exposure.gain, offset: exposure.offset, ...(exposure.frameFormat && { readoutMode: exposure.frameFormat }), binX: exposure.binX, binY: exposure.binY })}>
				<p className="m-0 text-sm leading-5 text-ink-200">The frames take the gain, offset, binning, and readout mode of Camera Acquisition: the result is for that operating point, and a new one replaces it.</p>
				{capabilities?.canSetTemperature && (
					<>
						<Checkbox label="Cool the sensor first" checked={cool} disabled={locked} onChange={setCool} />
						{cool && <NumberInput label="Temperature" suffix="°C" min={-50} max={30} step={1} value={temperature} disabled={locked} onChange={setTemperature} />}
					</>
				)}
				<Checkbox label="Measure the dark current" checked={darkCurrent} disabled={locked} onChange={setDarkCurrent} />
				<Checkbox label="Keep the frames" checked={keepFrames} disabled={locked} onChange={setKeepFrames} />
				<DataList>
					<DataRow label="Frames">{`64${darkCurrent ? ' + 6 darks of 60, 180, and 300 s' : ''}`}</DataRow>
					<DataRow label="Duration">{darkCurrent ? 'about 30 to 50 min' : 'about 10 to 30 min'}</DataRow>
				</DataList>
				<Notice>16 bias frames, 12 flat levels of 2 frames each with 2 darks at their exposure, from 5 % to 90 % of the full scale; searching the exposure of a level adds a few frames.</Notice>
			</CollapsibleSection>
			{device?.equipmentId !== undefined && <SensorResultsSection cameraId={device.equipmentId} latest={session?.characterizationId} />}
		</>
	)
}

// State of a session: its state, the step it waits for, its progress, and its outcome.
function SessionState({ session }: { readonly session: SensorCharacterizationSessionSummary }) {
	const levels = session.levels.filter((level) => level.state === 'done').length
	const current = session.levels.find((level) => level.state === 'searching')

	return (
		<>
			<SessionStateText failed={session.state === 'failed'} succeeded={session.state === 'completed'}>
				{SENSOR_STATE_LABELS[session.state]}
			</SessionStateText>
			{session.pending && <p className="m-0 text-sm leading-5 text-pretty text-ink-100">{session.pending.message}</p>}
			{session.exposure && <FrameProgress exposure={session.exposure} />}
			<ProgressBar fraction={session.frames / session.plannedFrames} tone={session.state === 'completed' ? 'success' : 'accent'} />
			<DataList>
				<DataRow label="Frames">{`${session.frames} of ${session.plannedFrames}`}</DataRow>
				<DataRow label="Flat levels">{`${levels} of ${session.levels.length}${current ? ` · searching ${formatPercent(current.target)}${current.level === undefined ? '' : `, at ${formatPercent(current.level, 1)}`}` : ''}`}</DataRow>
				{session.bias !== undefined && <DataRow label="Bias">{`${formatFixed(session.bias, 1)} ADU`}</DataRow>}
				{session.temperature !== undefined && <DataRow label="Sensor">{formatTemperature(session.temperature)}</DataRow>}
			</DataList>
			{session.state === 'failed' && session.error && <Notice error>{formatSentence(session.error)}</Notice>}
			{session.lowConfidence && <Notice warning>The analysis reported an error: part of the result is uncertain. See its diagnostics below.</Notice>}
			{session.keptIn && <p className="m-0 text-xs leading-5 break-all text-ink-300">{`Frames kept in ${session.keptIn}`}</p>}
			{session.previewError && <Notice warning>{formatSentence(session.previewError)}</Notice>}
			{session.cleanupWarnings.map((warning) => (
				<Notice key={warning} warning>
					{formatSentence(warning)}
				</Notice>
			))}
		</>
	)
}

// Results section of the panel: the characterizations kept for the camera's equipment.
function SensorResultsSection({ cameraId, latest }: { readonly cameraId: string; readonly latest?: string }) {
	const records = useSnapshot(sensorResults).results[cameraId]

	return (
		<CollapsibleSection id="images.sensor-characterization.results" title="Results" summary={records ? `${records.length} ${records.length === 1 ? 'operating point' : 'operating points'}` : undefined}>
			<SensorResultsList cameraId={cameraId} latest={latest} />
		</CollapsibleSection>
	)
}

// Characterizations kept for a camera equipment, newest first, read when shown and again when latest (the result a
// session just stored) changes; the panel and the Inventory of the Equipment Setup show them.
export function SensorResultsList({ cameraId, latest }: { readonly cameraId: string; readonly latest?: string }) {
	const { results, errors } = useSnapshot(sensorResults)
	const records = results[cameraId]

	useEffect(() => {
		void loadSensorResults(cameraId)
	}, [cameraId, latest])

	return (
		<>
			{errors[cameraId] && <Notice error>{formatSentence(errors[cameraId])}</Notice>}
			{records?.length === 0 && <p className="m-0 text-sm leading-5 text-ink-300">No operating point of this camera was characterized yet: the Sensor Characterization of its camera tab measures one.</p>}
			{records?.map((record) => (
				<SensorResultCard key={record.characterizationId} record={record} />
			))}
		</>
	)
}

// Card of one characterization: its operating point, the figures of each plane, and the diagnostics in words.
export function SensorResultCard({ record }: { readonly record: SensorCharacterizationRecord }) {
	const timeZone = useActiveTimeZone()
	const planes = sensorFigures(record)
	const notes = sensorDiagnosticLines(record)

	return (
		<div className="flex flex-col gap-2 rounded-sm border border-line-100 p-2">
			<div className="flex flex-wrap items-baseline justify-between gap-x-2">
				<span className="text-sm leading-5 text-ink-100">{operatingPointText(record)}</span>
				<span className="text-xs leading-5 text-ink-300">{formatDateTime(record.measuredAt, timeZone)}</span>
			</div>
			{lowConfidence(record) && <Notice warning>Low confidence: the analysis reported an error below.</Notice>}
			{planes.map((plane) => (
				<DataList key={plane.plane}>
					{planes.length > 1 && <DataRow label="Plane">{SENSOR_PLANE_LABELS[plane.plane]}</DataRow>}
					<DataRow label="Conversion gain">{plane.conversionGain === undefined ? '—' : `${formatFixed(plane.conversionGain, 3)} e⁻/ADU`}</DataRow>
					<DataRow label="Read noise">{plane.readNoise === undefined ? `${formatFixed(plane.readNoiseDigital, 2)} ADU` : `${formatFixed(plane.readNoise, 2)} e⁻`}</DataRow>
					<DataRow label="Full well" title={plane.fullWellObserved ? undefined : 'No frame reached saturation: this is the charge at the upper limit of the digital range, which the well may fill below.'}>
						{plane.fullWell === undefined ? '—' : `${plane.fullWellObserved ? '' : '≤ '}${formatFixed(plane.fullWell, 0)} e⁻${plane.fullWellObserved ? '' : ' (ADC limit, not reached)'}`}
					</DataRow>
					{plane.dynamicRange !== undefined && <DataRow label="Dynamic range">{`${plane.fullWellObserved ? '' : '≤ '}${formatFixed(plane.dynamicRange, 1)} stops`}</DataRow>}
					{plane.darkCurrent !== undefined && <DataRow label="Dark current">{`${formatFixed(plane.darkCurrent, 4)} e⁻/s/px${plane.darkTemperature === undefined ? '' : ` at ≈ ${formatTemperature(plane.darkTemperature)}`}`}</DataRow>}
					{plane.linearity && <DataRow label="Linearity">{`±${formatPercent(plane.linearity.error, 1)} from ${formatPercent(plane.linearity.from)} to ${formatPercent(plane.linearity.to)} of saturation`}</DataRow>}
					<DataRow label="Bias">{`${formatFixed(plane.bias, 1)} ADU`}</DataRow>
				</DataList>
			))}
			{notes.length > 0 && (
				<ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs leading-5">
					{notes.map((line) => (
						<li key={`${line.severity}:${line.text}`} className={line.severity === 'error' ? 'text-danger' : 'text-ink-300'}>
							{line.count > 1 ? `${line.text} (${line.count} levels)` : line.text}
						</li>
					))}
				</ul>
			)}
			<Actions>
				<ConfirmButton title="Delete the characterization" message={`The result of ${operatingPointText(record)} is forgotten.`} confirmLabel="Delete" destructive onConfirm={() => void deleteSensorResult(record)}>
					Delete
				</ConfirmButton>
			</Actions>
		</div>
	)
}
