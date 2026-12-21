import { useEffect, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { openObservingSites, type SiteLocation } from '../../location/site'
import { activeProfile, minorBodyFinderPreferences, profileState } from '../../profile/profile'
import { EmptyState, type WorkspacePanelState } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { MinorBodyCatalog } from './MinorBodyCatalog'
import { MinorBodyCatalogInspector } from './MinorBodyCatalogInspector'
import { describeMinorBodyCatalogFilters, describeMinorBodyFilters, draftLens, initialDraft, type MinorBodyFinderState, minorBodyFinderState, settleOpeningEvening } from './minorbodyfinder'
import { MinorBodyFinderInspector } from './MinorBodyFinderInspector'
import { MinorBodyFinderTable } from './MinorBodyFinderTable'

// Asteroids and comets of the Observing Planner's Discover: the asteroids and comets JPL predicts observable from the
// active observing site on a night, which can be narrowed to the recent discoveries; with the night left out, the same
// filters list the bodies first observed within a span of days without a night. It reads the server and commands
// nothing: a selected object is handed to the Sky, a plan of the Observing Planner, the Orbital Mechanics Explorer, Close
// Approaches, or the SPICE Kernel Library by its SPK-ID. A search runs only when asked, since a broad one is slow at JPL.
// The planner's contextual panel holds the filters (MinorBodyFinderFilters) and the inspector of the object selected
// (MinorBodyInspector): selecting a row shows the inspector, opening the drawer below the wide breakpoint, and a search
// that runs closes the drawer, so the list owns the screen. Without an observing site the night only says how to set
// one, and the recent discoveries stay a click away. The list opens on the coming evening once the Sun has risen at the
// site. Times are shown in the profile's display zone against the site.

// Span of "First observed" the recent discoveries open with when none is chosen, in days.
const RECENT_DAYS = 30

// Whether the draft of the tab was set from the profile and tonight once, so a return keeps what was edited.
let draftOpened = false

interface MinorBodyDiscoveryProps {
	// Active observing site; undefined without one, which leaves the recent discoveries only.
	readonly site?: SiteLocation
	// IANA zone the times are shown in.
	readonly timeZone: string
	// Contextual panel of the planner, whose filters and inspector the list opens.
	readonly panelState: WorkspacePanelState
}

// Returns the search of the list shown in words, for the summary of the filters; undefined before any search.
export function minorBodySearchSummary(state: Pick<MinorBodyFinderState, 'listed' | 'search' | 'catalogSearch'>) {
	return state.listed === 'night' ? state.search && describeMinorBodyFilters(state.search.filters) : state.catalogSearch && describeMinorBodyCatalogFilters(state.catalogSearch)
}

// Whether an object of the list shown is selected, which the inspector of the panel shows.
export function minorBodySelected(state: Pick<MinorBodyFinderState, 'listed' | 'selected' | 'catalogSelected'>) {
	return (state.listed === 'recent' ? state.catalogSelected : state.selected) !== undefined
}

// List of the asteroids and comets of Discover.
export function MinorBodyDiscovery({ site, timeZone, panelState }: MinorBodyDiscoveryProps) {
	const profiles = useSnapshot(profileState)
	const state = useSnapshot(minorBodyFinderState) as MinorBodyFinderState
	const { selected, listed, catalogSelected, draft } = state
	// Selection the inspector was last shown for; undefined until the first selection after the list opened.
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

	// Leaves the night out of the draft, with a span of first observation, to list the recent discoveries without a site,
	// and shows the filters to search them with.
	function listRecent() {
		const edited = minorBodyFinderState.draft
		edited.firstObservedWithinDays ??= RECENT_DAYS
		edited.observableOnly = false
		panelState.show('filters')
	}

	const openFilters = () => panelState.show('filters')

	if (!site && listed === 'night' && draftLens(draft) === 'night') {
		return (
			<EmptyState
				title="Needs an observing site"
				description="Which asteroids and comets are observable depends on where you observe. Set the site, or list the recent discoveries, which need no night."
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
	}

	return <div className="flex flex-col overflow-hidden rounded-md border border-line-100">{listed === 'recent' || !site ? <MinorBodyCatalog timeZone={timeZone} site={site} onOpenFilters={openFilters} /> : <MinorBodyFinderTable timeZone={timeZone} site={site} onOpenFilters={openFilters} />}</div>
}

// Inspector of the asteroid or comet selected in Discover, for the contextual panel; an empty state while none is.
export function MinorBodyInspector({ site, timeZone }: Pick<MinorBodyDiscoveryProps, 'site' | 'timeZone'>) {
	const state = useSnapshot(minorBodyFinderState) as MinorBodyFinderState
	const { selected, result, search, listed, catalogSelected } = state
	if (listed === 'recent' && catalogSelected) return <MinorBodyCatalogInspector row={catalogSelected} site={site} timeZone={timeZone} />
	if (listed === 'night' && site && selected && result) return <MinorBodyFinderInspector row={selected} night={result.night} site={search?.site ?? site} timeZone={timeZone} />
	return <EmptyState title="No object selected" description="Select a row to see its object." />
}
