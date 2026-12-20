import { describe, expect, test } from 'bun:test'
import { TOOL_IDS, type ToolId, toolRoute, WORKSPACE_TABS, OBSERVATORY_TOOLS } from '../shell/route'
import { catalogGroups, matchesTool, RUNNING_GROUP_LABEL, TOOL_DEFINITIONS, TOOL_GROUPS, toolStatus } from './tools'

describe('registry', () => {
	test('lists only the standalone tools, each under its own id', () => {
		expect(TOOL_IDS).toEqual([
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
			'image-files',
			'mount-remote-control',
			'mount-pointing-model',
			'meridian-flip',
			'safety',
			'observatory-cameras',
			'spice-kernel-library',
			'alpaca-server',
		])
		for (const id of TOOL_IDS) expect(TOOL_DEFINITIONS[id].id).toBe(id)
	})

	test('a tool without a view is planned', () => {
		expect(toolStatus(TOOL_DEFINITIONS['alpaca-server'])).toBe('planned')
		expect(toolStatus(TOOL_DEFINITIONS.calculator)).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['astronomical-time-converter'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['lunar-eclipse-map'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['solar-eclipse-map'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['close-approaches'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['astro-weather'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['artificial-satellites'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['mount-remote-control'])).toBe('available')
		expect(toolStatus(TOOL_DEFINITIONS['meridian-flip'])).toBe('available')
		expect(toolStatus({ view: () => null })).toBe('available')
	})

	test('gives every tool card an icon of its own', () => {
		const icons = TOOL_IDS.map((id) => TOOL_DEFINITIONS[id].icon)
		expect(new Set(icons).size).toBe(icons.length)
	})

	test('puts every tool in exactly one group of the catalog, or in the tabs of the destination that owns it', () => {
		const grouped: ToolId[] = TOOL_GROUPS.flatMap((group) => group.tools)
		const tabbed: ToolId[] = [...Object.values(WORKSPACE_TABS), OBSERVATORY_TOOLS].flatMap((tabs) => tabs.map((tab) => tab.tool))
		expect([...grouped, ...tabbed].toSorted()).toEqual([...TOOL_IDS].toSorted())
		for (const id of grouped) expect(toolRoute(id).workspace).toBe('tools')
		for (const id of tabbed) expect(toolRoute(id).workspace).not.toBe('tools')
	})

	test('keeps every card summary within two lines of the narrowest card', () => {
		for (const id of TOOL_IDS) expect(TOOL_DEFINITIONS[id].summary.length).toBeLessThanOrEqual(40)
	})
})

describe('filter', () => {
	const satellites = TOOL_DEFINITIONS['artificial-satellites']

	test('matches every word in the name or the description, ignoring case', () => {
		expect(matchesTool(satellites, '')).toBe(true)
		expect(matchesTool(satellites, 'SATELLITES')).toBe(true)
		expect(matchesTool(satellites, 'celestrak passes')).toBe(true)
		expect(matchesTool(satellites, 'satellites eclipse')).toBe(false)
		expect(matchesTool(satellites, 'ground tracks')).toBe(true)
	})

	test('ignores accents', () => {
		expect(matchesTool(TOOL_DEFINITIONS['jupiter-observing-planner'], 'Júpiter')).toBe(true)
	})

	test('finds a tool by the words of its keywords', () => {
		const found = (query: string) => TOOL_IDS.filter((id) => matchesTool(TOOL_DEFINITIONS[id], query))
		expect(found('dew')).toEqual(['calculator', 'astro-weather'])
		expect(found('fov')).toEqual(['calculator', 'framing'])
		expect(found('critical focus')).toEqual(['calculator'])
		expect(found('pixel scale')).toEqual(['calculator'])
		expect(found('moon')).toContain('lunar-eclipse-map')
		expect(found('blood moon')).toEqual(['lunar-eclipse-map'])
		expect(found('iss')).toEqual(['artificial-satellites'])
		expect(found('pier side')).toEqual(['meridian-flip'])
		expect(found('perseids')).toEqual(['meteor-showers'])
		expect(found('retrograde')).toEqual(['planetary-events'])
		expect(found('xisf')).toEqual(['calibration-library', 'image-files'])
		expect(found('sigma clip')).toEqual(['image-stacking'])
		expect(found('jupiter')).toEqual(['jupiter-observing-planner', 'planetary-events'])
	})
})

describe('catalog groups', () => {
	const labels = (groups: readonly { label: string }[]) => groups.map((group) => group.label)

	test('shows the groups of the night when nothing runs', () => {
		expect(labels(catalogGroups('', () => false))).toEqual(['Solar System', 'Sky Events', 'Reference'])
	})

	test('lifts running tools into a first group, out of their own', () => {
		const running = (id: string) => id === 'calculator' || id === 'spice-kernel-library'
		const groups = catalogGroups('', running)
		expect(groups[0]).toEqual({ label: RUNNING_GROUP_LABEL, tools: ['calculator', 'spice-kernel-library'] })
		expect(groups.find((group) => group.label === 'Reference')?.tools).toEqual(['astronomical-time-converter', 'orbital-mechanics-explorer'])
	})

	test('filters the running group like the others', () => {
		const groups = catalogGroups('kernel', (id) => id === 'calculator' || id === 'spice-kernel-library')
		expect(groups).toEqual([{ label: RUNNING_GROUP_LABEL, tools: ['spice-kernel-library'] }])
	})
})
