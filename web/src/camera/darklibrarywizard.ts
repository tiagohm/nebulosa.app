import type { CameraCapabilities, CaptureSnoop, DarkGroup, DarkLibraryWizardCaptureSettings, DarkLibraryWizardRequest, DarkLibraryWizardSessionSummary, DarkLibraryWizardState, DarkLightSuspicion, OperationDevice, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import type { FlatPlane } from 'nebulosa/src/imaging/analysis/flat/types'
import { proxy } from 'valtio'
import type { RoleAvailability } from '../equipment/availability'
import type { DarkFilterSlot, DarkFilterStatus } from '../equipment/darkfilter'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit } from '../http'
import { type CameraExposureSettings, DARK_LIBRARY_WIZARD_MAXIMUM_COUNT, DARK_LIBRARY_WIZARD_MAXIMUM_FRAMES, DARK_LIBRARY_WIZARD_MAXIMUM_GROUPS, type DarkLibraryWizardSettings } from '../profile/schema'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey, fitExposure, frameProgress } from './capture'
import { acceptSession, type CameraSessions, type CameraSessionSource, refreshSessions, sendSessionCommand } from './sessions'

// Dark Library Wizard sessions as this tab knows them. The server owns every session, whichever tab started it, so this
// store only mirrors them: the summary of the latest session of each camera arrives with every darkLibraryWizard:updated
// event and, on every socket (re)open, with the snapshot. Plans are the server's record of what was acquired, which the
// Calibration Library reads; a tab neither lists nor reuses them. Summaries are ordered by their revision, so a
// late event never replaces a newer state. Devices are addressed by their exact ids, never by role. A start carries a
// token, so a retried request answers the session of the first one; a step is confirmed with the step id the server
// published, so a stale or repeated confirmation never skips a later step. Durations are seconds, temperatures degrees
// Celsius, sizes bytes.

// Dark Library Wizard state of the tab.
export type DarkLibraryWizardRuntime = CameraSessions<DarkLibraryWizardSessionSummary>

// Dark Library Wizard state of the tab.
export const darkLibraryWizardRuntime = proxy<DarkLibraryWizardRuntime>({ sessions: {}, pending: {}, errors: {} })

// Where the sessions are read and the refreshes of their snapshot (sessions.ts); the summary is all the panel shows.
const DARK_LIBRARY_WIZARD_SESSIONS: CameraSessionSource = { url: '/api/dark-library-wizard', refreshes: new SnapshotRefreshes() }

// Size of a FITS block, in bytes: the header and the data of a file are each padded to a whole number of blocks.
const FITS_BLOCK_SIZE = 2880

// Blocks of the header of a frame: the most drivers usually need, and one more than the simulator writes.
const FITS_HEADER_BLOCKS = 2

// Bytes per sample of the estimate: the 16-bit integers drivers write for the sensors this estimates.
const BYTES_PER_SAMPLE = 2

// Label of each session state.
export const DARK_LIBRARY_WIZARD_STATE_LABELS: Readonly<Record<DarkLibraryWizardState, string>> = {
	preparing: 'Preparing',
	disablingPanel: 'Switching the flat panel off',
	movingDarkFilter: 'Moving to the dark filter',
	closingCover: 'Closing the cover',
	waitingForProtection: 'Waiting for the light protection',
	cooling: 'Cooling',
	stabilizing: 'Stabilizing the temperature',
	exposing: 'Exposing',
	measuring: 'Measuring',
	publishing: 'Saving',
	waitingForDecision: 'Waiting for a decision',
	paused: 'Paused, devices held',
	stopping: 'Stopping',
	restoring: 'Restoring the equipment',
	completed: 'Completed',
	cancelled: 'Stopped',
	failed: 'Failed',
}

// Label of the level of each plane of a frame, in DN: one for a mono sensor, one per color of a color sensor.
export const DARK_PLANE_LABELS: Readonly<Record<FlatPlane, string>> = { mono: 'Level', red: 'Level R', green: 'Level G', green1: 'Level G1', green2: 'Level G2', blue: 'Level B' }

