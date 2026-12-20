import { describe, expect, test } from 'bun:test'
import type { CaptureFrameSummary, CaptureSourceSummary, DisplaySettings, LiveStackingSession, ServerEvent } from 'api'
import { proxy, ref } from 'valtio'
import { cameraTabKey, connectionCameraTab, followLiveStacks, handleCapturedFrame, holdCameraFrame, reconcileCameraTabs, reconcileCapturedFrames, releaseCameraFrame, selectCameraFrame } from './cameratabs'
import { type CaptureFramesState, frameUnavailableReason, handleCaptureFramesEvent, listedFrameCount, loadOlderFrames, loadRecentFrames, refreshCaptureFrames } from './captureframes'
import { ORIGINAL_DISPLAY_SETTINGS } from './display'
import { addMeasurement, applyDisplay, DEFAULT_IMAGE_TOOL_PREFERENCES, setAstrometryTarget, setPlannedFraming, closeImage, type ImageSource, type ImagesIo, type ImagesState, isClosable, setImageView } from './images'

interface Call {
	readonly url: string
	readonly method: string
	readonly body?: unknown
}

const SOURCE: CaptureSourceSummary = { connectionId: 'conn', deviceId: 'cam', cameraName: 'Camera', connected: true, latestRestored: false, count: 1, revision: 1 }

const CAMERA = { connectionId: 'conn', id: 'cam', name: 'Camera' }

const KEY = cameraTabKey('conn', 'cam')

// Returns a frame of the camera, with fields replaced.
function frame(generation: number, patch: Partial<CaptureFrameSummary> = {}): CaptureFrameSummary {
	return { frameId: `s:${generation}`, origin: 'capture', sequence: generation, revision: generation, connectionId: 'conn', deviceId: 'cam', cameraName: 'Camera', sessionId: 's', generation, time: 0, frameType: 'LIGHT', width: 4, height: 2, channels: 1, availability: 'memory', imageId: `img-${generation}`, ...patch }
}

// Returns the registry event of a new frame, which is the latest of its camera.
function event(summary: CaptureFrameSummary): ServerEvent {
	return { type: 'captureFrame:updated', frame: summary, source: { ...SOURCE, latestFrameId: summary.frameId, latestAvailableFrameId: summary.frameId, revision: summary.revision } }
}

// Returns the mirror of the registry with the camera whose latest available frame is latest.
function framesOf(latest?: string): Pick<CaptureFramesState, 'sources'> {
	return { sources: { 'conn:cam': { ...SOURCE, latestFrameId: latest, latestAvailableFrameId: latest } } }
}

// Fake API: opens any frame "s:<n>" as the document img-<n> (sized by sizes, 4 × 2 px otherwise) under the lease
// lease-<n>-<count>, refuses frames named in refused, holds the opens and renderings of gated frames until released,
// fails the renderings of failing images, and renders anything else.
function fakeIo() {
	const calls: Call[] = []
	const refused = new Set<string>()
	const gated = new Map<string, () => void>()
	const failing = new Set<string>()
	const sizes = new Map<string, readonly [number, number]>()
	const control: { lost: string[]; saved?: DisplaySettings; liveRevision: number } = { lost: [], liveRevision: 1 }
	const revoked: string[] = []
	const loads: ImageSource[] = []
	const saves: { readonly source: ImageSource; readonly settings: DisplaySettings }[] = []
	let count = 0

	async function gate(id: string) {
		if (gated.has(id))
			await new Promise<void>((resolve) => {
				gated.set(id, resolve)
			})
	}

	const io: ImagesIo = {
		fetch: async (input: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET'
			const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
			calls.push({ url: input, method, body })
			const open = /\/api\/capture-frames\/frames\/([^/]+)\/open$/.exec(input)

			if (open) {
				const frameId = decodeURIComponent(open[1])
				if (refused.has(frameId)) return Response.json({ error: 'The frame is no longer in memory and was not saved', code: 'expired' }, { status: 410 })
				await gate(frameId)
				const generation = Number(frameId.split(':')[1])
				const [width, height] = sizes.get(frameId) ?? [4, 2]
				const summary = frame(generation, { width, height })
				return Response.json({ lease: `lease-${generation}-${++count}`, info: { origin: 'capture', format: 'fits', id: summary.imageId, name: 'frame', width, height, channels: 1, header: {}, acquisition: {}, connectionId: 'conn', deviceId: 'cam', frameId, time: 0 }, frame: summary })
			}

			if (input.startsWith('/api/live-stacking/sessions/') && input.endsWith('/views'))
				return Response.json({
					info: { origin: 'derived', id: `live-${++count}`, name: 'Ha — Live Stack', width: 4, height: 2, channels: 1, header: {}, acquisition: {}, provenance: { kind: 'liveStacking', sessionId: 'ls', sourceName: 'Ha', frames: control.liveRevision, stacks: [], createdAt: '2026-11-04T00:00:00.000Z' } },
					revision: control.liveRevision,
					frames: control.liveRevision,
				})
			if (method === 'PUT') return Response.json({ lost: control.lost })
			if (method === 'DELETE') return new Response(null, { status: 204 })
			const render = /\/api\/images\/([^/]+)\/render$/.exec(input)
			const id = decodeURIComponent(render?.[1] ?? '')
			await gate(id)
			if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
			if (failing.has(id)) return Response.json({ error: 'The image has no known CFA pattern' }, { status: 400 })
			return new Response(new Blob(['jpeg']), { headers: { 'X-Image-Render': JSON.stringify({ stretch: [], channels: 1 }) } })
		},
		createObjectURL: () => `blob:${++count}`,
		revokeObjectURL: (url) => revoked.push(url),
		loadDisplay: (source) => {
			loads.push(source)
			return control.saved
		},
		loadToolPreferences: () => DEFAULT_IMAGE_TOOL_PREFERENCES,
		saveDisplay: (source, settings) => void saves.push({ source, settings }),
	}

	// Lets a gated open or rendering answer.
	function release(id: string) {
		gated.get(id)?.()
	}

	return { io, calls, refused, gated, failing, sizes, control, revoked, release, loads, saves }
}

