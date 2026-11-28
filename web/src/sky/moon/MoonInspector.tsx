import type { SkyObjectRef } from 'api'
import { AU_KM } from 'nebulosa/src/core/constants'
import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { formatApparentSize, formatMagnitude } from '../format'
import { ObserverSection, PositionSection } from '../InspectorParts'
import { ObjectActions } from '../ObjectActions'
import type { SkySelection } from '../sky'
import { moonState, refreshMoonAlmanac, refreshMoonEclipse } from './moon'
import { MoonApsidesSection } from './MoonApsidesSection'
import { MoonEclipseSection } from './MoonEclipseSection'
import { MoonImage } from './MoonImage'
import { MoonPhasesSection } from './MoonPhasesSection'
import { MoonPhysicalSection } from './MoonPhysicalSection'

// Moon Inspector, the Object Inspector of the Moon: a drawing of the Moon as it looks at the instant the Sky shows
// right under its name, its position with the apparent angular diameter, its altitude, azimuth, rise, transit, and
// set for the observer, the next principal phases, the next perigee and apogee, the next lunar eclipse, and its
// physical data (age, libration, colongitude, orientation). Everything follows the instant the Sky shows: the almanac
// is asked for each new instant of the selection, the eclipse only when its answer stops holding.

export interface MoonInspectorProps {
	// Selection of the Moon.
	readonly selection: SkySelection
	// Observing site of the active profile; absent when it has none.
	readonly observer?: SiteLocation
	// Opens Settings → Observing Sites to choose or add a site.
	readonly onSetObserver: () => void
	// IANA time zone times are shown in: the profile's display zone.
	readonly timeZone: string
	// Opens the Framing tool centered on the selection; absent while its position is not known.
	readonly onOpenFraming?: () => void
}

// Identity of the Moon.
const MOON: SkyObjectRef = { kind: 'body', code: '301' }

// IAU mean radius of the Moon in AU (1737.4 km).
const MOON_RADIUS_AU = 1737.4 / AU_KM

// Apparent angular diameter of the Moon in radians, at a distance in AU from the same center as the position.
export function moonAngularDiameter(distance: number) {
	return 2 * Math.asin(MOON_RADIUS_AU / distance)
}

// Moon Inspector.
export function MoonInspector({ selection, observer, onSetObserver, timeZone, onOpenFraming }: MoonInspectorProps) {
	const { almanac } = useSnapshot(moonState)
	const { position, events } = selection
	const time = position?.time ?? selection.requestedTime
	const latitude = observer?.latitude
	const longitude = observer?.longitude
	const elevation = observer?.elevation
	const place = latitude === undefined || longitude === undefined || elevation === undefined ? undefined : { latitude, longitude, elevation }

	// Asks for the almanac and the eclipse of the instant shown; the eclipse asks the API only when its answer stops holding.
	useEffect(() => {
		if (time === undefined) return
		void refreshMoonAlmanac(moonState, time, place)
		void refreshMoonEclipse(moonState, time, place)
	}, [time, latitude, longitude, elevation])

	return (
		<>
			<CollapsibleSection id="sky.object" title="Object" summary={selection.name}>
				<ObjectTitle name={selection.name} kind="Natural Satellite" />
				{position?.magnitude !== undefined && <DataRow label="Magnitude">{formatMagnitude(position.magnitude)}</DataRow>}
				<MoonImage time={time} observer={place} />
				<ObjectActions target={MOON} targetName={selection.name} observer={observer} onOpenFraming={onOpenFraming} />
			</CollapsibleSection>
			<PositionSection selection={selection} timeZone={timeZone}>
				{position?.distance !== undefined && <DataRow label="Angular diameter">{formatApparentSize(moonAngularDiameter(position.distance))}</DataRow>}
			</PositionSection>
			{position && <ObserverSection position={position} events={events} hasObserver={!!observer} onSetObserver={onSetObserver} isSolarSystem timeZone={timeZone} />}
			<MoonPhasesSection phases={almanac.value?.phases} timeZone={timeZone} />
			<MoonApsidesSection apsides={almanac.value?.apsides} timeZone={timeZone} />
			<MoonEclipseSection hasObserver={!!observer} timeZone={timeZone} />
			<MoonPhysicalSection appearance={almanac.value?.appearance} time={almanac.value?.time} timeZone={timeZone} />
			{almanac.error && (
				<CollapsibleSection id="sky.almanac" title="Almanac">
					<Notice error>{formatSentence(`Almanac unavailable: ${almanac.error}`)}</Notice>
				</CollapsibleSection>
			)}
		</>
	)
}
