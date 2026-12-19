import { characterizeSensor, type SensorCharacterization } from 'nebulosa/src/imaging/analysis/sensor/characterization'
import type { SensorCharacterizationInput, SensorFlatFrameSet, SensorFrameSet, SensorOperatingPoint } from 'nebulosa/src/imaging/analysis/sensor/types'
import type { DigitalImage } from 'nebulosa/src/imaging/model/types'
import { readDigitalFits } from './imagedecode'
import { imageAcquisition } from './images'
import { analysisArea } from './sensorcharacterization.plan'
import { runPooledWorkerJob, WorkerPool } from './workerjob'

// Analysis of the frames of a Sensor Characterization session, on a worker of its own (sensorcharacterization.worker.ts):
// the level of one frame, which the search of a flat exposure reads, and the characterization of every frame of a session
// with the toolkit's characterizeSensor. Frames are read from disk in the digital numbers (DN) the camera wrote, never the
// normalized documents of the viewer, and only the square of analysisArea at the center of each is kept, so a session of
// some seventy frames fits in the memory of the worker whatever the size of the sensor. A crop at an even origin keeps the
// phase of a CFA, whose origin is given to the toolkit as the sensor origin. No file is modified.

// Level of one frame at the center of its sensor.
export interface SensorLevelMeasurement {
	// Mean of the brightest CFA phase (of the 2×2 cell), or of the frame for a mono sensor, in DN: what a flat level aims at,
	// so no plane of a color sensor clips first.
	readonly level: number
	// Upper digital number the frame can hold, from its sample format.
	readonly fullScale: number
	// Exposure and sensor temperature its header recorded, seconds and °C; absent when it recorded none.
	readonly exposure?: number
	readonly temperature?: number
	// Size of the frame, in pixels.
	readonly width: number
	readonly height: number
}

// Frames of one set of a session, by the paths of their files, at the exposure they were all taken at, in seconds.
export interface SensorAnalysisSet {
	readonly exposure: number
	readonly paths: readonly string[]
}

// Flat set of a session: its frames and the darks matched to its exposure.
export interface SensorAnalysisFlatSet extends SensorAnalysisSet {
	readonly darks: readonly string[]
}

// Every frame of a session, which characterize reads.
export interface SensorAnalysisRequest {
	// Operating point the frames were taken at; the sensor origin of a CFA is filled from the crop.
	readonly operatingPoint: SensorOperatingPoint
	readonly bias: SensorAnalysisSet
	readonly flats: readonly SensorAnalysisFlatSet[]
	// Darks of long exposures, for the dark current; empty when none were taken.
	readonly darks: readonly SensorAnalysisSet[]
}

// Request to the worker.
export type SensorWorkerRequest = { readonly jobId: string; readonly kind: 'level'; readonly path: string } | { readonly jobId: string; readonly kind: 'characterize'; readonly request: SensorAnalysisRequest }

// Response of the worker.
export type SensorWorkerResponse = { readonly jobId: string; readonly status: 'level'; readonly result: SensorLevelMeasurement } | { readonly jobId: string; readonly status: 'characterized'; readonly result: SensorCharacterization } | { readonly jobId: string; readonly status: 'failed'; readonly error: string }

// Time a level measurement and a characterization may run, in milliseconds, before the worker is terminated: reading one
// large frame, and reading some seventy and fitting them.
export const LEVEL_TIMEOUT = 120_000
export const CHARACTERIZATION_TIMEOUT = 900_000

// Returns the upper digital number of a frame: the end of its digital range, else that of its sample format.
function fullScaleOf(image: DigitalImage) {
	const range = image.digitalRange?.[1]
	if (range !== undefined && range > 0) return range
	const { bitpix } = image.metadata
	return bitpix > 0 ? 2 ** bitpix - 1 : 65535
}

// Returns the level of a frame: the largest mean of the four phases of the 2×2 cell of a CFA over the analysis area, or
// the mean of that area of a mono frame.
export function frameLevel(image: DigitalImage): number {
	const { width, height, stride, bayer } = image.metadata
	const area = analysisArea(width, height)
	const sums = [0, 0, 0, 0]
	const counts = [0, 0, 0, 0]

	for (let y = area.y; y < area.y + area.height; y++) {
		const row = y * stride
		for (let x = area.x; x < area.x + area.width; x++) {
			const value = image.raw[row + x]
			if (!Number.isFinite(value)) continue
			const phase = bayer ? (y & 1) * 2 + (x & 1) : 0
			sums[phase] += value
			counts[phase]++
		}
	}

	let level = Number.NEGATIVE_INFINITY
	for (let phase = 0; phase < 4; phase++) if (counts[phase] > 0) level = Math.max(level, sums[phase] / counts[phase])
	return Number.isFinite(level) ? level : 0
}

