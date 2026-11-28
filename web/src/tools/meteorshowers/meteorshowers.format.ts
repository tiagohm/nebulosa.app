import type { MeteorActivityState, MeteorAnnualEvent, MeteorDataBasis, MeteorNoWindowReason, MeteorObservingWindow, MeteorShowerGap, MeteorShowerOccurrence, MeteorShowerStatus, MeteorShowerSummary, MeteorSolutionSelection } from 'api'
import { AU_KM, DAYSEC } from 'nebulosa/src/core/constants'
import { formatClockTime, formatDate, formatDateTime, formatDegrees, formatFullTurn, formatPercent, formatSpan, MISSING } from '../../format'
import type { StatusTone } from '../../ui/StatusBadge'

// Labels and formatting of the Meteor Showers tool: the names of the states, sources, and reasons the server answers,
// and the instant of a published maximum shown no more precisely than its published solar longitude allows. Pure.

// Name of each status of an IAU record.
export const STATUS_LABELS: Readonly<Record<MeteorShowerStatus, string>> = { established: 'Established', working: 'Working list', toBeEstablished: 'To be established', removed: 'Removed', unknown: 'Unknown status' }

// Name of each kind of activity of the preferred solution.
export const ACTIVITY_KIND_LABELS: Readonly<Record<MeteorShowerSummary['activityKind'], string>> = { annual: 'Annual', yearSpecific: 'Observed in given years', outburst: 'Outburst', variable: 'Variable', irregular: 'Irregular', unknown: 'Unknown activity' }

// Name and tone of each activity state.
export const ACTIVITY_LABELS: Readonly<Record<MeteorActivityState, { readonly label: string; readonly tone: StatusTone }>> = {
	active: { label: 'Active', tone: 'success' },
	inactive: { label: 'Not active', tone: 'neutral' },
	unknown: { label: 'Activity unknown', tone: 'muted' },
}

// Name of each source of a datum.
export const BASIS_LABELS: Readonly<Record<MeteorDataBasis, string>> = { iauScientific: 'IAU MDC', imoVisual: 'IMO visual', publishedActivityModel: 'Published activity model', publishedAnnualPrediction: 'Published prediction', nebulosaModel: 'Nebulosa model', observerGeometry: 'Observer geometry' }

// What each gap of the preferred solution means for the shower.
export const GAP_LABELS: Readonly<Record<MeteorShowerGap, string>> = {
	usableSolution: 'No solution with a radiant that is not removed: the shower is listed but cannot be located or planned.',
	radiant: 'No radiant position.',
	activityInterval: 'No published activity period: the activity is unknown outside the curated data.',
	drift: 'No radiant drift: the radiant is kept at its catalog position.',
	referenceSolarLongitude: 'No reference solar longitude.',
}

// How the preferred solution was chosen.
export const SELECTION_LABELS: Readonly<Record<MeteorSolutionSelection, string>> = {
	ranked: 'Chosen among several: annual first, then with an activity period, then with a drift, then the largest sample.',
	only: 'The only solution with a radiant that is not removed.',
	none: 'No solution has a radiant and is not removed.',
}

// Why a night has no window.
export const REASON_LABELS: Readonly<Record<MeteorNoWindowReason, string>> = {
	missingRadiant: 'The catalog gives no radiant for this shower.',
	noSupportedActivity: 'The shower is not active this night.',
	sunTooHigh: 'The Sun never goes as low as the darkness asked for.',
	radiantBelowThreshold: 'The radiant never rises above the lowest altitude while it is dark.',
	moonConstraint: 'Only the Moon constraint leaves no window.',
	noWindow: 'No stretch of the night is dark enough with the radiant high enough.',
	insufficientData: 'No window, for a reason the samples cannot tell.',
}

// The verdict of a night without a window, in two or three words, for a list or a badge; REASON_LABELS says it in full.
export const VERDICT_LABELS: Readonly<Record<MeteorNoWindowReason, string>> = {
	missingRadiant: 'No radiant',
	noSupportedActivity: 'Not active',
	sunTooHigh: 'Never dark enough',
	radiantBelowThreshold: 'Radiant too low',
	moonConstraint: 'Moon too close',
	noWindow: 'No window',
	insufficientData: 'No window',
}

// The window of a night with the most opportunity (the radiant height integrated over it), the one a night's verdict
// names; absent without a window.
export function bestWindow<T extends Pick<MeteorObservingWindow, 'radiantSineHours'>>(windows: readonly T[]): T | undefined {
	let best: T | undefined
	for (const window of windows) if (best === undefined || window.radiantSineHours > best.radiantSineHours) best = window
	return best
}

// One line of a window: its span, the highest radiant and when, and the Moon then.
export function describeWindow(window: MeteorObservingWindow, timeZone: string) {
	const moon = window.moonAltitudeAtBest > 0 ? `${formatDegrees(window.moonAltitudeAtBest, 0)} high, ${formatDegrees(window.moonRadiantSeparationAtBest, 0)} from the radiant` : 'down'
	return `${formatSpan(window.start, window.end, timeZone)} · radiant up to ${formatDegrees(window.maximumRadiantAltitude, 0)} at ${formatClockTime(window.bestTime, timeZone)} · Moon ${formatPercent(window.moonIlluminationAtBest)} lit, ${moon}`
}

