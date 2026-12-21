import type { SkySearchResult } from 'api'
import { cn } from 'cn'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { useWatchedDevices } from '../equipment/useEquipment'
import { cameraOperationContext } from '../images/cameracontext'
import { documentOf, documentScope, imagesState, selectImage, selectImageTool } from '../images/images'
import { openCameraTool } from '../images/opencameratool'
import { activeProfile, profileState } from '../profile/profile'
import { SECTION_LABELS } from '../settings/SettingsPage'
import { openSkySearchResult } from '../sky/searchhandoff'
import { searchSky } from '../sky/sky'
import { toolReadiness } from '../tools/readiness'
import { TOOL_DEFINITIONS, toolStatus } from '../tools/tools'
import { useToolReadinessContext } from '../tools/ToolsWorkspace'
import { Modal } from '../ui/Modal'
import { TextInput } from '../ui/TextInput'
import { type CommandAction, type CommandEntry, commandEntries, commandPalette, rankCommands, rememberCommand } from './commands'
import { navigate, routeState, toolRoute } from './route'

// Command palette: a modal opened by Ctrl+K (⌘K on macOS) or the search button of the top bar that finds a place of the
// app by a few letters and goes there: a workspace, a page, a tool, a settings section, an image tool, a camera tool of
// an open camera tab among those the role of its camera lists, or a sky object of the local catalog, which the Sky then shows selected. It only navigates: no
// entry starts, stops, or changes an operation. Arrow keys move the choice, Enter goes, Escape closes.

// Entries listed at most.
const MAX_SHOWN = 12

// Sky objects listed at most, and the pause after the last keystroke before they are searched, in milliseconds.
const MAX_SKY_RESULTS = 8
const SKY_SEARCH_DELAY_MS = 200

// Shortest query that searches the sky.
const SKY_SEARCH_MIN_LENGTH = 2

// One row of the palette: an entry, or a sky object.
type PaletteRow = { readonly kind: 'entry'; readonly entry: CommandEntry } | { readonly kind: 'sky'; readonly result: SkySearchResult }

// Runs the action of an entry: navigation only.
function run(action: CommandAction) {
	if (action.kind === 'navigate') navigate(routeState, action.route)
	else if (action.kind === 'cameraTool') openCameraTool(action.connectionId, action.deviceId, action.tool)
	else {
		const document = action.key === undefined ? undefined : documentOf(imagesState, action.key)

		if (document) {
			selectImage(imagesState, document.key)
			selectImageTool(imagesState, document.key, action.tool)
		}

		// The tool opens where its document is shown: a camera tab in Capture, a file, or none yet, in Darkroom.
		navigate(routeState, document && documentScope(document) === 'camera' ? { workspace: 'capture' } : toolRoute('image-files'))
	}
}

// Command palette, opened by its owner.
export function CommandPalette({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
	return open ? <PaletteBody onClose={onClose} /> : null
}

// Body of the open palette, which starts empty each time it opens.
function PaletteBody({ onClose }: { readonly onClose: () => void }) {
	const [query, setQuery] = useState('')
	const [chosen, setChosen] = useState(0)
	const [sky, setSky] = useState<readonly SkySearchResult[]>([])
	const { documents, activeKey } = useSnapshot(imagesState)
	const { recent } = useSnapshot(commandPalette)
	const readinessContext = useToolReadinessContext()
	const list = useRef<HTMLUListElement>(null)
	const profile = activeProfile(useSnapshot(profileState))
	const devices = useWatchedDevices()
	const cameras = documents.flatMap((document) => {
		if (document.source.kind !== 'camera') return []
		const role = cameraOperationContext(document, profile, devices)?.role
		return [{ connectionId: document.source.connectionId, deviceId: document.source.deviceId, name: document.name, ...(role && { role }) }]
	})
	const entries = commandEntries({ cameras, ...(activeKey !== undefined && { document: activeKey }), sectionLabels: SECTION_LABELS, readiness: (id) => toolReadiness(id, toolStatus(TOOL_DEFINITIONS[id]) === 'planned', readinessContext)?.label })
	const rows: PaletteRow[] = [
		...rankCommands(entries, query, recent)
			.slice(0, MAX_SHOWN)
			.map((entry) => ({ kind: 'entry' as const, entry })),
		...sky.map((result) => ({ kind: 'sky' as const, result })),
	]
	const index = Math.min(chosen, Math.max(0, rows.length - 1))

	// Searches the sky catalog shortly after the query changes.
	useEffect(() => {
		const text = query.trim()
		if (text.length < SKY_SEARCH_MIN_LENGTH) {
			setSky([])
			return undefined
		}

		const controller = new AbortController()
		const timer = setTimeout(() => {
			searchSky(text, controller.signal).then(
				(results) => setSky(results.slice(0, MAX_SKY_RESULTS)),
				() => setSky([]),
			)
		}, SKY_SEARCH_DELAY_MS)

		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [query])

	// Keeps the row chosen in view.
	useEffect(() => {
		list.current?.querySelector(`[data-row="${index}"]`)?.scrollIntoView({ block: 'nearest' })
	}, [index])

	// Goes where a row leads and closes the palette.
	function pick(row: PaletteRow) {
		onClose()

		if (row.kind === 'sky') openSkySearchResult(row.result)
		else {
			rememberCommand(commandPalette, row.entry.id)
			run(row.entry.action)
		}
	}

	// Moves the choice with the arrow keys and goes with Enter.
	function handleKeyDown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault()
			if (rows.length > 0) setChosen((index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
		} else if (event.key === 'Enter' && rows[index]) {
			event.preventDefault()
			pick(rows[index])
		}
	}

	return (
		<Modal open title="Go to" className="w-full max-w-lg" onClose={onClose}>
			<div className="flex min-h-0 flex-col gap-2" onKeyDown={handleKeyDown}>
				<TextInput
					data-autofocus
					placeholder="A workspace, tool, setting, camera tool, or sky object"
					value={query}
					onChange={(event) => {
						setQuery(event.target.value)
						setChosen(0)
					}}
				/>
				<ul ref={list} className="m-0 flex max-h-96 list-none flex-col overflow-y-auto p-0">
					{rows.map((row, at) => (
						<li key={row.kind === 'entry' ? row.entry.id : `sky:${row.result.name}:${at}`}>
							<button
								type="button"
								data-row={at}
								onMouseMove={() => setChosen(at)}
								onClick={() => pick(row)}
								className={cn('flex w-full cursor-pointer items-baseline gap-3 rounded-sm border-0 bg-transparent px-2 py-1.5 text-left text-sm', at === index ? 'bg-accent-subtle text-accent' : 'text-ink-100 hover:bg-base-300')}
							>
								<span className="min-w-0 flex-1 truncate">{row.kind === 'entry' ? row.entry.label : row.result.name}</span>
								{row.kind === 'entry' && row.entry.hint && <span className="flex-none text-xs text-ink-300">{row.entry.hint}</span>}
								<span className="flex-none text-xs text-ink-300">{row.kind === 'entry' ? row.entry.kind : `Sky · ${row.result.typeName}`}</span>
							</button>
						</li>
					))}
					{rows.length === 0 && <li className="px-2 py-1.5 text-sm text-ink-300">Nothing found.</li>}
				</ul>
			</div>
		</Modal>
	)
}

// Returns whether a key press opens the palette: Ctrl+K, or ⌘K on macOS.
export function opensPalette(event: Pick<globalThis.KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
	return event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
}
