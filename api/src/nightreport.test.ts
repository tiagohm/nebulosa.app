import { describe, expect, test } from 'bun:test'
import type { CameraLightFrameRecord, FrameCaptureSettings } from './captureframes'
import type { FrameMetrics } from './framemetrics.analysis'
import { createNightReportRoutes, type NightList, nightBounds, nightOf, type NightReport, NightReportService, type NightReportSources } from './nightreport'
import type { SequencerRunRecord } from './sequencer.store'

const ZONE = 'America/Sao_Paulo'

// Instant of a local time of São Paulo (UTC−3, no daylight saving time since 2019).
function local(date: string, time: string) {
	return Date.parse(`${date}T${time}-03:00`)
}

let sequence = 0

function frame(time: number, patch: Partial<FrameCaptureSettings> = {}, metrics?: Partial<FrameMetrics>, extra: Partial<CameraLightFrameRecord> = {}): CameraLightFrameRecord {
	return {
		frameId: `f${++sequence}`,
		time,
		cameraId: 'camera',
		cameraName: 'ASI2600MM',
		capture: { exposure: 300, filter: 'Ha', binX: 1, binY: 1, gain: 100, offset: 10, readoutMode: '', object: 'M42', ...patch },
		...(metrics && { metrics: { stars: 500, background: 1000, noise: 10, ...metrics } }),
		...extra,
	}
}

function run(patch: Partial<SequencerRunRecord> = {}): SequencerRunRecord {
	return {
		runId: 'r1',
		planName: 'Plan',
		planRevision: 1,
		site: { name: 'Home', latitude: 0, longitude: 0, elevation: 0, timeZone: ZONE },
		state: 'completed',
		startedAt: local('2026-12-18', '21:00'),
		endedAt: local('2026-12-18', '23:00'),
		summary: { targets: [{ targetId: 't', name: 'M42', outcome: 'completed', frames: 20, seconds: 6000, filters: [] }], failures: [], frames: 20, autoFocusRuns: 1, flips: 0, dithers: 4, durations: { capture: 6_300_000, slew: 60_000 } },
		...patch,
	}
}

function service(frames: CameraLightFrameRecord[], runs: SequencerRunRecord[] = [], campaigns: Record<string, string> = {}) {
	const sources: NightReportSources = {
		lights: (from, to) => frames.filter((each) => each.time >= from && each.time < to),
		campaigns: (list) => new Map(list.flatMap((each) => (campaigns[each.frameId] ? [[each.frameId, { id: `c-${campaigns[each.frameId]}`, name: campaigns[each.frameId] }] as const] : []))),
		runs: (from, to) => runs.filter((each) => each.startedAt >= from && each.startedAt < to),
	}
	return new NightReportService(sources)
}

describe('nights', () => {
	test('a night runs from local noon to local noon, named by its evening', () => {
		expect(nightOf(local('2026-12-18', '12:00'), ZONE)).toBe('2026-12-18')
		expect(nightOf(local('2026-12-19', '11:59'), ZONE)).toBe('2026-12-18')
		expect(nightOf(local('2026-12-19', '12:00'), ZONE)).toBe('2026-12-19')
		// A night of a change of daylight saving time still ends at local noon.
		expect(nightOf(Date.parse('2026-03-29T09:59:00Z'), 'Europe/Berlin')).toBe('2026-03-28')
		expect(nightOf(Date.parse('2026-03-29T10:00:00Z'), 'Europe/Berlin')).toBe('2026-03-29')
		const [start, end] = nightBounds('2026-12-18', '2026-12-18')
		// The night starts at local noon of UTC+14 at the earliest and ends at local noon of UTC−12 at the latest.
		expect(start).toBeLessThanOrEqual(Date.parse('2026-12-17T22:00:00Z'))
		expect(end).toBeGreaterThanOrEqual(Date.parse('2026-12-20T00:00:00Z'))
	})

	test('lists the nights with frames, the latest first, with their totals, targets, and runs', () => {
		const frames = [frame(local('2026-12-18', '22:00'), {}, { hfd: 3 }), frame(local('2026-12-19', '02:00'), { object: 'M78' }, { hfd: 5 }), frame(local('2026-12-19', '20:00')), frame(local('2026-11-01', '22:00'))]
		const { nights } = service(frames, [run()]).nights('2026-12-01', '2026-12-31', ZONE)
		expect(nights.map((night) => night.night)).toEqual(['2026-12-19', '2026-12-18'])
		expect(nights[1]).toMatchObject({ frames: 2, seconds: 600, measured: 2, hfd: 4, targets: ['M42', 'M78'], cameras: ['ASI2600MM'], runs: 1 })
		expect(nights[0]).toMatchObject({ frames: 1, measured: 0, runs: 0 })
		expect(nights[0]).not.toHaveProperty('hfd')
	})
})

