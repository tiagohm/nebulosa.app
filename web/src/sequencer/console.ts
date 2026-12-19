import type { CaptureFrameSummary, FrameMetrics, FrameMetricsSample, SequencerRunSnapshot } from 'api'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'

// Pure helpers of the night console of a Sequencer run (RunConsole.tsx): the frames and measurements of the run, picked
// from the mirrors of the tab by the run's camera and start, the medians of the run, and how the latest frame compares
// with them. A frame belongs to the run when its camera is the run's and its exposure was commanded at its start or
// later, which holds while one run images with a camera at a time, as the arbiter keeps it.

// Quantities of the latest frame the console reads out.
export type ConsoleQuantity = 'hfd' | 'stars' | 'eccentricity' | 'background'

// Medians of the measured frames of a run, by quantity; a quantity no frame has is absent.
export type RunMedians = Partial<Readonly<Record<ConsoleQuantity, number>>>

// Returns whether a frame of a camera belongs to a run: of the run's camera, taken at its start or later.
function ofRun(run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>, connectionId: string, deviceId: string, time: number) {
	const { camera } = run.devices
	return camera.connectionId === connectionId && camera.deviceId === deviceId && time >= run.startedAt
}

// Returns the measurements of the frames of a run, oldest first.
export function runSamples(samples: readonly FrameMetricsSample[], run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>): FrameMetricsSample[] {
	return samples.filter((sample) => ofRun(run, sample.connectionId, sample.deviceId, sample.time))
}

// Returns the latest saved light frame of a capture of a run among frames, newest first or not; undefined without one.
export function runLastLight(frames: readonly CaptureFrameSummary[], run: Pick<SequencerRunSnapshot, 'devices' | 'startedAt'>): CaptureFrameSummary | undefined {
	let latest: CaptureFrameSummary | undefined

	for (const frame of frames) {
		if (frame.frameType !== 'LIGHT' || frame.origin !== 'capture' || !ofRun(run, frame.connectionId, frame.deviceId, frame.time)) continue
		if (!latest || frame.time > latest.time) latest = frame
	}

	return latest
}

// Returns a quantity of a measurement; undefined when it has none, such as an HFD without stars.
export function metricValue(metrics: FrameMetrics, quantity: ConsoleQuantity) {
	return metrics[quantity]
}

// Returns the medians of the measurements of a run.
export function runMedians(samples: readonly Pick<FrameMetricsSample, 'metrics'>[]): RunMedians {
	const medians: Partial<Record<ConsoleQuantity, number>> = {}

	for (const quantity of ['hfd', 'stars', 'eccentricity', 'background'] as const) {
		const values = samples.flatMap(({ metrics }) => {
			const value = metricValue(metrics, quantity)
			return value === undefined ? [] : [value]
		})
		if (values.length > 0) medians[quantity] = medianOf(values.sort((a, b) => a - b))
	}

	return medians
}

// Returns how far a value is from the median of the run, as a fraction of the median (0.1 is 10% above); undefined without
// a median, or with a median of zero.
export function deviationFrom(value: number | undefined, median: number | undefined) {
	return value === undefined || median === undefined || median === 0 ? undefined : value / median - 1
}
