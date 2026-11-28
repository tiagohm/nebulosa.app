import { formatAngle, normalizeAngle, toArcmin, toArcsec, toDeg } from 'nebulosa/src/math/units/angle'

// Display formats shared by every screen for quantities that are not tied to one feature: fixed and signed numbers,
// percentages, angles in degrees (signed, or on a full turn), arcminutes, and arcseconds, hour angles, geographic positions and elevations, temperatures, lengths in pixels
// with their sky size, pixel sizes, optical lengths and focal ratios, positions in an image, distances in kilometers, speeds, exposure times, guide pulses, durations, elapsed and signed clocks, instants
// in an IANA time zone (named unless it is the active site's, their years in astronomical numbering), civil dates and months, byte sizes, messages as sentences, lists, and measurements of a wide dynamic range. Every Intl.DateTimeFormat of the
// web is built and cached here (`dateTimeFormat`), and every civil time a screen shows is one of the formats below.
// Each takes the value in its computational unit (radians, seconds, °C, pixels, bytes) and returns text only, so a
// value is never rounded before it is used elsewhere. The decimals are a presentation choice, never a claim of
// accuracy; a value that rounds to zero never shows a minus sign, and a value that is not finite is shown as MISSING,
// never as NaN or Infinity. Sky coordinates (right ascension, declination, and sky distances) live in `sky/format.ts`
// and `platesolving/coordinates.ts`, which honour the profile's coordinate format.

// Text of a value that is not available.
export const MISSING = '—'

// No-break space (U+00A0), which joins the parts of a value, such as "HD 172167" or "in 2 h 05 min", so a line never
// breaks inside it; written by code point so it stays visible in the source.
export const NO_BREAK_SPACE = String.fromCodePoint(0xa0)

// Minus sign of signed differences (U+2212), as wide as the plus sign so signed values align.
const MINUS = '−'

// Returns a number with a fixed number of decimals, without the minus sign of a value that rounds to zero ("-0.0"), or
// MISSING when it is absent or not finite.
export function formatFixed(value: number | undefined, digits: number) {
	if (value === undefined || !Number.isFinite(value)) return MISSING
	const text = value.toFixed(digits)
	return text.startsWith('-') && Number(text) === 0 ? text.slice(1) : text
}

// Returns a difference with a fixed number of decimals and its sign: "+1.2", "−0.4", "0.0" when it rounds to zero, or
// MISSING when it is not finite.
export function formatSigned(value: number, digits: number) {
	const text = formatFixed(Math.abs(value), digits)
	if (text === MISSING || Number(text) === 0) return text
	return `${value < 0 ? MINUS : '+'}${text}`
}

// Appends a unit to the text of a value, unless the value is MISSING.
function withUnit(text: string, unit: string) {
	return text === MISSING ? MISSING : `${text}${unit}`
}

// Returns an angle in radians as degrees with `digits` decimals (2 by default): "265.36°".
export function formatDegrees(angle: number, digits: number = 2) {
	return withUnit(formatFixed(toDeg(angle), digits), '°')
}

// Returns a signed angle in radians as degrees with `digits` decimals (2 by default) and its sign, such as a ring opening
// or a sub-Earth latitude: "+26.71°", "−6.11°", "0.00°" when it rounds to zero.
export function formatSignedDegrees(angle: number, digits: number = 2) {
	return withUnit(formatSigned(toDeg(angle), digits), '°')
}

// Returns an angle on a full turn in radians (an azimuth, a longitude, a position angle) as degrees in [0, 360) with
// `digits` decimals (2 by default), wrapped after rounding, or MISSING when it is not finite: "359.95°", "0.0°", never
// "360.0°".
export function formatFullTurn(angle: number, digits: number = 2) {
	const text = formatFixed(toDeg(normalizeAngle(angle)), digits)
	if (text === MISSING) return MISSING
	return `${Number(text) >= 360 ? formatFixed(0, digits) : text}°`
}

// Returns an angle in radians as arcminutes with `digits` decimals (1 by default): "12.3′".
export function formatArcmin(angle: number, digits: number = 1) {
	return withUnit(formatFixed(toArcmin(angle), digits), '′')
}

