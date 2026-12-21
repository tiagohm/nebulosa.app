import type { CameraCapabilities, CapturePhase, CaptureSession, CoverState, DeviceSummary, DomeState, FlatPanelState, FocuserState, GuidingSessionSummary, MountState, OperationKind, OperationProgress, OperationRecord, RotatorState, WeatherState, WheelState, SequencerRunSnapshot } from 'api'
import type { AutoFocusRuntime } from '../../camera/autofocus'
import { type CaptureRuntime, cameraKey, captureRunning, frameProgress } from '../../camera/capture'
import type { DarkLibraryWizardRuntime } from '../../camera/darklibrarywizard'
import type { DarvRuntime } from '../../camera/darv'
import type { FlatWizardRuntime } from '../../camera/flatwizard'
import { GUIDING_STATE_LABELS, type GuidingRuntime, guidingRunning } from '../../camera/guiding'
import type { IPolarRuntime } from '../../camera/ipolar'
import type { MatchedFlatsMirror } from '../../camera/matchedflats'
import type { SensorCharacterizationRuntime } from '../../camera/sensorcharacterization'
import type { TargetCenteringRuntime } from '../../camera/targetcentering'
import type { TppaRuntime } from '../../camera/tppa'
import type { ProfileConnectionsStatus } from '../../connection/useProfileConnections'
import { watchedDeviceState, type ControlView } from '../../equipment-control/control'
import { type DomeSlavingMirror, domeSlavingKey } from '../../equipment-control/domeslaving'
import { mountStateWord } from '../../equipment-control/lexicon'
import { mountMotion } from '../../equipment-control/mountActivity'
import { mountSiteDiffers, mountSiteDistance } from '../../equipment-control/mountSite'
import { weatherReadings, weatherSafety } from '../../equipment-control/weather'
import { ROLE_STATUS_LABELS, type RoleStatus, summaryKey } from '../../equipment/equipment'
import { type EquipmentRole, roleDefinition } from '../../equipment/roles'
import { formatClockDuration, formatExposureTime, formatFixed, formatFullTurn, formatKilometers, formatTemperature, MISSING } from '../../format'
import type { MountPointingRuntime } from '../../mountpointing/mountpointing'
import type { ServerLink } from '../../notifications/notifications'
import { OPERATION_LABELS } from '../../operations'
import { DEFAULT_STATUS_CHIPS, type StatusChipField, type StatusChipRole } from '../../profile/schema'
import { runActivity } from '../../sequencer/sequencer'
import { formatDeclination, formatRightAscension } from '../../sky/format'
import type { IconName } from '../../ui/Icon'

// Pure view-model selectors of the status bar. Every selector is scoped to the active profile's open server
// connections by exact connection and device ids, so the status bar never shows or commands what belongs to
// a connection the profile does not use, and takes plain data (stores or their snapshots) so it can be tested without
// React.

// Mount operations that move the mount physically, stopped by the mount stop of the server, which cancels every
// operation holding the mount before stopping its axes, so it ends each of these, nudges and remote-control motions
// included. TPPA and DARV sessions also hold the mount, but they are not motions: each has an interruption of its own.
export const MOUNT_MOTIONS: ReadonlySet<OperationKind> = new Set<OperationKind>(['mount.slew', 'mount.goto', 'mount.flip', 'mount.park', 'mount.unpark', 'mount.home', 'mount.findHome', 'mount.nudge', 'mount.remoteMove'])

// Motion and capability fields of a mount state the Abort depends on.
export type MountMotionState = Pick<MountState, 'connected' | 'canAbort' | 'slewing' | 'moving' | 'parking' | 'homing'>

// Device identity the status bar matches operations and states against.
export type ScopedDevice = Pick<DeviceSummary, 'id' | 'connectionId' | 'name'>

// Returns the running operations holding at least one device of the server connections, in start order (Unix
// milliseconds, then operation id); empty without a server connection. Operations without devices are never
// included, since nothing scopes them to a connection.
export function scopedRunningOperations(operations: Readonly<Record<string, OperationRecord>>, serverIds: readonly string[]): OperationRecord[] {
	if (serverIds.length === 0) return []

	return Object.values(operations)
		.filter((operation) => operation.state === 'running' && operation.devices.some((device) => serverIds.includes(device.connectionId)))
		.sort((a, b) => a.startedAt - b.startedAt || (a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0))
}

// Returns whether a mount is moving: a running motion of MOUNT_MOTIONS holds that exact device, or its driver
// reports a goto or flip, a manual axis motion, parking, or homing, which covers motions started outside the
// application, such as from a hand controller.
export function mountMoving(state: MountMotionState | undefined, operations: readonly OperationRecord[], mount: ScopedDevice): boolean {
	return (state !== undefined && (state.slewing || state.moving || state.parking || state.homing)) || mountMotionRunning(operations, mount)
}

// Returns whether a running motion of MOUNT_MOTIONS holds that exact mount.
export function mountMotionRunning(operations: readonly OperationRecord[], mount: ScopedDevice): boolean {
	return operations.some((operation) => operation.state === 'running' && MOUNT_MOTIONS.has(operation.kind) && operation.devices.some((device) => device.connectionId === mount.connectionId && device.deviceId === mount.id))
}

// Inputs that decide whether the profile's mount can be aborted.
export interface MountAbortInput {
	// State of the event socket of the tab; absent before it first opened.
	readonly link: ServerLink | undefined
	// Ids of the active profile's open server connections.
	readonly serverIds: readonly string[]
	// Ids of the server connections the control store mirrors.
	readonly watched: readonly string[]
	// Device assigned to the profile's MOUNT role on a watched connection.
	readonly mount: ScopedDevice | undefined
	// Control state of that mount, read only while the control store mirrors its connection.
	readonly state: MountMotionState | undefined
	// Running operations of the server connections.
	readonly operations: readonly OperationRecord[]
}

// Mount the status bar may abort.
export interface MountAbortTarget {
	// Exact id of the mount on its connection.
	readonly deviceId: string
	// Driver-reported name of the mount.
	readonly name: string
}

// Returns the mount the status bar may abort, or undefined unless every condition holds: the event socket is
// online (a closed socket means the state may be stale), the mount belongs to an active server connection and
// the control store mirrors that same connection, the driver reports it connected and able to abort, and it
// is moving.
export function mountAbortTarget({ link, serverIds, watched, mount, state, operations }: MountAbortInput): MountAbortTarget | undefined {
	if (link !== 'online' || !mount || !serverIds.includes(mount.connectionId) || !watched.includes(mount.connectionId)) return undefined
	if (!state?.connected || !state.canAbort || !mountMoving(state, operations, mount)) return undefined
	return { deviceId: mount.id, name: mount.name }
}

// Failure of a device of the active connections, as listed by the status bar.
export interface DeviceError {
	// Id of the open connection of the device.
	readonly connectionId: string
	// Exact id of the device.
	readonly deviceId: string
	// Driver-reported name of the device.
	readonly name: string
	// Message of the failure.
	readonly message: string
}

// Inputs of the device errors of the active connections.
export interface DeviceErrorsInput {
	// Ids of the active profile's open server connections.
	readonly serverIds: readonly string[]
	// Ids of the server connections the device store tracks, its devices, and their connect failures by deviceKey.
	readonly devices: { readonly watched: readonly string[]; readonly devices: readonly ScopedDevice[]; readonly errors: Readonly<Record<string, string>> }
	// Ids of the server connections the control store mirrors and its command failures by device id.
	readonly control: { readonly watched: readonly string[]; readonly errors: Readonly<Record<string, string>> }
}

