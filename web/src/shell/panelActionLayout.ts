import type { IconName } from '../ui/Icon'

// Actions of a contextual panel's subject, shown as icon buttons in the panel's header: what an action is, which go on
// the title's line and which on the row under it, and which of those fit the row, the rest going into a More menu at its
// end.

// Action on the subject of a contextual panel, such as running its operation or opening another tool on it.
export interface PanelAction {
	// Key of the action, unique among the actions of the panel.
	readonly id: string
	// Icon of the action: the tool it opens for a handoff, play and stop for an operation of the panel.
	readonly icon: IconName
	// Icon drawn small in the corner of the icon, telling apart actions that share it, such as the Sky shown at a transit.
	readonly badge?: IconName
	// Name of the action: the tooltip of its button and its entry in the More menu.
	readonly label: string
	// Runs the action; a submit action has none, its form runs the search.
	readonly onClick?: () => void
	// Id of the form the action submits, such as the filters of a search.
	readonly form?: string
	// Whether the action cannot run now.
	readonly disabled?: boolean
	// Why the action cannot run, added to its tooltip while it is disabled.
	readonly reason?: string
	// Whether a toggle is on; plain actions leave it unset.
	readonly pressed?: boolean
	// Whether the icon is filled and in the accent color, a mark that is set, such as a favorite.
	readonly filled?: boolean
	// Whether the action is a main command of the panel, such as running its operation and stopping it, or its search: shown
	// on the title's line when there is room for it beside the title, and never in the More menu.
	readonly primary?: boolean
}

// Actions shown as buttons on the row, and those listed in its More menu, both in the order given.
export interface PanelActionsLayout {
	// Actions with a button.
	readonly shown: readonly PanelAction[]
	// Actions in the More menu; empty when every action has a button.
	readonly overflow: readonly PanelAction[]
}

// Actions of the header of a panel: on the title's line, and on the row under it, both in the order given.
export interface PanelHeaderActions {
	// Actions beside the title; empty when they go on the row.
	readonly title: readonly PanelAction[]
	// Actions on the row under the title; empty when there is none, which leaves the row out.
	readonly row: readonly PanelAction[]
}

// Places `actions` in the header of a panel: the primary actions on the title's line when all of them fit in `room` CSS
// pixels, the space the line leaves free beside the title's whole text, as buttons `size` CSS pixels square and `gap` CSS
// pixels apart; the others on the row under it. When the primary actions do not all fit, every action goes on the row, so
// they are never split between the two lines and the title is never cut short for them.
export function placePanelActions(actions: readonly PanelAction[], room: number, size: number, gap: number): PanelHeaderActions {
	const primary = actions.filter((action) => action.primary)
	if (primary.length === 0 || primary.length * size + (primary.length - 1) * gap > room) return { title: [], row: actions }
	return { title: primary, row: actions.filter((action) => !action.primary) }
}

// Returns the tooltip of an action: its label, and why it cannot run while it is disabled.
export function panelActionTitle(action: PanelAction): string {
	return action.disabled && action.reason ? `${action.label} (${action.reason})` : action.label
}

// Returns a sentence, such as the blocker of an operation its panel also shows in a notice, as the reason of a disabled
// action: its first letter in lower case unless it starts an acronym, without its final period; undefined stays so.
export function panelActionReason(sentence: string | undefined): string | undefined {
	if (!sentence) return undefined
	const fragment = sentence.endsWith('.') ? sentence.slice(0, -1) : sentence
	return /^[A-Z][A-Z]/.test(fragment) ? fragment : fragment.charAt(0).toLowerCase() + fragment.slice(1)
}

// Returns how many buttons of `size` CSS pixels, `gap` CSS pixels apart, fit in `width` CSS pixels; at least zero.
function buttonsThatFit(width: number, size: number, gap: number): number {
	return Math.max(0, Math.floor((width + gap) / (size + gap)))
}

// Fits `actions` into a row `width` CSS pixels wide, of buttons `size` CSS pixels square and `gap` CSS pixels apart. Every
// action keeps its button when all fit; otherwise the More button takes the last place, the primary actions keep theirs,
// and the others fill the places left in the order given, which is their priority. The order of the buttons never
// changes, so an action stays where it was when another becomes available.
export function fitPanelActions(actions: readonly PanelAction[], width: number, size: number, gap: number): PanelActionsLayout {
	const places = buttonsThatFit(width, size, gap)
	if (actions.length <= places) return { shown: actions, overflow: [] }

	let free = Math.max(0, places - 1 - actions.filter((action) => action.primary).length)
	const kept = new Set<string>()

	for (const action of actions) {
		if (action.primary) kept.add(action.id)
		else if (free > 0) {
			kept.add(action.id)
			free--
		}
	}

	return { shown: actions.filter((action) => kept.has(action.id)), overflow: actions.filter((action) => !kept.has(action.id)) }
}
