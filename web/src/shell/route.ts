import { proxy } from 'valtio'

// Navigation state of the tab: the active workspace, and for Tools the standalone tool shown. The URL path is the
// source of truth, so each tab navigates independently and a reload reopens the same context.
// Paths are /images, /sky, /sequencer, /sequencer/<plan id>, /tools, /tools/<tool>, /tools/calculator/<calculator id>, /tools/solar-eclipse-map/<eclipse id>,
// /tools/lunar-eclipse-map/<eclipse id>, /tools/planet-observing-planner/<planet>, /tools/night-report/<night>, /tools/campaigns/<campaign id>, /tools/calibration-library/<group id>, /tools/image-stacking/<project id>/<step>,
// /tools/artificial-satellites/<NORAD id>, /tools/observing-planner/<plan id>, /tools/framing/<framing id>, the Equipment
// Control page
// /equipment, /equipment/<device id>, /equipment/<device id>/indi for the INDI properties of the device, and
// /equipment/<device id>/messages for the messages its INDI driver sent,
// the Settings page /settings/<section>, with /settings/external-tools/<tool id> for an external program,
// and the About page /about, opened from the bottom of the navigation rail, which are not workspaces of the
// navigation rail; anything else opens the default route.

// Main workspaces, in navigation order.
export const WORKSPACE_IDS = ['images', 'sky', 'sequencer', 'tools'] as const

// Identifier of a main workspace; also its first path segment.
export type WorkspaceId = (typeof WORKSPACE_IDS)[number]

// Standalone tools of the Tools workspace; also the second path segment of a Tools route.
export const TOOL_IDS = [
	'calculator',
	'astronomical-time-converter',
	'solar-eclipse-map',
	'lunar-eclipse-map',
	'close-approaches',
	'minor-bodies',
	'orbital-mechanics-explorer',
	'astro-weather',
	'observing-planner',
	'framing',
	'jupiter-observing-planner',
	'saturn-observing-planner',
	'planet-observing-planner',
	'planetary-events',
	'meteor-showers',
	'artificial-satellites',
	'night-report',
	'campaigns',
	'calibration-library',
	'image-stacking',
	'mount-remote-control',
	'mount-pointing-model',
	'meridian-flip',
	'safety',
	'observatory-cameras',
	'spice-kernel-library',
	'alpaca-server',
] as const

// Identifier of a standalone tool.
export type ToolId = (typeof TOOL_IDS)[number]

// Tools whose route may name the eclipse they show.
const ECLIPSE_MAP_TOOLS: ReadonlySet<ToolId> = new Set(['solar-eclipse-map', 'lunar-eclipse-map'])

// Location in the Tools workspace: the catalog, or the view of one tool.
export interface ToolsRoute {
	// Tools workspace.
	readonly workspace: 'tools'
	// Tool shown; absent for the catalog.
	readonly tool?: ToolId
	// Id of the eclipse the Solar or Lunar Eclipse Map shows (the Unix milliseconds of its greatest eclipse); absent
	// for the map's own choice and for every other tool.
	readonly eclipse?: string
	// Id of the group the Calibration Library shows, which is also the id of its master; absent for its own choice and for
	// every other tool.
	readonly group?: string
	// Id of the project Image Stacking shows; absent for its own choice and for every other tool.
	readonly project?: string
	// Step of the project Image Stacking shows, as the URL names it (the tool keeps only a step it knows); absent for its
	// first step and for every other tool.
	readonly stackingStep?: string
	// NORAD catalog number of the satellite Artificial Satellites shows; absent for its own choice and for every other
	// tool.
	readonly satellite?: string
	// Id of the night plan the Observing Planner shows; absent for its other sections and for every other tool.
	readonly plan?: string
	// Id of the framing the Framing tool shows; absent for its own choice and for every other tool.
	readonly framing?: string
	// Id of the campaign the Campaigns tool shows; absent for its own choice and for every other tool.
	readonly campaign?: string
	// Night the Night Report shows, as YYYY-MM-DD (its evening); absent for its own choice and for every other tool.
	readonly night?: string
	// Id of the shower Meteor Showers shows (such as iau:4); absent for its own choice and for every other tool.
	readonly meteorShower?: string
	// Planet the Planet Observing Planner shows (mercury, venus, mars, uranus, neptune or pluto, as the tool checks); absent
	// for its own choice and for every other tool.
	readonly planet?: string
	// Id of the calculator the Calculator shows (such as sampling); absent for its first one and for every other tool.
	readonly calculator?: string
}

