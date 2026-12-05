import { useEffect, useId, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { useActiveSite, useDisplayZone } from '../../location/useLocation'
import { activeProfile, closeApproachPreferences, profileState } from '../../profile/profile'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { IconButton } from '../../ui/IconButton'
import { Notice } from '../../ui/Notice'
import { closeApproachDraftPending, type CloseApproachesState, closeApproachesState, consumeCloseApproachHandoff, describeCloseApproachFilters, loadCloseApproaches, openCloseApproaches } from './closeapproaches'
import { CloseApproachFilters, CloseApproachSearchButton } from './CloseApproachFilters'
import { CloseApproachInspector } from './CloseApproachInspector'
import { CloseApproachObservability, CloseApproachSkyActions } from './CloseApproachObservability'
import { CloseApproachTable } from './CloseApproachTable'

// Close Approaches tool: browses the close encounters of asteroids and comets that JPL publishes and opens the object
// behind one. It reads the server and commands nothing. The contextual panel holds the filters and the inspector of the
// encounter selected: selecting an encounter shows the inspector, opening the drawer below the wide breakpoint, and a
// search that runs closes the drawer, so the page owns the screen; the header names the search of the page shown where there is room, and
// Refresh asks JPL again for it. A close approach is not a measure of risk, and the tool never presents it as one.
// Times are shown in the profile's display zone against the active observing site, which the Observability section and
// the Sky handoff observe from. An object handed over by another tool opens on its next close approach.

// Close Approaches tool.
export function CloseApproaches() {
	const profiles = useSnapshot(profileState)
	const state = useSnapshot(closeApproachesState) as CloseApproachesState
	const { selected, handoffNotice, filters, loading } = state
	const preferences = closeApproachPreferences(activeProfile(profiles).settings)
	const site = useActiveSite()
	const zone = useDisplayZone(site)
	const panelState = useWorkspacePanel('tools', selected ? 'context' : 'filters')
	const formId = useId()
	// Encounter the inspector was last shown for.
	const shownSelection = useRef(selected)

	// Runs the first search of the tab, and selects the approach of an object another tool handed over.
	useEffect(() => {
		void openCloseApproaches(closeApproachesState, preferences)
		void consumeCloseApproachHandoff(closeApproachesState)
	}, [])

	// Shows the inspector for each new selection, the same encounter chosen again included, since it is a new snapshot:
	// in the docked panel as it is, in the drawer by opening it.
	useEffect(() => {
		if (!selected || selected === shownSelection.current) return
		shownSelection.current = selected
		if (panelState.docked) panelState.setView('context')
		else panelState.show('context')
	}, [selected])

	// Lets the page a search reads own the screen: the drawer closes, the docked panel keeps the filters.
	function searched() {
		if (!panelState.docked) panelState.setOpen(false)
	}

	const inspector = selected && (
		<CloseApproachInspector
			approach={selected}
			zone={zone}
			distanceDisplay={preferences.distanceDisplay}
			actions={(body) => <CloseApproachSkyActions body={body} time={selected.time} site={site} />}
			observability={(body) => <CloseApproachObservability body={body} time={selected.time} site={site} timeZone={zone.zone} distanceDisplay={preferences.distanceDisplay} />}
		/>
	)

	// Search of the page shown, named in the header.
	const shown = filters && describeCloseApproachFilters(filters)
	const actions = <IconButton icon="refresh" label={loading ? 'Refresh (reading the page from JPL)' : !filters ? 'Refresh (nothing to refresh yet)' : 'Refresh: reads the page shown from JPL again'} disabled={!filters || loading} onClick={() => void loadCloseApproaches(closeApproachesState, true)} />

	return (
		<WorkspaceLayout
			workspace="tools"
			title="Close Approaches"
			actions={actions}
			compactActions
			panel={{ title: 'Encounter', content: inspector ?? <EmptyState title="No encounter selected" description="Select an encounter to see its object." /> }}
			filters={{ content: <CloseApproachFilters formId={formId} onSearched={searched} />, actions: <CloseApproachSearchButton formId={formId} />, pending: closeApproachDraftPending(state), summary: shown }}
			panelState={panelState}
		>
			<div className="flex h-full min-h-0 flex-col">
				{handoffNotice && (
					<div className="flex-none border-b border-line-100 px-4 py-2">
						<Notice>{handoffNotice}</Notice>
					</div>
				)}
				<CloseApproachTable timeZone={zone.zone} preferences={preferences} />
			</div>
		</WorkspaceLayout>
	)
}