// How far a night is from the evening shown, in whole nights: "this night", "the next night", "in 3 nights", "2 nights ago".
export function formatNightsAway(days: number) {
	if (days === 0) return 'this night'
	if (days === 1) return 'the next night'
	if (days === -1) return 'the night before'
	return days > 0 ? `in ${days} nights` : `${-days} nights ago`
}

// Names of the weekdays, Sunday first, as Date.getUTCDay counts them.
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// An evening, YYYY-MM-DD, with its weekday: "Tue 2026-11-17".
export function formatEvening(date: string) {
	const [year, month, day] = date.split('-').map(Number)
	return `${WEEKDAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]} ${date}`
}

// Decimals of the published maximum below which only the date is meaningful.
const DATE_ONLY_DECIMALS = 0

// Instant of a maximum published with `decimals` decimals of solar longitude, as precisely as they allow: the date with
// a ± day for whole degrees, else the date and time (to the hour for one decimal).
export function formatPeak(time: number, decimals: number, timeZone: string): string {
	if (decimals <= DATE_ONLY_DECIMALS) return `${formatDate(time, timeZone)} (± 1 day)`
	if (decimals === 1) return `${formatDateTime(time, timeZone, false).slice(0, -3)}h (± 2 h)`
	return formatDateTime(time, timeZone, false)
}

// Solar longitude, degrees with the given decimals and the sign λ☉.
export function formatSolarLongitude(radians: number, decimals: number = 1) {
	return `λ☉ ${formatFullTurn(radians, decimals)}`
}

// Instant that stands for an occurrence when listing it: the visual maximum, else the IAU reference, else its start.
export function occurrenceInstant(occurrence: MeteorShowerOccurrence | undefined): number | undefined {
	return occurrence?.visual?.peak ?? occurrence?.iau?.reference ?? occurrence?.iau?.start
}

// Short text of the period of an occurrence: the visual one when there is one, else the IAU support, else the IAU
// reference only.
export function formatOccurrencePeriod(occurrence: MeteorShowerOccurrence | undefined, timeZone: string): string {
	// The IMO publishes its activity periods as calendar days, so they are shown as such, never shifted by a zone.
	if (occurrence?.visual) return `${formatDate(occurrence.visual.start, 'UTC')} to ${formatDate(occurrence.visual.end, 'UTC')}`
	const iau = occurrence?.iau
	if (iau?.start !== undefined && iau.end !== undefined) return `${formatDate(iau.start, timeZone)} to ${formatDate(iau.end, timeZone)}`
	if (iau?.reference !== undefined) return `around ${formatDate(iau.reference, timeZone)}`
	return MISSING
}

// Short text of the maximum of an occurrence: the published visual maximum, else the IAU mean reference, named as such.
export function formatOccurrencePeak(occurrence: MeteorShowerOccurrence | undefined, timeZone: string): string {
	if (occurrence?.visual) return `Maximum ${formatPeak(occurrence.visual.peak, occurrence.visual.peakSolarLongitudeDecimals, timeZone)}`
	if (occurrence?.iau?.reference !== undefined) return `IAU reference ${formatDate(occurrence.iau.reference, timeZone)} (mean, not a maximum)`
	return 'Maximum unknown'
}

// Geocentric speed in km/s of an AU/day speed.
export function kilometersPerSecond(auPerDay: number) {
	return (auPerDay * AU_KM) / DAYSEC
}

// Name of each kind of year-specific event.
export const ANNUAL_KIND_LABELS: Readonly<Record<MeteorAnnualEvent['kind'], string>> = { specialPeak: 'Special maximum', outburst: 'Possible outburst', possibleEnhancement: 'Possible enhancement' }

// How each year-specific event relates to the usual maximum.
export const ANNUAL_RELATION_LABELS: Readonly<Record<MeteorAnnualEvent['relation'], string>> = { additional: 'in addition to the usual maximum', supersedes: 'replacing the usual maximum', uncertainAlternative: 'an alternative timing of the usual maximum' }

// How firmly each year-specific event is stated.
export const ANNUAL_CONFIDENCE_LABELS: Readonly<Record<MeteorAnnualEvent['confidence'], string>> = { publishedPrediction: 'published prediction', possible: 'possible', uncertain: 'uncertain' }

// Predicted ZHR of a year-specific event as the source states it; "no rate given" without one.
export function formatPredictedZhr(event: MeteorAnnualEvent): string {
	const zhr = event.predictedZhr
	if (zhr === undefined) return 'no rate given'
	return `ZHR ${zhr.high === undefined ? zhr.low : `${zhr.low}–${zhr.high}`}${zhr.uncertain ? ' (uncertain)' : ''}`
}

// One line describing a year-specific event: its instant (with the uncertainty the source gives), kind, rate, and
// confidence.
export function formatAnnualEvent(event: MeteorAnnualEvent, timeZone: string): string {
	const uncertainty = event.uncertaintyMs === undefined ? '' : ` (± ${Math.round(event.uncertaintyMs / 3600000)} h)`
	return `${formatDateTime(event.time, timeZone, false)}${uncertainty} · ${ANNUAL_KIND_LABELS[event.kind]}, ${formatPredictedZhr(event)} · ${ANNUAL_CONFIDENCE_LABELS[event.confidence]}`
}
