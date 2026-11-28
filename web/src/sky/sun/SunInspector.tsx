import type { SkyObjectRef, SkyPosition, SunLocalDay } from 'api'
import { SUN_RADIUS_AU } from 'nebulosa/src/core/constants'
import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatDegrees, formatFullTurn, formatLocalTime, formatLongDuration, formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { Button } from '../../ui/Button'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { ObjectTitle } from '../../ui/ObjectTitle'
import { formatApparentSize, formatMagnitude } from '../format'
import { PositionSection } from '../InspectorParts'
import { ObjectActions } from '../ObjectActions'
import type { SkySelection } from '../sky'
import { ActiveRegionsSection } from './ActiveRegionsSection'
import { SeasonsSection } from './SeasonsSection'
import { SolarImage } from './SolarImage'
import { SolarPhysicalSection } from './SolarPhysicalSection'
import { loadActiveRegions, loadSunImage, refreshSunAlmanac, refreshSunEclipse, SUN_OBSERVATION_REFRESH_MS, sunState } from './sun'
import { SunEclipseSection } from './SunEclipseSection'
import { TwilightSection } from './TwilightSection'

// Sun Inspector, the Object Inspector of the Sun: the latest SDO image right under its name, the NOAA active regions,
// its position with the apparent angular diameter, its day for the observer (sunrise, transit, sunset, daylight) and
// twilight, the next solar eclipse, the next seasons, and the equation of time and Carrington rotation. Three times are
// kept apart: the position and the almanac follow the instant the Sky shows, the day is the site's civil date of
// that instant in the site's own zone, whatever zone the times are shown in, and the image and the regions are the
// latest real observations, dated by their sources. The almanac and the eclipse are asked again only when their answers stop holding, never on every tick; the
// image and the report every 15 minutes while shown. No lunar data belongs here.

