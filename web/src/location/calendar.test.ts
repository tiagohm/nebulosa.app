import { expect, test } from 'bun:test'
import { addCivilDays, civilDateTime, civilDaysBetween, monthGrid, monthOf, shiftMonth } from './calendar'

test('a civil date keeps a year from 0 to 99, which Date.UTC reads as 1900 to 1999', () => {
	expect(new Date(civilDateTime('0050-03-04')).getUTCFullYear()).toBe(50)
	expect(new Date(civilDateTime('-0500-03-04')).getUTCFullYear()).toBe(-500)
	expect(civilDateTime('2026-11-28')).toBe(Date.UTC(2026, 10, 28))
	expect(civilDateTime('not a date')).toBeNaN()
})

test('civil days are added and counted across months, years, and the year 0', () => {
	expect(addCivilDays('2026-12-31', 1)).toBe('2027-01-01')
	expect(addCivilDays('0000-01-01', -1)).toBe('-0001-12-31')
	expect(civilDaysBetween('2026-11-28', '2026-12-05')).toBe(7)
	expect(civilDaysBetween('2026-12-05', '2026-11-28')).toBe(-7)
})

test('months shift across years and keep astronomical years', () => {
	expect(shiftMonth('2026-12', 1)).toBe('2027-01')
	expect(shiftMonth('2027-01', -1)).toBe('2026-12')
	expect(shiftMonth('0050-01', -1)).toBe('0049-12')
	expect(shiftMonth('-0500-03', 1)).toBe('-0500-04')
	expect(monthOf(Date.UTC(2026, 10, 30, 23), 'Asia/Tokyo')).toBe('2026-12')
})

test('the grid of a month runs Monday first in whole weeks', () => {
	const weeks = monthGrid('2026-12')
	expect(weeks.every((week) => week.length === 7)).toBeTrue()
	expect(weeks[0][0].date).toBe('2026-11-30')
	expect(weeks[0][1]).toMatchObject({ date: '2026-12-01', day: 1, inMonth: true })
	expect(weeks.flat().filter((day) => day.inMonth)).toHaveLength(31)
	expect(weeks.at(-1)!.at(-1)!.date).toBe('2027-01-03')
	expect(
		monthGrid('0050-02')
			.flat()
			.find((day) => day.inMonth)!.date,
	).toBe('0050-02-01')
	expect(monthGrid('nope')).toEqual([])
})
