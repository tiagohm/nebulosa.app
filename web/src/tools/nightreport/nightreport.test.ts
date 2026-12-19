import { beforeAll, describe, expect, test } from 'bun:test'
import type { NightFrame, NightGroup, NightReport, NightRun, NightSummary } from 'api'
import { setActiveSiteZone } from '../../format'
import { adjacentNights, CHART_GAP_MS, earlierRange, framesWhen, groupRows, hourTicks, isNight, keepUnits, MIN_TIMELINE_MS, nearestFrame, nightListRange, nightOfTime, nightSegments, nightVerdict, runsExposure, statisticFigures, targetLanes, timelineSpan, valueRange } from './nightreport'

const ZONE = 'America/Sao_Paulo'

// Times of the active site's zone are written without its name, as the app writes them.
beforeAll(() => setActiveSiteZone(ZONE))

// Instant of a local time of São Paulo (UTC−3, no daylight saving time since 2019).
function local(date: string, time: string) {
	return Date.parse(`${date}T${time}-03:00`)
}

function frame(time: number, patch: Partial<NightFrame> = {}): NightFrame {
	return { frameId: `f${time}`, time, group: 0, measured: true, stars: 10, background: 0.01, hfd: 2, ...patch }
}

function group(patch: Partial<NightGroup> = {}): NightGroup {
	return { camera: 'ASI2600MM', cameraId: 'camera', target: 'M42', filter: 'L', binning: '1×1', frames: 10, seconds: 3000, measured: 10, ...patch }
}

function summary(patch: Partial<NightSummary> = {}): NightSummary {
	return { night: '2026-12-18', frames: 20, seconds: 4800, measured: 15, hfd: 2.76, scales: 1, targets: ['M42', 'M78'], cameras: ['ASI2600MM'], runs: 0, failures: 0, firstAt: local('2026-12-18', '20:10'), lastAt: local('2026-12-19', '03:40'), ...patch }
}

function run(patch: Partial<NightRun> = {}): NightRun {
	return { runId: 'r', planName: 'Plan', state: 'completed', startedAt: local('2026-12-18', '20:00'), endedAt: local('2026-12-18', '22:00'), seconds: 3600, efficiency: 0.5, failures: [], ...patch }
}

describe('nights', () => {
	test('the list covers the year of nights up to the current one, then the year before it', () => {
		expect(nightOfTime(Date.parse('2026-12-19T11:59:00-03:00'), ZONE)).toBe('2026-12-18')
		expect(nightListRange(Date.parse('2026-12-19T13:00:00-03:00'), ZONE)).toEqual(['2025-12-19', '2026-12-19'])
		expect(earlierRange('2025-12-19')).toEqual(['2024-12-18', '2025-12-18'])
	})

	test('a night is a real date of its evening', () => {
		expect(isNight('2026-12-18')).toBe(true)
		expect(isNight('2026-02-30')).toBe(false)
		expect(isNight('garbage')).toBe(false)
	})

	test('the nights beside a night are the listed ones just older and newer, listed or not', () => {
		const nights = [{ night: '2026-12-19' }, { night: '2026-12-18' }, { night: '2026-12-07' }]
		expect(adjacentNights(nights, '2026-12-18')).toEqual({ previous: '2026-12-07', next: '2026-12-19' })
		expect(adjacentNights(nights, '2026-12-10')).toEqual({ previous: '2026-12-07', next: '2026-12-18' })
		expect(adjacentNights(nights, '2026-12-19')).toEqual({ previous: '2026-12-18' })
	})
})

describe('words', () => {
	test('a duration wraps between its parts, never before its unit', () => {
		expect(keepUnits('1 min 16 s')).toBe('1\u00A0min 16\u00A0s')
	})

	test('the frames of a night read as a span, dated past its evening, or one instant', () => {
		expect(framesWhen(summary(), ZONE)).toBe('20:10–Dec 19, 03:40')
		expect(framesWhen(summary({ firstAt: local('2026-12-18', '15:07'), lastAt: local('2026-12-18', '15:07') }), ZONE)).toBe('At 15:07')
		expect(framesWhen(summary({ firstAt: undefined, lastAt: undefined }), ZONE)).toBeUndefined()
	})

	test('a night reads as its exposure, its measurement, and its runs', () => {
		const report = { summary: summary({ runs: 2 }), runs: [run(), run({ runId: 's', state: 'stopped', failures: [{ step: 'slew', attempt: 1, reason: 'Parked', at: 0 }] })] }
		expect(nightVerdict(report, ZONE)).toBe('1 h 20 min of exposure in 20 frames of M42 and M78, from 20:10 to Dec 19, 03:40. 15 measured, median HFD 2.76 px. 2 Sequencer runs, 1 completed and 1 stopped, with 1 failure.')
		expect(nightVerdict({ summary: summary({ frames: 0, seconds: 0, measured: 0, targets: [], firstAt: undefined, lastAt: undefined, runs: 1 }), runs: [run({ state: 'failed' })] }, ZONE)).toBe('No frame saved. 1 Sequencer run, 1 failed, without failures.')
		expect(nightVerdict({ summary: summary({ hfd: undefined, scales: 2, measured: 20 }), runs: [] }, ZONE)).toContain('All measured, HFD by target since they differ in camera or binning.')
	})

	test('the runs of a night expose a share of the length of those that ended', () => {
		expect(runsExposure([run(), run({ runId: 'live', endedAt: undefined, efficiency: undefined })])).toEqual({ share: 0.5, exposure: 3600, length: 7200 })
		expect(runsExposure([])).toBeUndefined()
	})

	test('a 90th percentile shows only from enough measured frames', () => {
		expect(statisticFigures({ median: 2.756, p90: 2.9 }, 9, 2)).toEqual({ median: '2.76' })
		expect(statisticFigures({ median: 2.756, p90: 2.9 }, 10, 2)).toEqual({ median: '2.76', p90: '2.90' })
		expect(statisticFigures(undefined, 10, 2)).toBeUndefined()
	})
})