describe('report of a night', () => {
	test('groups by camera, target, filter, and binning, with statistics over the measured frames only', () => {
		const night = '2026-12-18'
		const frames = [
			frame(local(night, '21:00'), {}, { hfd: 2, fwhm: 3, eccentricity: 0.4, stars: 400 }),
			frame(local(night, '21:10'), { filter: 'ha' }, { hfd: 4, fwhm: 5, eccentricity: 0.6, stars: 600 }),
			frame(local(night, '21:20')),
			frame(local(night, '21:30'), { binX: 2, binY: 2 }, { hfd: 1 }),
			frame(local(night, '22:00'), { filter: 'OIII', object: undefined }, undefined, { acquisition: { object: 'Orion' } }),
			frame(local(night, '23:00'), { filter: 'OIII', object: ' ' }),
			frame(local(night, '23:30'), { object: 'Anything' }),
		]
		const report = service(frames, [], { [frames[6].frameId]: 'Orion Nebula' }).night(night, ZONE)!
		expect(report.groups.map((group) => [group.target, group.filter, group.binning, group.frames, group.measured])).toEqual([
			['M42', 'Ha', '1×1', 3, 2],
			['M42', 'Ha', '2×2', 1, 1],
			['Orion', 'OIII', '1×1', 1, 0],
			['Orion Nebula', 'Ha', '1×1', 1, 0],
			['Unnamed', 'OIII', '1×1', 1, 0],
		])
		expect(report.groups[0]).toMatchObject({ seconds: 900, hfd: { median: 3, p90: 3.8 }, fwhm: { median: 4 }, stars: { median: 500 } })
		expect(report.groups[3]).toMatchObject({ campaignId: 'c-Orion Nebula' })
		expect(report.groups[2]).not.toHaveProperty('hfd')
		expect(report.summary).toMatchObject({ frames: 7, seconds: 2100, measured: 3 })
		expect(report.samples.map((sample) => sample.group)).toEqual([0, 0, 1])
	})

	test('lists the runs started in the night with their exposure over their length', () => {
		const report = service([frame(local('2026-12-18', '21:30'))], [run(), run({ runId: 'live', state: 'running', startedAt: local('2026-12-18', '23:30'), endedAt: undefined, summary: undefined })]).night('2026-12-18', ZONE)!
		expect(report.runs).toHaveLength(2)
		expect(report.runs[0]).toMatchObject({ runId: 'r1', seconds: 6000 })
		expect(report.runs[0].efficiency).toBeCloseTo(6000 / 7200, 6)
		expect(report.runs[1]).toMatchObject({ runId: 'live', seconds: 0, failures: [] })
		expect(report.runs[1]).not.toHaveProperty('efficiency')
	})

	test('a night with neither frames nor runs is not found', async () => {
		const routes = createNightReportRoutes(service([frame(local('2026-12-18', '21:00'))]))
		const missing = routes['/api/night-report/nights/:night'].GET(Object.assign(new Request(`http://localhost/api/night-report/nights/2026-12-17?zone=${ZONE}`), { params: { night: '2026-12-17' } }) as never)
		expect(missing.status).toBe(404)
		const found = routes['/api/night-report/nights/:night'].GET(Object.assign(new Request(`http://localhost/api/night-report/nights/2026-12-18?zone=${ZONE}`), { params: { night: '2026-12-18' } }) as never)
		expect(((await found.json()) as NightReport).summary.frames).toBe(1)
		const list = routes['/api/night-report/nights'].GET(new Request(`http://localhost/api/night-report/nights?from=2026-12-01&to=2026-12-31&zone=${ZONE}`) as never)
		expect(((await list.json()) as NightList).nights).toHaveLength(1)
	})
})
