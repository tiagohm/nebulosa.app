import { stat } from 'fs/promises'
import { basename } from 'path'
import type { Writable } from 'nebulosa/src/core/types'
import type { CaptureAim, CaptureFileState, CaptureFrame, CaptureSettings } from './captures'
import type { ConnectionRegistryEvent } from './connection'
import type { AppDatabase } from './database'
import { type EquipmentResolver, NO_EQUIPMENT } from './equipment'
import type { FrameMetrics } from './framemetrics.analysis'
import { errorResponse } from './http'
import type { Binning, ImageAcquisition, ImageInfo, ImageStore } from './images'
import type { OperationDevice } from './operations'
import { ClientPresence } from './websocket'

// Capture frame registry: the index of the frames acquired by Camera Capture and the camera operations (the origins of
// CaptureFrameOrigin), by physical camera
// (connection id + device id), so the Images workspace can show the latest frame of any camera and its recent saved
// frames. It never holds pixels: a frame is available while its capture document is open in the image store, or
// while its saved file exists, which is opened as a new document when asked. A frame is identified by its frameId
// (session id and generation), which always names the same acquisition, whatever document currently holds its
// pixels, and its origin names the operation that took it. Every producer shares one latest frame per camera,
// ordered by the order the registry received them, never by their session numbering.
//
// Each camera keeps two collections with their own retention: its latest frame, the newest one the preview
// decoded (previewed only, being saved, or saved), and its saved frames, the newest FRAMES_PER_SOURCE frames whose
// file was written, which is the only history. A frame the preview decoded is never added to the saved frames
// unless its file is written, so any number of previewed-only frames never evicts a saved one; the latest frame
// counts among the saved frames only when it was saved itself. The frames of the camera operations other than Flat Wizard and
// Dark Library Wizard are never saved: their files are auxiliary and deleted after each measurement, so they only ever
// become the latest frame. A Flat Wizard frame is
// previewed from its staging file and saved only once accepted, when published() names its final path. A previous latest
// frame that was not saved is kept in memory among the transient frames of its camera (at most FRAMES_PER_SOURCE), only so its state can still be
// asked for, and is never listed.
//
// The registry owns the closing of capture documents: the latest previewed frame of each camera stays open,
// and an older one stays open only while a lease holds it. A lease belongs to a client (one browser tab, by
// the id it opens the event socket with); when the last socket of a client closes, its leases are released
// after LEASE_GRACE, so a phone whose screen locks finds its frames again when it comes back, and a tab that
// reopens its socket reconciles the leases it still uses. At most MAX_LEASED_FRAMES documents are kept open
// by leases besides the latest frames.
//
// The metadata of every saved frame is a row of capture_frames in the operational database, written when its file
// is, and kept whatever the registry still lists; previewed-only frames are never written. A frame whose write is
// later reported failed loses its row. After a restart no frame is in memory and no camera has a latest frame: the
// newest FRAMES_PER_SOURCE saved frames of each camera are read again, each available when its file exists, with the
// origin it was recorded with. No directory is ever scanned. A row that cannot be written is reported on the console
// and never fails the capture that produced it. Older saved frames are listed by pages read from the database, and kept
// in memory once listed or opened, at most ARCHIVED_FRAMES per camera besides those with an open document.
//
// A saved frame Frame Metrics measured keeps the small JPEG thumbnail its measurement made, in capture_frame_thumbnails,
// deleted with its row; only the newest THUMBNAILS_PER_CAMERA frames of each camera keep theirs. A summary says whether a
// frame has one, so a client asks only for those that exist. A preview-only frame has no row and keeps no thumbnail.
//
// Every frame records, once, when the registry first learns of it, the equipment its device resolves to then (see
// equipment.ts), so rebinding the device never changes it; a frame of a device linked to no equipment records none, and
// a capture is never refused for it. Image Stacking reads it back by path. A camera of
// the registry is its equipment, whatever connection, endpoint, or device id reached it: the frames of every run are
// listed together, under the device that resolves to it now, or under the device that took the latest of them while
// none does. A frame of a device without equipment belongs to a camera of its own, keyed by the ids of that device. The
// connection and device ids of a row are only a record of what took it.

// Saved frames listed per camera, newest first; older ones stay in the database only. Also the number of transient
// frames kept in memory per camera, and the size of a page of older saved frames a request does not size.
export const FRAMES_PER_SOURCE = 20

// Largest page of older saved frames.
export const MAX_FRAME_PAGE = 200

// Older saved frames kept in memory per camera once listed or opened, besides those with an open document.
const ARCHIVED_FRAMES = 200

// Documents kept open by leases besides the latest frame of each camera.
export const MAX_LEASED_FRAMES = 16

// Time the leases of a client survive after its last socket closed, in milliseconds.
export const LEASE_GRACE = 10 * 60 * 1000

// Saved frames of a camera that keep their thumbnail, the newest ones: about 4 to 8 KB each, some 16 MB per camera.
export const THUMBNAILS_PER_CAMERA = 2000

// Columns a saved frame is read with: those of its row, and whether it keeps a thumbnail (FrameRow).
const FRAME_COLUMNS = '*, EXISTS (SELECT 1 FROM capture_frame_thumbnails WHERE capture_frame_thumbnails.frame_id = capture_frames.frame_id) AS thumbnail'

// Whether the pixels of a frame can be opened:
// - memory: its document is open in the image store.
// - file: its saved file exists and is opened as a new document.
// - saving: its file is being written and its document is closed; it can be opened once written.
// - unavailable: neither, for the reason given.
export type CaptureFrameAvailability = 'memory' | 'file' | 'saving' | 'unavailable'

// Operation that took a frame:
// - capture: Camera Capture, previewed only or saved.
// - autofocus: an Auto Focus session, sampled or verifying; never saved.
// - tppa: a TPPA session, a pose or a refinement frame; never saved.
// - ipolar: an iPolar session, a calibration pose, a rejected candidate, or a refinement frame; never saved.
// - mountPointing: a mount pointing session, one frame per attempt at a waypoint; never saved.
// - targetCentering: a Target Centering session, one frame per measurement; never saved.
// - darv: a DARV measurement, one frame per measurement; never saved.
// - flatWizard: a Flat Wizard session, a trial or a final frame; saved once its final frame was accepted and published.
// - darkLibraryWizard: a Dark Library Wizard session, one frame per attempt; saved once it was accepted and published.
// - guiding: a guiding session, the newest guide frame previewed; never saved.
export type CaptureFrameOrigin = 'capture' | 'autofocus' | 'tppa' | 'ipolar' | 'mountPointing' | 'targetCentering' | 'darv' | 'flatWizard' | 'darkLibraryWizard' | 'sensorCharacterization' | 'guiding'

// Why a frame cannot be opened:
// - expired: it was only previewed and its document was closed.
// - fileMissing: its saved file was removed or moved.
// - saveFailed: the write of its file failed and its document was closed.
// - restarted: it was only previewed before the server restarted.
export type CaptureFrameUnavailableReason = 'expired' | 'fileMissing' | 'saveFailed' | 'restarted'

// Optics a frame was taken through: the effective focal length its request named and the unbinned pixel size of its
// camera, which give its image scale.
export interface FrameOptics {
	// Effective focal length, focal multiplier included, in millimeters, > 0.
	readonly focalLength: number
	// Unbinned pixel size, in micrometers, each > 0: the one the camera reported, else the one its equipment declares, as a
	// square pixel; absent when neither is known.
	readonly pixelSize?: { readonly x: number; readonly y: number }
}

// What a capture used for a frame, recorded from its request and the devices it snoops when the file is written, rather than
// from the header, which a frame the preview skipped never had read, and which says nothing of the readout mode, the
// rotator, or where the frame was meant to point. The rotator angle is in degrees, the aim in radians.
export interface FrameCaptureSettings {
	// Name of what the frame is of, the object of the request; absent when it named none. Written into the file as OBJECT.
	readonly object?: string
	// Name of the slot of the snooped wheel in place before the exposure; absent without a wheel.
	readonly filter?: string
	// Binning, gain, and offset requested.
	readonly binX: number
	readonly binY: number
	readonly gain: number
	readonly offset: number
	// Readout mode: the frame format requested, else the one the camera keeps; empty when it has none.
	readonly readoutMode: string
	// Snooped rotator: the equipment it resolves to (absent when none), and the mechanical angle it reported, degrees.
	readonly rotator?: { readonly equipmentId?: string; readonly angle: number }
	// False when the file keeps the header the driver sent, without the object and the snooped devices' keywords it could
	// not write itself (frameheader.ts), because the payload could not be completed; absent when it was completed.
	readonly headerCompleted?: false
	// Exposure time requested, in seconds; absent for a frame saved before it was recorded.
	readonly exposure?: number
	// Field a LIGHT frame was meant for, as its capture named it; absent when none was named.
	readonly aim?: CaptureAim
	// Optics the frame was taken through; absent when its capture named no focal length.
	readonly optics?: FrameOptics
}