// View of a device in the Equipment Control page besides its controls: its INDI properties, or the messages its INDI
// driver sent.
export type EquipmentView = 'indi' | 'messages'

// Whether a path segment names a view of a device.
function isEquipmentView(value: string): value is EquipmentView {
	return value === 'indi' || value === 'messages'
}

// Location in the Equipment Control page: the device shown, if any, and its view. The page is opened from the
// Management menu, not from the navigation rail, and lists the devices of the active profile's connection only.
export interface EquipmentRoute {
	// Equipment Control page.
	readonly workspace: 'equipment'
	// Id of the device shown, on the active profile's connection; absent when none is selected.
	readonly device?: string
	// View of the device; absent for its controls.
	readonly view?: EquipmentView
}

// Sections of the Settings page, in selector order; also the second path segment of a Settings route.
export const SETTINGS_SECTION_IDS = ['external-tools', 'online-services', 'observing-sites', 'ephemeris-sources', 'notifications', 'date-time', 'status-bar'] as const

// Identifier of a section of the Settings page.
export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number]

// Location in the Settings page: the section shown and, in External Tools, the external program shown, in Observing
// Sites, the site shown, if any.
// The page is opened from the gear button of the top bar, not from the navigation rail.
export interface SettingsRoute {
	// Settings page.
	readonly workspace: 'settings'
	// Section shown; absent for the first one.
	readonly section?: SettingsSectionId
	// Id of the external program shown in External Tools, as the server registers it; absent when none is selected.
	readonly tool?: string
	// Id of the online service shown in Online Services, as the server registers it; absent when none is selected.
	readonly service?: string
	// Id of the observing site shown in Observing Sites; absent when none is selected.
	readonly site?: string
}

// Location of the About page: the identity of the running distribution. The page is opened from the button at the
// bottom of the navigation rail and is not a workspace.
export interface AboutRoute {
	// About page.
	readonly workspace: 'about'
}

// Location within the application: a workspace and, for Tools, the tool shown, the Equipment Control page and its
// device, the Settings page and its external program, or the About page.
// Location in the Sequencer workspace: the plan shown, absent for its own choice.
export interface SequencerRoute {
	readonly workspace: 'sequencer'
	// Id of the plan shown.
	readonly plan?: string
}

export type Route = ToolsRoute | EquipmentRoute | SettingsRoute | AboutRoute | SequencerRoute | { readonly workspace: Exclude<WorkspaceId, 'tools' | 'sequencer'> }

// Route opened for an empty or unknown path: Images, where the camera tabs are.
export const DEFAULT_ROUTE: Route = { workspace: 'images' }

// Navigation store of the tab.
export interface RouteState {
	// Current route, mirrored by the URL path.
	route: Route
	// Last place shown in the Tools workspace, a tool or the catalog, which the rail reopens; tab memory, never persisted,
	// absent until Tools is first shown.
	lastTools?: ToolsRoute
}

// Navigation store of the tab, at the default route until watchHistory runs.
export const routeState = proxy<RouteState>({ route: DEFAULT_ROUTE })

// Whether value names a workspace.
function isWorkspaceId(value: string): value is WorkspaceId {
	return (WORKSPACE_IDS as readonly string[]).includes(value)
}

// Whether value names a standalone tool.
export function isToolId(value: unknown): value is ToolId {
	return (TOOL_IDS as readonly unknown[]).includes(value)
}

// Whether value names a section of the Settings page.
function isSettingsSectionId(value: string): value is SettingsSectionId {
	return (SETTINGS_SECTION_IDS as readonly string[]).includes(value)
}

// Returns the section a Settings route shows: its own, or the first one.
export function settingsSection(route: SettingsRoute): SettingsSectionId {
	return route.section ?? SETTINGS_SECTION_IDS[0]
}

