import { describe, expect, test } from 'bun:test'
import type { DisplaySettings } from 'api'
import { proxy, snapshot } from 'valtio'
import { ORIGINAL_DISPLAY_SETTINGS } from './display'
import {
	activeDocument,
	documentScope,
	type ImageDocument,
	scopeKey,
	showImageScope,
	activeTool,
	activeView,
	adaptStatisticsArea,
	newView,
	applyDisplay,
	closeImage,
	differsFromOriginal,
	documentPath,
	saveFileName,
	saveImage,
	defaultDisplaySettings,
	type ImageSource,
	type ImagesIo,
	type ImagesState,
	imageUnavailableReason,
	openImage,
	selectImage,
	selectImageTool,
	selectPlateSolution,
	selectStar,
	selectStreak,
	setImageView,
	setPlateSolveOverlay,
	toggleImageOverlays,
	addMeasurement,
	editAstrometryItem,
	removeAstrometryItem,
	addMarker,
	setAstrometryTarget,
	updateMarker,
	clearAstrometryItems,
	selectAstrometryItem,
	updateMeasurement,
	setPlateSolveRequest,
	setStarMarkers,
	setStreakView,
	shownRendering,
	summaryStretch,
	toggleOriginal,
	toggleToolOverlay,
	toolOverlayShown,
	DEFAULT_IMAGE_TOOL_PREFERENCES,
} from './images'

interface Call {
	readonly url: string
	readonly method: string
	readonly body?: unknown
	readonly signal?: AbortSignal
}

const INFO = { id: 'srv-1', name: 'm31.fits', path: '/data/m31.fits', format: 'fits', width: 4, height: 2, channels: 1, header: {} }
const CFA_INFO = { ...INFO, bayer: 'RGGB', cfa: 'RGGB' }
const UNTRUSTED_CFA_INFO = { ...INFO, bayer: 'XYZW' }
const RESULT = { stretch: [{ midtone: 0.2, shadow: 0.1, highlight: 1 }], channels: 1 }

// Fake API: opens any path as INFO (CFA_INFO for paths containing "cfa", UNTRUSTED_CFA_INFO for "mosaic", or fails
// for paths containing "bad"), and renders after release() is called for that rendering when gated. Renders fail
// while failing is set. The profile gives saved for every source and records what is saved.
function fakeIo(gated = false) {
	const calls: Call[] = []
	const created: string[] = []
	const revoked: string[] = []
	const gates: (() => void)[] = []
	const loads: ImageSource[] = []
	const saves: { readonly source: ImageSource; readonly settings: DisplaySettings }[] = []
	const control: { failing: boolean; saved?: DisplaySettings } = { failing: false }
	let count = 0

	const io: ImagesIo = {
		fetch: async (input: string, init?: RequestInit) => {
			const method = init?.method ?? 'GET'
			const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
			calls.push({ url: input, method, body, signal: init?.signal ?? undefined })

			if (input === '/api/images') {
				const { path } = body as { path: string }
				return path.includes('bad') ? Response.json({ error: 'Not a FITS or XISF image' }, { status: 415 }) : Response.json(path.includes('cfa') ? CFA_INFO : path.includes('mosaic') ? UNTRUSTED_CFA_INFO : INFO, { status: 201 })
			}

			if (method === 'DELETE') return new Response(null, { status: 204 })

			if (input.endsWith('/save')) {
				const { path, overwrite } = body as { path: string; overwrite: boolean }
				if (path.includes('existing') && !overwrite) return Response.json({ error: 'The file already exists', code: 'exists' }, { status: 409 })
				if (path.includes('readonly')) return Response.json({ error: 'Unable to write the file: EACCES' }, { status: 500 })
				return Response.json({ path })
			}

			if (gated) {
				await new Promise<void>((resolve, reject) => {
					gates.push(resolve)
					init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
				})
			}

			if (control.failing) return Response.json({ error: 'Rendering failed' }, { status: 500 })
			return new Response(new Blob(['jpeg']), { headers: { 'X-Image-Render': JSON.stringify(RESULT) } })
		},
		createObjectURL: () => {
			const url = `blob:${++count}`
			created.push(url)
			return url
		},
		revokeObjectURL: (url) => void revoked.push(url),
		loadDisplay: (source) => {
			loads.push(source)
			return control.saved
		},
		loadToolPreferences: () => DEFAULT_IMAGE_TOOL_PREFERENCES,
		saveDisplay: (source, settings) => void saves.push({ source, settings }),
	}

	return { io, calls, created, revoked, gates, control, loads, saves }
}