// Explanation of each suspicion of light. None of them proves it.
export const DARK_SUSPICION_LABELS: Readonly<Record<DarkLightSuspicion, string>> = {
	saturation: 'Too much of the frame is at the clipping level for hot pixels.',
	levelExcursion: 'The level is above the frames accepted for this group.',
	structureChange: 'The spatial pattern differs from the frames accepted for this group.',
	exposureBound: 'The level is higher than a shorter exposure of this plan allows.',
}

// Returns whether a session is running: it has not ended.
export function darkLibraryWizardRunning(session: Pick<DarkLibraryWizardSessionSummary, 'endedAt'> | undefined): boolean {
	return session !== undefined && session.endedAt === undefined
}

// Equipment a start can use besides the camera, by exact ids.
export interface DarkLibraryWizardEquipment {
	// Filter wheel holding the dark slot.
	readonly wheel?: OperationDevice
	// Flat panel switched off.
	readonly panel?: OperationDevice
	// Dust cover closed.
	readonly cover?: OperationDevice
}

// Availability of the assigned devices; each is absent when the setup assigns none.
export interface DarkLibraryWizardAvailability {
	// Availability of the camera.
	readonly camera: RoleAvailability
	readonly wheel?: RoleAvailability
	readonly panel?: RoleAvailability
	readonly cover?: RoleAvailability
}

// Size of the plan a form describes.
export interface DarkLibraryWizardEstimate {
	// Accepted frames of every group.
	readonly frames: number
	// Time exposing those frames, in seconds; downloads, cooling, and retries come on top.
	readonly exposure: number
	// Min/max raw size of those files, in bytes; absent while the sensor is unknown.
	readonly bytes?: readonly [min: number, max: number]
}

// Returns whether two groups would take the same frames.
function sameGroup(a: DarkGroup, b: DarkGroup) {
	return a.exposure === b.exposure && a.temperature === b.temperature
}

// Returns the groups with a copy of one of them right below it. A copy repeats its original, which blocks the start until
// one of its settings changes.
export function duplicateDarkGroup(groups: readonly DarkGroup[], index: number): DarkGroup[] {
	return groups.toSpliced(index + 1, 0, groups[index])
}

// Returns the size of a plan: the frames of every group, their exposure, and the size of their files, which ignores
// downloads, cooling, and rejected frames. A frame has the size a capture of these settings gets: the subframe when
// there is one, else the whole sensor, in unbinned pixels, each side divided by its binning and rounded up, since drivers
// round either way and an estimate of disk space must not fall short. Each file holds the padded header and data of a
// FITS image; a readout mode named RGB stores three channels.
export function darkLibraryWizardEstimate(groups: readonly DarkGroup[], capture: Readonly<DarkLibraryWizardCaptureSettings>, capabilities?: CameraCapabilities): DarkLibraryWizardEstimate {
	const frames = groups.reduce((total, group) => total + group.count, 0)
	const seconds = groups.reduce((total, group) => total + group.count * group.exposure, 0)
	const width = capture.subframe ? capture.width : capabilities?.sensor?.width
	const height = capture.subframe ? capture.height : capabilities?.sensor?.height
	if (!width || !height) return { frames, exposure: seconds }

	const data = Math.ceil(width / capture.binX) * Math.ceil(height / capture.binY) * BYTES_PER_SAMPLE
	const minBytes = frames * (FITS_HEADER_BLOCKS + Math.ceil(data / FITS_BLOCK_SIZE)) * FITS_BLOCK_SIZE
	const maxBytes = frames * (FITS_HEADER_BLOCKS + Math.ceil((data * 3) / FITS_BLOCK_SIZE)) * FITS_BLOCK_SIZE

	return { frames, exposure: seconds, bytes: [minBytes, maxBytes] }
}

