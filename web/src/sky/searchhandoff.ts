import type { SkySearchResult } from 'api'
import { proxy } from 'valtio'
import { navigate, type RouteState, routeState } from '../shell/route'

// Handoff of an object found outside the Sky workspace, such as by the command palette, to the Sky, which selects it
// once as its own search would: the result and when it was handed (Unix ms), which tells two handoffs apart.

// Object handed to the Sky.
export interface SkySearchHandoff {
	pending?: { readonly result: SkySearchResult; readonly at: number }
}

// Handoff of the tab.
export const skySearchHandoff = proxy<SkySearchHandoff>({})

// Shows the Sky workspace with a search result selected there.
export function openSkySearchResult(result: SkySearchResult, state: SkySearchHandoff = skySearchHandoff, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.pending = { result, at: Date.now() }
	navigate(route, { workspace: 'sky' }, history)
}

// Takes the result handed to the Sky, if any, so it is selected once.
export function takeSkySearchHandoff(state: SkySearchHandoff = skySearchHandoff): SkySearchResult | undefined {
	const result = state.pending?.result
	state.pending = undefined
	return result && (JSON.parse(JSON.stringify(result)) as SkySearchResult)
}
