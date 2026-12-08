import { robustLinearLeastSquares } from 'nebulosa/src/math/numerical/least.squares'
import type { AutoFocusRunFilter, AutoFocusRunHeader } from './autofocushistory.store'

// Temperature coefficient of a focuser fitted from its Auto Focus history: the best focus of the completed runs that are not
// excluded and read a temperature with the kind of thermometer of the newest of them, since the tube and the air read apart,
// as one change per °C shared by every filter, `position = k·T + b(filter)`, with an
// intercept of its own for each filter of each wheel, so the focus offsets of the filters never pass for a temperature
// drift. Only the spread of temperature within a filter tells the drift, so a filter focused once, which only fixes its
// own intercept, is left out, and the runs and the span a fit needs are judged over the filters focused more than once.
// The fit is robust (Huber), so a run whose focus was wrong weighs less. Positions are steps, temperatures °C.

// Fewest runs a fit needs, through filters focused at least twice each: with as many intercepts as filters, at most half of
// them, it leaves the fit at least 1.5 degrees of freedom for its residuals.
export const MIN_FIT_RUNS = 5

// Narrowest span of temperature a fit needs within one filter, °C: below it the noise of the best focus dominates any drift.
export const MIN_FIT_SPAN = 2

// A run that entered the fit.
export interface TemperatureFitPoint {
	// Id of the run.
	readonly runId: string
	// Its temperature, °C, and best focus, steps.
	readonly temperature: number
	readonly position: number
	// Index of its filter in the filters of the fit.
	readonly filter: number
	// Weight the robust fit gave it, in [0, 1]: low for a run far from the others.
	readonly weight: number
}

// A filter of the fit with its intercept.
export interface TemperatureFitFilter {
	// Filter the runs measured through; absent for the runs without a wheel.
	readonly filter?: AutoFocusRunFilter
	// Best focus at 0 °C through it, steps.
	readonly intercept: number
	// Runs through it.
	readonly runs: number
}

// Outcome of a fit, whose runs count the runs through the filters focused more than once and whose span is the widest
// span of temperature of one of those filters, °C:
// - fitted: the coefficient in steps per °C with its standard error, the robust scatter of the runs about the fit, steps,
//   and what entered it.
// - insufficient: too few runs through filters focused more than once, or too narrow a span of temperature within every
//   filter; reason says which, for people.
export type TemperatureCoefficientFit =
	| {
			readonly status: 'fitted'
			readonly coefficient: number
			readonly standardError: number
			readonly scatter: number
			readonly runs: number
			readonly span: number
			readonly filters: readonly TemperatureFitFilter[]
			readonly points: readonly TemperatureFitPoint[]
	  }
	| { readonly status: 'insufficient'; readonly reason: string; readonly runs: number; readonly span: number }

// Returns the key of the filter of a run: its wheel, slot, and name, or none.
function filterKey({ wheelId, filter }: AutoFocusRunHeader) {
	return filter ? JSON.stringify([wheelId ?? null, filter.slot, filter.name]) : ''
}

// Fits the temperature coefficient of a focuser from runs of its history, which may hold any run: only the completed ones
// that are not excluded and have a best focus and a temperature read by the kind of thermometer of the newest of them, through a
// filter focused more than once among them, enter it.
export function fitTemperatureCoefficient(runs: readonly AutoFocusRunHeader[]): TemperatureCoefficientFit {
	const measured = runs.filter((run) => run.state === 'completed' && !run.excluded && run.bestPosition !== undefined && run.temperature !== undefined && Number.isFinite(run.temperature))
	let newest: AutoFocusRunHeader | undefined
	for (const run of measured) if (newest === undefined || run.endedAt > newest.endedAt) newest = run
	const sourced = measured.filter((run) => run.temperatureSource === newest?.temperatureSource)
	const counts = Map.groupBy(sourced, filterKey)
	const used = sourced.filter((run) => counts.get(filterKey(run))!.length > 1)

	const keys = [...new Set(used.map(filterKey))]
	const groups = used.map((run) => keys.indexOf(filterKey(run)))
	const members = keys.map((_, group) => used.filter((_, i) => groups[i] === group).map((run) => run.temperature!))
	const span = Math.max(0, ...members.map((temperatures) => Math.max(...temperatures) - Math.min(...temperatures)))

	if (used.length < MIN_FIT_RUNS) return { status: 'insufficient', reason: `${MIN_FIT_RUNS} completed runs with a temperature through filters focused more than once are needed; there ${used.length === 1 ? 'is' : 'are'} ${used.length}`, runs: used.length, span }
	if (span < MIN_FIT_SPAN) return { status: 'insufficient', reason: `the runs of a filter span at most ${span.toFixed(1)} °C; at least ${MIN_FIT_SPAN} °C is needed`, runs: used.length, span }

	// Temperatures about the mean of their filter: only the spread within a filter tells the drift apart from its offset.
	const means = members.map((temperatures) => temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length)
	const centered = used.map((run, i) => run.temperature! - means[groups[i]])

	const design = used.map((run, i) => [run.temperature!, ...keys.map((_, group) => (group === groups[i] ? 1 : 0))])
	const result = robustLinearLeastSquares(
		design,
		used.map((run) => run.bestPosition!),
		{ method: 'huber' },
	)
	const coefficient = result.coefficients[0]
	const spread = centered.reduce((sum, value, i) => sum + result.weights[i] * value * value, 0)
	const standardError = spread > 0 ? result.scale / Math.sqrt(spread) : Number.POSITIVE_INFINITY

	return {
		status: 'fitted',
		coefficient,
		standardError,
		scatter: result.scale,
		runs: used.length,
		span,
		filters: keys.map((_, group) => {
			const { filter } = used[groups.indexOf(group)]
			const entry: TemperatureFitFilter = { intercept: result.coefficients[group + 1], runs: groups.filter((value) => value === group).length }
			return filter ? { filter, intercept: entry.intercept, runs: entry.runs } : entry
		}),
		points: used.map((run, i) => ({ runId: run.runId, temperature: run.temperature!, position: run.bestPosition!, filter: groups[i], weight: result.weights[i] })),
	}
}
