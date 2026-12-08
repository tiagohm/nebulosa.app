import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { analyzeFlat } from 'nebulosa/src/imaging/analysis/flat/flat'
import { measureFlatSequenceFrame } from 'nebulosa/src/imaging/analysis/flat/sequence'
import { generateSyntheticFlatImage } from 'nebulosa/src/imaging/synthetic/flat'
import type { CalibrationTarget } from './calibrationlibrary.compatibility'
import { CaptureFrameRegistry, type LightFrameRecord } from './captureframes'
import { CameraCaptures } from './captures'
import { ConnectionManager } from './connection'
import { CoverCommands } from './covers'
import { AppDatabase } from './database'
import { NO_EQUIPMENT } from './equipment'
import { FlatPanelCommands } from './flatpanels'
import { type FlatWizardFilter, FlatWizardSessions } from './flatwizard'
import type { FlatFrameContext, FlatFrameMeasurement, FlatMeasurementOptions } from './flatwizard.analysis'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { slotName } from './focusoffsets'
import { ImageStore } from './images'
import { type MatchedFlatsEvent, type MatchedFlatsPlan, type MatchedFlatsRequest, MatchedFlatsSessions } from './matchedflats'
import { OperationRegistry } from './operations'
import { RotatorCommands } from './rotators'
import { WheelCommands } from './wheels'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-matched-flats-'))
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

// Analyzer standing for the worker: a noise-free synthetic flat of 100000 DN per second over a pedestal of 1000 DN.
const analyzer = {
	measure: (_: string, context: FlatFrameContext, options: FlatMeasurementOptions, sample: boolean): Promise<FlatFrameMeasurement> => {
		const image = { ...generateSyntheticFlatImage({ width: 32, height: 24, bias: 1000, signal: 100000 * context.exposure!, vignetting: 0, lowerClip: 0, upperClip: 65535, quantizationStep: 1 }), digitalRange: [0, 65535] as const }
		const frame = { ...context, image }
		if (!sample) return Promise.resolve({ analysis: analyzeFlat({ frame }, { ...options, maps: 'none' }) })
		const measured = measureFlatSequenceFrame({ frame }, { analysis: options })
		return Promise.resolve({ analysis: measured.analysis, sample: measured })
	},
}

// One frame through a filter, reaching its target [20000, 30000] DN at about 0.24 s.
const FILTER: Omit<FlatWizardFilter, 'slot' | 'name'> = { count: 1, initialExposure: 0.1, minimumExposure: 0.01, maximumExposure: 2, targetRange: [20000, 30000], brightness: 40 }

// Reserves devices for a caller composing the tools, as a sequence at the end of the night does; released after the test.
function reserveFor(operations: OperationRegistry, ...devices: readonly Device[]) {
	const reserved = operations.arbiter.reserve(
		{ id: Bun.randomUUIDv7(), kind: 'test' },
		devices.map((device) => ({ key: resourceKey(device), device })),
	)
	if (!reserved.ok) throw new Error('not reserved')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	return { reservation: reserved.reservation }
}

