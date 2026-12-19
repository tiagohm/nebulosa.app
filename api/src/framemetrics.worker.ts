import { type FrameMetricsWorkerRequest, type FrameMetricsWorkerResponse, measureFrameSource } from './framemetrics.analysis'

// Worker thread of Frame Metrics. It measures one light frame at a time, read from its file or from the bytes transferred
// to it, and answers only the aggregates and a small JPEG thumbnail, whose bytes it transfers. The decoded image lives
// only for one job, so memory never grows with the frames of a capture. A job cannot be interrupted: the service
// terminates the worker when it runs out of time.

declare const self: Worker

// Measures the frame of a request and posts the outcome.
async function handle({ jobId, source }: FrameMetricsWorkerRequest): Promise<void> {
	let response: FrameMetricsWorkerResponse

	try {
		response = { jobId, status: 'measured', result: await measureFrameSource(source) }
	} catch (error) {
		response = { jobId, status: 'failed', error: Error.isError(error) ? error.message : String(error) }
	}

	self.postMessage(response, response.status === 'measured' && response.result.thumbnail ? [response.result.thumbnail.buffer] : [])
}

self.addEventListener('message', (event: MessageEvent<FrameMetricsWorkerRequest>) => void handle(event.data))
