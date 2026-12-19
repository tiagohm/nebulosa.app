import type { NightFrame, NightGroup, NightList, NightReport, NightRun, NightStatistic, NightSummary, ObservingSite, TimeSpan } from 'api'
import { nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { formatClockTime, formatFixed, formatList, formatLocalTime, NO_BREAK_SPACE } from '../../format'
import { type ApiFetch, browserFetch, fetchJson } from '../../http'
import { nightBands, type SkyBandSpan } from '../../location/nightbands'
import { formatNightDuration, RUN_STATE_LABELS } from '../../sequencer/sequencer'
import { CHART_P90_MIN_COUNT } from '../../ui/chart'

// Requests and pure helpers of the Night Report tool: the nights of a year in the zone of the observing site and the
// years before it, the report of one with the Sun over it at the site, the night in one sentence, the rows of its table,
// and the time span, sky bands, lanes, series, value ranges, and hour ticks of its timeline. Nights are named by their
// evening, from local noon to local noon (the convention of the server's nightOf).

// Nights a list request covers, the latest one included (MAX_NIGHT_RANGE of the server).
export const NIGHT_LIST_DAYS = 366

// Largest gap between two measured frames a chart line still joins, in milliseconds: longer pauses, such as a slew to
// another target or clouds, leave the line open.
export const CHART_GAP_MS = 20 * 60_000

// Shortest time span a timeline draws, in milliseconds (an hour), so a night of a few frames is not stretched across it.
export const MIN_TIMELINE_MS = 3_600_000

// Milliseconds of a day and of an hour.
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

// Matches a night written as YYYY-MM-DD.
const NIGHT_REGEX = /^\d{4}-\d{2}-\d{2}$/

// Returns the night of an instant (Unix ms) in an IANA zone, YYYY-MM-DD.
export function nightOfTime(time: number, timeZone: string) {
	return nightDate(time, timeZoneOffsetAt(time, timeZone))
}

// Returns the date a number of days before a night (YYYY-MM-DD), YYYY-MM-DD.
function daysBefore(night: string, days: number) {
	return new Date(Date.parse(`${night}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
}

// Returns the first and last nights the list asks for at an instant: the NIGHT_LIST_DAYS nights up to the current one.
export function nightListRange(now: number, timeZone: string): readonly [string, string] {
	const to = nightOfTime(now, timeZone)
	return [daysBefore(to, NIGHT_LIST_DAYS - 1), to]
}

// Returns the first and last nights of the NIGHT_LIST_DAYS nights before a night the list already covers from.
export function earlierRange(from: string): readonly [string, string] {
	const to = daysBefore(from, 1)
	return [daysBefore(to, NIGHT_LIST_DAYS - 1), to]
}

// Returns whether a text names a night, YYYY-MM-DD of a real date.
export function isNight(text: string) {
	return NIGHT_REGEX.test(text) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text)
}

// Returns the instant of the local noon a night (YYYY-MM-DD) starts at in an IANA zone, Unix ms; the zone's offset is the
// one at UTC noon of that date.
export function nightNoon(night: string, timeZone: string) {
	const noon = Date.parse(`${night}T12:00:00Z`)
	return noon - timeZoneOffsetAt(noon, timeZone) * 60_000
}

// Reads the nights with frames or runs from to to (YYYY-MM-DD) in an IANA zone.
export function fetchNights(from: string, to: string, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<NightList>({ fetch }, `/api/night-report/nights?from=${from}&to=${to}&zone=${encodeURIComponent(timeZone)}`, { signal })
}

// Reads the report of a night with the Sun over it at a site, in the site's zone.
export function fetchNight(night: string, site: Pick<ObservingSite, 'timeZone' | 'latitude' | 'longitude' | 'elevation'>, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<NightReport>({ fetch }, `/api/night-report/nights/${encodeURIComponent(night)}?zone=${encodeURIComponent(site.timeZone)}&latitude=${site.latitude}&longitude=${site.longitude}&elevation=${site.elevation}`, { signal })
}

// Nights beside a night among the nights listed: the one before it (older) and the one after it (newer), by date.
export interface AdjacentNights {
	readonly previous?: string
	readonly next?: string
}

// Returns the listed nights (the latest first) just before and after a night, which need not be listed itself.
export function adjacentNights(nights: readonly Pick<NightSummary, 'night'>[], night: string): AdjacentNights {
	const previous = nights.find((each) => each.night < night)?.night
	const next = nights.findLast((each) => each.night > night)?.night
	return { ...(previous !== undefined && { previous }), ...(next !== undefined && { next }) }
}

// Returns a text with its spaces after digits made unbreakable, so a duration such as "1 min 16 s" wraps only between its
// parts ("1 min" and "16 s"), never between a figure and its unit.
export function keepUnits(text: string) {
	return text.replaceAll(/(\d) /g, `$1${NO_BREAK_SPACE}`)
}

// Returns a count of things with its noun, the plural for any count but one: "1 frame", "20 frames".
export function counted(count: number, noun: string, plural: string = `${noun}s`) {
	return `${count} ${count === 1 ? noun : plural}`
}

// Returns the targets of a night in a few words: none, the only one, or the first and how many more.
export function targetsInBrief(targets: readonly string[]) {
	return targets.length === 0 ? 'No target' : targets.length === 1 ? targets[0] : `${targets[0]} +${targets.length - 1}`
}

// Returns the times of the first and last frames of a night, a time on a later day than its evening dated ("Dec 19,
// 03:40"); undefined without a frame.
function frameTimes({ night, firstAt, lastAt }: Pick<NightSummary, 'night' | 'firstAt' | 'lastAt'>, timeZone: string) {
	if (firstAt === undefined || lastAt === undefined) return undefined
	const evening = nightNoon(night, timeZone)
	return { first: formatLocalTime(firstAt, timeZone, evening, false), last: formatLocalTime(lastAt, timeZone, evening, false) }
}

// Returns when the frames of a night were taken: "At 15:07" for one instant, else their span, a time past the night's
// evening dated ("20:10–Dec 19, 03:40"); undefined without a frame.
export function framesWhen(summary: Pick<NightSummary, 'night' | 'firstAt' | 'lastAt'>, timeZone: string) {
	const times = frameTimes(summary, timeZone)
	return times && (times.first === times.last ? `At ${times.first}` : `${times.first}–${times.last}`)
}

// Returns the share of the length of the ended runs of a night spent exposing, with the exposure and the length in seconds;
// undefined when none has ended.
export function runsExposure(runs: readonly NightRun[]): { readonly share: number; readonly exposure: number; readonly length: number } | undefined {
	let exposure = 0
	let length = 0

	for (const run of runs) {
		if (run.efficiency === undefined || run.endedAt === undefined) continue
		exposure += run.seconds
		length += (run.endedAt - run.startedAt) / 1000
	}

	return length > 0 ? { share: Math.min(1, exposure / length), exposure, length } : undefined
}

// Returns the runs of a night by how they stand, in words: "1 completed and 1 stopped".
function runStates(runs: readonly NightRun[]) {
	const counts = new Map<string, number>()
	for (const run of runs) counts.set(RUN_STATE_LABELS[run.state].toLowerCase(), (counts.get(RUN_STATE_LABELS[run.state].toLowerCase()) ?? 0) + 1)
	return formatList(Array.from(counts, ([state, count]) => `${count} ${state}`))
}

// Returns a night in a few sentences: its exposure, frames, and targets, and when; how many were measured and their median
// HFD; then its runs by how they ended and their failures. Times are of an IANA zone.
export function nightVerdict({ summary, runs }: Pick<NightReport, 'summary' | 'runs'>, timeZone: string) {
	const sentences: string[] = []

	if (summary.frames === 0) {
		sentences.push('No frame saved.')
	} else {
		const targets = summary.targets.length > 3 ? `${summary.targets.length} targets` : formatList(summary.targets)
		const times = frameTimes(summary, timeZone)
		const when = !times ? '' : times.first === times.last ? `, at ${times.first}` : `, from ${times.first} to ${times.last}`
		sentences.push(`${formatNightDuration(summary.seconds)} of exposure in ${counted(summary.frames, 'frame')} of ${targets}${when}.`)
		const measured = summary.measured === 0 ? 'None measured' : summary.measured === summary.frames ? 'All measured' : `${summary.measured} measured`
		const hfd = summary.hfd !== undefined ? `, median HFD ${formatFixed(summary.hfd, 2)} px` : summary.scales > 1 ? ', HFD by target since they differ in camera or binning' : ''
		sentences.push(`${measured}${hfd}.`)
	}

	if (runs.length > 0) {
		const failures = runs.reduce((sum, run) => sum + run.failures.length, 0)
		sentences.push(`${counted(runs.length, 'Sequencer run')}, ${runStates(runs)}, ${failures === 0 ? 'without failures' : `with ${counted(failures, 'failure')}`}.`)
	}

	return sentences.join(' ')
}

// Returns a statistic of a group as its median and, from CHART_P90_MIN_COUNT measured frames on, its 90th percentile, with
// digits decimals; undefined without the statistic.
export function statisticFigures(statistic: NightStatistic | undefined, measured: number, digits: number): { readonly median: string; readonly p90?: string } | undefined {
	if (!statistic) return undefined
	const median = formatFixed(statistic.median, digits)
	return measured >= CHART_P90_MIN_COUNT ? { median, p90: formatFixed(statistic.p90, digits) } : { median }
}

// Returns the goal of a group as the integration its campaign accepted through the filter, as the table writes
// integration, of the hours the goal asks: "42 min of 10 h", "4 h 12 min of 10 h".
export function goalText({ hours, seconds }: NonNullable<NightGroup['goal']>) {
	const goal = Number.isInteger(hours) ? String(hours) : formatFixed(hours, 1)
	return `${formatNightDuration(seconds)} of ${goal} h`
}

// Returns the filter and binning of a group in a few words: "L · 1×1", "No filter".
export function filterText({ filter, binning }: Pick<NightGroup, 'filter' | 'binning'>) {
	return binning === undefined ? (filter ?? 'No filter') : `${filter ?? 'No filter'} · ${binning}`
}

// A row of the table of the groups of a night: the subtotal of a target of several groups, or a group.
export type GroupRowEntry =
	| {
			readonly kind: 'target'
			readonly key: string
			// The first group of the target, for its camera, name, and campaign.
			readonly first: NightGroup
			readonly frames: number
			readonly measured: number
			readonly seconds: number
	  }
	| {
			readonly kind: 'group'
			readonly key: string
			readonly group: NightGroup
			// Whether a subtotal row of its target stands above it, so it leaves the target out.
			readonly child: boolean
	  }

// Returns the key of the target of a group, by camera: its campaign, else its name.
function targetKey(group: Pick<NightGroup, 'cameraId' | 'camera' | 'campaignId' | 'target'>) {
	return `${group.cameraId ?? group.camera}\u0000${group.campaignId ?? `object:${group.target.toLowerCase()}`}`
}

// Returns the rows of the table of the groups of a night, in their order (by camera, then target): a target of more than
// one group heads them with its subtotal.
export function groupRows(groups: readonly NightGroup[]): GroupRowEntry[] {
	const rows: GroupRowEntry[] = []

	for (let i = 0; i < groups.length;) {
		const key = targetKey(groups[i])
		let j = i
		while (j < groups.length && targetKey(groups[j]) === key) j++
		const members = groups.slice(i, j)

		if (members.length > 1) {
			let frames = 0
			let measured = 0
			let seconds = 0

			for (const group of members) {
				frames += group.frames
				measured += group.measured
				seconds += group.seconds
			}

			rows.push({ kind: 'target', key, first: members[0], frames, measured, seconds })
		}

		for (const group of members) rows.push({ kind: 'group', key: `${key}\u0000${group.filter ?? ''}\u0000${group.binning ?? ''}`, group, child: members.length > 1 })
		i = j
	}

	return rows
}

// Returns the time span of the timeline of a night: from an hour before sunset to an hour after sunrise when the Sun over
// it is known, widened to every frame and run, and at least MIN_TIMELINE_MS around them. A run going on reaches its last
// frame, or its start.
export function timelineSpan({ sky, frames, runs }: Pick<NightReport, 'sky' | 'frames' | 'runs'>): TimeSpan {
	let start = sky?.display.start ?? Number.POSITIVE_INFINITY
	let end = sky?.display.end ?? Number.NEGATIVE_INFINITY

	for (const frame of frames) {
		start = Math.min(start, frame.time)
		end = Math.max(end, frame.time)
	}

	for (const run of runs) {
		start = Math.min(start, run.startedAt)
		end = Math.max(end, run.endedAt ?? run.startedAt)
	}

	if (!(end - start >= MIN_TIMELINE_MS)) {
		const middle = Number.isFinite(start) ? (start + end) / 2 : 0
		return { start: middle - MIN_TIMELINE_MS / 2, end: middle + MIN_TIMELINE_MS / 2 }
	}

	return { start, end }
}

// Returns a time span of a night split by how dark the sky is (nightBands); empty when the Sun over it is not known.
export function skyBands(sky: NightReport['sky'], span: TimeSpan): readonly SkyBandSpan[] {
	if (!sky) return []
	return nightBands({ display: span, sunset: sky.sun.sunset, sunrise: sky.sun.sunrise, darkness: sky.sun.darkness, continuousDaylight: sky.sun.daylight === 'continuousAbove' })
}

// Returns the Sun over a night in words: sunset, the darkness, and sunrise, or that it never gets fully dark.
export function skyText(sky: NonNullable<NightReport['sky']>, timeZone: string) {
	const { sunset, sunrise, darkness } = sky.sun
	const dark = darkness.length > 0 ? `dark ${darkness.map((each) => `${formatClockTime(each.start, timeZone)}–${formatClockTime(each.end, timeZone)}`).join(', ')}` : 'never fully dark'
	return [sunset !== undefined && `Sunset ${formatClockTime(sunset, timeZone)}`, dark, sunrise !== undefined && `sunrise ${formatClockTime(sunrise, timeZone)}`].filter(Boolean).join(' · ')
}

// Returns the length of the astronomical darkness of a night, in seconds; undefined when the Sun over it is not known.
export function darknessSeconds(sky: NightReport['sky']) {
	if (!sky) return undefined
	let ms = 0
	for (const span of sky.sun.darkness) ms += span.end - span.start
	return ms / 1000
}

// A target of the timeline: its name and the frames of its groups, oldest first.
export interface TargetLane {
	readonly key: string
	readonly name: string
	readonly frames: readonly NightFrame[]
}

// Returns the lanes of the targets of a night by name and camera, in the order they were first imaged, so the frames of a
// campaign and those that only named its object share one; the camera follows the name when the night had several.
export function targetLanes(groups: readonly NightGroup[], frames: readonly NightFrame[]): TargetLane[] {
	const cameras = new Set(groups.map((group) => group.cameraId ?? group.camera)).size
	const lanes = new Map<string, { key: string; name: string; frames: NightFrame[] }>()

	for (const frame of frames) {
		const group = groups[frame.group]
		const key = `${group.cameraId ?? group.camera}\u0000${group.target.toLowerCase()}`
		let lane = lanes.get(key)

		if (!lane) {
			lane = { key, name: cameras > 1 ? `${group.target} · ${group.camera}` : group.target, frames: [] }
			lanes.set(key, lane)
		}

		lane.frames.push(frame)
	}

	return Array.from(lanes.values())
}

// Quantity a chart of a night draws.
export type NightQuantity = 'hfd' | 'stars' | 'background'

// Returns the value of a quantity of a frame; undefined when it has none, such as an unmeasured frame or an HFD without
// stars.
export function frameValue(frame: NightFrame, quantity: NightQuantity) {
	return frame[quantity]
}

// Returns the polylines of a quantity over time, as [time, value] points, split where a frame has no value, where the
// group changes (another target, filter, or binning, whose values do not compare), or where two frames are more than
// CHART_GAP_MS apart.
export function nightSegments(frames: readonly NightFrame[], quantity: NightQuantity): (readonly [number, number])[][] {
	const segments: (readonly [number, number])[][] = []
	let current: (readonly [number, number])[] | undefined
	let last = Number.NEGATIVE_INFINITY
	let group = -1

	for (const frame of frames) {
		const value = frameValue(frame, quantity)

		if (value === undefined) {
			current = undefined
			continue
		}

		if (!current || frame.group !== group || frame.time - last > CHART_GAP_MS) segments.push((current = []))
		current.push([frame.time, value])
		last = frame.time
		group = frame.group
	}

	return segments
}

// Returns the range of values a chart draws: the values' own, at least minimumSpan wide around their middle, padded by a
// tenth of it on each side, and never below floor; so a steady series draws flat in the middle and a drift fills it.
export function valueRange(values: readonly number[], minimumSpan: number, floor: number = Number.NEGATIVE_INFINITY): readonly [number, number] {
	let low = Math.min(...values)
	let high = Math.max(...values)

	if (high - low < minimumSpan) {
		const middle = (low + high) / 2
		low = middle - minimumSpan / 2
		high = middle + minimumSpan / 2
	}

	const padding = (high - low) / 10
	return [Math.max(floor, low - padding), high + padding]
}

// Returns the index of the frame nearest an instant (Unix ms) among frames sorted by time; undefined without frames.
export function nearestFrame(frames: readonly Pick<NightFrame, 'time'>[], time: number) {
	if (frames.length === 0) return undefined
	let low = 0
	let high = frames.length - 1

	while (low < high) {
		const middle = (low + high) >> 1
		if (frames[middle].time < time) low = middle + 1
		else high = middle
	}

	return low > 0 && time - frames[low - 1].time <= frames[low].time - time ? low - 1 : low
}

// Returns the instants of the whole hours between start and end (Unix ms) a time axis labels, every 1, 2, 3, or 6 hours so
// that at most maxTicks fit; the hours are those of the zone offset at start, in minutes east of UTC.
export function hourTicks(start: number, end: number, offsetMinutes: number, maxTicks: number): number[] {
	if (!(end > start) || maxTicks < 1) return []
	const span = (end - start) / HOUR_MS
	const step = [1, 2, 3, 6].find((hours) => span / hours <= maxTicks) ?? 12
	const offset = offsetMinutes * 60_000
	const first = Math.ceil((start + offset) / (step * HOUR_MS)) * step * HOUR_MS - offset
	const ticks: number[] = []
	for (let time = first; time <= end; time += step * HOUR_MS) ticks.push(time)
	return ticks
}
