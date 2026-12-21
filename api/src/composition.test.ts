import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { hour, toDeg } from 'nebulosa/src/math/units/angle'
import { AstroWeatherNights } from './astroweather.night'
import { type AutoFocusRequest, AutoFocusSessions } from './autofocus'
import { CameraCooling } from './cameracooling'
import { CameraCommands } from './cameras'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CaptureStartRequest } from './captures'
import type { CommandAdmission } from './commands'
import { ConnectionManager } from './connection'
import { CoverCommands } from './covers'
import { AppDatabase } from './database'
import { DomeCommands } from './domes'
import { ExternalToolsStore } from './externaltools'
import { FlatPanelCommands } from './flatpanels'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { type FocusOffsetCalibrationEvent, FocusOffsetCalibrations } from './focusoffsetcalibration'
import { slotName } from './focusoffsets'
import type { GuidingSessionSummary } from './guiding'
import { ImageStore } from './images'
import type { MeridianFlipMonitor } from './meridianflip'
import { type MeridianFlipExecution, MeridianFlipExecutor } from './meridianflipexecutor'
import { DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY } from './meridianflipexecutor.policy'
import { MountCommands } from './mounts'
import { OperationRegistry, type ToolInvocation } from './operations'
import { SequencerService } from './sequencer'
import { SAMPLE_SETTINGS, sampleBlock, samplePlan, sampleTarget } from './sequencer.fixture'
import { SequencerPlanStore, SequencerRunStore } from './sequencer.store'
import { DEFAULT_STAR_DETECTION_SETTINGS, DEFAULT_STAR_ACCEPTANCE, StarDetectionService } from './stars'
import { WheelCommands } from './wheels'

// Tools composed by direct calls of their services under one reservation, as a caller inside the process (a future
// sequencer) would compose them. Test-only composition: no step, plan, or run exists outside these tests.

const SKIP = process.env.RUN_ALL_TESTS !== 'true'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-composition-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

async function waitUntil(condition: () => boolean, timeout = 30000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(10)
	}
}

let tokens = 0

// The simulator connection with its camera, focuser, and filter wheel connected, and the services of the tools over it.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const frames = new CaptureFrameRegistry(images, () => {}, { database: AppDatabase.memory() })
	disposables.push(frames)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frames, () => {}, mkdtempSync(join(root, 'captures-')))
	disposables.push(captures)
	const focusers = new FocuserCommands(manager.devices, resolve, operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const wheels = new WheelCommands(manager.devices, resolve, operations, focusers)
	disposables.push(wheels)
	const stars = new StarDetectionService(images, () => {})
	const autoFocus = new AutoFocusSessions(manager.devices, resolve, operations, captures.capturer, focusers.mover, wheels.changer, images, frames, stars, () => {}, mkdtempSync(join(root, 'auxiliary-')))

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const focuserId = devices.find((device) => device.type === 'focuser')!.id
	const wheelId = devices.find((device) => device.type === 'wheel')!.id
	for (const deviceId of [cameraId, focuserId, wheelId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && focuser.connected && wheel.connected && wheel.count > 0 && [camera, focuser, wheel].every((device) => operations.available(device)))

	return { manager, client, id, operations, captures, focusers, wheels, autoFocus, camera, cameraId, focuser, focuserId, wheel, wheelId }
}

type Setup = Awaited<ReturnType<typeof setup>>

// Reserves devices for the caller composing the tools; returns the owner and the invocation the tools run under.
function reserve({ operations }: Pick<Setup, 'operations'>, ...devices: readonly Device[]) {
	const owner = { id: `composition-${tokens++}`, kind: 'test' }
	const reserved = operations.arbiter.reserve(
		owner,
		devices.map((device) => ({ key: resourceKey(device), device })),
	)
	if (!reserved.ok) throw new Error('the devices could not be reserved')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	return { owner, reservation: reserved.reservation, invocation: { reservation: reserved.reservation } satisfies ToolInvocation }
}

// The simulator connection with its mount, dome, dust cap, and flat panel connected, and their command services, the
// enclosure a startup or shutdown routine commands.
async function observatory() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
	)
	const domes = new DomeCommands(manager.devices, resolve, operations, () => {})
	const covers = new CoverCommands(manager.devices, resolve, operations)
	const panels = new FlatPanelCommands(manager.devices, resolve, operations)
	disposables.push(mounts, domes, covers, panels)

	const devices = manager.devices.list(client)
	const idOf = (type: string) => devices.find((device) => device.type === type)!.id
	const [mountId, domeId, coverId, panelId] = [idOf('mount'), idOf('dome'), idOf('cover'), idOf('flatPanel')]
	for (const deviceId of [mountId, domeId, coverId, panelId]) manager.devices.switch(client, deviceId, true)
	const mount = manager.devices.mount(client, mountId)!
	const dome = manager.devices.device(client, 'dome', domeId)!
	const cover = manager.devices.device(client, 'cover', coverId)!
	const panel = manager.devices.device(client, 'flatPanel', panelId)!
	await waitUntil(() => mount.connected && mount.canPark && mount.canTracking && dome.connected && dome.hasShutter && dome.canPark && cover.connected && cover.canPark && panel.connected && panel.intensity.max > 0 && [mount, dome, cover, panel].every((device) => operations.available(device)))

	return { id, operations, mounts, domes, covers, panels, mount, mountId, dome, domeId, cover, coverId, panel, panelId }
}

