import type { CaptureFrameRegistry } from './captureframes'
import type { CameraCaptures, CapturedFrame, CaptureRequest } from './captures'
import { type FrameMeasurement, FrameMetricsAnalyzer, type FrameMetrics, type FrameSource } from './framemetrics.analysis'

// Frame Metrics: the stars, half-flux diameter, FWHM, eccentricity, signal-to-noise ratio, background, and noise of every
// light frame of a capture that asks for them (CaptureRequest.measure), measured on a worker (framemetrics.analysis.ts).
// The service is a frame sink of Camera Acquisition: it receives each light frame before the preview drops any, a saved
// frame once its file is written and a preview-only frame with its bytes, and it never holds a capture back. Each camera
// measures one frame at a time and only the newest frame waits: a frame that arrives while another waits replaces it, and
// is counted as skipped, so the work never grows with the cadence of a loop. A frame that cannot be measured is counted as
// failed and the next one is measured.
//
// A frame Live Stacking admits without masters is the very frame measured here, read, scaled, and detected alike, so it is
// measured once: its aggregates come from Live Stacking (LiveStacking.rawMeasurement) and are recorded as this service's
// own, outside its queue. Only the newest frame of a camera waits for Live Stacking, and only until the next frame of the
// camera arrives: Live Stacking may queue many saved frames, so a frame it has not answered by then is measured here, and so
// is every next frame until Live Stacking answers the newest one, which keeps the samples as fresh as the queue keeps them
// and the bytes held for Live Stacking to one frame per camera. A frame Live Stacking calibrates is another frame, never
// shared: it is measured here, as is one Live Stacking ends without measuring.
//
// The latest samples of each camera, with the counters, stay in memory for the graph of the camera tab and for the
// services that will act on them; every sample is also kept with the record of its frame (captureframes.ts), which a saved
// frame keeps across restarts, together with the thumbnail its measurement made. Nothing is ever plate-solved here.

// Samples kept per camera, the newest ones.
export const MAX_FRAME_METRICS_SAMPLES = 500

// Frames of a camera kept waiting for their file, the newest ones; a frame whose write never reports is dropped with them.
const MAX_AWAITING_FILES = 16

// Measured light frame of a camera.
export interface FrameMetricsSample {
	// Identity of the frame, the one of its capture frame record.
	readonly frameId: string
	// Id of the capture session that took it.
	readonly sessionId: string
	// Frame number within the session, from 1.
	readonly generation: number
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Exposure time the capture requested, in seconds.
	readonly exposure: number
	// Filter the header of the frame names; absent when it names none.
	readonly filter?: string
	// Aggregates of the frame.
	readonly metrics: FrameMetrics
}

// How the light frames of a camera fared since the server started.
export interface FrameMetricsCounters {
	// Frames measured.
	readonly measured: number
	// Frames replaced while waiting, never measured.
	readonly skipped: number
	// Frames whose measurement failed.
	readonly failed: number
}

// Samples and counters of a camera.
export interface FrameMetricsCamera {
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// How its frames fared.
	readonly counters: FrameMetricsCounters
	// Latest samples, oldest first, at most MAX_FRAME_METRICS_SAMPLES.
	readonly samples: readonly FrameMetricsSample[]
}

// Body of GET /api/frame-metrics.
export interface FrameMetricsSnapshot {
	// Every camera with a measured, skipped, or failed frame.
	readonly cameras: readonly FrameMetricsCamera[]
}

// Notification published when a frame of a camera was measured, skipped, or failed: its counters, and the sample of a
// measured frame.
export type FrameMetricsEvent = { readonly type: 'frameMetrics:updated'; readonly connectionId: string; readonly deviceId: string; readonly counters: FrameMetricsCounters; readonly sample?: FrameMetricsSample }

// Receiver of Frame Metrics events.
export type FrameMetricsListener = (event: FrameMetricsEvent) => void

// Light frame waiting for its measurement, with where it is read from.
interface QueuedFrame {
	readonly frame: CapturedFrame
	readonly source: FrameSource
}

// Measurements of a camera.
interface CameraMetrics {
	readonly connectionId: string
	readonly deviceId: string
	// Whether a frame of the camera is being measured.
	running: boolean
	// Newest frame waiting for the running measurement to end.
	waiting?: QueuedFrame
	// Saved frames whose file is not written yet, by frame id, oldest first.
	readonly awaitingFile: Map<string, CapturedFrame>
	// Latest samples, oldest first.
	readonly samples: FrameMetricsSample[]
	counters: FrameMetricsCounters
	// Newest frame waiting for the measurement Live Stacking gives of it, until it answers or the next frame arrives.
	shared?: SharedFrame
	// Whether Live Stacking fell behind the frames of the camera, which are then measured here until it answers the newest.
	behind: boolean
	// Id of the newest frame of the camera.
	latest?: string
}

