import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Device } from 'nebulosa/src/devices/indi/device'
import { failedOperationResult, type OperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { analyzeFlat } from 'nebulosa/src/imaging/analysis/flat/flat'
import { measureFlatSequenceFrame } from 'nebulosa/src/imaging/analysis/flat/sequence'
import type { FlatAnalysis } from 'nebulosa/src/imaging/analysis/flat/types'
import { generateSyntheticFlatImage } from 'nebulosa/src/imaging/synthetic/flat'
import type { FlatFrameRegistration, FlatSessionEnd } from './calibrationlibrary'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures } from './captures'
import { ConnectionManager } from './connection'
import { CoverCommands } from './covers'
import { AppDatabase } from './database'
import { NO_EQUIPMENT } from './equipment'
import { insertEquipment } from './equipment.fixture'
import { FlatPanelCommands } from './flatpanels'
import { type FlatWizardEvent, type FlatWizardFilter, type FlatWizardRequest, type FlatWizardSession, FlatWizardSessions, finalVerdict, filterName, publishFrame } from './flatwizard'
import type { FlatFrameContext, FlatFrameMeasurement, FlatMeasurementOptions } from './flatwizard.analysis'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import { ImageStore } from './images'
import { OperationRegistry } from './operations'
import { TrainedFlatStore } from './trainedflats.store'
import { WheelCommands } from './wheels'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-flatwizard-test-'))
const disposables: Disposable[] = []

// Equipment the test camera resolves to.
const CATALOG_CAMERA = 'catalog-camera'
const CATALOG_PANEL = 'catalog-panel'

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

// Pedestal of the synthetic flats, in DN.
const PEDESTAL = 1000

// Analyzer standing for the worker: measures a noise-free synthetic flat whose median is PEDESTAL plus rate times
// the exposure (rate in DN per second, from the frame context) up to the ceiling of the sensor, and records the bytes
// of every file it was given, which the capture really wrote into the staging directory.
function fakeAnalyzer(rate: (context: FlatFrameContext) => number, finals: (context: FlatFrameContext) => Partial<{ readonly nonFinite: boolean }> = () => ({}), ceiling = 65535) {
	const calls: { path: string; context: FlatFrameContext; sample: boolean; bytes: Buffer }[] = []

	const analyzer = {
		measure: (path: string, context: FlatFrameContext, options: FlatMeasurementOptions, sample: boolean): Promise<FlatFrameMeasurement> => {
			calls.push({ path, context, sample, bytes: readFileSync(path) })
			// The file still stores 16 bits whatever the ceiling of the sensor is.
			const image = { ...generateSyntheticFlatImage({ width: 32, height: 24, bias: PEDESTAL, signal: rate(context) * context.exposure!, vignetting: 0, lowerClip: 0, upperClip: ceiling, quantizationStep: 1 }), digitalRange: [0, 65535] as const }
			if (sample && finals(context).nonFinite) image.raw.fill(Number.NaN, 0, 32)
			const frame = { ...context, image }
			if (!sample) return Promise.resolve({ analysis: analyzeFlat({ frame }, { ...options, maps: 'none' }) })
			const measured = measureFlatSequenceFrame({ frame }, { analysis: options })
			return Promise.resolve({ analysis: measured.analysis, sample: measured })
		},
	}

	return { analyzer, calls }
}

let tokens = 0

// One filter of 3 frames whose target [20000, 30000] DN is reached at 0.2 s with the default rate of the fake.
function filter(patch: Partial<FlatWizardFilter> = {}): FlatWizardFilter {
	return { slot: 0, count: 3, initialExposure: 0.1, minimumExposure: 0.01, maximumExposure: 2, targetRange: [20000, 30000], ...patch }
}

function request(directory: string, patch: Partial<FlatWizardRequest> = {}): FlatWizardRequest {
	return {
		token: `token-${tokens++}`,
		capture: { gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 64, height: 64, frameFormat: '' },
		filters: [filter()],
		settleTime: 0,
		directory,
		effectiveClip: 65535,
		maximumTrials: 6,
		maximumRejections: 2,
		...patch,
	}
}

