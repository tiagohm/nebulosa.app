import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { type CaptureFrameEvent, type CaptureFrameOrigin, type CaptureFramePage, CaptureFrameRegistry, type CaptureFrameRegistryOptions, createCaptureFrameRoutes, FRAMES_PER_SOURCE, MAX_LEASED_FRAMES } from './captureframes'
import type { CaptureFrame } from './captures'
import { AppDatabase } from './database'
import { type EquipmentResolver, NO_EQUIPMENT } from './equipment'
import { insertEquipment } from './equipment.fixture'
import { ImageStore } from './images'
import { samplePlan } from './sequencer.fixture'
import { SequencerPlanStore, SequencerRunStore } from './sequencer.store'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-capture-frames-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

// Size of a FITS block, in bytes.
const BLOCK = 2880

// Returns the bytes of an 8-bit grayscale FITS image.
function fits(width = 8, height = 4) {
	const cards = ['SIMPLE  =                    T', 'BITPIX  =                    8', 'NAXIS   =                    2', `NAXIS1  = ${String(width).padStart(20)}`, `NAXIS2  = ${String(height).padStart(20)}`, 'EXPTIME =                  2.5', 'END']
	const header = Buffer.alloc(BLOCK, ' ')
	for (const [i, card] of cards.entries()) header.write(card.padEnd(80), i * 80, 'latin1')
	return new Uint8Array(Buffer.concat([header, Buffer.alloc(BLOCK)]))
}

// Creates a registry over a database in memory, or over the database of an earlier registry to restart it.
function setup(options: Partial<CaptureFrameRegistryOptions> = {}) {
	const images = new ImageStore()
	const events: CaptureFrameEvent[] = []
	const database = options.database ?? AppDatabase.memory()
	const registry = new CaptureFrameRegistry(images, (event) => events.push(event), { connected: () => true, ...options, database })
	disposables.push(registry)

	// Decodes a frame of a camera and records it as previewed, as the capture service (or Auto Focus, by origin) does;
	// a frame with a path is saved unless its file state is given.
	async function preview(
		generation: number,
		{
			sessionId = 'session',
			connectionId = 'connection',
			deviceId = 'camera',
			cameraName = 'Camera',
			path,
			file = path ? 'saved' : undefined,
			origin,
		}: { sessionId?: string; connectionId?: string; deviceId?: string; cameraName?: string; path?: string; file?: CaptureFrame['file']; origin?: CaptureFrameOrigin } = {},
	) {
		const time = Date.UTC(2026, 9, 23, 0, 0, generation)
		if (path) writeFileSync(path, fits())
		const info = await images.openCapture(fits(), `${cameraName} #${generation}`, { connectionId, deviceId, frameId: `${sessionId}:${generation}`, time, path })
		const frame: CaptureFrame = { imageId: info.id, sessionId, connectionId, deviceId, generation, time, path, file, frameType: 'LIGHT', width: info.width, height: info.height, channels: info.channels, acquisition: info.acquisition }
		registry.previewed(info, frame, cameraName, origin)
		return info
	}

	return { images, events, registry, database, preview }
}

