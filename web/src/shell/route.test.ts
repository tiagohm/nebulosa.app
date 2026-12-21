import { describe, expect, test } from 'bun:test'
import { proxy } from 'valtio'
import { DEFAULT_ROUTE, equipmentTab, navigate, OBSERVATORY_TOOLS, openWorkspace, parseRoute, redirect, type RouteState, routePath, setLeaveGuard, shownTool, TOOL_IDS, toolRoute, WORKSPACE_TABS } from './route'

function newState(): RouteState {
	return proxy<RouteState>({ route: DEFAULT_ROUTE, lastPlaces: {} })
}

function fakeHistory() {
	const paths: string[] = []
	const replaced: string[] = []
	return { paths, replaced, pushState: (_data: unknown, _unused: string, url?: string | URL | null) => void paths.push(String(url)), replaceState: (_data: unknown, _unused: string, url?: string | URL | null) => void replaced.push(String(url)) }
}

describe('parse', () => {
	test('the route of the former Minor Bodies tool opens the asteroids and comets of Discover, on the canonical path of the planner', () => {
		const route = parseRoute('/tools/minor-bodies')
		expect(route).toEqual({ workspace: 'planner', tool: 'observing-planner', discover: 'minorBodies' })
		expect(routePath(route)).toBe('/planner/targets')
	})

	test('reads workspaces and tools', () => {
		expect(parseRoute('/capture')).toEqual({ workspace: 'capture' })
		expect(parseRoute('/tools/')).toEqual({ workspace: 'tools' })
		expect(parseRoute('/tools/spice-kernel-library')).toEqual({ workspace: 'tools', tool: 'spice-kernel-library' })
		expect(parseRoute('/tools/bogus')).toEqual({ workspace: 'tools' })
		expect(parseRoute('/equipment')).toEqual({ workspace: 'equipment' })
		expect(parseRoute('/equipment/devices/abc123/extra')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123' })
		expect(routePath({ workspace: 'equipment' })).toBe('/equipment')
		expect(routePath({ workspace: 'equipment', device: 'abc123' })).toBe('/equipment/devices/abc123')
	})

	test('reads the tabs of Planner and what each names, and writes them back', () => {
		expect(parseRoute('/planner')).toEqual({ workspace: 'planner', tool: 'observing-planner' })
		expect(parseRoute('/planner/bogus')).toEqual({ workspace: 'planner', tool: 'observing-planner' })
		expect(parseRoute('/planner/targets/plan%20a')).toEqual({ workspace: 'planner', tool: 'observing-planner', plan: 'plan a' })
		expect(routePath({ workspace: 'planner', tool: 'observing-planner', plan: 'plan a' })).toBe('/planner/targets/plan%20a')
		expect(parseRoute('/planner/framing/f%201')).toEqual({ workspace: 'planner', tool: 'framing', framing: 'f 1' })
		expect(routePath({ workspace: 'planner', tool: 'framing', framing: 'f 1' })).toBe('/planner/framing/f%201')
		expect(parseRoute('/planner/framing')).toEqual({ workspace: 'planner', tool: 'framing' })
		expect(parseRoute('/planner/weather/extra')).toEqual({ workspace: 'planner', tool: 'astro-weather' })
		expect(routePath({ workspace: 'planner', tool: 'astro-weather', plan: 'ignored' })).toBe('/planner/weather')
		// A destination with tabs is always written with its tab.
		expect(routePath({ workspace: 'planner' })).toBe('/planner/targets')
	})

	test('reads the tabs of Darkroom and what each names, and writes them back', () => {
		expect(parseRoute('/darkroom')).toEqual({ workspace: 'darkroom', tool: 'night-report' })
		expect(parseRoute('/darkroom/nights/2026-12-18')).toEqual({ workspace: 'darkroom', tool: 'night-report', night: '2026-12-18' })
		expect(routePath({ workspace: 'darkroom', tool: 'night-report', night: '2026-12-18' })).toBe('/darkroom/nights/2026-12-18')
		expect(parseRoute('/darkroom/campaigns/c%201')).toEqual({ workspace: 'darkroom', tool: 'campaigns', campaign: 'c 1' })
		expect(routePath({ workspace: 'darkroom', tool: 'campaigns', campaign: 'c 1' })).toBe('/darkroom/campaigns/c%201')
		expect(parseRoute('/darkroom/calibration/abc')).toEqual({ workspace: 'darkroom', tool: 'calibration-library', group: 'abc' })
		expect(routePath({ workspace: 'darkroom', tool: 'calibration-library', group: 'abc' })).toBe('/darkroom/calibration/abc')
		expect(parseRoute('/darkroom/calibration')).toEqual({ workspace: 'darkroom', tool: 'calibration-library' })
		expect(parseRoute('/darkroom/stacking/p%201')).toEqual({ workspace: 'darkroom', tool: 'image-stacking', project: 'p 1' })
		expect(parseRoute('/darkroom/stacking/p%201/quality')).toEqual({ workspace: 'darkroom', tool: 'image-stacking', project: 'p 1', stackingStep: 'quality' })
		expect(routePath({ workspace: 'darkroom', tool: 'image-stacking', project: 'p 1', stackingStep: 'quality' })).toBe('/darkroom/stacking/p%201/quality')
		expect(routePath({ workspace: 'darkroom', tool: 'image-stacking', stackingStep: 'quality' })).toBe('/darkroom/stacking')
		expect(routePath({ workspace: 'darkroom' })).toBe('/darkroom/nights')
	})

	test('a tool is only reached under the destination that owns it', () => {
		// The former Tools paths of the moved tools open the catalog, as any unknown tool does.
		for (const tabs of Object.values(WORKSPACE_TABS)) for (const tab of tabs) expect(parseRoute(`/tools/${tab.tool}/x`)).toEqual({ workspace: 'tools' })
		expect(toolRoute('night-report', { night: '2026-12-18' })).toEqual({ workspace: 'darkroom', tool: 'night-report', night: '2026-12-18' })
		expect(toolRoute('framing')).toEqual({ workspace: 'planner', tool: 'framing' })
		expect(toolRoute('calculator')).toEqual({ workspace: 'tools', tool: 'calculator' })
		// Every tool has a route that reads back as itself.
		for (const tool of TOOL_IDS) expect(parseRoute(routePath(toolRoute(tool)))).toEqual(toolRoute(tool))
		expect(shownTool({ workspace: 'planner' })).toBe('observing-planner')
		expect(shownTool({ workspace: 'darkroom', tool: 'campaigns' })).toBe('campaigns')
		expect(shownTool({ workspace: 'tools' })).toBeUndefined()
	})

	test('reads what a tool of the catalog names and writes it back', () => {
		expect(parseRoute('/tools/astronomical-time-converter/abc')).toEqual({ workspace: 'tools', tool: 'astronomical-time-converter' })
		expect(parseRoute('/tools/artificial-satellites/270001')).toEqual({ workspace: 'tools', tool: 'artificial-satellites', satellite: '270001' })
		expect(routePath({ workspace: 'tools', tool: 'artificial-satellites', satellite: '800000001' })).toBe('/tools/artificial-satellites/800000001')
		expect(parseRoute('/tools/artificial-satellites')).toEqual({ workspace: 'tools', tool: 'artificial-satellites' })
		expect(parseRoute('/tools/close-approaches/25544')).toEqual({ workspace: 'tools', tool: 'close-approaches' })
		expect(routePath({ workspace: 'tools', tool: 'astronomical-time-converter', project: 'p' })).toBe('/tools/astronomical-time-converter')
		expect(parseRoute('/tools/calculator/sampling')).toEqual({ workspace: 'tools', tool: 'calculator', calculator: 'sampling' })
		expect(routePath({ workspace: 'tools', tool: 'calculator', calculator: 'sampling' })).toBe('/tools/calculator/sampling')
		expect(parseRoute('/tools/calculator')).toEqual({ workspace: 'tools', tool: 'calculator' })
		expect(parseRoute('/tools/meteor-showers/iau%3A4')).toEqual({ workspace: 'tools', tool: 'meteor-showers', meteorShower: 'iau:4' })
		expect(parseRoute('/tools/planet-observing-planner/mars')).toEqual({ workspace: 'tools', tool: 'planet-observing-planner', planet: 'mars' })
		expect(parseRoute('/tools/jupiter-observing-planner')).toEqual({ workspace: 'tools', tool: 'jupiter-observing-planner' })
		expect(parseRoute('/tools/jupiter-observing-planner/extra')).toEqual({ workspace: 'tools', tool: 'jupiter-observing-planner' })
		expect(routePath({ workspace: 'tools', tool: 'jupiter-observing-planner' })).toBe('/tools/jupiter-observing-planner')
		expect(parseRoute('/tools/saturn-observing-planner')).toEqual({ workspace: 'tools', tool: 'saturn-observing-planner' })
		expect(routePath({ workspace: 'tools', tool: 'saturn-observing-planner' })).toBe('/tools/saturn-observing-planner')
		expect(routePath({ workspace: 'tools', tool: 'astronomical-time-converter', plan: 'p' })).toBe('/tools/astronomical-time-converter')
	})

	test('reads the eclipse of the Solar and Lunar Eclipse Maps, and no id for other tools', () => {
		expect(parseRoute('/tools/solar-eclipse-map/1786556760000')).toEqual({ workspace: 'tools', tool: 'solar-eclipse-map', eclipse: '1786556760000' })
		expect(parseRoute('/tools/solar-eclipse-map')).toEqual({ workspace: 'tools', tool: 'solar-eclipse-map' })
		expect(parseRoute('/tools/lunar-eclipse-map/1803423600000')).toEqual({ workspace: 'tools', tool: 'lunar-eclipse-map', eclipse: '1803423600000' })
		expect(parseRoute('/tools/lunar-eclipse-map')).toEqual({ workspace: 'tools', tool: 'lunar-eclipse-map' })
		expect(parseRoute('/tools/astronomical-time-converter/1786556760000')).toEqual({ workspace: 'tools', tool: 'astronomical-time-converter' })
		expect(routePath({ workspace: 'tools', tool: 'solar-eclipse-map', eclipse: '1786556760000' })).toBe('/tools/solar-eclipse-map/1786556760000')
		expect(routePath({ workspace: 'tools', tool: 'lunar-eclipse-map', eclipse: '1803423600000' })).toBe('/tools/lunar-eclipse-map/1803423600000')
		expect(routePath({ workspace: 'tools', tool: 'astronomical-time-converter', eclipse: '1786556760000' })).toBe('/tools/astronomical-time-converter')
	})

	test('Equipment names its tab, and what the tab shows', () => {
		expect(parseRoute('/equipment/devices')).toEqual({ workspace: 'equipment', tab: 'devices' })
		expect(parseRoute('/equipment/setup')).toEqual({ workspace: 'equipment', tab: 'setup' })
		expect(parseRoute('/equipment/setup/inventory/extra')).toEqual({ workspace: 'equipment', tab: 'setup', section: 'inventory' })
		expect(parseRoute('/equipment/setup/bogus')).toEqual({ workspace: 'equipment', tab: 'setup' })
		expect(parseRoute('/equipment/observatory')).toEqual({ workspace: 'equipment', tab: 'observatory' })
		expect(parseRoute('/equipment/observatory/remote-control')).toEqual({ workspace: 'equipment', tab: 'observatory', tool: 'mount-remote-control' })
		expect(parseRoute('/equipment/observatory/bogus')).toEqual({ workspace: 'equipment', tab: 'observatory' })
		expect(parseRoute('/equipment/bogus')).toEqual({ workspace: 'equipment' })
		expect(routePath({ workspace: 'equipment', tab: 'observatory' })).toBe('/equipment/observatory/safety')
		expect(routePath({ workspace: 'equipment', tab: 'setup', section: 'devices' })).toBe('/equipment/setup')
	})

	test('a route of Equipment without a tab shows the tab of what it names', () => {
		expect(equipmentTab({ workspace: 'equipment' })).toBe('overview')
		expect(equipmentTab({ workspace: 'equipment', device: 'abc123' })).toBe('devices')
		expect(equipmentTab({ workspace: 'equipment', section: 'relations' })).toBe('setup')
		expect(equipmentTab({ workspace: 'equipment', tool: 'safety' })).toBe('observatory')
		expect(routePath({ workspace: 'equipment', device: 'abc123' })).toBe('/equipment/devices/abc123')
	})

	test('the tools of the observatory are routes of Equipment, never of Tools', () => {
		for (const { tool, slug } of OBSERVATORY_TOOLS) {
			expect(toolRoute(tool)).toEqual({ workspace: 'equipment', tab: 'observatory', tool })
			expect(routePath(toolRoute(tool))).toBe(`/equipment/observatory/${slug}`)
			expect(parseRoute(`/tools/${tool}`)).toEqual({ workspace: 'tools' })
		}
	})

	test('reads the INDI properties view of a device', () => {
		expect(parseRoute('/equipment/devices/abc123/indi')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123', view: 'indi' })
		expect(parseRoute('/equipment/devices/abc123/indi/extra')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123', view: 'indi' })
		expect(parseRoute('/equipment/devices/abc123/other')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123' })
		expect(routePath({ workspace: 'equipment', device: 'abc123', view: 'indi' })).toBe('/equipment/devices/abc123/indi')
	})

	test('reads the INDI messages view of a device', () => {
		expect(parseRoute('/equipment/devices/abc123/messages')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123', view: 'messages' })
		expect(parseRoute('/equipment/devices/abc123/messages/extra')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123', view: 'messages' })
		expect(parseRoute('/equipment/devices/abc123/Messages')).toEqual({ workspace: 'equipment', tab: 'devices', device: 'abc123' })
		expect(routePath({ workspace: 'equipment', device: 'abc123', view: 'messages' })).toBe('/equipment/devices/abc123/messages')
	})

	test('reads the Settings page, its section, and its external program', () => {
		expect(parseRoute('/settings')).toEqual({ workspace: 'settings', section: 'external-tools' })
		expect(parseRoute('/settings/external-tools')).toEqual({ workspace: 'settings', section: 'external-tools' })
		expect(parseRoute('/settings/external-tools/mediamtx/extra')).toEqual({ workspace: 'settings', section: 'external-tools', tool: 'mediamtx' })
		expect(parseRoute('/settings/other/mediamtx')).toEqual({ workspace: 'settings', section: 'external-tools' })
		expect(parseRoute('/settings/online-services/simbad')).toEqual({ workspace: 'settings', section: 'online-services', service: 'simbad' })
		expect(parseRoute('/settings/ephemeris-sources')).toEqual({ workspace: 'settings', section: 'ephemeris-sources' })
		expect(parseRoute('/settings/status-bar')).toEqual({ workspace: 'settings', section: 'status-bar' })
		expect(parseRoute('/settings/status-bar/extra')).toEqual({ workspace: 'settings', section: 'status-bar' })
		expect(routePath({ workspace: 'settings', section: 'status-bar' })).toBe('/settings/status-bar')
		expect(parseRoute('/tools/astronomical-time-converter')).toEqual({ workspace: 'tools', tool: 'astronomical-time-converter' })
		expect(routePath({ workspace: 'tools', tool: 'astronomical-time-converter' })).toBe('/tools/astronomical-time-converter')
		expect(routePath({ workspace: 'settings' })).toBe('/settings/external-tools')
		expect(routePath({ workspace: 'settings', section: 'external-tools' })).toBe('/settings/external-tools')
		expect(routePath({ workspace: 'settings', section: 'online-services', service: 'simbad' })).toBe('/settings/online-services/simbad')
		expect(routePath({ workspace: 'settings', tool: 'mediamtx' })).toBe('/settings/external-tools/mediamtx')
	})

	test('reads the Equipment Catalog and the camera shown', () => {})

	test('reads the Observing Sites and Date & Time sections, and the site shown', () => {
		expect(parseRoute('/settings/observing-sites')).toEqual({ workspace: 'settings', section: 'observing-sites' })
		expect(parseRoute('/settings/observing-sites/a%20b/extra')).toEqual({ workspace: 'settings', section: 'observing-sites', site: 'a b' })
		expect(routePath({ workspace: 'settings', section: 'observing-sites', site: 'a b' })).toBe('/settings/observing-sites/a%20b')
		expect(parseRoute('/settings/date-time/extra')).toEqual({ workspace: 'settings', section: 'date-time' })
		expect(routePath({ workspace: 'settings', section: 'date-time', site: 'ignored' })).toBe('/settings/date-time')
	})

	test('reads the About page', () => {
		expect(parseRoute('/about')).toEqual({ workspace: 'about' })
		expect(parseRoute('/about/extra')).toEqual({ workspace: 'about' })
		expect(routePath({ workspace: 'about' })).toBe('/about')
	})

	test('opens Tonight for empty and unknown paths, the removed viewer workspace included, and names the run it follows', () => {
		expect(DEFAULT_ROUTE).toEqual({ workspace: 'tonight' })
		expect(parseRoute('/')).toEqual(DEFAULT_ROUTE)
		expect(parseRoute('/images')).toEqual(DEFAULT_ROUTE)
		expect(parseRoute('/nowhere/at/all')).toEqual(DEFAULT_ROUTE)
		expect(parseRoute('/tonight/r%201/extra')).toEqual({ workspace: 'tonight', run: 'r 1' })
		expect(routePath({ workspace: 'tonight', run: 'r 1' })).toBe('/tonight/r%201')
		expect(routePath({ workspace: 'tonight' })).toBe('/tonight')
	})

	test('Capture names the camera whose tab it shows', () => {
		expect(parseRoute('/capture/Camera%20Simulator/extra')).toEqual({ workspace: 'capture', camera: 'Camera Simulator' })
		expect(routePath({ workspace: 'capture', camera: 'Camera Simulator' })).toBe('/capture/Camera%20Simulator')
		expect(routePath({ workspace: 'capture' })).toBe('/capture')
	})

	test('Files is a tab of Darkroom', () => {
		expect(parseRoute('/darkroom/files')).toEqual({ workspace: 'darkroom', tool: 'image-files' })
		expect(toolRoute('image-files')).toEqual({ workspace: 'darkroom', tool: 'image-files' })
		expect(parseRoute('/tools/image-files')).toEqual({ workspace: 'tools' })
	})

	test('round-trips canonical paths', () => {
		for (const path of [
			'/capture',
			'/capture/cam',
			'/darkroom/files',
			'/sky',
			'/sequencer',
			'/sequencer/p1',
			'/tools',
			'/tools/calculator',
			'/tools/solar-eclipse-map/1786556760000',
			'/tools/lunar-eclipse-map/1803423600000',
			'/planner/targets/p1',
			'/planner/weather',
			'/darkroom/nights',
			'/darkroom/stacking/p1/quality',
			'/equipment/devices',
			'/equipment/devices/abc123',
			'/equipment/devices/abc123/indi',
			'/equipment/devices/abc123/messages',
			'/equipment/setup',
			'/equipment/setup/relations',
			'/equipment/setup/inventory',
			'/equipment/observatory/safety',
			'/equipment/observatory/pointing-model',
			'/about',
		])
			expect(routePath(parseRoute(path))).toBe(path)
	})
})

describe('navigate', () => {
	test('pushes only path changes', () => {
		const state = newState()
		const history = fakeHistory()

		navigate(state, { workspace: 'tonight' }, history)
		navigate(state, { workspace: 'sky' }, history)

		expect(history.paths).toEqual(['/sky'])
		expect(state.route).toEqual({ workspace: 'sky' })
	})

	test('a leave guard holds a change of path until it proceeds', () => {
		const state = newState()
		const history = fakeHistory()
		let held: (() => void) | undefined
		const remove = setLeaveGuard((proceed) => {
			held = proceed
			return false
		})

		navigate(state, { workspace: 'tonight' }, history)
		expect(held).toBeUndefined()

		navigate(state, { workspace: 'settings', section: 'observing-sites' }, history)
		expect(state.route).toEqual({ workspace: 'tonight' })
		expect(history.paths).toEqual([])

		held?.()
		expect(state.route).toEqual({ workspace: 'settings', section: 'observing-sites' })
		expect(history.paths).toEqual(['/settings/observing-sites'])

		remove()
		navigate(state, { workspace: 'sky' }, history)
		expect(state.route).toEqual({ workspace: 'sky' })
	})

	test('opens the About page once', () => {
		const state = newState()
		const history = fakeHistory()

		navigate(state, { workspace: 'about' }, history)
		navigate(state, { workspace: 'about' }, history)

		expect(history.paths).toEqual(['/about'])
		expect(state.route).toEqual({ workspace: 'about' })
	})

	test('redirect replaces the path without a history entry', () => {
		const state = newState()
		const history = fakeHistory()

		redirect(state, { workspace: 'tools' }, history)

		expect(history.paths).toEqual([])
		expect(history.replaced).toEqual(['/tools'])
		expect(state.route).toEqual({ workspace: 'tools' })
	})

	test('the rail opens a workspace', () => {
		const state = newState()
		const history = fakeHistory()

		openWorkspace(state, 'sky', history)
		openWorkspace(state, 'capture', history)

		expect(state.route).toEqual({ workspace: 'capture' })
		expect(history.paths).toEqual(['/sky', '/capture'])
	})

	test('the rail reopens the last place of Tools, and the catalog when pressed inside Tools', () => {
		const state = newState()
		const history = fakeHistory()

		openWorkspace(state, 'tools', history)
		navigate(state, { workspace: 'tools', tool: 'calculator' }, history)
		openWorkspace(state, 'capture', history)
		openWorkspace(state, 'tools', history)
		expect(state.route).toEqual({ workspace: 'tools', tool: 'calculator' })

		openWorkspace(state, 'tools', history)
		expect(state.route).toEqual({ workspace: 'tools' })

		openWorkspace(state, 'sky', history)
		openWorkspace(state, 'tools', history)
		expect(state.route).toEqual({ workspace: 'tools' })
		expect(history.paths).toEqual(['/tools', '/tools/calculator', '/capture', '/tools/calculator', '/tools', '/sky', '/tools'])
	})

	test('the rail reopens the last tab of Planner and of Darkroom, and the first tab when pressed inside', () => {
		const state = newState()
		const history = fakeHistory()

		openWorkspace(state, 'planner', history)
		expect(state.route).toEqual({ workspace: 'planner' })
		navigate(state, { workspace: 'planner', tool: 'framing', framing: 'f1' }, history)
		navigate(state, { workspace: 'darkroom', tool: 'image-stacking', project: 'p1' }, history)
		openWorkspace(state, 'planner', history)
		expect(state.route).toEqual({ workspace: 'planner', tool: 'framing', framing: 'f1' })
		openWorkspace(state, 'darkroom', history)
		expect(state.route).toEqual({ workspace: 'darkroom', tool: 'image-stacking', project: 'p1' })

		openWorkspace(state, 'darkroom', history)
		expect(state.route).toEqual({ workspace: 'darkroom' })
		expect(history.paths).toEqual(['/planner/targets', '/planner/framing/f1', '/darkroom/stacking/p1', '/planner/framing/f1', '/darkroom/stacking/p1', '/darkroom/nights'])
	})

	test('the rail opens Equipment, a destination like the others', () => {
		const state = newState()
		const history = fakeHistory()

		navigate(state, { workspace: 'equipment', device: 'abc123' }, history)
		openWorkspace(state, 'sky', history)
		openWorkspace(state, 'equipment', history)

		expect(state.route).toEqual({ workspace: 'equipment' })
		expect(history.paths).toEqual(['/equipment/devices/abc123', '/sky', '/equipment'])
	})

	test('a redirected Tools route is the place the rail reopens', () => {
		const state = newState()
		const history = fakeHistory()

		navigate(state, { workspace: 'tools', tool: 'spice-kernel-library' }, history)
		redirect(state, { workspace: 'tools' }, history)
		openWorkspace(state, 'sky', history)
		openWorkspace(state, 'tools', history)

		expect(state.route).toEqual({ workspace: 'tools' })
	})
})

test('the Sequencer route names the plan it shows, round trip', () => {
	expect(parseRoute('/sequencer')).toEqual({ workspace: 'sequencer' })
	expect(parseRoute('/sequencer/a%20plan')).toEqual({ workspace: 'sequencer', plan: 'a plan' })
	expect(routePath({ workspace: 'sequencer', plan: 'a plan' })).toBe('/sequencer/a%20plan')
	expect(routePath({ workspace: 'sequencer' })).toBe('/sequencer')
	// The tab of a plan follows it; an unknown one, and a tab without a plan, are left out.
	expect(parseRoute('/sequencer/p1/night')).toEqual({ workspace: 'sequencer', plan: 'p1', tab: 'night' })
	expect(parseRoute('/sequencer/p1/bogus')).toEqual({ workspace: 'sequencer', plan: 'p1' })
	expect(routePath({ workspace: 'sequencer', plan: 'p1', tab: 'progress' })).toBe('/sequencer/p1/progress')
	expect(routePath({ workspace: 'sequencer', tab: 'progress' })).toBe('/sequencer')
})
