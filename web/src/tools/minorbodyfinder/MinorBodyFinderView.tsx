import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { openObservingSites } from '../../location/site'
import { useActiveSite, useDisplayZone } from '../../location/useLocation'
import { activeProfile, minorBodyFinderPreferences, profileState } from '../../profile/profile'
import { useMediaQuery, WIDE_SCREEN } from '../../shell/useMediaQuery'
import { EmptyState, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { MinorBodyCatalog } from './MinorBodyCatalog'
import { MinorBodyCatalogInspector } from './MinorBodyCatalogInspector'
import { draftLens, initialDraft, type MinorBodyFinderState, minorBodyFinderState, settleOpeningEvening } from './minorbodyfinder'
import { MinorBodyFinderFilters } from './MinorBodyFinderFilters'
import { MinorBodyFinderInspector } from './MinorBodyFinderInspector'
import { MinorBodyFinderTable } from './MinorBodyFinderTable'

// Minor Bodies tool: lists the asteroids and comets JPL predicts observable from the active observing site on a night,
// which can be narrowed to the recent discoveries; with the night left out, the same filters list the bodies first
// observed within a span of days without a night. It reads the server and commands nothing: a selected object is handed
// to the Sky, the Observing Planner, the Orbital Mechanics Explorer, Close Approaches, or the SPICE Kernel Library by its
// SPK-ID. A search runs only when asked, since a broad one is slow at JPL. The inspector is the contextual panel on wide
// screens and covers the results below them; Back to Results uncovers them. Without an observing site the night only
// says how to set one, and the recent discoveries stay a click away. A new tab opens on the coming evening once the Sun
// has risen at the site. Times are shown in the profile's display zone against the site.

// Span of "First observed" the recent discoveries open with when none is chosen, in days.
const RECENT_DAYS = 30

// Whether the draft of the tab was set from the profile and tonight once, so a return to the tool keeps what was edited.
let draftOpened = false

// Minor Bodies tool.
export function MinorBodyFinder() {
	const profiles = useSnapshot(profileState)
	const { selected, result, search, listed, catalogSelected, draft } = useSnapshot(minorBodyFinderState) as MinorBodyFinderState
	const site = useActiveSite()
	const zone = useDisplayZone(site)
	const docked = useMediaQuery(WIDE_SCREEN)
	// Whether the results are uncovered below the wide breakpoint while a row stays selected.
	const [resultsShown, setResultsShown] = useState(false)
	const results = useRef<HTMLDivElement>(null)

	// Sets the draft of the tab to the evening and the filters of the profile, once a site names the evening, and then
	// moves it to the coming evening if the Sun has already risen.
	useEffect(() => {
		if (draftOpened || !site) return
		draftOpened = true
		const opened = initialDraft(Date.now(), site.timeZone, minorBodyFinderPreferences(activeProfile(profiles).settings))
		minorBodyFinderState.draft = opened
		void settleOpeningEvening(minorBodyFinderState, site, opened.eveningDate)
	}, [site?.timeZone])

	// Covers the results again for each selection.
	useEffect(() => setResultsShown(false), [selected, catalogSelected])

	// Uncovers the results and returns the focus to the row selected.
	function backToResults() {
		setResultsShown(true)
		requestAnimationFrame(() => results.current?.querySelector<HTMLElement>('tr[data-selected]')?.focus())
	}

	// Leaves the night out of the draft, with a span of first observation, to list the recent discoveries without a site.
	function listRecent() {
		const edited = minorBodyFinderState.draft
		edited.firstObservedWithinDays ??= RECENT_DAYS
		edited.observableOnly = false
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
		content = (
			<>
				<MinorBodyFinderFilters site={site} />
				{listed === 'recent' || !site ? <MinorBodyCatalog timeZone={zone.zone} site={site} /> : <MinorBodyFinderTable timeZone={zone.zone} site={site} />}
			</>
		)

		if (listed === 'recent') inspector = catalogSelected ? <MinorBodyCatalogInspector row={catalogSelected} site={site} timeZone={zone.zone} /> : undefined
		else if (site) inspector = selected && result ? <MinorBodyFinderInspector row={selected} night={result.night} site={search?.site ?? site} timeZone={zone.zone} /> : undefined
	}

	const covered = !docked && !!inspector && !resultsShown

	return (
		<WorkspaceLayout workspace="tools" title="Minor Bodies" panel={docked ? { title: 'Object', content: inspector ?? <EmptyState title="No object selected" description="Select a row to see its object." /> } : undefined}>
			<div className="relative h-full min-h-0">
				<div ref={results} className={covered ? 'invisible flex h-full min-h-0 flex-col' : 'flex h-full min-h-0 flex-col'}>
					{content}
				</div>
				{covered && (
					<div className="absolute inset-0 overflow-y-auto bg-base-000">
						<div className="border-b border-line-100 px-4 py-2">
							<Button variant="secondary" onClick={backToResults}>
								Back to Results
							</Button>
						</div>
						{inspector}
					</div>
				)}
			</div>
		</WorkspaceLayout>
	)
}
