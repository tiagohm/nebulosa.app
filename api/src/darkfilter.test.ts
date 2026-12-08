import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CaptureEvent, type CaptureSession, type CaptureStartRequest } from './captures'
import { ConnectionManager } from './connection'
import { type CaptureDarkFilterProgress, CaptureDarkFilters, darkSlotFault, darkSlotProblem } from './darkfilter'
import { AppDatabase } from './database'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { slotName } from './focusoffsets'
import { ImageStore } from './images'
import { OperationRegistry } from './operations'
import { WheelCommands } from './wheels'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-darkfilter-'))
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

// Slot the tests designate as the dark filter.
const DARK = 2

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
	const events: CaptureEvent[] = []
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frames, (event) => events.push(event), mkdtempSync(join(root, 'default-')), undefined, darkFilters)
	disposables.push(captures)

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const wheelId = devices.find((device) => device.type === 'wheel')!.id
	const focuserId = devices.find((device) => device.type === 'focuser')!.id
	for (const deviceId of [cameraId, wheelId, focuserId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const focuser = manager.devices.device(client, 'focuser', focuserId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > DARK && focuser.connected && operations.available(camera) && operations.available(wheel))
	if (wheel.position !== 0) expect(await wheels.commander.moveTo(operations.coordinator, wheel, 0)).toMatchObject({ ok: true })

	const sessions = () => events.filter((event): event is Extract<CaptureEvent, { type: 'capture:updated' }> => event.type === 'capture:updated').map((event) => event.session)
	const session = () => sessions().at(-1)
	// Successive states of the dark filter of the latest session, without repeats.
	const states = () =>
		sessions()
			.map((session) => session.darkFilter?.state)
			.filter((state, index, all): state is CaptureDarkFilterProgress['state'] => state !== undefined && state !== all[index - 1])

	// A light-blocked capture request of small, short subframes through the dark filter, with fields replaced.
	function request(patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
		return {
			token: Bun.randomUUIDv7(),
			exposureMode: 'fixed',
			count: 3,
			delay: 0,
			exposureTime: 0.05,
			frameType: 'DARK',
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
			darkFilter: { wheel: { connectionId: id, deviceId: wheelId }, slot: DARK, name: slotName(wheel, DARK) },
			...patch,
		}
	}

	// Admits a capture, failing the test when refused.
	function admit(capture: CaptureStartRequest) {
		const admission = captures.admit(id, cameraId, capture)
		if (!admission.ok) throw new Error(admission.error)
		return admission
	}

	return { manager, client, id, operations, wheels, darkFilters, captures, camera, cameraId, wheel, wheelId, focuser, session, states, request, admit }
}

test('a dark capture moves the wheel to the dark filter before its first frame, keeps it there, and restores the filter it found', async () => {
	const { operations, camera, wheel, focuser, session, states, request, admit } = await setup()
	const focuserPosition = focuser.position.value
	// Where the wheel stood each time an exposure ran, and whether the wheel and the focuser were free meanwhile.
	const exposed: number[] = []
	let wheelFree = false
	let focuserHeld = false
	const watch = setInterval(() => {
		if (session()?.phase === 'exposing') exposed.push(wheel.position)
		if (session()?.endedAt === undefined && session()?.darkFilter?.state === 'inPlace') wheelFree ||= operations.available(wheel)
		focuserHeld ||= !operations.available(focuser)
	}, 5)

	const ended = await admit(request()).ended
	clearInterval(watch)

	expect(ended).toMatchObject({ phase: 'completed', captured: 3, darkFilter: { slot: DARK, from: 0, fromName: slotName(wheel, 0), state: 'restored' } })
	expect(states()).toEqual(['pending', 'moving', 'inPlace', 'restoring', 'restored'])
	expect(exposed.length).toBeGreaterThan(0)
	expect(exposed.every((position) => position === DARK)).toBeTrue()
	expect(wheelFree).toBeFalse()
	expect(focuserHeld).toBeFalse()
	expect(focuser.position.value).toBe(focuserPosition)
	expect(wheel.position).toBe(0)
	expect(operations.available(wheel)).toBeTrue()
	expect(operations.available(camera)).toBeTrue()
})

test('a bias capture goes through the dark filter too', async () => {
	const { wheel, request, admit } = await setup()
	const ended = await admit(request({ frameType: 'BIAS', exposureMode: 'single', count: 1 })).ended
	expect(ended).toMatchObject({ phase: 'completed', captured: 1, darkFilter: { state: 'restored' } })
	expect(wheel.position).toBe(0)
})

test('a wheel already at the dark filter is neither moved nor restored', async () => {
	const { operations, wheels, wheel, states, request, admit } = await setup()
	expect(await wheels.commander.moveTo(operations.coordinator, wheel, DARK)).toMatchObject({ ok: true })
	const ended = await admit(request({ count: 2 })).ended
	expect(ended).toMatchObject({ phase: 'completed', darkFilter: { from: DARK, state: 'inPlace' } })
	expect(states()).toEqual(['pending', 'moving', 'inPlace'])
	expect(wheel.position).toBe(DARK)
})

test('a dark filter that cannot be used refuses the capture before anything moves', async () => {
	const { id, manager, client, operations, captures, cameraId, wheel, wheelId, request } = await setup()
	const refused = (capture: CaptureStartRequest) => {
		const response = captures.admit(id, cameraId, capture)
		return response.ok ? undefined : { status: response.status, code: response.code }
	}
	const darkFilter = request().darkFilter!

	expect(refused(request({ frameType: 'LIGHT' }))).toEqual({ status: 422, code: 'unsupported' })
	expect(refused(request({ frameType: 'FLAT' }))).toEqual({ status: 422, code: 'unsupported' })
	expect(refused(request({ darkFilter: { ...darkFilter, name: `${darkFilter.name} renamed` } }))).toEqual({ status: 409, code: 'darkFilterStale' })
	expect(refused(request({ darkFilter: { ...darkFilter, slot: wheel.count } }))).toEqual({ status: 422, code: 'invalidParameter' })
	expect(refused(request({ darkFilter: { ...darkFilter, wheel: { connectionId: id, deviceId: 'none' } } }))).toEqual({ status: 404, code: 'notFound' })

	const reserved = operations.arbiter.reserve({ id: 'other', kind: 'test' }, [{ key: resourceKey(wheel), device: wheel }])
	if (!reserved.ok) throw new Error('reservation refused')
	expect(refused(request())).toEqual({ status: 409, code: 'busy' })
	reserved.reservation.release()

	manager.devices.switch(client, wheelId, false)
	await waitUntil(() => !wheel.connected)
	expect(refused(request())).toEqual({ status: 409, code: 'disconnected' })
	expect(captures.snapshot().sessions).toHaveLength(0)
})

test('a stop restores the filter the capture found', async () => {
	const { captures, wheel, session, request, admit } = await setup()
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)
	expect(wheel.position).toBe(DARK)
	captures.stopSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'stopped', darkFilter: { state: 'restored' } })
	expect(wheel.position).toBe(0)
})