// Awaits the final record of an admitted command, failing the test on a refusal.
async function finished(admitted: CommandAdmission) {
	if (!admitted.ok) throw new Error(admitted.error)
	return await admitted.admission.finished
}

// A small saved capture request, its frames written into directory.
function captureRequest(directory: string, patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
	return { token: `token-${tokens++}`, exposureMode: 'single', count: 1, delay: 0, exposureTime: 0.05, frameType: 'LIGHT', gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 32, height: 32, frameFormat: '', output: { mode: 'preview-save', directory, format: 'FITS' }, ...patch }
}

// Captures one saved frame under an invocation and resolves its final session.
async function capture({ id, cameraId, captures }: Setup, invocation: ToolInvocation, directory: string) {
	const admitted = captures.admit(id, cameraId, captureRequest(directory), { invocation })
	if (!admitted.ok) throw new Error(admitted.error)
	return await admitted.ended
}

// Moves the wheel to a slot under an invocation and resolves the final record of the move.
async function select({ id, wheelId, wheels }: Setup, invocation: ToolInvocation, slot: number) {
	const admitted = wheels.admitMove(id, wheelId, { token: `token-${tokens++}`, slot }, invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	return await admitted.admission.finished
}

test('capture, filter change, and capture compose under one reservation while manual commands stay refused', async () => {
	const context = await setup()
	const { id, cameraId, focuserId, wheelId, captures, focusers, wheels, operations, camera, focuser, wheel } = context
	const { owner, reservation, invocation } = reserve(context, camera, focuser, wheel)
	const directory = mkdtempSync(join(root, 'frames-'))
	const slot = (wheel.position + 1) % wheel.count

	expect(captures.start(id, cameraId, captureRequest(directory)).status).toBe(409)
	expect(wheels.move(id, wheelId, { token: `token-${tokens++}`, slot }).status).toBe(409)
	expect(focusers.moveTo(id, focuserId, { token: `token-${tokens++}`, position: 1000 }).status).toBe(409)

	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed', captured: 1, saved: 1 })
	expect(await select(context, invocation, slot)).toMatchObject({ kind: 'wheel.move', state: 'succeeded' })
	expect(wheel.position).toBe(slot)
	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed', captured: 1, saved: 1 })
	expect(readdirSync(directory)).toHaveLength(2)

	// Nothing of the work is left once the reservation is cancelled, and only then are the devices given up.
	await operations.coordinator.cancelByReservationOwner(owner)
	expect([camera, focuser, wheel].map((device) => operations.arbiter.availability(resourceKey(device)))).toEqual(['reserved', 'reserved', 'reserved'])
	reservation.release()
	expect([camera, focuser, wheel].every((device) => operations.available(device))).toBeTrue()
})

test('a device the reservation does not hold is refused to its tools', async () => {
	const context = await setup()
	const { id, cameraId, wheelId, captures, wheels, camera } = context
	const { invocation } = reserve(context, camera)

	expect(wheels.admitMove(id, wheelId, { token: `token-${tokens++}`, slot: 0 }, invocation)).toMatchObject({ ok: false, status: 409, code: 'busy' })
	const other = reserve(context)
	expect(captures.admit(id, cameraId, captureRequest(mkdtempSync(join(root, 'frames-'))), { invocation: other.invocation })).toMatchObject({ ok: false, status: 409, code: 'busy' })
	expect(captures.admit(id, cameraId, captureRequest(mkdtempSync(join(root, 'frames-'))), { invocation })).toMatchObject({ ok: true })
})

test('a startup and a shutdown of the enclosure compose the mount, the dome, the cover, and the flat panel under one reservation', async () => {
	const context = await observatory()
	const { id, operations, mounts, domes, covers, panels, mount, mountId, dome, domeId, cover, coverId, panel, panelId } = context
	const { owner, reservation, invocation } = reserve(context, mount, dome, cover, panel)
	const token = () => `token-${tokens++}`

	expect(mounts.unpark(id, mountId, { token: token() }).status).toBe(409)
	expect(domes.shutter(id, domeId, { token: token(), open: true }).status).toBe(409)
	expect(covers.open(id, coverId, { token: token() }).status).toBe(409)
	expect((await panels.setLight(id, panelId, { enabled: true })).status).toBe(409)

	// Startup: the mount free and tracking, the enclosure open.
	if (mount.parked) expect(await finished(mounts.admitUnpark(id, mountId, { token: token() }, invocation))).toMatchObject({ kind: 'mount.unpark', state: 'succeeded' })
	expect(await mounts.applyTracking(id, mountId, { enabled: true }, invocation)).toEqual({ ok: true })
	if (dome.parked) expect(await finished(domes.admitUnpark(id, domeId, { token: token() }, invocation))).toMatchObject({ kind: 'dome.unpark', state: 'succeeded' })
	expect(await finished(domes.admitShutter(id, domeId, { token: token(), open: true }, invocation))).toMatchObject({ kind: 'dome.shutter', state: 'succeeded' })
	expect(await finished(covers.admitOpen(id, coverId, { token: token() }, invocation))).toMatchObject({ kind: 'cover.open', state: 'succeeded' })
	expect([mount.parked, mount.tracking, dome.shutterState, cover.parked]).toEqual([false, true, 'OPEN', false])

	// Shutdown: the optics protected, the enclosure closed, the mount parked.
	expect(await finished(covers.admitClose(id, coverId, { token: token() }, invocation))).toMatchObject({ kind: 'cover.close', state: 'succeeded' })
	expect(await panels.applyLight(id, panelId, { enabled: false }, invocation)).toEqual({ ok: true })
	expect(await finished(domes.admitShutter(id, domeId, { token: token(), open: false }, invocation))).toMatchObject({ kind: 'dome.shutter', state: 'succeeded' })
	expect(await finished(domes.admitPark(id, domeId, { token: token() }, invocation))).toMatchObject({ kind: 'dome.park', state: 'succeeded' })
	expect(await mounts.applyTracking(id, mountId, { enabled: false }, invocation)).toEqual({ ok: true })
	expect(await finished(mounts.admitPark(id, mountId, { token: token() }, invocation))).toMatchObject({ kind: 'mount.park', state: 'succeeded' })
	expect([cover.parked, panel.enabled, dome.shutterState, dome.parked, mount.tracking, mount.parked]).toEqual([true, false, 'CLOSED', true, false, true])

	await operations.coordinator.cancelByReservationOwner(owner)
	reservation.release()
	expect([mount, dome, cover, panel].every((device) => operations.available(device))).toBeTrue()
}, 180000)

test('a cooling, then a dark frame, compose under one reservation of the camera', async () => {
	const context = await setup()
	const { manager, id, cameraId, captures, operations, camera } = context
	const resolve = (connectionId: string) => manager.client(connectionId)
	const cameras = new CameraCommands(manager.devices, resolve, operations)
	const cooling = new CameraCooling(manager.devices, resolve, operations, cameras.commander)
	disposables.push(cameras, cooling)
	await waitUntil(() => camera.hasThermometer && camera.canSetTemperature)
	const { reservation, invocation } = reserve(context, camera)
	const directory = mkdtempSync(join(root, 'frames-'))
	const target = Math.round(camera.temperature) - 5

	expect(cooling.startCooling(id, cameraId, { token: `token-${tokens++}`, target, tolerance: 0.5, hold: 0.5, timeout: 30 }).status).toBe(409)
	const cooled = cooling.admitCool(id, cameraId, { token: `token-${tokens++}`, target, rate: 120, tolerance: 0.5, hold: 0.5, timeout: 30 }, invocation)
	if (!cooled.ok) throw new Error(cooled.error)
	expect(await cooled.admission.finished).toMatchObject({ kind: 'camera.cool', state: 'succeeded' })

	const admitted = captures.admit(id, cameraId, captureRequest(directory, { frameType: 'DARK' }), { invocation })
	if (!admitted.ok) throw new Error(admitted.error)
	expect(await admitted.ended).toMatchObject({ phase: 'completed', captured: 1, saved: 1 })
	expect(Math.abs(camera.temperature - target)).toBeLessThanOrEqual(0.5)

	reservation.release()
	expect(operations.available(camera)).toBeTrue()
}, 60000)

test('a disconnection during reserved work fails it, and nothing more is commanded', async () => {
	const context = await setup()
	const { id, cameraId, client, manager, captures, camera, operations } = context
	const { invocation } = reserve(context, camera)

	const admitted = captures.admit(id, cameraId, captureRequest(mkdtempSync(join(root, 'frames-')), { exposureMode: 'loop', exposureTime: 1 }), { invocation })
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => operations.arbiter.availability(resourceKey(camera)) === 'leased')
	manager.devices.switch(client, cameraId, false)

	expect(await admitted.ended).toMatchObject({ phase: 'failed', reason: 'disconnected' })
	expect(captures.admit(id, cameraId, captureRequest(mkdtempSync(join(root, 'frames-'))), { invocation })).toMatchObject({ ok: false, code: 'disconnected' })
})

