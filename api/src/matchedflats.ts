import type { RotatorCommander } from 'nebulosa/src/devices/commanders/rotator'
import type { Camera, Cover, FlatPanel, Focuser, Rotator, Wheel } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationHandle, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { type ResourceRequest, type ResourceReservationOwner, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { ResolvePreview } from './calibrationlibrary'
import type { CalibrationTarget } from './calibrationlibrary.compatibility'
import { CameraSessionRegistry } from './camerasessions'
import type { CaptureFrameRegistry } from './captureframes'
import type { CaptureSnoop } from './captures'
import { type ClientResolver, type CommandRefusal, type CommandRequest, refusal, refusalResponse, resolveConnected } from './commands'
import type { DeviceRegistry } from './devices'
import type { EquipmentResolver } from './equipment'
import type { FlatWizardFilter, FlatWizardRequest, FlatWizardSessions } from './flatwizard'
import { type FilterFocusOffsets, slotName } from './focusoffsets'
import { errorResponse } from './http'
import { type LightConfiguration, type LightConfigurationFilter, lightConfigurations } from './matchedflats.policy'
import { type OperationDevice, type OperationRegistry, settledResult, type ToolInvocation } from './operations'

// Flats matched to the lights: the server's own operation that, after a night of captures, takes flats for each
// configuration the saved lights of a camera used (binning, gain, offset, readout mode, rotator and its mechanical angle,
// and the filters), unattended, under one reservation of the camera, the filter wheel, the focuser of the focus offsets, the
// flat panel, the cover, and the rotator for the whole run. For each configuration it turns the rotator back to the angle of
// its lights, then admits one Flat Wizard session with its camera settings and filters under that reservation, and waits
// for it to end; the wizard moves the wheel with the focus offsets, lights the panel, closes the cover, and trains its
// values as always. The plan lists the configurations with, for each filter, how many flat masters the Calibration Library
// already matches, so the operator leaves out what is done. A stop ends the session in progress and the run; a configuration
// that failed is recorded and the run goes on. A caller inside the process, such as a sequence at the end of the night, can
// admit a run under a reservation of its own that holds those devices instead; the run then reserves and releases
// nothing. Angles are degrees, instants Unix milliseconds.

// A filter of a configuration in the plan, with the flat masters the library already matches.
export interface MatchedFlatsPlanFilter extends LightConfigurationFilter {
	// Flat masters the Calibration Library matches to its lights, at the rotator angle of their configuration when it has
	// one; absent when no light of it was decoded, so the geometry a master must share is unknown.
	readonly masters?: number
	// Flat masters that match but record no rotator angle, so they may have been taken at another one; counted only for a
	// configuration with an angle.
	readonly unknownAngleMasters?: number
}

// A configuration of the plan.
export interface MatchedFlatsPlanConfiguration extends Omit<LightConfiguration, 'filters'> {
	readonly filters: readonly MatchedFlatsPlanFilter[]
}

// Response of GET /api/connections/:id/cameras/:deviceId/matched-flats/plan.
export interface MatchedFlatsPlan {
	// Oldest light considered, Unix milliseconds.
	readonly since: number
	// Configurations, in the order of their first light.
	readonly configurations: readonly MatchedFlatsPlanConfiguration[]
	// Lights saved before what their capture used was recorded, which match no configuration.
	readonly unrecorded: number
}

// A filter to take flats through: the Flat Wizard settings of a filter, named by the filter of its lights instead of a slot.
export type MatchedFlatsFilter = Omit<FlatWizardFilter, 'slot' | 'name'> & {
	// Name of the filter of the lights, found on the wheel by its slot names; absent for lights taken without a wheel.
	readonly name?: string
}

// A configuration to take flats in.
export interface MatchedFlatsConfigurationRequest {
	// Key of the configuration in the plan.
	readonly key: string
	readonly binX: number
	readonly binY: number
	readonly gain: number
	readonly offset: number
	// Readout mode; empty when the camera has none.
	readonly readoutMode: string
	// Mechanical angle of the rotator of its lights, degrees; absent leaves the rotator where it stands.
	readonly rotatorAngle?: number
	// Filters, in order; at least one.
	readonly filters: readonly MatchedFlatsFilter[]
}

// Body of POST /api/connections/:id/cameras/:deviceId/matched-flats.
export interface MatchedFlatsRequest extends CommandRequest {
	// Configurations, in order.
	readonly configurations: readonly MatchedFlatsConfigurationRequest[]
	// Settings of every Flat Wizard session.
	readonly wizard: Pick<FlatWizardRequest, 'settleTime' | 'directory' | 'effectiveClip' | 'maximumTrials' | 'maximumRejections' | 'generateMasters' | 'useTrained'>
	// Flat panel lighting the flats.
	readonly panel: OperationDevice
	// Filter wheel the filters are found on; absent takes the filter in place, for one filter only.
	readonly wheel?: OperationDevice
	// Focus offsets applied with each change of the wheel.
	readonly focus?: FilterFocusOffsets
	// Effective focal length of the telescope the camera images through, in millimeters, > 0, written into each flat (see
	// FlatWizardRequest.focalLength); absent writes none.
	readonly focalLength?: number
	// Dust cover closed during the flats.
	readonly cover?: OperationDevice
	// Rotator turned back to the angle of each configuration; needed when one has an angle.
	readonly rotator?: OperationDevice
	// Devices snooped into the frame headers.
	readonly snoop?: CaptureSnoop
}

// What a run is doing: running, stopping, or ended completed (every configuration took its flats or was left out),
// failed (one at least did not), or cancelled.
export type MatchedFlatsState = 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled'

// What a configuration of a run is doing or did: pending, turning the rotator, taking its flats, completed, failed, skipped
// (no filter of its lights is on the wheel), or cancelled.
export type MatchedFlatsConfigurationState = 'pending' | 'turning' | 'taking' | 'completed' | 'failed' | 'skipped' | 'cancelled'

// A configuration of a run.
export interface MatchedFlatsConfigurationRun {
	readonly key: string
	// Mechanical angle the rotator is turned to, degrees.
	readonly rotatorAngle?: number
	// Names of its filters; an empty name for the filter in place.
	readonly filters: readonly string[]
	readonly state: MatchedFlatsConfigurationState
	// Flat Wizard session taking its flats.
	readonly sessionId?: string
	// Flats accepted and saved.
	readonly accepted?: number
	// Why it failed or was skipped, or which of its filters were left out.
	readonly error?: string
}

// Run record published to clients.
export interface MatchedFlatsSessionSummary {
	readonly sessionId: string
	readonly operationId: string
	readonly revision: number
	readonly camera: OperationDevice
	readonly cameraName: string
	readonly state: MatchedFlatsState
	// Index of the configuration in progress.
	readonly current: number
	readonly configurations: readonly MatchedFlatsConfigurationRun[]
	// Why the run failed, for people.
	readonly error?: string
	readonly startedAt: number
	readonly endedAt?: number
}

// Snapshot of GET /api/matched-flats: the latest run of every camera.
export interface MatchedFlatsSnapshot {
	readonly sessions: readonly MatchedFlatsSessionSummary[]
}

// Response of an accepted start.
export interface MatchedFlatsStartResponse {
	readonly sessionId: string
	readonly operationId: string
}

// A run admitted inside the process.
export interface MatchedFlatsAdmitted {
	readonly ok: true
	// Id of the run, repeated by its matchedFlats:updated events.
	readonly sessionId: string
	// Id of the operation of the run.
	readonly operationId: string
	// Whether the token had already started the run, which this request did not start again.
	readonly repeated: boolean
	// Final summary once the run ended and released what it reserved: completed, failed, or cancelled. Never rejects.
	readonly ended: Promise<MatchedFlatsSessionSummary>
}

// Outcome of asking for a run inside the process: the run admitted, or why it was refused, with the status and code its
// route answers.
export type MatchedFlatsAdmission = MatchedFlatsAdmitted | CommandRefusal<string>

// Notification published whenever a run changes.
export type MatchedFlatsEvent = { readonly type: 'matchedFlats:updated'; readonly session: MatchedFlatsSessionSummary }

// A run while its service knows it.
interface Session {
	summary: MatchedFlatsSessionSummary
	// Aborted by a stop.
	readonly controller: AbortController
	// Flat Wizard session in progress.
	wizard?: string
	// Turn of the rotator in progress.
	rotation?: OperationHandle<void>
	// Settles once the run ended and released its devices.
	readonly ended: PromiseWithResolvers<void>
}

// Devices of a run.
interface RunDevices {
	readonly camera: Camera
	readonly panel: FlatPanel
	readonly wheel?: Wheel
	readonly focuser?: Focuser
	readonly cover?: Cover
	readonly rotator?: Rotator
}

// Runs of flats matched to the lights of every camera.
export class MatchedFlatsSessions {
	// Latest run of each camera, and the run each start token started.
	readonly #sessions: CameraSessionRegistry<MatchedFlatsSessionSummary, Session>

	// Creates the service. frames lists the saved lights, library matches flat masters to them, flatWizard takes the flats,
	// rotators turns the rotator, equipment resolves the equipment of the camera, and listener receives every change.
	constructor(
		readonly devices: DeviceRegistry,
		readonly client: ClientResolver,
		readonly operations: OperationRegistry,
		readonly frames: Pick<CaptureFrameRegistry, 'lights'>,
		readonly library: { readonly resolvePreview: (target: CalibrationTarget) => Promise<ResolvePreview> },
		readonly flatWizard: Pick<FlatWizardSessions, 'admit' | 'interrupt'>,
		readonly rotators: RotatorCommander,
		readonly equipment: EquipmentResolver,
		readonly listener: (event: MatchedFlatsEvent) => void,
	) {
		this.#sessions = new CameraSessionRegistry(operations, (session) => listener({ type: 'matchedFlats:updated', session }))
	}

	// Returns the latest run of every camera.
	snapshot(): MatchedFlatsSnapshot {
		return { sessions: this.#sessions.summaries() }
	}

	// Responds with the configurations of the saved lights of a camera since a time (planFor), or 409 cameraUnidentified.
	async plan(connectionId: string, deviceId: string, since: number): Promise<Response> {
		const planned = await this.planFor(connectionId, deviceId, since)
		return 'ok' in planned ? refusalResponse(planned) : Response.json(planned)
	}

	// Returns the configurations of the saved lights of a camera since a time (Unix milliseconds), each filter with the flat
	// masters the library already matches, for a caller inside the process; refused with 409 when the camera is not linked
	// to an equipment, which its frames are kept by.
	async planFor(connectionId: string, deviceId: string, since: number): Promise<MatchedFlatsPlan | CommandRefusal<string>> {
		const cameraId = this.equipment.resolvedEquipment({ connectionId, deviceId })
		if (cameraId === undefined) return refusal('The camera is not linked to an equipment: its frames are kept by it', 409, 'cameraUnidentified')
		const { configurations, unrecorded } = lightConfigurations(this.frames.lights(cameraId, since))
		const planned: MatchedFlatsPlanConfiguration[] = []

		for (const configuration of configurations) {
			const filters: MatchedFlatsPlanFilter[] = []

			for (const filter of configuration.filters) {
				if (!filter.geometry) {
					filters.push(filter)
					continue
				}

				const { binX, binY, gain, offset, readoutMode } = configuration
				const angle = configuration.rotator?.angle
				const target: CalibrationTarget = { cameraId, ...filter.geometry, binX, binY, gain, offset, ...(readoutMode && { readoutMode }), ...(filter.name !== undefined && { filter: filter.name }), ...(angle !== undefined && { rotatorAngle: angle }) }
				const flats = (await this.library.resolvePreview(target)).candidates.filter((master) => master.kind === 'flat')
				const unknownAngle = angle === undefined ? 0 : flats.filter((master) => master.metadata.rotatorAngle.value === undefined).length
				filters.push({ ...filter, masters: flats.length - unknownAngle, ...(angle !== undefined && { unknownAngleMasters: unknownAngle }) })
			}

			planned.push({ ...configuration, filters })
		}

		return { since, configurations: planned, unrecorded }
	}

	// Starts a run, holding the camera, the wheel, the focuser of the focus offsets, the panel, the cover, and the rotator
	// under one reservation until it ended. Responds 202 with MatchedFlatsStartResponse (a repeated token answers its run),
	// 404 for an unknown device, 409 when one is disconnected or busy or a run of the camera is running, and 422 when a
	// configuration has an angle and no rotator is given, the focuser cannot move to a position, or the cover cannot be
	// opened and closed.
	start(connectionId: string, deviceId: string, request: MatchedFlatsRequest): Response {
		const admitted = this.admit(connectionId, deviceId, request)
		return admitted.ok ? Response.json({ sessionId: admitted.sessionId, operationId: admitted.operationId } satisfies MatchedFlatsStartResponse, { status: 202 }) : refusalResponse(admitted)
	}

	// Admits a run and returns its identity and end, or why it was refused, as start answers it. Without an invocation it
	// reserves the devices of the run itself and releases them once it ended; with one, every device of the run must be
	// held by the invocation's reservation and free of any operation (409 busy otherwise), and its rotator turns and Flat
	// Wizard sessions run inside that reservation, which it never releases. A repeated token answers the run it started,
	// while it is remembered. Under an invocation, a configuration through several filters without a wheel is refused with
	// 422, since a manual filter change waits for a person.
	admit(connectionId: string, deviceId: string, { token, ...request }: MatchedFlatsRequest, invocation?: ToolInvocation): MatchedFlatsAdmission {
		const repeated = this.#sessions.repeated(token)
		if (repeated) return admitted(repeated, true)

		const resolved = this.#devices(connectionId, deviceId, request)
		if (!resolved.ok) return resolved
		const { devices } = resolved
		const key = resourceKey(devices.camera)
		const previous = this.#sessions.of(key)
		if (previous && previous.summary.endedAt === undefined) return refusal('Flats for the lights are being taken with this camera', 409, 'alreadyRunning')

		const sessionId = Bun.randomUUIDv7()
		const used = [devices.camera, devices.wheel, devices.focuser, devices.panel, devices.cover, devices.rotator].filter((device) => device !== undefined)
		let held: ToolInvocation

		if (invocation) {
			// A configuration that would wait for a person is refused before anything moves, as each Flat Wizard session would be.
			if (!devices.wheel && request.configurations.some((configuration) => configuration.filters.length > 1)) return refusal('Flats taken unattended through several filters need a filter wheel: a manual filter change waits for a person', 422, 'unsupported')
			if (used.some((device) => !this.operations.admits(device, invocation))) return refusal('The device is busy', 409, 'busy')
			held = invocation
		} else {
			const owner: ResourceReservationOwner = { id: sessionId, kind: 'camera.matchedFlats' }
			const resources = new Map<string, ResourceRequest>()
			for (const device of used) resources.set(resourceKey(device), { key: resourceKey(device), device })
			const reserved = this.operations.arbiter.reserve(owner, Array.from(resources.values()))
			if (!reserved.ok) return refusal('The device is busy', 409, 'busy')
			held = { reservation: reserved.reservation }
		}

		const camera = { connectionId, deviceId }
		const session: Session = {
			summary: {
				sessionId,
				operationId: '',
				revision: 0,
				camera,
				cameraName: devices.camera.name,
				state: 'running',
				current: 0,
				configurations: request.configurations.map(({ key, rotatorAngle, filters }) => ({ key, ...(rotatorAngle !== undefined && { rotatorAngle }), filters: filters.map((filter) => filter.name ?? ''), state: 'pending' })),
				startedAt: Date.now(),
			},
			controller: new AbortController(),
			ended: Promise.withResolvers(),
		}

		const operationDevices = [camera, request.wheel, request.focus?.focuser, request.panel, request.cover, request.rotator].filter(
			(device, index, all): device is OperationDevice => device !== undefined && all.findIndex((other) => other?.connectionId === device.connectionId && other.deviceId === device.deviceId) === index,
		)
		const record = this.operations.run('camera.matchedFlats', operationDevices, token, async () => {
			try {
				await this.#run(session, devices, request, held)
			} finally {
				if (!invocation) held.reservation.release()
				session.ended.resolve()
			}

			const { state, error } = session.summary
			return state === 'completed' ? successfulOperationResult(undefined) : failedOperationResult(state === 'cancelled' ? 'aborted' : 'commandFailed', error)
		})

		this.#sessions.adopt(key, session, record.operationId)
		return admitted(session, false)
	}

	// Stops a run (interrupt). Responds 204 once it ended, and 404 when the run is unknown or already ended.
	async stop(sessionId: string): Promise<Response> {
		return (await this.interrupt(sessionId)) ? new Response(null, { status: 204 }) : errorResponse('No run of flats for the lights is running with this id', 404, 'notFound')
	}

	// Stops a running run: the Flat Wizard session or the turn of the rotator in progress is stopped, and no further
	// configuration starts. Resolves once it ended and released what it reserved, whether it was running; an ended or
	// unknown run is left as it is. A reservation the run was admitted under stays held.
	async interrupt(sessionId: string): Promise<boolean> {
		const session = this.#sessions.find(sessionId)
		if (!session || session.summary.endedAt !== undefined) return false

		if (!session.controller.signal.aborted) {
			session.controller.abort()
			this.#sessions.update(session, { state: 'stopping' })
			if (session.wizard) await this.flatWizard.interrupt(session.wizard)
			await session.rotation?.cancel('aborted')
		}

		await session.ended.promise
		return true
	}

	// Resolves the connected devices of a request, or why they cannot be used.
	#devices(connectionId: string, deviceId: string, request: Omit<MatchedFlatsRequest, 'token'>) {
		const camera = resolveConnected(this, connectionId, 'camera', deviceId, 'Camera')
		if (!camera.ok) return camera
		const panel = resolveConnected(this, request.panel.connectionId, 'flatPanel', request.panel.deviceId, 'Flat panel')
		if (!panel.ok) return panel
		const wheel = request.wheel && resolveConnected(this, request.wheel.connectionId, 'wheel', request.wheel.deviceId, 'Filter wheel')
		if (wheel && !wheel.ok) return wheel
		const focuser = wheel && request.focus ? resolveConnected(this, request.focus.focuser.connectionId, 'focuser', request.focus.focuser.deviceId, 'Focuser') : undefined
		if (focuser && !focuser.ok) return focuser
		if (focuser && !focuser.device.canAbsoluteMove) return refusal(`${focuser.device.name} cannot move to a position, which a focus offset needs`, 422, 'unsupported')
		const cover = request.cover && resolveConnected(this, request.cover.connectionId, 'cover', request.cover.deviceId, 'Cover')
		if (cover && !cover.ok) return cover
		// Every Flat Wizard session would refuse it, after the rotator had turned for its configuration.
		if (cover && !cover.device.canPark) return refusal('The cover cannot be opened and closed', 422, 'unsupported')
		const rotator = request.rotator && resolveConnected(this, request.rotator.connectionId, 'rotator', request.rotator.deviceId, 'Rotator')
		if (rotator && !rotator.ok) return rotator
		if (!rotator && request.configurations.some((configuration) => configuration.rotatorAngle !== undefined)) return refusal('The lights were taken at a rotator angle: assign the Rotator to turn it back', 422, 'unsupported')
		const devices: RunDevices = { camera: camera.device, panel: panel.device, ...(wheel && { wheel: wheel.device }), ...(focuser && { focuser: focuser.device }), ...(cover && { cover: cover.device }), ...(rotator && { rotator: rotator.device }) }
		return { ok: true, devices } as const
	}

	// Takes the flats of every configuration in order, inside the reservation, until a stop.
	async #run(session: Session, devices: RunDevices, request: Omit<MatchedFlatsRequest, 'token'>, invocation: ToolInvocation) {
		const { signal } = session.controller

		for (let index = 0; index < request.configurations.length; index++) {
			if (signal.aborted) break
			this.#sessions.update(session, { current: index })
			const ended = await this.#configuration(session, devices, request, index, invocation)
			if (!ended) break
		}

		const runs = session.summary.configurations.map((run) => (run.state === 'pending' || run.state === 'turning' || run.state === 'taking' ? { ...run, state: 'cancelled' as const } : run))
		const failed = runs.filter((run) => run.state === 'failed').length
		const state: MatchedFlatsState = signal.aborted ? 'cancelled' : failed > 0 ? 'failed' : 'completed'
		this.#sessions.update(session, { state, configurations: runs, ...(state === 'failed' && { error: `${failed} of ${runs.length} configurations did not take their flats` }), endedAt: Date.now() })
	}

	// Turns the rotator back to the angle of a configuration and takes its flats with one Flat Wizard session under the
	// reservation. Resolves whether the run goes on: false once it was stopped, or once that session or turn was cancelled.
	async #configuration(session: Session, { camera, rotator, wheel }: RunDevices, request: Omit<MatchedFlatsRequest, 'token'>, index: number, invocation: ToolInvocation): Promise<boolean> {
		const configuration = request.configurations[index]
		const { signal } = session.controller

		if (configuration.rotatorAngle !== undefined && rotator) {
			this.#patch(session, index, { state: 'turning' })
			const angle = configuration.rotatorAngle
			const rotation = this.operations.scope(invocation).start<void>('matchedFlatsRotation', [{ key: resourceKey(rotator), device: rotator }], (context) => this.rotators.moveTo(context, rotator, angle))
			session.rotation = rotation
			const turned = await settledResult(rotation.result)
			session.rotation = undefined

			if (!turned.ok) {
				if (signal.aborted) return false
				if (turned.reason === 'aborted') return this.#cancelled(session)
				this.#patch(session, index, { state: 'failed', error: `${rotator.name} did not turn to ${angle.toFixed(1)}°: ${turned.error ?? turned.reason}` })
				return true
			}
		}

		if (signal.aborted) return false

		const filters: FlatWizardFilter[] = []
		const missing: string[] = []

		for (const { name, ...settings } of configuration.filters) {
			if (!wheel) filters.push({ ...settings, slot: 0, ...(name !== undefined && { name }) })
			else {
				const slot = Array.from({ length: wheel.count }, (_, i) => i).find((i) => slotName(wheel, i) === name)
				if (slot === undefined) missing.push(name ?? 'the filter in place')
				else filters.push({ ...settings, slot })
			}
		}

		const left = missing.length > 0 ? `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on the wheel now` : undefined
		if (filters.length === 0) {
			this.#patch(session, index, { state: 'skipped', error: left ?? 'No filter to take' })
			return true
		}

		this.#patch(session, index, { state: 'taking', ...(left && { error: left }) })
		const { binX, binY, gain, offset, readoutMode } = configuration
		// The rotator turned back to the angle of the lights is snooped, so each flat records that angle.
		const snoop = request.rotator ? { ...request.snoop, rotator: request.rotator } : request.snoop
		const admitted = this.flatWizard.admit(
			session.summary.camera.connectionId,
			session.summary.camera.deviceId,
			{
				token: Bun.randomUUIDv7(),
				capture: { gain, offset, binX, binY, subframe: false, x: 0, y: 0, width: camera.frame.width.max, height: camera.frame.height.max, frameFormat: readoutMode },
				filters,
				panel: request.panel,
				...(request.wheel && { wheel: request.wheel }),
				...(request.focus && { focus: request.focus }),
				...(request.focalLength !== undefined && { focalLength: request.focalLength }),
				...(request.cover && { cover: request.cover }),
				...(snoop && { snoop }),
				...request.wizard,
			},
			invocation,
		)

		if (!admitted.ok) {
			this.#patch(session, index, { state: 'failed', error: admitted.error })
			return true
		}

		session.wizard = admitted.sessionId
		this.#patch(session, index, { sessionId: admitted.sessionId })
		const summary = await admitted.ended
		session.wizard = undefined
		const accepted = summary.filters.reduce((total, filter) => total + filter.accepted, 0)

		if (summary.state === 'completed') this.#patch(session, index, { state: 'completed', accepted, ...(left && { error: left }) })
		else if (summary.state === 'cancelled') {
			this.#patch(session, index, { state: 'cancelled', accepted })
			return signal.aborted ? false : this.#cancelled(session)
		} else this.#patch(session, index, { state: 'failed', accepted, error: summary.error ?? summary.reason ?? 'The Flat Wizard failed' })

		return !signal.aborted
	}

	// Ends a run whose Flat Wizard session or rotator turn was cancelled from outside it (an Abort of that operation, a server
	// stop, or a caller or Safety cancelling its reservation) as a stop of the run: no further configuration starts, and the
	// run ends cancelled. Returns false, so the run does not go on.
	#cancelled(session: Session) {
		session.controller.abort()
		return false
	}

	// Changes a configuration of a run and publishes the run.
	#patch(session: Session, index: number, patch: Partial<MatchedFlatsConfigurationRun>) {
		this.#sessions.update(session, { configurations: session.summary.configurations.map((run, i) => (i === index ? { ...run, ...patch } : run)) })
	}
}

