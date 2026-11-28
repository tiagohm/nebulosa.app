import { expect, test } from 'bun:test'
import { describeDisplayZone, type DisplayZoneOverride, nextOffsetChange, resolveDisplayZone, wallTimeAsUtc, wallTimeToInstant, zonedWallTime, zoneSolarDifference } from './zone'

const HOME = { timeZone: 'America/Sao_Paulo' }
const BROWSER = 'Europe/Berlin'

test('the profile default shows the site, UTC, or the browser zone, and the browser zone stands in for no site', () => {
	expect(resolveDisplayZone({ displayTimeZone: 'site' }, undefined, HOME, BROWSER)).toEqual({ zone: 'America/Sao_Paulo', source: 'site' })
	expect(resolveDisplayZone({ displayTimeZone: 'utc' }, undefined, HOME, BROWSER)).toEqual({ zone: 'UTC', source: 'utc' })
	expect(resolveDisplayZone({ displayTimeZone: 'browser' }, undefined, HOME, BROWSER)).toEqual({ zone: BROWSER, source: 'browser' })
	expect(resolveDisplayZone({ displayTimeZone: 'site' }, undefined, undefined, BROWSER)).toEqual({ zone: BROWSER, source: 'browserFallback' })
})

test('the zone mode of the profile shows its own zone, UTC until one is chosen, with or without a site', () => {
	expect(resolveDisplayZone({ displayTimeZone: 'zone', timeZone: 'Asia/Tokyo' }, undefined, HOME, BROWSER)).toEqual({ zone: 'Asia/Tokyo', source: 'zone' })
	expect(resolveDisplayZone({ displayTimeZone: 'zone', timeZone: 'Asia/Tokyo' }, undefined, undefined, BROWSER)).toEqual({ zone: 'Asia/Tokyo', source: 'zone' })
	expect(resolveDisplayZone({ displayTimeZone: 'zone' }, undefined, HOME, BROWSER)).toEqual({ zone: 'UTC', source: 'zone' })
	expect(resolveDisplayZone({ displayTimeZone: 'zone', timeZone: 'Asia/Tokyo' }, { mode: 'site' }, HOME, BROWSER).zone).toBe('America/Sao_Paulo')
	expect(resolveDisplayZone({ displayTimeZone: 'site', timeZone: 'Asia/Tokyo' }, undefined, HOME, BROWSER).zone).toBe('America/Sao_Paulo')
})

test('a tool override wins over the default, and default follows it', () => {
	const overrides: [DisplayZoneOverride, string][] = [
		[{ mode: 'default' }, 'UTC'],
		[{ mode: 'site' }, 'America/Sao_Paulo'],
		[{ mode: 'utc' }, 'UTC'],
		[{ mode: 'browser' }, BROWSER],
		[{ mode: 'zone', zone: 'Asia/Kathmandu' }, 'Asia/Kathmandu'],
	]

	for (const [override, zone] of overrides) expect(resolveDisplayZone({ displayTimeZone: 'utc' }, override, HOME, BROWSER).zone).toBe(zone)
})

test('the site mode takes the site of the tool, not the active one', () => {
	const other = { timeZone: 'Pacific/Kiritimati' }
	expect(resolveDisplayZone({ displayTimeZone: 'site' }, { mode: 'default' }, other, BROWSER)).toEqual({ zone: 'Pacific/Kiritimati', source: 'site' })
	expect(resolveDisplayZone({ displayTimeZone: 'utc' }, { mode: 'site' }, other, BROWSER).zone).toBe('Pacific/Kiritimati')
})

test('a resolved zone is named with why it shows the times', () => {
	expect(describeDisplayZone({ zone: 'UTC', source: 'utc' })).toBe('UTC')
	expect(describeDisplayZone({ zone: 'America/Sao_Paulo', source: 'site' })).toBe('America/Sao_Paulo (site)')
	expect(describeDisplayZone({ zone: BROWSER, source: 'browser' })).toBe('Europe/Berlin (this device)')
	expect(describeDisplayZone({ zone: BROWSER, source: 'browserFallback' })).toBe('Europe/Berlin (this device, no site)')
	expect(describeDisplayZone({ zone: 'Asia/Tokyo', source: 'zone' })).toBe('Asia/Tokyo')
})

test('the next offset change of a zone is found to the second, and none for a zone without one', () => {
	const time = Date.UTC(2026, 10, 23, 12)
	expect(nextOffsetChange('Europe/Berlin', time)).toEqual({ time: Date.UTC(2027, 2, 28, 1), before: 3_600_000, after: 7_200_000 })
	expect(nextOffsetChange('America/New_York', time)).toEqual({ time: Date.UTC(2027, 2, 14, 7), before: -18_000_000, after: -14_400_000 })
	expect(nextOffsetChange('Australia/Lord_Howe', Date.UTC(2026, 9, 1))).toEqual({ time: Date.UTC(2026, 9, 3, 15, 30), before: 37_800_000, after: 39_600_000 })
	expect(nextOffsetChange('America/Sao_Paulo', time)).toBeUndefined()
	expect(nextOffsetChange('UTC', time)).toBeUndefined()
	expect(nextOffsetChange('Europe/Berlin', time, 86_400_000)).toBeUndefined()
})