// Returns the failure of a device: its refused or failed command while the control store mirrors the connection of the
// device, else its connect or driver failure of the device store, its connect failures given by deviceKey; undefined
// for none. With both it is the command failure, the more recent one.
export function deviceFailure(device: Pick<DeviceSummary, 'connectionId' | 'id'>, connectErrors: Readonly<Record<string, string>>, control: DeviceErrorsInput['control']): string | undefined {
	return (control.watched.includes(device.connectionId) ? control.errors[device.id] : undefined) ?? connectErrors[summaryKey(device)]
}

// Returns the failures of the devices of the active server connections, in device list order (deviceFailure), each
// only while the device store tracks the connection of the device.
export function scopedDeviceErrors({ serverIds, devices, control }: DeviceErrorsInput): DeviceError[] {
	const errors: DeviceError[] = []

	for (const device of devices.devices) {
		const { connectionId } = device
		if (!serverIds.includes(connectionId) || !devices.watched.includes(connectionId)) continue
		const message = deviceFailure(device, devices.errors, control)
		if (message) errors.push({ connectionId, deviceId: device.id, name: device.name, message })
	}

	return errors
}

// Condition of the active profile's equipment that still works but gives wrong results, as listed by the status bar.
export interface StatusWarning {
	// Stable id of the condition, such as "mount-site".
	readonly id: string
	// Short name of what it concerns, such as "Mount site".
	readonly label: string
	// What is wrong and what it changes, in words.
	readonly message: string
	// Device it concerns, opened in Equipment Control to fix it.
	readonly device: ScopedDevice
}

// Inputs of the warnings of the active connections.
export interface StatusWarningsInput {
	// Ids of the active profile's open server connections.
	readonly serverIds: readonly string[]
	// Device assigned to the profile's MOUNT role.
	readonly mount: ScopedDevice | undefined
	// Control state of that mount, read only while the control store mirrors its connection.
	readonly mountState: Pick<MountState, 'connected' | 'site'> | undefined
	// Observing site of the active profile, latitude and longitude in degrees; absent when it has none.
	readonly observer: { readonly name?: string; readonly latitude: number; readonly longitude: number } | undefined
}

// Returns the warnings of the active server connections: today the profile's mount, connected, reporting another site than
// the profile's observing site (mountSiteDiffers), so it converts coordinates for another place, with the distance between
// them. Nothing is said without an observing site, since there is nothing to compare with.
export function scopedWarnings({ serverIds, mount, mountState, observer }: StatusWarningsInput): StatusWarning[] {
	if (!mount || !serverIds.includes(mount.connectionId) || !mountState?.connected || !observer) return []
	if (!mountSiteDiffers(mountState.site, observer)) return []
	const kilometers = mountSiteDistance(mountState.site, observer)
	const distance = formatKilometers(kilometers, kilometers < 10 ? 1 : 0)
	return [{ id: 'mount-site', label: 'Mount site', message: `Reports a site ${distance} from ${observer.name ?? 'the active site'}, so it converts coordinates for another place`, device: mount }]
}

// Severity of a status value, mapped to a text color by the status bar; the text always states the value too.
export type StatusTone = 'muted' | 'idle' | 'active' | 'ok' | 'error'

// Value of a status bar item: its text and severity.
export interface StatusValue {
	// Text of the value, such as "Tracking" or "-10.2°C".
	readonly text: string
	// Severity of the value.
	readonly tone: StatusTone
}

// Severity of each role status.
const ROLE_STATUS_TONES: Readonly<Record<RoleStatus, StatusTone>> = {
	notSelected: 'muted',
	unavailable: 'muted',
	connectionClosed: 'muted',
	conflict: 'error',
	disconnected: 'idle',
	connecting: 'active',
	connected: 'ok',
	disconnecting: 'active',
	error: 'error',
}

// Returns the status of a role as a value: its label and the severity of its status.
export function roleValue(status: RoleStatus): StatusValue {
	return { text: ROLE_STATUS_LABELS[status], tone: ROLE_STATUS_TONES[status] }
}

// Returns the state of the event socket as text: online once open, reconnecting after it closed, and connecting
// before it first opened.
export function serverLinkLabel(link: ServerLink | undefined) {
	return link === 'online' ? 'Online' : link === 'offline' ? 'Reconnecting' : 'Connecting'
}

// Returns the state of the active profile's connections as text, such as "Observatory · Connected", or, for several,
// "2 connections · 1 of 2 connected".
export function connectionLabel(names: readonly string[], status: ProfileConnectionsStatus, open: number = status === 'connected' ? names.length : 0) {
	if (names.length === 0) return 'No connection'
	const name = names.length === 1 ? names[0] : `${names.length} connections`
	return `${name} · ${status === 'connected' ? 'Connected' : status === 'partial' ? `${open} of ${names.length} connected` : status === 'connecting' ? 'Connecting' : 'Disconnected'}`
}

// Returns the running capture session of a camera, or undefined without a camera or while its latest session ended.
export function activeCapture(sessions: Readonly<Record<string, CaptureSession>>, camera: ScopedDevice | undefined): CaptureSession | undefined {
	const session = camera && sessions[cameraKey(camera.connectionId, camera.id)]
	return captureRunning(session) ? session : undefined
}

// Returns the completed part of a running capture in whole percent, [0, 100]: of the frames requested, counting the
// frame in flight by the progress of its exposure, or, for a loop, of the exposure of the current frame, undefined
// between frames or before the driver reported any progress.
export function capturePercent(session: Pick<CaptureSession, 'phase' | 'captured' | 'count' | 'exposure'>): number | undefined {
	const fraction = session.phase === 'exposing' ? frameProgress(session.exposure)?.fraction : undefined
	if (session.count === undefined) return fraction === undefined ? undefined : Math.floor(fraction * 100)
	const inFlight = session.phase === 'reading' ? 1 : (fraction ?? 0)
	return session.count > 0 ? Math.min(100, Math.floor(((session.captured + inFlight) / session.count) * 100)) : undefined
}

// Returns the value of a running capture: "Stopping" once a stop was requested, otherwise the frames taken out of
// those requested and the completed percentage, such as "12/50 · 24%", or the frames taken so far for a loop, which
// has no total.
export function captureValue(session: Pick<CaptureSession, 'phase' | 'stopping' | 'captured' | 'count' | 'exposure'>): StatusValue {
	if (session.stopping) return { text: 'Stopping', tone: 'active' }
	const frames = session.count === undefined ? String(session.captured) : `${session.captured}/${session.count}`
	const percent = capturePercent(session)
	return { text: percent === undefined ? frames : `${frames} · ${percent}%`, tone: 'active' }
}

// Returns the running guiding session of a guide camera, or undefined without a camera or while its latest session
// ended.
export function activeGuiding(sessions: Readonly<Record<string, GuidingSessionSummary>>, camera: ScopedDevice | undefined): GuidingSessionSummary | undefined {
	const session = camera && sessions[cameraKey(camera.connectionId, camera.id)]
	return guidingRunning(session) ? session : undefined
}

