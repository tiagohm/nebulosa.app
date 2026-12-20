import { describe, expect, test } from 'bun:test'
import { cameraToolsFor, IMAGE_TOOL_DEFINITIONS, IMAGE_TOOLS, type ImageToolId, imageToolSection, imageToolsFor, imageToolUnavailable, OPERATION_TOOLS, runningImageTools, shownImageTool, TOOL_PICKER_FULL_WIDTH, TOOL_PICKER_GROUPS_WIDTH, TOOL_PICKER_IMAGE_WIDTH, toolPickerLayout, toolPickerSections } from './tools'

const CAMERA_TAB = { source: { kind: 'camera', connectionId: 'conn', deviceId: 'cam' } } as const
const FILE = { source: { kind: 'file', path: '/images/m42.fits' } } as const

describe('tool registry', () => {
	test('lists the camera operations before the image tools', () => {
		const categories = IMAGE_TOOLS.map((id) => IMAGE_TOOL_DEFINITIONS[id].category)
		expect(categories.indexOf('image')).toBeGreaterThan(categories.lastIndexOf('camera'))
		expect(imageToolSection('inspector')).toBe('image')
		expect(imageToolSection('auto-focus')).toBe('capture')
		expect(imageToolSection('tppa')).toBe('align')
		expect(imageToolSection('flat-wizard')).toBe('calibrate')
		for (const id of IMAGE_TOOLS) expect(IMAGE_TOOL_DEFINITIONS[id].id).toBe(id)
	})

	test('the Star Profile Inspector is an analysis of any document, right after Star Detection', () => {
		expect(IMAGE_TOOLS[IMAGE_TOOLS.indexOf('star-detection') + 1]).toBe('star-profile')
		expect(IMAGE_TOOL_DEFINITIONS['star-profile']).toMatchObject({ label: 'Star Profile Inspector', category: 'image' })
		expect(imageToolsFor(FILE)).toContain('star-profile')
	})

	test('every tool with a panel can be selected', () => {
		for (const id of IMAGE_TOOLS) expect(imageToolUnavailable(id)).toBeUndefined()
	})

	test('the tab of a camera without a role lists every tool', () => {
		expect(imageToolsFor(CAMERA_TAB)).toEqual(IMAGE_TOOLS)
		expect(cameraToolsFor(undefined)).toEqual(IMAGE_TOOLS.filter((id) => IMAGE_TOOL_DEFINITIONS[id].category === 'camera'))
	})

	test('the tab of a camera with a role lists the operations that role can run', () => {
		const shared: ImageToolId[] = ['darv', 'tppa', 'ipolar', 'camera-acquisition', 'mount-nudge', 'live-stacking', 'dark-library-wizard']
		const main: ImageToolId[] = ['pointing-model-builder', 'auto-focus', 'target-centering', 'flat-wizard', 'sensor-characterization']
		expect([...cameraToolsFor('MAIN_CAMERA')].sort()).toEqual([...shared, ...main].sort())
		expect([...cameraToolsFor('GUIDE_CAMERA')].sort()).toEqual([...shared, 'guiding' as const].sort())
		// The order of the picker is kept, and the image tools follow whatever the role.
		expect(imageToolsFor(CAMERA_TAB, 'GUIDE_CAMERA')).toEqual(IMAGE_TOOLS.filter((id) => IMAGE_TOOL_DEFINITIONS[id].category === 'image' || cameraToolsFor('GUIDE_CAMERA').includes(id)))
		expect(imageToolsFor(FILE, 'MAIN_CAMERA')).toEqual(imageToolsFor(FILE))
	})

	test('a tool the document does not list shows Camera Acquisition on a camera tab and the Image Inspector elsewhere', () => {
		expect(shownImageTool('guiding', imageToolsFor(CAMERA_TAB, 'GUIDE_CAMERA'))).toBe('guiding')
		expect(shownImageTool('guiding', imageToolsFor(CAMERA_TAB, 'MAIN_CAMERA'))).toBe('camera-acquisition')
		expect(shownImageTool('auto-focus', imageToolsFor(CAMERA_TAB, 'GUIDE_CAMERA'))).toBe('camera-acquisition')
		expect(shownImageTool('plate-solver', imageToolsFor(CAMERA_TAB, 'GUIDE_CAMERA'))).toBe('plate-solver')
		expect(shownImageTool('guiding', imageToolsFor(FILE))).toBe('inspector')
	})

	test('camera operations are listed only on camera tabs', () => {
		for (const document of [FILE, undefined]) {
			const tools = imageToolsFor(document)
			expect(tools).toContain('inspector')
			expect(tools).toContain('streak-detection')
			for (const id of tools) expect(IMAGE_TOOL_DEFINITIONS[id].category).toBe('image')
		}
	})

	test('every tool has an icon and a short name no longer than its name', () => {
		for (const id of IMAGE_TOOLS) {
			const { icon, short, label } = IMAGE_TOOL_DEFINITIONS[id]
			expect(icon).toBeTruthy()
			expect(short).toBeTruthy()
			expect(short.length).toBeLessThanOrEqual(label.length)
		}

		expect(new Set(IMAGE_TOOLS.map((id) => IMAGE_TOOL_DEFINITIONS[id].short)).size).toBe(IMAGE_TOOLS.length)
	})
})

