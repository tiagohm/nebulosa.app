import type { CaptureFrameSummary, FrameMetrics, FrameMetricsSample, SequencerRunSnapshot } from 'api'

// Pure helpers of the night console of Tonight (web/src/tonight/RunConsole.tsx): the frames and measurements of a
// Sequencer run, or of a night run by hand, picked from the mirrors of the tab by a camera and a start, and the
// quantities of a measurement. A frame belongs to a run when its camera is the run's and its exposure was commanded at
// its start or later, which holds while one run images with a camera at a time, as the arbiter keeps it.

// Quantities of the latest frame the console reads out.
export type ConsoleQuantity = 'hfd' | 'stars' | 'eccentricity' | 'background'

// Returns whether a frame of a camera belongs to a run: of the run's camera, taken at its start or later.
function ofRun(run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>, connectionId: string, deviceId: string, time: number) {
	const { camera } = run.devices
	return camera.connectionId === connectionId && camera.deviceId === deviceId && time >= run.startedAt
}

// Returns the measurements of the frames of a run, oldest first.
export function runSamples(samples: readonly FrameMetricsSample[], run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>): FrameMetricsSample[] {
	return samples.filter((sample) => ofRun(run, sample.connectionId, sample.deviceId, sample.time))
}

// Returns the saved light frames of the captures of a run among frames, newest first.
export function runLights(frames: readonly CaptureFrameSummary[], run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>): CaptureFrameSummary[] {
	return frames.filter((frame) => frame.frameType === 'LIGHT' && frame.origin === 'capture' && ofRun(run, frame.connectionId, frame.deviceId, frame.time)).toSorted((a, b) => b.time - a.time)
}

// Returns the latest saved light frame of a capture of a run among frames, newest first or not; undefined without one.
export function runLastLight(frames: readonly CaptureFrameSummary[], run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>): CaptureFrameSummary | undefined {
	return runLights(frames, run).at(0)
}

// Returns a quantity of a measurement; undefined when it has none, such as an HFD without stars.
export function metricValue(metrics: FrameMetrics, quantity: ConsoleQuantity) {
	return metrics[quantity]
}