// Returns the value of a running guiding session. While guiding it shows a dither or a settle in progress, or the
// total RMS of the latest guide steps: in arcseconds (RMS in guide pixels times the pixel scale in arcseconds per
// pixel) when the scale is known, otherwise in guide pixels; with no measured step yet it shows "Guiding". In any
// other state it shows the guider state alone, never an RMS left from an earlier guiding period.
export function guidingValue(session: Pick<GuidingSessionSummary, 'state' | 'settling' | 'dithering' | 'rms' | 'pixelScale'>): StatusValue {
	const { state, rms, pixelScale } = session

	if (state === 'guiding') {
		if (session.dithering) return { text: 'Dithering', tone: 'active' }
		if (session.settling) return { text: 'Settling', tone: 'active' }
		if (!rms || !(rms.samples > 0) || !Number.isFinite(rms.total)) return { text: GUIDING_STATE_LABELS.guiding, tone: 'ok' }
		const text = pixelScale !== undefined && Number.isFinite(pixelScale) && pixelScale > 0 ? `RMS ${formatFixed(rms.total * pixelScale, 2)}″` : `RMS ${formatFixed(rms.total, 2)} px`
		return { text, tone: 'ok' }
	}

	return { text: GUIDING_STATE_LABELS[state], tone: state === 'lostLock' ? 'error' : 'active' }
}

// Returns the ids of the operations a capture and a guiding session hold: the capture's camera.capture, and the
// guiding session's camera.guiding and, while it guides, guideOutput.guiding. They are shown through their session.
export function sessionOperationIds(capture: Pick<CaptureSession, 'operationId'> | undefined, guiding: Pick<GuidingSessionSummary, 'operationId' | 'runOperationId'> | undefined): Set<string> {
	const ids = new Set<string>()
	if (capture?.operationId) ids.add(capture.operationId)
	if (guiding?.operationId) ids.add(guiding.operationId)
	if (guiding?.runOperationId) ids.add(guiding.runOperationId)
	return ids
}

// Returns the operations not shown through a session, by exact operation id, in their order.
export function otherOperations(operations: readonly OperationRecord[], sessionIds: ReadonlySet<string>): OperationRecord[] {
	return operations.filter((operation) => !sessionIds.has(operation.operationId))
}

// Roles with a device chip in the status bar, in display order: imaging, then telescope, then observatory.
export const CHIP_ROLES = ['MAIN_CAMERA', 'FILTER_WHEEL', 'FOCUSER', 'ROTATOR', 'MOUNT', 'GUIDE_CAMERA', 'DOME', 'COVER', 'FLAT_PANEL', 'WEATHER'] as const satisfies readonly StatusChipRole[]

// Role with a device chip in the status bar.
export type ChipRole = (typeof CHIP_ROLES)[number]

// Whether a role has a device chip in the status bar.
export function isChipRole(role: EquipmentRole): role is ChipRole {
	return (CHIP_ROLES as readonly EquipmentRole[]).includes(role)
}

// Short word of each chip, shown before its reading where the bar has room for it (from 1280 px), so two cameras, or an
// Open and an Off, are told apart without a tooltip.
export const CHIP_WORDS: Readonly<Record<ChipRole, string>> = {
	MAIN_CAMERA: 'Cam',
	FILTER_WHEEL: 'Filter',
	FOCUSER: 'Focus',
	ROTATOR: 'Rot',
	MOUNT: 'Mount',
	GUIDE_CAMERA: 'Guide',
	DOME: 'Dome',
	COVER: 'Cover',
	FLAT_PANEL: 'Panel',
	WEATHER: 'Weather',
}

// Returns the chips that open a group of the bar: the first chip shown, and each one whose role is of another group of
// the Equipment Setup (imaging, mount and guiding, observatory) than the chip shown before it. A hairline is drawn before
// them, so the groups are told apart and the chips within one stand together.
export function groupLeaders(shown: readonly ChipRole[]): ReadonlySet<ChipRole> {
	const leaders = new Set<ChipRole>()
	let previous: string | undefined

	for (const role of shown) {
		const group = roleDefinition(role).group
		if (group !== previous) leaders.add(role)
		previous = group
	}

	return leaders
}

// What the pill of the Sequencer runs says in the bar.
export interface RunPill {
	// Words of the pill.
	readonly text: string
	// The same and more for its tooltip: the plans, and the step of a single run.
	readonly title: string
	// Tone of the most urgent of what the runs do.
	readonly tone: 'warning' | 'active' | 'neutral'
}

// Tone and words of each activity of a run, the most urgent first.
const RUN_ACTIVITIES = [
	['stopping', 'warning', 'Stopping'],
	['ending', 'warning', 'Ending'],
	['running', 'active', 'Running'],
	['waiting', 'neutral', 'Waiting'],
] as const

// Returns the pill of the runs of the Sequencer going on (at least one): for a single run, its target and, while it takes
// a block, the filter, the exposure, and the frames of that block, such as "Run · M 42 · L 300 s · 24/40", else what it
// does (Waiting, Ending, Stopping); for several, how many and the most urgent of what they do.
export function runPill(runs: readonly Pick<SequencerRunSnapshot, 'planName' | 'state' | 'phase' | 'step' | 'target' | 'block'>[]): RunPill {
	const activities = new Set(runs.map(runActivity))
	const [activity, tone, label] = RUN_ACTIVITIES.find(([each]) => activities.has(each)) ?? RUN_ACTIVITIES[2]

	if (runs.length !== 1) return { text: `${runs.length} runs · ${label}`, title: `Sequencer: ${runs.map((run) => run.planName).join(', ')}`, tone }

	const [{ planName, step, target, block }] = runs
	const doing = activity === 'running' && block ? `${block.filter ?? 'No filter'} ${formatExposureTime(block.exposure)} · ${block.acquired}/${block.count}` : label
	return { text: ['Run', target?.name, doing].filter((part) => part !== undefined).join(' · '), title: `Sequencer: ${planName}${step ? ` · ${step.description}` : ''}`, tone }
}

// Roles in the order a narrow bar keeps their chips, within each group of fitItems: what tells at a glance whether the
// night is going (the mount, the imaging camera, the guide camera), then the imaging accessories, then the observatory,
// whose weather station comes last.
export const CHIP_PRIORITY = ['MOUNT', 'MAIN_CAMERA', 'GUIDE_CAMERA', 'FILTER_WHEEL', 'FOCUSER', 'ROTATOR', 'DOME', 'COVER', 'FLAT_PANEL', 'WEATHER'] as const satisfies readonly ChipRole[]

// Reading of a device chip: a short value after its icon, and whether the device moves.
export interface ChipValue {
	// Short value, such as "Slewing", "Moving 50000", or "Open"; empty for the icon alone.
	readonly text: string
	// Severity of the value.
	readonly tone: StatusTone
	// Whether the device is moving: slewing, homing, parking, a manual motion, a filter change, or a cover or shutter
	// opening or closing. Such a chip is the last one left out of a narrow bar.
	readonly moving: boolean
	// Full reading, shown as the chip's title, such as "Slewing" or "Position 50000 steps".
	readonly title: string
	// State of the device in words, the first line of its row in the details panel, such as "Exposing", "Tracking", "Idle",
	// or the name of the filter in place.
	readonly state: string
	// Readings that follow the state in the details panel, each with its name and unit, in display order; empty when the
	// device has none right now.
	readonly readings: readonly DeviceReading[]
}

