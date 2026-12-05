import type { MinorBodyCatalogRow } from 'api'
import { useSnapshot } from 'valtio'
import { formatDateTime, formatFixed, formatLocalTime, formatZonedDateTime } from '../../format'
import type { SiteLocation } from '../../location/site'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { MinorBodyObservationsSection, MinorBodyOrbitSection, MinorBodyPhysicalSection, MinorBodyVirtualImpactorsSection, OptionalDatum } from '../../sky/MinorBodyDetailsSections'
import { Button } from '../../ui/Button'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { generateKernelFor } from '../spicekernels/spicekernels'
import { checkMinorBodyTonight, formatDesignated, formatMinutes, formatPredictedMagnitude, generateMinorBodyKernel, loadMinorBodyObject, minorBodyFailureNotice, minorBodyFinderState, POORLY_DETERMINED_KERNEL_NOTE } from './minorbodyfinder'
import { MinorBodyHandoffs } from './MinorBodyHandoffs'

// Inspector of a recent discovery: when it was first observed and designated, how well its orbit is known, whether it is
// observable tonight from the active site (asked of JPL on demand, with the evening and elevation of the Observable mode),
// its handoffs, and what SBDB publishes about it.

// Prefix of the identifiers of the sections, which key their expanded state.
const SECTION = 'minorbodies.recent'

// What a poorly determined orbit means for an observer.
const POOR_ORBIT_NOTE = 'Poorly determined orbit: the predicted place may be off by arcminutes or more.'

interface CatalogInspectorProps {
	readonly row: MinorBodyCatalogRow
	// Active observing site of the profile; absent without one.
	readonly site?: SiteLocation
	// IANA zone of the times.
	readonly timeZone: string
}

// Whether the recent discovery is observable tonight, asked on demand.
function TonightSection({ row, site, timeZone }: CatalogInspectorProps) {
	const { catalogTonight, catalogTonightLoading, catalogTonightError, draft } = useSnapshot(minorBodyFinderState)
	const failure = catalogTonightError && minorBodyFailureNotice(catalogTonightError)
	const seen = catalogTonight?.row
	const time = (clock: { readonly time: number; readonly dark: boolean } | undefined, fallback: string) => (clock ? `${formatLocalTime(clock.time, timeZone, clock.time, false)}${clock.dark ? '' : ' (not dark)'}` : fallback)

	return (
		<CollapsibleSection id={`${SECTION}.tonight`} title="Tonight (JPL)" summary={catalogTonight ? (seen ? 'Observable' : 'Not observable') : undefined}>
			{!site && <Notice>Set an observing site to ask whether it is observable.</Notice>}
			{site && (
				<Button
					variant="secondary"
					className="self-start"
					disabled={catalogTonightLoading}
					title={`Asks JPL whether it is above ${draft.elevationMin}° while dark on the evening of ${draft.eveningDate}, at any magnitude.`}
					onClick={() => void checkMinorBodyTonight(minorBodyFinderState, row.designation, site, draft.eveningDate, draft.elevationMin)}
				>
					{catalogTonightLoading ? 'Asking JPL…' : `Observable on ${draft.eveningDate}?`}
				</Button>
			)}
			{failure && (
				<Notice error>
					{failure.title}: {failure.description}
				</Notice>
			)}
			{catalogTonight && !seen && <Notice>JPL predicts it is never above {draft.elevationMin}° while dark that night.</Notice>}
			{seen && (
				<>
					<OptionalDatum label="Predicted magnitude">{formatPredictedMagnitude(seen.magnitude, seen.magnitudeKind)}</OptionalDatum>
					<DataRow label={`Above ${draft.elevationMin}°`}>
						{time(seen.rise, 'darkness')} – {time(seen.set, 'dawn')}
					</DataRow>
					<DataRow label="Transit">{time(seen.transit, '—')}</DataRow>
					<DataRow label="Observable while dark">{formatMinutes(seen.maxObservableMinutes)}</DataRow>
					<DataRow label="Distance">{formatFixed(seen.topocentricDistance, 3)} AU</DataRow>
					<Notice>JPL's prediction, read {formatDateTime(catalogTonight.fetchedAt, timeZone)}. Search the Observable mode for the night to see it with the others.</Notice>
				</>
			)}
		</CollapsibleSection>
	)
}