// Returns a signed angular difference in radians as arcminutes with `digits` decimals (1 by default): "+12.3′", "−0.4′".
export function formatSignedArcmin(angle: number, digits: number = 1) {
	return withUnit(formatSigned(toArcmin(angle), digits), '′')
}

// Returns an angle in radians as arcseconds with `digits` decimals (1 by default), or MISSING when it is absent: "12.3″".
export function formatArcsec(angle: number | undefined | null, digits: number = 1) {
	return angle === undefined || angle === null ? MISSING : withUnit(formatFixed(toArcsec(angle), digits), '″')
}

// Returns an angular size or separation in radians in the unit that suits it: arcseconds below 1′ ("12.34″"),
// arcminutes below 1° ("12.34′"), degrees otherwise ("1.234°"). The unit is chosen after rounding, so 59.999″ reads
// "1.00′" rather than "60.00″".
export function formatAngularSize(angle: number) {
	const arcsec = formatFixed(toArcsec(angle), 2)
	if (arcsec === MISSING) return MISSING
	if (Math.abs(Number(arcsec)) < 60) return `${arcsec}″`
	const arcmin = formatFixed(toArcmin(angle), 2)
	if (Math.abs(Number(arcmin)) < 60) return `${arcmin}′`
	return `${formatFixed(toDeg(angle), 3)}°`
}

// Returns a signed angular offset in radians in the unit that suits its size, with its sign: "+12.34″", "−1.234°", or
// "0.00″" when it rounds to zero.
export function formatSignedAngle(angle: number) {
	const text = formatAngularSize(Math.abs(angle))
	// The size ends with its one-character unit sign (″, ′, or °).
	if (text === MISSING || Number(text.slice(0, -1)) === 0) return text
	return `${angle < 0 ? MINUS : '+'}${text}`
}

const DIGIT_REGEX = /[1-9]/

// Returns a signed hour angle in radians, LAST − RA wrapped to ±12 h and positive west of the meridian, as sidereal hours,
// minutes, and seconds with fractionDigits decimals (0 by default): "+01:02:03", "−00:30:00", "+00:00:00" when it rounds
// to zero, or MISSING when it is not finite.
export function formatHourAngle(angle: number, fractionDigits: number = 0) {
	if (!Number.isFinite(angle)) return MISSING
	const text = formatAngle(Math.abs(angle), { isHour: true, separators: ':', noSign: true, fractionDigits })
	return `${angle < 0 && DIGIT_REGEX.test(text) ? MINUS : '+'}${text}`
}

// Returns a fraction in [0, 1] as a percentage with `digits` decimals (0 by default), with no space before the sign:
// "57%", "99.9%".
export function formatPercent(fraction: number, digits: number = 0) {
	return withUnit(formatFixed(fraction * 100, digits), '%')
}

// Returns a latitude and a longitude in degrees with their hemispheres, east longitudes positive, with `digits` decimals
// (4 by default, about 11 m on the Earth): "23.5505° S, 46.6333° W". A value that rounds to zero takes N or E.
export function formatGeographic(latitude: number, longitude: number, digits: number = 4) {
	const lat = formatFixed(Math.abs(latitude), digits)
	const lon = formatFixed(Math.abs(longitude), digits)
	if (lat === MISSING || lon === MISSING) return MISSING
	return `${lat}° ${latitude < 0 && Number(lat) !== 0 ? 'S' : 'N'}, ${lon}° ${longitude < 0 && Number(lon) !== 0 ? 'W' : 'E'}`
}

// Returns an elevation above sea level in meters, whole: "760 m", "-28 m", or MISSING when it is not finite.
export function formatElevation(meters: number) {
	return withUnit(formatFixed(meters, 0), ' m')
}

// Returns a temperature in °C with one decimal, the resolution drivers report: "-10.2 °C".
export function formatTemperature(celsius: number) {
	return withUnit(formatFixed(celsius, 1), ' °C')
}

