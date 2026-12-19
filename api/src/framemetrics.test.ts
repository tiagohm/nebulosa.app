import { afterAll, afterEach, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { Bitpix } from 'nebulosa/src/io/formats/fits/fits'
import { type CaptureFrameEvent, CaptureFrameRegistry } from './captureframes'
import { CameraCaptures, type CapturedFrame, type CaptureEvent, type CaptureFrameSink, type CaptureRequest, type CaptureStartRequest } from './captures'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { type FrameMeasurer, type FrameMetricsEvent, FrameMetricsService } from './framemetrics'
import { type FrameMeasurement, type FrameSource, frameThumbnail } from './framemetrics.analysis'
import { ImageStore } from './images'
import { OperationRegistry } from './operations'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-framemetrics-'))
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

// A measurement of a frame, distinct per call.
function measurement(stars: number): FrameMeasurement {
	return { metrics: { stars, hfd: 2.5, background: 0.01, noise: 0.001 }, filter: 'L' }
}

// Light frame of camera c1 as a sink receives it.
function frame(generation: number, patch: Partial<CaptureRequest> = {}): CapturedFrame {
	const request = { exposureMode: 'loop', count: 1, delay: 0, exposureTime: 2, frameType: 'LIGHT', gain: 0, offset: 0, binX: 1, binY: 1, subframe: false, x: 0, y: 0, width: 0, height: 0, frameFormat: '', measure: true, output: { mode: 'preview-only', format: 'FITS' }, ...patch } as const
	return { frameId: `s:${generation}`, sessionId: 's', generation, connectionId: 'c1', deviceId: 'cam', cameraName: 'Camera', time: generation, request }
}

// The service over a fake capture service, a measurer resolved by the test, a recorder of the frame records, and the raw
// measurements of a fake Live Stacking, by frame id.
function unit(live?: Map<string, Promise<FrameMeasurement | undefined>>) {
	let sink: CaptureFrameSink | undefined
	const measuring: { readonly source: FrameSource; readonly resolve: (measurement: FrameMeasurement) => void; readonly reject: (error: Error) => void }[] = []
	const analyzer: FrameMeasurer = {
		measure: (source) => {
			const { promise, resolve, reject } = Promise.withResolvers<FrameMeasurement>()
			measuring.push({ source, resolve, reject })
			return promise
		},
		[Symbol.dispose]: () => {},
	}
	const recorded: string[] = []
	const events: FrameMetricsEvent[] = []
	const service = new FrameMetricsService(
		{
			listenFrames: (listener) => {
				sink = listener
				return () => (sink = undefined)
			},
		},
		{ measured: (frameId) => void recorded.push(frameId) },
		(event) => events.push(event),
		analyzer,
		live && { rawMeasurement: (frameId) => live.get(frameId) },
	)
	disposables.push(service)
	return { sink: () => sink!, measuring, recorded, events, service }
}

const bytes = () => new Uint8Array(new ArrayBuffer(8))

test('measures the frames of a capture that asks for it and never holds a capture back', async () => {
	const { sink, measuring, recorded, events, service } = unit()
	expect(sink().wants('c1', 'cam', frame(1).request)).toBeTrue()
	expect(sink().wants('c1', 'cam', frame(1, { measure: undefined }).request)).toBeFalse()
	expect(sink().gate('c1', 'cam', new AbortController().signal)).toBeUndefined()

	sink().captured(frame(1), bytes())
	expect(measuring).toHaveLength(1)
	measuring[0].resolve(measurement(40))
	await waitUntil(() => events.length === 1)

	expect(events[0]).toMatchObject({ type: 'frameMetrics:updated', connectionId: 'c1', deviceId: 'cam', counters: { measured: 1, skipped: 0, failed: 0 }, sample: { frameId: 's:1', exposure: 2, filter: 'L', metrics: { stars: 40, hfd: 2.5 } } })
	expect(recorded).toEqual(['s:1'])
	expect(service.samples('c1', 'cam')).toHaveLength(1)
	expect(service.snapshot().cameras).toMatchObject([{ connectionId: 'c1', deviceId: 'cam', counters: { measured: 1 } }])
})

test('a saved frame is measured from its file once written, and a failed write is never measured', () => {
	const { sink, measuring } = unit()
	sink().captured(frame(1))
	sink().captured(frame(2))
	expect(measuring).toHaveLength(0)

	sink().saveFailed('s:1')
	sink().saved('s:2', '/frames/2.fit')
	expect(measuring.map(({ source }) => source)).toEqual([{ kind: 'file', path: '/frames/2.fit' }])
	sink().saved('s:1', '/frames/1.fit')
	expect(measuring).toHaveLength(1)
})

test('while a frame is measured only the newest waits, the frames it replaced are skipped, and a failure lets the next one go', async () => {
	const { sink, measuring, events } = unit()
	const warn = spyOn(console, 'warn').mockImplementation(() => undefined)

	for (const generation of [1, 2, 3, 4]) sink().captured(frame(generation), bytes())
	expect(measuring).toHaveLength(1)
	expect(events.at(-1)?.counters).toEqual({ measured: 0, skipped: 2, failed: 0 })

	measuring[0].reject(new Error('unreadable'))
	await waitUntil(() => measuring.length === 2)
	expect(events.at(-1)?.counters).toEqual({ measured: 0, skipped: 2, failed: 1 })

	measuring[1].resolve(measurement(10))
	await waitUntil(() => events.at(-1)?.counters.measured === 1)
	expect(events.at(-1)?.sample?.frameId).toBe('s:4')
	warn.mockRestore()
})

test('a disposed service measures no frame, neither the one that waited nor one Live Stacking answers late', async () => {
	const answer = Promise.withResolvers<FrameMeasurement | undefined>()
	const { sink, measuring, service } = unit(new Map([['s:3', answer.promise]]))

	sink().captured(frame(1), bytes())
	sink().captured(frame(2), bytes())
	sink().captured(frame(3), bytes())
	expect(measuring).toHaveLength(1)

	service[Symbol.dispose]()
	measuring[0].resolve(measurement(10))
	answer.resolve(undefined)
	await Bun.sleep(50)
	expect(measuring).toHaveLength(1)
})

// Simulator connection with its camera connected, its captures, frame registry, and Frame Metrics.
async function simulator() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const database = AppDatabase.memory()
	const frameEvents: CaptureFrameEvent[] = []
	const frames = new CaptureFrameRegistry(images, (event) => frameEvents.push(event), { database, connected: () => true })
	disposables.push(frames)
	const captureEvents: CaptureEvent[] = []
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frames,
		(event) => captureEvents.push(event),
		mkdtempSync(join(root, 'default-')),
	)
	disposables.push(captures)
	const events: FrameMetricsEvent[] = []
	const metrics = new FrameMetricsService(captures, frames, (event) => events.push(event))
	disposables.push(metrics)
	const cameraId = manager.devices.list(client).find((device) => device.type === 'camera')!.id
	manager.devices.switch(client, cameraId, true)
	const camera = manager.devices.camera(client, cameraId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && operations.arbiter.availability(resourceKey(camera)) === 'available')
	const ended = () => captureEvents.some((event) => event.type === 'capture:updated' && ['completed', 'stopped', 'failed'].includes(event.session.phase))
	return { id, cameraId, captures, database, frameEvents, events, ended }
}