// Measures the level of the frame at path.
export async function measureLevelFile(path: string): Promise<SensorLevelMeasurement> {
	const image = await readDigitalFits(path)
	if (image.metadata.channels !== 1) throw new Error('The frame is not a raw single-channel frame')
	const { exposure, temperature } = imageAcquisition(image.header)
	return { level: frameLevel(image), fullScale: fullScaleOf(image), ...(exposure !== undefined && { exposure }), ...(temperature !== undefined && { temperature }), width: image.metadata.width, height: image.metadata.height }
}

// Returns the square of analysisArea at the center of a frame as a frame of its own, its samples copied.
export function cropDigital(image: DigitalImage): DigitalImage {
	const { width, height, stride, pixelSizeInBytes } = image.metadata
	const area = analysisArea(width, height)
	const raw = new (image.raw instanceof Float64Array ? Float64Array : Float32Array)(area.width * area.height)
	for (let y = 0; y < area.height; y++) raw.set(image.raw.subarray((area.y + y) * stride + area.x, (area.y + y) * stride + area.x + area.width), y * area.width)
	const metadata = { ...image.metadata, width: area.width, height: area.height, stride: area.width, pixelCount: area.width * area.height, strideInBytes: area.width * pixelSizeInBytes }
	return { ...image, header: { ...image.header, NAXIS1: area.width, NAXIS2: area.height }, metadata, raw }
}

// Frames of a set read and cropped, with the mean temperature their headers recorded and the crop of the first frame in
// the pixels of the whole frame.
interface CroppedSet {
	readonly frames: [DigitalImage, DigitalImage, ...DigitalImage[]]
	readonly temperature?: number
	readonly area: ReturnType<typeof analysisArea>
}

// Reader of a frame in digital numbers, from the path of its file.
export type DigitalFrameReader = (path: string) => Promise<DigitalImage>

// Reads and crops the frames of paths with read; at least two, which every set of the plan holds.
async function readSet(paths: readonly string[], read: DigitalFrameReader): Promise<CroppedSet> {
	const frames: DigitalImage[] = []
	let temperature = 0
	let thermometers = 0
	let area: CroppedSet['area'] | undefined

	for (const path of paths) {
		const image = await read(path)
		area ??= analysisArea(image.metadata.width, image.metadata.height)
		const measured = imageAcquisition(image.header).temperature

		if (measured !== undefined) {
			temperature += measured
			thermometers++
		}

		frames.push(cropDigital(image))
	}

	if (frames.length < 2 || !area) throw new Error('A set of frames holds fewer than two readable frames')
	return { frames: frames as CroppedSet['frames'], area, ...(thermometers > 0 && { temperature: temperature / thermometers }) }
}

// Returns the frame set of cropped frames at an exposure.
function frameSet({ frames, temperature }: CroppedSet, exposure: number): SensorFrameSet {
	return { frames, exposure, ...(temperature !== undefined && { temperature }) }
}

