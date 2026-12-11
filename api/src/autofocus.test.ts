import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { AutoFocusFittingMode } from 'nebulosa/src/observation/focus/autofocus'
import { type AutoFocusEvent, autoFocusExposureTime, type AutoFocusRequest, type AutoFocusSession, AutoFocusSessions, type AutoFocusSessionSummary } from './autofocus'
import { AutoFocusHistoryStore, type AutoFocusRunHeader } from './autofocushistory.store'
import { type CaptureFrameEvent, CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CaptureStartRequest } from './captures'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { managedEquipment } from './equipment.fixture'
import { ExternalToolsStore } from './externaltools'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { ImageStore } from './images'
import { type OperationEvent, OperationRegistry } from './operations'
import { DEFAULT_STAR_DETECTION_SETTINGS, DEFAULT_STAR_ACCEPTANCE, StarDetectionService } from './stars'
import { WheelCommands } from './wheels'

const SKIP = process.env.RUN_ALL_TESTS !== 'true'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-autofocus-test-'))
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

// Best focus of the simulated optics, in steps; the simulator defocuses relative to ±50000 steps, so the sampled
// steps are large.
const BEST_FOCUS = 50000

// Start position of every session, in steps.
const START = BEST_FOCUS + 1500

let tokens = 0

// An Auto Focus request around the start position, measuring the brightest stars of short subframes, with fields
// replaced.
function request(focuser: { connectionId: string; deviceId: string }, patch: Partial<AutoFocusRequest> = {}): AutoFocusRequest {
	return {
		token: `token-${tokens++}`,
		focuser,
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
		...patch,
	}
}

// A request whose exposures last long enough to act during one.
function slow(focuser: { connectionId: string; deviceId: string }) {
	const body = request(focuser)
	return { ...body, capture: { ...body.capture, exposureTime: 3 } }
}

// A small preview-only capture request.
function captureRequest(patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
	return { token: Bun.randomUUIDv7(), exposureMode: 'single', count: 1, delay: 0, exposureTime: 0.05, frameType: 'LIGHT', gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 32, height: 32, frameFormat: '', output: { mode: 'preview-only', format: 'FITS' }, ...patch }
}

async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operationEvents: OperationEvent[] = []
	const operations = new OperationRegistry(manager.devices, (event) => operationEvents.push(event))
	disposables.push(operations)
	const images = new ImageStore()
	const stars = new StarDetectionService(images, () => {})
	const capturesDir = mkdtempSync(join(root, 'captures-'))
	const frameEvents: CaptureFrameEvent[] = []
	const frames = new CaptureFrameRegistry(images, (event) => frameEvents.push(event), { database: AppDatabase.memory() })
	disposables.push(frames)
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frames,
		() => {},
		capturesDir,
	)
	disposables.push(captures)
	const focusers = new FocuserCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const wheels = new WheelCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, focusers)
	disposables.push(wheels)
	const events: Extract<AutoFocusEvent, { type: 'autofocus:updated' }>[] = []
	const runs: AutoFocusRunHeader[] = []
	const auxiliaryDir = mkdtempSync(join(root, 'auxiliary-'))
	const database = AppDatabase.memory()
	const equipment = managedEquipment(manager, database)
	const history = new AutoFocusHistoryStore(database)
	const autoFocus = new AutoFocusSessions(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		captures.capturer,
		focusers.mover,
		wheels.changer,
		images,
		frames,
		stars,
		(event) => (event.type === 'autofocus:updated' ? events.push(event) : runs.push(event.run)),
		auxiliaryDir,
		{ store: history, equipment },
	)

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const focuserId = devices.find((device) => device.type === 'focuser')!.id
	manager.devices.switch(client, cameraId, true)
	manager.devices.switch(client, focuserId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && focuser.connected && focuser.canAbsoluteMove && operations.available(camera) && operations.available(focuser))

	expect(await focusers.mover.moveTo(operations.coordinator, focuser, START)).toEqual({ ok: true, value: undefined })

	// Latest published summary.
	const summary = () => events.at(-1)?.session
	const ended = () => summary()?.endedAt !== undefined
	// Complete record of a session.
	const session = async (sessionId: string) => (await autoFocus.session(sessionId).json()) as AutoFocusSession
	// Whether the camera and the focuser are free for a new operation.
	const released = () => operations.available(camera) && operations.available(focuser)

	return { manager, client, id, operations, operationEvents, images, frames, frameEvents, captures, capturesDir, autoFocus, auxiliaryDir, wheels, focusers, events, runs, history, equipment, camera, cameraId, focuser, focuserDevice: { connectionId: id, deviceId: focuserId }, summary, ended, session, released }
}