test('a capture lends the dark filter with its camera while paused, and moves the wheel back before its next frame', async () => {
	const { operations, wheels, camera, wheel, captures, session, request, admit } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'flip', kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: reserved.reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.id).toBe('flip')
	expect(operations.arbiter.reservationOwnerOf(resourceKey(camera))?.id).toBe('flip')

	// The borrower may move the lent wheel; the capture moves it back before its next frame.
	expect(await wheels.commander.moveTo(operations.scope({ reservation: reserved.reservation }), wheel, 0)).toMatchObject({ ok: true })
	const captured = session()!.captured
	expect(suspended.handle.resume()).toBe('resumed')
	await waitUntil(() => session()!.captured >= captured + 1)
	expect(wheel.position).toBe(DARK)
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.id).not.toBe('flip')

	captures.stopSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'stopped', darkFilter: { from: 0, state: 'restored' } })
	expect(wheel.position).toBe(0)
})

test('a paused capture takes its dark filter back once the tool that borrowed it released its reservation', async () => {
	const { operations, wheel, captures, session, request, admit } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'flip', kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)
	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: reserved.reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	// The tool gives its reservation up before the capture took anything back.
	reserved.reservation.release()
	const captured = session()!.captured
	expect(suspended.handle.resume()).toBe('resumed')
	await waitUntil(() => session()!.captured >= captured + 1)
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.kind).toBe('camera.capture.darkFilter')

	captures.stopSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'stopped', darkFilter: { state: 'restored' } })
})

test('a revocation of the tool that borrowed the dark filter of a paused capture ends the capture, failed with why', async () => {
	const { operations, wheel, captures, session, request, admit } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'flip', kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	const capture = admit(request({ exposureMode: 'loop' }))
	await waitUntil(() => (session()?.captured ?? 0) >= 1)
	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: reserved.reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	await operations.revoke(wheel)
	expect(suspended.handle.resume()).toBe('ended')
	expect(await capture.ended).toMatchObject({ phase: 'failed', error: 'A revocation of Meridian Flip Executor took the filter wheel of its dark filter' })
})

