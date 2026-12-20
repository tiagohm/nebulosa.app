import { afterAll, afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { SensorCharacterization } from 'nebulosa/src/imaging/analysis/sensor/characterization'
import { CameraCooling } from './cameracooling'
import { CameraCommands } from './cameras'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures } from './captures'
import { ConnectionManager } from './connection'
import { CoverCommands } from './covers'
import { AppDatabase } from './database'
import { NO_EQUIPMENT } from './equipment'
import { FlatPanelCommands } from './flatpanels'
import { ImageStore } from './images'
import { OperationRegistry } from './operations'
import { binnedColor, KEPT_DIRECTORY, type SensorCharacterizationEvent, type SensorCharacterizationRequest, SensorCharacterizationSessions, STAGING_DIRECTORY } from './sensorcharacterization'
import { measureLevelFile, type SensorAnalysisRequest } from './sensorcharacterization.analysis'
import { SensorCharacterizationStore } from './sensorcharacterization.store'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-sensor-test-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

async function waitUntil(condition: () => boolean, timeout = 60000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(10)
	}
}

let tokens = 0

// Bias of the fake analysis, DN, and the rate of the flats above it, DN per second.
const BIAS = 500
const RATE = 400_000

// What a setup changes: a staging directory a stopped server left, and an analysis that measures no gain.
interface SetupOptions {
	readonly stale?: boolean
	readonly noGain?: boolean
}