// A capture of small frames with stars, with fields replaced.
function request(patch: Partial<CaptureStartRequest> = {}): CaptureStartRequest {
	return {
		token: Bun.randomUUIDv7(),
		exposureMode: 'fixed',
		count: 2,
		delay: 0,
		exposureTime: 0.5,
		frameType: 'LIGHT',
		gain: 0,
		offset: 0,
		binX: 1,
		binY: 1,
		subframe: true,
		x: 0,
		y: 0,
		width: 512,
		height: 512,
		frameFormat: '',
		measure: true,
		output: { mode: 'preview-save', directory: mkdtempSync(join(root, 'frames-')), format: 'FITS' },
		...patch,
	}
}

test('the saved frames of a capture are measured on a worker and keep their metrics in their records', async () => {
	const { id, cameraId, captures, database, frameEvents, events, ended } = await simulator()
	captures.start(id, cameraId, request())
	await waitUntil(ended)
	await waitUntil(() => events.filter((event) => event.sample).length === 2, 60000)

	for (const { sample } of events.filter((event) => event.sample)) {
		expect(sample!.metrics.stars).toBeGreaterThan(0)
		expect(Number.isFinite(sample!.metrics.hfd)).toBeTrue()
		expect(sample!.metrics.background).toBeGreaterThanOrEqual(0)
	}

	const frameId = events.find((event) => event.sample)!.sample!.frameId
	await waitUntil(() => frameEvents.some((event) => event.type === 'captureFrame:updated' && event.frame.frameId === frameId && event.frame.metrics !== undefined))
	const row = database.db.query<{ metrics: string | null }, [string]>('SELECT metrics FROM capture_frames WHERE frame_id = ?').get(frameId)
	expect(JSON.parse(row!.metrics!)).toMatchObject({ stars: expect.any(Number), hfd: expect.any(Number) })
	expect(frameEvents.findLast((event) => event.type === 'captureFrame:updated' && event.frame.frameId === frameId)).toMatchObject({ frame: { thumbnail: true } })
	const thumbnail = database.db.query<{ jpeg: Uint8Array }, [string]>('SELECT jpeg FROM capture_frame_thumbnails WHERE frame_id = ?').get(frameId)
	expect(jpegSize(thumbnail!.jpeg)).toEqual({ width: 170, height: 170, components: 1 })
}, 90000)