// What a capture hands to the registry of what it used for a frame: the settings, with the snooped rotator as a device of an
// open connection, whose equipment the registry resolves.
export type FrameCaptureInput = Omit<FrameCaptureSettings, 'rotator'> & { readonly rotator?: { readonly device: OperationDevice; readonly angle: number } }

// A saved LIGHT frame of a capture, as matched flats and campaigns read it.
export interface LightFrameRecord {
	readonly frameId: string
	// Instant the exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// What the capture used; absent for a frame saved before it was recorded.
	readonly capture?: FrameCaptureSettings
	// Acquisition data read from the header; absent for a frame never decoded.
	readonly acquisition?: ImageAcquisition
	// Width and height in pixels, channels, and CFA pattern; absent for a frame never decoded.
	readonly geometry?: { readonly width: number; readonly height: number; readonly channels: number; readonly cfa?: string }
	// What Frame Metrics measured of the frame; absent when it was not measured.
	readonly metrics?: FrameMetrics
}

// A saved LIGHT frame of a capture with its camera, as campaigns follow it frame by frame and the Night Report reads it.
export interface CameraLightFrameRecord extends LightFrameRecord {
	// Equipment of the camera that took it; absent when its device resolved to none, or that equipment was deleted.
	readonly cameraId?: string
	// Name of the camera device that took it.
	readonly cameraName: string
}

// Metadata of a frame, as persisted. Every datum is the one of the acquisition, never changed later.
interface StoredFrame {
	// Identity of the frame: the session id and the generation.
	readonly frameId: string
	// Operation that took the frame.
	readonly origin: CaptureFrameOrigin
	// Order of the frame among every frame of the registry; increases with every new frame.
	readonly sequence: number
	// Id of the connection that provided the camera when the frame was taken.
	readonly connectionId: string
	// Exact id of the camera then.
	readonly deviceId: string
	// Driver-reported camera name.
	readonly cameraName: string
	// Equipment the device resolved to when the frame was taken; absent when it was linked to none, or when
	// that camera was deleted since.
	cameraId?: string
	// Id of the capture or Auto Focus session.
	readonly sessionId: string
	// Frame number within the session, from 1.
	readonly generation: number
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Frame type the capture requested.
	readonly frameType: CaptureSettings['frameType']
	// Width, in pixels; absent for a saved frame never decoded.
	width?: number
	// Height, in pixels; absent for a saved frame never decoded.
	height?: number
	// Number of channels; absent for a saved frame never decoded.
	channels?: number
	// FITS BITPIX; absent when not reported.
	bitpix?: number
	// CFA pattern of a mono CFA mosaic.
	cfa?: CaptureFrame['cfa']
	// Acquisition data read from the header; absent for a saved frame never decoded.
	acquisition?: ImageAcquisition
	// What Frame Metrics measured of the frame (framemetrics.ts); absent when it was not measured.
	metrics?: FrameMetrics
	// Absolute path of the saved file; absent when only previewed. Set once by a publication. Never sent to clients.
	path?: string
	// State of the write of the file; absent when only previewed.
	file?: CaptureFileState
	// What the capture used, recorded when its file was written; absent for a frame of another operation.
	capture?: FrameCaptureSettings
}

// Frame of the registry, with what only lives in memory.
interface FrameEntry extends StoredFrame {
	// Optics its preview named, completed as those of a capture are (#completedOptics); absent when it named none. A saved
	// frame reads the optics its capture recorded instead, which survive a restart.
	optics?: FrameOptics
	// Binning its preview named, the one its request asked for; absent when it named none. A saved frame reads the binning
	// its capture recorded instead.
	binning?: Binning
	// Id of the open document holding the pixels; absent when none is open.
	imageId?: string
	// Description of that document.
	info?: ImageInfo
	// Revision of the latest change of the frame.
	revision: number
	// Whether the frame was read from the database, so it was never in memory since the server started.
	readonly restored: boolean
	// Whether the saved file was found missing by the latest check.
	missing?: boolean
	// Values of the row of the database as last written, joined; absent when the frame has no row.
	persisted?: string
	// Whether the database keeps a thumbnail of the frame.
	thumbnail?: boolean
}

// Frame as published to clients.
export interface CaptureFrameSummary {
	// Identity of the frame.
	readonly frameId: string
	// Operation that took the frame.
	readonly origin: CaptureFrameOrigin
	// Order of the frame among every frame; a larger one is newer.
	readonly sequence: number
	// Revision of the latest change of the frame; a smaller one is older news.
	readonly revision: number
	// Id of the connection of the camera now (the one of its latest frame while no device is the camera).
	readonly connectionId: string
	// Exact id of the camera on that connection.
	readonly deviceId: string
	// Driver-reported camera name.
	readonly cameraName: string
	// Id of the capture or Auto Focus session.
	readonly sessionId: string
	// Frame number within the session, from 1.
	readonly generation: number
	// Instant the frame's exposure was commanded, Unix milliseconds (UTC).
	readonly time: number
	// Frame type the capture requested.
	readonly frameType: CaptureSettings['frameType']
	// Width, in pixels; absent for a saved frame never decoded.
	readonly width?: number
	// Height, in pixels; absent for a saved frame never decoded.
	readonly height?: number
	// Number of channels; absent for a saved frame never decoded.
	readonly channels?: number
	// FITS BITPIX; absent when not reported.
	readonly bitpix?: number
	// CFA pattern of a mono CFA mosaic.
	readonly cfa?: CaptureFrame['cfa']
	// Acquisition data read from the header; absent for a saved frame never decoded.
	readonly acquisition?: ImageAcquisition
	// What Frame Metrics measured of the frame; absent when it was not measured.
	readonly metrics?: FrameMetrics
	// Optics the frame was taken through, which give its image scale with its binning: the ones its capture recorded, else
	// the ones its preview named; absent for a frame of another operation, or one whose capture named no focal length.
	readonly optics?: FrameOptics
	// Binning its capture recorded, else the one its preview named, else the one its header names; absent when none is known.
	readonly binning?: Binning
	// Whether the frame has a thumbnail, served by GET /api/capture-frames/frames/:frameId/thumbnail; absent when not.
	readonly thumbnail?: true
	// Name of the saved file, without its directory; absent when only previewed.
	readonly fileName?: string
	// State of the write of the file; absent when only previewed.
	readonly file?: CaptureFileState
	// Id of the open document holding the pixels; absent when none is open.
	readonly imageId?: string
	// Whether the frame can be opened.
	readonly availability: CaptureFrameAvailability
	// Why it cannot; present only when unavailable.
	readonly reason?: CaptureFrameUnavailableReason
}

// Camera of the registry, as published to clients.
export interface CaptureSourceSummary {
	// Id of the connection that provides the camera.
	readonly connectionId: string
	// Exact id of the camera.
	readonly deviceId: string
	// Driver-reported camera name, as of its latest frame.
	readonly cameraName: string
	// Whether the camera is connected now.
	readonly connected: boolean
	// Latest frame the preview decoded since the server started, available or not; absent before the first one.
	readonly latestFrameId?: string
	// Newest frame that can be opened: the latest frame, or the newest saved frame whose file exists when the latest
	// cannot be opened or there is none.
	readonly latestAvailableFrameId?: string
	// Whether the camera has no latest frame since the server started, so latestAvailableFrameId, when present, is a
	// saved frame of an earlier run rather than a preview still in memory.
	readonly latestRestored: boolean
	// Saved frames of the camera: every row the database keeps for it.
	readonly count: number
	// Revision of the latest change of the camera or one of its frames; a smaller one is older news.
	readonly revision: number
}

// Snapshot of GET /api/capture-frames.
export interface CaptureFramesSnapshot {
	// Identity of this run of the server; a different one means the server restarted.
	readonly epoch: string
	// Saved frames remembered per camera.
	readonly limit: number
	// Cameras with frames, the most recently updated first.
	readonly sources: readonly CaptureSourceSummary[]
}

