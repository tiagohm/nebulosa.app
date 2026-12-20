import type { ImageInfo, SaveFormat } from 'api'
import { cn } from 'cn'
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { AnnotationOverlay, shownAnnotations } from '../annotations/AnnotationOverlay'
import { annotationMatchesWcs, annotationPlateSolveJobId } from '../annotations/annotations'
import { mergeProjections, pickAnnotation, projectAnnotations } from '../annotations/geometry'
import { useAnnotationResult } from '../annotations/useAnnotationResult'
import { DarvOverlay, useDarvOverlay } from '../camera/DarvOverlay'
import { guidingRuntime, selectGuidingTarget } from '../camera/guiding'
import { GuidingOverlay, useGuidingOverlay } from '../camera/GuidingOverlay'
import { IPolarOverlay, useIPolarOverlay } from '../camera/IPolarOverlay'
import { useTargetCenteringOverlay } from '../camera/targetcentering.overlay'
import { TppaOverlay, useTppaOverlay } from '../camera/TppaOverlay'
import { roleBadge } from '../equipment/roles'
import { FileExplorerModal } from '../files/FileExplorerModal'
import { IMAGE_EXTENSIONS } from '../files/files'
import { formatCount, formatSentence } from '../format'
import { operationsState } from '../operations'
import { ASTROMETRY_MODES, type AstrometryMode } from '../platesolving/measurement'
import { usePlateSolution } from '../platesolving/usePlateSolution'
import { WcsAidsOverlay } from '../platesolving/WcsAidsOverlay'
import { WcsCursorStatus } from '../platesolving/WcsCursorStatus'
import { WcsGridOverlay } from '../platesolving/WcsGridOverlay'
import { WcsOverlay } from '../platesolving/WcsOverlay'
import { activeProfile, cameraFramesShown, imageAstrometrySettings, profileState, setCameraFramesShown, setLastImageDirectory, starProfileSettings } from '../profile/profile'
import { redirect, routeState } from '../shell/route'
import { NARROW_SCREEN, useMediaQuery } from '../shell/useMediaQuery'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../shell/WorkspaceLayout'
import { StarOverlay } from '../stars/StarOverlay'
import { inspectStar, starProfileOf, TAP_SEARCH_DISTANCE, tapSearchRadius } from '../stars/starprofile'
import { StarProfileOverlay } from '../stars/StarProfileOverlay'
import { pickStar } from '../stars/stars'
import { useStarResult } from '../stars/useStarResult'
import { StreakOverlay } from '../streaks/StreakOverlay'
import { pickStreak } from '../streaks/streaks'
import { useStreakResult } from '../streaks/useStreakResult'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { moveIndex } from '../ui/navigation'
import { Popover } from '../ui/Popover'
import { Select } from '../ui/Select'
import { ToolbarButton } from '../ui/ToolbarButton'
import { ImageViewer } from '../viewer/ImageViewer'
import { Reticle } from '../viewer/Reticle'
import { FIT_VIEW, pixelAt, type Point } from '../viewer/transform'
import { useFullscreen } from '../viewer/useFullscreen'
import { useAstrometryTool } from './astrometryTool'
import { CameraBottom } from './CameraBottom'
import { useCameraOperationContext } from './cameracontext'
import { holdCameraFrame, selectCameraFrame } from './cameratabs'
import { captureFramesState, frameSourceKey } from './captureframes'
import { DisplayToolbar } from './DisplayToolbar'
import { ImageInspector } from './ImageInspector'
import { ImageMenu } from './ImageMenu'
import {
	activeDocument,
	activeTool,
	addMarker,
	activeView,
	closeImage,
	differsFromOriginal,
	documentOf,
	documentPath,
	documentScope,
	type ImageDocument,
	type ImageScope,
	type ImageViewState,
	imagesState,
	isClosable,
	isMosaic,
	openImage,
	selectAnnotation,
	selectImage,
	selectImageTool,
	selectStar,
	scopeKey,
	selectStreak,
	setImageView,
	showImageScope,
	shownRendering,
	toggleImageOverlays,
	toggleToolOverlay,
	toolOverlayShown,
	toggleOriginal,
} from './images'
import { CaptureEmptyState, FilesEmptyState } from './ImagesEmptyState'
import { MeasurementOverlay } from './MeasurementOverlay'
import { openInFiles } from './opencameratool'
import { PixelCursorStatus } from './PixelCursorStatus'
import { pixelInspection } from './pixeltiles'
import { PlannedFrameOverlay } from './PlannedFrameOverlay'
import { SaveImageModal } from './SaveImageModal'
import { SaveImagePopover } from './SaveImagePopover'
import { stopAreaSelection, useStatisticsAreaTool } from './statisticsArea'
import { StatisticsAreaOverlay } from './StatisticsAreaOverlay'
import { TargetOffsetOverlay } from './TargetOffsetOverlay'
import { ToolPicker } from './ToolPicker'
import { IMAGE_TOOL_DEFINITIONS, type ImageToolId, imageToolsFor, runningImageTools, shownImageTool } from './tools'