// Exposure a session still has to take, in seconds: every missing frame of every group, less what the frame being exposed
// already took.
export function darkLibraryWizardExposureLeft({ groups, state, exposure }: Pick<DarkLibraryWizardSessionSummary, 'state' | 'exposure'> & { readonly groups: readonly Pick<DarkLibraryWizardSessionSummary['groups'][number], 'exposure' | 'missing'>[] }) {
	const missing = groups.reduce((total, group) => total + group.missing * group.exposure, 0)
	const elapsed = state === 'exposing' ? (frameProgress(exposure)?.elapsed ?? 0) : 0
	return Math.max(0, missing - elapsed)
}

// Returns the camera settings a plan takes from Camera Acquisition, fitted to the camera's capabilities as a capture is:
// everything but its exposure time, which each group sets.
export function darkLibraryWizardCapture(exposure: Readonly<CameraExposureSettings>, capabilities?: CameraCapabilities): DarkLibraryWizardCaptureSettings {
	const { exposureTime: _, ...capture } = fitExposure(exposure, capabilities)
	return capture
}

// Light protection of a form, with whether it moves the wheel to the dark filter of the Equipment Setup resolved.
export interface DarkLibraryWizardProtection extends Pick<DarkLibraryWizardSettings, 'closeCover' | 'panelOff' | 'verifyFirstFrame'> {
	// Whether the wheel moves to the dark filter.
	readonly useDarkFilter: boolean
}

// Returns the light protection of a form: the dark filter is used when the setup designates one (designated) and the form
// does not turn it off; without a designation it never is.
export function darkLibraryWizardProtection(settings: Pick<DarkLibraryWizardSettings, 'useDarkFilter' | 'closeCover' | 'panelOff' | 'verifyFirstFrame'>, designated: boolean): DarkLibraryWizardProtection {
	return { useDarkFilter: designated && settings.useDarkFilter !== false, closeCover: settings.closeCover, panelOff: settings.panelOff, verifyFirstFrame: settings.verifyFirstFrame }
}

// Returns whether a protection blocks the light with an opaque cap the operator fits: it selects none of the dark filter,
// the cover, and the panel.
export function darkLibraryWizardManualCap({ useDarkFilter, closeCover, panelOff }: Pick<DarkLibraryWizardProtection, 'useDarkFilter' | 'closeCover' | 'panelOff'>) {
	return !useDarkFilter && !closeCover && !panelOff
}

// Returns the one-line summary of how a protection blocks the light: the devices it selects, or the manual cap, and
// whether the first frame of each group is verified.
export function darkLibraryWizardProtectionSummary(settings: DarkLibraryWizardProtection) {
	const { useDarkFilter, closeCover, panelOff, verifyFirstFrame } = settings
	const barriers = darkLibraryWizardManualCap(settings) ? ['Manual cap'] : [useDarkFilter && 'Dark filter', closeCover && 'Cover', panelOff && 'Panel off'].filter((name) => name !== false)
	return [...barriers, ...(verifyFirstFrame ? ['test frame'] : [])].join(' · ')
}

// Builds the start request of the form of a camera, with the camera settings of Camera Acquisition. darkFilter is the
// dark filter of the Equipment Setup the session moves the wheel to, absent when it leaves the wheel alone. Only the
// devices the protection selected are sent.
export function darkLibraryWizardRequest(
	settings: Readonly<DarkLibraryWizardSettings>,
	exposure: Readonly<CameraExposureSettings>,
	{ wheel, panel, cover }: DarkLibraryWizardEquipment,
	snoop: CaptureSnoop,
	capabilities?: CameraCapabilities,
	darkFilter?: DarkFilterSlot,
	timeZone?: string,
): Omit<DarkLibraryWizardRequest, 'token'> {
	return {
		capture: darkLibraryWizardCapture(exposure, capabilities),
		groups: settings.groups,
		protection: { ...(darkFilter && { darkFilter: { slot: darkFilter.slot, name: darkFilter.name } }), closeCover: settings.closeCover, panelOff: settings.panelOff, verifyFirstFrame: settings.verifyFirstFrame },
		thermal: { tolerance: settings.tolerance, hold: settings.hold, timeout: settings.timeout, rate: settings.rate },
		maximumRejections: settings.maximumRejections,
		...(darkFilter && wheel && { wheel }),
		...(settings.panelOff && panel && { panel }),
		...(settings.closeCover && cover && { cover }),
		...(settings.directory && { directory: settings.directory }),
		...(timeZone && { timeZone }),
		...(settings.purpose && { purpose: settings.purpose }),
		...(settings.generateMasters && { generateMasters: true }),
		snoop,
	}
}

