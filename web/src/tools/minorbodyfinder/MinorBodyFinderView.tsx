import { type ReactNode, useEffect, useId, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { openObservingSites } from '../../location/site'
import { useActiveSite, useDisplayZone } from '../../location/useLocation'
import { activeProfile, minorBodyFinderPreferences, profileState } from '../../profile/profile'
import { EmptyState, useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { MinorBodyCatalog } from './MinorBodyCatalog'
import { MinorBodyCatalogInspector } from './MinorBodyCatalogInspector'
import { describeMinorBodyCatalogFilters, describeMinorBodyFilters, draftLens, initialDraft, type MinorBodyFinderState, minorBodyDraftPending, minorBodyFinderState, settleOpeningEvening } from './minorbodyfinder'
import { MinorBodyFinderFilters, MinorBodySearchButton } from './MinorBodyFinderFilters'
import { MinorBodyFinderInspector } from './MinorBodyFinderInspector'
import { MinorBodyFinderTable } from './MinorBodyFinderTable'

// Minor Bodies tool: lists the asteroids and comets JPL predicts observable from the active observing site on a night,
// which can be narrowed to the recent discoveries; with the night left out, the same filters list the bodies first
// observed within a span of days without a night. It reads the server and commands nothing: a selected object is handed
// to the Sky, the Observing Planner, the Orbital Mechanics Explorer, Close Approaches, or the SPICE Kernel Library by its
// SPK-ID. A search runs only when asked, since a broad one is slow at JPL. The contextual panel holds the filters and
// the inspector of the object selected: selecting a row shows the inspector, opening the drawer below the wide
// breakpoint, and a search that runs closes the drawer, so the list owns the screen; the header names the search of the
// list shown where there is room. Without an observing site the night only says how to set one, and the recent discoveries stay a click
// away. A new tab opens on the coming evening once the Sun has risen at the site. Times are shown in the profile's
// display zone against the site.

// Span of "First observed" the recent discoveries open with when none is chosen, in days.
const RECENT_DAYS = 30

// Whether the draft of the tab was set from the profile and tonight once, so a return to the tool keeps what was edited.
let draftOpened = false

// Minor Bodies tool.
export function MinorBodyFinder() {
	const profiles = useSnapshot(profileState)
	const state = useSnapshot(minorBodyFinderState) as MinorBodyFinderState
	const { selected, result, search, listed, catalogSelected, catalogSearch, draft } = state
	const site = useActiveSite()
	const zone = useDisplayZone(site)
	const panelState = useWorkspacePanel('tools', selected || catalogSelected ? 'context' : 'filters')
	const formId = useId()
	// Selection the inspector was last shown for; undefined until the first selection after the tool opened.
	const shownSelection = useRef<unknown>(selected ?? catalogSelected)

	// Sets the draft of the tab to the evening and the filters of the profile, once a site names the evening, and then
	// moves it to the coming evening if the Sun has already risen.
	useEffect(() => {
		if (draftOpened || !site) return
		draftOpened = true
		const opened = initialDraft(Date.now(), site.timeZone, minorBodyFinderPreferences(activeProfile(profiles).settings))
		minorBodyFinderState.draft = opened
		void settleOpeningEvening(minorBodyFinderState, site, opened.eveningDate)
	}, [site?.timeZone])

	// Shows the inspector for each new selection, the same row chosen again included, since it is a new snapshot: in the
	// docked panel as it is, in the drawer by opening it.
	const selection = listed === 'recent' ? catalogSelected : selected
	useEffect(() => {
		if (!selection || selection === shownSelection.current) return
		shownSelection.current = selection
		if (panelState.docked) panelState.setView('context')
		else panelState.show('context')
	}, [selection])

	// Lets the list a search reads own the screen: the drawer closes, the docked panel keeps the filters.
	function searched() {
		if (!panelState.docked) panelState.setOpen(false)
	}

	// Leaves the night out of the draft, with a span of first observation, to list the recent discoveries without a site,
	// and shows the filters to search them with.
	function listRecent() {
		const edited = minorBodyFinderState.draft
		edited.firstObservedWithinDays ??= RECENT_DAYS
		edited.observableOnly = false
		panelState.show('filters')
	}

	let content: ReactNode
	let inspector: ReactNode

	if (!site && listed === 'night' && draftLens(draft) === 'night') {
		content = (
			<EmptyState
				title="Needs an observing site"
				description="Which asteroids and comets are observable depends on where you observe. Set the observing site of this profile, or list the recent discoveries, which need no night."
				action={
					<div className="flex flex-wrap justify-center gap-2">
						<Button variant="secondary" onClick={listRecent}>
							List Recent Discoveries
						</Button>
						<Button onClick={() => openObservingSites()}>Set Location</Button>
					</div>
				}
			/>
		)
	} else {
		const openFilters = () => panelState.show('filters')
		content = listed === 'recent' || !site ? <MinorBodyCatalog timeZone={zone.zone} site={site} onOpenFilters={openFilters} /> : <MinorBodyFinderTable timeZone={zone.zone} site={site} onOpenFilters={openFilters} />

		if (listed === 'recent') inspector = catalogSelected ? <MinorBodyCatalogInspector row={catalogSelected} site={site} timeZone={zone.zone} /> : undefined
		else if (site) inspector = selected && result ? <MinorBodyFinderInspector row={selected} night={result.night} site={search?.site ?? site} timeZone={zone.zone} /> : undefined
	}

	// Search of the list shown, named in the header.
	const shown = listed === 'night' ? search && describeMinorBodyFilters(search.filters) : catalogSearch && describeMinorBodyCatalogFilters(catalogSearch)

	return (
		<WorkspaceLayout
			workspace="tools"
			title="Minor Bodies"
			panel={{ title: 'Object', content: inspector ?? <EmptyState title="No object selected" description="Select a row to see its object." /> }}
			filters={{ content: <MinorBodyFinderFilters formId={formId} site={site} onSearched={searched} />, actions: <MinorBodySearchButton formId={formId} />, pending: minorBodyDraftPending(state), summary: shown }}
			panelState={panelState}
		>
			<div className="flex h-full min-h-0 flex-col">{content}</div>
		</WorkspaceLayout>
	)
}
