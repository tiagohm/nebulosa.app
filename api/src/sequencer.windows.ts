import { visibilityWindows } from 'nebulosa/src/astronomy/events/visibility'
import { timeToUnixMillis } from 'nebulosa/src/astronomy/time/time'
import type { AstroWeatherNight } from './astroweather.night'
import { fixedDirection, PlanningNight, type PlanningSite, SEARCH_STEP_DAYS } from './observingplanner.astronomy'
import type { LocalTime, SequencerPlan, SequencerTarget, SequencerWaitUntil } from './sequencer.plan'
import { DEFAULT_FRAME_OVERHEAD } from './sequencer.policy'
import { zoneOffset } from './sky/sun'
import type { SpiceKernelSnapshot } from './spicekernels.runtime'

// Windows of the targets of a plan on the night of a run: when each target clears its minimum altitude (with the local
// horizon of the site when asked), the Sun is below its limit, and the local time lies between its not-before and
// not-after times, through the visibility search of the toolkit the Observing Planner uses, with the same vocabulary and
// geometric altitudes (refraction, about 0.5° at the horizon and under 0.05° above 45°, is ignored at the altitudes a
// target is limited to). The night is the one containing the instant asked for, from the Sun's upper transit of its
// evening to the next one, named by the local date of its evening, until its Sun has risen: from sunrise on, the night
// of a run is the coming one, since the one ending has nothing left to image. A local time from noon on falls on that evening, an
// earlier one on the next morning, in the zone of the site at that instant, so a change of the clocks during the night is
// followed. Only the first stretch that has not ended counts: a run takes its targets in order and never comes back to one.
// Instants are Unix milliseconds (UTC).

// Stretch of time, Unix milliseconds.
export interface SequencerInterval {
	readonly start: number
	readonly end: number
}

// Window of a target on the night of a run.
export interface SequencerTargetNight {
	readonly targetId: string
	// Every stretch of the night the target clears its limits, in order.
	readonly intervals: readonly SequencerInterval[]
	// First of them not ended at the instant asked for; absent when the target has none left that night.
	readonly window?: SequencerInterval
	// Seconds it still needs, and its plan asks in all, over its enabled blocks: the frames times their exposure and
	// DEFAULT_FRAME_OVERHEAD each.
	readonly needed: number
	readonly planned: number
	// Stretch of its window a run started at the instant asked for would image it, the targets taken in plan order, each
	// from the later of its window's start and the end of the one before, for what it needs or until its window closes;
	// absent when it is disabled, has no window, needs nothing, or the targets before it fill its window, so it is not reached.
	readonly scheduled?: SequencerInterval
}

// Windows of a plan on the night of a run.
export interface SequencerNightWindows {
	// Local date of the evening of the night, YYYY-MM-DD.
	readonly night: string
	// First and last instants of the night.
	readonly start: number
	readonly end: number
	// Part of the night worth drawing: an hour before sunset to an hour after sunrise, or the ends of the night missing one.
	readonly display: SequencerInterval
	// Sunset and sunrise, absent when the Sun does not set or rise that night.
	readonly sunset?: number
	readonly sunrise?: number
	// Stretches with the Sun below −18° (astronomical darkness); empty when it never gets that low.
	readonly darkness: readonly SequencerInterval[]
	// Instant a run waits for before it opens the observatory (SequencerStart.waitUntil), absent when it waits for nothing;
	// the end of the night when the Sun never gets low enough.
	readonly startAt?: number
	// Seconds a frame is counted beyond its exposure in what the targets need (DEFAULT_FRAME_OVERHEAD), for download,
	// dithering, and settling.
	readonly overhead: number
	// Window of each target, in plan order.
	readonly targets: readonly SequencerTargetNight[]
}

// Returns the instant of a local time of the site on a night: on its evening from noon on, on the next morning before.
export function localInstant(time: LocalTime, night: string, timeZone: string): number {
	const [hours, minutes] = time.split(':').map(Number)
	const [year, month, day] = night.split('-').map(Number)
	const wall = Date.UTC(year, month - 1, hours < 12 ? day + 1 : day, hours, minutes)
	// The offset at the wall time read as UTC is a first guess, refined at the instant it gives.
	const guess = wall - zoneOffset(wall, timeZone)
	return wall - zoneOffset(guess, timeZone)
}

// Returns the stretches of intervals inside [start, end].
function clip(intervals: readonly SequencerInterval[], start: number, end: number): SequencerInterval[] {
	return intervals.flatMap((interval) => {
		const clipped = { start: Math.max(interval.start, start), end: Math.min(interval.end, end) }
		return clipped.end > clipped.start ? [clipped] : []
	})
}

// Bounds the local times of a target or a wait put on a night: from its not-before to its not-after, the latter on the
// next day when it falls before the former.
function localBounds(notBefore: LocalTime | undefined, notAfter: LocalTime | undefined, night: string, timeZone: string) {
	const start = notBefore === undefined ? -Infinity : localInstant(notBefore, night, timeZone)
	let end = notAfter === undefined ? Infinity : localInstant(notAfter, night, timeZone)
	if (end <= start) end += 86_400_000
	return { start, end }
}