// Workspace of the shared viewer, in one of two scopes that never mix their documents. In Capture (the camera scope) it
// shows a permanent camera tab for each connected camera of the watched connection, with the frames its camera takes;
// the camera shown is part of the route, so a reload reopens it, and with more than two cameras a selector in the
// header replaces the tab strip. In the Files tab of Darkroom (the file scope) it shows the FITS and XISF images opened
// from the server, one closable tab each, with Open Image in its header. Each scope remembers the document it showed
// (showImageScope), and the frame shown by a camera tab opens as a file with Open in Darkroom. Either way the document
// is shown in the shared viewer, with the contextual tool each document selected (the Image Inspector at first) in the
// contextual panel, a
// sheet under the viewer on narrow screens whatever the tool. That sheet and the bottom area of a camera tab share the
// room under the viewer: while the sheet is open the bottom area folds to its header, and showing a view from that
// header closes the panel, so one of them at a time sits under the frame and the frame stays in sight. It works without any connection or equipment; only the camera operations of a
// camera tab command its camera. The header's tool picker names every tool under its section and marks those whose
// operation runs on the camera of the tab (ToolPicker), and the bottom area of a camera tab says what the camera does
// now and shows its frames, metrics, Focus Curve, and guiding graph in tabs (CameraBottom); while Guiding is the tool,
// a click on the session's current guide frame selects the star nearest it. Documents, with their own zoom,
// pan, display settings, and tool, stay open while the tab lives, across document and workspace switches; a camera
// tab follows the latest frame of its camera until a saved frame is selected or Hold for analysis
// holds the frame shown, and Return to Latest follows it again.
// The viewer toolbar fills the screen with the tabs, the viewer, and the bottom area (Full screen), and holds three
// labelled menus and a labelled button: Display (DisplayToolbar), which switches a document between its adjusted
// rendering and its original one while they differ and edits its display settings, and closes when another document is
// shown; Overlays, with what is drawn over the image, the pixel readout, the reticle of a camera tab, and the measure
// mode; Save (SaveImagePopover), which downloads a copy of any document or writes one to a server file chosen in the
// file explorer (SaveImageModal); and, on a camera tab, Hold or Latest. The star
// markers of the latest detection of the document's image are drawn over it while shown, and a click
// selects a star while the Star Detection tool is open.
// With a solution of the image shown, its grid, centre, passive aids (crosshair, orientation, scale bar), and the
// coordinates under the pointer are drawn from that solution, and the measure mode of the toolbar draws measurements
// (astrometryTool.ts). With the Image Inspector shown, Select Area of its statistics takes the presses over the image to
// draw the area measured (statisticsArea.ts), which is drawn while the Inspector is shown; while it does, a bar over the
// viewer says so with Cancel. Clicks
// go to the first owner of: a Guiding star pick (which disables the measure modes), the area selection, a measure mode, the Plate Solver tool
// (selecting and editing measurements), then Star Detection, the Star Profile Inspector (measuring the star at the
// click, a star detected there if any), Streak Detection, and Annotation. The toolbar hides every overlay of a document
// and shows them again as they were; while hidden only the Guiding star pick stays, so a click or a measure never acts
// on what cannot be seen. The header of the panel of a tool that draws over the image hides only that tool's overlay,
// with the same effect on its clicks, measures, and area selection. With Inspect Pixels of the viewer toolbar on, the
// status line adds the native samples under the pointer (PixelCursorStatus) after the sky coordinates of a solution.

// Most cameras shown as tabs in Capture; with more, a selector in the header chooses the camera.
const MAX_CAMERA_TABS = 2

// Distance from the pointer a click looks for a star within, in screen pixels.
const STAR_PICK_RADIUS = 8

// Distance from the pointer a click looks for a streak line within, in screen pixels: about a fingertip, so a tap on a
// phone finds a line one pixel wide; the closest line wins, so a wide reach never picks past a nearer one.
const STREAK_PICK_RADIUS = TAP_SEARCH_DISTANCE

// Distance from the pointer a click looks for an annotation marker within, in screen pixels.
const ANNOTATION_PICK_RADIUS = 8

// Names of the measure modes of the viewer toolbar.
const MODE_LABELS: Readonly<Record<AstrometryMode, string>> = { pan: 'No measure', distance: 'Distance', rectangle: 'Rectangle', circle: 'Circle', marker: 'Marker' }

