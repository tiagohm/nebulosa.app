import type { AnnotationBodies, AnnotationBodySource, AnnotationCatalog, ApiError, DisplaySettings, ImageErrorCode, ImageFormat, ImageInfo, ImageOpenRequest, ImageRect, PlateSolveRequest, RenderRequest, RenderResult, SaveFormat, SaveRequest, StarProfileRequest, StarProfileResult, Stretch } from 'api'
import { nanoid } from 'nanoid'
import { proxy, ref } from 'valtio'
import { deviceState } from '../equipment/equipment'
import { clientId } from '../events'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'
import type { AstrometricMarker, AstrometrySelection, AstrometryTarget, Measurement } from '../platesolving/measurement'
import { DEFAULT_PLATE_SOLVE_REQUEST } from '../platesolving/platesolving'
import { activeProfile, annotationPreferences, imageDisplaySettings, deviceIdentity, profileState, setImageDisplaySettings } from '../profile/profile'
import { type AnnotationPreferences, DEFAULT_ANNOTATION_PREFERENCES } from '../profile/schema'
import { centerView, FIT_VIEW, type Point, type ViewerView } from '../viewer/transform'
import type { CameraTabState } from './cameratabs'
import { DEFAULT_AUTO_STRETCH_PRESET, ORIGINAL_DISPLAY_SETTINGS } from './display'
import type { ImageToolId } from './tools'

// Image documents open in the tab's viewer workspace. Each open image is split in three objects under the
// same key: the document (identity, origin, and the server-side image with its metadata), its view state
// (zoom, pan, display settings, and the current rendering, a JPEG held as an object URL), and its tool
// context (the contextual tool it shows, the Image Inspector at first). Two documents never share a view
// or tool.
//
// Display settings change only by applying a patch of them (the display controls of the viewer toolbar): the patch
// is merged into the settings being applied, or the applied ones, and that snapshot is sent to the server; only a
// successful rendering makes it the applied settings, which are then saved in the profile (per camera for a camera
// tab, globally for any other document) so the next image of the same kind starts with them. A failure keeps the
// previous rendering and applied settings. A new document starts with the settings its profile saved, fitted to its
// image, or with its defaults. Show Original renders the unprocessed image (no debayering, auto stretch, neutral
// adjustments) once and keeps it beside the applied rendering. Only the latest rendering request of a
// document counts; starting a new one aborts the previous, and an object URL is revoked as soon as a
// newer rendering replaces it or the document closes. Requests belong to the store, not to components,
// so they complete while the panel is collapsed or another document is shown. Everything lives in
// memory only: it survives switching tabs and workspaces but is not restored after a reload.
//
// The star detection of a document keeps how its markers are shown; its request is the profile's, shared by every
// document and sent only by Run of Star Detection. Neither zoom, pan, display settings, nor the markers ever run a detection.
// The Star Profile Inspector keeps the latest star measured here too, so it leaves with the document or its frame.
//
// Saving or downloading any document writes a copy and never renames it nor binds it to the new file.
//
// Camera tabs (cameratabs.ts) are documents too, whose image is the frame they show; this module only removes them
// and renders their frames, with the primitives it exports for them.

// Where a document's image comes from: a file of the server, or the frames of a camera, for a camera tab.
export type ImageSource = { readonly kind: 'file'; readonly path: string } | { readonly kind: 'camera'; readonly connectionId: string; readonly deviceId: string }

// Outcome of a save: written, refused because the file exists (a retry may overwrite it), or failed with
// a message, such as a refused target or a write error.
export type SaveImageOutcome = { readonly status: 'saved' } | { readonly status: 'exists' } | { readonly status: 'failed'; readonly error: string }

// Current rendering of a document.
export interface ImageRendering {
	// Object URL of the rendered JPEG, owned by the store.
	readonly url: string
	// Parameters the server applied.
	readonly result: RenderResult
}

// Image document of the tab: what the image is, independent of how it is shown.
export interface ImageDocument {
	// Id of the document in the tab, assigned before the server opens the image.
	readonly key: string
	// Display name: the file name, or the name of a camera tab's camera.
	name: string
	// Origin of the image.
	readonly source: ImageSource
	// Whether the server is opening the image, has opened it, or failed to.
	status: 'loading' | 'ready' | 'error'
	// Server description of the opened image, including its id and metadata.
	info?: ImageInfo
	// Why opening failed.
	error?: string
	// Frames of a camera tab; absent for any other document.
	camera?: CameraTabState
}

// Display settings of a document: those of the current rendering, and the original rendering.
export interface ImageDisplayState {
	// Exact settings the current rendering was made with; absent before the first rendering succeeds.
	applied?: DisplaySettings
	// Whether the viewer shows the original rendering instead of the applied one.
	showOriginal: boolean
	// Rendering of the unprocessed image (ORIGINAL_DISPLAY_SETTINGS), made on the first Show Original.
	original?: ImageRendering
}

// Star detection of a document as the tab shows it: how its markers are shown. The request is the profile's.
export interface ImageStarsState {
	// Whether only the accepted stars are drawn.
	acceptedOnly: boolean
	// Selected star: its index in the result of a job, which only counts while that result is shown.
	selected?: { readonly jobId: string; readonly index: number }
}

// Streak detection of a document as the tab shows it: how its lines are shown and which context the next detection
// sends. The settings are the profile's; nothing here runs a detection.
export interface ImageStreaksState {
	// Whether each line is labeled with its number.
	labels: boolean
	// Whether the next detection classifies with the plate solution shown, when it is a completed job of the image.
	useSolution: boolean
	// Whether the next detection classifies with the stars of the latest completed star detection of the image.
	useStars: boolean
	// Selected streak: its index in the result of a job, which only counts while that result is shown.
	selected?: { readonly jobId: string; readonly index: number }
}

