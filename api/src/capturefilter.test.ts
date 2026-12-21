import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { type CaptureFilterProgress, CaptureFilters } from './capturefilter'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CaptureEvent, type CaptureFrameSink, type CaptureStartRequest } from './captures'
import { ConnectionManager } from './connection'
import { CaptureDarkFilters } from './darkfilter'
import { AppDatabase } from './database'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { slotName } from './focusoffsets'
import { ImageStore } from './images'
import { OperationRegistry } from './operations'
import { WheelCommands } from './wheels'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-capturefilter-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

async function waitUntil(condition: () => boolean, timeout = 15000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(10)
	}
}

// Slot the tests choose as the filter of the capture, and its focus offset from the filter in place, in steps.
const FILTER = 2
const OFFSET = 40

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
	const focusers = new FocuserCommands(manager.devices, resolve, operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const wheels = new WheelCommands(manager.devices, resolve, operations, focusers)
	disposables.push(wheels)
	const darkFilters = new CaptureDarkFilters(manager.devices, resolve, operations, wheels.commander)
	const filters = new CaptureFilters(manager.devices, resolve, operations, wheels.changer)
	const events: CaptureEvent[] = []
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frames, (event) => events.push(event), mkdtempSync(join(root, 'default-')), undefined, darkFilters, undefined, filters)
	disposables.push(captures)

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const wheelId = devices.find((device) => device.type === 'wheel')!.id
	const focuserId = devices.find((device) => device.type === 'focuser')!.id
	for (const deviceId of [cameraId, wheelId, focuserId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > FILTER && focuser.connected && operations.available(camera) && operations.available(wheel) && operations.available(focuser))
	if (wheel.position !== 0) expect(await wheels.commander.moveTo(operations.coordinator, wheel, 0)).toMatchObject({ ok: true })

	const sessions = () => events.filter((event): event is Extract<CaptureEvent, { type: 'capture:updated' }> => event.type === 'capture:updated').map((event) => event.session)
	const session = () => sessions().at(-1)
	// Successive states of the filter of the latest session, without repeats.
	const states = () =>
		sessions()
			.map((session) => session.filter?.state)
			.filter((state, index, all): state is CaptureFilterProgress['state'] => state !== undefined && state !== all[index - 1])

	// Filter of the requests: the slot by the name the wheel reports, with the focus offsets of the filter in place and of it.
	const filter = { wheel: { connectionId: id, deviceId: wheelId }, slot: FILTER, name: slotName(wheel, FILTER), focus: { focuser: { connectionId: id, deviceId: focuserId }, offsets: [0, null, OFFSET] } }

	// A light capture request of small, short subframes through the filter, with fields replaced.
	function request(patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
		return {
			token: Bun.randomUUIDv7(),
			exposureMode: 'fixed',
			count: 3,
			delay: 0,
			exposureTime: 0.05,
			frameType: 'LIGHT',
			gain: 0,
			offset: 0,
			binX: 1,
			binY: 1,
			subframe: true,
			x: 0,
			y: 0,
			width: 32,
			height: 32,
			frameFormat: '',
			output: { mode: 'preview-only', format: 'FITS' },
			filter,
			...patch,
		}
	}

	// Admits a capture, failing the test when refused.
	function admit(capture: CaptureStartRequest) {
		const admission = captures.admit(id, cameraId, capture)
		if (!admission.ok) throw new Error(admission.error)
		return admission
	}

	return { manager, client, id, operations, wheels, focusers, captures, camera, cameraId, wheel, wheelId, focuser, focuserId, filter, session, states, request, admit }
}