async function setup(rate: (context: FlatFrameContext) => number = () => 100000, finals?: (context: FlatFrameContext) => Partial<{ readonly nonFinite: boolean }>, ceiling?: number) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const frames = new CaptureFrameRegistry(images, () => {}, { database: AppDatabase.memory() })
	disposables.push(frames)
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frames,
		() => {},
		mkdtempSync(join(root, 'captures-')),
	)
	disposables.push(captures)
	const focusers = new FocuserCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const wheels = new WheelCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, focusers)
	disposables.push(wheels)
	const panels = new FlatPanelCommands(manager.devices, (connectionId) => manager.client(connectionId), operations)
	disposables.push(panels)
	const covers = new CoverCommands(manager.devices, (connectionId) => manager.client(connectionId), operations)
	disposables.push(covers)
	const measurement = fakeAnalyzer(rate, finals, ceiling)
	const events: Extract<FlatWizardEvent, { type: 'flatWizard:updated' }>[] = []
	const trainedEvents: string[] = []
	const database = AppDatabase.memory()
	insertEquipment(database, CATALOG_CAMERA, 'camera')
	insertEquipment(database, CATALOG_PANEL, 'flatPanel')
	const trained = new TrainedFlatStore(database)
	// Id of the panel of the simulator, known once its devices are listed.
	let panelDeviceId = ''
	const published: FlatFrameRegistration[] = []
	const endings: FlatSessionEnd[] = []
	// Whether the camera resolves to CATALOG_CAMERA, or cannot be identified.
	const catalog = { bound: true }
	const flatWizard = new FlatWizardSessions(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		captures.capturer,
		wheels.changer,
		panels.commander,
		covers.commander,
		images,
		frames,
		measurement.analyzer,
		(event) => (event.type === 'flatWizard:updated' ? events.push(event) : trainedEvents.push(event.cameraId)),
		undefined,
		(frame) => published.push(frame),
		(ended) => endings.push(ended),
		{ ...NO_EQUIPMENT, resolvedEquipment: (device) => (!catalog.bound ? undefined : device.deviceId === panelDeviceId ? CATALOG_PANEL : CATALOG_CAMERA) },
		trained,
	)

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const wheelId = devices.find((device) => device.type === 'wheel')!.id
	const panelId = devices.find((device) => device.type === 'flatPanel')!.id
	panelDeviceId = panelId
	const coverId = devices.find((device) => device.type === 'cover')!.id
	for (const deviceId of [cameraId, wheelId, panelId, coverId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const panel = manager.devices.device(client, 'flatPanel', panelId)!
	const cover = manager.devices.device(client, 'cover', coverId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && wheel.connected && wheel.count > 1 && panel.connected && panel.intensity.max > 0 && operations.available(camera) && operations.available(wheel) && operations.available(panel) && cover.connected && cover.canPark && operations.available(cover))
	if (panel.enabled) expect(await panels.commander.disable(operations.coordinator, panel)).toMatchObject({ ok: true })
	if (cover.parked) expect(await covers.commander.unpark(operations.coordinator, cover)).toMatchObject({ ok: true })

	const directory = mkdtempSync(join(root, 'flats-'))
	// Latest published summary.
	const summary = () => events.at(-1)?.session
	// Whether the latest session ended.
	const ended = () => summary()?.endedAt !== undefined
	// Whether the camera, the wheel, and the panel are free for a new operation.
	const released = () => operations.available(camera) && operations.available(wheel) && operations.available(panel) && operations.available(cover)
	// Complete record of a session.
	const session = async (sessionId: string) => (await flatWizard.session(sessionId).json()) as FlatWizardSession

	return {
		manager,
		client,
		catalog,
		published,
		endings,
		id,
		operations,
		captures,
		frames,
		flatWizard,
		measurement,
		events,
		camera,
		cameraId,
		wheel,
		wheelDevice: { connectionId: id, deviceId: wheelId },
		panel,
		panelDevice: { connectionId: id, deviceId: panelId },
		cover,
		coverDevice: { connectionId: id, deviceId: coverId },
		covers,
		panels,
		trained,
		trainedEvents,
		directory,
		summary,
		ended,
		released,
		session,
	}
}

// Starts a session and returns its ids.
async function start(flatWizard: FlatWizardSessions, connectionId: string, cameraId: string, body: FlatWizardRequest) {
	const response = flatWizard.start(connectionId, cameraId, body)
	expect(response.status).toBe(202)
	return (await response.json()) as { sessionId: string; operationId: string }
}

describe('Flat Wizard sessions', () => {
	test('every published frame reaches the library with its filter and camera', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended, published } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory))
		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(published).toHaveLength(3)
		expect(published[0]).toMatchObject({ sessionId, cameraId: CATALOG_CAMERA, filter: summary()!.filters[0].name })
		expect(published[0].cameraName).toBeString()
		expect(existsSync(published[0].path)).toBeTrue()
	})

	test('a flat records the focal length of the request, as the lights of Camera Acquisition do', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended, published } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { focalLength: 530 }))
		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(published).toHaveLength(3)
		const header = Buffer.from(await Bun.file(published[0].path).arrayBuffer())
			.subarray(0, 4 * 2880)
			.toString('latin1')
		expect(header).toMatch(/FOCALLEN= +530(\.0*)? /)
	})

	test('a camera that cannot be identified is refused', async () => {
		const { id, cameraId, flatWizard, directory, catalog, events } = await setup()
		catalog.bound = false
		const refused = flatWizard.start(id, cameraId, request(directory))
		expect(refused.status).toBe(409)
		expect(await refused.json()).toMatchObject({ code: 'cameraUnidentified' })
		expect(events).toEqual([])
	})

	test('a session that asked for masters hands its completed filters to the library once it ended, and one that did not, none', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended, published, endings } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { generateMasters: true }))
		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(endings).toEqual([{ sessionId, groups: [{ filter: summary()!.filters[0].name, paths: published.map(({ path }) => path) }] }])

		const second = await start(flatWizard, id, cameraId, request(directory))
		await waitUntil(() => summary()?.sessionId === second.sessionId && summary()?.pending !== undefined)
		expect(flatWizard.continue(second.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(() => summary()?.sessionId === second.sessionId && ended(), 60000)
		expect(endings).toHaveLength(1)
	})

	test('a manual run waits for the operator, searches the exposure with two observations, and publishes the original frames', async () => {
		const { id, cameraId, flatWizard, frames, measurement, directory, summary, ended, released, session } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(summary()).toMatchObject({ state: 'waitingForFilter', pending: { kind: 'filter', filter: 0 } })
		expect(flatWizard.continue(sessionId, { stepId: 'stale' }).status).toBe(409)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)

		await waitUntil(ended, 60000)
		expect(summary()).toMatchObject({ state: 'completed', filter: 0 })
		const [run] = summary()!.filters
		expect(run).toMatchObject({ state: 'completed', plane: 'mono', exposure: 0.2, trials: 2, accepted: 3, rejected: 0, inconclusive: 0, saveFailed: 0 })
		expect(run.sequence).toMatchObject({ status: 'evaluated', outliers: [] })

		// The trials were 0.1 s (below the target) and 0.2 s, never a proportional guess from one observation.
		const record = await session(sessionId)
		expect(record.attempts.map((attempt) => [attempt.kind, attempt.exposure, attempt.verdict])).toEqual([
			['trial', 0.1, 'usable'],
			['trial', 0.2, 'usable'],
			['final', 0.2, 'accepted'],
			['final', 0.2, 'accepted'],
			['final', 0.2, 'accepted'],
		])

		// Only the accepted frames remain, byte for byte what was measured; the staging directory is gone.
		expect(readdirSync(join(directory, 'flats')).toSorted()).toEqual(run.files.toSorted())
		expect(run.files.every((file) => file.includes('_FLAT_Filter 1_'))).toBeTrue()
		const finals = measurement.calls.filter((call) => call.sample)
		expect(finals.map((call) => readFileSync(join(directory, 'flats', run.files[finals.indexOf(call)])).equals(call.bytes))).toEqual([true, true, true])
		expect(finals[0].context).toMatchObject({ exposure: 0.2, filter: 'Filter 1', illumination: { source: 'manual' } })
		// The session declares the readout mode and subframe origin it commanded, which headers may leave out.
		expect(finals.every((call) => call.context.operatingPoint?.readoutMode !== undefined && call.context.operatingPoint.sensorOrigin?.join() === '0,0')).toBeTrue()

		// Every exposure was previewed as a Flat Wizard frame; only the published ones are saved, under their final names.
		expect(record.attempts.map((attempt) => attempt.frameId)).toEqual([1, 2, 3, 4, 5].map((generation) => `${sessionId}:${generation}`))
		const page = await frames.recent(id, cameraId)
		expect(page.latest).toMatchObject({ frameId: `${sessionId}:5`, origin: 'flatWizard', frameType: 'FLAT', file: 'saved' })
		expect(page.frames.map((frame) => [frame.frameId, frame.origin, frame.fileName, frame.availability])).toEqual(run.files.toReversed().map((file, i) => [`${sessionId}:${5 - i}`, 'flatWizard', file, i === 0 ? 'memory' : 'file']))
		expect(summary()!.previewError).toBeUndefined()
		expect(released()).toBeTrue()
	})

	test('a wheel and a panel select each filter and its brightness, and the light the session switched on is switched off', async () => {
		const { id, cameraId, flatWizard, wheel, wheelDevice, panel, panelDevice, directory, summary, ended, released } = await setup((context) => (context.illumination?.brightness === 80 ? 50000 : 100000))
		const filters = [filter({ slot: 1, count: 1, brightness: 40 }), filter({ slot: 2, count: 1, brightness: 80 })]
		await start(flatWizard, id, cameraId, request(directory, { filters, wheel: wheelDevice, panel: panelDevice, settleTime: 0.05 }))

		await waitUntil(() => summary()?.filter === 1 && summary()?.filters[1].state === 'acquiring', 60000)
		expect(wheel.position).toBe(2)
		expect(panel.enabled).toBeTrue()
		expect(panel.intensity.value).toBe(80)

		await waitUntil(ended, 60000)
		expect(summary()).toMatchObject({ state: 'completed', wheelName: wheel.name, panelName: panel.name })
		expect(summary()!.cleanupWarning).toBeUndefined()
		expect(summary()!.filters.map((run) => [run.name, run.slot, run.brightness, run.accepted])).toEqual([
			[filterName(wheel, 1), 1, 40, 1],
			[filterName(wheel, 2), 2, 80, 1],
		])
		// R needed an affine estimate from two trials below its target: (25000 - 1000) / 50000 DN/s.
		expect(summary()!.filters[0].exposure).toBe(0.2)
		// The estimate is rounded to whole microseconds, so it is commanded and named as one exact value.
		expect(summary()!.filters[1].exposure).toBe(0.48)
		expect(summary()!.filters[0].sequence).toEqual({ status: 'notEvaluated', reason: 'At least three accepted frames are needed' })
		expect(panel.enabled).toBeFalse()
		expect(readdirSync(join(directory, 'flats'))).toHaveLength(2)
		expect(released()).toBeTrue()
	})

	test('an assigned cover is closed before the first frame and opened once the session ended', async () => {
		const { id, cameraId, flatWizard, wheelDevice, panel, panelDevice, cover, coverDevice, directory, summary, ended, released, events } = await setup()
		await start(flatWizard, id, cameraId, request(directory, { filters: [filter({ count: 1 })], wheel: wheelDevice, panel: panelDevice, cover: coverDevice }))

		await waitUntil(() => summary()?.state === 'exposing', 60000)
		expect(cover.parked).toBeTrue()
		await waitUntil(ended, 60000)

		const states = events.map((event) => event.session.state).filter((state, i, all) => state !== all[i - 1])
		expect(states.indexOf('closingCover')).toBeLessThan(states.indexOf('settingLight'))
		expect(summary()).toMatchObject({ state: 'completed', coverName: cover.name })
		expect(summary()!.cleanupWarning).toBeUndefined()
		expect(cover.parked).toBeFalse()
		expect(panel.enabled).toBeFalse()
		expect(released()).toBeTrue()
	})

	test('a cover stays closed while the light the session switched on could not be switched off', async () => {
		const { manager, client, id, cameraId, flatWizard, wheelDevice, panel, panelDevice, cover, coverDevice, directory, summary, ended } = await setup()
		await start(flatWizard, id, cameraId, request(directory, { filters: [filter({ count: 20 })], wheel: wheelDevice, panel: panelDevice, cover: coverDevice }))

		await waitUntil(() => summary()?.state === 'exposing', 60000)
		expect(panel.enabled).toBeTrue()
		expect(cover.parked).toBeTrue()
		// A panel that disconnects under the session cannot be switched off.
		manager.devices.switch(client, panelDevice.deviceId, false)
		await waitUntil(ended, 60000)

		expect(summary()!.cleanupWarning).toContain(`The light of ${panel.name} was left on`)
		expect(summary()!.cleanupWarning).toContain(`The cover ${cover.name} stayed closed`)
		expect(cover.parked).toBeTrue()
	})

	test('a cover closed before the session stays closed, and one it closed is opened after a stop', async () => {
		const { id, cameraId, flatWizard, operations, cover, coverDevice, covers, directory, summary, ended } = await setup()

		expect(await covers.commander.park(operations.coordinator, cover)).toMatchObject({ ok: true })
		await start(flatWizard, id, cameraId, request(directory, { filters: [filter({ count: 1 })], cover: coverDevice }))
		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)
		expect(summary()!.state).toBe('completed')
		expect(cover.parked).toBeTrue()

		expect(await covers.commander.unpark(operations.coordinator, cover)).toMatchObject({ ok: true })
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { cover: coverDevice }))
		await waitUntil(() => summary()?.sessionId === sessionId && summary()?.pending !== undefined, 60000)
		expect(cover.parked).toBeTrue()
		expect((await flatWizard.stop(sessionId)).status).toBe(204)
		expect(summary()).toMatchObject({ state: 'cancelled' })
		expect(cover.parked).toBeFalse()
	})

	test('the progress of the frame being exposed is published and cleared once it was read', async () => {
		const { id, cameraId, flatWizard, wheelDevice, panelDevice, directory, summary, ended, events } = await setup(() => 20000)
		await start(flatWizard, id, cameraId, request(directory, { filters: [filter({ count: 1, initialExposure: 1, maximumExposure: 5 })], wheel: wheelDevice, panel: panelDevice }))
		await waitUntil(ended, 60000)

		const reported = events.flatMap((event) => (event.session.exposure ? [{ state: event.session.state, ...event.session.exposure }] : []))
		expect(reported.length).toBeGreaterThan(0)
		expect(reported.every((progress) => progress.state === 'exposing' && progress.progress >= 0 && progress.progress <= 100)).toBeTrue()
		expect(reported.some((progress) => progress.elapsedTime > 0)).toBeTrue()
		expect(events.filter((event) => event.session.state === 'measuring').every((event) => event.session.exposure === undefined)).toBeTrue()
		expect(summary()!.exposure).toBeUndefined()
	})

	test('a stop while waiting for the operator cancels the session and releases the devices', async () => {
		const { id, cameraId, flatWizard, directory, summary, released } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory))

		await waitUntil(() => summary()?.pending !== undefined)
		const stepId = summary()!.pending!.stepId
		expect((await flatWizard.stop(sessionId)).status).toBe(204)
		expect(summary()).toMatchObject({ state: 'cancelled' })
		expect(summary()!.pending).toBeUndefined()
		expect(summary()!.filters[0].state).toBe('cancelled')
		expect(readdirSync(join(directory, 'flats'))).toEqual([])
		expect(released()).toBeTrue()
		expect(flatWizard.continue(sessionId, { stepId }).status).toBe(409)
		expect((await flatWizard.stop(sessionId)).status).toBe(409)
	})

	test('a stop during an exposure keeps the published frames and switches the light off', async () => {
		const { id, cameraId, flatWizard, panel, panelDevice, directory, summary, ended, released } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { panel: panelDevice, filters: [filter({ count: 20 })] }))
		await waitUntil(() => summary()?.pending !== undefined)
		// Without a wheel the operator puts the filter in place; the panel needs no confirmation.
		expect(summary()!.pending!.kind).toBe('filter')
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)

		await waitUntil(() => (summary()?.filters[0].accepted ?? 0) >= 1 || ended(), 60000)
		expect(summary()!.state).not.toBe('failed')
		expect((await flatWizard.stop(sessionId)).status).toBe(204)
		expect(ended()).toBeTrue()
		expect(summary()).toMatchObject({ state: 'cancelled' })
		const run = summary()!.filters[0]
		expect(run.accepted).toBeGreaterThanOrEqual(1)
		expect(readdirSync(join(directory, 'flats')).toSorted()).toEqual(run.files.toSorted())
		expect(panel.enabled).toBeFalse()
		expect(released()).toBeTrue()
	})

	test('a server stopping its operations waits for the session to switch its light off, which happens after its operation', async () => {
		const { id, cameraId, flatWizard, operations, panel, panelDevice, directory, summary, ended } = await setup()
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { panel: panelDevice, filters: [filter({ count: 20 })] }))
		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(() => panel.enabled || ended(), 60000)
		expect(panel.enabled).toBeTrue()

		// The light is switched off by the end of the session, after its operation, which the stop follows too.
		await operations.stop(3000)
		expect(ended()).toBeTrue()
		expect(summary()).toMatchObject({ state: 'cancelled' })
		expect(panel.enabled).toBeFalse()
	})

	test('a light too bright for the minimum exposure fails with an explanation', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended, released } = await setup(() => 10_000_000)
		await start(flatWizard, id, cameraId, request(directory, { filters: [filter({ initialExposure: 0.04, minimumExposure: 0.01 })] }))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(summary()).toMatchObject({ state: 'failed', reason: 'unexpectedState' })
		expect(summary()!.error).toContain('saturates even at the minimum exposure')
		expect(summary()!.lastAttempt).toMatchObject({ kind: 'trial', exposure: 0.01, verdict: 'clipped' })
		expect(summary()!.filters[0].state).toBe('failed')
		expect(readdirSync(join(directory, 'flats'))).toEqual([])
		expect(released()).toBeTrue()
	})

	test('a sensor saturating below the storage range is left by shortening the exposure', async () => {
		// A left-aligned 14-bit ADC tops out at 65532 DN: nothing reaches 65535, so no sample counts as clipped.
		const { id, cameraId, flatWizard, directory, summary, ended, session } = await setup(() => 200000, undefined, 65532)
		const { sessionId } = await start(flatWizard, id, cameraId, request(directory, { effectiveClip: undefined, filters: [filter({ count: 1, initialExposure: 1 })] }))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(summary()).toMatchObject({ state: 'completed' })
		expect(summary()!.filters[0]).toMatchObject({ exposure: 0.125, trials: 4, accepted: 1 })
		// 1 s and 0.5 s sit at the ceiling, and 0.25 s is real signal the flat pair cannot be extrapolated to.
		const { attempts } = await session(sessionId)
		expect(attempts.map((attempt) => [attempt.kind, attempt.exposure, attempt.level])).toEqual([
			['trial', 1, 65532],
			['trial', 0.5, 65532],
			['trial', 0.25, 51000],
			['trial', 0.125, 26000],
			['final', 0.125, 26000],
		])
	})

	test('a level that stays flat at the minimum exposure fails with an explanation', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended } = await setup(() => 10_000_000, undefined, 65532)
		await start(flatWizard, id, cameraId, request(directory, { effectiveClip: undefined, filters: [filter({ initialExposure: 0.02, minimumExposure: 0.01 })] }))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(summary()).toMatchObject({ state: 'failed', reason: 'unexpectedState' })
		expect(summary()!.error).toContain('saturates even at the minimum exposure')
		expect(summary()!.filters[0].trials).toBe(2)
	})

	test('too many rejected final frames fail the group without publishing them', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended } = await setup(undefined, () => ({ nonFinite: true }))
		await start(flatWizard, id, cameraId, request(directory, { maximumRejections: 1 }))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(summary()).toMatchObject({ state: 'failed' })
		expect(summary()!.filters[0]).toMatchObject({ state: 'failed', accepted: 0, rejected: 2 })
		expect(summary()!.lastAttempt).toMatchObject({ kind: 'final', verdict: 'rejected' })
		expect(summary()!.lastAttempt!.reasons).toContain('nonFiniteSamples')
		expect(readdirSync(join(directory, 'flats'))).toEqual([])
	})

	test('an unknown clipping limit accepts frames inside the target and reports the missing evidence', async () => {
		const { id, cameraId, flatWizard, directory, summary, ended } = await setup()
		await start(flatWizard, id, cameraId, request(directory, { effectiveClip: undefined, filters: [filter({ count: 1 })] }))

		await waitUntil(() => summary()?.pending !== undefined)
		expect(flatWizard.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
		await waitUntil(ended, 60000)

		expect(summary()).toMatchObject({ state: 'completed' })
		expect(summary()!.lastAttempt).toMatchObject({ kind: 'final', verdict: 'accepted' })
		expect(summary()!.lastAttempt!.reasons).toContain('effectiveClipUnknown')
		expect(summary()!.lastAttempt!.planes[0].upperClipping).toBe('unknown')
	})

	test('a busy device, a running session, and a repeated token never start a second session', async () => {
		const { id, cameraId, flatWizard, operations, wheel, wheelDevice, directory, summary, events, cover, coverDevice } = await setup()
		const hold = operations.coordinator.start(
			'hold',
			[{ key: resourceKey(wheel), device: wheel }],
			(context) =>
				new Promise<OperationResult<void>>((resolve) => {
					context.signal.addEventListener('abort', () => resolve(failedOperationResult('aborted')), { once: true })
				}),
		)

		const held = flatWizard.start(id, cameraId, request(directory, { wheel: wheelDevice }))
		expect(held.status).toBe(409)
		expect(await held.json()).toMatchObject({ code: 'busy' })
		expect(events).toEqual([])
		await hold.cancel()

		const body = request(directory)
		const first = await start(flatWizard, id, cameraId, body)
		expect(await start(flatWizard, id, cameraId, body)).toEqual(first)
		const running = flatWizard.start(id, cameraId, request(directory))
		expect(running.status).toBe(409)
		expect(await running.json()).toMatchObject({ code: 'alreadyRunning' })
		expect(flatWizard.snapshot().sessions).toHaveLength(1)
		expect(flatWizard.start('unknown', cameraId, request(directory)).status).toBe(404)
		cover.canPark = false
		expect(flatWizard.start(id, cameraId, request(directory, { cover: coverDevice })).status).toBe(422)
		cover.canPark = true
		expect(flatWizard.session('unknown').status).toBe(404)

		await waitUntil(() => summary()?.pending !== undefined)
		expect((await flatWizard.stop(first.sessionId)).status).toBe(204)
	})
})