// Latest measurement of the Star Profile Inspector of a document (web/src/stars/starprofile.ts), in tab memory. It belongs
// to the image it measured, never to the document, so a read goes through starProfileOf.
export interface ImageStarProfileState {
	// Id of the image measured.
	readonly imageId: string
	// What was asked for.
	readonly request: StarProfileRequest
	// Least search radius the tap asked for, in image pixels; absent or 0 for none.
	readonly tapRadius?: number
	// Identity of the measurement among those of the tab; a later answer of any other is dropped.
	readonly token: number
	// Whether it runs, what it found, or that it failed.
	status: 'measuring' | StarProfileResult['status'] | 'failed'
	// Aborts it while it runs.
	controller?: AbortController
	// What the server answered; while it measures, the star it measured before on the same image, if any.
	result?: StarProfileResult
	// Why it failed.
	error?: string
}

// How many labels the annotation of a document places: a few of the most important objects, a balanced number, or many.
export type AnnotationDensity = 'minimal' | 'balanced' | 'detailed'

// Groups of the annotation of a document that can be shown or hidden.
export interface AnnotationLayers {
	// Catalog stars.
	stars: boolean
	// Deep-sky objects.
	deepSky: boolean
	// Sun, Moon, and planets of a solar-system search.
	solarSystem: boolean
	// Other natural satellites of a solar-system search.
	satellites: boolean
	// Asteroids and comets of a solar-system search.
	minorBodies: boolean
	// Constellation figures.
	constellations: boolean
	// Constellation names.
	constellationLabels: boolean
}

// Annotation of a document as the tab shows it: which groups are drawn, how, the magnitude limit and the catalog of the
// next run, the groups of bodies and the source of the next solar-system search, and the selected object. Showing or
// hiding anything never runs an annotation.
export interface ImageAnnotationState {
	// Groups drawn.
	layers: AnnotationLayers
	// Whether the objects are labeled.
	labels: boolean
	// Whether the extent of a deep-sky object of known size is drawn as its outline.
	outlines: boolean
	// Whether the predicted motion of a solar-system object during the exposure is drawn.
	motion: boolean
	// How many labels are placed.
	density: AnnotationDensity
	// Faintest magnitude of the next run, and of the objects drawn when fainter than the result's own.
	magnitudeLimit: number
	// Catalog the next catalog run reads: the embedded one, or SIMBAD or Gaia DR3 over the network.
	catalog: AnnotationCatalog
	// Groups the next solar-system search lists.
	bodies: AnnotationBodies
	// Where the next solar-system search finds its bodies: SkyBoT over the network, or the ephemeris of the server.
	bodySource: AnnotationBodySource
	// Whether an object selected in the list is moved to the center of the viewer, keeping its zoom.
	centerSelected: boolean
	// Selected object: its id in the result of a job, which only counts while that result is shown.
	selected?: { readonly jobId: string; readonly id: string }
}

// Plate solving of a document as the tab shows it: the request being edited, the solution shown, and its overlay.
export interface ImagePlateSolvingState {
	// Request the next Solve sends; editing it never solves.
	request: PlateSolveRequest
	// Solution shown: a job id of the image, 'header' for the WCS of its header, or absent for its latest job. Only a
	// choice of the operator changes it; a job that ends never does.
	selected?: string
	// Whether the centre and the north and east directions of the solution shown are drawn.
	overlay: boolean
	// Whether its right ascension and declination grid is drawn too.
	grid: boolean
}

// Astrometric measurements, markers, and target of a document, in its image pixels, never sky positions: their values are computed from the
// solution shown, so choosing another solution keeps them. They live with the document in tab memory; a camera tab
// clears them when it shows another frame, so they never move to unrelated pixels.
export interface ImageAstrometryState {
	// Measurements in drawing order.
	measurements: readonly Measurement[]
	// Markers in placing order.
	markers: readonly AstrometricMarker[]
	// Selected item; absent when none is.
	selected?: AstrometrySelection
	// Target of Target Offset; absent when none is chosen.
	target?: AstrometryTarget
	// Id of the saved framing Target Offset draws over the image as planned; absent when none is chosen. Only the id is
	// kept: the framing is read from the catalog of framings whenever it is drawn.
	plannedFramingId?: string
}

// Area of a document the Histogram and Statistics section of the Image Inspector measures.
export interface ImageStatisticsViewState {
	// Rectangle of image pixels measured; the whole image when absent.
	area?: ImageRect
	// Whether the area was dropped because the frame a camera tab now shows has another size.
	areaDropped?: boolean
}

// How a document is shown: its own zoom, pan, display settings, and rendering.
export interface ImageViewState {
	// Zoom and pan of the viewer.
	view: ViewerView
	// Display settings.
	display: ImageDisplayState
	// Current rendering of the applied settings, kept while a newer one is prepared.
	rendering?: ImageRendering
	// Whether a rendering is in progress.
	renderPending: boolean
	// Why the latest rendering failed.
	error?: string
	// Star detection request and markers.
	stars: ImageStarsState
	// Latest star measured by the Star Profile Inspector; absent when none was asked for.
	starProfile?: ImageStarProfileState
	// Streak lines and the context of the next streak detection.
	streaks: ImageStreaksState
	// Plate solving request, solution shown, and overlay.
	plateSolving: ImagePlateSolvingState
	// Astrometric measurements and their selection.
	astrometry: ImageAstrometryState
	// Annotation layers, appearance, and selection.
	annotation: ImageAnnotationState
	// Area the statistics of the Image Inspector measure.
	statistics: ImageStatisticsViewState
	// Tools whose overlay the operator keeps off the image, from the toggle of the tool's panel; a tool absent or false draws
	// it. It hides only the drawing, never the result or the tool's other settings.
	hiddenOverlays: Partial<Record<ImageToolId, boolean>>
	// Whether every overlay of the image is kept off it, whatever each one's own setting; absent draws them.
	overlaysHidden?: boolean
}

// Contextual tool of a document.
export interface ImageToolContext {
	// Tool shown in the contextual panel.
	tool: ImageToolId
}