// Characterizes the frames of a session, read with read: the toolkit's characterizeSensor over the crops of every set,
// the operating point given the crop's CFA origin and size and the mean temperature of the frames.
export async function characterizeFiles(request: SensorAnalysisRequest, read: DigitalFrameReader = readDigitalFits): Promise<SensorCharacterization> {
	const bias = await readSet(request.bias.paths, read)
	const flats: SensorFlatFrameSet[] = []
	const darks: SensorFrameSet[] = []
	const temperatures: number[] = []
	if (bias.temperature !== undefined) temperatures.push(bias.temperature)

	for (const flat of request.flats) {
		const lights = await readSet(flat.paths, read)
		const matched = flat.darks.length >= 2 ? await readSet(flat.darks, read) : undefined
		if (lights.temperature !== undefined) temperatures.push(lights.temperature)
		flats.push({ ...frameSet(lights, flat.exposure), ...(matched && { darkFrames: matched.frames }) })
	}

	for (const dark of request.darks) {
		const set = await readSet(dark.paths, read)
		if (set.temperature !== undefined) temperatures.push(set.temperature)
		darks.push(frameSet(set, dark.exposure))
	}

	const first = bias.frames[0]
	const { width, height, bayer } = first.metadata
	const xOffset = typeof first.header.XBAYROFF === 'number' ? first.header.XBAYROFF : 0
	const yOffset = typeof first.header.YBAYROFF === 'number' ? first.header.YBAYROFF : 0
	const { area } = bias
	let temperature: number | undefined
	if (temperatures.length > 0) temperature = temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length
	const operatingPoint: SensorOperatingPoint = { ...request.operatingPoint, size: { width, height }, ...(bayer && { sensorOrigin: [xOffset + area.x, yOffset + area.y] }), ...(temperature !== undefined && { temperature }) }
	const input: SensorCharacterizationInput = { operatingPoint, bias: frameSet(bias, request.bias.exposure), flats, ...(darks.length >= 2 && { darks }) }
	return characterizeSensor(input)
}

// Thread of the analysis. `unref` is a Bun extension that the DOM Worker type lacks.
type SensorWorker = Worker & Pick<Bun.Worker, 'unref'>

// Starts an analysis worker; injectable so tests can observe its lifecycle.
export type SensorWorkerFactory = () => SensorWorker

// Analyzes the frames of Sensor Characterization sessions, one job at a time in arrival order, on a pool of workers; a
// cancelled, timed out, or crashed job terminates its worker.
export class SensorCharacterizationAnalyzer implements Disposable {
	// Workers kept between jobs.
	readonly #workers = new WorkerPool(() => this.startWorker())
	// Settles when the previous job ended.
	#queue: Promise<unknown> = Promise.resolve()

	// Creates the analyzer; startWorker creates the workers.
	constructor(readonly startWorker: SensorWorkerFactory = startSensorWorker) {}

	// Measures the level of the frame at path. Rejects when it is not a readable raw FITS frame, the worker failed or timed
	// out, or signal aborted it.
	level(path: string, signal: AbortSignal): Promise<SensorLevelMeasurement> {
		return this.#enqueue({ jobId: Bun.randomUUIDv7(), kind: 'level', path }, LEVEL_TIMEOUT, signal, 'level')
	}

	// Characterizes the frames of a session. Rejects as level does.
	characterize(request: SensorAnalysisRequest, signal: AbortSignal): Promise<SensorCharacterization> {
		return this.#enqueue({ jobId: Bun.randomUUIDv7(), kind: 'characterize', request }, CHARACTERIZATION_TIMEOUT, signal, 'characterized')
	}

	// Terminates the idle workers.
	[Symbol.dispose]() {
		this.#workers[Symbol.dispose]()
	}

	// Runs a job after the previous one, resolving the result of the expected status.
	#enqueue<T>(request: SensorWorkerRequest, timeout: number, signal: AbortSignal, status: 'level' | 'characterized'): Promise<T> {
		const run = this.#queue.then(() => {
			signal.throwIfAborted()
			return runPooledWorkerJob<SensorWorkerResponse, T>({
				pool: this.#workers,
				request,
				signal,
				timeout,
				timedOut: () => new Error(`The sensor analysis did not finish within ${timeout / 1000} s`),
				crashed: (event) => new Error(`The sensor analysis worker died: ${event.message}`),
				cancelled: () => (Error.isError(signal.reason) ? signal.reason : new Error(String(signal.reason))),
				receive: (response, { resolve, reject }) => {
					if (response.jobId !== request.jobId) return
					if (response.status === status) resolve(response.result as T)
					else reject(new Error(response.status === 'failed' ? response.error : 'The sensor analysis answered another job'))
				},
			})
		})
		this.#queue = run.catch(() => undefined)
		return run
	}
}

// Starts an analysis worker. The compiled executable defines the embedded path of the worker (see app/build.ts); elsewhere
// it is resolved next to this module.
function startSensorWorker(): SensorWorker {
	const worker = new Worker(process.env.NEBULOSA_SENSORCHARACTERIZATION_WORKER ?? new URL('./sensorcharacterization.worker.ts', import.meta.url)) as SensorWorker
	// An idle worker must not keep the process alive on its own.
	worker.unref()
	return worker
}
