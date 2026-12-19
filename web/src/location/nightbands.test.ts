import { expect, test } from 'bun:test'
import type { AstroWeatherNight, SequencerNightWindows } from 'api'
import { skyBands } from '../tools/astroweather/astroweather'
import { nightBands } from './nightbands'

const HOUR = 3_600_000
const SUNSET = Date.UTC(2026, 9, 31, 21)
const SUNRISE = Date.UTC(2026, 10, 1, 8)
const DISPLAY = { start: SUNSET - HOUR, end: SUNRISE + HOUR }
const DARKNESS = [{ start: Date.UTC(2026, 9, 31, 23), end: Date.UTC(2026, 10, 1, 6) }]

test('the night is split by how dark it is, end to end', () => {
	const bands = nightBands({ display: DISPLAY, sunset: SUNSET, sunrise: SUNRISE, darkness: DARKNESS })

	expect(bands).toEqual([
		{ start: DISPLAY.start, end: SUNSET, band: 'day' },
		{ start: SUNSET, end: DARKNESS[0].start, band: 'twilight' },
		{ start: DARKNESS[0].start, end: DARKNESS[0].end, band: 'dark' },
		{ start: DARKNESS[0].end, end: SUNRISE, band: 'twilight' },
		{ start: SUNRISE, end: DISPLAY.end, band: 'day' },
	])
})

test('a night dark twice is split at every crossing of −18°', () => {
	const darkness = [
		{ start: SUNSET + HOUR, end: SUNSET + 2 * HOUR },
		{ start: SUNSET + 3 * HOUR, end: SUNSET + 4 * HOUR },
	]
	expect(nightBands({ display: DISPLAY, sunset: SUNSET, sunrise: SUNRISE, darkness }).map((band) => band.band)).toEqual(['day', 'twilight', 'dark', 'twilight', 'dark', 'twilight', 'day'])
})

test('polar nights and days invent no crossing; a night without the daylight flag is twilight', () => {
	expect(nightBands({ display: DISPLAY, darkness: [DISPLAY] }).map((band) => band.band)).toEqual(['dark'])
	expect(nightBands({ display: DISPLAY, darkness: [], continuousDaylight: true }).map((band) => band.band)).toEqual(['day'])
	expect(nightBands({ display: DISPLAY, darkness: [] }).map((band) => band.band)).toEqual(['twilight'])
})

test('the Astro Weather night and the Sequencer windows of the same night give the same bands', () => {
	const night = { sun: { sunset: SUNSET, sunrise: SUNRISE, daylight: 'normal', darkness: DARKNESS }, display: DISPLAY } as unknown as AstroWeatherNight
	const windows = { night: '2026-10-31', start: 0, end: 0, display: DISPLAY, sunset: SUNSET, sunrise: SUNRISE, darkness: DARKNESS, overhead: 0, targets: [] } satisfies SequencerNightWindows

	expect(nightBands(windows)).toEqual(skyBands(night))
})