export interface SunInspectorProps {
	// Selection of the Sun.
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

// Identity of the Sun.
const SUN: SkyObjectRef = { kind: 'body', code: '10' }

// Apparent angular diameter of the Sun in radians, at a distance in AU from the same center as the position.
export function sunAngularDiameter(distance: number) {
	return 2 * Math.asin(SUN_RADIUS_AU / distance)
}

// Says how the Sun's day went when it has no sunrise or sunset.
function daylightState(day: SunLocalDay) {
	if (day.daylight === 'continuousAbove') return 'The Sun stays above the horizon all day'
	if (day.daylight === 'continuousBelow') return 'The Sun stays below the horizon all day'
	return undefined
}

// Altitude, azimuth, and the observer's day; without an observer, an invitation to set one.
function VisibilitySection({ position, day, hasObserver, onSetObserver, timeZone }: { readonly position?: SkyPosition; readonly day?: SunLocalDay; readonly hasObserver: boolean; readonly onSetObserver: () => void; readonly timeZone: string }) {
	const summary = day?.daylightSeconds !== undefined ? `Daylight ${formatLongDuration(day.daylightSeconds)}` : day && daylightState(day)

	return (
		<CollapsibleSection id="sky.visibility" title="Visibility" summary={summary}>
			{!hasObserver ? (
				<>
					<Notice>Altitude, azimuth, sunrise, and sunset need an observing site.</Notice>
					<Button variant="secondary" className="self-start" onClick={onSetObserver}>
						Set Location
					</Button>
				</>
			) : (
				<>
					{position?.altitude !== undefined && <DataRow label="Altitude">{formatDegrees(position.altitude)}</DataRow>}
					{position?.azimuth !== undefined && <DataRow label="Azimuth">{formatFullTurn(position.azimuth)}</DataRow>}
					{day ? (
						<>
							{daylightState(day) && <DataRow label="Day">{daylightState(day)}</DataRow>}
							{(day.sunrise !== undefined || day.daylight === 'partial') && <DataRow label="Sunrise">{day.sunrise !== undefined ? formatLocalTime(day.sunrise, timeZone, day.start) : 'None this day'}</DataRow>}
							{day.transit !== undefined && (
								<DataRow label="Transit">
									{formatLocalTime(day.transit, timeZone, day.start)}
									{day.transitAltitude !== undefined && ` · ${formatDegrees(day.transitAltitude)}`}
								</DataRow>
							)}
							{(day.sunset !== undefined || day.daylight === 'partial') && <DataRow label="Sunset">{day.sunset !== undefined ? formatLocalTime(day.sunset, timeZone, day.start) : 'None this day'}</DataRow>}
							{day.daylightSeconds !== undefined && <DataRow label="Daylight">{formatLongDuration(day.daylightSeconds)}</DataRow>}
							<Notice>Refracted altitude at the instant. Sunrise, transit, and sunset of {day.localDate}: the upper limb at the horizon with standard refraction (the center at −50′, geometric), from the local model.</Notice>
						</>
					) : (
						<Notice>Computing the day…</Notice>
					)}
				</>
			)}
		</CollapsibleSection>
	)
}

// Sun Inspector.
export function SunInspector({ selection, observer, onSetObserver, timeZone, onOpenFraming }: SunInspectorProps) {
	const { almanac } = useSnapshot(sunState)
	const { position } = selection
	const time = position?.time ?? selection.requestedTime
	// The local day is the civil date of the site, in its own zone, whatever zone the times are shown in.
	const dayZone = observer?.timeZone ?? timeZone
	const latitude = observer?.latitude
	const longitude = observer?.longitude
	const elevation = observer?.elevation
	const day = observer ? almanac.value?.localDay : undefined

	// Asks for the almanac and the eclipse of the instant shown; each asks the API only when its answer stops holding.
	useEffect(() => {
		if (time === undefined) return
		const place = latitude === undefined || longitude === undefined || elevation === undefined ? undefined : { latitude, longitude, elevation }
		void refreshSunAlmanac(sunState, time, place, dayZone)
		void refreshSunEclipse(sunState, time, place)
	}, [time, latitude, longitude, elevation, dayZone])

	// Downloads the latest image and active region report now and every 15 minutes while shown.
	useEffect(() => {
		function load() {
			void loadSunImage(sunState, 'image', sunState.channel)
			void loadActiveRegions(sunState)
		}

		load()
		const timer = setInterval(load, SUN_OBSERVATION_REFRESH_MS)
		return () => clearInterval(timer)
	}, [])

	return (
		<>
			<CollapsibleSection id="sky.object" title="Object" summary={selection.name}>
				<ObjectTitle name={selection.name} kind="Star" />
				{position?.magnitude !== undefined && <DataRow label="Magnitude">{formatMagnitude(position.magnitude)}</DataRow>}
				<SolarImage />
				<ObjectActions target={SUN} targetName={selection.name} observer={observer} onOpenFraming={onOpenFraming} />
			</CollapsibleSection>
			<ActiveRegionsSection />
			<PositionSection selection={selection} timeZone={timeZone}>
				{position?.distance !== undefined && <DataRow label="Angular diameter">{formatApparentSize(sunAngularDiameter(position.distance))}</DataRow>}
			</PositionSection>
			<VisibilitySection position={position} day={day} hasObserver={!!observer} onSetObserver={onSetObserver} timeZone={timeZone} />
			<TwilightSection day={day} hasObserver={!!observer} timeZone={timeZone} />
			<SunEclipseSection hasObserver={!!observer} timeZone={timeZone} />
			<SeasonsSection seasons={almanac.value?.seasons} latitude={latitude} timeZone={timeZone} />
			<SolarPhysicalSection physical={almanac.value?.physical} time={almanac.value?.time} timeZone={timeZone} />
			{almanac.error && (
				<CollapsibleSection id="sky.almanac" title="Almanac">
					<Notice error>{formatSentence(`Almanac unavailable: ${almanac.error}`)}</Notice>
				</CollapsibleSection>
			)}
		</>
	)
}
