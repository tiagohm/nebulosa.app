import { describe, expect, test } from 'bun:test'
import type { PlateSolveJob, PlateSolveResult } from 'api'
import type { PlateSolution } from 'nebulosa/src/astrometry/solvers/platesolver'
import { proxy } from 'valtio'
import { setAnalysisImagesInUse } from '../analysis'
import {
	completedJobs,
	effectivePlateSolveRequest,
	handlePlateSolvingEvent,
	isSolved,
	latestJob,
	latestSolvedJob,
	loadPlateSolveResult,
	loadSolutions,
	MAX_CACHED_IMAGES,
	mountSyncBlocker,
	mountSyncSupport,
	mountSyncTarget,
	plateSolveSettings,
	type PlateSolvingState,
	refreshPlateSolving,
	runPlateSolve,
	selectedJob,
	selectedSolution,
	solutionOptions,
} from './platesolving'

test('a camera tab solves with the settings of its camera and the hints of its document', () => {
	const hints = { rightAscension: 1, declination: 0.5 }
	const camera = { strategy: 'blind', scaleTolerance: 0.3 } as const
	expect(effectivePlateSolveRequest({ strategy: 'assisted', scaleTolerance: 0.1, hints }, camera)).toEqual({ ...camera, hints })
	expect(effectivePlateSolveRequest({ strategy: 'assisted' }, camera)).toEqual(camera)
})

test('the settings of a request leave its hints out', () => {
	expect(plateSolveSettings({ strategy: 'blind', scaleTolerance: 0.3, hints: { rightAscension: 1 } })).toEqual({ strategy: 'blind', scaleTolerance: 0.3 })
})

function state(): PlateSolvingState {
	return proxy<PlateSolvingState>({ jobs: {}, latest: {}, results: {}, resultErrors: {}, submitErrors: {}, headers: {}, hints: {} })
}

function job(patch: Partial<PlateSolveJob> = {}): PlateSolveJob {
	return { jobId: 'j1', imageId: 'i1', origin: { kind: 'manual' }, request: { strategy: 'assisted' }, hints: {}, state: 'queued', queuedAt: 1000, ...patch }
}

const SOLUTION = { CTYPE1: 'RA---TAN', rightAscension: 1, declination: 0.5, scale: 1e-5 } as unknown as PlateSolution

function result(patch: Partial<PlateSolveResult> = {}): PlateSolveResult {
	return { jobId: 'j1', imageId: 'i1', request: { strategy: 'assisted' }, hints: {}, tool: { executable: '', timeout: 1000, indexDirectory: '' }, outcome: 'solved', solution: SOLUTION, widthInPixels: 100, heightInPixels: 50, elapsed: 10, queueTime: 0, warnings: [], ...patch }
}

// Fetch fake mapping each URL to a status and a body, recording the URLs requested.
function fetcher(responses: Record<string, readonly [number, unknown]>) {
	const urls: string[] = []
	const request = ((url: string) => {
		urls.push(url)
		const [status, body] = responses[url] ?? [404, { error: 'Not found' }]
		return Promise.resolve(Response.json(body, { status }))
	}) as typeof fetch
	return { urls, request }
}

describe('jobs', () => {
	test('events keep the latest job of each image', () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job() })
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000 }) })
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed' }) })

		expect(latestJob(s, 'i1')?.jobId).toBe('j2')
		expect(completedJobs(s, 'i1').map((known) => known.jobId)).toEqual(['j1'])
	})

	test('a submission becomes the latest job, even an equivalent earlier one', async () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000 }) })
		const { request } = fetcher({ '/api/images/i1/plate-solving': [200, job({ state: 'completed' })] })

		const submitted = await runPlateSolve(s, 'i1', { strategy: 'assisted' }, request)

		expect(submitted?.jobId).toBe('j1')
		expect(latestJob(s, 'i1')?.jobId).toBe('j1')
	})

	test('a snapshot fetched before the end of a job never takes it back, while a running job takes its latest stage', async () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'running', stage: 'preparing' }) })
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'running', stage: 'solving' }) })
		expect(latestJob(s, 'i1')?.stage).toBe('solving')

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed' }) })
		await refreshPlateSolving(s, fetcher({ '/api/plate-solving': [200, { jobs: [job({ state: 'running', stage: 'solving' })] }] }).request)
		expect(latestJob(s, 'i1')?.state).toBe('completed')
	})

	test('a refused submission is kept per image', async () => {
		const s = state()
		await runPlateSolve(s, 'i1', { strategy: 'blind' }, fetcher({ '/api/images/i1/plate-solving': [503, { error: 'Too many plate solves are waiting' }] }).request)
		expect(s.submitErrors.i1).toBe('Too many plate solves are waiting')
	})

	test('the snapshot fills the store', async () => {
		const s = state()
		await refreshPlateSolving(s, fetcher({ '/api/plate-solving': [200, { jobs: [job(), job({ jobId: 'j3', imageId: 'i2' })] }] }).request)
		expect(Object.keys(s.latest).sort()).toEqual(['i1', 'i2'])
	})
})