describe('table', () => {
	test('a target of several groups heads them with its subtotal', () => {
		const groups = [group(), group({ filter: 'R', frames: 4, seconds: 1200, measured: 2 }), group({ target: 'M78', frames: 3, seconds: 900 })]
		const rows = groupRows(groups)
		expect(rows.map((row) => (row.kind === 'target' ? ['target', row.frames, row.seconds, row.measured] : ['group', row.group.target, row.group.filter, row.child]))).toEqual([
			['target', 14, 4200, 12],
			['group', 'M42', 'L', true],
			['group', 'M42', 'R', true],
			['group', 'M78', 'L', false],
		])
	})
})

describe('timeline', () => {
	test('spans the night shown at the site, widened to every frame and run, and at least an hour', () => {
		const sky = { sun: {}, display: { start: local('2026-12-18', '17:50'), end: local('2026-12-19', '06:10') } } as NightReport['sky']
		expect(timelineSpan({ sky, frames: [frame(local('2026-12-18', '20:00'))], runs: [] })).toEqual(sky!.display)
		expect(timelineSpan({ sky, frames: [frame(local('2026-12-18', '15:00'))], runs: [run({ endedAt: local('2026-12-19', '07:00') })] })).toEqual({ start: local('2026-12-18', '15:00'), end: local('2026-12-19', '07:00') })
		const single = timelineSpan({ frames: [frame(local('2026-12-18', '15:00'))], runs: [] })
		expect(single.end - single.start).toBe(MIN_TIMELINE_MS)
		expect((single.start + single.end) / 2).toBe(local('2026-12-18', '15:00'))
	})

	test('a lane per target name, in the order first imaged, a campaign sharing the lane of its object', () => {
		const groups = [group(), group({ target: 'M78' }), group({ filter: 'R' }), group({ target: 'M42', campaignId: 'c' })]
		const lanes = targetLanes(groups, [frame(1, { group: 1 }), frame(2, { group: 0 }), frame(3, { group: 2 }), frame(4, { group: 3 })])
		expect(lanes.map((lane) => [lane.name, lane.frames.length])).toEqual([
			['M78', 1],
			['M42', 3],
		])
	})

	test('a chart line opens where a frame has no value, the group changes, or the frames are far apart', () => {
		const frames = [frame(0, { hfd: 2 }), frame(60_000, { hfd: 3 }), frame(120_000, { hfd: undefined }), frame(180_000, { hfd: 4 }), frame(240_000, { hfd: 4, group: 1 }), frame(240_000 + CHART_GAP_MS + 1, { hfd: 5, group: 1 })]
		expect(nightSegments(frames, 'hfd')).toEqual([
			[
				[0, 2],
				[60_000, 3],
			],
			[[180_000, 4]],
			[[240_000, 4]],
			[[240_000 + CHART_GAP_MS + 1, 5]],
		])
		expect(nightSegments(frames, 'stars')).toHaveLength(3)
	})

	test('a chart draws the range of its own values, at least a span wide, padded, and above its floor', () => {
		const [steadyLow, steadyHigh] = valueRange([2.75, 2.77], 0.5, 0)
		expect(steadyLow).toBeCloseTo(2.46, 9)
		expect(steadyHigh).toBeCloseTo(3.06, 9)
		const [low, high] = valueRange([2, 4], 0.5, 0)
		expect(low).toBeCloseTo(1.8, 9)
		expect(high).toBeCloseTo(4.2, 9)
		expect(valueRange([0.01, 0.02], 0.1, 0)[0]).toBe(0)
	})

	test('the crosshair reads the frame nearest an instant', () => {
		const frames = [frame(0), frame(100), frame(300)]
		expect(nearestFrame(frames, -50)).toBe(0)
		expect(nearestFrame(frames, 49)).toBe(0)
		expect(nearestFrame(frames, 51)).toBe(1)
		expect(nearestFrame(frames, 250)).toBe(2)
		expect(nearestFrame(frames, 900)).toBe(2)
		expect(nearestFrame([], 0)).toBeUndefined()
	})

	test('the time axis labels whole local hours, wider apart over a longer night', () => {
		const start = Date.parse('2026-12-18T20:10:00-03:00')
		const end = Date.parse('2026-12-19T04:50:00-03:00')
		const hours = (ticks: number[]) => ticks.map((time) => new Date(time - 3 * 3_600_000).getUTCHours())
		expect(hours(hourTicks(start, end, -180, 10))).toEqual([21, 22, 23, 0, 1, 2, 3, 4])
		expect(hours(hourTicks(start, end, -180, 4))).toEqual([21, 0, 3])
		expect(hourTicks(end, start, -180, 4)).toEqual([])
	})
})
