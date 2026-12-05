import { useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { openObservingSites } from '../../location/site'
import { useActiveSite, useDisplayZone } from '../../location/useLocation'
import { activeProfile, minorBodyFinderPreferences, profileState } from '../../profile/profile'
import { useMediaQuery, WIDE_SCREEN } from '../../shell/useMediaQuery'
import { EmptyState, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { initialDraft, type MinorBodyFinderState, minorBodyFinderState } from './minorbodyfinder'
import { MinorBodyFinderFilters } from './MinorBodyFinderFilters'
import { MinorBodyFinderInspector } from './MinorBodyFinderInspector'
import { MinorBodyFinderTable } from './MinorBodyFinderTable'

// Minor Bodies tool: lists the asteroids and comets JPL predicts observable from the active observing site on a night,
// and can narrow them to the recent discoveries. It reads the server and commands nothing: a selected row is handed to
// the Sky, the Observing Planner, the Orbital Mechanics Explorer, or the SPICE Kernel Library by its SPK-ID. A search runs
// only when asked, since a broad one is slow at JPL. The inspector is the contextual panel on wide screens and covers the
// results below them; Back to Results uncovers them. Without an observing site the tool only says how to set one. Times
// are shown in the profile's display zone against the site.

// Whether the draft of the tab was set from the profile and tonight once, so a return to the tool keeps what was edited.
let draftOpened = false

// Minor Bodies tool.
export function MinorBodyFinder() {
	const profiles = useSnapshot(profileState)
	const { selected, result, search } = useSnapshot(minorBodyFinderState) as MinorBodyFinderState
	const site = useActiveSite()
	const zone = useDisplayZone(site)
	const docked = useMediaQuery(WIDE_SCREEN)
	// Whether the results are uncovered below the wide breakpoint while a row stays selected.
	const [resultsShown, setResultsShown] = useState(false)
	const results = useRef<HTMLDivElement>(null)

	// Sets the draft of the tab to tonight and the filters of the profile, once a site names tonight.
	useEffect(() => {
		if (draftOpened || !site) return
		draftOpened = true
		minorBodyFinderState.draft = initialDraft(Date.now(), site.timeZone, minorBodyFinderPreferences(activeProfile(profiles).settings))
	}, [site?.timeZone])

	// Covers the results again for each selection.
	useEffect(() => setResultsShown(false), [selected])

	// Uncovers the results and returns the focus to the row selected.
	function backToResults() {
		setResultsShown(true)
		requestAnimationFrame(() => results.current?.querySelector<HTMLElement>('tr[data-selected]')?.focus())
	}

	if (!site) {
		return (
			<WorkspaceLayout workspace="tools" title="Minor Bodies">
				<EmptyState
					title="Needs an observing site"
					description="Which asteroids and comets are observable depends on where you observe. Set the observing site of this profile."
					action={
						<Button variant="secondary" onClick={() => openObservingSites()}>
							Set Location
						</Button>
					}
				/>
			</WorkspaceLayout>
		)
	}

	const inspector = selected && result ? <MinorBodyFinderInspector row={selected} night={result.night} site={search?.site ?? site} timeZone={zone.zone} /> : undefined
	const covered = !docked && !!inspector && !resultsShown

	return (
		<WorkspaceLayout workspace="tools" title="Minor Bodies" panel={docked ? { title: 'Object', content: inspector ?? <EmptyState title="No object selected" description="Select a row to see its object." /> } : undefined}>
			<div className="relative h-full min-h-0">
				<div ref={results} className={covered ? 'invisible flex h-full min-h-0 flex-col' : 'flex h-full min-h-0 flex-col'}>
					<MinorBodyFinderFilters site={site} />
					<MinorBodyFinderTable timeZone={zone.zone} site={site} />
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
