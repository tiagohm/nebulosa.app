import type { PlanetElongations, PlanetState, PlanetWindows } from 'api'
import { formatArcsec, formatClockTime, formatDegrees, formatFixed, formatPercent, formatSpan, formatZonedDateTime } from '../../format'
import { formatPositionAngle } from '../../platesolving/coordinates'
import { DataList, DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { StatusBadge } from '../../ui/StatusBadge'
import { Cell, Row, Table } from '../../ui/Table'
import { dustSeason, MERIDIAN_STEPS, type MeridianStep, marsSeason, meridianDelayMinutes, MOON_LABELS, nextElongation, PLANET_LABELS, retreatingCap, visualAperture } from './planets'

// The information panel of the Planet Observing Planner: what the planet looks like at the tool's instant (its size,
// brightness, phase, distance, orientation, and for Mars the central meridian and the season), its moons with their
// separation, position angle, approximate magnitude and next greatest elongation, and the site's windows of the
// period with the transits and, for Mars, the central meridian over the twilight windows. Every value is the server's;
// the season notes of Mars are climatology read from Ls, never a forecast. Angles are radians, times Unix milliseconds.

// Degrees per radian.
const DEGREES = 180 / Math.PI

// Sentence of the dust-storm season, a climatological note.
const DUST_NOTE = 'Dust-storm season (Ls 180°–360°, perihelic southern spring and summer): global dust events cluster here. Climatology, not a forecast.'

// Degrees of an angle in [0, 360).
function fullTurn(angle: number) {
	return (((angle * DEGREES) % 360) + 360) % 360
}

export interface PlanetNowProps {
	readonly state: PlanetState
	// This browser's Sun limit of the daylight windows, degrees (Mercury and Venus).
	readonly sunLimitDegrees: number
}

// What the planet looks like at the instant.
export function PlanetNow({ state, sunLimitDegrees }: PlanetNowProps) {
	const { info, disk, features, planet } = state
	const longitude = info.centralMeridian !== undefined ? undefined : features.longitude === 'west' ? `${fullTurn(-info.subEarthLongitude).toFixed(1)}° W` : features.longitude === 'east' ? `${fullTurn(info.subEarthLongitude).toFixed(1)}° E` : undefined
	const tooClose = features.daylight && info.elongation * DEGREES < sunLimitDegrees
	const lightMinutes = info.lightTime / 60_000

	return (
		<div className="flex flex-col gap-2">
			<DataList>
				<DataRow label="Diameter">{`${formatArcsec(2 * disk.equatorialRadius, 2)} × ${formatArcsec(2 * disk.polarRadius, 2)}`}</DataRow>
				<DataRow label="Magnitude">{info.magnitude === undefined ? 'not modelled here' : `${formatFixed(info.magnitude, 2)}${planet === 'pluto' ? ' (approximate)' : ''}`}</DataRow>
				<DataRow label="Illuminated">{`${formatPercent(info.illuminatedFraction, 1)} · phase angle ${formatDegrees(info.phaseAngle, 1)}`}</DataRow>
				{info.defect > 0.01 / 3600 / DEGREES && <DataRow label="Defect of illumination">{formatArcsec(info.defect, 2)}</DataRow>}
				<DataRow label="Elongation">
					<span className="inline-flex flex-wrap items-center gap-2">
						{`${formatDegrees(info.elongation, 1)} ${info.east ? 'east (evening)' : 'west (morning)'}`}
						{features.daylight && (
							<StatusBadge tone={tooClose ? 'danger' : 'success'} label={tooClose ? `Within ${sunLimitDegrees}° of the Sun` : `Beyond ${sunLimitDegrees}° of the Sun`} title="The Sun separation this browser keeps the daylight windows beyond; a telescope must never be pointed near the Sun" />
						)}
					</span>
				</DataRow>
				<DataRow label="Distance">{`${formatFixed(info.distance, 4)} AU · light time ${lightMinutes < 60 ? `${lightMinutes.toFixed(1)} min` : `${(lightMinutes / 60).toFixed(2)} h`}`}</DataRow>
				<DataRow label="From the Sun">{`${formatFixed(info.sunDistance, 4)} AU`}</DataRow>
				<DataRow label="Pole position angle">{formatPositionAngle(disk.polePositionAngle, 1)}</DataRow>
				<DataRow label="Sub-Earth latitude">{`${info.subEarthLatitude >= 0 ? '+' : '−'}${formatDegrees(Math.abs(info.subEarthLatitude), 1)} (${info.subEarthLatitude >= 0 ? 'north' : 'south'} pole toward the Earth)`}</DataRow>
				{longitude && <DataRow label="Sub-Earth longitude">{longitude}</DataRow>}
				{info.centralMeridian !== undefined && <DataRow label="Central meridian">{`${(info.centralMeridian * DEGREES).toFixed(1)}° W`}</DataRow>}
				{info.centralMeridianDailyDrift !== undefined && info.centralMeridianRate !== undefined && (
					<DataRow label="Same meridian tomorrow">{`${meridianDelayMinutes(info.centralMeridianDailyDrift, info.centralMeridianRate).toFixed(0)} min later (${(info.centralMeridianDailyDrift * DEGREES).toFixed(1)}° a day)`}</DataRow>
				)}
				{info.solarLongitude !== undefined && <DataRow label="Season (Ls)">{`${fullTurn(info.solarLongitude).toFixed(1)}° · ${marsSeason(info.solarLongitude)}`}</DataRow>}
				{info.marsYear && <DataRow label="Mars Year">{`${info.marsYear.year} (began ${formatZonedDateTime(info.marsYear.start, 'UTC', false).slice(0, 10)})`}</DataRow>}
			</DataList>
			{info.solarLongitude !== undefined && (
				<Notice>
					{retreatingCap(info.solarLongitude) && `The ${retreatingCap(info.solarLongitude)} polar cap is in its spring retreat. `}
					{dustSeason(info.solarLongitude) ? DUST_NOTE : 'Outside the dust-storm season (Ls 0°–180°, aphelic).'}
				</Notice>
			)}
			{planet === 'venus' && <Notice>Venus shows no central meridian: its IAU rotation is the solid surface's 243 days, while the clouds seen in visual and UV light turn in about 4 days.</Notice>}
			{(planet === 'uranus' || planet === 'neptune') && <Notice>No central meridian is given: the IAU System III is the magnetic rotation, and the clouds are not timed against it.</Notice>}
			{planet === 'pluto' && <Notice>Pluto's longitudes are counted from the meridian that faces Charon. Nothing on the disk is resolvable from the Earth.</Notice>}
			{features.daylight && tooClose && <Notice error>{`${PLANET_LABELS[planet]} is within ${sunLimitDegrees}° of the Sun: no daylight window is given. Never point a telescope near the Sun.`}</Notice>}
		</div>
	)
}

export interface PlanetMoonsTableProps {
	readonly state: PlanetState
	readonly elongations?: PlanetElongations
	// IANA zone the times are shown in.
	readonly timeZone: string
}

// The moons at the instant: separation, position angle, approximate magnitude, and the next greatest elongation.
export function PlanetMoonsTable({ state, elongations, timeZone }: PlanetMoonsTableProps) {
	const moons = state.moons?.moons ?? []

	return (
		<div className="flex flex-col gap-2">
			<Table columns={['Moon', 'Separation', 'PA', 'Mag', 'Aperture', 'Next elongation']}>
				{moons.map((moon) => {
					const next = nextElongation(elongations, moon.moon, state.time)
					return (
						<Row key={moon.moon}>
							<Cell>{MOON_LABELS[moon.moon]}</Cell>
							<Cell>{formatArcsec(moon.separation, state.planet === 'pluto' ? 2 : 1)}</Cell>
							<Cell>{formatPositionAngle(moon.positionAngle, 1)}</Cell>
							<Cell title="Approximate: the mean opposition magnitude scaled by distance, without a phase law">{`≈${moon.magnitude.toFixed(1)}`}</Cell>
							<Cell title="Visual, dark sky, by m = 2.7 + 5 log10 D(mm); more beside the planet's glare, less for a camera">{`≈${Math.max(5, Math.ceil(visualAperture(moon.magnitude) / 5) * 5)} cm`}</Cell>
							<Cell>{next ? `${formatZonedDateTime(next.time, timeZone, false)} · ${formatArcsec(next.separation, state.planet === 'pluto' ? 2 : 1)}` : '—'}</Cell>
						</Row>
					)
				})}
			</Table>
			<Notice>Magnitudes are approximate (mean opposition magnitudes scaled by distance), and the aperture is the visual one under a dark sky: the planet's glare asks for more, a camera for less.</Notice>
		</div>
	)
}

export interface PlanetTonightProps {
	readonly windows: PlanetWindows
	// IANA zone the times are shown in.
	readonly timeZone: string
	// Step of the Mars central meridian table.
	readonly meridianStep: MeridianStep
	readonly onMeridianStep: (step: MeridianStep) => void
	// Receives an instant chosen in the table.
	readonly onTime: (time: number) => void
}

// The site's nights of the period: the twilight windows (planet at or above 25°, Sun at or below −6°), the daylight
// windows of Mercury and Venus outside the Sun limit, the transits, and the Mars central meridian table.
export function PlanetTonight({ windows, timeZone, meridianStep, onMeridianStep, onTime }: PlanetTonightProps) {
	const meridians = windows.nights.some((night) => night.centralMeridians !== undefined)

	return (
		<div className="flex flex-col gap-3">
			<Table columns={['Night', 'Transit', 'Twilight windows', ...(windows.sunLimit !== undefined ? ['Daylight windows'] : [])]}>
				{windows.nights.map((night) => (
					<Row key={night.eveningDate}>
						<Cell>{night.eveningDate}</Cell>
						<Cell>{night.transit ? `${formatClockTime(night.transit.time, timeZone)} · ${formatDegrees(night.transit.altitude, 0)}` : '—'}</Cell>
						<Cell>{night.twilight.length > 0 ? night.twilight.map((e) => formatSpan(e.start, e.end, timeZone)).join(', ') : 'none'}</Cell>
						{windows.sunLimit !== undefined && <Cell>{night.daylight && night.daylight.length > 0 ? night.daylight.map((e) => formatSpan(e.start, e.end, timeZone)).join(', ') : 'none'}</Cell>}
					</Row>
				))}
			</Table>
			{windows.sunLimit !== undefined && <Notice>{`Daylight windows keep ${PLANET_LABELS[windows.planet]} at or above 25° and at least ${Math.round(windows.sunLimit * DEGREES)}° from the Sun, whatever the Sun's altitude. Never point a telescope near the Sun.`}</Notice>}
			{meridians && (
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-3">
						<h3 className="m-0 text-sm font-semibold text-ink-100">Central meridian over the windows</h3>
						<SegmentedControl options={MERIDIAN_STEPS.map(String)} value={String(meridianStep)} format={(value) => `${value} min`} onChange={(value) => onMeridianStep(Number(value) as MeridianStep)} />
					</div>
					<Table columns={['Time', 'CM (W)']}>
						{windows.nights.flatMap((night) =>
							(night.centralMeridians ?? []).map((entry) => (
								<Row key={`${night.eveningDate}|${entry.time}`} onSelect={() => onTime(entry.time)}>
									<Cell>{formatZonedDateTime(entry.time, timeZone, false)}</Cell>
									<Cell>{`${(entry.value * DEGREES).toFixed(1)}°`}</Cell>
								</Row>
							)),
						)}
					</Table>
				</div>
			)}
		</div>
	)
}