test('a capture changes to its filter with the focus offset before its first frame, keeps the wheel, and leaves the filter in place', async () => {
	const { operations, focusers, camera, wheel, focuser, session, states, request, admit } = await setup()
	const focused = focusers.mover.position(focuser)
	// Where the wheel and the focuser stood each time an exposure ran, and what was free meanwhile.
	const exposed: { readonly slot: number; readonly focus: number }[] = []
	let wheelFree = false
	let focuserFree = false
	const steps = new Set<string>()
	const watch = setInterval(() => {
		const current = session()
		if (current?.filter?.step) steps.add(current.filter.step)
		if (current?.phase !== 'exposing') return
		exposed.push({ slot: wheel.position, focus: focusers.mover.position(focuser) })
		wheelFree ||= operations.available(wheel)
		focuserFree ||= operations.available(focuser)
	}, 5)

	const ended = await admit(request()).ended
	clearInterval(watch)

	expect(ended).toMatchObject({ phase: 'completed', captured: 3, filter: { slot: FILTER, name: slotName(wheel, FILTER), state: 'inPlace' } })
	expect(states()).toEqual(['pending', 'changing', 'inPlace'])
	expect(steps).toContain(`Changing to ${slotName(wheel, FILTER)}`)
	expect(exposed.length).toBeGreaterThan(0)
	expect(exposed.every(({ slot, focus }) => slot === FILTER && focus === focused + OFFSET)).toBeTrue()
	// The wheel is held for the frames; the focuser only until the change stood, so what keeps the focus can move it.
	expect(wheelFree).toBeFalse()
	expect(focuserFree).toBeTrue()
	expect(wheel.position).toBe(FILTER)
	expect(focusers.mover.position(focuser)).toBe(focused + OFFSET)
	for (const device of [camera, wheel, focuser]) expect(operations.available(device)).toBeTrue()
})

test('a wheel already at the filter is not moved, and neither is the focuser', async () => {
	const { operations, wheels, focusers, wheel, focuser, states, request, admit } = await setup()
	expect(await wheels.commander.moveTo(operations.coordinator, wheel, FILTER)).toMatchObject({ ok: true })
	const focused = focusers.mover.position(focuser)
	let wheelMoved = false
	const watch = setInterval(() => (wheelMoved ||= wheel.moving), 5)

	const ended = await admit(request({ count: 2 })).ended
	clearInterval(watch)

	expect(ended).toMatchObject({ phase: 'completed', captured: 2, filter: { state: 'inPlace' } })
	expect(states()).toEqual(['pending', 'changing', 'inPlace'])
	expect(wheelMoved).toBeFalse()
	expect(wheel.position).toBe(FILTER)
	expect(focusers.mover.position(focuser)).toBe(focused)
})

test('a filter without an offset changes the wheel and leaves the focuser free and where it stood', async () => {
	const { operations, focusers, wheel, focuser, filter, session, request, admit } = await setup()
	const focused = focusers.mover.position(focuser)
	let focuserHeld = false
	const watch = setInterval(() => (focuserHeld ||= session()?.endedAt === undefined && !operations.available(focuser)), 5)

	const ended = await admit(request({ count: 1, filter: { ...filter, slot: 1, name: slotName(wheel, 1) } })).ended
	clearInterval(watch)

	expect(ended).toMatchObject({ phase: 'completed', filter: { slot: 1, state: 'inPlace' } })
	expect(wheel.position).toBe(1)
	expect(focuserHeld).toBeFalse()
	expect(focusers.mover.position(focuser)).toBe(focused)
})

test('a filter that cannot be changed to refuses the capture before anything moves', async () => {
	const { id, manager, client, operations, captures, cameraId, wheel, wheelId, focuser, filter, request } = await setup()
	const refused = (capture: CaptureStartRequest) => {
		const response = captures.admit(id, cameraId, capture)
		return response.ok ? undefined : { status: response.status, code: response.code }
	}
	const darkFilter = { wheel: filter.wheel, slot: 0, name: slotName(wheel, 0) }

	expect(refused(request({ darkFilter }))).toEqual({ status: 400, code: 'invalidParameter' })
	expect(refused(request({ frameType: 'DARK' }))).toEqual({ status: 422, code: 'unsupported' })
	expect(refused(request({ frameType: 'BIAS' }))).toEqual({ status: 422, code: 'unsupported' })
	expect(refused(request({ filter: { ...filter, name: `${filter.name} renamed` } }))).toEqual({ status: 409, code: 'filterStale' })
	expect(refused(request({ filter: { ...filter, slot: wheel.count } }))).toEqual({ status: 422, code: 'invalidParameter' })
	expect(refused(request({ filter: { ...filter, wheel: { connectionId: id, deviceId: 'none' } } }))).toEqual({ status: 404, code: 'notFound' })
	expect(refused(request({ filter: { ...filter, focus: { ...filter.focus, focuser: { connectionId: id, deviceId: 'none' } } } }))).toEqual({ status: 404, code: 'notFound' })
	// A target outside the travel of the focuser.
	expect(refused(request({ filter: { ...filter, focus: { ...filter.focus, offsets: [0, null, 1e9] } } }))).toEqual({ status: 422, code: 'unsupported' })

	for (const device of [wheel, focuser]) {
		const reserved = operations.arbiter.reserve({ id: 'other', kind: 'test' }, [{ key: resourceKey(device), device }])
		if (!reserved.ok) throw new Error('reservation refused')
		expect(refused(request())).toEqual({ status: 409, code: 'busy' })
		reserved.reservation.release()
	}

	manager.devices.switch(client, wheelId, false)
	await waitUntil(() => !wheel.connected)
	expect(refused(request())).toEqual({ status: 409, code: 'disconnected' })
	expect(captures.snapshot().sessions).toHaveLength(0)
	expect(wheel.position).toBe(0)
	expect(operations.available(focuser)).toBeTrue()
})

