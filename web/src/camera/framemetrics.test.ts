import { expect, test } from 'bun:test'
import type { FrameMetricsCounters, FrameMetricsSample } from 'api'
import { FRAME_METRICS_SAMPLES_KEPT, handleFrameMetricsEvent, newFrameMetricsRuntime, refreshFrameMetrics } from './framemetrics'
import { hfdSegments, sampleFilters } from './FrameMetricsGraph'

function sample(generation: number, patch: Partial<FrameMetricsSample> = {}): FrameMetricsSample {
	return { frameId: `s:${generation}`, sessionId: 's', generation, connectionId: 'c', deviceId: 'cam', time: generation, exposure: 1, metrics: { stars: 10, hfd: 2, background: 0, noise: 0 }, ...patch }
}

function counters(measured: number, skipped = 0, failed = 0): FrameMetricsCounters {
	return { measured, skipped, failed }
}

test('an event adds its sample once, keeps the latest ones, and the counters never go back', () => {
	const state = newFrameMetricsRuntime()
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(1), sample: sample(1) })
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(1), sample: sample(1) })
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(0, 2) })
	expect(state.cameras['c:cam']).toEqual({ counters: counters(1, 2), samples: [sample(1)] })

	for (let generation = 2; generation <= FRAME_METRICS_SAMPLES_KEPT + 5; generation++) handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(generation), sample: sample(generation) })
	expect(state.cameras['c:cam'].samples).toHaveLength(FRAME_METRICS_SAMPLES_KEPT)
	expect(state.cameras['c:cam'].samples.at(-1)?.generation).toBe(FRAME_METRICS_SAMPLES_KEPT + 5)
})

test('a refresh keeps the samples that arrived while it was in flight', async () => {
	const state = newFrameMetricsRuntime()
	const response = Promise.withResolvers<Response>()
	const refreshing = refreshFrameMetrics(state, () => response.promise)
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(3), sample: sample(3) })
	response.resolve(Response.json({ cameras: [{ connectionId: 'c', deviceId: 'cam', counters: counters(2, 1), samples: [sample(1), sample(2)] }] }))
	await refreshing
	expect(state.cameras['c:cam']).toEqual({ counters: counters(3, 1), samples: [sample(1), sample(2), sample(3)] })

	// A failed request keeps the store.
	await refreshFrameMetrics(state, () => Promise.resolve(new Response(null, { status: 500 })))
	expect(state.cameras['c:cam'].samples).toHaveLength(3)
})

test('a snapshot of a restarted server forgets the cameras it no longer reports and their counters', async () => {
	const state = newFrameMetricsRuntime()
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'cam', counters: counters(5, 3, 1), sample: sample(5) })
	handleFrameMetricsEvent(state, { type: 'frameMetrics:updated', connectionId: 'c', deviceId: 'other', counters: counters(2), sample: sample(2, { deviceId: 'other' }) })
	await refreshFrameMetrics(state, () => Promise.resolve(Response.json({ cameras: [{ connectionId: 'c', deviceId: 'cam', counters: counters(1), samples: [sample(1)] }] })))
	expect(state.cameras).toEqual({ 'c:cam': { counters: counters(1), samples: [sample(1)] } })
})

test('the graph splits the HFD where a frame has none, and lists the filters in order', () => {
	const samples = [sample(1, { filter: 'L' }), sample(2, { metrics: { stars: 0, background: 0, noise: 0 } }), sample(3, { filter: 'R' }), sample(4, { filter: 'L' })]
	expect(hfdSegments(samples)).toEqual([
		[[0, 2]],
		[
			[2, 2],
			[3, 2],
		],
	])
	expect(sampleFilters(samples)).toEqual(['L', 'R'])
})