// One reading of a device in the details panel, shown as its name and its value aligned against it.
export interface DeviceReading {
	// Name of the reading, such as "Sensor" or "Dew point".
	readonly label: string
	// Value with its unit, such as "-10.2 °C" or "50000 steps".
	readonly value: string
}

// Returns texts joined in order for a title, those that are absent left out.
function detailsText(texts: readonly (string | undefined | false)[]) {
	return texts.filter(Boolean).join(' · ')
}

// Returns the readings of a device from name and value pairs, in order, a pair whose value the device does not have right
// now left out.
function readingsOf(pairs: readonly (readonly [label: string, value: string | undefined | false])[]): DeviceReading[] {
	return pairs.flatMap(([label, value]) => (value ? [{ label, value }] : []))
}

// Returns readings as one line, such as "Sensor -10.2 °C · Cooler 45%", for a title.
export function readingsText(readings: readonly DeviceReading[]) {
	return readings.map(({ label, value }) => `${label} ${value}`).join(' · ')
}

// Reading of a connected device whose driver has reported no state yet.
const UNREPORTED: ChipValue = { text: '', tone: 'muted', moving: false, title: 'State not reported', state: 'State not reported', readings: [] }

// Readings of a chip by field; a reading the device does not have right now is absent.
type ChipReadings = Partial<Record<StatusChipField, string>>

// Returns the short value of a chip: the readings of the fields chosen that the device has, in the order of the fields.
function chipText(readings: ChipReadings, fields: readonly StatusChipField[]) {
	return fields.flatMap((field) => readings[field] ?? []).join(' ')
}

// Returns the short value of a chip and its tone, so that colour never carries a state alone: a state that asks for
// attention (active or error) always says its status word, first, even when the profile did not choose the status
// reading, and any other tone falls back to idle while the status word it belongs to is not shown.
function chipReading(readings: ChipReadings, fields: readonly StatusChipField[], tone: StatusTone): Pick<ChipValue, 'text' | 'tone'> {
	if (readings.status === undefined || fields.includes('status')) return { text: chipText(readings, fields), tone }
	if (tone === 'active' || tone === 'error') return { text: chipText(readings, ['status', ...fields]), tone }
	return { text: chipText(readings, fields), tone: 'idle' }
}

// Returns a sensor temperature in degrees Celsius rounded to 0.1 °C, such as "-10.2°C", or undefined when the driver
// reports none or a non-finite one. Rounding to -0 reads 0.0. The unit is joined to the number, unlike
// formatTemperature, because a chip separates its fields with spaces and a reading must stay one of them.
function temperatureText(temperature: number | undefined) {
	const text = formatFixed(temperature, 1)
	return text === MISSING ? undefined : `${text}°C`
}

// Returns a temperature in degrees Celsius as the details panel reads it, rounded to 0.1 °C with its unit apart, such as
// "-10.2 °C", or undefined when the driver reports none or a non-finite one.
function temperatureValue(temperature: number | undefined) {
	return temperature === undefined || !Number.isFinite(temperature) ? undefined : formatTemperature(temperature)
}

// Status of a camera in each phase of a capture that is running.
const CAPTURE_PHASE_STATUS: Readonly<Partial<Record<CapturePhase, string>>> = { starting: 'Starting', exposing: 'Exposing', reading: 'Reading', saving: 'Saving', waiting: 'Waiting', dithering: 'Dithering' }

// Returns the reading of a main or guide camera: what it is doing, from its running capture or, for any other tool, such
// as guiding, from the exposure its driver reports, its sensor temperature when the driver reports a finite one, and its
// cooler power in percent when it has a cooler.
export function cameraChip(state: Partial<Pick<CameraCapabilities, 'temperature' | 'exposing' | 'cooler'>> | undefined, capture?: Pick<CaptureSession, 'phase'>, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.MAIN_CAMERA.fields): ChipValue {
	const status = capture ? CAPTURE_PHASE_STATUS[capture.phase] : state?.exposing ? 'Exposing' : undefined
	const temperature = temperatureText(state?.temperature)
	const cooler = state?.cooler && Number.isFinite(state.cooler.power) ? `${Math.round(state.cooler.power)}%` : undefined
	const readings = readingsOf([
		['Sensor', temperatureValue(state?.temperature)],
		['Cooler', cooler],
	])
	const title = detailsText([status, readingsText(readings)]) || 'Connected'
	return { ...chipReading({ status, temperature, cooler }, fields, status ? 'active' : 'idle'), moving: false, title, state: status ?? 'Idle', readings }
}

// Returns the reading of a mount: its state word (mountStateWord), active while it moves, and its reported equatorial
// coordinates of date.
export function mountChip(state: (Pick<MountState, 'parking' | 'homing' | 'slewing' | 'moving' | 'parked' | 'tracking'> & Partial<Pick<MountState, 'rightAscension' | 'declination'>>) | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.MOUNT.fields): ChipValue {
	if (!state) return UNREPORTED
	const motion = mountMotion(state)
	const status = mountStateWord(state)
	const { rightAscension, declination } = state
	const position = rightAscension !== undefined && declination !== undefined ? [formatRightAscension(rightAscension, 0), formatDeclination(declination, 0)] : undefined
	const coordinates = position?.join(' ')
	return {
		...chipReading({ status, coordinates }, fields, motion ? 'active' : status === 'Tracking' ? 'ok' : 'idle'),
		moving: !!motion,
		title: coordinates ? `${status} · ${coordinates}` : status,
		state: status,
		readings: position
			? readingsOf([
					['RA', position[0]],
					['Dec', position[1]],
				])
			: [],
	}
}

// Returns the reading of a mount with what it is sent each time it connects added to its title, when anything.
function withSiteSync(chip: ChipValue, siteSync: string | undefined): ChipValue {
	return siteSync ? { ...chip, title: `${chip.title} · ${siteSync}` } : chip
}

// Returns the reading of a focuser: "Moving" while it moves, else "Compensating" while Nebulosa compensates it for the
// temperature, its position in steps, and its temperature.
export function focuserChip(state: Pick<FocuserState, 'moving' | 'position' | 'temperature'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.FOCUSER.fields, compensating: boolean = false): ChipValue {
	if (!state) return UNREPORTED
	const temperature = temperatureText(state.temperature)
	const readings = readingsOf([
		['Position', `${state.position.value} steps`],
		['Temperature', temperatureValue(state.temperature)],
	])
	const status = state.moving ? 'Moving' : compensating ? 'Compensating' : undefined
	const title = detailsText([status, readingsText(readings)])
	return { ...chipReading({ status, position: String(state.position.value), temperature }, fields, state.moving ? 'active' : 'idle'), moving: state.moving, title, state: status ?? 'Idle', readings }
}

// Returns the reading of a filter wheel: "Changing" while it changes filter, otherwise the name of the filter at its
// 0-based slot, or the 1-based slot number when the driver names none.
export function wheelChip(state: Pick<WheelState, 'moving' | 'position' | 'names'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.FILTER_WHEEL.fields): ChipValue {
	if (!state) return UNREPORTED
	if (state.moving) return { ...chipReading({ status: 'Changing' }, fields, 'active'), moving: true, title: 'Changing filter', state: 'Changing filter', readings: [] }
	const slot = `#${state.position + 1}`
	const name = state.names[state.position]
	return { text: chipText({ filter: name || slot }, fields), tone: 'idle', moving: false, title: name ? `${slot} · ${name}` : slot, state: name || slot, readings: name ? [{ label: 'Slot', value: String(state.position + 1) }] : [] }
}