async function setup(lights: LightFrameRecord[] = [], masters: (target: CalibrationTarget) => readonly (number | undefined)[] = () => []) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const resolve = (connectionId: string) => manager.client(connectionId)
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const frames = new CaptureFrameRegistry(images, () => {}, { database: AppDatabase.memory() })
	disposables.push(frames)
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frames, () => {}, mkdtempSync(join(root, 'captures-')))
	disposables.push(captures)
	const focusers = new FocuserCommands(manager.devices, resolve, operations, new FocuserBacklashStore(AppDatabase.memory()))
	const wheels = new WheelCommands(manager.devices, resolve, operations, focusers)
	const panels = new FlatPanelCommands(manager.devices, resolve, operations)
	const covers = new CoverCommands(manager.devices, resolve, operations)
	const rotators = new RotatorCommands(manager.devices, resolve, operations)
	disposables.push(focusers, wheels, panels, covers, rotators)
	const equipment = { ...NO_EQUIPMENT, resolvedEquipment: () => 'camera-equipment' }
	const flatWizard = new FlatWizardSessions(manager.devices, resolve, operations, captures.capturer, wheels.changer, panels.commander, covers.commander, images, frames, analyzer, () => {}, undefined, undefined, undefined, equipment)

	const listed = manager.devices.list(client)
	const idOf = (type: string) => listed.find((device) => device.type === type)!.id
	const [cameraId, wheelId, panelId, rotatorId] = [idOf('camera'), idOf('wheel'), idOf('flatPanel'), idOf('rotator')]
	for (const deviceId of [cameraId, wheelId, panelId, rotatorId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const panel = manager.devices.device(client, 'flatPanel', panelId)!
	const rotator = manager.devices.device(client, 'rotator', rotatorId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > 2 && panel.connected && panel.intensity.max > 0 && rotator.connected && operations.available(camera) && operations.available(rotator))

	// The rotator angle every Flat Wizard session found when it was admitted.
	const angles: number[] = []
	const wizard = {
		admit: (...args: Parameters<FlatWizardSessions['admit']>) => {
			angles.push(rotator.angle.value)
			return flatWizard.admit(...args)
		},
		interrupt: (sessionId: string) => flatWizard.interrupt(sessionId),
	}
	const events: MatchedFlatsEvent[] = []
	const matchedFlats = new MatchedFlatsSessions(
		manager.devices,
		resolve,
		operations,
		{ lights: () => lights },
		{ resolvePreview: (target) => Promise.resolve({ candidates: masters(target).map((angle) => ({ kind: 'flat', metadata: { rotatorAngle: { value: angle } } }) as never) }) },
		wizard,
		rotators.commander,
		equipment,
		(event) => events.push(event),
	)

	const request = (configurations: MatchedFlatsRequest['configurations']): MatchedFlatsRequest => ({
		token: Bun.randomUUIDv7(),
		configurations,
		wizard: { settleTime: 0, directory: mkdtempSync(join(root, 'flats-')), effectiveClip: 65535, maximumTrials: 6, maximumRejections: 2 },
		panel: { connectionId: id, deviceId: panelId },
		wheel: { connectionId: id, deviceId: wheelId },
		rotator: { connectionId: id, deviceId: rotatorId },
	})
	const summary = () => events.at(-1)?.session
	const ended = () => summary()?.endedAt !== undefined
	// Connects the cover of the simulator.
	const withCover = async () => {
		const coverId = idOf('cover')
		manager.devices.switch(client, coverId, true)
		const cover = manager.devices.device(client, 'cover', coverId)!
		await waitUntil(() => cover.connected && operations.available(cover))
		return { cover, coverDevice: { connectionId: id, deviceId: coverId } }
	}
	return { id, cameraId, operations, captures, flatWizard, matchedFlats, camera, wheel, panel, rotator, angles, request, summary, ended, withCover }
}

test('the plan groups the saved lights and counts the flat masters the library matches to each filter', async () => {
	const capture = { binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '' }
	const lights: LightFrameRecord[] = [
		{ frameId: 'a', time: 1, capture: { ...capture, filter: 'L', rotator: { angle: 10 } }, geometry: { width: 1280, height: 1024, channels: 1 } },
		{ frameId: 'b', time: 2, capture: { ...capture, filter: 'R', rotator: { angle: 10 } } },
		{ frameId: 'c', time: 3 },
	]
	// The library matches L to a master at the angle of its lights and to one that records no angle.
	const angles: (number | undefined)[] = []
	const { id, cameraId, matchedFlats } = await setup(lights, (target) => (angles.push(target.rotatorAngle), target.filter === 'L' ? [10.2, undefined] : []))
	const plan = (await (await matchedFlats.plan(id, cameraId, 0)).json()) as MatchedFlatsPlan
	expect(plan.unrecorded).toBe(1)
	expect(plan.configurations).toHaveLength(1)
	expect(plan.configurations[0].filters.map((filter) => [filter.name, filter.masters, filter.unknownAngleMasters])).toEqual([
		['L', 1, 1],
		['R', undefined, undefined],
	])
	expect(angles).toEqual([10])
}, 60000)

test('each configuration turns the rotator back to the angle of its lights before its flats, all under one reservation', async () => {
	const { id, cameraId, operations, matchedFlats, wheel, rotator, angles, request, summary, ended } = await setup()
	const [first, second] = [slotName(wheel, 1), slotName(wheel, 2)]
	const response = matchedFlats.start(
		id,
		cameraId,
		request([
			{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', rotatorAngle: 30, filters: [{ ...FILTER, name: first }] },
			{
				key: 'b',
				binX: 1,
				binY: 1,
				gain: 0,
				offset: 0,
				readoutMode: '',
				rotatorAngle: 60,
				filters: [
					{ ...FILTER, name: second },
					{ ...FILTER, name: 'Not on the wheel' },
				],
			},
		]),
	)
	expect(response.status).toBe(202)
	await waitUntil(() => summary()?.state === 'running' && summary()!.configurations[0].state === 'taking', 60000)
	expect(operations.arbiter.availability(resourceKey(rotator))).toBe('reserved')
	await waitUntil(ended, 120000)

	expect(summary()).toMatchObject({ state: 'completed' })
	expect(summary()!.configurations.map((run) => [run.state, run.accepted])).toEqual([
		['completed', 1],
		['completed', 1],
	])
	expect(summary()!.configurations[1].error).toBe('Not on the wheel is not on the wheel now')
	expect(angles.map((angle) => Math.round(angle))).toEqual([30, 60])
	expect(operations.available(rotator)).toBeTrue()
}, 180000)

test('a configuration without a filter on the wheel is skipped, and a stop ends the run', async () => {
	const { id, cameraId, matchedFlats, wheel, request, summary, ended } = await setup()
	const filter = { ...FILTER, name: slotName(wheel, 1), count: 3 }
	const started = (await matchedFlats
		.start(
			id,
			cameraId,
			request([
				{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [{ ...FILTER, name: 'Nowhere' }] },
				{ key: 'b', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
				{ key: 'c', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
			]),
		)
		.json()) as { sessionId: string }

	await waitUntil(() => summary()?.configurations[1].state === 'taking', 60000)
	expect(summary()!.configurations[0]).toMatchObject({ state: 'skipped' })
	expect((await matchedFlats.stop(started.sessionId)).status).toBe(204)
	await waitUntil(ended)
	expect(summary()).toMatchObject({ state: 'cancelled' })
	expect(summary()!.configurations.map((run) => run.state)).toEqual(['skipped', 'cancelled', 'cancelled'])
	expect((await matchedFlats.stop(started.sessionId)).status).toBe(404)
}, 180000)

test('a Flat Wizard session cancelled from outside the run ends the run, and no further configuration starts', async () => {
	const { id, cameraId, flatWizard, matchedFlats, wheel, angles, request, summary, ended } = await setup()
	const filter = { ...FILTER, name: slotName(wheel, 1), count: 3 }
	const response = matchedFlats.start(
		id,
		cameraId,
		request([
			{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
			{ key: 'b', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
		]),
	)
	expect(response.status).toBe(202)

	await waitUntil(() => summary()?.configurations[0].state === 'taking' && summary()!.configurations[0].sessionId !== undefined, 60000)
	expect(await flatWizard.interrupt(summary()!.configurations[0].sessionId!)).toBeTrue()
	await waitUntil(ended)
	expect(summary()).toMatchObject({ state: 'cancelled' })
	expect(summary()!.configurations.map((run) => run.state)).toEqual(['cancelled', 'cancelled'])
	expect(angles).toHaveLength(1)
}, 180000)

test('an angle without a rotator is refused', async () => {
	const { id, cameraId, matchedFlats, request } = await setup()
	const { rotator: _, ...body } = request([{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', rotatorAngle: 30, filters: [FILTER] }])
	expect(matchedFlats.start(id, cameraId, body).status).toBe(422)
}, 60000)

test('a cover that cannot be opened and closed is refused before the rotator turns', async () => {
	const { id, cameraId, operations, matchedFlats, camera, rotator, angles, request, withCover } = await setup()
	const { cover, coverDevice } = await withCover()
	Object.assign(cover, { canPark: false })
	const angle = rotator.angle.value
	const body = { ...request([{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', rotatorAngle: angle + 30, filters: [FILTER] }]), cover: coverDevice }

	expect(matchedFlats.admit(id, cameraId, body)).toMatchObject({ ok: false, status: 422, code: 'unsupported' })
	await Bun.sleep(100)
	expect(rotator.angle.value).toBe(angle)
	expect(angles).toBeEmpty()
	for (const device of [camera, rotator, cover]) expect(operations.available(device)).toBeTrue()
}, 60000)

test('a run admitted under a reservation turns the rotator and takes its flats inside it, and leaves it held', async () => {
	const { id, cameraId, operations, matchedFlats, camera, wheel, panel, rotator, angles, request } = await setup()
	const reserve = (...devices: readonly Device[]) => reserveFor(operations, ...devices)

	// A reservation without the panel cannot take the run.
	const partial = reserve(camera, wheel, rotator)
	const body = request([{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', rotatorAngle: 45, filters: [{ ...FILTER, name: slotName(wheel, 1) }] }])
	expect(matchedFlats.admit(id, cameraId, body, partial)).toMatchObject({ ok: false, status: 409, code: 'busy' })
	partial.reservation.release()

	const invocation = reserve(camera, wheel, panel, rotator)
	const admitted = matchedFlats.admit(id, cameraId, body, invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	expect(admitted.repeated).toBeFalse()
	expect(matchedFlats.admit(id, cameraId, body, invocation)).toMatchObject({ ok: true, sessionId: admitted.sessionId, repeated: true })

	const summary = await admitted.ended
	expect(summary).toMatchObject({ sessionId: admitted.sessionId, state: 'completed' })
	expect(summary.configurations.map((run) => [run.state, run.accepted])).toEqual([['completed', 1]])
	expect(angles.map((angle) => Math.round(angle))).toEqual([45])
	for (const device of [camera, wheel, panel, rotator]) expect(operations.reserves(device, invocation)).toBeTrue()
	expect(operations.admits(camera, invocation)).toBeTrue()
	invocation.reservation.release()
	expect(operations.available(rotator)).toBeTrue()
}, 180000)

test('under a reservation, configurations through several filters without a wheel are refused before anything moves', async () => {
	const { id, cameraId, operations, matchedFlats, camera, panel, rotator, request } = await setup()
	const invocation = reserveFor(operations, camera, panel, rotator)
	const { wheel: _, ...body } = request([
		{
			key: 'a',
			binX: 1,
			binY: 1,
			gain: 0,
			offset: 0,
			readoutMode: '',
			filters: [
				{ ...FILTER, name: 'L' },
				{ ...FILTER, name: 'R' },
			],
		},
	])
	expect(matchedFlats.admit(id, cameraId, body, invocation)).toMatchObject({ ok: false, status: 422, code: 'unsupported' })
	for (const device of [camera, panel, rotator]) expect(operations.admits(device, invocation)).toBeTrue()
}, 60000)

test('interrupting a run admitted under a reservation ends it and leaves the reservation held', async () => {
	const { id, cameraId, operations, matchedFlats, camera, wheel, panel, rotator, request, summary } = await setup()
	const invocation = reserveFor(operations, camera, wheel, panel, rotator)
	const filter = { ...FILTER, name: slotName(wheel, 1), count: 3 }
	const admitted = matchedFlats.admit(
		id,
		cameraId,
		request([
			{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
			{ key: 'b', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [filter] },
		]),
		invocation,
	)
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => summary()?.configurations[0].state === 'taking', 60000)

	expect(await matchedFlats.interrupt(admitted.sessionId)).toBeTrue()
	expect(await admitted.ended).toMatchObject({ state: 'cancelled' })
	expect(await matchedFlats.interrupt(admitted.sessionId)).toBeFalse()
	for (const device of [camera, wheel, panel, rotator]) expect(operations.admits(device, invocation)).toBeTrue()
}, 120000)

test('one reservation takes the lights, then the flats matched to them', async () => {
	const { id, cameraId, operations, captures, matchedFlats, camera, wheel, panel, rotator, request } = await setup()
	const invocation = reserveFor(operations, camera, wheel, panel, rotator)
	const directory = mkdtempSync(join(root, 'lights-'))
	const lights = captures.admit(
		id,
		cameraId,
		{ token: Bun.randomUUIDv7(), exposureMode: 'single', count: 1, delay: 0, exposureTime: 0.05, frameType: 'LIGHT', gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 32, height: 32, frameFormat: '', output: { mode: 'preview-save', directory, format: 'FITS' } },
		{ invocation },
	)
	if (!lights.ok) throw new Error(lights.error)
	expect(await lights.ended).toMatchObject({ phase: 'completed', saved: 1 })

	const flats = matchedFlats.admit(id, cameraId, request([{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', filters: [{ ...FILTER, name: slotName(wheel, 1) }] }]), invocation)
	if (!flats.ok) throw new Error(flats.error)
	expect(await flats.ended).toMatchObject({ state: 'completed' })
	for (const device of [camera, wheel, panel, rotator]) expect(operations.reserves(device, invocation)).toBeTrue()
}, 180000)
