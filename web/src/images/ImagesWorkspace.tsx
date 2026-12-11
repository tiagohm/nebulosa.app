import type { ImageInfo, SaveFormat } from 'api'
import { cn } from 'cn'
import { Fragment, type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { AnnotationOverlay, shownAnnotations } from '../annotations/AnnotationOverlay'
import { annotationMatchesWcs, annotationPlateSolveJobId } from '../annotations/annotations'
import { mergeProjections, pickAnnotation, projectAnnotations } from '../annotations/geometry'
import { useAnnotationResult } from '../annotations/useAnnotationResult'
import { AUTO_FOCUS_STATE_LABELS, autoFocusRunning, autoFocusRuntime } from '../camera/autofocus'
import { cameraKey } from '../camera/capture'
import { DarvOverlay, useDarvOverlay } from '../camera/DarvOverlay'
import { FocusCurve } from '../camera/FocusCurve'
import { frameMetricsRuntime } from '../camera/framemetrics'
import { FrameMetricsGraph } from '../camera/FrameMetricsGraph'
import { GUIDING_STATE_LABELS, guidingRuntime, selectGuidingTarget } from '../camera/guiding'
import { GuidingGraphs } from '../camera/GuidingGraphs'
import { GuidingOverlay, useGuidingOverlay } from '../camera/GuidingOverlay'
import { IPolarOverlay, useIPolarOverlay } from '../camera/IPolarOverlay'
import { useTargetCenteringOverlay } from '../camera/targetcentering.overlay'
import { TppaOverlay, useTppaOverlay } from '../camera/TppaOverlay'
import { roleBadge } from '../equipment/roles'
import { FileExplorerModal } from '../files/FileExplorerModal'
import { IMAGE_EXTENSIONS } from '../files/files'
import { formatCount, formatFixed, formatSentence, MISSING } from '../format'
import { MOUNT_POINTING_STATE_LABELS, mountPointingRuntime } from '../mountpointing/mountpointing'
import { PointingMapView } from '../mountpointing/PointingMapView'
import { ASTROMETRY_MODES, type AstrometryMode } from '../platesolving/measurement'
import { usePlateSolution } from '../platesolving/usePlateSolution'
import { WcsAidsOverlay } from '../platesolving/WcsAidsOverlay'
import { WcsCursorStatus } from '../platesolving/WcsCursorStatus'
import { WcsGridOverlay } from '../platesolving/WcsGridOverlay'
import { WcsOverlay } from '../platesolving/WcsOverlay'
import { activeProfile, cameraFramesShown, imageAstrometrySettings, profileState, setCameraFramesShown, setLastImageDirectory, starProfileSettings } from '../profile/profile'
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
import { Icon, type IconName } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { moveIndex } from '../ui/navigation'
import { Popover } from '../ui/Popover'
import { Select } from '../ui/Select'
import { ImageViewer } from '../viewer/ImageViewer'
import { Reticle } from '../viewer/Reticle'
import { FIT_VIEW, pixelAt, type Point } from '../viewer/transform'
import { useFullscreen } from '../viewer/useFullscreen'
import { useAstrometryTool } from './astrometryTool'
import { BOTTOM_VIEWS, type BottomView, cameraBottomViews, chooseBottomView, followAutoFocus } from './bottomview'
import { useCameraOperationContext } from './cameracontext'
import { holdCameraFrame, selectCameraFrame } from './cameratabs'
import { captureFramesState, frameSourceKey } from './captureframes'
import { CaptureFramesCarousel } from './CaptureFramesCarousel'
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
	documentPath,
	type ImageDocument,
	type ImageViewState,
	imagesState,
	isClosable,
	isMosaic,
	openImage,
	selectAnnotation,
	selectImage,
	selectImageTool,
	selectStar,
	selectStreak,
	setImageView,
	shownRendering,
	toggleImageOverlays,
	toggleToolOverlay,
	toolOverlayShown,
	toggleOriginal,
} from './images'
import { ImageToolBar } from './ImageToolBar'
import { MeasurementOverlay } from './MeasurementOverlay'
import { PixelCursorStatus } from './PixelCursorStatus'
import { pixelInspection } from './pixeltiles'
import { PlannedFrameOverlay } from './PlannedFrameOverlay'
import { SaveImageModal } from './SaveImageModal'
import { SaveImagePopover } from './SaveImagePopover'
import { stopAreaSelection, useStatisticsAreaTool } from './statisticsArea'
import { StatisticsAreaOverlay } from './StatisticsAreaOverlay'
import { TargetOffsetOverlay } from './TargetOffsetOverlay'
import { IMAGE_TOOL_DEFINITIONS, type ImageToolId, imageToolsFor } from './tools'