function newState() {
	return proxy<ImagesState>({ documents: [], views: {}, tools: {} })
}

function renders(calls: readonly Call[]) {
	return calls.filter((c) => c.url.endsWith('/render'))
}

const BRIGHTER: DisplaySettings = { ...ORIGINAL_DISPLAY_SETTINGS, brightness: 1.5 }

describe('open', () => {
	test('opens, activates, and renders once with the default settings', async () => {
		const state = newState()
		const { io, calls } = fakeIo()

		await openImage(state, '/data/m31.fits', io, 'page')
		const document = activeDocument(state)!

		expect(document).toMatchObject({ name: 'm31.fits', source: { kind: 'file', path: '/data/m31.fits' }, status: 'ready' })
		expect(activeView(snapshot(state))).toMatchObject({ view: { kind: 'fit' }, renderPending: false, rendering: { url: 'blob:1', result: RESULT } })
		expect(activeView(state)?.display).toEqual({ applied: ORIGINAL_DISPLAY_SETTINGS, showOriginal: false })
		expect(document.info?.id).toBe('srv-1')
		expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
			['POST', '/api/images', { path: '/data/m31.fits', client: 'page' }],
			['POST', '/api/images/srv-1/render', { settings: ORIGINAL_DISPLAY_SETTINGS }],
		])
	})

	test('a CFA mosaic with a known pattern is debayered by default', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/data/cfa.fits', io)

		expect(defaultDisplaySettings(INFO as never)).toEqual(ORIGINAL_DISPLAY_SETTINGS)
		expect(renders(calls)[0].body).toEqual({ settings: { ...ORIGINAL_DISPLAY_SETTINGS, debayer: { enabled: true, pattern: 'auto' } } })
	})

	test('a file starts with the global settings saved in the profile, without saving them again', async () => {
		const state = newState()
		const { io, calls, control, loads, saves } = fakeIo()
		control.saved = BRIGHTER
		await openImage(state, '/data/m31.fits', io)

		expect(loads).toEqual([{ kind: 'file', path: '/data/m31.fits' }])
		expect(renders(calls)[0].body).toEqual({ settings: BRIGHTER })
		expect(activeView(state)?.display.applied).toEqual(BRIGHTER)
		expect(saves).toEqual([])
	})

	test('saved debayering is dropped where it does not apply or cannot be resolved', async () => {
		const state = newState()
		const { io, calls, control } = fakeIo()
		control.saved = { ...BRIGHTER, debayer: { enabled: true, pattern: 'auto' } }

		await openImage(state, '/data/m31.fits', io)
		await openImage(state, '/data/mosaic.fits', io)
		await openImage(state, '/data/cfa.fits', io)
		control.saved = { ...BRIGHTER, debayer: { enabled: true, pattern: 'GRBG' } }
		await openImage(state, '/data/mosaic.fits', io)

		expect(renders(calls).map((c) => (c.body as { settings: DisplaySettings }).settings.debayer)).toEqual([{ enabled: false }, { enabled: false }, { enabled: true, pattern: 'auto' }, { enabled: true, pattern: 'GRBG' }])
	})

	test('a rejected file becomes an error document', async () => {
		const state = newState()
		await openImage(state, 'C:\\data\\bad.txt', fakeIo().io)
		expect(activeDocument(state)).toMatchObject({ name: 'bad.txt', status: 'error', error: 'Not a FITS or XISF image' })
	})

	test('a document closed while opening is released on the server', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		const opening = openImage(state, '/data/m31.fits', io, 'page')
		closeImage(state, state.documents[0].key, io)
		await opening

		expect(state.documents).toEqual([])
		expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/images/srv-1?client=page' })
	})
})