// Returns a length in pixels with two decimals, such as a star width or a guide error, followed by its sky size when the
// pixel scale (arcsec/px) is known: "2.31 px", "2.31 px (4.50″)", or MISSING when it is absent.
export function formatPixelLength(pixels: number | undefined, pixelScale?: number) {
	if (pixels === undefined || !Number.isFinite(pixels)) return MISSING
	return pixelScale === undefined ? `${pixels.toFixed(2)} px` : `${pixels.toFixed(2)} px (${formatFixed(pixels * pixelScale, 2)}″)`
}

// Returns a number with at most `digits` decimals and no trailing zeros, the way a configured or catalog value is entered:
// "3.8", "162.5", "400", or MISSING when it is absent or not finite.
function formatTrimmed(value: number | undefined, digits: number) {
	const text = formatFixed(value, digits)
	return text === MISSING ? MISSING : String(Number(text))
}

// Returns the size of a sensor pixel in micrometers with up to two decimals, as data sheets give it: "3.76 µm",
// "3.8 µm", or MISSING when it is absent or not finite.
export function formatPixelSize(micrometers: number | undefined) {
	return withUnit(formatTrimmed(micrometers, 2), ' µm')
}

// Returns a length of optics in millimeters, such as an aperture or a focal length, with up to one decimal: "400 mm",
// "162.5 mm", or MISSING when it is absent or not finite.
export function formatMillimeters(millimeters: number | undefined) {
	return withUnit(formatTrimmed(millimeters, 1), ' mm')
}

// Returns a focal ratio, the focal length over the aperture, with up to one decimal as lenses are marked: "f/5.6",
// "f/7", or MISSING when it is absent or not finite.
export function formatFocalRatio(ratio: number | undefined) {
	const text = formatTrimmed(ratio, 1)
	return text === MISSING ? MISSING : `f/${text}`
}

// Returns a speed in km/s with `digits` decimals, which each feature chooses for what its source resolves: "7.660 km/s",
// "-0.42 km/s" (a range rate is negative while approaching), or MISSING when it is absent or not finite.
export function formatSpeed(kilometersPerSecond: number | undefined, digits: number) {
	return withUnit(formatFixed(kilometersPerSecond, digits), ' km/s')
}

