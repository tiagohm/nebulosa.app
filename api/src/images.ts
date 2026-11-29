import { link, open, rename, rm } from 'fs/promises'
import { resolve } from 'path'
import type { ImageStatisticsResult } from 'nebulosa/src/imaging/analysis/statistics'
import { type CfaPattern, type Image, type ImageChannel, shiftCfaPattern } from 'nebulosa/src/imaging/model/types'
import type { SCNRProtectionMethod } from 'nebulosa/src/imaging/processing/scnr'
import type { AutoStfPreset } from 'nebulosa/src/imaging/processing/stf.presets'
import type { FitsHeader, FitsHeaderKey } from 'nebulosa/src/io/formats/fits/fits'
import { cfaPatternKeyword, exposureTimeKeyword, numericKeyword, observationDateKeyword, textKeyword } from 'nebulosa/src/io/formats/fits/util'
import { errorResponse } from './http'
import { encodeSampleTile } from './imagesamples'
import type { LiveCohortAcquisition } from './livestacking'
import type { LiveFilterCalibration } from './livestacking.groups'
import { errorCode } from './util'
import { type ClientListener, ClientPresence } from './websocket'

// Image documents opened by clients: FITS and XISF files read from the server's filesystem, or camera
// frames handed over by the capture service, kept decoded in memory under an id until they are closed, so later renderings and analyses
// work on the same pixels. Each rendering applies a complete set of display settings
// (debayer, stretch, tone, and color) to a copy of the decoded image, never to the image itself, and is
// sent as JPEG; the parameters actually applied are returned alongside it. Decoding and rendering run on
// a worker thread (images.worker.ts) that also holds the pixels, so a large image never blocks the
// requests the server is handling meanwhile. A rendering still queued when a newer one of the same
// document arrives, or whose request is aborted, is dropped without being computed.
//
// A document can be retained by an analysis while it uses the pixels, such as a star detection: closing it then
// hides it from every route at once, but its pixels are released only when the last analysis lets it go. An analysis
// of one spot of the image asks for a grayscale copy of that region alone, so it never copies the whole image.
//
// A document can also be adopted from a live stack snapshot (livestacking.ts): the result is a new, independent document
// that lives only in memory until it is saved to a file of the server or downloaded.
//
// Any document, whatever its origin, can be saved to a file of the server or downloaded as a copy: FITS or XISF in the
// scale of its source, or JPEG of its rendering with given display settings. The document itself never changes.
// Saving never replaces the file of an open document, nor an existing file without overwrite, and writes through a
// temporary file so a failure leaves no partial file.

// Formats an image document can be read from.
export type ImageFormat = 'fits' | 'xisf'

// Formats an image document can be saved or downloaded as: those it can be read from, or JPEG of a rendering.
export type SaveFormat = ImageFormat | 'jpeg'

// A stack of a live stack snapshot, as it was when the snapshot was taken.
export interface LiveStackingProvenanceStack {
	// Filter, exactly as the headers name it, or None.
	readonly filter: string
	// Order of its field in the session, from 1.
	readonly field: number
	readonly acquisition: LiveCohortAcquisition
	// Masters it is calibrated with; absent when uncalibrated.
	readonly calibration?: LiveFilterCalibration
	// Accepted frames and their total exposure, in seconds.
	readonly accepted: number
	readonly exposure: number
	// Lowest and highest sensor temperatures of its accepted frames, in degrees Celsius, when recorded.
	readonly temperature?: readonly [minimum: number, maximum: number]
}

// A snapshot of a live stack: the linear integration of the frames a Live Stacking session accepted so far, or a color
// composition of several of its stacks, held in memory until it is saved.
export interface LiveStackingProvenance {
	readonly kind: 'liveStacking'
	// Id of the Live Stacking session.
	readonly sessionId: string
	// Name of what the snapshot shows, such as its filter, or the preset of a composition; it names the document.
	readonly sourceName: string
	// Accepted frames integrated, in total over the stacks it shows.
	readonly frames: number
	// Stacks it shows, as they were when it was taken.
	readonly stacks: readonly LiveStackingProvenanceStack[]
	// When the snapshot was taken, as an ISO 8601 UTC date-time.
	readonly createdAt: string
}

// Where a derived image comes from: the live stack it is a snapshot of.
export type ImageProvenance = LiveStackingProvenance

// Camera frame an image document was decoded from, as the capture service received it.
export interface ImageCapture {
	// Id of the open connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Identity of the frame, unique across captures: the capture session id and the frame generation.
	readonly frameId: string
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Absolute path of the file the frame is saved to; absent when it is only previewed. The file may not be
	// written yet, or its write may have failed: the capture service reports that.
	readonly path?: string
}

// Origin of an image document: a file read from the server, an image derived from another document, which
// lives only in memory until it is saved, or a camera frame, which lives only in memory whether or not the
// capture also saved it to a file.
export type ImageOrigin = { readonly origin: 'file'; readonly path: string; readonly format: ImageFormat } | { readonly origin: 'derived'; readonly provenance: ImageProvenance } | ({ readonly origin: 'capture'; readonly format: ImageFormat } & ImageCapture)

// Description of an open image document.
export type ImageInfo = ImageOrigin & ImageProperties

// Properties of an open image document, whatever its origin.
export interface ImageProperties {
	// Id of the document, used by every later request.
	readonly id: string
	// File name, or the name of a derived image.
	readonly name: string
	// Width, in pixels.
	readonly width: number
	// Height, in pixels.
	readonly height: number
	// Number of channels: 1 for grayscale or a raw CFA mosaic, 3 for RGB.
	readonly channels: number
	// Bayer pattern of a raw CFA mosaic as written in the header (BAYERPAT), such as RGGB; absent otherwise.
	readonly bayer?: string
	// CFA pattern at the image origin: BAYERPAT when it is a known pattern, shifted by the XBAYROFF and
	// YBAYROFF offsets; absent when the image is not a mono CFA mosaic or its pattern cannot be trusted.
	readonly cfa?: CfaPattern
	// FITS-compatible header of the image (for XISF, its FITS keywords).
	readonly header: FitsHeader
	// Acquisition data normalized from the header.
	readonly acquisition: ImageAcquisition
}