// Returns the reading of a rotator: "Moving" while it moves, and its mechanical angle in degrees (not a sky position
// angle).
export function rotatorChip(state: Pick<RotatorState, 'moving' | 'angle'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.ROTATOR.fields): ChipValue {
	if (!state) return UNREPORTED
	const angle = `${formatFixed(state.angle.value, 1)}°`
	return { ...chipReading({ status: state.moving ? 'Moving' : undefined, angle }, fields, state.moving ? 'active' : 'idle'), moving: state.moving, title: `${state.moving ? 'Moving · ' : ''}Mechanical angle ${angle}`, state: state.moving ? 'Moving' : 'Idle', readings: [{ label: 'Mechanical angle', value: angle }] }
}

// Returns the reading of a dust cover: closed (parked), open, or moving.
export function coverChip(state: Pick<CoverState, 'parked' | 'parking'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.COVER.fields): ChipValue {
	if (!state) return UNREPORTED
	if (state.parking) return { ...chipReading({ status: 'Moving' }, fields, 'active'), moving: true, title: 'Moving', state: 'Moving', readings: [] }
	const status = state.parked ? 'Closed' : 'Open'
	return { text: chipText({ status }, fields), tone: 'idle', moving: false, title: status, state: status, readings: [] }
}

// Returns the reading of a flat panel: its light on or off, and, while on, its brightness in the driver's units.
export function flatPanelChip(state: Pick<FlatPanelState, 'enabled' | 'intensity'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.FLAT_PANEL.fields): ChipValue {
	if (!state) return UNREPORTED
	const brightness = state.enabled ? String(state.intensity.value) : undefined
	return { text: chipText({ status: state.enabled ? 'On' : 'Off', brightness }, fields), tone: 'idle', moving: false, title: brightness ? `On · brightness ${brightness}` : 'Off', state: state.enabled ? 'On' : 'Off', readings: readingsOf([['Brightness', brightness]]) }
}

// Text of each shutter state of a dome; an unknown one shows nothing.
const SHUTTER_TEXT: Readonly<Partial<Record<DomeState['shutterState'], string>>> = { OPEN: 'Open', CLOSED: 'Closed', OPENING: 'Opening', CLOSING: 'Closing', ERROR: 'Error' }

// Returns the reading of a dome: what its rotation is doing, when it is doing something, its shutter, when it has one,
// and its azimuth in degrees, Following while Nebulosa turns a still dome with the mount. The driver's slewing is never read: it is only the aggregate of the rotation (moving),
// homing, parking, and the shutter in motion (as the ASCOM Slewing property), and it reaches the tab as an event of its
// own after the one that changed them, so reading it would show a rotation for an instant as a shutter stops. A shutter
// opening or closing on a dome that does not rotate is said once, as the status.
export function domeChip(state: Pick<DomeState, 'moving' | 'homing' | 'parking' | 'parked' | 'hasShutter' | 'shutterState' | 'azimuth'> | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.DOME.fields, following: boolean = false): ChipValue {
	if (!state) return { ...UNREPORTED, text: '--' }
	const shutterMoving = state.hasShutter && (state.shutterState === 'OPENING' || state.shutterState === 'CLOSING')
	const azimuth = formatFullTurn(state.azimuth.value, 1)
	const rotation = state.parking ? 'Parking' : state.homing ? 'Homing' : state.moving ? 'Moving' : state.parked ? 'Parked' : following ? 'Following' : undefined
	const shutterText = state.hasShutter ? SHUTTER_TEXT[state.shutterState] : undefined
	const shutterOnly = shutterMoving && (rotation === undefined || rotation === 'Parked')
	const moving = shutterMoving || state.parking || state.homing || state.moving
	const shutter = state.hasShutter ? ` · shutter ${state.shutterState.toLowerCase()}` : ''
	const tone: StatusTone = state.hasShutter && state.shutterState === 'ERROR' ? 'error' : moving ? 'active' : 'idle'
	const readings = shutterOnly ? { status: shutterText, azimuth } : { status: rotation, shutter: shutterText, azimuth }
	return {
		...chipReading(readings, fields, tone),
		moving,
		title: `${rotation ?? `Azimuth ${azimuth}`}${shutter}`,
		state: (shutterOnly ? shutterText : rotation) ?? 'Idle',
		readings: readingsOf([
			['Azimuth', azimuth],
			['Shutter', !shutterOnly && shutterText],
		]),
	}
}

// Returns a weather reading rounded to the given decimals, with its unit and an optional name before it, such as
// "Wind 3.2 m/s", or undefined when the station does not report it or reports a non-finite one.
function weatherText(value: number | undefined, decimals: number, unit: string, name?: string) {
	const text = formatFixed(value, decimals)
	if (text === MISSING) return undefined
	return name ? `${name} ${text}${unit}` : `${text}${unit}`
}

// Returns the reading of a weather station: the readings the profile chose that it reports, each named when its unit alone
// would not tell it apart, such as "Safe 12.3°C RH 65%", never compared with a threshold by the application. Its status is
// the judgement of its driver, Safe in the ok tone or Unsafe as a failure, kept in view first, and
// absent when its driver does not judge its sensors. In the details panel, its status and temperature are its state, such
// as "Safe · 12.3 °C", or "Reporting" without either and "No readings" while it reports nothing, followed by every other
// reading it reports, as Equipment Control lists them.
export function weatherChip(state: WeatherState | undefined, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS.WEATHER.fields): ChipValue {
	if (!state) return UNREPORTED
	const status = weatherSafety(state)
	const readings: ChipReadings = {
		status,
		temperature: temperatureText(state.temperature),
		humidity: weatherText(state.humidity, 0, '%', 'RH'),
		dewPoint: weatherText(state.dewPoint, 1, '°C', 'Dew'),
		pressure: weatherText(state.pressure, 0, ' hPa'),
		cloudCover: weatherText(state.cloudCover, 0, '%', 'Cloud'),
		skyTemperature: weatherText(state.skyTemperature, 1, '°C', 'Sky'),
		skyQuality: weatherText(state.skyQuality, 2, '', 'SQM'),
		rain: weatherText(state.rainRate, 1, ' mm/h', 'Rain'),
		wind: weatherText(state.windSpeed, 1, ' m/s', 'Wind'),
		seeing: weatherText(state.starFWHM, 1, '″', 'Seeing'),
	}
	const all = weatherReadings(state).map(([label, value]) => ({ label, value }))
	const temperature = all.find(({ label }) => label === 'Temperature')
	const headline = detailsText([status, temperature?.value]) || (all.length > 0 ? 'Reporting' : 'No readings')
	const tone = status === undefined ? 'idle' : status === 'Safe' ? 'ok' : 'error'
	return { ...chipReading(readings, fields, tone), moving: false, title: detailsText([status, readingsText(all)]) || 'No readings', state: headline, readings: all.filter((reading) => reading !== temperature) }
}

// Role statuses of an assigned device that is not connected.
export type AbsentStatus = Exclude<RoleStatus, 'notSelected' | 'connected'>