// Inspector of the recent discovery selected.
export function MinorBodyCatalogInspector({ row, site, timeZone }: CatalogInspectorProps) {
	const { object, objectLoading, objectError, designation, catalogTonight } = useSnapshot(minorBodyFinderState)
	const found = object?.kind === 'found' ? object : undefined
	const failure = objectError && minorBodyFailureNotice(objectError)
	const identity = { spkId: row.spkId, designation: row.designation, name: found?.body.name ?? row.fullName }
	const night = catalogTonight?.night

	return (
		<>
			<CollapsibleSection id={`${SECTION}.overview`} title="Overview">
				<ObjectTitle name={identity.name} kind={`${row.kind === 'comet' ? 'Comet' : 'Asteroid'}${row.orbitClass ? ` · ${row.orbitClass}` : ''}`} designations={[`SPK-ID ${row.spkId}`, row.neo && 'NEO', row.pha && 'PHA'].filter(Boolean).join(' · ')} />
				{row.poorlyDetermined && <Notice warning>{POOR_ORBIT_NOTE}</Notice>}
				<MinorBodyHandoffs identity={identity} site={site} />
				<Button
					variant="secondary"
					className="self-start"
					title="Opens the SPICE Kernel Library on its generation form with this object; nothing is generated until you confirm there."
					onClick={() => (night ? generateMinorBodyKernel(identity, night, row.poorlyDetermined) : generateKernelFor({ body: identity, months: 1, source: 'horizons', note: row.poorlyDetermined ? POORLY_DETERMINED_KERNEL_NOTE : undefined }))}
				>
					Generate Kernel…
				</Button>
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
			</CollapsibleSection>
			<CollapsibleSection id={`${SECTION}.discovery`} title="Discovery & Orbit Quality" summary={row.firstObservation && `First observed ${row.firstObservation}`}>
				<OptionalDatum label="First observed">{row.firstObservation}</OptionalDatum>
				<OptionalDatum label="Designated">{row.designated && formatDesignated(row.designated)}</OptionalDatum>
				<OptionalDatum label="Data arc">{row.dataArcDays === undefined ? undefined : `${row.dataArcDays} ${row.dataArcDays === 1 ? 'day' : 'days'}`}</OptionalDatum>
				<OptionalDatum label="Condition code">{row.conditionCode}</OptionalDatum>
				<OptionalDatum label="Orbit solved">{row.solutionDate === undefined ? undefined : formatDateTime(row.solutionDate, 'UTC', false)}</OptionalDatum>
				<OptionalDatum label="Absolute magnitude H">{row.absoluteMagnitude === undefined ? undefined : `${formatFixed(row.absoluteMagnitude, 2)} mag`}</OptionalDatum>
				<OptionalDatum label="Comet M1, K1">{row.cometMagnitude === undefined ? undefined : `${formatFixed(row.cometMagnitude, 1)} mag, ${row.cometSlope ?? '—'}`}</OptionalDatum>
				<OptionalDatum label="Perihelion">{row.perihelionDistance === undefined ? undefined : `${formatFixed(row.perihelionDistance, 3)} AU${row.perihelionDate ? ` on ${row.perihelionDate} TDB` : ''}`}</OptionalDatum>
				<Notice>The first observation is the earliest used in the orbit; images found later (precoveries) move it back. The designation names the half-month it was assigned in.</Notice>
			</CollapsibleSection>
			<TonightSection row={row} site={site} timeZone={timeZone} />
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