// Where a document is shown: the camera tabs in Capture, the files opened from the server in the Files tab of Darkroom.
// Both use the one shared viewer, one at a time.
export type ImageScope = 'camera' | 'file'

// Image documents of the tab.
export interface ImagesState {
	// Open documents in tab order.
	documents: ImageDocument[]
	// View state of each open document, by document key.
	views: Record<string, ImageViewState>
	// Tool context of each open document, by document key.
	tools: Record<string, ImageToolContext>
	// Key of the document shown; absent when none is open.
	activeKey?: string
	// Key of the document each scope showed last, kept when the other scope takes the viewer; tab memory, absent until a
	// scope was shown.
	shown?: Partial<Record<ImageScope, string>>
	// Whether a tool was chosen since the workspace last opened its contextual panel, which holds the tool; the workspace
	// opens the panel, the sheet on narrow screens included, and clears it, so a tool chosen from another page shows too.
	panelRequested?: boolean
}

// Browser services the store uses, replaced in tests.
export interface ImagesIo {
	// Performs HTTP requests to the API.
	readonly fetch: ApiFetch
	// Creates an object URL for a rendered JPEG.
	readonly createObjectURL: (blob: Blob) => string
	// Releases an object URL.
	readonly revokeObjectURL: (url: string) => void
	// Returns the display settings the profile saved for the documents of a source: those of its camera for a camera
	// tab, the global ones for any other document; undefined when none were saved.
	readonly loadDisplay: (source: ImageSource) => DisplaySettings | undefined
	// Saves in the profile the display settings just applied to a document of a source, as loadDisplay reads them.
	readonly saveDisplay: (source: ImageSource, settings: DisplaySettings) => void
	// Returns what the profile saved for the Image Tools a new document starts with.
	readonly loadToolPreferences: () => ImageToolPreferences
}

// What a new document takes from its profile for its Image Tools.
export interface ImageToolPreferences {
	// How Annotation draws and what it searches.
	readonly annotation: AnnotationPreferences
}

// Image Tools of a document whose profile saved nothing for them.
export const DEFAULT_IMAGE_TOOL_PREFERENCES: ImageToolPreferences = { annotation: DEFAULT_ANNOTATION_PREFERENCES }

// Response header with the RenderResult of a rendering (RENDER_HEADER of the API).
const RENDER_HEADER = 'X-Image-Render'

// Image documents of the tab.
export const imagesState = proxy<ImagesState>({ documents: [], views: {}, tools: {} })

// Returns where the active profile keeps the display settings of a source: the camera of a camera tab of its watched
// connections (like the forms of its camera operations), or undefined for the global settings of any other document;
// null for a camera of a connection the profile does not use, whose settings are neither read nor saved.
function displayScope(source: ImageSource) {
	if (source.kind !== 'camera') return undefined
	return deviceState.watched.includes(source.connectionId) ? (deviceIdentity(deviceState.devices.find((d) => d.connectionId === source.connectionId && d.id === source.deviceId)) ?? null) : null
}

// Browser implementation of ImagesIo, keeping display settings in the active profile.
export const browserIo: ImagesIo = {
	fetch: browserFetch,
	createObjectURL: (blob) => URL.createObjectURL(blob),
	revokeObjectURL: (url) => URL.revokeObjectURL(url),
	loadDisplay: (source) => {
		const scope = displayScope(source)
		return scope === null ? undefined : imageDisplaySettings(activeProfile(profileState).settings, scope)
	},
	saveDisplay: (source, settings) => {
		const scope = displayScope(source)
		if (scope !== null) setImageDisplaySettings(profileState, scope, settings)
	},
	loadToolPreferences: () => ({ annotation: annotationPreferences(activeProfile(profileState).settings) }),
}

// Pending rendering request of each document, by document key.
const renders = new Map<string, AbortController>()

// Display settings each document is applying, by document key, while their rendering is in progress. The next frame
// a camera tab shows meanwhile aborts that rendering and is rendered with them instead, so they become applied.
const applies = new Map<string, DisplaySettings>()

// Returns the display settings of an image nothing was saved for: the unprocessed settings, debayered with the
// image's own pattern when it is a CFA mosaic with a trusted one.
export function defaultDisplaySettings(info: ImageInfo): DisplaySettings {
	return { ...ORIGINAL_DISPLAY_SETTINGS, ...(info.cfa && { debayer: { enabled: true, pattern: 'auto' } }) }
}

// Returns whether debayering applies to an image: a mono image whose header names a CFA pattern (BAYERPAT), trusted
// or not; an untrusted one can only be debayered with an explicit pattern.
export function isMosaic(info: Pick<ImageInfo, 'channels' | 'bayer'>): boolean {
	return info.channels === 1 && !!info.bayer
}

// Returns whether the original rendering of an image (ORIGINAL_DISPLAY_SETTINGS) differs from its rendering with
// settings, so Show Original has something else to show: a debayered mono image, another stretch (the link of an auto
// stretch counts only for a color rendering), a tone adjustment, an inversion, or, for a color rendering, a saturation
// or a color cast removal.
export function differsFromOriginal(info: Pick<ImageInfo, 'channels'>, settings: DisplaySettings): boolean {
	const debayered = info.channels === 1 && settings.debayer.enabled
	const color = info.channels === 3 || debayered
	const { stretch } = settings
	const originalStretch = stretch.mode === 'auto' && stretch.preset === DEFAULT_AUTO_STRETCH_PRESET && (stretch.linked || !color)
	const neutralTone = settings.brightness === 1 && settings.contrast === 1 && settings.gamma === 1 && !settings.invert
	return debayered || !originalStretch || !neutralTone || (color && (settings.saturation !== 1 || settings.scnr.enabled))
}

