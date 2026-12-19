import { writeImageToFormat } from 'nebulosa/src/imaging/model/image'
import type { DigitalImage, Image } from 'nebulosa/src/imaging/model/types'
import { calibrationMasterImage } from 'nebulosa/src/imaging/processing/calibration'
import { downsample } from 'nebulosa/src/imaging/processing/geometry'
import { stf } from 'nebulosa/src/imaging/processing/stf'
import { autoStf } from 'nebulosa/src/imaging/processing/stf.presets'
import { measureSubframeQuality, type SubframeQualityMetrics } from 'nebulosa/src/imaging/processing/subframe.selector'
import { type DetectedStar, detectStars } from 'nebulosa/src/imaging/stars/detector'
import { textKeyword } from 'nebulosa/src/io/formats/fits/util'
import { isXisf } from 'nebulosa/src/io/formats/xisf/xisf'
import { bufferSource } from 'nebulosa/src/io/io'
import { digitalFullScale } from './calibrationlibrary.sources'
import { readDigital, readDigitalFrom } from './imagestacking.analysis'
import { runPooledWorkerJob, WorkerPool } from './workerjob'

// Measurement of one light frame for Frame Metrics (framemetrics.ts), run on a worker of its own
// (`framemetrics.worker.ts`): the frame is read in digital numbers from its file or from the bytes the driver sent,
// normalized to the full scale of its sample format, and measured with the toolkit's star detector and subframe quality
// metrics. Live Stacking detects the stars of its frames with detectFrameStars too, so a frame it takes without masters is
// measured exactly as here and its aggregates (frameMetricsOf) stand for this measurement. The same pass makes a small JPEG
// thumbnail of the frame, for appearance only. Only the aggregates and the thumbnail leave the worker, so the main thread
// never holds the pixels. Sizes are pixels of the frame; background and noise are fractions of its full scale.

// Most stars detected in a frame, the toolkit's default.
const DETECTED_STARS = 500

// Smallest signal-to-noise ratio of a detected star.
const DETECTION_MIN_SNR = 5

// Time a measurement may run, in milliseconds, before its worker is terminated.
export const MEASUREMENT_TIMEOUT = 60000

// Longest side of a thumbnail, in pixels: a frame is reduced by the smallest integer factor that brings it to this size or
// below, enough for the cards of the frame strip of a camera tab at twice their size.
export const THUMBNAIL_SIZE = 192

// JPEG quality of a thumbnail, 0 to 100: a few kilobytes for an image that is only looked at.
const THUMBNAIL_QUALITY = 70

// Aggregates of a light frame. A median that cannot be measured, such as without stars, is absent.
export interface FrameMetrics {
	// Stars detected.
	readonly stars: number
	// Median half-flux diameter of the stars, in pixels.
	readonly hfd?: number
	// Median full width at half maximum of the stars, in pixels.
	readonly fwhm?: number
	// Median eccentricity of the stars, from 0 (round) toward 1 (elongated).
	readonly eccentricity?: number
	// Median signal-to-noise ratio of the stars.
	readonly snr?: number
	// Sky background, as a fraction of the full scale of the frame, in [0, 1].
	readonly background: number
	// Noise of the background, as a fraction of the full scale of the frame.
	readonly noise: number
}

// What a worker measures: the frame, the filter its header names, if any, and its thumbnail.
export interface FrameMeasurement {
	// Aggregates of the frame.
	readonly metrics: FrameMetrics
	// Filter named by the FILTER keyword of the header; absent when it names none.
	readonly filter?: string
	// JPEG thumbnail of the frame (frameThumbnail); absent when it could not be made, or for a measurement Live Stacking gave.
	readonly thumbnail?: Uint8Array<ArrayBuffer>
}

// Where the frame of a measurement is read from: its saved file, or the bytes of a frame that was not saved.
export type FrameSource = { readonly kind: 'file'; readonly path: string } | { readonly kind: 'bytes'; readonly bytes: Uint8Array<ArrayBuffer> }

// Message that starts a measurement on a worker.
export interface FrameMetricsWorkerRequest {
	// Identity of the job, repeated by its answer.
	readonly jobId: string
	// Frame to measure.
	readonly source: FrameSource
}

// Answer of a worker to a measurement.
export type FrameMetricsWorkerResponse = { readonly jobId: string; readonly status: 'measured'; readonly result: FrameMeasurement } | { readonly jobId: string; readonly status: 'failed'; readonly error: string }

// Worker running measurements, which an idle one must not keep the process alive.
type FrameMetricsWorker = Worker & Pick<Bun.Worker, 'unref'>

// Starts a measurement worker; injectable so tests can hold or replace the measurements.
export type FrameMetricsWorkerFactory = () => FrameMetricsWorker

// Returns a value only when it is a finite number.
function finite(value: number | undefined) {
	return value !== undefined && Number.isFinite(value) ? value : undefined
}

// Detects the stars of a frame normalized to its full scale, the brightest first, as every measurement of a light frame
// does: Frame Metrics and Live Stacking.
export function detectFrameStars(image: Image): DetectedStar[] {
	return detectStars(image, { maxStars: DETECTED_STARS, minSNR: DETECTION_MIN_SNR })
}