// Frames of a camera: its latest frame and a page of its saved frames, newest first.
export interface CaptureFramePage {
	// Latest frame the preview decoded since the server started; absent before the first one. It is also among the
	// saved frames when it was saved.
	readonly latest?: CaptureFrameSummary
	// Saved frames of the page, newest first.
	readonly frames: readonly CaptureFrameSummary[]
	// Cursor of the page of older saved frames, passed as ?before=; absent on the last page.
	readonly next?: string
}

// Body of POST /api/capture-frames/frames/:frameId/open.
export interface CaptureFrameOpenRequest {
	// Client the lease belongs to: the id the tab opened its event socket with.
	readonly client: string
}

// Response of an opened frame: the lease that keeps its document open, the document, and the frame.
export interface CaptureFrameOpened {
	// Id of the lease, released by DELETE /api/capture-frames/leases/:lease.
	readonly lease: string
	// Document holding the pixels of the frame.
	readonly info: ImageInfo
	// Frame opened.
	readonly frame: CaptureFrameSummary
}

// Body of PUT (or POST, for a beacon) /api/capture-frames/clients/:client/leases.
export interface CaptureLeaseReconcileRequest {
	// Leases the client still uses; its other leases are released.
	readonly leases: readonly string[]
}

// Response of a lease reconciliation.
export interface CaptureLeaseReconcileResponse {
	// Leases of the request that no longer exist, whose documents may be gone.
	readonly lost: readonly string[]
}

// Stable code of a refused frame open: notFound (unknown frame), expired, fileMissing, saveFailed (see
// CaptureFrameUnavailableReason; restarted is answered as expired), saving (the file is being written and the
// document is closed), limit (MAX_LEASED_FRAMES reached), unreadable (the saved file cannot be decoded).
export type CaptureFrameErrorCode = 'notFound' | 'expired' | 'fileMissing' | 'saveFailed' | 'saving' | 'limit' | 'unreadable'

// Outcome of a frame open.
export type CaptureFrameOpenOutcome = ({ readonly status: 'opened' } & CaptureFrameOpened) | { readonly status: 'refused'; readonly code: CaptureFrameErrorCode }

// Notification published when a frame is added or changes, and when a camera changes (connection, removal of
// its frames).
export type CaptureFrameEvent = { readonly type: 'captureFrame:updated'; readonly frame: CaptureFrameSummary; readonly source: CaptureSourceSummary } | { readonly type: 'captureSource:updated'; readonly source: CaptureSourceSummary }

// Receiver of registry events.
export type CaptureFrameListener = (event: CaptureFrameEvent) => void

// Whether a camera is connected now.
export type CameraConnectedResolver = (connectionId: string, deviceId: string) => boolean

// Options of the registry.
export interface CaptureFrameRegistryOptions {
	// Operational database the saved frames are kept in.
	readonly database: AppDatabase
	// Time the leases of a client survive its last socket, in milliseconds; LEASE_GRACE when absent.
	readonly leaseGrace?: number
	// Whether a camera is connected; every camera is reported disconnected when absent.
	readonly connected?: CameraConnectedResolver
	// Equipment each device resolves to; a frame of a device linked to none records none, as every frame when absent.
	readonly equipment?: EquipmentResolver
	// Saved frames of a camera that keep their thumbnail; THUMBNAILS_PER_CAMERA when absent.
	readonly thumbnailsPerCamera?: number
}

// Camera of the registry.
interface SourceEntry {
	// Key of the camera (sourceKey).
	readonly key: string
	// Equipment of the camera; absent for a device linked to none.
	readonly equipmentId?: string
	// Id of the connection that provides the camera now, or provided it for its latest frame.
	connectionId: string
	// Exact id of the camera on that connection.
	deviceId: string
	// Camera name of the latest frame.
	cameraName: string
	// Latest frame the preview decoded since the server started; it is also among the saved frames once saved.
	latest?: FrameEntry
	// Frames whose file was written, oldest first, at most FRAMES_PER_SOURCE; older ones are rows of the database only.
	readonly saved: FrameEntry[]
	// Former latest frames that were not saved (previewed only, being saved, or failed), oldest first, at most
	// FRAMES_PER_SOURCE; kept in memory only, never listed nor persisted.
	readonly transient: FrameEntry[]
	// Older saved frames read from the database for a page or a lookup, by frame id, in the order they were read.
	readonly archived: Map<string, FrameEntry>
	// Saved frames of the camera: every row the database keeps for it.
	total: number
	// Revision of the latest change.
	revision: number
}

// Lease keeping the document of a frame open.
interface Lease {
	// Frame opened.
	readonly frameId: string
	// Document held.
	readonly imageId: string
	// Client the lease belongs to.
	readonly client: string
}

// Key of a camera: its equipment, or the connection and device ids of a device without one.
export function sourceKey(connectionId: string, deviceId: string, equipmentId?: string) {
	return equipmentId !== undefined ? `equipment:${equipmentId}` : `${connectionId}:${deviceId}`
}

// Key of the camera a row of capture_frames belongs to.
function rowKey(row: Pick<FrameRow, 'connection_id' | 'device_id' | 'camera_id'>) {
	return sourceKey(row.connection_id, row.device_id, row.camera_id ?? undefined)
}

// Identity of a frame of a capture or Auto Focus session.
export function captureFrameId(sessionId: string, generation: number) {
	return `${sessionId}:${generation}`
}

// Row of capture_frames.
interface FrameRow {
	readonly frame_id: string
	readonly sequence: number
	readonly connection_id: string
	readonly device_id: string
	readonly camera_name: string
	readonly camera_id: string | null
	readonly origin: CaptureFrameOrigin
	readonly session_id: string
	readonly generation: number
	readonly time: number
	readonly frame_type: CaptureSettings['frameType']
	readonly width: number | null
	readonly height: number | null
	readonly channels: number | null
	readonly bitpix: number | null
	readonly cfa: CaptureFrame['cfa'] | null
	readonly acquisition: string | null
	readonly metrics: string | null
	readonly path: string
	readonly capture: string | null
	// 1 when the frame keeps a thumbnail, else 0 (FRAME_COLUMNS).
	readonly thumbnail: number
}

// Columns a saved LIGHT frame is read with (LightRow).
const LIGHT_COLUMNS = 'frame_id, time, capture, acquisition, width, height, channels, cfa, metrics'

// Row of a saved LIGHT frame.
type LightRow = Pick<FrameRow, 'frame_id' | 'time' | 'capture' | 'acquisition' | 'width' | 'height' | 'channels' | 'cfa' | 'metrics'>

// Row of a saved LIGHT frame with its camera.
type CameraLightRow = LightRow & Pick<FrameRow, 'camera_id' | 'camera_name'>

// Returns the LIGHT frame of a row with its camera.
function cameraLightOf(row: CameraLightRow): CameraLightFrameRecord {
	return { ...lightOf(row), ...(row.camera_id !== null && { cameraId: row.camera_id }), cameraName: row.camera_name }
}

// Returns the LIGHT frame of a row.
function lightOf({ frame_id, time, capture, acquisition, width, height, channels, cfa, metrics }: LightRow): LightFrameRecord {
	const light: Writable<LightFrameRecord> = { frameId: frame_id, time }
	if (capture !== null) light.capture = JSON.parse(capture) as FrameCaptureSettings
	if (acquisition !== null) light.acquisition = JSON.parse(acquisition) as ImageAcquisition
	if (width !== null && height !== null && channels !== null) light.geometry = { width, height, channels, ...(cfa !== null && { cfa }) }
	if (metrics !== null) light.metrics = JSON.parse(metrics) as FrameMetrics
	return light
}