describe('display settings', () => {
	test('a patch renders once, is applied on success, and is saved for the source', async () => {
		const state = newState()
		const { io, calls, revoked, saves } = fakeIo()
		await openImage(state, '/a.fits', io)
		const key = state.documents[0].key

		await applyDisplay(state, key, { brightness: 1.5 }, io)

		expect(renders(calls).map((c) => c.body)).toEqual([{ settings: ORIGINAL_DISPLAY_SETTINGS }, { settings: BRIGHTER }])
		expect(state.views[key]).toMatchObject({ rendering: { url: 'blob:2' }, display: { applied: BRIGHTER } })
		expect(revoked).toEqual(['blob:1'])
		expect(saves).toEqual([{ source: { kind: 'file', path: '/a.fits' }, settings: BRIGHTER }])
	})

	test('a patch applied while rendering builds on the settings being applied, whose rendering it aborts', async () => {
		const state = newState()
		const { io, calls, gates, saves } = fakeIo(true)
		const opening = openImage(state, '/a.fits', io)
		await Bun.sleep(0)
		gates[0]()
		await opening
		const key = state.documents[0].key

		const first = applyDisplay(state, key, { brightness: 1.5 }, io)
		const second = applyDisplay(state, key, { invert: true }, io)
		expect(renders(calls)[1].signal?.aborted).toBe(true)
		await Bun.sleep(0)
		gates[2]()
		await Promise.all([first, second])

		expect(renders(calls)[2].body).toEqual({ settings: { ...BRIGHTER, invert: true } })
		expect(state.views[key]?.display.applied).toEqual({ ...BRIGHTER, invert: true })
		expect(state.views[key]?.renderPending).toBe(false)
		expect(saves.map((s) => s.settings)).toEqual([{ ...BRIGHTER, invert: true }])
	})

	test('a failure keeps the previous rendering and applied settings and saves nothing', async () => {
		const state = newState()
		const { io, control, saves } = fakeIo()
		await openImage(state, '/a.fits', io)
		const key = state.documents[0].key

		control.failing = true
		await applyDisplay(state, key, { brightness: 1.5 }, io)

		expect(state.views[key]).toMatchObject({ rendering: { url: 'blob:1' }, display: { applied: ORIGINAL_DISPLAY_SETTINGS }, error: 'Rendering failed' })
		expect(saves).toEqual([])
	})

	test('each document keeps its own settings', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)

		await applyDisplay(state, b, { brightness: 1.5 }, io)

		expect(state.views[a]?.display.applied).toEqual(ORIGINAL_DISPLAY_SETTINGS)
		expect(state.views[b]?.display.applied).toEqual(BRIGHTER)
	})

	test('a manual stretch starts from the mean of the applied stretches', () => {
		const stretch = summaryStretch({
			stretch: [
				{ midtone: 0.1, shadow: 0, highlight: 1 },
				{ midtone: 0.2, shadow: 0.3, highlight: 1 },
				{ midtone: 0.3, shadow: 0, highlight: 0.7 },
			],
			channels: 3,
		})

		expect(stretch.midtone).toBeCloseTo(0.2)
		expect(stretch.shadow).toBeCloseTo(0.1)
		expect(stretch.highlight).toBeCloseTo(0.9)
	})
})

