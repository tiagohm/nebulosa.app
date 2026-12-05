import type { CloseApproach, CloseApproachBody, MinorBody } from 'api'
import type { ReactNode } from 'react'
import { useSnapshot } from 'valtio'
import { formatDate, formatDateTime, formatFixed, formatZonedDateTime, formatSentence } from '../../format'
import type { DisplayZone } from '../../location/zone'
import { CLOSE_APPROACH_BODIES, type CloseApproachDistanceDisplay } from '../../profile/schema'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { MinorBodyObservationsSection, MinorBodyOrbitSection, MinorBodyPhysicalSection, MinorBodyVirtualImpactorsSection } from '../../sky/MinorBodyDetailsSections'
import { Button } from '../../ui/Button'
import { DataRow, OptionalDataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { Pager } from '../../ui/Pager'
import { Select } from '../../ui/Select'
import { FoldedNote } from '../observingplanner/FoldedNote'
import {
	BODY_NAMES,
	bodyName,
	type CloseApproachesState,
	closeApproachesState,
	closeApproachFailureNotice,
	filterCloseApproachHistory,
	formatDiameter,
	formatDistance,
	formatDistanceRange,
	formatTimeUncertainty,
	formatVelocity,
	HISTORY_WINDOW_LABELS,
	HISTORY_WINDOWS,
	loadCloseApproachObject,
	pageCloseApproachHistory,
	selectCloseApproach,
} from './closeapproaches'

// Inspector of the Close Approaches tool: what the encounter selected says on its own, where the object stands in the sky
// of the active site, then what SBDB publishes about the object, each section only when it has something. Values are
// shown as published, with their units and uncertainties, and an unknown value is left out. Terms that are easy to read
// as a risk say what they mean: none of them is a prediction.

// What a close approach distance and its range mean.
const RANGE_NOTE = 'Distances are from the target center. The 3σ range is the uncertainty of the nominal distance, not a size of the object.'

// What the two velocities mean.
const VELOCITY_NOTE = 'Vrel is the speed relative to the target at the approach, Vinf the speed relative to a massless target at infinity.'

// What the classes mean.
const CLASS_NOTE = 'A near-Earth object has a perihelion within 1.3 au. A potentially hazardous asteroid is a screening of orbit and size, not an impact prediction.'

interface EncounterProps {
	// Encounter selected.
	readonly approach: CloseApproach
	// Zone of the times, and why it was chosen.
	readonly zone: DisplayZone
	// Unit of the distances.
	readonly distanceDisplay: CloseApproachDistanceDisplay
}

// Overview of the encounter and, once known, of the object.
function Overview({ approach, zone, distanceDisplay, body, children }: EncounterProps & { readonly body?: MinorBody; readonly children?: ReactNode }) {
	const { distance, distanceMin, distanceMax, time, fullName, designation } = approach

	return (
		<CollapsibleSection id="closeapproaches.overview" title="Overview">
			<ObjectTitle name={body?.name ?? fullName ?? designation} kind={body && `${body.kind === 'comet' ? 'Comet' : 'Asteroid'} · ${body.orbitClass}`} designations={body && [`SPK-ID ${body.spkId}`, body.neo && 'NEO', body.pha && 'PHA'].filter(Boolean).join(' · ')} designationsTitle={CLASS_NOTE} />
			<DataRow label="Nominal distance">{formatDistance(distance, distanceDisplay)}</DataRow>
			<OptionalDataRow label="3σ range">{formatDistanceRange(distanceMin, distanceMax, distanceDisplay)}</OptionalDataRow>
			<DataRow label="Time">{formatDateTime(time, zone.zone)}</DataRow>
			{children}
		</CollapsibleSection>
	)
}

// What the encounter publishes, including its raw time in TDB.
function ApproachSection({ approach }: { readonly approach: CloseApproach }) {
	const { body, jd, calendarDate, timeUncertainty, relativeVelocity, infiniteVelocity, orbitId, absoluteMagnitude, diameter, diameterSigma } = approach

	return (
		<CollapsibleSection id="closeapproaches.approach" title="Close Approach">
			<DataRow label="Target">{bodyName(body)}</DataRow>
			<DataRow label="JD (TDB)">{jd}</DataRow>
			<DataRow label="Calendar (TDB)">{calendarDate}</DataRow>
			<OptionalDataRow label="Time 3σ">{timeUncertainty && formatTimeUncertainty(timeUncertainty)}</OptionalDataRow>
			<DataRow label="Vrel">{formatVelocity(relativeVelocity)}</DataRow>
			<OptionalDataRow label="Vinf">{infiniteVelocity === undefined ? undefined : formatVelocity(infiniteVelocity)}</OptionalDataRow>
			<DataRow label="Orbit solution">{orbitId}</DataRow>
			<OptionalDataRow label="Absolute magnitude H">{absoluteMagnitude === undefined ? undefined : `${formatFixed(absoluteMagnitude, 2)} mag`}</OptionalDataRow>
			<OptionalDataRow label="Diameter (1σ)">{diameter === undefined ? undefined : formatDiameter(diameter, diameterSigma)}</OptionalDataRow>
			<FoldedNote summary="What the range and speeds mean">
				{RANGE_NOTE} {VELOCITY_NOTE}
			</FoldedNote>
		</CollapsibleSection>
	)
}

// Other encounters of the object with any target, paged by JPL.
function OtherApproachesSection({ zone, distanceDisplay }: Omit<EncounterProps, 'approach'>) {
	const { history, historyBody, historyWindow, historyPage, historyLoading, historyError, selected } = useSnapshot(closeApproachesState) as CloseApproachesState

	return (
		<CollapsibleSection id="closeapproaches.other-approaches" title="Other Approaches" summary={history && `${history.total} in this span`} defaultOpen={false}>
			<Select label="Target" options={CLOSE_APPROACH_BODIES} value={historyBody} format={(value: CloseApproachBody) => BODY_NAMES[value]} onChange={(value) => void filterCloseApproachHistory(closeApproachesState, { historyBody: value })} />
			<Select label="Span" options={HISTORY_WINDOWS} value={historyWindow} format={(value) => HISTORY_WINDOW_LABELS[value]} onChange={(value) => void filterCloseApproachHistory(closeApproachesState, { historyWindow: value })} />
			{historyError && <Notice error>{formatSentence(historyError)}</Notice>}
			{historyLoading && !history && <Notice>Reading from JPL…</Notice>}
			{history?.rows.length === 0 && <Notice>No approaches in this span.</Notice>}
			<ul className="m-0 flex list-none flex-col gap-1 p-0">
				{history?.rows.map((approach) => (
					<li key={approach.id}>
						<button
							type="button"
							onClick={() => void selectCloseApproach(closeApproachesState, approach)}
							className={`flex w-full cursor-pointer items-baseline justify-between gap-2 rounded-sm border-0 px-1 py-0.5 text-left font-mono text-xs hover:bg-base-300 focus-visible:outline-2 focus-visible:outline-accent ${selected?.id === approach.id ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-200'}`}
						>
							<span>{formatDate(approach.time, zone.zone)}</span>
							<span>{bodyName(approach.body)}</span>
							<span>{formatDistance(approach.distance, distanceDisplay)}</span>
						</button>
					</li>
				))}
			</ul>
			{history && <Pager page={historyPage - 1} total={history.total} pageSize={history.pageSize} noun="approaches" loading={historyLoading} onPage={(index) => void pageCloseApproachHistory(closeApproachesState, index + 1)} />}
		</CollapsibleSection>
	)
}

// Inspector of the encounter selected: `actions` receives the body once known and declares the actions of the panel's
// header, and
// `observability` receives it right after, before what the encounter and SBDB publish.
export function CloseApproachInspector({ approach, zone, distanceDisplay, actions, observability }: EncounterProps & { readonly actions: (body: MinorBody) => ReactNode; readonly observability: (body: MinorBody) => ReactNode }) {
	const { object, objectLoading, objectError, designation } = useSnapshot(closeApproachesState) as CloseApproachesState
	const found = object?.kind === 'found' ? object : undefined
	const failure = objectError && closeApproachFailureNotice(objectError)

	return (
		<>
			<Overview approach={approach} zone={zone} distanceDisplay={distanceDisplay} body={found?.body}>
				{found && actions(found.body)}
				{objectLoading && <Notice>Reading the object from SBDB…</Notice>}
				{failure && (
					<Notice error>
						Object details unavailable. {failure.title}: {failure.description}
					</Notice>
				)}
				{failure?.retry && designation && (
					<Button variant="secondary" className="self-start" onClick={() => void loadCloseApproachObject(closeApproachesState, designation)}>
						Retry
					</Button>
				)}
				{object?.kind === 'notFound' && <Notice>SBDB does not know this designation: {object.message}</Notice>}
				{object?.kind === 'ambiguous' && (
					<>
						<Notice>This designation matches several objects. Choose one.</Notice>
						{object.matches.map((match) => (
							<Button key={match.designation} variant="secondary" className="self-start" onClick={() => void loadCloseApproachObject(closeApproachesState, match.designation)}>
								{match.name}
							</Button>
						))}
					</>
				)}
			</Overview>
			{found && observability(found.body)}
			<ApproachSection approach={approach} />
			{found && (
				<>
					<MinorBodyOrbitSection details={found.details} idPrefix="closeapproaches" />
					<MinorBodyPhysicalSection details={found.details} idPrefix="closeapproaches" />
					<MinorBodyObservationsSection details={found.details} idPrefix="closeapproaches" />
					<MinorBodyVirtualImpactorsSection details={found.details} idPrefix="closeapproaches" />
					<OtherApproachesSection zone={zone} distanceDisplay={distanceDisplay} />
					<CollapsibleSection id="closeapproaches.source" title="Source" summary={found.details.source} defaultOpen={false}>
						<Notice>
							{found.details.source} {found.details.sourceVersion}, read {formatZonedDateTime(found.details.fetchedAt, zone.zone)}.
						</Notice>
					</CollapsibleSection>
				</>
			)}
		</>
	)
}