// Workspace of the shared viewer in a scope: the camera tabs, or the files opened from the server.
export function ImagesWorkspace({ scope }: { readonly scope: ImageScope }) {
	const all = useSnapshot(imagesState)
	const route = useSnapshot(routeState).route
	const activeKey = scopeKey(all, scope)
	// The documents as the scope sees them: only its own, and the one it shows as the active one.
	const state = { documents: all.documents, views: all.views, tools: all.tools, activeKey }
	const documents = all.documents.filter((each) => documentScope(each) === scope)
	const profiles = useSnapshot(profileState)
	const [choosing, setChoosing] = useState(false)
	// Whether camera tabs show their bottom area (frames carousel or a session view); collapsing it keeps the selection.
	const framesShown = cameraFramesShown(activeProfile(profiles).settings)
	// Camera tabs whose viewer draws the central reticle, by document key; a presentation choice of the tab only.
	const [reticles, setReticles] = useState<Readonly<Record<string, boolean>>>({})
	// Document being saved and the format of its file.
	const [saving, setSaving] = useState<{ readonly key: string; readonly format: SaveFormat }>()
	// Context menu of the image shown: the document, the image point, and the client point it opened at.
	const [menu, setMenu] = useState<{ readonly key: string; readonly point: Point; readonly client: Point }>()
	// Why the latest action of the context menu failed.
	const [menuStatus, setMenuStatus] = useState<string>()
	const closeMenu = useCallback(() => setMenu(undefined), [])
	// Measure mode of each document, by document key; Pan when absent. A presentation choice of the tab only.
	const [modes, setModes] = useState<Readonly<Record<string, AstrometryMode>>>({})
	const document = activeDocument(state)
	const view = activeView(state)
	const shown = view && shownRendering(view)
	// Why the viewer shows no image: the document, its camera frame, or its rendering.
	const viewerError = document?.error ?? document?.camera?.error ?? view?.error
	const camera = useCameraOperationContext(document)
	// Tools the document lists, a camera tab only the operations of the role of its camera; a tool it does not list, asked
	// for by a handoff or chosen before the role was assigned, shows Camera Acquisition instead.
	const tools = imageToolsFor(document, camera?.role)
	const tool = shownImageTool(activeTool(state)?.tool ?? 'inspector', tools)
	const definition = IMAGE_TOOL_DEFINITIONS[tool]
	const Panel = definition.panel ?? ImageInspector
	// Whether the overlay of a tool is drawn by the toggle of its panel's header.
	const drawn = (id: ImageToolId) => !!view && toolOverlayShown(view, id)
	const { result: stars } = useStarResult(document?.info?.id)
	const markers = drawn('star-detection') && stars ? stars : undefined
	const { result: streaks } = useStreakResult(document?.info?.id)
	const lines = drawn('streak-detection') && streaks ? streaks : undefined
	const selectedStreak = lines && view?.streaks.selected?.jobId === lines.jobId ? view.streaks.selected.index : undefined
	const plateSolution = usePlateSolution(document?.info?.id, view?.plateSolving.selected)
	const { solution } = plateSolution
	// Solution whose overlays (centre, grid, aids, measurements, and target offset) are drawn.
	const solutionDrawn = drawn('plate-solver') ? solution : undefined
	const { result: annotated } = useAnnotationResult(document?.info?.id)
	const { result: searched } = useAnnotationResult(document?.info?.id, 'solarSystemBodies')
	const localProjection = useMemo(() => annotated && projectAnnotations(annotated), [annotated])
	const minorProjection = useMemo(() => searched && projectAnnotations(searched), [searched])
	// The annotation and the solar-system search are drawn only with the WCS they were computed with, so another
	// solution shown hides them.
	const annotationJobId = annotationPlateSolveJobId(plateSolution)
	const annotationResults = [annotated, searched].filter((result) => result !== undefined && annotationMatchesWcs(result, annotationJobId))
	const localShown = annotated !== undefined && annotationResults.includes(annotated)
	const minorShown = searched !== undefined && annotationResults.includes(searched)
	const annotation = useMemo(() => mergeProjections(localShown ? localProjection : undefined, minorShown ? minorProjection : undefined), [localShown, localProjection, minorShown, minorProjection])
	const annotationDrawn = drawn('annotation') ? annotation : undefined
	const selectedAnnotation = annotationResults.some((result) => result?.jobId === view?.annotation.selected?.jobId) ? view?.annotation.selected?.id : undefined
	const astrometry = imageAstrometrySettings(activeProfile(profiles).settings)
	const centered = solutionDrawn && (view?.plateSolving.overlay || astrometry.orientation === 'center') ? solution : undefined
	const grid = view?.plateSolving.grid ? solutionDrawn : undefined
	const tppaOverlay = useTppaOverlay(document)
	const guide = drawn('tppa') ? tppaOverlay : undefined
	const ipolarOverlay = useIPolarOverlay(document)
	const ipolar = drawn('ipolar') ? ipolarOverlay : undefined
	const centeringOverlay = useTargetCenteringOverlay(document)
	const centering = drawn('target-centering') ? centeringOverlay : undefined
	const darvOverlay = useDarvOverlay(document)
	const trails = drawn('darv') ? darvOverlay : undefined
	const guiding = useGuidingOverlay(document)
	// The guider's overlay; hiding it leaves the star pick, which works on the frame whatever is drawn.
	const guidingDrawn = drawn('guiding') ? guiding : undefined
	// A star is picked only on the session's current frame, and only while the guide output is not held.
	const picking = tool === 'guiding' && guiding && !guiding.session.guideOutputHeld ? guiding.session : undefined
	const mode = (document && modes[document.key]) ?? 'pan'
	const imageInfo = document?.info
	const reticle = !!document?.camera && reticles[document.key] === true
	const starProfiling = tool === 'star-profile'
	const starProfile = starProfiling && drawn('star-profile') ? starProfileOf(view, imageInfo?.id) : undefined
	const profileSettings = starProfileSettings(activeProfile(profiles).settings)
	const overlaysHidden = view?.overlaysHidden === true
	const inspectPixels = useSnapshot(pixelInspection).enabled
	const inspecting = tool === 'inspector'
	const areaTool = useStatisticsAreaTool({ documentKey: document?.key, imageId: imageInfo?.id, image: imageInfo, enabled: inspecting && !!imageInfo && !overlaysHidden && drawn('inspector') })
	const statisticsArea = inspecting && drawn('inspector') && imageInfo && (view?.statistics.area || areaTool) ? imageInfo.id : undefined
	const hasOverlays = [markers, lines, solutionDrawn, annotationDrawn, reticle, guide, ipolar, centering, trails, guidingDrawn, starProfile, statisticsArea].some(Boolean)
	const astrometryTool = useAstrometryTool({
		documentKey: document?.key,
		imageId: document?.info?.id,
		image: document?.info,
		solution,
		astrometry: view?.astrometry,
		mode,
		onModeChange: (next) => document && setModes((current) => ({ ...current, [document.key]: next })),
		enabled: !!solutionDrawn && !picking && !overlaysHidden,
		editable: tool === 'plate-solver',
	})
	// Column of the tabs, the viewer, and the bottom area of a camera tab, which fills the screen on request.
	const viewerRef = useRef<HTMLDivElement>(null)
	const { active: fullscreen, supported: fullscreenSupported, toggle: toggleFullscreen } = useFullscreen(viewerRef)
	const narrow = useMediaQuery(NARROW_SCREEN)
	const panelState = useWorkspacePanel(scope === 'camera' ? 'capture' : 'darkroom')
	const { setOpen: setPanelOpen } = panelState
	const panelRequested = all.panelRequested === true
	const selectingArea = !!areaTool
	// Whether the panel is open as a sheet under the viewer on a narrow screen; the bottom area then folds to its header,
	// so the frame the tool changes stays in sight.
	const sheetOpen = !panelState.docked && panelState.open

	// Opens the panel on the tool just chosen, from the tool bar, a panel, or another page, as a sheet on narrow screens
	// as well as docked.
	useEffect(() => {
		if (!panelRequested) return
		imagesState.panelRequested = false
		setPanelOpen(true)
	}, [panelRequested, setPanelOpen])

	// Gives the viewer to the scope, so the tools and the commands act on the document on screen.
	useEffect(() => {
		showImageScope(imagesState, scope)
	}, [scope, activeKey, all.activeKey])

	const routeCamera = route.workspace === 'capture' ? route.camera : undefined
	const shownCamera = document?.source.kind === 'camera' ? document.source.deviceId : undefined

	// Keeps the route and the camera tab shown together: a route that names a camera with a tab shows that tab; any other
	// takes the camera of the tab shown, so a reload reopens it. While no camera has a tab the route is left as it is.
	useEffect(() => {
		if (scope !== 'camera' || routeState.route.workspace !== 'capture') return
		const named = routeCamera === undefined ? undefined : imagesState.documents.find((each) => each.source.kind === 'camera' && each.source.deviceId === routeCamera)
		if (named) {
			if (named.key !== activeKey) selectImage(imagesState, named.key)
		} else if (shownCamera !== undefined) {
			redirect(routeState, { workspace: 'capture', camera: shownCamera })
		}
	}, [scope, routeCamera, shownCamera, activeKey])

	// Shows a document of the scope; a camera tab also becomes the camera of the route.
	function showDocument(key: string) {
		selectImage(imagesState, key)
		const shown = documentOf(imagesState, key)
		if (scope === 'camera' && shown?.source.kind === 'camera') redirect(routeState, { workspace: 'capture', camera: shown.source.deviceId })
	}

	const operations = useSnapshot(operationsState).operations
	// Tools whose operation runs on the camera of the tab shown.
	const runningTools = useMemo(() => (camera ? runningImageTools(Object.values(operations), camera.camera) : undefined), [operations, camera])
	// With more than two cameras the tab strip gives way to a selector in the header.
	const cameraSelector = scope === 'camera' && documents.length > MAX_CAMERA_TABS
	const toolBar = (
		<>
			{cameraSelector && activeKey !== undefined && <Select options={documents.map((each) => each.key)} value={activeKey} format={(key) => documents.find((each) => each.key === key)?.name ?? key} title="Camera" onChange={showDocument} className="w-48 flex-none max-sm:w-36" />}
			<ToolPicker tools={tools} selected={tool} disabled={!document} running={runningTools} onSelect={pickTool} />
		</>
	)
	const openButton = scope === 'file' ? <IconButton icon="folder" onClick={() => setChoosing(true)} label="Open Image" /> : undefined
	const waiting = document?.camera && !document.info

	// Shows or hides the view of the bottom area. Under an open sheet the area is folded whatever the preference, so showing
	// it closes the panel instead and keeps the preference shown.
	function toggleBottom() {
		if (sheetOpen) {
			setPanelOpen(false)
			if (!framesShown) setCameraFramesShown(profileState, true)
		} else {
			setCameraFramesShown(profileState, !framesShown)
		}
	}

	// Selects a tool of the active document; picking the selected tool opens its panel again.
	function pickTool(id: ImageToolId) {
		if (document) selectImageTool(imagesState, document.key, id)
	}

	const savingDocument = documents.find((d) => d.key === saving?.key)

	return (
		<WorkspaceLayout
			workspace={scope === 'camera' ? 'capture' : 'darkroom'}
			title={scope === 'camera' ? 'Capture' : 'Files'}
			actions={openButton}
			compactActions
			context={toolBar}
			contextFill
			panelState={panelState}
			panel={{
				title: definition.panelTitle,
				aside: definition.overlay && document && view ? <ToolOverlayToggle documentKey={document.key} view={view} tool={tool} /> : undefined,
				content: <Panel key={document?.key} document={document} view={view} camera={camera} onOpen={() => setChoosing(true)} />,
				sheet: true,
			}}
		>
			<div ref={viewerRef} className="flex h-full flex-col bg-base-000">
				{documents.length > 0 && !cameraSelector && <DocumentTabs documents={documents} activeKey={activeKey} onSelect={showDocument} onClose={(key) => closeImage(imagesState, key)} />}
				<div className="relative min-h-0 flex-1">
					<ImageViewer
						view={view?.view ?? FIT_VIEW}
						onViewChange={(next) => document && setImageView(imagesState, document.key, next)}
						image={shown && document?.info ? { url: shown.url, width: document.info.width, height: document.info.height } : undefined}
						loading={document?.status === 'loading' || view?.renderPending || !!document?.camera?.requested}
						error={viewerError && formatSentence(viewerError)}
						toolbar={
							document &&
							view && (
								<ViewerToolbar
									document={document}
									view={view}
									narrow={narrow}
									fullscreen={{ active: fullscreen, supported: fullscreenSupported, toggle: toggleFullscreen }}
									overlays={{ available: hasOverlays, hidden: overlaysHidden }}
									inspectPixels={inspectPixels}
									reticle={reticle}
									onToggleReticle={() => setReticles({ ...reticles, [document.key]: !reticle })}
									measure={solution ? { mode, disabled: !!picking || overlaysHidden || !solutionDrawn, onChange: (next) => setModes((current) => ({ ...current, [document.key]: next })) } : undefined}
									onSaveToServer={(format) => setSaving({ key: document.key, format })}
								/>
							)
						}
						overlays={
							hasOverlays && view && !overlaysHidden
								? (size, overlay, cursor) => (
										<>
											{reticle && <Reticle {...size} />}
											{grid && <WcsGridOverlay solution={grid} image={size} view={overlay} settings={astrometry.grid} />}
											{centered && <WcsOverlay solution={centered} image={size} view={overlay} marker={view.plateSolving.overlay} arrows={astrometry.orientation === 'center'} />}
											{annotationDrawn && <AnnotationOverlay projection={annotationDrawn} view={overlay} state={view.annotation} selected={selectedAnnotation} />}
											{guide && <TppaOverlay geometry={guide.geometry} alignment={guide.alignment} view={overlay} />}
											{ipolar && <IPolarOverlay {...ipolar} view={overlay} />}
											{trails && <DarvOverlay trails={trails} view={overlay} />}
											{guidingDrawn && <GuidingOverlay overlay={guidingDrawn.overlay} view={overlay} />}
											{lines && <StreakOverlay result={lines} view={overlay} labels={view.streaks.labels} selected={selectedStreak} />}
											{markers && <StarOverlay result={markers} view={overlay} acceptedOnly={view.stars.acceptedOnly} selected={view.stars.selected?.jobId === markers.jobId ? view.stars.selected.index : undefined} />}
											{starProfile && <StarProfileOverlay state={starProfile} view={overlay} settings={profileSettings} />}
											{solutionDrawn && document?.info && <MeasurementOverlay solution={solutionDrawn} imageId={document.info.id} image={size} view={overlay} astrometry={view.astrometry} />}
											{solutionDrawn && view.astrometry.plannedFramingId !== undefined && <PlannedFrameOverlay solution={solutionDrawn} image={size} view={overlay} framingId={view.astrometry.plannedFramingId} target={view.astrometry.target} markers={view.astrometry.markers} />}
											{solutionDrawn && view.astrometry.target && <TargetOffsetOverlay solution={solutionDrawn} image={size} view={overlay} target={view.astrometry.target} markers={view.astrometry.markers} />}
											{centering && <TargetOffsetOverlay solution={centering.solution} image={size} view={overlay} target={centering.target} markers={[]} />}
											{statisticsArea && <StatisticsAreaOverlay area={view.statistics.area} imageId={statisticsArea} view={overlay} />}
											{solutionDrawn && <WcsAidsOverlay solution={solutionDrawn} image={size} view={overlay} cursor={cursor} crosshair={astrometry.crosshair} corner={astrometry.orientation === 'corner'} scaleBar={astrometry.scaleBar} />}
										</>
									)
								: undefined
						}
						caption={document?.camera && <CameraSelectionCaption document={document} />}
						status={
							solution || (inspectPixels && imageInfo)
								? (cursor) => (
										<>
											{solution && <WcsCursorStatus solution={solution} cursor={cursor} style={astrometry.coordinates} />}
											{inspectPixels && imageInfo && <PixelCursorStatus imageId={imageInfo.id} image={imageInfo} cursor={cursor} />}
										</>
									)
								: undefined
						}
						interaction={areaTool ?? astrometryTool.interaction}
						onImageContextMenu={
							solution && document && imageInfo
								? (point, client) => {
										if (!pixelAt(imageInfo, point)) return false
										setMenu({ key: document.key, point, client })
										setMenuStatus(undefined)
										return true
									}
								: undefined
						}
						onImageClick={
							picking
								? (point) => void selectGuidingTarget(guidingRuntime, picking, [point.x - 0.5, point.y - 0.5])
								: overlaysHidden || areaTool
									? undefined
									: (astrometryTool.select ??
										(markers && view && document && tool === 'star-detection'
											? (point, overlay) => {
													const index = pickStar(markers, point, STAR_PICK_RADIUS / overlay.scale, view.stars.acceptedOnly)
													selectStar(imagesState, document.key, index === undefined ? undefined : { jobId: markers.jobId, index })
												}
											: starProfiling && drawn('star-profile') && document && imageInfo
												? (point, overlay) => {
														if (!pixelAt(imageInfo, point)) return
														const index = stars && pickStar(stars, point, STAR_PICK_RADIUS / overlay.scale, true)
														const star = index === undefined ? undefined : stars?.stars[index]
														void inspectStar(imagesState, document.key, imageInfo.id, star ? { x: star.x, y: star.y } : { x: point.x - 0.5, y: point.y - 0.5 }, !!star, profileSettings, tapSearchRadius(overlay.scale))
													}
												: lines && document && tool === 'streak-detection'
													? (point, overlay) => {
															const index = pickStreak(lines, point, STREAK_PICK_RADIUS / overlay.scale, selectedStreak)
															selectStreak(imagesState, document.key, index === undefined ? undefined : { jobId: lines.jobId, index })
														}
													: annotationDrawn && view && document && tool === 'annotation'
														? (point, overlay) => {
																const id = pickAnnotation(shownAnnotations(annotationDrawn, view.annotation), point, ANNOTATION_PICK_RADIUS / overlay.scale)
																const owner = id === undefined ? undefined : annotationResults.find((result) => result?.objects.some((object) => object.id === id))
																selectAnnotation(imagesState, document.key, owner && id !== undefined ? { jobId: owner.jobId, id } : undefined)
															}
														: undefined))
						}
						empty={
							waiting ? (
								<EmptyState
									title="No captured image available"
									description="Take a frame with Camera Acquisition: the next frame of this camera appears here."
									action={
										<Button variant="secondary" onClick={() => pickTool('camera-acquisition')}>
											Open Acquisition
										</Button>
									}
								/>
							) : scope === 'file' ? (
								<FilesEmptyState onOpenImage={() => setChoosing(true)} />
							) : (
								<CaptureEmptyState />
							)
						}
					/>
					{selectingArea && (
						<div className="absolute inset-x-0 bottom-9 z-10 flex justify-center px-3">
							<div className="flex max-w-full items-center gap-3 rounded-md border border-line-100 bg-base-200 py-1.5 pr-1.5 pl-3 text-sm leading-5 text-ink-200 shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
								<span className="min-w-0">Drag over the image to choose the area measured.</span>
								<Button variant="secondary" onClick={stopAreaSelection}>
									Cancel
								</Button>
							</div>
						</div>
					)}
				</div>
				{document?.camera && <CameraBottom document={document} expanded={framesShown && !sheetOpen} compact={!panelState.docked} onToggle={toggleBottom} />}
				{/* Inside the column, so the menu stays visible while it fills the screen. */}
				{menu && solution && document?.info && menu.key === document.key && (
					<ImageMenu
						point={menu.point}
						client={menu.client}
						solution={solution}
						image={document.info}
						style={astrometry.coordinates}
						status={menuStatus}
						onStatus={setMenuStatus}
						onClose={closeMenu}
						unavailable={picking ? 'Guiding is picking a guide star.' : overlaysHidden ? 'The overlays are hidden.' : solutionDrawn ? undefined : 'The plate solving overlay is hidden.'}
						onAddMarker={(point) => addMarker(imagesState, document.key, { point, visible: true })}
						onMeasureFrom={astrometryTool.measureFrom}
					/>
				)}
			</div>
			<FileExplorerModal
				open={choosing}
				title="Open Image"
				initialPath={activeProfile(profiles).settings.lastImageDirectory}
				extensions={IMAGE_EXTENSIONS}
				onClose={() => setChoosing(false)}
				onChoose={(path, directory) => {
					setChoosing(false)
					setLastImageDirectory(profileState, directory)
					if (scope === 'file') void openImage(imagesState, path)
					else openInFiles(path)
				}}
			/>
			<SaveImageModal document={savingDocument} format={saving?.format ?? 'fits'} onClose={() => setSaving(undefined)} />
		</WorkspaceLayout>
	)
}