// Starts a session and returns its ids.
async function start(autoFocus: AutoFocusSessions, connectionId: string, cameraId: string, body: AutoFocusRequest) {
	const response = autoFocus.start(connectionId, cameraId, body)
	expect(response.status).toBe(202)
	return (await response.json()) as { sessionId: string; operationId: string }
}

describe('fitting modes', () => {
	const series: Record<AutoFocusFittingMode, readonly string[]> = {
		HYPERBOLIC: ['hyperbolic'],
		PARABOLIC: ['parabolic'],
		TRENDLINES: ['trendLeft', 'trendRight'],
		TREND_HYPERBOLIC: ['trendLeft', 'trendRight', 'hyperbolic'],
		TREND_PARABOLIC: ['trendLeft', 'trendRight', 'parabolic'],
	}

	test.skipIf(SKIP).each(Object.keys(series) as AutoFocusFittingMode[])('%s finds the best focus of the simulated optics, verifies it there, and saves nothing', async (fittingMode) => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, ended, summary, session, operationEvents, capturesDir, auxiliaryDir, images, frames, released } = await setup()
		const { sessionId, operationId } = await start(autoFocus, id, cameraId, request(focuserDevice, { fittingMode }))
		await waitUntil(ended, 120000)

		const final = summary()!
		expect(final).toMatchObject({ sessionId, operationId, state: 'completed', initialPosition: START, verification: 'measured' })
		// Within one and a half steps: the trend lines intersect less precisely than the curves place their vertex.
		expect(Math.abs(final.estimatedPosition! - BEST_FOCUS)).toBeLessThanOrEqual(4500)
		expect(final.finalPosition).toBe(final.estimatedPosition)
		expect(focuser.position.value).toBe(final.finalPosition!)
		expect(final.verifiedHfd).toBeGreaterThan(0)

		const record = await session(sessionId)
		expect(record.measurements).toHaveLength(final.measurementCount)
		expect(record.measurements.map((measurement) => measurement.capture)).toEqual(record.measurements.map((_, i) => i + 1))
		expect(record.measurements.every((measurement) => measurement.observedPosition === measurement.requestedPosition && measurement.hfd! > 0)).toBeTrue()
		expect(record.curve!.fittingMode).toBe(fittingMode)
		expect(record.curve!.series.map((curve) => curve.kind as string)).toEqual([...series[fittingMode]])

		// The verification is the latest frame of the camera in the registry and the only one open; the sampled frames
		// were closed as each newer one replaced them, and none is among the saved frames.
		const page = await frames.recent(id, cameraId)
		expect(page.latest).toMatchObject({ frameId: `${sessionId}:${final.measurementCount + 1}`, origin: 'autofocus', sessionId, generation: final.measurementCount + 1, imageId: final.verificationImageId, frameType: 'LIGHT', width: 512, height: 512, availability: 'memory' })
		expect(page.latest!.file).toBeUndefined()
		expect(page.frames).toEqual([])
		expect(images.name(final.verificationImageId!)).toBeDefined()
		expect(record.measurements.every((measurement) => images.name(measurement.imageId!) === undefined)).toBeTrue()

		expect(operationEvents.findLast((event) => event.operation.operationId === operationId)!.operation).toMatchObject({ kind: 'focuser.autofocus', state: 'succeeded', devices: [{ connectionId: id, deviceId: cameraId }, focuserDevice] })
		expect(readdirSync(capturesDir)).toEqual([])
		expect(readdirSync(auxiliaryDir)).toEqual([])
		expect(released()).toBeTrue()
	})
})