// Pixel binning of an acquisition.
export interface Binning {
	// Horizontal binning factor, in sensor pixels per image pixel.
	readonly x: number
	// Vertical binning factor, in sensor pixels per image pixel.
	readonly y: number
}

// Acquisition data of an image, read from its header once with every equivalent keyword resolved, so a
// datum present under several conventions (such as EXPTIME and EXPOSURE) appears only once. A datum
// absent from the header, blank, or not a finite number is absent.
export interface ImageAcquisition {
	// Name of the observed object (OBJECT).
	readonly object?: string
	// Start of the observation as an ISO 8601 UTC date-time (DATE-OBS, then DATE-END, then DATE).
	readonly date?: string
	// Exposure duration, in seconds (EXPTIME, then EXPOSURE).
	readonly exposure?: number
	// Filter name (FILTER).
	readonly filter?: string
	// Sensor gain, in the camera's units (GAIN).
	readonly gain?: number
	// Sensor offset, in the camera's units (OFFSET).
	readonly offset?: number
	// Sensor temperature, in degrees Celsius (CCD-TEMP).
	readonly temperature?: number
	// Pixel binning (XBINNING; YBINNING, defaulting to XBINNING).
	readonly binning?: Binning
	// Camera name (INSTRUME).
	readonly camera?: string
	// Telescope name (TELESCOP).
	readonly telescope?: string
	// Focal length, in millimeters (FOCALLEN).
	readonly focalLength?: number
}

// Returns a keyword as trimmed text, absent when missing or blank.
function textValue(header: FitsHeader, key: FitsHeaderKey): string | undefined {
	return textKeyword(header, key).trim() || undefined
}

// Returns a finite number, absent otherwise.
function finite(value: number | undefined): number | undefined {
	return value !== undefined && Number.isFinite(value) ? value : undefined
}

// Returns a keyword as a finite number, absent when missing or not numeric.
function numberValue(header: FitsHeader, key: FitsHeaderKey): number | undefined {
	return finite(numericKeyword<number, undefined>(header, key, undefined))
}

// Normalizes the acquisition data of an image header.
export function imageAcquisition(header: FitsHeader): ImageAcquisition {
	const date = observationDateKeyword(header)
	const x = numberValue(header, 'XBINNING')

	return {
		object: textValue(header, 'OBJECT'),
		date: date === undefined ? undefined : new Date(date).toISOString(),
		exposure: finite(exposureTimeKeyword<number, undefined>(header, undefined)),
		filter: textValue(header, 'FILTER'),
		gain: numberValue(header, 'GAIN'),
		offset: numberValue(header, 'OFFSET'),
		temperature: numberValue(header, 'CCD-TEMP'),
		binning: x === undefined ? undefined : { x, y: numberValue(header, 'YBINNING') ?? x },
		camera: textValue(header, 'INSTRUME'),
		telescope: textValue(header, 'TELESCOP'),
		focalLength: numberValue(header, 'FOCALLEN'),
	}
}

// Known CFA patterns, the valid values of BAYERPAT.
const CFA_PATTERNS: ReadonlySet<string> = new Set<CfaPattern>(['RGGB', 'BGGR', 'GBRG', 'GRBG', 'GRGB', 'GBGR', 'RGBG', 'BGRG'])

// Returns whether a value is a known CFA pattern.
function isCfaPattern(value: string | undefined): value is CfaPattern {
	return value !== undefined && CFA_PATTERNS.has(value)
}

// Returns the CFA pattern at the origin of an image from its header: BAYERPAT shifted by the integer
// XBAYROFF and YBAYROFF offsets, in pixels (0 when absent). Absent for an image with more than one
// channel, an unknown pattern, or non-integer offsets, so no pattern is ever assumed.
export function cfaPattern(header: FitsHeader, channels: number): CfaPattern | undefined {
	const pattern = cfaPatternKeyword(header)?.toUpperCase()
	if (channels !== 1 || !isCfaPattern(pattern)) return undefined
	const x = numericKeyword(header, 'XBAYROFF', 0)
	const y = numericKeyword(header, 'YBAYROFF', 0)
	return Number.isInteger(x) && Number.isInteger(y) ? shiftCfaPattern(pattern, x, y) : undefined
}

// Returns the sample precision, in bits, that keeps every value of a source with a FITS BITPIX: 64 for
// 32-bit integers and 64-bit floats, which a 24-bit float mantissa would round; 32 otherwise, which is
// exact for 8- and 16-bit integers and 32-bit floats at half the memory.
export function precisionOf(bitpix: number): 32 | 64 {
	return bitpix === 32 || bitpix === -64 ? 64 : 32
}

// Screen transfer function parameters, all in [0, 1] with shadow <= highlight.
export interface Stretch {
	// Midtone balance; 0.5 is linear.
	readonly midtone: number
	// Input level mapped to black.
	readonly shadow: number
	// Input level mapped to white.
	readonly highlight: number
}

// Stretch of a rendering: computed from the image statistics with a named toolkit profile (auto; linked
// computes one stretch from the luminance, unlinked one per RGB channel), explicit (manual), or none
// (linear). The moon and planet profiles sample the whole image, so they suit a target that fills most of it.
export type DisplayStretch = { readonly mode: 'auto'; readonly preset: AutoStfPreset; readonly linked: boolean } | { readonly mode: 'manual'; readonly stretch: Stretch } | { readonly mode: 'linear' }

// Debayering of a mono CFA mosaic: off, or with the pattern of the image (auto, its ImageInfo cfa) or
// an explicit one. Ignored for an image that is not mono.
export type DisplayDebayer = { readonly enabled: false } | { readonly enabled: true; readonly pattern: 'auto' | CfaPattern }

// Removal of a color cast from one channel (SCNR), applied only to RGB renderings. The amount is in [0, 1].
export type DisplayScnr = { readonly enabled: false } | { readonly enabled: true; readonly channel: ImageChannel; readonly amount: number; readonly method: SCNRProtectionMethod }

// Complete settings of a rendering, applied in this order: debayer, stretch, brightness, contrast,
// gamma, saturation, SCNR, invert. Neutral values leave the image unchanged.
export interface DisplaySettings {
	// Debayering of a CFA mosaic.
	readonly debayer: DisplayDebayer
	// Display stretch.
	readonly stretch: DisplayStretch
	// Brightness factor, non-negative; 1 is neutral.
	readonly brightness: number
	// Contrast factor around mid-gray, non-negative; 1 is neutral.
	readonly contrast: number
	// Gamma, positive; 1 is neutral.
	readonly gamma: number
	// Saturation factor of RGB renderings, non-negative; 1 is neutral.
	readonly saturation: number
	// Color cast removal of RGB renderings.
	readonly scnr: DisplayScnr
	// Whether to invert the rendering.
	readonly invert: boolean
}