describe('show original', () => {
	test('renders the original once and switches without touching the settings', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/data/cfa.fits', io)
		const key = state.documents[0].key
		const applied = state.views[key].display.applied

		await toggleOriginal(state, key, io)
		expect(renders(calls).at(-1)?.body).toEqual({ settings: ORIGINAL_DISPLAY_SETTINGS })
		expect(shownRendering(state.views[key])?.url).toBe('blob:2')

		await toggleOriginal(state, key, io)
		expect(shownRendering(state.views[key])?.url).toBe('blob:1')
		await toggleOriginal(state, key, io)

		expect(renders(calls)).toHaveLength(2)
		expect(state.views[key]?.display).toMatchObject({ applied, showOriginal: true })
	})

	test('apply leaves the original view', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		const key = state.documents[0].key

		await toggleOriginal(state, key, io)
		await applyDisplay(state, key, { invert: true }, io)

		expect(state.views[key]?.display.showOriginal).toBe(false)
		expect(shownRendering(state.views[key])?.url).toBe('blob:3')
	})

	test('closing revokes both renderings', async () => {
		const state = newState()
		const { io, revoked } = fakeIo()
		await openImage(state, '/a.fits', io)
		const key = state.documents[0].key
		await toggleOriginal(state, key, io)
		closeImage(state, key, io)

		expect(revoked).toEqual(['blob:1', 'blob:2'])
	})

	test('an original differs only when the settings change the rendering', () => {
		const mono = { channels: 1 }
		const rgb = { channels: 3 }
		const original = ORIGINAL_DISPLAY_SETTINGS

		expect(differsFromOriginal(mono, original)).toBe(false)
		expect(differsFromOriginal(rgb, original)).toBe(false)
		expect(differsFromOriginal(mono, { ...original, debayer: { enabled: true, pattern: 'auto' } })).toBe(true)
		expect(differsFromOriginal(rgb, { ...original, debayer: { enabled: true, pattern: 'auto' } })).toBe(false)
		expect(differsFromOriginal(mono, { ...original, stretch: { mode: 'auto', preset: 'medium', linked: false } })).toBe(false)
		expect(differsFromOriginal(rgb, { ...original, stretch: { mode: 'auto', preset: 'medium', linked: false } })).toBe(true)
		expect(differsFromOriginal(mono, { ...original, stretch: { mode: 'auto', preset: 'high', linked: true } })).toBe(true)
		expect(differsFromOriginal(mono, { ...original, stretch: { mode: 'linear' } })).toBe(true)
		expect(differsFromOriginal(mono, { ...original, gamma: 1.2 })).toBe(true)
		expect(differsFromOriginal(mono, { ...original, invert: true })).toBe(true)
		expect(differsFromOriginal(mono, { ...original, saturation: 2 })).toBe(false)
		expect(differsFromOriginal(rgb, { ...original, saturation: 2 })).toBe(true)
		expect(differsFromOriginal(rgb, { ...original, scnr: { enabled: true, channel: 'GREEN', amount: 0.5, method: 'AVERAGE_NEUTRAL' } })).toBe(true)
	})
})

describe('saving', () => {
	test('a save reports an existing file and a failure, and replaces the file only with overwrite', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/data/m31.fits', io)
		const key = state.activeKey!

		expect(await saveImage(state, key, '/out/existing.xisf', 'xisf', false, io)).toEqual({ status: 'exists' })
		expect(await saveImage(state, key, '/readonly/m31.fits', 'fits', false, io)).toEqual({ status: 'failed', error: 'Unable to write the file: EACCES' })
		expect(await saveImage(state, key, '/out/existing.xisf', 'xisf', true, io)).toEqual({ status: 'saved' })
		expect(calls.at(-1)).toMatchObject({ url: '/api/images/srv-1/save', body: { path: '/out/existing.xisf', format: 'xisf', overwrite: true } })
	})

	test('saving as JPEG sends the shown settings', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/data/m31.fits', io)
		const applied = activeView(state)?.display.applied

		expect(await saveImage(state, state.activeKey!, '/out/m31.jpg', 'jpeg', false, io)).toEqual({ status: 'saved' })
		expect(calls.at(-1)).toMatchObject({ url: '/api/images/srv-1/save', body: { path: '/out/m31.jpg', format: 'jpeg', overwrite: false, settings: applied } })
	})

	test('saving a file document writes a copy and leaves the document as it is', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/data/m31.fits', io)
		const before = snapshot(activeDocument(state)!)

		expect(await saveImage(state, before.key, '/out/copy.xisf', 'xisf', false, io)).toEqual({ status: 'saved' })
		expect(snapshot(activeDocument(state)!)).toEqual(before)
		expect(documentPath(activeDocument(state)!)).toBe('/data/m31.fits')
	})
})

describe('tabs', () => {
	test('closing revokes, releases, and activates a neighbor', async () => {
		const state = newState()
		const { io, calls, revoked } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		await openImage(state, '/c.fits', io)
		const [a, b, c] = state.documents.map((d) => d.key)

		selectImage(state, b)
		closeImage(state, b, io)
		expect(state.activeKey).toBe(c)

		closeImage(state, c, io)
		expect(state.activeKey).toBe(a)
		expect(revoked).toEqual(['blob:2', 'blob:3'])
		expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(2)

		closeImage(state, a, io)
		expect(state.activeKey).toBeUndefined()
	})
})

