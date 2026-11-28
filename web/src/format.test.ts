import { describe, expect, test } from 'bun:test'
import { arcmin, arcsec, deg, hour } from 'nebulosa/src/math/units/angle'
import {
	dateTimeFormat,
	formatAge,
	formatTimeUntil,
	formatCivilDate,
	formatAngularSize,
	formatCount,
	formatSampleValue,
	formatArcmin,
	formatArcsec,
	formatByteSize,
	formatClockDuration,
	formatClockTime,
	formatHours,
	formatCivilMonth,
	formatDate,
	formatMonthDay,
	formatDateTime,
	formatDegrees,
	formatDuration,
	formatElevation,
	formatExposureTime,
	formatFixed,
	formatFocalRatio,
	formatGeographic,
	formatHourAngle,
	formatPercent,
	formatKilometers,
	formatLocalTime,
	formatLongDuration,
	formatLongDateTime,
	formatMillimeters,
	formatPixelLength,
	formatPixelPosition,
	formatPixelSize,
	formatSigned,
	formatSignedClockDuration,
	formatSignedAngle,
	formatSignedDegrees,
	formatFullTurn,
	formatSignedArcmin,
	formatSignificant,
	formatSentence,
	formatList,
	formatSpan,
	formatSpeed,
	formatTemperature,
	formatZonedDateTime,
	MISSING,
	setActiveSiteZone,
} from './format'

describe('numbers', () => {
	test('fixed decimals never show a negative zero nor an absent or non-finite number', () => {
		expect(formatFixed(1.005, 1)).toBe('1.0')
		expect(formatFixed(-0.04, 1)).toBe('0.0')
		expect(formatFixed(-0.06, 1)).toBe('-0.1')
		expect(formatFixed(Number.NaN, 2)).toBe(MISSING)
		expect(formatFixed(Number.POSITIVE_INFINITY, 2)).toBe(MISSING)
		expect(formatFixed(undefined, 2)).toBe(MISSING)
	})

	test('signed differences carry their sign, except a rounded zero', () => {
		expect(formatSigned(1.24, 1)).toBe('+1.2')
		expect(formatSigned(-1.24, 1)).toBe('−1.2')
		expect(formatSigned(-0.04, 1)).toBe('0.0')
		expect(formatSigned(0, 1)).toBe('0.0')
		expect(formatSigned(Number.NaN, 1)).toBe(MISSING)
	})

	test('percentages of a fraction', () => {
		expect(formatPercent(0.57)).toBe('57%')
		expect(formatPercent(0.9994, 1)).toBe('99.9%')
		expect(formatPercent(-0.0001)).toBe('0%')
		expect(formatPercent(Number.NaN)).toBe(MISSING)
	})

	test('wide-range measurements keep four significant digits', () => {
		expect(formatSignificant(1234.56)).toBe('1235')
		expect(formatSignificant(36984.4)).toBe('36980')
		expect(formatSignificant(-99996)).toBe('-1.000e+5')
		expect(formatSignificant(0.123456)).toBe('0.1235')
		expect(formatSignificant(123456)).toBe('1.235e+5')
		expect(formatSignificant(0.001234)).toBe('1.234e-3')
		expect(formatSignificant(0)).toBe('0.000')
		expect(formatSignificant(Number.NaN)).toBe(MISSING)
	})
})

