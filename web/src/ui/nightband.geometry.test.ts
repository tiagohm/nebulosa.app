import { expect, test } from 'bun:test'
import { HOUR_MS, hourStep, hourTicks, insideNight, nightPlacement, nightPosition } from './nightband.geometry'

// A night of the southern spring shown from 17:45 to 06:15 in a zone three hours behind UTC.
const ZONE = 'America/Sao_Paulo'
const DISPLAY = { start: Date.UTC(2026, 9, 31, 20, 45), end: Date.UTC(2026, 10, 1, 9, 15) }
const SPAN = DISPLAY.end - DISPLAY.start

test('an instant stands by its time alone, clamped to the night shown', () => {
	expect(nightPosition(DISPLAY, DISPLAY.start)).toBe(0)
	expect(nightPosition(DISPLAY, DISPLAY.end)).toBe(100)
	expect(nightPosition(DISPLAY, DISPLAY.start + SPAN / 4)).toBe(25)
	expect(nightPosition(DISPLAY, DISPLAY.start - HOUR_MS)).toBe(0)
	expect(nightPosition(DISPLAY, DISPLAY.end + HOUR_MS)).toBe(100)
})

test('a line is drawn only strictly inside the night', () => {
	expect(insideNight(DISPLAY, undefined)).toBeFalse()
	expect(insideNight(DISPLAY, DISPLAY.start)).toBeFalse()
	expect(insideNight(DISPLAY, DISPLAY.end)).toBeFalse()
	expect(insideNight(DISPLAY, DISPLAY.start + 1)).toBeTrue()
})

test('a span is clipped to the night and never thinner than a sliver', () => {
	expect(nightPlacement(DISPLAY, { start: DISPLAY.start + SPAN / 4, end: DISPLAY.start + SPAN / 2 })).toEqual({ left: 25, width: 25 })
	expect(nightPlacement(DISPLAY, { start: DISPLAY.start - HOUR_MS, end: DISPLAY.start + SPAN / 2 })).toEqual({ left: 0, width: 50 })
	expect(nightPlacement(DISPLAY, { start: DISPLAY.start + SPAN / 2, end: DISPLAY.start + SPAN / 2 + 1000 })).toEqual({ left: 50, width: 0.5 })
})

test('the hours are labelled every step that leaves each label its room', () => {
	// 12.5 hours at 30 px a label: every hour from 375 px, every second hour from 187.5 px.
	expect(hourStep(DISPLAY, 0)).toBe(2)
	expect(hourStep(DISPLAY, 800)).toBe(1)
	expect(hourStep(DISPLAY, 375)).toBe(1)
	expect(hourStep(DISPLAY, 374)).toBe(2)
	expect(hourStep(DISPLAY, 150)).toBe(3)
})

test('the ticks are the whole hours of the zone, without those cut at either end', () => {
	// 17:45 to 06:15 local: 18:00 stands 2 % from the start and 06:00 2 % from the end, under the 4 % a label needs.
	expect(hourTicks(DISPLAY, ZONE, 1).map((tick) => tick.label)).toEqual(['19', '20', '21', '22', '23', '00', '01', '02', '03', '04', '05'])
	expect(hourTicks(DISPLAY, ZONE, 2).map((tick) => tick.label)).toEqual(['20', '22', '00', '02', '04'])
	expect(hourTicks(DISPLAY, ZONE, 1)[0].time).toBe(Date.UTC(2026, 9, 31, 22))
})

test('a zone offset by a half hour is labelled on its own whole hours', () => {
	const ticks = hourTicks(DISPLAY, 'Asia/Kolkata', 3)
	expect(ticks.map((tick) => tick.label)).toEqual(['03', '06', '09', '12'])
	expect(ticks[0].time).toBe(Date.UTC(2026, 9, 31, 21, 30))
})
