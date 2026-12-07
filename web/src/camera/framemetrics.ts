import type { FrameMetricsCounters, FrameMetricsSample, FrameMetricsSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch } from '../http'
import { cameraKey } from './capture'

// Frame Metrics of the cameras, mirrored from the server: the latest samples and the counters of each camera, by camera
// key. The snapshot of GET /api/frame-metrics is fetched on every socket (re)open, and each frameMetrics:updated event
// adds its sample and replaces the counters. A refresh keeps the samples that arrived while it was in flight, and the
// counters only grow, so neither goes back.

// Samples kept per camera, the server's limit.
export const FRAME_METRICS_SAMPLES_KEPT = 500

// Frame Metrics of one camera.
export interface CameraFrameMetrics {
	// How its frames fared.
	counters: FrameMetricsCounters
	// Latest samples, oldest first.
	samples: FrameMetricsSample[]
}

// Frame Metrics of every camera.
export interface FrameMetricsRuntime {
	// Metrics of each camera, by camera key.
	cameras: Record<string, CameraFrameMetrics>
}

// Returns an empty store.
export function newFrameMetricsRuntime(): FrameMetricsRuntime {
	return { cameras: {} }
}

// Frame Metrics of the tab.
export const frameMetricsRuntime = proxy<FrameMetricsRuntime>(newFrameMetricsRuntime())

// Returns counters that never go below either of two, field by field.
function largest(a: FrameMetricsCounters, b: FrameMetricsCounters): FrameMetricsCounters {
	return { measured: Math.max(a.measured, b.measured), skipped: Math.max(a.skipped, b.skipped), failed: Math.max(a.failed, b.failed) }
}

// Keeps the newest FRAME_METRICS_SAMPLES_KEPT samples of a list, in place.
function cap(samples: FrameMetricsSample[]) {
	if (samples.length > FRAME_METRICS_SAMPLES_KEPT) samples.splice(0, samples.length - FRAME_METRICS_SAMPLES_KEPT)
}

// Applies a server event to the store; other events are ignored.
export function handleFrameMetricsEvent(state: FrameMetricsRuntime, event: ServerEvent) {
	if (event.type !== 'frameMetrics:updated') return
	const key = cameraKey(event.connectionId, event.deviceId)
	const camera = (state.cameras[key] ??= { counters: event.counters, samples: [] })
	camera.counters = largest(camera.counters, event.counters)

	if (event.sample && !camera.samples.some((sample) => sample.frameId === event.sample!.frameId)) {
		camera.samples.push(event.sample)
		cap(camera.samples)
	}
}

// Fetches the snapshot again and merges it with what the events brought meanwhile. A failed request keeps the store.
export async function refreshFrameMetrics(state: FrameMetricsRuntime, request: ApiFetch = browserFetch) {
	let snapshot: FrameMetricsSnapshot

	try {
		const response = await request('/api/frame-metrics')
		if (!response.ok) return
		snapshot = (await response.json()) as FrameMetricsSnapshot
	} catch {
		return
	}

	for (const { connectionId, deviceId, counters, samples } of snapshot.cameras) {
		const key = cameraKey(connectionId, deviceId)
		const known = state.cameras[key]
		const listed = new Set(samples.map((sample) => sample.frameId))
		const last = samples.at(-1)?.time ?? -Infinity
		const later = known?.samples.filter((sample) => !listed.has(sample.frameId) && sample.time > last) ?? []
		const merged = [...samples, ...later]
		cap(merged)
		state.cameras[key] = { counters: known ? largest(known.counters, counters) : counters, samples: merged }
	}
}