// Props of the choice between the original image and the display settings.
interface OriginalToggleProps {
	// Key of the document.
	readonly documentKey: string
	// View state of the document.
	readonly view: ImageViewState
	// Server description of its image; absent until it has one.
	readonly info?: ImageInfo
}

// Returns whether a view shows the original rendering of its image.
function showsOriginal(view: ImageViewState): boolean {
	return view.display.showOriginal
}

// Show original of the Display menu, with the name of what the original shows while it is on. It is always in its place,
// and disabled, saying why, while the original looks like the applied rendering (differsFromOriginal).
function OriginalToggle({ documentKey, view, info }: OriginalToggleProps) {
	const on = showsOriginal(view)
	const { applied } = view.display
	const offered = on || (!!info && !!applied && differsFromOriginal(info, applied))
	const mosaic = !!info && isMosaic(info)

	return (
		<div className="border-b border-line-100 pb-2">
			<Checkbox label={on && mosaic ? 'Show original (raw CFA mosaic)' : 'Show original'} title={offered ? undefined : 'The display settings leave the image as it is.'} checked={on} disabled={!offered || !view.rendering || view.renderPending} onChange={() => void toggleOriginal(imagesState, documentKey)} />
		</div>
	)
}

// Props of the overlay toggle of a tool's panel.
interface ToolOverlayToggleProps {
	// Key of the document shown.
	readonly documentKey: string
	// View state of the document.
	readonly view: ImageViewState
	// Tool of the panel, one that draws over the image.
	readonly tool: ImageToolId
}