// Returns what is wrong with one group of a plan, or undefined when nothing is: an exposure outside what the camera
// accepts (its range in seconds, when known), a frame count outside [1, DARK_LIBRARY_WIZARD_MAXIMUM_COUNT], a target the
// camera cannot set and report, or the exposure and target of an earlier group.
export function darkGroupProblem(groups: readonly DarkGroup[], index: number, capabilities?: CameraCapabilities): string | undefined {
	const group = groups[index]
	const range = capabilities?.exposure
	if (!(group.exposure > 0) || (range && (group.exposure < range.min || group.exposure > range.max))) return `The exposure of group ${index + 1} is outside what the camera accepts.`
	if (!(group.count >= 1 && group.count <= DARK_LIBRARY_WIZARD_MAXIMUM_COUNT)) return `Group ${index + 1} has at most ${DARK_LIBRARY_WIZARD_MAXIMUM_COUNT} frames.`
	if (group.temperature !== undefined && capabilities && !(capabilities.canSetTemperature && capabilities.temperature !== undefined)) return 'The camera cannot set and report a target temperature.'
	if (groups.findIndex((candidate) => sameGroup(candidate, group)) !== index) return `Group ${index + 1} repeats another one.`
	return undefined
}

// Returns why no session can start now, or undefined when one can. A selected device that cannot be used blocks the start
// instead of being replaced by a manual step, while a device nothing selected never does; selecting none is a manual
// cap, which only the warning with Start asks for. darkFilter is where the dark filter of the Equipment Setup stands with
// the wheel, which must be usable when the protection uses it. The server checks again.
export function darkLibraryWizardBlocker({ camera, wheel, panel, cover }: DarkLibraryWizardAvailability, settings: Readonly<DarkLibraryWizardSettings>, protection: DarkLibraryWizardProtection, darkFilter: DarkFilterStatus, capabilities?: CameraCapabilities): string | undefined {
	if (camera.status !== 'ready') return camera.message

	const { groups } = settings
	const { useDarkFilter, closeCover, panelOff } = protection
	if (useDarkFilter && wheel?.status !== 'ready') return wheel?.message ?? 'The setup has no filter wheel.'
	if (closeCover && cover?.status !== 'ready') return cover?.message ?? 'The setup has no cover.'
	if (panelOff && panel?.status !== 'ready') return panel?.message ?? 'The setup has no flat panel.'
	if (useDarkFilter && darkFilter === 'stale') return 'The wheel names the dark filter slot otherwise than the Equipment Setup; set it again there, or uncheck Use dark filter.'
	if (useDarkFilter && darkFilter !== 'usable') return 'The filter wheel does not report its slots.'

	if (groups.length === 0) return 'Add a group of frames.'
	if (groups.length > DARK_LIBRARY_WIZARD_MAXIMUM_GROUPS) return `A plan has at most ${DARK_LIBRARY_WIZARD_MAXIMUM_GROUPS} groups.`
	if (groups.reduce((total, group) => total + group.count, 0) > DARK_LIBRARY_WIZARD_MAXIMUM_FRAMES) return `A plan has at most ${DARK_LIBRARY_WIZARD_MAXIMUM_FRAMES} frames.`

	for (let index = 0; index < groups.length; index++) {
		const problem = darkGroupProblem(groups, index, capabilities)
		if (problem) return problem
	}

	return undefined
}

// Returns the target, in °C, proposed when a group takes one: the sensor temperature in whole degrees rounded down, so
// a cooler, which can only cool, reaches it, or 0 °C when the camera reports no temperature.
export function proposedDarkTemperature(sensor: number | undefined) {
	return sensor === undefined || !Number.isFinite(sensor) ? 0 : Math.floor(sensor)
}

