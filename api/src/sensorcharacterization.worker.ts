import { characterizeFiles, measureLevelFile, type SensorWorkerRequest, type SensorWorkerResponse } from './sensorcharacterization.analysis'

// Worker thread of the Sensor Characterization analysis: the level of one frame, or the characterization of every frame
// of a session, read from disk in the digital numbers of the camera. The decoded images live only for one job. A job
// cannot be interrupted: the service terminates the worker to cancel one, or when it runs out of time.

declare const self: Worker

// Runs the job of a request and posts its outcome.
async function handle(request: SensorWorkerRequest): Promise<void> {
	let response: SensorWorkerResponse

	try {
		response = request.kind === 'level' ? { jobId: request.jobId, status: 'level', result: await measureLevelFile(request.path) } : { jobId: request.jobId, status: 'characterized', result: await characterizeFiles(request.request) }
	} catch (error) {
		response = { jobId: request.jobId, status: 'failed', error: Error.isError(error) ? error.message : String(error) }
	}

	self.postMessage(response, [])
}

self.addEventListener('message', (event: MessageEvent<SensorWorkerRequest>) => void handle(event.data))
