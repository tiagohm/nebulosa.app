import type { SkyEvents, SkyPosition } from 'api'
import type { ReactNode } from 'react'
import { formatDegrees, formatLocalTime, formatPercent, formatTimeUntil, NO_BREAK_SPACE } from '../format'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { describeEphemerisSource } from './ephemerissource'
import { formatDeclination, formatRightAscension, formatSolarSystemDistance } from './format'
import type { SkySelection } from './sky'

// Parts shared by the Object Inspector and the Sun and Moon Inspectors: the collapsible Position section with its
// provider and instant, and the Visibility section, which leads with the altitude at the instant and whether the object
// is rising, setting, or below the horizon, then lists the next rise, transit, and set in the order they happen, each
// with how long until it.

export interface PositionSectionProps {
	// Selection whose position is shown.
	readonly selection: SkySelection
	// IANA time zone the instant is shown in.
	readonly timeZone: string
	// Whether the constellation has its own row; false where the object's type line already names it.
	readonly constellationRow?: boolean
	// Computes the position again after it failed; absent where the panel offers no retry.
	readonly onRetry?: () => void
	// Rows added before the note.
	readonly children?: ReactNode
}

// Apparent coordinates of the selection of date and at J2000, with their provider and instant; `children` adds rows
// before the note.
export function PositionSection({ selection, timeZone, constellationRow = true, onRetry, children }: PositionSectionProps) {
	const { position, positionError, loading, ref } = selection
	// A comet's coma has no phase, and the elongation of the Sun is zero by definition.
	const illuminated = ref.kind !== 'catalog' && selection.minorBody?.kind !== 'comet' ? position?.illuminated : undefined
	const elongation = ref.kind !== 'catalog' && !(ref.kind === 'body' && ref.code === '10') ? position?.elongation : undefined

	return (
		<CollapsibleSection id="sky.position" title="Position" summary={position && (position.constellationName ?? position.constellation)}>
			{position ? (
				<>
					{constellationRow && <DataRow label="Constellation">{position.constellationName ?? position.constellation}</DataRow>}
					<DataRow label="RA (of date)">{formatRightAscension(position.rightAscension)}</DataRow>
					<DataRow label="Dec (of date)">{formatDeclination(position.declination)}</DataRow>
					<DataRow label="RA (J2000)">{formatRightAscension(position.rightAscensionJ2000)}</DataRow>
					<DataRow label="Dec (J2000)">{formatDeclination(position.declinationJ2000)}</DataRow>
					{position.distance !== undefined && <DataRow label="Distance">{formatSolarSystemDistance(position.distance)}</DataRow>}
					{illuminated !== undefined && <DataRow label="Illuminated">{formatPercent(illuminated, 1)}</DataRow>}
					{elongation !== undefined && <DataRow label="Solar elongation">{formatDegrees(elongation)}</DataRow>}
					{children}
					<Notice>{positionNote(position, ref.kind, timeZone)}</Notice>
				</>
			) : (
				!positionError && <Notice>{loading ? 'Computing the position…' : 'No position.'}</Notice>
			)}
			{positionError && <RetryNotice onRetry={onRetry}>Position unavailable: {positionError}</RetryNotice>}
		</CollapsibleSection>
	)
}

// Error of a section with, when the panel offers one, the command that tries again.
export function RetryNotice({ onRetry, children }: { readonly onRetry?: () => void; readonly children: ReactNode }) {
	return (
		<>
			<Notice error>{children}</Notice>
			{onRetry && (
				<Button variant="secondary" className="self-start" onClick={onRetry}>
					Retry
				</Button>
			)}
		</>
	)
}

// Says how and when a position was computed, for the kind of the selection: a constellation is located at its label and
// the Sky point is a fixed J2000 point, so neither names a provider. Times are shown in a time zone.
function positionNote(position: SkyPosition, kind: SkySelection['ref']['kind'], timeZone: string) {
	const time = formatLocalTime(position.time, timeZone, Date.now())
	if (kind === 'coordinates') return `Apparent ${position.center} place at ${time} of a fixed J2000 point.`
	if (kind === 'constellation') return `Apparent ${position.center} place of its label at ${time}.`
	return `Apparent ${position.center} place at ${time}, from ${describeEphemerisSource(position.source, position.attempts)}.`
}

export interface ObserverSectionProps {
	// Position at the instant shown, with its altitude and azimuth for the observer.
	readonly position: SkyPosition
	// Next rise, transit, and set after the instant; absent without a local model.
	readonly events?: SkyEvents
	// Whether the profile has an observing site.
	readonly hasObserver: boolean
	// Opens Settings → Observing Sites.
	readonly onSetObserver: () => void
	// Whether the object is a body of the solar system, whose events come from the local model.
	readonly isSolarSystem: boolean
	// Whether the object is a fixed point (the Sky point or a constellation's label): its altitude is geometric and it
	// rises and sets at the 0° horizon.
	readonly geometric?: boolean
	// IANA time zone the times are shown in.
	readonly timeZone: string
}

// One event of the next day, as a row.
interface VisibilityEvent {
	// Name of the event.
	readonly label: 'Rise' | 'Transit' | 'Set'
	// Instant, Unix milliseconds (UTC).
	readonly time: number
}