// Returns the warning shown with Start for what no device can verify, or undefined when the devices verify everything.
// Starting is the operator's assertion of it: the manual cap when no device is selected, the opacity of the filter at
// the dark slot (darkSlot, 0-based; a slot's name proves nothing), and, when the panel is the only barrier, that an unlit
// panel really blocks the light.
export function darkLibraryWizardWarning(protection: Pick<DarkLibraryWizardProtection, 'useDarkFilter' | 'panelOff' | 'closeCover'>, darkSlot?: number): string | undefined {
	const { useDarkFilter, panelOff, closeCover } = protection
	const asserted = darkLibraryWizardManualCap(protection)
		? ['an opaque cap covers the optical path']
		: [...(useDarkFilter ? [darkSlot === undefined ? 'the dark filter is opaque' : `the filter at slot ${darkSlot + 1} is opaque`] : []), ...(panelOff && !closeCover && !useDarkFilter ? ['the unlit flat panel blocks the outside light'] : [])]

	if (asserted.length === 0) return undefined
	return `Before starting, make sure that ${asserted.length === 1 ? asserted[0] : `${asserted.slice(0, -1).join(', ')} and ${asserted.at(-1)}`}.`
}

// Applies a Dark Library Wizard event (acceptSession); any other event is ignored.
export function handleDarkLibraryWizardEvent(state: DarkLibraryWizardRuntime, event: ServerEvent) {
	if (event.type === 'darkLibraryWizard:updated') acceptSession(state, DARK_LIBRARY_WIZARD_SESSIONS.refreshes, event.session)
}

// Replaces the sessions with the server's snapshot (refreshSessions).
export function refreshDarkLibraryWizard(state: DarkLibraryWizardRuntime, request: ApiFetch = browserFetch) {
	return refreshSessions(state, DARK_LIBRARY_WIZARD_SESSIONS, request, () => undefined)
}

// Sends a command of a camera (sendSessionCommand).
function command(state: DarkLibraryWizardRuntime, key: string, url: string, body: unknown, request: ApiFetch) {
	return sendSessionCommand(state, key, url, jsonInit('POST', body), () => refreshDarkLibraryWizard(state, request), request)
}

// Starts a session on a new plan; progress arrives as events.
export function startDarkLibraryWizard(state: DarkLibraryWizardRuntime, connectionId: string, deviceId: string, body: Omit<DarkLibraryWizardRequest, 'token'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(connectionId, deviceId), deviceUrl(connectionId, 'camera', deviceId, 'dark-library-wizard'), { ...body, token: nanoid() } satisfies DarkLibraryWizardRequest, request)
}

// Sends a command of a session.
function sessionCommand(state: DarkLibraryWizardRuntime, session: Pick<DarkLibraryWizardSessionSummary, 'sessionId' | 'camera'>, action: string, body: unknown, request: ApiFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/dark-library-wizard/${encodeURIComponent(session.sessionId)}/${action}`, body, request)
}

// Confirms the step a session waits for, by the step id the session published.
export function continueDarkLibraryWizard(state: DarkLibraryWizardRuntime, session: Pick<DarkLibraryWizardSessionSummary, 'sessionId' | 'camera'>, stepId: string, request: ApiFetch = browserFetch) {
	return sessionCommand(state, session, 'continue', { stepId }, request)
}

// Pauses a session after the current frame; its devices stay held.
export function pauseDarkLibraryWizard(state: DarkLibraryWizardRuntime, session: Pick<DarkLibraryWizardSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return sessionCommand(state, session, 'pause', undefined, request)
}

// Resumes a paused session, after the server checked the protection and the temperature again.
export function resumeDarkLibraryWizard(state: DarkLibraryWizardRuntime, session: Pick<DarkLibraryWizardSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return sessionCommand(state, session, 'resume', undefined, request)
}

// Stops a running session; the exposure in flight is lost and the frames already saved stay.
export function stopDarkLibraryWizard(state: DarkLibraryWizardRuntime, session: Pick<DarkLibraryWizardSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return sessionCommand(state, session, 'stop', undefined, request)
}
