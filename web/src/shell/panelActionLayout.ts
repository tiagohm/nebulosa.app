import type { IconName } from '../ui/Icon'

// Actions of a contextual panel's subject, shown as icon buttons on their own row of the panel's header: what an action
// is, and which of them fit the row, the rest going into a More menu at its end.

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
	// Whether the action always keeps its button rather than going into the More menu, such as the operation of the panel.
	readonly pinned?: boolean
}

// Actions shown as buttons on the row, and those listed in its More menu, both in the order given.
export interface PanelActionsLayout {
	// Actions with a button.
	readonly shown: readonly PanelAction[]
	// Actions in the More menu; empty when every action has a button.
	readonly overflow: readonly PanelAction[]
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
// action keeps its button when all fit; otherwise the More button takes the last place, the pinned actions keep theirs,
// and the others fill the places left in the order given, which is their priority. The order of the buttons never
// changes, so an action stays where it was when another becomes available.
export function fitPanelActions(actions: readonly PanelAction[], width: number, size: number, gap: number): PanelActionsLayout {
	const places = buttonsThatFit(width, size, gap)
	if (actions.length <= places) return { shown: actions, overflow: [] }

	let free = Math.max(0, places - 1 - actions.filter((action) => action.pinned).length)
	const kept = new Set<string>()

	for (const action of actions) {
		if (action.pinned) kept.add(action.id)
		else if (free > 0) {
			kept.add(action.id)
			free--
		}
	}

	return { shown: actions.filter((action) => kept.has(action.id)), overflow: actions.filter((action) => !kept.has(action.id)) }
}
