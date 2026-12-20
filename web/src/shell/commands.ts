import { proxy } from 'valtio'
import type { CameraRole } from '../equipment/roles'
import { cameraToolsFor, IMAGE_TOOL_DEFINITIONS, IMAGE_TOOLS, type ImageToolId } from '../images/tools'
import type { ViewEntry } from '../profile/view'
import { foldText, TOOL_DEFINITIONS, TOOL_GROUPS, toolStatus } from '../tools/tools'
import { type Route, SETTINGS_SECTION_IDS, type SettingsSectionId, type ToolId, toolRoute, WORKSPACE_IDS, WORKSPACE_LABELS, WORKSPACE_TABS } from './route'

// Entries of the command palette (CommandPalette.tsx) and how a query ranks them. Every entry navigates and nothing
// else: a destination, Settings and their sections, About, a tool of Planner, Darkroom, or Tools, an image tool of the shown
// document, or a camera tool of an open camera tab, among those the tab lists for the role of its camera, whose panel shows
// its settings and sessions without starting anything. Picking a sky object is the palette's own entry, which selects it in the Sky. The last picks are kept per
// browser and break the ties of a ranking.

// Picks kept per browser for the ranking.
export const RECENT_COMMANDS = 5

// Kind of an entry, its heading in the palette.
export type CommandKind = 'Workspace' | 'Tool' | 'Settings' | 'Image tool' | 'Camera tool'

// What an entry does: navigate to a route, or open a tool of the viewer on a document or a camera tab.
export type CommandAction = { readonly kind: 'navigate'; readonly route: Route } | { readonly kind: 'imageTool'; readonly key?: string; readonly tool: ImageToolId } | { readonly kind: 'cameraTool'; readonly connectionId: string; readonly deviceId: string; readonly tool: ImageToolId }

// Entry of the palette.
export interface CommandEntry {
	// Identity of the entry, kept in the recent picks.
	readonly id: string
	readonly label: string
	readonly kind: CommandKind
	// Words that also find it, such as the summary and the keywords of a tool.
	readonly keywords?: string
	// Word of its readiness, such as Needs site; absent when ready.
	readonly hint?: string
	readonly action: CommandAction
}

// Camera tab of Capture, which lists the camera tools of its camera.
export interface CommandCameraTab {
	readonly connectionId: string
	readonly deviceId: string
	// Name of the camera.
	readonly name: string
	// Role of the camera in the Equipment Setup, whose operations its tab lists; absent lists every operation.
	readonly role?: CameraRole
}

// What the entries depend on: the camera tabs open, the document shown in the viewer, the settings section names, and the
// readiness word of each tool.
export interface CommandContext {
	readonly cameras: readonly CommandCameraTab[]
	// Key of the document the viewer shows; absent when none is open.
	readonly document?: string
	readonly sectionLabels: Readonly<Record<SettingsSectionId, string>>
	readonly readiness: (id: ToolId) => string | undefined
}

// Destinations and pages, in the order of the navigation, with their names.
const PAGES: readonly (readonly [string, Route])[] = [...WORKSPACE_IDS.map((workspace) => [WORKSPACE_LABELS[workspace], { workspace }] as const), ['Settings', { workspace: 'settings' }], ['About', { workspace: 'about' }]]

// Every tool the palette lists: the tabs of Planner and Darkroom, then the catalog of Tools in its groups.
const TOOLS: readonly ToolId[] = [...Object.values(WORKSPACE_TABS).flatMap((tabs) => tabs.map((tab) => tab.tool)), ...TOOL_GROUPS.flatMap((group) => group.tools)]