function newState() {
	return proxy<ImagesState>({ documents: [], views: {}, tools: {} })
}

function opens(calls: readonly Call[]) {
	return calls.filter((c) => c.url.endsWith('/open'))
}

function renders(calls: readonly Call[]) {
	return calls.filter((c) => c.url.endsWith('/render'))
}

function deletes(calls: readonly Call[]) {
	return calls.filter((c) => c.method === 'DELETE').map((c) => c.url)
}

// Opens the camera tab of the camera, showing latest, and waits for it.
async function cameraTab(io: ImagesIo, latest?: string) {
	const state = newState()
	reconcileCameraTabs(state, [CAMERA], framesOf(latest), io, 'page')
	await Bun.sleep(10)
	return state
}

function tab(state: ImagesState) {
	return state.documents.find((d) => d.key === KEY)!
}

describe('camera tabs', () => {
	test('one permanent tab per connected camera, before the other documents, ordered by name', () => {
		const state = newState()
		const { io } = fakeIo()
		state.documents.push({ key: 'file', name: 'm42.fits', source: { kind: 'file', path: '/m42.fits' }, status: 'ready' })

		reconcileCameraTabs(
			state,
			[
				{ connectionId: 'conn', id: 'b', name: 'Main' },
				{ connectionId: 'conn', id: 'a', name: 'Guide' },
				{ connectionId: 'conn', id: 'c', name: 'Guide' },
			],
			framesOf(),
			io,
			'page',
		)
		reconcileCameraTabs(
			state,
			[
				{ connectionId: 'conn', id: 'b', name: 'Main' },
				{ connectionId: 'conn', id: 'a', name: 'Guide' },
				{ connectionId: 'conn', id: 'c', name: 'Guide' },
			],
			framesOf(),
			io,
			'page',
		)

		expect(state.documents.map((d) => d.name)).toEqual(['Guide · a', 'Guide · c', 'Main', 'm42.fits'])

		// The setup gives the cameras their roles: the Main Camera comes first, the Guide Camera next, then the others.
		reconcileCameraTabs(
			state,
			[
				{ connectionId: 'conn', id: 'b', name: 'Main', role: 'MAIN_CAMERA' },
				{ connectionId: 'conn', id: 'a', name: 'Guide' },
				{ connectionId: 'conn', id: 'c', name: 'Guide', role: 'GUIDE_CAMERA' },
			],
			framesOf(),
			io,
			'page',
		)
		expect(state.documents.map((d) => d.name)).toEqual(['Main', 'Guide · c', 'Guide · a', 'm42.fits'])
		expect(state.documents.map((d) => isClosable(d))).toEqual([false, false, false, true])
	})

	test('a camera tab is never closed by the operator', async () => {
		const { io } = fakeIo()
		const state = await cameraTab(io)

		closeImage(state, KEY, io)

		expect(state.documents).toHaveLength(1)
	})

	test('waits for the first frame of a camera without one, then follows it', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io)

		expect(tab(state)).toMatchObject({ status: 'ready', camera: { selection: { kind: 'latest' } } })
		expect(tab(state).info).toBeUndefined()
		expect(calls).toEqual([])

		handleCapturedFrame(state, event(frame(1)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state)).toMatchObject({ info: { id: 'img-1' }, camera: { shown: { frame: { frameId: 's:1' }, lease: 'lease-1-1' } } })
	})

	test('shows the latest frame of a camera when its tab opens', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:3')

		expect(opens(calls)).toEqual([{ url: '/api/capture-frames/frames/s%3A3/open', method: 'POST', body: { client: 'page' } }])
		expect(tab(state)).toMatchObject({ info: { id: 'img-3' }, camera: { shown: { frame: { frameId: 's:3' } } } })
		expect(state.views[KEY].rendering).toBeDefined()
	})

	test('a disconnected camera loses its tab and lease; it comes back with its view state', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		setImageView(state, KEY, { kind: 'manual', scale: 2, center: { x: 1, y: 1 } })
		state.views[KEY].overlaysHidden = true

		reconcileCameraTabs(state, [], framesOf('s:1'), io, 'page')
		expect(state.documents).toEqual([])
		expect(deletes(calls)).toEqual(['/api/capture-frames/leases/lease-1-1'])

		reconcileCameraTabs(state, [CAMERA], framesOf('s:1'), io, 'page')
		await Bun.sleep(10)
		expect(state.views[KEY].view).toEqual({ kind: 'manual', scale: 2, center: { x: 1, y: 1 } })
		expect(state.views[KEY].overlaysHidden).toBeTrue()
		expect(tab(state).camera?.shown?.frame.frameId).toBe('s:1')
	})

	test('a frame held for analysis is held again when its camera reconnects', async () => {
		const { io } = fakeIo()
		const state = await cameraTab(io, 's:1')
		holdCameraFrame(state, KEY)

		reconcileCameraTabs(state, [], framesOf('s:2'), io, 'page')
		reconcileCameraTabs(state, [CAMERA], framesOf('s:2'), io, 'page')
		await Bun.sleep(10)

		expect(tab(state).camera).toMatchObject({ selection: { kind: 'inspect', frameId: 's:1' }, shown: { frame: { frameId: 's:1' } } })
	})
})

