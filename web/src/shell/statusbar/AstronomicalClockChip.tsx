import { cn } from 'cn'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatUtcOffset } from '../../location/zone'
import type { AstronomicalClockReading } from '../../profile/schema'
import { openAstronomicalTimeConverter, qualityNotes } from '../../tools/astronomicaltime/astronomicaltime'
import { astronomicalClockRuntime, clockApproximate, clockFreshness, clockReadingText, clockTitle, clockZoneText, liveClock } from './astronomicalclock'
import { HIT_CLASS } from './StatusItems'

// Readings of the status bar clock: a chip per reading, and one for the offset of the display zone, that open the
// Astronomical Time Converter and nothing else, with the full readout in their title. Each one keeps its own one-second
// timer, so the bar and its equipment selectors are not rendered again for the clock.

// Interval at which the readings are refreshed, in milliseconds.
const CLOCK_INTERVAL_MS = 1000

// Note of a reading that is not current.
const FRESHNESS_NOTES = { fresh: [], stale: ['Not updated recently: the server is not answering.'], expired: ['Not available: the server is not answering.'], none: ['Not available yet.'] } as const

// Returns the monotonic clock in milliseconds, refreshed every second while the component lives.
export function useMonotonicNow() {
	const [now, setNow] = useState(() => performance.now())

	useEffect(() => {
		const timer = setInterval(() => setNow(performance.now()), CLOCK_INTERVAL_MS)
		return () => clearInterval(timer)
	}, [])

	return now
}

interface AstronomicalClockChipProps {
	// Reading shown.
	readonly reading: AstronomicalClockReading
	// Time zone of the local time, an IANA name.
	readonly timeZone: string
	// Whether times of day show seconds.
	readonly showSeconds: boolean
	// Whether the profile has an observing site, without which the sidereal times are left out.
	readonly hasSite: boolean
	// Whether this is the hidden copy the bar measures, which cannot be used.
	readonly measure?: boolean
}

// One reading of the clock.
export function AstronomicalClockChip({ reading, timeZone, showSeconds, hasSite, measure = false }: AstronomicalClockChipProps) {
	const now = useMonotonicNow()
	const { sample } = useSnapshot(astronomicalClockRuntime)
	const freshness = clockFreshness(sample, now)
	const live = sample && freshness !== 'expired' ? liveClock(sample, now) : undefined
	const approximate = clockApproximate(sample)
	const { label, value } = clockReadingText(reading, live, timeZone, showSeconds, approximate)
	const notes = [...FRESHNESS_NOTES[freshness], ...(sample ? qualityNotes(sample.reference.quality) : [])]

	return (
		<button
			type="button"
			tabIndex={measure ? -1 : undefined}
			title={clockTitle(live, timeZone, hasSite, notes, approximate)}
			onClick={() => openAstronomicalTimeConverter()}
			className={cn('flex flex-none cursor-pointer items-center gap-1 tabular-nums hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent', HIT_CLASS, freshness === 'fresh' ? 'text-ink-200' : 'text-ink-300')}
		>
			<span className="text-ink-300">{label}</span>
			{value}
		</button>
	)
}

interface ClockZoneChipProps {
	// Display zone of the civil times, an IANA name.
	readonly timeZone: string
	// Whether this is the hidden copy the bar measures, which cannot be used.
	readonly measure?: boolean
}

// Offset from UTC of the display zone, at the time the clock reads, or at the time of the tab while it has none.
export function ClockZoneChip({ timeZone, measure = false }: ClockZoneChipProps) {
	const now = useMonotonicNow()
	const { sample } = useSnapshot(astronomicalClockRuntime)
	const time = sample && clockFreshness(sample, now) !== 'expired' ? liveClock(sample, now).unixMillis : Date.now()

	return (
		<button
			type="button"
			tabIndex={measure ? -1 : undefined}
			title={`${timeZone} (${formatUtcOffset(timeZone, time)})
Open Astronomical Time Converter`}
			onClick={() => openAstronomicalTimeConverter()}
			className={cn('flex flex-none cursor-pointer items-center tabular-nums text-ink-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent', HIT_CLASS)}
		>
			{clockZoneText(timeZone, time)}
		</button>
	)
}