// Toggle beside the close button of a tool's panel that hides the tool's overlay on the document shown, or draws it again
// as it was; the other overlays and the tool's own settings stay as they are.
function ToolOverlayToggle({ documentKey, view, tool }: ToolOverlayToggleProps) {
	const hidden = !toolOverlayShown(view, tool)
	return <IconButton icon={hidden ? 'eyeOff' : 'eye'} label={hidden ? 'Show overlay' : 'Hide overlay'} pressed={hidden} onClick={() => toggleToolOverlay(imagesState, documentKey, tool)} />
}

// Full screen of the viewer column, as useFullscreen reports it.
interface FullscreenControl {
	// Whether the column fills the screen.
	readonly active: boolean
	// Whether the browser can show an element in full screen.
	readonly supported: boolean
	// Enters or leaves full screen.
	readonly toggle: () => void
}

// Measure mode of a document with a plate solution.
interface MeasureControl {
	// Mode chosen.
	readonly mode: AstrometryMode
	// Whether the mode cannot be changed, as while Guiding picks a star or the overlays, or those of Plate Solving, are hidden.
	readonly disabled: boolean
	// Chooses a mode.
	readonly onChange: (mode: AstrometryMode) => void
}

// Props of the toolbar of the viewer.
interface ViewerToolbarProps {
	// Document shown.
	readonly document: ImageDocument
	// View state of the document.
	readonly view: ImageViewState
	// Whether the screen is a phone's, where the toolbar keeps one row and its menus show their icon alone.
	readonly narrow: boolean
	// Full screen of the viewer column.
	readonly fullscreen: FullscreenControl
	// Whether the document has overlays to show, and whether they are hidden.
	readonly overlays: { readonly available: boolean; readonly hidden: boolean }
	// Whether Inspect Pixels is on.
	readonly inspectPixels: boolean
	// Whether the central reticle is drawn, on a camera tab.
	readonly reticle: boolean
	// Shows or hides the reticle.
	readonly onToggleReticle: () => void
	// Measure mode, while the document has a plate solution.
	readonly measure?: MeasureControl
	// Opens the save dialog of the document in a format.
	readonly onSaveToServer: (format: SaveFormat) => void
}