test('stopping the server cancels the work of a reservation and resumes nothing', async () => {
	const context = await setup()
	const { id, cameraId, captures, camera, operations } = context
	const { invocation } = reserve(context, camera)

	const admitted = captures.admit(id, cameraId, captureRequest(mkdtempSync(join(root, 'frames-')), { exposureMode: 'loop', exposureTime: 1 }), { invocation })
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => operations.arbiter.availability(resourceKey(camera)) === 'leased')

	await operations.stop(10000)
	expect(await admitted.ended).toMatchObject({ phase: 'aborted', reason: 'aborted' })
	expect(operations.running()).toBeEmpty()
})

test.skipIf(SKIP)('capture, Auto Focus, filter change, and capture compose under one reservation', async () => {
	const context = await setup()
	const { id, cameraId, focuserId, autoFocus, operations, camera, focuser, wheel } = context
	const { owner, reservation, invocation } = reserve(context, camera, focuser, wheel)
	const directory = mkdtempSync(join(root, 'frames-'))
	const focus: AutoFocusRequest = {
		token: `token-${tokens++}`,
		focuser: { connectionId: id, deviceId: focuserId },
		capture: { exposureTime: 0.2, gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 512, height: 512, frameFormat: '' },
		detection: { detector: { ...DEFAULT_STAR_DETECTION_SETTINGS, maxStars: 20, maximumRadius: 32 }, acceptance: DEFAULT_STAR_ACCEPTANCE },
		fittingMode: 'HYPERBOLIC',
		initialOffsetSteps: 4,
		stepSize: 3000,
		reversed: false,
		rmsdThreshold: 0,
		settleDelay: 0,
		measureTimeout: 30,
		restoreOnStop: false,
	}

	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed', saved: 1 })
	const focused = autoFocus.admit(id, cameraId, focus, invocation)
	if (!focused.ok) throw new Error(focused.error)
	expect(await focused.ended).toMatchObject({ state: 'completed', verification: 'measured' })
	expect(await select(context, invocation, (wheel.position + 1) % wheel.count)).toMatchObject({ state: 'succeeded' })
	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed', saved: 1 })

	await operations.coordinator.cancelByReservationOwner(owner)
	reservation.release()
	expect([camera, focuser, wheel].every((device) => operations.available(device))).toBeTrue()
})

