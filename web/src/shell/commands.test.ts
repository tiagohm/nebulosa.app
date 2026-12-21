import { describe, expect, test } from 'bun:test'
import { join } from 'path'
import { opensPalette } from './CommandPalette'
import { type CommandContext, commandEntries, commandPaletteEntry, type CommandPaletteState, rankCommands, rememberCommand } from './commands'
import { SETTINGS_SECTION_IDS } from './route'

const LABELS = Object.fromEntries(SETTINGS_SECTION_IDS.map((id) => [id, id])) as CommandContext['sectionLabels']
const CONTEXT: CommandContext = { cameras: [{ connectionId: 'c', deviceId: 'main', name: 'ZWO ASI2600MM' }], document: 'camera:c:main', sectionLabels: LABELS, readiness: (id) => (id === 'astro-weather' ? 'Needs site' : undefined) }

describe('entries', () => {
	test('list the pages, the tools with their readiness, the settings, the image tools, and the camera tools of each camera tab', () => {
		const entries = commandEntries(CONTEXT)
		expect(entries.find((entry) => entry.id === 'page:sky')?.action).toEqual({ kind: 'navigate', route: { workspace: 'sky' } })
		expect(entries.find((entry) => entry.id === 'tool:astro-weather')).toMatchObject({ kind: 'Tool', hint: 'Needs site' })
		expect(entries.find((entry) => entry.id === 'settings:observing-sites')?.action).toEqual({ kind: 'navigate', route: { workspace: 'settings', section: 'observing-sites' } })
		expect(entries.find((entry) => entry.id === 'image:plate-solver')?.action).toEqual({ kind: 'imageTool', key: 'camera:c:main', tool: 'plate-solver' })
		expect(entries.find((entry) => entry.label === 'Flat Wizard: ZWO ASI2600MM')?.action).toEqual({ kind: 'cameraTool', connectionId: 'c', deviceId: 'main', tool: 'flat-wizard' })
		expect(commandEntries({ ...CONTEXT, cameras: [] }).some((entry) => entry.kind === 'Camera tool')).toBeFalse()
	})

	test('list for a camera tab only the camera tools of the role of its camera', () => {
		const labels = (role?: 'MAIN_CAMERA' | 'GUIDE_CAMERA') => commandEntries({ ...CONTEXT, cameras: [{ connectionId: 'c', deviceId: 'cam', name: 'Cam', ...(role && { role }) }] }).flatMap((entry) => (entry.kind === 'Camera tool' ? [entry.label] : []))
		expect(labels('GUIDE_CAMERA')).toContain('Guiding: Cam')
		expect(labels('GUIDE_CAMERA')).not.toContain('Auto Focus: Cam')
		expect(labels('MAIN_CAMERA')).toContain('Auto Focus: Cam')
		expect(labels('MAIN_CAMERA')).not.toContain('Guiding: Cam')
		expect(labels()).toEqual(expect.arrayContaining(['Guiding: Cam', 'Auto Focus: Cam']))
	})

	test('only navigate: the palette names no route of the API but the sky search', async () => {
		for (const file of ['commands.ts', 'CommandPalette.tsx']) {
			const text = await Bun.file(join(import.meta.dir, file)).text()
			expect(text).not.toContain('/api/')
			expect(text).not.toMatch(/\bfetch\(|jsonInit\(/)
		}
	})
})

describe('ranking', () => {
	const entries = commandEntries(CONTEXT)

	test('a prefix of the words beats a subsequence, and the label beats the keywords', () => {
		const ranked = rankCommands(entries, 'flat', [])
		expect(ranked[0].label).toBe('Flat Wizard: ZWO ASI2600MM')
		expect(rankCommands(entries, 'flwz', [])[0].label).toBe('Flat Wizard: ZWO ASI2600MM')
		expect(
			rankCommands(entries, 'eclipse', [])
				.slice(0, 2)
				.map((entry) => entry.id),
		).toEqual(['tool:solar-eclipse-map', 'tool:lunar-eclipse-map'])
	})

	test('a recent pick breaks a tie, and an empty query lists the recent picks first', () => {
		expect(rankCommands(entries, 'eclipse', ['tool:lunar-eclipse-map'])[0].id).toBe('tool:lunar-eclipse-map')
		expect(rankCommands(entries, '', ['page:about'])[0].id).toBe('page:about')
		expect(rankCommands(entries, 'zzzz', [])).toEqual([])
	})

	test('keeps the last picks per browser', () => {
		const state: CommandPaletteState = { recent: [] }
		for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) rememberCommand(state, id)
		expect(state.recent).toEqual(['b', 'f', 'e', 'd', 'c'])
		const entry = commandPaletteEntry(state)
		entry.restore(['x', 3, 'y'])
		expect(state.recent).toEqual(['x', 'y'])
	})
})

test('Ctrl+K and ⌘K open the palette, never with Alt or Shift', () => {
	expect(opensPalette({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBeTrue()
	expect(opensPalette({ key: 'K', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })).toBeTrue()
	expect(opensPalette({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true })).toBeFalse()
	expect(opensPalette({ key: 'k', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBeFalse()
})
