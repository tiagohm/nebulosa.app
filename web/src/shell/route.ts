import { proxy } from 'valtio'

// Navigation state of the tab: the destination shown and, within it, the tool, the plan, or the device shown. The URL
// path is the source of truth, so each tab navigates independently and a reload reopens the same context.
// Paths are /sky, /sequencer, /sequencer/<plan id>, /sequencer/<plan id>/<tab>, /tonight, /tonight/<run id>, /capture, /capture/<camera id>, the tabs of Equipment: its overview
// /equipment, its devices /equipment/devices, /equipment/devices/<device id>, /equipment/devices/<device id>/indi for the
// INDI properties of the device, and /equipment/devices/<device id>/messages for the messages its INDI driver sent, the
// Equipment Setup /equipment/setup, /equipment/setup/relations, and /equipment/setup/inventory, and the tools of the
// observatory /equipment/observatory/<tool>, the tabs of Planner /planner/targets,
// /planner/targets/<plan id>, /planner/framing, /planner/framing/<framing id>, and /planner/weather, the tabs of Darkroom
// /darkroom/nights, /darkroom/nights/<night>, /darkroom/campaigns, /darkroom/campaigns/<campaign id>,
// /darkroom/calibration, /darkroom/calibration/<group id>, /darkroom/stacking,
// /darkroom/stacking/<project id>/<step>, and /darkroom/files, the catalog of Tools /tools and its tools /tools/<tool>, with
// /tools/calculator/<calculator id>, /tools/solar-eclipse-map/<eclipse id>, /tools/lunar-eclipse-map/<eclipse id>,
// /tools/planet-observing-planner/<planet>, /tools/meteor-showers/<shower id>, and
// /tools/artificial-satellites/<NORAD id>, the Settings page /settings/<section>, with
// /settings/external-tools/<tool id> for an external program, and the About page /about, opened from the bottom of the
// navigation rail; Settings and About are not destinations of the rail. Anything else opens the default route.

// Destinations of the navigation rail, in the order of a night: planning it (Sky, Planner, Sequencer), preparing the rig
// (Equipment), observing (Tonight, Capture), reviewing what it gave (Darkroom), and the references used at any time
// (Tools).
export const WORKSPACE_IDS = ['sky', 'planner', 'sequencer', 'equipment', 'tonight', 'capture', 'darkroom', 'tools'] as const

// Identifier of a destination of the rail; also its first path segment.
export type WorkspaceId = (typeof WORKSPACE_IDS)[number]

// Name of each destination, in the rail and in the header of its page.
export const WORKSPACE_LABELS: Readonly<Record<WorkspaceId, string>> = {
	sky: 'Sky',
	planner: 'Planner',
	sequencer: 'Sequencer',
	equipment: 'Equipment',
	tonight: 'Tonight',
	capture: 'Capture',
	darkroom: 'Darkroom',
	tools: 'Tools',
}