describe('tool picker', () => {
	test('groups the tools of a camera tab in the order of the night, then the image tools', () => {
		const sections = toolPickerSections(imageToolsFor(CAMERA_TAB))

		expect(sections.map((section) => [section.id, section.label])).toEqual([
			['align', 'Align'],
			['capture', 'Capture'],
			['calibrate', 'Calibrate'],
			['image', 'Analyze'],
		])
		expect(sections[0].tools).toEqual(['darv', 'tppa', 'ipolar', 'pointing-model-builder'])
		expect(sections[1].tools).toEqual(['camera-acquisition', 'auto-focus', 'guiding', 'target-centering', 'mount-nudge', 'live-stacking'])
		expect(sections[2].tools).toEqual(['flat-wizard', 'dark-library-wizard', 'sensor-characterization'])
		expect(sections[3].tools).toEqual(['inspector', 'plate-solver', 'star-detection', 'star-profile', 'streak-detection', 'annotation'])
		expect(sections.flatMap((section) => section.tools)).toEqual([...IMAGE_TOOLS])
	})

	test('no section asks for more than six tools to be told apart', () => {
		for (const section of toolPickerSections(IMAGE_TOOLS)) expect(section.tools.length).toBeLessThanOrEqual(6)
	})

	test('a file has only the Analyze section', () => {
		expect(toolPickerSections(imageToolsFor(FILE)).map((section) => section.id)).toEqual(['image'])
		expect(toolPickerSections([])).toEqual([])
	})

	test('shows a button for each tool with room, a menu for each section with less, and one menu on a phone', () => {
		const camera = toolPickerSections(imageToolsFor(CAMERA_TAB))

		expect(toolPickerLayout(TOOL_PICKER_FULL_WIDTH, camera)).toBe('full')
		expect(toolPickerLayout(TOOL_PICKER_FULL_WIDTH - 1, camera)).toBe('groups')
		expect(toolPickerLayout(TOOL_PICKER_GROUPS_WIDTH, camera)).toBe('groups')
		expect(toolPickerLayout(TOOL_PICKER_GROUPS_WIDTH - 1, camera)).toBe('single')
		expect(toolPickerLayout(0, camera)).toBe('single')
	})

	test('a file never shows a lone section menu', () => {
		const file = toolPickerSections(imageToolsFor(FILE))

		expect(toolPickerLayout(TOOL_PICKER_IMAGE_WIDTH, file)).toBe('full')
		expect(toolPickerLayout(TOOL_PICKER_IMAGE_WIDTH - 1, file)).toBe('single')
	})
})

describe('running tools', () => {
	const camera = { connectionId: 'conn', deviceId: 'cam' }
	const focuser = { connectionId: 'conn', deviceId: 'focuser' }
	const mount = { connectionId: 'conn', deviceId: 'mount' }

	test('marks the tools of the running operations that hold the camera', () => {
		const running = runningImageTools(
			[
				{ kind: 'camera.capture', state: 'running', devices: [camera] },
				{ kind: 'focuser.autofocus', state: 'running', devices: [focuser, camera] },
				{ kind: 'mount.tppa', state: 'running', devices: [mount, camera] },
			],
			camera,
		)

		expect([...running].toSorted()).toEqual(['auto-focus', 'camera-acquisition', 'tppa'])
	})

	test('leaves out an operation that ended, holds another camera, or has no tool', () => {
		const running = runningImageTools(
			[
				{ kind: 'camera.capture', state: 'succeeded', devices: [camera] },
				{ kind: 'camera.guiding', state: 'running', devices: [{ connectionId: 'conn', deviceId: 'guider' }] },
				{ kind: 'camera.capture', state: 'running', devices: [{ connectionId: 'other', deviceId: 'cam' }] },
				{ kind: 'camera.cool', state: 'running', devices: [camera] },
				{ kind: 'mount.nudge', state: 'running', devices: [mount] },
			],
			camera,
		)

		expect(running.size).toBe(0)
	})

	test('every operation with a tool names a camera operation', () => {
		for (const tool of Object.values(OPERATION_TOOLS)) expect(IMAGE_TOOL_DEFINITIONS[tool].category).toBe('camera')
	})
})