describe('sessions', () => {
	test.skipIf(SKIP)('a curve the runner rejects fails, keeps its measurements, places no best focus, and restores the start', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, ended, summary, session, released } = await setup()
		// No fitted curve is that close to its samples, so every curve is rejected.
		const { sessionId } = await start(autoFocus, id, cameraId, request(focuserDevice, { rmsdThreshold: 1e-12 }))
		await waitUntil(ended, 120000)

		expect(summary()).toMatchObject({ state: 'failed', reason: 'commandFailed', failure: 'curveRejected', restored: true, verification: 'skipped' })
		expect(summary()!.estimatedPosition).toBeUndefined()
		expect(summary()!.finalPosition).toBeUndefined()
		expect((await session(sessionId)).measurements.length).toBeGreaterThan(0)
		expect(focuser.position.value).toBe(START)
		expect(released()).toBeTrue()
	})

	test('a sweep beyond the travel of the focuser fails before moving it, naming the position and the travel', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, ended, summary, released } = await setup()
		const { min, max } = focuser.position
		await start(autoFocus, id, cameraId, request(focuserDevice, { stepSize: 30000 }))
		await waitUntil(ended)

		expect(summary()).toMatchObject({ state: 'failed', reason: 'unexpectedState', failure: 'outOfRange', restored: true, measurementCount: 0 })
		expect(summary()!.error).toBe(`the sweep would move ${focuser.name} to ${START + 4 * 30000} steps, outside its travel of ${min} to ${max} steps`)
		expect(focuser.position.value).toBe(START)
		expect(released()).toBeTrue()
	})

	test('every frame snoops the focuser of the session with the mount, filter wheel and rotator of the request', async () => {
		const { manager, client, id, cameraId, autoFocus, camera, focuser, focuserDevice, summary, ended } = await setup()
		const snoop = spyOn(manager.devices.cameras, 'snoop')
		const devices = manager.devices.list(client)
		const device = (type: string) => devices.find((device) => device.type === type)!
		const { sessionId } = await start(autoFocus, id, cameraId, request(focuserDevice, { snoop: { mount: { connectionId: id, deviceId: device('mount').id }, wheel: { connectionId: id, deviceId: device('wheel').id }, rotator: { connectionId: id, deviceId: device('rotator').id } } }))
		await waitUntil(() => summary()?.state === 'measuring')
		await autoFocus.stop(sessionId)
		await waitUntil(ended)

		const [mount, wheel, rotator] = (['mount', 'wheel', 'rotator'] as const).map((type) => manager.devices.get(client, device(type).id))
		expect(snoop).toHaveBeenCalledWith(camera, mount, focuser, wheel, rotator)
		snoop.mockRestore()
	})

	test('a stop during an exposure cancels the session where it stands and releases both devices', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, ended, summary, events, released } = await setup()
		const { sessionId } = await start(autoFocus, id, cameraId, slow(focuserDevice))
		await waitUntil(() => summary()?.state === 'exposing')
		const position = focuser.position.value

		expect((await autoFocus.stop(sessionId)).status).toBe(204)
		await waitUntil(ended)

		expect(events.some((event) => event.session.state === 'stopping')).toBeTrue()
		expect(summary()).toMatchObject({ state: 'cancelled', verification: 'skipped' })
		expect(focuser.position.value).toBe(position)
		expect(released()).toBeTrue()
		expect((await autoFocus.stop(sessionId)).status).toBe(404)
	})

	test('a stop of a session that restores on stop moves the focuser back to the start position', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, ended, summary, events, released } = await setup()
		const { sessionId } = await start(autoFocus, id, cameraId, { ...slow(focuserDevice), restoreOnStop: true })
		await waitUntil(() => summary()?.state === 'exposing' && summary()?.exposure !== undefined)
		expect(focuser.position.value).not.toBe(START)

		expect((await autoFocus.stop(sessionId)).status).toBe(204)
		await waitUntil(ended)

		expect(events.some((event) => event.session.state === 'restoring')).toBeTrue()
		expect(summary()).toMatchObject({ state: 'cancelled', restored: true, initialPosition: START })
		expect(summary()!.exposure).toBeUndefined()
		expect(focuser.position.value).toBe(START)
		expect(released()).toBeTrue()
	})

	test.skipIf(SKIP)('the progress of the frame being exposed is published and cleared once it is measured', async () => {
		const { id, cameraId, autoFocus, focuserDevice, ended, events } = await setup()
		const body = request(focuserDevice, { initialOffsetSteps: 1 })
		await start(autoFocus, id, cameraId, { ...body, capture: { ...body.capture, exposureTime: 1 } })
		await waitUntil(ended, 120000)

		const reported = events.flatMap((event) => (event.session.exposure ? [{ state: event.session.state, ...event.session.exposure }] : []))
		expect(reported.length).toBeGreaterThan(0)
		expect(reported.every((progress) => (progress.state === 'exposing' || progress.state === 'verifying') && progress.progress >= 0 && progress.progress <= 100)).toBeTrue()
		expect(reported.some((progress) => progress.state === 'verifying')).toBeTrue()
		expect(events.filter((event) => event.session.state === 'measuring').every((event) => event.session.exposure === undefined)).toBeTrue()
	})

	test('a stop of the focuser from Equipment Control cancels the session holding it', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, operations, ended, summary, released } = await setup()
		await start(autoFocus, id, cameraId, slow(focuserDevice))
		await waitUntil(() => summary()?.state === 'exposing')

		await operations.coordinator.cancelByDevice(resourceKey(focuser))
		await waitUntil(ended)

		expect(summary()!.state).toBe('cancelled')
		expect(released()).toBeTrue()
	})

	test('every frame becomes the latest frame of its camera, and a later capture replaces it', async () => {
		const { id, cameraId, autoFocus, captures, frames, frameEvents, images, focuserDevice, ended, session } = await setup()
		const { sessionId } = await start(autoFocus, id, cameraId, request(focuserDevice, { initialOffsetSteps: 1 }))
		await waitUntil(ended, 120000)

		// Each sampled frame was published as the latest frame of the camera, holding the document it was measured on.
		const { measurements } = await session(sessionId)
		const published = frameEvents.flatMap((event) => (event.type === 'captureFrame:updated' && event.source.latestFrameId === event.frame.frameId && event.frame.availability === 'memory' ? [event.frame] : []))
		for (const measurement of measurements) expect(published.find((frame) => frame.frameId === `${sessionId}:${measurement.capture}`)).toMatchObject({ origin: 'autofocus', imageId: measurement.imageId })
		expect(published.every((frame) => frame.file === undefined)).toBeTrue()
		const latest = (await frames.recent(id, cameraId)).latest!
		expect(latest.origin).toBe('autofocus')

		// A capture after the session becomes the latest frame of the same camera and closes the Auto Focus one.
		expect(captures.start(id, cameraId, captureRequest()).status).toBe(202)
		await waitUntil(() => frameEvents.some((event) => event.type === 'captureFrame:updated' && event.frame.origin === 'capture' && event.source.latestFrameId === event.frame.frameId))
		const page = await frames.recent(id, cameraId)
		expect(page.latest!.origin).toBe('capture')
		expect(page.latest!.sequence).toBeGreaterThan(latest.sequence)
		expect(page.frames).toEqual([])
		expect(images.name(latest.imageId!)).toBeUndefined()
	})

	test('a camera capture cannot start while a session holds the camera, and a session cannot start on a capturing camera', async () => {
		const { id, cameraId, autoFocus, captures, focuserDevice, ended, summary } = await setup()
		const { sessionId } = await start(autoFocus, id, cameraId, slow(focuserDevice))
		await waitUntil(() => summary()?.state === 'exposing')

		expect(captures.start(id, cameraId, captureRequest()).status).toBe(409)

		await autoFocus.stop(sessionId)
		await waitUntil(ended)

		const capture = captures.admit(id, cameraId, captureRequest({ exposureMode: 'loop', exposureTime: 0.5 }))
		if (!capture.ok) throw new Error(capture.error)
		const busy = autoFocus.start(id, cameraId, request(focuserDevice))
		expect(busy.status).toBe(409)
		expect(await busy.json()).toMatchObject({ code: 'busy' })
		await captures.abortSession(capture.sessionId)
	})

	test('a session cannot start on a focuser another operation holds', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, operations, events } = await setup()
		const hold = operations.coordinator.start(
			'hold',
			[{ key: resourceKey(focuser), device: focuser }],
			(context) =>
				new Promise<OperationResult<void>>((resolve) => {
					context.signal.addEventListener('abort', () => resolve(failedOperationResult('aborted')), { once: true })
				}),
		)

		expect(autoFocus.start(id, cameraId, request(focuserDevice)).status).toBe(409)
		expect(events).toEqual([])
		await hold.cancel()
	})

	test('a repeated token answers the session it started instead of starting another', async () => {
		const { id, cameraId, autoFocus, focuserDevice, ended, summary } = await setup()
		const body = slow(focuserDevice)
		const first = await start(autoFocus, id, cameraId, body)
		const second = await start(autoFocus, id, cameraId, body)

		expect(second).toEqual(first)
		expect(autoFocus.snapshot().sessions).toHaveLength(1)
		await autoFocus.stop(first.sessionId)
		await waitUntil(ended)
		expect(summary()!.state).toBe('cancelled')
	})

	test('a repeated token answers the same session, and summaries count their revisions', async () => {
		const { id, cameraId, autoFocus, focuserDevice, ended, summary, events } = await setup()
		const body = slow(focuserDevice)
		const [first, second] = [autoFocus.start(id, cameraId, body), autoFocus.start(id, cameraId, body)]

		expect([first.status, second.status]).toEqual([202, 202])
		const started = (await first.json()) as { sessionId: string }
		expect(await second.json()).toEqual(started as never)
		await autoFocus.stop(started.sessionId)
		await waitUntil(ended)

		const revisions = events.map((event) => event.session.revision)
		expect(revisions).toEqual(revisions.toSorted((a, b) => a - b))
		expect(summary()!.revision).toBe(revisions.at(-1)!)
	})

	test('the snapshot lists the latest session of the camera without its measurements, and an unknown session is 404', async () => {
		const { id, cameraId, autoFocus, focuserDevice, ended } = await setup()
		const { sessionId } = await start(autoFocus, id, cameraId, slow(focuserDevice))

		const listed: readonly AutoFocusSessionSummary[] = autoFocus.snapshot().sessions
		expect(listed.map((session) => session.sessionId)).toEqual([sessionId])
		expect('measurements' in listed[0]).toBeFalse()
		expect(autoFocus.session('unknown').status).toBe(404)

		await autoFocus.stop(sessionId)
		await waitUntil(ended)
	})
})