test('a focuser lost during the change fails the capture before any exposure, and gives everything back', async () => {
	const { manager, client, operations, camera, wheel, focuser, focuserId, session, request, admit } = await setup()
	let exposed = false
	const watch = setInterval(() => (exposed ||= session()?.phase === 'exposing'), 5)

	const capture = admit(request())
	manager.devices.switch(client, focuserId, false)
	const ended = await capture.ended
	clearInterval(watch)

	expect(ended).toMatchObject({ phase: 'failed', captured: 0, filter: { state: 'failed' } })
	expect(ended.error).toBeDefined()
	expect(ended.filter?.error).toBe(ended.error)
	expect(exposed).toBeFalse()
	expect(operations.available(camera)).toBeTrue()
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))).toBeUndefined()
	expect(operations.arbiter.reservationOwnerOf(resourceKey(focuser))).toBeUndefined()
})

test('a loop changes its filter once, and a stop leaves the wheel at it', async () => {
	const { operations, captures, wheel, session, states, request, admit } = await setup()
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 3)
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.kind).toBe('camera.capture.filter')
	captures.stopSession(capture.sessionId)

	expect(await capture.ended).toMatchObject({ phase: 'stopped', filter: { state: 'inPlace' } })
	expect(states()).toEqual(['pending', 'changing', 'inPlace'])
	expect(wheel.position).toBe(FILTER)
	expect(operations.available(wheel)).toBeTrue()
})

test('a paused capture lends its filter wheel with its camera, and takes it back to go on', async () => {
	const { operations, camera, wheel, focuser, captures, session, request, admit } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'flip', kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: reserved.reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.id).toBe('flip')
	expect(operations.arbiter.reservationOwnerOf(resourceKey(camera))?.id).toBe('flip')
	// The tool takes the focuser by itself, as an Auto Focus after a flip does: the capture no longer holds it.
	expect(reserved.reservation.extend([{ key: resourceKey(focuser), device: focuser }]).ok).toBeTrue()

	const captured = session()!.captured
	expect(suspended.handle.resume()).toBe('resumed')
	await waitUntil(() => session()!.captured >= captured + 1)
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.kind).toBe('camera.capture.filter')

	captures.stopSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'stopped', filter: { state: 'inPlace' } })
	expect(wheel.position).toBe(FILTER)
})

test('a revocation of the tool that borrowed the filter wheel of a paused capture ends the capture, failed with why', async () => {
	const { operations, wheel, captures, session, request, admit } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'flip', kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)
	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: reserved.reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	await operations.revoke(wheel)
	expect(suspended.handle.resume()).toBe('ended')
	expect(await capture.ended).toMatchObject({ phase: 'failed', error: 'A revocation of Meridian Flip Executor took the filter wheel of its filter' })
})

test('a capture admitted under a reservation needs the wheel and the focuser of its offset in it', async () => {
	const { id, operations, captures, focusers, camera, cameraId, wheel, focuser, request } = await setup()
	const focused = focusers.mover.position(focuser)
	const tool = operations.arbiter.reserve({ id: 'tool', kind: 'test' }, [
		{ key: resourceKey(camera), device: camera },
		{ key: resourceKey(wheel), device: wheel },
	])
	if (!tool.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => tool.reservation.release() })
	expect(captures.admit(id, cameraId, request(), { invocation: { reservation: tool.reservation } })).toMatchObject({ ok: false, status: 409, code: 'busy' })

	expect(tool.reservation.extend([{ key: resourceKey(focuser), device: focuser }]).ok).toBeTrue()
	const admitted = captures.admit(id, cameraId, request({ count: 1 }), { invocation: { reservation: tool.reservation } })
	if (!admitted.ok) throw new Error(admitted.error)
	expect(await admitted.ended).toMatchObject({ phase: 'completed', filter: { state: 'inPlace' } })
	expect(wheel.position).toBe(FILTER)
	expect(focusers.mover.position(focuser)).toBe(focused + OFFSET)
	// The wheel and the focuser stay in the caller's reservation.
	for (const device of [wheel, focuser]) expect(operations.arbiter.reservationOwnerOf(resourceKey(device))?.id).toBe('tool')
})