// Body of a render request.
export interface RenderRequest {
	// Settings to render with.
	readonly settings: DisplaySettings
}

// Rendering parameters actually applied, sent as JSON in the RENDER_HEADER response header.
export interface RenderResult {
	// Stretch applied: one for every sample, or one per RGB channel (red, green, blue) for an unlinked
	// auto stretch. An auto stretch reports the parameters computed from the image; linear reports the
	// identity (midtone 0.5, shadow 0, highlight 1).
	readonly stretch: readonly Stretch[]
	// CFA pattern the image was debayered with; absent when it was not.
	readonly cfa?: CfaPattern
	// Channels of the rendering: 1 for grayscale (including a raw CFA mosaic), 3 for RGB.
	readonly channels: 1 | 3
}

// A rendering of an image document.
export interface Rendering {
	// JPEG-encoded image.
	readonly jpeg: Uint8Array<ArrayBuffer>
	// Rendering parameters actually applied.
	readonly result: RenderResult
}

// Body of a save request.
export interface SaveRequest {
	// Absolute path of the file to write on the server.
	readonly path: string
	// Format to write.
	readonly format: SaveFormat
	// Display settings a JPEG file is rendered with; required for JPEG, ignored otherwise.
	readonly settings?: DisplaySettings
	// Whether an existing file may be replaced.
	readonly overwrite?: boolean
}

// Result of a save.
export interface SaveResult {
	// Absolute path of the written file.
	readonly path: string
}

// Rectangle of image pixels, 0-based from the upper-left sample, x right and y down.
export interface ImageRect {
	// Column of the first pixel.
	readonly left: number
	// Row of the first pixel.
	readonly top: number
	// Width, in pixels; positive.
	readonly width: number
	// Height, in pixels; positive.
	readonly height: number
}

// How the samples of an image convert to the scale of its source: scale × sample + offset for a level such as a sky
// background, scale × sample for a difference such as a signal above it.
export interface SampleConversion {
	// Unit of the converted values: ADU of integer data, or the unit of the source otherwise, as floating-point data or
	// data with a BSCALE stored it.
	readonly unit: 'adu' | 'source'
	// Units per normalized sample; 0 for a flat image.
	readonly scale: number
	// Units at a sample of 0.
	readonly offset: number
	// Whether the read rescaled the image to fit 0..1, so a sample of 1 is its brightest pixel, not its full scale.
	readonly rescaled: boolean
}

// Grayscale copy of a region of a document, owned by the caller, with what converts its samples.
export interface ImageRegion {
	// Grayscale image of the region, without a header nor a Bayer pattern; see ImageStore.detectionRegion.
	readonly image: Image
	// Conversion of its samples to the scale of the source.
	readonly conversion: SampleConversion
}

// Statistics of the samples of a document as the worker measured them, with what interprets them.
export interface DocumentStatistics {
	// Statistics of each plane, in normalized sample units.
	readonly statistics: ImageStatisticsResult
	// Conversion of the samples to the scale of the source.
	readonly conversion: SampleConversion
	// Whether the image is a mono mosaic: trusted, with its CFA pattern measured phase by phase, or untrusted, named by
	// the header but measured as one mono plane; absent for any other image.
	readonly mosaic?: 'trusted' | 'untrusted'
}

// Native decoded samples of a small rectangle of a document, as the pixel readout reads them (see imagesamples.ts).
export interface SampleTile {
	// Rectangle read, inside the image.
	readonly rect: ImageRect
	// Channels per pixel: 1 for mono or a mosaic, 3 for RGB.
	readonly channels: number
	// Samples in the normalized scale and precision of the document, interleaved by channel in row-major order.
	readonly samples: Float32Array<ArrayBuffer> | Float64Array<ArrayBuffer>
	// Conversion of the samples to the scale of the source.
	readonly conversion: SampleConversion
	// Trusted CFA pattern at the image origin of a mono mosaic.
	readonly cfa?: CfaPattern
}

// Outcome of a statistics scan: the statistics, a document that is not open (missing), or a scan cancelled before it
// ended (cancelled).
export type StatisticsOutcome = ({ readonly status: 'completed' } & DocumentStatistics) | { readonly status: 'missing' } | { readonly status: 'cancelled' }

// Message sent to the image worker. Open, open capture, render, encode, detection image, detection region, full
// copy, statistics, samples, and adopt carry an id that their response echoes; open capture and adopt transfer their bytes to
// the worker; a close has no response, and a cancel drops the render with that id if it has not started yet, or stops
// the statistics scan with that id at its next slice (both then answer superseded).
export type ImageWorkerRequest =
	| { readonly type: 'open'; readonly id: number; readonly path: string }
	| { readonly type: 'openCapture'; readonly id: number; readonly bytes: Uint8Array<ArrayBuffer>; readonly name: string; readonly capture: ImageCapture }
	| { readonly type: 'render'; readonly id: number; readonly document: string; readonly request: RenderRequest }
	| { readonly type: 'encode'; readonly id: number; readonly document: string; readonly format: SaveFormat; readonly settings?: DisplaySettings }
	| { readonly type: 'detectionImage'; readonly id: number; readonly document: string }
	| { readonly type: 'detectionRegion'; readonly id: number; readonly document: string; readonly rect: ImageRect }
	| { readonly type: 'fullCopy'; readonly id: number; readonly document: string }
	| { readonly type: 'statistics'; readonly id: number; readonly document: string; readonly area?: ImageRect }
	| { readonly type: 'samples'; readonly id: number; readonly document: string; readonly rect: ImageRect }
	| { readonly type: 'adopt'; readonly id: number; readonly image: Image; readonly provenance: ImageProvenance }
	| { readonly type: 'cancel'; readonly id: number }
	| { readonly type: 'close'; readonly document: string }

