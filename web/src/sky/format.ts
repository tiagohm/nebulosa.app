import { AU_KM } from 'nebulosa/src/core/constants'
import { type FormatAngleOptions, formatAngle, toArcmin, toArcsec } from 'nebulosa/src/math/units/angle'
import { formatCount, formatFixed, formatKilometers, MISSING } from '../format'

// Display formats of the Sky workspace: equatorial angles, apparent angular sizes, distances, and
// magnitudes. Altitudes are plain degrees (`formatDegrees` of `format.ts`), azimuths and other angles on a full turn
// `formatFullTurn`, signed angles `formatSignedDegrees`, position angles `formatPositionAngle`, and instants
// by its time formats (`formatLocalTime` names the zone, so a time is never ambiguous). Right ascension and declination are
// always sexagesimal with the unit of each field ("06h 45m 08.9s", "−16° 42′ 58″"), never bare spaces, and every screen
// writes them through formatRightAscension and formatDeclination; the toolkit carries a rounded 60 into the next field
// and wraps 24h to 0h. The coordinate inputs read this form as well as plain spaces or colons. Every format
// follows the rules of `format.ts`: a value that is not finite reads MISSING, and a unit or a number of decimals is
// chosen after rounding, so a boundary value never reads "60″", "10.0000 AU", or "100.0 ly".

// AU per light-year (IAU: 1 ly = 63 241.077 AU).
const AU_PER_LIGHT_YEAR = 63_241.077

// Distance below which a solar-system distance is shown in kilometers, in AU (about 2.6 lunar distances).
const KILOMETER_DISTANCE_LIMIT = 0.007

// Decimals of the seconds of time of a right ascension as most screens show it: 0.1 s is 1.5″·cos δ of sky, about the
// precision of a declination in whole arcseconds.
const RIGHT_ASCENSION_DIGITS = 1

// Decimals of the arcseconds of a declination as most screens show it: none.
const DECLINATION_DIGITS = 0

// Decimals of the seconds of a right ascension and a declination where the extra digits mean something, such as a
// coordinate typed back into an input or a computed ephemeris; plate solutions take the decimals of the profile instead.
export const PRECISE_COORDINATE_DIGITS = { rightAscension: 2, declination: 1 } as const

// Toolkit format of a right ascension: unsigned hours, minutes, and seconds of time, each with its unit.
const RIGHT_ASCENSION_FORMAT: FormatAngleOptions = { isHour: true, noSign: true, separators: ['h ', 'm ', 's'] }

// Toolkit format of a declination: degrees, arcminutes, and arcseconds, each with its unit, always signed, with a true
// minus sign (U+2212).
const DECLINATION_FORMAT: FormatAngleOptions = { separators: ['° ', '′ ', '″'], minusSign: '−', plusSign: '+' }

// Formats a right ascension in radians as hours, minutes, and seconds of time in [0h, 24h), with `digits` decimals of the
// seconds (0 to 3; 1 by default): "06h 45m 08.9s".
export function formatRightAscension(angle: number, digits: number = RIGHT_ASCENSION_DIGITS) {
	return Number.isFinite(angle) ? formatAngle(angle, { ...RIGHT_ASCENSION_FORMAT, fractionDigits: digits }) : MISSING
}

// Formats a declination in radians as signed degrees, arcminutes, and arcseconds, with `digits` decimals of the
// arcseconds (0 to 3; none by default): "−16° 42′ 58″". A declination just south of the equator keeps its minus sign
// even when it rounds to zero.
export function formatDeclination(angle: number, digits: number = DECLINATION_DIGITS) {
	return Number.isFinite(angle) ? formatAngle(angle, { ...DECLINATION_FORMAT, fractionDigits: digits }) : MISSING
}

// Formats an apparent diameter or a field of view in radians as catalogs give them: arcminutes with two decimals, or
// whole arcseconds below one arcminute ("189.10′", "45″").
export function formatApparentSize(angle: number) {
	const arcsec = formatFixed(toArcsec(angle), 0)
	if (arcsec === MISSING) return MISSING
	return Number(arcsec) < 60 ? `${arcsec}″` : `${formatFixed(toArcmin(angle), 2)}′`
}

// Formats a solar-system distance in AU: whole kilometers near the Earth, AU otherwise, with four decimals below
// 10 AU and two beyond.
export function formatSolarSystemDistance(au: number) {
	if (!Number.isFinite(au)) return MISSING
	if (au < KILOMETER_DISTANCE_LIMIT) return formatKilometers(au * AU_KM)
	return `${formatFixed(au, Number(au.toFixed(4)) < 10 ? 4 : 2)} AU`
}

// Formats an interstellar distance in AU as light-years, with one decimal below 100 ly, or as millions of light-years
// from one million, with one decimal below 100 Mly.
export function formatStellarDistance(au: number) {
	if (!Number.isFinite(au)) return MISSING
	const ly = au / AU_PER_LIGHT_YEAR

	if (Math.round(ly) >= 1e6) {
		const mly = ly / 1e6
		const text = formatFixed(mly, 1)
		return `${Number(text) < 100 ? text : formatCount(Math.round(mly))} Mly`
	}

	const text = formatFixed(ly, 1)
	return `${Number(text) < 100 ? text : formatCount(Math.round(ly))} ly`
}

// Formats a visual magnitude with two decimals: "-1.46", "8.00".
export function formatMagnitude(magnitude: number) {
	return formatFixed(magnitude, 2)
}