describe('angles', () => {
	test('degrees, arcminutes, and arcseconds', () => {
		expect(formatDegrees(deg(265.357))).toBe('265.36°')
		expect(formatDegrees(deg(12.34), 1)).toBe('12.3°')
		expect(formatDegrees(deg(-0.001))).toBe('0.00°')
		expect(formatDegrees(Number.NaN)).toBe(MISSING)
		expect(formatArcmin(arcmin(12.34))).toBe('12.3′')
		expect(formatArcsec(arcsec(4.56))).toBe('4.6″')
		expect(formatArcsec(arcsec(4.567), 2)).toBe('4.57″')
		expect(formatArcsec(undefined)).toBe(MISSING)
		expect(formatArcsec(null)).toBe(MISSING)
	})

	test('geographic positions with their hemispheres', () => {
		expect(formatGeographic(-23.5505, -46.6333)).toBe('23.5505° S, 46.6333° W')
		expect(formatGeographic(48.86, 2.35)).toBe('48.8600° N, 2.3500° E')
		expect(formatGeographic(-0.00001, -0.00001)).toBe('0.0000° N, 0.0000° E')
		expect(formatGeographic(9.623, -20.081, 2)).toBe('9.62° N, 20.08° W')
		expect(formatGeographic(Number.NaN, 0)).toBe(MISSING)
	})

	test('signed arcminutes', () => {
		expect(formatSignedArcmin(arcmin(2.04))).toBe('+2.0′')
		expect(formatSignedArcmin(arcmin(-2.04))).toBe('−2.0′')
		expect(formatSignedArcmin(arcmin(-0.04))).toBe('0.0′')
	})

	test('lists in English', () => {
		expect(formatList(['L'])).toBe('L')
		expect(formatList(['L', 'R'])).toBe('L and R')
		expect(formatList(['L', 'R', 'G'])).toBe('L, R, and G')
	})

	test('messages as sentences', () => {
		expect(formatSentence('plate solving failed')).toBe('Plate solving failed.')
		expect(formatSentence('No star found!')).toBe('No star found!')
		expect(formatSentence('Done.')).toBe('Done.')
	})

	test('signed degrees', () => {
		expect(formatSignedDegrees(deg(26.714), 2)).toBe('+26.71°')
		expect(formatSignedDegrees(deg(-6.111), 3)).toBe('−6.111°')
		expect(formatSignedDegrees(deg(-0.0004), 3)).toBe('0.000°')
		expect(formatSignedDegrees(Number.NaN)).toBe(MISSING)
	})

	test('angles on a full turn wrap after rounding', () => {
		expect(formatFullTurn(deg(359.96), 1)).toBe('0.0°')
		expect(formatFullTurn(deg(359.94), 1)).toBe('359.9°')
		expect(formatFullTurn(deg(-90), 0)).toBe('270°')
		expect(formatFullTurn(deg(725), 0)).toBe('5°')
		expect(formatFullTurn(Number.POSITIVE_INFINITY)).toBe(MISSING)
	})

	test('angular sizes use the unit that suits them, chosen after rounding', () => {
		expect(formatAngularSize(arcsec(12.345))).toBe('12.35″')
		expect(formatAngularSize(arcsec(754))).toBe('12.57′')
		expect(formatAngularSize(deg(1.2346))).toBe('1.235°')
		expect(formatAngularSize(arcsec(59.999))).toBe('1.00′')
		expect(formatAngularSize(arcmin(59.9999))).toBe('1.000°')
		expect(formatAngularSize(Number.NaN)).toBe(MISSING)
	})

	test('signed angular offsets carry their sign, except a rounded zero', () => {
		expect(formatSignedAngle(-arcsec(3))).toBe('−3.00″')
		expect(formatSignedAngle(arcmin(2))).toBe('+2.00′')
		expect(formatSignedAngle(0)).toBe('0.00″')
		expect(formatSignedAngle(-arcsec(0.001))).toBe('0.00″')
		expect(formatSignedAngle(Number.NaN)).toBe(MISSING)
	})

	test('hour angles keep their sign, positive west, and never wrap to 24 h', () => {
		expect(formatHourAngle(hour(-1))).toBe('−01:00:00')
		expect(formatHourAngle(hour(1.5))).toBe('+01:30:00')
		expect(formatHourAngle(hour(-11.999))).toBe('−11:59:56')
		expect(formatHourAngle(-hour(0.00001))).toBe('+00:00:00')
		expect(formatHourAngle(hour(-0.5), 3)).toBe('−00:30:00.000')
		expect(formatHourAngle(Number.NaN)).toBe(MISSING)
	})
})