test('a meridian flip pauses a real capture at a frame boundary, flips the simulator under its reservation, and leaves an unverified flip paused for the operator', async () => {
	const context = await setup()
	const { manager, client, id, cameraId, captures, operations, camera } = context
	const resolve = (connectionId: string) => manager.client(connectionId)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
	)
	disposables.push(mounts)
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected && mount.canGoTo && operations.available(mount))
	manager.devices.mounts.slewRate(mount, 'SPEED_7')

	// Seconds before the meridian of its own site, tracking, so it crosses it on its pre-meridian side.
	const lst = localSiderealTime(timeNow(true), mount.geographicCoordinate.longitude)
	expect(await mounts.commander.sync(operations.coordinator, mount, { type: 'JNOW', JNOW: { x: lst + hour(2 / 3600), y: mount.geographicCoordinate.latitude } })).toMatchObject({ ok: true })
	expect(await mounts.commander.setTracking(operations.coordinator, mount, true)).toMatchObject({ ok: true })
	await Bun.sleep(3000)

	const now = Date.now()
	const monitor: MeridianFlipMonitor = {
		monitorId: 'monitor',
		connectionId: id,
		deviceId: mountId,
		revision: 1,
		settings: { earlyWarningSeconds: 900, minimumSeconds: 0, maximumSeconds: 900, deadlineWarningSeconds: 180, settleSeconds: 2 },
		settingsRevision: 1,
		sampledAt: now,
		contextId: 'context',
		episodeId: 'episode',
		mount: { mountType: 'EQ_GEM', pierSide: mount.pierSide, pierSideReported: false, tracking: true, trackMode: 'SIDEREAL' },
		availability: 'monitoring',
		timing: { phase: 'windowOpen', quality: 'valid', transitAt: now - 1000, windowOpensAt: now - 1000, windowClosesAt: now + 900000 },
		mechanical: 'flipCandidate',
	}
	const none = () => Promise.reject(new Error('not used'))
	const guidingRuns: readonly GuidingSessionSummary[] = []
	const executor = new MeridianFlipExecutor(
		manager.devices,
		resolve,
		operations,
		{
			monitor: { monitor: () => monitor },
			mounts,
			captures,
			guiding: { runsOn: () => guidingRuns, hold: () => ({ [Symbol.dispose]: () => {} }), suspendForMotion: none, restoreAfterMotion: none },
			targetCentering: { admit: none, interrupt: () => false, solutionsOf: () => undefined },
			autoFocus: {
				admit: () => {
					throw new Error('not used')
				},
				interrupt: () => Promise.resolve(false),
			},
		},
		() => {},
	)
	disposables.push(executor)

	const directory = mkdtempSync(join(root, 'frames-'))
	const capture = captures.admit(id, cameraId, captureRequest(directory, { exposureMode: 'loop', exposureTime: 0.2 }))
	if (!capture.ok) throw new Error(capture.error)
	await capture.started

	const response = executor.execute(id, mountId, { token: `token-${tokens++}`, mode: 'now', setup: { camera: { connectionId: id, deviceId: cameraId } }, policy: { ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, recenterAfterFlip: false, mountSettleSeconds: 0 } })
	expect(response.status).toBe(202)
	const { sessionId } = (await response.json()) as MeridianFlipExecution

	// While the flip runs, the camera and the mount belong to its reservation: a manual capture is refused.
	await waitUntil(() => captures.snapshot().sessions.some((session) => session.phase === 'paused'))
	expect(operations.arbiter.reservationOwnerOf(resourceKey(camera))?.id).toBe(sessionId)
	expect(captures.start(id, cameraId, captureRequest(directory)).status).toBe(409)

	const execution = await executor.ended(sessionId)!
	// The simulator's pier side is simulated, and nothing solved the field, so the flip stays unverified.
	expect(execution).toMatchObject({ state: 'failed', verificationMode: 'none', captureSessionId: capture.sessionId })
	expect(execution.outcome).toMatchObject({ verification: 'unverified', captureRestoration: 'leftSuspended', readyForImaging: 'notReady' })
	expect(captures.snapshot().sessions.find((session) => session.sessionId === capture.sessionId)).toMatchObject({ phase: 'paused', suspension: { state: 'released' } })
	expect(operations.arbiter.reservationOwnerOf(resourceKey(mount))).toBeUndefined()
	expect(operations.arbiter.availability(resourceKey(camera))).toBe('leased')

	// The operator resumes the same session, which goes on taking frames.
	expect(captures.resume(id, cameraId, { sessionId: capture.sessionId }).status).toBe(204)
	const captured = captures.snapshot().sessions.find((session) => session.sessionId === capture.sessionId)!.captured
	await waitUntil(() => captures.snapshot().sessions.find((session) => session.sessionId === capture.sessionId)!.captured > captured)
	captures.stopSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'stopped' })
})