// Returns the saved frame of a row, as restored after a restart.
function rowFrame(row: FrameRow): FrameEntry {
	const { frame_id, sequence, connection_id, device_id, camera_name, camera_id, origin, session_id, generation, time, frame_type, width, height, channels, bitpix, cfa, acquisition, metrics, path, capture, thumbnail } = row
	const frame: FrameEntry = {
		frameId: frame_id,
		origin,
		sequence,
		connectionId: connection_id,
		deviceId: device_id,
		cameraName: camera_name,
		cameraId: camera_id ?? undefined,
		sessionId: session_id,
		generation,
		time,
		frameType: frame_type,
		width: width ?? undefined,
		height: height ?? undefined,
		channels: channels ?? undefined,
		bitpix: bitpix ?? undefined,
		cfa: cfa ?? undefined,
		acquisition: acquisition === null ? undefined : (JSON.parse(acquisition) as ImageAcquisition),
		metrics: metrics === null ? undefined : (JSON.parse(metrics) as FrameMetrics),
		path,
		...(capture !== null && { capture: JSON.parse(capture) as FrameCaptureSettings }),
		file: 'saved',
		revision: sequence,
		restored: true,
		thumbnail: thumbnail === 1,
	}
	frame.persisted = rowValues(frame).join('\u0000')
	return frame
}

// Values of the row of a saved frame, in the order of the columns of capture_frames.
function rowValues({ frameId, sequence, connectionId, deviceId, cameraName, cameraId, origin, sessionId, generation, time, frameType, width, height, channels, bitpix, cfa, acquisition, metrics, path, capture }: FrameEntry) {
	return [
		frameId,
		sequence,
		connectionId,
		deviceId,
		cameraName,
		cameraId ?? null,
		origin,
		sessionId,
		generation,
		time,
		frameType,
		width ?? null,
		height ?? null,
		channels ?? null,
		bitpix ?? null,
		cfa ?? null,
		acquisition === undefined ? null : JSON.stringify(acquisition),
		metrics === undefined ? null : JSON.stringify(metrics),
		path ?? '',
		capture === undefined ? null : JSON.stringify(capture),
	] as const
}

// Removes an item from a list, if present.
function remove<T>(list: T[], item: T) {
	const index = list.indexOf(item)
	if (index >= 0) list.splice(index, 1)
}

// Appends an item to a list, oldest first, dropping the oldest beyond FRAMES_PER_SOURCE.
function pushLimited<T>(list: T[], item: T) {
	list.push(item)
	if (list.length > FRAMES_PER_SOURCE) list.splice(0, list.length - FRAMES_PER_SOURCE)
}

// Whether a file exists.
async function exists(path: string) {
	try {
		await stat(path)
		return true
	} catch {
		return false
	}
}

// Index of the frames of every camera and the leases on their documents.
export class CaptureFrameRegistry implements Disposable {
	// Identity of this run of the server.
	readonly epoch = Bun.randomUUIDv7()
	// Cameras by key, read from the database on first use.
	#sources?: Map<string, SourceEntry>
	// Document of the latest previewed frame of each camera, by camera key; kept open without a lease.
	readonly #latest = new Map<string, string>()
	// Leases by id.
	readonly #leases = new Map<string, Lease>()
	// Number of leases of each document, by image id.
	readonly #holds = new Map<string, number>()
	// Presence of the clients, releasing the leases of one whose sockets all stayed closed for the lease grace.
	readonly #presence: ClientPresence
	// Files being opened for a frame, by frame id, so concurrent opens share one document.
	readonly #opening = new Map<string, Promise<ImageInfo>>()
	// Last sequence or revision handed out.
	#counter = 0
	// Unregistration of the discard listener.
	readonly #unlisten: VoidFunction
	// Operational database the saved frames are kept in.
	readonly database: AppDatabase
	// Time the leases of a client survive its last socket, in milliseconds.
	readonly leaseGrace: number
	// Whether a camera is connected.
	readonly #connected: CameraConnectedResolver
	// Equipment each device resolves to.
	readonly #cameras: EquipmentResolver
	// Saved frames of a camera that keep their thumbnail.
	readonly thumbnailsPerCamera: number

