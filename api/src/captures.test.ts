import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Camera } from 'nebulosa/src/devices/indi/device'
import { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import { RotatorSimulator } from 'nebulosa/src/devices/indi/simulator/rotator'
import { WheelSimulator } from 'nebulosa/src/devices/indi/simulator/wheel'
import { failedOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { DEFAULT_CAMERA_CAPTURE_START } from 'nebulosa/src/observation/capture/types'
import { type CaptureFrameEvent, CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CaptureEvent, type CaptureFrame, type CaptureFrameSink, type CaptureAdmissionOptions, type CaptureMountLimits, type CaptureSession, type CaptureStartRequest, frameName, frameOptics, lastFrameNumber, sanitizeFileName } from './captures'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import type { CameraCapabilities } from './devices'
import type { CaptureDither, CaptureDitherPlan, CaptureDithering } from './dithering'
import { type EquipmentSensor, NO_EQUIPMENT } from './equipment'
import { insertEquipment } from './equipment.fixture'
import { slotName } from './focusoffsets'
import { ImageStore } from './images'
import { type OperationEvent, OperationRegistry } from './operations'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-captures-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

async function waitUntil(condition: () => boolean, timeout = 10000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(10)
	}
}

// A capture request of small, short subframes, with fields replaced.
function request(patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
	return {
		token: Bun.randomUUIDv7(),
		exposureMode: 'single',
		count: 1,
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
		output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'frames-')), format: 'FITS' },
		...patch,
	}
}

async function setup(mountLimits?: CaptureMountLimits, dithering?: Pick<CaptureDithering, 'prepare'>) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operationEvents: OperationEvent[] = []
	const operations = new OperationRegistry(manager.devices, (event) => operationEvents.push(event))
	disposables.push(operations)
	const images = new ImageStore()
	const frameEvents: CaptureFrameEvent[] = []
	const frameRegistry = new CaptureFrameRegistry(images, (event) => frameEvents.push(event), { database: AppDatabase.memory(), connected: () => true })
	disposables.push(frameRegistry)
	const events: CaptureEvent[] = []
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frameRegistry,
		(event) => events.push(event),
		mkdtempSync(join(root, 'default-')),
		dithering,
		undefined,
		mountLimits,
	)
	disposables.push(captures)
	const cameraId = manager.devices.list(client).find((device) => device.type === 'camera')!.id
	manager.devices.switch(client, cameraId, true)
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && operations.arbiter.availability(resourceKey(camera)) === 'available')

	// Latest published state of the camera's session.
	const session = () => events.findLast((event): event is Extract<CaptureEvent, { type: 'capture:updated' }> => event.type === 'capture:updated')?.session
	// Every previewed or saved frame event.
	const frames = () => events.filter((event): event is Extract<CaptureEvent, { type: 'capture:frame' }> => event.type === 'capture:frame').map((event) => event.frame)
	const ended = () => ['completed', 'stopped', 'aborted', 'failed'].includes(session()?.phase ?? '')

	return { manager, id, client, operations, operationEvents, images, frameRegistry, frameEvents, captures, events, camera, cameraId, session, frames, ended }
}

test('a single capture saves one frame, previews it, and releases the camera', async () => {
	const { id, cameraId, captures, operations, operationEvents, images, camera, session, frames, ended } = await setup()
	const capture = request()

	const response = captures.start(id, cameraId, capture)
	expect(response.status).toBe(202)
	const { sessionId, operationId } = (await response.json()) as { sessionId: string; operationId: string }

	await waitUntil(ended)
	await waitUntil(() => frames().some((frame) => frame.file === 'saved'))

	expect(session()).toMatchObject({ sessionId, operationId, connectionId: id, deviceId: cameraId, phase: 'completed', captured: 1, saved: 1, count: 1, stopping: false })
	const files = readdirSync(capture.output.directory!)
	expect(files).toHaveLength(1)
	expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}_Camera Simulator_LIGHT_0001\.fit$/)

	const frame = frames().at(-1)!
	expect(frame).toMatchObject({ sessionId, connectionId: id, deviceId: cameraId, generation: 1, path: join(capture.output.directory!, files[0]), file: 'saved', frameType: 'LIGHT', width: 32, height: 32, channels: 1 })
	expect(frame.acquisition.exposure).toBeCloseTo(0.05, 6)
	expect(images.name(frame.imageId)).toBe(files[0])
	expect(captures.snapshot().frames).toEqual([frame])

	expect(operationEvents.map((event) => [event.operation.kind, event.operation.state])).toEqual([
		['camera.capture', 'running'],
		['camera.capture', 'succeeded'],
	])
	expect(operations.arbiter.availability(resourceKey(camera))).toBe('available')
})

test('a gate of the capturer holds every frame of the camera, and its refusal fails the capture', async () => {
	const { id, cameraId, captures, camera, session, ended } = await setup()
	const gated: number[] = []
	const remove = captures.gateFrames(async (gatedCamera, { generation }) => {
		expect(gatedCamera).toBe(camera)
		gated.push(generation)
		await Bun.sleep(50)
		return undefined
	})

	captures.start(id, cameraId, request({ exposureMode: 'fixed', count: 2 }))
	await waitUntil(ended)
	expect(session()).toMatchObject({ phase: 'completed', captured: 2 })
	expect(gated).toEqual([1, 2])
	remove()

	captures.gateFrames(() => Promise.resolve({ ok: false, reason: 'timeout', error: 'Dome Simulator did not reach the telescope in 180 s' }))
	captures.start(id, cameraId, request())
	await waitUntil(() => session()?.phase === 'failed')
	expect(session()).toMatchObject({ captured: 0 })
})

test('a fixed capture takes exactly its frames, under unique names, and keeps only the latest preview', async () => {
	const { id, cameraId, captures, images, session, frames, ended } = await setup()
	const capture = request({ exposureMode: 'fixed', count: 3, delay: 0.05, output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'fixed-')), filenameTemplate: 'm42_{seq}', format: 'FITS' } })

	captures.start(id, cameraId, capture)
	await waitUntil(ended)
	await waitUntil(() => frames().some((frame) => frame.generation === 3 && frame.file === 'saved'))

	expect(session()).toMatchObject({ phase: 'completed', captured: 3, saved: 3, count: 3 })
	expect(readdirSync(capture.output.directory!).toSorted()).toEqual(['m42_0001.fit', 'm42_0002.fit', 'm42_0003.fit'])

	const previewed = [...new Set(frames().map((frame) => frame.imageId))]
	expect(images.name(previewed.at(-1)!)).toBe('m42_0003.fit')
	for (const imageId of previewed.slice(0, -1)) expect(images.name(imageId)).toBeUndefined()
	expect(captures.snapshot().frames.map((frame) => frame.imageId)).toEqual([previewed.at(-1)!])
})

test('every saved frame is recorded in the frame registry, the latest one in memory', async () => {
	const { id, cameraId, captures, frameRegistry, session, frames, ended } = await setup()
	const capture = request({ exposureMode: 'fixed', count: 3, delay: 0.05, output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'registry-')), filenameTemplate: 'frame_{seq}', format: 'FITS' } })

	captures.start(id, cameraId, capture)
	await waitUntil(ended)
	await waitUntil(() => frames().some((frame) => frame.generation === 3 && frame.file === 'saved'))

	const { sessionId } = session()!
	const recorded = (await frameRegistry.recent(id, cameraId)).frames
	expect(recorded.map((frame) => [frame.frameId, frame.availability, frame.fileName])).toEqual([
		[`${sessionId}:3`, 'memory', 'frame_0003.fit'],
		[`${sessionId}:2`, 'file', 'frame_0002.fit'],
		[`${sessionId}:1`, 'file', 'frame_0001.fit'],
	])
	expect(recorded[0].imageId).toBe(captures.snapshot().frames[0].imageId)
})

