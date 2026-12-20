import type { MinorBody, SkySearchResult } from 'api'
import { cn } from 'cn'
import { useEffect, useMemo, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { frameColor } from '../framing/palette'
import { useResolvedFramings } from '../framing/resolve'
import { imagesState } from '../images/images'
import { activeSite, locationKey, openObservingSites, siteState } from '../location/site'
import { useActiveSite, useDisplayZone } from '../location/useLocation'
import { activeProfile, profileState, satelliteFavorites, setSkyAllSmallBodiesVisible, setSkyTimeBarVisible } from '../profile/profile'
import { satelliteCatalogState } from '../satellites/satellites'
import type { PanelAction } from '../shell/panelActionLayout'
import { EmptyState, useWorkspacePanel, type WorkspacePanel, WorkspaceLayout } from '../shell/WorkspaceLayout'
import { openFramingAt, skySelectionCenter } from '../tools/framing/framing'
import { meteorShowerSourcesState } from '../tools/meteorshowers/meteorshowers.sources'
import { Button } from '../ui/Button'
import { ToolbarButton } from '../ui/ToolbarButton'
import type { CoordinateSystem } from './celestial/celestial'
import { setSkyTimeNow, skyClock } from './clock'
import { isSkyLayerVisible, METEOR_RADIANTS_LAYER, MOVING_BODIES_LAYER, SATELLITE_TRACKS_LIMIT, SATELLITES_LAYER } from './display'
import { DisplayPanel } from './DisplayPanel'
import { addSkyObjectFavorite, isSkyFavorite, removeSkyObjectFavorite, selectionResult } from './favorites'
import { clearImageFootprint, clearSkyCoordinate, skyImageState, toggleImageFootprint } from './footprint'
import { FramingPanel } from './FramingPanel'
import { HoverTooltip } from './HoverTooltip'
import { mountPoint, mountRuntime, mountView, selectionPoint } from './mount'
import { ObjectInspector } from './ObjectInspector'
import { planetarium, planetariumState } from './planetarium'
import { skySatelliteState } from './satellite/satellite'
import { skySearchHandoff, takeSkySearchHandoff } from './searchhandoff'
import { SHORTCUT_ZOOM_FACTOR, skyShortcut, takesKeys } from './shortcuts'
import { changeSkyObserver, type SkyPanelView, selectSkyObject, skyState } from './sky'
import { SkySearch } from './SkySearch'
import { SkyView } from './SkyView'
import { TimeController } from './TimeController'
import { formatViewField } from './viewfield'

// Sky workspace: explores the sky on the tab's star map (./planetarium), independently of any connection
// or equipment. It shows the map, a tooltip for the hovered object, the search, the Object Inspector of
// the selection, which is the same whether it comes from a click or from the search (selecting never
// moves the view), and the time bar of the simulation clock, hidden unless toggled on from the toolbar (a
// profile preference). The contextual panel also holds the display (layers) and the framings of the Framing tool drawn
// around the selection, each of which can be hidden. The Sky observes from the active profile's
// observing site, chosen in the top bar: with one the map is its local sky; without one it is an equatorial chart of the
// whole sky, never an assumed place. Times read in the profile's display zone, which changes no position. A solved image can send its footprint, drawn while its document shows that image,
// and a coordinate to mark; the view is only panned to them, never reprojected, and the toolbar toggles the footprint
// and clears the mark. The toolbar centers the view on the mount, selecting it, and makes the view follow the selection,
// whatever it is, until the user pans or selects another object. Keyboard shortcuts (./shortcuts) focus the search, zoom,
// and return to the real time.

// Place (locationKey) the selection's position was last computed for; undefined before the workspace is first shown.
let appliedObserver: string | undefined

// Returns the site the active profile observes from now, outside a render.
function currentSite() {
	return activeSite(activeProfile(profileState), siteState.sites)
}

// Classes of the word of a tool of the toolbar: shown while the toolbar has the room for the words of all its tools
// beside the search, hidden otherwise, when each tool is its icon with its name as the tooltip.
const TOOL_WORD = '@max-[68rem]:hidden'

// Sky workspace.
export function SkyWorkspace() {
	const profiles = useSnapshot(profileState)
	const settings = activeProfile(profiles).settings.sky
	const { display, framing } = settings
	const observer = useActiveSite()
	const displayZone = useDisplayZone(observer)
	const sky = useSnapshot(skyState)
	const panelState = useWorkspacePanel('sky')
	const clock = useSnapshot(skyClock)
	const { status, error, coordinateHidden } = useSnapshot(planetariumState)
	const coordinateSystem: CoordinateSystem = observer ? 'horizontal' : 'equatorial'
	const key = locationKey(observer)
	const map = useMemo(() => planetarium(coordinateSystem, currentSite()), [coordinateSystem])
	const selectionKey = sky.selection?.key
	const control = useSnapshot(controlRuntime)
	const mount = mountView(useSnapshot(mountRuntime), control)
	const live = clock.mode === 'now'
	const selectionCenter = selectionPoint(sky.selection, mount, live)
	const mountCenter = mountPoint(mount, live)
	const mountTarget = mount.target

	// Follows the place of the active profile's site: the map, and the selection's position when it changed. A new name or
	// zone of the same place reloads nothing.
	useEffect(() => {
		const current = currentSite()
		map.setObserver(current)
		if (appliedObserver !== undefined && appliedObserver !== key) void changeSkyObserver(skyState, current)
		appliedObserver = key
	}, [map, key])

	// Draws the horizon of the active profile's site, which changes nothing else.
	const horizon = observer?.horizon
	const horizonKey = JSON.stringify(horizon ?? [])
	useEffect(() => map.setHorizon(horizon), [map, horizonKey])

	// Applies the display preferences of the active profile to the map, in place.
	useEffect(() => {
		map.applyDisplay(display)
	}, [map, display])

	// Draws the selected satellite and the profile's favorites while the display shows satellites, following the catalog;
	// nothing is sampled while the layer is hidden.
	const favorites = satelliteFavorites(activeProfile(profiles).settings)
	const showSatellites = isSkyLayerVisible(display, SATELLITES_LAYER)
	const selectedSatellite = sky.selection?.ref.kind === 'satellite' ? sky.selection.ref.noradId : undefined
	const { revision } = useSnapshot(satelliteCatalogState)
	const { trail } = useSnapshot(skySatelliteState)
	// A followed satellite is kept in view by the satellite layer, from its own positions, while the layer is shown.
	const satelliteFollowed = sky.following && showSatellites && !!selectedSatellite
	const satelliteIds = showSatellites ? [...new Set([...(selectedSatellite ? [selectedSatellite] : []), ...favorites])].slice(0, SATELLITE_TRACKS_LIMIT).join(',') : ''

	useEffect(() => {
		map.setSatellites({ ids: satelliteIds ? satelliteIds.split(',') : [], selected: selectedSatellite, observer: currentSite(), revision, tracking: satelliteFollowed, trail })
	}, [map, satelliteIds, selectedSatellite, key, revision, satelliteFollowed, trail])

	// Draws the radiants of the active meteor showers while the display shows them, and the selected shower's radiant,
	// following the catalog.
	const showRadiants = isSkyLayerVisible(display, METEOR_RADIANTS_LAYER)
	// Whether the Solar System bodies are drawn: the all asteroids and comets toggle changes nothing while they are hidden.
	const showMovingBodies = isSkyLayerVisible(display, MOVING_BODIES_LAYER)
	const selectedShower = sky.selection?.ref.kind === 'meteorShower' ? sky.selection.ref.id : undefined
	const selectedShowerName = selectedShower ? sky.selection?.name : undefined
	const { revision: meteorRevision } = useSnapshot(meteorShowerSourcesState)

	useEffect(() => {
		map.setMeteorRadiants({ visible: showRadiants, revision: meteorRevision, selected: selectedShower, selectedName: selectedShowerName })
	}, [map, showRadiants, meteorRevision, selectedShower, selectedShowerName])

	// Draws the fields of view of the framings not hidden around the selection, each in its colour, following its position.
	// Each render builds the frames anew; the map compares them by value with those it drew and redraws only a change.
	const framings = useResolvedFramings()
	const hidden = framing?.hidden
	const skyFrames = framings.flatMap((each) => (hidden?.includes(each.id) ? [] : [{ id: each.id, name: each.name, optics: each.optics, color: frameColor(each.color) }]))
	const framingsVisible = framing?.visible ?? false

	useEffect(() => {
		map.syncFramings(skyFrames, framingsVisible, selectionCenter)
	})

	// Draws the footprint of a solved image, unless hidden from the toolbar, while its document still shows that image,
	// and drops it otherwise (the document closed, or its camera tab shows another frame); marks and pans to a coordinate
	// sent from an image.
	// The image documents are read only while a footprint was sent, so the workspace never renders again for a change of
	// the camera tabs otherwise.
	const handoffs = useSnapshot(skyImageState)
	const images = useSnapshot(imagesState)
	const sent = handoffs.footprint
	const footprint = sent && images.documents.some((document) => document.key === sent.documentKey && document.info?.id === sent.imageId) ? sent : undefined

	useEffect(() => {
		if (sent && !footprint) clearImageFootprint(skyImageState)
	}, [sent, footprint])

	useEffect(() => {
		map.syncImageFootprint(handoffs.footprintHidden ? undefined : footprint)
	}, [map, footprint, handoffs.footprintHidden])

	useEffect(() => {
		map.syncImageCoordinate(handoffs.intent)
	}, [map, handoffs.intent])

	// Draws the mount marker at the mount's reported position while the clock shows the real time.
	useEffect(() => {
		map.syncMount(mountTarget && { ref: { kind: 'mount', connectionId: mountTarget.connectionId, id: mountTarget.id }, name: mountTarget.name }, mountCenter)
	}, [map, mountTarget, mountCenter?.rightAscension, mountCenter?.declination])

	// Highlights the selection whenever it, its position, its name or type (which a remembered object is drawn with), or
	// the map data change.
	const selectionName = sky.selection?.name
	const selectionType = sky.selection?.catalog?.typeName ?? sky.selection?.minorBody?.kind
	useEffect(() => {
		if (status === 'ready') map.syncSelection()
	}, [map, status, selectionKey, selectionCenter?.rightAscension, selectionCenter?.declination, selectionName, selectionType])

	// Keeps the view on the followed selection, recentered at each of its positions; a satellite the satellite layer
	// follows is left to it.
	const followed = sky.following && !satelliteFollowed ? selectionCenter : undefined
	useEffect(() => {
		map.follow(followed)
	}, [map, followed?.rightAscension, followed?.declination])

	// Keyboard shortcuts of the workspace (./shortcuts): / focuses the search, + and − zoom, N returns to the real time.
	const searchRef = useRef<HTMLInputElement>(null)

	useEffect(() => {
		function handleKeyDown(e: KeyboardEvent) {
			const command = skyShortcut(e.key, e.ctrlKey || e.altKey || e.metaKey)
			if (!command || e.defaultPrevented || takesKeys(e.target)) return

			e.preventDefault()
			if (command === 'search') searchRef.current?.focus()
			else if (command === 'zoomIn') map.celestial.zoomBy(SHORTCUT_ZOOM_FACTOR)
			else if (command === 'zoomOut') map.celestial.zoomBy(1 / SHORTCUT_ZOOM_FACTOR)
			else setSkyTimeNow(skyClock)
		}

		document.addEventListener('keydown', handleKeyDown)
		return () => document.removeEventListener('keydown', handleKeyDown)
	}, [map])

	// Selects a search result as a click would; a minor body is first drawn at its position now. Where the panel is a
	// drawer, which starts closed, it opens on the Object Inspector, so choosing a result always shows what was chosen
	// even when the map does not (an object below the horizon or outside the view); a drawer already open on the framings
	// stays on them, since they name and are drawn around what was chosen.
	function handleSearchSelect(result: SkySearchResult, minorBody?: MinorBody) {
		const framingShown = panelShows('framing')
		selectSkyObject(skyState, { ref: result.ref, source: 'search', name: result.name, category: result.category, minorBody }, observer)
		map.syncSelection()
		if (result.ref.kind === 'minorBody' || result.ref.kind === 'naturalSatellite') void map.locateMovingObject(result.ref)
		if (!panelState.docked) openPanel(framingShown ? 'framing' : 'inspector')
	}

	// Selects an object another place of the app handed over, such as the command palette, once.
	const handed = useSnapshot(skySearchHandoff).pending?.at

	useEffect(() => {
		const result = takeSkySearchHandoff()
		if (result) handleSearchSelect(result)
	}, [handed])

	// Selects the mount marker, as a click on it would, and centers the view on it.
	function centerOnMount() {
		if (!mountTarget || !mountCenter) return
		selectSkyObject(skyState, { ref: { kind: 'mount', connectionId: mountTarget.connectionId, id: mountTarget.id }, source: 'map', name: mountTarget.name }, observer)
		map.syncSelection()
		map.centerOn(mountCenter)
	}

	// Shows a view in the panel, opening the panel.
	function openPanel(view: SkyPanelView) {
		skyState.panel = view
		panelState.setOpen(true)
	}

	// Shows a settings view, or returns to the Object Inspector when it is already shown.
	function togglePanel(view: SkyPanelView) {
		if (panelShows(view)) skyState.panel = 'inspector'
		else openPanel(view)
	}

	// Whether a view is on screen: selected, and in a panel that is shown.
	function panelShows(view: SkyPanelView) {
		return panelState.open && sky.panel === view
	}

	// Star of the Object Inspector's header: marks the selection, once what it is is known (the catalog data of a catalog
	// object), and unmarks it at any time. The mount marker and the Sky point have none.
	const selection = sky.selection
	const selectedRef = selection?.ref
	const favoriteEntry = selection && selectionResult(selection)
	const favorite = !!selectedRef && isSkyFavorite(activeProfile(profiles).settings, selectedRef)
	const inspectorActions: readonly PanelAction[] | undefined =
		selectedRef && selectedRef.kind !== 'mount' && selectedRef.kind !== 'coordinates'
			? [
					{
						id: 'favorite',
						icon: 'favorite',
						label: favorite ? 'Remove from favorites' : 'Add to favorites',
						filled: favorite,
						disabled: !favorite && !favoriteEntry,
						primary: true,
						reason: 'the object is still being identified',
						onClick: () => {
							if (favorite) removeSkyObjectFavorite(profileState, selectedRef)
							else if (favoriteEntry) addSkyObjectFavorite(profileState, favoriteEntry)
						},
					},
				]
			: undefined

	// Open in Framing of the Object Inspector: the Framing tool centered on the selection's J2000 position, offered once it
	// is known and computed again at the click, so the mount's is where it points then.
	const openFraming =
		selection && skySelectionCenter(selection, mount, live, Date.now())
			? () => {
					const current = skyState.selection && skySelectionCenter(skyState.selection, mountView(mountRuntime, controlRuntime), skyClock.mode === 'now', Date.now())
					if (current) openFramingAt(current)
				}
			: undefined

	// The active site is named by the top bar alone; the header says only when there is none, and that the time is simulated
	// and whether it plays, since both change what the map shows. The time bar's status says the latter instead while the
	// bar is shown, except on phones, where that status gives way to the bar's controls.
	const simulated = clock.mode === 'now' ? undefined : clock.mode === 'playing' ? 'Simulated time, playing' : 'Simulated time'
	const context =
		!observer || simulated ? (
			<span className="truncate text-xs text-ink-300">
				{!observer && 'No observing site'}
				{simulated && (
					<span className={cn(settings.timeBar === true && 'sm:hidden')}>
						{!observer && ' · '}
						{simulated}
					</span>
				)}
			</span>
		) : undefined

	// Name of the selection when the local sky cannot draw it, its altitude at the instant shown being negative;
	// undefined otherwise, and always on the equatorial chart, which has no horizon.
	const selectionAltitude = sky.selection?.position?.altitude
	const hiddenSelection = coordinateSystem === 'horizontal' && selectionAltitude !== undefined && selectionAltitude < 0 ? sky.selection?.name : undefined

	const panels: Record<SkyPanelView, () => WorkspacePanel> = {
		inspector: () => ({ title: 'Object Inspector', actions: inspectorActions, content: <ObjectInspector observer={observer} onSetObserver={() => openObservingSites(observer?.id)} timeZone={displayZone.zone} onOpenFraming={openFraming} onSelect={handleSearchSelect} /> }),
		// Display and Framing change the map itself, so on a phone they open as a sheet under it rather than a drawer over it.
		display: () => ({ title: 'Display', sheet: true, content: <DisplayPanel sky={settings} local={coordinateSystem === 'horizontal'} onSetObserver={() => openObservingSites()} /> }),
		framing: () => ({ title: 'Framing', sheet: true, content: <FramingPanel framings={framings} framing={framing} target={selectionCenter && sky.selection && { name: sky.selection.name, belowHorizon: hiddenSelection !== undefined }} onOpenFraming={openFraming} /> }),
	}

	return (
		<WorkspaceLayout workspace="sky" title="Sky" context={context} panel={panels[sky.panel]()} panelState={panelState}>
			<div className="flex h-full flex-col bg-base-000">
				<div className="@container flex flex-none items-center gap-2 border-b border-line-100 bg-base-100 px-2 max-sm:flex-wrap max-sm:gap-y-1 max-sm:py-1 sm:h-11">
					<SkySearch onSelect={handleSearchSelect} inputRef={searchRef} />
					<div className="ml-auto flex flex-none items-center gap-1 max-sm:w-full max-sm:flex-wrap max-sm:justify-end">
						<ToolbarButton icon="mount" label="Mount" labelClassName={TOOL_WORD} title={mountCenter ? 'Center on Mount' : 'Center on Mount (the mount position is shown in real time only, while connected)'} disabled={!mountCenter} onClick={centerOnMount} />
						<ToolbarButton
							icon="reticle"
							label="Follow"
							labelClassName={TOOL_WORD}
							title={selectionCenter ? `Follow ${sky.selection?.name || 'Selection'}` : 'Follow Selection (select an object whose position is known)'}
							disabled={!selectionCenter}
							pressed={sky.following && !!selectionCenter}
							onClick={() => (skyState.following = !skyState.following)}
						/>
						{footprint && <ToolbarButton icon="images" label="Footprint" labelClassName={TOOL_WORD} title={`${handoffs.footprintHidden ? 'Show' : 'Hide'} the footprint of ${footprint.name}`} pressed={!handoffs.footprintHidden} onClick={() => toggleImageFootprint(skyImageState)} />}
						{handoffs.intent?.mark && <ToolbarButton icon="pin" label="Clear mark" labelClassName={TOOL_WORD} title={`Clear the mark of ${handoffs.intent.label}`} onClick={() => clearSkyCoordinate(skyImageState)} />}
						<ToolbarButton
							icon="smallBodies"
							label="Asteroids"
							labelClassName={TOOL_WORD}
							title={showMovingBodies ? 'All Asteroids & Comets' : `All Asteroids & Comets (show ${MOVING_BODIES_LAYER.label} in Display first)`}
							disabled={!showMovingBodies}
							pressed={showMovingBodies && display?.allSmallBodies === true}
							onClick={() => setSkyAllSmallBodiesVisible(profileState, display?.allSmallBodies !== true)}
						/>
						<ToolbarButton icon="clock" label="Time" labelClassName={TOOL_WORD} title="Time Bar" pressed={settings.timeBar === true} onClick={() => setSkyTimeBarVisible(profileState, settings.timeBar !== true)} />
						<ToolbarButton icon="frame" label="Framing" labelClassName={TOOL_WORD} title="Framing" pressed={panelShows('framing')} onClick={() => togglePanel('framing')} />
						<ToolbarButton icon="layers" label="Display" labelClassName={TOOL_WORD} title="Display" pressed={panelShows('display')} onClick={() => togglePanel('display')} />
					</div>
				</div>
				<div className="relative isolate min-h-0 flex-1">
					<SkyView planetarium={map} />
					<HoverTooltip celestial={map.celestial} names={() => map.names} />
					<FieldOfViewReadout />
					{status === 'loading' && <p className="pointer-events-none absolute bottom-3 left-3 m-0 text-xs text-ink-300">Loading the sky catalog…</p>}
					{((handoffs.intent && coordinateHidden) || hiddenSelection) && (
						<div className="pointer-events-none absolute inset-x-3 top-3 flex flex-col gap-1 text-xs text-ink-200">
							{handoffs.intent && coordinateHidden && (
								<p className="m-0">
									{handoffs.intent.label} {coordinateSystem === 'horizontal' ? 'is below the horizon at the time shown' : 'is outside the part of the sky this chart projects'}; the view was not moved.
								</p>
							)}
							{hiddenSelection && <p className="m-0">{hiddenSelection} is below the horizon at the time shown.</p>}
						</div>
					)}
					{status === 'error' && (
						<div className="absolute inset-0 bg-base-000/80">
							<EmptyState
								title="The sky catalog could not be loaded"
								description={error}
								action={
									<Button variant="secondary" onClick={() => map.load()}>
										Retry
									</Button>
								}
							/>
						</div>
					)}
				</div>
				{settings.timeBar === true && <TimeController timeZone={displayZone.zone} observer={observer} />}
			</div>
		</WorkspaceLayout>
	)
}

// Field of view of the map in its bottom-right corner, as Stellarium shows it: the angular width of the sky across the
// middle of the view. Reads only that value of the map state, so zooming renders this alone.
function FieldOfViewReadout() {
	const { fieldOfView } = useSnapshot(planetariumState)
	if (fieldOfView === undefined || !(fieldOfView > 0)) return null
	return <p className="pointer-events-none absolute right-3 bottom-3 m-0 text-xs text-ink-300 tabular-nums">FOV {formatViewField(fieldOfView)}</p>
}