test('a meridian flip admitted under the reservation of a run flips the simulator between frames and leaves every device in that reservation', async () => {
	const context = await setup()
	const { manager, client, id, cameraId, captures, operations, camera } = context
	const resolve = (connectionId: string) => manager.client(connectionId)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
	)
	disposables.push(mounts)
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected && mount.canGoTo && operations.available(mount))
	manager.devices.mounts.slewRate(mount, 'SPEED_7')

	// Seconds past the meridian of its own site, tracking, as a run would find it at the frame boundary it flips at.
	const lst = localSiderealTime(timeNow(true), mount.geographicCoordinate.longitude)
	expect(await mounts.commander.sync(operations.coordinator, mount, { type: 'JNOW', JNOW: { x: lst + hour(2 / 3600), y: mount.geographicCoordinate.latitude } })).toMatchObject({ ok: true })
	expect(await mounts.commander.setTracking(operations.coordinator, mount, true)).toMatchObject({ ok: true })
	await Bun.sleep(3000)

	const now = Date.now()
	const monitor: MeridianFlipMonitor = {
		monitorId: 'monitor',
		connectionId: id,
		deviceId: mountId,
		revision: 1,
		settings: { earlyWarningSeconds: 900, minimumSeconds: 0, maximumSeconds: 900, deadlineWarningSeconds: 180, settleSeconds: 2 },
		settingsRevision: 1,
		sampledAt: now,
		contextId: 'context',
		episodeId: 'episode',
		mount: { mountType: 'EQ_GEM', pierSide: mount.pierSide, pierSideReported: false, tracking: true, trackMode: 'SIDEREAL' },
		availability: 'monitoring',
		timing: { phase: 'windowOpen', quality: 'valid', transitAt: now - 1000, windowOpensAt: now - 1000, windowClosesAt: now + 900000 },
		mechanical: 'flipCandidate',
	}
	const none = () => Promise.reject(new Error('not used'))
	const executor = new MeridianFlipExecutor(
		manager.devices,
		resolve,
		operations,
		{
			monitor: { monitor: () => monitor },
			mounts,
			captures,
			guiding: { runsOn: () => [], hold: () => ({ [Symbol.dispose]: () => {} }), suspendForMotion: none, restoreAfterMotion: none },
			targetCentering: { admit: none, interrupt: () => false, solutionsOf: () => undefined },
			autoFocus: {
				admit: () => {
					throw new Error('not used')
				},
				interrupt: () => Promise.resolve(false),
			},
		},
		() => {},
	)
	disposables.push(executor)

	const { invocation } = reserve(context, mount, camera)
	const directory = mkdtempSync(join(root, 'frames-'))
	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed' })

	const admitted = executor.admit(id, mountId, { token: `token-${tokens++}`, setup: { camera: { connectionId: id, deviceId: cameraId } }, policy: { ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, recenterAfterFlip: false, mountSettleSeconds: 0 } }, invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	const execution = await admitted.ended

	// The simulator's pier side is simulated and nothing solved the field, so the flip stays unverified; the mount moved under
	// the run's reservation, which still holds it and the camera for the next frame.
	expect(execution).toMatchObject({ state: 'failed', trigger: 'run', verificationMode: 'none' })
	expect(execution.outcome).toMatchObject({ verification: 'unverified', flipCommandCompleted: true, captureRestoration: 'notNeeded' })
	expect(operations.reserves(mount, invocation)).toBeTrue()
	expect(operations.reserves(camera, invocation)).toBeTrue()
	expect(await capture(context, invocation, directory)).toMatchObject({ phase: 'completed' })
})

