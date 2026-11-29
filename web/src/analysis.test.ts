import { expect, test } from 'bun:test'
import type { AnalysisJob } from 'api'
import { type AnalysisJobs, analysisElapsed, FetchedImages, MAX_FETCHED_IMAGES, trackJob } from './analysis'

function job(patch: Partial<AnalysisJob> & { readonly summary?: { readonly elapsed: number } } = {}) {
	return { jobId: 'job', imageId: 'image', state: 'queued', queuedAt: 0, ...patch } as const
}

test('a job takes no time before it starts, runs until now, and ends at its summary or its end', () => {
	expect(analysisElapsed(job(), 5000)).toBe(0)
	expect(analysisElapsed(job({ state: 'running', startedAt: 1000 }), 5000)).toBe(4000)
	expect(analysisElapsed(job({ state: 'failed', startedAt: 1000, endedAt: 3000 }), 5000)).toBe(2000)
	expect(analysisElapsed(job({ state: 'completed', startedAt: 1000, endedAt: 3000, summary: { elapsed: 1500 } }), 5000)).toBe(1500)
})

test('the jobs of images of their own stay bounded, the newest kept', () => {
	const state: AnalysisJobs<AnalysisJob, string> = { jobs: {}, latest: {}, results: {}, resultErrors: {} }

	// Every frame of a camera is its own image, each with one completed job and its result.
	for (let i = 0; i < 1000; i++) {
		trackJob(state, job({ jobId: `j${i}`, imageId: `frame${i}`, state: 'completed', queuedAt: i }), `frame${i}`)
		state.results[`j${i}`] = 'result'
	}

	expect(Object.keys(state.jobs).length).toBeLessThanOrEqual(257)
	expect(Object.keys(state.latest).length).toBeLessThanOrEqual(257)
	expect(Object.keys(state.results).length).toBeLessThanOrEqual(257)
	expect(state.latest.frame999).toBe('j999')
	expect(state.jobs.j0).toBeUndefined()
})

test('the images fetched stay bounded, the ones added longest ago forgotten first', () => {
	const fetched = new FetchedImages()
	for (let i = 0; i < MAX_FETCHED_IMAGES; i++) expect(fetched.add(`i${i}`)).toEqual([])

	// Adding an image again makes it the newest.
	fetched.add('i0')
	expect(fetched.add('new')).toEqual(['i1'])
	expect(fetched.has('i0')).toBeTrue()
	expect(fetched.has('i1')).toBeFalse()

	fetched.delete('new')
	expect(fetched.has('new')).toBeFalse()
})