// Returns a duration in seconds: seconds below a minute, two decimals below 10 s ("2.50 s", "42.0 s"), then minutes and
// seconds ("4 min 05 s"), then hours and minutes ("12 h 05 min"), or MISSING when it is not finite.
export function formatDuration(seconds: number) {
	if (!Number.isFinite(seconds)) return MISSING
	if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`
	const total = Math.round(seconds)
	if (total < 3600) return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`
	const minutes = Math.round(seconds / 60)
	return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

// Returns a guide pulse or a DEC backlash in milliseconds, whole, the resolution a pulse is commanded at: "250 ms", or
// MISSING when it is not finite.
export function formatPulse(milliseconds: number) {
	return withUnit(formatFixed(milliseconds, 0), ' ms')
}

// Returns an exposure time set on a camera or recorded with a frame, in seconds, as entered: six significant digits at
// most, so the float noise of a conversion never shows ("0.0001 s", "300 s"), or MISSING when it is not finite.
export function formatExposureTime(seconds: number) {
	return Number.isFinite(seconds) ? `${Number(seconds.toPrecision(6))} s` : MISSING
}

// Returns an elapsed time in seconds as a running clock, minutes and seconds below an hour ("04:05") and hours above
// ("01:02:05"); whole seconds, a negative time shown as zero.
export function formatClockDuration(seconds: number) {
	const total = Math.max(0, Math.floor(seconds))
	const s = String(total % 60).padStart(2, '0')
	const m = Math.floor(total / 60) % 60
	const h = Math.floor(total / 3600)
	return h > 0 ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s}` : `${String(m).padStart(2, '0')}:${s}`
}

// Returns a signed time in seconds, such as one before or after an instant, as a running clock with its sign: "+4:05",
// "−1:02:05", whole seconds truncated toward zero as formatClockDuration does, "0:00" without a sign when it truncates to
// zero, or MISSING when it is not finite.
export function formatSignedClockDuration(seconds: number) {
	if (!Number.isFinite(seconds)) return MISSING
	const text = formatClockDuration(Math.abs(seconds))
	return Math.abs(seconds) < 1 ? text : `${seconds < 0 ? MINUS : '+'}${text}`
}

// Returns a length in milliseconds as whole hours and minutes, such as "5 h 20 min" or "0 h 45 min", or MISSING when it is
// not finite.
export function formatHours(ms: number) {
	if (!Number.isFinite(ms)) return MISSING
	const minutes = Math.round(ms / 60_000)
	return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

// Returns a duration in seconds to the whole second with its hours always shown, so the lengths of a list keep one shape:
// "3 h 16 min 05 s", "0 h 01 min 00 s", or MISSING when it is not finite. For the phases of an eclipse and the length of a
// day or a twilight, whose seconds are computed.
export function formatLongDuration(seconds: number) {
	if (!Number.isFinite(seconds)) return MISSING
	const total = Math.round(seconds)
	const minutes = Math.floor((total % 3600) / 60)
	return `${Math.floor(total / 3600)} h ${String(minutes).padStart(2, '0')} min ${String(total % 60).padStart(2, '0')} s`
}

// Returns the age of an instant at another, both Unix milliseconds (UTC), in its largest whole unit: "now" under a
// minute, "5 min ago", "3 h ago", "2 d ago". For the lists of things that happened, beside their time of day.
export function formatAge(time: number, now: number) {
	const minutes = Math.floor((now - time) / 60000)
	if (minutes < 1) return 'now'
	if (minutes < 60) return `${minutes} min ago`
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return `${hours} h ago`
	return `${Math.floor(hours / 24)} d ago`
}

// Returns how far an instant is from another, both Unix milliseconds (UTC), in whole minutes: "now" within a minute,
// "in 45 min" or "in 2 h 05 min" ahead, "45 min ago" or "2 h 05 min ago" behind. For an event beside its time of day, so
// its time says whether it is still to come.
export function formatTimeUntil(time: number, now: number) {
	if (!Number.isFinite(time) || !Number.isFinite(now)) return MISSING
	const minutes = Math.round(Math.abs(time - now) / 60000)
	if (minutes < 1) return 'now'
	const span = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
	return time > now ? `in ${span}` : `${span} ago`
}

// Returns a measurement of a wide dynamic range, such as a flux or a signal, with four significant digits, in exponential
// notation from 1e5 and below 1e-2 in magnitude: "1234", "36980", "0.1235", "1.235e+5".
export function formatSignificant(value: number) {
	if (!Number.isFinite(value)) return MISSING
	// The notation is chosen after rounding, so 99996 reads "1.000e+5" rather than "100000".
	const size = Math.abs(Number(value.toPrecision(4)))
	if (value !== 0 && (size >= 1e5 || size < 1e-2)) return value.toExponential(3)
	// toPrecision writes five integer digits in exponential notation, so they are rounded to four and written whole.
	return size >= 1e4 ? Number(value.toPrecision(4)).toFixed(0) : value.toPrecision(4)
}

// Returns an image sample level or dispersion, in ADU or the unit of its source, with six significant digits and no
// trailing zeros, in exponential notation from 1e7 and below 1e-4 in magnitude: "1019.99", "65535", "0.012345",
// "1.235e-5". NaN and infinities have their own labels, so an invalid sample never reads as a value.
export function formatSampleValue(value: number) {
	if (Number.isNaN(value)) return 'NaN'
	if (value === Number.POSITIVE_INFINITY) return '+∞'
	if (value === Number.NEGATIVE_INFINITY) return `${MINUS}∞`
	const size = Math.abs(value)
	const text = value !== 0 && (size >= 1e7 || size < 1e-4) ? value.toExponential(3) : String(Number(value.toPrecision(6)))
	return text.startsWith('-') ? `${MINUS}${text.slice(1)}` : text
}

const SENTENCE_REGEX = /[.!?…]$/

// Returns a message, such as the failure detail a server reports, as a sentence: its first letter in upper case and a
// final period unless it already ends with punctuation: "Plate solving failed.", "No star found!".
export function formatSentence(text: string) {
	const capitalized = text.charAt(0).toUpperCase() + text.slice(1)
	return SENTENCE_REGEX.test(capitalized) ? capitalized : `${capitalized}.`
}

// Conjunction of a list in English, built once for every screen.
const LIST_FORMAT = new Intl.ListFormat('en', { type: 'conjunction' })

// Returns items joined as an English list with "and": "L", "L and R", "L, R, and G".
export function formatList(items: readonly string[]) {
	return LIST_FORMAT.format(items)
}

// Returns a count of samples or pixels with thousands separators: "1,048,576".
export function formatCount(count: number) {
	return Number.isFinite(count) ? count.toLocaleString('en-US') : MISSING
}

const BYTE_UNITS = ['KiB', 'MiB', 'GiB', 'TiB']

// Returns a size in bytes in binary units, one decimal below 10 of a unit: "512 B", "3.4 MiB", "120 GiB".
export function formatByteSize(bytes: number) {
	if (!Number.isFinite(bytes)) return MISSING
	if (bytes < 1024) return `${bytes} B`
	let value = bytes / 1024
	let unit = 0

	while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
		value /= 1024
		unit++
	}

	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${BYTE_UNITS[unit]}`
}

