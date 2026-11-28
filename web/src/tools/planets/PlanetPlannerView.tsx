import type { PlanetElongation, PlannerPlanet } from 'api'
import { useEffect, useMemo, useRef } from 'react'
import { useSnapshot } from 'valtio'
import marsFeatures from '../../../assets/mars/mars.features.json.gz' with { type: 'file' }
import { formatArcsec, formatFixed } from '../../format'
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
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { StatusBadge } from '../../ui/StatusBadge'
import { PanZoomSurface, usePanZoom } from '../planetary/PanZoom'
import { browserPlannerIo, eveningOf, followNow, openKernelLibrary, ORIENTATION_LABELS, PLANET_ORIENTATIONS, type PlanetOrientation, periodRange, setTime } from '../planetary/planetary'
import { PlanetCompass } from '../planetary/PlanetCompass'
import { TimeBar } from '../planetary/TimeBar'
import { spiceKernelsState } from '../spicekernels/spicekernels'
import { ApparitionChart } from './ApparitionChart'
import { ElongationTable } from './ElongationTable'
import { loadMarsFeatures, marsFeaturesState } from './mars'
import { MoonChart } from './MoonChart'
import { PlanetMoonsTable, PlanetNow, PlanetTonight } from './PlanetInfo'
import {
	apparitionMarkers,
	apparitionRange,
	choosePlanet,
	clearWindows,
	describeSource,
	FACE_ON_RATIO,
	FALLBACK_LABELS,
	interpolateTrack,
	isPlannerPlanet,
	loadApparition,
	loadElongations,
	loadPlanetEvents,
	loadSource,
	loadTrack,
	loadWindows,
	MOON_CHART_PLANETS,
	openPlanetaryEvents,
	PLANET_HALF_WIDTH,
	PLANET_HAS_MOONS,
	PLANET_LABELS,
	type PlanetPlannerState,
	type PlanetTab,
	PLANNER_PLANETS,
	planetPlannerState,
	planetPlannerView,
	play,
	scheduleState,
	selectElongation,
	showPlanetInSky,
	SUN_LIMIT_DEGREES,
	sourceName,
	SYSTEM_HALF_WIDTH,
} from './planets'
import { PlanetViewer } from './PlanetViewer'

// Planet Observing Planner tool: Mercury, Venus, Mars, Uranus, Neptune or Pluto at the tool's own instant (its disk with
// the phase, pole and sub-points, Mars's central meridian and albedo globe, and the major moons with their apparent
// orbits), what the planet looks like and, for Mars, its season, the moons' separations and greatest elongations, the
// site's windows of the period (with a daylight window for Mercury and Venus kept beyond this browser's Sun limit), and
// the apparition over months with the planet's events of Planetary Events, all computed by the server from the
// ephemeris source it names for the planet and for the moons. The planet is chosen in the header and carried by the
// route, so the Sky's Object Inspector can open the tool on it. The tool's clock is its own, never the Sky's: it opens
// following real now, choosing an elongation or a point of a chart only moves it, and Show in Sky hands it to the Sky
// clock. Nothing here moves the mount, changes a site or the profile, or starts an operation.

// Width-to-height ratio of the viewer.
const ASPECT = 1.6