async function setup({ stale = false, noGain = false }: SetupOptions = {}) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const database = AppDatabase.memory()
	database.db.query("INSERT INTO equipment (equipment_id, kind, name, archived, sort_order, revision, created_at, updated_at) VALUES ('cam', 'camera', 'Camera', 0, 0, 1, 1, 1)").run()
	const frames = new CaptureFrameRegistry(images, () => {}, { database })
	disposables.push(frames)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const captures = new CameraCaptures(manager.devices, resolve, operations, images, frames, () => {}, mkdtempSync(join(root, 'captures-')))
	disposables.push(captures)
	const cameras = new CameraCommands(manager.devices, resolve, operations)
	const cooling = new CameraCooling(manager.devices, resolve, operations, cameras.commander)
	disposables.push(cooling)
	const panels = new FlatPanelCommands(manager.devices, resolve, operations)
	disposables.push(panels)
	const covers = new CoverCommands(manager.devices, resolve, operations)
	disposables.push(covers)
	const store = new SensorCharacterizationStore(database)
	const events: SensorCharacterizationEvent[] = []
	const analyzed: SensorAnalysisRequest[] = []
	const directory = mkdtempSync(join(root, 'frames-'))
	const left = join(directory, STAGING_DIRECTORY, 'left-by-a-stopped-server')

	if (stale) {
		mkdirSync(left, { recursive: true })
		writeFileSync(join(left, '001_bias.fit'), 'frame')
	}
	// A linear sensor: the bias, and the flats rising with their exposure; the files are read for their full scale.
	const analyzer = {
		level: async (path: string) => {
			const measured = await measureLevelFile(path)
			return { ...measured, level: path.endsWith('_flat.fit') ? BIAS + RATE * (measured.exposure ?? 0) : BIAS }
		},
		characterize: (request: SensorAnalysisRequest) => {
			analyzed.push(request)
			const planes = noGain ? [] : [{ plane: 'mono', gain: { conversion: 1 }, readNoise: { digital: 2, totalElectrons: 2 }, bias: { mean: BIAS } }]
			const diagnostics = noGain ? [{ severity: 'error', code: 'unknownCfaOrigin', message: 'CFA analysis requires unbinned frames.' }] : []
			return Promise.resolve({ operatingPoint: { temperature: -10 }, planes, acquisition: {}, diagnostics } as unknown as SensorCharacterization)
		},
	}
	const service = new SensorCharacterizationSessions(manager.devices, resolve, operations, captures.capturer, cooling, panels.commander, covers.commander, images, frames, analyzer, store, (event) => events.push(event), directory, { ...NO_EQUIPMENT, resolvedEquipment: () => 'cam' })

	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const panelId = devices.find((device) => device.type === 'flatPanel')!.id
	const coverId = devices.find((device) => device.type === 'cover')!.id
	for (const deviceId of [cameraId, panelId, coverId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const panel = manager.devices.device(client, 'flatPanel', panelId)!
	const cover = manager.devices.device(client, 'cover', coverId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && panel.connected && cover.connected && cover.canPark && operations.available(camera) && operations.available(panel) && operations.available(cover))
	if (panel.enabled) expect(await panels.commander.disable(operations.coordinator, panel)).toMatchObject({ ok: true })
	if (cover.parked) expect(await covers.commander.unpark(operations.coordinator, cover)).toMatchObject({ ok: true })

	const summary = () => events.findLast((event) => event.type === 'sensorCharacterization:updated')?.session
	const request = (patch: Partial<SensorCharacterizationRequest> = {}): SensorCharacterizationRequest => ({
		token: `token-${tokens++}`,
		capture: { frameFormat: '', binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 64, height: 64 },
		points: [{ gain: 0, offset: 0 }],
		light: 'panel',
		panel: { connectionId: id, deviceId: panelId },
		cover: { connectionId: id, deviceId: coverId },
		darkCurrent: false,
		keepFrames: false,
		...patch,
	})
	const staging = join(directory, STAGING_DIRECTORY)
	const released = () => operations.available(camera) && operations.available(panel) && operations.available(cover)
	const confirm = async (kind: string) => {
		await waitUntil(() => summary()?.pending?.kind === kind)
		expect(service.continue(summary()!.sessionId, { stepId: summary()!.pending!.stepId }).status).toBe(204)
	}

	return { id, cameraId, service, store, events, analyzed, summary, request, staging, directory, camera, panel, cover, released, confirm, left }
}

test('a session takes the bias, the flat pairs, and their darks, stores the result, and restores the panel and the cover', async () => {
	const { id, cameraId, service, store, events, analyzed, summary, request, staging, panel, cover, released } = await setup()
	expect(service.start(id, cameraId, request()).status).toBe(202)
	await waitUntil(() => summary()?.endedAt !== undefined, 120_000)

	expect(summary()).toMatchObject({ state: 'completed', bias: BIAS })
	expect(summary()!.levels.every((level) => level.state === 'done')).toBe(true)
	expect(summary()!.frames).toBe(summary()!.plannedFrames)
	const [request0] = analyzed
	expect(request0.bias.paths).toHaveLength(16)
	expect(request0.flats).toHaveLength(12)
	for (const flat of request0.flats) expect([flat.paths.length, flat.darks.length]).toEqual([2, 2])
	// Each level lands within its tolerance: the exposures rise geometrically, as the targets.
	expect(request0.flats[0].exposure).toBeLessThan(request0.flats[11].exposure / 10)
	for (let i = 1; i < request0.flats.length; i++) expect(request0.flats[i].exposure).toBeGreaterThan(request0.flats[i - 1].exposure * 1.2)
	expect(store.list('cam')).toHaveLength(1)
	expect(summary()!.points).toEqual([{ gain: 0, offset: 0, state: 'stored', characterizationId: store.list('cam')[0].characterizationId }])
	expect(events.some((event) => event.type === 'sensorCharacterization:stored')).toBe(true)
	expect(existsSync(join(staging, summary()!.sessionId))).toBe(false)
	await waitUntil(released)
	expect(panel.enabled).toBe(false)
	expect(cover.parked).toBe(false)
}, 180_000)

test('a session stopped halfway stores nothing and deletes its frames', async () => {
	const { id, cameraId, service, store, summary, request, staging, panel, cover, released } = await setup()
	expect(service.start(id, cameraId, request()).status).toBe(202)
	await waitUntil(() => summary()?.state === 'flats')
	expect((await service.stop(summary()!.sessionId)).status).toBe(204)

	expect(summary()?.state).toBe('cancelled')
	expect(store.list('cam')).toEqual([])
	expect(existsSync(join(staging, summary()!.sessionId))).toBe(false)
	await waitUntil(released)
	expect(panel.enabled).toBe(false)
	expect(cover.parked).toBe(false)
}, 120_000)

test('a session measures each operating point in turn and stores a result for each', async () => {
	const { id, cameraId, service, store, analyzed, summary, request, staging, released } = await setup()
	expect(
		service.start(
			id,
			cameraId,
			request({
				points: [
					{ gain: 0, offset: 0 },
					{ gain: 100, offset: 10 },
				],
			}),
		).status,
	).toBe(202)
	await waitUntil(() => summary()?.point === 1 && summary()?.state === 'bias', 120_000)
	// The second point starts afresh while the first keeps its result.
	expect(summary()!.points.map((point) => point.state)).toEqual(['stored', 'running'])
	expect(summary()!.frames).toBeLessThan(summary()!.plannedFrames)
	await waitUntil(() => summary()?.endedAt !== undefined, 240_000)

	expect(summary()?.state).toBe('completed')
	expect(analyzed.map((each) => [each.operatingPoint.gain, each.operatingPoint.offset])).toEqual([
		[0, 0],
		[100, 10],
	])
	const stored = store.list('cam')
	expect(stored.map((record) => [record.gain, record.offset]).toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0))).toEqual([
		[0, 0],
		[100, 10],
	])
	expect(new Set(summary()!.points.map((point) => point.characterizationId))).toEqual(new Set(stored.map((record) => record.characterizationId)))
	expect(existsSync(join(staging, summary()!.sessionId))).toBe(false)
	await waitUntil(released)
}, 300_000)

