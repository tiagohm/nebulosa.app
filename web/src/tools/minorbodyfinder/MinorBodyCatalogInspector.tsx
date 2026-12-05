import type { MinorBodyCatalogRow, MinorBodyFinderClock } from 'api'
import { useSnapshot } from 'valtio'
import { formatDateTime, formatFixed, formatLocalTime, formatZonedDateTime } from '../../format'
import type { SiteLocation } from '../../location/site'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { PanelActions } from '../../shell/PanelActions'
import { MinorBodyObservationsSection, MinorBodyOrbitSection, MinorBodyPhysicalSection, MinorBodyVirtualImpactorsSection } from '../../sky/MinorBodyDetailsSections'
import { Button } from '../../ui/Button'
import { DataRow, OptionalDataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { epochDate } from '../spicekernels/format'
import { generateKernelFor, spiceKernelsState } from '../spicekernels/spicekernels'
import { bodyKernels, checkMinorBodyTonight, describeBodyKind, formatDesignated, formatEvening, formatMinutes, formatPredictedMagnitude, generateMinorBodyKernel, loadMinorBodyObject, minorBodyFailureNotice, minorBodyFinderState, POORLY_DETERMINED_KERNEL_NOTE, poorOrbitFacts } from './minorbodyfinder'
import { MinorBodyHandoffs } from './MinorBodyHandoffs'

// Inspector of a recent discovery listed without a night: when it was first observed and designated, how well its orbit
// is known, whether it is observable on the evening of the filters from the active site (asked of JPL on demand, with the
// elevation of the filters), its handoffs and Generate Kernel in the panel's header, the kernels the library has of it, and
// what SBDB publishes about it.

// Prefix of the identifiers of the sections, which key their expanded state.
const SECTION = 'minorbodies.recent'

interface CatalogInspectorProps {
	readonly row: MinorBodyCatalogRow
	// Active observing site of the profile; absent without one.
	readonly site?: SiteLocation
	// IANA zone of the times.
	readonly timeZone: string
}

// Whether the recent discovery is observable on the evening of the filters, asked on demand.
function TonightSection({ row, site, timeZone }: CatalogInspectorProps) {
	const { catalogTonight, catalogTonightLoading, catalogTonightError, draft } = useSnapshot(minorBodyFinderState)
	const failure = catalogTonightError && minorBodyFailureNotice(catalogTonightError)
	const seen = catalogTonight?.row
	const evening = formatEvening(draft.eveningDate)
	const time = (clock: MinorBodyFinderClock | undefined, fallback: string) => (clock ? `${formatLocalTime(clock.time, timeZone, clock.time, false)}${clock.dark ? '' : ' (not dark)'}` : fallback)

	return (
		<CollapsibleSection id={`${SECTION}.tonight`} title="Evening (JPL)" summary={catalogTonight ? (seen ? 'Observable' : 'Not observable') : undefined}>
			{!site && <Notice>Set an observing site to ask whether it is observable.</Notice>}
			{site && (
				<Button
					variant="secondary"
					className="self-start"
					disabled={catalogTonightLoading}
					title={`Asks JPL whether it is above ${draft.elevationMin}° while dark on the evening of ${evening}, at any magnitude.`}
					onClick={() => void checkMinorBodyTonight(minorBodyFinderState, row.designation, site, draft.eveningDate, draft.elevationMin)}
				>
					{catalogTonightLoading ? 'Asking JPL…' : `Check the Evening of ${evening}`}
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
					<OptionalDataRow label="Predicted magnitude">{formatPredictedMagnitude(seen.magnitude, seen.magnitudeKind)}</OptionalDataRow>
					<DataRow label={`Above ${draft.elevationMin}° from`}>{time(seen.rise, 'darkness')}</DataRow>
					<DataRow label={`Above ${draft.elevationMin}° until`}>{time(seen.set, 'dawn')}</DataRow>
					<DataRow label="Transit">{time(seen.transit, '—')}</DataRow>
					<DataRow label={`Dark time above ${draft.elevationMin}°`}>{formatMinutes(seen.maxObservableMinutes)}</DataRow>
					<DataRow label="Distance">{formatFixed(seen.topocentricDistance, 3)} AU</DataRow>
					<Notice>JPL's prediction, read {formatDateTime(catalogTonight.fetchedAt, timeZone)}. Search the evening to see it with the others.</Notice>
				</>
			)}
		</CollapsibleSection>
	)
}

// Kernels the library has of the recent discovery, and Generate Kernel over the evening checked, or this month, declared
// to the panel's header after the handoffs.
function KernelSection({ row, identity }: { readonly row: MinorBodyCatalogRow; readonly identity: { readonly spkId: string; readonly designation: string; readonly name: string } }) {
	const { catalogTonight } = useSnapshot(minorBodyFinderState)
	const library = useSnapshot(spiceKernelsState)
	const kernels = bodyKernels(library.snapshot?.kernels, identity.spkId)
	const night = catalogTonight?.night
	const note = row.poorlyDetermined ? POORLY_DETERMINED_KERNEL_NOTE : undefined

	return (
		<CollapsibleSection id={`${SECTION}.kernel`} title="Kernel" summary={kernels.length === 0 ? 'None' : kernels.length === 1 ? '1 kernel' : `${kernels.length} kernels`}>
			{kernels.length === 0 && <Notice>No kernel of the library has this object. Without one, the offline switch leaves it without a position.</Notice>}
			{kernels.map((kernel) => (
				<DataRow key={kernel.id} label={kernel.name}>
					{kernel.start !== undefined && kernel.end !== undefined ? `${epochDate(kernel.start)} – ${epochDate(kernel.end)}` : '—'}
					{kernel.enabled ? '' : ' (disabled)'}
				</DataRow>
			))}
			<PanelActions
				actions={[
					{
						id: 'kernel',
						icon: 'database',
						badge: 'plus',
						label: `Generate Kernel (opens the SPICE Kernel Library on its generation form, over ${night ? 'the evening checked' : 'this month'}; nothing is generated until confirmed there)`,
						onClick: () => (night ? generateMinorBodyKernel(identity, night, row.poorlyDetermined) : generateKernelFor({ body: identity, months: 1, source: 'horizons', note })),
					},
				]}
			/>
		</CollapsibleSection>
	)
}

// Inspector of the recent discovery selected.
export function MinorBodyCatalogInspector({ row, site, timeZone }: CatalogInspectorProps) {
	const { object, objectLoading, objectError, designation, catalogTonight } = useSnapshot(minorBodyFinderState)
	const found = object?.kind === 'found' ? object : undefined
	const failure = objectError && minorBodyFailureNotice(objectError)
	const identity = { spkId: row.spkId, designation: row.designation, name: found?.body.name ?? row.fullName }

	return (
		<>
			<CollapsibleSection id={`${SECTION}.overview`} title="Overview">
				<ObjectTitle name={identity.name} kind={describeBodyKind(row.kind, row.orbitClass)} designations={[`SPK-ID ${row.spkId}`, row.neo && 'NEO', row.pha && 'PHA'].filter(Boolean).join(' · ')} />
				<MinorBodyHandoffs identity={identity} site={site} transit={catalogTonight?.row?.transit?.time} />
				{row.poorlyDetermined && <Notice warning>{poorOrbitFacts(row)}: the place may be off by arcminutes. Use a wide field and plate solve.</Notice>}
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
				<OptionalDataRow label="First observed">{row.firstObservation}</OptionalDataRow>
				<OptionalDataRow label="Designated">{row.designated && formatDesignated(row.designated)}</OptionalDataRow>
				<OptionalDataRow label="Data arc">{row.dataArcDays === undefined ? undefined : `${row.dataArcDays} ${row.dataArcDays === 1 ? 'day' : 'days'}`}</OptionalDataRow>
				<OptionalDataRow label="Condition code">{row.conditionCode}</OptionalDataRow>
				<OptionalDataRow label="Orbit solved">{row.solutionDate === undefined ? undefined : formatDateTime(row.solutionDate, 'UTC', false)}</OptionalDataRow>
				<OptionalDataRow label="Absolute magnitude H">{row.absoluteMagnitude === undefined ? undefined : `${formatFixed(row.absoluteMagnitude, 2)} mag`}</OptionalDataRow>
				<OptionalDataRow label="Comet M1, K1">{row.cometMagnitude === undefined ? undefined : `${formatFixed(row.cometMagnitude, 1)} mag, ${row.cometSlope ?? '—'}`}</OptionalDataRow>
				<OptionalDataRow label="Perihelion">{row.perihelionDistance === undefined ? undefined : `${formatFixed(row.perihelionDistance, 3)} AU${row.perihelionDate ? ` on ${row.perihelionDate} TDB` : ''}`}</OptionalDataRow>
				<Notice>The first observation is the earliest used in the orbit; images found later (precoveries) move it back. The designation names the half-month it was assigned in.</Notice>
			</CollapsibleSection>
			<TonightSection row={row} site={site} timeZone={timeZone} />
			<KernelSection row={row} identity={identity} />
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