describe('Flat Wizard brightness search and admission', () => {
	// Reserves devices for a caller composing tools, as a run of the night's flats does, released after the test.
	function reserve(operations: OperationRegistry, ...devices: readonly Device[]) {
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			devices.map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		return { reservation: reserved.reservation }
	}

	// A panel of 400 DN per second for each unit of brightness: the target [20000, 30000] DN at 1 s needs 47.5 to 72.5.
	const proportional = (context: FlatFrameContext) => 400 * (context.illumination?.brightness ?? 0)

	test('a filter searches the brightness of the panel at its fixed exposure, and keeps it for its final frames', async () => {
		const { id, cameraId, flatWizard, wheelDevice, panel, panelDevice, directory, summary, ended, released, measurement } = await setup(proportional)
		const filters = [filter({ slot: 1, count: 2, search: 'brightness', exposure: 1, brightness: 20, brightnessRange: [1, 255] })]
		await start(flatWizard, id, cameraId, request(directory, { filters, wheel: wheelDevice, panel: panelDevice }))
		await waitUntil(ended, 60000)

		const run = summary()!.filters[0]
		expect(summary()!.state).toBe('completed')
		expect(run).toMatchObject({ state: 'completed', exposure: 1, accepted: 2 })
		expect(run.brightness).toBeGreaterThanOrEqual(48)
		expect(run.brightness).toBeLessThanOrEqual(72)
		expect(Number.isInteger(run.brightness)).toBeTrue()
		// Every frame was taken at the fixed exposure, the trials at their own brightness.
		expect(measurement.calls.every((call) => call.context.exposure === 1)).toBeTrue()
		expect(measurement.calls[0].context.illumination).toMatchObject({ brightness: 20 })
		expect(measurement.calls.at(-1)!.context.illumination).toMatchObject({ brightness: run.brightness })
		expect(panel.enabled).toBeFalse()
		expect(released()).toBeTrue()
	})

	test('a brightness search needs a panel', async () => {
		const { id, cameraId, flatWizard, directory } = await setup()
		const refused = flatWizard.start(id, cameraId, request(directory, { filters: [filter({ search: 'brightness', exposure: 1 })] }))
		expect(refused.status).toBe(422)
	})

	test('a session admitted under a reservation runs unattended and cleans up inside it, while manual operations stay refused', async () => {
		const { id, cameraId, flatWizard, operations, camera, wheel, wheelDevice, panel, panelDevice, cover, coverDevice, directory, panels } = await setup()
		const invocation = reserve(operations, camera, wheel, panel, cover)
		const body = request(directory, { filters: [filter({ slot: 1, count: 1, brightness: 40 })], wheel: wheelDevice, panel: panelDevice, cover: coverDevice })

		expect(flatWizard.start(id, cameraId, request(directory, { wheel: wheelDevice })).status).toBe(409)
		const admitted = flatWizard.admit(id, cameraId, body, invocation)
		if (!admitted.ok) throw new Error(admitted.error)
		const ended = await admitted.ended
		expect(ended).toMatchObject({ sessionId: admitted.sessionId, state: 'completed' })
		expect(ended.pending).toBeUndefined()
		expect(ended.cleanupWarning).toBeUndefined()
		expect(panel.enabled).toBeFalse()
		expect(cover.parked).toBeFalse()
		// The manual commands of the devices stay refused while the reservation holds them.
		expect((await panels.applyLight(id, panelDevice.deviceId, { enabled: true })).ok).toBeFalse()
		expect(operations.arbiter.availability(resourceKey(panel))).toBe('reserved')
		expect(await flatWizard.interrupt(admitted.sessionId)).toBeFalse()
	})

	test('a session whose reservation its holder drained to pause switches the light off and opens the cover inside it', async () => {
		const { id, cameraId, flatWizard, operations, camera, wheel, wheelDevice, panel, panelDevice, cover, coverDevice, directory } = await setup()
		const invocation = reserve(operations, camera, wheel, panel, cover)
		const body = request(directory, { filters: [filter({ slot: 1, count: 5, brightness: 40 })], wheel: wheelDevice, panel: panelDevice, cover: coverDevice })

		const admitted = flatWizard.admit(id, cameraId, body, invocation)
		if (!admitted.ok) throw new Error(admitted.error)
		await waitUntil(() => panel.enabled && cover.parked)
		await operations.coordinator.drainByReservationOwner(invocation.reservation.token.owner)

		const ended = await admitted.ended
		expect(ended).toMatchObject({ sessionId: admitted.sessionId, state: 'cancelled' })
		expect(ended.cleanupWarning).toBeUndefined()
		expect(panel.enabled).toBeFalse()
		expect(cover.parked).toBeFalse()
		expect(operations.arbiter.availability(resourceKey(panel))).toBe('reserved')
	})

	test('a session under a reservation that would wait for a person is refused', async () => {
		const { id, cameraId, flatWizard, operations, camera, panel, panelDevice, directory } = await setup()
		const invocation = reserve(operations, camera, panel)
		expect(flatWizard.admit(id, cameraId, request(directory), invocation)).toMatchObject({ ok: false, status: 422 })
		expect(flatWizard.admit(id, cameraId, request(directory, { panel: panelDevice, filters: [filter({ slot: 0 }), filter({ slot: 1 })] }), invocation)).toMatchObject({ ok: false, status: 422 })

		// Without a wheel, the only filter is the one in place: nothing waits for a person.
		const admitted = flatWizard.admit(id, cameraId, request(directory, { panel: panelDevice, filters: [filter({ count: 1, brightness: 40 })] }), invocation)
		if (!admitted.ok) throw new Error(admitted.error)
		expect(await admitted.ended).toMatchObject({ state: 'completed' })
	})
})

