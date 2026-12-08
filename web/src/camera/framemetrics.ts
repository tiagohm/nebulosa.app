import type { FrameMetricsCounters, FrameMetricsSample, FrameMetricsSnapshot, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch } from '../http'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey } from './capture'

// Frame Metrics of the cameras, mirrored from the server: the latest samples and the counters of each camera, by camera
// key. The snapshot of GET /api/frame-metrics is fetched on every socket (re)open, and each frameMetrics:updated event
// adds its sample and replaces the counters. The snapshot replaces what the tab knew, so a camera the server no longer
// reports, as after a restart, is forgotten and its counters start again; only a camera an event updated while the
// snapshot was in flight keeps the samples that arrived meanwhile and the larger counters.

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

// Refreshes of the snapshot, ordered against the events applied meanwhile, by camera key.
const refreshes = new SnapshotRefreshes()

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
	refreshes.updated(key)
	const camera = (state.cameras[key] ??= { counters: event.counters, samples: [] })
	camera.counters = largest(camera.counters, event.counters)

	if (event.sample && !camera.samples.some((sample) => sample.frameId === event.sample!.frameId)) {
		camera.samples.push(event.sample)
		cap(camera.samples)
	}
}

// Fetches the snapshot again and replaces the store with it, but for the cameras an event updated while it was in flight,
// whose samples that arrived meanwhile and larger counters are kept. A failed or superseded request keeps the store.
export async function refreshFrameMetrics(state: FrameMetricsRuntime, request: ApiFetch = browserFetch) {
	const token = refreshes.start()

	try {
		const response = await request('/api/frame-metrics')
		if (!response.ok || !refreshes.current(token)) return
		const snapshot = (await response.json()) as FrameMetricsSnapshot
		if (!refreshes.current(token)) return
		const cameras: Record<string, CameraFrameMetrics> = {}

		for (const { connectionId, deviceId, counters, samples } of snapshot.cameras) {
			const key = cameraKey(connectionId, deviceId)
			const known = refreshes.changed(key) ? state.cameras[key] : undefined
			const listed = new Set(samples.map((sample) => sample.frameId))
			const last = samples.at(-1)?.time ?? -Infinity
			const later = known?.samples.filter((sample) => !listed.has(sample.frameId) && sample.time > last) ?? []
			const merged = [...samples, ...later]
			cap(merged)
			cameras[key] = { counters: known ? largest(known.counters, counters) : counters, samples: merged }
		}

		// A camera the snapshot leaves out stays only when an event brought it meanwhile.
		for (const [key, camera] of Object.entries(state.cameras)) if (!(key in cameras) && refreshes.changed(key)) cameras[key] = camera
		state.cameras = cameras
	} catch {
		// The server is unreachable; the next socket open refreshes the metrics.
	} finally {
		refreshes.end(token)
	}
}