test('wall times of a time zone, across midnight and unusual offsets', () => {
	const time = Date.UTC(2026, 9, 18, 14, 23, 45)
	expect(zonedWallTime(time, 'America/Sao_Paulo')).toEqual({ year: 2026, month: 10, day: 18, hour: 11, minute: 23, second: 45 })
	expect(zonedWallTime(time, 'UTC')).toEqual({ year: 2026, month: 10, day: 18, hour: 14, minute: 23, second: 45 })
	expect(zonedWallTime(time, 'Asia/Kathmandu')).toEqual({ year: 2026, month: 10, day: 18, hour: 20, minute: 8, second: 45 })
	// UTC+14 is already the next day.
	expect(zonedWallTime(time, 'Pacific/Kiritimati')).toEqual({ year: 2026, month: 10, day: 19, hour: 4, minute: 23, second: 45 })
	expect(wallTimeToInstant({ year: 2026, month: 10, day: 18, hour: 11, minute: 23, second: 45 }, 'America/Sao_Paulo')).toEqual({ kind: 'exact', time })
	expect(wallTimeToInstant({ year: 2026, month: 10, day: 19, hour: 4, minute: 23, second: 45 }, 'Pacific/Kiritimati')).toEqual({ kind: 'exact', time })
})

test('wall times the clocks repeat or skip are named, never moved', () => {
	// Summer and winter offsets of Berlin.
	expect(wallTimeToInstant({ year: 2025, month: 7, day: 1, hour: 12, minute: 0, second: 0 }, 'Europe/Berlin')).toEqual({ kind: 'exact', time: Date.UTC(2025, 6, 1, 10) })
	expect(wallTimeToInstant({ year: 2025, month: 1, day: 1, hour: 12, minute: 0, second: 0 }, 'Europe/Berlin')).toEqual({ kind: 'exact', time: Date.UTC(2025, 0, 1, 11) })
	// 02:30 does not exist on 2025-03-30 in Berlin.
	expect(wallTimeToInstant({ year: 2025, month: 3, day: 30, hour: 2, minute: 30, second: 0 }, 'Europe/Berlin')).toEqual({ kind: 'nonexistent' })
	// 02:30 happens twice on 2025-10-26 in Berlin: first in CEST, then in CET.
	expect(wallTimeToInstant({ year: 2025, month: 10, day: 26, hour: 2, minute: 30, second: 0 }, 'Europe/Berlin')).toEqual({ kind: 'ambiguous', earlier: Date.UTC(2025, 9, 26, 0, 30), later: Date.UTC(2025, 9, 26, 1, 30) })
	// 01:30 happens twice on 2025-11-02 in New York.
	expect(wallTimeToInstant({ year: 2025, month: 11, day: 2, hour: 1, minute: 30, second: 0 }, 'America/New_York')).toEqual({ kind: 'ambiguous', earlier: Date.UTC(2025, 10, 2, 5, 30), later: Date.UTC(2025, 10, 2, 6, 30) })
	// São Paulo had daylight saving time until 2019: midnight of 2018-11-04 was skipped.
	expect(wallTimeToInstant({ year: 2018, month: 11, day: 4, hour: 0, minute: 30, second: 0 }, 'America/Sao_Paulo')).toEqual({ kind: 'nonexistent' })
})

test('the solar difference of a zone is its offset less the longitude in hours, outside daylight saving time', () => {
	const july = Date.UTC(2026, 6, 1)
	expect(zoneSolarDifference('America/Sao_Paulo', -45, july)).toBeCloseTo(0, 9)
	expect(zoneSolarDifference('UTC', -46.6, july)).toBeCloseTo(46.6 / 15, 9)
	expect(zoneSolarDifference('Asia/Tokyo', -46.6, july)).toBeCloseTo(9 + 46.6 / 15, 9)
	expect(zoneSolarDifference('Europe/Madrid', -8, july)).toBeCloseTo(1 + 8 / 15, 9)
	expect(zoneSolarDifference('Europe/Madrid', -8, Date.UTC(2026, 0, 1))).toBeCloseTo(1 + 8 / 15, 9)
})

test('a wall time before the Common Era or in the first century keeps its astronomical year both ways', () => {
	for (const year of [-500, 0, 1, 50]) {
		const time = new Date(Date.UTC(2000, 5, 15, 12, 30, 15)).setUTCFullYear(year)
		const wall = zonedWallTime(time, 'UTC')
		expect(wall).toEqual({ year, month: 6, day: 15, hour: 12, minute: 30, second: 15 })
		expect(wallTimeAsUtc(wall)).toBe(time)
		expect(wallTimeToInstant(wall, 'UTC')).toEqual({ kind: 'exact', time })
	}
})
