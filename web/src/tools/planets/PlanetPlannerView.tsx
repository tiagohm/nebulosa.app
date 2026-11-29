import type { PlanetElongation, PlannerPlanet } from 'api'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import marsFeatures from '../../../assets/mars/mars.features.json.gz' with { type: 'file' }
import { formatDate, formatPercent, formatSentence } from '../../format'
import { openObservingSites, type SiteLocation } from '../../location/site'
import { useActiveLocation, useDisplayZone } from '../../location/useLocation'
import { describeDisplayZone } from '../../location/zone'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { navigate, routeState } from '../../shell/route'
import { useWorkspacePanel, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { StatusBadge } from '../../ui/StatusBadge'
import { MoonInspector } from '../planetary/MoonInspector'
import { kernelMoonRequest, orbitDisplay, viewHalfWidth } from '../planetary/moons'
import { PanZoomSurface, usePanZoom } from '../planetary/PanZoom'
import { browserPlannerIo, eveningOf, followNow, openKernelLibrary, ORIENTATION_LABELS, PLANET_ORIENTATIONS, type PlanetOrientation, periodRange } from '../planetary/planetary'
import { PlanetCompass } from '../planetary/PlanetCompass'
import { TimeBar } from '../planetary/TimeBar'
import { bodyNames } from '../spicekernels/format'
import { spiceKernelsState } from '../spicekernels/spicekernels'
import { ApparitionChart } from './ApparitionChart'
import { ElongationTable, elongationVisibility } from './ElongationTable'
import { loadMarsFeatures, marsFeaturesState } from './mars'
import { MoonChart } from './MoonChart'
import { PlanetDaylight, PlanetMeridianTable, PlanetMoonsTable, PlanetNightSummary, PlanetNow, PlanetTonight } from './PlanetInfo'
import {
	apparitionMarkers,
	apparitionRange,
	applyOpening,
	choosePlanet,
	clearWindows,
	daylightDays,
	describeSource,
	FACE_ON_RATIO,
	FALLBACK_LABELS,
	inspectedMoon,
	interpolateTrack,
	isPlannerPlanet,
	loadApparition,
	loadElongations,
	loadPlanetEvents,
	loadSource,
	loadState,
	loadTrack,
	loadWindows,
	MOON_CHART_PLANETS,
	moveClock,
	nightOf,
	OPENING_HALF_WIDTH,
	openPlanetaryEvents,
	PLANET_HALF_WIDTH,
	PLANET_HAS_MOONS,
	PLANET_LABELS,
	PLANET_RADIUS_KM,
	type PlanetPlannerState,
	type PlanetTab,
	PLANNER_PLANETS,
	planetPlannerState,
	planetPlannerView,
	play,
	scheduleState,
	selectElongation,
	selectMoon,
	showPlanetInSky,
	shownKernelMoons,
	sourceName,
	SYSTEM_HALF_WIDTH,
} from './planets'
import { PlanetViewer } from './PlanetViewer'

// Planet Observing Planner tool: Mercury, Venus, Mars, Uranus, Neptune or Pluto at the tool's own instant (its disk with
// the phase, pole and sub-points, Mars's central meridian and albedo globe, and the major moons with their apparent
// orbits), the summary of the night holding that instant, what the planet looks like and, for Mars, its season, the
// moons' separations and greatest elongations, the site's windows of the period (with daylight windows for Mercury and
// Venus kept beyond this browser's Sun limit), and the apparition over months with the planet's events of Planetary
// Events, all computed by the server from the ephemeris source it names for the planet and for the moons. The planet is
// chosen in the header and carried by the route, so the Sky's Object Inspector can open the tool on it. The tool's
// clock is its own, never the Sky's: it opens on tonight's best altitude once the site's windows arrive (following real
// now while the site is already inside a window or has none left), choosing a time of a chart or a table only moves it,
// together with the period when the time lies outside it, and Show in Sky hands it to the Sky clock. Nothing here moves
// the mount, changes a site or the profile, or starts an operation.

// Width-to-height ratio of the viewer.
const ASPECT = 1.6

// Whether the browser asks for reduced motion.
function prefersReducedMotion() {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Name of each panel below the viewer.
const TAB_LABELS: Readonly<Record<PlanetTab, string>> = { apparition: 'Apparition', elongations: 'Greatest elongations' }

// Days of the longest period, past which no longer period lists more.
const LONGEST_PERIOD = 14

// An error of a request, named by what failed, with the retry of the failed requests.
function ErrorNotice({ what, message, onRetry }: { readonly what: string; readonly message: string; readonly onRetry: () => void }) {
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
			<Notice error>{formatSentence(`${what} could not be computed: ${message}`)}</Notice>
			<Button variant="secondary" onClick={onRetry}>
				Try Again
			</Button>
		</div>
	)
}

// The viewer of one planet, with the pan and zoom of its system's extent; keyed by the planet, so a new planet opens on
// its own view (OPENING_HALF_WIDTH): the close-up of Mercury, Venus, and Mars, the whole system of the others.
function PlanetViewerPanel({ state }: { readonly state: PlanetPlannerState }) {
	const planet = state.planet
	const kernels = useSnapshot(spiceKernelsState)
	const kernelMoons = shownKernelMoons(state)
	// The whole system reaches the farthest moon the kernels place while they are shown.
	const half = viewHalfWidth(SYSTEM_HALF_WIDTH[planet], kernelMoons)
	const names = bodyNames(kernels.snapshot?.kernels ?? [])
	const files = new Map((kernels.snapshot?.kernels ?? []).map((kernel) => [kernel.id, kernel.name]))
	const inspected = inspectedMoon(state, names, files)
	const zoom = usePanZoom({ maxHalfWidth: half, minHalfWidth: 0.5, initialHalfWidth: OPENING_HALF_WIDTH[planet], aspect: ASPECT })
	const positions = state.playing && state.time !== undefined ? interpolateTrack(state.track, state.time) : undefined
	const answer = state.state?.planet === planet ? state.state : undefined

	return (
		<div className="flex flex-col gap-2">
			<PanZoomSurface zoom={zoom} planetHalfWidth={PLANET_HALF_WIDTH} planet={PLANET_LABELS[planet]} wholeLabel={answer?.moons ? 'Whole system' : 'Whole view'} legend={<PlanetCompass orientation={state.orientation} />}>
				<PlanetViewer
					state={answer}
					positions={positions}
					orientation={state.orientation}
					box={zoom.box}
					radiiPerPixel={zoom.radiiPerPixel}
					highlight={state.highlight}
					orbits={orbitDisplay(state.showOrbits, state.showAllOrbits)}
					showMap={state.showMap}
					showFeatures={state.showFeatures}
					kernelMoons={kernelMoons}
					names={names}
					selectedMoon={state.selectedMoon}
					onSelectMoon={(moon) => selectMoon(planetPlannerState, moon)}
				/>
			</PanZoomSurface>
			{inspected && <MoonInspector moon={inspected} planet={PLANET_LABELS[planet]} planetRadiusKm={PLANET_RADIUS_KM[planet]} onClose={() => (planetPlannerState.selectedMoon = undefined)} />}
		</div>
	)
}

// Planet Observing Planner tool.
export function PlanetPlanner() {
	const state = useSnapshot(planetPlannerState) as PlanetPlannerState
	const view = useSnapshot(planetPlannerView)
	const kernels = useSnapshot(spiceKernelsState)
	const { route } = useSnapshot(routeState)
	const panelState = useWorkspacePanel('tools')
	const scroller = useRef<HTMLDivElement>(null)
	const viewer = useRef<HTMLDivElement>(null)
	// Retries of the failed requests: each one reads the answers of the period and of the span again.
	const [attempt, setAttempt] = useState(0)
	const location = useActiveLocation()
	const displayZone = useDisplayZone(location)
	const namingZone = location?.timeZone ?? displayZone.zone
	const site: SiteLocation | undefined = location && { name: location.name, latitude: location.latitude, longitude: location.longitude, elevation: location.elevation, timeZone: location.timeZone }
	const siteKey = site && JSON.stringify([site.latitude, site.longitude, site.elevation, site.timeZone])
	const planet = state.planet
	const range = useMemo(() => (state.eveningDate ? periodRange(state.eveningDate, state.period, namingZone) : undefined), [state.eveningDate, state.period, namingZone])
	const span = useMemo(() => (range ? apparitionRange(planet, range.start, namingZone) : undefined), [planet, range?.start, namingZone])
	// A new kernel generation may change every answer, so they are all read again.
	const kernelKey = `${kernels.snapshot?.generation ?? -1}`
	const linked = route.workspace === 'tools' && route.tool === 'planet-observing-planner' ? route.planet : undefined
	const answer = state.state?.planet === planet ? state.state : undefined
	const windows = state.windows?.planet === planet ? state.windows : undefined

	// The clock starts following real now and the period at tonight, once, and waits for the site's windows to open on
	// tonight's best altitude.
	useEffect(() => {
		const now = browserPlannerIo.time()
		if (planetPlannerState.time === undefined) {
			followNow(planetPlannerState, now)
			planetPlannerState.opening = true
		}
		planetPlannerState.eveningDate ??= eveningOf(now, namingZone)
	}, [])

	// The route chooses the planet; a route without one shows the tab's planet.
	useEffect(() => {
		if (isPlannerPlanet(linked)) choosePlanet(planetPlannerState, linked)
	}, [linked])

	// The Mars albedo features load when Mars is first drawn as a globe.
	useEffect(() => {
		if (planet === 'mars' && state.showMap) void loadMarsFeatures(marsFeaturesState, marsFeatures)
	}, [planet, state.showMap])

	// The period's answers follow the planet, the period, the kernels, and the retries.
	useEffect(() => {
		if (!range) return
		void loadSource(planetPlannerState, range)
		if (PLANET_HAS_MOONS[planet]) {
			void loadTrack(planetPlannerState, range)
			void loadElongations(planetPlannerState, range)
		}
	}, [planet, range?.start, range?.end, kernelKey, attempt])

	// The site's windows follow the planet, the period, the site, this browser's Sun limit, the meridian step, the
	// kernels, and the retries.
	useEffect(() => {
		if (!range) return
		if (site) void loadWindows(planetPlannerState, range, site, view.sunLimitDegrees)
		else clearWindows(planetPlannerState)
	}, [planet, range?.start, range?.end, siteKey, view.sunLimitDegrees, state.meridianStep, kernelKey, attempt])

	// The first windows of the site open the tool on tonight's best altitude.
	useEffect(() => {
		if (windows) applyOpening(planetPlannerState, windows, browserPlannerIo.time())
	}, [windows])

	// The apparition and its markers follow the planet, the span, the site, the kernels, and the retries.
	useEffect(() => {
		if (!span) return
		void loadApparition(planetPlannerState, span, site)
		void loadPlanetEvents(planetPlannerState, span)
	}, [planet, span?.start, span?.end, siteKey, kernelKey, attempt])

	// What the view asks of its kernel moons (orbits and the selected moon); a new selection or toggle reads the view again.
	const orbitKey = JSON.stringify(kernelMoonRequest(state.selectedMoon, orbitDisplay(state.showOrbits, state.showAllOrbits), state.showKernelMoons))

	// The exact view follows the clock once it settles; while playing, the play loop asks for it.
	useEffect(() => {
		if (!state.playing && state.time !== undefined) return scheduleState(planetPlannerState)
		return undefined
	}, [planet, state.time, state.playing, kernelKey, orbitKey])

	// Play moves the clock; a hidden tab stops it.
	useEffect(() => {
		if (!state.playing) return undefined
		const stop = play(planetPlannerState, prefersReducedMotion())
		const hidden = () => {
			if (document.hidden) planetPlannerState.playing = false
		}
		document.addEventListener('visibilitychange', hidden)
		return () => {
			stop()
			document.removeEventListener('visibilitychange', hidden)
		}
	}, [state.playing])

	const features = answer?.features
	const hasMoons = PLANET_HAS_MOONS[planet]
	const elongations = state.elongations?.planet === planet ? state.elongations.elongations : []
	const apparition = state.apparition?.planet === planet ? state.apparition : undefined
	const markers = apparitionMarkers(state.events, span)
	const moonChart = MOON_CHART_PLANETS.has(planet) && state.track?.planet === planet && answer?.moons !== undefined && answer.moons.orbitRatio < FACE_ON_RATIO
	const tab: PlanetTab = hasMoons ? state.tab : 'apparition'
	const jumps = elongations.map((e) => ({ maximum: e.time }))
	const night = windows && state.time !== undefined ? nightOf(windows, state.time) : undefined
	const daylight = windows?.sunLimit !== undefined ? daylightDays(windows, displayZone.zone) : undefined
	const day = state.time !== undefined ? formatDate(state.time, displayZone.zone) : undefined
	const today = daylight && day ? (daylight.find((entry) => entry.date === day) ?? { date: day, spans: [] }) : undefined
	const meridians = windows?.nights.some((n) => n.centralMeridians !== undefined) ?? false
	const watchable = !site || !windows || elongations.some((e) => elongationVisibility(e.time, windows, true) === 'observable')
	const longer = state.period < LONGEST_PERIOD

	// Scrolls the page smoothly unless the browser asks for reduced motion.
	const smooth = () => (prefersReducedMotion() ? 'auto' : 'smooth')

	// Moves the clock to an instant chosen on the page, with the period when the instant lies outside it.
	const goTo = (time: number) => moveClock(planetPlannerState, time, namingZone)

	// Reads every answer again after a failure.
	const retry = () => {
		setAttempt((value) => value + 1)
		if (state.stateError) void loadState(planetPlannerState)
	}

	// Chooses a planet: the route carries it.
	const pick = (value: PlannerPlanet) => {
		choosePlanet(planetPlannerState, value)
		navigate(routeState, { workspace: 'tools', tool: 'planet-observing-planner', planet: value })
	}

	// Chooses an elongation: the clock goes to it, the viewer rings its moon and comes into view.
	const chooseElongation = (event: PlanetElongation) => {
		selectElongation(planetPlannerState, event)
		viewer.current?.scrollIntoView({ behavior: smooth(), block: 'nearest' })
	}

	// One line of readiness of a scope's kernels.
	const readiness = (scope: 'planet' | 'moons') => {
		const report = state.source?.[scope]
		if (!report) return undefined
		const name = scope === 'planet' ? PLANET_LABELS[planet] : 'Moons'
		return report.readiness === 'ready' ? `${name}: the enabled kernels cover the period.` : `${name}: ${report.reason ? FALLBACK_LABELS[report.reason] : report.readiness}.`
	}

	const moonKernels = features?.moonKernels ?? []

	const panel = (
		<>
			<CollapsibleSection id="planets.view" title="View" summary={ORIENTATION_LABELS[state.orientation]}>
				<Select label="Orientation" options={PLANET_ORIENTATIONS} value={state.orientation} format={(value: PlanetOrientation) => ORIENTATION_LABELS[value]} onChange={(value) => (planetPlannerState.orientation = value)} />
				{hasMoons && (
					<>
						<Checkbox label="Orbits" title="Draws the apparent orbit of the selected moon" checked={state.showOrbits} onChange={(on) => (planetPlannerState.showOrbits = on)} />
						<Checkbox label="All orbits" disabled={!state.showOrbits} checked={state.showAllOrbits} onChange={(on) => (planetPlannerState.showAllOrbits = on)} />
					</>
				)}
				{(answer?.kernelMoons?.moons.length ?? 0) > 0 && <Checkbox label="Minor moons" checked={state.showKernelMoons} onChange={(on) => (planetPlannerState.showKernelMoons = on)} />}
				{planet === 'mars' && <Checkbox label="Albedo map" checked={state.showMap} onChange={(on) => (planetPlannerState.showMap = on)} />}
				{planet === 'mars' && state.showMap && <Checkbox label="Albedo feature names" checked={state.showFeatures} onChange={(on) => (planetPlannerState.showFeatures = on)} />}
			</CollapsibleSection>
			<CollapsibleSection id="planets.ephemeris" title="Ephemeris" summary={sourceName(answer?.moons?.signature) ?? sourceName(answer?.signature)} defaultOpen={false}>
				<Notice>
					{PLANET_LABELS[planet]}: {describeSource(answer?.signature) ?? 'not computed yet.'}
				</Notice>
				{hasMoons && <Notice>Moons: {describeSource(answer?.moons?.signature) ?? 'not computed yet.'}</Notice>}
				{readiness('planet') && <Notice>{readiness('planet')}</Notice>}
				{hasMoons && readiness('moons') && <Notice>{readiness('moons')}</Notice>}
				{moonKernels.length > 0 && answer?.moons?.signature.source.kind !== 'spk' && <Notice>{`A kernel such as ${moonKernels.join(' or ')} gives JPL's positions of the moons.`}</Notice>}
				<Button variant="secondary" onClick={() => openKernelLibrary()}>
					Manage Kernels
				</Button>
			</CollapsibleSection>
		</>
	)

	const actions = (
		<Actions>
			<Button variant="secondary" onClick={() => openPlanetaryEvents(planetPlannerState)} title={`Opens Planetary Events on the events of ${PLANET_LABELS[planet]} from this tool's instant`}>
				Open in Planetary Events
			</Button>
			<Button variant="secondary" onClick={() => showPlanetInSky(planetPlannerState, site)} title={`Shows ${PLANET_LABELS[planet]} in the Sky at this tool's instant`}>
				Show in Sky
			</Button>
		</Actions>
	)

	return (
		<WorkspaceLayout workspace="tools" title="Planet Observing Planner" actions={actions} panel={{ title: 'View and Ephemeris', content: panel }} panelState={panelState}>
			<div ref={scroller} className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
						<SegmentedControl options={PLANNER_PLANETS} value={planet} format={(value) => PLANET_LABELS[value]} onChange={pick} className="max-sm:hidden" />
						<Select title="Planet" options={PLANNER_PLANETS} value={planet} format={(value) => PLANET_LABELS[value]} onChange={pick} className="w-40 sm:hidden" />
						<p className="m-0 flex flex-wrap items-center gap-2 text-sm text-ink-300">
							{answer && <StatusBadge tone={answer.signature.source.kind === 'spk' ? 'success' : 'neutral'} label={`${PLANET_LABELS[planet]}: ${sourceName(answer.signature)}`} title={describeSource(answer.signature)} />}
							{answer?.moons && <StatusBadge tone={answer.moons.signature.source.kind === 'spk' ? 'success' : 'neutral'} label={`Moons: ${sourceName(answer.moons.signature)}`} title={describeSource(answer.moons.signature)} />}
							<span>{describeDisplayZone(displayZone)}</span>
						</p>
					</div>
					{!location && (
						<Notice>
							<span className="block">Without a site the planet and its moons are shown without their local windows. Set the observing site of this profile.</span>
							<Button variant="secondary" className="mt-2" onClick={() => openObservingSites()}>
								Choose Observing Site
							</Button>
						</Notice>
					)}
					{range && <TimeBar state={state} store={planetPlannerState} range={range} events={jumps} timeZone={displayZone.zone} eveningZone={namingZone} now={browserPlannerIo.time} />}
					{site && night && <PlanetNightSummary night={night} state={answer} daylight={today} timeZone={displayZone.zone} onTime={goTo} />}
					{site && !windows && state.windowsLoading && <Notice>Computing the night at the site…</Notice>}
					<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
						<div className="flex min-w-0 flex-col gap-3">
							<div ref={viewer} className="scroll-mt-4">
								<PlanetViewerPanel key={planet} state={state} />
							</div>
							{state.stateError && <ErrorNotice what={PLANET_LABELS[planet]} message={state.stateError} onRetry={retry} />}
							{MOON_CHART_PLANETS.has(planet) && state.trackError && <ErrorNotice what="The moon tracks" message={state.trackError} onRetry={retry} />}
							{moonChart && state.track && <MoonChart track={state.track} orientation={state.orientation} time={state.time} timeZone={displayZone.zone} onTime={goTo} />}
							<section className="flex flex-col gap-3">
								{hasMoons ? (
									<SegmentedControl options={['apparition', 'elongations'] as const} value={tab} format={(value) => TAB_LABELS[value]} onChange={(value) => (planetPlannerState.tab = value)} className="self-start" />
								) : (
									<h2 className="m-0 text-sm font-semibold text-ink-100">{TAB_LABELS.apparition}</h2>
								)}
								{tab === 'apparition' && (
									<>
										{apparition && <ApparitionChart apparition={apparition} events={markers} time={state.time} timeZone={displayZone.zone} hasSite={!!site} onTime={goTo} />}
										{state.apparitionLoading && <Notice>{apparition ? 'Computing the new apparition…' : 'Computing the apparition…'}</Notice>}
										{state.apparitionError && <ErrorNotice what="The apparition" message={state.apparitionError} onRetry={retry} />}
									</>
								)}
								{tab === 'elongations' && (
									<>
										{state.elongationsError && <ErrorNotice what="The greatest elongations" message={state.elongationsError} onRetry={retry} />}
										{state.elongations?.planet === planet && elongations.length === 0 && <Notice>{longer ? `No greatest elongation falls in these ${state.period} days; a longer period lists more.` : 'No greatest elongation falls in this period.'}</Notice>}
										{elongations.length > 0 && <ElongationTable elongations={elongations} windows={windows} hasSite={!!site} selected={state.selected} digits={planet === 'pluto' ? 2 : 1} timeZone={displayZone.zone} onSelect={chooseElongation} className="max-h-[60vh]" />}
										{elongations.length > 0 && !watchable && <Notice>{longer ? 'None of these falls in a twilight window of the site; a longer period lists more.' : 'None of these falls in a twilight window of the site.'}</Notice>}
										{planet === 'mars' && <Notice>Phobos and Deimos are listed for 31 days at most, the other moons for 120.</Notice>}
									</>
								)}
							</section>
						</div>
						<div className="flex min-w-0 flex-col gap-2">
							<CollapsibleSection id="planets.now" title="Now" summary={answer ? `${formatPercent(answer.info.illuminatedFraction)} lit` : undefined}>
								{answer ? <PlanetNow state={answer} sunLimitDegrees={view.sunLimitDegrees} /> : <Notice>Computing the planet at the clock's instant…</Notice>}
							</CollapsibleSection>
							{hasMoons && answer?.moons && (
								<CollapsibleSection id="planets.moons" title="Moons" summary={`${answer.moons.moons.length}`}>
									<PlanetMoonsTable state={answer} elongations={state.elongations?.planet === planet ? state.elongations : undefined} timeZone={displayZone.zone} />
								</CollapsibleSection>
							)}
							<CollapsibleSection id="planets.tonight" title="At the site" summary={site?.name}>
								{!site && <Notice>Set an observing site to see the windows of the period.</Notice>}
								{site && windows && <PlanetTonight windows={windows} timeZone={displayZone.zone} onTime={goTo} />}
								{site && state.windowsLoading && !windows && <Notice>Computing the windows of the period…</Notice>}
								{state.windowsError && <ErrorNotice what="The windows" message={state.windowsError} onRetry={retry} />}
							</CollapsibleSection>
							{site && daylight && (
								<CollapsibleSection id="planets.daylight" title="Daylight" summary={`${view.sunLimitDegrees}° from the Sun`}>
									<PlanetDaylight days={daylight} planet={PLANET_LABELS[planet]} sunLimitDegrees={view.sunLimitDegrees} onSunLimit={(degrees) => (planetPlannerView.sunLimitDegrees = degrees)} timeZone={displayZone.zone} onTime={goTo} />
								</CollapsibleSection>
							)}
							{site && windows && meridians && (
								<CollapsibleSection id="planets.meridians" title="Central meridian table" summary={`every ${state.meridianStep} min`} defaultOpen={false}>
									<PlanetMeridianTable windows={windows} timeZone={displayZone.zone} meridianStep={state.meridianStep} onMeridianStep={(step) => (planetPlannerState.meridianStep = step)} onTime={goTo} />
								</CollapsibleSection>
							)}
						</div>
					</div>
				</div>
			</div>
		</WorkspaceLayout>
	)
}