describe('frames', () => {
	test('the first frame is the latest, in memory, and not saved', async () => {
		const { registry, preview, events } = setup()
		await preview(1)

		const { sources } = registry.snapshot()
		expect(sources).toHaveLength(1)
		expect(sources[0]).toMatchObject({ connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', connected: true, latestFrameId: 'session:1', latestAvailableFrameId: 'session:1', latestRestored: false, count: 0 })
		const page = await registry.recent('connection', 'camera')
		expect(page.latest).toMatchObject({ frameId: 'session:1', availability: 'memory', width: 8, height: 4, acquisition: { exposure: 2.5 } })
		expect(page.frames).toEqual([])
		expect(events.at(-1)).toMatchObject({ type: 'captureFrame:updated', frame: { frameId: 'session:1' } })
	})

	test('a saved frame records the equipment its device resolved to when it was taken, read back by path', async () => {
		const database = AppDatabase.memory()
		insertEquipment(database, 'main')
		let bound: string | undefined = 'main'
		const equipment: EquipmentResolver = { ...NO_EQUIPMENT, resolvedEquipment: () => bound }
		const { registry, preview } = setup({ database, equipment })
		const first = join(root, 'cataloged-1.fit')
		const second = join(root, 'cataloged-2.fit')
		await preview(1, { path: first })
		bound = undefined
		await preview(2, { path: second })

		expect(registry.cameraOfPath(first)).toBe('main')
		expect(registry.cameraOfPath(second)).toBeUndefined()
		expect(registry.cameraOfPath(join(root, 'never-captured.fit'))).toBeUndefined()

		database.db.query("DELETE FROM equipment WHERE equipment_id = 'main'").run()
		registry.equipmentRemoved('main')
		expect(registry.cameraOfPath(first)).toBeUndefined()
	})

	test('the frames of one equipment reached through two connections are one camera, under the device that is it now', async () => {
		const database = AppDatabase.memory()
		insertEquipment(database, 'main')
		let present = { connectionId: 'before', deviceId: 'camera' }
		const resolves = (device: { connectionId: string; deviceId: string }) => (device.connectionId === present.connectionId && device.deviceId === present.deviceId ? 'main' : undefined)
		const equipment: EquipmentResolver = { ...NO_EQUIPMENT, resolvedEquipment: resolves, presentInterface: (id) => (id === 'main' ? present : undefined) }
		const { registry, preview } = setup({ database, equipment })
		await preview(1, { connectionId: 'before', deviceId: 'camera', path: join(root, 'moved-1.fit') })
		present = { connectionId: 'after', deviceId: 'renamed' }
		await preview(2, { connectionId: 'after', deviceId: 'renamed', path: join(root, 'moved-2.fit') })

		const { sources } = registry.snapshot()
		expect(sources).toHaveLength(1)
		expect(sources[0]).toMatchObject({ connectionId: 'after', deviceId: 'renamed', count: 2 })
		const page = await registry.recent('after', 'renamed')
		expect(page.frames.map((frame) => [frame.frameId, frame.connectionId, frame.deviceId])).toEqual([
			['session:2', 'after', 'renamed'],
			['session:1', 'after', 'renamed'],
		])
		expect(database.db.query('SELECT connection_id, device_id, camera_id FROM capture_frames ORDER BY sequence').all()).toEqual([
			{ connection_id: 'before', device_id: 'camera', camera_id: 'main' },
			{ connection_id: 'after', device_id: 'renamed', camera_id: 'main' },
		])

		const restarted = setup({ database, equipment })
		expect(restarted.registry.snapshot().sources).toEqual([expect.objectContaining({ connectionId: 'after', deviceId: 'renamed', count: 2 })])
	})

	test('a newer previewed-only frame replaces the latest, whose frame is expired and never listed', async () => {
		const { registry, preview, images } = setup()
		const first = await preview(1)
		await preview(2)

		expect(images.name(first.id)).toBeUndefined()
		const page = await registry.recent('connection', 'camera')
		expect(page.latest?.frameId).toBe('session:2')
		expect(page.frames).toEqual([])
		expect((await registry.frame('session:1'))!).toMatchObject({ availability: 'unavailable', reason: 'expired', imageId: undefined })
		expect(registry.snapshot().sources[0]).toMatchObject({ latestFrameId: 'session:2', latestAvailableFrameId: 'session:2', count: 0 })
	})

	test('a saved latest frame is also the newest saved frame', async () => {
		const { registry, preview } = setup()
		await preview(1, { path: join(root, 'latest-saved-1.fits') })

		const page = await registry.recent('connection', 'camera')
		expect(page.latest?.frameId).toBe('session:1')
		expect(page.frames.map((frame) => frame.frameId)).toEqual(['session:1'])
		expect(registry.snapshot().sources[0].count).toBe(1)
	})

	test('previewed-only frames never evict saved frames', async () => {
		const { registry, preview } = setup()
		await preview(1, { path: join(root, 'kept-1.fits') })
		await preview(2, { path: join(root, 'kept-2.fits') })
		for (let generation = 3; generation <= 102; generation++) await preview(generation)

		const page = await registry.recent('connection', 'camera')
		expect(page.latest?.frameId).toBe('session:102')
		expect(page.frames.map((frame) => [frame.frameId, frame.availability])).toEqual([
			['session:2', 'file'],
			['session:1', 'file'],
		])
	})

	test(`the latest ${FRAMES_PER_SOURCE} saved frames of a camera come first, older ones by pages, and a previewed-only latest takes none of them`, async () => {
		const { registry, preview } = setup()
		for (let generation = 1; generation <= FRAMES_PER_SOURCE + 3; generation++) await preview(generation, { path: join(root, `limit-${generation}.fits`) })
		await preview(FRAMES_PER_SOURCE + 4)

		const { latest, frames, next } = await registry.recent('connection', 'camera')
		expect(latest?.frameId).toBe(`session:${FRAMES_PER_SOURCE + 4}`)
		expect(frames).toHaveLength(FRAMES_PER_SOURCE)
		expect(frames[0].frameId).toBe(`session:${FRAMES_PER_SOURCE + 3}`)
		expect(frames.at(-1)!.frameId).toBe('session:4')
		expect(next).toBe(String(frames.at(-1)!.sequence))
		expect(registry.snapshot().sources[0].count).toBe(FRAMES_PER_SOURCE + 3)

		const first = await registry.recent('connection', 'camera', Number(next), 2)
		expect(first.latest).toBeUndefined()
		expect(first.frames.map(({ frameId }) => frameId)).toEqual(['session:3', 'session:2'])
		const last = await registry.recent('connection', 'camera', Number(first.next), 2)
		expect(last.frames.map(({ frameId }) => frameId)).toEqual(['session:1'])
		expect(last.next).toBeUndefined()

		const route = createCaptureFrameRoutes(registry)['/api/capture-frames/sources/:connectionId/:deviceId']
		const request = Object.assign(new Request(`http://localhost/api/capture-frames/sources/connection/camera?before=${next}&limit=3`), { params: { connectionId: 'connection', deviceId: 'camera' } })
		const page = (await (await route.GET(request as never)).json()) as CaptureFramePage
		expect(page.frames.map(({ frameId }) => frameId)).toEqual(['session:3', 'session:2', 'session:1'])
		expect(page.next).toBeUndefined()
	})

	test('an older saved frame is found after a restart, though no page listed it', async () => {
		const { preview, database } = setup()
		for (let generation = 1; generation <= FRAMES_PER_SOURCE + 2; generation++) await preview(generation, { path: join(root, `older-${generation}.fits`) })

		const restarted = setup({ database })
		expect(restarted.registry.snapshot().sources[0].count).toBe(FRAMES_PER_SOURCE + 2)
		expect(await restarted.registry.frame('session:1')).toMatchObject({ frameId: 'session:1', file: 'saved', fileName: 'older-1.fits' })
		expect(await restarted.registry.frame('gone:1')).toBeUndefined()
	})

	test('an Auto Focus frame becomes the latest frame of its camera, is never saved, and closes the previous one', async () => {
		const { registry, preview, images } = setup()
		await preview(1, { path: join(root, 'autofocus-saved-1.fits') })
		const first = await preview(1, { sessionId: 'focus', origin: 'autofocus' })

		let page = await registry.recent('connection', 'camera')
		expect(page.latest).toMatchObject({ frameId: 'focus:1', origin: 'autofocus', availability: 'memory' })
		expect(page.latest!.file).toBeUndefined()
		expect(page.frames.map((frame) => [frame.frameId, frame.origin])).toEqual([['session:1', 'capture']])

		await preview(2, { sessionId: 'focus', origin: 'autofocus' })
		expect(images.name(first.id)).toBeUndefined()
		expect((await registry.frame('focus:1'))!).toMatchObject({ availability: 'unavailable', reason: 'expired' })
		page = await registry.recent('connection', 'camera')
		expect(page.latest?.frameId).toBe('focus:2')
		expect(page.frames.map((frame) => frame.frameId)).toEqual(['session:1'])
		expect(registry.snapshot().sources[0]).toMatchObject({ latestFrameId: 'focus:2', latestAvailableFrameId: 'focus:2', count: 1 })
	})

	test('the write of a capture frame completing after an Auto Focus frame never takes the latest frame back', async () => {
		const { registry, preview } = setup()
		const path = join(root, 'late-1.fits')
		await preview(1, { path, file: 'saving' })
		await preview(1, { sessionId: 'focus', origin: 'autofocus' })
		registry.written({ sessionId: 'session', generation: 1, connectionId: 'connection', deviceId: 'camera', time: Date.UTC(2026, 9, 23, 0, 0, 1), frameType: 'LIGHT', path, cameraName: 'Camera' }, 'saved')

		const page = await registry.recent('connection', 'camera')
		expect(page.latest).toMatchObject({ frameId: 'focus:1', origin: 'autofocus' })
		expect(page.frames.map((frame) => [frame.frameId, frame.file, frame.availability])).toEqual([['session:1', 'saved', 'file']])
		expect(page.latest!.sequence).toBeGreaterThan(page.frames[0].sequence)
	})

	test('an Auto Focus frame of one camera never replaces the latest frame of another', async () => {
		const { registry, preview } = setup()
		await preview(1, { deviceId: 'main' })
		await preview(1, { deviceId: 'guide', sessionId: 'focus', origin: 'autofocus' })

		expect((await registry.recent('connection', 'main')).latest).toMatchObject({ frameId: 'session:1', origin: 'capture', availability: 'memory' })
		expect((await registry.recent('connection', 'guide')).latest).toMatchObject({ frameId: 'focus:1', origin: 'autofocus', availability: 'memory' })
	})

	test('a camera without frames has an empty page', async () => {
		const { registry } = setup()
		expect(await registry.recent('connection', 'unknown')).toEqual({ frames: [] })
	})

	test('cameras of the same name on different connections are kept apart', async () => {
		const { registry, preview } = setup()
		await preview(1, { connectionId: 'a', deviceId: 'camera', sessionId: 'sa' })
		await preview(1, { connectionId: 'b', deviceId: 'camera', sessionId: 'sb' })

		const { sources } = registry.snapshot()
		expect(sources.map((source) => source.connectionId).sort()).toEqual(['a', 'b'])
		// The latest frame of one camera never closes the latest frame of another.
		expect((await registry.recent('a', 'camera')).latest).toMatchObject({ frameId: 'sa:1', availability: 'memory' })
		expect((await registry.recent('b', 'camera')).latest).toMatchObject({ frameId: 'sb:1', availability: 'memory' })
	})

	test('every camera is remembered', async () => {
		const { registry, preview } = setup()
		for (let i = 0; i < 40; i++) await preview(1, { deviceId: `camera-${i}`, sessionId: `s${i}` })
		expect(registry.snapshot().sources).toHaveLength(40)
	})

	test('a saved frame becomes available from its file once its document is closed', async () => {
		const { registry, preview } = setup()
		const path = join(root, 'saved-1.fits')
		await preview(1, { path })
		await preview(2)

		expect((await registry.frame('session:1'))!).toMatchObject({ availability: 'file', file: 'saved', fileName: 'saved-1.fits' })
		expect(JSON.stringify(await registry.frame('session:1'))).not.toContain(root.replaceAll('\\', '\\\\'))
		expect((await registry.recent('connection', 'camera')).frames.map((frame) => frame.frameId)).toEqual(['session:1'])
	})

	test('a removed saved file makes its frame unavailable, and it stays listed', async () => {
		const { registry, preview } = setup()
		const path = join(root, 'removed-1.fits')
		await preview(1, { path })
		await preview(2)
		rmSync(path)

		expect((await registry.frame('session:1'))!).toMatchObject({ availability: 'unavailable', reason: 'fileMissing' })
		expect(await registry.open('session:1', 'tab')).toEqual({ status: 'refused', code: 'fileMissing' })
		expect((await registry.recent('connection', 'camera')).frames[0]).toMatchObject({ frameId: 'session:1', reason: 'fileMissing' })
	})

	test('a saved frame the preview skipped is recorded from its file; a failed one is not', () => {
		const { registry } = setup()
		const frame = { sessionId: 'session', connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 0, frameType: 'LIGHT' as const }
		registry.written({ ...frame, generation: 1, path: join(root, 'skipped-1.fits') }, 'saved')
		registry.written({ ...frame, generation: 2, path: join(root, 'skipped-2.fits') }, 'failed')

		expect(registry.snapshot().sources[0]).toMatchObject({ latestFrameId: undefined, latestAvailableFrameId: 'session:1', latestRestored: true, count: 1 })
	})

	test('a captured frame publishes the optics and binning its capture used, which give its image scale', async () => {
		const { registry } = setup()
		const frame = { sessionId: 'session', connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 0, frameType: 'LIGHT' as const }
		const settings = { binX: 2, binY: 2, gain: 100, offset: 10, readoutMode: '' }
		registry.written({ ...frame, generation: 1, path: join(root, 'optics-1.fits') }, 'saved', { ...settings, optics: { focalLength: 400, pixelSize: { x: 3.76, y: 3.76 } } })
		registry.written({ ...frame, generation: 2, path: join(root, 'optics-2.fits') }, 'saved', settings)
		registry.written({ ...frame, generation: 3, path: join(root, 'optics-3.fits') }, 'saved')

		const [third, second, first] = (await registry.recent('connection', 'camera')).frames
		expect(first).toMatchObject({ optics: { focalLength: 400, pixelSize: { x: 3.76, y: 3.76 } }, binning: { x: 2, y: 2 } })
		expect(second.optics).toBeUndefined()
		expect(second.binning).toEqual({ x: 2, y: 2 })
		expect(third.binning).toBeUndefined()
	})

	test('a previewed-only frame publishes the optics and binning its preview named, its pixel size completed from the equipment', async () => {
		const equipment: EquipmentResolver = { ...NO_EQUIPMENT, resolvedEquipment: () => 'main', equipmentSensor: () => ({ width: 8, height: 4, pixelSize: 3.76 }) }
		const { registry, images } = setup({ equipment })
		const info = await images.openCapture(fits(), 'Camera #1', { connectionId: 'connection', deviceId: 'camera', frameId: 'session:1', time: 1 })
		registry.previewed(info, { imageId: info.id, sessionId: 'session', connectionId: 'connection', deviceId: 'camera', generation: 1, time: 1, frameType: 'LIGHT', width: 8, height: 4, channels: 1, acquisition: {}, optics: { focalLength: 400 }, binning: { x: 2, y: 2 } }, 'Camera')

		expect((await registry.recent('connection', 'camera')).latest).toMatchObject({ optics: { focalLength: 400, pixelSize: { x: 3.76, y: 3.76 } }, binning: { x: 2, y: 2 } })
		// A frame of another operation names no binning of its own and keeps the one its header names.
		const other = await images.openCapture(fits(), 'Camera #2', { connectionId: 'connection', deviceId: 'camera', frameId: 'focus:1', time: 2 })
		registry.previewed(other, { imageId: other.id, sessionId: 'focus', connectionId: 'connection', deviceId: 'camera', generation: 1, time: 2, frameType: 'LIGHT', width: 8, height: 4, channels: 1, acquisition: { binning: { x: 3, y: 3 } } }, 'Camera', 'autofocus')
		expect((await registry.recent('connection', 'camera')).latest).toMatchObject({ frameId: 'focus:1', binning: { x: 3, y: 3 } })
	})

	test('a latest frame being saved joins the saved frames once written, even after a newer frame', async () => {
		const { registry, preview, images } = setup()
		const path = join(root, 'writing-1.fits')
		writeFileSync(path, fits())
		const time = Date.UTC(2026, 9, 23)
		const info = await images.openCapture(fits(), 'Camera #1', { connectionId: 'connection', deviceId: 'camera', frameId: 'session:1', time, path })
		registry.previewed(info, { imageId: info.id, sessionId: 'session', connectionId: 'connection', deviceId: 'camera', generation: 1, time, path, file: 'saving', frameType: 'LIGHT', width: info.width, height: info.height, channels: info.channels, acquisition: info.acquisition }, 'Camera')
		expect((await registry.recent('connection', 'camera')).frames).toEqual([])

		await preview(2)
		registry.written({ sessionId: 'session', generation: 1, connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time, frameType: 'LIGHT', path }, 'saved')

		const page = await registry.recent('connection', 'camera')
		expect(page.latest?.frameId).toBe('session:2')
		expect(page.frames.map((frame) => [frame.frameId, frame.availability])).toEqual([['session:1', 'file']])
	})

	test('a failed write never joins the saved frames', async () => {
		const { registry, preview } = setup()
		const path = join(root, 'failing-1.fits')
		await preview(1, { path })
		registry.written({ sessionId: 'session', generation: 1, connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 0, frameType: 'LIGHT', path }, 'failed')
		await preview(2)

		expect((await registry.frame('session:1'))!).toMatchObject({ frameId: 'session:1', file: 'failed', availability: 'unavailable', reason: 'saveFailed' })
		expect((await registry.recent('connection', 'camera')).frames).toEqual([])
	})

	test('revisions increase with every change', async () => {
		const { preview, events } = setup()
		await preview(1)
		await preview(2)

		const revisions = events.map((event) => event.source.revision)
		expect(revisions).toEqual(revisions.toSorted((a, b) => a - b))
		expect(new Set(revisions).size).toBe(revisions.length)
	})

	test('disconnecting the camera republishes it and keeps its frames', async () => {
		const { registry, preview, events } = setup()
		await preview(1)
		registry.deviceChanged({ type: 'device:removed', connectionId: 'connection', id: 'camera' })

		expect(events.at(-1)).toMatchObject({ type: 'captureSource:updated', source: { deviceId: 'camera', latestFrameId: 'session:1' } })
		expect((await registry.frame('session:1'))!.availability).toBe('memory')
	})
})

describe('leases', () => {
	test('a leased frame stays open when a newer frame arrives, and closes once released', async () => {
		const { registry, preview, images } = setup()
		const first = await preview(1)
		const opened = await registry.open('session:1', 'tab')
		expect(opened).toMatchObject({ status: 'opened', info: { id: first.id }, frame: { frameId: 'session:1' } })
		await preview(2)

		expect(images.name(first.id)).toBeDefined()
		expect((await registry.frame('session:1'))!.availability).toBe('memory')

		expect(registry.release(opened.status === 'opened' ? opened.lease : '')).toBeTrue()
		expect(images.name(first.id)).toBeUndefined()
		expect((await registry.frame('session:1'))!.availability).toBe('unavailable')
	})

	test('releasing the lease of the latest frame keeps it open', async () => {
		const { registry, preview, images } = setup()
		const info = await preview(1)
		const opened = await registry.open('session:1', 'tab')
		if (opened.status === 'opened') registry.release(opened.lease)

		expect(images.name(info.id)).toBeDefined()
	})

	test('two opens of the same frame share its document', async () => {
		const { registry, preview, images } = setup()
		const first = await preview(1)
		const a = await registry.open('session:1', 'tab')
		const b = await registry.open('session:1', 'other')
		await preview(2)

		if (a.status === 'opened') registry.release(a.lease)
		expect(images.name(first.id)).toBeDefined()
		if (b.status === 'opened') registry.release(b.lease)
		expect(images.name(first.id)).toBeUndefined()
	})

	test('a saved frame is reopened from its file once, as a new document, for concurrent opens', async () => {
		const { registry, preview, images } = setup()
		const path = join(root, 'reopened-1.fits')
		const first = await preview(1, { path })
		await preview(2)

		const [a, b] = await Promise.all([registry.open('session:1', 'tab'), registry.open('session:1', 'tab')])
		expect(a.status).toBe('opened')
		expect(b.status).toBe('opened')
		if (a.status !== 'opened' || b.status !== 'opened') return
		expect(a.info.id).toBe(b.info.id)
		expect(a.info.id).not.toBe(first.id)
		expect(a.info).toMatchObject({ origin: 'file', width: 8, height: 4 })
		expect((await registry.frame('session:1'))!.availability).toBe('memory')

		registry.release(a.lease)
		registry.release(b.lease)
		expect(images.name(a.info.id)).toBeUndefined()
		expect((await registry.frame('session:1'))!.availability).toBe('file')
	})

	test('refuses unknown and expired frames', async () => {
		const { registry, preview } = setup()
		await preview(1)
		await preview(2)

		expect(await registry.open('session:9', 'tab')).toEqual({ status: 'refused', code: 'notFound' })
		expect(await registry.open('session:1', 'tab')).toEqual({ status: 'refused', code: 'expired' })
	})

	test(`refuses to keep more than ${MAX_LEASED_FRAMES} older frames open`, async () => {
		const { registry, preview } = setup()

		for (let i = 0; i < MAX_LEASED_FRAMES; i++) {
			await preview(1, { deviceId: `camera-${i}`, sessionId: `s${i}` })
			expect((await registry.open(`s${i}:1`, 'tab')).status).toBe('opened')
			await preview(2, { deviceId: `camera-${i}`, sessionId: `s${i}` })
		}

		// The latest frame of a camera is always open.
		expect((await registry.open('s0:2', 'tab')).status).toBe('opened')
		await preview(3, { deviceId: 'camera-0', sessionId: 's0' })
		expect(await registry.open('s1:2', 'tab')).toMatchObject({ status: 'opened' })
		await preview(3, { deviceId: 'camera-1', sessionId: 's1' })
		const path = join(root, 'limit.fits')
		await preview(1, { deviceId: 'camera-x', sessionId: 'sx', path })
		await preview(2, { deviceId: 'camera-x', sessionId: 'sx' })
		expect(await registry.open('sx:1', 'tab')).toEqual({ status: 'refused', code: 'limit' })
	})

	test('reconciling releases the leases a client no longer uses and reports the lost ones', async () => {
		const { registry, preview, images } = setup()
		const first = await preview(1)
		const opened = await registry.open('session:1', 'tab')
		await preview(2)
		if (opened.status !== 'opened') throw new Error('not opened')

		expect(registry.reconcile('tab', [opened.lease, 'gone'])).toEqual({ lost: ['gone'] })
		expect(images.name(first.id)).toBeDefined()
		expect(registry.reconcile('tab', [])).toEqual({ lost: [] })
		expect(images.name(first.id)).toBeUndefined()
	})

	test('the leases of a client survive its sockets for the grace period', async () => {
		const { registry, preview, images } = setup({ leaseGrace: 50 })
		const first = await preview(1)
		await registry.open('session:1', 'tab')
		await preview(2)

		registry.connected('tab')
		registry.disconnected('tab')
		await Bun.sleep(20)
		registry.connected('tab')
		await Bun.sleep(60)
		expect(images.name(first.id)).toBeDefined()

		registry.disconnected('tab')
		await Bun.sleep(80)
		expect(images.name(first.id)).toBeUndefined()
	})

	test('a document lost with the image worker leaves its leases and frame', async () => {
		const { registry, preview, images } = setup()
		await preview(1)
		const opened = await registry.open('session:1', 'tab')
		if (opened.status !== 'opened') throw new Error('not opened')
		images.close(opened.info.id)

		// The registry learns of the closed document through the discard listener.
		expect((await registry.frame('session:1'))!.availability).toBe('unavailable')
		expect(registry.reconcile('tab', [opened.lease])).toEqual({ lost: [opened.lease] })
	})
})

describe('persistence', () => {
	test('saved frames survive a restart, without a latest frame; previewed-only ones do not', async () => {
		const { registry, preview, database } = setup()
		const path = join(root, 'persisted-1.fits')
		await preview(1, { path })
		await preview(2)

		const restarted = setup({ database })
		const page = await restarted.registry.recent('connection', 'camera')
		expect(page.latest).toBeUndefined()
		expect(page.frames.map((frame) => [frame.frameId, frame.availability])).toEqual([['session:1', 'file']])
		expect(await restarted.registry.frame('session:2')).toBeUndefined()
		expect(restarted.registry.snapshot().sources[0]).toMatchObject({ latestFrameId: undefined, latestAvailableFrameId: 'session:1', latestRestored: true })
		expect(restarted.registry.snapshot().epoch).not.toBe(registry.snapshot().epoch)

		await restarted.preview(1, { sessionId: 'next' })
		const reloaded = await restarted.registry.recent('connection', 'camera')
		expect(reloaded.latest!.frameId).toBe('next:1')
		expect(reloaded.latest!.sequence).toBeGreaterThan(reloaded.frames[0].sequence)
		expect(restarted.registry.snapshot().sources[0].latestRestored).toBeFalse()
	})

	test('a saved frame measured later is updated in place and keeps the frame a Sequencer run recorded', async () => {
		const { registry, preview, database } = setup()
		await preview(1, { path: join(root, 'run-frame-1.fits') })
		const plans = new SequencerPlanStore(database)
		const runs = new SequencerRunStore(database)
		const plan = samplePlan()
		plans.save(plan, 0, false)
		runs.start({ runId: 'run', planId: plan.id, planName: plan.name, planRevision: 1, site: { name: 'Site', latitude: -23, longitude: -46, elevation: 800, timeZone: 'America/Sao_Paulo' }, startedAt: 1 })
		plans.recordFrame({ runId: 'run', planId: plan.id, frameId: 'session:1', targetId: plan.targets[0].id, block: plan.targets[0].blocks[0] })

		registry.measured('session:1', { stars: 40, hfd: 2.5, background: 0.01, noise: 0.001 })

		expect(database.db.query('SELECT metrics IS NOT NULL AS measured FROM capture_frames').all()).toEqual([{ measured: 1 }])
		expect(runs.frames('run').map((entry) => entry.frameId)).toEqual(['session:1'])
		expect(plans.list()[0]).toMatchObject({ acquired: 1 })
	})

	test('a restart never brings back an Auto Focus frame, which offers the newest saved frame as Latest saved', async () => {
		const { registry, preview, database } = setup()
		await preview(1, { path: join(root, 'restart-saved-1.fits') })
		await preview(1, { sessionId: 'focus', origin: 'autofocus' })
		expect(database.db.query('SELECT frame_id FROM capture_frames').all()).toEqual([{ frame_id: 'session:1' }])

		const restarted = setup({ database })
		const page = await restarted.registry.recent('connection', 'camera')
		expect(page.latest).toBeUndefined()
		expect(await restarted.registry.frame('focus:1')).toBeUndefined()
		expect(page.frames.map((frame) => [frame.frameId, frame.origin])).toEqual([['session:1', 'capture']])
		expect(restarted.registry.snapshot().sources[0]).toMatchObject({ latestFrameId: undefined, latestAvailableFrameId: 'session:1', latestRestored: true })
	})

	test('the database holds no document id nor previewed-only frame', async () => {
		const { preview, database } = setup()
		const info = await preview(1)
		await preview(2, { path: join(root, 'persisted-2.fits') })

		const rows = database.db.query('SELECT * FROM capture_frames').all()
		expect(rows).toMatchObject([{ frame_id: 'session:2', origin: 'capture', connection_id: 'connection', device_id: 'camera', path: join(root, 'persisted-2.fits') }])
		expect(JSON.stringify(rows)).not.toContain(info.id)
	})

	test('every saved frame keeps its row, and a restart lists the newest of each camera', async () => {
		const { preview, database } = setup()
		for (let generation = 1; generation <= FRAMES_PER_SOURCE + 5; generation++) await preview(generation, { path: join(root, `history-${generation}.fits`) })
		expect(database.db.query('SELECT count(*) AS count FROM capture_frames').get()).toEqual({ count: FRAMES_PER_SOURCE + 5 })

		const restarted = setup({ database })
		const page = await restarted.registry.recent('connection', 'camera')
		expect(page.frames).toHaveLength(FRAMES_PER_SOURCE)
		expect(page.frames[0].frameId).toBe(`session:${FRAMES_PER_SOURCE + 5}`)
		expect(page.frames.at(-1)!.frameId).toBe('session:6')
	})

	test('a frame whose write failed after all loses its row', async () => {
		const { registry, preview, database } = setup()
		const path = join(root, 'failed-later.fits')
		await preview(1, { path })
		registry.written({ sessionId: 'session', generation: 1, connectionId: 'connection', deviceId: 'camera', time: 0, frameType: 'LIGHT', path, cameraName: 'Camera' }, 'failed')
		expect(database.db.query('SELECT count(*) AS count FROM capture_frames').get()).toEqual({ count: 0 })
	})

	test('a measured saved frame keeps its thumbnail, served by its route, flagged after a restart, and lost with its row', async () => {
		const { registry, preview, database, events } = setup()
		const path = join(root, 'thumbnail-1.fits')
		await preview(1, { path })
		await preview(2)
		const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

		registry.measured('session:1', { stars: 40, hfd: 2.5, background: 0.01, noise: 0.001 }, jpeg)
		registry.measured('session:2', { stars: 30, hfd: 2.4, background: 0.01, noise: 0.001 }, jpeg)

		expect(events.findLast((event) => event.type === 'captureFrame:updated' && event.frame.frameId === 'session:1')).toMatchObject({ frame: { thumbnail: true } })
		expect((await registry.frame('session:2'))!.thumbnail).toBeUndefined()
		expect(database.db.query('SELECT frame_id FROM capture_frame_thumbnails').all()).toEqual([{ frame_id: 'session:1' }])

		const route = createCaptureFrameRoutes(registry)['/api/capture-frames/frames/:frameId/thumbnail']
		const get = (frameId: string) => route.GET(Object.assign(new Request(`http://localhost/api/capture-frames/frames/${encodeURIComponent(frameId)}/thumbnail`), { params: { frameId: encodeURIComponent(frameId) } }) as never)
		const served = get('session:1')
		expect(served.status).toBe(200)
		expect(served.headers.get('Content-Type')).toBe('image/jpeg')
		expect(new Uint8Array(await served.arrayBuffer())).toEqual(jpeg)
		expect(get('session:2').status).toBe(404)
		expect(get('unknown:1').status).toBe(404)

		const restarted = setup({ database })
		expect((await restarted.registry.recent('connection', 'camera')).frames[0]).toMatchObject({ frameId: 'session:1', thumbnail: true })

		registry.written({ sessionId: 'session', generation: 1, connectionId: 'connection', deviceId: 'camera', time: 0, frameType: 'LIGHT', path, cameraName: 'Camera' }, 'failed')
		expect(database.db.query('SELECT count(*) AS count FROM capture_frame_thumbnails').get()).toEqual({ count: 0 })
		expect((await registry.frame('session:1'))!.thumbnail).toBeUndefined()
	})

	test('only the newest frames of a camera keep their thumbnail', async () => {
		const { registry, preview, database, events } = setup({ thumbnailsPerCamera: 2 })
		const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

		for (const generation of [1, 2, 3]) {
			await preview(generation, { path: join(root, `thumbnail-cap-${generation}.fits`) })
			registry.measured(`session:${generation}`, { stars: 10, background: 0.01, noise: 0.001 }, jpeg)
		}

		expect(database.db.query('SELECT frame_id FROM capture_frame_thumbnails ORDER BY frame_id').all()).toEqual([{ frame_id: 'session:2' }, { frame_id: 'session:3' }])
		const pruned = events.findLast((event) => event.type === 'captureFrame:updated' && event.frame.frameId === 'session:1')
		expect(pruned?.type === 'captureFrame:updated' && pruned.frame.thumbnail).toBeUndefined()
		expect((await registry.recent('connection', 'camera')).frames.map((frame) => [frame.frameId, frame.thumbnail])).toEqual([
			['session:3', true],
			['session:2', true],
			['session:1', undefined],
		])
	})

	test('a row that cannot be written never fails the capture', async () => {
		const { registry, preview, database } = setup()
		database.db.run('PRAGMA query_only = ON')
		await preview(1, { path: join(root, 'unwritable.fits') })
		expect((await registry.recent('connection', 'camera')).frames.map((frame) => frame.frameId)).toEqual(['session:1'])
	})
})

describe('published frames', () => {
	test('a published frame names its final path, is saved, and reopens after its document closed', async () => {
		const { registry, preview, images } = setup()
		const staged = join(root, 'published-staged.fits')
		const published = join(root, 'published-final.fits')
		const info = await preview(1, { sessionId: 'flats', origin: 'flatWizard' })
		expect((await registry.recent('connection', 'camera')).frames).toEqual([])

		writeFileSync(published, fits())
		registry.published({ sessionId: 'flats', generation: 1, connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 1, frameType: 'FLAT', path: published }, 'flatWizard')
		const page = await registry.recent('connection', 'camera')
		expect(page.frames.map((frame) => [frame.frameId, frame.origin, frame.fileName, frame.file])).toEqual([['flats:1', 'flatWizard', 'published-final.fits', 'saved']])
		expect(JSON.stringify(page)).not.toContain(staged)

		// A newer frame replaces the latest one and closes its document; the published file opens it again.
		await preview(2)
		expect(images.name(info.id)).toBeUndefined()
		expect(await registry.frame('flats:1')).toMatchObject({ availability: 'file' })
		const opened = await registry.open('flats:1', 'tab')
		expect(opened).toMatchObject({ status: 'opened', frame: { frameId: 'flats:1', origin: 'flatWizard' } })
	})

	test('a frame the registry never previewed is published as a saved frame of its own', async () => {
		const { registry } = setup()
		const path = join(root, 'published-unknown.fits')
		writeFileSync(path, fits())
		registry.published({ sessionId: 'flats', generation: 3, connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 3, frameType: 'FLAT', path }, 'flatWizard')

		expect((await registry.recent('connection', 'camera')).frames).toMatchObject([{ frameId: 'flats:3', origin: 'flatWizard', availability: 'file' }])
	})

	test('the origin of a saved frame survives a restart', async () => {
		const { registry, preview, database } = setup()
		const path = join(root, 'origin-flat.fits')
		await preview(1, { sessionId: 'flats', origin: 'flatWizard' })
		writeFileSync(path, fits())
		registry.published({ sessionId: 'flats', generation: 1, connectionId: 'connection', deviceId: 'camera', cameraName: 'Camera', time: 1, frameType: 'FLAT', path }, 'flatWizard')
		await preview(2, { path: join(root, 'origin-capture.fits') })

		const restarted = setup({ database })
		expect((await restarted.registry.recent('connection', 'camera')).frames.map((frame) => [frame.frameId, frame.origin])).toEqual([
			['session:2', 'capture'],
			['flats:1', 'flatWizard'],
		])
	})
})