// Size and components of a baseline JPEG, read from its start-of-frame marker.
function jpegSize(jpeg: Uint8Array) {
	for (let i = 2; i + 9 < jpeg.length;) {
		if (jpeg[i] !== 0xff) throw new Error('not a JPEG marker')
		const marker = jpeg[i + 1]
		const length = (jpeg[i + 2] << 8) | jpeg[i + 3]
		if (marker >= 0xc0 && marker <= 0xc2) return { height: (jpeg[i + 5] << 8) | jpeg[i + 6], width: (jpeg[i + 7] << 8) | jpeg[i + 8], components: jpeg[i + 9] }
		i += 2 + length
	}

	throw new Error('no start of frame')
}

// Normalized mono frame of a sky background with faint noise and Gaussian stars, deterministic.
function syntheticFrame(width: number, height: number, bayer?: 'RGGB') {
	const raw = new Float32Array(width * height)
	let seed = 1
	const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
	for (let i = 0; i < raw.length; i++) raw[i] = 0.05 + (random() + random() + random() - 1.5) * 0.004

	for (let star = 0; star < 300; star++) {
		const cx = random() * width
		const cy = random() * height
		const peak = random() * 0.5
		for (let y = Math.max(0, Math.floor(cy - 8)); y < Math.min(height, cy + 8); y++) for (let x = Math.max(0, Math.floor(cx - 8)); x < Math.min(width, cx + 8); x++) raw[y * width + x] += peak * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / 8)
	}

	return { header: { NAXIS: 2 }, metadata: { width, height, channels: 1, stride: width, pixelCount: width * height, strideInBytes: width * 4, pixelSizeInBytes: 4, bitpix: Bitpix.FLOAT, bayer }, raw }
}

test('the thumbnail of a large frame is a small JPEG at most THUMBNAIL_SIZE pixels long, a CFA one reduced by whole cells', () => {
	const mono = frameThumbnail(syntheticFrame(4000, 3000))
	expect(mono.byteLength).toBeLessThan(16 * 1024)
	// ceil(4000 / THUMBNAIL_SIZE) = 21: 190 x 142.
	expect(jpegSize(mono)).toEqual({ width: 190, height: 142, components: 1 })

	// An even factor, 22: 181 x 136.
	expect(jpegSize(frameThumbnail(syntheticFrame(4000, 3000, 'RGGB')))).toEqual({ width: 181, height: 136, components: 1 })
	// A small frame keeps its size, and a small CFA one is still reduced by whole cells.
	expect(jpegSize(frameThumbnail(syntheticFrame(120, 80)))).toEqual({ width: 120, height: 80, components: 1 })
	expect(jpegSize(frameThumbnail(syntheticFrame(120, 80, 'RGGB')))).toEqual({ width: 60, height: 40, components: 1 })
})