// Returns the chip of a role whose assigned device is not connected, whatever readings the profile chose, since the
// Equipment Setup says the device is in use. A device connecting or disconnecting is active, says so, and is kept in view
// like a moving one; one disconnected, failed, or missing from the connection is a failure, whose icon the bar draws in
// red. A disconnected one is that red icon alone, its status in its title, while a failed or missing one says why.
export function absentChip(status: AbsentStatus): ChipValue {
	const switching = status === 'connecting' || status === 'disconnecting'
	const label = ROLE_STATUS_LABELS[status]
	return { text: status === 'disconnected' ? '' : label, tone: switching ? 'active' : 'error', moving: switching, title: label, state: label, readings: [] }
}

// Sessions that read through a device chip.
export interface ChipSessions {
	// Running capture of the main camera.
	readonly capture?: CaptureSession
	// Whether Nebulosa turns the dome with the mount.
	readonly domeFollowing?: boolean
	// Whether Nebulosa compensates the focuser for the temperature.
	readonly focuserCompensating?: boolean
	// What the mount is sent each time it connects (siteSyncText); absent while it is sent nothing.
	readonly mountSiteSync?: string
}

// Returns the reading of the device of a role, from the control state of the watched connection, or undefined while no
// device is assigned or present or its driver does not report it connected, for which the bar shows absentChip instead.
// fields are the readings shown.
export function roleChip(role: ChipRole, device: Pick<DeviceSummary, 'id' | 'connectionId' | 'connected' | 'type'> | undefined, control: ControlView, sessions: ChipSessions = {}, fields: readonly StatusChipField[] = DEFAULT_STATUS_CHIPS[role].fields): ChipValue | undefined {
	if (!device?.connected) return undefined

	switch (role) {
		case 'MAIN_CAMERA':
			return cameraChip(watchedDeviceState(control, 'camera', device), sessions.capture, fields)
		case 'GUIDE_CAMERA':
			return cameraChip(watchedDeviceState(control, 'camera', device), undefined, fields)
		case 'MOUNT':
			return withSiteSync(mountChip(watchedDeviceState(control, 'mount', device), fields), sessions.mountSiteSync)
		case 'FOCUSER':
			return focuserChip(watchedDeviceState(control, 'focuser', device), fields, sessions.focuserCompensating)
		case 'FILTER_WHEEL':
			return wheelChip(watchedDeviceState(control, 'wheel', device), fields)
		case 'ROTATOR':
			return rotatorChip(watchedDeviceState(control, 'rotator', device), fields)
		case 'DOME':
			return domeChip(watchedDeviceState(control, 'dome', device), fields, sessions.domeFollowing)
		case 'COVER':
			return coverChip(watchedDeviceState(control, 'cover', device), fields)
		case 'FLAT_PANEL':
			return flatPanelChip(watchedDeviceState(control, 'flatPanel', device), fields)
		case 'WEATHER':
			return weatherChip(watchedDeviceState(control, 'weather', device), fields)
	}
}

// Status of a role whose device the Equipment Setup assigns.
export type AssignedStatus = Exclude<RoleStatus, 'notSelected'>

// Returns whether a role of the setup has a device that is not there for the night: assigned, yet neither connected nor
// on its way to or from it. The rail marks Equipment while any role is so, as the bar draws its chip in red.
export function roleAbsent(status: RoleStatus): boolean {
	return status !== 'notSelected' && status !== 'connected' && status !== 'connecting' && status !== 'disconnecting'
}

// Returns whether the bar gives the device of a role a chip, from whether the profile shows it (visible) and the status
// of the role: a hidden device leaves the bar only while it is connected, since one of the setup that is not connected
// always says so.
export function chipShown(visible: boolean, status: AssignedStatus): boolean {
	return visible || status !== 'connected'
}

// Returns the chip of the device a role is assigned, as the bar shows it: the readings the profile chose (fields) while it
// is connected, from the control state of the watched connection and the sessions that read through it, and otherwise
// its status in words (absentChip).
export function deviceChip(role: ChipRole, status: AssignedStatus, device: Pick<DeviceSummary, 'id' | 'connectionId' | 'connected' | 'type'> | undefined, control: ControlView, sessions: ChipSessions, fields: readonly StatusChipField[]): ChipValue {
	const reading = status === 'connected' ? roleChip(role, device, control, sessions, fields) : undefined
	return reading ?? absentChip(status === 'connected' ? 'disconnected' : status)
}

// Chip of the status bar as the fitting sees it.
export interface BarItem {
	// Id of the chip: a role.
	readonly id: string
	// Whether it shows a failure, such as a device of the Equipment Setup that is not connected.
	readonly failed: boolean
	// Whether its device is moving.
	readonly moving: boolean
	// Whether it shows a running session.
	readonly active: boolean
	// Width of the chip as rendered, in CSS pixels.
	readonly width: number
}

// Operation of the status bar as the fitting sees it.
export interface FittedOperation {
	// Id of the operation.
	readonly id: string
	// Width of the operation as rendered, in CSS pixels.
	readonly width: number
}

// Operations the status bar shows.
export interface FittedOperations {
	// Ids of the operations shown in the bar.
	readonly visible: ReadonlySet<string>
	// Room they take, gaps included, in CSS pixels.
	readonly width: number
}

// Returns the operations that fit in the room of the bar, in order, before any chip, since each one carries its Abort;
// one that does not fit is skipped, so a narrower one after it may still fit. The first one is always shown, and the
// details panel lists the others. The room and the widths are in CSS pixels.
export function fitOperations(operations: readonly FittedOperation[], room: number, gap: number): FittedOperations {
	const visible = new Set<string>()
	let width = 0

	for (const operation of operations) {
		const cost = operation.width + gap
		if (visible.size > 0 && width + cost > room) continue
		visible.add(operation.id)
		width += cost
	}

	return { visible, width }
}

// Chips the status bar shows and what it leaves to the details panel.
export interface FittedItems {
	// Ids of the chips shown in the bar.
	readonly visible: ReadonlySet<string>
	// Chips and operations left out.
	readonly hidden: number
}

// Returns the rank of a chip in CHIP_PRIORITY; an id that is not a role comes last.
function chipRank(id: string) {
	const rank = (CHIP_PRIORITY as readonly string[]).indexOf(id)
	return rank < 0 ? CHIP_PRIORITY.length : rank
}

// Returns the chips that fit in the room the operations left, by priority: failures, then moving devices, then running
// sessions, then the others, each group in CHIP_PRIORITY order; a chip that does not fit is skipped, so a narrower one
// after it may still fit. The room and the widths are in CSS pixels, and each chip after the first costs the gap between
// items too.
export function fitItems(items: readonly BarItem[], room: number, gap: number, hiddenOperations: number): FittedItems {
	const group = (item: BarItem) => (item.failed ? 0 : item.moving ? 1 : item.active ? 2 : 3)
	const priority = items.toSorted((a, b) => group(a) - group(b) || chipRank(a.id) - chipRank(b.id))
	const visible = new Set<string>()
	let left = room

	for (const item of priority) {
		const cost = item.width + gap
		if (cost > left) continue
		visible.add(item.id)
		left -= cost
	}

	return { visible, hidden: items.length - visible.size + hiddenOperations }
}

