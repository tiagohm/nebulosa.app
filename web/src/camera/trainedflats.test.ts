import { expect, test } from 'bun:test'
import type { TrainedFlat } from 'api'
import { proxy } from 'valtio'
import { forgetTrainedFlat, handleTrainedFlatEvent, loadTrainedFlats, type TrainedFlatMirror } from './trainedflats'

function newState() {
	return proxy<TrainedFlatMirror>({ values: {}, pending: {}, errors: {} })
}

function value(trainedId: string): TrainedFlat {
	return { trainedId, cameraId: 'camera', filterName: 'L', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', search: 'exposure', fixed: 40, found: 0.24, level: 25000, updatedAt: 0 }
}

test('loads the values of a camera, reloads them on its events only, and forgets one', async () => {
	const state = newState()
	const urls: string[] = []
	const request = (url: string, init?: RequestInit) => {
		urls.push(`${init?.method ?? 'GET'} ${url}`)
		return Promise.resolve(init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ values: [value('a'), value('b')] }))
	}

	await loadTrainedFlats(state, 'camera', request)
	expect(state.values.camera.map((entry) => entry.trainedId)).toEqual(['a', 'b'])

	handleTrainedFlatEvent(state, { type: 'flatWizard:trained', cameraId: 'other' }, request)
	expect(urls).toHaveLength(1)

	expect(await forgetTrainedFlat(state, value('a'), request)).toBeTrue()
	expect(urls.at(-1)).toBe('DELETE /api/flat-wizard/trained/a')
	expect(state.values.camera.map((entry) => entry.trainedId)).toEqual(['b'])
	expect(state.pending).toEqual({})

	expect(await forgetTrainedFlat(state, value('b'), () => Promise.resolve(Response.json({ error: 'Trained flat value not found', code: 'notFound' }, { status: 404 })))).toBeFalse()
	expect(state.errors.camera).toBe('Trained flat value not found')
})