describe('following the latest frame', () => {
	test('follows the newer frames of its camera, keeping the view, and releases the previous lease', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		setImageView(state, KEY, { kind: 'manual', scale: 2, center: { x: 1, y: 1 } })

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)

		expect(tab(state)).toMatchObject({ info: { id: 'img-2' }, camera: { selection: { kind: 'latest' }, shown: { frame: { frameId: 's:2' }, lease: 'lease-2-3' } } })
		expect(state.views[KEY].view).toEqual({ kind: 'manual', scale: 2, center: { x: 1, y: 1 } })
		expect(deletes(calls)).toEqual(['/api/capture-frames/leases/lease-1-1'])
	})

	test('ignores older frames, frames of other cameras, and frames not in memory', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:5')

		handleCapturedFrame(state, event(frame(4)), io, 'page')
		handleCapturedFrame(state, event(frame(6, { deviceId: 'other' })), io, 'page')
		handleCapturedFrame(state, event(frame(7, { availability: 'file', imageId: undefined })), io, 'page')
		await Bun.sleep(10)

		expect(opens(calls)).toHaveLength(1)
		expect(tab(state).camera?.shown?.frame.frameId).toBe('s:5')
	})

	test('only the newest of the frames arriving while one opens is shown; the superseded lease is released', async () => {
		const { io, calls, gated, release } = fakeIo()
		const state = await cameraTab(io)
		gated.set('s:1', () => undefined)

		handleCapturedFrame(state, event(frame(1)), io, 'page')
		await Bun.sleep(0)
		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		release('s:1')
		await Bun.sleep(10)

		expect(tab(state).camera?.shown?.frame.frameId).toBe('s:2')
		expect(deletes(calls).filter((url) => url.startsWith('/api/capture-frames/leases/lease-1-'))).toHaveLength(1)
	})

	test('a frame being opened never changes the document, rendering, or results shown', async () => {
		const { io, gated, release } = fakeIo()
		const state = await cameraTab(io, 's:1')
		const rendering = state.views[KEY].rendering
		state.views[KEY].stars.selected = { jobId: 'job', index: 0 }
		state.views[KEY].streaks.selected = { jobId: 'streak-job', index: 1 }
		addMeasurement(state, KEY, { kind: 'distance', a: { x: 1, y: 1 }, b: { x: 9, y: 9 }, visible: true })
		setAstrometryTarget(state, KEY, { source: 'sky', name: 'M42', rightAscension: 1.46, declination: -0.09 })
		setPlannedFraming(state, KEY, 'framing-1')
		gated.set('img-2', () => undefined)

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state)).toMatchObject({ info: { id: 'img-1' }, camera: { requested: 's:2', shown: { frame: { frameId: 's:1' } } } })
		expect(state.views[KEY].rendering).toEqual(rendering)
		expect(state.views[KEY].stars.selected).toEqual({ jobId: 'job', index: 0 })
		expect(state.views[KEY].streaks.selected).toEqual({ jobId: 'streak-job', index: 1 })
		expect(state.views[KEY].astrometry.measurements).toHaveLength(1)

		release('img-2')
		await Bun.sleep(10)
		expect(tab(state)).toMatchObject({ info: { id: 'img-2' }, camera: { requested: undefined, shown: { frame: { frameId: 's:2' } } } })
		expect(state.views[KEY].stars.selected).toBeUndefined()
		expect(state.views[KEY].streaks.selected).toBeUndefined()
		// Measurements are pixels of the frame they were drawn on, never moved to another one; a target from Sky and the
		// framing planned are not.
		expect(state.views[KEY].astrometry).toEqual({ measurements: [], markers: [], target: { source: 'sky', name: 'M42', rightAscension: 1.46, declination: -0.09 }, plannedFramingId: 'framing-1' })
	})

	test('a frame that cannot be opened or rendered keeps the frame shown', async () => {
		const { io, refused, failing, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		refused.add('s:2')
		failing.add('img-3')

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state)).toMatchObject({ info: { id: 'img-1' }, camera: { shown: { frame: { frameId: 's:1' } }, error: 'The frame is no longer in memory and was not saved' } })

		handleCapturedFrame(state, event(frame(3)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state)).toMatchObject({ info: { id: 'img-1' }, camera: { shown: { frame: { frameId: 's:1' } }, error: 'The image has no known CFA pattern' } })
		expect(deletes(calls)).toEqual([expect.stringMatching(/^\/api\/capture-frames\/leases\/lease-3-/)])
	})
})

