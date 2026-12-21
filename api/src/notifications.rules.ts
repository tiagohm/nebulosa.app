import type { OperationFailureReason } from 'nebulosa/src/devices/orchestration/operation'
import { toArcmin } from 'nebulosa/src/math/units/angle'
import type { AutoFocusSessionSummary } from './autofocus'
import type { CalibrationJobSummary } from './calibrationlibrary.jobs'
import type { CaptureSession } from './captures'
import type { ConnectRequest, ConnectionStatus } from './connection'
import type { DarkLibraryWizardSessionSummary } from './darklibrarywizard'
import type { DarvSessionSummary } from './darv'
import type { WeatherState } from './devices'
import type { DeviceResolution } from './equipment'
import type { FlatWizardSessionSummary } from './flatwizard'
import type { FocusCompensationEndReason } from './focuscompensation'
import type { GuidingEventRecord, GuidingSessionSummary } from './guiding'
import { GUIDING_WATCHDOG_CRITERIA, type GuidingWatchdogCriterion, type GuidingWatchdogThresholds } from './guidingwatchdog'
import type { IPolarSessionSummary } from './ipolar'
import type { LiveStackingSession } from './livestacking'
import type { MatchedFlatsSessionSummary } from './matchedflats'
import type { MeridianFlipTransition } from './meridianflip'
import type { MeridianFlipExecution } from './meridianflipexecutor'
import type { MeridianFlipExecutorErrorCode } from './meridianflipexecutor.policy'
import type { MountPointingSessionSummary } from './mountpointing.sessions'
import type { MountSiteSyncEvent, MountSiteSyncOutcome } from './mountsitesync'
import type { DeviceNameResolver } from './operationhistory'
import type { OperationDevice, OperationKind, OperationRecord } from './operations'
import type { SafetyStepKind, SafetyTransition } from './safety'
import type { SensorCharacterizationSessionSummary } from './sensorcharacterization'
import type { SequencerNoticeKind } from './sequencer.runner'
import type { SpiceKernelJob } from './spicekernels.jobs'
import type { TargetCenteringSessionSummary } from './targetcentering'
import type { TppaSessionSummary } from './tppa'
import type { ServerEvent } from './websocket'

// Deterministic classification of the server events into notification drafts. Only a few transitions of the
// session services and the Meridian Flip Monitors, the failures of a short list of device operations, lost connections, and the global messages of
// the INDI servers are worth a notification; every other event, including telemetry, frames, and progress, gives none. Each draft carries a
// key naming the occurrence it reports (a session outcome, a manual step, an operation, a close), so the
// notification service creates one record per occurrence however often the same state is published. The text
// is built from fixed templates, device names, and fixed descriptions of the failure reasons. The error text of
// a session or driver can hold server paths and is not copied into a notification; a cause the operator can fix
// is recognized and described instead (failureText). The one exception is a global <message> of an INDI server
// (indi:globalMessage), the text the server meant for people: it is copied on one line as the INDI message
// service cleaned it, one info notification per occurrence, under the rate that service admits.

// Severity of a notification.
export type NotificationLevel = 'info' | 'success' | 'warning' | 'error'

// Camera tool a notification can open, named as the Images workspace names it.
export type NotificationCameraTool = 'camera-acquisition' | 'live-stacking' | 'auto-focus' | 'guiding' | 'tppa' | 'ipolar' | 'pointing-model-builder' | 'target-centering' | 'darv' | 'flat-wizard' | 'dark-library-wizard' | 'sensor-characterization'

// Context a notification can open in the UI; opening it never commands a device.
export type NotificationTarget =
	| {
			readonly kind: 'cameraTool'
			// Id of the open connection that provides the camera.
			readonly connectionId: string
			// Exact id of the camera.
			readonly deviceId: string
			// Tool of the camera tab to select.
			readonly tool: NotificationCameraTool
	  }
	| {
			readonly kind: 'tool'
			// Tool of the Tools workspace to open.
			readonly tool: 'calibration-library' | 'meridian-flip' | 'safety' | 'spice-kernel-library' | 'campaigns'
			// Group it shows, for the Calibration Library.
			readonly group?: string
			// Campaign it shows, for the Campaigns tool.
			readonly campaign?: string
	  }
	| {
			readonly kind: 'equipment'
			// Id of the open connection that provides the device.
			readonly connectionId: string
			// Exact id of the device.
			readonly deviceId: string
	  }
	| {
			readonly kind: 'sequencer'
			// Plan of the run, shown in the Sequencer workspace.
			readonly planId: string
	  }

// What a notification is about.
export interface NotificationSource {
	// Service that reported the occurrence: connection, capture, liveStacking, autofocus, tppa, ipolar, mountPointing, targetCentering, flatWizard, darkLibraryWizard, sensorCharacterization, calibrationLibrary, spiceKernels, guiding, darv, meridianFlip (the Monitor and the Executor), safety, weather, mountLimits, mountSiteSync, domeSlaving, focusCompensation, matchedFlats, sequencer, campaign, operation, or indi (a global message of an INDI server).
	readonly kind: string
	// Id of the connection involved; absent for an application-wide notification.
	readonly connectionId?: string
	// Endpoint of that connection, so a client can match it to a saved connection after it closed.
	readonly endpoint?: ConnectRequest
	// Exact id of the main device involved.
	readonly deviceId?: string
	// Id of the operation involved.
	readonly operationId?: string
	// Id of the session involved.
	readonly sessionId?: string
}

// Notification the classifier asks for, before the service gives it an identity.
export interface NotificationDraft {
	// Identity of the occurrence it reports; the service never creates two records with the same key.
	readonly key: string
	readonly level: NotificationLevel
	// Stable code of the occurrence, such as capture.completed.
	readonly code: string
	// Short title meant for people.
	readonly title: string
	// Explanation meant for people.
	readonly message: string
	readonly source: NotificationSource
	readonly target?: NotificationTarget
}

// Device operations whose failure is reported: commands that keep running after their request was answered, so
// their failure is not shown inline by the form that started them. Session operations are reported by their
// sessions, and manual moves, pulses, and property writes are never reported.
const REPORTED_OPERATIONS: ReadonlySet<OperationKind> = new Set<OperationKind>([
	'mount.goto',
	'mount.slew',
	'mount.flip',
	'mount.park',
	'mount.unpark',
	'mount.home',
	'mount.findHome',
	'focuser.move',
	'wheel.move',
	'rotator.move',
	'rotator.home',
	'cover.open',
	'cover.close',
	'dome.slew',
	'dome.home',
	'dome.park',
	'dome.unpark',
	'dome.shutter',
	'camera.cool',
	'camera.warm',
])

// Description of each failure reason, completing a sentence such as "Capture failed: <description>.".
const REASON_TEXT: Readonly<Record<OperationFailureReason, string>> = {
	busy: 'the device was busy',
	aborted: 'it was aborted',
	disconnected: 'a device disconnected',
	removed: 'a device was removed',
	timeout: 'it timed out',
	alert: 'the driver reported an alert',
	commandFailed: 'a command failed',
	unexpectedState: 'a device reached an unexpected state',
}