// Whether the browser asks for reduced motion.
function prefersReducedMotion() {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

// Name of each panel below the viewer.
const TAB_LABELS: Readonly<Record<PlanetTab, string>> = { apparition: 'Apparition', elongations: 'Greatest elongations' }

// The viewer of one planet, with the pan and zoom of its system's extent; keyed by the planet, so a new planet starts on
// its whole system.
function PlanetViewerPanel({ state }: { readonly state: PlanetPlannerState }) {
	const planet = state.planet
	const half = SYSTEM_HALF_WIDTH[planet]
	const zoom = usePanZoom({ maxHalfWidth: half, minHalfWidth: 0.5, initialHalfWidth: planet === 'mercury' || planet === 'venus' ? half : Math.min(half, planet === 'mars' ? 4 : half), aspect: ASPECT })
	const positions = state.playing && state.time !== undefined ? interpolateTrack(state.track, state.time) : undefined
	const answer = state.state?.planet === planet ? state.state : undefined

	return (
		<PanZoomSurface zoom={zoom} planetHalfWidth={PLANET_HALF_WIDTH} planet={PLANET_LABELS[planet]} wholeLabel={answer?.moons ? 'Whole system' : 'Whole view'} legend={<PlanetCompass orientation={state.orientation} />}>
			<PlanetViewer state={answer} positions={positions} orientation={state.orientation} box={zoom.box} radiiPerPixel={zoom.radiiPerPixel} highlight={state.highlight} showOrbits={state.showOrbits} showMap={state.showMap} showFeatures={state.showFeatures} />
		</PanZoomSurface>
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

	// The clock starts following real now and the period at tonight, once.
	useEffect(() => {
		const now = browserPlannerIo.time()
		if (planetPlannerState.time === undefined) followNow(planetPlannerState, now)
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

	// The period's answers follow the planet, the period and the kernels.
	useEffect(() => {
		if (!range) return
		void loadSource(planetPlannerState, range)
		if (PLANET_HAS_MOONS[planet]) {
			void loadTrack(planetPlannerState, range)
			void loadElongations(planetPlannerState, range)
		}
	}, [planet, range?.start, range?.end, kernelKey])

	// The site's windows follow the planet, the period, the site, this browser's Sun limit, the meridian step, and the
	// kernels.
	useEffect(() => {
		if (!range) return
		if (site) void loadWindows(planetPlannerState, range, site, view.sunLimitDegrees)
		else clearWindows(planetPlannerState)
	}, [planet, range?.start, range?.end, siteKey, view.sunLimitDegrees, state.meridianStep, kernelKey])

	// The apparition and its markers follow the planet, the span, the site, and the kernels.
	useEffect(() => {
		if (!span) return
		void loadApparition(planetPlannerState, span, site)
		void loadPlanetEvents(planetPlannerState, span)
	}, [planet, span?.start, span?.end, siteKey, kernelKey])

	// The exact view follows the clock once it settles; while playing, the play loop asks for it.
	useEffect(() => {
		if (!state.playing && state.time !== undefined) return scheduleState(planetPlannerState)
		return undefined
	}, [planet, state.time, state.playing, kernelKey])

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

	const answer = state.state?.planet === planet ? state.state : undefined
	const features = answer?.features
	const hasMoons = PLANET_HAS_MOONS[planet]
	const elongations = state.elongations?.planet === planet ? state.elongations.elongations : []
	const windows = state.windows?.planet === planet ? state.windows : undefined
	const apparition = state.apparition?.planet === planet ? state.apparition : undefined
	const markers = apparitionMarkers(state.events, span)
	const moonChart = MOON_CHART_PLANETS.has(planet) && state.track?.planet === planet && answer?.moons !== undefined && answer.moons.orbitRatio < FACE_ON_RATIO
	const tab: PlanetTab = hasMoons ? state.tab : 'apparition'
	const jumps = elongations.map((e) => ({ maximum: e.time }))

	// Chooses a planet: the route carries it.
	const pick = (value: PlannerPlanet) => {
		choosePlanet(planetPlannerState, value)
		navigate(routeState, { workspace: 'tools', tool: 'planet-observing-planner', planet: value })
	}

	// Chooses an elongation: the clock goes to it and the viewer rings its moon.
	const chooseElongation = (event: PlanetElongation) => selectElongation(planetPlannerState, event)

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
				{hasMoons && <Checkbox label="Apparent orbits" checked={state.showOrbits} onChange={(on) => (planetPlannerState.showOrbits = on)} />}
				{planet === 'mars' && <Checkbox label="Albedo map" checked={state.showMap} onChange={(on) => (planetPlannerState.showMap = on)} />}
				{planet === 'mars' && state.showMap && <Checkbox label="Albedo feature names" checked={state.showFeatures} onChange={(on) => (planetPlannerState.showFeatures = on)} />}
			</CollapsibleSection>
			{(planet === 'mercury' || planet === 'venus') && (
				<CollapsibleSection id="planets.daylight" title="Daylight" summary={`${view.sunLimitDegrees}° from the Sun`}>
					<NumberInput label="Sun separation" value={view.sunLimitDegrees} min={SUN_LIMIT_DEGREES.min} max={SUN_LIMIT_DEGREES.max} step={1} suffix="°" onChange={(value) => (planetPlannerView.sunLimitDegrees = Math.max(SUN_LIMIT_DEGREES.min, Math.min(SUN_LIMIT_DEGREES.max, Math.round(value))))} />
					<Notice>The daylight windows keep the planet at least this far from the Sun, never under 10°. Never point a telescope near the Sun; this browser remembers the limit.</Notice>
				</CollapsibleSection>
			)}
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
						<SegmentedControl options={PLANNER_PLANETS} value={planet} format={(value) => PLANET_LABELS[value]} onChange={pick} />
						<p className="m-0 flex flex-wrap items-center gap-2 text-sm text-ink-300">
							{answer && <StatusBadge tone={answer.signature.source.kind === 'spk' ? 'success' : 'neutral'} label={`${PLANET_LABELS[planet]}: ${sourceName(answer.signature)}`} title={describeSource(answer.signature)} />}
							{answer?.moons && <StatusBadge tone={answer.moons.signature.source.kind === 'spk' ? 'success' : 'neutral'} label={`Moons: ${sourceName(answer.moons.signature)}`} title={describeSource(answer.moons.signature)} />}
							<span>{describeDisplayZone(displayZone)}</span>
							{answer && (
								<span className="tabular-nums">
									· {formatArcsec(2 * answer.disk.equatorialRadius, answer.disk.equatorialRadius < 2.5e-6 ? 2 : 1)}
									{answer.info.magnitude !== undefined && ` · mag ${formatFixed(answer.info.magnitude, 1)}`}
								</span>
							)}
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
					<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
						<div className="flex min-w-0 flex-col gap-2">
							<PlanetViewerPanel key={planet} state={state} />
							{state.stateError && <Notice error>{state.stateError}</Notice>}
							{moonChart && state.track && <MoonChart track={state.track} orientation={state.orientation} time={state.time} timeZone={displayZone.zone} onTime={(time) => setTime(planetPlannerState, time)} />}
						</div>
						<div className="flex min-w-0 flex-col gap-2">
							<CollapsibleSection id="planets.now" title="Now" summary={answer ? `${(answer.info.illuminatedFraction * 100).toFixed(0)}% lit` : undefined}>
								{answer ? <PlanetNow state={answer} sunLimitDegrees={view.sunLimitDegrees} /> : <Notice>Computing the planet at the clock's instant…</Notice>}
							</CollapsibleSection>
							{hasMoons && answer?.moons && (
								<CollapsibleSection id="planets.moons" title="Moons" summary={`${answer.moons.moons.length}`}>
									<PlanetMoonsTable state={answer} elongations={state.elongations?.planet === planet ? state.elongations : undefined} timeZone={displayZone.zone} />
								</CollapsibleSection>
							)}
							<CollapsibleSection id="planets.tonight" title="At the site" summary={site?.name}>
								{!site && <Notice>Set an observing site to see the windows of the period.</Notice>}
								{site && windows && <PlanetTonight windows={windows} timeZone={displayZone.zone} meridianStep={state.meridianStep} onMeridianStep={(step) => (planetPlannerState.meridianStep = step)} onTime={(time) => setTime(planetPlannerState, time)} />}
								{site && state.windowsLoading && !windows && <Notice>Computing the windows of the period…</Notice>}
								{state.windowsError && <Notice error>{state.windowsError}</Notice>}
							</CollapsibleSection>
						</div>
					</div>
					<section className="flex flex-col gap-3">
						{hasMoons && <SegmentedControl options={['apparition', 'elongations'] as const} value={tab} format={(value) => TAB_LABELS[value]} onChange={(value) => (planetPlannerState.tab = value)} className="self-start" />}
						{tab === 'apparition' && (
							<>
								{apparition && <ApparitionChart apparition={apparition} events={markers} time={state.time} timeZone={displayZone.zone} hasSite={!!site} onTime={(time) => setTime(planetPlannerState, time)} />}
								{state.apparitionLoading && <Notice>{apparition ? 'Computing the new apparition…' : 'Computing the apparition…'}</Notice>}
								{state.apparitionError && <Notice error>{state.apparitionError}</Notice>}
							</>
						)}
						{tab === 'elongations' && (
							<>
								{state.elongationsError && <Notice error>{state.elongationsError}</Notice>}
								{state.elongations?.planet === planet && elongations.length === 0 && <Notice>No greatest elongation falls in this period.</Notice>}
								{elongations.length > 0 && <ElongationTable elongations={elongations} windows={windows} hasSite={!!site} selected={state.selected} digits={planet === 'pluto' ? 2 : 1} timeZone={displayZone.zone} onSelect={chooseElongation} className="max-h-[60vh]" />}
								{planet === 'mars' && <Notice>Phobos and Deimos are listed for 31 days at most, the other moons for 120.</Notice>}
							</>
						)}
					</section>
				</div>
			</div>
		</WorkspaceLayout>
	)
}