// Returns the route of a URL path. An unknown workspace gives DEFAULT_ROUTE; an unknown tool opens the Tools
// catalog; an unknown Settings section opens the first one; extra segments are ignored, but for the program of External
// Tools, the service of Online Services, the site of Observing Sites, the eclipse id of the Solar and Lunar Eclipse Maps, the group of the Calibration Library, the project and step of Image
// Stacking, the satellite of Artificial Satellites, the plan of the Observing Planner, the framing of Framing, and the
// calculator of the Calculator.
export function parseRoute(pathname: string): Route {
	const [workspace = '', first = '', second = '', third = ''] = pathname.split('/').filter(Boolean)
	if (workspace === 'equipment') return first ? (isEquipmentView(second) ? { workspace, device: first, view: second } : { workspace, device: first }) : { workspace }
	if (workspace === 'settings') {
		const section = isSettingsSectionId(first) ? first : SETTINGS_SECTION_IDS[0]
		if (first === 'external-tools' && second) return { workspace, section, tool: second }
		if (first === 'online-services' && second) return { workspace, section, service: second }
		return first === 'observing-sites' && second ? { workspace, section, site: decodeURIComponent(second) } : { workspace, section }
	}
	if (workspace === 'about') return { workspace }
	if (!isWorkspaceId(workspace)) return DEFAULT_ROUTE
	if (workspace === 'sequencer') return first ? { workspace, plan: decodeURIComponent(first) } : { workspace }

	if (workspace === 'tools') {
		if (!isToolId(first)) return { workspace }
		if (first === 'calibration-library' && second) return { workspace, tool: first, group: decodeURIComponent(second) }
		if (first === 'campaigns' && second) return { workspace, tool: first, campaign: decodeURIComponent(second) }
		if (first === 'night-report' && second) return { workspace, tool: first, night: decodeURIComponent(second) }
		if (first === 'image-stacking' && second) return { workspace, tool: first, project: decodeURIComponent(second), ...(third && { stackingStep: third }) }
		if (first === 'artificial-satellites' && second) return { workspace, tool: first, satellite: decodeURIComponent(second) }
		if (first === 'observing-planner' && second) return { workspace, tool: first, plan: decodeURIComponent(second) }
		if (first === 'meteor-showers' && second) return { workspace, tool: first, meteorShower: decodeURIComponent(second) }
		if (first === 'planet-observing-planner' && second) return { workspace, tool: first, planet: decodeURIComponent(second) }
		if (first === 'framing' && second) return { workspace, tool: first, framing: decodeURIComponent(second) }
		if (first === 'calculator' && second) return { workspace, tool: first, calculator: decodeURIComponent(second) }
		return ECLIPSE_MAP_TOOLS.has(first) && second ? { workspace, tool: first, eclipse: decodeURIComponent(second) } : { workspace, tool: first }
	}

	return { workspace }
}

// Returns the canonical URL path of a route.
export function routePath(route: Route): string {
	if (route.workspace === 'tools' && route.tool === 'calibration-library' && route.group) return `/tools/${route.tool}/${encodeURIComponent(route.group)}`
	if (route.workspace === 'tools' && route.tool === 'image-stacking' && route.project) return `/tools/${route.tool}/${encodeURIComponent(route.project)}${route.stackingStep ? `/${encodeURIComponent(route.stackingStep)}` : ''}`
	if (route.workspace === 'tools' && route.tool === 'artificial-satellites' && route.satellite) return `/tools/${route.tool}/${encodeURIComponent(route.satellite)}`
	if (route.workspace === 'tools' && route.tool === 'observing-planner' && route.plan) return `/tools/${route.tool}/${encodeURIComponent(route.plan)}`
	if (route.workspace === 'tools' && route.tool === 'meteor-showers' && route.meteorShower) return `/tools/${route.tool}/${encodeURIComponent(route.meteorShower)}`
	if (route.workspace === 'tools' && route.tool === 'planet-observing-planner' && route.planet) return `/tools/${route.tool}/${encodeURIComponent(route.planet)}`
	if (route.workspace === 'tools' && route.tool === 'framing' && route.framing) return `/tools/${route.tool}/${encodeURIComponent(route.framing)}`
	if (route.workspace === 'tools' && route.tool === 'campaigns' && route.campaign) return `/tools/${route.tool}/${encodeURIComponent(route.campaign)}`
	if (route.workspace === 'tools' && route.tool === 'night-report' && route.night) return `/tools/${route.tool}/${encodeURIComponent(route.night)}`
	if (route.workspace === 'tools' && route.tool === 'calculator' && route.calculator) return `/tools/${route.tool}/${encodeURIComponent(route.calculator)}`
	if (route.workspace === 'tools' && route.tool) return ECLIPSE_MAP_TOOLS.has(route.tool) && route.eclipse ? `/tools/${route.tool}/${encodeURIComponent(route.eclipse)}` : `/tools/${route.tool}`
	if (route.workspace === 'sequencer' && route.plan) return `/sequencer/${encodeURIComponent(route.plan)}`
	if (route.workspace === 'equipment') return route.device ? `/equipment/${encodeURIComponent(route.device)}${route.view ? `/${route.view}` : ''}` : '/equipment'
	if (route.workspace === 'settings') {
		const section = settingsSection(route)
		if (section === 'external-tools' && route.tool) return `/settings/${section}/${encodeURIComponent(route.tool)}`
		if (section === 'online-services' && route.service) return `/settings/${section}/${encodeURIComponent(route.service)}`
		return section === 'observing-sites' && route.site ? `/settings/${section}/${encodeURIComponent(route.site)}` : `/settings/${section}`
	}
	return `/${route.workspace}`
}