// Returns the aggregates of a frame from the number of its stars and the subframe quality measured over them. Never
// answers Infinity or NaN; a median without stars is absent.
export function frameMetricsOf(stars: number, quality: SubframeQualityMetrics): FrameMetrics {
	const hfd = stars > 0 ? finite(quality.medianHFD) : undefined
	const fwhm = finite(quality.medianFWHM)
	const eccentricity = finite(quality.medianEccentricity)
	const snr = stars > 0 ? finite(quality.medianSNR) : undefined

	return {
		stars,
		...(hfd !== undefined && { hfd }),
		...(fwhm !== undefined && { fwhm }),
		...(eccentricity !== undefined && { eccentricity }),
		...(snr !== undefined && { snr }),
		background: finite(quality.estimatedBackground) ?? 0,
		noise: finite(quality.noise) ?? 0,
	}
}

// Returns the JPEG thumbnail of a frame normalized to its full scale, which is not modified: the frame reduced by an area
// average to at most THUMBNAIL_SIZE pixels on its longest side, a raw CFA mosaic by an even factor so that whole Bayer
// cells average into a mono luminance, then auto stretched with one curve linked across its channels. For appearance only:
// nothing measures it.
export function frameThumbnail(image: Image): Uint8Array<ArrayBuffer> {
	const { width, height, bayer } = image.metadata
	let factor = Math.max(1, Math.ceil(Math.max(width, height) / THUMBNAIL_SIZE))
	if (bayer !== undefined) factor += factor & 1
	const thumbnail = downsample(image, Math.min(factor, width, height))
	const [midtone, shadow, highlight] = autoStf(thumbnail)
	stf(thumbnail, midtone, shadow, highlight)
	const jpeg = writeImageToFormat(thumbnail, 'jpeg', { jpeg: { quality: THUMBNAIL_QUALITY } })!
	return jpeg.byteOffset === 0 && jpeg.byteLength === jpeg.buffer.byteLength ? new Uint8Array(jpeg.buffer as ArrayBuffer) : new Uint8Array(jpeg)
}

// Measures a light frame read in digital numbers: the image normalized to the full scale of its sample format, its stars
// detected, the medians of their measures, and its thumbnail. A thumbnail that cannot be made is left out, and never fails
// the measurement.
export function measureFrame(light: DigitalImage): FrameMeasurement {
	const image = calibrationMasterImage(light, digitalFullScale(light.metadata.bitpix))
	const stars = detectFrameStars(image)
	const metrics = frameMetricsOf(stars.length, measureSubframeQuality({ image, stars }))
	const filter = textKeyword(light.header, 'FILTER').trim()
	let thumbnail: Uint8Array<ArrayBuffer> | undefined

	try {
		thumbnail = frameThumbnail(image)
	} catch (error) {
		console.warn('frame metrics: the thumbnail of a frame could not be made', error)
	}

	return { metrics, ...(filter && { filter }), ...(thumbnail && { thumbnail }) }
}

// Reads the frame of a source in digital numbers and measures it. Throws when it holds no readable image.
export async function measureFrameSource(source: FrameSource): Promise<FrameMeasurement> {
	if (source.kind === 'file') return measureFrame(await readDigital(source.path))
	const { bytes } = source
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	return measureFrame(await readDigitalFrom(bufferSource(buffer), isXisf(buffer)))
}

// Measures light frames on workers kept between measurements; several cameras measure at once, one frame each.
export class FrameMetricsAnalyzer implements Disposable {
	// Workers kept between measurements; a timed out or crashed measurement terminates its worker.
	readonly #workers = new WorkerPool(() => this.startWorker())

	// Creates the analyzer; timeout bounds every measurement in milliseconds and startWorker creates workers.
	constructor(
		readonly timeout: number = MEASUREMENT_TIMEOUT,
		readonly startWorker: FrameMetricsWorkerFactory = startFrameMetricsWorker,
	) {}

	// Measures the frame of a source, transferring its bytes to the worker. Resolves the measurement; rejects when the frame
	// is not a readable image, or the worker failed or timed out.
	async measure(source: FrameSource): Promise<FrameMeasurement> {
		const request: FrameMetricsWorkerRequest = { jobId: Bun.randomUUIDv7(), source }

		return await runPooledWorkerJob<FrameMetricsWorkerResponse, FrameMeasurement>({
			pool: this.#workers,
			request,
			transfer: source.kind === 'bytes' ? [source.bytes.buffer] : [],
			timeout: this.timeout,
			timedOut: () => new Error(`The frame measurement did not finish within ${this.timeout / 1000} s`),
			crashed: (event) => new Error(`The frame measurement worker died: ${event.message}`),
			receive: (response, { resolve, reject }) => {
				if (response.jobId !== request.jobId) return
				if (response.status === 'measured') resolve(response.result)
				else reject(new Error(`The frame measurement failed: ${response.error}`))
			},
		})
	}

	// Terminates the idle workers; a measurement still running terminates its worker once it ends.
	[Symbol.dispose]() {
		this.#workers[Symbol.dispose]()
	}
}

// Starts a measurement worker. The compiled executable defines the embedded path of the worker (see app/build.ts);
// elsewhere it is resolved next to this module.
function startFrameMetricsWorker(): FrameMetricsWorker {
	const worker = new Worker(process.env.NEBULOSA_FRAMEMETRICS_WORKER ?? new URL('./framemetrics.worker.ts', import.meta.url)) as FrameMetricsWorker
	// An idle worker must not keep the process alive on its own.
	worker.unref()
	return worker
}
