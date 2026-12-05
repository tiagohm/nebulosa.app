import type { MinorBodyDetails, MinorBodyPublishedValue } from 'api'
import type { ReactNode } from 'react'
import { MISSING } from '../format'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'

// Sections of an inspector that show what SBDB publishes about a minor body (its orbit solution, physical parameters,
// discovery and observations, and virtual impactors), shared by the tools that open one, such as Close Approaches and
// Minor Bodies. Values are shown as published, with their units and uncertainties, and an unknown value is left out. Each
// section is keyed by the panel that shows it, so its expanded state belongs to that panel.

// What the MOID means.
const MOID_NOTE = 'The MOID is the smallest separation between two orbits, a property of the orbits and not of any encounter.'

// What the list of virtual impactors means.
const VIRTUAL_IMPACTOR_NOTE = 'As published by the JPL Sentry system through SBDB, for possible future impacts it has not ruled out.'

// Value of a published number with its uncertainty and units.
function publishedText({ value, sigma, units }: MinorBodyPublishedValue) {
	return [value ?? MISSING, sigma && `± ${sigma}`, units].filter(Boolean).join(' ')
}

// Rows of published values, with the reference of each.
function PublishedValues({ values }: { readonly values: readonly MinorBodyPublishedValue[] }) {
	return values.map((value) => (
		<div key={value.name}>
			<DataRow label={value.title}>{publishedText(value)}</DataRow>
			{value.notes && <Notice>{value.notes}</Notice>}
			{value.reference && <Notice>{value.reference}</Notice>}
		</div>
	))
}

// Datum shown only when there is a value.
export function OptionalDatum({ label, children }: { readonly label: string; readonly children?: ReactNode }) {
	return children === undefined || children === '' ? null : <DataRow label={label}>{children}</DataRow>
}

interface DetailsSectionProps {
	// What SBDB publishes about the body.
	readonly details: MinorBodyDetails
	// Namespace of the section identifiers, the panel's, such as "closeapproaches".
	readonly idPrefix: string
}

// Orbit solution of the body.
export function MinorBodyOrbitSection({ details: { orbit }, idPrefix }: DetailsSectionProps) {
	return (
		<CollapsibleSection id={`${idPrefix}.orbit`} title="Orbit" summary={`Solution ${orbit.orbitId}`} defaultOpen={false}>
			<DataRow label="Solution">{orbit.orbitId}</DataRow>
			<DataRow label="Solved">{orbit.solutionDate}</DataRow>
			<DataRow label="Epoch (TDB)">{orbit.epochCalendar}</DataRow>
			<DataRow label="Epoch JD (TDB)">{orbit.epoch}</DataRow>
			<DataRow label="Frame">{orbit.equinox}</DataRow>
			<PublishedValues values={orbit.elements} />
			<PublishedValues values={orbit.model} />
			<OptionalDatum label="Earth MOID">{orbit.moid && `${orbit.moid} au`}</OptionalDatum>
			<OptionalDatum label="Jupiter MOID">{orbit.moidJupiter && `${orbit.moidJupiter} au`}</OptionalDatum>
			<OptionalDatum label="Tisserand (Jupiter)">{orbit.tisserandJupiter}</OptionalDatum>
			<OptionalDatum label="Condition code">{orbit.conditionCode}</OptionalDatum>
			<OptionalDatum label="Residual RMS">{orbit.rms}</OptionalDatum>
			<OptionalDatum label="Ephemeris">{orbit.planetaryEphemeris}</OptionalDatum>
			<OptionalDatum label="Perturbers">{orbit.smallBodyEphemeris}</OptionalDatum>
			<OptionalDatum label="Valid until">{orbit.notValidAfter}</OptionalDatum>
			{orbit.comment && <Notice>{orbit.comment}</Notice>}
			<Notice>{MOID_NOTE}</Notice>
		</CollapsibleSection>
	)
}

// Physical parameters of the body, when any is published.
export function MinorBodyPhysicalSection({ details: { physical }, idPrefix }: DetailsSectionProps) {
	if (physical.length === 0) return null

	return (
		<CollapsibleSection id={`${idPrefix}.physical`} title="Physical Properties" summary={`${physical.length} published`} defaultOpen={false}>
			<PublishedValues values={physical} />
		</CollapsibleSection>
	)
}

// Discovery, observations, and what SBDB adds about them.
export function MinorBodyObservationsSection({ details, idPrefix }: DetailsSectionProps) {
	const { orbit, discovery, radar, satellites, alternateOrbits, alternateDesignations } = details

	return (
		<CollapsibleSection id={`${idPrefix}.observations`} title="Observations & Discovery" summary={`${orbit.observations} observations`} defaultOpen={false}>
			<OptionalDatum label="Discovered">{discovery?.date}</OptionalDatum>
			<OptionalDatum label="At">{discovery?.location}</OptionalDatum>
			<OptionalDatum label="By">{discovery?.who}</OptionalDatum>
			{discovery?.narrative && <Notice>{discovery.narrative}</Notice>}
			{discovery?.citation && <Notice>{discovery.citation}</Notice>}
			{alternateDesignations.length > 0 && <DataRow label="Also">{alternateDesignations.join(', ')}</DataRow>}
			<DataRow label="First observation">{orbit.firstObservation}</DataRow>
			<DataRow label="Last observation">{orbit.lastObservation}</DataRow>
			<OptionalDatum label="Data arc">{orbit.dataArc && `${orbit.dataArc} days`}</OptionalDatum>
			<DataRow label="Observations">{orbit.observations}</DataRow>
			<OptionalDatum label="Radar delay">{orbit.delayObservations}</OptionalDatum>
			<OptionalDatum label="Radar Doppler">{orbit.dopplerObservations}</OptionalDatum>
			{satellites.map((satellite) => (
				<DataRow key={satellite.name} label={satellite.confirmed ? 'Satellite' : 'Unconfirmed satellite'}>
					{satellite.name}
				</DataRow>
			))}
			{alternateOrbits.length > 0 && <DataRow label="Earlier solutions">{alternateOrbits.map((e) => e.orbitId).join(', ')}</DataRow>}
			{radar.length > 0 && (
				<>
					<Notice>Radar astrometry</Notice>
					<ul className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0 font-mono text-xs">
						{radar.map((e) => (
							<li key={`${e.epoch}${e.units}${e.value}`} title={e.observer}>
								{e.epoch} · {e.value}
								{e.sigma && ` ± ${e.sigma}`} {e.units}
							</li>
						))}
					</ul>
				</>
			)}
		</CollapsibleSection>
	)
}

// Virtual impactors, when SBDB lists any. An absent section says nothing about the risk.
export function MinorBodyVirtualImpactorsSection({ details: { virtualImpactors }, idPrefix }: DetailsSectionProps) {
	if (virtualImpactors.length === 0) return null

	return (
		<CollapsibleSection id={`${idPrefix}.virtual-impactors`} title="Virtual Impactors" summary={`${virtualImpactors.length} listed`} defaultOpen={false}>
			<ul className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0 font-mono text-xs">
				{virtualImpactors.map((e) => (
					<li key={e.date}>
						{e.date} · IP {e.probability}
						{e.palermo && ` · Palermo ${e.palermo}`}
						{e.torino && ` · Torino ${e.torino}`}
					</li>
				))}
			</ul>
			<Notice>{VIRTUAL_IMPACTOR_NOTE}</Notice>
		</CollapsibleSection>
	)
}
