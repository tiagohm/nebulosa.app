import type { ServerEvent } from 'api'
import { StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { subscribe as subscribeState } from 'valtio'
import { setAnalysisImagesInUse } from './analysis'
import { annotationsState, handleAnnotationsEvent, refreshAnnotations } from './annotations/annotations'
import { App } from './App'
import { calibrationLibraryRuntime, calibrationLibraryView, calibrationLibraryViewEntry, handleCalibrationLibraryEvent, refreshCalibrationLibrary } from './calibrationlibrary/calibrationlibrary'
import { autoFocusRuntime, handleAutoFocusEvent, refreshAutoFocus } from './camera/autofocus'
import { autoFocusHistoryState, handleAutoFocusHistoryEvent, refreshAutoFocusHistory } from './camera/autofocushistory'
import { captureRuntime, handleCaptureEvent, refreshCaptures } from './camera/capture'
import { darkLibraryWizardRuntime, handleDarkLibraryWizardEvent, refreshDarkLibraryWizard } from './camera/darklibrarywizard'
import { darvRuntime, handleDarvEvent, refreshDarv } from './camera/darv'
import { flatWizardRuntime, handleFlatWizardEvent, refreshFlatWizard } from './camera/flatwizard'
import { focusOffsetCalibrationRuntime, handleFocusOffsetCalibrationEvent, refreshFocusOffsetCalibration } from './camera/focusoffsetcalibration'
import { frameMetricsRuntime, handleFrameMetricsEvent, refreshFrameMetrics } from './camera/framemetrics'
import { guidingRuntime, handleGuidingEvent, refreshGuiding } from './camera/guiding'
import { handleIPolarEvent, ipolarRuntime, refreshIPolar } from './camera/ipolar'
import { handleLiveStackingEvent, liveStackingRuntime, refreshLiveStacking } from './camera/livestacking'
import { handleMatchedFlatsEvent, matchedFlatsState, refreshMatchedFlats } from './camera/matchedflats'
import { handleNudgeEvent, nudgeRuntime, refreshNudges } from './camera/nudge'
import { handleSensorCharacterizationEvent, refreshSensorCharacterization, sensorCharacterizationRuntime } from './camera/sensorcharacterization'
import { handleTargetCenteringEvent, refreshTargetCentering, targetCenteringRuntime } from './camera/targetcentering'
import { handleTppaEvent, refreshTppa, tppaRuntime } from './camera/tppa'
import { handleTrainedFlatEvent, refreshTrainedFlats, trainedFlatState } from './camera/trainedflats'
import { campaignsState, handleCampaignEvent, refreshCampaigns } from './campaigns/campaigns'
import { connectionState, handleConnectionEvent, refreshServers } from './connection/connection'
import { controlRuntime, handleControlEvent, refreshStates } from './equipment-control/control'
import { domeMotionRuntime, handleDomeMotionEvent, refreshDomeMotions } from './equipment-control/domeMotion'
import { domeSlavingState, handleDomeSlavingEvent, refreshDomeSlaving } from './equipment-control/domeslaving'
import { focusCompensationState, handleFocusCompensationEvent, refreshFocusCompensation } from './equipment-control/focuscompensation'
import { focuserBacklashRuntime, handleFocuserBacklashEvent, refreshFocuserBacklash } from './equipment-control/focuserBacklash'
import { handleIndiDirectoryEvent, indiDirectory, refreshIndiDirectory } from './equipment-control/indi/directory'
import { deviceState, handleDeviceEvent, refreshDevices } from './equipment/equipment'
import { equipmentOf, handleInventoryEvent, inventoryState, refreshInventory } from './equipment/inventory'
import { CAMERA_ROLES } from './equipment/roles'
import { onClose, onOpen, subscribe } from './events'
import { framingsState, handleFramingEvent, refreshFramings } from './framing/framings'
import { invalidateFrameColors } from './framing/palette'
import { cameraBottomViews, cameraBottomViewsEntry } from './images/bottomview'
import { type CameraTabSource, followLiveStacks, handleCapturedFrame, reconcileCameraTabs, reconcileCapturedFrames, releaseLeasesOnHide } from './images/cameratabs'
import { captureFramesState, handleCaptureFramesEvent, refreshCaptureFrames } from './images/captureframes'
import { imagesState } from './images/images'
import { openImagesEntry, reclaimOpenImages } from './images/openimages'
import { pixelInspection } from './images/pixeltiles'
import { handleStatisticsEvent, refreshStatistics, statisticsState } from './images/statistics'
import { siteState, watchActiveSiteZone } from './location/site'
import { handleMountPointingEvent, mountPointingRuntime, refreshMountPointing } from './mountpointing/mountpointing'
import { handleNotificationEvent, notificationsState, refreshNotifications, setServerLink } from './notifications/notifications'
import { handleOperationEvent, operationsState, refreshOperations } from './operations'
import { handlePlateSolvingEvent, plateSolvingState, refreshPlateSolving } from './platesolving/platesolving'
import { activeProfile, activeSetup, profileState } from './profile/profile'
import { WorkspaceSync, workspaceSyncState } from './profile/sync'
import { activeImageEntry, cameraToolsEntry, centeringTargetsEntry, keepViewEntries, pixelInspectionEntry, sectionsEntry, ViewPersistence } from './profile/view'
import { WorkspaceGate } from './profile/WorkspaceGate'
import { handleSatelliteEvent, refreshSatelliteCatalog, satelliteCatalogState } from './satellites/satellites'
import { handleSequencerEvent, refreshSequencer, sequencerState } from './sequencer/sequencer'
import { externalToolsState, handleExternalToolEvent, refreshExternalTools } from './settings/externaltools'
import { handleOnlineServiceEvent, onlineServicesState, refreshOnlineServices } from './settings/onlineservices'
import { handleQuadIndexEvent, quadIndexesState, refreshQuadIndexes } from './settings/quadindexes'
import { collapsibleSections } from './shell/collapsible'
import { commandPalette, commandPaletteEntry } from './shell/commands'
import { nightMode, nightModeEntry, watchNightMode } from './shell/nightmode'
import { railEntry, railState } from './shell/rail'
import { routeState, watchHistory } from './shell/route'
import { screenWakeLock, screenWakeLockEntry, watchScreenWakeLock } from './shell/wakelock'
import { invalidateSkyMapPalette } from './sky/palette'
import { applySkyTheme } from './sky/planetarium'
import { handleStarsEvent, refreshStars, starsState } from './stars/stars'
import { handleStreaksEvent, refreshStreaks, streaksState } from './streaks/streaks'
import { framingPreviewEntry, framingPreviewState } from './tools/framing/framing'
import { handleImageStackingEvent, imageStackingRuntime, refreshImageStacking } from './tools/imagestacking/projects'
import { handleJupiterGrsEvent, jupiterGrsState, refreshJupiterGrs } from './tools/jupiter/jupiter'
import { handleMeridianFlipEvent, meridianFlipState, meridianFlipView, meridianFlipViewEntry, refreshMeridianFlip } from './tools/meridianflip/meridianflip'
import { handleMeridianFlipExecutorEvent, meridianFlipExecutorState, refreshMeridianFlipExecutor } from './tools/meridianflip/meridianflipexecutor'
import { handleMeteorShowersEvent, meteorShowerSourcesState, refreshMeteorShowerSources } from './tools/meteorshowers/meteorshowers.sources'
import { handleMountRemoteControlEvent, mountRemoteControlState, refreshMountRemoteControl } from './tools/mountremotecontrol/listeners'
import { handleObservatoryCameraEvent, observatoryCamerasState, observatoryCamerasView, observatoryCamerasViewEntry, refreshObservatoryCameras } from './tools/observatorycameras/observatorycameras'
import { watchPictureInPicture } from './tools/observatorycameras/pictureinpicture'
import { handlePlayerEvent, watchPlayers } from './tools/observatorycameras/player'
import { handleObservingPlanEvent, observingPlansState, refreshObservingPlans } from './tools/observingplanner/observingplanner'
import { planetPlannerView, planetPlannerViewEntry } from './tools/planets/planets'
import { handleSafetyEvent, refreshSafety, safetyState } from './tools/safety/safety'
import { handleSpiceKernelEvent, refreshSpiceKernels, spiceKernelsState } from './tools/spicekernels/spicekernels'

// Entry point of the browser bundle: restores the URL route, reads the workspace (saved connections and profiles) from
// the server, which the shell waits for, writes back what the tab changes in it, keeps the view state of the tab in
// browser storage (profile/view.ts), and keeps the server state current through the event socket. Under HMR the module
// re-runs on every update: the React root is reused and the previous run's subscriptions are released.

// Synchronization of the saved connections and the profiles of the tab with the server (newWorkspaceSync).
const workspace: WorkspaceSync = (import.meta.hot.data.workspace = newWorkspaceSync(import.meta.hot.data.workspace))

// Returns the synchronization of the previous HMR run while it still syncs the same stores, or a new one, which starts
// unloaded: a new one knows nothing the server confirmed, so with the workspace still loaded it would take the whole tab
// as changed and write it back, refused as conflicts.
function newWorkspaceSync(kept: unknown) {
	if (kept instanceof WorkspaceSync && kept.connections === connectionState && kept.profiles === profileState) return kept
	workspaceSyncState.loaded = false
	return new WorkspaceSync(connectionState, profileState)
}

// Gives the viewer workspace a camera tab for each connected camera of the watched connections, named after its equipment
// (its driver name while it resolves to none) and ordered by the role it fills in the equipment setup of the active
// profile (none before the workspace is read), and removes the tabs of the others.
function syncCameraTabs() {
	const profile = profileState.profiles.length > 0 ? activeProfile(profileState) : undefined
	const setup = profile ? activeSetup(profile) : {}
	const roleOf = (connectionId: string, equipmentId: string | undefined) => (deviceState.watched.includes(connectionId) && equipmentId !== undefined ? CAMERA_ROLES.find((role) => setup[role]?.equipmentId === equipmentId) : undefined)

	const cameras = deviceState.devices.filter((device) => device.type === 'camera' && device.connected).map(({ connectionId, id, name, equipmentId }): CameraTabSource => ({ connectionId, id, name: equipmentOf(inventoryState.equipment, equipmentId)?.name ?? name, role: roleOf(connectionId, equipmentId) }))

	reconcileCameraTabs(imagesState, cameras, captureFramesState)
}

syncCameraTabs()

// How a store mirrors server state: handle applies every server event, in the order of SERVER_STORES, and refresh
// fetches its snapshot again on every socket (re)open, since it may have changed while the socket was closed.
interface ServerStore {
	// Applies a server event; the store ignores the events of others.
	readonly handle: (event: ServerEvent) => void
	// Fetches the store's snapshot again; absent for a store fed by events only.
	readonly refresh?: () => Promise<unknown>
}

// Stores mirroring server state. A refresh of the captured frames then reconciles the leases of the frames the camera
// tabs of Capture show and shows their selections again.
const SERVER_STORES: readonly ServerStore[] = [
	{ handle: (event) => workspace.handle(event), refresh: () => workspace.refresh() },
	{ handle: (event) => handleConnectionEvent(connectionState, event), refresh: () => refreshServers(connectionState) },
	{ handle: (event) => handleDeviceEvent(deviceState, event), refresh: () => refreshDevices(deviceState) },
	{ handle: (event) => handleInventoryEvent(inventoryState, event), refresh: () => refreshInventory(inventoryState) },
	{ handle: (event) => handleIndiDirectoryEvent(indiDirectory, event), refresh: () => refreshIndiDirectory(indiDirectory) },
	{ handle: (event) => handleControlEvent(controlRuntime, event), refresh: () => refreshStates(controlRuntime) },
	{ handle: (event) => handleDomeMotionEvent(domeMotionRuntime, event), refresh: () => refreshDomeMotions(domeMotionRuntime) },
	{ handle: (event) => handleFocuserBacklashEvent(focuserBacklashRuntime, event), refresh: () => refreshFocuserBacklash(focuserBacklashRuntime) },
	{ handle: (event) => handleOperationEvent(operationsState, event), refresh: () => refreshOperations(operationsState) },
	{ handle: (event) => handleNotificationEvent(notificationsState, event), refresh: () => refreshNotifications(notificationsState) },
	{ handle: (event) => handleCaptureEvent(captureRuntime, event), refresh: () => refreshCaptures(captureRuntime) },
	{ handle: (event) => handleNudgeEvent(nudgeRuntime, event), refresh: () => refreshNudges(nudgeRuntime) },
	{ handle: (event) => handleMountRemoteControlEvent(mountRemoteControlState, event), refresh: () => refreshMountRemoteControl(mountRemoteControlState) },
	{ handle: (event) => handleObservatoryCameraEvent(observatoryCamerasState, event), refresh: () => refreshObservatoryCameras(observatoryCamerasState) },
	{ handle: (event) => handlePlayerEvent(event) },
	{ handle: (event) => handleMeridianFlipEvent(meridianFlipState, event), refresh: () => refreshMeridianFlip(meridianFlipState) },
	{ handle: (event) => handleMeridianFlipExecutorEvent(meridianFlipExecutorState, event), refresh: () => refreshMeridianFlipExecutor(meridianFlipExecutorState) },
	{ handle: (event) => handleSafetyEvent(safetyState, event), refresh: () => refreshSafety(safetyState) },
	{ handle: (event) => handleDomeSlavingEvent(domeSlavingState, event), refresh: () => refreshDomeSlaving(domeSlavingState) },
	{ handle: (event) => handleFocusCompensationEvent(focusCompensationState, event), refresh: () => refreshFocusCompensation(focusCompensationState) },
	{ handle: (event) => handleSatelliteEvent(satelliteCatalogState, event), refresh: () => refreshSatelliteCatalog(satelliteCatalogState) },
	{ handle: (event) => handleMeteorShowersEvent(meteorShowerSourcesState, event), refresh: () => refreshMeteorShowerSources(meteorShowerSourcesState) },
	{ handle: (event) => handleSpiceKernelEvent(spiceKernelsState, event), refresh: () => refreshSpiceKernels(spiceKernelsState) },
	{ handle: (event) => handleObservingPlanEvent(observingPlansState, event), refresh: () => refreshObservingPlans(observingPlansState) },
	{ handle: (event) => handleSequencerEvent(sequencerState, event), refresh: () => refreshSequencer(sequencerState) },
	{ handle: (event) => handleFramingEvent(framingsState, event), refresh: () => refreshFramings(framingsState) },
	{ handle: (event) => handleCampaignEvent(campaignsState, event), refresh: () => refreshCampaigns(campaignsState) },
	{ handle: (event) => handleJupiterGrsEvent(jupiterGrsState, event), refresh: () => refreshJupiterGrs(jupiterGrsState) },
	{ handle: (event) => handleAutoFocusEvent(autoFocusRuntime, event), refresh: () => refreshAutoFocus(autoFocusRuntime) },
	{ handle: (event) => handleAutoFocusHistoryEvent(autoFocusHistoryState, event), refresh: () => refreshAutoFocusHistory(autoFocusHistoryState) },
	{ handle: (event) => handleFocusOffsetCalibrationEvent(focusOffsetCalibrationRuntime, event), refresh: () => refreshFocusOffsetCalibration(focusOffsetCalibrationRuntime) },
	{ handle: (event) => handleTppaEvent(tppaRuntime, event), refresh: () => refreshTppa(tppaRuntime) },
	{ handle: (event) => handleIPolarEvent(ipolarRuntime, event), refresh: () => refreshIPolar(ipolarRuntime) },
	{ handle: (event) => handleMountPointingEvent(mountPointingRuntime, event), refresh: () => refreshMountPointing(mountPointingRuntime) },
	{ handle: (event) => handleTargetCenteringEvent(targetCenteringRuntime, event), refresh: () => refreshTargetCentering(targetCenteringRuntime) },
	{ handle: (event) => handleDarvEvent(darvRuntime, event), refresh: () => refreshDarv(darvRuntime) },
	{ handle: (event) => handleFlatWizardEvent(flatWizardRuntime, event), refresh: () => refreshFlatWizard(flatWizardRuntime) },
	{ handle: (event) => handleTrainedFlatEvent(trainedFlatState, event), refresh: () => refreshTrainedFlats(trainedFlatState) },
	{ handle: (event) => handleMatchedFlatsEvent(matchedFlatsState, event), refresh: () => refreshMatchedFlats(matchedFlatsState) },
	{ handle: (event) => handleDarkLibraryWizardEvent(darkLibraryWizardRuntime, event), refresh: () => refreshDarkLibraryWizard(darkLibraryWizardRuntime) },
	{ handle: (event) => handleSensorCharacterizationEvent(sensorCharacterizationRuntime, event), refresh: () => refreshSensorCharacterization(sensorCharacterizationRuntime) },
	{ handle: (event) => handleCalibrationLibraryEvent(calibrationLibraryRuntime, event), refresh: () => refreshCalibrationLibrary(calibrationLibraryRuntime) },
	{ handle: (event) => handleImageStackingEvent(imageStackingRuntime, event), refresh: () => refreshImageStacking(imageStackingRuntime) },
	{ handle: (event) => handleLiveStackingEvent(liveStackingRuntime, event), refresh: () => refreshLiveStacking(liveStackingRuntime) },
	{ handle: (event) => handleGuidingEvent(guidingRuntime, event), refresh: () => refreshGuiding(guidingRuntime) },
	{ handle: (event) => handleFrameMetricsEvent(frameMetricsRuntime, event), refresh: () => refreshFrameMetrics(frameMetricsRuntime) },
	{ handle: (event) => handleExternalToolEvent(externalToolsState, event), refresh: () => refreshExternalTools(externalToolsState) },
	{ handle: (event) => handleOnlineServiceEvent(onlineServicesState, event), refresh: () => refreshOnlineServices(onlineServicesState) },
	{ handle: (event) => handleQuadIndexEvent(quadIndexesState, event), refresh: () => refreshQuadIndexes(quadIndexesState) },
	{ handle: (event) => handleStarsEvent(starsState, event), refresh: () => refreshStars(starsState) },
	{ handle: (event) => handleStreaksEvent(streaksState, event), refresh: () => refreshStreaks(streaksState) },
	{ handle: (event) => handleStatisticsEvent(statisticsState, event), refresh: () => refreshStatistics(statisticsState) },
	{ handle: (event) => handlePlateSolvingEvent(plateSolvingState, event), refresh: () => refreshPlateSolving(plateSolvingState) },
	{ handle: (event) => handleAnnotationsEvent(annotationsState, event), refresh: () => refreshAnnotations(annotationsState) },
	{ handle: (event) => handleCaptureFramesEvent(captureFramesState, event), refresh: () => refreshCaptureFrames(captureFramesState).then(() => reconcileCapturedFrames(imagesState, captureFramesState)) },
	{ handle: (event) => handleCapturedFrame(imagesState, event) },
	// The file documents claim their images again, which a restarted server or a long time offline closed.
	{ handle: () => undefined, refresh: () => reclaimOpenImages(imagesState) },
	{ handle: (event) => followLiveStacks(imagesState, event, captureFramesState) },
]

// The analyses of the images the tab shows are never forgotten to bound what the tab keeps.
setAnalysisImagesInUse(() => imagesState.documents.flatMap((document) => (document.info ? [document.info.id] : [])))

// Functions that stop this run's persistence and event subscriptions.
const stops = [
	subscribeState(deviceState, syncCameraTabs),
	subscribeState(profileState, syncCameraTabs),
	subscribeState(inventoryState, syncCameraTabs),
	watchActiveSiteZone(profileState, siteState),
	workspace.start(),
	new ViewPersistence(profileState).start(),
	keepViewEntries([
		sectionsEntry(collapsibleSections),
		cameraToolsEntry(imagesState),
		cameraBottomViewsEntry(cameraBottomViews),
		openImagesEntry(imagesState),
		activeImageEntry(imagesState),
		centeringTargetsEntry(targetCenteringRuntime),
		pixelInspectionEntry(pixelInspection),
		framingPreviewEntry(framingPreviewState),
		meridianFlipViewEntry(meridianFlipView),
		observatoryCamerasViewEntry(observatoryCamerasView),
		calibrationLibraryViewEntry(calibrationLibraryView),
		planetPlannerViewEntry(planetPlannerView),
		screenWakeLockEntry(screenWakeLock),
		nightModeEntry(nightMode),
		commandPaletteEntry(commandPalette),
		railEntry(railState),
	]),
	watchNightMode(nightMode, () => {
		invalidateSkyMapPalette()
		invalidateFrameColors()
		applySkyTheme()
	}),
	watchScreenWakeLock(screenWakeLock),
	watchHistory(routeState),
	watchPlayers(),
	watchPictureInPicture(),
	releaseLeasesOnHide(imagesState),
	subscribe((event) => {
		for (const store of SERVER_STORES) store.handle(event)
	}),
	onOpen(() => {
		setServerLink(notificationsState, 'online')
		for (const store of SERVER_STORES) void store.refresh?.()
	}),
	onClose(() => setServerLink(notificationsState, 'offline')),
]

// The workspace is read at once, before the socket opens, so the shell shows as soon as the server answers.
void workspace.refresh()

import.meta.hot.accept()
import.meta.hot.dispose(() => {
	for (const stop of stops) stop()
})

// Path of the web app manifest the server generates. It is linked from here, not from index.html, because Bun's HTML
// bundler resolves every local href of the page as a file to bundle and fails on a path only a server route answers.
const MANIFEST_PATH = '/manifest.json'

// Links the web app manifest in the page's head, so the browser offers to install the UI; the link of a previous HMR
// run is kept instead of adding another.
function linkManifest() {
	if (document.head.querySelector('link[rel="manifest"]')) return
	const link = document.createElement('link')
	link.rel = 'manifest'
	link.href = MANIFEST_PATH
	document.head.append(link)
}

linkManifest()

// Renders the app into the page's root element, reusing the root created by a previous HMR run.
function start() {
	const root: Root = (import.meta.hot.data.root ??= createRoot(document.getElementById('root')!))

	root.render(
		<StrictMode>
			<WorkspaceGate>
				<App />
			</WorkspaceGate>
		</StrictMode>,
	)
}

if (document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', start)
} else {
	start()
}