test('a capture admitted under a reservation needs the wheel in it', async () => {
	const { id, operations, captures, camera, cameraId, wheel, request } = await setup()
	const cameraOnly = operations.arbiter.reserve({ id: 'tool', kind: 'test' }, [{ key: resourceKey(camera), device: camera }])
	if (!cameraOnly.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => cameraOnly.reservation.release() })
	expect(captures.admit(id, cameraId, request(), { invocation: { reservation: cameraOnly.reservation } })).toMatchObject({ ok: false, status: 409, code: 'busy' })

	expect(cameraOnly.reservation.extend([{ key: resourceKey(wheel), device: wheel }]).ok).toBeTrue()
	const admitted = captures.admit(id, cameraId, request({ count: 1 }), { invocation: { reservation: cameraOnly.reservation } })
	if (!admitted.ok) throw new Error(admitted.error)
	expect(await admitted.ended).toMatchObject({ phase: 'completed', darkFilter: { state: 'restored' } })
	expect(wheel.position).toBe(0)
	// The wheel stays in the caller's reservation.
	expect(operations.arbiter.reservationOwnerOf(resourceKey(wheel))?.id).toBe('tool')
})

test('a caller draining its reservation has the wheel back at the filter the capture found before the drain resolves', async () => {
	const { id, operations, captures, camera, cameraId, wheel, session, request } = await setup()
	const reserved = operations.arbiter.reserve({ id: 'sequence', kind: 'test' }, [
		{ key: resourceKey(camera), device: camera },
		{ key: resourceKey(wheel), device: wheel },
	])
	if (!reserved.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	const invocation = { reservation: reserved.reservation }
	// Another step of the caller that takes a while to stop, so the drain keeps the reservation closed meanwhile.
	operations.scope(invocation).start('test.slow', [], ({ signal }) => {
		const { promise, resolve } = Promise.withResolvers<{ ok: true; value: undefined }>()
		signal.addEventListener('abort', () => setTimeout(() => resolve({ ok: true, value: undefined }), 1000))
		return promise
	})

	const admitted = captures.admit(id, cameraId, request({ exposureMode: 'loop', exposureTime: 0.5 }), { invocation })
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => session()?.darkFilter?.state === 'inPlace' && session()?.phase === 'exposing')
	expect(wheel.position).toBe(DARK)

	await operations.coordinator.drainByReservationOwner(reserved.reservation.token.owner)
	expect(wheel.position).toBe(0)
	expect(await admitted.ended).toMatchObject({ phase: 'aborted', darkFilter: { from: 0, state: 'restored' } })
	// The reservation stays the caller's, open to its next step.
	const next = captures.admit(id, cameraId, request({ count: 1 }), { invocation })
	if (!next.ok) throw new Error(next.error)
	expect(await next.ended).toMatchObject({ phase: 'completed', darkFilter: { state: 'restored' } })
})

test('a wheel lost during the capture fails it, since its frame may hold light, and the restore is reported', async () => {
	const { manager, client, wheel, wheelId, session, request, admit } = await setup()
	const capture = admit(request({ exposureMode: 'loop', exposureTime: 0.5 }))
	await waitUntil(() => session()?.darkFilter?.state === 'inPlace' && session()?.phase === 'exposing')
	manager.devices.switch(client, wheelId, false)

	const ended: CaptureSession = await capture.ended
	expect(ended.phase).toBe('failed')
	expect(ended.error).toContain(`${wheel.name} left the dark slot`)
	expect(ended.darkFilter).toMatchObject({ state: 'notRestored' })
	expect(ended.darkFilter?.error).toContain('disconnected')
})

test('a dark slot is checked by its name, whatever the case and the surrounding blanks', () => {
	const wheel = { count: 3, names: ['L', 'Ha', ' Dark '] }
	expect(darkSlotProblem(wheel, 2, 'dark')).toBeUndefined()
	expect(darkSlotProblem(wheel, 2, 'Ha')).toMatchObject({ status: 409, code: 'darkFilterStale' })
	expect(darkSlotProblem(wheel, 3, 'Dark')).toMatchObject({ status: 422 })
	expect(darkSlotProblem({ count: 3, names: [] }, 1, 'Slot 2')).toBeUndefined()
	expect(darkSlotFault({ name: 'Wheel', connected: true, moving: false, position: 2 }, 2)).toBeUndefined()
	expect(darkSlotFault({ name: 'Wheel', connected: true, moving: true, position: 2 }, 2)).toBe('Wheel left the dark slot')
	expect(darkSlotFault({ name: 'Wheel', connected: true, moving: false, position: 1 }, 2)).toBe('Wheel left the dark slot')
})
