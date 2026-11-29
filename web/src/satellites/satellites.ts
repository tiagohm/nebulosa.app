import type { SatelliteAutoDownloadRequest, SatelliteRefreshResponse, SatelliteSourcesSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'

// Mirror of the artificial satellite catalog of the server: the download state of its CelesTrak sources, fed by
// GET /api/satellites/sources and the satellites:changed events, the downloads this tab asks for, and the choice of the
// groups downloaded automatically. The catalog and its fair-use rules are the server's; a download refused for its
// interval or a block only shows why. The revision of the last change seen is what the views of the tool and the Sky
// watch to read their own data again.

// Catalog sources known to the tab and the downloads in flight.
export interface SatelliteCatalogState {
	// Revision of the catalog seen last, from an event or a download of this tab; views read their data again when it
	// changes.
	revision: number
	// Sources of the server; absent before the first snapshot.
	snapshot?: SatelliteSourcesSnapshot
	// Downloads in flight, by source key.
	downloading: Record<string, true>
	// Why the last download of a source failed or was refused, by source key.
	errors: Record<string, string>
}

// Catalog sources of the server, shared by every view of the tab.
export const satelliteCatalogState = proxy<SatelliteCatalogState>({ revision: 0, downloading: {}, errors: {} })

// Generation of the latest snapshot request; an older response is dropped.
let generation = 0

// Fetches the sources again, with the revision of the catalog; called on every socket (re)open and after every change
// of the catalog, since a download of another tab changes them.
export async function refreshSatelliteCatalog(state: SatelliteCatalogState, request: ApiFetch = browserFetch) {
	const current = ++generation

	try {
		const response = await request('/api/satellites/sources')
		if (!response.ok || current !== generation) return
		const snapshot = (await response.json()) as SatelliteSourcesSnapshot
		if (current !== generation) return
		// The latest read names the revision of the server, also once it restarted with another one.
		state.snapshot = snapshot
		state.revision = snapshot.revision
	} catch {
		// The server is unreachable; the next socket open refreshes the sources.
	}
}

// Applies the sources a command answered with, unless a newer change already reached the tab, as a download of another
// source finishing meanwhile does; an older answer would move the revision back. A refresh still in flight is dropped,
// since its answer may be older still.
function applyAnswer(state: SatelliteCatalogState, snapshot: SatelliteSourcesSnapshot) {
	if (snapshot.revision < state.revision) return
	++generation
	state.snapshot = snapshot
	state.revision = snapshot.revision
}

// Applies a change of the catalog: its revision, then the sources read again. Any other event is ignored.
export function handleSatelliteEvent(state: SatelliteCatalogState, event: ServerEvent, request: ApiFetch = browserFetch) {
	if (event.type !== 'satellites:changed') return
	state.revision = event.revision
	void refreshSatelliteCatalog(state, request)
}

// Asks the server to download a source now. Returns whether it was downloaded; a refusal (its interval, a block, a
// failure of CelesTrak) is kept in errors with the server's reason, and the sources are read again to show its state.
export async function downloadSatelliteSource(state: SatelliteCatalogState, sourceKey: string, request: ApiFetch = browserFetch) {
	if (state.downloading[sourceKey]) return false
	state.downloading[sourceKey] = true
	delete state.errors[sourceKey]

	try {
		const response = await request(`/api/satellites/sources/${encodeURIComponent(sourceKey)}/refresh`, jsonInit('POST'))

		if (!response.ok) {
			state.errors[sourceKey] = await responseError(response)
			void refreshSatelliteCatalog(state, request)
			return false
		}

		const { snapshot } = (await response.json()) as SatelliteRefreshResponse
		applyAnswer(state, snapshot)
		return true
	} catch {
		state.errors[sourceKey] = 'The server could not be reached'
		return false
	} finally {
		delete state.downloading[sourceKey]
	}
}

// Asks the server to download a group automatically, or no longer: at the start of the server and every 6 hours, within
// the fair-use interval of the group. Returns whether the server took the choice; a failure is kept in errors by the
// source key of the group.
export async function setSatelliteAutoDownload(state: SatelliteCatalogState, sourceKey: string, enabled: boolean, request: ApiFetch = browserFetch) {
	delete state.errors[sourceKey]

	try {
		const response = await request(`/api/satellites/sources/${encodeURIComponent(sourceKey)}/auto-download`, jsonInit('PUT', { enabled } satisfies SatelliteAutoDownloadRequest))

		if (!response.ok) {
			state.errors[sourceKey] = await responseError(response)
			return false
		}

		const snapshot = (await response.json()) as SatelliteSourcesSnapshot
		applyAnswer(state, snapshot)
		return true
	} catch {
		state.errors[sourceKey] = 'The server could not be reached'
		return false
	}
}