// Returns every entry of the palette in a context.
export function commandEntries(context: CommandContext): CommandEntry[] {
	const entries: CommandEntry[] = PAGES.map(([label, route]) => ({ id: `page:${route.workspace}`, label, kind: 'Workspace', action: { kind: 'navigate', route } }))

	for (const id of TOOLS) {
		const tool = TOOL_DEFINITIONS[id]
		if (toolStatus(tool) !== 'available') continue
		const hint = context.readiness(id)
		entries.push({ id: `tool:${id}`, label: tool.label, kind: 'Tool', keywords: `${tool.summary} ${tool.keywords.join(' ')}`, ...(hint && { hint }), action: { kind: 'navigate', route: toolRoute(id) } })
	}

	for (const section of SETTINGS_SECTION_IDS) entries.push({ id: `settings:${section}`, label: `Settings: ${context.sectionLabels[section]}`, kind: 'Settings', action: { kind: 'navigate', route: { workspace: 'settings', section } } })

	for (const id of IMAGE_TOOLS) {
		const tool = IMAGE_TOOL_DEFINITIONS[id]
		if (tool.category === 'image') entries.push({ id: `image:${id}`, label: tool.label, kind: 'Image tool', action: { kind: 'imageTool', ...(context.document !== undefined && { key: context.document }), tool: id } })
	}

	for (const camera of context.cameras) {
		for (const id of cameraToolsFor(camera.role)) {
			const tool = IMAGE_TOOL_DEFINITIONS[id]
			entries.push({ id: `camera:${camera.connectionId}:${camera.deviceId}:${id}`, label: `${tool.label}: ${camera.name}`, kind: 'Camera tool', action: { kind: 'cameraTool', connectionId: camera.connectionId, deviceId: camera.deviceId, tool: id } })
		}
	}

	return entries
}

// Returns whether every character of query appears in text in order.
function subsequence(text: string, query: string) {
	let at = 0
	for (const character of query) {
		at = text.indexOf(character, at)
		if (at < 0) return false
		at++
	}
	return true
}

// Returns the score of an entry for a folded query: 3 when every word of the query starts a word of its label, 2 when
// every word starts a word of its label or keywords, 1 when the query is a subsequence of its label, else 0.
function scoreOf(entry: CommandEntry, words: readonly string[], query: string) {
	const label = foldText(entry.label)
	const labelWords = label.split(/[\s:]+/).filter(Boolean)
	const allWords = [
		...labelWords,
		...foldText(entry.keywords ?? '')
			.split(/\s+/)
			.filter(Boolean),
	]
	if (words.every((word) => labelWords.some((each) => each.startsWith(word)))) return 3
	if (words.every((word) => allWords.some((each) => each.startsWith(word)))) return 2
	return subsequence(label.replaceAll(/\s+/g, ''), query.replaceAll(/\s+/g, '')) ? 1 : 0
}

// Returns the entries a query finds, best first: words that start words of the label, then of the label or keywords,
// then the query as a subsequence of the label; a recent pick first within a score, the more recent the earlier, then
// the order of the entries. An empty query lists the recent picks, then every entry.
export function rankCommands(entries: readonly CommandEntry[], query: string, recent: readonly string[]): CommandEntry[] {
	const folded = foldText(query).trim()
	const words = folded.split(/\s+/).filter(Boolean)
	const recency = (entry: CommandEntry) => {
		const index = recent.indexOf(entry.id)
		return index < 0 ? recent.length : index
	}
	const scored = entries.map((entry, index) => ({ entry, index, score: words.length === 0 ? 1 : scoreOf(entry, words, folded) }))
	return scored
		.filter((each) => each.score > 0)
		.sort((a, b) => b.score - a.score || recency(a.entry) - recency(b.entry) || a.index - b.index)
		.map((each) => each.entry)
}

// Picks of this browser, newest first.
export interface CommandPaletteState {
	recent: string[]
}

// Picks of the tab, kept by commandPaletteEntry.
export const commandPalette = proxy<CommandPaletteState>({ recent: [] })

// Records a pick, newest first, keeping RECENT_COMMANDS.
export function rememberCommand(state: CommandPaletteState, id: string) {
	state.recent = [id, ...state.recent.filter((each) => each !== id)].slice(0, RECENT_COMMANDS)
}

// Keeps the picks of this browser.
export function commandPaletteEntry(state: CommandPaletteState): ViewEntry {
	return {
		name: 'commandPalette',
		store: state,
		restore: (value) => {
			if (Array.isArray(value)) state.recent = value.filter((each): each is string => typeof each === 'string').slice(0, RECENT_COMMANDS)
		},
		value: () => (state.recent.length > 0 ? [...state.recent] : undefined),
	}
}
