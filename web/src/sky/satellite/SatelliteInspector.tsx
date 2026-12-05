import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatDegrees, formatFixed, formatFullTurn, formatLocalTime, formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { PanelActions } from '../../shell/PanelActions'
import { openArtificialSatellites } from '../../tools/artificialsatellites/artificialsatellites'
import { Button } from '../../ui/Button'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { Readout } from '../../ui/Readout'
import { skyClock, skyTime } from '../clock'
import { formatDeclination, formatRightAscension, formatSolarSystemDistance } from '../format'
import { type SkySelection, skyState } from '../sky'
import { findNextSatellitePass, inspectSatellite, skySatelliteState } from './satellite'

// Object Inspector of an artificial satellite in the Sky: its identity, its geometric position at the instant the Sky
// shows (from the satellite catalog's elements, never with rise, transit, or set), its next pass for the observer, and
// the actions of the panel's header to follow it on the map, draw its track, and open it in Artificial Satellites. A satellite cannot be slewed
// to: a one-time goto would not track it, so no Slew to Object is offered.

// Names of the SATCAT object types.
const OBJECT_TYPE_NAMES = { payload: 'Payload', rocketBody: 'Rocket body', debris: 'Debris', unknown: 'Artificial satellite' } as const

export interface SatelliteInspectorProps {
	// Selection of a satellite.
	readonly selection: SkySelection
	// Observing site of the active profile; absent when it has none.
	readonly observer?: SiteLocation
	// Opens Settings → Observing Sites to choose or add a site.
	readonly onSetObserver: () => void
	// IANA time zone times are shown in: the profile's display zone.
	readonly timeZone: string
}

// Satellite Inspector.
export function SatelliteInspector({ selection, observer, onSetObserver, timeZone }: SatelliteInspectorProps) {
	const noradId = selection.ref.kind === 'satellite' ? selection.ref.noradId : ''
	const { details, detailsError, nextPass, nextPassLoading, nextPassError, trail } = useSnapshot(skySatelliteState)
	const { following } = useSnapshot(skyState)
	const { position, positionError } = selection
	const object = details?.object

	// Reads the details of the satellite selected.
	useEffect(() => void inspectSatellite(skySatelliteState, noradId), [noradId])

	return (
		<>
			<CollapsibleSection id="sky.object" title="Object" summary={object?.name ?? selection.name}>
				<ObjectTitle name={object?.name ?? selection.name} kind={OBJECT_TYPE_NAMES[object?.objectType ?? 'unknown']} designations={[`NORAD ${noradId}`, object?.cosparId].filter(Boolean).join(' · ')} />
				<DataRow label="Brightness">Unknown</DataRow>
				{detailsError && <Notice error>{formatSentence(`Details unavailable: ${detailsError}`)}</Notice>}
				<PanelActions
					actions={[
						{ id: 'follow', icon: 'reticle', label: 'Track on Sky (keeps the view on the satellite; panning the map stops it)', pressed: following, disabled: !position, primary: true, reason: 'the position of the satellite is not known', onClick: () => (skyState.following = !following) },
						{ id: 'trail', icon: 'streak', label: 'Show Track (around the time shown)', pressed: trail, primary: true, onClick: () => (skySatelliteState.trail = !trail) },
						{ id: 'satellites', icon: 'satellite', label: 'Open in Artificial Satellites', onClick: () => openArtificialSatellites(noradId) },
					]}
				/>
			</CollapsibleSection>
			<CollapsibleSection id="sky.position" title="Position" summary={position?.constellationName ?? position?.constellation}>
				{positionError && <Notice error>{formatSentence(positionError)}</Notice>}
				{position && (
					<>
						<DataRow label="RA (of date)">{formatRightAscension(position.rightAscension)}</DataRow>
						<DataRow label="Dec (of date)">{formatDeclination(position.declination)}</DataRow>
						<DataRow label="RA (J2000)">{formatRightAscension(position.rightAscensionJ2000)}</DataRow>
						<DataRow label="Dec (J2000)">{formatDeclination(position.declinationJ2000)}</DataRow>
						{position.distance !== undefined && <DataRow label="Distance">{formatSolarSystemDistance(position.distance)}</DataRow>}
						{position.constellationName && <DataRow label="Constellation">{position.constellationName}</DataRow>}
						<Notice>
							Geometric {position.center} place at {formatLocalTime(position.time, timeZone, Date.now())}, from the orbital elements of the satellite catalog.
						</Notice>
					</>
				)}
			</CollapsibleSection>
			<CollapsibleSection id="sky.visibility" title="Visibility" summary={position?.altitude === undefined ? undefined : formatDegrees(position.altitude)}>
				{!observer && (
					<>
						<Notice>Select an observing site to see the altitude and the passes of the satellite.</Notice>
						<Button variant="secondary" className="self-start" onClick={onSetObserver}>
							Set Location
						</Button>
					</>
				)}
				{observer && position?.altitude !== undefined && (
					<>
						<Readout label="Altitude" title="Geometric altitude, without refraction" caption={<span className="text-ink-100">{position.altitude > 0 ? 'Above the horizon' : 'Below the horizon'}</span>} announced>
							{formatDegrees(position.altitude)}
						</Readout>
						{position.azimuth !== undefined && <DataRow label="Azimuth">{formatFullTurn(position.azimuth)}</DataRow>}
					</>
				)}
				{observer && (
					<Button variant="secondary" className="self-start" disabled={nextPassLoading} onClick={() => void findNextSatellitePass(skySatelliteState, observer, skyTime(skyClock, Date.now()))}>
						Show Next Pass
					</Button>
				)}
				{nextPassError && <Notice error>{formatSentence(nextPassError)}</Notice>}
				{nextPass === null && <Notice>No pass above the horizon in the next two days.</Notice>}
				{nextPass && (
					<>
						<DataRow label="Rises">{`${formatLocalTime(nextPass.start.time, timeZone, Date.now())} · ${formatFullTurn(nextPass.start.azimuth)}`}</DataRow>
						<DataRow label="Highest">{`${formatLocalTime(nextPass.culmination.time, timeZone, Date.now())} · ${formatDegrees(nextPass.culmination.altitude)}`}</DataRow>
						<DataRow label="Sets">{`${formatLocalTime(nextPass.end.time, timeZone, Date.now())} · ${formatFullTurn(nextPass.end.azimuth)}`}</DataRow>
						<DataRow label="Visible">{nextPass.visible.length > 0 ? 'Yes, sunlit in a dark sky' : 'No (daylight or in the shadow)'}</DataRow>
					</>
				)}
			</CollapsibleSection>
			{details?.elements && (
				<CollapsibleSection id="sky.satelliteElements" title="Orbital Data" defaultOpen={false}>
					<DataRow label="Source">{details.elements.kind === 'manual' ? 'Imported' : 'CelesTrak GP'}</DataRow>
					<DataRow label="Epoch">{formatLocalTime(details.elements.epoch, 'UTC', Date.now())}</DataRow>
					{details.orbit && <DataRow label="Period">{`${formatFixed(details.orbit.periodMinutes, 1)} min`}</DataRow>}
					{details.orbit && <DataRow label="Inclination">{formatDegrees(details.orbit.inclination)}</DataRow>}
				</CollapsibleSection>
			)}
		</>
	)
}