describe('composition', () => {
	// Reserves the camera and the focuser of a setup for a caller composing tools, released after the test.
	test('a session holds its snooped wheel, focuses through a focus filter, and a stop that restores returns to the filter in place', async () => {
		const { manager, client, id, cameraId, autoFocus, focuserDevice, focuser, focusers, operations, wheels, summary, ended } = await setup()
		const wheelId = manager.devices.list(client).find((device) => device.type === 'wheel')!.id
		manager.devices.switch(client, wheelId, true)
		const wheel = manager.devices.device(client, 'wheel', wheelId)!
		await waitUntil(() => wheel.connected && wheel.count > 1 && operations.available(wheel))
		const placed = wheels.admitMove(id, wheelId, { token: 'place', slot: 1 })
		if (!placed.ok) throw new Error(placed.error)
		await placed.admission.finished
		const offsets = [0, 300, null]

		expect(autoFocus.start(id, cameraId, request(focuserDevice, { snoop: { wheel: { connectionId: id, deviceId: wheelId } }, focusFilter: { slot: 2, offsets } })).status).toBe(422)
		expect(autoFocus.start(id, cameraId, request(focuserDevice, { focusFilter: { slot: 0, offsets } })).status).toBe(422)
		const { sessionId } = await start(autoFocus, id, cameraId, { ...slow(focuserDevice), snoop: { wheel: { connectionId: id, deviceId: wheelId } }, focusFilter: { slot: 0, offsets }, restoreOnStop: true })
		await waitUntil(() => summary()?.state === 'exposing')

		expect(wheel.position).toBe(0)
		expect(summary()).toMatchObject({ wheel: { connectionId: id, deviceId: wheelId }, filter: { slot: 0 }, returnFilter: { slot: 1 }, initialPosition: START - 300 })
		expect(wheels.admitMove(id, wheelId, { token: 'manual', slot: 3 })).toMatchObject({ ok: false, code: 'busy' })

		await autoFocus.stop(sessionId)
		await waitUntil(ended)
		expect(summary()).toMatchObject({ state: 'cancelled', restored: true, returnFilter: { slot: 1, returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(START)
		expect(operations.available(wheel)).toBeTrue()
	})

	test('a stop after the wheel reached the focus filter and before its focus offset returns the focus to where it was', async () => {
		const { manager, client, id, cameraId, autoFocus, focuserDevice, focuser, focusers, operations, wheels, summary, ended } = await setup()
		const wheelId = manager.devices.list(client).find((device) => device.type === 'wheel')!.id
		manager.devices.switch(client, wheelId, true)
		const wheel = manager.devices.device(client, 'wheel', wheelId)!
		await waitUntil(() => wheel.connected && wheel.count > 1 && operations.available(wheel))
		const placed = wheels.admitMove(id, wheelId, { token: 'place', slot: 1 })
		if (!placed.ok) throw new Error(placed.error)
		await placed.admission.finished
		const moveTo = focusers.mover.moveTo
		// The stop lands once the wheel stands at the focus filter, just before the focus offset moves the focuser.
		const spy = spyOn(focusers.mover, 'moveTo').mockImplementation((scope, device, position, options) => {
			if (position === START - 300) void autoFocus.stop(summary()!.sessionId)
			return moveTo(scope, device, position, options)
		})

		await start(autoFocus, id, cameraId, { ...slow(focuserDevice), snoop: { wheel: { connectionId: id, deviceId: wheelId } }, focusFilter: { slot: 0, offsets: [0, 300, null] }, restoreOnStop: true })
		await waitUntil(ended)
		spy.mockRestore()

		expect(summary()).toMatchObject({ state: 'cancelled', returnFilter: { slot: 1, returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(START)
	})

	function reserve(operations: OperationRegistry, ...devices: readonly Device[]) {
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			devices.map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		return { reservation: reserved.reservation }
	}

	test('a session admitted under a reservation runs and restores inside it, while manual operations stay refused', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focuser, camera, operations, summary } = await setup()
		const invocation = reserve(operations, camera, focuser)
		const body = { ...slow(focuserDevice), restoreOnStop: true }

		expect(autoFocus.start(id, cameraId, request(focuserDevice)).status).toBe(409)
		const admitted = autoFocus.admit(id, cameraId, body, invocation)
		if (!admitted.ok) throw new Error(admitted.error)
		await waitUntil(() => summary()?.state === 'exposing' && summary()?.exposure !== undefined)
		expect(focuser.position.value).not.toBe(START)

		expect(await autoFocus.interrupt(admitted.sessionId)).toBeTrue()
		expect(await admitted.ended).toMatchObject({ sessionId: admitted.sessionId, state: 'cancelled', restored: true })
		expect(focuser.position.value).toBe(START)
		expect(operations.arbiter.availability(resourceKey(camera))).toBe('reserved')
		expect(operations.arbiter.availability(resourceKey(focuser))).toBe('reserved')
		expect(await autoFocus.interrupt(admitted.sessionId)).toBeFalse()
	})

	test('a caller draining its reservation puts back the focus and the filter in place before the drain resolves', async () => {
		const { manager, client, id, cameraId, autoFocus, focuserDevice, focuser, focusers, camera, operations, wheels, summary } = await setup()
		const wheelId = manager.devices.list(client).find((device) => device.type === 'wheel')!.id
		manager.devices.switch(client, wheelId, true)
		const wheel = manager.devices.device(client, 'wheel', wheelId)!
		await waitUntil(() => wheel.connected && wheel.count > 1 && operations.available(wheel))
		const placed = wheels.admitMove(id, wheelId, { token: 'place', slot: 1 })
		if (!placed.ok) throw new Error(placed.error)
		await placed.admission.finished
		const invocation = reserve(operations, camera, focuser, wheel)

		const admitted = autoFocus.admit(id, cameraId, { ...slow(focuserDevice), snoop: { wheel: { connectionId: id, deviceId: wheelId } }, focusFilter: { slot: 0, offsets: [0, 300, null] }, restoreOnStop: true }, invocation)
		if (!admitted.ok) throw new Error(admitted.error)
		await waitUntil(() => summary()?.state === 'exposing')
		expect(wheel.position).toBe(0)

		await operations.coordinator.drainByReservationOwner(invocation.reservation.token.owner)
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(START)
		expect(await admitted.ended).toMatchObject({ state: 'cancelled', restored: true, returnFilter: { slot: 1, returned: true } })
		// The reservation stays open to the caller's next step.
		const moved = wheels.admitMove(id, wheelId, { token: 'next', slot: 2 }, invocation)
		if (!moved.ok) throw new Error(moved.error)
		expect((await moved.admission.finished).state).toBe('succeeded')
	})

	test('a repeated token answers the session it started after a newer session of the camera replaced it', async () => {
		const { id, cameraId, autoFocus, focuserDevice, summary } = await setup()
		const first = slow(focuserDevice)

		const a = autoFocus.admit(id, cameraId, first)
		if (!a.ok) throw new Error(a.error)
		await autoFocus.interrupt(a.sessionId)
		await a.ended

		const b = autoFocus.admit(id, cameraId, slow(focuserDevice))
		if (!b.ok) throw new Error(b.error)
		expect(autoFocus.admit(id, cameraId, first)).toMatchObject({ ok: true, sessionId: a.sessionId, operationId: a.operationId, repeated: true })
		expect(autoFocus.start(id, cameraId, first).status).toBe(202)
		expect(summary()?.sessionId).toBe(b.sessionId)

		await autoFocus.interrupt(b.sessionId)
		expect(await b.ended).toMatchObject({ state: 'cancelled' })
	})

	test.skipIf(SKIP)(
		'a session admitted under a reservation finds the best focus without a busy refusal of its own devices',
		async () => {
			const { id, cameraId, autoFocus, focuserDevice, focuser, camera, operations } = await setup()
			const invocation = reserve(operations, camera, focuser)

			const admitted = autoFocus.admit(id, cameraId, request(focuserDevice), invocation)
			if (!admitted.ok) throw new Error(admitted.error)
			const ended = await admitted.ended
			expect(ended).toMatchObject({ state: 'completed', verification: 'measured' })
			expect(Math.abs(ended.estimatedPosition! - BEST_FOCUS)).toBeLessThanOrEqual(4500)
		},
		120000,
	)
})

describe('history', () => {
	test('a failed session is saved in the history by the equipment of its focuser, and a stopped one is not', async () => {
		const { id, cameraId, autoFocus, focuserDevice, ended, summary, runs, history, equipment } = await setup()
		const focuserId = equipment.resolvedEquipment(focuserDevice)!
		const failed = await start(autoFocus, id, cameraId, request(focuserDevice, { stepSize: 30000, startAtLastFocus: true }))
		await waitUntil(ended)

		expect(summary()).toMatchObject({ state: 'failed', lastFocus: { status: 'none' } })
		expect(runs).toHaveLength(1)
		expect(runs[0]).toMatchObject({ runId: failed.sessionId, focuserId, cameraId: equipment.resolvedEquipment({ connectionId: id, deviceId: cameraId }), state: 'failed', fittingMode: 'HYPERBOLIC', stepSize: 30000, excluded: false })
		expect(runs[0].error).toContain('outside its travel')
		expect(history.list(focuserId, { limit: 10 })).toEqual(runs)
		expect((await autoFocus.history(focuserId, undefined, undefined).json()) as unknown).toEqual({ runs })

		const stopped = await start(autoFocus, id, cameraId, slow(focuserDevice))
		await waitUntil(() => summary()?.sessionId === stopped.sessionId && summary()?.state === 'exposing')
		await autoFocus.stop(stopped.sessionId)
		await waitUntil(ended)
		expect(history.list(focuserId, { limit: 10 })).toHaveLength(1)

		const excluded = autoFocus.exclude(failed.sessionId, { excluded: true })
		expect(await excluded.json()).toMatchObject({ runId: failed.sessionId, excluded: true })
		expect(runs.at(-1)).toMatchObject({ runId: failed.sessionId, excluded: true })
		expect(autoFocus.exclude('missing', { excluded: true }).status).toBe(404)
	})

	test.skipIf(SKIP)(
		'a completed session records the temperature of its thermometer, and one starting at the last focus moves there corrected by the coefficient',
		async () => {
			const { id, cameraId, autoFocus, focuserDevice, focusers, operations, focuser, ended, summary, runs } = await setup()
			const temperatureSource = { type: 'focuser' as const, ...focuserDevice }
			await start(autoFocus, id, cameraId, request(focuserDevice, { temperatureSource }))
			await waitUntil(ended, 120000)

			const first = summary()!
			expect(first).toMatchObject({ state: 'completed', temperatureSource: 'focuser' })
			expect(first.temperature).toBeNumber()
			expect(runs[0]).toMatchObject({ runId: first.sessionId, state: 'completed', bestPosition: first.estimatedPosition, temperatureSource: 'focuser' })
			expect(runs[0].temperature).toBeCloseTo(first.temperature!, 6)

			expect(await focusers.mover.moveTo(operations.coordinator, focuser, START + 3000)).toEqual({ ok: true, value: undefined })
			const second = await start(autoFocus, id, cameraId, request(focuserDevice, { temperatureSource, startAtLastFocus: true, coefficient: -200 }))
			await waitUntil(() => summary()?.sessionId === second.sessionId && summary()?.endedAt !== undefined, 120000)

			const lastFocus = summary()!.lastFocus
			expect(lastFocus).toMatchObject({ status: 'moved', runId: first.sessionId })
			if (lastFocus?.status !== 'moved') throw new Error('not moved')
			expect(lastFocus.position).toBe(runs[0].bestPosition! + lastFocus.correction)
			// The probe of the simulated focuser swings 4 °C about its mean.
			expect(Math.abs(lastFocus.correction)).toBeLessThanOrEqual(200 * 8)
			expect(summary()!.initialPosition).toBe(lastFocus.position)
		},
		300000,
	)

	test('a last focus whose compensated move leaves the travel starts where the focuser stands', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focusers, focuser, ended, summary, history, equipment } = await setup()
		const focuserId = equipment.resolvedEquipment(focuserDevice)!
		history.insert({ runId: 'last', endedAt: 1, focuserId, focuserName: 'Focuser', cameraName: 'Camera', state: 'completed', bestPosition: START + 3000, fittingMode: 'HYPERBOLIC', stepSize: 3000, excluded: false, samples: [] })
		// The plain position is inside the travel, the backlash compensated plan is not.
		const reachable = spyOn(focusers, 'reachable').mockImplementation((device, position) => (position === START + 3000 ? 'outside its travel' : undefined))

		const { sessionId } = await start(autoFocus, id, cameraId, { ...slow(focuserDevice), startAtLastFocus: true })
		await waitUntil(() => summary()?.lastFocus !== undefined)
		reachable.mockRestore()
		expect(summary()?.lastFocus).toEqual({ status: 'outOfRange', runId: 'last', position: START + 3000 })
		await autoFocus.stop(sessionId)
		await waitUntil(ended)
		expect(focusers.mover.position(focuser)).not.toBe(START + 3000)
	})

	test('a stop during the move to the last focus that restores on stop leaves the focuser at the last focus', async () => {
		const { id, cameraId, autoFocus, focuserDevice, focusers, focuser, ended, summary, history, equipment } = await setup()
		const focuserId = equipment.resolvedEquipment(focuserDevice)!
		history.insert({ runId: 'last', endedAt: 1, focuserId, focuserName: 'Focuser', cameraName: 'Camera', state: 'completed', bestPosition: START + 3000, fittingMode: 'HYPERBOLIC', stepSize: 3000, excluded: false, samples: [] })
		const moveTo = focusers.mover.moveTo
		let stopped = false
		// The first move to the last focus is stopped before it starts.
		const spy = spyOn(focusers.mover, 'moveTo').mockImplementation((scope, device, position, options) => {
			if (position === START + 3000 && !stopped) {
				stopped = true
				void autoFocus.stop(summary()!.sessionId)
			}
			return moveTo(scope, device, position, options)
		})

		await start(autoFocus, id, cameraId, { ...slow(focuserDevice), startAtLastFocus: true, restoreOnStop: true })
		await waitUntil(ended)
		spy.mockRestore()

		expect(stopped).toBeTrue()
		expect(summary()).toMatchObject({ state: 'cancelled', initialPosition: START + 3000, restored: true })
		expect(focusers.mover.position(focuser)).toBe(START + 3000)
	})
})

test('the exposure of the filter a session focuses through is taken while the wheel still names its slot so', () => {
	const request = { capture: { exposureTime: 2 } as AutoFocusRequest['capture'], exposures: [{ slot: 1, name: ' ha ', exposure: 30 }] }
	const wheel = { names: ['L', 'Ha', 'OIII'], position: 1 }
	expect(autoFocusExposureTime(request, wheel)).toBe(30)
	expect(autoFocusExposureTime(request, { ...wheel, position: 0 })).toBe(2)
	expect(autoFocusExposureTime({ ...request, focusFilter: { slot: 1, offsets: [] } }, { ...wheel, position: 0 })).toBe(30)
	expect(autoFocusExposureTime(request, { ...wheel, names: ['L', 'H-alpha'] })).toBe(2)
	expect(autoFocusExposureTime(request, undefined)).toBe(2)
})
