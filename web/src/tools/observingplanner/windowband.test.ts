import { expect, test } from 'bun:test'
import type { AstroWeatherSunNight, ObservingWindow } from 'api'
import { windowBandOf } from './WindowBand'

const HOUR = 3_600_000
const NIGHT = { display: { start: 0, end: 12 * HOUR }, sun: { sunset: HOUR, sunrise: 11 * HOUR, darkness: [{ start: 2 * HOUR, end: 10 * HOUR }], daylight: 'normal' } } as unknown as AstroWeatherSunNight

function window(start: number, end: number): ObservingWindow {
	return { start: start * HOUR, end: end * HOUR, durationMs: (end - start) * HOUR, bestAt: start * HOUR }
}

test('the band draws the light of the night, the best window, and the longest one, as fractions of the night', () => {
	const layout = windowBandOf(NIGHT, [window(3, 4), window(6, 9)], 3.5 * HOUR)
	expect(layout.bands.map((band) => band.band)).toEqual(['day', 'twilight', 'dark', 'twilight', 'day'])
	expect(layout.best).toEqual({ from: 0.25, to: 4 / 12 })
	expect(layout.longest).toEqual({ from: 0.5, to: 0.75 })
	// A window past the night is clipped to it, and no window draws neither.
	expect(windowBandOf(NIGHT, [window(10, 14)], 11 * HOUR).best).toEqual({ from: 10 / 12, to: 1 })
	expect(windowBandOf(NIGHT, [], 0)).not.toHaveProperty('best')
})