	// Creates the registry over the image store, publishing every change to listener synchronously. Reading the
	// database waits for the first use.
	constructor(
		readonly images: ImageStore,
		readonly listener: CaptureFrameListener,
		{ database, leaseGrace = LEASE_GRACE, connected = () => false, equipment = NO_EQUIPMENT, thumbnailsPerCamera = THUMBNAILS_PER_CAMERA }: CaptureFrameRegistryOptions,
	) {
		this.database = database
		this.thumbnailsPerCamera = thumbnailsPerCamera
		this.#cameras = equipment
		this.leaseGrace = leaseGrace
		this.#presence = new ClientPresence(leaseGrace, (client) => {
			for (const [id, lease] of this.#leases) if (lease.client === client) this.release(id)
		})
		this.#connected = connected
		this.#unlisten = images.onDiscard((id) => this.#discarded(id))
	}

	// Returns the cameras, reading the newest FRAMES_PER_SOURCE saved frames of each one from the database on first use.
	#load(): Map<string, SourceEntry> {
		if (this.#sources) return this.#sources

		const { db } = this.database
		const rows = db.query<FrameRow, [number]>(`SELECT * FROM (SELECT ${FRAME_COLUMNS}, row_number() OVER (PARTITION BY coalesce(camera_id, connection_id || ':' || device_id) ORDER BY sequence DESC) AS rank FROM capture_frames) WHERE rank <= ? ORDER BY sequence`).all(FRAMES_PER_SOURCE)
		this.#counter = db.query<{ sequence: number | null }, []>('SELECT max(sequence) AS sequence FROM capture_frames').get()?.sequence ?? 0
		const totals = new Map(
			db
				.query<{ connection_id: string; device_id: string; camera_id: string | null; total: number }, []>("SELECT connection_id, device_id, camera_id, count(*) AS total FROM capture_frames GROUP BY coalesce(camera_id, connection_id || ':' || device_id)")
				.all()
				.map((row) => [rowKey(row), row.total]),
		)
		this.#sources = new Map()

		for (const row of rows) {
			const frame = rowFrame(row)
			const key = rowKey(row)
			const source: SourceEntry = this.#sources.get(key) ?? {
				key,
				...(frame.cameraId !== undefined && { equipmentId: frame.cameraId }),
				connectionId: frame.connectionId,
				deviceId: frame.deviceId,
				cameraName: frame.cameraName,
				saved: [],
				transient: [],
				archived: new Map(),
				total: totals.get(key) ?? 0,
				revision: 0,
			}
			source.saved.push(frame)
			source.cameraName = frame.cameraName
			source.connectionId = frame.connectionId
			source.deviceId = frame.deviceId
			source.revision = frame.sequence
			this.#sources.set(key, source)
		}

		for (const source of this.#sources.values()) this.#locate(source)
		return this.#sources
	}

	// Returns every frame of a camera in memory once: its latest, saved, transient, and archived frames.
	#frames(source: SourceEntry): FrameEntry[] {
		const frames = [...source.saved, ...source.transient, ...source.archived.values()]
		if (source.latest && !frames.includes(source.latest)) frames.push(source.latest)
		return frames
	}

	// Returns the cameras with frames, the most recently updated first.
	snapshot(): CaptureFramesSnapshot {
		const sources = Array.from(this.#load().values(), (source) => this.#sourceSummary(source)).sort((a, b) => b.revision - a.revision)
		return { epoch: this.epoch, limit: FRAMES_PER_SOURCE, sources }
	}

	// Returns a page of the saved frames of a camera, newest first, checking that the saved files of the frames not in
	// memory still exist; an empty page for a camera without frames, which may simply not have taken any yet. Without
	// before, the page holds the latest frame and the saved frames the registry remembers; with it, at most limit saved
	// frames (FRAMES_PER_SOURCE when absent, at most MAX_FRAME_PAGE) whose sequence is lower, read from the database.
	// next is the cursor of the following page while older saved frames remain.
	async recent(connectionId: string, deviceId: string, before?: number, limit: number = FRAMES_PER_SOURCE): Promise<CaptureFramePage> {
		const source = this.#load().get(this.#keyOf(connectionId, deviceId))
		if (!source) return { frames: [] }

		if (before === undefined) {
			await Promise.all(source.saved.map((frame) => this.#check(source, frame)))
			const frames = source.saved.toReversed().map((frame) => this.#summary(source, frame))
			const oldest = source.saved[0]
			const next = oldest && source.total > source.saved.length ? String(oldest.sequence) : undefined
			return { ...(source.latest && { latest: this.#summary(source, source.latest) }), frames, ...(next !== undefined && { next }) }
		}

		const size = Math.min(Math.max(1, Math.trunc(limit)), MAX_FRAME_PAGE)
		const rows =
			source.equipmentId !== undefined
				? this.database.db.query<FrameRow, [string, number, number]>(`SELECT ${FRAME_COLUMNS} FROM capture_frames WHERE camera_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`).all(source.equipmentId, before, size + 1)
				: this.database.db.query<FrameRow, [string, string, number, number]>(`SELECT ${FRAME_COLUMNS} FROM capture_frames WHERE camera_id IS NULL AND connection_id = ? AND device_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`).all(source.connectionId, source.deviceId, before, size + 1)
		const known = new Map(this.#frames(source).map((frame) => [frame.frameId, frame]))
		const frames = rows.slice(0, size).map((row) => known.get(row.frame_id) ?? this.#archive(source, rowFrame(row)))
		await Promise.all(frames.map((frame) => this.#check(source, frame)))
		return { frames: frames.map((frame) => this.#summary(source, frame)), ...(rows.length > size && { next: String(frames.at(-1)!.sequence) }) }
	}

	// Returns the key of the camera of a device of an open connection: its equipment when it resolves to one.
	#keyOf(connectionId: string, deviceId: string) {
		return sourceKey(connectionId, deviceId, this.#cameras.resolvedEquipment({ connectionId, deviceId }))
	}

	// Points a camera of an equipment at the device that resolves to it now, if any. Returns whether it moved.
	#locate(source: SourceEntry) {
		const present = source.equipmentId === undefined ? undefined : this.#cameras.presentInterface(source.equipmentId, 'camera')
		if (!present || (present.connectionId === source.connectionId && present.deviceId === source.deviceId)) return false
		source.connectionId = present.connectionId
		source.deviceId = present.deviceId
		return true
	}

	// Keeps an older saved frame of a camera in memory, forgetting the earliest read ones without an open document beyond
	// ARCHIVED_FRAMES. Returns the frame.
	#archive(source: SourceEntry, frame: FrameEntry): FrameEntry {
		source.archived.set(frame.frameId, frame)

		for (const [frameId, archived] of source.archived) {
			if (source.archived.size <= ARCHIVED_FRAMES) break
			if (archived.imageId === undefined && archived !== frame) source.archived.delete(frameId)
		}

		return frame
	}

	// Returns the equipment the saved frame at a path recorded, or undefined when no saved frame is at
	// that path or it recorded none. Paths compare without case on Windows, where they name the same file.
	cameraOfPath(path: string): string | undefined {
		const { db } = this.database
		const row =
			process.platform === 'win32'
				? db.query<{ camera_id: string | null }, [string]>('SELECT camera_id FROM capture_frames WHERE path = ? COLLATE NOCASE ORDER BY sequence DESC LIMIT 1').get(path)
				: db.query<{ camera_id: string | null }, [string]>('SELECT camera_id FROM capture_frames WHERE path = ? ORDER BY sequence DESC LIMIT 1').get(path)
		return row?.camera_id ?? undefined
	}

	// Follows an equipment that was deleted, or merged into another one, in the frames held in memory, whose rows the
	// database already changed, so a later write of one of them never names it again: a deleted equipment leaves them
	// without one, listed by their camera until the server restarts; a merged one gives them the equipment they moved to,
	// and its camera joins the camera of that equipment.
	equipmentRemoved(cameraId: string, mergedInto?: string) {
		const sources = this.#load()

		for (const source of sources.values()) {
			for (const frame of this.#frames(source)) {
				if (frame.cameraId !== cameraId) continue
				frame.cameraId = mergedInto
				frame.persisted = frame.persisted === undefined ? undefined : rowValues(frame).join('\u0000')
			}
		}

		const absorbed = sources.get(sourceKey('', '', cameraId))
		if (mergedInto === undefined || !absorbed) return
		sources.delete(absorbed.key)
		const kept = this.#source(absorbed.connectionId, absorbed.deviceId, absorbed.cameraName, mergedInto)
		const known = new Set(this.#frames(kept).map((frame) => frame.frameId))
		for (const frame of absorbed.saved) if (!known.has(frame.frameId)) this.#save(kept, frame)
		for (const frame of absorbed.transient) if (!known.has(frame.frameId)) pushLimited(kept.transient, frame)
		for (const [frameId, frame] of absorbed.archived) if (!known.has(frameId)) kept.archived.set(frameId, frame)
		kept.latest ??= absorbed.latest
		kept.total = this.database.db.query<{ total: number }, [string]>('SELECT count(*) AS total FROM capture_frames WHERE camera_id = ?').get(mergedInto)!.total
		this.#locate(kept)
		kept.revision = ++this.#counter
		this.listener({ type: 'captureSource:updated', source: this.#sourceSummary(kept) })
	}

	// Returns a frame, or undefined for an unknown one.
	async frame(frameId: string): Promise<CaptureFrameSummary | undefined> {
		const found = this.#find(frameId)
		if (!found) return undefined
		await this.#check(found.source, found.frame)
		return this.#summary(found.source, found.frame)
	}

	// Records a frame Camera Capture or Auto Focus (origin) decoded into the image store, which becomes the latest
	// frame of its camera, and is among its saved frames when its file was already written. The previous latest frame
	// stays among the saved frames when it was saved, and becomes a transient frame otherwise; its document is closed
	// unless a lease holds it. The registry owns the closing of the document from then on.
	previewed(info: ImageInfo, frame: CaptureFrame, cameraName: string, origin: CaptureFrameOrigin = 'capture') {
		const { sessionId, generation, connectionId, deviceId, time, path, file, frameType, width, height, channels, cfa, bitpix, acquisition } = frame
		const cameraId = this.#cameras.resolvedEquipment({ connectionId, deviceId })
		const optics = this.#completedOptics(frame.optics, cameraId)
		const { binning } = frame
		const source = this.#source(connectionId, deviceId, cameraName, cameraId)
		const { key } = source
		const frameId = captureFrameId(sessionId, generation)
		let entry = this.#frames(source).find((e) => e.frameId === frameId)

		if (entry) {
			Object.assign(entry, { width, height, channels, cfa, bitpix, acquisition, optics, binning })
			// The write may have completed before the frame was decoded.
			if (entry.file !== 'saved' && entry.file !== 'failed') entry.file = file
		} else {
			entry = { frameId, origin, sequence: ++this.#counter, connectionId, deviceId, cameraName, cameraId, sessionId, generation, time, frameType, width, height, channels, cfa, bitpix, acquisition, optics, binning, path, file, revision: 0, restored: false }
		}

		entry.imageId = info.id
		entry.info = info
		const previous = source.latest

		if (previous !== entry) {
			remove(source.transient, entry)
			if (previous && !source.saved.includes(previous)) pushLimited(source.transient, previous)
			source.latest = entry
		}

		if (entry.file === 'saved') this.#save(source, entry)

		const previousImageId = this.#latest.get(key)
		this.#latest.set(key, info.id)
		this.#changed(source, entry)
		if (previousImageId !== undefined && previousImageId !== info.id) this.#closeIfUnused(previousImageId)
	}

	// Records what Frame Metrics measured of a frame, kept with the row of a saved frame, and publishes the frame. A frame the
	// registry does not know, such as a preview-only frame the preview skipped, is not recorded. thumbnail, the JPEG its
	// measurement made, is kept only for a frame with a row: a preview-only frame drops it.
	measured(frameId: string, metrics: FrameMetrics, thumbnail?: Uint8Array) {
		const found = this.#find(frameId)
		if (!found) return
		found.frame.metrics = metrics

		if (thumbnail) {
			this.#persist(found.source, found.frame)
			this.#keepThumbnail(found.source, found.frame, thumbnail)
		}

		this.#changed(found.source, found.frame)
	}

	// Returns the JPEG thumbnail of a saved frame, or undefined when it keeps none.
	thumbnail(frameId: string): Uint8Array<ArrayBuffer> | undefined {
		return this.database.db.query<{ jpeg: Uint8Array<ArrayBuffer> }, [string]>('SELECT jpeg FROM capture_frame_thumbnails WHERE frame_id = ?').get(frameId)?.jpeg
	}

	// Keeps the thumbnail of a frame of source that has a row, and deletes those of the frames of source beyond the newest
	// thumbnailsPerCamera, publishing the frames in memory that lose theirs. A failure is reported on the console and the
	// frame keeps no thumbnail.
	#keepThumbnail(source: SourceEntry, frame: FrameEntry, jpeg: Uint8Array) {
		if (frame.persisted === undefined) return
		const { db } = this.database
		let pruned: readonly { frame_id: string }[]

		try {
			pruned = db.transaction(() => {
				db.query('INSERT INTO capture_frame_thumbnails (frame_id, jpeg) VALUES (?, ?) ON CONFLICT (frame_id) DO UPDATE SET jpeg = excluded.jpeg').run(frame.frameId, jpeg)
				const camera = source.equipmentId !== undefined ? 'f.camera_id = ?' : 'f.camera_id IS NULL AND f.connection_id = ? AND f.device_id = ?'
				const keys = source.equipmentId !== undefined ? [source.equipmentId] : [source.connectionId, source.deviceId]
				return db
					.query<{ frame_id: string }, (string | number)[]>(`DELETE FROM capture_frame_thumbnails WHERE frame_id IN (SELECT t.frame_id FROM capture_frame_thumbnails t JOIN capture_frames f ON f.frame_id = t.frame_id WHERE ${camera} ORDER BY f.sequence DESC LIMIT -1 OFFSET ?) RETURNING frame_id`)
					.all(...keys, this.thumbnailsPerCamera)
			})()
		} catch (error) {
			console.warn('capture frames: the thumbnail of a saved frame cannot be recorded', error)
			return
		}

		frame.thumbnail = true
		if (pruned.length === 0) return
		const lost = new Set(pruned.map((row) => row.frame_id))

		for (const entry of this.#frames(source)) {
			if (entry === frame || !lost.has(entry.frameId)) continue
			entry.thumbnail = false
			this.#changed(source, entry)
		}

		if (lost.has(frame.frameId)) frame.thumbnail = false
	}

	// Records the outcome of the write of a frame's file, with what its capture used. A saved frame joins the saved frames of
	// its camera, and one the preview skipped becomes a frame of its own, available from its file; a failed frame never joins
	// them, and one the preview skipped is not recorded.
	written(frame: Pick<CaptureFrame, 'sessionId' | 'generation' | 'connectionId' | 'deviceId' | 'time' | 'frameType'> & { readonly path: string; readonly cameraName: string }, file: CaptureFileState, input?: FrameCaptureInput) {
		const { sessionId, generation, connectionId, deviceId, time, frameType, path, cameraName } = frame
		const frameId = captureFrameId(sessionId, generation)
		const found = this.#find(frameId)
		const cameraId = found ? found.frame.cameraId : this.#cameras.resolvedEquipment({ connectionId, deviceId })
		const capture = input && this.#captureSettings(input, cameraId)

		if (found) {
			found.frame.file = file
			if (capture) found.frame.capture = capture

			if (file === 'saved') {
				remove(found.source.transient, found.frame)
				this.#save(found.source, found.frame)
			} else if (found.source.saved.includes(found.frame)) {
				remove(found.source.saved, found.frame)
				if (found.source.latest !== found.frame) pushLimited(found.source.transient, found.frame)
			}

			this.#changed(found.source, found.frame)
		} else if (file === 'saved') {
			const source = this.#source(connectionId, deviceId, cameraName, cameraId)
			const entry: FrameEntry = { frameId, origin: 'capture', sequence: ++this.#counter, connectionId, deviceId, cameraName, cameraId, sessionId, generation, time, frameType, path, file, ...(capture && { capture }), revision: 0, restored: false }
			this.#save(source, entry)
			this.#changed(source, entry)
		}
	}

	// Records the publication of a frame whose file was written elsewhere first, such as a Flat Wizard frame staged
	// for measurement and published under its final path once accepted: the frame now names that path, as saved, and
	// joins the saved frames of its camera. A frame the registry does not know, because its preview failed or was
	// forgotten, becomes a saved frame of its own, available from its file. This is the only change of a frame's
	// path; written() only records the outcome of a write to the path the frame already names.
	published(frame: Pick<CaptureFrame, 'sessionId' | 'generation' | 'connectionId' | 'deviceId' | 'time' | 'frameType'> & { readonly path: string; readonly cameraName: string }, origin: CaptureFrameOrigin) {
		const { sessionId, generation, connectionId, deviceId, time, frameType, path, cameraName } = frame
		const frameId = captureFrameId(sessionId, generation)
		const found = this.#find(frameId)

		if (found) {
			found.frame.path = path
			found.frame.file = 'saved'
			found.frame.missing = undefined
			remove(found.source.transient, found.frame)
			this.#save(found.source, found.frame)
			this.#changed(found.source, found.frame)
		} else {
			const cameraId = this.#cameras.resolvedEquipment({ connectionId, deviceId })
			const source = this.#source(connectionId, deviceId, cameraName, cameraId)
			const entry: FrameEntry = { frameId, origin, sequence: ++this.#counter, connectionId, deviceId, cameraName, cameraId, sessionId, generation, time, frameType, path, file: 'saved', revision: 0, restored: false }
			this.#save(source, entry)
			this.#changed(source, entry)
		}
	}

	// Returns the saved LIGHT frames of the captures of a camera equipment taken at since (Unix milliseconds) or later, oldest
	// first, with what their captures used, what their headers said, and what Frame Metrics measured.
	lights(cameraId: string, since: number): LightFrameRecord[] {
		return this.database.db.query<LightRow, [string, number]>(`SELECT ${LIGHT_COLUMNS} FROM capture_frames WHERE camera_id = ? AND frame_type = 'LIGHT' AND origin = 'capture' AND time >= ? ORDER BY time`).all(cameraId, since).map(lightOf)
	}

	// Returns a saved LIGHT frame of a capture with its camera, or undefined when no such frame is saved.
	light(frameId: string): CameraLightFrameRecord | undefined {
		const row = this.database.db.query<CameraLightRow, [string]>(`SELECT ${LIGHT_COLUMNS}, camera_id, camera_name FROM capture_frames WHERE frame_id = ? AND frame_type = 'LIGHT' AND origin = 'capture'`).get(frameId)
		return row ? cameraLightOf(row) : undefined
	}

	// Returns the paths of the files of saved frames, by frame id; a frame not saved is absent. For the server only: a path is
	// never sent to a client.
	paths(frameIds: Iterable<string>): Map<string, string> {
		const query = this.database.db.query<{ path: string }, [string]>('SELECT path FROM capture_frames WHERE frame_id = ?')
		const paths = new Map<string, string>()

		for (const frameId of frameIds) {
			const row = query.get(frameId)
			if (row) paths.set(frameId, row.path)
		}

		return paths
	}

	// Returns the saved LIGHT frames of the captures of every camera taken at from or later and before to (Unix ms), oldest
	// first, with their cameras.
	lightsBetween(from: number, to: number): CameraLightFrameRecord[] {
		return this.database.db.query<CameraLightRow, [number, number]>(`SELECT ${LIGHT_COLUMNS}, camera_id, camera_name FROM capture_frames WHERE frame_type = 'LIGHT' AND origin = 'capture' AND time >= ? AND time < ? ORDER BY time, sequence`).all(from, to).map(cameraLightOf)
	}

	// Returns optics the camera reported no pixel size for completed with the one its equipment (cameraId) declares, as a
	// square pixel; the optics as given otherwise, and undefined without optics.
	#completedOptics(optics: FrameOptics | undefined, cameraId: string | undefined): FrameOptics | undefined {
		const declared = optics && !optics.pixelSize && cameraId !== undefined ? this.#cameras.equipmentSensor(cameraId)?.pixelSize : undefined
		return optics && (declared !== undefined ? { ...optics, pixelSize: { x: declared, y: declared } } : optics)
	}

	// Returns what a capture used for a frame, with the snooped rotator resolved to its equipment, and its optics completed
	// (#completedOptics).
	#captureSettings({ rotator, optics, ...settings }: FrameCaptureInput, cameraId: string | undefined): FrameCaptureSettings {
		const completed = this.#completedOptics(optics, cameraId)
		const equipmentId = rotator && this.#cameras.resolvedEquipment(rotator.device)
		return { ...settings, ...(completed && { optics: completed }), ...(rotator && { rotator: { ...(equipmentId !== undefined && { equipmentId }), angle: rotator.angle } }) }
	}

	// Opens a frame for a client: leases its open document, or opens its saved file as a new document and
	// leases it. Refuses an unknown or unavailable frame, and a new document beyond MAX_LEASED_FRAMES.
	async open(frameId: string, client: string): Promise<CaptureFrameOpenOutcome> {
		const found = this.#find(frameId)
		if (!found) return { status: 'refused', code: 'notFound' }
		const { source, frame } = found

		if (frame.imageId === undefined || !frame.info) {
			if (frame.file === 'saving') return { status: 'refused', code: 'saving' }
			if (frame.file !== 'saved' || !frame.path) return { status: 'refused', code: frame.file === 'failed' ? 'saveFailed' : 'expired' }
			if (this.#leasedDocuments() >= MAX_LEASED_FRAMES) return { status: 'refused', code: 'limit' }

			if (!(await this.#check(source, frame))) return { status: 'refused', code: 'fileMissing' }

			if (frame.imageId === undefined || !frame.info) {
				let opening = this.#opening.get(frameId)

				if (!opening) {
					opening = this.images.open(frame.path)
					this.#opening.set(frameId, opening)
				}

				try {
					const info = await opening
					// The first of concurrent opens records the document.
					if (frame.imageId !== info.id) {
						frame.imageId = info.id
						frame.info = info
						this.#changed(source, frame)
					}
				} catch {
					return { status: 'refused', code: 'unreadable' }
				} finally {
					this.#opening.delete(frameId)
				}
			}
		} else if (!this.#holds.has(frame.imageId) && !this.#isLatest(frame.imageId) && this.#leasedDocuments() >= MAX_LEASED_FRAMES) {
			return { status: 'refused', code: 'limit' }
		}

		const { imageId, info } = frame
		// The document may have been lost with the image worker while its file was opened.
		if (!info) return { status: 'refused', code: 'expired' }
		const lease = Bun.randomUUIDv7()
		this.#leases.set(lease, { frameId, imageId, client })
		this.#holds.set(imageId, (this.#holds.get(imageId) ?? 0) + 1)
		return { status: 'opened', lease, info, frame: this.#summary(source, frame) }
	}

	// Releases a lease, closing its document when nothing else keeps it open. Returns false for an unknown lease.
	release(lease: string): boolean {
		const found = this.#leases.get(lease)
		if (!found) return false
		this.#leases.delete(lease)

		const holds = (this.#holds.get(found.imageId) ?? 1) - 1
		if (holds > 0) this.#holds.set(found.imageId, holds)
		else this.#holds.delete(found.imageId)

		this.#closeIfUnused(found.imageId)
		return true
	}

	// Releases the leases of a client it no longer uses, and returns those of leases it named that no longer
	// exist.
	reconcile(client: string, leases: readonly string[]): CaptureLeaseReconcileResponse {
		const used = new Set(leases)
		for (const [id, lease] of this.#leases) if (lease.client === client && !used.has(id)) this.release(id)
		return { lost: leases.filter((id) => this.#leases.get(id)?.client !== client) }
	}

	// Counts a socket of a client that opened, keeping its leases.
	connected(client: string) {
		this.#presence.connected(client)
	}

	// Counts a socket of a client that closed; once its last one closed, its leases are released after the grace.
	disconnected(client: string) {
		this.#presence.disconnected(client)
	}

	// Republishes the cameras a connection or device event changes the state of.
	deviceChanged(event: ConnectionRegistryEvent) {
		if (event.type !== 'connection:close' && event.type !== 'device:removed' && event.type !== 'device:updated' && event.type !== 'device:added') return
		const connectionId = event.type === 'connection:close' ? event.id : event.type === 'device:added' ? event.device.connectionId : event.connectionId
		const deviceId = event.type === 'device:added' ? event.device.id : event.type === 'connection:close' ? undefined : event.id

		for (const source of this.#load().values()) {
			if (!this.#locate(source) && (source.connectionId !== connectionId || (deviceId !== undefined && source.deviceId !== deviceId))) continue
			source.revision = ++this.#counter
			this.listener({ type: 'captureSource:updated', source: this.#sourceSummary(source) })
		}
	}

	// Republishes the cameras whose equipment now resolves to another device, after a change of the resolutions.
	equipmentChanged() {
		for (const source of this.#load().values()) {
			if (!this.#locate(source)) continue
			source.revision = ++this.#counter
			this.listener({ type: 'captureSource:updated', source: this.#sourceSummary(source) })
		}
	}

	// Returns the camera of a device, of its equipment when it has one, created when missing; it is now provided by that
	// device.
	#source(connectionId: string, deviceId: string, cameraName: string, equipmentId: string | undefined): SourceEntry {
		const sources = this.#load()
		const key = sourceKey(connectionId, deviceId, equipmentId)
		let source = sources.get(key)

		if (!source) {
			source = { key, ...(equipmentId !== undefined && { equipmentId }), connectionId, deviceId, cameraName, saved: [], transient: [], archived: new Map(), total: 0, revision: 0 }
			sources.set(key, source)
		}

		source.connectionId = connectionId
		source.deviceId = deviceId
		source.cameraName = cameraName
		return source
	}

	// Adds a frame whose file was written to the saved frames of its camera, in sequence order, forgetting the oldest
	// beyond FRAMES_PER_SOURCE. A forgotten frame stays the latest when it is; its document stays open while it is
	// the latest or leased.
	#save(source: SourceEntry, entry: FrameEntry) {
		if (source.saved.includes(entry)) return
		const at = source.saved.findIndex((frame) => frame.sequence > entry.sequence)
		source.saved.splice(at < 0 ? source.saved.length : at, 0, entry)
		if (source.saved.length > FRAMES_PER_SOURCE) source.saved.splice(0, source.saved.length - FRAMES_PER_SOURCE)
	}

	// Finds a frame by id: a frame in memory, or an older saved frame of the database, which is then kept in memory.
	#find(frameId: string): { readonly source: SourceEntry; readonly frame: FrameEntry } | undefined {
		const sources = this.#load()

		for (const source of sources.values()) {
			const frame = this.#frames(source).find((entry) => entry.frameId === frameId)
			if (frame) return { source, frame }
		}

		const row = this.database.db.query<FrameRow, [string]>(`SELECT ${FRAME_COLUMNS} FROM capture_frames WHERE frame_id = ?`).get(frameId)
		const source = row ? sources.get(rowKey(row)) : undefined
		return row && source ? { source, frame: this.#archive(source, rowFrame(row)) } : undefined
	}

	// Checks that the saved file of a frame not in memory exists, publishing a change of the outcome. Returns
	// whether the file exists.
	async #check(source: SourceEntry, frame: FrameEntry): Promise<boolean> {
		if (frame.imageId !== undefined || frame.file !== 'saved' || !frame.path) return false
		const missing = !(await exists(frame.path))

		if (missing !== (frame.missing === true)) {
			frame.missing = missing
			this.#changed(source, frame)
		}

		return !missing
	}

	// Whether a document is the latest frame of a camera.
	#isLatest(imageId: string) {
		for (const id of this.#latest.values()) if (id === imageId) return true
		return false
	}

	// Number of documents leases keep open besides the latest frames.
	#leasedDocuments() {
		let count = 0
		for (const imageId of this.#holds.keys()) if (!this.#isLatest(imageId)) count++
		return count
	}

	// Closes a document that is neither the latest frame of a camera nor leased.
	#closeIfUnused(imageId: string) {
		if (this.#holds.has(imageId) || this.#isLatest(imageId)) return
		// The discard listener clears the frame, unless an analysis still retains the document.
		this.images.close(imageId)
		this.#forget(imageId)
	}

	// Clears the document of the frame that held it, once it is closed or its pixels were released.
	#forget(imageId: string) {
		for (const source of this.#load().values()) {
			for (const frame of this.#frames(source)) {
				if (frame.imageId !== imageId) continue
				frame.imageId = undefined
				frame.info = undefined
				this.#changed(source, frame)
			}
		}
	}

	// Follows a document whose pixels were released, such as every document lost with the image worker: its
	// frame is no longer in memory, and its leases no longer hold anything.
	#discarded(imageId: string) {
		for (const [key, id] of this.#latest) if (id === imageId) this.#latest.delete(key)
		for (const [id, lease] of this.#leases) if (lease.imageId === imageId) this.#leases.delete(id)
		this.#holds.delete(imageId)
		this.#forget(imageId)
	}

	// Writes the row of a changed frame, then publishes it with its camera.
	#changed(source: SourceEntry, frame: FrameEntry) {
		this.#persist(source, frame)
		frame.revision = ++this.#counter
		source.revision = frame.revision
		this.listener({ type: 'captureFrame:updated', frame: this.#summary(source, frame), source: this.#sourceSummary(source) })
	}

	// Writes the row of a saved frame of source when it changed, updating a row already written in place so the rows that
	// reference it, such as the frames a Sequencer run recorded, are kept, or deletes the row of a frame no longer saved, and
	// counts the saved frames of source again. A failure is reported on the console and never reaches the capture that
	// produced the frame.
	#persist(source: SourceEntry, frame: FrameEntry) {
		const saved = frame.file === 'saved' && frame.path !== undefined
		const values = saved ? rowValues(frame) : undefined
		const encoded = values?.join('\u0000')
		if (encoded === frame.persisted) return

		try {
			if (values)
				this.database.db
					.query(
						'INSERT INTO capture_frames (frame_id, sequence, connection_id, device_id, camera_name, camera_id, origin, session_id, generation, time, frame_type, width, height, channels, bitpix, cfa, acquisition, metrics, path, capture) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (frame_id) DO UPDATE SET sequence = excluded.sequence, connection_id = excluded.connection_id, device_id = excluded.device_id, camera_name = excluded.camera_name, camera_id = excluded.camera_id, origin = excluded.origin, session_id = excluded.session_id, generation = excluded.generation, time = excluded.time, frame_type = excluded.frame_type, width = excluded.width, height = excluded.height, channels = excluded.channels, bitpix = excluded.bitpix, cfa = excluded.cfa, acquisition = excluded.acquisition, metrics = excluded.metrics, path = excluded.path, capture = excluded.capture',
					)
					.run(...values)
			else {
				// The thumbnail of the frame goes with its row (ON DELETE CASCADE).
				this.database.db.query('DELETE FROM capture_frames WHERE frame_id = ?').run(frame.frameId)
				frame.thumbnail = false
			}
			frame.persisted = encoded
			source.total =
				source.equipmentId !== undefined
					? this.database.db.query<{ total: number }, [string]>('SELECT count(*) AS total FROM capture_frames WHERE camera_id = ?').get(source.equipmentId)!.total
					: this.database.db.query<{ total: number }, [string, string]>('SELECT count(*) AS total FROM capture_frames WHERE camera_id IS NULL AND connection_id = ? AND device_id = ?').get(source.connectionId, source.deviceId)!.total
		} catch (error) {
			console.warn('capture frames: a saved frame cannot be recorded', error)
		}
	}

	// Returns whether a frame can be opened, and why not.
	#availability(frame: FrameEntry): Pick<CaptureFrameSummary, 'availability' | 'reason'> {
		if (frame.imageId !== undefined) return { availability: 'memory' }
		if (frame.file === 'saved') return frame.missing ? { availability: 'unavailable', reason: 'fileMissing' } : { availability: 'file' }
		if (frame.file === 'saving') return { availability: 'saving' }
		if (frame.file === 'failed') return { availability: 'unavailable', reason: 'saveFailed' }
		return { availability: 'unavailable', reason: frame.restored ? 'restarted' : 'expired' }
	}

	// Returns a frame of a camera as published, named by the device of the camera now.
	#summary({ connectionId, deviceId }: SourceEntry, frame: FrameEntry): CaptureFrameSummary {
		const { frameId, origin, sequence, revision, cameraName, sessionId, generation, time, frameType, width, height, channels, bitpix, cfa, acquisition, metrics, capture, thumbnail, path, file, imageId } = frame
		const optics = capture?.optics ?? frame.optics
		const binning = capture ? { x: capture.binX, y: capture.binY } : (frame.binning ?? acquisition?.binning)
		return {
			frameId,
			origin,
			sequence,
			revision,
			connectionId,
			deviceId,
			cameraName,
			sessionId,
			generation,
			time,
			frameType,
			width,
			height,
			channels,
			bitpix,
			cfa,
			acquisition,
			metrics,
			...(optics && { optics }),
			...(binning && { binning }),
			...(thumbnail && { thumbnail }),
			fileName: path && basename(path),
			file,
			imageId,
			...this.#availability(frame),
		}
	}

	// Returns a camera as published.
	#sourceSummary(source: SourceEntry): CaptureSourceSummary {
		const { connectionId, deviceId, cameraName, latest, saved, total, revision } = source
		const isAvailable = (frame: FrameEntry) => {
			const { availability } = this.#availability(frame)
			return availability === 'memory' || availability === 'file'
		}
		const available = latest && isAvailable(latest) ? latest : saved.findLast(isAvailable)
		return { connectionId, deviceId, cameraName, connected: this.#connected(connectionId, deviceId), latestFrameId: latest?.frameId, latestAvailableFrameId: available?.frameId, latestRestored: !latest, count: total, revision }
	}

	// Stops following the image store and cancels the pending releases; leases are forgotten.
	[Symbol.dispose]() {
		this.#unlisten()
		this.#presence[Symbol.dispose]()
	}
}

// Status of each refusal of a frame open.
const OPEN_FAILURES: Readonly<Record<CaptureFrameErrorCode, readonly [number, string]>> = {
	notFound: [404, 'Frame not found'],
	expired: [410, 'The frame is no longer in memory and was not saved'],
	fileMissing: [410, 'The saved file of the frame was removed or moved'],
	saveFailed: [410, 'The frame could not be saved and is no longer in memory'],
	saving: [409, 'The frame is being saved; try again once it is written'],
	limit: [409, 'Too many captured frames are open; close some image tabs first'],
	unreadable: [422, 'The saved file of the frame cannot be read'],
}

// Routes of the registry.
export function createCaptureFrameRoutes(registry: CaptureFrameRegistry) {
	return {
		'/api/capture-frames': {
			// Cameras with frames, for a tab that (re)connects.
			GET: () => Response.json(registry.snapshot()),
		},
		'/api/capture-frames/sources/:connectionId/:deviceId': {
			// A page of the saved frames of a camera, newest first (CaptureFramePage), with its latest frame on the first one;
			// ?before= the next cursor of the previous page, &limit= its size. Empty for a camera without frames.
			GET: async (req) => {
				const { searchParams } = new URL(req.url)
				const before = searchParams.get('before')
				const limit = searchParams.get('limit')
				return Response.json(await registry.recent(req.params.connectionId, req.params.deviceId, before === null ? undefined : Number(before), limit === null ? undefined : Number(limit)))
			},
		},
		'/api/capture-frames/frames/:frameId': {
			// A frame; 404 when unknown or forgotten.
			GET: async (req) => {
				const frame = await registry.frame(decodeURIComponent(req.params.frameId))
				return frame ? Response.json(frame) : errorResponse('Frame not found', 404, 'notFound')
			},
		},
		'/api/capture-frames/frames/:frameId/thumbnail': {
			// The JPEG thumbnail of a saved frame, which never changes for its id; 404 when it keeps none.
			GET: (req) => {
				const jpeg = registry.thumbnail(decodeURIComponent(req.params.frameId))
				return jpeg ? new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' } }) : errorResponse('Thumbnail not found', 404, 'notFound')
			},
		},
		'/api/capture-frames/frames/:frameId/open': {
			// Opens a frame (CaptureFrameOpenRequest) and answers CaptureFrameOpened, or a refusal with its code.
			POST: async (req) => {
				const { client } = (await req.json()) as CaptureFrameOpenRequest
				const outcome = await registry.open(decodeURIComponent(req.params.frameId), client)
				if (outcome.status === 'opened') return Response.json({ lease: outcome.lease, info: outcome.info, frame: outcome.frame } satisfies CaptureFrameOpened)
				const [status, message] = OPEN_FAILURES[outcome.code]
				return errorResponse(message, status, outcome.code)
			},
		},
		'/api/capture-frames/leases/:lease': {
			// Releases a lease; 404 when it is unknown.
			DELETE: (req) => (registry.release(req.params.lease) ? new Response(null, { status: 204 }) : errorResponse('Lease not found', 404, 'notFound')),
		},
		'/api/capture-frames/clients/:client/leases': {
			// Reconciles the leases of a client (CaptureLeaseReconcileRequest) and answers the lost ones.
			PUT: async (req) => {
				const { leases } = (await req.json()) as CaptureLeaseReconcileRequest
				return Response.json(registry.reconcile(req.params.client, leases) satisfies CaptureLeaseReconcileResponse)
			},
			// The same, for the beacon a page sends when it unloads, which can only POST.
			POST: async (req) => {
				const { leases } = (await req.json()) as CaptureLeaseReconcileRequest
				return Response.json(registry.reconcile(req.params.client, leases) satisfies CaptureLeaseReconcileResponse)
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
