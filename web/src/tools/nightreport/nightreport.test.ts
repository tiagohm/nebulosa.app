import { expect, test } from 'bun:test'
import type { NightSample } from 'api'
import { CHART_GAP_MS, hourTicks, nightListRange, nightOfTime, nightSegments } from './nightreport'

const ZONE = 'America/Sao_Paulo'

test('the list covers the year of nights up to the current one, named by their evening', () => {
	expect(nightOfTime(Date.parse('2026-12-19T11:59:00-03:00'), ZONE)).toBe('2026-12-18')
	expect(nightListRange(Date.parse('2026-12-19T13:00:00-03:00'), ZONE)).toEqual(['2025-12-19', '2026-12-19'])
})

test('a chart line opens where a frame has no value or the frames are far apart', () => {
	const sample = (time: number, hfd?: number): NightSample => ({ frameId: `f${time}`, time, group: 0, stars: 10, background: 100, ...(hfd !== undefined && { hfd }) })
	const samples = [sample(0, 2), sample(60_000, 3), sample(120_000), sample(180_000, 4), sample(180_000 + CHART_GAP_MS + 1, 5)]
	expect(nightSegments(samples, 'hfd')).toEqual([
		[
			[0, 2],
			[60_000, 3],
		],
		[[180_000, 4]],
		[[180_000 + CHART_GAP_MS + 1, 5]],
	])
	expect(nightSegments(samples, 'stars')).toHaveLength(2)
})

test('the time axis labels whole local hours, wider apart over a longer night', () => {
	const start = Date.parse('2026-12-18T20:10:00-03:00')
	const end = Date.parse('2026-12-19T04:50:00-03:00')
	const hours = (ticks: number[]) => ticks.map((time) => new Date(time - 3 * 3_600_000).getUTCHours())
	expect(hours(hourTicks(start, end, -180, 10))).toEqual([21, 22, 23, 0, 1, 2, 3, 4])
	expect(hours(hourTicks(start, end, -180, 4))).toEqual([21, 0, 3])
	expect(hourTicks(end, start, -180, 4)).toEqual([])
})