// Standalone tools, each a view of its own: those of the Tools catalog, whose id is also the second path segment of
// their route, and those shown as the tabs of Planner and Darkroom (WORKSPACE_TABS).
export const TOOL_IDS = [
	'calculator',
	'astronomical-time-converter',
	'solar-eclipse-map',
	'lunar-eclipse-map',
	'close-approaches',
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
	'image-files',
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

// A tab of a destination: the tool it shows, its path segment, and its name in the page header.
export interface WorkspaceTab {
	readonly tool: ToolId
	readonly slug: string
	readonly label: string
}

// Destinations whose tools are the tabs of their page header, in the order shown; the first tab is the one a destination
// opens on. A tool listed here is owned by its destination and is not in the Tools catalog.
export const WORKSPACE_TABS = {
	planner: [
		{ tool: 'observing-planner', slug: 'targets', label: 'Targets' },
		{ tool: 'framing', slug: 'framing', label: 'Framing' },
		{ tool: 'astro-weather', slug: 'weather', label: 'Weather' },
	],
	darkroom: [
		{ tool: 'night-report', slug: 'nights', label: 'Nights' },
		{ tool: 'campaigns', slug: 'campaigns', label: 'Campaigns' },
		{ tool: 'calibration-library', slug: 'calibration', label: 'Calibration' },
		{ tool: 'image-stacking', slug: 'stacking', label: 'Stacking' },
		{ tool: 'image-files', slug: 'files', label: 'Files' },
	],
} as const satisfies Readonly<Record<string, readonly WorkspaceTab[]>>

// Identifier of a destination with tabs.
export type TabbedWorkspaceId = keyof typeof WORKSPACE_TABS

// Tools of the Observatory tab of Equipment, in list order: what guards, follows, serves, and corrects the rig. A tool
// listed here is owned by Equipment and is not in the Tools catalog.
export const OBSERVATORY_TOOLS = [
	{ tool: 'safety', slug: 'safety', label: 'Safety' },
	{ tool: 'meridian-flip', slug: 'meridian-flip', label: 'Meridian Flip' },
	{ tool: 'mount-remote-control', slug: 'remote-control', label: 'Remote Control' },
	{ tool: 'mount-pointing-model', slug: 'pointing-model', label: 'Pointing Model' },
	{ tool: 'observatory-cameras', slug: 'cameras', label: 'Cameras' },
	{ tool: 'alpaca-server', slug: 'alpaca-server', label: 'Alpaca Server' },
] as const satisfies readonly WorkspaceTab[]

// Tools shown as the tabs of Planner and of Darkroom, those of the Observatory tab of Equipment, and the tools left in
// the catalog of Tools.
export type PlannerToolId = (typeof WORKSPACE_TABS)['planner'][number]['tool']
export type DarkroomToolId = (typeof WORKSPACE_TABS)['darkroom'][number]['tool']
export type ObservatoryToolId = (typeof OBSERVATORY_TOOLS)[number]['tool']
export type CatalogToolId = Exclude<ToolId, PlannerToolId | DarkroomToolId | ObservatoryToolId>

// What a tool route may name besides its tool, each read by the one tool it belongs to and ignored by every other.
export interface ToolParameters {
	// Id of the eclipse the Solar or Lunar Eclipse Map shows (the Unix milliseconds of its greatest eclipse); absent
	// for the map's own choice.
	readonly eclipse?: string
	// Id of the group the Calibration Library shows, which is also the id of its master; absent for its own choice.
	readonly group?: string
	// Id of the project Image Stacking shows; absent for its own choice.
	readonly project?: string
	// Step of the project Image Stacking shows, as the URL names it (the tool keeps only a step it knows); absent for its
	// first step.
	readonly stackingStep?: string
	// NORAD catalog number of the satellite Artificial Satellites shows; absent for its own choice.
	readonly satellite?: string
	// Id of the night plan the Observing Planner shows; absent for its other sections.
	readonly plan?: string
	// Id of the framing the Framing tool shows; absent for its own choice.
	readonly framing?: string
	// Id of the campaign the Campaigns tool shows; absent for its own choice.
	readonly campaign?: string
	// Night the Night Report shows, as YYYY-MM-DD (its evening); absent for its own choice.
	readonly night?: string
	// Id of the shower Meteor Showers shows (such as iau:4); absent for its own choice.
	readonly meteorShower?: string
	// Planet the Planet Observing Planner shows (mercury, venus, mars, uranus, neptune or pluto, as the tool checks); absent
	// for its own choice.
	readonly planet?: string
	// Id of the calculator the Calculator shows (such as sampling); absent for its first one.
	readonly calculator?: string
	// Source of Discover the Observing Planner opens on, once, for the route of a tool that moved into it: the asteroids
	// and comets of the former Minor Bodies tool. Never written to a path.
	readonly discover?: 'minorBodies'
}

// Location in a destination that shows tools: the catalog of Tools or one of its tools, or a tab of Planner or of
// Darkroom, absent for the first one. A tool is only ever named under the destination that owns it, which the types
// enforce; toolRoute builds the route of any tool.
export type ToolsRoute = ToolParameters & ({ readonly workspace: 'tools'; readonly tool?: CatalogToolId } | { readonly workspace: 'planner'; readonly tool?: PlannerToolId } | { readonly workspace: 'darkroom'; readonly tool?: DarkroomToolId })

// Parameter the route of a tool names after the tool, as its next path segment; a tool not listed names none.
const TOOL_PARAMETERS: Readonly<Partial<Record<ToolId, keyof ToolParameters>>> = {
	'solar-eclipse-map': 'eclipse',
	'lunar-eclipse-map': 'eclipse',
	'calibration-library': 'group',
	'image-stacking': 'project',
	'artificial-satellites': 'satellite',
	'observing-planner': 'plan',
	framing: 'framing',
	campaigns: 'campaign',
	'night-report': 'night',
	'meteor-showers': 'meteorShower',
	'planet-observing-planner': 'planet',
	calculator: 'calculator',
}

// View of a device in the Devices tab of Equipment besides its controls: its INDI properties, or the messages its INDI
// driver sent.
export type EquipmentView = 'indi' | 'messages'

// Whether a path segment names a view of a device.
function isEquipmentView(value: string): value is EquipmentView {
	return value === 'indi' || value === 'messages'
}

// Tabs of Equipment, in the order of its page header: whether the rig is ready, the manual control of its devices, how
// it is set up, and the tools of the observatory. Also the second path segment of its routes, but for the overview.
export const EQUIPMENT_TABS = ['overview', 'devices', 'setup', 'observatory'] as const

// Identifier of a tab of Equipment.
export type EquipmentTabId = (typeof EQUIPMENT_TABS)[number]

// Name of each tab of Equipment in its page header.
export const EQUIPMENT_TAB_LABELS: Readonly<Record<EquipmentTabId, string>> = { overview: 'Overview', devices: 'Devices', setup: 'Setup', observatory: 'Observatory' }

// Sections of the Setup tab of Equipment, in display order: the devices assigned to the roles, the relations that tie them
// together, and the inventory of every physical device. Also the third path segment of its route, but for the first.
export const EQUIPMENT_SETUP_SECTIONS = ['devices', 'relations', 'inventory'] as const

// Identifier of a section of the Setup tab of Equipment.
export type EquipmentSetupSection = (typeof EQUIPMENT_SETUP_SECTIONS)[number]

// Location in Equipment: the tab shown and, within it, the device and its view (Devices, which lists the devices of the
// active profile's connections only), the section (Setup), or the tool (Observatory).
export interface EquipmentRoute {
	readonly workspace: 'equipment'
	// Tab shown; absent for the one the rest of the route implies (equipmentTab).
	readonly tab?: EquipmentTabId
	// Id of the device the Devices tab shows, on the active profile's connection; absent when none is selected.
	readonly device?: string
	// View of the device; absent for its controls.
	readonly view?: EquipmentView
	// Section the Setup tab shows; absent for the first one.
	readonly section?: EquipmentSetupSection
	// Tool the Observatory tab shows; absent for the first one.
	readonly tool?: ObservatoryToolId
}

// Returns the tab an Equipment route shows: its own, else the one what it names belongs to (a device, a tool, a section),
// else the overview.
export function equipmentTab(route: EquipmentRoute): EquipmentTabId {
	return route.tab ?? (route.device !== undefined ? 'devices' : route.tool !== undefined ? 'observatory' : route.section !== undefined ? 'setup' : 'overview')
}

// Returns the tool the Observatory tab shows for a route: its own, or the first one.
export function observatoryTool(route: EquipmentRoute): ObservatoryToolId {
	return route.tool ?? OBSERVATORY_TOOLS[0].tool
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

// Location within the application: a workspace and, for Tools, the tool shown, the tab of Equipment and what it
// shows, the Settings page and its external program, or the About page.
// Tabs of a plan in the Sequencer, in the order of its page header; also the third path segment of its route.
export const SEQUENCER_TABS = ['targets', 'night', 'settings', 'progress'] as const

// Identifier of a tab of a plan in the Sequencer.
export type SequencerTab = (typeof SEQUENCER_TABS)[number]

// Location in the Sequencer workspace: the plan shown, absent for its own choice, and the tab of the plan, absent for
// the workspace's own choice (its targets, or its progress once it ran).
export interface SequencerRoute {
	readonly workspace: 'sequencer'
	// Id of the plan shown.
	readonly plan?: string
	// Tab of the plan shown; only with a plan.
	readonly tab?: SequencerTab
}

// Location in Capture, the camera tabs: the camera whose tab is shown, absent for the workspace's own choice, the tab it
// showed last or the first one.
export interface CaptureRoute {
	readonly workspace: 'capture'
	// Id of the device of the camera shown, on the watched connection.
	readonly camera?: string
}

// Location in Tonight, the console of the night: the Sequencer run it follows when several go on, absent for its own
// choice, the first one.
export interface TonightRoute {
	readonly workspace: 'tonight'
	// Id of the run followed.
	readonly run?: string
}

export type Route = ToolsRoute | EquipmentRoute | SettingsRoute | AboutRoute | SequencerRoute | TonightRoute | CaptureRoute | { readonly workspace: Exclude<WorkspaceId, ToolsRoute['workspace'] | 'sequencer' | 'equipment' | 'tonight' | 'capture'> }

// Route opened for an empty or unknown path: Tonight, the screen to come back to, which lists what a profile lacks
// before its first frame.
export const DEFAULT_ROUTE: Route = { workspace: 'tonight' }

// Navigation store of the tab.
export interface RouteState {
	// Current route, mirrored by the URL path.
	route: Route
	// Last place shown in each destination that shows tools (a tool or the catalog of Tools, a tab of Planner or of
	// Darkroom), which the rail reopens; tab memory, never persisted, absent until the destination is first shown.
	lastPlaces: Partial<Record<ToolsRoute['workspace'], ToolsRoute>>
}

// Navigation store of the tab, at the default route until watchHistory runs.
export const routeState = proxy<RouteState>({ route: DEFAULT_ROUTE, lastPlaces: {} })

// Whether value names a workspace.
function isWorkspaceId(value: string): value is WorkspaceId {
	return (WORKSPACE_IDS as readonly string[]).includes(value)
}

// Whether value names a standalone tool.
export function isToolId(value: unknown): value is ToolId {
	return (TOOL_IDS as readonly unknown[]).includes(value)
}

// Whether a tool is a tab of Planner.
function isPlannerTool(tool: ToolId): tool is PlannerToolId {
	return WORKSPACE_TABS.planner.some((tab) => tab.tool === tool)
}

// Whether a tool is a tab of Darkroom.
function isDarkroomTool(tool: ToolId): tool is DarkroomToolId {
	return WORKSPACE_TABS.darkroom.some((tab) => tab.tool === tool)
}

// Whether a tool is one of the Observatory tab of Equipment.
function isObservatoryTool(tool: ToolId): tool is ObservatoryToolId {
	return OBSERVATORY_TOOLS.some((tab) => tab.tool === tool)
}

// Whether a route is in a destination that shows tools.
export function isToolsRoute(route: Route): route is ToolsRoute {
	return route.workspace === 'tools' || route.workspace === 'planner' || route.workspace === 'darkroom'
}

// Returns the route of a tool under the destination that owns it, with what it names besides the tool; a tool of the
// observatory names nothing else.
export function toolRoute(tool: ToolId, parameters: ToolParameters = {}): ToolsRoute | EquipmentRoute {
	if (isObservatoryTool(tool)) return { workspace: 'equipment', tab: 'observatory', tool }
	if (isPlannerTool(tool)) return { ...parameters, workspace: 'planner', tool }
	if (isDarkroomTool(tool)) return { ...parameters, workspace: 'darkroom', tool }
	return { ...parameters, workspace: 'tools', tool }
}

// Returns the tool a route of a destination that shows tools names: its own, the first tab of Planner or of Darkroom, or
// none for the catalog of Tools.
export function shownTool(route: ToolsRoute): ToolId | undefined {
	return route.tool ?? (route.workspace === 'tools' ? undefined : WORKSPACE_TABS[route.workspace][0].tool)
}

// Returns the route of a tool with what the path names after it: the parameter of the tool, and the step of Image
// Stacking after its project.
function withParameters(tool: ToolId, second: string, third: string): ToolsRoute | EquipmentRoute {
	const parameter = TOOL_PARAMETERS[tool]
	if (!parameter || !second) return toolRoute(tool)
	return toolRoute(tool, { [parameter]: decodeURIComponent(second), ...(tool === 'image-stacking' && third && { stackingStep: third }) })
}

// Whether value names a section of the Settings page.
function isSettingsSectionId(value: string): value is SettingsSectionId {
	return (SETTINGS_SECTION_IDS as readonly string[]).includes(value)
}

// Returns the section a Settings route shows: its own, or the first one.
export function settingsSection(route: SettingsRoute): SettingsSectionId {
	return route.section ?? SETTINGS_SECTION_IDS[0]
}

// Returns the route of a URL path. An unknown destination gives DEFAULT_ROUTE; an unknown tool opens the Tools catalog,
// as does a tool another destination owns; an unknown tab of Planner or of Darkroom opens the first one, as an unknown
// tab of Equipment opens its overview, an unknown section of its Setup the first one, and an unknown tool of its
// Observatory the first one; an unknown
// Settings section opens the first one; extra segments are ignored, but for the program of External Tools, the service
// of Online Services, the site of Observing Sites, and what a tool names after itself (TOOL_PARAMETERS).
export function parseRoute(pathname: string): Route {
	const [workspace = '', first = '', second = '', third = ''] = pathname.split('/').filter(Boolean)
	if (workspace === 'equipment') {
		if (first === 'devices') return second ? { workspace, tab: 'devices', device: decodeURIComponent(second), ...(isEquipmentView(third) && { view: third }) } : { workspace, tab: 'devices' }

		if (first === 'setup') {
			const section = EQUIPMENT_SETUP_SECTIONS.find((each) => each === second)
			return { workspace, tab: 'setup', ...(section && { section }) }
		}

		if (first === 'observatory') {
			const found = OBSERVATORY_TOOLS.find((each) => each.slug === second)
			return { workspace, tab: 'observatory', ...(found && { tool: found.tool }) }
		}

		return { workspace }
	}
	if (workspace === 'settings') {
		const section = isSettingsSectionId(first) ? first : SETTINGS_SECTION_IDS[0]
		if (first === 'external-tools' && second) return { workspace, section, tool: second }
		if (first === 'online-services' && second) return { workspace, section, service: second }
		return first === 'observing-sites' && second ? { workspace, section, site: decodeURIComponent(second) } : { workspace, section }
	}
	if (workspace === 'about') return { workspace }
	if (!isWorkspaceId(workspace)) return DEFAULT_ROUTE
	if (workspace === 'sequencer') {
		if (!first) return { workspace }
		const tab = SEQUENCER_TABS.find((each) => each === second)
		return { workspace, plan: decodeURIComponent(first), ...(tab && { tab }) }
	}
	if (workspace === 'tonight') return first ? { workspace, run: decodeURIComponent(first) } : { workspace }
	if (workspace === 'capture') return first ? { workspace, camera: decodeURIComponent(first) } : { workspace }

	if (workspace === 'planner' || workspace === 'darkroom') {
		const tabs: readonly WorkspaceTab[] = WORKSPACE_TABS[workspace]
		return withParameters((tabs.find((tab) => tab.slug === first) ?? tabs[0]).tool, second, third)
	}

	// The Minor Bodies tool moved into the asteroids and comets of the Observing Planner's Discover.
	if (workspace === 'tools' && first === 'minor-bodies') return { workspace: 'planner', tool: 'observing-planner', discover: 'minorBodies' }
	if (workspace === 'tools') return isToolId(first) && toolRoute(first).workspace === 'tools' ? withParameters(first, second, third) : { workspace }

	return { workspace }
}

// Returns the canonical URL path of a route. A destination with tabs is always written with its tab, the first one when
// the route names none.
export function routePath(route: Route): string {
	if (isToolsRoute(route)) {
		const tool = shownTool(route)
		if (!tool) return '/tools'
		const segment = route.workspace === 'tools' ? tool : (WORKSPACE_TABS[route.workspace] as readonly WorkspaceTab[]).find((tab) => tab.tool === tool)!.slug
		const parameter = TOOL_PARAMETERS[tool]
		const value = parameter && route[parameter]
		if (!value) return `/${route.workspace}/${segment}`
		return `/${route.workspace}/${segment}/${encodeURIComponent(value)}${tool === 'image-stacking' && route.stackingStep ? `/${encodeURIComponent(route.stackingStep)}` : ''}`
	}
	if (route.workspace === 'sequencer' && route.plan) return `/sequencer/${encodeURIComponent(route.plan)}${route.tab ? `/${route.tab}` : ''}`
	if (route.workspace === 'tonight' && route.run) return `/tonight/${encodeURIComponent(route.run)}`
	if (route.workspace === 'capture' && route.camera) return `/capture/${encodeURIComponent(route.camera)}`
	if (route.workspace === 'equipment') {
		const tab = equipmentTab(route)
		if (tab === 'devices') return route.device ? `/equipment/devices/${encodeURIComponent(route.device)}${route.view ? `/${route.view}` : ''}` : '/equipment/devices'
		if (tab === 'setup') return route.section && route.section !== EQUIPMENT_SETUP_SECTIONS[0] ? `/equipment/setup/${route.section}` : '/equipment/setup'
		if (tab === 'observatory') return `/equipment/observatory/${OBSERVATORY_TOOLS.find((each) => each.tool === observatoryTool(route))!.slug}`
		return '/equipment'
	}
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

// Shows a route, remembering it as the last place of its destination when that one shows tools.
function show(state: RouteState, route: Route) {
	state.route = route
	if (isToolsRoute(route)) state.lastPlaces[route.workspace] = { ...route }
}

// Opens a destination from the navigation rail. One that shows tools reopens the last place shown in it, so a tool or a
// tab used between other destinations is one press away; pressed while it is shown, Tools opens its catalog and Planner
// or Darkroom its first tab.
export function openWorkspace(state: RouteState, workspace: WorkspaceId, history: Pick<History, 'pushState'> = window.history) {
	const last = workspace === 'tools' || workspace === 'planner' || workspace === 'darkroom' ? state.lastPlaces[workspace] : undefined
	if (last && state.route.workspace !== workspace) navigate(state, last, history)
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
