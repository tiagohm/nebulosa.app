import { nightDate, timeZoneOffsetAt } from 'nebulosa/src/astronomy/time/temporal'
import { medianOf, percentileOf } from 'nebulosa/src/math/numerical/statistics'
import type { Campaign } from './campaigns'
import type { CameraLightFrameRecord } from './captureframes'
import { errorResponse } from './http'
import { filterKey } from './sequencer.plan'
import type { SequencerFailure, SequencerRunRecord, SequencerRunSummary } from './sequencer.store'

// Night Report: what each night of imaging gave, read back from the saved LIGHT frames of the captures of every camera and
// the runs of the Sequencer. A night is the evening it started on in the zone a request names, from local noon to the next
// local noon (nightDate, the {night} rule of the file names), and a frame belongs to the night of the instant its exposure
// was commanded. Frames are grouped by camera, target, filter, and binning: the target is the campaign the frame counts
// toward, else the object its capture or its header named. Integration is the exposure each frame requested (else the one
// of its header); the statistics are over the frames Frame Metrics measured. Nothing is stored: every answer is computed
// from the frames and runs, in one indexed range scan. Times are Unix milliseconds, exposures seconds, sizes pixels.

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

// A measured frame of a night, for the charts over time.
export interface NightSample {
	readonly frameId: string
	readonly time: number
	// Index of its group in NightReport.groups.
	readonly group: number
	readonly stars: number
	readonly background: number
	readonly hfd?: number
	readonly fwhm?: number
}

// A run of the Sequencer started in a night, with what it took and where its time went.
export interface NightRun {
	readonly runId: string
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
	// Median half-flux diameter of its measured frames, in pixels; absent without one.
	readonly hfd?: number
	// Targets, by name, and cameras, by name.
	readonly targets: readonly string[]
	readonly cameras: readonly string[]
	// Runs of the Sequencer started in it.
	readonly runs: number
	// Instants of its first and last frames.
	readonly firstAt: number
	readonly lastAt: number
}

// Answer of GET /api/night-report/nights: the nights with frames, the latest first.
export interface NightList {
	readonly nights: readonly NightSummary[]
}

// Answer of GET /api/night-report/nights/:night.
export interface NightReport {
	readonly summary: NightSummary
	// Groups by camera, then target, filter, and binning, by name.
	readonly groups: readonly NightGroup[]
	// Measured frames, oldest first.
	readonly samples: readonly NightSample[]
	readonly runs: readonly NightRun[]
}

// Codes of the errors of the Night Report routes.
export type NightReportErrorCode = 'notFound'

// What the service reads: the saved LIGHT frames of a range, the campaigns frames count toward, and the runs of a range.
export interface NightReportSources {
	readonly lights: (from: number, to: number) => CameraLightFrameRecord[]
	readonly campaigns: (frames: readonly CameraLightFrameRecord[]) => ReadonlyMap<string, Pick<Campaign, 'id' | 'name'>>
	readonly runs: (from: number, to: number) => SequencerRunRecord[]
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

// Returns the target of a frame: its campaign, else the object its capture or its header named, else UNNAMED_TARGET.
function targetOf(frame: CameraLightFrameRecord, campaign: Pick<Campaign, 'id' | 'name'> | undefined) {
	return campaign?.name ?? (frame.capture?.object?.trim() || frame.acquisition?.object?.trim() || UNNAMED_TARGET)
}

// Running totals of the frames of a night.
class NightTotals {
	frames = 0
	seconds = 0
	measured = 0
	firstAt = Number.POSITIVE_INFINITY
	lastAt = Number.NEGATIVE_INFINITY
	readonly hfd: number[] = []
	readonly targets = new Set<string>()
	readonly cameras = new Set<string>()
	runs = 0

	// Adds a frame of a target.
	add(frame: CameraLightFrameRecord, target: string) {
		this.frames++
		this.seconds += exposureOf(frame)
		this.firstAt = Math.min(this.firstAt, frame.time)
		this.lastAt = Math.max(this.lastAt, frame.time)
		this.targets.add(target)
		this.cameras.add(frame.cameraName)
		if (frame.metrics) this.measured++
		if (frame.metrics?.hfd !== undefined) this.hfd.push(frame.metrics.hfd)
	}