// Decides whether navigate may leave the route shown for another path, such as an editor with unsaved changes: true lets
// it go on at once; false holds it, and the guard calls proceed once the person agrees to leave.
export type LeaveGuard = (proceed: () => void) => boolean

// Guard of the route shown, set by the editor that holds unsaved changes; absent when nothing would be lost.
let leaveGuard: LeaveGuard | undefined

// Sets the guard navigate consults before showing another path, replacing any other; returns the function that removes
// it. The browser's back and forward buttons are not guarded.
export function setLeaveGuard(guard: LeaveGuard): () => void {
	leaveGuard = guard
	return () => {
		if (leaveGuard === guard) leaveGuard = undefined
	}
}

// Navigates the tab to a route, adding a history entry when the path changes, once the leave guard lets it leave the
// path shown; entering runs then, right before the route is shown, to prepare what it shows (never when the guard holds
// the navigation for good). Navigation only changes what is shown: it never connects, disconnects, or stops anything.
export function navigate(state: RouteState, route: Route, history: Pick<History, 'pushState'> = window.history, entering?: () => void) {
	const go = () => {
		if (routePath(route) !== routePath(state.route)) history.pushState(null, '', routePath(route))
		entering?.()
		show(state, route)
	}

	if (leaveGuard && routePath(route) !== routePath(state.route) && !leaveGuard(go)) return
	go()
}

// Replaces the current route without adding a history entry, for a route that cannot be shown as is.
export function redirect(state: RouteState, route: Route, history: Pick<History, 'replaceState'> = window.history) {
	if (routePath(route) !== routePath(state.route)) history.replaceState(null, '', routePath(route))
	show(state, route)
}

// Shows a route, remembering it as the last place of Tools when it is one.
function show(state: RouteState, route: Route) {
	state.route = route
	if (route.workspace === 'tools') state.lastTools = { ...route }
}

// Opens a workspace from the navigation rail. Tools reopens the last place shown in it, so a tool used between other
// workspaces is one press away; pressed while Tools is shown, it opens the catalog.
export function openWorkspace(state: RouteState, workspace: WorkspaceId, history: Pick<History, 'pushState'> = window.history) {
	if (workspace === 'tools' && state.route.workspace !== 'tools' && state.lastTools) navigate(state, state.lastTools, history)
	else navigate(state, { workspace }, history)
}

// Loads the route of the current URL, rewriting it to its canonical path, and follows the browser's back
// and forward buttons. Returns a function that stops following them.
export function watchHistory(state: RouteState, target: Window = window): () => void {
	function sync() {
		const route = parseRoute(target.location.pathname)
		show(state, route)
		if (target.location.pathname !== routePath(route)) target.history.replaceState(null, '', routePath(route) + target.location.search)
	}

	sync()
	target.addEventListener('popstate', sync)
	return () => target.removeEventListener('popstate', sync)
}
