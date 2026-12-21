import { expect, test } from 'bun:test'
import { forecastLine } from './forecast'

// 23:41 UTC on a night.
const AT = Date.UTC(2026, 11, 19, 23, 41)

test('each event of the forecast is one line with the frames before it and its estimated instant', () => {
	expect(forecastLine({ kind: 'dither', frames: 2, at: AT, every: 3 }, 'UTC')).toEqual({ label: 'Dither', detail: 'after 2 frames (every 3)', time: '≈ 23:41' })
	expect(forecastLine({ kind: 'autoFocus', trigger: 'frames', frames: 1, at: AT, every: 30 }, 'UTC')).toEqual({ label: 'Auto Focus', detail: 'after 1 frame (every 30 frames)', time: '≈ 23:41' })
	expect(forecastLine({ kind: 'autoFocus', trigger: 'firstUse', frames: 0, at: AT }, 'UTC').detail).toBe('next frame, first use of the filter')
	expect(forecastLine({ kind: 'flip', due: false, at: AT, limitAt: AT + 3_600_000 }, 'UTC')).toEqual({ label: 'Meridian flip', detail: 'window opens, limit 00:41', time: '23:41' })
	expect(forecastLine({ kind: 'targetChange', at: AT, reason: 'windowEnds', from: { targetId: 'a', name: 'M 101' }, to: { targetId: 'b', name: 'NGC 6888' } }, 'UTC')).toEqual({ label: 'Target change', detail: 'M 101 → NGC 6888, window ends', time: '≈ 23:41' })
	expect(forecastLine({ kind: 'targetChange', at: AT, reason: 'complete', from: { targetId: 'a', name: 'M 101' } }, 'UTC').label).toBe('Last target ends')
	expect(forecastLine({ kind: 'nightEnd', at: AT }, 'UTC').time).toBe('23:41')
})

test('an Auto Focus after a change of the temperature is a condition, without an instant', () => {
	expect(forecastLine({ kind: 'autoFocus', trigger: 'temperature', delta: 1, change: 0.4 }, 'UTC')).toEqual({ label: 'Auto Focus', detail: 'when the temperature changes 1.0 °C (now 0.4 °C)' })
	expect(forecastLine({ kind: 'autoFocus', trigger: 'temperature', delta: 1 }, 'UTC').detail).toBe('when the temperature changes 1.0 °C')
	expect(forecastLine({ kind: 'autoFocus', trigger: 'hfd', percent: 15, over: 5 }, 'UTC')).toEqual({ label: 'Auto Focus', detail: 'when the HFD rises 15 %, measuring its first 5 frames' })
	expect(forecastLine({ kind: 'autoFocus', trigger: 'hfd', percent: 15, over: 5, baseline: 2.4 }, 'UTC').detail).toBe('when the HFD rises 15 % above 2.40 px')
	expect(forecastLine({ kind: 'autoFocus', trigger: 'hfd', percent: 15, over: 5, baseline: 2.4, current: 2.61 }, 'UTC').detail).toBe('when the HFD rises 15 % above 2.40 px (now 2.61 px)')
})
