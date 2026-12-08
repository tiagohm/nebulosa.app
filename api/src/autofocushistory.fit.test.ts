import { expect, test } from 'bun:test'
import { fitTemperatureCoefficient } from './autofocushistory.fit'
import type { AutoFocusRunHeader } from './autofocushistory.store'

function run(runId: string, temperature: number | undefined, bestPosition: number, patch: Partial<AutoFocusRunHeader> = {}): AutoFocusRunHeader {
	return { runId, endedAt: 0, focuserId: 'f', wheelId: 'w', focuserName: 'Focuser', cameraName: 'Camera', state: 'completed', filter: { slot: 0, name: 'L' }, bestPosition, temperature, fittingMode: 'HYPERBOLIC', stepSize: 100, excluded: false, ...patch }
}

test('the fit finds the drift shared by the filters apart from their offsets, and weighs an outlier down', () => {
	const runs: AutoFocusRunHeader[] = []
	// -120 steps per °C, the red filter 300 steps further out, with a little noise.
	const noise = [3, -4, 2, -1, 4, -3]
	for (let i = 0; i < 6; i++) runs.push(run(`l${i}`, 4 + 2 * i, 51000 - 120 * (4 + 2 * i) + noise[i]))
	for (let i = 0; i < 6; i++) runs.push(run(`r${i}`, 5 + 2 * i, 51300 - 120 * (5 + 2 * i) - noise[i], { filter: { slot: 1, name: 'R' } }))
	runs.push(run('outlier', 9, 51000 - 120 * 9 + 2000))
	runs.push(run('excluded', 9, 60000, { excluded: true }), run('failed', 9, 60000, { state: 'failed' }), run('cold', undefined, 60000))

	const fit = fitTemperatureCoefficient(runs)
	if (fit.status !== 'fitted') throw new Error(fit.reason)
	expect(fit.coefficient).toBeCloseTo(-120, 0)
	expect(fit.standardError).toBeLessThan(2)
	expect(fit.runs).toBe(13)
	expect(fit.span).toBe(10)
	expect(fit.filters).toHaveLength(2)
	expect(fit.filters[1].intercept - fit.filters[0].intercept).toBeCloseTo(300, -1)
	expect(fit.points.find((point) => point.runId === 'outlier')!.weight).toBeLessThan(0.1)
})

test('too few runs, too narrow a span, or no filter at two temperatures fits nothing', () => {
	const few = fitTemperatureCoefficient([run('a', 5, 50000), run('b', 10, 49400)])
	expect(few).toMatchObject({ status: 'insufficient', runs: 2, span: 5 })

	const narrow = fitTemperatureCoefficient(Array.from({ length: 6 }, (_, i) => run(`n${i}`, 10 + i * 0.3, 50000)))
	expect(narrow).toMatchObject({ status: 'insufficient', runs: 6 })
	if (narrow.status === 'insufficient') expect(narrow.reason).toContain('at least 2 °C')

	const apart = fitTemperatureCoefficient(Array.from({ length: 6 }, (_, i) => run(`s${i}`, 5 + i, 50000, { filter: { slot: i, name: `F${i}` } })))
	expect(apart).toMatchObject({ status: 'insufficient', runs: 0, span: 0 })
})

test('filters focused once count neither as runs nor as a span of temperature', () => {
	const runs = [run('l0', 10, 50000), run('l1', 10.1, 50010)]
	for (const [i, name] of ['R', 'G', 'B', 'Ha'].entries()) runs.push(run(name, i * 4, 50000 - 100 * i, { filter: { slot: i + 1, name } }))
	expect(fitTemperatureCoefficient(runs)).toMatchObject({ status: 'insufficient', runs: 2 })
	expect(fitTemperatureCoefficient(runs).span).toBeCloseTo(0.1, 6)
})

test('only the runs of the kind of thermometer of the newest run enter the fit', () => {
	// The air read 5 °C colder than the tube; mixed, that step would pass for a drift.
	const tube = Array.from({ length: 6 }, (_, i) => run(`t${i}`, 10 + i, 50000 - 100 * (10 + i), { endedAt: 100 + i, temperatureSource: 'focuser' }))
	const air = Array.from({ length: 6 }, (_, i) => run(`a${i}`, 5 + i, 50000 - 100 * (10 + i) + 700, { endedAt: i, temperatureSource: 'weather' }))
	const fit = fitTemperatureCoefficient([...air, ...tube])
	if (fit.status !== 'fitted') throw new Error(fit.reason)
	expect(fit.runs).toBe(6)
	expect(fit.coefficient).toBeCloseTo(-100, 3)
	expect(fit.points.every((point) => point.runId.startsWith('t'))).toBe(true)
})