// Message the image worker answers a request with, by request id: the opened document, the
// rendering, the encoded file, the grayscale copy a star detection measures (see ImageStore.detectionImage), that of
// a region (see ImageStore.detectionRegion), the
// full copy a streak detection works on (see ImageStore.fullCopy), the statistics of its samples (see
// ImageStore.statistics), the native samples of a small rectangle (see ImageStore.samples), the adopted document, a
// document that is not open (missing), a render dropped before it
// started (superseded), settings that cannot be applied to the image (invalid), a file that cannot be
// opened (with the status of its ImageOpenError), or any other failure.
export type ImageWorkerResponse =
	| { readonly id: number; readonly status: 'opened'; readonly info: ImageInfo }
	| { readonly id: number; readonly status: 'encoded'; readonly bytes: Uint8Array<ArrayBuffer> }
	| { readonly id: number; readonly status: 'detectionImage'; readonly image: Image }
	| ({ readonly id: number; readonly status: 'detectionRegion' } & ImageRegion)
	| { readonly id: number; readonly status: 'fullCopy'; readonly image: Image }
	| ({ readonly id: number; readonly status: 'statistics' } & DocumentStatistics)
	| ({ readonly id: number; readonly status: 'samples' } & SampleTile)
	| { readonly id: number; readonly status: 'adopted'; readonly info: ImageInfo }
	| ({ readonly id: number; readonly status: 'rendered' } & Rendering)
	| { readonly id: number; readonly status: 'missing' }
	| { readonly id: number; readonly status: 'superseded' }
	| { readonly id: number; readonly status: 'invalid'; readonly error: string }
	| { readonly id: number; readonly status: 'unopenable'; readonly path: string; readonly httpStatus: 404 | 415 }
	| { readonly id: number; readonly status: 'failed'; readonly error: string }

// Outcome of a render: the rendering, or why there is none (see ImageWorkerResponse).
export type RenderOutcome = ({ readonly status: 'rendered' } & Rendering) | { readonly status: 'missing' } | { readonly status: 'superseded' } | { readonly status: 'invalid'; readonly error: string }

// Stable code of a refused image request:
// - notFound: the document is not open, no client holds it, or the file does not exist.
// - unsupportedFormat: the file is not a FITS or XISF image.
// - superseded: a newer rendering of the document, or an aborted request, dropped the rendering before it started.
// - invalidSettings: the display settings cannot be applied to the image.
// - original: the target of a save is the file of an open document.
// - exists: the target of a save exists and overwriting was not allowed.
// - writeFailed: the file of a save cannot be written.
export type ImageErrorCode = 'notFound' | 'unsupportedFormat' | 'superseded' | 'invalidSettings' | 'original' | 'exists' | 'writeFailed'

// Response header carrying the RenderResult of a rendering.
export const RENDER_HEADER = 'X-Image-Render'

// Error of display settings that cannot be applied to an image, such as debayering without a pattern.
export class DisplayError extends Error {}

// Error of an image that cannot be opened: missing file (404) or not a readable FITS or XISF image (415).
export class ImageOpenError extends Error {
	// HTTP status matching the failure.
	readonly status: 404 | 415

	// Creates the error of path with a status.
	constructor(path: string, status: 404 | 415, cause?: unknown) {
		super(status === 404 ? `File not found: ${path}` : `Not a FITS or XISF image: ${path}`, { cause })
		this.status = status
	}
}

// Worker thread of the image documents. `unref` is a Bun extension that the DOM Worker type, which
// takes precedence in this project, lacks.
type ImageWorker = Worker & Pick<Bun.Worker, 'unref'>

// Request to the image worker that is answered with a response.
type AnsweredRequest = Extract<ImageWorkerRequest, { readonly id: number }>

// Error a response that is not the expected outcome of its request stands for.
function responseError(response: ImageWorkerResponse): Error {
	if (response.status === 'unopenable') return new ImageOpenError(response.path, response.httpStatus)
	if (response.status === 'failed') return new Error(response.error)
	return new Error(`Unexpected image worker response: ${response.status}`)
}

// Outcome of a save: the written file, or why nothing was written: the document is not open (missing),
// the target is the file of an open document (original), or it exists and overwriting was not allowed.
export type SaveOutcome = { readonly status: 'saved'; readonly path: string } | { readonly status: 'missing' } | { readonly status: 'original' } | { readonly status: 'exists' }

// Returns an absolute path in a form two equal paths share: lowercase on Windows, whose filesystem
// ignores case.
function comparablePath(path: string): string {
	return process.platform === 'win32' ? path.toLowerCase() : path
}

// What the server thread knows of an open document.
interface DocumentRecord {
	// Name of the document, for downloads.
	readonly name: string
	// Width of the image, in pixels.
	readonly width: number
	// Height of the image, in pixels.
	readonly height: number
	// Absolute path of the file of a file document, or the file a captured frame is saved to; absent for a
	// derived document and a frame that is only previewed.
	readonly path?: string
	// Number of channels: 1 for grayscale or a raw CFA mosaic, 3 for RGB.
	readonly channels: number
	// Trusted CFA pattern at the image origin (ImageInfo cfa).
	readonly cfa?: CfaPattern
	// FITS-compatible header of the image.
	readonly header: FitsHeader
	// Acquisition data normalized from the header.
	readonly acquisition: ImageAcquisition
}

// Metadata of an open or retained document, for an analysis that derives hints from it.
export interface DocumentMetadata extends DocumentSize {
	// Number of channels: 1 for grayscale or a raw CFA mosaic, 3 for RGB.
	readonly channels: number
	// Trusted CFA pattern at the image origin (ImageInfo cfa).
	readonly cfa?: CfaPattern
	// FITS-compatible header of the image.
	readonly header: FitsHeader
	// Acquisition data normalized from the header.
	readonly acquisition: ImageAcquisition
}

// Size of a retained document, in pixels.
export interface DocumentSize {
	// Width of the image, in pixels.
	readonly width: number
	// Height of the image, in pixels.
	readonly height: number
}

// Receives the id of a document whose pixels were released: closed with nothing retaining it, its last
// retention released after it was closed, or lost with the worker.
export type ImageDiscardListener = (id: string) => void

// Retentions of a document by analyses, and its record, which outlives a close while it is retained.
interface Retention {
	// Record of the document.
	readonly record: DocumentRecord
	// Number of retentions not released yet; always positive.
	holds: number
}