test('a run of the Sequencer takes two targets through four filters in balanced turns with the real capture, wheel, and mount, each frame describing itself', async () => {
	const context = await setup()
	const { manager, client, id, operations, captures, wheels, camera, wheel } = context
	const resolve = (connectionId: string) => manager.client(connectionId)
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
	)
	disposables.push(mounts)
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected && mount.canGoTo && operations.available(mount))
	manager.devices.mounts.slewRate(mount, 'SPEED_7')

	const database = AppDatabase.memory()
	const plans = new SequencerPlanStore(database)
	const runs = new SequencerRunStore(database)
	const directory = mkdtempSync(join(root, 'sequencer-'))
	const filters = [0, 1, 2, 3].map((slot) => slotName(wheel, slot))
	// Two targets near the zenith of the simulated site, imaged all night through four filters in balanced turns.
	const { latitude, longitude } = mount.geographicCoordinate
	const lst = localSiderealTime(timeNow(true), longitude)
	const target = (id: string, name: string, rightAscension: number) =>
		sampleTarget({ id, name, rightAscension, declination: latitude, window: { horizon: false }, ordering: 'balanced', onArrival: { center: false, startGuiding: false, autoFocus: false }, blocks: filters.map((filter, index) => sampleBlock({ id: `${id}-${index}`, filter, exposure: 0.05, count: 1 })) })
	const plan = samplePlan({
		settings: { ...SAMPLE_SETTINGS, capture: { directory, format: 'FITS', measure: false } },
		targets: [target('zenith', 'Zenith', lst), target('west', 'West', (lst - hour(0.5) + 2 * Math.PI) % (2 * Math.PI))],
		end: { park: false, closeCover: false, closeDome: false, matchedFlats: false, warm: false },
	})
	expect(plans.save(plan, 0, false).status).toBe('saved')

	const unused = () => {
		throw new Error('not used')
	}
	const device = (deviceId: string) => ({ device: { connectionId: id, deviceId } })
	const roles = Object.fromEntries((['GUIDE_CAMERA', 'FOCUSER', 'ROTATOR', 'GUIDE_OUTPUT', 'DOME', 'COVER', 'FLAT_PANEL', 'WEATHER'] as const).map((role) => [role, { status: 'notSelected' as const }]))
	const nights = new AstroWeatherNights()
	const service = new SequencerService(plans, runs, () => {}, {
		services: {
			devices: manager.devices,
			client: resolve,
			operations,
			captures,
			autoFocus: { admit: unused, interrupt: unused },
			targetCentering: { admit: unused, interrupt: unused },
			guiding: { admit: unused, admitStartGuiding: unused, admitStopGuiding: unused, summaryOf: () => undefined, clearTarget: unused, selectTarget: unused, rootOf: () => undefined },
			dithering: { prepare: unused },
			mounts,
			wheels,
			focusers: { admitMoveTo: unused },
			covers: { admitOpen: unused, admitClose: unused },
			domes: { admitShutter: unused, admitPark: unused, admitUnpark: unused },
			domeSlaving: { admit: unused, disable: unused, rootOf: () => undefined },
			focusCompensation: { admit: unused, disable: unused },
			cooling: { admitCool: unused, admitWarm: unused },
			matchedFlats: { admit: unused, planFor: unused, interrupt: unused },
			flip: { admit: unused, decision: () => undefined, cancel: unused },
			monitor: { monitor: () => undefined },
			limits: { stoppedAt: () => undefined, pastMeridianSeconds: () => undefined },
			frameMetrics: { samples: () => [] },
		},
		setup: (profileId) => ({ profileId, roles: { ...roles, MAIN_CAMERA: device(camera.id), MOUNT: device(mountId), FILTER_WHEEL: device(wheel.id) } as never }),
		night: (site, time) => nights.night({ observer: site, timeZone: site.timeZone, time }),
		safety: () => ({ arms: [], restoring: [] }),
		equipment: { resolvedEquipment: () => undefined, enclosureOf: () => undefined, domesCovering: () => [] },
		solverUsable: () => Promise.resolve(true),
		limits: { refusal: () => undefined },
	})
	disposables.push(service)

	const site = { name: 'Simulator', latitude: toDeg(latitude), longitude: toDeg(longitude), elevation: 0, timeZone: 'UTC' }
	const started = await service.start({ token: `token-${tokens++}`, planId: plan.id, expectedRevision: 1, profileId: 'profile', site, relations: {} })
	const { runId } = (await started.json()) as { runId: string }
	expect(started.status).toBe(202)
	await service.run(runId)!.ended.promise

	expect(service.run(runId)!.snapshot()).toMatchObject({
		state: 'completed',
		summary: {
			frames: 8,
			targets: [
				{ outcome: 'completed', frames: 4 },
				{ outcome: 'completed', frames: 4 },
			],
		},
	})
	expect(plans.progress(plan.id)).toHaveLength(8)
	expect(plans.progress(plan.id).every(({ acquired }) => acquired === 1)).toBeTrue()
	// Every saved file names its target, its filter, where the mount pointed, and its side of the pier.
	const files = readdirSync(directory, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
	expect(files).toHaveLength(8)
	const headers = await Promise.all(files.map(async (file) => new TextDecoder().decode((await Bun.file(file).bytes()).subarray(0, 2880 * 4))))
	const keyword = (header: string, name: string) => new RegExp(`^${name.padEnd(8)}= +'?([^'/]*?)'? *(/|$)`, 'm').exec(header.match(/.{80}/g)!.join('\n'))?.[1]?.trim()
	expect(headers.map((header) => keyword(header, 'OBJECT')).toSorted((a, b) => (a ?? '').localeCompare(b ?? ''))).toEqual(['West', 'West', 'West', 'West', 'Zenith', 'Zenith', 'Zenith', 'Zenith'])
	expect(new Set(headers.map((header) => keyword(header, 'FILTER')))).toEqual(new Set(filters))
	for (const header of headers) for (const name of ['RA', 'DEC', 'PIERSIDE']) expect(keyword(header, name)).toBeDefined()
	expect(operations.available(camera) && operations.available(mount) && operations.available(wheel)).toBeTrue()
})

