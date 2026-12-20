import { describe, expect, test } from 'bun:test'
import { CHART_CHARACTER_PX, CHART_P90_MIN_COUNT, calendarTicks, chartStats, deviationCaption, deviationFromMedian, fittingCalendarTicks, rootMeanSquare, ticks } from './chart'

describe('ticks', () => {
	test('round steps of 1, 2, or 5 inside the span', () => {
		expect(ticks(0, 10, 4)).toEqual([0, 5, 10])
		expect(ticks(980, 1520, 5)).toEqual([1000, 1200, 1400])
	})

	test('values free of floating point noise', () => {
		expect(ticks(0, 0.3, 3)).toEqual([0, 0.1, 0.2, 0.3])
		expect(ticks(0.3, 0.6, 3)).toEqual([0.3, 0.4, 0.5, 0.6])
	})

	test('an empty span or no count is its start alone', () => {
		expect(ticks(5, 5, 4)).toEqual([5])
		expect(ticks(0, 10, 0)).toEqual([0])
	})
})

describe('calendar ticks', () => {
	test('fall on calendar boundaries, months while they fit and years beyond', () => {
		const start = Date.UTC(2026, 4, 17)
		expect(calendarTicks(start, Date.UTC(2027, 4, 17), 100).map((tick) => tick.label)).toEqual(['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'])
		expect(calendarTicks(start, Date.UTC(2036, 4, 17), 8).map((tick) => tick.label)).toEqual(['2027', '2028', '2029', '2030', '2031', '2032', '2033', '2034', '2035', '2036'])
		expect(calendarTicks(start, Date.UTC(2056, 0, 1), 1).map((tick) => tick.label)).toEqual(['2030', '2035', '2040', '2045', '2050', '2055'])
	})

	test('keep the years 0 to 99', () => {
		const start = new Date(0).setUTCFullYear(50, 0, 1)
		const [first] = calendarTicks(start, new Date(0).setUTCFullYear(51, 0, 1), 100)
		expect(first.label).toBe('50-01')
		expect(new Date(first.time).getUTCFullYear()).toBe(50)
	})

	test('only the labels inside the width are kept', () => {
		const tick = { time: 0, label: '2026' }
		const half = 2 * CHART_CHARACTER_PX
		expect(fittingCalendarTicks([tick], () => half - 1, 100)).toEqual([])
		expect(fittingCalendarTicks([tick], () => half, 100)).toEqual([tick])
		expect(fittingCalendarTicks([tick], () => 100 - half + 1, 100)).toEqual([])
	})
})

describe('chartStats', () => {
	test('the median, range, and count of the finite values, an even count taking the mean of the middle two', () => {
		expect(chartStats([3, 1, Number.NaN, 2])).toEqual({ median: 2, min: 1, max: 3, count: 3 })
		expect(chartStats([4, 1, 3, 2, Number.POSITIVE_INFINITY])).toEqual({ median: 2.5, min: 1, max: 4, count: 4 })
	})

	test('a single value is its own range, and no finite value gives nothing', () => {
		expect(chartStats([2.4])).toEqual({ median: 2.4, min: 2.4, max: 2.4, count: 1 })
		expect(chartStats([Number.NaN])).toBeUndefined()
		expect(chartStats([])).toBeUndefined()
	})

	test('a 90th percentile only from CHART_P90_MIN_COUNT values, interpolated between ranks', () => {
		const values = Array.from({ length: CHART_P90_MIN_COUNT }, (_, index) => index + 1)
		expect(chartStats(values.slice(1))!.p90).toBeUndefined()
		// Rank 0.9 × 9 = 8.1 between 9 and 10.
		expect(chartStats(values)!.p90).toBeCloseTo(9.1, 12)
	})
})

test('rootMeanSquare is the square root of the mean square of the finite values', () => {
	expect(rootMeanSquare([3, -4, Number.NaN])).toBeCloseTo(Math.sqrt(12.5), 12)
	expect(rootMeanSquare([])).toBeUndefined()
})

describe('deviation from the median', () => {
	test('is given only once the baseline has enough samples', () => {
		expect(deviationFromMedian(3, [2, 2, 2, 2])).toBeUndefined()
		expect(deviationFromMedian(3, [2, 2, 2, 2, 2])).toEqual({ median: 2, difference: 1, fraction: 0.5 })
		expect(deviationFromMedian(undefined, [2, 2, 2, 2, 2])).toBeUndefined()
		expect(deviationFromMedian(1, [0, 0, 0], 3)).toEqual({ median: 0, difference: 1 })
	})

	test('reads as a signed difference or a signed percent', () => {
		expect(deviationCaption(deviationFromMedian(2.52, [2.4, 2.4, 2.4, 2.4, 2.4]), { unit: ' px' })).toBe('+0.12 px vs median')
		expect(deviationCaption(deviationFromMedian(62, [100, 100, 100, 100, 100]), { relative: true })).toBe('−38 % vs median')
		expect(deviationCaption(deviationFromMedian(62, [100, 100, 100, 100, 100]), { relative: true, bare: true })).toBe('−38 %')
		expect(deviationCaption(deviationFromMedian(100, [100, 100, 100, 100, 100]), { relative: true })).toBe('±0 % vs median')
		expect(deviationCaption(undefined)).toBeUndefined()
	})
})