// Returns the record of a document from its description, without a path.
function documentRecord({ name, width, height, channels, cfa, header, acquisition }: ImageInfo): DocumentRecord {
	return { name, width, height, channels, ...(cfa && { cfa }), header, acquisition }
}

// Time the documents a client owns survive its last socket, in milliseconds: long enough for a tab that reconnects (a phone
// whose screen locked) to find them again, as the leases of the capture frames do.
export const DOCUMENT_GRACE = 10 * 60 * 1000

// Error codes of a filesystem that cannot hard-link, such as FAT or exFAT.
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

// Publishes a written temporary file under a name no file has, and resolves to false when one has it: a hard link,
// which fails when a file appeared under the name since it was checked, where a rename would replace it. A filesystem
// without hard links falls back to a check and a rename, which a file appearing between the two can still lose to.
async function publishNew(temporary: string, target: string): Promise<boolean> {
	try {
		await link(temporary, target)
		return true
	} catch (error) {
		const code = errorCode(error)
		if (code === 'EEXIST') return false
		if (code === undefined || !NO_HARD_LINKS.has(code)) throw error
	}

	if (await Bun.file(target).exists()) return false
	await rename(temporary, target)
	return true
}

// A document a client opened from a file, and the clients that hold it.
interface OwnedDocument {
	// Description of the document, given to a client that claims it.
	readonly info: ImageInfo
	// Clients (pages) holding it: the one that opened it and those that claimed it since.
	readonly clients: Set<string>
}

// Open image documents of every client. The pixels live in the image worker; this side tracks the
// open ids, so unknown ones are answered without a round trip, and relays requests to the worker.
// A document a client opened from a file is held by it, and by every client that claimed it since (a page reloaded that
// shows it again, or a copy of that page); it closes once every one of them released it or is gone for DOCUMENT_GRACE,
// so a tab that reloaded or closed leaves no document behind. The services close their own.
export class ImageStore implements Disposable, ClientListener {
	// Each document a client opened, with the clients holding it, by document id.
	readonly #owners = new Map<string, OwnedDocument>()
	// Presence of the clients, closing the documents of one gone for the grace.
	readonly #presence: ClientPresence

	// grace is how long the documents of a client survive its last socket, in milliseconds.
	constructor(grace: number = DOCUMENT_GRACE) {
		this.#presence = new ClientPresence(grace, (client) => this.#expire(client))
	}

	// Open documents, by id.
	readonly #documents = new Map<string, DocumentRecord>()
	// Retained documents, open or closed, by id.
	readonly #retained = new Map<string, Retention>()
	// Receivers of released documents.
	readonly #discardListeners = new Set<ImageDiscardListener>()
	// Requests sent to the worker and not answered yet, by request id.
	readonly #pending = new Map<number, PromiseWithResolvers<ImageWorkerResponse>>()
	// Id of the next request.
	#id = 0
	// Worker started on first use and kept for the lifetime of the process.
	#worker?: ImageWorker

	// Opens the FITS or XISF file at path as a new document, held by client when given. Throws ImageOpenError.
	async open(path: string, client?: string): Promise<ImageInfo> {
		const response = await this.#request({ type: 'open', id: this.#id++, path })
		if (response.status !== 'opened') throw responseError(response)
		this.#documents.set(response.info.id, { ...documentRecord(response.info), path: resolve(path) })
		if (client !== undefined) this.#owners.set(response.info.id, { info: response.info, clients: new Set([client]) })
		return response.info
	}

	// Makes client one of the clients holding a document a client opened, such as a page reloaded that shows it again, and
	// returns its description, so its pixels and the results of its analyses are used as they are. Returns undefined for
	// a document no client holds: closed, never opened by a client, or a camera frame.
	claim(id: string, client: string): ImageInfo | undefined {
		const owned = this.#owners.get(id)
		owned?.clients.add(client)
		return owned?.info
	}