// Returns the display settings a new document of an image starts with: those its profile saved, with debayering
// turned off for a mono image it does not apply to (no CFA pattern in its header) or cannot be resolved for (the
// image's own pattern without a trusted one), or the image's defaults when nothing was saved.
export function initialDisplaySettings(info: ImageInfo, saved: DisplaySettings | undefined): DisplaySettings {
	if (!saved) return defaultDisplaySettings(info)
	const unresolved = saved.debayer.enabled && info.channels === 1 && (!info.bayer || (saved.debayer.pattern === 'auto' && !info.cfa))
	return copySettings(unresolved ? { ...saved, debayer: { enabled: false } } : saved)
}

// Returns the server file of a document: the file it was opened from; undefined for a camera tab, whose server paths
// are not exposed.
export function documentPath(document: Pick<ImageDocument, 'source'>): string | undefined {
	return document.source.kind === 'file' ? document.source.path : undefined
}

// Extensions of the files of each save format (lowercase, without the dot), the one a file name gets first.
export const SAVE_EXTENSIONS: Readonly<Record<SaveFormat, readonly [string, ...string[]]>> = { fits: ['fits', 'fit', 'fts'], xisf: ['xisf'], jpeg: ['jpg', 'jpeg'] }

// Returns a file name of a save format: name as it is when it already ends with an extension of the format, otherwise
// name without the image extension it may have (FITS, XISF, or JPEG) plus the first extension of the format.
export function saveFileName(name: string, format: SaveFormat): string {
	const extension = /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase()
	if (extension && SAVE_EXTENSIONS[format].includes(extension)) return name
	const base = extension && Object.values(SAVE_EXTENSIONS).some((extensions) => extensions.includes(extension)) ? name.slice(0, -extension.length - 1) : name
	return `${base || 'image'}.${SAVE_EXTENSIONS[format][0]}`
}

// Returns the URL that downloads a copy of a document as a FITS or XISF file.
export function downloadUrl(info: Pick<ImageInfo, 'id'>, format: ImageFormat): string {
	return `/api/images/${encodeURIComponent(info.id)}/file?format=${format}`
}

// Returns the display settings of the rendering a view shows: the original ones during Show Original, the applied
// ones otherwise; undefined before the first rendering. A JPEG saved with them has the bytes the viewer shows.
export function shownDisplaySettings(view: Pick<ImageViewState, 'display'>): DisplaySettings | undefined {
	return view.display.showOriginal && view.display.original ? ORIGINAL_DISPLAY_SETTINGS : view.display.applied
}

// Returns a plain deep copy of settings, detached from any proxy.
export function copySettings(settings: DisplaySettings): DisplaySettings {
	return JSON.parse(JSON.stringify(settings)) as DisplaySettings
}

// Returns a single stretch summarizing the stretch a rendering applied: the stretch itself, or the mean
// of the per-channel stretches of an unlinked auto stretch. Used to start a manual stretch from it.
export function summaryStretch(result: RenderResult): Stretch {
	const n = result.stretch.length
	const mean = (pick: (s: Stretch) => number) => result.stretch.reduce((sum, s) => sum + pick(s), 0) / n
	return { midtone: mean((s) => s.midtone), shadow: mean((s) => s.shadow), highlight: mean((s) => s.highlight) }
}

// Returns the document with key, if still open.
export function documentOf(state: ImagesState, key: string): ImageDocument | undefined {
	return state.documents.find((d) => d.key === key)
}

// Returns the document shown, if any.
export function activeDocument(state: { readonly documents: readonly ImageDocument[]; readonly activeKey?: string }): ImageDocument | undefined {
	return state.documents.find((d) => d.key === state.activeKey)
}

// Returns the scope a document is shown in: Capture for a camera tab, Files for any other.
export function documentScope(document: Pick<ImageDocument, 'source'>): ImageScope {
	return document.source.kind === 'camera' ? 'camera' : 'file'
}

// Returns the key of the document a scope shows: the active document when it is of the scope, else the one the scope
// showed last while it is still open, else its first document; undefined when the scope has none.
export function scopeKey(state: { readonly documents: readonly Pick<ImageDocument, 'key' | 'source'>[]; readonly activeKey?: string; readonly shown?: Readonly<Partial<Record<ImageScope, string>>> }, scope: ImageScope): string | undefined {
	const documents = state.documents.filter((document) => documentScope(document) === scope)
	const last = state.shown?.[scope]
	return (documents.find((document) => document.key === state.activeKey) ?? documents.find((document) => document.key === last) ?? documents[0])?.key
}

// Gives the viewer to a scope, called by its workspace while it is on screen: remembers the document the scope shows,
// so it comes back to it once the other scope took the viewer, and makes it the active one, so every tool and command
// acts on what is on screen. A scope without a document leaves the active one as it is; its workspace then shows no
// document.
export function showImageScope(state: ImagesState, scope: ImageScope) {
	const key = scopeKey(state, scope)
	if (key === undefined) return
	if (state.shown?.[scope] !== key) (state.shown ??= {})[scope] = key
	if (key !== state.activeKey) state.activeKey = key
}

// Returns why a document has no image to work on yet, for the tools that edit their settings meanwhile and run once it
// has one: it is opening, its camera has not sent a frame, or its image could not be read; undefined once it has one.
export function imageUnavailableReason(document: Pick<ImageDocument, 'status' | 'info' | 'camera'>): string | undefined {
	if (document.info) return undefined
	if (document.status === 'loading') return 'Opening the image…'
	return document.camera ? 'Waiting for the first frame of the camera.' : 'The image is unavailable.'
}

// Returns the view state of the document shown, if any.
export function activeView<T extends ImageViewState>(state: { readonly views: Readonly<Record<string, T>>; readonly activeKey?: string }): T | undefined {
	return state.activeKey === undefined ? undefined : state.views[state.activeKey]
}

// Returns the tool context of the document shown, if any.
export function activeTool<T extends ImageToolContext>(state: { readonly tools: Readonly<Record<string, T>>; readonly activeKey?: string }): T | undefined {
	return state.activeKey === undefined ? undefined : state.tools[state.activeKey]
}

// Returns the message of an unknown failure.
export function message(error: unknown): string {
	return error instanceof Error ? error.message : 'Unable to reach the server'
}