// Altitude and azimuth for the observer at the instant, whether the object is up and where it goes next, and its next
// events, or an invitation to set an observing site.
export function ObserverSection({ position, events, hasObserver, onSetObserver, isSolarSystem, geometric = false, timeZone }: ObserverSectionProps) {
	if (!hasObserver || position.altitude === undefined || position.azimuth === undefined) {
		return (
			<CollapsibleSection id="sky.visibility" title="Visibility">
				<Notice>Altitude, azimuth, rise, and set need an observing site.</Notice>
				<Button variant="secondary" className="self-start" onClick={onSetObserver}>
					Set Observing Site
				</Button>
			</CollapsibleSection>
		)
	}

	const now = position.time
	const state = visibilityState(position.altitude, events, now)
	const upcoming = upcomingEvents(events)
	const horizon = geometric ? 'At the 0° horizon, without refraction' : 'At the standard horizon: 34′ of refraction, with the upper limb of the Sun and the Moon'

	return (
		<CollapsibleSection id="sky.visibility" title="Visibility" summary={`${formatDegrees(position.altitude)} · ${state.word}`}>
			<div className="flex flex-col" title={geometric ? 'Geometric altitude, without refraction' : 'Refracted altitude'}>
				<span className="text-xs leading-4 text-ink-300">Altitude</span>
				<output className="text-3xl leading-9 font-semibold tracking-[-0.01em] text-ink-100 tabular-nums">{formatDegrees(position.altitude)}</output>
				<span className="text-sm leading-5 text-ink-100">
					{state.word}
					{state.detail && <span className="text-ink-200"> · {state.detail}</span>}
				</span>
			</div>
			<DataRow label="Azimuth">{formatDegrees(position.azimuth)}</DataRow>
			{upcoming.map((event) => (
				<VisibilityEventRows key={event.label} event={event} now={now} timeZone={timeZone} title={event.label === 'Transit' ? 'Crossing of the meridian' : horizon} transitAltitude={event.label === 'Transit' ? events?.transitAltitude : undefined} />
			))}
			<Notice>
				{geometric ? 'Geometric altitude' : 'Refracted altitude'}; next events within 25 h{isSolarSystem ? ', from the local model' : ''}.
			</Notice>
		</CollapsibleSection>
	)
}

// Row of one event, its time at the end and how long until it before, and the transit altitude after a transit.
function VisibilityEventRows({ event, now, timeZone, title, transitAltitude }: { readonly event: VisibilityEvent; readonly now: number; readonly timeZone: string; readonly title: string; readonly transitAltitude?: number }) {
	return (
		<>
			<DataRow label={event.label} title={title}>
				<span className="text-ink-300">{formatTimeUntil(event.time, now)}</span> {formatLocalTime(event.time, timeZone, event.time)}
			</DataRow>
			{transitAltitude !== undefined && <DataRow label="Transit altitude">{formatDegrees(transitAltitude)}</DataRow>}
		</>
	)
}

// Next events in the order they happen.
function upcomingEvents(events: SkyEvents | undefined): VisibilityEvent[] {
	if (!events) return []
	const list: VisibilityEvent[] = []
	if (events.rise !== undefined) list.push({ label: 'Rise', time: events.rise })
	if (events.transit !== undefined) list.push({ label: 'Transit', time: events.transit })
	if (events.set !== undefined) list.push({ label: 'Set', time: events.set })
	return list.sort((a, b) => a.time - b.time)
}

// Whether an object is up at the instant and where it goes next, in words.
interface VisibilityState {
	// State: Rising, Setting, Circumpolar, Below the horizon, or Above the horizon when its events are not known.
	readonly word: string
	// The next event that changes it and how long until it, such as "sets in 2 h 05 min"; absent when none is known.
	readonly detail?: string
}

// Returns the state of an object with a refracted (or geometric) altitude in radians at `now` (Unix milliseconds) and
// its next events: rising before its transit, setting after it, circumpolar, or below the horizon until it rises.
export function visibilityState(altitude: number, events: SkyEvents | undefined, now: number): VisibilityState {
	const transit = events?.transit !== undefined ? `transits ${until(events.transit, now)}${events.transitAltitude !== undefined ? ` at ${formatDegrees(events.transitAltitude)}` : ''}` : undefined

	if (!events) return { word: altitude >= 0 ? 'Above the horizon' : 'Below the horizon' }
	if (events.state === 'circumpolar') return { word: 'Circumpolar', detail: transit }
	if (events.state === 'belowHorizon') return { word: 'Below the horizon', detail: 'no rise in the next 25 h' }
	if (altitude < 0) return { word: 'Below the horizon', detail: events.rise !== undefined ? `rises ${until(events.rise, now)}` : undefined }
	if (events.transit !== undefined && (events.set === undefined || events.transit < events.set)) return { word: 'Rising', detail: transit }
	return { word: 'Setting', detail: events.set !== undefined ? `sets ${until(events.set, now)}` : undefined }
}

// Returns how long until an instant (Unix milliseconds) from `now`, kept on one line, so a state never breaks inside it.
function until(time: number, now: number) {
	return formatTimeUntil(time, now).replaceAll(' ', NO_BREAK_SPACE)
}
