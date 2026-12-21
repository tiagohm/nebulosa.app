import type { MinorBodyFinderEnrichment, MinorBodyFinderNight, MinorBodyFinderRow } from 'api'
import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatDateTime, formatDegrees, formatFixed, formatFullTurn, formatLocalTime, formatSentence, formatZonedDateTime } from '../../format'
import { isFraming } from '../../framing/geometry'
import { EQUIPMENT_FRAMING_ID, useFraming } from '../../framing/resolve'
import type { SiteLocation } from '../../location/site'
import { collapsibleSections, sectionOpen } from '../../shell/collapsible'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { PanelActions } from '../../shell/PanelActions'
import { describeEphemerisSource } from '../../sky/ephemerissource'
import { formatDeclination, formatMagnitude, formatRightAscension } from '../../sky/format'
import { MinorBodyObservationsSection, MinorBodyOrbitSection, MinorBodyPhysicalSection, MinorBodyVirtualImpactorsSection } from '../../sky/MinorBodyDetailsSections'
import { Button } from '../../ui/Button'
import { DataRow, OptionalDataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { FoldedNote } from '../observingplanner/FoldedNote'
import { epochDate } from '../spicekernels/format'
import { spiceKernelsState } from '../spicekernels/spicekernels'
import {
	arcseconds,
	formatArcseconds,
	formatDesignated,
	bodyKernels,
	describeBodyKind,
	poorOrbitFacts,
	formatMinutes,
	formatPredictedMagnitude,
	generateMinorBodyKernel,
	kernelNightStatus,
	kernelOutdated,
	loadMinorBodyCoverage,
	loadMinorBodyMotion,
	loadMinorBodyObject,
	loadMinorBodyPosition,
	loadMinorBodyUncertainty,
	MAGNITUDE_KIND_NOTES,
	minorBodyFailureNotice,
	minorBodyFinderState,
	observingSpan,
	olderKernelUsed,
	type PositionInstant,
	positionTime,
	rowEnrichment,
	selectedIdentity,
	untrailedExposure,
	VERY_CLOSE_AU,
} from './minorbodyfinder'
import { MinorBodyHandoffs } from './MinorBodyHandoffs'

// Inspector of the asteroid or comet selected in Discover: what JPL predicts of the row selected for the night, the quality of its orbit, its
// accurate place now or at transit and its motion through the Sky's ephemeris, the uncertainty of that place, whether a
// kernel of the library covers the night, and then what SBDB publishes about it. The list values are JPL's and are never
// used to point: every action hands the object to another tool by its SPK-ID, which computes it itself. Sections that ask
// JPL read only while open.

// Prefix of the identifiers of the sections, which key their expanded state.
const SECTION = 'minorbodies'

// What the list values are.
const LIST_NOTE =
	"The values of the list are JPL's predictions for the site, rounded to about 1 km, at an instant JPL does not state. Rise and set are the crossings of the elevation limit of the search, not of the horizon. Whether JPL refracts that limit is not documented; the Observing Planner uses the geometric altitude."

// 3σ semi-major axis of the place uncertainty above which a poorly determined orbit stays a warning even when the field is
// unknown or wider, radians: one arcminute.
const LARGE_UNCERTAINTY = Math.PI / 10_800

// Name of each instant the Position section evaluates.
const INSTANT_LABELS: Readonly<Record<PositionInstant, string>> = { transit: 'At transit', now: 'Now' }

// Formats a right ascension in radians as hours and minutes, the precision of the list's place: "7h 48m".
function formatApproximateRightAscension(angle: number) {
	const minutes = Math.round(((((angle / (2 * Math.PI)) * 24 * 60) % 1440) + 1440) % 1440)
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

// What a poorly determined orbit means tonight, once Horizons says how uncertain its place is: a warning while the 3σ
// ellipse is unknown, wider than the Main Camera's field, or over LARGE_UNCERTAINTY, and a plain note when it is small.
function OrbitWarning({ enrichment }: { readonly enrichment: MinorBodyFinderEnrichment }) {
	const { uncertainty, uncertaintyLoading } = useSnapshot(minorBodyFinderState)
	const framing = useFraming(EQUIPMENT_FRAMING_ID)
	const field = isFraming(framing.field) ? Math.min(framing.field.width, framing.field.height) : undefined
	const facts = poorOrbitFacts(enrichment)
	const major = uncertainty?.semiMajorAxis

	if (major === undefined) {
		if (uncertaintyLoading) return <Notice warning>{facts}. Asking Horizons how far off its place may be…</Notice>
		return <Notice warning>{facts}, and Horizons gives no uncertainty for it: the place may be off by arcminutes. Use a wide field and plate solve.</Notice>
	}

	const outside = field !== undefined && 2 * major > field
	if (outside || major > LARGE_UNCERTAINTY) {
		return (
			<Notice warning>
				{facts}: its 3σ place uncertainty is {formatArcseconds(major)} tonight{outside ? ', more than the field of the Main Camera' : ''}. Use a wide field and plate solve.
			</Notice>
		)
	}

	return (
		<Notice>
			{facts}, yet its 3σ place uncertainty is {formatArcseconds(major)} tonight, from Horizons.
		</Notice>
	)
}

interface InspectorProps {
	// Row selected.
	readonly row: MinorBodyFinderRow
	// Night of the list.
	readonly night: MinorBodyFinderNight
	// Site the list was computed for, which the positions observe from.
	readonly site: SiteLocation
	// IANA zone of the times.
	readonly timeZone: string
}

// What JPL predicts of the row for the night.
function TonightSection({ row, timeZone }: Omit<InspectorProps, 'site' | 'night'>) {
	const { search } = useSnapshot(minorBodyFinderState)
	const elevation = search?.filters.elevationMin
	const time = (clock: MinorBodyFinderRow['rise'], fallback: string) => (clock ? `${formatLocalTime(clock.time, timeZone, clock.time, false)}${clock.dark ? '' : ' (not dark)'}` : fallback)

	return (
		<CollapsibleSection id={`${SECTION}.tonight`} title="Tonight (JPL)" summary={formatPredictedMagnitude(row.magnitude, row.magnitudeKind) && `V ${formatPredictedMagnitude(row.magnitude, row.magnitudeKind)}`}>
			<OptionalDataRow label={row.magnitudeKind === 'V' ? 'Predicted V' : row.magnitudeKind === 'total' ? 'Predicted total magnitude' : 'Predicted nuclear magnitude'}>{formatPredictedMagnitude(row.magnitude, row.magnitudeKind)}</OptionalDataRow>
			{row.magnitudeKind !== 'V' && <Notice warning={row.magnitudeKind === 'nuclear'}>{MAGNITUDE_KIND_NOTES[row.magnitudeKind]}</Notice>}
			<DataRow label={`Above ${elevation ?? '?'}° from`}>{time(row.rise, 'darkness')}</DataRow>
			<DataRow label={`Above ${elevation ?? '?'}° until`}>{time(row.set, 'dawn')}</DataRow>
			{row.neverSetsWhileDark && <Notice>Above the limit all the dark hours.</Notice>}
			<DataRow label="Transit">{time(row.transit, '—')}</DataRow>
			<DataRow label={`Dark time above ${elevation ?? '?'}°`}>{formatMinutes(row.maxObservableMinutes)}</DataRow>
			<DataRow label="Solar elongation">{formatDegrees(row.elongation, 1)}</DataRow>
			<DataRow label="Moon angle">{formatDegrees(row.moonAngle, 1)}</DataRow>
			<DataRow label="Distance">{formatFixed(row.topocentricDistance, 3)} AU</DataRow>
			<DataRow label="Distance from the Sun">{formatFixed(row.heliocentricDistance, 2)} AU</DataRow>
			<DataRow label="Galactic latitude">{formatDegrees(row.galacticLatitude, 1)}</DataRow>
			{row.rightAscension !== undefined && row.declination !== undefined && (
				<DataRow label="Approximate place">
					RA {formatApproximateRightAscension(row.rightAscension)}, Dec {formatDegrees(row.declination, 1)}
				</DataRow>
			)}
			{row.topocentricDistance < VERY_CLOSE_AU && <Notice warning>Very close: its parallax and fast motion make the place of the list meaningless. The accurate position below is the reference.</Notice>}
			<FoldedNote summary="What these values are">{LIST_NOTE}</FoldedNote>
		</CollapsibleSection>
	)
}

// Quality of the orbit, from SBDB.
function QualitySection({ row }: { readonly row: MinorBodyFinderRow }) {
	const state = useSnapshot(minorBodyFinderState)
	const enrichment = rowEnrichment(state, row)
	if (!enrichment) return null

	return (
		<CollapsibleSection id={`${SECTION}.quality`} title="Orbit Quality" summary={enrichment.poorlyDetermined ? 'Poorly determined' : enrichment.conditionCode === undefined ? undefined : `Condition code ${enrichment.conditionCode}`}>
			<OptionalDataRow label="Condition code">{enrichment.conditionCode}</OptionalDataRow>
			<OptionalDataRow label="Data arc">{enrichment.dataArcDays === undefined ? undefined : `${enrichment.dataArcDays} ${enrichment.dataArcDays === 1 ? 'day' : 'days'}`}</OptionalDataRow>
			<OptionalDataRow label="First observed">{enrichment.firstObservation}</OptionalDataRow>
			<OptionalDataRow label="Designated">{row.designated && formatDesignated(row.designated)}</OptionalDataRow>
			<OptionalDataRow label="Orbit solved">{enrichment.solutionDate === undefined ? undefined : formatDateTime(enrichment.solutionDate, 'UTC', false)}</OptionalDataRow>
			<FoldedNote summary="How the orbit is judged">
				The first observation is the earliest used in the orbit; images found later (precoveries) move it back. A condition code of 6 or more, or an arc under 3 days, is flagged here as poorly determined; the 3σ ellipse under Uncertainty says how far off the place may be tonight.
			</FoldedNote>
		</CollapsibleSection>
	)
}

// Accurate position of the object now or at transit, read while the section is open.
function PositionSection({ row, night, site, timeZone, body }: InspectorProps & { readonly body: { readonly spkId: string; readonly designation: string } }) {
	const { positionInstant, position, positionLoading, positionError } = useSnapshot(minorBodyFinderState)
	const id = `${SECTION}.position`
	const open = sectionOpen(useSnapshot(collapsibleSections), id, true)
	const load = () => void loadMinorBodyPosition(minorBodyFinderState, body, positionTime(row, night, minorBodyFinderState.positionInstant, Date.now()), site)
	const place = position?.position

	useEffect(() => {
		if (open) load()
	}, [open, body.spkId, positionInstant, row.id])

	return (
		<CollapsibleSection id={id} title="Position" summary={place?.altitude === undefined ? undefined : `Alt ${formatDegrees(place.altitude)}`}>
			<SegmentedControl label="Instant" options={['transit', 'now'] as const} value={positionInstant} format={(value) => INSTANT_LABELS[value]} onChange={(value) => (minorBodyFinderState.positionInstant = value)} />
			{positionLoading && !place && <Notice>Computing the position…</Notice>}
			{positionError && (
				<>
					<Notice error>{formatSentence(`Position unavailable: ${positionError}`)}</Notice>
					<Button variant="secondary" className="self-start" onClick={load}>
						Retry
					</Button>
				</>
			)}
			{place && (
				<>
					<DataRow label="At">{formatDateTime(place.time, timeZone)}</DataRow>
					{place.altitude !== undefined && <DataRow label="Altitude">{formatDegrees(place.altitude)}</DataRow>}
					{place.azimuth !== undefined && <DataRow label="Azimuth">{formatFullTurn(place.azimuth)}</DataRow>}
					<DataRow label="RA (of date)">{formatRightAscension(place.rightAscension)}</DataRow>
					<DataRow label="Dec (of date)">{formatDeclination(place.declination)}</DataRow>
					<DataRow label="Constellation">{place.constellationName ?? place.constellation}</DataRow>
					{place.magnitude !== undefined && <DataRow label="Apparent magnitude">{formatMagnitude(place.magnitude)}</DataRow>}
					{place.distance !== undefined && <DataRow label="Distance">{formatFixed(place.distance, 4)} AU</DataRow>}
					<Notice>
						Apparent {place.center} place from {describeEphemerisSource(place.source, place.attempts)}, with the refracted altitude of the Sky.
					</Notice>
				</>
			)}
		</CollapsibleSection>
	)
}

// Rate of motion of the object at the middle of the night and the longest exposure that keeps it from trailing in the
// Main Camera, read while the section is open.
function MotionSection({ night, site, body }: Pick<InspectorProps, 'night' | 'site'> & { readonly body: { readonly spkId: string; readonly designation: string } }) {
	const { motion, motionLoading, motionError } = useSnapshot(minorBodyFinderState)
	const id = `${SECTION}.motion`
	const open = sectionOpen(useSnapshot(collapsibleSections), id, true)
	const framing = useFraming(EQUIPMENT_FRAMING_ID)
	const scale = isFraming(framing.field) ? framing.field.scale : undefined
	const rate = motion && arcseconds(motion.rate)
	const exposure = motion && untrailedExposure(motion.rate, scale)

	useEffect(() => {
		if (open) void loadMinorBodyMotion(minorBodyFinderState, body, night.time, site)
	}, [open, body.spkId, night.time])

	return (
		<CollapsibleSection id={id} title="Motion" summary={rate === undefined ? undefined : `${formatFixed(rate, 2)}″/min`} defaultOpen>
			{motionLoading && !motion && <Notice>Computing the motion…</Notice>}
			{motionError && <Notice error>{formatSentence(`Motion unavailable: ${motionError}`)}</Notice>}
			{motion && rate !== undefined && (
				<>
					<DataRow label="Rate">{formatFixed(rate, 2)}″/min</DataRow>
					<DataRow label="Direction">{formatFullTurn(motion.positionAngle, 0)} from north through east</DataRow>
					{scale !== undefined && <DataRow label="Main Camera">{formatFixed(scale, 2)}″/px</DataRow>}
					{exposure !== undefined ? (
						<DataRow label="Longest untrailed exposure">{exposure >= 600 ? 'over 10 min' : `${formatFixed(exposure, exposure < 10 ? 1 : 0)} s`}</DataRow>
					) : (
						<Notice>Set the main telescope and the Main Camera of the Equipment Setup to see the longest exposure that keeps the trail under one pixel.</Notice>
					)}
					<Notice>From two accurate positions 10 minutes apart at the middle of the night, seen from the site.</Notice>
				</>
			)}
		</CollapsibleSection>
	)
}

// 3σ uncertainty of the place of the object at the middle of the night from Horizons, compared with the field of the
// Main Camera; read while the section is open, and at once for a poorly determined orbit, whose warning it decides.
function UncertaintySection({ night, site, spkId, poorlyDetermined }: Pick<InspectorProps, 'night' | 'site'> & { readonly spkId: string; readonly poorlyDetermined: boolean }) {
	const { uncertainty, uncertaintyLoading, uncertaintyError } = useSnapshot(minorBodyFinderState)
	const id = `${SECTION}.uncertainty`
	const open = sectionOpen(useSnapshot(collapsibleSections), id, false)
	const framing = useFraming(EQUIPMENT_FRAMING_ID)
	const field = isFraming(framing.field) ? Math.min(framing.field.width, framing.field.height) : undefined
	const major = uncertainty?.semiMajorAxis
	const larger = major !== undefined && field !== undefined && 2 * major > field
	const wanted = open || poorlyDetermined

	useEffect(() => {
		if (wanted) void loadMinorBodyUncertainty(minorBodyFinderState, spkId, night.time, site)
	}, [wanted, spkId, night.time])

	return (
		<CollapsibleSection id={id} title="Uncertainty" summary={major === undefined ? (poorlyDetermined ? 'Poorly determined orbit' : undefined) : `3σ ${formatArcseconds(major)}`} defaultOpen={false}>
			{uncertaintyLoading && !uncertainty && <Notice>Asking Horizons…</Notice>}
			{uncertaintyError && <Notice error>{formatSentence(`Uncertainty unavailable: ${uncertaintyError}`)}</Notice>}
			{uncertainty && (
				<>
					<OptionalDataRow label="RA 3σ">{uncertainty.rightAscension === undefined ? undefined : formatArcseconds(uncertainty.rightAscension)}</OptionalDataRow>
					<OptionalDataRow label="Dec 3σ">{uncertainty.declination === undefined ? undefined : formatArcseconds(uncertainty.declination)}</OptionalDataRow>
					<OptionalDataRow label="Error ellipse">{major === undefined || uncertainty.semiMinorAxis === undefined ? undefined : `${formatArcseconds(major)} × ${formatArcseconds(uncertainty.semiMinorAxis)}`}</OptionalDataRow>
					<OptionalDataRow label="Ellipse orientation">{uncertainty.orientation === undefined ? undefined : formatFullTurn(uncertainty.orientation, 0)}</OptionalDataRow>
					{major === undefined && <Notice>Horizons publishes no uncertainty for this orbit.</Notice>}
					{larger && <Notice warning>The 3σ ellipse is larger than the field of the Main Camera: the object may be outside the frame.</Notice>}
					<Notice>3σ sky-plane uncertainty from the covariance of the JPL orbit, at the middle of the night, from Horizons.</Notice>
				</>
			)}
		</CollapsibleSection>
	)
}

// Whether a kernel of the library covers the night, whether it is outdated or an older one answers, and Generate Kernel,
// declared to the panel's header after the handoffs.
function KernelSection({ row, night, identity }: Pick<InspectorProps, 'row' | 'night'> & { readonly identity: { readonly spkId: string; readonly designation: string; readonly name: string } }) {
	const state = useSnapshot(minorBodyFinderState)
	const library = useSnapshot(spiceKernelsState)
	const enrichment = rowEnrichment(state, row)
	const kernels = bodyKernels(library.snapshot?.kernels, identity.spkId)
	const status = kernelNightStatus(kernels, observingSpan(night))
	const outdated = kernels[0] && kernelOutdated(kernels[0], enrichment)
	const older = olderKernelUsed(state.coverage, kernels)
	const summary = status === 'covers' ? (outdated ? 'Outdated' : 'Covers this night') : status === 'outside' ? 'Not this night' : 'None'

	useEffect(() => {
		void loadMinorBodyCoverage(minorBodyFinderState, identity.spkId, night.time)
	}, [identity.spkId, night.time, library.snapshot?.generation])

	return (
		<CollapsibleSection id={`${SECTION}.kernel`} title="Kernel" summary={summary}>
			{status === 'covers' && <Notice>A kernel of the SPICE Kernel Library covers this night, so the Sky, the Observing Planner, and slews place it offline.</Notice>}
			{status === 'outside' && <Notice warning>A kernel of this object is installed, but it does not cover this night.</Notice>}
			{status === 'none' && <Notice>No kernel of the library has this object. Without one, the offline switch leaves it without a position.</Notice>}
			{kernels.map((kernel) => (
				<DataRow key={kernel.id} label={kernel.name}>
					{kernel.start !== undefined && kernel.end !== undefined ? `${epochDate(kernel.start)} – ${epochDate(kernel.end)}` : '—'}
					{kernel.enabled ? '' : ' (disabled)'}
				</DataRow>
			))}
			{outdated && <Notice warning>Kernel outdated: the orbit changed since it was generated.</Notice>}
			{older && <Notice warning>An older kernel is used for this night: {older === 'coverage' ? 'the newest does not cover it.' : older === 'disabled' ? 'the newest is disabled.' : 'the body prefers another kernel.'} Change this in the SPICE Kernel Library.</Notice>}
			<PanelActions actions={[{ id: 'kernel', icon: 'database', badge: 'plus', label: 'Generate Kernel (opens the SPICE Kernel Library on its generation form; nothing is generated until confirmed there)', onClick: () => generateMinorBodyKernel(identity, night, enrichment?.poorlyDetermined === true) }]} />
		</CollapsibleSection>
	)
}

// Inspector of the row selected.
export function MinorBodyFinderInspector({ row, night, site, timeZone }: InspectorProps) {
	const state = useSnapshot(minorBodyFinderState)
	const { object, objectLoading, objectError, designation } = state
	const found = object?.kind === 'found' ? object : undefined
	const identity = selectedIdentity(state)
	const enrichment = rowEnrichment(state, row)
	const failure = objectError && minorBodyFailureNotice(objectError)
	const kind = enrichment ? describeBodyKind(enrichment.kind, enrichment.orbitClass) : found ? describeBodyKind(found.body.kind, found.body.orbitClass) : undefined
	const designations = identity && [`SPK-ID ${identity.spkId}`, (enrichment?.neo ?? found?.body.neo) && 'NEO', (enrichment?.pha ?? found?.body.pha) && 'PHA'].filter(Boolean).join(' · ')
	const transit = row.transit?.time

	return (
		<>
			<CollapsibleSection id={`${SECTION}.overview`} title="Overview">
				<ObjectTitle name={found?.body.name ?? row.fullName} kind={kind} designations={designations} designationsTitle="A near-Earth object has a perihelion within 1.3 au. A potentially hazardous asteroid is a screening of orbit and size, not an impact prediction." />
				<MinorBodyHandoffs identity={identity} site={site} transit={transit} />
				{enrichment?.poorlyDetermined && <OrbitWarning enrichment={enrichment} />}
				{!identity && !objectLoading && !failure && <Notice>The actions need the SPK-ID of the object from SBDB.</Notice>}
				{objectLoading && <Notice>Reading the object from SBDB…</Notice>}
				{failure && (
					<Notice error>
						Object details unavailable. {failure.title}: {failure.description}
					</Notice>
				)}
				{failure?.retry && designation && (
					<Button variant="secondary" className="self-start" onClick={() => void loadMinorBodyObject(minorBodyFinderState, designation)}>
						Retry
					</Button>
				)}
				{object?.kind === 'notFound' && <Notice>SBDB does not know this designation now, perhaps since it was identified with another object: {object.message}</Notice>}
				{object?.kind === 'ambiguous' && (
					<>
						<Notice>This designation matches several objects. Choose one.</Notice>
						{object.matches.map((match) => (
							<Button key={match.designation} variant="secondary" className="self-start" onClick={() => void loadMinorBodyObject(minorBodyFinderState, match.designation)}>
								{match.name}
							</Button>
						))}
					</>
				)}
			</CollapsibleSection>
			<TonightSection row={row} timeZone={timeZone} />
			<QualitySection row={row} />
			{identity && (
				<>
					<PositionSection row={row} night={night} site={site} timeZone={timeZone} body={identity} />
					<MotionSection night={night} site={site} body={identity} />
					<UncertaintySection night={night} site={site} spkId={identity.spkId} poorlyDetermined={enrichment?.poorlyDetermined === true} />
					<KernelSection row={row} night={night} identity={identity} />
				</>
			)}
			{found && (
				<>
					<MinorBodyOrbitSection details={found.details} idPrefix={SECTION} />
					<MinorBodyPhysicalSection details={found.details} idPrefix={SECTION} />
					<MinorBodyObservationsSection details={found.details} idPrefix={SECTION} />
					<MinorBodyVirtualImpactorsSection details={found.details} idPrefix={SECTION} />
					<CollapsibleSection id={`${SECTION}.source`} title="Source" summary={found.details.source} defaultOpen={false}>
						<Notice>
							{found.details.source} {found.details.sourceVersion}, read {formatZonedDateTime(found.details.fetchedAt, timeZone)}.
						</Notice>
					</CollapsibleSection>
				</>
			)}
		</>
	)
}