// Images workspace: a permanent camera tab for each connected camera of the watched connection, showing the frames
// its camera takes, then FITS and XISF images opened from the server, one closable tab each, shown in the shared
// viewer, with the contextual tool each document selected (the Image Inspector at first) in the contextual panel, a
// sheet under the viewer on narrow screens whatever the tool. That sheet and the bottom area of a camera tab share the
// room under the viewer: while the sheet is open the bottom area folds to its header, and showing a view from that
// header closes the panel, so one of them at a time sits under the frame and the frame stays in sight. It works without any connection or equipment; only the camera operations of a
// camera tab command its camera, and the
// toolbar of a camera tab shows the state of its capture whatever tool is selected, and its bottom area the Focus
// Curve of its Auto Focus or the graph of its guiding on request; while Guiding is the tool, a click on the session's
// current guide frame selects the star nearest it. Documents, with their own zoom,
// pan, display settings, and tool, stay open while the tab lives, across document and workspace switches; a camera
// tab follows the latest frame of its camera until a saved frame is selected or Hold for analysis
// holds the frame shown, and Return to Latest follows it again.
// The viewer toolbar fills the screen with the tabs, the viewer, and the bottom area (Full screen), switches a document
// between its adjusted rendering and its original one while they differ, and holds its display
// controls (DisplayToolbar), whose popups close when another document is shown, and its Save control
// (SaveImagePopover), which downloads a copy of any document or writes one to a server file chosen in the file
// explorer (SaveImageModal). The star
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

// Distance from the pointer a click looks for a star within, in screen pixels.
const STAR_PICK_RADIUS = 8

// Distance from the pointer a click looks for a streak line within, in screen pixels: about a fingertip, so a tap on a
// phone finds a line one pixel wide; the closest line wins, so a wide reach never picks past a nearer one.
const STREAK_PICK_RADIUS = TAP_SEARCH_DISTANCE

// Distance from the pointer a click looks for an annotation marker within, in screen pixels.
const ANNOTATION_PICK_RADIUS = 8

// Names of the measure modes of the viewer toolbar.
const MODE_LABELS: Readonly<Record<AstrometryMode, string>> = { pan: 'No measure', distance: 'Distance', rectangle: 'Rectangle', circle: 'Circle', marker: 'Marker' }

// Images workspace.
export function ImagesWorkspace() {
	const state = useSnapshot(imagesState)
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
	const tool = activeTool(state)?.tool ?? 'inspector'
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
	const camera = useCameraOperationContext(document)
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
	const panelState = useWorkspacePanel('images')
	const { setOpen: setPanelOpen } = panelState
	const panelRequested = state.panelRequested === true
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

	const toolBar = <ImageToolBar tools={imageToolsFor(document)} selected={tool} disabled={!document} onSelect={pickTool} />
	const openButton = <IconButton icon="folder" onClick={() => setChoosing(true)} label="Open Image" />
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

	const savingDocument = state.documents.find((d) => d.key === saving?.key)

	return (
		<WorkspaceLayout
			workspace="images"
			title="Images"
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
				{state.documents.length > 0 && <DocumentTabs documents={state.documents} activeKey={state.activeKey} onClose={(key) => closeImage(imagesState, key)} />}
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
							) : (
								<EmptyState
									title="No image open"
									description="Open a FITS or XISF image from the server, or connect a camera to follow its frames."
									action={
										<Button variant="secondary" onClick={() => setChoosing(true)}>
											Open Image
										</Button>
									}
								/>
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
					void openImage(imagesState, path)
				}}
			/>
			<SaveImageModal document={savingDocument} format={saving?.format ?? 'fits'} onClose={() => setSaving(undefined)} />
		</WorkspaceLayout>
	)
}