describe('measurements', () => {
	test('temperatures in °C with one decimal', () => {
		expect(formatTemperature(-10.24)).toBe('-10.2 °C')
		expect(formatTemperature(-0.02)).toBe('0.0 °C')
		expect(formatTemperature(Number.NaN)).toBe(MISSING)
	})

	test('elevations in whole meters', () => {
		expect(formatElevation(759.6)).toBe('760 m')
		expect(formatElevation(-28.2)).toBe('-28 m')
		expect(formatElevation(-0.3)).toBe('0 m')
		expect(formatElevation(Number.NaN)).toBe(MISSING)
	})

	test('byte sizes in binary units', () => {
		expect(formatByteSize(512)).toBe('512 B')
		expect(formatByteSize(3.4 * 1024 ** 2)).toBe('3.4 MiB')
		expect(formatByteSize(120 * 1024 ** 3)).toBe('120 GiB')
		expect(formatByteSize(Number.NaN)).toBe(MISSING)
	})

	test('pixel sizes as data sheets give them', () => {
		expect(formatPixelSize(3.76)).toBe('3.76 µm')
		expect(formatPixelSize(3.8)).toBe('3.8 µm')
		expect(formatPixelSize(2.9000000001)).toBe('2.9 µm')
		expect(formatPixelSize(5.996)).toBe('6 µm')
		expect(formatPixelSize(undefined)).toBe(MISSING)
		expect(formatPixelSize(Number.NaN)).toBe(MISSING)
	})

	test('optical lengths and focal ratios as optics are marked', () => {
		expect(formatMillimeters(400)).toBe('400 mm')
		expect(formatMillimeters(162.5)).toBe('162.5 mm')
		expect(formatMillimeters(418.66)).toBe('418.7 mm')
		expect(formatMillimeters(undefined)).toBe(MISSING)
		expect(formatFocalRatio(5.6)).toBe('f/5.6')
		expect(formatFocalRatio(7)).toBe('f/7')
		expect(formatFocalRatio(4.96)).toBe('f/5')
		expect(formatFocalRatio(Number.POSITIVE_INFINITY)).toBe(MISSING)
	})

	test('speeds in km/s with the decimals of their source', () => {
		expect(formatSpeed(7.66, 3)).toBe('7.660 km/s')
		expect(formatSpeed(-0.4213, 2)).toBe('-0.42 km/s')
		expect(formatSpeed(-0.0004, 3)).toBe('0.000 km/s')
		expect(formatSpeed(undefined, 1)).toBe(MISSING)
		expect(formatSpeed(Number.NaN, 1)).toBe(MISSING)
	})

	test('pixel lengths with their sky size when the scale is known', () => {
		expect(formatPixelLength(2.314)).toBe('2.31 px')
		expect(formatPixelLength(2.314, 1.5)).toBe('2.31 px (3.47″)')
		expect(formatPixelLength(undefined, 1.5)).toBe(MISSING)
	})
})

describe('time', () => {
	test('durations', () => {
		expect(formatDuration(2.5)).toBe('2.50 s')
		expect(formatDuration(42)).toBe('42.0 s')
		expect(formatDuration(245)).toBe('4 min 05 s')
		expect(formatDuration(36000)).toBe('10 h 00 min')
		expect(formatDuration(3 * 3600 + 7 * 60 + 20)).toBe('3 h 07 min')
		expect(formatDuration(Number.POSITIVE_INFINITY)).toBe(MISSING)
	})

	test('exposure times as set, without float noise', () => {
		expect(formatExposureTime(0.0001)).toBe('0.0001 s')
		expect(formatExposureTime(300)).toBe('300 s')
		expect(formatExposureTime(0.1 + 0.2)).toBe('0.3 s')
		expect(formatExposureTime(1_234_567 / 1_000_000)).toBe('1.23457 s')
		expect(formatExposureTime(Number.NaN)).toBe(MISSING)
	})

	test('running clocks', () => {
		expect(formatClockDuration(65)).toBe('01:05')
		expect(formatClockDuration(65.9)).toBe('01:05')
		expect(formatClockDuration(3725)).toBe('01:02:05')
		expect(formatClockDuration(-10)).toBe('00:00')
	})

	test('signed running clocks keep the sign of the time and none at zero', () => {
		expect(formatSignedClockDuration(65.9)).toBe('+01:05')
		expect(formatSignedClockDuration(-565)).toBe('−09:25')
		expect(formatSignedClockDuration(-3725)).toBe('−01:02:05')
		expect(formatSignedClockDuration(-0.4)).toBe('00:00')
		expect(formatSignedClockDuration(0)).toBe('00:00')
		expect(formatSignedClockDuration(Number.NaN)).toBe(MISSING)
	})
})

