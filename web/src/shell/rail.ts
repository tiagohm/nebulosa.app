import { proxy } from 'valtio'
import type { ViewEntry } from '../profile/view'

// Width of the navigation rail of this browser: expanded, with the name of each destination beside its icon under the
// headings of the groups, or collapsed, with the name under each icon. The choice belongs to the browser, kept across
// its restarts, never to the profile, like the red night mode. Without a choice the rail follows the room: expanded
// from 1280 px, collapsed below. Below 1024 px it is always collapsed, and on a phone there is no rail at all.

// Choice of this browser for the rail.
export interface RailState {
	// Whether the rail is collapsed; absent while the browser never chose, which follows the width of the window.
	collapsed?: boolean
}

// Rail of the tab, whose choice is kept by railEntry.
export const railState = proxy<RailState>({})

// Returns whether the rail is drawn collapsed: always below 1024 px (not wide), else as the browser chose, else
// collapsed below 1280 px (not roomy).
export function railCollapsed(choice: boolean | undefined, wide: boolean, roomy: boolean): boolean {
	if (!wide) return true
	return choice ?? !roomy
}

// Keeps the choice of this browser for the rail.
export function railEntry(state: RailState): ViewEntry {
	return {
		name: 'rail',
		store: state,
		restore: (value) => {
			if (typeof value === 'boolean') state.collapsed = value
		},
		value: () => state.collapsed,
	}
}
