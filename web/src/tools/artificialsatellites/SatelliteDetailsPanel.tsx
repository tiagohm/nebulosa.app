import type { SatelliteQuality } from 'api'
import { useSnapshot } from 'valtio'
import { formatClockTime, formatDegrees, formatDuration, formatFixed, formatFullTurn, formatGeographic, formatKilometers, formatSpan, formatSpeed, formatZonedDateTime, formatSentence } from '../../format'
import { type GeographicLocation, openObservingSites } from '../../location/site'
import type { DisplayZone } from '../../location/zone'
import { activeProfile, profileState, satelliteFavorites, setSatelliteFavorite } from '../../profile/profile'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { PanelActions } from '../../shell/PanelActions'
import { formatDeclination, formatRightAscension } from '../../sky/format'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { DataList, DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { useNow } from '../../useNow'
import { artificialSatellitesState, formatElementAge, highestVisiblePoint, NEXT_PASS_MIN_ALTITUDE, NEXT_PASS_WINDOW_MS, POSITION_REFRESH_MS, setSatelliteElementSource, SHADOW_LABELS, showSatelliteInSky } from './artificialsatellites'

// Contextual panel of Artificial Satellites: the satellite selected, its next visible pass and its position now for the
// observing site of the active profile (read again every POSITION_REFRESH_MS, its time in the display zone), its orbit,
// and where its elements
// come from (their epoch in the display zone). Every value is the server's; an absent one is left out, never shown as 0. Positions
// are geometric; the RA/Dec of date are those the Sky draws, J2000 is ICRS. The satellite's next sunset and sunrise (its
// entry into the Earth's umbra and its exit) count down every second between two readings. Showing it in the Sky, now or
// at the highest point of its next pass, and marking it as a favorite are actions of the panel's header.

// Names of the SATCAT object types.
const OBJECT_TYPE_NAMES = { payload: 'Payload', rocketBody: 'Rocket body', debris: 'Debris', unknown: 'Unknown' } as const

// Names of the SATCAT operational status codes.
const STATUS_NAMES: Readonly<Record<string, string>> = { '+': 'Operational', '-': 'Nonoperational', P: 'Partially operational', B: 'Backup', S: 'Spare', X: 'Extended mission', D: 'Decayed', '?': 'Unknown' }

// Words of each reason lowering the quality of a prediction.
const QUALITY_REASONS: Readonly<Record<SatelliteQuality['reasons'][number], string>> = {
	decayed: 'the catalog dates its decay before this time',
	propagationError: 'SGP4 cannot propagate the elements to this time',
	elementsAging: 'the elements are getting old for this orbit',
	elementsOld: 'the elements are too old for this orbit',
	eopApproximate: 'no Earth orientation data for this time (UT1 taken as UTC)',
}

// Tone of each suitability: a usable prediction is plain, an approximate one asks for attention, and an unreliable one
// is a failure.
const QUALITY_TONES = { usable: 'default', caution: 'warning', unavailable: 'danger' } as const

// Properties of the quality row of a prediction.
interface QualityRowProps {
	// Quality of the prediction.
	readonly quality: SatelliteQuality
	// What the quality is judged over, which names the row: the instant of a reading or the window of a result.
	readonly scope: 'now' | 'window'
}

// Quality of a prediction, in words, named by what it is judged over: the age of the elements differs between an instant
// and a window, whose worst instant counts.
export function QualityRow({ quality, scope }: QualityRowProps) {
	const text = quality.suitability === 'usable' ? 'Usable' : `${quality.suitability === 'caution' ? 'Approximate' : 'Unreliable'}: ${quality.reasons.map((reason) => QUALITY_REASONS[reason]).join('; ')}`
	return (
		<DataRow label={scope === 'now' ? 'Prediction now' : 'Prediction over the window'} tone={QUALITY_TONES[quality.suitability]}>
			{text}
		</DataRow>
	)
}

// Interval of the countdowns to the satellite's sunset and sunrise and to its next visible pass, in milliseconds.
const COUNTDOWN_INTERVAL_MS = 1000

// Properties of a crossing of the Earth's umbra.
interface ShadowCrossingRowProps {
	// Label of the row.
	readonly label: string
	// Instant of the crossing, Unix milliseconds (UTC).
	readonly time: number
	// Zone the time of day is written in, an IANA name.
	readonly timeZone: string
}

// Row of a crossing of the Earth's umbra: its time of day and a countdown to it, which stays at zero once it is past
// until the next reading replaces it.
function ShadowCrossingRow({ label, time, timeZone }: ShadowCrossingRowProps) {
	const now = useNow(true, COUNTDOWN_INTERVAL_MS)
	return <DataRow label={label}>{`${formatClockTime(time, timeZone, { seconds: true })} (in ${formatDuration(Math.max(0, (time - now) / 1000))})`}</DataRow>
}

// Properties of the section of the next visible pass.
interface NextPassSectionProps {
	// Name of the satellite selected.
	readonly name: string
	// Observing site of the active profile, which the pass is for.
	readonly observer: GeographicLocation
	// Zone the times are written in, an IANA name.
	readonly timeZone: string
}

// Next visible pass of the satellite selected within NEXT_PASS_WINDOW_MS: when it can be seen, counted down every
// COUNTDOWN_INTERVAL_MS, its highest visible point, and where it starts and ends, with the way to its other passes.
function NextPassSection({ name, observer, timeZone }: NextPassSectionProps) {
	const { selectedId, nextPass, nextPassLoading, nextPassError } = useSnapshot(artificialSatellitesState)
	const now = useNow(!!nextPass, COUNTDOWN_INTERVAL_MS)
	const days = NEXT_PASS_WINDOW_MS / 86_400_000
	const first = nextPass?.visible[0]
	const last = nextPass?.visible.at(-1)
	const highest = nextPass ? highestVisiblePoint(nextPass) : undefined
	const countdown = first && (first.start <= now ? 'Now' : `in ${formatDuration((first.start - now) / 1000)}`)
	const summary = countdown ?? (nextPass === null ? 'none' : undefined)

	return (
		<CollapsibleSection id="satellites.nextPass" title="Next Visible Pass" summary={summary}>
			{highest && selectedId && <PanelActions actions={[{ id: 'skyAtHighest', icon: 'sky', badge: 'peak', label: 'Show in Sky at the Highest Visible Point', primary: true, onClick: () => showSatelliteInSky(selectedId, name, observer, highest.time) }]} />}
			{nextPassError && <Notice error>{formatSentence(nextPassError)}</Notice>}
			{nextPassLoading && nextPass === undefined && <Notice>{`Searching the next ${days} days…`}</Notice>}
			{nextPass === null && <Notice>{`No visible pass above ${NEXT_PASS_MIN_ALTITUDE}° in the next ${days} days.`}</Notice>}
			{nextPass && first && last && highest && (
				<DataList>
					<DataRow label="Visible">{formatSpan(first.start, last.end, timeZone)}</DataRow>
					<DataRow label="Starts">{countdown}</DataRow>
					<DataRow label="Highest">{`${formatClockTime(highest.time, timeZone)} · ${formatDegrees(highest.altitude, 1)}`}</DataRow>
					<DataRow label="Azimuth">{`${formatFullTurn(nextPass.start.azimuth, 0)} to ${formatFullTurn(nextPass.end.azimuth, 0)}`}</DataRow>
				</DataList>
			)}
			<Actions>
				<Button variant="secondary" title={`Shows the passes of ${name} over more days.`} onClick={() => (artificialSatellitesState.tab = 'passes')}>
					All Passes
				</Button>
			</Actions>
		</CollapsibleSection>
	)
}

// Properties of the panel of the satellite selected.
interface SatelliteDetailsPanelProps {
	// Observing site of the active profile, which the position is for; absent for the Earth's center.
	readonly observer?: GeographicLocation
	// Zone the time of the position is shown in.
	readonly zone: DisplayZone
}

// Panel of the satellite selected.
export function SatelliteDetailsPanel({ observer, zone }: SatelliteDetailsPanelProps) {
	const { selectedId, details, detailsError, position, positionError } = useSnapshot(artificialSatellitesState)
	const profiles = useSnapshot(profileState)
	const favorite = !!selectedId && satelliteFavorites(activeProfile(profiles).settings).includes(selectedId)
	if (!selectedId) return null

	const object = details?.object
	const orbit = details?.orbit
	const elements = details?.elements
	const p = position?.position
	const shadowCrossings = position?.shadowCrossings
	const crossings =
		shadowCrossings &&
		[
			{ label: 'Satellite sunset', time: shadowCrossings.entry },
			{ label: 'Satellite sunrise', time: shadowCrossings.exit },
		]
			.filter((crossing): crossing is { label: string; time: number } => crossing.time !== undefined)
			.sort((a, b) => a.time - b.time)
	const name = object?.name ?? selectedId
	const timeZone = zone.zone

	return (
		<>
			<CollapsibleSection id="satellites.satellite" title="Satellite" summary={name}>
				<ObjectTitle name={name} />
				{detailsError && <Notice error>{formatSentence(detailsError)}</Notice>}
				<DataList>
					<DataRow label="NORAD ID">{selectedId}</DataRow>
					{object?.cosparId && <DataRow label="COSPAR ID">{object.cosparId}</DataRow>}
					{object?.objectType && <DataRow label="Type">{OBJECT_TYPE_NAMES[object.objectType]}</DataRow>}
					{object?.opsStatus && <DataRow label="Status">{STATUS_NAMES[object.opsStatus] ?? object.opsStatus}</DataRow>}
					{object?.owner && <DataRow label="Owner">{object.owner}</DataRow>}
					{object?.launchDate && <DataRow label="Launch">{object.launchDate}</DataRow>}
					{object?.decayDate && (
						<DataRow label="Decay" tone="danger">
							{object.decayDate}
						</DataRow>
					)}
					<DataRow label="Brightness">Unknown</DataRow>
				</DataList>
				<PanelActions
					actions={[
						{ id: 'favorite', icon: 'favorite', label: favorite ? 'Remove from favorites' : 'Add to favorites', filled: favorite, primary: true, onClick: () => setSatelliteFavorite(profileState, selectedId, !favorite) },
						{ id: 'sky', icon: 'sky', label: "Show in Sky (keeps the Sky's clock)", disabled: !elements, primary: true, reason: 'the satellite has no orbital elements', onClick: () => showSatelliteInSky(selectedId, name, observer) },
					]}
				/>
				{!elements && details && <Notice>This satellite has catalog data only: no orbital elements to predict it with. Download a group that lists it, or import its elements.</Notice>}
			</CollapsibleSection>

			{elements && observer && <NextPassSection name={name} observer={observer} timeZone={timeZone} />}

			{elements && (
				<CollapsibleSection id="satellites.position" title="Position Now" summary={p?.altitude === undefined ? undefined : `altitude ${formatDegrees(p.altitude, 1)}`}>
					{positionError && <Notice error>{formatSentence(positionError)}</Notice>}
					{p && position && (
						<DataList>
							<DataRow label="Time">{formatZonedDateTime(p.time, timeZone)}</DataRow>
							<DataRow label="Seen from">{p.center === 'topocentric' ? 'The observing site' : "The Earth's center"}</DataRow>
							{p.altitude !== undefined && <DataRow label="Altitude">{`${formatDegrees(p.altitude)} (${p.altitude > 0 ? 'above' : 'below'} the horizon)`}</DataRow>}
							{p.azimuth !== undefined && <DataRow label="Azimuth">{formatFullTurn(p.azimuth)}</DataRow>}
							<DataRow label="RA (of date)">{formatRightAscension(p.rightAscension)}</DataRow>
							<DataRow label="Dec (of date)">{formatDeclination(p.declination)}</DataRow>
							<DataRow label="RA (J2000)">{formatRightAscension(p.rightAscensionJ2000)}</DataRow>
							<DataRow label="Dec (J2000)">{formatDeclination(p.declinationJ2000)}</DataRow>
							<DataRow label="Constellation">{p.constellation}</DataRow>
							<DataRow label="Distance">{formatKilometers(p.distanceKm)}</DataRow>
							<DataRow label="Height">{formatKilometers(p.heightKm, 1)}</DataRow>
							<DataRow label="Below">{formatGeographic((p.subpointLatitude * 180) / Math.PI, (p.subpointLongitude * 180) / Math.PI, 2)}</DataRow>
							<QualityRow quality={position.quality} scope="now" />
						</DataList>
					)}
					<Notice>{observer ? `Read every ${POSITION_REFRESH_MS / 1000} seconds for the observing site of the profile.` : `Read every ${POSITION_REFRESH_MS / 1000} seconds from the Earth's center: set the observing site of the profile to see the altitude and the passes.`}</Notice>
					{!observer && (
						<Button variant="ghost" className="self-start" onClick={() => openObservingSites()}>
							Set Location
						</Button>
					)}
				</CollapsibleSection>
			)}

			{p && (
				<CollapsibleSection id="satellites.motion" title="Motion & Illumination" defaultOpen={false}>
					<DataList>
						{p.rangeRateKmPerSecond !== undefined && <DataRow label="Range rate">{`${formatSpeed(p.rangeRateKmPerSecond, 3)} (${p.rangeRateKmPerSecond > 0 ? 'receding' : 'approaching'})`}</DataRow>}
						{p.angularRate !== undefined && <DataRow label="Angular speed">{`${formatDegrees(p.angularRate, 3)}/s`}</DataRow>}
						<DataRow label="Orbital speed">{formatSpeed(p.speedKmPerSecond, 3)}</DataRow>
						<DataRow label="Illumination">{SHADOW_LABELS[p.shadow]}</DataRow>
						{crossings?.length === 0 && <DataRow label="Satellite sunset">None within 1.5 orbits</DataRow>}
						{crossings?.map((crossing) => (
							<ShadowCrossingRow key={crossing.label} label={crossing.label} time={crossing.time} timeZone={timeZone} />
						))}
						{p.sunAltitude !== undefined && <DataRow label="Sun altitude here">{formatDegrees(p.sunAltitude, 1)}</DataRow>}
					</DataList>
					<Notice>Orbital speed is relative to the Earth's center. Sunset and sunrise are the satellite's entry into the Earth's umbra and its exit, within 1.5 orbits (2 days at most). No magnitude is estimated: the reflectivity of most satellites is unknown.</Notice>
				</CollapsibleSection>
			)}

			{orbit && (
				<CollapsibleSection id="satellites.orbit" title="Orbit" defaultOpen={false}>
					<DataList>
						<DataRow label="Mean motion">{`${formatFixed(orbit.meanMotion, 8)} rev/day`}</DataRow>
						<DataRow label="Period (derived)">{`${formatFixed(orbit.periodMinutes, 2)} min`}</DataRow>
						<DataRow label="Inclination">{formatDegrees(orbit.inclination, 4)}</DataRow>
						<DataRow label="Eccentricity">{formatFixed(orbit.eccentricity, 7)}</DataRow>
						<DataRow label="RAAN">{formatDegrees(orbit.rightAscensionOfAscendingNode, 4)}</DataRow>
						<DataRow label="Arg. of perigee">{formatDegrees(orbit.argumentOfPerigee, 4)}</DataRow>
						<DataRow label="Mean anomaly">{formatDegrees(orbit.meanAnomaly, 4)}</DataRow>
						<DataRow label="B*">{orbit.bstar.toExponential(4)}</DataRow>
						<DataRow label="Apogee / perigee (derived)">{`${formatKilometers(orbit.apogeeHeightKm)} / ${formatKilometers(orbit.perigeeHeightKm)}`}</DataRow>
						{object?.apogeeKm !== undefined && object.perigeeKm !== undefined && <DataRow label="Apogee / perigee (catalog)">{`${formatKilometers(object.apogeeKm)} / ${formatKilometers(object.perigeeKm)}`}</DataRow>}
						{object?.periodMinutes !== undefined && <DataRow label="Period (catalog)">{`${formatFixed(object.periodMinutes, 2)} min`}</DataRow>}
						<DataRow label="Model">{orbit.model === 'deepSpace' ? 'SDP4 (deep space)' : 'SGP4 (near Earth)'}</DataRow>
					</DataList>
					<Notice>Derived values come from the mean elements at their epoch; catalog values are published by SATCAT, possibly for another epoch.</Notice>
				</CollapsibleSection>
			)}

			{elements && details && (
				<CollapsibleSection id="satellites.elements" title="Orbital Data" defaultOpen={false}>
					<DataList>
						<DataRow label="Source">{elements.kind === 'manual' ? 'Imported' : `CelesTrak GP (${elements.sourceKey})`}</DataRow>
						<DataRow label="Epoch">{formatZonedDateTime(elements.epoch, timeZone)}</DataRow>
						{position && <DataRow label="Age now">{formatElementAge(position.quality.elementAgeDays)}</DataRow>}
						<DataRow label="Digest">
							<span title={elements.digest}>{elements.digest.slice(0, 12)}</span>
						</DataRow>
					</DataList>
					{details.elementSets.length > 1 && (
						<SegmentedControl label="Predict with" options={['gp', 'manual'] as const} value={elements.kind} format={(kind) => (kind === 'gp' ? 'GP elements' : 'Imported elements')} onChange={(kind) => void setSatelliteElementSource(artificialSatellitesState, kind === 'gp' ? null : kind, observer)} />
					)}
				</CollapsibleSection>
			)}
		</>
	)
}
