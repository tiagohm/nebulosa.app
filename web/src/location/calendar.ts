import { formatDate } from '../format'

// Civil dates and months of the calendar, written YYYY-MM-DD and YYYY-MM with the year in astronomical numbering ("-0500",
// "0050", "2026"), and the Monday-first grid of a month: shared by the month views of the tools and by the evening dates
// that name their nights. A civil date belongs to no zone; its instant here is its 00:00 UTC, built with setUTCFullYear so
// the years 0 to 99 stay themselves, which Date.UTC would read as 1900 to 1999.

// Matches a civil date, YYYY-MM-DD, the year maybe signed and of any length.
const CIVIL_DATE_REGEX = /^(-?\d+)-(\d+)-(\d+)$/

// Matches a civil month, YYYY-MM, the year maybe signed and of any length.
const CIVIL_MONTH_REGEX = /^(-?\d+)-(\d+)$/

// Milliseconds per day.
const DAY_MS = 86_400_000

// Returns the instant (Unix milliseconds) of 00:00 UTC of a civil date, YYYY-MM-DD; NaN when it is not such a date.
export function civilDateTime(date: string): number {
	const match = CIVIL_DATE_REGEX.exec(date)
	return match ? new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : Number.NaN
}

// Returns the civil date, YYYY-MM-DD, `days` days after another (before it when negative).
export function addCivilDays(date: string, days: number): string {
	return formatDate(civilDateTime(date) + days * DAY_MS, 'UTC')
}

// Returns the whole days from one civil date to another, negative when the second comes first.
export function civilDaysBetween(from: string, to: string): number {
	return Math.round((civilDateTime(to) - civilDateTime(from)) / DAY_MS)
}

// Returns the civil month, YYYY-MM, of an instant (Unix milliseconds) in an IANA time zone.
export function monthOf(time: number, timeZone: string): string {
	return formatDate(time, timeZone).slice(0, -3)
}

// Returns the civil month, YYYY-MM, `delta` months after another (before it when negative).
export function shiftMonth(month: string, delta: number): string {
	const match = CIVIL_MONTH_REGEX.exec(month)
	if (!match) return month
	return monthOf(new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1 + delta, 1), 'UTC')
}

// A day of the grid of a month.
export interface MonthGridDay {
	// Civil date, YYYY-MM-DD.
	readonly date: string
	// 00:00 UTC of the date, Unix milliseconds.
	readonly time: number
	// Day of the month, 1-31.
	readonly day: number
	// Whether it belongs to the month, rather than to the weeks around it that complete the grid.
	readonly inMonth: boolean
}

// Returns the weeks of a civil month, YYYY-MM, Monday first, each of seven days: the days of the month, completed by the
// days of the months around it in its first and last weeks; empty when it is not such a month.
export function monthGrid(month: string): MonthGridDay[][] {
	const match = CIVIL_MONTH_REGEX.exec(month)
	if (!match) return []
	const year = Number(match[1])
	const index = Number(match[2]) - 1
	const first = new Date(0).setUTCFullYear(year, index, 1)
	const offset = (new Date(first).getUTCDay() + 6) % 7
	const days = new Date(new Date(0).setUTCFullYear(year, index + 1, 0)).getUTCDate()
	const weeks: MonthGridDay[][] = []

	for (let cell = -offset; cell < days || (cell + offset) % 7 !== 0; cell++) {
		const time = first + cell * DAY_MS
		if ((cell + offset) % 7 === 0) weeks.push([])
		weeks.at(-1)!.push({ date: formatDate(time, 'UTC'), time, day: new Date(time).getUTCDate(), inMonth: cell >= 0 && cell < days })
	}

	return weeks
}