describe('Flat Wizard trained values', () => {
	test('a second session through the same configuration takes one trial at the trained exposure, and searches again once the light changed', async () => {
		let rate = 100000
		const { id, cameraId, flatWizard, wheelDevice, panelDevice, directory, summary, ended, trained, trainedEvents } = await setup(() => rate)
		const body = () => request(directory, { filters: [filter({ slot: 1, count: 1, brightness: 40 })], wheel: wheelDevice, panel: panelDevice })

		await start(flatWizard, id, cameraId, body())
		await waitUntil(ended, 60000)
		const first = summary()!.filters[0]
		expect(first.trials).toBeGreaterThan(1)
		expect(first.trained).toBeUndefined()
		const values = trained.list(CATALOG_CAMERA)
		expect(values).toHaveLength(1)
		expect(values[0]).toMatchObject({ panelId: CATALOG_PANEL, filterName: first.name, search: 'exposure', fixed: 40, found: first.exposure })
		expect(trainedEvents).toEqual([CATALOG_CAMERA])
		expect(((await flatWizard.trainedValues(CATALOG_CAMERA).json()) as { values: unknown[] }).values).toHaveLength(1)

		await start(flatWizard, id, cameraId, body())
		await waitUntil(() => ended() && summary()!.sessionId !== undefined && summary()!.filters[0].state !== 'pending', 60000)
		expect(summary()!.filters[0]).toMatchObject({ state: 'completed', trials: 1, trained: 'used', exposure: first.exposure })

		// A dimmer light: the trained exposure misses the target and the search goes on from it.
		rate = 60000
		await start(flatWizard, id, cameraId, body())
		await waitUntil(() => ended() && summary()!.filters[0].state === 'completed', 60000)
		const third = summary()!.filters[0]
		expect(third.trained).toBe('searched')
		expect(third.trials).toBeGreaterThan(1)
		expect(trained.list(CATALOG_CAMERA)[0].found).toBe(third.exposure!)

		// Forgotten, the configuration searches from the request again, and a session that does not use it searches too.
		expect(flatWizard.forgetTrained(trained.list(CATALOG_CAMERA)[0].trainedId).status).toBe(204)
		expect(flatWizard.forgetTrained('missing').status).toBe(404)
		expect(trained.list(CATALOG_CAMERA)).toEqual([])
	})

	test('a brightness search sets its trained brightness once, before its first trial', async () => {
		const { id, cameraId, flatWizard, wheelDevice, panel, panelDevice, panels, operations, directory, summary, ended } = await setup((context) => 400 * (context.illumination?.brightness ?? 0))
		const body = () => request(directory, { filters: [filter({ slot: 1, count: 1, search: 'brightness', exposure: 1, brightness: 20, brightnessRange: [1, 255] })], wheel: wheelDevice, panel: panelDevice })

		await start(flatWizard, id, cameraId, body())
		await waitUntil(ended, 60000)
		const found = summary()!.filters[0].brightness!
		expect(found).toBeGreaterThan(30)

		// The panel stands at neither the brightness of the request nor the trained one.
		expect(await panels.commander.intensity(operations.coordinator, panel, 30)).toMatchObject({ ok: true })
		const intensity = spyOn(panels.commander, 'intensity')
		await start(flatWizard, id, cameraId, body())
		await waitUntil(() => ended() && summary()!.filters[0].state === 'completed', 60000)
		const values = intensity.mock.calls.map((call) => call[2])
		intensity.mockRestore()

		expect(summary()!.filters[0]).toMatchObject({ trials: 1, trained: 'used', brightness: found })
		expect(values).toEqual([found])
	})
})

