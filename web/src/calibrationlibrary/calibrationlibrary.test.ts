import { describe, expect, test } from 'bun:test'
import type { CalibrationJobSummary, CalibrationLibrarySnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { buildMaster, type CalibrationLibraryRuntime, deleteCalibrationMaster, handleCalibrationLibraryEvent, jobEnded, latestGroupJob, loadCalibrationGroups, loadCalibrationMaster, loadCalibrationSources, loadFlatCorrections, refreshCalibrationLibrary } from './calibrationlibrary'

function runtime() {
	return proxy<CalibrationLibraryRuntime>({ jobs: {}, changes: 0, loading: {}, pending: {}, errors: {} })
}

function snapshot(epoch: string, revision: number, activeJobs: readonly CalibrationJobSummary[] = []): CalibrationLibrarySnapshot {
	return { epoch, revision, frames: {}, framesByKind: {}, masters: {}, mastersByKind: {}, cameras: [], activeJobs, recentJobs: [] }
}

function job(jobId: string, state: CalibrationJobSummary['state'], updatedAt: number): CalibrationJobSummary {
	return { jobId, type: 'master', state, createdAt: 1, updatedAt, automatic: false, progress: { framesValidated: 0, rowsCombined: 0, rowsTotal: 0, bytesWritten: 0 } }
}

describe('events', () => {
	test('a snapshot older than the one applied is dropped', () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:changed', revision: 5, summary: snapshot('a', 5) })
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:changed', revision: 4, summary: snapshot('a', 4) })
		expect(state.summary?.revision).toBe(5)
	})

	test('a new process replaces everything, whatever its counter says', () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 1, job: job('old', 'queued', 1) })
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:changed', revision: 50, summary: snapshot('a', 50) })
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:changed', revision: 1, summary: snapshot('b', 1) })
		expect(state.summary?.epoch).toBe('b')
		expect(state.jobs.old).toBeUndefined()
	})

	test('a late job event never takes a job back', () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 2, job: job('j', 'integrating', 20) })
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 1, job: job('j', 'queued', 10) })
		expect(state.jobs.j.state).toBe('integrating')
	})

	test('a snapshot taken before a job ended never brings it back running', async () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:changed', revision: 3, summary: snapshot('a', 3, [job('j', 'integrating', 10)]) })
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 4, job: job('j', 'completed', 20) })
		await refreshCalibrationLibrary(state, () => Promise.resolve(Response.json(snapshot('a', 3, [job('j', 'integrating', 10)]))))
		expect(state.jobs.j.state).toBe('completed')
	})

	test('a job that ends asks the views to fetch again, and one in progress does not', () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 1, job: job('j', 'integrating', 1) })
		expect(state.changes).toBe(0)
		handleCalibrationLibraryEvent(state, { type: 'calibrationLibrary:jobUpdated', epoch: 'a', revision: 2, job: job('j', 'completed', 2) })
		expect(state.changes).toBe(1)
		expect(jobEnded(job('j', 'failed', 1))).toBeTrue()
		expect(jobEnded(job('j', 'publishing', 1))).toBeFalse()
	})

	test('other events are ignored', () => {
		const state = runtime()
		handleCalibrationLibraryEvent(state, { type: 'connection:close' } as unknown as ServerEvent)
		expect(state.changes).toBe(0)
	})
})

describe('groups', () => {
	test('follows the latest master job of a group, and never an import', () => {
		const older = { ...job('a', 'failed', 1), groupId: 'g', createdAt: 1 }
		const newer = { ...job('b', 'integrating', 2), groupId: 'g', createdAt: 2 }
		const other = { ...job('c', 'queued', 3), groupId: 'h', createdAt: 3 }
		const scan = { ...job('d', 'validating', 4), type: 'import' as const, createdAt: 4 }
		expect(latestGroupJob({ a: older, b: newer, c: other, d: scan }, 'g')).toBe(newer)
		expect(latestGroupJob({ c: other }, 'g')).toBeUndefined()
	})
})