// Asks the server to stop client (this page) holding an image, which closes once no page holds it, ignoring failures:
// the document is already gone from the tab.
export function release(id: string, io: ImagesIo, client: string = clientId) {
	void io.fetch(`/api/images/${encodeURIComponent(id)}?client=${encodeURIComponent(client)}`, { method: 'DELETE' }).catch(() => undefined)
}

// Asks the server to open a file of the server for client (this page); resolves to the description of the document, or
// rejects with why it could not be opened.
export async function openImageFile(path: string, io: ImagesIo, client: string): Promise<ImageInfo> {
	const response = await io.fetch('/api/images', jsonInit('POST', { path, client } satisfies ImageOpenRequest))
	if (!response.ok) throw new Error(await responseError(response))
	return (await response.json()) as ImageInfo
}

// Gives a loading document the image the server opened for it and renders it once with saved, fitted to the image
// (initialDisplaySettings), or with the display settings the profile saved for its source when absent; those become its
// applied settings. A document closed before the server answered releases the image instead.
export async function showOpenedImage(state: ImagesState, key: string, info: ImageInfo, saved: DisplaySettings | undefined, io: ImagesIo, client: string = clientId) {
	const document = documentOf(state, key)

	if (!document) {
		release(info.id, io, client)
		return
	}

	document.info = ref(info)
	document.status = 'ready'
	await renderDisplay(state, key, initialDisplaySettings(info, saved ?? io.loadDisplay(document.source)), io)
}

// Gives a ready document the image of its file opened again, as after the server closed the one it held: its view and
// applied display stay, the selections bound to the jobs of the previous image go (a header solution stays), and it
// renders again. Resolves to whether the document was still open.
export async function showReopenedImage(state: ImagesState, key: string, info: ImageInfo, io: ImagesIo): Promise<boolean> {
	const document = documentOf(state, key)
	const view = state.views[key]
	if (!document || !view) return false
	document.info = ref(info)
	view.stars.selected = undefined
	view.streaks.selected = undefined
	view.annotation.selected = undefined
	if (view.plateSolving.selected !== 'header') view.plateSolving.selected = undefined
	await renderDisplay(state, key, view.display.applied ?? initialDisplaySettings(info, io.loadDisplay(document.source)), io)
	return true
}

// Marks a document that could not be opened as failed, with why.
export function failImage(state: ImagesState, key: string, error: unknown) {
	const document = documentOf(state, key)
	if (document) Object.assign(document, { status: 'error', error: message(error) })
}

// Returns the name of a document opened from a server file: the last part of its path.
export function fileName(path: string): string {
	return path.split(/[\\/]/).at(-1) || path
}

// Opens a server file as a new active document, fitted to the viewer and shown with the Image
// Inspector, and renders it once with the display settings it starts with (initialDisplaySettings), which
// become its applied settings. A document closed before the server answers is released on the server. The document belongs
// to client (this page), so the server closes it once the page is gone.
export async function openImage(state: ImagesState, path: string, io: ImagesIo = browserIo, client: string = clientId) {
	const key = nanoid()
	const name = fileName(path)
	const source: ImageSource = { kind: 'file', path }
	addDocument(state, { key, name, source, status: 'loading' }, io)

	try {
		await showOpenedImage(state, key, await openImageFile(path, io, client), undefined, io, client)
	} catch (error) {
		failImage(state, key, error)
	}
}

// Returns the view state of a document just opened: fitted to the viewer, with nothing rendered yet, and the Annotation
// its profile saved, as a copy of its own that it edits apart from any other document.
export function newView({ annotation }: ImageToolPreferences = DEFAULT_IMAGE_TOOL_PREFERENCES): ImageViewState {
	return {
		view: FIT_VIEW,
		display: { showOriginal: false },
		renderPending: false,
		stars: { acceptedOnly: false },
		streaks: { labels: true, useSolution: true, useStars: true },
		plateSolving: { request: { ...DEFAULT_PLATE_SOLVE_REQUEST }, overlay: true, grid: false },
		astrometry: { measurements: [], markers: [] },
		annotation: { ...annotation, layers: { ...annotation.layers }, bodies: { ...annotation.bodies } },
		statistics: {},
		hiddenOverlays: {},
	}
}

// Adds a document, fitted to the viewer and shown with the Image Inspector. It becomes the active one unless activate is false and another one is shown.
export function addDocument(state: ImagesState, document: ImageDocument, io: ImagesIo, activate = true) {
	state.documents.push(document)
	state.views[document.key] = newView(io.loadToolPreferences())
	state.tools[document.key] = { tool: 'inspector' }
	if (activate || state.activeKey === undefined) state.activeKey = document.key
}

// Saves a copy of a document to a file of the server in a format: FITS or XISF of its pixels, or JPEG of the rendering
// its view shows (shownDisplaySettings). An existing file is only replaced with overwrite. The document keeps its name
// and source. A failure leaves the document as it was, so the save can be retried.
export async function saveImage(state: ImagesState, key: string, path: string, format: SaveFormat, overwrite: boolean, io: ImagesIo = browserIo): Promise<SaveImageOutcome> {
	const id = documentOf(state, key)?.info?.id
	if (!id) return { status: 'failed', error: 'The image is not open' }
	const view = state.views[key]
	const settings = format === 'jpeg' && view ? shownDisplaySettings(view) : undefined
	if (format === 'jpeg' && !settings) return { status: 'failed', error: 'The image is not rendered yet' }

	try {
		const request: SaveRequest = { path, format, overwrite, ...(settings && { settings }) }
		const response = await io.fetch(`/api/images/${encodeURIComponent(id)}/save`, jsonInit('POST', request))

		if (response.status === 409) {
			const body = (await response.json()) as ApiError<ImageErrorCode>
			return body.code === 'exists' ? { status: 'exists' } : { status: 'failed', error: body.error }
		}

		if (!response.ok) return { status: 'failed', error: await responseError(response) }
		return { status: 'saved' }
	} catch (error) {
		return { status: 'failed', error: message(error) }
	}
}