test('a capture stopped while its filter changes ends with the filter in place, since a wheel cannot be aborted', async () => {
	const { operations, focusers, captures, wheel, focuser, session, request, admit } = await setup()
	const focused = focusers.mover.position(focuser)
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => session()?.filter?.state === 'changing')
	captures.stopSession(capture.sessionId)

	expect(await capture.ended).toMatchObject({ phase: 'stopped', captured: 0, filter: { slot: FILTER, state: 'inPlace' } })
	expect(wheel.position).toBe(FILTER)
	expect(focusers.mover.position(focuser)).toBe(focused + OFFSET)
	for (const device of [wheel, focuser]) expect(operations.available(device)).toBeTrue()
})

// A frame sink that wants nothing, whose gate runs move once before the first frame of a capture.
function movingSink(move: () => Promise<unknown>): CaptureFrameSink {
	let moved = false

	return {
		wants: () => false,
		captured: () => {},
		saved: () => {},
		saveFailed: () => {},
		captureEnded: () => {},
		gate: async () => {
			if (moved) return
			moved = true
			await move()
		},
	}
}

test('the focus offset is decided from the slot the wheel stands at when the change starts, not at the admission', async () => {
	const { id, operations, wheels, focusers, captures, camera, cameraId, wheel, focuser, request } = await setup()
	// The wheel stands at the filter when the capture is admitted, so no focuser takes part then.
	expect(await wheels.commander.moveTo(operations.coordinator, wheel, FILTER)).toMatchObject({ ok: true })
	const focused = focusers.mover.position(focuser)
	const tool = operations.arbiter.reserve(
		{ id: 'tool', kind: 'test' },
		[camera, wheel, focuser].map((device) => ({ key: resourceKey(device), device })),
	)
	if (!tool.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => tool.reservation.release() })
	// The tool the capture runs under moves the wheel away before the first frame.
	disposables.push({ [Symbol.dispose]: captures.listenFrames(movingSink(() => wheels.commander.moveTo(operations.scope({ reservation: tool.reservation }), wheel, 0))) })

	const admitted = captures.admit(id, cameraId, request({ count: 1 }), { invocation: { reservation: tool.reservation } })
	if (!admitted.ok) throw new Error(admitted.error)
	expect(await admitted.ended).toMatchObject({ phase: 'completed', captured: 1, filter: { state: 'inPlace' } })
	expect(wheel.position).toBe(FILTER)
	expect(focusers.mover.position(focuser)).toBe(focused + OFFSET)
})

test('a change that needs a focuser the capture cannot take fails before the wheel moves', async () => {
	const { id, operations, wheels, focusers, captures, camera, cameraId, wheel, focuser, request } = await setup()
	expect(await wheels.commander.moveTo(operations.coordinator, wheel, FILTER)).toMatchObject({ ok: true })
	const focused = focusers.mover.position(focuser)
	// The tool reserves no focuser, which the admission did not need with the wheel at the filter.
	const tool = operations.arbiter.reserve(
		{ id: 'tool', kind: 'test' },
		[camera, wheel].map((device) => ({ key: resourceKey(device), device })),
	)
	if (!tool.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => tool.reservation.release() })
	disposables.push({ [Symbol.dispose]: captures.listenFrames(movingSink(() => wheels.commander.moveTo(operations.scope({ reservation: tool.reservation }), wheel, 0))) })

	const admitted = captures.admit(id, cameraId, request({ count: 1 }), { invocation: { reservation: tool.reservation } })
	if (!admitted.ok) throw new Error(admitted.error)
	const ended = await admitted.ended
	expect(ended).toMatchObject({ phase: 'failed', captured: 0, filter: { state: 'failed' } })
	expect(ended.error).toContain('is not reserved by the invocation')
	expect(wheel.position).toBe(0)
	expect(focusers.mover.position(focuser)).toBe(focused)
})