// Returns the admission of a run.
function admitted(session: Session, repeated: boolean): MatchedFlatsAdmitted {
	const { sessionId, operationId } = session.summary
	return { ok: true, sessionId, operationId, repeated, ended: session.ended.promise.then(() => session.summary) }
}

// Routes of the flats matched to the lights.
export function createMatchedFlatsRoutes(matchedFlats: MatchedFlatsSessions) {
	return {
		'/api/matched-flats': {
			// The latest run of flats for the lights of every camera.
			GET: () => Response.json(matchedFlats.snapshot()),
		},
		'/api/matched-flats/:sessionId/stop': {
			// Stops a run of flats for the lights; the flats already saved stay.
			POST: (req) => matchedFlats.stop(req.params.sessionId),
		},
		'/api/connections/:id/cameras/:deviceId/matched-flats/plan': {
			// Configurations of the saved lights of a camera since ?since= (Unix milliseconds), with the flat masters matched to each filter.
			GET: (req) => matchedFlats.plan(req.params.id, req.params.deviceId, Number(new URL(req.url).searchParams.get('since') ?? 0)),
		},
		'/api/connections/:id/cameras/:deviceId/matched-flats': {
			// Starts taking flats for the configurations of the lights; progress arrives as matchedFlats:updated events.
			POST: async (req) => matchedFlats.start(req.params.id, req.params.deviceId, (await req.json()) as MatchedFlatsRequest),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