describe('view state', () => {
	test('each document keeps its own view', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		const zoomed = { kind: 'manual', scale: 2, center: { x: 1, y: 1 } } as const

		setImageView(state, a, zoomed)
		selectImage(state, a)

		expect(activeView(state)).toMatchObject({ view: zoomed })
		expect(state.views[b]).toMatchObject({ view: { kind: 'fit' } })
	})

	test('closing drops the view state', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		closeImage(state, state.documents[0].key, io)
		expect(state.views).toEqual({})
	})
})

describe('tool context', () => {
	test('a new document shows the inspector and each document keeps its own tool', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)

		selectImageTool(state, b, 'plate-solver')

		expect(state.tools[a]?.tool).toBe('inspector')
		expect(activeTool(state)?.tool).toBe('plate-solver')

		closeImage(state, b, io)
		expect(state.tools).toEqual({ [a]: { tool: 'inspector' } })
	})

	test('choosing a tool asks for the panel that holds it to open, and an unknown document asks nothing', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)

		selectImageTool(state, 'missing', 'plate-solver')
		expect(state.panelRequested).toBeUndefined()

		selectImageTool(state, state.documents[0].key, 'plate-solver')
		expect(state.panelRequested).toBeTrue()
	})
})

describe('star detection', () => {
	test('a new document starts with every star and nothing selected', async () => {
		const state = newState()
		await openImage(state, '/a.fits', fakeIo().io)
		const key = state.documents[0].key

		expect(state.views[key]?.stars).toEqual({ acceptedOnly: false })
	})

	test('edits the markers of one document only', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		const requests = calls.length

		setStarMarkers(state, a, { acceptedOnly: true })
		selectStar(state, a, { jobId: 'job-1', index: 3 })
		expect(state.views[a]?.stars).toMatchObject({ acceptedOnly: true, selected: { jobId: 'job-1', index: 3 } })
		expect(state.views[b]?.stars).toEqual({ acceptedOnly: false })

		// Editing and showing never reach the server.
		expect(calls.length).toBe(requests)
	})
})

describe('tool overlays', () => {
	test('a new document draws the overlay of every tool', async () => {
		const state = newState()
		await openImage(state, '/a.fits', fakeIo().io)
		const view = state.views[state.documents[0].key]

		expect(toolOverlayShown(view, 'star-detection')).toBeTrue()
		expect(toolOverlayShown(view, 'plate-solver')).toBeTrue()
	})

	test('hides and shows again the overlay of one tool of one document only, never reaching the server', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		const requests = calls.length

		toggleToolOverlay(state, a, 'star-detection')
		expect(toolOverlayShown(state.views[a], 'star-detection')).toBeFalse()
		expect(toolOverlayShown(state.views[a], 'streak-detection')).toBeTrue()
		expect(toolOverlayShown(state.views[b], 'star-detection')).toBeTrue()
		expect(state.views[a].overlaysHidden).toBeUndefined()

		toggleToolOverlay(state, a, 'star-detection')
		expect(toolOverlayShown(state.views[a], 'star-detection')).toBeTrue()
		expect(calls.length).toBe(requests)
	})
})

describe('streak detection', () => {
	test('a new document starts with labels, every context source, and nothing selected', async () => {
		const state = newState()
		await openImage(state, '/a.fits', fakeIo().io)
		const key = state.documents[0].key

		expect(state.views[key]?.streaks).toEqual({ labels: true, useSolution: true, useStars: true })
	})

	test('edits the lines and the context of one document only, never reaching the server', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		const requests = calls.length

		setStreakView(state, a, { labels: false, useStars: false })
		selectStreak(state, a, { jobId: 'job-1', index: 2 })
		expect(state.views[a]?.streaks).toEqual({ labels: false, useSolution: true, useStars: false, selected: { jobId: 'job-1', index: 2 } })
		expect(state.views[b]?.streaks).toEqual({ labels: true, useSolution: true, useStars: true })
		expect(calls.length).toBe(requests)
	})
})

