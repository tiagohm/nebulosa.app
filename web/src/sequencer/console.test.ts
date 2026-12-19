import { expect, test } from 'bun:test'
import type { CaptureFrameSummary, FrameMetricsSample } from 'api'
import { deviationFrom, runLastLight, runMedians, runSamples } from './console'

const RUN = { devices: { camera: { connectionId: 'c', deviceId: 'cam' } }, startedAt: 1000 }

function sample(frameId: string, time: number, hfd?: number, deviceId = 'cam'): FrameMetricsSample {
	return { frameId, sessionId: 's', generation: 1, connectionId: 'c', deviceId, time, exposure: 60, metrics: { stars: 100, background: 0.01, noise: 0.001, ...(hfd !== undefined && { hfd }) } }
}

function frame(frameId: string, time: number, patch: Partial<CaptureFrameSummary> = {}): CaptureFrameSummary {
	return { frameId, origin: 'capture', sequence: time, revision: 1, connectionId: 'c', deviceId: 'cam', cameraName: 'Camera', sessionId: 's', generation: 1, time, frameType: 'LIGHT', ...patch } as CaptureFrameSummary
}

test('the frames of a run are those of its camera from its start', () => {
	const samples = [sample('before', 999, 2), sample('a', 1000, 2), sample('other', 1500, 9, 'guide'), sample('b', 2000, 4)]
	expect(runSamples(samples, RUN).map((each) => each.frameId)).toEqual(['a', 'b'])
	expect(runLastLight([frame('b', 2000), frame('flat', 3000, { frameType: 'FLAT' }), frame('focus', 3500, { origin: 'autofocus' }), frame('a', 1000), frame('old', 500)], RUN)?.frameId).toBe('b')
	expect(runLastLight([frame('old', 500)], RUN)).toBeUndefined()
})

test('the medians of a run leave out the frames without a value, and a deviation is relative to the median', () => {
	const medians = runMedians([sample('a', 1000, 2), sample('b', 2000, 4), sample('c', 3000)])
	expect(medians).toEqual({ hfd: 3, stars: 100, background: 0.01 })
	expect(deviationFrom(3.3, medians.hfd)).toBeCloseTo(0.1, 9)
	expect(deviationFrom(undefined, 3)).toBeUndefined()
	expect(deviationFrom(1, 0)).toBeUndefined()
})