// Renders the image id for a document with settings, aborting the previous rendering request of the document. The
// image is the document's own, or the next frame of a camera tab, rendered before it is shown. Resolves to the new
// rendering, whose object URL the caller then owns, or to undefined when the request was aborted, failed (the
// failure is kept in the view state), or the document closed meanwhile.
export async function requestRendering(state: ImagesState, key: string, id: string | undefined, settings: DisplaySettings, io: ImagesIo): Promise<ImageRendering | undefined> {
	const view = state.views[key]
	if (!id || !view) return undefined

	renders.get(key)?.abort()
	const controller = new AbortController()
	renders.set(key, controller)
	view.renderPending = true
	view.error = undefined

	try {
		const request: RenderRequest = { settings }
		const response = await io.fetch(`/api/images/${encodeURIComponent(id)}/render`, jsonInit('POST', request, controller.signal))
		if (!response.ok) throw new Error(await responseError(response))
		const result = JSON.parse(response.headers.get(RENDER_HEADER) ?? 'null') as RenderResult
		const blob = await response.blob()
		if (controller.signal.aborted || !state.views[key]) return undefined
		return { url: io.createObjectURL(blob), result }
	} catch (error) {
		if (controller.signal.aborted) return undefined
		const current = state.views[key]
		if (current) current.error = message(error)
		return undefined
	} finally {
		if (renders.get(key) === controller) {
			renders.delete(key)
			const current = state.views[key]
			if (current) current.renderPending = false
		}
	}
}

// Renders a document with a snapshot of settings and, once the rendering succeeds, shows it and makes the snapshot
// the applied settings. Leaves Show Original. Resolves to whether they became the applied settings; a failure keeps
// the current rendering and applied settings.
async function renderDisplay(state: ImagesState, key: string, settings: DisplaySettings, io: ImagesIo): Promise<boolean> {
	const view = state.views[key]
	if (!view) return false

	view.display.showOriginal = false
	applies.set(key, settings)
	const rendering = await requestRendering(state, key, documentOf(state, key)?.info?.id, settings, io)
	// A rendering still in progress is the next frame of a camera tab, which aborted this one and took the settings: they
	// stay being applied until it shows them (settleApplying).
	if (applies.get(key) === settings && !renders.has(key)) applies.delete(key)
	const current = state.views[key]
	if (!rendering || !current) return false

	const previous = current.rendering?.url
	current.rendering = rendering
	current.display.applied = settings
	if (previous) io.revokeObjectURL(previous)
	return true
}

// Returns the display settings of a document the next patch builds on: those being applied, or the applied ones;
// undefined before its first rendering.
export function currentDisplaySettings(state: ImagesState, key: string): DisplaySettings | undefined {
	return applies.get(key) ?? state.views[key]?.display.applied
}

// Applies a patch of display settings to a document: merges it into the settings being applied, or the applied ones,
// renders the result, and once it is shown saves it in the profile as the settings of the document's source. A patch
// applied while another rendering is in progress builds on that one, which it aborts. Ignored before the document's
// first rendering; a failure keeps the current rendering and applied settings and saves nothing.
export async function applyDisplay(state: ImagesState, key: string, patch: Partial<DisplaySettings>, io: ImagesIo = browserIo) {
	const current = currentDisplaySettings(state, key)
	if (!current) return

	const settings = copySettings({ ...current, ...patch })
	const source = documentOf(state, key)?.source
	if ((await renderDisplay(state, key, settings, io)) && source) io.saveDisplay(source, settings)
}

// Switches a document between its applied rendering and its original one, rendering the original on
// first use. The applied settings are untouched. Ignored while a rendering is in progress,
// which the original would otherwise abort.
export async function toggleOriginal(state: ImagesState, key: string, io: ImagesIo = browserIo) {
	const view = state.views[key]
	if (!view || view.renderPending) return

	if (view.display.showOriginal || view.display.original) {
		view.display.showOriginal = !view.display.showOriginal
		return
	}

	const rendering = await requestRendering(state, key, documentOf(state, key)?.info?.id, ORIGINAL_DISPLAY_SETTINGS, io)
	const current = state.views[key]
	if (!rendering || !current) return

	current.display.original = rendering
	current.display.showOriginal = true
}

// Returns the rendering the viewer shows for a view state: the original one during Show Original, the
// applied one otherwise.
export function shownRendering(view: Pick<ImageViewState, 'display' | 'rendering'>): ImageRendering | undefined {
	return view.display.showOriginal && view.display.original ? view.display.original : view.rendering
}

// Sets the zoom and pan of a document. Ignored for an unknown key.
export function setImageView(state: ImagesState, key: string, view: ViewerView) {
	const current = state.views[key]
	if (current) current.view = view
}

// Shows an image point (viewer coordinates, image pixels) at the center of the viewer of a document, keeping its zoom.
// Ignored for an unknown key.
export function centerImageView(state: ImagesState, key: string, point: Point) {
	const current = state.views[key]
	if (current) current.view = centerView(current.view, point)
}

// Changes how the star markers of a document are shown. Ignored for an unknown key.
export function setStarMarkers(state: ImagesState, key: string, patch: Partial<Pick<ImageStarsState, 'acceptedOnly'>>) {
	const stars = state.views[key]?.stars
	if (stars) Object.assign(stars, patch)
}

// Selects a star of a result of a document, or clears the selection. Ignored for an unknown key.
export function selectStar(state: ImagesState, key: string, selected?: ImageStarsState['selected']) {
	const stars = state.views[key]?.stars
	if (stars) stars.selected = selected
}

// Drops the star a view shows, aborting its measurement while it runs: another star was asked for, the frame shown
// changed, or the document closed.
export function clearStarProfile(view: Pick<ImageViewState, 'starProfile'>) {
	view.starProfile?.controller?.abort()
	view.starProfile = undefined
}