describe('selection', () => {
	test('a saved frame stays shown while new frames arrive; Return to Latest shows the latest one', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:5')

		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:2' }, framesOf('s:5'), io, 'page')
		handleCapturedFrame(state, event(frame(6)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state).camera).toMatchObject({ selection: { kind: 'saved', frameId: 's:2' }, shown: { frame: { frameId: 's:2' } } })

		await selectCameraFrame(state, KEY, { kind: 'latest' }, framesOf('s:6'), io, 'page')
		expect(tab(state).camera).toMatchObject({ selection: { kind: 'latest' }, shown: { frame: { frameId: 's:6' } } })
		expect(opens(calls).map((c) => c.url)).toEqual(['/api/capture-frames/frames/s%3A5/open', '/api/capture-frames/frames/s%3A2/open', '/api/capture-frames/frames/s%3A6/open'])
	})

	test('selecting the frame shown opens nothing', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')

		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:1' }, framesOf('s:1'), io, 'page')

		expect(opens(calls)).toHaveLength(1)
		expect(renders(calls)).toHaveLength(1)
	})

	test('only the latest selection is shown when an earlier one ends later', async () => {
		const { io, gated, release, calls } = fakeIo()
		const state = await cameraTab(io, 's:9')
		gated.set('s:5', () => undefined)

		const first = selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:5' }, framesOf('s:9'), io, 'page')
		await Bun.sleep(0)
		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:4' }, framesOf('s:9'), io, 'page')
		release('s:5')
		await first

		expect(tab(state).camera).toMatchObject({ selection: { kind: 'saved', frameId: 's:4' }, shown: { frame: { frameId: 's:4' } } })
		expect(deletes(calls)).toContainEqual(expect.stringMatching(/^\/api\/capture-frames\/leases\/lease-5-/))
	})

	test('a manual analysis holds the frame shown and drops the frame being opened', async () => {
		const { io, gated, release } = fakeIo()
		const state = await cameraTab(io, 's:1')
		gated.set('s:2', () => undefined)

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(0)
		holdCameraFrame(state, KEY)
		release('s:2')
		await Bun.sleep(10)
		handleCapturedFrame(state, event(frame(3)), io, 'page')
		await Bun.sleep(10)

		expect(tab(state).camera).toMatchObject({ selection: { kind: 'inspect', frameId: 's:1' }, shown: { frame: { frameId: 's:1' } } })
	})

	test('releasing a held frame follows the latest frame again', async () => {
		const { io } = fakeIo()
		const state = await cameraTab(io, 's:1')

		holdCameraFrame(state, KEY)
		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		await releaseCameraFrame(state, KEY, framesOf('s:2'), io, 'page')
		expect(tab(state).camera).toMatchObject({ selection: { kind: 'latest' }, shown: { frame: { frameId: 's:2' } } })

		handleCapturedFrame(state, event(frame(3)), io, 'page')
		await Bun.sleep(10)
		expect(tab(state).camera).toMatchObject({ selection: { kind: 'latest' }, shown: { frame: { frameId: 's:3' } } })
	})

	test('releasing keeps a saved frame selected', async () => {
		const { io } = fakeIo()
		const state = await cameraTab(io, 's:5')

		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:2' }, framesOf('s:5'), io, 'page')
		await releaseCameraFrame(state, KEY, framesOf('s:5'), io, 'page')

		expect(tab(state).camera).toMatchObject({ selection: { kind: 'saved', frameId: 's:2' }, shown: { frame: { frameId: 's:2' } } })
	})

	test('a star measured on a frame leaves with it, aborting its measurement', async () => {
		const { io } = fakeIo()
		const state = await cameraTab(io, 's:1')
		const controller = new AbortController()
		state.views[KEY].starProfile = { imageId: 'img-1', request: { x: 1, y: 2, model: 'moments', searchRadius: 8, maximumRadius: 32, minSNR: 5 }, token: 1, status: 'measuring', controller: ref(controller) }

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)

		expect(tab(state).camera).toMatchObject({ shown: { frame: { frameId: 's:2' } } })
		expect(state.views[KEY].starProfile).toBeUndefined()
		expect(controller.signal.aborted).toBeTrue()
	})
})