describe('positions, distances, and instants', () => {
	test('a position in an image keeps its decimals and never shows a non-finite coordinate', () => {
		expect(formatPixelPosition(1203.44, 88)).toBe('1203.4, 88.0 px')
		expect(formatPixelPosition(12.345, -0.001, 2)).toBe('12.35, 0.00 px')
		expect(formatPixelPosition(Number.NaN, 4)).toBe(MISSING)
	})

	test('kilometers take thousands separators and never a negative zero', () => {
		expect(formatKilometers(384_399.6)).toBe('384,400 km')
		expect(formatKilometers(12.46, 1)).toBe('12.5 km')
		expect(formatKilometers(-0.2)).toBe('0 km')
		expect(formatKilometers(Number.POSITIVE_INFINITY)).toBe(MISSING)
	})

	test('a civil date reads like the date of a long date and time, whatever the browser zone', () => {
		expect(formatCivilDate('2026-11-05')).toBe('Nov 05, 2026')
		expect(formatCivilDate('2027-01-31')).toBe('Jan 31, 2027')
	})

	test('an instant in a zone names the zone unless it is the active site zone', () => {
		const time = Date.UTC(2026, 10, 5, 14, 23, 5, 900)
		expect(formatZonedDateTime(time, 'UTC')).toBe('2026-11-05 14:23:05 UTC')
		expect(formatZonedDateTime(time, 'America/Sao_Paulo', false)).toBe('2026-11-05 11:23 GMT-3')
		expect(formatZonedDateTime(Number.NaN, 'UTC')).toBe(MISSING)

		try {
			setActiveSiteZone('America/Sao_Paulo')
			expect(formatZonedDateTime(time, 'America/Sao_Paulo')).toBe('2026-11-05 11:23:05')
			expect(formatZonedDateTime(time, 'UTC')).toBe('2026-11-05 14:23:05 UTC')
			expect(formatLocalTime(time, 'America/Sao_Paulo')).toBe('11:23:05')
			expect(formatLocalTime(time + 86_400_000, 'America/Sao_Paulo', time)).toBe('Nov 6, 11:23:05')
			expect(formatLongDateTime(time, 'America/Sao_Paulo')).toBe('Nov 05, 2026, 11:23:05')
			expect(formatClockTime(time, 'America/Sao_Paulo', { named: true })).toBe('11:23')
			expect(formatClockTime(time, 'Asia/Tokyo', { named: true })).toBe('23:23 GMT+9')
		} finally {
			setActiveSiteZone(undefined)
		}
	})

	test('an instant in a zone is written as an ISO date and a 24-hour time, across a daylight change', () => {
		const time = Date.UTC(2029, 3, 13, 21, 45, 3)
		expect(formatDateTime(time, 'UTC')).toBe('2029-04-13 21:45:03')
		expect(formatDateTime(time, 'America/Sao_Paulo')).toBe('2029-04-13 18:45:03')
		expect(formatDateTime(time, 'Asia/Kathmandu', false)).toBe('2029-04-14 03:30')
		expect(formatDateTime(Date.UTC(2026, 2, 8, 6, 30), 'America/New_York')).toBe('2026-03-08 01:30:00')
		expect(formatDateTime(Date.UTC(2026, 2, 8, 7, 30), 'America/New_York')).toBe('2026-03-08 03:30:00')
		expect(formatDate(time, 'Asia/Kathmandu')).toBe('2029-04-14')
		expect(formatDateTime(Number.NaN, 'UTC')).toBe(MISSING)
		expect(formatDate(Number.NaN, 'UTC')).toBe(MISSING)
	})

	test('a year outside four digits of the Common Era is written in astronomical numbering, as the server writes it', () => {
		const at = (year: number, hour: number = 6) => new Date(Date.UTC(2000, 2, 4, hour)).setUTCFullYear(year)
		expect(formatDate(at(-13200), 'UTC')).toBe('-13200-03-04')
		expect(formatDateTime(at(-500), 'UTC')).toBe('-0500-03-04 06:00:00')
		expect(formatDateTime(at(0), 'UTC', false)).toBe('0000-03-04 06:00')
		expect(formatDate(at(1), 'UTC')).toBe('0001-03-04')
		expect(formatDate(at(500), 'UTC')).toBe('0500-03-04')
		expect(formatDate(at(17191), 'UTC')).toBe('17191-03-04')
		expect(formatDate(at(2026), 'UTC')).toBe('2026-03-04')
		// The year of the zone's date, not of UTC's: 1 BC ends in Tokyo while it is still its last evening in UTC.
		expect(formatDate(new Date(Date.UTC(2000, 11, 31, 20)).setUTCFullYear(0), 'Asia/Tokyo')).toBe('0001-01-01')
		expect(formatLongDateTime(at(-500), 'UTC')).toBe('Mar 04, -500, 06:00:00 UTC')
		expect(formatLongDateTime(at(0), 'UTC')).toBe('Mar 04, 0, 06:00:00 UTC')
		expect(formatCivilDate('-0500-03-04')).toBe('Mar 04, -500')
		expect(formatCivilDate('0050-03-04')).toBe('Mar 04, 50')
		expect(formatCivilDate('not a date')).toBe(MISSING)
		expect(formatMonthDay(at(-500), 'UTC')).toBe('03-04')
		expect(formatMonthDay(at(17191), 'UTC')).toBe('03-04')
		expect(formatMonthDay(Number.NaN, 'UTC')).toBe(MISSING)
		expect(formatCivilMonth('2026-12')).toBe('December 2026')
		expect(formatCivilMonth('-0500-03')).toBe('March -500')
		expect(formatCivilMonth('0050-03')).toBe('March 50')
		expect(formatCivilMonth('not a month')).toBe(MISSING)
	})

	test('a span reads its two times of day in the zone, and a length its hours and minutes', () => {
		expect(formatSpan(Date.UTC(2026, 9, 31, 23, 10), Date.UTC(2026, 10, 1, 6, 45), 'America/Sao_Paulo')).toBe('20:10–03:45')
		expect(formatSpan(Date.UTC(2026, 9, 31, 23, 10), Number.NaN, 'UTC')).toBe(`23:10–${MISSING}`)
		expect(formatHours(19_200_000)).toBe('5 h 20 min')
		expect(formatHours(2_700_000)).toBe('0 h 45 min')
		expect(formatHours(29_000)).toBe('0 h 00 min')
		expect(formatHours(Number.NaN)).toBe(MISSING)
		expect(formatLongDuration(3 * 3600 + 16 * 60 + 5.4)).toBe('3 h 16 min 05 s')
		expect(formatLongDuration(59.6)).toBe('0 h 01 min 00 s')
		expect(formatLongDuration(Number.NaN)).toBe(MISSING)
	})

	test('a time of day follows the zone, and the zone name tells apart a repeated hour', () => {
		expect(formatClockTime(Date.UTC(2026, 9, 31, 23, 5, 7), 'America/Sao_Paulo')).toBe('20:05')
		expect(formatClockTime(Date.UTC(2026, 9, 31, 23, 5, 7), 'America/Sao_Paulo', { seconds: true })).toBe('20:05:07')
		expect(formatClockTime(Date.UTC(2026, 9, 31, 18, 20), 'Asia/Kathmandu')).toBe('00:05')
		expect(formatClockTime(Date.UTC(2026, 9, 31, 23, 5), 'America/Sao_Paulo', { named: true })).toBe('20:05 GMT-3')
		const zone = 'America/New_York'
		expect(formatClockTime(Date.UTC(2026, 10, 1, 5, 30), zone)).toBe(formatClockTime(Date.UTC(2026, 10, 1, 6, 30), zone))
		expect(formatClockTime(Date.UTC(2026, 10, 1, 5, 30), zone, { named: true })).not.toBe(formatClockTime(Date.UTC(2026, 10, 1, 6, 30), zone, { named: true }))
		expect(formatClockTime(Number.NaN, 'UTC')).toBe(MISSING)
	})

	test('a local time names its zone and shows its date on another day than the reference', () => {
		const time = Date.UTC(2026, 9, 18, 14, 23, 5)
		expect(formatLocalTime(time, 'America/Sao_Paulo')).toBe('11:23:05 GMT-3')
		expect(formatLocalTime(time, 'UTC')).toBe('14:23:05 UTC')
		expect(formatLocalTime(time + 86_400_000, 'UTC', time)).toBe('Oct 19, 14:23:05 UTC')
		// 23:00 UTC is already the next day in Tokyo.
		expect(formatLocalTime(Date.UTC(2026, 9, 18, 23), 'Asia/Tokyo', time)).toBe('Oct 19, 08:00:00 GMT+9')
		expect(formatLocalTime(Number.NaN, 'UTC')).toBe(MISSING)
		expect(formatLocalTime(time, 'America/Sao_Paulo', undefined, false)).toBe('11:23 GMT-3')
		expect(formatLocalTime(time, 'UTC', undefined, false)).toBe('14:23 UTC')
	})

	test('a long date and time names its zone, which follows daylight saving time', () => {
		const time = Date.UTC(1997, 8, 16, 18, 47, 11)
		expect(formatLongDateTime(time, 'UTC')).toBe('Sep 16, 1997, 18:47:11 UTC')
		// The same instant is the next day in Tokyo.
		expect(formatLongDateTime(time, 'Asia/Tokyo')).toBe('Sep 17, 1997, 03:47:11 GMT+9')
		expect(formatLongDateTime(Date.UTC(2025, 2, 14, 6, 58, 43), 'America/New_York')).toBe('Mar 14, 2025, 02:58:43 EDT')
		expect(formatLongDateTime(Date.UTC(2025, 0, 14, 6, 58, 43), 'America/New_York')).toBe('Jan 14, 2025, 01:58:43 EST')
		expect(formatLongDateTime(Number.NaN, 'UTC')).toBe(MISSING)
	})

	test('formatters are shared by locale and options', () => {
		expect(dateTimeFormat({ timeZone: 'UTC', hour: '2-digit' })).toBe(dateTimeFormat({ timeZone: 'UTC', hour: '2-digit', minute: undefined }))
		expect(dateTimeFormat({ timeZone: 'UTC' }, 'sv-SE')).not.toBe(dateTimeFormat({ timeZone: 'UTC' }))
	})
})