// Returns a position in an image, in pixels from its top-left corner, with `digits` decimals (1 by default; 2 for a
// fitted centroid): "1203.4, 88.0 px", or MISSING when either coordinate is not finite.
export function formatPixelPosition(x: number, y: number, digits: number = 1) {
	const px = formatFixed(x, digits)
	const py = formatFixed(y, digits)
	return px === MISSING || py === MISSING ? MISSING : `${px}, ${py} px`
}

// Returns a distance or a length in kilometers with thousands separators and `digits` decimals (none by default):
// "384,400 km", "12.5 km", or MISSING when it is not finite.
export function formatKilometers(km: number, digits: number = 0) {
	const text = formatFixed(km, digits)
	return text === MISSING ? MISSING : `${Number(text).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} km`
}

// Formatters of instants, by locale and options. A formatter is costly to build and a table formats thousands of
// instants, so each locale and set of options is built once and shared by every screen.
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()

// Returns the shared formatter of instants with a set of options in a locale (en-US by default), built on its first use.
// An absent `timeZone` option is the browser's zone. Every reading of an instant in a zone, shown or parsed into its
// wall-clock fields, goes through it; options that differ only by an undefined property share one formatter.
export function dateTimeFormat(options: Intl.DateTimeFormatOptions, locale: string = 'en-US') {
	const key = `${locale}|${JSON.stringify(options)}`
	let formatter = dateTimeFormatters.get(key)

	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options)
		dateTimeFormatters.set(key, formatter)
	}

	return formatter
}

// Locale whose short date and medium time styles are ISO 8601: "2026-11-05 14:23:05".
const ISO_LOCALE = 'sv-SE'

// Earliest and latest UTC years whose calendar year in every zone (offsets under a day) has four digits and is in the
// Common Era, so Intl writes it as ISO 8601 does. Intl writes any other year without its era and without padding: both
// 1 BC and AD 1 read "1", and AD 500 reads "500".
const FOUR_DIGIT_YEARS = [1001, 9998] as const

// Returns an astronomical year (0 is 1 BC, −1 is 2 BC) as ISO 8601 and the server write it: four digits at least, with
// a minus sign before a year before 0: "2026", "0500", "0000", "-0500", "17191". With `padded` false, the digits are
// not padded: "500", "0", "-500".
function yearText(year: number, padded: boolean) {
	const digits = String(Math.abs(year))
	return `${year < 0 ? '-' : ''}${padded ? digits.padStart(4, '0') : digits}`
}

// Returns the astronomical year of the calendar date of an instant (Unix milliseconds) in an IANA time zone.
function zonedYear(time: number, timeZone: string) {
	const parts = dateTimeFormat({ timeZone, era: 'short', year: 'numeric' }).formatToParts(time)
	const year = Number(parts.find((part) => part.type === 'year')!.value)
	return parts.find((part) => part.type === 'era')?.value === 'BC' ? 1 - year : year
}

