import type { FlatSequenceSample } from 'nebulosa/src/imaging/analysis/flat/sequence'
import type { FlatAnalysis, FlatFrame, FlatSequenceOptions } from 'nebulosa/src/imaging/analysis/flat/types'
import { runPooledWorkerJob, WorkerPool } from './workerjob'

// Measurement of Flat Wizard frames: the toolkit's flat analysis on a worker of its own
// (`flatwizard.worker.ts`), reading the acquired FITS file in the digital-number scale of its source. The
// viewer's documents are normalized for display and never reach this path, so every level, clipping fraction,
// and target check is in the DN the camera wrote. Only compact results cross back to the server thread: the
// single-frame analysis without maps and, for a final frame, the reduced temporal sample that replaces its
// image in the sequence analysis. Measurements run one at a time, in arrival order; a cancelled or timed out
// one terminates its worker. No device is held and no file is modified.

// Acquisition context of a frame, everything a FlatFrame carries besides its image: identity, exposure in
// seconds, timestamp in Unix milliseconds, filter, illumination, CFA offset, and operating point.
export type FlatFrameContext = Omit<FlatFrame, 'image'>

// Single-frame analysis options of a run: target ranges, effective clipping limits in DN, criteria, tiles,
// and planes. Full-resolution maps and artifacts are never produced.
export type FlatMeasurementOptions = NonNullable<FlatSequenceOptions['analysis']>

// Result of measuring one frame.
export interface FlatFrameMeasurement {
	// Single-frame analysis in DN, without maps.
	readonly analysis: FlatAnalysis
	// Reduced temporal sample, present only when it was requested for a final frame.
	readonly sample?: FlatSequenceSample
}

// Request to the Flat Wizard worker.
export interface FlatWorkerRequest {
	// Id of the job, echoed by the response.
	readonly jobId: string
	// Absolute path of the FITS file to read; it is only read.
	readonly path: string
	// Acquisition context of the frame.
	readonly context: FlatFrameContext
	// Single-frame analysis options.
	readonly options: FlatMeasurementOptions
	// Whether to keep the temporal sample of a final frame.
	readonly sample: boolean
}

// Response of the Flat Wizard worker.
export type FlatWorkerResponse = { readonly jobId: string; readonly status: 'measured'; readonly result: FlatFrameMeasurement } | { readonly jobId: string; readonly status: 'failed'; readonly error: string }

// Time a measurement may run, in milliseconds, before its worker is terminated. It covers reading the file
// and the robust statistics of a large sensor with margin.
export const MEASUREMENT_TIMEOUT = 120000

// Worker thread of the measurement. `unref` is a Bun extension that the DOM Worker type lacks.
type FlatWorker = Worker & Pick<Bun.Worker, 'unref'>

// Starts a measurement worker; injectable so tests can observe the worker lifecycle.
export type FlatWorkerFactory = () => FlatWorker

// Measures acquired flat frames in digital numbers.
export class FlatWizardAnalyzer {
	// Workers kept between measurements; a cancelled, timed out, or crashed measurement terminates its worker.
	readonly #workers = new WorkerPool(() => this.startWorker())
	// Settles when the previous measurement ended; measurements run one at a time.
	#queue: Promise<unknown> = Promise.resolve()

	// Creates the analyzer; timeout bounds every measurement in milliseconds and startWorker creates workers.
	constructor(
		readonly timeout: number = MEASUREMENT_TIMEOUT,
		readonly startWorker: FlatWorkerFactory = startFlatWorker,
	) {}

	// Measures the FITS file at path with the frame context and options; sample also keeps the temporal sample
	// of a final frame. Resolves the measurement; rejects when the file is not a readable FITS image, the
	// worker failed or timed out, or signal aborted it.
	measure(path: string, context: FlatFrameContext, options: FlatMeasurementOptions, sample: boolean, signal: AbortSignal): Promise<FlatFrameMeasurement> {
		const run = this.#queue.then(() => this.#measure({ jobId: Bun.randomUUIDv7(), path, context, options, sample }, signal))
		this.#queue = run.catch(() => undefined)
		return run
	}

	// Terminates the idle workers. Measurements still queued run on a new worker, terminated once they end.
	dispose() {
		this.#workers[Symbol.dispose]()
	}

	// Same as dispose, so the analyzer can be scoped with `using`.
	[Symbol.dispose]() {
		this.dispose()
	}

	// Runs one measurement on a worker of the pool. A measurement that threw leaves its worker usable; a crash, a timeout,
	// or a cancel does not, since a measurement cannot be interrupted.
	async #measure(request: FlatWorkerRequest, signal: AbortSignal): Promise<FlatFrameMeasurement> {
		signal.throwIfAborted()

		return await runPooledWorkerJob<FlatWorkerResponse, FlatFrameMeasurement>({
			pool: this.#workers,
			request,
			signal,
			timeout: this.timeout,
			timedOut: () => new Error(`The flat measurement did not finish within ${this.timeout / 1000} s`),
			crashed: (event) => new Error(`The flat measurement worker died: ${event.message}`),
			cancelled: () => (Error.isError(signal.reason) ? signal.reason : new Error(String(signal.reason))),
			receive: (response, { resolve, reject }) => {
				if (response.jobId !== request.jobId) return
				if (response.status === 'measured') resolve(response.result)
				else reject(new Error(`The flat measurement failed: ${response.error}`))
			},
		})
	}
}

// Starts a measurement worker. The compiled executable defines the embedded path of the worker (see
// app/build.ts); elsewhere it is resolved next to this module.
function startFlatWorker(): FlatWorker {
	const worker = new Worker(process.env.NEBULOSA_FLATWIZARD_WORKER ?? new URL('./flatwizard.worker.ts', import.meta.url)) as FlatWorker
	// An idle worker must not keep the process alive on its own.
	worker.unref()
	return worker
}