describe('solutions', () => {
	test('a late result stays with the image it solved', async () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed' }) })
		const { urls, request } = fetcher({ '/api/plate-solving/j1/result': [200, result()] })

		await loadPlateSolveResult(s, 'j1', request)
		await loadPlateSolveResult(s, 'j1', request)

		expect(urls).toEqual(['/api/plate-solving/j1/result'])
		expect(selectedSolution(s, 'i1', undefined)).toEqual(SOLUTION)
		expect(selectedSolution(s, 'i2', undefined)).toBeUndefined()
		// A job of another image cannot be selected for this one.
		expect(selectedJob(s, 'i2', 'j1')).toBeUndefined()
	})

	test('a chosen job stays shown when a newer one ends', async () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed' }) })
		await loadPlateSolveResult(s, 'j1', fetcher({ '/api/plate-solving/j1/result': [200, result()] }).request)
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000, state: 'completed' }) })

		expect(selectedJob(s, 'i1', 'j1')?.jobId).toBe('j1')
		expect(selectedSolution(s, 'i1', 'j1')).toEqual(SOLUTION)
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j2')
	})

	test('a solve that runs, fails, or finds nothing keeps the latest solution shown', () => {
		const s = state()
		const solved = { outcome: 'solved', elapsed: 10 } as const
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed', summary: solved }) })
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j1')

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000, state: 'running' }) })
		expect(latestJob(s, 'i1')?.jobId).toBe('j2')
		expect(latestSolvedJob(s, 'i1')?.jobId).toBe('j1')

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000, state: 'completed', summary: { outcome: 'noSolution', elapsed: 60 } }) })
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j1')

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j3', queuedAt: 3000, state: 'failed' }) })
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j1')

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j4', queuedAt: 4000, state: 'completed', summary: solved }) })
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j4')
	})

	test('an earlier equivalent job answered to a submission is the latest solution again', () => {
		const s = state()
		const solved = { outcome: 'solved', elapsed: 10 } as const
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed', summary: solved }) })
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000, state: 'completed', summary: solved }) })
		s.latest.i1 = 'j1'

		expect(latestSolvedJob(s, 'i1')?.jobId).toBe('j1')
	})

	test('without any solution the latest job is shown, whatever its state', () => {
		const s = state()
		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed', summary: { outcome: 'noSolution', elapsed: 60 } }) })

		expect(isSolved(latestJob(s, 'i1'))).toBeFalse()
		expect(selectedJob(s, 'i1', undefined)?.jobId).toBe('j1')
		expect(selectedSolution(s, 'i1', undefined)).toBeUndefined()
	})

	test('the header solution is fetched once and chosen apart', async () => {
		const s = state()
		const { urls, request } = fetcher({ '/api/images/i1/plate-solutions': [200, { header: SOLUTION, jobs: [job({ jobId: 'old', state: 'completed', queuedAt: 10 })] }] })

		await loadSolutions(s, 'i1', request)
		await loadSolutions(s, 'i1', request)

		expect(urls).toHaveLength(1)
		expect(selectedSolution(s, 'i1', 'header')).toEqual(SOLUTION)
		expect(completedJobs(s, 'i1').map((known) => known.jobId)).toEqual(['old'])
	})

	test('only the header solutions of the latest images are kept', async () => {
		const s = state()
		const request = (() => Promise.resolve(Response.json({ jobs: [] }))) as unknown as typeof fetch
		for (let i = 0; i <= MAX_CACHED_IMAGES; i++) await loadSolutions(s, `i${i}`, request)

		expect(Object.keys(s.headers)).toHaveLength(MAX_CACHED_IMAGES)
		expect('i0' in s.headers).toBeFalse()
		expect(`i${MAX_CACHED_IMAGES}` in s.headers).toBeTrue()
	})

	test('a header solution can be chosen before any solve', async () => {
		const s = state()
		await loadSolutions(s, 'i1', fetcher({ '/api/images/i1/plate-solutions': [200, { header: SOLUTION, jobs: [] }] }).request)

		expect(selectedSolution(s, 'i1', undefined)).toBeUndefined()
		expect(solutionOptions(s, 'i1')).toEqual(['latest', 'header'])
	})

	test('solves are offered beside the header, newest first, and a single solve alone offers nothing', () => {
		const s = state()
		expect(solutionOptions(s, 'i1')).toEqual([])

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ state: 'completed' }) })
		expect(solutionOptions(s, 'i1')).toEqual([])

		handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'j2', queuedAt: 2000, state: 'completed' }) })
		expect(solutionOptions(s, 'i1')).toEqual(['latest', 'j2', 'j1'])

		s.headers.i1 = SOLUTION
		expect(solutionOptions(s, 'i1')).toEqual(['latest', 'header', 'j2', 'j1'])
	})

	test('an image without a header solution is remembered', async () => {
		const s = state()
		await loadSolutions(s, 'i1', fetcher({ '/api/images/i1/plate-solutions': [200, { jobs: [] }] }).request)

		expect(s.headers.i1).toBeNull()
		expect(selectedSolution(s, 'i1', 'header')).toBeUndefined()
	})
})