test('stopping a loop during its delay ends it at once with the frames taken', async () => {
	const { id, cameraId, captures, session, ended } = await setup()

	captures.start(id, cameraId, request({ exposureMode: 'loop', delay: 30 }))
	await waitUntil(() => session()?.phase === 'waiting' && session()!.saved === 1)

	const stoppedAt = performance.now()
	expect(captures.stop(id, cameraId, { sessionId: session()!.sessionId }).status).toBe(204)
	await waitUntil(ended, 3000)

	expect(performance.now() - stoppedAt).toBeLessThan(3000)
	expect(session()).toMatchObject({ phase: 'stopped', stopping: true, captured: 1, saved: 1 })
	expect(session()!.count).toBeUndefined()
	expect(captures.stop(id, cameraId, { sessionId: session()!.sessionId }).status).toBe(404)
})

test('preview only writes no file', async () => {
	const { id, cameraId, captures, session, frames, ended } = await setup()
	const capture = request({ exposureMode: 'fixed', count: 2, output: { mode: 'preview-only', directory: mkdtempSync(join(root, 'preview-')), format: 'FITS' } })

	captures.start(id, cameraId, capture)
	await waitUntil(ended)
	await waitUntil(() => frames().length > 0)

	expect(session()).toMatchObject({ phase: 'completed', captured: 2, saved: 0 })
	expect(readdirSync(capture.output.directory!)).toEqual([])
	expect(frames().every((frame: CaptureFrame) => frame.path === undefined && frame.file === undefined)).toBeTrue()
})

test('snoops the mount, focuser, filter wheel and rotator a request names by id, and none it does not resolve', async () => {
	const { manager, client, id, cameraId, captures, camera, ended } = await setup()
	const snoop = spyOn(manager.devices.cameras, 'snoop')
	const devices = manager.devices.list(client)
	const ids = (type: string) => devices.find((device) => device.type === type)!.id
	const device = (type: string) => manager.devices.get(client, ids(type))

	expect(
		captures.start(
			id,
			cameraId,
			request({ output: { mode: 'preview-only', format: 'FITS' }, snoop: { mount: { connectionId: id, deviceId: ids('mount') }, focuser: { connectionId: id, deviceId: ids('focuser') }, wheel: { connectionId: id, deviceId: ids('wheel') }, rotator: { connectionId: id, deviceId: ids('rotator') } } }),
		).status,
	).toBe(202)
	await waitUntil(ended)
	expect(snoop).toHaveBeenLastCalledWith(camera, device('mount'), device('focuser'), device('wheel'), device('rotator'))

	expect(captures.start(id, cameraId, request({ output: { mode: 'preview-only', format: 'FITS' }, snoop: { mount: { connectionId: id, deviceId: 'unknown' } } })).status).toBe(202)
	await waitUntil(() => snoop.mock.calls.length === 2)
	expect(snoop).toHaveBeenLastCalledWith(camera, undefined, undefined, undefined, undefined)
	snoop.mockRestore()
})

test('a template names a frame by its object and settings in folders, and numbers after the files already there', async () => {
	const { id, cameraId, captures, frames, ended } = await setup()
	const directory = mkdtempSync(join(root, 'identity-'))
	const output = { mode: 'preview-save', directory, filenameTemplate: '{object}/{type}_{exposure}_{gain}_{seq}', format: 'FITS' } as const

	captures.start(id, cameraId, request({ object: 'M 42', output }))
	await waitUntil(ended)
	await waitUntil(() => frames().some((frame) => frame.file === 'saved'))
	expect(readdirSync(join(directory, 'M 42'))).toEqual(['LIGHT_0.05s_0_0001.fit'])
	expect(frames().at(-1)?.acquisition).toMatchObject({ object: 'M 42' })
	// The saved file names its object, which the driver never writes.
	const header = (
		await Bun.file(join(directory, 'M 42', 'LIGHT_0.05s_0_0001.fit'))
			.slice(0, 2880 * 4)
			.text()
	).match(/.{80}/g)!
	expect(header.find((card) => card.startsWith('OBJECT  ='))).toStartWith("OBJECT  = 'M 42    '")

	const second = await setup()
	second.captures.start(second.id, second.cameraId, request({ exposureMode: 'fixed', count: 2, object: 'M 42', output }))
	await waitUntil(second.ended)
	expect(second.session()).toMatchObject({ phase: 'completed', saved: 2 })
	expect(readdirSync(join(directory, 'M 42')).toSorted()).toEqual(['LIGHT_0.05s_0_0001.fit', 'LIGHT_0.05s_0_0002.fit', 'LIGHT_0.05s_0_0003.fit'])

	// A template that does not number its frames never moves on: the existing file fails the frame.
	const third = await setup()
	third.captures.start(third.id, third.cameraId, request({ object: 'M 42', output: { ...output, filenameTemplate: '{object}/{type}_{exposure}_{gain}_0001' } }))
	await waitUntil(third.ended)
	expect(third.session()).toMatchObject({ phase: 'failed', saved: 0 })
}, 60000)

test('two captures saving at once into one folder never take the same frame number', async () => {
	const { manager, client, id, cameraId, captures, events } = await setup()
	const guideId = manager.devices.list(client).filter((device) => device.type === 'camera')[1].id
	manager.devices.switch(client, guideId, true)
	const guide = manager.devices.camera(client, guideId)!
	await waitUntil(() => guide.connected && guide.frame.width.max > 0)
	const directory = mkdtempSync(join(root, 'shared-'))
	const output = { mode: 'preview-save', directory, filenameTemplate: '{type}_{seq}', format: 'FITS' } as const

	captures.start(id, cameraId, request({ exposureMode: 'fixed', count: 2, output }))
	captures.start(id, guideId, request({ exposureMode: 'fixed', count: 2, output }))
	const ended = (deviceId: string) => events.findLast((event): event is Extract<CaptureEvent, { type: 'capture:updated' }> => event.type === 'capture:updated' && event.session.deviceId === deviceId)?.session
	await waitUntil(() => ended(cameraId)?.endedAt !== undefined && ended(guideId)?.endedAt !== undefined)

	expect(ended(cameraId)).toMatchObject({ phase: 'completed', saved: 2 })
	expect(ended(guideId)).toMatchObject({ phase: 'completed', saved: 2 })
	expect(readdirSync(directory).toSorted()).toEqual(['LIGHT_0001.fit', 'LIGHT_0002.fit', 'LIGHT_0003.fit', 'LIGHT_0004.fit'])
}, 60000)

test('a template names a frame by the filter and the pier side of the devices the capture snoops', async () => {
	const { manager, client, id, cameraId, captures, ended } = await setup()
	const wheelId = manager.devices.list(client).find((device) => device.type === 'wheel')!.id
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, wheelId, true)
	manager.devices.switch(client, mountId, true)
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => wheel.connected && wheel.count > 0 && mount.connected)
	const directory = mkdtempSync(join(root, 'snooped-'))

	captures.start(id, cameraId, request({ snoop: { wheel: { connectionId: id, deviceId: wheelId }, mount: { connectionId: id, deviceId: mountId } }, output: { mode: 'preview-save', directory, filenameTemplate: '{filter}_{pierSide}_{seq}', format: 'FITS' } }))
	await waitUntil(ended)
	const side = mount.pierSide === 'EAST' || mount.pierSide === 'WEST' ? mount.pierSide : ''
	expect(readdirSync(directory)).toEqual([sanitizeFileName(`${slotName(wheel, wheel.position)}_${side}_0001`) + '.fit'])
}, 60000)