// Controls of the viewer toolbar of a document, after the view controls of the viewer: Full screen, an icon like them,
// then the Display menu, the Overlays menu, Save, and Hold or Latest on a camera tab, each with its word. Every control
// is always in its place (disabled, saying why, when it cannot be used), so no button moves between documents. On a
// phone the same controls keep one row by showing their icon alone.
function ViewerToolbar({ document, view, narrow, fullscreen, overlays, inspectPixels, reticle, onToggleReticle, measure, onSaveToServer }: ViewerToolbarProps) {
	return (
		<>
			<IconButton icon="expand" label={fullscreen.supported ? (fullscreen.active ? 'Exit full screen' : 'Full screen') : 'Full screen (this browser cannot show a page element in full screen)'} pressed={fullscreen.active} disabled={!fullscreen.supported} onClick={fullscreen.toggle} />
			<span className="mx-1 h-5 w-px flex-none bg-line-100" />
			<DisplayToolbar key={document.key} documentKey={document.key} info={document.info} view={view} labelled={!narrow} original={showsOriginal(view)}>
				<OriginalToggle documentKey={document.key} view={view} info={document.info} />
			</DisplayToolbar>
			<OverlaysMenu document={document} labelled={!narrow} overlays={overlays} inspectPixels={inspectPixels} reticle={reticle} onToggleReticle={onToggleReticle} measure={measure} />
			<SaveImagePopover document={document} view={view} onSaveToServer={onSaveToServer} labelled={!narrow} />
			{document.camera && <CameraFrameButton document={document} labelled={!narrow} />}
			{document.camera && <OpenInDarkroomButton document={document} labelled={!narrow} />}
		</>
	)
}