// Auto Focus of every run of a calibration, snooping the wheel; exposureTime in seconds.
function calibrationFocus({ id, focuserId, wheelId }: Setup, exposureTime: number): FocusOffsetCalibrationRequestFocus {
	return {
		focuser: { connectionId: id, deviceId: focuserId },
		capture: { exposureTime, gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 512, height: 512, frameFormat: '' },
		snoop: { wheel: { connectionId: id, deviceId: wheelId } },
		detection: { detector: { ...DEFAULT_STAR_DETECTION_SETTINGS, maxStars: 20, maximumRadius: 32 }, acceptance: DEFAULT_STAR_ACCEPTANCE },
		fittingMode: 'HYPERBOLIC',
		initialOffsetSteps: 4,
		stepSize: 3000,
		reversed: false,
		rmsdThreshold: 0,
		settleDelay: 0,
		measureTimeout: 30,
		restoreOnStop: true,
	}
}

type FocusOffsetCalibrationRequestFocus = Omit<AutoFocusRequest, 'token' | 'focusFilter'>

// The calibration service over the services of a setup, with the events it published.
function calibrations({ manager, operations, wheels, autoFocus }: Setup) {
	const events: FocusOffsetCalibrationEvent[] = []
	const service = new FocusOffsetCalibrations(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		wheels,
		autoFocus,
		(event) => events.push(event),
	)
	return { service, events, summary: () => events.at(-1)?.session }
}