describe('Flat Wizard frames', () => {
	test('a frame is published without replacing an existing file and its staged copy is removed', async () => {
		const directory = mkdtempSync(join(root, 'publish-'))
		const staged = join(directory, 'staged.fit')
		const path = join(directory, 'final.fit')
		writeFileSync(staged, 'original')

		await publishFrame(staged, path)
		expect(readFileSync(path, 'utf8')).toBe('original')
		expect(existsSync(staged)).toBeFalse()

		writeFileSync(staged, 'other')
		await expect(publishFrame(staged, path)).rejects.toThrow()
		expect(readFileSync(path, 'utf8')).toBe('original')
		expect(existsSync(staged)).toBeTrue()
	})

	test('a final frame is rejected by a failed check and inconclusive without a target', () => {
		const assessment = (target: string, clipping: string, finiteSamples: string) => ({ assessment: { verdict: 'inconclusive', target: { status: target }, clipping: { status: clipping }, finiteSamples: { status: finiteSamples }, reasons: [] } }) as unknown as FlatAnalysis

		expect(finalVerdict(assessment('pass', 'pass', 'pass'))).toBe('accepted')
		expect(finalVerdict(assessment('pass', 'unknown', 'pass'))).toBe('accepted')
		expect(finalVerdict(assessment('pass', 'fail', 'pass'))).toBe('rejected')
		expect(finalVerdict(assessment('fail', 'pass', 'pass'))).toBe('rejected')
		expect(finalVerdict(assessment('unknown', 'pass', 'pass'))).toBe('inconclusive')
	})
})

describe('Flat Wizard filter names', () => {
	test('a filter is named by its wheel slot, or by its 1-based slot number without a name or a wheel', () => {
		expect(filterName({ names: ['Luminance', ' ', 'Red'] }, 0)).toBe('Luminance')
		expect(filterName({ names: ['Luminance', ' ', 'Red'] }, 1)).toBe('Filter 2')
		expect(filterName({ names: ['Luminance'] }, 4)).toBe('Filter 5')
		expect(filterName(undefined, 0)).toBe('Filter 1')
		expect(filterName(undefined, 0, ' Ha ')).toBe('Ha')
		expect(filterName(undefined, 1, ' ')).toBe('Filter 2')
		expect(filterName({ names: ['Luminance'] }, 0, 'Ha')).toBe('Luminance')
	})
})