// Description of why a Meridian Flip execution did not leave imaging ready, by its code, completing a sentence such as "The
// flip of <mount> did not leave imaging ready: <description>."; the error of an execution may carry a driver error or a
// path, which a notification never copies.
const MERIDIAN_FLIP_FAILURE_TEXT: Readonly<Record<MeridianFlipExecutorErrorCode, string>> = {
	notFound: 'a device of the setup was not found',
	disconnected: 'a device disconnected',
	busy: 'another operation held a device of the setup',
	conflict: 'it conflicted with another request',
	monitorDisabled: 'the Meridian Flip Monitor of the mount was disabled',
	notTracking: 'the mount did not track a settled target',
	notDue: 'the flip window had not opened',
	notEligible: 'the mount refused the flip',
	unsupportedMount: 'the mount cannot flip',
	parked: 'the mount was parked',
	nonSidereal: 'the target was not tracked at the sidereal rate',
	nearPole: 'the target was too close to the pole',
	alreadyFlipped: 'the mount already stood on its side past the meridian',
	alreadyServiced: 'this meridian passage was already flipped',
	unsafeWindow: 'the flip window closed, or the flip would have ended past the firmware limit',
	staleContext: 'the mount no longer pointed at the target of the flip',
	missingCamera: 'the setup has no main camera',
	missingFocuser: 'the setup has no focuser',
	guidingActive: 'guiding could not be suspended',
	captureHandoffFailed: 'the capture could not hand its camera over',
	unsupported: 'a capture of the main camera was running',
	noFlipEvidence: 'no evidence confirmed the flip',
	unknownResult: 'the result of a command could not be established',
	externalChange: 'the guiding or the capture was changed meanwhile',
	notReady: 'imaging could not be made ready again',
	cancelled: 'it was cancelled',
}

// Severity of each occurrence of a run of the Sequencer.
const SEQUENCER_LEVELS: Readonly<Record<SequencerNoticeKind, NotificationLevel>> = {
	started: 'info',
	completed: 'info',
	stopped: 'info',
	targetFailed: 'warning',
	autoFocusFailed: 'warning',
	endedEarly: 'warning',
	flipUncertain: 'error',
	endedBySafety: 'error',
}

// Title of each occurrence of a run of the Sequencer.
const SEQUENCER_TITLES: Readonly<Record<SequencerNoticeKind, string>> = {
	started: 'Sequencer started',
	completed: 'Sequencer completed',
	stopped: 'Sequencer stopped',
	targetFailed: 'Sequencer target failed',
	autoFocusFailed: 'Sequencer Auto Focus failed',
	endedEarly: 'Sequencer ended early',
	flipUncertain: 'Sequencer meridian flip in doubt',
	endedBySafety: 'Sequencer ended by Safety',
}

// Names of the device types an operation kind starts with, for an operation whose device name is unknown.
const DEVICE_TEXT: Readonly<Record<string, string>> = {
	mount: 'The mount',
	focuser: 'The focuser',
	wheel: 'The filter wheel',
	rotator: 'The rotator',
	cover: 'The cover',
	dome: 'The dome',
	camera: 'The camera',
}

// Readable names of the steps of a safety shutdown.
const SAFETY_STEP_TEXT: Readonly<Record<SafetyStepKind, string>> = {
	preempt: 'releasing the devices',
	stopTracking: 'stopping the tracking',
	parkMount: 'parking the mount',
	closeCover: 'closing the cover',
	stopSlaving: 'stopping the dome slaving',
	closeEnclosure: 'closing the dome or roof',
	parkDome: 'parking the dome',
	warmCamera: 'warming the camera',
}

// Readable names of the reported operation commands, by the part of the kind after the device type.
const COMMAND_TEXT: Readonly<Record<string, string>> = {
	goto: 'go to',
	slew: 'slew',
	flip: 'meridian flip',
	park: 'park',
	unpark: 'unpark',
	home: 'home',
	findHome: 'home search',
	move: 'move',
	open: 'open',
	close: 'close',
	shutter: 'shutter command',
	cool: 'cooling',
	warm: 'warm-up',
}

// Title and message of each outcome of a site sync on connect that is a warning; the others notify nothing.
const MOUNT_SITE_SYNC_WARNINGS: Readonly<Partial<Record<MountSiteSyncOutcome, { readonly title: string; readonly message: (event: MountSiteSyncEvent) => string }>>> = {
	siteMissing: { title: 'Site not sent to the mount', message: (event) => `${event.mountName} connected, and the site it is sent on connect was deleted. Choose another site in its Configuration.` },
	busy: { title: 'Site not sent to the mount', message: (event) => `${event.mountName} was busy when it connected, so ${event.siteName ?? 'its site'} was not sent.` },
	failed: { title: 'Site not sent to the mount', message: (event) => `${event.mountName} refused ${event.site ? 'the clock' : (event.siteName ?? 'its site')}: ${event.message ?? 'no reason given'}.` },
	ignored: { title: 'Mount kept another site', message: (event) => `${event.mountName} still reports another site after ${event.siteName ?? 'its site'} was sent; its driver may ignore it.` },
	zoneInvalid: { title: 'Clock not sent to the mount', message: (event) => `The time zone of ${event.siteName ?? 'the site'} is not known, so the clock of ${event.mountName} was not sent.` },
}

// Words of the end of a temperature compensation that was neither disabled nor released, by its reason, from the name of the focuser and the
// error of a failed move.
const FOCUS_COMPENSATION_ENDS: Readonly<Record<Exclude<FocusCompensationEndReason, 'disabled' | 'released'>, (focuser: string, error?: string) => string>> = {
	stopped: (focuser) => `${focuser} was stopped and no longer follows the temperature.`,
	disconnected: (focuser) => `${focuser} disconnected and no longer follows the temperature.`,
	failed: (focuser, error) => `${focuser} could not move and no longer follows the temperature${error ? `: ${error}` : ''}.`,
}

// Classifier of the server events. It remembers only what a transition needs: the endpoints of the open
// connections, the connections closed on request (whose sessions then fail quietly), the number of losses of
// each connection, the guide camera of each active guiding session, and the mounts whose meridian flip is armed or
// running.
export class NotificationClassifier {
	// Endpoint of each open connection, by connection id.
	readonly #endpoints = new Map<string, ConnectRequest>()
	// Connections closed on request and not opened again.
	readonly #requested = new Set<string>()
	// Losses of each connection so far, numbering their occurrences within this classifier.
	readonly #losses = new Map<string, number>()
	// Loss of each connection whose restoration was reported, by connection id.
	readonly #restored = new Map<string, number>()
	// Identity of this classifier, which keys the losses: a connection id is the same for an endpoint in every process,
	// and the records outlive a restart, so the numbering alone would repeat the key of a loss recorded before.
	readonly #epoch = Bun.randomUUIDv7()
	// Guide camera of each active guiding session, by session id.
	readonly #guidingCameras = new Map<string, OperationDevice>()
	// Mounts with a meridian flip armed or scheduled, by flipKey; the Executor already acts on their passage.
	readonly #flipArmed = new Set<string>()
	// Mounts with a meridian flip running, by flipKey.
	readonly #flipRunning = new Set<string>()
	// Judgement of each weather station, by weatherKey: whether it last read safe, absent while it judges nothing
	// (disconnected or not judging its readings), and the unsafe episodes it had, which key its notifications.
	readonly #weathers = new Map<string, { readonly judged?: boolean; readonly episode: number }>()
	// Device holding each equipment, by equipment id: its open connection, and its key among the conflicts.
	readonly #holders = new Map<string, { readonly connectionId: string; readonly key: string }>()
	// Physical devices in identity conflict, by connection and hardware id; a device entering it is reported once.
	readonly #conflicts = new Set<string>()
	// Conflicts reported so far, numbering their occurrences within this classifier.
	#duplicates = 0

	// Creates the classifier; deviceName names the devices of operations, which carry only ids.
	constructor(readonly deviceName: DeviceNameResolver = () => undefined) {}