describe('mount sync', () => {
	test('sends the centre as J2000 decimal hours and degrees', () => {
		expect(mountSyncTarget({ rightAscension: Math.PI / 2, declination: -Math.PI / 4 })).toEqual({ frame: 'J2000', x: '6.000000', y: '-45.000000' })
		expect(mountSyncTarget({ rightAscension: -Math.PI / 2, declination: 0 }).x).toBe('18.000000')
	})

	test('is refused by a mount that cannot sync, is not ready, is parked, or is busy with a command', () => {
		const ready = { status: 'ready' } as const
		expect(mountSyncSupport({ canSync: false })).toBe('The mount cannot sync.')
		expect(mountSyncSupport({ canSync: true })).toBeUndefined()
		expect(mountSyncSupport(undefined)).toBeUndefined()
		expect(mountSyncBlocker({ status: 'notSelected', message: 'No Mount selected.' }, undefined, false)).toBe('No Mount selected.')
		expect(mountSyncBlocker(ready, undefined, false)).toBe('The mount state is not known yet.')
		expect(mountSyncBlocker(ready, { parked: true, parking: false }, false)).toBe('The mount is parked.')
		expect(mountSyncBlocker(ready, { parked: false, parking: false }, true)).toBe('A command of the mount is in flight.')
		expect(mountSyncBlocker(ready, { parked: false, parking: false }, false)).toBeUndefined()
	})
})

test('the solution an image shows stays while the jobs of hundreds of other images are forgotten', () => {
	const s = state()
	setAnalysisImagesInUse(() => ['A'])
	handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'a1', imageId: 'A', state: 'completed', queuedAt: 1, summary: { outcome: 'solved' } as PlateSolveJob['summary'] }) })
	s.results.a1 = result({ jobId: 'a1', imageId: 'A' })
	// A solve again of A ends without a solution: A keeps showing the solution of a1.
	handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: 'a2', imageId: 'A', state: 'completed', queuedAt: 2, summary: { outcome: 'noSolution' } as PlateSolveJob['summary'] }) })

	// A camera operation solves every frame, each an image of its own.
	for (let i = 0; i < 300; i++) handlePlateSolvingEvent(s, { type: 'plateSolving:updated', job: job({ jobId: `f${i}`, imageId: `frame${i}`, state: 'completed', queuedAt: 10 + i }) })

	expect(Object.keys(s.jobs).length).toBeLessThanOrEqual(258)
	expect(selectedSolution(s, 'A', undefined)).toEqual(SOLUTION)
	setAnalysisImagesInUse(() => [])
})