// Props of the toggle between the original image and the display settings.
interface OriginalToggleProps {
	// Key of the document.
	readonly documentKey: string
	// View state of the document.
	readonly view: ImageViewState
	// Server description of its image; absent until it has one.
	readonly info?: ImageInfo
}

// Show Original toggle of the viewer toolbar, with the name of what the original shows while it is on. It is always in
// its place, and disabled, saying why, while the original looks like the applied rendering (differsFromOriginal).
function OriginalToggle({ documentKey, view, info }: OriginalToggleProps) {
	const on = view.display.showOriginal
	const { applied } = view.display
	const offered = on || (!!info && !!applied && differsFromOriginal(info, applied))
	const mosaic = !!info && isMosaic(info)
	const label = on ? 'Show adjusted' : offered ? 'Show original' : 'Show original (the display settings leave the image as it is)'

	return (
		<>
			<IconButton icon="original" label={label} pressed={on} disabled={!offered || !view.rendering || view.renderPending} onClick={() => void toggleOriginal(imagesState, documentKey)} />
			{on && <span className="px-1 text-xs text-ink-200 max-sm:hidden">{mosaic ? 'Raw CFA / Mosaic' : 'Original'}</span>}
		</>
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
	// Whether the screen is a phone's, where the toolbar keeps one row.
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

// Controls of the viewer toolbar of a document, after the zoom controls of the viewer: the view toggles, the display
// controls, Save, the measure mode, and the frame controls of a camera tab. On a phone they keep one row: the display
// controls are one Display popup, and Full Screen, Inspect Pixels, the reticle, and the measure mode a More menu.
function ViewerToolbar({ document, view, narrow, fullscreen, overlays, inspectPixels, reticle, onToggleReticle, measure, onSaveToServer }: ViewerToolbarProps) {
	const fullscreenToggle: MenuToggle = {
		icon: 'expand',
		label: fullscreen.active ? 'Exit full screen' : 'Full screen',
		title: fullscreen.supported ? undefined : 'Full screen (this browser cannot show a page element in full screen)',
		pressed: fullscreen.active,
		disabled: !fullscreen.supported,
		onSelect: fullscreen.toggle,
	}
	const pixelsToggle: MenuToggle = {
		icon: 'pixelInspect',
		label: inspectPixels ? 'Stop inspecting pixels' : 'Inspect pixels',
		title: inspectPixels ? undefined : document.info ? 'Inspect pixels: the samples under the pointer in the status line' : 'Inspect pixels (no image is shown yet)',
		pressed: inspectPixels,
		disabled: !document.info,
		onSelect: () => (pixelInspection.enabled = !inspectPixels),
	}
	const reticleToggle: MenuToggle = { icon: 'reticle', label: reticle ? 'Hide reticle' : 'Show reticle', pressed: reticle, onSelect: onToggleReticle }
	const overlaysButton = <IconButton icon="layers" label={overlays.hidden ? 'Show overlays' : overlays.available ? 'Hide overlays' : 'Hide overlays (nothing is drawn over the image)'} pressed={overlays.hidden} disabled={!overlays.available} onClick={() => toggleImageOverlays(imagesState, document.key)} />
	const saveButton = <SaveImagePopover document={document} view={view} onSaveToServer={onSaveToServer} />
	const measureSelect = (
		<Select
			label={narrow ? 'Measure' : undefined}
			options={ASTROMETRY_MODES}
			value={measure?.mode ?? 'pan'}
			format={(option) => MODE_LABELS[option]}
			disabled={!measure || measure.disabled}
			title={measure ? undefined : 'Measuring needs a plate solution of the image.'}
			onChange={(mode) => measure?.onChange(mode)}
			className={narrow ? undefined : 'w-36 flex-none'}
		/>
	)

	if (narrow) {
		return (
			<>
				<OriginalToggle documentKey={document.key} view={view} info={document.info} />
				{overlaysButton}
				<DisplayToolbar key={document.key} documentKey={document.key} info={document.info} view={view} compact />
				{saveButton}
				{document.camera && <CameraFrameButton document={document} />}
				<MoreMenu items={document.camera ? [fullscreenToggle, pixelsToggle, reticleToggle] : [fullscreenToggle, pixelsToggle]}>{measureSelect}</MoreMenu>
			</>
		)
	}

	// Groups in a fixed order, each control always in its place (disabled, saying why, when it cannot be used), so no
	// button moves between documents; only a camera tab adds its frame controls, at the end.
	const groups = [
		<>
			<ToggleButton toggle={fullscreenToggle} />
			<OriginalToggle documentKey={document.key} view={view} info={document.info} />
			{overlaysButton}
			<ToggleButton toggle={pixelsToggle} />
		</>,
		<DisplayToolbar key={document.key} documentKey={document.key} info={document.info} view={view} />,
		saveButton,
		measureSelect,
	]

	if (document.camera) {
		groups.push(
			<>
				<CameraFrameButton document={document} />
				<ToggleButton toggle={reticleToggle} />
			</>,
		)
	}

	return groups.map((group, index) => (
		<Fragment key={index}>
			{index > 0 && <span className="mx-1 h-5 w-px flex-none bg-line-100" />}
			{group}
		</Fragment>
	))
}

// Toggle of the viewer toolbar, an icon button on a wide screen and a row of the More menu on a phone.
interface MenuToggle {
	// Icon of the toggle.
	readonly icon: IconName
	// Name of its action in its current state, the row's text and the button's tooltip.
	readonly label: string
	// Longer tooltip, when the label alone does not say what the toggle does.
	readonly title?: string
	// Whether it is on.
	readonly pressed: boolean
	// Whether it cannot be used.
	readonly disabled?: boolean
	// Turns it on or off.
	readonly onSelect: () => void
}

// Icon button of a toggle of the viewer toolbar.
function ToggleButton({ toggle }: { readonly toggle: MenuToggle }) {
	return <IconButton icon={toggle.icon} label={toggle.title ?? toggle.label} pressed={toggle.pressed} disabled={toggle.disabled} onClick={toggle.onSelect} />
}

// Props of the menu of the viewer toolbar that holds what does not fit.
interface MoreMenuProps {
	// Toggles of the menu, in display order.
	readonly items: readonly MenuToggle[]
	// Controls under the toggles, such as the measure mode.
	readonly children?: ReactNode
}

// More menu of the viewer toolbar on a phone: a row for each toggle, the one on in the selection colour, which closes
// the menu when chosen, then the other controls.
function MoreMenu({ items, children }: MoreMenuProps) {
	const [open, setOpen] = useState(false)

	return (
		<Popover icon="more" label="More" open={open} onOpenChange={setOpen}>
			<div className="-mx-1 flex flex-col">
				{items.map((item) => (
					<button
						key={item.icon}
						type="button"
						title={item.title}
						disabled={item.disabled}
						onClick={() => {
							setOpen(false)
							item.onSelect()
						}}
						className={cn(
							'flex cursor-pointer items-center gap-2.5 rounded-sm border-0 px-2 py-1.5 text-left font-mono text-sm whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-300 motion-reduce:transition-none',
							item.pressed ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-100 hover:bg-base-300',
						)}
					>
						<Icon name={item.icon} className={item.pressed ? undefined : 'text-ink-200'} />
						{item.label}
					</button>
				))}
			</div>
			{children && <div className="border-t border-line-100 pt-2">{children}</div>}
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

// Hold for Analysis while a camera tab follows the latest frame (the only way to keep the frame shown: no tool or
// analysis holds it), and Return to Latest while it does not.
function CameraFrameButton({ document }: { readonly document: ImageDocument }) {
	const camera = document.camera
	if (!camera) return null

	return camera.selection.kind === 'latest' ? (
		<IconButton icon="pin" label="Hold for Analysis" disabled={!camera.shown} onClick={() => holdCameraFrame(imagesState, document.key)} />
	) : (
		<IconButton icon="skipToEnd" label="Return to Latest" onClick={() => void selectCameraFrame(imagesState, document.key, { kind: 'latest' }, captureFramesState)} />
	)
}

// Label of each view of the bottom area.
const BOTTOM_VIEW_LABELS: Readonly<Record<BottomView, string>> = { frames: 'Captured Frames', metrics: 'Frame Metrics', curve: 'Focus Curve', guiding: 'Guiding Graph', pointing: 'Pointing Map' }

// Short label of each view of the bottom area, so every view fits the header of a phone beside the state.
const BOTTOM_VIEW_SHORT_LABELS: Readonly<Record<BottomView, string>> = { frames: 'Frames', metrics: 'Metrics', curve: 'Curve', guiding: 'Guiding', pointing: 'Pointing' }

// Props of the bottom area of a camera tab.
interface CameraBottomProps {
	// Camera tab.
	readonly document: ImageDocument
	// Whether the view is shown under its header; the header stays when it is not.
	readonly expanded: boolean
	// Whether the area shares a narrow screen with the panel's sheet: the header names the views shortly, and the area
	// takes at most half the column, scrolling what is taller, so the frame always keeps the other half.
	readonly compact: boolean
	// Shows or hides the view.
	readonly onToggle: () => void
}

// Bottom area of a camera tab: a header that collapses it, then the capture frames carousel, the Frame Metrics graph once
// its camera has measured frames, or, once its camera has an Auto Focus, a guiding, or a mount pointing session, the Focus
// Curve, the guiding graph, or the Pointing Map of that session, chosen in the header. The header stays while the area is collapsed, so the choice and the way back are always
// in sight; choosing a view expands the area. The views belong to the session, never to the frame selected, so they keep
// updating whatever frame or tool is shown; choosing a view never changes the selection. A view whose session is gone
// shows the carousel. The view is kept per camera tab (bottomview.ts), and a new Auto Focus session of the camera shows
// its Focus Curve once.
function CameraBottom({ document, expanded, compact, onToggle }: CameraBottomProps) {
	const autoFocus = useSnapshot(autoFocusRuntime)
	const bottom = useSnapshot(cameraBottomViews)
	const guidingState = useSnapshot(guidingRuntime)
	const mountPointing = useSnapshot(mountPointingRuntime)
	const frames = useSnapshot(captureFramesState)
	const frameMetrics = useSnapshot(frameMetricsRuntime)
	const source = document.source.kind === 'camera' ? document.source : undefined
	const key = source ? cameraKey(source.connectionId, source.deviceId) : undefined
	const session = key ? autoFocus.sessions[key] : undefined
	const following = session && autoFocusRunning(session) ? session.sessionId : undefined

	useEffect(() => {
		if (following) followAutoFocus(cameraBottomViews, document.key, following)
	}, [document.key, following])

	if (!key || !source) return null

	const guiding = guidingState.sessions[key]
	const pointing = mountPointing.sessions[key]
	const metrics = frameMetrics.cameras[key]
	const measured = metrics && metrics.samples.length > 0 ? metrics : undefined
	const latest = measured?.samples.at(-1)?.metrics
	const available = BOTTOM_VIEWS.filter((option) => option === 'frames' || (option === 'metrics' && measured) || (option === 'curve' && session) || (option === 'guiding' && guiding) || (option === 'pointing' && pointing))
	const chosen = bottom.views[document.key] ?? 'frames'
	const view = available.includes(chosen) ? chosen : 'frames'
	const frameKey = frameSourceKey(source.connectionId, source.deviceId)
	const savedCount = frames.sources[frameKey]?.count ?? frames.frames[frameKey]?.length
	const state =
		view === 'frames'
			? `${savedCount === undefined ? MISSING : formatCount(savedCount)} saved`
			: view === 'metrics' && latest
				? `${formatCount(latest.stars)} stars · HFD ${formatFixed(latest.hfd, 2)}`
				: view === 'pointing' && pointing
					? MOUNT_POINTING_STATE_LABELS[pointing.state]
					: view === 'guiding' && guiding
						? guiding.active
							? GUIDING_STATE_LABELS[guiding.state]
							: 'Stopped'
						: session && AUTO_FOCUS_STATE_LABELS[session.state]
	const labels = compact ? BOTTOM_VIEW_SHORT_LABELS : BOTTOM_VIEW_LABELS

	// Shows a view, expanding the area when it is collapsed.
	function onView(next: BottomView) {
		chooseBottomView(cameraBottomViews, document.key, next)
		if (!expanded) onToggle()
	}

	// Moves the choice of view, and the focus with it, by the arrow keys, Home, and End: the switch is one Tab stop.
	function handleViewKey(e: KeyboardEvent<HTMLSpanElement>) {
		const next = moveIndex(available.indexOf(view), available.length, e.key === 'ArrowUp' || e.key === 'ArrowDown' ? '' : e.key)
		if (next === undefined) return
		e.preventDefault()
		onView(available[next])
		e.currentTarget.querySelectorAll<HTMLElement>('[data-view]')[next]?.focus()
	}

	return (
		<div className={cn('flex flex-none flex-col border-t border-line-100 bg-base-100', compact && 'max-h-1/2')}>
			<div className={cn('flex min-h-8 flex-none items-center pr-3 pl-1 font-mono text-xs tracking-wide text-ink-300 uppercase', compact ? 'gap-2' : 'gap-3')}>
				<button
					type="button"
					title={`${expanded ? 'Hide' : 'Show'} ${BOTTOM_VIEW_LABELS[view]}`}
					onClick={onToggle}
					className="flex size-7 flex-none cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-ink-300 transition-colors duration-150 hover:bg-base-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
				>
					<Icon name="stepForward" className={cn('size-3.5 transition-transform duration-150 motion-reduce:transition-none', expanded && 'rotate-90')} />
				</button>
				{available.length === 1 ? (
					<span>{labels.frames}</span>
				) : (
					<span onKeyDown={handleViewKey} className={cn('flex min-w-0 overflow-x-auto scrollbar-none', compact ? 'gap-1' : 'gap-3')}>
						{available.map((option) => (
							<button
								key={option}
								type="button"
								data-view
								tabIndex={option === view ? 0 : -1}
								onClick={() => onView(option)}
								title={compact ? BOTTOM_VIEW_LABELS[option] : undefined}
								className={cn(
									'flex-none cursor-pointer border-0 bg-transparent font-mono text-xs tracking-wide whitespace-nowrap uppercase focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
									compact ? 'px-1.5 py-2 focus-visible:-outline-offset-2' : 'p-0',
									option === view ? 'text-accent' : 'text-ink-300 hover:text-ink-100',
								)}
							>
								{labels[option]}
							</button>
						))}
					</span>
				)}
				<span className="ml-auto flex-none">{state}</span>
			</div>
			{expanded &&
				(view === 'frames' ? (
					<CaptureFramesCarousel document={document} />
				) : (
					<div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2">
						{view === 'metrics' && measured ? (
							<FrameMetricsGraph samples={measured.samples} counters={measured.counters} />
						) : view === 'pointing' && pointing ? (
							<PointingMapView session={pointing} />
						) : view === 'guiding' && guiding ? (
							<GuidingGraphs session={guiding} telemetry={guidingState.telemetry[guiding.sessionId]} events={guidingState.events[guiding.sessionId]} />
						) : (
							session && <FocusCurve summary={session} session={autoFocus.details[session.sessionId]} />
						)}
					</div>
				))}
		</div>
	)
}

// Props of the strip of document tabs.
interface DocumentTabsProps {
	// Open documents in tab order.
	readonly documents: readonly ImageDocument[]
	// Key of the document shown.
	readonly activeKey?: string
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
function DocumentTabs({ documents, activeKey, onClose }: DocumentTabsProps) {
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
			selectImage(imagesState, documents[next].key)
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
								onClick={() => selectImage(imagesState, document.key)}
								onAuxClick={(e) => e.button === 1 && closable && onClose(document.key)}
								className={cn('flex h-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent pl-3 font-mono text-xs text-inherit focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', closable ? 'pr-1' : 'pr-3')}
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
									selectImage(imagesState, document.key)
								}}
								className={cn(
									'flex min-w-0 cursor-pointer items-center gap-2 rounded-sm border-0 px-2 py-1.5 text-left font-mono text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none',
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