describe('shared view state', () => {
	test('the first frame starts with the settings its camera saved in the profile', async () => {
		const { io, calls, control, loads, saves } = fakeIo()
		control.saved = { ...ORIGINAL_DISPLAY_SETTINGS, gamma: 2 }
		const state = await cameraTab(io, 's:1')

		expect(loads).toEqual([{ kind: 'camera', connectionId: 'conn', deviceId: 'cam' }])
		expect(renders(calls)[0]).toMatchObject({ url: '/api/images/img-1/render', body: { settings: { gamma: 2 } } })
		expect(state.views[KEY].display.applied).toMatchObject({ gamma: 2 })
		expect(saves).toEqual([])
	})

	test('every frame renders with the applied settings', async () => {
		const { io, calls, saves } = fakeIo()
		const state = await cameraTab(io, 's:1')
		await applyDisplay(state, KEY, { gamma: 2 }, io)

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)

		expect(renders(calls).at(-1)).toMatchObject({ url: '/api/images/img-2/render', body: { settings: { gamma: 2 } } })
		expect(state.views[KEY].display.applied).toMatchObject({ gamma: 2 })
		expect(saves).toEqual([{ source: { kind: 'camera', connectionId: 'conn', deviceId: 'cam' }, settings: { ...ORIGINAL_DISPLAY_SETTINGS, gamma: 2 } }])
	})

	test('settings being applied when a new frame arrives become the applied ones and are saved', async () => {
		const { io, calls, gated, release, saves } = fakeIo()
		const state = await cameraTab(io, 's:1')
		gated.set('img-1', () => undefined)
		const applying = applyDisplay(state, KEY, { gamma: 2 }, io)
		await Bun.sleep(0)

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		release('img-1')
		await applying

		expect(renders(calls).at(-1)).toMatchObject({ url: '/api/images/img-2/render', body: { settings: { gamma: 2 } } })
		expect(state.views[KEY].display.applied).toMatchObject({ gamma: 2 })
		expect(saves.map((s) => s.settings)).toEqual([{ ...ORIGINAL_DISPLAY_SETTINGS, gamma: 2 }])
	})

	test('settings a new frame took from an aborted apply are those the next patch builds on', async () => {
		const { io, calls, gated, release } = fakeIo()
		const state = await cameraTab(io, 's:1')
		gated.set('img-1', () => undefined)
		const applying = applyDisplay(state, KEY, { gamma: 2 }, io)
		await Bun.sleep(0)

		gated.set('img-2', () => undefined)
		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		release('img-1')
		await applying

		void applyDisplay(state, KEY, { contrast: 3 }, io)
		await Bun.sleep(0)
		expect(renders(calls).at(-1)).toMatchObject({ body: { settings: { gamma: 2, contrast: 3 } } })
		release('img-2')
	})

	test('settings applied while the next frame renders render that frame with them', async () => {
		const { io, calls, gated, release } = fakeIo()
		const state = await cameraTab(io, 's:1')
		gated.set('img-2', () => undefined)

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)
		const applying = applyDisplay(state, KEY, { gamma: 2 }, io)
		await Bun.sleep(10)
		// The rendering of the frame answers aborted; it is made again, no longer held.
		release('img-2')
		gated.delete('img-2')
		await applying
		await Bun.sleep(10)

		const camera = state.documents.find((d) => d.key === KEY)?.camera
		expect(camera?.shown?.frame.frameId).toBe('s:2')
		expect(camera?.error).toBeUndefined()
		expect(state.views[KEY].display.applied).toMatchObject({ gamma: 2 })
		expect(renders(calls).at(-1)).toMatchObject({ url: '/api/images/img-2/render', body: { settings: { gamma: 2 } } })
	})

	test('Show Original renders the original of the next frame too', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		state.views[KEY].display.showOriginal = true

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)

		expect(
			renders(calls)
				.filter((c) => c.url === '/api/images/img-2/render')
				.map((c) => c.body),
		).toEqual([{ settings: state.views[KEY].display.applied }, { settings: ORIGINAL_DISPLAY_SETTINGS }])
		expect(state.views[KEY].display.original).toBeDefined()
	})

	test('zoom and pan are adapted when the size of the frame changes', async () => {
		const { io, sizes } = fakeIo()
		const state = await cameraTab(io, 's:1')
		setImageView(state, KEY, { kind: 'manual', scale: 1, center: { x: 2, y: 1 } })
		sizes.set('s:2', [2, 1])

		handleCapturedFrame(state, event(frame(2)), io, 'page')
		await Bun.sleep(10)

		expect(state.views[KEY].view).toEqual({ kind: 'manual', scale: 2, center: { x: 1, y: 0.5 } })
	})

	test('a superseded rendering revokes its object URL', async () => {
		const { io, gated, release, revoked } = fakeIo()
		const state = await cameraTab(io, 's:1')
		gated.set('s:3', () => undefined)

		const late = selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:3' }, framesOf('s:1'), io, 'page')
		await Bun.sleep(0)
		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:2' }, framesOf('s:1'), io, 'page')
		const shown = state.views[KEY].rendering!.url
		release('s:3')
		await late

		expect(state.views[KEY].rendering!.url).toBe(shown)
		expect(revoked).toHaveLength(1)
	})
})