// Props of the Overlays menu of the viewer toolbar.
interface OverlaysMenuProps {
	// Document shown.
	readonly document: ImageDocument
	// Whether the button shows its word beside its icon.
	readonly labelled: boolean
	// Whether the document has overlays to show, and whether they are hidden.
	readonly overlays: { readonly available: boolean; readonly hidden: boolean }
	// Whether Inspect Pixels is on.
	readonly inspectPixels: boolean
	// Whether the central reticle is drawn, on a camera tab.
	readonly reticle: boolean
	// Shows or hides the reticle.
	readonly onToggleReticle: () => void
	// Measure mode, while the document has a plate solution.
	readonly measure?: MeasureControl
}

// Overlays menu of the viewer toolbar: whether what the tools draw over the image is shown, the samples under the pointer
// in the status line, the central reticle of a camera tab, and the measure mode of an image with a plate solution. Its
// button says Hidden while the overlays are hidden, so what is missing from the image is named on the toolbar.
function OverlaysMenu({ document, labelled, overlays, inspectPixels, reticle, onToggleReticle, measure }: OverlaysMenuProps) {
	const [open, setOpen] = useState(false)

	return (
		<Popover icon="layers" label="Overlays" open={open} onOpenChange={setOpen} trigger={labelled ? (shown, toggle) => <ToolbarButton icon="layers" label={overlays.hidden ? 'Overlays hidden' : 'Overlays'} title="Overlays" menu pressed={shown || overlays.hidden} onClick={toggle} /> : undefined}>
			<Checkbox label="Show overlays" title={overlays.available ? undefined : 'Nothing is drawn over the image.'} checked={!overlays.hidden} disabled={!overlays.available} onChange={() => toggleImageOverlays(imagesState, document.key)} />
			<Checkbox label="Inspect pixels" title={document.info ? 'The samples under the pointer, in the status line' : 'No image is shown yet.'} checked={inspectPixels} disabled={!document.info} onChange={(enabled) => (pixelInspection.enabled = enabled)} />
			{document.camera && <Checkbox label="Reticle" checked={reticle} onChange={onToggleReticle} />}
			<div className="border-t border-line-100 pt-2">
				<Select label="Measure" options={ASTROMETRY_MODES} value={measure?.mode ?? 'pan'} format={(option) => MODE_LABELS[option]} disabled={!measure || measure.disabled} title={measure ? undefined : 'Measuring needs a plate solution of the image.'} onChange={(mode) => measure?.onChange(mode)} />
			</div>
		</Popover>
	)
}

// Labels of the selections of a camera tab, as its status line shows them.
const SELECTION_LABELS: Readonly<Record<NonNullable<ImageDocument['camera']>['selection']['kind'], string>> = { latest: 'Latest', saved: 'Saved frame', inspect: 'Held for analysis', liveStack: 'Live stack' }

// Which frame a camera tab shows, in words, leading the viewer's status line: the latest frame (of an earlier server run
// when that is all there is), a saved frame, a frame held for analysis, or a live stack with its frame count; the
// danger tone, with the reason as its tooltip, when the frame could not be shown.
function CameraSelectionCaption({ document }: { readonly document: ImageDocument }) {
	const frames = useSnapshot(captureFramesState)
	const camera = document.camera
	if (!camera || document.source.kind !== 'camera') return null

	const source = frames.sources[frameSourceKey(document.source.connectionId, document.source.deviceId)]
	const restored = camera.selection.kind === 'latest' && source?.latestRestored && !!camera.shown

	return (
		<span title={camera.error && formatSentence(camera.error)} className={camera.error ? 'text-danger' : undefined}>
			{restored ? 'Latest saved' : SELECTION_LABELS[camera.selection.kind]}
			{camera.live && ` · ${formatCount(camera.live.revision)} ${camera.live.revision === 1 ? 'frame' : 'frames'}`}
		</span>
	)
}

// Open in Darkroom of a camera tab: opens the file of the frame shown as a document of the Files tab of Darkroom, where
// it stays open whatever the camera takes next. Disabled, saying why, while the frame shown has no file.
function OpenInDarkroomButton({ document, labelled }: { readonly document: ImageDocument; readonly labelled: boolean }) {
	const { info } = document
	// File the frame shown was read from or saved to; a frame whose write has not ended, or failed, has none yet.
	const file = info?.origin === 'file' ? info.path : info?.origin === 'capture' && document.camera?.shown?.frame.file === 'saved' ? info.path : undefined
	const title = file ? 'Open the file of this frame in Darkroom › Files' : 'Open in Darkroom (the frame shown is not saved to a file)'

	return labelled ? <ToolbarButton icon="images" label="Open in Darkroom" title={title} disabled={!file} onClick={() => file && openInFiles(file)} /> : <IconButton icon="images" label={title} disabled={!file} onClick={() => file && openInFiles(file)} />
}

// Hold while a camera tab follows the latest frame (the only way to keep the frame shown for analysis: no tool or
// analysis holds it), and Latest while it does not, which follows the camera again; with their word where the toolbar
// has room.
function CameraFrameButton({ document, labelled }: { readonly document: ImageDocument; readonly labelled: boolean }) {
	const camera = document.camera
	if (!camera) return null

	const latest = camera.selection.kind === 'latest'
	const icon = latest ? 'pin' : 'skipToEnd'
	const title = latest ? 'Hold for Analysis' : 'Return to Latest'
	const disabled = latest && !camera.shown

	// Holds the frame shown, or follows the latest frame of the camera again.
	function toggle() {
		if (latest) holdCameraFrame(imagesState, document.key)
		else void selectCameraFrame(imagesState, document.key, { kind: 'latest' }, captureFramesState)
	}

	return labelled ? <ToolbarButton icon={icon} label={latest ? 'Hold' : 'Latest'} title={title} disabled={disabled} onClick={toggle} /> : <IconButton icon={icon} label={title} disabled={disabled} onClick={toggle} />
}