// Raw measurements of the frames Live Stacking admits without masters (LiveStacking.rawMeasurement).
export type RawFrameMeasurements = { readonly rawMeasurement: (frameId: string) => Promise<FrameMeasurement | undefined> | undefined }

// Frame whose measurement Live Stacking may give, kept until it answers, or measured here.
interface SharedFrame {
	readonly frame: CapturedFrame
	// Bytes of a preview-only frame, measured here when Live Stacking answers none.
	readonly bytes?: Uint8Array<ArrayBuffer>
	// File of a saved frame, once written.
	path?: string
}

// Measures frames: the analyzer of the service, replaceable by tests.
export type FrameMeasurer = Pick<FrameMetricsAnalyzer, 'measure'> & Disposable

// Frame Metrics of the cameras of every open connection.
export class FrameMetricsService implements Disposable {
	// Measurements of each camera, by connection and device ids.
	readonly #cameras = new Map<string, CameraMetrics>()
	// Detaches the frame sink from the captures.
	readonly #detach: () => void
	// Whether the service was disposed, after which no frame is measured.
	#disposed = false

	// Creates the service: it listens to the light frames of captures, records each measurement with its frame in frames,
	// and publishes every change to listener synchronously; analyzer measures the frames, and live gives the measurement of
	// a frame Live Stacking measures raw.
	constructor(
		captures: Pick<CameraCaptures, 'listenFrames'>,
		readonly frames: Pick<CaptureFrameRegistry, 'measured'>,
		readonly listener: FrameMetricsListener,
		readonly analyzer: FrameMeasurer = new FrameMetricsAnalyzer(),
		readonly live?: RawFrameMeasurements,
	) {
		this.#detach = captures.listenFrames({
			wants: (_connectionId, _deviceId, request) => wants(request),
			captured: (frame, bytes) => this.#captured(frame, bytes),
			saved: (frameId, path) => this.#saved(frameId, path),
			saveFailed: (frameId) => this.#forget(frameId),
			gate: () => undefined,
			captureEnded: () => {},
		})
	}

	// Returns the samples and counters of every camera.
	snapshot(): FrameMetricsSnapshot {
		return { cameras: Array.from(this.#cameras.values(), summary) }
	}

	// Returns the latest samples of a camera, oldest first; empty when it has none.
	samples(connectionId: string, deviceId: string): readonly FrameMetricsSample[] {
		return this.#cameras.get(keyOf(connectionId, deviceId))?.samples ?? []
	}

	// Stops listening to the frames and terminates the idle workers; a measurement still running ends on its own, and no
	// frame is measured from then on, those Live Stacking answers late and those that waited included.
	[Symbol.dispose]() {
		this.#disposed = true
		this.#detach()
		this.analyzer[Symbol.dispose]()

		for (const camera of this.#cameras.values()) {
			camera.waiting = undefined
			camera.shared = undefined
		}
	}

	// Takes a light frame. The frame that waited for Live Stacking until now is measured here, since Live Stacking fell
	// behind; the new one waits for Live Stacking when it measures it raw and has not fallen behind, or is measured here: a
	// preview-only one queued with its bytes, a saved one once its file is written.
	#captured(frame: CapturedFrame, bytes?: Uint8Array<ArrayBuffer>) {
		const camera = this.#camera(frame.connectionId, frame.deviceId)
		const previous = camera.shared
		camera.latest = frame.frameId
		camera.shared = undefined

		if (previous) {
			camera.behind = true
			this.#measureHere(camera, previous)
		}

		const raw = this.live?.rawMeasurement(frame.frameId)

		if (raw) {
			void raw.then((measurement) => this.#answered(camera, frame.frameId, measurement))

			if (!camera.behind) {
				camera.shared = { frame, ...(bytes && { bytes }) }
				return
			}
		}

		this.#measureHere(camera, { frame, ...(bytes && { bytes }) })
	}

	// Measures a frame of a camera here: queued with its bytes or its file, or once its file is written.
	#measureHere(camera: CameraMetrics, { frame, bytes, path }: SharedFrame) {
		if (bytes) this.#enqueue({ frame, source: { kind: 'bytes', bytes } })
		else if (path) this.#enqueue({ frame, source: { kind: 'file', path } })
		else {
			camera.awaitingFile.set(frame.frameId, frame)
			if (camera.awaitingFile.size > MAX_AWAITING_FILES) camera.awaitingFile.delete(camera.awaitingFile.keys().next().value!)
		}
	}

	// Queues a saved frame once its file was written, or keeps its file for the frame waiting for Live Stacking.
	#saved(frameId: string, path: string) {
		for (const camera of this.#cameras.values()) {
			if (camera.shared?.frame.frameId === frameId) {
				camera.shared.path = path
				return
			}

			const frame = camera.awaitingFile.get(frameId)

			if (frame) {
				camera.awaitingFile.delete(frameId)
				this.#enqueue({ frame, source: { kind: 'file', path } })
				return
			}
		}
	}

	// Forgets a saved frame whose write failed.
	#forget(frameId: string) {
		for (const camera of this.#cameras.values()) {
			if (camera.shared?.frame.frameId === frameId) camera.shared = undefined
			camera.awaitingFile.delete(frameId)
		}
	}

	// Takes the answer of Live Stacking for a frame of a camera. An answer for the newest frame means Live Stacking caught
	// up, so the next frame may wait for it again. The measurement of the frame still waiting is recorded; when Live
	// Stacking gave none, the frame is measured here. An answer for a frame already measured here changes nothing.
	#answered(camera: CameraMetrics, frameId: string, measurement: FrameMeasurement | undefined) {
		if (this.#disposed) return
		if (camera.latest === frameId) camera.behind = false
		const shared = camera.shared
		if (shared?.frame.frameId !== frameId) return
		camera.shared = undefined

		if (measurement) this.#record(camera, shared.frame, measurement)
		else this.#measureHere(camera, shared)
	}

	// Measures a frame now, or keeps it as the one waiting, replacing and counting as skipped the frame that waited.
	#enqueue(queued: QueuedFrame) {
		if (this.#disposed) return
		const camera = this.#camera(queued.frame.connectionId, queued.frame.deviceId)

		if (!camera.running) {
			void this.#measure(camera, queued)
			return
		}

		if (camera.waiting) this.#count(camera, { skipped: camera.counters.skipped + 1 })
		camera.waiting = queued
	}

	// Measures a frame of a camera, records and publishes its outcome, then measures the frame that waited meanwhile.
	async #measure(camera: CameraMetrics, { frame, source }: QueuedFrame) {
		camera.running = true

		try {
			const measurement = await this.analyzer.measure(source)
			this.#record(camera, frame, measurement)
		} catch (error) {
			console.warn('frame metrics: a frame could not be measured', error)
			this.#count(camera, { failed: camera.counters.failed + 1 })
		} finally {
			camera.running = false
			const next = camera.waiting
			camera.waiting = undefined
			if (next && !this.#disposed) void this.#measure(camera, next)
		}
	}

	// Keeps the sample of a measured frame, records it with the frame, its thumbnail included, and publishes it.
	#record(camera: CameraMetrics, frame: CapturedFrame, { metrics, filter, thumbnail }: FrameMeasurement) {
		const { frameId, sessionId, generation, connectionId, deviceId, time, request } = frame
		const sample: FrameMetricsSample = { frameId, sessionId, generation, connectionId, deviceId, time, exposure: request.exposureTime, ...(filter && { filter }), metrics }
		camera.samples.push(sample)
		if (camera.samples.length > MAX_FRAME_METRICS_SAMPLES) camera.samples.splice(0, camera.samples.length - MAX_FRAME_METRICS_SAMPLES)
		camera.counters = { ...camera.counters, measured: camera.counters.measured + 1 }

		try {
			this.frames.measured(frameId, metrics, thumbnail)
		} catch (error) {
			console.warn('frame metrics: a measurement could not be recorded with its frame', error)
		}

		this.listener({ type: 'frameMetrics:updated', connectionId, deviceId, counters: camera.counters, sample })
	}

	// Replaces counters of a camera and publishes them.
	#count(camera: CameraMetrics, patch: Partial<FrameMetricsCounters>) {
		camera.counters = { ...camera.counters, ...patch }
		this.listener({ type: 'frameMetrics:updated', connectionId: camera.connectionId, deviceId: camera.deviceId, counters: camera.counters })
	}

	// Returns the measurements of a camera, creating them on its first frame.
	#camera(connectionId: string, deviceId: string) {
		const key = keyOf(connectionId, deviceId)
		let camera = this.#cameras.get(key)

		if (!camera) {
			camera = { connectionId, deviceId, running: false, awaitingFile: new Map(), samples: [], counters: { measured: 0, skipped: 0, failed: 0 }, behind: false }
			this.#cameras.set(key, camera)
		}

		return camera
	}
}

// Whether the light frames of a capture are measured.
function wants(request: CaptureRequest) {
	return request.measure === true
}

// Key of a camera of a connection.
function keyOf(connectionId: string, deviceId: string) {
	return `${connectionId}:${deviceId}`
}

// Returns what is published of the measurements of a camera.
function summary({ connectionId, deviceId, counters, samples }: CameraMetrics): FrameMetricsCamera {
	return { connectionId, deviceId, counters, samples }
}

// Routes of Frame Metrics.
export function createFrameMetricsRoutes(metrics: FrameMetricsService) {
	return {
		'/api/frame-metrics': {
			// Samples and counters of every camera; their changes arrive as frameMetrics:updated events.
			GET: () => Response.json(metrics.snapshot()),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