	// Returns the summary of the night.
	summary(night: string): NightSummary {
		const hfd = statistic(this.hfd)?.median
		const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
		return { night, frames: this.frames, seconds: this.seconds, measured: this.measured, ...(hfd !== undefined && { hfd }), targets: Array.from(this.targets).sort(byName), cameras: Array.from(this.cameras).sort(byName), runs: this.runs, firstAt: this.firstAt, lastAt: this.lastAt }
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

// Night Report over the frames and runs of the sources.
export class NightReportService {
	// Creates the service.
	constructor(readonly sources: NightReportSources) {}

	// Returns the nights from to to (YYYY-MM-DD, inclusive, at most MAX_NIGHT_RANGE of them, the latest kept) that have
	// frames, the latest first, in an IANA zone.
	nights(from: string, to: string, timeZone?: string): NightList {
		const first = from > daysBefore(to, MAX_NIGHT_RANGE - 1) ? from : daysBefore(to, MAX_NIGHT_RANGE - 1)
		const [start, end] = nightBounds(first, to)
		const frames = this.sources.lights(start, end)
		const campaigns = this.sources.campaigns(frames)
		const nights = new Map<string, NightTotals>()

		for (const frame of frames) {
			const night = nightOf(frame.time, timeZone)
			if (night < first || night > to) continue
			let totals = nights.get(night)

			if (!totals) {
				totals = new NightTotals()
				nights.set(night, totals)
			}

			totals.add(frame, targetOf(frame, campaigns.get(frame.frameId)))
		}

		for (const run of this.sources.runs(start, end)) {
			const totals = nights.get(nightOf(run.startedAt, timeZone))
			if (totals) totals.runs++
		}

		return { nights: Array.from(nights, ([night, totals]) => totals.summary(night)).sort((a, b) => b.night.localeCompare(a.night)) }
	}

	// Returns the report of a night (YYYY-MM-DD) in an IANA zone; undefined when it has neither frames nor runs.
	night(night: string, timeZone?: string): NightReport | undefined {
		const [start, end] = nightBounds(night, night)
		const frames = this.sources.lights(start, end).filter((frame) => nightOf(frame.time, timeZone) === night)
		const runs = this.sources.runs(start, end).filter((run) => nightOf(run.startedAt, timeZone) === night)
		if (frames.length === 0 && runs.length === 0) return undefined
		const campaigns = this.sources.campaigns(frames)
		const totals = new NightTotals()
		totals.runs = runs.length
		const groups = new Map<string, { group: Omit<NightGroup, 'hfd' | 'fwhm' | 'eccentricity' | 'stars'> & { frames: number; seconds: number; measured: number }; hfd: number[]; fwhm: number[]; eccentricity: number[]; stars: number[]; samples: Omit<NightSample, 'group'>[] }>()

		for (const frame of frames) {
			const campaign = campaigns.get(frame.frameId)
			const target = targetOf(frame, campaign)
			const filter = filterOf(frame)
			const binning = binningOf(frame)
			totals.add(frame, target)
			const key = [frame.cameraId ?? `name:${frame.cameraName}`, campaign?.id ?? `object:${target.toLowerCase()}`, filter === undefined ? '' : filterKey(filter), binning ?? ''].join('\u0000')
			let entry = groups.get(key)

			if (!entry) {
				const group = { ...(frame.cameraId !== undefined && { cameraId: frame.cameraId }), camera: frame.cameraName, target, ...(campaign && { campaignId: campaign.id }), ...(filter !== undefined && { filter }), ...(binning && { binning }), frames: 0, seconds: 0, measured: 0 }
				entry = { group, hfd: [], fwhm: [], eccentricity: [], stars: [], samples: [] }
				groups.set(key, entry)
			}

			entry.group.frames++
			entry.group.seconds += exposureOf(frame)
			const { metrics } = frame
			if (!metrics) continue
			entry.group.measured++
			entry.stars.push(metrics.stars)
			if (metrics.hfd !== undefined) entry.hfd.push(metrics.hfd)
			if (metrics.fwhm !== undefined) entry.fwhm.push(metrics.fwhm)
			if (metrics.eccentricity !== undefined) entry.eccentricity.push(metrics.eccentricity)
			entry.samples.push({ frameId: frame.frameId, time: frame.time, stars: metrics.stars, background: metrics.background, ...(metrics.hfd !== undefined && { hfd: metrics.hfd }), ...(metrics.fwhm !== undefined && { fwhm: metrics.fwhm }) })
		}

		const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
		const ordered = Array.from(groups.values()).sort((a, b) => byName(a.group.camera, b.group.camera) || byName(a.group.target, b.group.target) || byName(a.group.filter ?? '', b.group.filter ?? '') || byName(a.group.binning ?? '', b.group.binning ?? ''))
		const samples: NightSample[] = []
		const listed: NightGroup[] = []

		for (const [index, entry] of ordered.entries()) {
			for (const sample of entry.samples) samples.push({ ...sample, group: index })
			const hfd = statistic(entry.hfd)
			const fwhm = statistic(entry.fwhm)
			const eccentricity = statistic(entry.eccentricity)
			const stars = statistic(entry.stars)
			listed.push({ ...entry.group, ...(hfd && { hfd }), ...(fwhm && { fwhm }), ...(eccentricity && { eccentricity }), ...(stars && { stars }) })
		}

		samples.sort((a, b) => a.time - b.time)
		return { summary: frames.length > 0 ? totals.summary(night) : { ...totals.summary(night), firstAt: runs[0].startedAt, lastAt: runs.at(-1)!.startedAt }, groups: listed, samples, runs: runs.map(nightRun) }
	}
}

// Routes of the Night Report.
export function createNightReportRoutes(service: NightReportService) {
	return {
		'/api/night-report/nights': {
			// Nights with frames from ?from to ?to (YYYY-MM-DD, inclusive; at most MAX_NIGHT_RANGE, the latest kept) in the IANA
			// zone of ?zone, the latest first (NightList).
			GET: (req) => {
				const { searchParams } = new URL(req.url)
				return Response.json(service.nights(searchParams.get('from')!, searchParams.get('to')!, searchParams.get('zone') ?? undefined))
			},
		},
		'/api/night-report/nights/:night': {
			// Report of a night (NightReport) in the IANA zone of ?zone; 404 when it has neither frames nor runs.
			GET: (req) => {
				const report = service.night(req.params.night, new URL(req.url).searchParams.get('zone') ?? undefined)
				return report ? Response.json(report) : errorResponse('No frames or runs that night', 404, 'notFound' satisfies NightReportErrorCode)
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
