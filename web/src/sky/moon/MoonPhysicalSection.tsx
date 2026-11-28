import type { MoonAppearance } from 'api'
import { formatDegrees, formatFixed, formatFullTurn, formatKilometers, formatLocalTime, formatSignedDegrees } from '../../format'
import { formatPositionAngle } from '../../platesolving/coordinates'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { formatApparentSize } from '../format'

// Lunar Physical Data section of the Moon Inspector: the Moon's age and lunation, distance, libration, the Sun's
// colongitude, the orientation of its pole and bright limb, and its parallax at the instant the almanac was computed
// for, from the observer or the Earth's center like the drawing.

// Formats a signed selenographic angle in radians with the hemisphere it points to: "3.21° E"; an angle that rounds to
// zero takes the positive hemisphere, so it never reads "0.00° W".
export function formatSelenographic(angle: number, positive: string, negative: string) {
	const text = formatDegrees(Math.abs(angle))
	return `${text} ${angle < 0 && Number(text.slice(0, -1)) !== 0 ? negative : positive}`
}

// Lunar Physical Data section of the Moon Inspector; `time` is the instant of the data, Unix milliseconds.
export function MoonPhysicalSection({ appearance, time, timeZone }: { readonly appearance?: MoonAppearance; readonly time?: number; readonly timeZone: string }) {
	return (
		<CollapsibleSection id="sky.physical" title="Lunar Physical Data" summary={appearance && `Age ${formatFixed(appearance.ageDays, 1)} d · Lunation ${appearance.lunation}`} defaultOpen={false}>
			{appearance && time !== undefined ? (
				<>
					<DataRow label="Age">{formatFixed(appearance.ageDays, 2)} d</DataRow>
					<DataRow label="Lunation">{appearance.lunation}</DataRow>
					<DataRow label="Distance">{formatKilometers(appearance.distanceKm)}</DataRow>
					<DataRow label="Apparent diameter">{formatApparentSize(appearance.angularDiameter)}</DataRow>
					<DataRow label="Libration in longitude">{formatSelenographic(appearance.subObserver.longitude, 'E', 'W')}</DataRow>
					<DataRow label="Libration in latitude">{formatSelenographic(appearance.subObserver.latitude, 'N', 'S')}</DataRow>
					<DataRow label="Sun's colongitude">{formatFullTurn(appearance.colongitude)}</DataRow>
					<DataRow label="Sub-solar latitude">{formatSelenographic(appearance.subSolar.latitude, 'N', 'S')}</DataRow>
					<DataRow label="Pole position angle">{formatSignedDegrees(appearance.poleAngle)}</DataRow>
					<DataRow label="Bright limb angle">{formatPositionAngle(appearance.brightLimbAngle)}</DataRow>
					<DataRow label="Horizontal parallax">{formatApparentSize(appearance.horizontalParallax)}</DataRow>
					{appearance.parallacticAngle !== undefined && <DataRow label="Parallactic angle">{formatSignedDegrees(appearance.parallacticAngle)}</DataRow>}
					<Notice>
						At {formatLocalTime(time, timeZone, Date.now())}, {appearance.center === 'topocentric' ? 'from the observer' : "from the Earth's center"}, from the local model. The libration is the selenographic point at the disk&apos;s center; position angles are from celestial north through east. The age
						counts from the previous geocentric new Moon.
					</Notice>
				</>
			) : (
				<Notice>Computing…</Notice>
			)}
		</CollapsibleSection>
	)
}
