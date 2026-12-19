import { nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { medianOf, percentileOf } from 'nebulosa/src/math/numerical/statistics'
import { type AstroWeatherNight, type AstroWeatherNightRequest, type AstroWeatherSunNight, sunNight } from './astroweather.night'
import type { Campaign, CampaignGoalProgress } from './campaigns'
import type { CameraLightFrameRecord } from './captureframes'
import { errorResponse } from './http'
import { filterKey } from './sequencer.plan'
import type { SequencerFailure, SequencerRunRecord, SequencerRunSummary } from './sequencer.store'
import type { SkyObserver } from './sky/ephemeris'

// Night Report: what each night of imaging gave, read back from the saved LIGHT frames of the captures of every camera and
// the runs of the Sequencer. A night is the evening it started on in the zone a request names, from local noon to the next
// local noon (nightDate, the {night} rule of the file names), and a frame belongs to the night of the instant its exposure
// was commanded, a run to the night it started in. Frames are grouped by camera, target, filter, and binning: the target is
// the campaign the frame counts toward, else the object its capture or its header named; a campaign's group carries the
// goal of its filter with what the campaign accepted through it so far. Integration is the exposure each frame requested
// (else the one of its header); the statistics are over the frames Frame Metrics measured. With the site a request names,
// the report carries the Sun over the night (the nights of Astro Weather), so the time of the frames and runs can be read
// against the dark hours. Nothing is stored: every answer is computed from the frames and runs, in one indexed range scan.
// Times are Unix milliseconds, exposures seconds, sizes pixels.

// Most nights a list covers.
export const MAX_NIGHT_RANGE = 366

// Milliseconds of a day.
const DAY_MS = 86_400_000

// Name of the target of frames that name none.
export const UNNAMED_TARGET = 'Unnamed'

// Median and 90th percentile of a quantity over the measured frames of a group.
export interface NightStatistic {
	readonly median: number
	readonly p90: number
}

// Goal of the campaign of a group for its filter.
export interface NightGoal {
	// Hours of accepted integration the goal asks, > 0.
	readonly hours: number
	// Accepted integration of the campaign through the filter so far, every night included, in seconds.
	readonly seconds: number
}

// Frames of a night of one camera, target, filter, and binning.
export interface NightGroup {
	// Equipment of the camera; absent when its device resolved to none.
	readonly cameraId?: string
	// Name of the camera device.
	readonly camera: string
	// Name of the target: the campaign's, else the object named, else UNNAMED_TARGET.
	readonly target: string
	// Campaign the frames count toward; absent when they count toward none.
	readonly campaignId?: string
	// Goal of that campaign for the filter; absent outside a campaign or when no goal names the filter.
	readonly goal?: NightGoal
	// Filter the frames went through; absent without one.
	readonly filter?: string
	// Binning, such as "1×1"; absent when the capture did not record it.
	readonly binning?: string
	readonly frames: number
	// Integration, in seconds.
	readonly seconds: number
	// Frames Frame Metrics measured, which the statistics are over.
	readonly measured: number
	// Half-flux diameter, FWHM, eccentricity, and detected stars; absent without a measured frame that has them.
	readonly hfd?: NightStatistic
	readonly fwhm?: NightStatistic
	readonly eccentricity?: NightStatistic
	readonly stars?: NightStatistic
}

// A frame of a night, for its timeline: when it was taken, its group, its file, and what Frame Metrics measured of it.
export interface NightFrame {
	readonly frameId: string
	readonly time: number
	// Index of its group in NightReport.groups.
	readonly group: number
	// Path of its saved file; absent when the registry knows none.
	readonly path?: string
	// Whether Frame Metrics measured it; its stars and background are present only then.
	readonly measured: boolean
	readonly stars?: number
	// Background, a fraction of the full scale, [0, 1].
	readonly background?: number
	// Half-flux diameter and FWHM, in pixels; absent without stars to measure.
	readonly hfd?: number
	readonly fwhm?: number
}

// A run of the Sequencer started in a night, with what it took and where its time went.
export interface NightRun {
	readonly runId: string
	// Plan it ran; absent once that plan was deleted.
	readonly planId?: string
	readonly planName: string
	readonly state: SequencerRunRecord['state']
	readonly reason?: string
	readonly startedAt: number
	readonly endedAt?: number
	// Its summary; absent while it runs.
	readonly summary?: SequencerRunSummary
	// Exposure of the light frames it saved, in seconds.
	readonly seconds: number
	// Its exposure over its length, in [0, 1]; absent while it runs.
	readonly efficiency?: number
	readonly failures: readonly SequencerFailure[]
}

// What a night gave in all.
export interface NightSummary {
	// Date of the evening the night started on, YYYY-MM-DD, in the zone of the request.
	readonly night: string
	readonly frames: number
	readonly seconds: number
	readonly measured: number
	// Median half-flux diameter of its measured frames, in pixels; absent without one, and when they come from more than
	// one camera or binning, whose pixels are not the same size on the sky.
	readonly hfd?: number
	// Cameras and binnings, counted together, of the measured frames with a half-flux diameter.
	readonly scales: number
	// Targets, by name, and cameras, by name.
	readonly targets: readonly string[]
	readonly cameras: readonly string[]
	// Runs of the Sequencer started in it, and the failures of their steps.
	readonly runs: number
	readonly failures: number
	// Instants of its first and last frames; absent without a frame.
	readonly firstAt?: number
	readonly lastAt?: number
}

// Answer of GET /api/night-report/nights: the nights with frames or runs, the latest first.
export interface NightList {
	readonly nights: readonly NightSummary[]
}

// Answer of GET /api/night-report/nights/:night.
export interface NightReport {
	readonly summary: NightSummary
	// Groups by camera, then target, filter, and binning, by name.
	readonly groups: readonly NightGroup[]
	// Every frame, oldest first.
	readonly frames: readonly NightFrame[]
	readonly runs: readonly NightRun[]
	// The Sun over the night at the site of the request; absent without one.
	readonly sky?: AstroWeatherSunNight
}

// Codes of the errors of the Night Report routes.
export type NightReportErrorCode = 'notFound'

// What the service reads: the saved LIGHT frames of a range, the campaigns frames count toward with their goals, the files
// of frames, the runs of a range, and the Sun over a night.
export interface NightReportSources {
	readonly lights: (from: number, to: number) => CameraLightFrameRecord[]
	readonly campaigns: (frames: readonly CameraLightFrameRecord[]) => ReadonlyMap<string, Pick<Campaign, 'id' | 'name'>>
	// Goals of a campaign with what each got so far; empty for a campaign that no longer exists.
	readonly goals: (campaignId: string) => readonly CampaignGoalProgress[]
	// Paths of the saved files of frames, by id; a frame without one is left out.
	readonly paths: (frameIds: readonly string[]) => ReadonlyMap<string, string>
	readonly runs: (from: number, to: number) => SequencerRunRecord[]
	readonly night: (request: AstroWeatherNightRequest) => AstroWeatherNight
}

// Returns the night of an instant in an IANA zone (the process zone without one).
export function nightOf(time: number, timeZone: string | undefined) {
	return nightDate(time, timeZoneOffsetAt(time, timeZone))
}

// Returns the instants a scan of nights from to to (YYYY-MM-DD, inclusive) reads, wide enough for any zone: from the day
// before the first evening to two days after the last, in UTC.
export function nightBounds(from: string, to: string): readonly [number, number] {
	return [Date.parse(`${from}T00:00:00Z`) - DAY_MS, Date.parse(`${to}T00:00:00Z`) + 2 * DAY_MS]
}

// Returns about the local midnight that ends the evening of a night (YYYY-MM-DD) in an IANA zone, Unix ms: an instant
// inside the night, whose Sun the Astro Weather night containing it gives. The zone's offset is the one at UTC midnight,
// so a change of the clocks that day moves it by an hour at most, still deep in the night.
export function nightMidnight(night: string, timeZone: string) {
	const midnight = Date.parse(`${night}T00:00:00Z`) + DAY_MS
	return midnight - timeZoneOffsetAt(midnight, timeZone) * 60_000
}

// Returns the date a number of days before a date, YYYY-MM-DD.
function daysBefore(date: string, days: number) {
	return new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
}

// Returns the median and 90th percentile of values, or undefined without one.
function statistic(values: number[]): NightStatistic | undefined {
	if (values.length === 0) return undefined
	values.sort((a, b) => a - b)
	return { median: medianOf(values), p90: percentileOf(values, 0.9) }
}

// Returns the exposure of a frame, in seconds: the one its capture requested, else the one of its header; 0 when unknown.
function exposureOf(frame: CameraLightFrameRecord) {
	return frame.capture?.exposure ?? frame.acquisition?.exposure ?? 0
}

// Returns the filter of a frame: the one its capture recorded, else the one of its header.
function filterOf(frame: CameraLightFrameRecord) {
	return frame.capture?.filter ?? frame.acquisition?.filter
}

// Returns the binning of a frame, such as "2×2"; undefined when its capture did not record it.
function binningOf(frame: CameraLightFrameRecord) {
	return frame.capture ? `${frame.capture.binX}×${frame.capture.binY}` : undefined
}

// Returns the key of the camera of a frame: its equipment, else its device name.
function cameraKeyOf(frame: CameraLightFrameRecord) {
	return frame.cameraId ?? `name:${frame.cameraName}`
}

// Returns the target of a frame: its campaign, else the object its capture or its header named, else UNNAMED_TARGET.
function targetOf(frame: CameraLightFrameRecord, campaign: Pick<Campaign, 'id' | 'name'> | undefined) {
	return campaign?.name ?? (frame.capture?.object?.trim() || frame.acquisition?.object?.trim() || UNNAMED_TARGET)
}

// Returns the key of a filter name, '' for none, as campaigns and plans compare filters.
function filterKeyOf(filter: string | undefined) {
	return filter === undefined ? '' : filterKey(filter)
}

// Compares names as people sort them, ignoring case.
function byName(a: string, b: string) {
	return a.localeCompare(b, undefined, { sensitivity: 'base' })
}

// Running totals of the frames and runs of a night.
class NightTotals {
	frames = 0
	seconds = 0
	measured = 0
	runs = 0
	failures = 0
	firstAt = Number.POSITIVE_INFINITY
	lastAt = Number.NEGATIVE_INFINITY
	readonly hfd: number[] = []
	readonly scales = new Set<string>()
	readonly targets = new Set<string>()
	readonly cameras = new Set<string>()

	// Adds a frame of a target.
	add(frame: CameraLightFrameRecord, target: string) {
		this.frames++
		this.seconds += exposureOf(frame)
		this.firstAt = Math.min(this.firstAt, frame.time)
		this.lastAt = Math.max(this.lastAt, frame.time)
		this.targets.add(target)
		this.cameras.add(frame.cameraName)
		if (frame.metrics) this.measured++

		if (frame.metrics?.hfd !== undefined) {
			this.hfd.push(frame.metrics.hfd)
			this.scales.add(`${cameraKeyOf(frame)}\u0000${binningOf(frame) ?? ''}`)
		}
	}

	// Adds a run started in the night.
	addRun(run: SequencerRunRecord) {
		this.runs++
		this.failures += run.summary?.failures.length ?? 0
	}

	// Returns the summary of the night.
	summary(night: string): NightSummary {
		const hfd = this.scales.size === 1 ? statistic(this.hfd)?.median : undefined
		return {
			night,
			frames: this.frames,
			seconds: this.seconds,
			measured: this.measured,
			...(hfd !== undefined && { hfd }),
			scales: this.scales.size,
			targets: Array.from(this.targets).sort(byName),
			cameras: Array.from(this.cameras).sort(byName),
			runs: this.runs,
			failures: this.failures,
			...(this.frames > 0 && { firstAt: this.firstAt, lastAt: this.lastAt }),
		}
	}
}

// Returns the run of a night with its exposure and efficiency.
function nightRun(run: SequencerRunRecord): NightRun {
	let seconds = 0
	for (const target of run.summary?.targets ?? []) seconds += target.seconds
	const length = run.endedAt === undefined ? 0 : run.endedAt - run.startedAt
	const efficiency = run.summary && length > 0 ? Math.min(1, (seconds * 1000) / length) : undefined
	return {
		runId: run.runId,
		...(run.planId !== undefined && { planId: run.planId }),
		planName: run.planName,
		state: run.state,
		...(run.reason && { reason: run.reason }),
		startedAt: run.startedAt,
		...(run.endedAt !== undefined && { endedAt: run.endedAt }),
		...(run.summary && { summary: run.summary }),
		seconds,
		...(efficiency !== undefined && { efficiency }),
		failures: run.summary?.failures ?? [],
	}
}

// Frames of a group as they are gathered.
interface GroupEntry {
	readonly group: Omit<NightGroup, 'hfd' | 'fwhm' | 'eccentricity' | 'stars' | 'frames' | 'seconds' | 'measured'> & { frames: number; seconds: number; measured: number }
	readonly hfd: number[]
	readonly fwhm: number[]
	readonly eccentricity: number[]
	readonly stars: number[]
	readonly frames: CameraLightFrameRecord[]
}

// Night Report over the frames and runs of the sources.
export class NightReportService {
	// Creates the service.
	constructor(readonly sources: NightReportSources) {}

	// Returns the nights from to to (YYYY-MM-DD, inclusive, at most MAX_NIGHT_RANGE of them, the latest kept) that have
	// frames or runs, the latest first, in an IANA zone.
	nights(from: string, to: string, timeZone?: string): NightList {
		const first = from > daysBefore(to, MAX_NIGHT_RANGE - 1) ? from : daysBefore(to, MAX_NIGHT_RANGE - 1)
		const [start, end] = nightBounds(first, to)
		const frames = this.sources.lights(start, end)
		const campaigns = this.sources.campaigns(frames)
		const nights = new Map<string, NightTotals>()

		// Returns the totals of a night, created on first use; undefined outside the range.
		const totalsOf = (time: number) => {
			const night = nightOf(time, timeZone)
			if (night < first || night > to) return undefined
			let totals = nights.get(night)

			if (!totals) {
				totals = new NightTotals()
				nights.set(night, totals)
			}

			return totals
		}

		for (const frame of frames) totalsOf(frame.time)?.add(frame, targetOf(frame, campaigns.get(frame.frameId)))
		for (const run of this.sources.runs(start, end)) totalsOf(run.startedAt)?.addRun(run)

		return { nights: Array.from(nights, ([night, totals]) => totals.summary(night)).sort((a, b) => b.night.localeCompare(a.night)) }
	}

	// Returns the report of a night (YYYY-MM-DD) in an IANA zone, with the Sun over it when a site is given; undefined when
	// it has neither frames nor runs.
	night(night: string, timeZone?: string, site?: SkyObserver): NightReport | undefined {
		const [start, end] = nightBounds(night, night)
		const frames = this.sources.lights(start, end).filter((frame) => nightOf(frame.time, timeZone) === night)
		const runs = this.sources.runs(start, end).filter((run) => nightOf(run.startedAt, timeZone) === night)
		if (frames.length === 0 && runs.length === 0) return undefined
		const campaigns = this.sources.campaigns(frames)
		const totals = new NightTotals()
		const groups = new Map<string, GroupEntry>()
		const goals = new Map<string, readonly CampaignGoalProgress[]>()
		for (const run of runs) totals.addRun(run)

		// Returns the goal of a campaign for a filter, the campaign's goals read once.
		const goalOf = (campaignId: string, filter: string | undefined): NightGoal | undefined => {
			let list = goals.get(campaignId)

			if (!list) {
				list = this.sources.goals(campaignId)
				goals.set(campaignId, list)
			}

			const key = filterKeyOf(filter)
			const goal = list.find((each) => filterKeyOf(each.filter) === key)
			return goal && { hours: goal.hours, seconds: goal.seconds }
		}

		for (const frame of frames) {
			const campaign = campaigns.get(frame.frameId)
			const target = targetOf(frame, campaign)
			const filter = filterOf(frame)
			const binning = binningOf(frame)
			totals.add(frame, target)
			const key = [cameraKeyOf(frame), campaign?.id ?? `object:${target.toLowerCase()}`, filterKeyOf(filter), binning ?? ''].join('\u0000')
			let entry = groups.get(key)

			if (!entry) {
				const goal = campaign && goalOf(campaign.id, filter)
				const group = { ...(frame.cameraId !== undefined && { cameraId: frame.cameraId }), camera: frame.cameraName, target, ...(campaign && { campaignId: campaign.id }), ...(goal && { goal }), ...(filter !== undefined && { filter }), ...(binning && { binning }), frames: 0, seconds: 0, measured: 0 }
				entry = { group, hfd: [], fwhm: [], eccentricity: [], stars: [], frames: [] }
				groups.set(key, entry)
			}

			entry.group.frames++
			entry.group.seconds += exposureOf(frame)
			entry.frames.push(frame)
			const { metrics } = frame
			if (!metrics) continue
			entry.group.measured++
			entry.stars.push(metrics.stars)
			if (metrics.hfd !== undefined) entry.hfd.push(metrics.hfd)
			if (metrics.fwhm !== undefined) entry.fwhm.push(metrics.fwhm)
			if (metrics.eccentricity !== undefined) entry.eccentricity.push(metrics.eccentricity)
		}

		const ordered = Array.from(groups.values()).sort((a, b) => byName(a.group.camera, b.group.camera) || byName(a.group.target, b.group.target) || byName(a.group.filter ?? '', b.group.filter ?? '') || byName(a.group.binning ?? '', b.group.binning ?? ''))
		const paths = this.sources.paths(frames.map((frame) => frame.frameId))
		const listed: NightGroup[] = []
		const timeline: NightFrame[] = []

		for (const [index, entry] of ordered.entries()) {
			for (const { frameId, time, metrics } of entry.frames) {
				const path = paths.get(frameId)
				timeline.push({
					frameId,
					time,
					group: index,
					...(path !== undefined && { path }),
					measured: metrics !== undefined,
					...(metrics && { stars: metrics.stars, background: metrics.background }),
					...(metrics?.hfd !== undefined && { hfd: metrics.hfd }),
					...(metrics?.fwhm !== undefined && { fwhm: metrics.fwhm }),
				})
			}

			const hfd = statistic(entry.hfd)
			const fwhm = statistic(entry.fwhm)
			const eccentricity = statistic(entry.eccentricity)
			const stars = statistic(entry.stars)
			listed.push({ ...entry.group, ...(hfd && { hfd }), ...(fwhm && { fwhm }), ...(eccentricity && { eccentricity }), ...(stars && { stars }) })
		}

		timeline.sort((a, b) => a.time - b.time)
		const sky = site && timeZone !== undefined ? sunNight(this.sources.night({ observer: site, timeZone, time: nightMidnight(night, timeZone) })) : undefined
		return { summary: totals.summary(night), groups: listed, frames: timeline, runs: runs.map(nightRun), ...(sky && { sky }) }
	}
}

// Returns the site of the query of a request, latitude and longitude in degrees and elevation in meters (0 without one);
// undefined when the query names no latitude and longitude.
function siteOf(searchParams: URLSearchParams): SkyObserver | undefined {
	const latitude = searchParams.get('latitude')
	const longitude = searchParams.get('longitude')
	return latitude === null || longitude === null ? undefined : { latitude: Number(latitude), longitude: Number(longitude), elevation: Number(searchParams.get('elevation') ?? 0) }
}

// Routes of the Night Report.
export function createNightReportRoutes(service: NightReportService) {
	return {
		'/api/night-report/nights': {
			// Nights with frames or runs from ?from to ?to (YYYY-MM-DD, inclusive; at most MAX_NIGHT_RANGE, the latest kept) in
			// the IANA zone of ?zone, the latest first (NightList).
			GET: (req) => {
				const { searchParams } = new URL(req.url)
				return Response.json(service.nights(searchParams.get('from')!, searchParams.get('to')!, searchParams.get('zone') ?? undefined))
			},
		},
		'/api/night-report/nights/:night': {
			// Report of a night (NightReport) in the IANA zone of ?zone, with the Sun over it at the site of ?latitude and
			// ?longitude (degrees) and ?elevation (meters) when given; 404 when it has neither frames nor runs.
			GET: (req) => {
				const { searchParams } = new URL(req.url)
				const report = service.night(req.params.night, searchParams.get('zone') ?? undefined, siteOf(searchParams))
				return report ? Response.json(report) : errorResponse('No frames or runs that night', 404, 'notFound' satisfies NightReportErrorCode)
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