describe('leases', () => {
	test('a lost lease shows the latest frame again, never another saved frame', async () => {
		const { io, control, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		control.lost = ['lease-1-1']

		await reconcileCapturedFrames(state, framesOf('s:4'), io, 'page')
		await Bun.sleep(10)

		expect(calls.find((c) => c.method === 'PUT')).toEqual({ url: '/api/capture-frames/clients/page/leases', method: 'PUT', body: { leases: ['lease-1-1'] } })
		expect(tab(state).camera?.shown?.frame.frameId).toBe('s:4')

		await selectCameraFrame(state, KEY, { kind: 'saved', frameId: 's:2' }, framesOf('s:4'), io, 'page')
		control.lost = [tab(state).camera!.shown!.lease!]
		await reconcileCapturedFrames(state, framesOf('s:4'), io, 'page')
		await Bun.sleep(10)
		expect(tab(state).camera).toMatchObject({ selection: { kind: 'saved', frameId: 's:2' }, shown: { frame: { frameId: 's:2' } } })
		expect(opens(calls).at(-1)?.url).toBe('/api/capture-frames/frames/s%3A2/open')
	})

	test('a lost lease without a frame to show again is an error', async () => {
		const { io, control } = fakeIo()
		const state = await cameraTab(io, 's:1')
		control.lost = ['lease-1-1']

		await reconcileCapturedFrames(state, framesOf(), io, 'page')

		expect(tab(state).camera).toMatchObject({ shown: { frame: { frameId: 's:1' }, lease: undefined }, error: 'The frame shown is no longer available on the server' })
	})
})

describe('frame registry mirror', () => {
	function newFrames() {
		return proxy<CaptureFramesState>({ limit: 3, sources: {}, latest: {}, frames: { 'conn:cam': [] }, next: {}, extended: {}, loading: {}, errors: {}, loaded: true })
	}

	test('keeps the newest saved frames first, within the limit; previewed-only frames are only the latest', () => {
		const state = newFrames()
		for (const generation of [1, 3, 2, 4]) handleCaptureFramesEvent(state, event(frame(generation, { file: 'saved' })))
		handleCaptureFramesEvent(state, event(frame(5)))

		expect(state.frames['conn:cam'].map((f) => f.frameId)).toEqual(['s:4', 's:3', 's:2'])
		expect(state.latest['conn:cam'].frameId).toBe('s:5')
		expect(state.sources['conn:cam'].latestFrameId).toBe('s:5')
	})

	test('a frame joins the saved frames once written, and leaves them when its write failed', () => {
		const state = newFrames()
		handleCaptureFramesEvent(state, event(frame(1, { revision: 1, file: 'saving' })))
		expect(state.frames['conn:cam']).toEqual([])

		handleCaptureFramesEvent(state, event(frame(1, { revision: 2, file: 'saved' })))
		expect(state.frames['conn:cam'].map((f) => f.frameId)).toEqual(['s:1'])

		handleCaptureFramesEvent(state, event(frame(1, { revision: 3, file: 'failed' })))
		expect(state.frames['conn:cam']).toEqual([])
	})

	test('a late event never replaces newer news', () => {
		const state = newFrames()
		handleCaptureFramesEvent(state, event(frame(1, { revision: 5, file: 'saved' })))
		handleCaptureFramesEvent(state, event(frame(1, { revision: 4, file: 'saving' })))

		expect(state.frames['conn:cam'][0].file).toBe('saved')
		expect(state.sources['conn:cam'].revision).toBe(5)
	})

	test('a snapshot or page fetched before newer events keeps them', async () => {
		const state = newFrames()
		state.epoch = 'run'
		let answer: (response: Response) => void = () => undefined
		const pending = (() =>
			new Promise<Response>((resolve) => {
				answer = resolve
			})) as unknown as typeof fetch

		const refreshing = refreshCaptureFrames(state, pending)
		handleCaptureFramesEvent(state, event(frame(7, { file: 'saved', revision: 7 })))
		answer(Response.json({ epoch: 'run', limit: 3, sources: [{ ...SOURCE, revision: 3, latestFrameId: 's:3' }] }))
		await refreshing
		expect(state.sources['conn:cam']).toMatchObject({ revision: 7, latestFrameId: 's:7' })

		const loading = loadRecentFrames(state, 'conn', 'cam', pending)
		answer(Response.json({ latest: frame(3, { file: 'saved' }), frames: [frame(3, { file: 'saved' })] }))
		await loading
		expect(state.frames['conn:cam'].map((f) => f.frameId)).toEqual(['s:7', 's:3'])
		expect(state.latest['conn:cam'].frameId).toBe('s:7')
	})

	test('older saved frames come a page at a time, and are kept whole once fetched', async () => {
		const state = newFrames()
		const requested: string[] = []
		const pages: Record<string, unknown> = {
			'/api/capture-frames/sources/conn/cam': { frames: [5, 4, 3].map((n) => frame(n, { file: 'saved' })), next: '3' },
			'/api/capture-frames/sources/conn/cam?before=3': { frames: [2].map((n) => frame(n, { file: 'saved' })), next: '2' },
			'/api/capture-frames/sources/conn/cam?before=2': { frames: [1].map((n) => frame(n, { file: 'saved' })) },
		}
		const request = ((path: string) => {
			requested.push(path)
			return Promise.resolve(Response.json(pages[path]))
		}) as typeof fetch

		await loadRecentFrames(state, 'conn', 'cam', request)
		expect(state.next['conn:cam']).toBe('3')

		await loadOlderFrames(state, 'conn', 'cam', request)
		await loadOlderFrames(state, 'conn', 'cam', request)
		await loadOlderFrames(state, 'conn', 'cam', request)
		expect(state.frames['conn:cam'].map((f) => f.frameId)).toEqual(['s:5', 's:4', 's:3', 's:2', 's:1'])
		expect(state.next['conn:cam']).toBeUndefined()
		expect(requested).toHaveLength(3)

		// A new frame keeps every frame fetched.
		handleCaptureFramesEvent(state, event(frame(6, { file: 'saved' })))
		expect(state.frames['conn:cam']).toHaveLength(6)
	})

	test('a frame that pushes one out of the first page makes it the cursor of the older ones', () => {
		const state = newFrames()
		for (const generation of [1, 2, 3, 4]) handleCaptureFramesEvent(state, event(frame(generation, { file: 'saved' })))
		expect(state.frames['conn:cam'].map((f) => f.frameId)).toEqual(['s:4', 's:3', 's:2'])
		expect(state.next['conn:cam']).toBe('2')
	})

	test('the strip counts the saved frames, and the latest frame while it is a preview not saved', () => {
		const state = newFrames()
		expect(listedFrameCount({ sources: {}, latest: {}, frames: {} }, 'conn:cam')).toBeUndefined()
		expect(listedFrameCount(state, 'conn:cam')).toBe(0)

		handleCaptureFramesEvent(state, event(frame(1)))
		state.sources['conn:cam'] = { ...state.sources['conn:cam'], count: 0 }
		expect(listedFrameCount(state, 'conn:cam')).toBe(1)

		handleCaptureFramesEvent(state, event(frame(2, { file: 'saved' })))
		expect(listedFrameCount(state, 'conn:cam')).toBe(1)

		handleCaptureFramesEvent(state, event(frame(3, { file: 'saving' })))
		expect(listedFrameCount(state, 'conn:cam')).toBe(2)
	})

	test('reasons', () => {
		expect(frameUnavailableReason(frame(1))).toBeUndefined()
		expect(frameUnavailableReason(frame(1, { availability: 'unavailable', reason: 'fileMissing' }))).toBe('Saved file missing')
	})
})

describe('mount nudge tab', () => {
	test('opens on the preferred camera of the connection, then on its first camera tab, never on another connection', () => {
		const tab = (connectionId: string, deviceId: string) => ({ key: cameraTabKey(connectionId, deviceId), source: { kind: 'camera', connectionId, deviceId } as const })
		const state = { documents: [{ key: 'file', source: { kind: 'file', path: '/m42.fits' } as const }, tab('other', 'cam'), tab('conn', 'guide'), tab('conn', 'main')] }

		expect(connectionCameraTab(state, 'conn', 'main')).toBe(cameraTabKey('conn', 'main'))
		expect(connectionCameraTab(state, 'conn', 'gone')).toBe(cameraTabKey('conn', 'guide'))
		expect(connectionCameraTab(state, 'conn')).toBe(cameraTabKey('conn', 'guide'))
		expect(connectionCameraTab(state, 'none', 'main')).toBeUndefined()
	})
})

describe('live stack of a camera tab', () => {
	// A session whose stack c1 accepted frames.
	function liveEvent(accepted: number | undefined): ServerEvent {
		const cohorts = accepted === undefined ? [] : [{ cohortId: 'c1', accepted }]
		return { type: 'liveStacking:updated', epoch: 'e', revision: 1, session: { sessionId: 'ls', cohorts } as unknown as LiveStackingSession }
	}

	test('a live stack replaces the frame shown, which keeps its lease, and Latest shows the frame again', async () => {
		const { io, calls } = fakeIo()
		const state = await cameraTab(io, 's:1')
		const lease = tab(state).camera?.shown?.lease

		await selectCameraFrame(state, KEY, { kind: 'liveStack', sessionId: 'ls', target: { cohortId: 'c1' } }, framesOf('s:1'), io, 'page')
		expect(tab(state).info?.id).toStartWith('live-')
		expect(tab(state).camera).toMatchObject({ live: { sessionId: 'ls', revision: 1 }, shown: { lease } })
		expect(calls.find((call) => call.url.endsWith('/views'))?.body).toEqual({ cohortId: 'c1' })

		await selectCameraFrame(state, KEY, { kind: 'latest' }, framesOf('s:1'), io, 'page')
		expect(tab(state).info?.id).toBe('img-1')
		expect(tab(state).camera?.live).toBeUndefined()
		expect(opens(calls)).toHaveLength(2)
	})

	test('a grown stack is shown again, and a closed session returns the tab to the latest frame', async () => {
		const { io, control } = fakeIo()
		const state = await cameraTab(io, 's:1')
		await selectCameraFrame(state, KEY, { kind: 'liveStack', sessionId: 'ls', target: { cohortId: 'c1' } }, framesOf('s:1'), io, 'page')

		control.liveRevision = 3
		followLiveStacks(state, liveEvent(3), framesOf('s:1'), io, 'page')
		await Bun.sleep(20)
		expect(tab(state).camera?.live?.revision).toBe(3)

		followLiveStacks(state, liveEvent(undefined), framesOf('s:1'), io, 'page')
		await Bun.sleep(20)
		expect(tab(state).camera?.selection).toEqual({ kind: 'latest' })
		expect(tab(state).info?.id).toBe('img-1')
	})
})