// Returns an instant (Unix milliseconds, finite) written by a formatter of the zone `timeZone`, with its year in
// astronomical numbering, padded or not (see yearText). A year of four digits in the Common Era is the formatter's own
// text, so the common case costs one format.
function formatWithYear(formatter: Intl.DateTimeFormat, time: number, timeZone: string, padded: boolean) {
	const utcYear = new Date(time).getUTCFullYear()
	if (utcYear >= FOUR_DIGIT_YEARS[0] && utcYear <= FOUR_DIGIT_YEARS[1]) return formatter.format(time)
	const year = yearText(zonedYear(time, timeZone), padded)
	return formatter
		.formatToParts(time)
		.map((part) => (part.type === 'year' ? year : part.value))
		.join('')
}

// Returns the calendar date of an instant (Unix milliseconds) in an IANA time zone as YYYY-MM-DD, the year in
// astronomical numbering: "2026-11-05", "-0500-03-04", or MISSING when it is not finite.
export function formatDate(time: number, timeZone: string) {
	if (!Number.isFinite(time)) return MISSING
	return formatWithYear(dateTimeFormat({ timeZone, dateStyle: 'short' }, ISO_LOCALE), time, timeZone, true)
}

// Returns the month and day of the calendar date of an instant (Unix milliseconds) in an IANA time zone as MM-DD, the
// short date of an axis whose span names its year elsewhere: "11-05", or MISSING when it is not finite.
export function formatMonthDay(time: number, timeZone: string) {
	const date = formatDate(time, timeZone)
	return date === MISSING ? MISSING : date.slice(-5)
}

// Returns an instant (Unix milliseconds) in an IANA time zone to the second, or to the minute when `seconds` is false,
// as YYYY-MM-DD HH:mm:ss on 24 hours, the year in astronomical numbering: "2026-11-05 14:23:05", "2026-11-05 14:23",
// "-0500-03-04 06:00:00", or MISSING when it is not finite.
export function formatDateTime(time: number, timeZone: string, seconds: boolean = true) {
	if (!Number.isFinite(time)) return MISSING
	return formatWithYear(dateTimeFormat({ timeZone, dateStyle: 'short', timeStyle: seconds ? 'medium' : 'short' }, ISO_LOCALE), time, timeZone, true)
}

// Zone of the active profile's observing site, the zone the times of the app are read in by default: a time shown in it
// leaves its zone unnamed, and a time in any other zone names it. Undefined while the profile has no site, when every
// named format names its zone. Kept current by `watchActiveSiteZone` of `location/site.ts`; tests set it directly.
let activeSiteZone: string | undefined

// Sets the zone of the active profile's observing site (undefined without one).
export function setActiveSiteZone(timeZone: string | undefined) {
	activeSiteZone = timeZone
}

// Whether a time shown in a zone names it: always, unless the zone is the active site's.
function namesZone(timeZone: string) {
	return timeZone !== activeSiteZone
}

// Returns the short name of a zone at an instant (Unix milliseconds), such as "GMT-3", "UTC", or "CET".
function zoneName(time: number, timeZone: string) {
	return dateTimeFormat({ timeZone, timeZoneName: 'short' })
		.formatToParts(time)
		.find((part) => part.type === 'timeZoneName')!.value
}

// Returns an instant (Unix milliseconds) in an IANA time zone to the second, or to the minute when `seconds` is false, as
// YYYY-MM-DD HH:mm:ss on 24 hours followed by the short name of the zone unless it is the active site's:
// "2026-11-05 14:23:05", "2026-11-05 17:23 UTC", or MISSING when it is not finite. The one format of an instant in a data
// row, a list, a table, or a tooltip.
export function formatZonedDateTime(time: number, timeZone: string, seconds: boolean = true) {
	const text = formatDateTime(time, timeZone, seconds)
	return text === MISSING || !namesZone(timeZone) ? text : `${text} ${zoneName(time, timeZone)}`
}