test('a saved light records what its capture used, the rotator by its equipment and angle, even when its preview was skipped', async () => {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const database = AppDatabase.memory()
	insertEquipment(database, 'camera-equipment', 'camera')
	insertEquipment(database, 'rotator-equipment', 'rotator')
	const listed = manager.devices.list(client)
	const idOf = (type: string) => listed.find((device) => device.type === type)!.id
	const [cameraId, wheelId, rotatorId] = [idOf('camera'), idOf('wheel'), idOf('rotator')]
	const equipment = { ...NO_EQUIPMENT, resolvedEquipment: ({ deviceId }: { readonly deviceId: string }) => (deviceId === cameraId ? 'camera-equipment' : deviceId === rotatorId ? 'rotator-equipment' : undefined) }
	const frameRegistry = new CaptureFrameRegistry(images, () => {}, { database, connected: () => true, equipment })
	disposables.push(frameRegistry)
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frameRegistry,
		() => {},
		mkdtempSync(join(root, 'default-')),
	)
	disposables.push(captures)
	for (const deviceId of [cameraId, wheelId, rotatorId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const rotator = manager.devices.device(client, 'rotator', rotatorId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > 0 && rotator.connected && operations.available(camera))

	const before = Date.now()
	captures.start(id, cameraId, request({ exposureMode: 'fixed', count: 2, gain: 30, offset: 5, binX: 2, binY: 2, object: 'M 42', snoop: { wheel: { connectionId: id, deviceId: wheelId }, rotator: { connectionId: id, deviceId: rotatorId } } }))
	await waitUntil(() => frameRegistry.lights('camera-equipment', before).length === 2, 30000)

	const lights = frameRegistry.lights('camera-equipment', before)
	expect(lights[0].capture).toEqual({ object: 'M 42', filter: slotName(wheel, wheel.position), binX: 2, binY: 2, gain: 30, offset: 5, readoutMode: camera.frameFormat, rotator: { equipmentId: 'rotator-equipment', angle: rotator.angle.value }, exposure: 0.05 })
	expect(lights[0].time).toBeLessThanOrEqual(lights[1].time)
	expect(frameRegistry.lights('camera-equipment', Date.now() + 60000)).toEqual([])
	expect(frameRegistry.lights('other', before)).toEqual([])

	// Without a preview, the registry learns of a saved frame only through its write, which carries what the capture used.
	frameRegistry.written({ sessionId: 'skipped', generation: 1, connectionId: id, deviceId: cameraId, cameraName: camera.name, time: Date.now(), frameType: 'LIGHT', path: join(root, 'skipped.fit') }, 'saved', { binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '' })
	expect(frameRegistry.lights('camera-equipment', before).find((light) => light.frameId === 'skipped:1')?.capture).toEqual({ binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '' })
}, 60000)

test('a saved light records the field it was meant for and its optics, and a dark records neither aim nor a field', async () => {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const database = AppDatabase.memory()
	insertEquipment(database, 'camera-equipment', 'camera')
	const cameraId = manager.devices.list(client).find((device) => device.type === 'camera')!.id
	let sensor: EquipmentSensor = { width: 1280, height: 1024, pixelSize: 4.63 }
	const equipment = { ...NO_EQUIPMENT, resolvedEquipment: ({ deviceId }: { readonly deviceId: string }) => (deviceId === cameraId ? 'camera-equipment' : undefined), equipmentSensor: (equipmentId: string) => (equipmentId === 'camera-equipment' ? sensor : undefined) }
	const frameRegistry = new CaptureFrameRegistry(images, () => {}, { database, connected: () => true, equipment })
	disposables.push(frameRegistry)
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frameRegistry,
		() => {},
		mkdtempSync(join(root, 'default-')),
	)
	disposables.push(captures)
	manager.devices.switch(client, cameraId, true)
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && operations.available(camera))
	const aim = { rightAscension: 1.46, declination: -0.094, positionAngle: 0.5, flipEquivalent: true, source: 'sequencer' } as const

	const before = Date.now()
	captures.start(id, cameraId, request({ aim, focalLength: 800 }))
	await waitUntil(() => frameRegistry.lights('camera-equipment', before).length === 1, 30000)
	expect(frameRegistry.lights('camera-equipment', before)[0].capture).toMatchObject({ exposure: 0.05, aim, optics: { focalLength: 800, pixelSize: { x: camera.pixelSize.x, y: camera.pixelSize.y } } })

	// A dark is meant for no field: it records its exposure and optics only.
	await waitUntil(() => operations.available(camera))
	const dark = captures.admit(id, cameraId, request({ frameType: 'DARK', aim, focalLength: 800 }))
	if (!dark.ok) throw new Error(dark.error)
	await dark.ended
	const row = database.db.query<{ capture: string }, []>("SELECT capture FROM capture_frames WHERE frame_type = 'DARK'").get()!
	const recorded = JSON.parse(row.capture) as { aim?: unknown; optics?: unknown; exposure?: number }
	expect(recorded.aim).toBeUndefined()
	expect(recorded).toMatchObject({ exposure: 0.05, optics: { focalLength: 800 } })

	// A camera that reports no pixel size takes the one its equipment declares, as a square pixel; without one, none.
	const written = (generation: number, cameraName: string) => ({ sessionId: 'written', generation, connectionId: id, deviceId: cameraId, cameraName, time: Date.now(), frameType: 'LIGHT' as const, path: join(root, `written-${generation}.fit`) })
	frameRegistry.written(written(1, camera.name), 'saved', { binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', optics: { focalLength: 400 } })
	expect(frameRegistry.lights('camera-equipment', before).find((light) => light.frameId === 'written:1')?.capture?.optics).toEqual({ focalLength: 400, pixelSize: { x: 4.63, y: 4.63 } })
	sensor = { width: 1280, height: 1024 }
	frameRegistry.written(written(2, camera.name), 'saved', { binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', optics: { focalLength: 400 } })
	expect(frameRegistry.lights('camera-equipment', before).find((light) => light.frameId === 'written:2')?.capture?.optics).toEqual({ focalLength: 400 })
}, 60000)

test('the optics of a frame keep the pixel size of the camera only when both of its sides are known', () => {
	expect(frameOptics(800, { pixelSize: { x: 3.76, y: 3.76 } })).toEqual({ focalLength: 800, pixelSize: { x: 3.76, y: 3.76 } })
	expect(frameOptics(800, { pixelSize: { x: 0, y: 3.76 } })).toEqual({ focalLength: 800 })
	expect(frameOptics(800, { pixelSize: { x: Number.NaN, y: Number.NaN } })).toEqual({ focalLength: 800 })
})

test('a light records the filter and rotator of devices on another connection than its camera', async () => {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	// A second connection holding the filter wheel and the rotator, beside the camera's.
	const remote = new ClientSimulator('remote', manager.devices.handler)
	manager.devices.attach(remote, 'remote')
	disposables.push({ [Symbol.dispose]: () => remote[Symbol.dispose]() })
	void [new WheelSimulator('Remote Wheel', remote), new RotatorSimulator('Remote Rotator', remote)]
	const resolve = (connectionId: string) => (connectionId === 'remote' ? remote : manager.client(connectionId))
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const database = AppDatabase.memory()
	insertEquipment(database, 'camera-equipment', 'camera')
	insertEquipment(database, 'rotator-equipment', 'rotator')
	const cameraId = manager.devices.list(client).find((device) => device.type === 'camera')!.id
	await waitUntil(() => manager.devices.list(remote).length >= 2)
	const remoteId = (type: string) => manager.devices.list(remote).find((device) => device.type === type)!.id
	const [wheelId, rotatorId] = [remoteId('wheel'), remoteId('rotator')]
	const equipment = { ...NO_EQUIPMENT, resolvedEquipment: ({ connectionId, deviceId }: { readonly connectionId: string; readonly deviceId: string }) => (deviceId === cameraId ? 'camera-equipment' : connectionId === 'remote' && deviceId === rotatorId ? 'rotator-equipment' : undefined) }
	const frameRegistry = new CaptureFrameRegistry(images, () => {}, { database, connected: () => true, equipment })
	disposables.push(frameRegistry)
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frameRegistry, () => {}, mkdtempSync(join(root, 'default-')))
	disposables.push(captures)
	manager.devices.switch(client, cameraId, true)
	for (const deviceId of [wheelId, rotatorId]) manager.devices.switch(remote, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(remote, 'wheel', wheelId)!
	const rotator = manager.devices.device(remote, 'rotator', rotatorId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > 0 && rotator.connected && operations.available(camera))

	const before = Date.now()
	captures.start(id, cameraId, request({ snoop: { wheel: { connectionId: 'remote', deviceId: wheelId }, rotator: { connectionId: 'remote', deviceId: rotatorId } } }))
	await waitUntil(() => frameRegistry.lights('camera-equipment', before).length === 1, 30000)

	expect(frameRegistry.lights('camera-equipment', before)[0].capture).toMatchObject({ filter: slotName(wheel, wheel.position), rotator: { equipmentId: 'rotator-equipment', angle: rotator.angle.value } })
}, 60000)

test('a failed write fails the capture, marks the frame file as failed, and leaves no file', async () => {
	const { id, cameraId, captures, session, frames, ended } = await setup()
	const blocker = join(mkdtempSync(join(root, 'blocked-')), 'not-a-directory')
	writeFileSync(blocker, 'a file')

	captures.start(id, cameraId, request({ exposureMode: 'loop', output: { mode: 'preview-save', directory: join(blocker, 'frames'), format: 'FITS' } }))
	await waitUntil(ended)

	expect(session()).toMatchObject({ phase: 'failed', reason: 'commandFailed', captured: 1, saved: 0 })
	await waitUntil(() => frames().some((frame) => frame.file === 'failed'))
	expect(frames().at(-1)).toMatchObject({ generation: 1, path: expect.stringContaining(join(blocker, 'frames')), file: 'failed' })
	expect(readdirSync(join(blocker, '..'))).toEqual(['not-a-directory'])
})

test('a busy camera refuses a second capture, and abort ends the first', async () => {
	const { id, cameraId, captures, session, ended } = await setup()

	expect(captures.start(id, cameraId, request({ exposureTime: 30 })).status).toBe(202)
	await waitUntil(() => session()?.phase === 'exposing')

	const second = captures.start(id, cameraId, request())
	expect(second.status).toBe(409)
	expect(await second.json()).toEqual({ error: 'The camera is busy', code: 'busy' })

	expect((await captures.abort(id, cameraId, { sessionId: session()!.sessionId })).status).toBe(204)
	await waitUntil(ended)
	expect(session()).toMatchObject({ phase: 'aborted', reason: 'aborted', captured: 0 })
})

test('disconnecting the camera during the delay fails the capture', async () => {
	const { id, cameraId, client, manager, captures, session, ended } = await setup()

	captures.start(id, cameraId, request({ exposureMode: 'loop', delay: 30 }))
	await waitUntil(() => session()?.phase === 'waiting')
	manager.devices.switch(client, cameraId, false)

	await waitUntil(ended, 3000)
	expect(session()).toMatchObject({ phase: 'failed', reason: 'disconnected', captured: 1 })
})

test('an unknown camera is not found', async () => {
	const { id, captures } = await setup()

	expect(captures.start(id, 'missing', request()).status).toBe(404)
	expect(captures.stop(id, 'missing', { sessionId: 'none' }).status).toBe(404)
	expect((await captures.abort(id, 'missing', { sessionId: 'none' })).status).toBe(404)
	expect(captures.capabilities(id, 'missing').status).toBe(404)
})

test('reports the capabilities of a camera', async () => {
	const { id, cameraId, captures } = await setup()

	const capabilities = (await captures.capabilities(id, cameraId).json()) as CameraCapabilities
	expect(capabilities).toMatchObject({ connectionId: id, id: cameraId, name: 'Camera Simulator', connected: true, canAbort: true, transferFormats: ['FITS', 'XISF'] })
	expect(capabilities.exposure!.max).toBeGreaterThan(capabilities.exposure!.min)
	expect(capabilities.bin!.x).toBeGreaterThanOrEqual(1)
	expect(capabilities.subframe!.width).toBeGreaterThan(0)
})

test('the snapshot keeps the ended session of each camera', async () => {
	const { id, cameraId, captures, ended } = await setup()

	captures.start(id, cameraId, request())
	await waitUntil(ended)

	const sessions: readonly CaptureSession[] = captures.snapshot().sessions
	expect(sessions.map((session) => [session.deviceId, session.phase])).toEqual([[cameraId, 'completed']])
})

test('fills a filename template with the frame fields', () => {
	const time = Date.UTC(2026, 9, 19, 21, 5, 7, 89)
	const fields = { camera: 'ZWO ASI2600MM', type: 'DARK', time, generation: 12, timeZone: 'America/Sao_Paulo' }

	expect(frameName('{date}_{time}_{camera}_{type}_{seq}', fields)).toBe('2026-10-19_18-05-07-089_ZWO ASI2600MM_DARK_0012')
	expect(frameName('{camera}_{unknown}', fields)).toBe('ZWO ASI2600MM_{unknown}')
	expect(frameName('...', fields)).toBe('frame')
})

test('names the date, the time, and the night in the zone of the place observed at each instant', () => {
	// 23:30 and 00:30 local time in São Paulo (UTC-3), one night.
	const before = { camera: 'C', type: 'LIGHT', time: Date.UTC(2026, 9, 20, 2, 30), generation: 1, timeZone: 'America/Sao_Paulo' }
	const after = { ...before, time: Date.UTC(2026, 9, 20, 3, 30) }
	expect(frameName('{night}/{date}_{time}', before)).toBe('2026-10-19/2026-10-19_23-30-00-000')
	expect(frameName('{night}/{date}_{time}', after)).toBe('2026-10-19/2026-10-20_00-30-00-000')

	// Across the change to summer time in Berlin, 2026-03-29 at 01:00 UTC, the clock jumps an hour and the night stays.
	const winter = { camera: 'C', type: 'LIGHT', time: Date.UTC(2026, 2, 29, 0, 30), generation: 1, timeZone: 'Europe/Berlin' }
	const summer = { ...winter, time: Date.UTC(2026, 2, 29, 1, 30) }
	expect(frameName('{night}_{time}', winter)).toBe('2026-03-28_01-30-00-000')
	expect(frameName('{night}_{time}', summer)).toBe('2026-03-28_03-30-00-000')
})

test('fills the identity of a frame and places it in folders that never leave the directory', () => {
	const time = Date.UTC(2026, 9, 19, 21, 5, 7, 89)
	const fields = { camera: 'ZWO ASI2600MM', type: 'LIGHT', time, generation: 3, timeZone: 'America/Sao_Paulo', object: 'M 42', filter: 'Ha', exposure: 300, gain: 100, temperature: -9.6, pierSide: 'WEST' } as const

	expect(frameName('{object}/{filter}/{type}_{seq}', fields)).toBe('M 42/Ha/LIGHT_0003')
	expect(frameName('{object}_{exposure}_{gain}_{temperature}_{pierSide}', fields)).toBe('M 42_300s_100_-10C_WEST')
	expect(frameName('{exposure}', { ...fields, exposure: 0.0501 })).toBe('0.05s')
	// A value never adds a folder, and no part climbs out of the directory.
	expect(frameName('{object}/{seq}', { ...fields, object: 'NGC 2070/Tarantula' })).toBe('NGC 2070_Tarantula/0003')
	expect(frameName('/../{object}/./..//{seq}', fields)).toBe('M 42/0003')
	expect(frameName('{object}/', fields)).toBe('M 42/frame')
	// An unknown value is left empty, so is its folder.
	expect(frameName('{object}/{filter}/{type}_{pierSide}', { camera: 'C', type: 'DARK', time, generation: 1, timeZone: 'UTC', pierSide: 'NEITHER' })).toBe('DARK_')
})

test('sanitizes a file name for every platform', () => {
	expect(sanitizeFileName('a<b>c:d"e/f\\g|h?i*j\u0001k. ')).toBe('a_b_c_d_e_f_g_h_i_j_k')
})

test('a part named as a device Windows reserves gets a stem of its own', () => {
	for (const name of ['CON', 'prn', 'Aux', 'NUL', 'COM1', 'lpt9']) expect(sanitizeFileName(name)).toBe(`${name}_`)
	expect(sanitizeFileName('AUX.fits')).toBe('AUX_.fits')
	expect(sanitizeFileName('nul.tar.gz')).toBe('nul_.tar.gz')
	for (const name of ['CONSOLE', 'COM0', 'LPT10', 'AUXILIARY.fit', 'M 42 AUX']) expect(sanitizeFileName(name)).toBe(name)

	const fields = { camera: 'C', type: 'LIGHT', time: 0, generation: 1, timeZone: 'UTC', object: 'aux' }
	expect(frameName('{object}/{object}', fields)).toBe('aux_/aux_')
})

test('the frame number goes on after the highest number its folder has, read once', async () => {
	const directory = mkdtempSync(join(root, 'numbers-'))
	const fields = { camera: 'C', type: 'LIGHT', time: 0, timeZone: 'UTC', object: 'M 42' }
	for (const name of ['LIGHT_0001.fit', 'LIGHT_0002.fit', 'LIGHT_0007.fit', 'LIGHT_0010.xisf', 'DARK_0040.fit', 'LIGHT_x.fit']) writeFileSync(join(directory, name), '')

	expect(await lastFrameNumber(directory, '{type}_{seq}', fields, 'fit')).toBe(7)
	expect(await lastFrameNumber(directory, '{type}_{seq}', fields, 'xisf')).toBe(10)
	expect(await lastFrameNumber(directory, '{object}/{type}_{seq}', fields, 'fit')).toBe(0)
	expect(await lastFrameNumber(directory, '{type}_0001', fields, 'fit')).toBe(0)
	expect(await lastFrameNumber(join(directory, 'missing'), '{type}_{seq}', fields, 'fit')).toBe(0)
	writeFileSync(join(directory, 'LIGHT_0003_0003.fit'), '')
	writeFileSync(join(directory, 'LIGHT_0004_0005.fit'), '')
	expect(await lastFrameNumber(directory, '{type}_{seq}_{seq}', fields, 'fit')).toBe(3)

	const { id, cameraId, captures, ended } = await setup()
	captures.start(id, cameraId, request({ output: { mode: 'preview-save', directory, filenameTemplate: '{type}_{seq}', format: 'FITS' } }))
	await waitUntil(ended)
	expect(readdirSync(directory)).toContain('LIGHT_0008.fit')
	expect(readdirSync(directory)).not.toContain('LIGHT_0003.fit')
})

test('mounts the capture routes', async () => {
	const { routes } = await import('./index')
	type Handler = (req: Request & { params: Record<string, string> }) => Response | Promise<Response>
	const call = (route: keyof typeof routes, method: 'GET' | 'POST', body?: unknown) =>
		Promise.resolve((routes[route] as Record<string, Handler>)[method](Object.assign(new Request('http://localhost/', { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params: { id: 'closed', deviceId: 'camera' } })))

	expect(await (await call('/api/captures', 'GET')).json()).toEqual({ sessions: [], frames: [] })
	expect((await call('/api/connections/:id/cameras/:deviceId', 'GET')).status).toBe(404)
	expect((await call('/api/connections/:id/cameras/:deviceId/capture/stop', 'POST', { sessionId: 'none' })).status).toBe(404)
	expect((await call('/api/connections/:id/cameras/:deviceId/capture/abort', 'POST', { sessionId: 'none' })).status).toBe(404)
})

// A frame sink that records every call, whose gate holds every frame from hold on until released.
function recordingSink(hold = Number.POSITIVE_INFINITY) {
	const calls: (readonly [string, ...unknown[]])[] = []
	const bytes = new Map<string, Uint8Array>()
	let gates = 0
	let release: (() => void) | undefined

	const sink: CaptureFrameSink = {
		wants: () => true,
		captured: (frame, data) => {
			calls.push(['captured', frame.frameId, frame.generation, data !== undefined])
			if (data) bytes.set(frame.frameId, data)
		},
		saved: (frameId, path) => calls.push(['saved', frameId, path]),
		saveFailed: (frameId) => calls.push(['saveFailed', frameId]),
		gate: (_connectionId, _deviceId, signal) => {
			if (++gates < hold) return undefined
			calls.push(['held', gates])
			return new Promise<void>((resolve) => {
				release = resolve
				signal.addEventListener('abort', () => resolve(), { once: true })
			})
		},
		captureEnded: (sessionId) => calls.push(['ended', sessionId]),
	}

	return { sink, calls, bytes, release: () => release?.() }
}

test('a frame sink receives every light frame of a preview-only capture with an owned copy of its bytes', async () => {
	const { id, cameraId, captures, session, frames, ended } = await setup()
	const { sink, calls, bytes } = recordingSink()
	captures.listenFrames(sink)

	captures.start(id, cameraId, request({ exposureMode: 'fixed', count: 4, output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(ended)
	await waitUntil(() => calls.some(([kind]) => kind === 'ended'))

	const { sessionId } = session()!
	expect(calls).toEqual([...[1, 2, 3, 4].map((generation) => ['captured', `${sessionId}:${generation}`, generation, true] as const), ['ended', sessionId]])
	expect(new Set(bytes.values().map((data) => data.buffer)).size).toBe(4)
	expect(bytes.values().every((data) => data.byteLength > 2880)).toBeTrue()
	expect(frames().length).toBeLessThanOrEqual(4)
})

test('a frame sink learns a saved light frame at its decoding and its file once written', async () => {
	const { id, cameraId, captures, session, ended } = await setup()
	const { sink, calls } = recordingSink()
	const capture = request({ exposureMode: 'fixed', count: 2, output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'sink-')), filenameTemplate: 'sink_{seq}', format: 'FITS' } })
	captures.listenFrames(sink)

	captures.start(id, cameraId, capture)
	await waitUntil(ended)
	await waitUntil(() => calls.some(([kind]) => kind === 'ended'))

	const { sessionId } = session()!
	expect(calls).toEqual([
		['captured', `${sessionId}:1`, 1, false],
		['saved', `${sessionId}:1`, join(capture.output.directory!, 'sink_0001.fit')],
		['captured', `${sessionId}:2`, 2, false],
		['saved', `${sessionId}:2`, join(capture.output.directory!, 'sink_0002.fit')],
		['ended', sessionId],
	])
})

test('a frame sink learns a failed write, and receives no frame of other frame types', async () => {
	const { id, cameraId, captures, session, ended } = await setup()
	const { sink, calls } = recordingSink()
	const blocker = join(mkdtempSync(join(root, 'sink-blocked-')), 'not-a-directory')
	writeFileSync(blocker, 'a file')
	captures.listenFrames(sink)

	captures.start(id, cameraId, request({ output: { mode: 'preview-save', directory: join(blocker, 'frames'), format: 'FITS' } }))
	await waitUntil(ended)
	await waitUntil(() => calls.some(([kind]) => kind === 'ended'))
	const failed = session()!.sessionId
	expect(calls.map(([kind]) => kind)).toEqual(['captured', 'saveFailed', 'ended'])
	expect(calls[1]).toEqual(['saveFailed', `${failed}:1`])

	calls.length = 0
	captures.start(id, cameraId, request({ frameType: 'DARK', output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => session()?.sessionId !== failed && ended())
	await waitUntil(() => calls.length > 0)
	expect(calls).toEqual([['ended', session()!.sessionId]])
})

test('the gate of a frame sink holds the next exposure until released, and a stop releases it', async () => {
	const { id, cameraId, captures, session, ended } = await setup()
	const { sink, calls, release } = recordingSink(2)
	captures.listenFrames(sink)

	captures.start(id, cameraId, request({ exposureMode: 'loop', output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => calls.some(([kind]) => kind === 'held'))
	await Bun.sleep(300)
	expect(session()).toMatchObject({ captured: 1 })

	release()
	await waitUntil(() => session()!.captured === 2)
	await waitUntil(() => calls.filter(([kind]) => kind === 'held').length === 2)

	expect(captures.stop(id, cameraId, { sessionId: session()!.sessionId }).status).toBe(204)
	await waitUntil(ended, 3000)
	expect(session()).toMatchObject({ phase: 'stopped', captured: 2 })
})

test('an abort releases the gate of a frame sink', async () => {
	const { id, cameraId, captures, session, ended } = await setup()
	const { sink, calls } = recordingSink(2)
	captures.listenFrames(sink)

	captures.start(id, cameraId, request({ exposureMode: 'loop', output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => calls.some(([kind]) => kind === 'held'))

	expect((await captures.abort(id, cameraId, { sessionId: session()!.sessionId })).status).toBe(204)
	await waitUntil(ended, 3000)
	expect(session()).toMatchObject({ phase: 'aborted', captured: 1 })
})

test('several frame sinks receive the frames they want, each with its own bytes, and a failing one stops none', async () => {
	const { id, cameraId, captures, session, ended } = await setup()
	const first = recordingSink()
	const second = recordingSink()
	const requests: unknown[] = []
	const declining: CaptureFrameSink = { ...recordingSink().sink, wants: (_connectionId, _deviceId, request) => (requests.push(request), false), captured: () => requests.push('captured') }
	const error = spyOn(console, 'error').mockImplementation(() => undefined)
	const failing: CaptureFrameSink = {
		...recordingSink().sink,
		captured: () => {
			throw new Error('sink failure')
		},
	}
	const detachFirst = captures.listenFrames(first.sink)
	captures.listenFrames(failing)
	captures.listenFrames(declining)
	captures.listenFrames(second.sink)

	captures.start(id, cameraId, request({ measure: true, output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => ended() && first.calls.some(([call]) => call === 'ended') && second.calls.some(([call]) => call === 'ended'))
	expect(session()).toMatchObject({ phase: 'completed', captured: 1 })
	expect(first.calls.filter(([call]) => call === 'captured')).toEqual(second.calls.filter(([call]) => call === 'captured'))
	const frameId = [...first.bytes.keys()][0]
	expect(first.bytes.get(frameId)).not.toBe(second.bytes.get(frameId))
	expect(first.bytes.get(frameId)).toEqual(second.bytes.get(frameId))
	expect(requests).toEqual([expect.objectContaining({ measure: true })])
	error.mockRestore()

	// Detaching one sink leaves the others listening.
	detachFirst()
	const before = first.calls.length
	captures.start(id, cameraId, request({ output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => second.calls.filter(([call]) => call === 'ended').length === 2)
	expect(first.calls).toHaveLength(before)
}, 30000)

test('a failing frame sink never fails the capture, and a detached one receives nothing', async () => {
	const { id, cameraId, captures, session, frames, ended } = await setup()
	const fail = () => {
		throw new Error('sink failure')
	}
	const error = spyOn(console, 'error').mockImplementation(() => undefined)
	const detach = captures.listenFrames({ wants: () => true, captured: fail, saved: fail, saveFailed: fail, gate: () => Promise.reject(new Error('gate failure')), captureEnded: fail })

	captures.start(id, cameraId, request({ exposureMode: 'fixed', count: 2, output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'sink-failing-')), format: 'FITS' } }))
	await waitUntil(ended)
	await waitUntil(() => frames().some((frame) => frame.generation === 2 && frame.file === 'saved'))
	expect(session()).toMatchObject({ phase: 'completed', captured: 2, saved: 2 })
	expect(error).toHaveBeenCalled()
	error.mockRestore()

	const { sink, calls } = recordingSink()
	captures.listenFrames(sink)()
	detach()
	captures.start(id, cameraId, request({ output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => session()?.captured === 1 && ended())
	expect(calls).toEqual([])
})

// Reserves the camera for a caller composing tools, released after the test.
function reserve(operations: OperationRegistry, camera: Camera) {
	const reserved = operations.arbiter.reserve({ id: 'composition', kind: 'test' }, [{ key: resourceKey(camera), device: camera }])
	if (!reserved.ok) throw new Error('the camera could not be reserved')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	return { reservation: reserved.reservation }
}

// Admits a capture and fails the test when it is refused.
function admitted(captures: CameraCaptures, id: string, cameraId: string, capture: CaptureStartRequest, options?: CaptureAdmissionOptions) {
	const admission = captures.admit(id, cameraId, capture, options)
	if (!admission.ok) throw new Error(admission.error)
	return admission
}

test('a capture admitted under a reservation runs while a manual capture is refused', async () => {
	const { id, cameraId, captures, operations, camera } = await setup()
	const invocation = reserve(operations, camera)

	expect(captures.start(id, cameraId, request()).status).toBe(409)
	const admission = admitted(captures, id, cameraId, request(), { invocation })
	expect(await admission.started).toMatchObject({ ok: true })
	expect(await admission.ended).toMatchObject({ sessionId: admission.sessionId, phase: 'completed', captured: 1, saved: 1 })
	expect(operations.arbiter.availability(resourceKey(camera))).toBe('reserved')
	expect(captures.start(id, cameraId, request()).status).toBe(409)
})

test('a repeated token answers the capture it started, and another token is refused while it runs', async () => {
	const { id, cameraId, captures, operationEvents } = await setup()
	const capture = request({ exposureTime: 1 })

	const first = admitted(captures, id, cameraId, capture)
	const repeated = captures.start(id, cameraId, capture)
	expect(repeated.status).toBe(202)
	expect(await repeated.json()).toEqual({ sessionId: first.sessionId, operationId: first.operationId })
	expect(captures.admit(id, cameraId, capture)).toMatchObject({ ok: true, sessionId: first.sessionId, repeated: true })
	expect(captures.admit(id, cameraId, request())).toMatchObject({ ok: false, status: 409, code: 'busy' })

	expect(await first.ended).toMatchObject({ phase: 'completed', captured: 1 })
	expect(operationEvents.filter((event) => event.operation.kind === 'camera.capture' && event.operation.state === 'running')).toHaveLength(1)
})

test('a late stop of an ended session never reaches the session that replaced it, which keeps the end of the first', async () => {
	const { id, cameraId, captures, session } = await setup()
	const capture = request()

	const first = admitted(captures, id, cameraId, capture)
	const ended = await first.ended
	const second = admitted(captures, id, cameraId, request({ exposureMode: 'loop', output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => session()?.sessionId === second.sessionId && session()!.captured >= 1)

	expect(captures.stopSession(first.sessionId)).toBeFalse()
	expect(captures.stop(id, cameraId, { sessionId: first.sessionId }).status).toBe(404)
	expect(await captures.abortSession(first.sessionId)).toBe('notRunning')
	expect(session()).toMatchObject({ sessionId: second.sessionId, stopping: false })

	expect(await first.ended).toBe(ended)
	expect(captures.admit(id, cameraId, capture)).toMatchObject({ ok: true, sessionId: first.sessionId, repeated: true })
	expect(await captures.abortSession(second.sessionId)).toBe('aborted')
	expect(await second.ended).toMatchObject({ phase: 'aborted' })
})

test('a stop during an exposure keeps its frame, and a failed write ends the capture as failed', async () => {
	const { id, cameraId, captures, session } = await setup()

	const stopped = admitted(captures, id, cameraId, request({ exposureMode: 'loop', exposureTime: 1 }))
	await waitUntil(() => session()?.phase === 'exposing')
	expect(captures.stopSession(stopped.sessionId)).toBeTrue()
	expect(await stopped.ended).toMatchObject({ phase: 'stopped', captured: 1, saved: 1 })

	const blocker = join(mkdtempSync(join(root, 'admit-blocked-')), 'not-a-directory')
	writeFileSync(blocker, 'a file')
	const failed = admitted(captures, id, cameraId, request({ output: { mode: 'preview-save', directory: join(blocker, 'frames'), format: 'FITS' } }))
	expect(await failed.ended).toMatchObject({ phase: 'failed', reason: 'commandFailed', captured: 1, saved: 0 })
})

test('the gate of the caller holds each next frame, and its failure ends the capture', async () => {
	const { id, cameraId, captures, session } = await setup()
	const generations: number[] = []
	let release: VoidFunction | undefined

	const held = admitted(captures, id, cameraId, request({ exposureMode: 'loop', output: { mode: 'preview-only', format: 'FITS' } }), {
		beforeFrame: ({ generation }, signal) => {
			generations.push(generation)
			if (generation < 2) return Promise.resolve(undefined)
			const { promise, resolve } = Promise.withResolvers<undefined>()
			release = () => resolve(undefined)
			signal.addEventListener('abort', () => resolve(undefined), { once: true })
			return promise
		},
	})

	await waitUntil(() => release !== undefined)
	await Bun.sleep(300)
	expect(session()).toMatchObject({ sessionId: held.sessionId, captured: 1 })

	release!()
	await waitUntil(() => generations.length === 3)
	expect(session()!.captured).toBe(2)
	expect(captures.stopSession(held.sessionId)).toBeTrue()
	expect(await held.ended).toMatchObject({ phase: 'stopped', captured: 2 })

	const refused = admitted(captures, id, cameraId, request({ exposureMode: 'fixed', count: 3, output: { mode: 'preview-only', format: 'FITS' } }), {
		beforeFrame: ({ generation }) => Promise.resolve(generation === 2 ? failedOperationResult('unexpectedState', 'not now') : undefined),
	})
	expect(await refused.ended).toMatchObject({ phase: 'failed', reason: 'unexpectedState', error: 'not now', captured: 1 })
})

test('the gates of the capturer answer for a frame of a capture last, after the gate of its caller', async () => {
	const { id, cameraId, captures } = await setup()
	const order: string[] = []
	captures.gateFrames(() => {
		order.push('capturer')
		return Promise.resolve(undefined)
	})

	const held = admitted(captures, id, cameraId, request({ output: { mode: 'preview-only', format: 'FITS' } }), {
		beforeFrame: () => {
			order.push('caller')
			return Promise.resolve(undefined)
		},
	})
	expect(await held.ended).toMatchObject({ phase: 'completed', captured: 1 })
	expect(order).toEqual(['caller', 'capturer'])
})

test('a light capture whose snooped mount was stopped at a limit fails before its next frame', async () => {
	let stopped: string | undefined
	const { manager, client, id, cameraId, captures } = await setup({ stoppedAt: () => stopped })
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected)

	const preview = { mode: 'preview-only', format: 'FITS' } as const
	const generations: number[] = []
	const loop = admitted(captures, id, cameraId, request({ exposureMode: 'loop', snoop: { mount: { connectionId: id, deviceId: mountId } }, output: preview }), {
		beforeFrame: ({ generation }) => {
			generations.push(generation)
			if (generation === 2) stopped = 'below the horizon of Home (32.0° at azimuth 112.0°)'
			return Promise.resolve(undefined)
		},
	})
	expect(await loop.ended).toMatchObject({ phase: 'failed', reason: 'unexpectedState', error: `${mount.name} stopped tracking at a limit: it pointed below the horizon of Home (32.0° at azimuth 112.0°)`, captured: 1 })

	// A dark takes no light, and a capture that snoops no mount knows of none.
	expect(await admitted(captures, id, cameraId, request({ frameType: 'DARK', snoop: { mount: { connectionId: id, deviceId: mountId } }, output: preview })).ended).toMatchObject({ phase: 'completed', captured: 1 })
	expect(await admitted(captures, id, cameraId, request({ output: preview })).ended).toMatchObject({ phase: 'completed', captured: 1 })
})

test('a light capture whose mount a limit stopped while a gate of the capturer waited exposes nothing', async () => {
	let stopped: string | undefined
	const { manager, client, id, cameraId, captures } = await setup({ stoppedAt: () => stopped })
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected)

	// The dome turns for a while, and the mount reaches a limit meanwhile.
	captures.gateFrames(async () => {
		await Bun.sleep(50)
		stopped = 'below the horizon of Home (32.0° at azimuth 112.0°)'
		return undefined
	})

	const directory = mkdtempSync(join(root, 'limit-gated-'))
	const capture = admitted(captures, id, cameraId, request({ snoop: { mount: { connectionId: id, deviceId: mountId } }, output: { mode: 'preview-save', directory, format: 'FITS' } }))
	expect(await capture.ended).toMatchObject({ phase: 'failed', reason: 'unexpectedState', error: expect.stringContaining('stopped tracking at a limit'), captured: 0, saved: 0 })
	expect(readdirSync(directory)).toEqual([])
})

test('a capture still giving back what it held after its last frame counts no frame of a tool and answers no stop', async () => {
	const finished = Promise.withResolvers<void>()
	const plan: CaptureDitherPlan = { ok: true, everyFrames: 10, dither: () => Promise.resolve({ ok: true, value: undefined }), finish: () => finished.promise, lend: () => ({ ok: true }) }
	const { id, cameraId, captures, operations, camera, session, frames } = await setup(undefined, { prepare: () => plan })
	const { sink, calls } = recordingSink()
	captures.listenFrames(sink)
	const dither: CaptureDither = { method: 'mount', movement: 'slew', everyFrames: 10, mount: { connectionId: id, deviceId: 'mount' }, amount: 5, raOnly: false, pattern: 'random', settleTime: 0 }

	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'fixed', count: 1, dither, output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(() => calls.some(([kind]) => kind === 'ended') && frames().length === 1 && operations.available(camera))
	expect(session()).toMatchObject({ sessionId: capture.sessionId, captured: 1 })
	expect(session()!.endedAt).toBeUndefined()

	// A tool takes the camera while the dithers give back what they held: its frame is its own.
	const borrowed = await captures.capturer.start(operations.scope(), camera, { ...structuredClone(DEFAULT_CAMERA_CAPTURE_START), exposureTime: 0.05, exposureTimeUnit: 'second', width: 16, height: 16, subframe: true }).result
	expect(borrowed.ok).toBeTrue()
	await Bun.sleep(200)
	expect(session()).toMatchObject({ captured: 1 })
	expect(calls.map(([kind]) => kind)).toEqual(['captured', 'ended'])
	expect(frames()).toHaveLength(1)

	// No stop, abort, or resume reaches it, a pause learns its end, and a new capture of the camera waits for it.
	expect(captures.stop(id, cameraId, { sessionId: capture.sessionId }).status).toBe(404)
	expect(captures.stopSession(capture.sessionId)).toBeFalse()
	expect((await captures.abort(id, cameraId, { sessionId: capture.sessionId })).status).toBe(404)
	expect(await captures.abortSession(capture.sessionId)).toBe('notRunning')
	expect(captures.resume(id, cameraId, { sessionId: capture.sessionId }).status).toBe(404)
	const paused = captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation: toolReservation(operations) }, new AbortController().signal)
	expect(captures.start(id, cameraId, request()).status).toBe(409)

	finished.resolve()
	expect(await capture.ended).toMatchObject({ phase: 'completed', stopping: false, captured: 1 })
	expect(await paused).toMatchObject({ status: 'captureEnded', session: { sessionId: capture.sessionId, phase: 'completed' } })
})

// Opens a reservation a tool would pause captures for, released after the test.
function toolReservation(operations: OperationRegistry, id: string = Bun.randomUUIDv7()) {
	const reserved = operations.arbiter.reserve({ id, kind: 'mount.meridianFlip' }, [])
	if (!reserved.ok) throw new Error('reservation refused')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	return reserved.reservation
}

test('a paused capture lends its camera to a tool, counts none of its frames, and resumes the same session', async () => {
	const { id, cameraId, captures, operations, camera, session, frames } = await setup()
	const reservation = toolReservation(operations)
	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }))
	await capture.started

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	expect(session()).toMatchObject({ phase: 'paused', suspension: { holder: 'Meridian Flip Executor', state: 'suspended' } })
	expect(operations.arbiter.reservationOwnerOf(resourceKey(camera))?.id).toBe(reservation.ownerId)
	expect(captures.start(id, cameraId, request()).status).toBe(409)

	// A frame of the tool through the shared capturer under the reservation is not one of the capture's.
	const captured = session()!.captured
	const borrowed = await captures.capturer.start(operations.scope({ reservation }), camera, { ...structuredClone(DEFAULT_CAMERA_CAPTURE_START), exposureTime: 0.05, exposureTimeUnit: 'second', width: 16, height: 16, subframe: true }).result
	expect(borrowed.ok).toBeTrue()
	expect(session()!.captured).toBe(captured)

	expect(suspended.handle.resume()).toBe('resumed')
	await waitUntil(() => session()!.captured >= captured + 2)
	expect(captures.stopSession(capture.sessionId)).toBeTrue()

	const ended = await capture.ended
	expect(ended).toMatchObject({ sessionId: capture.sessionId, phase: 'stopped' })
	expect(ended.suspension).toBeUndefined()
	expect(ended.saved).toBe(ended.captured)
	// The file sequence goes on across the pause.
	const generations = frames()
		.filter((frame) => frame.sessionId === capture.sessionId && frame.file === 'saved')
		.map((frame) => frame.generation)
	expect(generations).toEqual(generations.toSorted((a, b) => a - b))
})

test('a released capture stays paused until the operator resumes it', async () => {
	const { id, cameraId, captures, operations, camera, session } = await setup()
	const reservation = toolReservation(operations)
	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }))
	await capture.started

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	const resume = (sessionId: string) => captures.resume(id, cameraId, { sessionId })

	expect(resume(capture.sessionId).status).toBe(409)
	expect(suspended.handle.release()).toBe('released')
	expect(session()).toMatchObject({ phase: 'paused', suspension: { state: 'released' } })
	expect(operations.arbiter.availability(resourceKey(camera))).toBe('leased')
	expect(resume('another').status).toBe(404)
	expect(resume(capture.sessionId).status).toBe(204)
	expect(resume(capture.sessionId).status).toBe(409)

	const captured = session()!.captured
	await waitUntil(() => session()!.captured > captured)
	await captures.abortSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'aborted' })
})

test('a capture released while the tool still holds its camera waits for the operator, who resumes it once it can', async () => {
	const { id, cameraId, captures, operations, camera, session } = await setup()
	const reservation = toolReservation(operations)
	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }))
	await capture.started

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	// An exposure of the tool still holds the camera when it gives the capture back.
	const borrowed = captures.capturer.start(operations.scope({ reservation }), camera, { ...structuredClone(DEFAULT_CAMERA_CAPTURE_START), exposureTime: 1, exposureTimeUnit: 'second', width: 16, height: 16, subframe: true })
	await waitUntil(() => operations.arbiter.availability(resourceKey(camera)) === 'leased' && !operations.admits(camera, { reservation }))
	expect(suspended.handle.release()).toBe('busy')
	expect(session()).toMatchObject({ phase: 'paused', suspension: { state: 'released' } })

	const resume = () => captures.resume(id, cameraId, { sessionId: capture.sessionId })
	expect(await resume().json()).toMatchObject({ code: 'busy', error: 'The camera cannot be taken back now' })
	await borrowed.result
	expect(resume().status).toBe(204)

	await captures.abortSession(capture.sessionId)
	expect(await capture.ended).toMatchObject({ phase: 'aborted' })
})