test('a focus offset calibration reserves the camera, the focuser, and the wheel, and a stop ends it releasing them', async () => {
	const context = await setup()
	const { id, cameraId, wheelId, wheels, operations, camera, focuser, wheel } = context
	const { service, summary } = calibrations(context)
	const request = { token: `token-${tokens++}`, autoFocus: calibrationFocus(context, 3), reference: 0, filters: [1, 2], rounds: 2, offsets: [0, 10, null] }

	expect(service.start(id, cameraId, { ...request, token: 'none', filters: [] }).status).toBe(422)
	expect(service.start(id, cameraId, { ...request, token: 'same', filters: [0] }).status).toBe(422)
	expect(service.start(id, cameraId, { ...request, token: 'nowheel', autoFocus: { ...request.autoFocus, snoop: undefined } }).status).toBe(422)

	const response = service.start(id, cameraId, request)
	expect(response.status).toBe(202)
	const { sessionId } = (await response.json()) as { sessionId: string }
	await waitUntil(() => summary()?.state === 'focusing')
	expect(summary()!.runs).toHaveLength(9)
	expect(wheel.position).toBe(0)
	expect(wheels.move(id, wheelId, { token: `token-${tokens++}`, slot: 3 }).status).toBe(409)
	expect(service.start(id, cameraId, { ...request, token: 'second' }).status).toBe(409)

	expect((await service.stop(sessionId)).status).toBe(204)
	expect(summary()).toMatchObject({ state: 'cancelled', current: undefined })
	expect(summary()!.runs.every((run) => run.state !== 'running' && run.state !== 'pending')).toBeTrue()
	expect([camera, focuser, wheel].every((device) => operations.available(device))).toBeTrue()
	expect((await service.stop(sessionId)).status).toBe(404)
})

test.skipIf(SKIP)(
	'a focus offset calibration measures the focus shift of a filter against the reference',
	async () => {
		const context = await setup()
		const { client, id, cameraId, operations, camera, focuser, wheel } = context
		const { service, summary } = calibrations(context)
		if (!(client instanceof ClientSimulator)) throw new Error('not a simulator')
		// The simulated wheel moves the best focus through its second filter by 3000 steps; its shifts persist, so they are
		// put back.
		const shift = (steps: number) => client.sendNumber({ device: wheel.name, name: 'SIMULATOR_FOCUS_SHIFT', elements: { FOCUS_SHIFT_1: 0, FOCUS_SHIFT_2: steps } })
		shift(3000)

		try {
			expect(service.start(id, cameraId, { token: `token-${tokens++}`, autoFocus: calibrationFocus(context, 0.2), reference: 0, filters: [1], rounds: 1, offsets: [] }).status).toBe(202)
			await waitUntil(() => summary()?.endedAt !== undefined, 600000)

			expect(summary()).toMatchObject({ state: 'completed' })
			expect(summary()!.runs.map((run) => run.state)).toEqual(['completed', 'completed', 'completed'])
			expect(Math.abs(summary()!.results[0].offset! - 3000)).toBeLessThan(1000)
			expect(wheel.position).toBe(0)
			expect([camera, focuser, wheel].every((device) => operations.available(device))).toBeTrue()
		} finally {
			shift(0)
		}
	},
	700000,
)