describe('plate solving', () => {
	test('a new document starts with a search around the header, its overlay shown, and the latest solution', async () => {
		const state = newState()
		await openImage(state, '/a.fits', fakeIo().io)
		const key = state.documents[0].key

		expect(state.views[key]?.plateSolving).toEqual({ request: { strategy: 'assisted' }, overlay: true, grid: false })
	})

	test('edits the request, the solution shown, and the overlay of one document only, without the server', async () => {
		const state = newState()
		const { io, calls } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		const requests = calls.length

		setPlateSolveRequest(state, a, { strategy: 'blind', scaleTolerance: 0.4 })
		selectPlateSolution(state, a, 'header')
		setPlateSolveOverlay(state, a, { grid: true })

		expect(state.views[a]?.plateSolving).toEqual({ request: { strategy: 'blind', scaleTolerance: 0.4 }, selected: 'header', overlay: true, grid: true })
		expect(state.views[b]?.plateSolving).toEqual({ request: { strategy: 'assisted' }, overlay: true, grid: false })
		expect(calls.length).toBe(requests)
	})

	test('hides the overlays of one document and keeps their settings', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)
		setPlateSolveOverlay(state, a, { grid: true })

		toggleImageOverlays(state, a)
		expect(state.views[a]?.overlaysHidden).toBeTrue()
		expect(state.views[b]?.overlaysHidden).toBeUndefined()
		expect(state.views[a]?.plateSolving).toMatchObject({ overlay: true, grid: true })

		toggleImageOverlays(state, a)
		expect(state.views[a]?.overlaysHidden).toBeFalse()
		toggleImageOverlays(state, 'unknown')
		expect(state.views.unknown).toBeUndefined()
	})
})

describe('astrometry', () => {
	test('measurements and markers of one document are added, selected, edited, removed, and cleared', async () => {
		const state = newState()
		const { io } = fakeIo()
		await openImage(state, '/a.fits', io)
		await openImage(state, '/b.fits', io)
		const [a, b] = state.documents.map((d) => d.key)

		expect(state.views[a]?.astrometry).toEqual({ measurements: [], markers: [] })
		const first = addMeasurement(state, a, { kind: 'distance', a: { x: 1, y: 2 }, b: { x: 30, y: 40 }, visible: true })!
		const second = addMeasurement(state, a, { kind: 'distance', a: { x: 5, y: 5 }, b: { x: 6, y: 9 }, visible: true })!
		expect(state.views[a]?.astrometry.selected).toEqual({ kind: 'measurement', id: second })

		editAstrometryItem(state, a, { kind: 'measurement', id: first }, { label: '  Gap  ', visible: false })
		updateMeasurement(state, a, { id: second, kind: 'distance', a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, visible: true })
		expect(state.views[a]?.astrometry.measurements).toEqual([
			{ id: first, kind: 'distance', a: { x: 1, y: 2 }, b: { x: 30, y: 40 }, visible: false, label: 'Gap' },
			{ id: second, kind: 'distance', a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, visible: true },
		])

		editAstrometryItem(state, a, { kind: 'measurement', id: first }, { label: ' ' })
		expect(state.views[a]?.astrometry.measurements[0].label).toBeUndefined()
		removeAstrometryItem(state, a, { kind: 'measurement', id: second })
		expect(state.views[a]?.astrometry.selected).toBeUndefined()
		selectAstrometryItem(state, a, { kind: 'measurement', id: first })
		const placed = addMarker(state, a, { point: { x: 7, y: 8 }, visible: true })!
		expect(state.views[a]?.astrometry.selected).toEqual({ kind: 'marker', id: placed })
		updateMarker(state, a, { id: placed, point: { x: 9, y: 9 }, visible: true })
		editAstrometryItem(state, a, { kind: 'marker', id: placed }, { label: 'Target' })
		expect(state.views[a]?.astrometry.markers).toEqual([{ id: placed, point: { x: 9, y: 9 }, visible: true, label: 'Target' }])

		// A marker target goes with its marker.
		setAstrometryTarget(state, a, { source: 'marker', markerId: placed })
		expect(state.views[a]?.astrometry.target).toEqual({ source: 'marker', markerId: placed })

		// Clearing the measurements keeps the markers and the selection of a marker.
		clearAstrometryItems(state, a, 'measurement')
		expect(state.views[a]?.astrometry.measurements).toEqual([])
		expect(state.views[a]?.astrometry.selected).toEqual({ kind: 'marker', id: placed })
		clearAstrometryItems(state, a, 'marker')
		expect(state.views[a]?.astrometry).toEqual({ measurements: [], markers: [], selected: undefined, target: undefined })
		setAstrometryTarget(state, a, { source: 'manual', rightAscension: 1, declination: 0.5 })
		expect(state.views[a]?.astrometry.target).toEqual({ source: 'manual', rightAscension: 1, declination: 0.5 })
		expect(state.views[b]?.astrometry).toEqual({ measurements: [], markers: [] })
		expect(addMeasurement(state, 'unknown', { kind: 'distance', a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, visible: true })).toBeUndefined()
	})
})

