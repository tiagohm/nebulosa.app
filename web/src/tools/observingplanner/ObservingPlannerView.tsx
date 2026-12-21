import type { ObservingMode } from 'api'
import { DEG2RAD, RAD2DEG } from 'nebulosa/src/core/constants'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatDegrees, formatHours } from '../../format'
import { openObservingSites } from '../../location/site'
import { useActiveLocation, useDisplayZone } from '../../location/useLocation'
import { activeProfile, profileState } from '../../profile/profile'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { redirect, routeState, shownTool } from '../../shell/route'
import { useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { MinorBodyInspector, minorBodySearchSummary } from '../minorbodyfinder/MinorBodyDiscovery'
import { minorBodyDraftPending, minorBodyFinderState } from '../minorbodyfinder/minorbodyfinder'
import { MinorBodyFinderFilters } from '../minorbodyfinder/MinorBodyFinderFilters'
import { AddToPlan } from './AddToPlan'
import { AnalysisSection } from './AnalysisSection'
import { DiscoverFilters, DiscoverSection } from './DiscoverSection'
import { FoldedNote } from './FoldedNote'
import { analyze, loadPresets, MODE_LABELS, type NamedTarget, nightKey, OBSERVING_MODES, OBSERVING_PLANNER_SECTIONS, type ObservingPlannerState, observingPlannerState, planningSite, refreshAnalysis, SECTION_LABELS, selectMode, tonight } from './observingplanner'
import { PlanSection } from './PlanSection'

// Observing Planner tool: the best targets of a night with the asteroids and comets JPL predicts observable, the analysis
// of one target, and manual night plans, computed by the server from local data and, for the minor bodies, JPL. The
// contextual panel holds the night and the constraints, with the filters of the list Discover shows as its Filters
// view; for the minor bodies it holds their own filters and the inspector of the object selected instead. The tool always observes from the active profile's site, followed live; nights are named in
// the site's zone, and the display zone of the profile only formats times.
// Nothing here moves the mount, changes the Sky clock, or starts an operation.

// Milliseconds per minute.
const MINUTE_MS = 60_000

// Observing Planner tool.
export function ObservingPlanner() {
	const state = useSnapshot(observingPlannerState) as ObservingPlannerState
	const route = useSnapshot(routeState)
	const profiles = useSnapshot(profileState)
	const profile = activeProfile(profiles)
	const location = useActiveLocation()
	const displayZone = useDisplayZone(location)
	const planId = route.route.workspace === 'planner' && shownTool(route.route) === 'observing-planner' ? route.route.plan : undefined
	const [adding, setAdding] = useState<NamedTarget>()
	const minorBodies = useSnapshot(minorBodyFinderState)
	const discovering = state.section === 'discover'
	const listingMinorBodies = discovering && state.discoverSource === 'minorBodies'
	const panelState = useWorkspacePanel('tools')
	const formId = useId()
	const scroller = useRef<HTMLDivElement>(null)

	// Every section opens at its top, never at the scroll position of the one before.
	useLayoutEffect(() => {
		scroller.current?.scrollTo({ top: 0 })
	}, [state.section])
	const siteId = profile.activeSiteId
	const key = location && nightKey(planningSite(location), state.eveningDate, state.constraints)

	useEffect(() => void loadPresets(observingPlannerState), [])

	// The route of the former Minor Bodies tool opens Discover on its asteroids and comets, then shows the canonical path.
	useLayoutEffect(() => {
		if (route.route.workspace !== 'planner' || !route.route.discover) return
		observingPlannerState.section = 'discover'
		observingPlannerState.discoverSource = route.route.discover
		const { discover: _, ...canonical } = route.route
		redirect(routeState, canonical)
	}, [route.route.workspace === 'planner' && route.route.discover])

	// A plan in the route opens the Night Plan section, before the first paint so another section never flashes.
	useLayoutEffect(() => {
		if (planId) observingPlannerState.section = 'plan'
	}, [planId])

	// Tonight is the default evening of a location, named in its zone.
	useEffect(() => {
		if (location && !observingPlannerState.eveningDate) observingPlannerState.eveningDate = tonight(Date.now(), location.timeZone)
	}, [location?.timeZone])

	// The analysis shown follows the location, the night, and the constraints.
	useEffect(() => {
		if (location && observingPlannerState.selected) void refreshAnalysis(observingPlannerState, location)
	}, [key])

	// A target the Sky sent asks for its plan.
	useEffect(() => {
		if (state.pendingTarget) {
			setAdding(state.pendingTarget)
			observingPlannerState.pendingTarget = undefined
		}
	}, [state.pendingTarget])

	const constraints = state.constraints
	const setConstraint = <K extends keyof NonNullable<ObservingPlannerState['constraints']>>(name: K, value: NonNullable<ObservingPlannerState['constraints']>[K]) => {
		if (observingPlannerState.constraints) observingPlannerState.constraints[name] = value
	}

	const panel = (
		<>
			<CollapsibleSection id="observingPlanner.night" title="Night">
				<TextInput label="Evening" type="date" value={state.eveningDate ?? ''} onChange={(event) => event.target.value && (observingPlannerState.eveningDate = event.target.value)} />
			</CollapsibleSection>
			{constraints && state.presets && (
				<CollapsibleSection id="observingPlanner.constraints" title="Constraints">
					<Select label="Mode" options={OBSERVING_MODES} value={constraints.mode} format={(mode: ObservingMode) => MODE_LABELS[mode]} onChange={(mode) => selectMode(observingPlannerState, mode)} />
					<NumberInput label="Minimum altitude" suffix="°" value={Math.round(constraints.minimumAltitude * RAD2DEG)} min={0} max={89} onChange={(value) => setConstraint('minimumAltitude', value * DEG2RAD)} />
					<NumberInput label="Maximum airmass (0 for none)" value={constraints.maximumAirmass ?? 0} min={0} max={10} step={0.1} onChange={(value) => setConstraint('maximumAirmass', value >= 1 ? value : undefined)} />
					<NumberInput label="Maximum Sun altitude" suffix="°" value={Math.round(constraints.maximumSunAltitude * RAD2DEG)} min={-18} max={0} onChange={(value) => setConstraint('maximumSunAltitude', value * DEG2RAD)} />
					<NumberInput label="Moon separation while up (0 for none)" suffix="°" value={Math.round((constraints.minimumMoonSeparation ?? 0) * RAD2DEG)} min={0} max={180} onChange={(value) => setConstraint('minimumMoonSeparation', value > 0 ? value * DEG2RAD : undefined)} />
					<NumberInput label="Minimum continuous time" suffix="min" value={Math.round(constraints.minimumContinuousMs / MINUTE_MS)} min={state.presets.minimumContinuousMs / MINUTE_MS} max={720} step={5} onChange={(value) => setConstraint('minimumContinuousMs', value * MINUTE_MS)} />
					<FoldedNote summary="Hard limits: a target outside them is never ranked.">
						Altitudes are geometric, without refraction, and a target must also clear the horizon of a saved site. The Moon separation counts only while the Moon is above the horizon. Windows shorter than {formatHours(constraints.minimumContinuousMs)} are left out.
					</FoldedNote>
				</CollapsibleSection>
			)}
		</>
	)

	return (
		<WorkspaceLayout
			workspace="planner"
			title="Observing Planner"
			context={<SegmentedControl options={OBSERVING_PLANNER_SECTIONS} value={state.section} format={(section) => SECTION_LABELS[section]} onChange={(section) => (observingPlannerState.section = section)} />}
			panel={listingMinorBodies ? { title: 'Object', content: <MinorBodyInspector site={location} timeZone={displayZone.zone} /> } : { title: 'Night and Constraints', content: panel }}
			filters={
				listingMinorBodies
					? { content: <MinorBodyFinderFilters formId={formId} site={location} onSearched={() => !panelState.docked && panelState.setOpen(false)} />, pending: minorBodyDraftPending(minorBodies), summary: minorBodySearchSummary(minorBodies) }
					: discovering && state.discoverSource === 'catalog'
						? { content: <DiscoverFilters /> }
						: undefined
			}
			panelState={panelState}
		>
			<div ref={scroller} className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
					{listingMinorBodies ? undefined : location ? (
						<button
							type="button"
							title="Night and Constraints"
							onClick={() => panelState.show('context')}
							className="flex cursor-pointer items-start gap-2 self-start rounded-sm text-left text-xs leading-4 text-ink-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
						>
							<span>{[state.eveningDate && `Night of ${state.eveningDate}`, constraints && `${MODE_LABELS[constraints.mode]}, altitude ≥ ${formatDegrees(constraints.minimumAltitude, 0)}`].filter(Boolean).join(' · ')}</span>
							<Icon name="sliders" className="mt-px size-3.5 flex-none" />
						</button>
					) : (
						state.section !== 'plan' && (
							<Notice>
								<span className="block">Set the observing site of this profile to rank and analyze targets. The catalog can be listed without one.</span>
								<Button variant="secondary" className="mt-2" onClick={() => openObservingSites()}>
									Choose Observing Site
								</Button>
							</Notice>
						)
					)}
					{state.section === 'discover' && <DiscoverSection location={location} timeZone={displayZone.zone} onAdd={setAdding} panelState={panelState} />}
					{state.section === 'analysis' && <AnalysisSection location={location} timeZone={displayZone.zone} onAdd={setAdding} />}
					{state.section === 'plan' && <PlanSection planId={planId} location={location} siteId={siteId} onAnalyze={(target) => location && void analyze(observingPlannerState, location, target)} />}
				</div>
			</div>
			<AddToPlan target={adding} onClose={() => setAdding(undefined)} location={location} siteId={siteId} eveningDate={state.eveningDate} constraints={constraints} />
		</WorkspaceLayout>
	)
}
