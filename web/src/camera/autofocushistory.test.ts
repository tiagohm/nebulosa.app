import { expect, test } from 'bun:test'
import type { AutoFocusRunHeader } from 'api'
import { proxy } from 'valtio'
import { type AutoFocusHistoryMirror, handleAutoFocusHistoryEvent, loadAutoFocusHistory, loadTemperatureFit, refreshAutoFocusHistory, setAutoFocusRunExcluded } from './autofocushistory'

function newState() {
	return proxy<AutoFocusHistoryMirror>({ runs: {}, pending: {}, errors: {}, fits: {} })
}

function run(runId: string, endedAt: number, patch: Partial<AutoFocusRunHeader> = {}): AutoFocusRunHeader {
	return { runId, endedAt, focuserId: 'f', focuserName: 'Focuser', cameraName: 'Camera', state: 'completed', bestPosition: 50000, fittingMode: 'HYPERBOLIC', stepSize: 100, excluded: false, ...patch }
}

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const requests: { url: string; init?: RequestInit }[] = []
	const request = ((url: string, init?: RequestInit) => {
		requests.push({ url, init })
		return Promise.resolve(handler(url, init))
	}) as typeof fetch
	return { request, requests }
}

test('loads the runs of a focuser, keeps a newer run an event added meanwhile, and follows the events of the focusers it holds', async () => {
	const state = newState()
	const response = Promise.withResolvers<Response>()
	const { request, requests } = fakeFetch(() => response.promise)

	state.runs.f = []
	const loading = loadAutoFocusHistory(state, 'f', request)
	handleAutoFocusHistoryEvent(state, { type: 'autofocus:history', run: run('c', 3000) })
	response.resolve(Response.json({ runs: [run('b', 2000), run('a', 1000)] }))
	await loading

	expect(requests[0].url).toBe('/api/autofocus/history?focuser=f&limit=200')
	expect(state.runs.f.map((entry) => entry.runId)).toEqual(['c', 'b', 'a'])

	handleAutoFocusHistoryEvent(state, { type: 'autofocus:history', run: run('b', 2000, { excluded: true }) })
	expect(state.runs.f[1].excluded).toBeTrue()
	handleAutoFocusHistoryEvent(state, { type: 'autofocus:history', run: run('x', 9000, { focuserId: 'other' }) })
	expect(state.runs.other).toBeUndefined()

	const again = fakeFetch(() => Response.json({ runs: [run('d', 4000)] }))
	await refreshAutoFocusHistory(state, again.request)
	expect(state.runs.f.map((entry) => entry.runId)).toEqual(['d'])

	const emptied = fakeFetch(() => Response.json({ runs: [] }))
	await refreshAutoFocusHistory(state, emptied.request)
	expect(state.runs.f).toEqual([])
})

test('an exclusion an event changed while the runs were read is kept over the older response', async () => {
	const state = newState()
	state.runs.f = [run('a', 1000)]
	const response = Promise.withResolvers<Response>()
	const { request } = fakeFetch(() => response.promise)

	const loading = loadAutoFocusHistory(state, 'f', request)
	handleAutoFocusHistoryEvent(state, { type: 'autofocus:history', run: run('a', 1000, { excluded: true }) })
	response.resolve(Response.json({ runs: [run('b', 2000), run('a', 1000)] }))
	await loading

	expect(state.runs.f.map((entry) => [entry.runId, entry.excluded])).toEqual([
		['b', false],
		['a', true],
	])
})

test('an exclusion follows the response, and a refusal is kept by the focuser of the run', async () => {
	const state = newState()
	state.runs.f = [run('a', 1000)]
	const accepted = fakeFetch(() => Response.json(run('a', 1000, { excluded: true })))

	expect(await setAutoFocusRunExcluded(state, state.runs.f[0], true, accepted.request)).toBeTrue()
	expect(accepted.requests[0]).toMatchObject({ url: '/api/autofocus/history/a', init: { method: 'PATCH' } })
	expect(JSON.parse(accepted.requests[0].init!.body as string)).toEqual({ excluded: true })
	expect(state.runs.f[0].excluded).toBeTrue()
	expect(state.pending).toEqual({})

	const refused = fakeFetch(() => Response.json({ error: 'Auto Focus run not found', code: 'notFound' }, { status: 404 }))
	expect(await setAutoFocusRunExcluded(state, state.runs.f[0], false, refused.request)).toBeFalse()
	expect(state.errors.f).toBe('Auto Focus run not found')
})

test('the fit of a focuser is read since a date, and an older response is dropped', async () => {
	const state = newState()
	const first = Promise.withResolvers<Response>()
	const responses = [first.promise, Promise.resolve(Response.json({ status: 'insufficient', reason: 'few', runs: 2, span: 1 }))]
	const { request, requests } = fakeFetch(() => responses.shift()!)

	const older = loadTemperatureFit(state, 'f', 1000.4, request)
	await loadTemperatureFit(state, 'f', undefined, request)
	first.resolve(Response.json({ status: 'insufficient', reason: 'stale', runs: 0, span: 0 }))
	await older

	expect(requests.map((entry) => entry.url)).toEqual(['/api/autofocus/history/fit?focuser=f&since=1000', '/api/autofocus/history/fit?focuser=f'])
	expect(state.fits.f).toMatchObject({ reason: 'few' })
})