// Changes how the streak lines of a document are shown, or the context its next detection sends; never runs one.
// Ignored for an unknown key.
export function setStreakView(state: ImagesState, key: string, patch: Partial<Omit<ImageStreaksState, 'selected'>>) {
	const streaks = state.views[key]?.streaks
	if (streaks) Object.assign(streaks, patch)
}

// Selects a streak of a result of a document, or clears the selection. Ignored for an unknown key.
export function selectStreak(state: ImagesState, key: string, selected?: ImageStreaksState['selected']) {
	const streaks = state.views[key]?.streaks
	if (streaks) streaks.selected = selected
}

// Replaces the plate solving request of a document, which only the next Solve sends. Ignored for an unknown key.
export function setPlateSolveRequest(state: ImagesState, key: string, request: PlateSolveRequest) {
	const plateSolving = state.views[key]?.plateSolving
	if (plateSolving) plateSolving.request = request
}

// Chooses the solution of a document that is shown: a job id, 'header', or undefined for its latest job. Ignored for an
// unknown key.
export function selectPlateSolution(state: ImagesState, key: string, selected: string | undefined) {
	const plateSolving = state.views[key]?.plateSolving
	if (plateSolving) plateSolving.selected = selected
}

// Changes how the overlay of the solution of a document is drawn; never solves. Ignored for an unknown key.
export function setPlateSolveOverlay(state: ImagesState, key: string, patch: Partial<Pick<ImagePlateSolvingState, 'overlay' | 'grid'>>) {
	const plateSolving = state.views[key]?.plateSolving
	if (plateSolving) Object.assign(plateSolving, patch)
}

// Returns whether the overlay of a tool is drawn by its own toggle, whatever the toggle hiding every overlay says.
export function toolOverlayShown(view: Pick<ImageViewState, 'hiddenOverlays'>, tool: ImageToolId): boolean {
	return view.hiddenOverlays[tool] !== true
}

// Hides the overlay of a tool on a document, or draws it again as it was; changes none of the tool's settings and none
// of the other overlays. Ignored for an unknown key.
export function toggleToolOverlay(state: ImagesState, key: string, tool: ImageToolId) {
	const view = state.views[key]
	if (view) view.hiddenOverlays[tool] = toolOverlayShown(view, tool)
}

// Hides every overlay of a document, or draws them again as they were; changes none of their settings. Ignored for an
// unknown key.
export function toggleImageOverlays(state: ImagesState, key: string) {
	const view = state.views[key]
	if (view) view.overlaysHidden = !view.overlaysHidden
}

// Sets the area the statistics of a document measure, or the whole image when area is undefined.
export function setStatisticsArea(state: ImagesState, key: string, area: ImageRect | undefined) {
	const view = state.views[key]
	if (view) view.statistics = area ? { area } : {}
}

// Keeps the statistics area of a document for the image it now shows when that image has the size of the previous one;
// otherwise the area, which would name other pixels, is dropped and marked as such.
export function adaptStatisticsArea(view: Pick<ImageViewState, 'statistics'>, from: { readonly width: number; readonly height: number } | undefined, to: { readonly width: number; readonly height: number }) {
	if (view.statistics.area && (from?.width !== to.width || from.height !== to.height)) view.statistics = { areaDropped: true }
}

// Adds a measurement to a document under a new id and selects it; returns the id, or undefined for an unknown key.
export function addMeasurement(state: ImagesState, key: string, measurement: Omit<Measurement, 'id'>): string | undefined {
	const astrometry = state.views[key]?.astrometry
	if (!astrometry) return undefined
	const id = nanoid()
	astrometry.measurements = [...astrometry.measurements, { ...measurement, id }]
	astrometry.selected = { kind: 'measurement', id }
	return id
}

// Adds a marker to a document under a new id and selects it; returns the id, or undefined for an unknown key.
export function addMarker(state: ImagesState, key: string, marker: Omit<AstrometricMarker, 'id'>): string | undefined {
	const astrometry = state.views[key]?.astrometry
	if (!astrometry) return undefined
	const id = nanoid()
	astrometry.markers = [...astrometry.markers, { ...marker, id }]
	astrometry.selected = { kind: 'marker', id }
	return id
}

// Replaces a measurement of a document by its edited copy, matched by id. Ignored for an unknown key or id.
export function updateMeasurement(state: ImagesState, key: string, measurement: Measurement) {
	const astrometry = state.views[key]?.astrometry
	if (astrometry?.measurements.some((m) => m.id === measurement.id)) astrometry.measurements = astrometry.measurements.map((m) => (m.id === measurement.id ? measurement : m))
}

// Replaces a marker of a document by its edited copy, matched by id. Ignored for an unknown key or id.
export function updateMarker(state: ImagesState, key: string, marker: AstrometricMarker) {
	const astrometry = state.views[key]?.astrometry
	if (astrometry?.markers.some((m) => m.id === marker.id)) astrometry.markers = astrometry.markers.map((m) => (m.id === marker.id ? marker : m))
}

// Renames a measurement or marker of a document (an empty label restores the default name) or shows or hides it.
// Ignored for an unknown key or item.
export function editAstrometryItem(state: ImagesState, key: string, item: AstrometrySelection, patch: { readonly label?: string; readonly visible?: boolean }) {
	const astrometry = state.views[key]?.astrometry
	if (!astrometry) return
	const { label, ...rest } = patch
	const edit = <T extends { readonly label?: string }>(value: T): T => ({ ...value, ...rest, ...(label !== undefined && { label: label.trim() || undefined }) })

	if (item.kind === 'measurement') {
		const measurement = astrometry.measurements.find((m) => m.id === item.id)
		if (measurement) updateMeasurement(state, key, edit(measurement))
	} else {
		const marker = astrometry.markers.find((m) => m.id === item.id)
		if (marker) updateMarker(state, key, edit(marker))
	}
}