// How a time of day is written.
export interface ClockTimeOptions {
	// Whether the seconds are shown; false by default.
	readonly seconds?: boolean
	// Whether the short name of the zone follows, whose offset tells apart an hour the clocks repeat, unless the zone is the
	// active site's; false by default.
	readonly named?: boolean
}

// Returns the time of day of an instant (Unix milliseconds) in an IANA time zone on 24 hours: "20:05", "20:05:07",
// "20:05 GMT-3" when named, or MISSING when it is not finite.
export function formatClockTime(time: number, timeZone: string, { seconds = false, named = false }: ClockTimeOptions = {}) {
	if (!Number.isFinite(time)) return MISSING
	return dateTimeFormat({ timeZone, hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23', timeZoneName: named && namesZone(timeZone) ? 'short' : undefined }).format(time)
}

// Returns a span between two instants (Unix milliseconds) as their times of day in an IANA time zone on 24 hours, such as
// "21:10–03:45"; an instant that is not finite reads MISSING.
export function formatSpan(start: number, end: number, timeZone: string) {
	return `${formatClockTime(start, timeZone)}–${formatClockTime(end, timeZone)}`
}

// Returns an instant (Unix milliseconds) as its time of day in an IANA time zone, with the zone named unless it is the
// active site's, so a time is never ambiguous: "14:23", "14:23 GMT-3". A time on another calendar day of the zone
// than `reference` (Unix milliseconds) also shows its month and day: "Oct 19, 14:23 UTC".
// An instant that is not finite reads MISSING.
export function formatLocalTime(time: number, timeZone: string, reference: number = time, seconds: boolean = true) {
	if (!Number.isFinite(time)) return MISSING
	const dated = Number.isFinite(reference) && formatDate(time, timeZone) !== formatDate(reference, timeZone)
	return dateTimeFormat({ timeZone, hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hourCycle: 'h23', timeZoneName: namesZone(timeZone) ? 'short' : undefined, ...(dated && { month: 'short', day: 'numeric' }) }).format(time)
}

// Matches a civil date written as YYYY-MM-DD, the year in astronomical numbering and maybe signed.
const CIVIL_DATE_REGEX = /^(-?\d+)-(\d+)-(\d+)$/

// Returns a civil date given as YYYY-MM-DD (a night's evening, which belongs to no zone) in the style of
// formatLongDateTime's date: "Nov 05, 2026", "Mar 04, -500", or MISSING when it is not such a date.
export function formatCivilDate(date: string) {
	const match = CIVIL_DATE_REGEX.exec(date)
	if (!match) return MISSING
	const time = new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
	return formatWithYear(dateTimeFormat({ timeZone: 'UTC', year: 'numeric', month: 'short', day: '2-digit' }), time, 'UTC', false)
}

// Matches a civil month written as YYYY-MM, the year in astronomical numbering and maybe signed.
const CIVIL_MONTH_REGEX = /^(-?\d+)-(\d+)$/

// Returns a civil month given as YYYY-MM (the month of a calendar grid, which belongs to no zone) by its name and year:
// "December 2026", "March -500", or MISSING when it is not such a month.
export function formatCivilMonth(month: string) {
	const match = CIVIL_MONTH_REGEX.exec(month)
	if (!match) return MISSING
	const time = new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1, 1)
	return formatWithYear(dateTimeFormat({ timeZone: 'UTC', year: 'numeric', month: 'long' }), time, 'UTC', false)
}

// Returns an instant (Unix milliseconds) as its date and time to the second in an IANA time zone, with the zone named
// unless it is the active site's, so a time past midnight shows its day, the year in astronomical numbering:
// "Sep 16, 1997, 18:47:11 UTC", "Mar 04, -500, 06:00:00 UTC", or MISSING when it is not finite.
export function formatLongDateTime(time: number, timeZone: string) {
	if (!Number.isFinite(time)) return MISSING
	const formatter = dateTimeFormat({ timeZone, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: namesZone(timeZone) ? 'short' : undefined })
	return formatWithYear(formatter, time, timeZone, false)
}