test('a preview-only capture is measured from its bytes, and one that does not ask is never measured', async () => {
	const { id, cameraId, captures, events, ended } = await simulator()
	captures.start(id, cameraId, request({ measure: undefined, count: 1, output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(ended)
	await Bun.sleep(500)
	expect(events).toEqual([])

	const second = await simulator()
	second.captures.start(second.id, second.cameraId, request({ count: 1, output: { mode: 'preview-only', format: 'FITS' } }))
	await waitUntil(second.ended)
	await waitUntil(() => second.events.some((event) => event.sample), 60000)
	expect(second.events.find((event) => event.sample)?.sample?.metrics.stars).toBeGreaterThan(0)
}, 90000)

test('a frame Live Stacking measures raw is recorded from its measurement, and one it does not is measured here', async () => {
	const answers = new Map<string, PromiseWithResolvers<FrameMeasurement | undefined>>([1, 2, 3].map((generation) => [`s:${generation}`, Promise.withResolvers()]))
	const { sink, measuring, recorded, events } = unit(new Map(Array.from(answers, ([frameId, answer]) => [frameId, answer.promise])))

	// A preview-only frame waits for Live Stacking, which measures it once.
	sink().captured(frame(1), bytes())
	expect(measuring).toHaveLength(0)
	answers.get('s:1')!.resolve(measurement(30))
	await waitUntil(() => recorded.length === 1)
	expect(events.at(-1)).toMatchObject({ counters: { measured: 1, skipped: 0 }, sample: { frameId: 's:1', metrics: { stars: 30 } } })
	expect(measuring).toHaveLength(0)

	// A frame Live Stacking ends without a raw measurement, such as a calibrated one, is measured here: from its file, or once
	// it is written.
	sink().captured(frame(2))
	sink().saved('s:2', '/frames/2.fit')
	answers.get('s:2')!.resolve(undefined)
	await waitUntil(() => measuring.length === 1)
	expect(measuring[0].source).toEqual({ kind: 'file', path: '/frames/2.fit' })
	measuring[0].resolve(measurement(12))

	sink().captured(frame(3))
	answers.get('s:3')!.resolve(undefined)
	await Bun.sleep(10)
	sink().saved('s:3', '/frames/3.fit')
	await waitUntil(() => measuring.length === 2)
	expect(measuring[1].source).toEqual({ kind: 'file', path: '/frames/3.fit' })
	measuring[1].resolve(measurement(14))

	// A frame Live Stacking never admitted is measured here.
	sink().captured(frame(4), bytes())
	await waitUntil(() => measuring.length === 3)
})

test('a frame Live Stacking has not answered by the next frame is measured here, and the newest never waits for it', async () => {
	const answers = new Map<string, PromiseWithResolvers<FrameMeasurement | undefined>>([1, 2, 3, 4].map((generation) => [`s:${generation}`, Promise.withResolvers()]))
	const { sink, measuring, recorded, events } = unit(new Map(Array.from(answers, ([frameId, answer]) => [frameId, answer.promise])))
	const samples = () => events.flatMap((event) => (event.sample ? [event.sample.frameId] : []))

	// Live Stacking keeps the first frame pending while more arrive: the first is measured here, and so is the newest.
	sink().captured(frame(1), bytes())
	expect(measuring).toHaveLength(0)
	sink().captured(frame(2), bytes())
	sink().captured(frame(3), bytes())
	expect(measuring).toHaveLength(1)
	measuring[0].resolve(measurement(10))
	await waitUntil(() => measuring.length === 2)
	measuring[1].resolve(measurement(11))
	await waitUntil(() => samples().length === 2)
	expect(samples()).toEqual(['s:1', 's:3'])
	expect(events.at(-1)?.counters).toEqual({ measured: 2, skipped: 1, failed: 0 })

	// A late answer for a frame measured here changes nothing; an answer for the newest frame lets the next one wait again.
	answers.get('s:1')!.resolve(measurement(99))
	answers.get('s:3')!.resolve(measurement(98))
	await Bun.sleep(10)
	expect(samples()).toEqual(['s:1', 's:3'])
	sink().captured(frame(4), bytes())
	answers.get('s:4')!.resolve(measurement(20))
	await waitUntil(() => samples().length === 3)
	expect(samples()).toEqual(['s:1', 's:3', 's:4'])
	expect(measuring).toHaveLength(2)
	expect(recorded).toEqual(['s:1', 's:3', 's:4'])
})