// Opportunistic item as the fitting sees it: a reading of the clock, or the chip of the Sky selection.
export interface BarClock {
	// Id of the item: a reading of the clock, or SKY_SELECTION_ID.
	readonly id: string
	// Width of the item as rendered, in CSS pixels.
	readonly width: number
}

// Id the chip of the Sky selection is fitted and measured by.
export const SKY_SELECTION_ID = 'sky-selection'

// Returns the opportunistic items that fit, in order, a later one only if the one before it fit: the readings of the clock,
// then the chip of the Sky selection. They take no room fitItems gave out, so they are shown only when nothing else is left
// out, in the room left after the operations and every chip, and are never counted on the details button. Widths and room
// are in CSS pixels, as for fitItems.
export function fitClocks(clocks: readonly BarClock[], items: readonly BarItem[], { hidden }: Pick<FittedItems, 'hidden'>, room: number, gap: number): Set<string> {
	const shown = new Set<string>()
	if (hidden > 0) return shown

	let left = room - items.reduce((sum, item) => sum + item.width + gap, 0)

	for (const clock of clocks) {
		const cost = clock.width + gap
		if (cost > left) break
		shown.add(clock.id)
		left -= cost
	}

	return shown
}

// Row of a role's device in the details panel.
export interface RoleDetail {
	// State of the device in words, with its tone: what it is doing while connected (see ChipValue.state), in the active
	// tone while it moves, otherwise its role status.
	readonly state: StatusValue
	// Readings that follow the state (see ChipValue.readings); empty when there are none.
	readonly readings: readonly DeviceReading[]
}

// Returns the row of a role's assigned device for the details panel. A connected device says what it does and what it
// reads, from its chip (see roleChip), such as the readings of a weather station. One that
// is not connected says its role status in the tone its chip has, since the Equipment Setup says it is in use, except a
// guide output, which is absent until its mount or camera connects.
export function roleDetail(role: EquipmentRole, status: AssignedStatus, device: Pick<DeviceSummary, 'id' | 'connectionId' | 'connected' | 'type'> | undefined, control: ControlView, sessions?: ChipSessions): RoleDetail {
	if (!isChipRole(role)) return { state: roleValue(status), readings: [] }
	const chip = status === 'connected' ? roleChip(role, device, control, sessions) : absentChip(status)
	if (!chip) return { state: roleValue('disconnected'), readings: [] }
	return { state: { text: chip.state, tone: chip.moving ? 'active' : chip.tone }, readings: chip.readings }
}

// Returns the time an operation has run, from its start in Unix milliseconds to now in Unix milliseconds, as
// "m:ss" or, from one hour, "h:mm:ss"; a start after now (clocks of the server and the browser differ) reads 0:00.
export function formatElapsed(startedAt: number, now: number) {
	return formatClockDuration((now - startedAt) / 1000)
}

// Returns the progress an operation reports, such as "2/5 · Moving to 1100", or undefined while it reports none.
export function progressText(progress: OperationProgress | undefined) {
	if (!progress || !(progress.steps >= 1)) return undefined
	return progress.message ? `${progress.step}/${progress.steps} · ${progress.message}` : `${progress.step}/${progress.steps}`
}

// Running operation of the status bar.
export interface BarOperation {
	// Id of the operation, or MOUNT_MOTION_ID for a motion of the mount no operation holds.
	readonly id: string
	// Icon of the operation.
	readonly icon: IconName
	// Name of the operation, such as "Slew" or "Capture".
	readonly label: string
	// Names of the devices it holds, such as "Focuser Simulator", which tell two operations of the same name apart; absent
	// when the tab knows none of them.
	readonly target?: string
	// Short progress, such as "12/50 · 24%" or "2/5"; absent while it reports none.
	readonly detail?: string
	// Severity of the progress, for a session whose state can fail, such as guiding that lost its star; absent for the tone
	// of a running operation.
	readonly tone?: StatusTone
	// Full description, shown as its title, such as "Move · 2/5 · Moving to 1100".
	readonly title: string
	// Whether the operation can be interrupted from the bar.
	readonly abortable: boolean
}

// Id of the bar operation standing for a motion of the mount that no operation holds, such as one from a hand controller.
export const MOUNT_MOTION_ID = 'mount-motion'

// Sessions that give the operations of the bar a better progress than the operation itself reports.
export interface BarOperationSessions {
	// Latest capture session of each camera.
	readonly captures: Readonly<Record<string, CaptureSession>>
	// Latest guiding session of each camera.
	readonly guiding: Readonly<Record<string, GuidingSessionSummary>>
}

// Returns the names of the devices of an operation that are among devices, joined by commas, or undefined when none is.
export function operationTarget(operation: Pick<OperationRecord, 'devices'>, devices: readonly ScopedDevice[]): string | undefined {
	const names = operation.devices.flatMap((ref) => devices.find((device) => device.id === ref.deviceId && device.connectionId === ref.connectionId)?.name ?? [])
	return names.length > 0 ? names.join(', ') : undefined
}

// Returns the running operations as the bar shows them, those it can interrupt first, each group in start order, each
// named with its devices among devices. A capture shows its frames and a guiding session its state (guidingValue) as its
// progress. A guiding session counts once: its guideOutput.guiding is part of its camera.guiding, which interrupts both.
export function barOperations(operations: readonly OperationRecord[], { captures, guiding }: BarOperationSessions, abortable: (operation: OperationRecord) => boolean, devices: readonly ScopedDevice[] = []): BarOperation[] {
	const runs = new Set(Object.values(guiding).map((session) => session.runOperationId))
	const shown: BarOperation[] = []

	for (const operation of operations) {
		if (runs.has(operation.operationId)) continue

		const [icon, label] = OPERATION_LABELS[operation.kind]
		const capture = operation.kind === 'camera.capture' ? Object.values(captures).find((session) => session.operationId === operation.operationId) : undefined
		const session = operation.kind === 'camera.guiding' ? Object.values(guiding).find((candidate) => candidate.operationId === operation.operationId) : undefined
		const state = session && guidingValue(session)
		const { progress } = operation
		// A session guiding with no measured step yet says only its name.
		const detail = capture ? captureValue(capture).text : state ? (state.text === label ? undefined : state.text) : progress && progress.steps >= 1 ? `${progress.step}/${progress.steps}` : undefined
		const full = state ? detail : (progressText(progress) ?? detail)
		const target = operationTarget(operation, devices)
		const name = target ? `${label} of ${target}` : label
		shown.push({ id: operation.operationId, icon, label, target, detail, tone: state?.tone, title: full ? `${name} · ${full}` : name, abortable: abortable(operation) })
	}

	return [...shown.filter((operation) => operation.abortable), ...shown.filter((operation) => !operation.abortable)]
}

// Device types whose stop interrupts a motion.
export type InterruptibleDevice = 'mount' | 'focuser' | 'rotator' | 'dome' | 'cover' | 'guideOutput'

// Device each motion other than those of a mount is stopped through. A filter wheel has no abort, and a change of an
// INDI property cannot be interrupted.
const DEVICE_MOTIONS: Readonly<Partial<Record<OperationKind, InterruptibleDevice>>> = {
	'focuser.move': 'focuser',
	'focuser.temperatureCompensation': 'focuser',
	'rotator.move': 'rotator',
	'rotator.home': 'rotator',
	'dome.slew': 'dome',
	'dome.home': 'dome',
	'dome.park': 'dome',
	'dome.unpark': 'dome',
	'dome.shutter': 'dome',
	'dome.move': 'dome',
	'cover.open': 'cover',
	'cover.close': 'cover',
	'guideOutput.pulse': 'guideOutput',
}