// Returns the stretches of a night a target clears its limits.
function targetIntervals(night: PlanningNight, target: SequencerTarget): SequencerInterval[] {
	const { minimumAltitude, horizon, maximumSunAltitude, notBefore, notAfter } = target.window
	const middle = (night.night.sun.start + night.night.sun.end) / 2
	const direction = fixedDirection(target.rightAscension, target.declination, 0, 0, middle)
	const found = visibilityWindows(direction, night.location, night.start, night.end, { minimumAltitude, horizon: horizon ? night.horizon : undefined, maximumSunAltitude }, { sunAt: night.sunAt, step: SEARCH_STEP_DAYS })
	const intervals = found.map((interval) => ({ start: timeToUnixMillis(interval.start), end: timeToUnixMillis(interval.end) }))
	const bounds = localBounds(notBefore, notAfter, night.night.sun.localDate, night.site.timeZone)
	return clip(intervals, bounds.start, bounds.end)
}

// Returns the instant a run waits for before it opens the observatory, at or after `at`, or undefined when it waits for
// nothing: the later of the Sun going below its limit and the local time. A Sun that never gets low enough waits to the
// end of the night.
function startInstant(night: PlanningNight, waitUntil: SequencerWaitUntil | undefined, at: number): number | undefined {
	if (!waitUntil || (waitUntil.sunBelow === undefined && waitUntil.notBefore === undefined)) return undefined
	let start = at

	if (waitUntil.sunBelow !== undefined) {
		const dark = night.sunWindows(waitUntil.sunBelow).find((interval) => interval.end > at)
		start = Math.max(start, dark?.start ?? night.night.sun.end)
	}

	if (waitUntil.notBefore !== undefined) start = Math.max(start, localInstant(waitUntil.notBefore, night.night.sun.localDate, night.site.timeZone))
	return start
}

// Seconds the arrival at a target is assumed to take before its first frame, a planning margin: the slew, and each
// arrival step the target asks for (a plate-solved centering of a few exposures, the start of guiding with its settling,
// an Auto Focus run).
const ARRIVAL_SECONDS = { slew: 60, center: 90, startGuiding: 60, autoFocus: 180 } as const

// Returns the seconds the enabled blocks of a target take, the frames still missing of acquired (frames per block id),
// or all of them without it, times their exposure and DEFAULT_FRAME_OVERHEAD each, with the arrival at the target
// (ARRIVAL_SECONDS) when any frame is left; 0 when none is.
export function targetSeconds(target: SequencerTarget, acquired?: Readonly<Record<string, number>>) {
	let seconds = 0
	for (const block of target.blocks) if (block.enabled) seconds += Math.max(0, block.count - (acquired?.[block.id] ?? 0)) * (block.exposure + DEFAULT_FRAME_OVERHEAD)
	if (seconds === 0) return 0
	const { center, startGuiding, autoFocus } = target.onArrival
	return seconds + ARRIVAL_SECONDS.slew + (center ? ARRIVAL_SECONDS.center : 0) + (startGuiding ? ARRIVAL_SECONDS.startGuiding : 0) + (autoFocus ? ARRIVAL_SECONDS.autoFocus : 0)
}

// Returns the Astro Weather night a run started at `at` would image: the one containing it, or the next one once the Sun of
// that one has risen. nights gives the night of the Astro Weather at an instant.
function runNight(nights: (time: number) => AstroWeatherNight, at: number) {
	const current = nights(at)
	return current.sun.sunrise !== undefined && at >= current.sun.sunrise ? nights(current.sun.end + 1) : current
}

// Computes the windows of every target of a plan on the night of a run started at `at` (runNight), as of `at`, with what each still needs of
// the frames acquired (per block id) and when a run started at `at` would image it. nights gives the night of the Astro
// Weather at an instant; snapshot is the kernels the Sun is taken from.
export function sequencerNightWindows(plan: Pick<SequencerPlan, 'targets' | 'start'>, site: PlanningSite, at: number, nights: (time: number) => AstroWeatherNight, acquired: Readonly<Record<string, number>> = {}, snapshot?: SpiceKernelSnapshot): SequencerNightWindows {
	const night = new PlanningNight(site, runNight(nights, at), snapshot)
	const startAt = startInstant(night, plan.start.waitUntil, at)
	// End of the target imaged before, from which the next one may begin.
	let cursor = startAt ?? at
	const targets = plan.targets.map((target) => {
		const intervals = targetIntervals(night, target)
		const window = intervals.find((interval) => interval.end > at)
		const needed = targetSeconds(target, acquired)
		const planned = targetSeconds(target)
		let scheduled: SequencerInterval | undefined

		if (target.enabled && window && needed > 0) {
			const start = Math.max(cursor, window.start)
			if (start < window.end) {
				scheduled = { start, end: Math.min(window.end, start + needed * 1000) }
				cursor = scheduled.end
			}
		}

		return { targetId: target.id, intervals, ...(window && { window }), needed, planned, ...(scheduled && { scheduled }) }
	})
	const { sun, display } = night.night
	return {
		night: sun.localDate,
		start: sun.start,
		end: sun.end,
		display: { start: display.start, end: display.end },
		...(sun.sunset !== undefined && { sunset: sun.sunset }),
		...(sun.sunrise !== undefined && { sunrise: sun.sunrise }),
		darkness: sun.darkness.map(({ start, end }) => ({ start, end })),
		...(startAt !== undefined && { startAt }),
		overhead: DEFAULT_FRAME_OVERHEAD,
		targets,
	}
}