	// Stops client holding a document, which closes once no client holds it; a document no client holds closes at once.
	// Returns false for an unknown id.
	relinquish(id: string, client: string): boolean {
		if (!this.#documents.has(id)) return false
		const owned = this.#owners.get(id)
		owned?.clients.delete(client)
		if (!owned?.clients.size) this.close(id)
		return true
	}

	// Counts a socket of a client that opened, keeping its documents.
	connected(client: string) {
		this.#presence.connected(client)
	}

	// Counts a socket of a client that closed; once its last one closed, its documents close after the grace.
	disconnected(client: string) {
		this.#presence.disconnected(client)
	}

	// Opens a camera frame, the bytes of a FITS or XISF file, as a new document named name. The bytes are
	// transferred to the worker, so the caller must not use them afterwards. Throws when they are not a
	// readable FITS or XISF image.
	async openCapture(bytes: Uint8Array<ArrayBuffer>, name: string, capture: ImageCapture): Promise<ImageInfo> {
		const response = await this.#request({ type: 'openCapture', id: this.#id++, bytes, name, capture }, [bytes.buffer])
		if (response.status !== 'opened') throw responseError(response)
		this.#documents.set(response.info.id, { ...documentRecord(response.info), path: capture.path === undefined ? undefined : resolve(capture.path) })
		return response.info
	}

	// Renders a document as JPEG with the requested settings. Resolves to missing for an unknown id,
	// including one closed while the rendering was queued, and to superseded when a newer rendering of
	// the same document, or an abort of signal, dropped it before it started.
	async render(id: string, request: RenderRequest, signal?: AbortSignal): Promise<RenderOutcome> {
		if (!this.#documents.has(id)) return { status: 'missing' }
		if (signal?.aborted) return { status: 'superseded' }
		const requestId = this.#id++
		const cancel = () => this.#post({ type: 'cancel', id: requestId })
		signal?.addEventListener('abort', cancel, { once: true })

		try {
			const response = await this.#request({ type: 'render', id: requestId, document: id, request })
			if (response.status === 'rendered') return { status: 'rendered', jpeg: response.jpeg, result: response.result }
			if (response.status === 'missing' || response.status === 'superseded') return { status: response.status }
			if (response.status === 'invalid') return { status: 'invalid', error: response.error }
			throw responseError(response)
		} finally {
			signal?.removeEventListener('abort', cancel)
		}
	}

	// Encodes a document as a FITS or XISF file in the scale of its source, or as a JPEG file of its rendering with
	// settings. Resolves to undefined for an unknown id. Throws DisplayError when a JPEG has no settings or settings
	// that cannot be applied to the image.
	encode(id: string, format: SaveFormat, settings?: DisplaySettings): Promise<Uint8Array<ArrayBuffer> | undefined> {
		if (!this.#documents.has(id)) return Promise.resolve(undefined)
		return this.#encode(id, format, settings)
	}

	// Returns the size, channels, CFA pattern, header, and acquisition data of an open or retained document, or
	// undefined when it is neither.
	metadata(id: string): DocumentMetadata | undefined {
		const record = this.#documents.get(id) ?? this.#retained.get(id)?.record
		return record && { width: record.width, height: record.height, channels: record.channels, ...(record.cfa && { cfa: record.cfa }), header: record.header, acquisition: record.acquisition }
	}

	// Returns a new grayscale copy of an open or retained document for a star detection, owned by the caller,
	// whose buffer may be transferred: the mono image, the luminance of an RGB image, or the luminance of a mono
	// CFA mosaic debayered with its trusted pattern (ImageInfo cfa; a mosaic without one is measured as is). Its
	// metadata names no Bayer pattern, so the detector never debayers it again. Resolves to undefined when the
	// document is neither open nor retained.
	async detectionImage(id: string): Promise<Image | undefined> {
		if (!this.#documents.has(id) && !this.#retained.has(id)) return undefined
		const response = await this.#request({ type: 'detectionImage', id: this.#id++, document: id })
		if (response.status === 'detectionImage') return response.image
		if (response.status === 'missing') return undefined
		throw responseError(response)
	}

	// Returns a new grayscale copy of a rectangle of an open or retained document, which must lie inside the image, and
	// the conversion of its samples: the same samples as that rectangle of detectionImage, sized like the rectangle and
	// computed without copying the rest of the image. Its metadata keeps the min-max rescale of the read of the document
	// and names no Bayer pattern; its header is empty. Owned by the caller, whose buffer may be transferred. Resolves to
	// undefined when the document is neither open nor retained.
	async detectionRegion(id: string, rect: ImageRect): Promise<ImageRegion | undefined> {
		if (!this.#documents.has(id) && !this.#retained.has(id)) return undefined
		const response = await this.#request({ type: 'detectionRegion', id: this.#id++, document: id, rect })
		if (response.status === 'detectionRegion') return { image: response.image, conversion: response.conversion }
		if (response.status === 'missing') return undefined
		throw responseError(response)
	}

	// Returns a new full copy of an open or retained document, such as the one a streak detection works on, owned by the caller,
	// whose buffer may be transferred: the samples, precision, and min-max rescale of the read of the document,
	// unchanged. A mono CFA mosaic with a trusted pattern names it at the image origin, in its metadata and in
	// BAYERPAT without offsets, so the operations that follow the pattern use
	// that one; any other image names none in its metadata. Resolves to undefined when the document is neither open
	// nor retained.
	async fullCopy(id: string): Promise<Image | undefined> {
		if (!this.#documents.has(id) && !this.#retained.has(id)) return undefined
		const response = await this.#request({ type: 'fullCopy', id: this.#id++, document: id })
		if (response.status === 'fullCopy') return response.image
		if (response.status === 'missing') return undefined
		throw responseError(response)
	}

	// Measures the statistics of the original samples of an open or retained document, inside area or over the whole
	// image (an area must lie inside it), on the worker that holds the pixels, so nothing is copied: per mono, RGB plus
	// luminance, or trusted CFA phase plane, with a local background noise estimate per native plane. The scan yields
	// between slices so renderings proceed; an abort of signal stops it at the next slice (cancelled). Resolves to
	// missing when the document is neither open nor retained.
	async statistics(id: string, area: ImageRect | undefined, signal?: AbortSignal): Promise<StatisticsOutcome> {
		if (!this.#documents.has(id) && !this.#retained.has(id)) return { status: 'missing' }
		if (signal?.aborted) return { status: 'cancelled' }
		const requestId = this.#id++
		const cancel = () => this.#post({ type: 'cancel', id: requestId })
		signal?.addEventListener('abort', cancel, { once: true })

		try {
			const response = await this.#request({ type: 'statistics', id: requestId, document: id, ...(area && { area }) })
			if (response.status === 'statistics') return { status: 'completed', statistics: response.statistics, conversion: response.conversion, ...(response.mosaic && { mosaic: response.mosaic }) }
			if (response.status === 'missing') return { status: 'missing' }
			if (response.status === 'superseded') return { status: 'cancelled' }
			throw responseError(response)
		} finally {
			signal?.removeEventListener('abort', cancel)
		}
	}

	// Returns a copy of the native decoded samples of a rectangle of an open document, which must lie inside the image:
	// its channels, precision, and normalized scale, NaN and infinities kept, never debayered nor converted to luminance,
	// with the conversion to the scale of the source and the trusted CFA pattern. Meant for small tiles of a pixel
	// readout. Resolves to undefined when the document is not open.
	async samples(id: string, rect: ImageRect): Promise<SampleTile | undefined> {
		if (!this.#documents.has(id)) return undefined
		const response = await this.#request({ type: 'samples', id: this.#id++, document: id, rect })
		if (response.status === 'samples') return { rect: response.rect, channels: response.channels, samples: response.samples, conversion: response.conversion, ...(response.cfa && { cfa: response.cfa }) }
		if (response.status === 'missing') return undefined
		throw responseError(response)
	}

	// Adopts a live stack snapshot as a new derived document, with the
	// floating-point header and the history of its provenance. The buffer of the image is transferred to the worker, so
	// the caller must not use it afterwards.
	async adopt(image: Image, provenance: ImageProvenance): Promise<ImageInfo> {
		const response = await this.#request({ type: 'adopt', id: this.#id++, image, provenance }, [image.raw.buffer])
		if (response.status !== 'adopted') throw responseError(response)
		this.#documents.set(response.info.id, documentRecord(response.info))
		return response.info
	}

	// Asks the worker to encode a document, a JPEG rendered with settings.
	// Throws DisplayError for a JPEG the settings cannot render.
	async #encode(id: string, format: SaveFormat, settings?: DisplaySettings): Promise<Uint8Array<ArrayBuffer> | undefined> {
		const response = await this.#request({ type: 'encode', id: this.#id++, document: id, format, ...(settings && { settings }) })
		if (response.status === 'encoded') return response.bytes
		if (response.status === 'missing') return undefined
		if (response.status === 'invalid') throw new DisplayError(response.error)
		throw responseError(response)
	}

	// Writes a document to a file of the server. Never replaces the file of an open document, nor any
	// existing file unless overwrite is set; the file appears only once completely written. Resolves to
	// missing for an unknown id, original for the file of an open document, and exists for an existing
	// file. The document is left as it is. Throws DisplayError for a JPEG the settings cannot render, and any other
	// error when the file cannot be written.
	async save(id: string, { path, format, settings, overwrite = false }: SaveRequest): Promise<SaveOutcome> {
		if (!this.#documents.has(id)) return { status: 'missing' }
		const target = resolve(path)
		const key = comparablePath(target)
		for (const { path: source } of this.#documents.values()) if (source !== undefined && comparablePath(source) === key) return { status: 'original' }
		if (!overwrite && (await Bun.file(target).exists())) return { status: 'exists' }

		const bytes = await this.encode(id, format, settings)
		if (!bytes) return { status: 'missing' }

		const temporary = `${target}.${Bun.randomUUIDv7()}.tmp`

		try {
			const handle = await open(temporary, 'w')

			try {
				await handle.writeFile(bytes)
				await handle.sync()
			} finally {
				await handle.close()
			}

			if (overwrite) await rename(temporary, target)
			else if (!(await publishNew(temporary, target))) return { status: 'exists' }
		} finally {
			// Gone already once renamed; a hard link leaves its temporary name behind.
			await rm(temporary, { force: true })
		}

		return { status: 'saved', path: target }
	}

	// Returns the name of an open document, or undefined for an unknown id.
	name(id: string): string | undefined {
		return this.#documents.get(id)?.name
	}

	// Closes a document: every route answers it as unknown from now on, and its pixels are released at once,
	// or when its last retention is released. Returns false for an unknown id.
	close(id: string): boolean {
		if (!this.#documents.delete(id)) return false
		this.#owners.delete(id)
		if (!this.#retained.has(id)) this.#discard(id)
		return true
	}

	// Retains an open document, so its pixels stay until release(id) even if it is closed meanwhile. Every
	// retain must be balanced by one release. Returns the size of the image, or undefined for an unknown id,
	// which is not retained.
	retain(id: string): DocumentSize | undefined {
		const record = this.#documents.get(id)
		if (!record) return undefined
		const retention = this.#retained.get(id)
		if (retention) retention.holds++
		else this.#retained.set(id, { record, holds: 1 })
		return { width: record.width, height: record.height }
	}

	// Releases one retention of a document, releasing its pixels when it was the last one and the document
	// is closed. Ignored for a document that is not retained, such as one lost with the worker.
	release(id: string): void {
		const retention = this.#retained.get(id)
		if (!retention) return
		if (--retention.holds > 0) return
		this.#retained.delete(id)
		if (!this.#documents.has(id)) this.#discard(id)
	}

	// Registers a receiver of released documents and returns its unregistration.
	onDiscard(listener: ImageDiscardListener): VoidFunction {
		this.#discardListeners.add(listener)
		return () => this.#discardListeners.delete(listener)
	}

	// Releases the pixels of a document that is neither open nor retained.
	#discard(id: string): void {
		this.#post({ type: 'close', document: id })
		for (const listener of this.#discardListeners) listener(id)
	}

	// Sends a request to the worker, transferring the given buffers, and resolves to its response.
	#request(request: AnsweredRequest, transfer: Transferable[] = []): Promise<ImageWorkerResponse> {
		const resolvers = Promise.withResolvers<ImageWorkerResponse>()
		this.#pending.set(request.id, resolvers)
		this.#post(request, transfer)
		return resolvers.promise
	}

	// Posts a message to the worker, starting it on first use. Messages are cloned except the transferred
	// buffers, which the worker owns afterwards.
	#post(message: ImageWorkerRequest, transfer: Transferable[] = []): void {
		this.#start().postMessage(message, transfer)
	}

	// Starts the worker on first use.
	#start(): Worker {
		if (this.#worker) return this.#worker

		// The compiled executable defines the embedded path of the worker (see app/build.ts); elsewhere it
		// is resolved next to this module.
		const worker = new Worker(process.env.NEBULOSA_IMAGE_WORKER ?? new URL('./images.worker.ts', import.meta.url)) as ImageWorker
		worker.addEventListener('message', (event: MessageEvent<ImageWorkerResponse>) => this.#settle(event.data))
		// A worker that dies, or fails to load at all, reports it here. Without this listener the requests
		// it was carrying would never settle.
		worker.addEventListener('error', (event) => this.#fail(event.message))
		// The worker is idle between requests and must not keep the process alive on its own.
		worker.unref()
		this.#worker = worker
		return worker
	}

	// Settles the request the response belongs to.
	#settle(response: ImageWorkerResponse): void {
		const resolvers = this.#pending.get(response.id)
		if (!resolvers) return
		this.#pending.delete(response.id)
		resolvers.resolve(response)
	}

	// Ends the worker of a server stopping in place, along with every document it held, and fails every request it was
	// carrying; a hot reload would otherwise keep it, with all its pixels, beside the worker of the next run.
	[Symbol.dispose]() {
		this.#presence[Symbol.dispose]()
		this.#drop('the image store was stopped')
	}

	// Stops a client that is gone for good holding its documents, closing those no other client holds.
	#expire(client: string) {
		for (const [id, { clients }] of this.#owners) if (clients.delete(client) && clients.size === 0) this.close(id)
	}

	// Discards the worker after it failed. The next request starts a fresh worker.
	#fail(reason: string): void {
		console.error('image worker failed:', reason)
		this.#drop(`image worker failed: ${reason}`)
	}

	// Terminates the worker, forgets every document it held, telling the discard listeners, and rejects every request it
	// was carrying with reason.
	#drop(reason: string): void {
		this.#worker?.terminate()
		this.#owners.clear()
		this.#worker = undefined
		const lost = new Set([...this.#documents.keys(), ...this.#retained.keys()])
		this.#documents.clear()
		this.#retained.clear()
		for (const id of lost) for (const listener of this.#discardListeners) listener(id)

		const pending = this.#pending.values().toArray()
		this.#pending.clear()
		for (const resolvers of pending) resolvers.reject(new Error(reason))
	}
}

// Image documents of the server.
export const images = new ImageStore()

// Extensions of the files of each format.
const FORMAT_EXTENSIONS: Readonly<Record<ImageFormat, string>> = { fits: 'fits', xisf: 'xisf' }

// Extension of an image file a document name may end with (FITS, XISF, or JPEG), which a download name replaces.
const IMAGE_EXTENSION = /\.(fits?|fts|xisf|jpe?g)$/i

// Returns the name a document is downloaded under in a format: its name with the extension of the format instead of
// the image extension it may already have.
export function downloadName(name: string, format: ImageFormat): string {
	return `${name.replace(IMAGE_EXTENSION, '') || 'image'}.${FORMAT_EXTENSIONS[format]}`
}

// Body of POST /api/images.
export interface ImageOpenRequest {
	// Path of the FITS or XISF file on the server.
	readonly path: string
	// Id of the client (the page) that holds the document, which closes once that client is gone for DOCUMENT_GRACE.
	readonly client?: string
}

// Body of a claim of an image document by a client (POST /api/images/:id/claim).
export interface ImageClaimRequest {
	// Id of the client (the page) that holds the document from now on.
	readonly client: string
}

// Routes of the image documents.
export function createImageRoutes(images: ImageStore) {
	return {
		'/api/images': {
			// Opens a FITS or XISF file of the server ({ path, client }) as an image document owned by the client: responds 201 with the ImageInfo,
			// 404 when the file does not exist, and 415 when it is not a FITS or XISF image.
			POST: async (req) => {
				const { path, client } = (await req.json()) as ImageOpenRequest

				try {
					return Response.json(await images.open(path, client), { status: 201 })
				} catch (error) {
					if (error instanceof ImageOpenError) return errorResponse(error.message, error.status, error.status === 404 ? ('notFound' satisfies ImageErrorCode) : ('unsupportedFormat' satisfies ImageErrorCode))
					throw error
				}
			},
		},
		'/api/images/:id': {
			// Closes an image document, or with ?client= stops that client holding it, closing it once no client holds it;
			// 404 when it is not open.
			DELETE: (req) => {
				const client = new URL(req.url).searchParams.get('client')
				const closed = client === null ? images.close(req.params.id) : images.relinquish(req.params.id, client)
				return closed ? new Response(null, { status: 204 }) : errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
			},
		},
		'/api/images/:id/claim': {
			// Makes a client ({ client }) one of the clients holding a document a client opened: responds with its ImageInfo,
			// 404 when no client holds it (closed, or opened by a service).
			POST: async (req) => {
				const { client } = (await req.json()) as ImageClaimRequest
				const info = images.claim(req.params.id, client)
				return info ? Response.json(info) : errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
			},
		},
		'/api/images/:id/render': {
			// Renders an image document with a RenderRequest: responds with the JPEG and its RenderResult in RENDER_HEADER,
			// 404 when the document is not open, 409 when a newer rendering of the document or an aborted request dropped
			// it, and 422 when the settings cannot be applied to the image.
			POST: async (req) => {
				const outcome = await images.render(req.params.id, (await req.json()) as RenderRequest, req.signal)
				if (outcome.status === 'missing') return errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
				if (outcome.status === 'superseded') return errorResponse('Rendering superseded', 409, 'superseded' satisfies ImageErrorCode)
				if (outcome.status === 'invalid') return errorResponse(outcome.error, 422, 'invalidSettings' satisfies ImageErrorCode)
				return new Response(outcome.jpeg, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', [RENDER_HEADER]: JSON.stringify(outcome.result) } })
			},
		},
		'/api/images/:id/save': {
			// Writes a copy of an image document to a file of the server with a SaveRequest: responds with the SaveResult
			// once the file is written, 404 when the document is not open, 409 when the target is the file of an open
			// document or exists without overwrite, 422 when the settings of a JPEG cannot be applied to the image, and 500
			// when the file cannot be written.
			POST: async (req) => {
				try {
					const outcome = await images.save(req.params.id, (await req.json()) as SaveRequest)
					if (outcome.status === 'missing') return errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
					if (outcome.status === 'original') return errorResponse('An open image is read from this file; choose another one', 409, 'original' satisfies ImageErrorCode)
					if (outcome.status === 'exists') return errorResponse('The file already exists', 409, 'exists' satisfies ImageErrorCode)
					return Response.json({ path: outcome.path } satisfies SaveResult)
				} catch (error) {
					if (error instanceof DisplayError) return errorResponse(error.message, 422, 'invalidSettings' satisfies ImageErrorCode)
					return errorResponse(`Unable to write the file: ${Error.isError(error) ? error.message : String(error)}`, 500, 'writeFailed' satisfies ImageErrorCode)
				}
			},
		},
		'/api/images/:id/samples': {
			// Native decoded samples of a rectangle (?left&top&width&height, inside the image, at most SAMPLE_TILE_SIZE on a
			// side) of an open image document, as the binary envelope of imagesamples.ts; 404 when it is not open.
			GET: async (req) => {
				const query = new URL(req.url).searchParams
				const rect = { left: Number(query.get('left')), top: Number(query.get('top')), width: Number(query.get('width')), height: Number(query.get('height')) }
				const tile = await images.samples(req.params.id, rect)
				if (!tile) return errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
				const body = encodeSampleTile({ ...tile.rect, channels: tile.channels, conversion: tile.conversion, ...(tile.cfa && { cfa: tile.cfa }) }, tile.samples)
				return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } })
			},
		},
		'/api/images/:id/file': {
			// Downloads a copy of an image document (?format=fits|xisf) as an attachment named after it (downloadName); 404
			// when it is not open.
			GET: async (req) => {
				const id = req.params.id
				const format = (new URL(req.url).searchParams.get('format') ?? 'fits') as ImageFormat
				const bytes = await images.encode(id, format)
				if (!bytes) return errorResponse('Image not found', 404, 'notFound' satisfies ImageErrorCode)
				const name = downloadName(images.name(id) ?? 'image', format)
				// The plain filename keeps only ASCII for old clients; filename* carries the exact UTF-8 name.
				const disposition = `attachment; filename="${name.replaceAll(/[^\u0020-\u007E]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`
				return new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': disposition, 'Cache-Control': 'no-store' } })
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