test('formats sample values and counts', () => {
	expect(formatSampleValue(1019.98634)).toBe('1019.99')
	expect(formatSampleValue(65535)).toBe('65535')
	expect(formatSampleValue(0.0123456)).toBe('0.0123456')
	expect(formatSampleValue(-2.5)).toBe('−2.5')
	expect(formatSampleValue(1.2345e-5)).toBe('1.234e-5')
	expect(formatSampleValue(Number.NaN)).toBe('NaN')
	expect(formatSampleValue(Number.POSITIVE_INFINITY)).toBe('+∞')
	expect(formatSampleValue(Number.NEGATIVE_INFINITY)).toBe('−∞')
	expect(formatCount(1048576)).toBe('1,048,576')
	expect(formatCount(Number.NaN)).toBe('—')
})

test('formats the age of an instant', () => {
	expect(formatAge(0, 59_000)).toBe('now')
	expect(formatAge(0, 5 * 60_000)).toBe('5 min ago')
	expect(formatAge(0, 3 * 3_600_000)).toBe('3 h ago')
	expect(formatAge(0, 50 * 3_600_000)).toBe('2 d ago')
})

test('format the time until an instant', () => {
	expect(formatTimeUntil(29_000, 0)).toBe('now')
	expect(formatTimeUntil(45 * 60_000, 0)).toBe('in 45 min')
	expect(formatTimeUntil(125 * 60_000, 0)).toBe('in 2 h 05 min')
	expect(formatTimeUntil(0, 45 * 60_000)).toBe('45 min ago')
	expect(formatTimeUntil(Number.NaN, 0)).toBe('—')
})
