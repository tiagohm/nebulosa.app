import type { PlanetElongations, PlanetSiteNight, PlanetSpan, PlanetState, PlanetWindows } from 'api'
import { RAD2DEG } from 'nebulosa/src/core/constants'
import type { ReactNode } from 'react'
import { formatArcsec, formatCivilDate, formatClockTime, formatDegrees, formatFixed, formatPercent, formatSigned, formatSpan, formatZonedDateTime } from '../../format'
import { formatPositionAngle } from '../../platesolving/coordinates'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { DataList, DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { StatusBadge } from '../../ui/StatusBadge'
import { Cell, Row, Table } from '../../ui/Table'
import { bestAltitudeTime, type DaylightDay, dustSeason, formatMagnitude, MERIDIAN_STEPS, type MeridianStep, marsSeason, meridianDelayMinutes, meridianSpan, MOON_LABELS, nextElongation, nightLabel, PLANET_LABELS, retreatingCap, SUN_LIMIT_DEGREES, usableWindows, visualAperture } from './planets'

// The information panels of the Planet Observing Planner: the summary of the night holding the tool's instant (its
// windows, transit, and for Mars the central meridian over the window, with the moves to the window and to the best
// altitude), what the planet looks like at the instant (its size, brightness, phase, distance, orientation, and for Mars
// the central meridian and the season), its moons with their separation, position angle, approximate magnitude and next
// greatest elongation, the site's nights of the period with their transits and twilight windows, the Mars central
// meridian table, and the daylight windows of Mercury and Venus beside this browser's Sun limit. Every value is the
// server's; windows shorter than MIN_WINDOW_MS are left out, and the season notes of Mars are climatology read from Ls,
// never a forecast. Angles are radians, times Unix milliseconds.

// Sentence of the dust-storm season, a climatological note.
const DUST_NOTE = 'Dust-storm season (Ls 180°–360°, perihelic southern spring and summer): global dust events cluster here. Climatology, not a forecast.'

// Degrees of an angle in [0, 360).
function fullTurn(angle: number) {
	return (((angle * RAD2DEG) % 360) + 360) % 360
}

// A west longitude of Mars's central meridian (radians), in degrees: "123.4°".
function formatMeridian(value: number) {
	return `${(value * RAD2DEG).toFixed(1)}°`
}

export interface TimeButtonProps {
	// Instant the button moves the clock to, Unix milliseconds.
	readonly time: number
	readonly onTime: (time: number) => void
	// Tooltip, naming what the instant is.
	readonly title: string
	// Visible text, such as a time or a span.
	readonly children: ReactNode
}

// A time of a table that moves the tool's clock to itself: the text stays the value, underlined as a link.
export function TimeButton({ time, onTime, title, children }: TimeButtonProps) {
	return (
		<button
			type="button"
			title={title}
			onClick={() => onTime(time)}
			className="cursor-pointer rounded-sm text-ink-100 tabular-nums underline decoration-line-200 underline-offset-3 transition-colors duration-150 hover:decoration-ink-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
		>
			{children}
		</button>
	)
}

// Spans of a night as buttons that move the clock to their start, separated by commas; "none" without one.
function SpanButtons({ spans, timeZone, onTime, title }: { readonly spans: readonly PlanetSpan[]; readonly timeZone: string; readonly onTime: (time: number) => void; readonly title: string }) {
	if (spans.length === 0) return 'none'

	return (
		<span className="inline-flex flex-wrap gap-x-2">
			{spans.map((span, i) => (
				<span key={span.start}>
					<TimeButton time={span.start} onTime={onTime} title={title}>
						{formatSpan(span.start, span.end, timeZone)}
					</TimeButton>
					{i < spans.length - 1 && ','}
				</span>
			))}
		</span>
	)
}

export interface PlanetNightSummaryProps {
	// The night holding the tool's instant, or the next one.
	readonly night: PlanetSiteNight
	// The planet at the clock's instant, absent until it is computed.
	readonly state?: PlanetState
	// The daylight windows of the civil day of the tool's instant (Mercury and Venus); absent for a planet without them.
	readonly daylight?: DaylightDay
	// IANA zone the times are shown in.
	readonly timeZone: string
	readonly onTime: (time: number) => void
}

// The answer to "when, and what will I see" for one night: the usable twilight windows, the transit, the Mars central
// meridian over the first window, the daylight windows of the instant's civil day, the disk's size and brightness at the
// instant, and the moves of the clock to the first window and to the best altitude.
export function PlanetNightSummary({ night, state, daylight, timeZone, onTime }: PlanetNightSummaryProps) {
	const spans = usableWindows(night.twilight)
	const best = bestAltitudeTime(night)
	const meridians = spans.length > 0 ? meridianSpan(night, spans[0]) : undefined

	return (
		<section className="flex flex-col gap-3 rounded border border-line-100 bg-base-100 p-3">
			<h2 className="m-0 text-sm font-semibold text-ink-100">{`Night of ${nightLabel(night.eveningDate)}`}</h2>
			<div className="grid grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))] gap-x-8 gap-y-1">
				<DataRow label="Twilight window">{spans.length > 0 ? spans.map((span) => formatSpan(span.start, span.end, timeZone)).join(', ') : 'none above 25°'}</DataRow>
				<DataRow label="Transit">{night.transit ? `${formatClockTime(night.transit.time, timeZone)} · ${formatDegrees(night.transit.altitude, 0)}` : 'none this night'}</DataRow>
				{meridians && <DataRow label="Central meridian">{`${formatMeridian(meridians[0])} → ${formatMeridian(meridians[1])} W`}</DataRow>}
				{daylight && <DataRow label={`Daylight, ${formatCivilDate(daylight.date)}`}>{daylight.spans.length > 0 ? daylight.spans.map((span) => formatSpan(span.start, span.end, timeZone)).join(', ') : 'none'}</DataRow>}
				{state && <DataRow label="Diameter">{formatArcsec(2 * state.disk.equatorialRadius, 2)}</DataRow>}
				{state && <DataRow label="Magnitude">{state.info.magnitude === undefined ? 'not modeled here' : formatMagnitude(state.info.magnitude)}</DataRow>}
			</div>
			<Actions>
				<Button variant="primary" disabled={best === undefined} onClick={() => best !== undefined && onTime(best)} title="Moves the clock to the highest altitude of the planet inside the night's twilight windows">
					Go to Best Altitude
				</Button>
				<Button variant="secondary" disabled={spans.length === 0} onClick={() => spans.length > 0 && onTime(spans[0].start)} title="Moves the clock to the start of the night's first twilight window">
					Go to Window Start
				</Button>
			</Actions>
		</section>
	)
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
	const tooClose = features.daylight && info.elongation * RAD2DEG < sunLimitDegrees
	const lightMinutes = info.lightTime / 60_000
	const cap = info.solarLongitude !== undefined ? retreatingCap(info.solarLongitude) : undefined

	return (
		<div className="flex flex-col gap-2">
			<DataList>
				<DataRow label="Diameter">{`${formatArcsec(2 * disk.equatorialRadius, 2)} × ${formatArcsec(2 * disk.polarRadius, 2)}`}</DataRow>
				<DataRow label="Magnitude">{info.magnitude === undefined ? 'not modeled here' : `${formatMagnitude(info.magnitude)}${planet === 'pluto' ? ' (approximate)' : ''}`}</DataRow>
				<DataRow label="Illuminated">{formatPercent(info.illuminatedFraction, 1)}</DataRow>
				<DataRow label="Phase angle">{formatDegrees(info.phaseAngle, 1)}</DataRow>
				{info.defect > 0.01 / 3600 / RAD2DEG && <DataRow label="Defect of illumination">{formatArcsec(info.defect, 2)}</DataRow>}
				<DataRow label="Elongation">{`${formatDegrees(info.elongation, 1)} ${info.east ? 'east (evening)' : 'west (morning)'}`}</DataRow>
				{features.daylight && (
					<DataRow label="Sun limit">
						<StatusBadge tone={tooClose ? 'danger' : 'success'} label={tooClose ? `Within ${sunLimitDegrees}° of the Sun` : `Beyond ${sunLimitDegrees}° of the Sun`} title="The Sun separation this browser keeps the daylight windows beyond" />
					</DataRow>
				)}
				<DataRow label="Distance">{`${formatFixed(info.distance, 4)} AU`}</DataRow>
				<DataRow label="Light time">{lightMinutes < 60 ? `${lightMinutes.toFixed(1)} min` : `${(lightMinutes / 60).toFixed(2)} h`}</DataRow>
				<DataRow label="From the Sun">{`${formatFixed(info.sunDistance, 4)} AU`}</DataRow>
				<DataRow label="Pole position angle">{formatPositionAngle(disk.polePositionAngle, 1)}</DataRow>
				<DataRow label="Sub-Earth latitude" title={`The ${info.subEarthLatitude >= 0 ? 'north' : 'south'} pole is tilted toward the Earth`}>{`${formatSigned(info.subEarthLatitude * RAD2DEG, 1)}° (${info.subEarthLatitude >= 0 ? 'north' : 'south'} pole in view)`}</DataRow>
				{longitude && <DataRow label="Sub-Earth longitude">{longitude}</DataRow>}
				{info.centralMeridian !== undefined && <DataRow label="Central meridian">{`${formatMeridian(info.centralMeridian)} W`}</DataRow>}
				{info.centralMeridianDailyDrift !== undefined && info.centralMeridianRate !== undefined && (
					<DataRow label="Same meridian tomorrow" title={`The central meridian drifts ${formatSigned(info.centralMeridianDailyDrift * RAD2DEG, 1)}° a day at the same clock time`}>{`${meridianDelayMinutes(info.centralMeridianDailyDrift, info.centralMeridianRate).toFixed(0)} min later`}</DataRow>
				)}
				{info.solarLongitude !== undefined && <DataRow label="Season">{`Ls ${fullTurn(info.solarLongitude).toFixed(1)}°`}</DataRow>}
				{info.marsYear && <DataRow label="Mars Year">{`${info.marsYear.year} (began ${formatZonedDateTime(info.marsYear.start, 'UTC', false).slice(0, 10)})`}</DataRow>}
			</DataList>
			{info.solarLongitude !== undefined && (
				<Notice>
					{`${marsSeason(info.solarLongitude).replace(/^n/, 'N')}. `}
					{cap && `The ${cap} polar cap is in its spring retreat. `}
					{dustSeason(info.solarLongitude) ? DUST_NOTE : 'Outside the dust-storm season (Ls 0°–180°, aphelic).'}
				</Notice>
			)}
			{planet === 'venus' && <Notice>Venus shows no central meridian: its IAU rotation is the solid surface's 243 days, while the clouds seen in visual and UV light turn in about 4 days.</Notice>}
			{(planet === 'uranus' || planet === 'neptune') && <Notice>No central meridian is given: the IAU System III is the magnetic rotation, and the clouds are not timed against it.</Notice>}
			{planet === 'pluto' && <Notice>Pluto's longitudes are counted from the meridian that faces Charon. Nothing on the disk is resolvable from the Earth.</Notice>}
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
	// Receives an instant chosen in the table.
	readonly onTime: (time: number) => void
}

// The site's nights of the period: the transits and the twilight windows (planet at or above 25°, Sun at or below −6°),
// each a move of the clock, and for Mars the central meridian over each window.
export function PlanetTonight({ windows, timeZone, onTime }: PlanetTonightProps) {
	const meridians = windows.nights.some((night) => night.centralMeridians !== undefined)

	return (
		<Table columns={['Night', 'Transit', 'Twilight windows', ...(meridians ? ['CM (W)'] : [])]}>
			{windows.nights.map((night) => {
				const spans = usableWindows(night.twilight)
				return (
					<Row key={night.eveningDate}>
						<Cell>{nightLabel(night.eveningDate)}</Cell>
						<Cell>
							{night.transit ? (
								<TimeButton time={night.transit.time} onTime={onTime} title="Moves the clock to the transit">
									{`${formatClockTime(night.transit.time, timeZone)} · ${formatDegrees(night.transit.altitude, 0)}`}
								</TimeButton>
							) : (
								'—'
							)}
						</Cell>
						<Cell>
							<SpanButtons spans={spans} timeZone={timeZone} onTime={onTime} title="Moves the clock to the start of the window" />
						</Cell>
						{meridians && (
							<Cell>
								{spans
									.map((span) => meridianSpan(night, span))
									.filter((span) => span !== undefined)
									.map(([start, end]) => `${formatMeridian(start)} → ${formatMeridian(end)}`)
									.join(', ') || '—'}
							</Cell>
						)}
					</Row>
				)
			})}
		</Table>
	)
}

export interface PlanetMeridianTableProps {
	readonly windows: PlanetWindows
	// IANA zone the times are shown in.
	readonly timeZone: string
	// Step of the table.
	readonly meridianStep: MeridianStep
	readonly onMeridianStep: (step: MeridianStep) => void
	// Receives an instant chosen in the table.
	readonly onTime: (time: number) => void
}

// The Mars central meridian over the twilight windows at a step, each row a move of the clock, in a bounded scroller.
export function PlanetMeridianTable({ windows, timeZone, meridianStep, onMeridianStep, onTime }: PlanetMeridianTableProps) {
	return (
		<div className="flex flex-col gap-2">
			<SegmentedControl label="Step" options={MERIDIAN_STEPS.map(String)} value={String(meridianStep)} format={(value) => `${value} min`} onChange={(value) => onMeridianStep(Number(value) as MeridianStep)} className="self-start" />
			<Table columns={['Time', 'CM (W)']} className="max-h-80">
				{windows.nights.flatMap((night) =>
					(night.centralMeridians ?? []).map((entry) => (
						<Row key={`${night.eveningDate}|${entry.time}`} onSelect={() => onTime(entry.time)}>
							<Cell>{formatZonedDateTime(entry.time, timeZone, false)}</Cell>
							<Cell>{formatMeridian(entry.value)}</Cell>
						</Row>
					)),
				)}
			</Table>
		</div>
	)
}

export interface PlanetDaylightProps {
	// The daylight windows of the period by civil day.
	readonly days: readonly DaylightDay[]
	// Name of the planet.
	readonly planet: string
	// This browser's Sun limit, degrees, in [10, 45].
	readonly sunLimitDegrees: number
	readonly onSunLimit: (degrees: number) => void
	// IANA zone the times are shown in.
	readonly timeZone: string
	readonly onTime: (time: number) => void
}

// The daylight windows of Mercury or Venus by civil day, beside the Sun limit they keep and the one warning about the Sun.
export function PlanetDaylight({ days, planet, sunLimitDegrees, onSunLimit, timeZone, onTime }: PlanetDaylightProps) {
	return (
		<div className="flex flex-col gap-2">
			<NumberInput label="Sun separation" value={sunLimitDegrees} min={SUN_LIMIT_DEGREES.min} max={SUN_LIMIT_DEGREES.max} step={1} suffix="°" onChange={(value) => onSunLimit(Math.max(SUN_LIMIT_DEGREES.min, Math.min(SUN_LIMIT_DEGREES.max, Math.round(value))))} className="max-w-48" />
			{days.length > 0 ? (
				<Table columns={['Day', 'Daylight windows']}>
					{days.map((day) => (
						<Row key={day.date}>
							<Cell>{formatCivilDate(day.date)}</Cell>
							<Cell>
								<SpanButtons spans={day.spans} timeZone={timeZone} onTime={onTime} title="Moves the clock to the start of the window" />
							</Cell>
						</Row>
					))}
				</Table>
			) : (
				<Notice>{`No daylight window in this period: ${planet} stays within ${sunLimitDegrees}° of the Sun or below 25°.`}</Notice>
			)}
			<Notice warning>{`Daylight windows keep ${planet} at or above 25° and at least ${sunLimitDegrees}° from the Sun (never under ${SUN_LIMIT_DEGREES.min}°), whatever the Sun's altitude. Never point a telescope near the Sun.`}</Notice>
		</div>
	)
}
