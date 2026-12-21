import type { SequencerForecastEvent } from 'api'
import { formatClockTime, formatTemperature } from '../format'

// Coming up of a run of the Sequencer: the forecast its server publishes with each snapshot (sequencer.policy.ts), said in
// words, one line per event, nearest first. Every instant but the end of the darkness is an estimate from the exposures and
// the overhead of the frames, and says so; an Auto Focus after a change of the temperature or a rise of the HFD has no
// instant, only its condition, the latter with the medians it compares.

// Line of the Coming up list: what happens, when and after what, and the estimated instant, when it has one.
export interface ForecastLine {
	// What happens, such as Dither.
	readonly label: string
	// When or after what, such as "after 2 frames".
	readonly detail: string
	// Instant written in the zone, with ≈ when estimated; absent for a condition.
	readonly time?: string
}

// Returns how many frames come before an event, in words.
function framesText(frames: number) {
	return frames === 0 ? 'next frame' : `after ${frames} ${frames === 1 ? 'frame' : 'frames'}`
}

// Returns an estimated instant in a zone, marked ≈.
function estimate(at: number, zone: string) {
	return `≈ ${formatClockTime(at, zone)}`
}

// Returns the line of an event of the forecast, its instants written in zone (IANA).
export function forecastLine(event: SequencerForecastEvent, zone: string): ForecastLine {
	switch (event.kind) {
		case 'dither':
			return { label: 'Dither', detail: `${framesText(event.frames)} (every ${event.every})`, time: estimate(event.at, zone) }
		case 'autoFocus':
			switch (event.trigger) {
				case 'temperature':
					return { label: 'Auto Focus', detail: `when the temperature changes ${formatTemperature(event.delta)}${event.change === undefined ? '' : ` (now ${formatTemperature(event.change)})`}` }
				case 'hfd': {
					const { percent, over, baseline, current } = event
					const from = baseline === undefined ? `, measuring its first ${over} frames` : ` above ${baseline.toFixed(2)} px${current === undefined ? '' : ` (now ${current.toFixed(2)} px)`}`
					return { label: 'Auto Focus', detail: `when the HFD rises ${percent} %${from}` }
				}
				case 'frames':
					return { label: 'Auto Focus', detail: `${framesText(event.frames)} (every ${event.every} frames)`, time: estimate(event.at, zone) }
				case 'minutes':
					return { label: 'Auto Focus', detail: `${framesText(event.frames)} (every ${event.every} min)`, time: estimate(event.at, zone) }
				case 'firstUse':
					return { label: 'Auto Focus', detail: `${framesText(event.frames)}, first use of the filter`, time: estimate(event.at, zone) }
				case 'afterFlip':
					return { label: 'Auto Focus', detail: `${framesText(event.frames)}, after the flip`, time: estimate(event.at, zone) }
			}
			break
		case 'flip':
			if (event.due) return { label: 'Meridian flip', detail: 'next frame', ...(event.at !== undefined && { time: estimate(event.at, zone) }) }
			return { label: 'Meridian flip', detail: `window opens${event.limitAt === undefined ? '' : `, limit ${formatClockTime(event.limitAt, zone)}`}`, ...(event.at !== undefined && { time: formatClockTime(event.at, zone) }) }
		case 'targetChange': {
			const why = event.reason === 'complete' ? 'complete' : 'window ends'
			return event.to ? { label: 'Target change', detail: `${event.from.name} → ${event.to.name}, ${why}`, time: estimate(event.at, zone) } : { label: 'Last target ends', detail: `${event.from.name}, ${why}`, time: estimate(event.at, zone) }
		}
		case 'nightEnd':
			return { label: 'End of darkness', detail: 'astronomical twilight begins', time: formatClockTime(event.at, zone) }
	}
}