// Camera a session of a tool works with.
interface SessionCamera {
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
}

// Session of a camera tool, as far as interrupting it goes.
export interface InterruptibleSession {
	// Id of the session.
	readonly sessionId: string
	// Camera of the session.
	readonly camera: SessionCamera
}

// Tool whose session is ended to interrupt its operation.
export type InterruptibleTool = 'autoFocus' | 'tppa' | 'ipolar' | 'darv' | 'flatWizard' | 'matchedFlats' | 'darkLibraryWizard' | 'sensorCharacterization' | 'targetCentering' | 'mountPointing' | 'guiding'

// The one command that interrupts an operation: the stop of a device, the stop of the cooling or warm-up of a camera,
// the end of the slaving of a dome, the abort of a capture, or the end of a session.
export type Interruption =
	| { readonly type: 'device'; readonly device: InterruptibleDevice; readonly deviceId: string }
	| { readonly type: 'cooling'; readonly deviceId: string }
	| { readonly type: 'domeSlaving'; readonly connectionId: string; readonly deviceId: string }
	| { readonly type: 'capture'; readonly camera: SessionCamera; readonly sessionId: string; readonly abort: boolean }
	| { readonly type: 'session'; readonly tool: InterruptibleTool; readonly session: InterruptibleSession }

// What decides how an operation can be interrupted.
export interface InterruptionInput {
	// State of the event socket of the tab; absent before it first opened.
	readonly link: ServerLink | undefined
	// Control states of the watched connection.
	readonly control: ControlView
	// Latest sessions of each tool, by camera.
	readonly captures: Pick<CaptureRuntime, 'sessions'>
	readonly guiding: Pick<GuidingRuntime, 'sessions'>
	readonly autoFocus: Pick<AutoFocusRuntime, 'sessions'>
	readonly tppa: Pick<TppaRuntime, 'sessions'>
	readonly ipolar: Pick<IPolarRuntime, 'sessions'>
	readonly darv: Pick<DarvRuntime, 'sessions'>
	readonly flatWizard: Pick<FlatWizardRuntime, 'sessions'>
	readonly matchedFlats: Pick<MatchedFlatsMirror, 'sessions'>
	readonly darkLibraryWizard: Pick<DarkLibraryWizardRuntime, 'sessions'>
	readonly sensorCharacterization: Pick<SensorCharacterizationRuntime, 'sessions'>
	readonly targetCentering: Pick<TargetCenteringRuntime, 'sessions'>
	readonly mountPointing: Pick<MountPointingRuntime, 'sessions'>
	// Domes Nebulosa turns with their mount.
	readonly domeSlaving: Pick<DomeSlavingMirror, 'slavings'>
}

// Returns the stop of the device of a motion, when the control store mirrors its connection, its driver reports it
// connected, and able to stop.
function deviceInterruption(device: InterruptibleDevice, operation: OperationRecord, control: InterruptionInput['control']): Interruption | undefined {
	const ref = operation.devices.find(({ connectionId, deviceId }) => control.watched.includes(connectionId) && control.states[device][deviceId])
	const state = ref && control.states[device][ref.deviceId]
	if (!ref || !state?.connected || ('canAbort' in state && !state.canAbort)) return undefined
	return { type: 'device', device, deviceId: ref.deviceId }
}

// Returns the session of a tool whose operation this is as an interruption, or undefined when the tab does not know it.
function sessionInterruption(tool: InterruptibleTool, sessions: Readonly<Record<string, InterruptibleSession & { readonly operationId: string }>>, operationId: string): Interruption | undefined {
	const session = Object.values(sessions).find((candidate) => candidate.operationId === operationId)
	return session && { type: 'session', tool, session }
}

// Returns the command that interrupts a running operation, or undefined when none can: the operation has none, or the
// event socket is not online (a closed socket means the state may be stale). A motion is stopped through its device, a
// cooling or warm-up through the cooling stop of its camera, the slaving of a dome by switching it off as its page does, a capture aborts its exposure, or ends after it when the camera cannot abort, and a session of a tool is ended, with
// whatever it has done kept as its own Stop keeps it.
export function operationInterruption(operation: OperationRecord, input: InterruptionInput): Interruption | undefined {
	if (input.link !== 'online' || operation.state !== 'running') return undefined

	const { operationId, kind } = operation
	const device = MOUNT_MOTIONS.has(kind) ? 'mount' : DEVICE_MOTIONS[kind]
	if (device) return deviceInterruption(device, operation, input.control)

	switch (kind) {
		case 'camera.cool':
		case 'camera.warm': {
			const ref = operation.devices.find(({ connectionId, deviceId }) => input.control.watched.includes(connectionId) && input.control.states.camera[deviceId])
			return ref && input.control.states.camera[ref.deviceId]?.connected ? { type: 'cooling', deviceId: ref.deviceId } : undefined
		}
		case 'camera.capture': {
			const session = Object.values(input.captures.sessions).find((candidate) => candidate.operationId === operationId)
			if (!session) return undefined
			const camera = { connectionId: session.connectionId, deviceId: session.deviceId }
			return { type: 'capture', camera, sessionId: session.sessionId, abort: watchedDeviceState(input.control, 'camera', { connectionId: camera.connectionId, id: camera.deviceId })?.canAbort ?? false }
		}
		case 'camera.guiding':
			return sessionInterruption('guiding', input.guiding.sessions, operationId)
		case 'focuser.autofocus':
			return sessionInterruption('autoFocus', input.autoFocus.sessions, operationId)
		case 'mount.tppa':
			return sessionInterruption('tppa', input.tppa.sessions, operationId)
		case 'camera.ipolar':
			return sessionInterruption('ipolar', input.ipolar.sessions, operationId)
		case 'dome.slaving': {
			const ref = operation.devices.find(({ connectionId, deviceId }) => input.domeSlaving.slavings[domeSlavingKey(connectionId, deviceId)] !== undefined)
			return ref && { type: 'domeSlaving', connectionId: ref.connectionId, deviceId: ref.deviceId }
		}
		case 'camera.flatWizard':
			return sessionInterruption('flatWizard', input.flatWizard.sessions, operationId)
		case 'camera.matchedFlats':
			return sessionInterruption('matchedFlats', input.matchedFlats.sessions, operationId)
		case 'camera.darkLibraryWizard':
			return sessionInterruption('darkLibraryWizard', input.darkLibraryWizard.sessions, operationId)
		case 'camera.sensorCharacterization':
			return sessionInterruption('sensorCharacterization', input.sensorCharacterization.sessions, operationId)
		case 'mount.targetCentering':
			return sessionInterruption('targetCentering', input.targetCentering.sessions, operationId)
		case 'mount.pointingModel':
		case 'mount.pointingVerification':
			return sessionInterruption('mountPointing', input.mountPointing.sessions, operationId)
		case 'mount.darv': {
			const session = Object.values(input.darv.sessions).find((candidate) => candidate.measurements.some((measurement) => measurement.operationId === operationId))
			return session && { type: 'session', tool: 'darv', session }
		}
		default:
			return undefined
	}
}