	// Returns the notifications an event asks for; none for most events.
	classify(event: ServerEvent): NotificationDraft[] {
		switch (event.type) {
			case 'connection:open':
				return this.#opened(event.connection)
			case 'connection:close':
				return this.#closed(event.id, event.cause === 'lost')
			case 'equipment:resolved':
				return this.#resolved(event.resolution)
			case 'equipment:released':
				return this.#released(`${event.connectionId}:${event.hardwareId}`)
			case 'capture:updated':
				return this.#capture(event.session)
			case 'liveStacking:updated':
				return this.#liveStacking(event.session)
			case 'autofocus:updated':
				return this.#autoFocus(event.session)
			case 'tppa:updated':
				return this.#tppa(event.session)
			case 'ipolar:updated':
				return this.#ipolar(event.session)
			case 'mountPointing:updated':
				return this.#mountPointing(event.session)
			case 'targetCentering:updated':
				return this.#targetCentering(event.session)
			case 'flatWizard:updated':
				return this.#flatWizard(event.session)
			case 'matchedFlats:updated':
				return this.#matchedFlats(event.session)
			case 'darkLibraryWizard:updated':
				return this.#darkLibraryWizard(event.session)
			case 'sensorCharacterization:updated':
				return this.#sensorCharacterization(event.session)
			case 'calibrationLibrary:jobUpdated':
				return this.#calibrationJob(event.job)
			case 'spiceKernels:jobUpdated':
				return this.#spiceKernelJob(event.job)
			case 'guiding:updated':
				return this.#guiding(event.session)
			case 'guiding:event':
				return this.#guidingEvent(event.sessionId, event.record)
			case 'darv:updated':
				return this.#darv(event.session)
			case 'operation:updated':
				return this.#operation(event.operation)
			case 'meridianFlip:transition':
				return this.#meridianFlip(event.transition)
			case 'safety:transition':
				return this.#safety(event.transition)
			case 'safety:unprotected': {
				const { armId, anchorName, missing } = event.arm
				return [
					{
						key: `safety.unprotected:${armId}:${this.#epoch}`,
						level: 'error',
						code: 'safety.unprotected',
						title: 'Observatory not protected',
						message: `The observatory of ${anchorName} is not protected: ${joinNames([...missing]) ?? 'its devices'} ${missing.length === 1 ? 'is' : 'are'} not present.`,
						source: { kind: 'safety' },
						target: { kind: 'tool', tool: 'safety' },
					},
				]
			}
			case 'weather:updated':
				return this.#weather(event.state)
			case 'domeSlaving:ended':
				return event.reason === 'disabled' || event.reason === 'released'
					? []
					: [
							{
								key: `domeSlaving:${event.slavingId}`,
								level: 'warning',
								code: 'domeSlaving.ended',
								title: 'Dome stopped following the mount',
								message: event.reason === 'disconnected' ? `${event.domeName} disconnected and no longer follows the mount.` : `${event.domeName} no longer follows the mount: it was stopped, or taken back by another operation.`,
								source: { kind: 'domeSlaving', connectionId: event.connectionId, endpoint: this.#endpoints.get(event.connectionId), deviceId: event.deviceId },
								target: { kind: 'equipment', connectionId: event.connectionId, deviceId: event.deviceId },
							},
						]
			case 'focusCompensation:ended':
				return event.reason === 'disabled' || event.reason === 'released'
					? []
					: [
							{
								key: `focusCompensation:${event.compensationId}`,
								level: 'warning',
								code: 'focusCompensation.ended',
								title: 'Temperature compensation stopped',
								message: FOCUS_COMPENSATION_ENDS[event.reason](event.focuserName, event.error),
								source: { kind: 'focusCompensation', connectionId: event.connectionId, endpoint: this.#endpoints.get(event.connectionId), deviceId: event.deviceId },
								target: { kind: 'equipment', connectionId: event.connectionId, deviceId: event.deviceId },
							},
						]
			case 'mountSiteSync:updated': {
				const words = MOUNT_SITE_SYNC_WARNINGS[event.outcome]
				if (!words) return []
				return [
					{
						key: `mountSiteSync:${event.connectionId}:${event.deviceId}:${event.at}`,
						level: 'warning',
						code: `mountSiteSync.${event.outcome}`,
						title: words.title,
						message: words.message(event),
						source: { kind: 'mountSiteSync', connectionId: event.connectionId, endpoint: this.#endpoints.get(event.connectionId), deviceId: event.deviceId },
						target: { kind: 'equipment', connectionId: event.connectionId, deviceId: event.deviceId },
					},
				]
			}
			case 'mountLimits:stopped':
				return [
					{
						key: `mountLimits:${event.connectionId}:${event.deviceId}:${event.at}`,
						level: 'error',
						code: event.stopped ? 'mountLimits.trackingStopped' : 'mountLimits.trackingNotStopped',
						title: event.stopped ? 'Tracking stopped at a limit' : 'Tracking could not be stopped at a limit',
						message: event.stopped ? `${event.mountName} stopped tracking: it pointed ${event.message}.` : `${event.mountName} still tracks after it was told to stop: it points ${event.message}. The stop was sent again; stop the mount.`,
						source: { kind: 'mountLimits', connectionId: event.connectionId, endpoint: this.#endpoints.get(event.connectionId), deviceId: event.deviceId },
						target: { kind: 'equipment', connectionId: event.connectionId, deviceId: event.deviceId },
					},
				]
			case 'meridianFlipExecutor:updated':
				return this.#meridianFlipExecution(event.execution)
			case 'sequencer:notice':
				return [
					{
						key: `sequencer:${event.runId}:${event.notice}:${event.at}`,
						level: SEQUENCER_LEVELS[event.notice],
						code: `sequencer.${event.notice}`,
						title: SEQUENCER_TITLES[event.notice],
						message: event.message,
						source: { kind: 'sequencer', sessionId: event.runId },
						target: { kind: 'sequencer', planId: event.planId },
					},
				]
			case 'meridianFlipExecutor:armed':
				if (event.arm) this.#flipArmed.add(flipKey(event.key.connectionId, event.key.deviceId))
				else this.#flipArmed.delete(flipKey(event.key.connectionId, event.key.deviceId))
				return []
			case 'campaign:goalReached':
				return [
					{
						key: `campaign:${event.id}:${event.filter === undefined ? '' : event.filter.toLowerCase()}:${event.at}`,
						level: 'info',
						code: 'campaign.goalReached',
						title: 'Campaign goal reached',
						message: `${event.name} reached its ${event.filter ?? 'unfiltered'} goal (${event.hours} h).`,
						source: { kind: 'campaign' },
						target: { kind: 'tool', tool: 'campaigns', campaign: event.id },
					},
				]
			case 'indi:globalMessage':
				return [{ key: `indi:global:${event.connectionId}:${event.epoch}:${event.id}`, level: 'info', code: 'indi.globalMessage', title: 'INDI Server', message: event.text, source: this.#indiSource(event.connectionId) }]
			case 'indi:globalMessagesSuppressed':
				return [
					{
						key: `indi:suppressed:${event.connectionId}:${event.epoch}:${event.windowStart}`,
						level: 'info',
						code: 'indi.globalMessagesSuppressed',
						title: 'INDI Server',
						message: `The INDI server sent more than ${event.limit} messages within ${Math.round(event.window / 1000)} s; the rest of them were not recorded.`,
						source: this.#indiSource(event.connectionId),
					},
				]
			default:
				return []
		}
	}

	// Warns about the transitions of a Meridian Flip Monitor an operator acts on: the preferred window reached with a
	// flip candidate, its end nearing or passed with the candidate still pending (once per episode each), and the mount
	// lost near the meridian. Never a verified flip, and never telemetry. The candidate and the nearing end are left out
	// while a flip of the mount is armed or running, since the Executor is already flipping that passage and reports how
	// it ended itself.
	#meridianFlip(transition: MeridianFlipTransition): NotificationDraft[] {
		const { kind, monitorId, episodeId, transitionId, connectionId, deviceId, phase } = transition
		const key = flipKey(connectionId, deviceId)
		if ((kind === 'flipCandidate' || kind === 'deadlineApproaching') && (this.#flipArmed.has(key) || this.#flipRunning.has(key))) return []
		const name = this.deviceName(connectionId, deviceId) ?? 'The mount'
		const source: NotificationSource = { kind: 'meridianFlip', connectionId, endpoint: this.#endpoints.get(connectionId), deviceId }
		const base = { key: `meridianFlip:${monitorId}:${episodeId}:${kind}`, level: 'warning', source, target: { kind: 'tool', tool: 'meridian-flip' } } as const

		switch (kind) {
			case 'flipCandidate':
				return [{ ...base, code: 'meridianFlip.candidate', title: 'Meridian flip may be needed', message: `${name} reached the preferred flip window and still reports the pier side it had before the meridian.` }]
			case 'deadlineApproaching':
				return [{ ...base, code: 'meridianFlip.deadlineApproaching', title: 'Meridian flip window closing', message: `The preferred flip window of ${name} closes soon and a flip may still be needed.` }]
			case 'deadlinePassed':
				return [{ ...base, code: 'meridianFlip.deadlinePassed', title: 'Meridian flip window closed', message: `The preferred flip window of ${name} closed and a flip may still be needed. The window is a timing preference, not a limit of the mount.` }]
			case 'monitorUnavailable':
				if (phase !== 'approaching' && phase !== 'windowOpen' && phase !== 'pastDeadline') return []
				return [{ ...base, key: `meridianFlip:${monitorId}:${transitionId}`, code: 'meridianFlip.unavailable', title: 'Meridian flip monitor lost the mount', message: `${name} stopped reporting near the meridian; its pier side cannot be assessed until it does again.` }]
			default:
				return []
		}
	}

	// Warns once a weather station that judges its readings turns from safe to unsafe, whether Safety watches it or not;
	// a station already unsafe when it starts judging, or one that stops judging, gives none.
	#weather(state: WeatherState): NotificationDraft[] {
		const { connectionId, id } = state
		const key = weatherKey(connectionId, id)
		const last = this.#weathers.get(key)
		const judged = state.connected && state.hasSafety ? state.safe : undefined
		const unsafe = last?.judged === true && judged === false
		const episode = (last?.episode ?? 0) + (unsafe ? 1 : 0)
		this.#weathers.set(key, { ...(judged !== undefined && { judged }), episode })
		if (!unsafe) return []
		const name = this.deviceName(connectionId, id) ?? 'The weather station'
		const source: NotificationSource = { kind: 'weather', connectionId, endpoint: this.#endpoints.get(connectionId), deviceId: id }
		return [{ key: `weather:${key}:${this.#epoch}:${episode}`, level: 'warning', code: 'weather.unsafe', title: 'Weather unsafe', message: `${name} judges the conditions unsafe.`, source, target: { kind: 'equipment', connectionId, deviceId: id } }]
	}

	// Reports the transitions of an armed observatory the operator must know about: unsafe, with the shutdown starting
	// (error, naming the sources that tripped it); how the shutdown ended, every step done (warning) or a step failed or
	// skipped (error, naming them), again after its steps that waited for a device ran again; those steps running again
	// (info); a source unavailable or stale (error); safe again (info); and an observatory disarmed by closing its connection
	// (info). The observatory is named by the device it is anchored to.
	#safety(transition: SafetyTransition): NotificationDraft[] {
		const { kind, armId, transitionId, episode, connectionId, anchor, sources, steps } = transition
		const anchorName = this.deviceName(connectionId, anchor.deviceId)
		const observatory = anchorName ? `the observatory of ${anchorName}` : 'the observatory'
		const names = joinNames((sources ?? []).map((source) => this.deviceName(connectionId, source.deviceId) ?? 'A safety source'))
		const source: NotificationSource = { kind: 'safety', connectionId, endpoint: this.#endpoints.get(connectionId), deviceId: anchor.deviceId }
		const base = { key: `safety:${armId}:${episode}:${kind}`, source, target: { kind: 'tool', tool: 'safety' } } as const

		switch (kind) {
			case 'unsafe':
				return [{ ...base, level: 'error', code: 'safety.unsafe', title: 'Unsafe: shutting down', message: `${names ?? 'The safety sources'} ${sources?.length === 1 ? 'reports' : 'report'} unsafe conditions; ${observatory} is being shut down.` }]
			case 'retried':
				return [{ ...base, key: `safety:${armId}:${transitionId}`, level: 'info', code: 'safety.retried', title: 'Shutdown resumed', message: `Steps of the shutdown of ${observatory} run again now that their devices are back.` }]
			case 'completed':
				return [{ ...base, key: `safety:${armId}:${transitionId}`, level: 'warning', code: 'safety.shutdownCompleted', title: 'Observatory shut down', message: `${capitalize(observatory)} was shut down after unsafe conditions.` }]
			case 'incomplete': {
				const listed = (steps ?? []).map((step) => `${SAFETY_STEP_TEXT[step.kind]}${step.reason ? ` (${step.reason})` : ''}`).join('; ')
				return [{ ...base, key: `safety:${armId}:${transitionId}`, level: 'error', code: 'safety.shutdownIncomplete', title: 'Shutdown incomplete', message: `The shutdown of ${observatory} did not complete: ${listed}. Check the observatory.` }]
			}
			case 'unavailable':
				return [
					{
						...base,
						key: `safety:${armId}:${transitionId}`,
						source: { ...source, ...(sources?.[0] && { deviceId: sources[0].deviceId }) },
						level: 'error',
						code: 'safety.unavailable',
						title: 'Safety source unavailable',
						message: `${names ?? 'A safety source'} stopped reporting; it reads as unsafe until it reports safe again.`,
					},
				]
			case 'safe':
				return [{ ...base, level: 'info', code: 'safety.safe', title: 'Safe again', message: `Every safety source of ${observatory} has reported safe for the whole safe delay. Nothing was reopened.` }]
			case 'disarmed':
				return [{ ...base, key: `safety:${armId}:${transitionId}`, level: 'info', code: 'safety.disarmed', title: 'Safety disarmed', message: `${capitalize(observatory)} was disarmed because its connection was closed.` }]
		}
	}

	// Reports how a Meridian Flip execution ended, once: imaging ready, with how the flip was verified; or not ready, telling
	// apart a flip that could not be established, a capture left paused, and a mount that needs the operator's eyes.
	#meridianFlipExecution(execution: MeridianFlipExecution): NotificationDraft[] {
		const { sessionId, state, connectionId, deviceId, mountName, outcome, code } = execution
		const why = code ? MERIDIAN_FLIP_FAILURE_TEXT[code] : 'an error occurred'
		const key = flipKey(connectionId, deviceId)

		if (state === 'running') {
			this.#flipRunning.add(key)
			return []
		}

		this.#flipRunning.delete(key)

		const source: NotificationSource = { kind: 'meridianFlip', connectionId, endpoint: this.#endpoints.get(connectionId), deviceId }
		const base = { key: `meridianFlipExecutor:${sessionId}`, source, target: { kind: 'tool', tool: 'meridian-flip' } } as const
		const paused = outcome?.captureRestoration === 'leftSuspended' ? ' The capture stays paused until you resume or stop it.' : ''

		switch (state) {
			case 'completed':
				return [{ ...base, level: 'success', code: `meridianFlip.${outcome?.verification ?? 'verified'}`, title: 'Meridian flip completed', message: `${mountName} flipped (${outcome?.verification === 'inferred' ? 'inferred from plate solutions' : 'pier side verified by the driver'}) and imaging went on.` }]
			case 'blocked':
				return [{ ...base, level: 'error', code: 'meridianFlip.blocked', title: 'Meridian flip needs attention', message: `The flip of ${mountName} ended in a state that could not be established: ${why}. Check the mount before going on.${paused}` }]
			case 'cancelled':
				return [{ ...base, level: 'warning', code: 'meridianFlip.cancelled', title: 'Meridian flip cancelled', message: `The flip of ${mountName} was cancelled.${paused}` }]
			default:
				// A mount seen moving after a completed command did cross the meridian; only its new side is not established.
				if (outcome?.verification === 'unverified' && outcome.flipCommandCompleted && outcome.movementObserved) {
					return [{ ...base, level: 'warning', code: 'meridianFlip.unverified', title: 'Meridian flip not verified', message: `${mountName} moved across the meridian, but the flip could not be established: ${why}. Check the mount and the framing before imaging goes on.${paused}` }]
				}

				return [{ ...base, level: 'error', code: outcome?.verification === 'unverified' && outcome.flipCommandCompleted ? 'meridianFlip.unverified' : 'meridianFlip.failed', title: 'Meridian flip not completed', message: `The flip of ${mountName} did not leave imaging ready: ${why}.${paused}` }]
		}
	}

	// Reports how a master ended: a failure always, and a success only for a master no one is looking at, a wizard's.
	#calibrationJob({ jobId, type, state, automatic, groupId, updatedAt }: CalibrationJobSummary): NotificationDraft[] {
		if (type !== 'master' || (state !== 'failed' && (state !== 'completed' || !automatic))) return []
		const failed = state === 'failed'
		return [
			{
				key: `calibration:${jobId}:${updatedAt}`,
				level: failed ? 'error' : 'success',
				code: failed ? 'calibrationLibrary.failed' : 'calibrationLibrary.completed',
				title: failed ? 'Master not built' : 'Master built',
				message: failed ? 'The Calibration Library explains why; build it again from its group.' : 'A master of the Dark Library Wizard is ready in the Calibration Library.',
				source: { kind: 'calibrationLibrary' },
				target: { kind: 'tool', tool: 'calibration-library', group: groupId },
			},
		]
	}

	// Reports how an acquisition of the SPICE Kernel Library ended, since a download or a generation outlives the view
	// that started it: a new kernel, or a failure. A file the library already had, a cancellation, and every other state are
	// quiet. The error of a job can name a host or a server path, so the failure is a fixed text and the tool explains it.
	#spiceKernelJob({ jobId, kind, label, state, alreadyInstalled }: SpiceKernelJob): NotificationDraft[] {
		if (state !== 'failed' && (state !== 'completed' || alreadyInstalled)) return []
		const failed = state === 'failed'
		const what = kind === 'download' ? 'download' : kind === 'integrate' ? 'integration' : 'generation'
		return [
			{
				key: `spiceKernels:${jobId}:${state}`,
				level: failed ? 'error' : 'success',
				code: failed ? 'spiceKernels.failed' : 'spiceKernels.completed',
				title: failed ? 'Kernel not added' : 'Kernel added',
				message: failed ? `The ${what} of ${label} failed. The SPICE Kernel Library explains why under Add Kernel.` : `${label} is in the SPICE Kernel Library, first in the load order.`,
				source: { kind: 'spiceKernels' },
				target: { kind: 'tool', tool: 'spice-kernel-library' },
			},
		]
	}

	// Remembers the endpoint of a connection that opened; its sessions fail loudly again.
	#opened(connection: ConnectionStatus): NotificationDraft[] {
		const { id, ...endpoint } = connection
		this.#endpoints.set(id, endpoint)
		this.#requested.delete(id)
		const occurrence = this.#losses.get(id)
		if (occurrence === undefined || this.#restored.get(id) === occurrence) return []
		this.#restored.set(id, occurrence)
		return [{ key: `connection.restored:${id}:${this.#epoch}:${occurrence}`, level: 'info', code: 'connection.restored', title: 'Connection restored', message: `The connection to ${this.#where(id)} is back. Work that ended with it was not resumed.`, source: { kind: 'connection', connectionId: id, endpoint } }]
	}

	// Warns once about a physical device that enters identity conflict: the same device reached through a second
	// connection while the device of another one holds its equipment, which blocks every command but a stop through it.
	// Its end is quiet.
	#resolved({ connectionId, hardwareId, deviceName, status, equipmentId }: DeviceResolution): NotificationDraft[] {
		const key = `${connectionId}:${hardwareId}`

		if (status === 'resolved' && equipmentId !== undefined) this.#holders.set(equipmentId, { connectionId, key })

		if (status !== 'conflict' || equipmentId === undefined) {
			this.#conflicts.delete(key)
			return []
		}

		if (this.#conflicts.has(key)) return []
		this.#conflicts.add(key)
		const holder = this.#holders.get(equipmentId)?.connectionId
		const occurrence = ++this.#duplicates
		const message = `${deviceName} on ${this.#where(connectionId)} is already open through ${holder !== undefined ? this.#where(holder) : 'another connection'}. Its commands are refused until one of the two connections is closed.`
		return [{ key: `equipment.duplicate:${connectionId}:${holder ?? ''}:${hardwareId}:${this.#epoch}:${occurrence}`, level: 'warning', code: 'equipment.duplicate', title: 'Device reached twice', message, source: { kind: 'equipment', connectionId, endpoint: this.#endpoints.get(connectionId) } }]
	}

	// Forgets a physical device that left its connection, as a holder or a device in conflict.
	#released(key: string): NotificationDraft[] {
		this.#conflicts.delete(key)
		for (const [equipmentId, holder] of this.#holders) if (holder.key === key) this.#holders.delete(equipmentId)
		return []
	}

	// Names an open connection for people: its endpoint, or the simulator.
	#where(id: string) {
		const endpoint = this.#endpoints.get(id)
		return endpoint?.type === 'SIMULATOR' ? 'the simulator' : endpoint ? `${endpoint.host}:${endpoint.port}` : 'a server'
	}

	// Warns about a lost connection; a requested close is quiet, and so are the failures it causes.
	#closed(id: string, lost: boolean): NotificationDraft[] {
		const endpoint = this.#endpoints.get(id)

		if (!lost) {
			this.#requested.add(id)
			return []
		}

		this.#requested.delete(id)
		const occurrence = (this.#losses.get(id) ?? 0) + 1
		this.#losses.set(id, occurrence)
		const where = endpoint?.type === 'SIMULATOR' ? 'the simulator' : endpoint ? `${endpoint.host}:${endpoint.port}` : 'a server'
		const again = endpoint?.savedConnectionId !== undefined ? ' Nebulosa opens it again until it is back or closed.' : ''
		return [{ key: `connection.lost:${id}:${this.#epoch}:${occurrence}`, level: 'warning', code: 'connection.lost', title: 'Connection lost', message: `The connection to ${where} was lost.${again}`, source: { kind: 'connection', connectionId: id, endpoint } }]
	}

	// Reports a capture that completed or failed; stopped and aborted captures are quiet.
	#capture(session: CaptureSession): NotificationDraft[] {
		const { sessionId, connectionId, deviceId, cameraName, phase, reason } = session
		const base = { key: `capture:${sessionId}`, source: this.#source('capture', connectionId, deviceId, session.operationId, sessionId), target: cameraTool(connectionId, deviceId, 'camera-acquisition') }

		if (phase === 'completed') return [{ ...base, level: 'success', code: 'capture.completed', title: 'Capture completed', message: `${cameraName} captured ${session.captured} ${session.captured === 1 ? 'frame' : 'frames'}.` }]
		if (phase === 'failed' && !this.#quiet(connectionId, reason)) return [{ ...base, level: 'error', code: 'capture.failed', title: 'Capture failed', message: `Capture with ${cameraName} failed: ${failureText(reason, session.error)}.` }]
		return []
	}

	// Reports a Live Stacking session that failed, whose stacks are lost, and one whose capture ended without a single
	// frame stacked, once per capture. The error of a failed worker is not copied; the panel says why frames were skipped.
	#liveStacking(session: LiveStackingSession): NotificationDraft[] {
		const { sessionId, connectionId, deviceId, cameraName, state, counters, capture } = session
		const source = this.#source('liveStacking', connectionId, deviceId, undefined, sessionId)
		const target = cameraTool(connectionId, deviceId, 'live-stacking')

		if (state === 'failed') return [{ key: `liveStacking:${sessionId}:failed`, level: 'error', code: 'liveStacking.failed', title: 'Live Stacking failed', message: `The live stacking of ${cameraName} failed, and its stacks were lost.`, source, target }]

		const ended = counters.rejected + counters.skipped + counters.deliveryFailed
		const settled = counters.queued + counters.processing + counters.held === 0
		if (!capture?.ended || !settled || counters.accepted > 0 || ended === 0 || state === 'stopped' || state === 'stopping') return []

		return [
			{
				key: `liveStacking:${sessionId}:${capture.sessionId}:noneStacked`,
				level: 'warning',
				code: 'liveStacking.noneStacked',
				title: 'Nothing stacked',
				message: `None of the ${ended} ${ended === 1 ? 'frame' : 'frames'} ${cameraName} took was stacked; Live Stacking says why.`,
				source,
				target,
			},
		]
	}

	// Reports an Auto Focus that completed or failed; a cancelled one is quiet.
	#autoFocus(session: AutoFocusSessionSummary): NotificationDraft[] {
		const { sessionId, camera, focuserName, state, reason } = session
		const base = { key: `autofocus:${sessionId}`, source: this.#source('autofocus', camera.connectionId, session.focuser.deviceId, session.operationId, sessionId), target: cameraTool(camera.connectionId, camera.deviceId, 'auto-focus') }

		if (state === 'completed') {
			const { finalPosition, verifiedHfd } = session
			const position = finalPosition === undefined ? '' : ` at ${finalPosition} steps`
			const verified = verifiedHfd === undefined ? '' : `, verified at ${verifiedHfd.toFixed(2)} px HFD`
			return [{ ...base, level: 'success', code: 'autofocus.completed', title: 'Auto Focus completed', message: `${focuserName} was focused${position}${verified}.` }]
		}

		// The error of a session is written for people, and the Auto Focus panel shows the same words.
		if (state === 'failed' && !this.#quiet(camera.connectionId, reason)) return [{ ...base, level: 'error', code: 'autofocus.failed', title: 'Auto Focus failed', message: `Auto Focus of ${focuserName} failed: ${session.error ?? reasonText(reason)}.` }]
		return []
	}

	// Reports a TPPA ready for refinement or failed; it never claims the alignment is good.
	#tppa(session: TppaSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, mountName, state, reason } = session
		const source = this.#source('tppa', camera.connectionId, session.mount.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'tppa')

		if (state === 'readyToRefine') return [{ key: `tppa.ready:${sessionId}`, level: 'info', code: 'tppa.readyToRefine', title: 'TPPA ready to refine', message: `The polar error of ${mountName} was estimated; adjust the mount while TPPA refines it.`, source, target }]
		if (state === 'failed' && !this.#quiet(camera.connectionId, reason)) return [{ key: `tppa:${sessionId}`, level: 'error', code: 'tppa.failed', title: 'TPPA failed', message: `TPPA of ${cameraName} with ${mountName} failed: ${session.error ?? failureText(reason, undefined)}.`, source, target }]
		return []
	}

	// Reports an iPolar ready to refine, within its requested threshold (once per session), or failed; it never claims an
	// accuracy beyond that threshold.
	#ipolar(session: IPolarSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, state, reason } = session
		const source = this.#source('ipolar', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'ipolar')

		if (state === 'readyToRefine') return [{ key: `ipolar.ready:${sessionId}`, level: 'info', code: 'ipolar.readyToRefine', title: 'iPolar ready to refine', message: `The RA axis seen by ${cameraName} was calibrated; start the refinement and adjust the mount base.`, source, target }]
		if (state === 'refining' && session.convergence.converged)
			return [
				{
					key: `ipolar.converged:${sessionId}`,
					level: 'info',
					code: 'ipolar.converged',
					title: 'iPolar within the target',
					message: `The polar error measured by ${cameraName} stayed within the requested threshold${session.measurement ? `, at ${toArcmin(session.measurement.totalError).toFixed(1)}′` : ''}.`,
					source,
					target,
				},
			]
		if (state === 'failed' && !this.#quiet(camera.connectionId, reason)) return [{ key: `ipolar:${sessionId}`, level: 'error', code: 'ipolar.failed', title: 'iPolar failed', message: `iPolar with ${cameraName} failed: ${session.error ?? failureText(reason, undefined)}.`, source, target }]
		return []
	}

	// Reports a pointing session that needs the operator: one the mount could not be confirmed stopped for, one that paused
	// by itself, and the end of a run.
	#mountPointing(session: MountPointingSessionSummary): NotificationDraft[] {
		const { sessionId, operationId, camera, mount, mountName, state, reason, acceptedCount, plannedCount } = session
		const source = this.#source('mountPointing', camera.connectionId, mount.deviceId, operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'pointing-model-builder')

		if (state === 'blocked') return [{ key: `mountPointing.blocked:${sessionId}`, level: 'error', code: 'mountPointing.blocked', title: 'Mount not confirmed stopped', message: `${mountName} could not be confirmed stopped after its pointing session; check it before using it.`, source, target }]
		if (state === 'paused' && reason !== undefined && reason !== 'aborted' && !this.#quiet(camera.connectionId, reason))
			return [{ key: `mountPointing.paused:${sessionId}:${operationId}`, level: 'warning', code: 'mountPointing.paused', title: 'Pointing session paused', message: `The pointing session of ${mountName} paused: ${reasonText(reason)}.`, source, target }]
		if (session.kind === 'verification') return []
		if (state === 'completed') return [{ key: `mountPointing.completed:${sessionId}`, level: 'info', code: 'mountPointing.completed', title: 'Pointing session completed', message: `${acceptedCount} of ${plannedCount} waypoints of ${mountName} were sampled.`, source, target }]
		return []
	}

	// Reports a centering that needs the operator and its outcome; a cancelled one is quiet, and a measurement out of tolerance is
	// a result, not a failure.
	#targetCentering(session: TargetCenteringSessionSummary): NotificationDraft[] {
		const { sessionId, operationId, camera, mount, mountName, state, reason, positionVerified } = session
		const source = this.#source('targetCentering', camera.connectionId, mount.deviceId, operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'target-centering')

		if (state === 'blocked') return [{ key: `targetCentering.blocked:${sessionId}`, level: 'error', code: 'targetCentering.blocked', title: 'Mount not confirmed stopped', message: `${mountName} could not be confirmed stopped after its centering; check it before using it.`, source, target }]
		if (state === 'failed' && !this.#quiet(camera.connectionId, reason)) return [{ key: `targetCentering:${sessionId}`, level: 'error', code: 'targetCentering.failed', title: 'Target Centering failed', message: `Centering ${mountName} failed: ${session.error ?? reasonText(reason)}.`, source, target }]
		if (state === 'completed' && positionVerified && !session.readyForImaging)
			return [{ key: `targetCentering:${sessionId}`, level: 'warning', code: 'targetCentering.guidingNotRestored', title: 'Guiding not restored', message: `The position of ${mountName} was verified, but guiding was not restored.`, source, target }]
		if (state === 'completed' && positionVerified) return [{ key: `targetCentering:${sessionId}`, level: 'success', code: 'targetCentering.completed', title: 'Target Centering completed', message: `The position of ${mountName} was verified.`, source, target }]
		return []
	}

	// Reports a Sensor Characterization waiting for the operator, leaving a device in an unintended state, and its outcome.
	#sensorCharacterization(session: SensorCharacterizationSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, state, pending, reason, cleanupWarnings, points } = session
		const stored = points.filter((point) => point.state === 'stored').length
		const lowConfidence = points.some((point) => point.lowConfidence)
		const source = this.#source('sensorCharacterization', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'sensor-characterization')
		const drafts: NotificationDraft[] = []

		if (pending)
			drafts.push({ key: `sensor.step:${pending.stepId}`, level: 'warning', code: 'sensorCharacterization.actionRequired', title: 'Sensor Characterization needs you', message: `${pending.message.replace(/, then continue\.$/, '')} for ${cameraName}, and continue in the Sensor Characterization.`, source, target })
		if (cleanupWarnings.length > 0)
			drafts.push({ key: `sensor.cleanup:${sessionId}`, level: 'warning', code: 'sensorCharacterization.cleanupWarning', title: 'Sensor Characterization left a device changed', message: `Check the panel and the cover of ${cameraName}: the Sensor Characterization could not restore them.`, source, target })

		if (state === 'completed')
			drafts.push({
				key: `sensor:${sessionId}`,
				level: 'success',
				code: 'sensorCharacterization.completed',
				title: 'Sensor Characterization completed',
				message: `${cameraName} was characterized${points.length > 1 ? ` at ${points.length} operating points` : ''}${lowConfidence ? ', with low confidence in part of the result' : ''}.`,
				source,
				target,
			})
		else if (state === 'failed' && !this.#quiet(camera.connectionId, reason))
			drafts.push({
				key: `sensor:${sessionId}`,
				level: 'error',
				code: 'sensorCharacterization.failed',
				title: 'Sensor Characterization failed',
				message: `Sensor Characterization of ${cameraName} failed: ${failureText(reason, session.error)}.${stored > 0 ? ` The results of ${stored} of ${points.length} operating points were kept.` : ''}`,
				source,
				target,
			})

		return drafts
	}

	// Reports a Dark Library Wizard waiting for the operator, leaving a device in an unintended state, and its outcome.
	#darkLibraryWizard(session: DarkLibraryWizardSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, state, pending, reason, cleanupWarnings, purpose } = session
		const source = this.#source('darkLibraryWizard', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'dark-library-wizard')
		const drafts: NotificationDraft[] = []

		if (pending) {
			const message = pending.kind === 'suspectedLight' ? `A dark frame of ${cameraName} may show external light. Decide in the Dark Library Wizard.` : `Confirm the light protection of ${cameraName} in the Dark Library Wizard.`
			drafts.push({ key: `dark.step:${pending.stepId}`, level: 'warning', code: 'darkLibraryWizard.actionRequired', title: 'Dark Library Wizard needs you', message, source, target })
		}

		if (cleanupWarnings.length > 0)
			drafts.push({ key: `dark.cleanup:${sessionId}`, level: 'warning', code: 'darkLibraryWizard.cleanupWarning', title: 'Dark Library Wizard left a device changed', message: `Check the panel, wheel, and cover of ${cameraName}: the Dark Library Wizard could not restore them.`, source, target })

		if (state === 'completed') drafts.push({ key: `dark:${sessionId}`, level: 'success', code: 'darkLibraryWizard.completed', title: 'Dark Library Wizard completed', message: `${purpose === 'darkFlat' ? 'Dark-flats' : 'Darks'} of ${cameraName} were captured.`, source, target })
		else if (state === 'failed' && !this.#quiet(camera.connectionId, reason))
			drafts.push({ key: `dark:${sessionId}`, level: 'error', code: 'darkLibraryWizard.failed', title: 'Dark Library Wizard failed', message: `Dark Library Wizard of ${cameraName} failed: ${failureText(reason, session.error)}.`, source, target })

		return drafts
	}

	// Reports a Flat Wizard waiting for a manual step, leaving a device in an unintended state, and its outcome.
	#flatWizard(session: FlatWizardSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, state, pending, reason } = session
		const source = this.#source('flatWizard', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'flat-wizard')
		const drafts: NotificationDraft[] = []

		if (pending) {
			const filter = session.filters[pending.filter].name
			const message = pending.kind === 'filter' ? `Put ${filter} in place for ${cameraName} and continue in the Flat Wizard.` : `Ready the light of ${filter} for ${cameraName} and continue in the Flat Wizard.`
			drafts.push({ key: `flat.step:${pending.stepId}`, level: 'warning', code: 'flatWizard.actionRequired', title: 'Flat Wizard needs you', message, source, target })
		}

		if (session.cleanupWarning) drafts.push({ key: `flat.cleanup:${sessionId}`, level: 'warning', code: 'flatWizard.cleanupWarning', title: 'Flat Wizard left a device on', message: `Check the panel and cover of ${cameraName}: the Flat Wizard could not restore them.`, source, target })

		if (state === 'completed') drafts.push({ key: `flat:${sessionId}`, level: 'success', code: 'flatWizard.completed', title: 'Flat Wizard completed', message: `Flats of ${cameraName} were captured.`, source, target })
		else if (state === 'failed' && !this.#quiet(camera.connectionId, reason)) drafts.push({ key: `flat:${sessionId}`, level: 'error', code: 'flatWizard.failed', title: 'Flat Wizard failed', message: `Flat Wizard of ${cameraName} failed: ${failureText(reason, session.error)}.`, source, target })

		return drafts
	}

	// Reports a run of flats for the lights that ended completed, or with configurations that did not take their flats; a
	// stopped run is quiet.
	#matchedFlats(session: MatchedFlatsSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, state, configurations } = session
		const source = this.#source('matchedFlats', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		const target = cameraTool(camera.connectionId, camera.deviceId, 'flat-wizard')
		const taken = configurations.filter((run) => run.state === 'completed').length
		if (state === 'completed') return [{ key: `matchedFlats:${sessionId}`, level: 'success', code: 'matchedFlats.completed', title: 'Flats for the lights completed', message: `${cameraName} took the flats of ${taken} ${taken === 1 ? 'configuration' : 'configurations'} of its lights.`, source, target }]
		if (state === 'failed') return [{ key: `matchedFlats:${sessionId}`, level: 'error', code: 'matchedFlats.failed', title: 'Flats for the lights failed', message: `${cameraName}: ${session.error ?? 'some configurations did not take their flats'}.`, source, target }]
		return []
	}

	// Remembers the guide camera of an active session and reports each tripped criterion of its watchdog, once per episode,
	// and a session that ended by a failure; a stopped session is quiet.
	#guiding(session: GuidingSessionSummary): NotificationDraft[] {
		const { sessionId, camera, cameraName, failure, watchdog } = session

		if (session.active) {
			this.#guidingCameras.set(sessionId, camera)
			if (!watchdog?.tripped) return []
			const source = this.#source('guiding', camera.connectionId, camera.deviceId, session.operationId, sessionId)
			const target = cameraTool(camera.connectionId, camera.deviceId, 'guiding')

			return GUIDING_WATCHDOG_CRITERIA.flatMap((criterion) => {
				const state = watchdog.criteria[criterion]
				if (state?.status !== 'tripped' || state.value === undefined) return []
				return [{ key: `guiding:watchdog:${sessionId}:${criterion}:${state.since}`, level: 'warning', code: 'guiding.watchdog', title: 'Guiding watchdog', message: `Guiding with ${cameraName}: ${watchdogText(criterion, state.value, watchdog.thresholds)}.`, source, target }] satisfies NotificationDraft[]
			})
		}

		this.#guidingCameras.delete(sessionId)
		if (!failure || this.#quiet(camera.connectionId, failure.reason)) return []

		const source = this.#source('guiding', camera.connectionId, camera.deviceId, session.operationId, sessionId)
		return [{ key: `guiding:${sessionId}`, level: 'error', code: 'guiding.failed', title: 'Guiding stopped', message: `Guiding with ${cameraName} stopped: ${failureText(failure.reason, failure.error)}.`, source, target: cameraTool(camera.connectionId, camera.deviceId, 'guiding') }]
	}

	// Reports a completed calibration of an active guiding session.
	#guidingEvent(sessionId: string, record: GuidingEventRecord): NotificationDraft[] {
		const camera = this.#guidingCameras.get(sessionId)
		if (record.event.type !== 'calibrationCompleted' || !camera) return []

		const source = this.#source('guiding', camera.connectionId, camera.deviceId, undefined, sessionId)
		return [{ key: `guiding.calibrated:${sessionId}:${record.sequence}`, level: 'success', code: 'guiding.calibrated', title: 'Guiding calibrated', message: 'The guider calibration completed.', source, target: cameraTool(camera.connectionId, camera.deviceId, 'guiding') }]
	}

	// Reports the failed measurements of a DARV session; aborted ones are quiet, and a finished session is never
	// reported as an aligned mount.
	#darv(session: DarvSessionSummary): NotificationDraft[] {
		const { sessionId, camera, mountName } = session
		const drafts: NotificationDraft[] = []

		for (const measurement of session.measurements) {
			if (measurement.state !== 'failed' || this.#quiet(camera.connectionId, measurement.reason)) continue
			const source = this.#source('darv', camera.connectionId, session.mount.deviceId, measurement.operationId, sessionId)
			drafts.push({
				key: `darv:${sessionId}:${measurement.generation}`,
				level: 'error',
				code: 'darv.measurementFailed',
				title: 'DARV measurement failed',
				message: `DARV measurement ${measurement.generation} with ${mountName} failed: ${reasonText(measurement.reason)}.`,
				source,
				target: cameraTool(camera.connectionId, camera.deviceId, 'darv'),
			})
		}

		return drafts
	}

	// Reports the failure of a reported device operation.
	#operation(operation: OperationRecord): NotificationDraft[] {
		const device = operation.devices[0]
		if (operation.state !== 'failed' || !device || !REPORTED_OPERATIONS.has(operation.kind) || this.#quiet(device.connectionId, operation.reason)) return []

		const [type = '', command = ''] = operation.kind.split('.')
		const name = this.deviceName(device.connectionId, device.deviceId) ?? DEVICE_TEXT[type] ?? 'The device'
		const commandText = COMMAND_TEXT[command] ?? command
		const source = this.#source('operation', device.connectionId, device.deviceId, operation.operationId)
		return [
			{
				key: `operation:${operation.operationId}`,
				level: 'error',
				code: `${operation.kind}.failed`,
				title: `${capitalize(commandText)} failed`,
				message: `${name} ${commandText} failed: ${reasonText(operation.reason)}.`,
				source,
				target: { kind: 'equipment', connectionId: device.connectionId, deviceId: device.deviceId },
			},
		]
	}

	// Whether a failure is quiet: an abort asked by someone, or the end of a session whose connection was closed
	// on request.
	#quiet(connectionId: string, reason: OperationFailureReason | undefined) {
		return reason === 'aborted' || (this.#requested.has(connectionId) && (reason === 'removed' || reason === 'disconnected'))
	}

	// Source of a global message of the INDI server of a connection: the connection and its endpoint, no device.
	#indiSource(connectionId: string): NotificationSource {
		return { kind: 'indi', connectionId, endpoint: this.#endpoints.get(connectionId) }
	}

	// Source of a notification about a connection, with the endpoint of that connection when known.
	#source(kind: string, connectionId: string, deviceId: string, operationId?: string, sessionId?: string): NotificationSource {
		return { kind, connectionId, endpoint: this.#endpoints.get(connectionId), deviceId, operationId, sessionId }
	}
}

// Key of a mount among the flips the classifier follows: its connection and exact device id.
function flipKey(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Key of a weather station among the judgements the classifier follows: its connection and exact device id.
function weatherKey(connectionId: string, deviceId: string) {
	return JSON.stringify([connectionId, deviceId])
}

// Target opening a tool of a camera tab.
function cameraTool(connectionId: string, deviceId: string, tool: NotificationCameraTool): NotificationTarget {
	return { kind: 'cameraTool', connectionId, deviceId, tool }
}

// Describes a tripped criterion of the guiding watchdog with its measure (seconds, arcseconds, or percent) and its
// threshold, completing a sentence such as "Guiding with <camera>: <text>.".
function watchdogText(criterion: GuidingWatchdogCriterion, value: number, { error, rms, starMass, lostFrames }: GuidingWatchdogThresholds) {
	switch (criterion) {
		case 'noData':
			return `no guide frame for ${Math.round(value)} s`
		case 'error':
			return `the guide error stayed above ${error?.arcseconds}″ for ${error?.seconds} s, now ${value.toFixed(1)}″`
		case 'rms':
			return `the RMS is ${value.toFixed(2)}″, above ${rms?.arcseconds}″`
		case 'starMass':
			return `the guide star mass fell to ${Math.round(value)} % of its reference, below ${starMass?.percent} %`
		case 'lostFrames':
			return `${Math.round(value)} % of the last ${lostFrames?.frames} guide frames lost the star`
	}
}

// Description of a failure reason, a generic one when absent.
function reasonText(reason: OperationFailureReason | undefined) {
	return reason ? REASON_TEXT[reason] : 'an error occurred'
}

// Error of a capture whose output file already exists, with the name of the file as group 1.
const OUTPUT_FILE_EXISTS = /the output file "(?:[^"]*[\\/])?([^"\\/]+)" already exists/

// Describes why a session failed, completing the same sentence as reasonText. An output file that already exists
// is named, without its directory, with the way past it, since the operator can fix it from the notification;
// any other failure reads as its reason.
export function failureText(reason: OperationFailureReason | undefined, error: string | undefined) {
	const file = reason === 'commandFailed' && error ? OUTPUT_FILE_EXISTS.exec(error)?.[1] : undefined
	return file ? `the output file "${file}" already exists; change the file name template` : reasonText(reason)
}

// Text with its first letter in upper case.
function capitalize(text: string) {
	return text.charAt(0).toUpperCase() + text.slice(1)
}

// Names joined for a sentence: "A", "A and B", "A, B and C"; undefined for none.
function joinNames(names: readonly string[]) {
	if (names.length === 0) return undefined
	return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