// Removes a measurement or marker of a document, clearing its selection. Ignored for an unknown key or item.
export function removeAstrometryItem(state: ImagesState, key: string, item: AstrometrySelection) {
	const astrometry = state.views[key]?.astrometry
	if (!astrometry) return
	if (item.kind === 'measurement') astrometry.measurements = astrometry.measurements.filter((m) => m.id !== item.id)
	else astrometry.markers = astrometry.markers.filter((m) => m.id !== item.id)
	if (item.kind === 'marker' && astrometry.target?.source === 'marker' && astrometry.target.markerId === item.id) astrometry.target = undefined
	if (astrometry.selected?.kind === item.kind && astrometry.selected.id === item.id) astrometry.selected = undefined
}

// Removes every measurement, or every marker, of a document, and the selection among them. Ignored for an unknown key.
export function clearAstrometryItems(state: ImagesState, key: string, kind: AstrometrySelection['kind']) {
	const astrometry = state.views[key]?.astrometry
	if (!astrometry) return
	if (kind === 'measurement') astrometry.measurements = []
	else astrometry.markers = []
	if (kind === 'marker' && astrometry.target?.source === 'marker') astrometry.target = undefined
	if (astrometry.selected?.kind === kind) astrometry.selected = undefined
}

// Chooses the target of Target Offset of a document, or clears it. Ignored for an unknown key.
export function setAstrometryTarget(state: ImagesState, key: string, target?: AstrometryTarget) {
	const astrometry = state.views[key]?.astrometry
	if (astrometry) astrometry.target = target
}

// Chooses the saved framing Target Offset plans over a document, by id, or clears it. Ignored for an unknown key.
export function setPlannedFraming(state: ImagesState, key: string, id?: string) {
	const astrometry = state.views[key]?.astrometry
	if (astrometry) astrometry.plannedFramingId = id
}

// Selects an astrometric item of a document, or clears the selection. Ignored for an unknown key.
export function selectAstrometryItem(state: ImagesState, key: string, selected?: AstrometrySelection) {
	const astrometry = state.views[key]?.astrometry
	if (astrometry) astrometry.selected = selected
}

// Changes how the annotation of a document is drawn, or the magnitude limit or the groups of bodies of its next runs;
// never runs one. Ignored for an unknown key.
export function setAnnotationView(state: ImagesState, key: string, patch: Partial<Omit<ImageAnnotationState, 'selected' | 'layers' | 'bodies'>> & { readonly layers?: Partial<AnnotationLayers>; readonly bodies?: Partial<AnnotationBodies> }) {
	const annotation = state.views[key]?.annotation
	if (!annotation) return
	const { layers, bodies, ...rest } = patch
	Object.assign(annotation, rest)
	if (layers) Object.assign(annotation.layers, layers)
	if (bodies) annotation.bodies = { ...annotation.bodies, ...bodies }
}

// Selects an object of a result of a document, or clears the selection. Ignored for an unknown key.
export function selectAnnotation(state: ImagesState, key: string, selected?: ImageAnnotationState['selected']) {
	const annotation = state.views[key]?.annotation
	if (annotation) annotation.selected = selected
}

// Shows a tool in the contextual panel of a document and asks for the panel to open, so the tool chosen is always in
// sight. Ignored for an unknown key.
export function selectImageTool(state: ImagesState, key: string, tool: ImageToolId) {
	const current = state.tools[key]
	if (!current) return
	current.tool = tool
	state.panelRequested = true
}

// Shows a document. Ignored for an unknown key.
export function selectImage(state: ImagesState, key: string) {
	if (documentOf(state, key)) state.activeKey = key
}

// Returns whether the operator can close a document: any document but a camera tab, which lives as long as its
// camera is connected.
export function isClosable(document: Pick<ImageDocument, 'source'>): boolean {
	return document.source.kind !== 'camera'
}

// Closes a document: aborts its rendering, revokes its object URLs, releases it on the server, and drops
// its view state and tool context. The next document (or the previous one, for the last) becomes active.
// A camera tab is never closed this way (see isClosable).
export function closeImage(state: ImagesState, key: string, io: ImagesIo = browserIo) {
	const document = documentOf(state, key)
	if (!document || !isClosable(document)) return
	removeDocument(state, key, io)
}

// Removes a document from the tab: aborts its rendering, revokes its object URLs, releases its image or the lease of
// its frame on the server, and drops its view state and tool context. The next document (or the previous one, for
// the last) becomes active.
export function removeDocument(state: ImagesState, key: string, io: ImagesIo) {
	const index = state.documents.findIndex((d) => d.key === key)
	if (index < 0) return

	const document = state.documents[index]
	const view = state.views[key]
	renders.get(key)?.abort()
	renders.delete(key)
	applies.delete(key)
	if (view?.rendering) io.revokeObjectURL(view.rendering.url)
	if (view?.display.original) io.revokeObjectURL(view.display.original.url)
	if (view) clearStarProfile(view)

	if (document.camera) {
		if (document.camera.shown?.lease) releaseLease(document.camera.shown.lease, io)
	} else if (document.info) {
		release(document.info.id, io)
	}

	state.documents.splice(index, 1)
	delete state.views[key]
	delete state.tools[key]
	if (state.activeKey === key) state.activeKey = (state.documents[index] ?? state.documents[index - 1])?.key
}

// Releases a lease of a captured frame, ignoring failures: nothing in the tab shows its frame any more.
export function releaseLease(lease: string, io: ImagesIo) {
	void io.fetch(`/api/capture-frames/leases/${encodeURIComponent(lease)}`, { method: 'DELETE' }).catch(() => undefined)
}

// Returns the display settings a document is applying while its rendering is in progress, if any.
export function applyingSettings(key: string): DisplaySettings | undefined {
	return applies.get(key)
}

// Forgets the display settings a document is applying when they are still settings, once a frame of a camera tab was
// shown with them.
export function settleApplying(key: string, settings: DisplaySettings) {
	if (applies.get(key) === settings) applies.delete(key)
}
