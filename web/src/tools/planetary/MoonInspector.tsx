import { formatAngularSize, formatDegrees, formatFixed, formatKilometers } from '../../format'
import { formatPositionAngle } from '../../platesolving/coordinates'
import { formatMagnitude } from '../../sky/format'
import { DataList, DataRow } from '../../ui/DataRow'
import { IconButton } from '../../ui/IconButton'
import { type MoonDetail, moonDistanceKm } from './moons'

// The card of the moon selected in a planetary planner's View, shown under the View: where the moon is against the
// planet (its separation, position angle, distance, and side of the planet) beside its orbit (its real period and its
// osculating elements), for a major moon its magnitude and state, and where its position comes from. Every value is
// the server's.

export interface MoonInspectorProps {
	readonly moon: MoonDetail
	// Name of the planet.
	readonly planet: string
	// Equatorial radius of the planet, kilometres, which expresses the distances in planet radii.
	readonly planetRadiusKm: number
	readonly onClose: () => void
}

// Hours below which a period is shown in hours rather than days.
const HOURS_BELOW_DAYS = 2

// Text of an orbital period in days.
function formatPeriod(days: number) {
	return days < HOURS_BELOW_DAYS ? `${formatFixed(days * 24, 2)} h` : `${formatFixed(days, days < 100 ? 3 : 1)} d`
}

// Text of a distance in kilometres and in planet radii.
function formatDistance(km: number, radiusKm: number, planet: string) {
	return `${formatKilometers(km)} (${formatFixed(km / radiusKm, 1)} ${planet} radii)`
}

// The selected moon's card.
export function MoonInspector({ moon, planet, planetRadiusKm, onClose }: MoonInspectorProps) {
	const { elements } = moon
	const retrograde = elements !== undefined && elements.inclination > Math.PI / 2
	// The real period, the time to come back to the same direction, when the server solved it; else the two-body one.
	const period = elements?.returnPeriod ?? elements?.period

	return (
		<section className="flex flex-col gap-3 rounded-md border border-line-100 bg-base-100 p-3">
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col">
					<span className="truncate font-semibold">{moon.name}</span>
					<span className="text-xs text-ink-300 tabular-nums">NAIF {moon.code}</span>
				</div>
				<IconButton icon="close" label="Close" onClick={onClose} />
			</div>
			<div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
				<DataList>
					<DataRow label="Separation">{formatAngularSize(moon.separation)}</DataRow>
					<DataRow label="Position angle">{formatPositionAngle(moon.positionAngle, 1)}</DataRow>
					<DataRow label={`Distance from ${planet}`}>{formatDistance(moonDistanceKm(moon.distance), planetRadiusKm, planet)}</DataRow>
					<DataRow label="Side">{moon.depth >= 0 ? `In front of ${planet}` : `Behind ${planet}`}</DataRow>
					{moon.status && <DataRow label="State">{moon.status}</DataRow>}
					{moon.magnitude !== undefined && (
						<DataRow label="Magnitude" title="Approximate, from the mean opposition magnitude">
							{formatMagnitude(moon.magnitude)}
						</DataRow>
					)}
				</DataList>
				{elements && (
					<DataList>
						{period !== undefined && (
							<DataRow label="Period" title={elements.returnPeriod !== undefined ? 'Time to come back to the same direction, from the ephemeris' : "Osculating, two-body with the system's mass"}>
								{formatPeriod(period)}
							</DataRow>
						)}
						{elements.semiMajorAxis !== undefined && (
							<DataRow label="Semi-major axis" title="Osculating, two-body with the system's mass">
								{formatKilometers(moonDistanceKm(elements.semiMajorAxis))}
							</DataRow>
						)}
						<DataRow label="Eccentricity">{formatFixed(elements.eccentricity, 4)}</DataRow>
						<DataRow label="Inclination" title={`To ${planet}'s equator`}>
							{`${formatDegrees(elements.inclination, 1)}${retrograde ? ' (retrograde)' : ''}`}
						</DataRow>
					</DataList>
				)}
			</div>
			<DataList>
				<DataRow label="Source" title="Where the position comes from">
					{moon.source}
				</DataRow>
			</DataList>
		</section>
	)
}