test('a stop while paused ends the capture and the handle reports it ended', async () => {
	const { id, cameraId, captures, operations } = await setup()
	const reservation = toolReservation(operations)
	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }))
	await capture.started

	const suspended = await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation }, new AbortController().signal)
	if (!('status' in suspended) || suspended.status !== 'suspended') throw new Error('not suspended')

	captures.stopSession(capture.sessionId)
	expect(await suspended.handle.ended).toMatchObject({ phase: 'stopped' })
	expect(suspended.handle.resume()).toBe('ended')
	expect(await captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Meridian Flip Executor', reservation }, new AbortController().signal)).toMatchObject({ status: 'captureEnded', session: { phase: 'stopped' } })
})

test('a pause is refused for an unknown session, another tool, or a capture of a reservation, and repeated for the same tool', async () => {
	const { id, cameraId, captures, operations, camera } = await setup()
	const reservation = toolReservation(operations)
	const signal = new AbortController().signal

	expect(await captures.suspendForMotion('unknown', { id: 'flip', holder: 'Flip', reservation }, signal)).toMatchObject({ ok: false, code: 'notFound' })

	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }))
	await capture.started
	const first = captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Flip', reservation }, signal)
	expect(captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Flip', reservation }, signal)).toBe(first)
	expect(await captures.suspendForMotion(capture.sessionId, { id: 'other', holder: 'Other', reservation }, signal)).toMatchObject({ ok: false, code: 'busy' })
	expect(await first).toMatchObject({ status: 'suspended' })
	await captures.abortSession(capture.sessionId)
	await capture.ended
	reservation.release()

	const invocation = reserve(operations, camera)
	const automated = admitted(captures, id, cameraId, request({ exposureMode: 'loop' }), { invocation })
	await automated.started
	expect(await captures.suspendForMotion(automated.sessionId, { id: 'flip', holder: 'Flip', reservation: toolReservation(operations) }, signal)).toMatchObject({ ok: false, code: 'unsupported' })
	await captures.abortSession(automated.sessionId)
	await automated.ended
})

test('a withdrawn pause lets the capture go on', async () => {
	const { id, cameraId, captures, operations, session } = await setup()
	const reservation = toolReservation(operations)
	const capture = admitted(captures, id, cameraId, request({ exposureMode: 'fixed', count: 3 }))
	await capture.started
	const withdraw = new AbortController()

	const pending = captures.suspendForMotion(capture.sessionId, { id: 'flip', holder: 'Flip', reservation }, withdraw.signal)
	withdraw.abort()
	expect(await pending).toEqual({ status: 'withdrawn' })
	expect(await capture.ended).toMatchObject({ phase: 'completed', captured: 3 })
	expect(session()?.suspension).toBeUndefined()
})