// Props of the strip of document tabs.
interface DocumentTabsProps {
	// Open documents in tab order.
	readonly documents: readonly ImageDocument[]
	// Key of the document shown.
	readonly activeKey?: string
	// Shows a document.
	readonly onSelect: (key: string) => void
	// Asks to close a document.
	readonly onClose: (key: string) => void
}

// Returns the tooltip of a document tab: where its file is, or which camera and frame it shows, then why it could not
// be opened, when it could not.
function documentTooltip(document: ImageDocument): string {
	const subject = document.camera ? `Frames of ${document.name}${document.camera.shown ? `, showing frame #${document.camera.shown.frame.generation}` : ''}` : (documentPath(document) ?? document.name)
	return document.status === 'error' && document.error ? `${subject}\n${formatSentence(`Could not open: ${document.error}`)}` : subject
}

// Name of a document as its tab and the list of open documents show it: a camera icon for a camera tab, and an error
// icon, never colour alone, for a document that could not be opened.
function DocumentName({ document }: { readonly document: ImageDocument }) {
	return (
		<>
			{document.camera && <Icon name="camera" badge={document.camera.role === 'CAMERA' ? undefined : roleBadge(document.camera.role)} className="size-4 flex-none" />}
			{document.status === 'error' && <Icon name="error" className="size-4 flex-none text-danger" />}
			<span className="truncate">{document.name}</span>
		</>
	)
}

// Tab strip of the open documents. Arrow keys move between tabs, Delete closes the focused one, and the tab shown is
// scrolled into view. A camera tab has a camera icon and no way to close it. The close button of a tab not shown
// appears on hover with a mouse and always on a touch screen, larger there; when the tabs overflow the strip, a list
// of every open document at its end reaches the ones scrolled away.
function DocumentTabs({ documents, activeKey, onSelect, onClose }: DocumentTabsProps) {
	const stripRef = useRef<HTMLDivElement>(null)
	const [overflowing, setOverflowing] = useState(false)
	const [listOpen, setListOpen] = useState(false)

	// Measured before paint and whenever the strip resizes or the documents change.
	useLayoutEffect(() => {
		const strip = stripRef.current
		if (!strip) return
		const measure = () => setOverflowing(strip.scrollWidth > strip.clientWidth)
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(strip)
		return () => observer.disconnect()
	}, [documents])

	// Again once the list of open documents narrows the strip, which can hide part of the tab shown.
	useEffect(() => {
		stripRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}, [activeKey, overflowing])

	function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
		const index = documents.findIndex((d) => d.key === activeKey)
		const next = moveIndex(index, documents.length, e.key === 'ArrowUp' || e.key === 'ArrowDown' ? '' : e.key)

		if (next !== undefined) {
			e.preventDefault()
			onSelect(documents[next].key)
			stripRef.current?.querySelectorAll<HTMLElement>('[data-tab]')[next]?.focus()
		} else if (e.key === 'Delete' && index >= 0 && isClosable(documents[index])) {
			e.preventDefault()
			onClose(documents[index].key)
		}
	}

	return (
		<div className="flex h-9 flex-none items-end border-b border-line-100 bg-base-100">
			<div ref={stripRef} onKeyDown={handleKeyDown} className="flex min-w-0 flex-1 items-end gap-px overflow-x-auto px-2 scrollbar-none">
				{documents.map((document) => {
					const active = document.key === activeKey
					const closable = isClosable(document)

					return (
						<div key={document.key} data-active={active || undefined} className={cn('group flex h-8 max-w-56 flex-none items-center rounded-t-sm border border-b-0', active ? 'border-line-100 bg-base-000 text-ink-100' : 'border-transparent text-ink-300 hover:bg-base-200 hover:text-ink-100')}>
							<button
								type="button"
								data-tab
								tabIndex={active ? 0 : -1}
								title={documentTooltip(document)}
								onClick={() => onSelect(document.key)}
								onAuxClick={(e) => e.button === 1 && closable && onClose(document.key)}
								className={cn('flex h-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent pl-3 text-xs text-inherit focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', closable ? 'pr-1' : 'pr-3')}
							>
								<DocumentName document={document} />
							</button>
							{closable && (
								<button
									type="button"
									tabIndex={-1}
									title={`Close ${document.name} (Delete)`}
									onClick={() => onClose(document.key)}
									className={cn('mr-1 flex size-5 flex-none cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-ink-300 hover:bg-base-300 hover:text-ink-100', active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}
								>
									<Icon name="close" className="size-3.5" strokeWidth={2} />
								</button>
							)}
						</div>
					)
				})}
			</div>
			{overflowing && (
				<Popover icon="stack" label="Open Documents" open={listOpen} onOpenChange={setListOpen} className="mr-1 self-center [&>button]:size-7">
					<div className="-mx-1 flex max-h-80 flex-col overflow-y-auto">
						{documents.map((document) => (
							<button
								key={document.key}
								type="button"
								title={documentTooltip(document)}
								onClick={() => {
									setListOpen(false)
									onSelect(document.key)
								}}
								className={cn(
									'flex min-w-0 cursor-pointer items-center gap-2 rounded-sm border-0 px-2 py-1.5 text-left text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none',
									document.key === activeKey ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-100 hover:bg-base-300',
								)}
							>
								<DocumentName document={document} />
							</button>
						))}
					</div>
				</Popover>
			)}
		</div>
	)
}