test('a document without an image says why, so its tools keep their settings editable meanwhile', () => {
	expect(imageUnavailableReason({ status: 'loading' })).toBe('Opening the image…')
	expect(imageUnavailableReason({ status: 'ready', camera: {} as never })).toBe('Waiting for the first frame of the camera.')
	expect(imageUnavailableReason({ status: 'error' })).toBe('The image is unavailable.')
	expect(imageUnavailableReason({ status: 'ready', info: {} as never })).toBeUndefined()
})

describe('statistics area', () => {
	test('is kept for a frame of the same size and dropped for another size', () => {
		const view = newView()
		view.statistics = { area: { left: 1, top: 2, width: 3, height: 4 } }
		adaptStatisticsArea(view, { width: 10, height: 10 }, { width: 10, height: 10 })
		expect(view.statistics).toEqual({ area: { left: 1, top: 2, width: 3, height: 4 } })
		adaptStatisticsArea(view, { width: 10, height: 10 }, { width: 20, height: 10 })
		expect(view.statistics).toEqual({ areaDropped: true })
		adaptStatisticsArea(view, { width: 20, height: 10 }, { width: 30, height: 10 })
		expect(view.statistics).toEqual({ areaDropped: true })
	})
})

describe('scopes', () => {
	const camera = (id: string): ImageDocument => ({ key: `camera:${id}`, name: id, source: { kind: 'camera', connectionId: 'conn', deviceId: id }, status: 'ready' })
	const file = (name: string): ImageDocument => ({ key: `file:${name}`, name, source: { kind: 'file', path: `/images/${name}` }, status: 'ready' })

	test('a document belongs to Capture when it is a camera tab, else to Files', () => {
		expect(documentScope(camera('a'))).toBe('camera')
		expect(documentScope(file('m42.fits'))).toBe('file')
	})

	test('a scope shows the active document when it is its own, else its first one', () => {
		const state = proxy<ImagesState>({ documents: [camera('a'), camera('b'), file('m42.fits'), file('m31.fits')], views: {}, tools: {}, activeKey: 'camera:b' })

		expect(scopeKey(state, 'camera')).toBe('camera:b')
		expect(scopeKey(state, 'file')).toBe('file:m42.fits')
		expect(scopeKey(proxy<ImagesState>({ documents: [camera('a')], views: {}, tools: {} }), 'file')).toBeUndefined()
	})

	test('each scope comes back to the document it showed when the other gave it the viewer', () => {
		const state = proxy<ImagesState>({ documents: [camera('a'), camera('b'), file('m42.fits'), file('m31.fits')], views: {}, tools: {}, activeKey: 'camera:b' })

		showImageScope(state, 'camera')
		showImageScope(state, 'file')
		expect(state.activeKey).toBe('file:m42.fits')
		selectImage(state, 'file:m31.fits')
		showImageScope(state, 'file')
		showImageScope(state, 'camera')
		expect(state.activeKey).toBe('camera:b')
		showImageScope(state, 'file')
		expect(state.activeKey).toBe('file:m31.fits')
	})

	test('a scope without a document leaves the active one as it is', () => {
		const state = proxy<ImagesState>({ documents: [camera('a')], views: {}, tools: {}, activeKey: 'camera:a' })

		showImageScope(state, 'file')
		expect(state.activeKey).toBe('camera:a')
		expect(scopeKey(state, 'file')).toBeUndefined()
	})

	test('a document closed since a scope showed it gives way to the first one', () => {
		const state = proxy<ImagesState>({ documents: [camera('a'), file('m42.fits'), file('m31.fits')], views: {}, tools: {}, activeKey: 'file:m31.fits' })

		showImageScope(state, 'file')
		showImageScope(state, 'camera')
		expect(scopeKey(state, 'file')).toBe('file:m31.fits')
		state.documents = state.documents.filter((document) => document.key !== 'file:m31.fits')
		expect(scopeKey(state, 'file')).toBe('file:m42.fits')
	})
})