test('a session stopped at its second point keeps the result of the first and deletes the frames of the second', async () => {
	const { id, cameraId, service, store, summary, request, staging, released } = await setup()
	expect(
		service.start(
			id,
			cameraId,
			request({
				points: [
					{ gain: 0, offset: 0 },
					{ gain: 100, offset: 0 },
				],
			}),
		).status,
	).toBe(202)
	await waitUntil(() => summary()?.point === 1 && summary()?.state === 'flats', 120_000)
	expect((await service.stop(summary()!.sessionId)).status).toBe(204)

	expect(summary()?.state).toBe('cancelled')
	expect(summary()!.points.map((point) => point.state)).toEqual(['stored', 'pending'])
	expect(store.list('cam').map((record) => record.gain)).toEqual([0])
	expect(existsSync(join(staging, summary()!.sessionId))).toBe(false)
	await waitUntil(released)
}, 180_000)

test('without a cover and with a manual light the operator caps, then lights and darkens at each point, and the frames are kept', async () => {
	const { id, cameraId, service, store, summary, request, directory, confirm } = await setup()
	expect(
		service.start(
			id,
			cameraId,
			request({
				light: 'manual',
				panel: undefined,
				cover: undefined,
				keepFrames: true,
				points: [
					{ gain: 0, offset: 0 },
					{ gain: 50, offset: 0 },
				],
			}),
		).status,
	).toBe(202)
	await confirm('cap')
	await confirm('light')
	await confirm('dark')
	// The darks of the first point leave the telescope capped for the bias of the second.
	await confirm('light')
	await confirm('dark')
	await waitUntil(() => summary()?.endedAt !== undefined, 120_000)

	expect(summary()?.state).toBe('completed')
	expect(store.list('cam')).toHaveLength(2)
	expect(summary()!.keptIn).toStartWith(join(directory, KEPT_DIRECTORY))
	expect(readdirSync(summary()!.keptIn!).toSorted()).toEqual(['gain-0_offset-0', 'gain-50_offset-0'])
	expect(readdirSync(join(summary()!.keptIn!, 'gain-50_offset-0')).length).toBe(summary()!.frames)
}, 300_000)

test('with a manual light the cover opens for the flats and closes again for the darks, then is put back', async () => {
	const { id, cameraId, service, store, summary, request, cover, released, confirm } = await setup()
	expect(service.start(id, cameraId, request({ light: 'manual', panel: undefined })).status).toBe(202)
	await waitUntil(() => summary()?.pending?.kind === 'light')
	expect(cover.parked).toBe(false)
	await confirm('light')
	await waitUntil(() => summary()?.state === 'darks')
	expect(cover.parked).toBe(true)
	await waitUntil(() => summary()?.endedAt !== undefined, 120_000)

	expect(summary()?.state).toBe('completed')
	expect(store.list('cam')).toHaveLength(1)
	await waitUntil(released)
	expect(cover.parked).toBe(false)
}, 180_000)

test('an analysis that measures no conversion gain fails and stores nothing', async () => {
	const { id, cameraId, service, store, summary, request } = await setup({ noGain: true })
	expect(service.start(id, cameraId, request()).status).toBe(202)
	await waitUntil(() => summary()?.endedAt !== undefined, 120_000)

	expect(summary()).toMatchObject({ state: 'failed', code: 'analysisFailed' })
	expect(summary()?.error).toContain('CFA analysis requires unbinned frames')
	expect(store.list('cam')).toEqual([])
}, 180_000)

test('the staging directories a stopped server left are deleted when the service starts', async () => {
	const { left } = await setup({ stale: true })
	await waitUntil(() => !existsSync(left))
})

test('a color sensor is refused binned, and only binned', () => {
	expect(binnedColor({ cfa: { offsetX: 0, offsetY: 0, type: 'RGGB' } }, { binX: 2, binY: 2 })).toBe(true)
	expect(binnedColor({ cfa: { offsetX: 0, offsetY: 0, type: 'RGGB' } }, { binX: 1, binY: 1 })).toBe(false)
	expect(binnedColor({ cfa: { offsetX: 0, offsetY: 0 } }, { binX: 2, binY: 2 })).toBe(false)
})