describe('requests', () => {
	test('a list stays loading until its own page answered, whatever another list answers', async () => {
		const state = runtime()
		const sources = Promise.withResolvers<Response>()
		const page = { items: [], total: 0 }

		const frames = loadCalibrationSources(state, {}, 0, () => sources.promise)
		await loadCalibrationGroups(state, {}, 0, () => Promise.resolve(Response.json(page)))
		expect(state.loading).toEqual({ groups: false, sources: true })

		sources.resolve(Response.json(page))
		await frames
		expect(state.loading.sources).toBeFalse()
	})

	test('a refresh brings a job created elsewhere', async () => {
		const state = runtime()
		await refreshCalibrationLibrary(state, () => Promise.resolve(Response.json(snapshot('a', 3, [job('j', 'queued', 1)]))))
		expect(state.jobs.j.state).toBe('queued')
	})

	test('a page that arrives after a newer request is dropped', async () => {
		const state = runtime()
		const resolvers: ((response: Response) => void)[] = []

		const request = (() => {
			const { promise, resolve } = Promise.withResolvers<Response>()
			resolvers.push(resolve)
			return promise
		}) as unknown as typeof fetch

		const first = loadCalibrationGroups(state, {}, 0, request)
		const second = loadCalibrationGroups(state, {}, 1, request)
		resolvers[1](Response.json({ items: [], total: 2 }))
		resolvers[0](Response.json({ items: [], total: 1 }))
		await Promise.all([first, second])
		expect(state.groups?.total).toBe(2)
	})

	test('the corrections of a flat are the dark-flats then the biases, and a kind that fails offers none', async () => {
		const urls: string[] = []
		const request = ((url: string) => {
			urls.push(url)
			return Promise.resolve(url.includes('kind=bias') ? Response.json({ error: 'Busy', code: 'busy' }, { status: 503 }) : Response.json({ items: [{ masterId: 1 }], total: 1 }))
		}) as unknown as typeof fetch

		expect(await loadFlatCorrections(request)).toEqual([{ masterId: 1 }] as never)
		expect(urls).toEqual(['/api/calibration-library/masters?kind=darkFlat&limit=100', '/api/calibration-library/masters?kind=bias&limit=100'])
		expect(await loadFlatCorrections(() => Promise.reject(new Error('offline')))).toEqual([])
	})

	test('a refused master leaves its reason', async () => {
		const state = runtime()
		await buildMaster(state, 'group', { groupId: 'g' }, () => Promise.resolve(Response.json({ error: 'Gain differs', code: 'incompatibleFrames' }, { status: 409 })))
		expect(state.errors.group).toBe('Gain differs')
		expect(state.pending.group).toBeUndefined()
	})
})

describe('details', () => {
	test('the master selected last is shown, whichever answer arrives first', async () => {
		const state = runtime()
		const answers = new Map<string, PromiseWithResolvers<Response>>()
		const request = ((url: string) => {
			const answer = Promise.withResolvers<Response>()
			answers.set(url, answer)
			return answer.promise
		}) as typeof fetch

		const first = loadCalibrationMaster(state, 1, request)
		const second = loadCalibrationMaster(state, 2, request)
		answers.get('/api/calibration-library/masters/2')!.resolve(Response.json({ masterId: 2 }))
		await second
		answers.get('/api/calibration-library/masters/1')!.resolve(Response.json({ masterId: 1 }))
		await first

		expect(state.master?.masterId).toBe(2)
	})

	test('a record the server no longer knows is reported gone, and an unreachable server is not', async () => {
		const state = runtime()
		const missing = (() => Promise.resolve(new Response(null, { status: 404 }))) as unknown as typeof fetch
		const unreachable = (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch
		const found = (() => Promise.resolve(Response.json({ masterId: 3 }))) as unknown as typeof fetch

		expect(await loadCalibrationMaster(state, 3, found)).toBeFalse()
		expect(state.master?.masterId).toBe(3)
		expect(await loadCalibrationMaster(state, 3, unreachable)).toBeFalse()
		expect(await loadCalibrationMaster(state, 3, missing)).toBeTrue()
		expect(state.master).toBeUndefined()
		expect(await loadCalibrationMaster(state, undefined, missing)).toBeFalse()
	})

	test('a record this tab is deleting is not fetched again by the change its deletion causes', async () => {
		const state = runtime()
		const requested: string[] = []
		const deletion = Promise.withResolvers<Response>()
		const request = ((url: string, init?: RequestInit) => {
			requested.push(`${init?.method ?? 'GET'} ${url}`)
			return init?.method === 'DELETE' ? deletion.promise : Promise.resolve(Response.json({ masterId: 5 }))
		}) as typeof fetch

		await loadCalibrationMaster(state, 5, request)
		const deleted = deleteCalibrationMaster(state, 5, request)
		await loadCalibrationMaster(state, 5, request)
		deletion.resolve(Response.json({}))
		expect(await deleted).toEqual({})

		expect(requested).toEqual(['GET /api/calibration-library/masters/5', 'DELETE /api/calibration-library/masters/5'])
		expect(state.master?.masterId).toBe(5)
		expect(state.pending).toEqual({})
	})
})
