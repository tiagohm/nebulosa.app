import { expect, test } from 'bun:test'
import type { CameraCapabilities, CaptureFrame, CaptureRequest, CaptureSession, DeviceSummary } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_ACQUISITION_SETTINGS, DEFAULT_DITHER_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, DEFAULT_GUIDING_SETTINGS, DEFAULT_MOUNT_DITHER_SETTINGS } from '../profile/schema'
import {
	cameraKey,
	captureCount,
	captureDither,
	captureFrames,
	type CaptureDitherInput,
	captureElapsed,
	captureRemaining,
	captureRequest,
	fitExposure,
	frameProgress,
	type CaptureRuntime,
	captureRunning,
	captureSnoop,
	captureDarkFilterText,
	captureFilterText,
	captureStatus,
	fileState,
	handleCaptureEvent,
	refreshCaptures,
	startCapture,
	stopCapture,
} from './capture'
import { convertExposure, exposureUnitOf, fromSeconds, toSeconds } from './ExposureTimeInput'

function newState() {
	return proxy<CaptureRuntime>({ sessions: {}, frames: {}, pending: {}, errors: {} })
}

// The request of the default forms.
const DEFAULT_REQUEST: CaptureRequest = captureRequest(DEFAULT_EXPOSURE_SETTINGS, DEFAULT_ACQUISITION_SETTINGS)

function session(patch: Partial<CaptureSession> = {}): CaptureSession {
	return { sessionId: 's1', operationId: 'o1', connectionId: 'c', deviceId: 'cam', cameraName: 'Camera', request: { ...DEFAULT_REQUEST, exposureTime: 5 }, phase: 'exposing', stopping: false, captured: 0, saved: 0, count: 1, startedAt: 1000, ...patch }
}

function frame(patch: Partial<CaptureFrame> = {}): CaptureFrame {
	return { imageId: 'i1', sessionId: 's1', connectionId: 'c', deviceId: 'cam', generation: 1, time: 10, frameType: 'LIGHT', width: 64, height: 32, channels: 1, acquisition: {}, ...patch }
}

const CAPABILITIES: CameraCapabilities = {
	connectionId: 'c',
	id: 'cam',
	name: 'Camera',
	connected: true,
	exposure: { min: 0.00001, max: 3600 },
	gain: { min: 0, max: 300 },
	bin: { x: 4, y: 4 },
	subframe: { width: 1000, height: 800 },
	canAbort: true,
	exposing: false,
	frameFormats: [{ name: 'MONO', label: 'Mono' }],
	frameFormat: 'MONO',
	transferFormats: ['FITS'],
	canSetTemperature: false,
}

// Fetch fake answering each URL with the response its handler builds, recording the requests.
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const requests: { url: string; init?: RequestInit }[] = []
	const request = ((url: string, init?: RequestInit) => {
		requests.push({ url, init })
		return Promise.resolve(handler(url, init))
	}) as typeof fetch
	return { request, requests }
}

test('mirrors sessions and frames by exact camera, ignoring late frames', () => {
	const state = newState()
	const key = cameraKey('c', 'cam')

	handleCaptureEvent(state, { type: 'capture:updated', session: session() })
	handleCaptureEvent(state, { type: 'capture:frame', frame: frame({ imageId: 'i2', time: 20 }) })
	handleCaptureEvent(state, { type: 'capture:frame', frame: frame({ imageId: 'i1', time: 10 }) })
	handleCaptureEvent(state, { type: 'capture:frame', frame: frame({ imageId: 'i2', time: 20, file: 'saved' }) })

	expect(state.sessions[key]?.phase).toBe('exposing')
	expect(state.frames[key]).toMatchObject({ imageId: 'i2', file: 'saved' })
	expect(state.sessions[cameraKey('other', 'cam')]).toBeUndefined()

	handleCaptureEvent(state, { type: 'connection:close', id: 'c', cause: 'requested' })
	// A session belongs to the server and stays known until the server replaces it.
	expect(state.sessions[key]).toBeDefined()
})

test('a refresh replaces the sessions and frames with the server snapshot', async () => {
	const state = newState()
	handleCaptureEvent(state, { type: 'capture:updated', session: session({ deviceId: 'gone' }) })
	const { request } = fakeFetch(() => Response.json({ sessions: [session({ phase: 'waiting' })], frames: [frame()] }))

	await refreshCaptures(state, request)

	expect(Object.keys(state.sessions)).toEqual([cameraKey('c', 'cam')])
	expect(state.sessions[cameraKey('c', 'cam')]?.phase).toBe('waiting')
	expect(state.frames[cameraKey('c', 'cam')]?.imageId).toBe('i1')
})

test('a refresh never undoes the events that arrive while its request is in flight', async () => {
	const state = newState()
	const key = cameraKey('c', 'cam')
	const other = cameraKey('c', 'guide')
	const { promise, resolve } = Promise.withResolvers<Response>()
	const refresh = refreshCaptures(state, () => promise)

	// The snapshot was taken while the capture exposed; it then ends with a new frame before the response arrives.
	handleCaptureEvent(state, { type: 'capture:updated', session: session({ phase: 'completed', captured: 1, endedAt: 2000 }) })
	handleCaptureEvent(state, { type: 'capture:frame', frame: frame({ imageId: 'i2', time: 20 }) })
	resolve(Response.json({ sessions: [session(), session({ sessionId: 's2', deviceId: 'guide' })], frames: [frame()] }))
	await refresh

	expect(state.sessions[key]?.phase).toBe('completed')
	expect(state.frames[key]?.imageId).toBe('i2')
	expect(state.sessions[other]?.sessionId).toBe('s2')
})

test('starts a capture once, reports a refusal, and refreshes after a lost response', async () => {
	const state = newState()
	const key = cameraKey('c', 'cam')
	const refused = fakeFetch(() => Response.json({ error: 'The camera is busy' }, { status: 409 }))

	const first = startCapture(state, 'c', 'cam', DEFAULT_REQUEST, refused.request)
	const duplicate = startCapture(state, 'c', 'cam', DEFAULT_REQUEST, refused.request)
	await Promise.all([first, duplicate])

	expect(refused.requests).toHaveLength(1)
	expect(refused.requests[0].url).toBe('/api/connections/c/cameras/cam/capture')
	expect(JSON.parse(refused.requests[0].init!.body as string)).toEqual({ ...DEFAULT_REQUEST, token: expect.any(String) as string })
	expect(state.errors[key]).toBe('The camera is busy')
	expect(state.pending[key]).toBeUndefined()

	const lost = fakeFetch((url) => {
		if (url === '/api/captures') return Response.json({ sessions: [session()], frames: [] })
		throw new Error('network')
	})

	await stopCapture(state, 'c', 'cam', 's1', lost.request)
	expect(JSON.parse(lost.requests[0].init!.body as string)).toEqual({ sessionId: 's1' })
	expect(lost.requests.map((r) => r.url)).toEqual(['/api/connections/c/cameras/cam/capture/stop', '/api/captures'])
	expect(state.errors[key]).toBe('Unable to reach the server.')
	expect(state.sessions[key]?.phase).toBe('exposing')
})

test('sends the object of the acquisition form trimmed, and none when blank', () => {
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, object: '  M 42 ' }).object).toBe('M 42')
	expect('object' in captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, object: '   ' })).toBeFalse()
	// The zone of the active site names the dates, times, and nights of the files; without a site the server's applies.
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, DEFAULT_ACQUISITION_SETTINGS, undefined, 'America/Sao_Paulo').output.timeZone).toBe('America/Sao_Paulo')
	expect('timeZone' in DEFAULT_REQUEST.output).toBeFalse()
	expect('object' in DEFAULT_REQUEST).toBeFalse()
})

test('names the focal length of the optics only when known', () => {
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, DEFAULT_ACQUISITION_SETTINGS, undefined, undefined, 800).focalLength).toBe(800)
	expect('focalLength' in DEFAULT_REQUEST).toBeFalse()
})

test('records the aim of a campaign only for LIGHT frames', () => {
	const aim = { rightAscension: 1.46, declination: -0.09, positionAngle: 0.5, flipEquivalent: true, source: 'operator' as const }
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, frameType: 'LIGHT' }, undefined, undefined, undefined, aim).aim).toEqual(aim)
	expect('aim' in captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, frameType: 'FLAT' }, undefined, undefined, undefined, aim)).toBeFalse()
	expect('aim' in DEFAULT_REQUEST).toBeFalse()
})

test('asks Frame Metrics to measure only LIGHT frames, by default and until unchecked', () => {
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, frameType: 'LIGHT', measure: true }).measure).toBeTrue()
	expect('measure' in captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, frameType: 'DARK', measure: true })).toBeFalse()
	expect(captureRequest(DEFAULT_EXPOSURE_SETTINGS, DEFAULT_ACQUISITION_SETTINGS).measure).toBeTrue()
	expect('measure' in captureRequest(DEFAULT_EXPOSURE_SETTINGS, { ...DEFAULT_ACQUISITION_SETTINGS, frameType: 'LIGHT', measure: false })).toBeFalse()
})

test('composes the exposure settings and the acquisition form of a camera, fitted to its capabilities', () => {
	const exposure = { ...DEFAULT_EXPOSURE_SETTINGS, exposureTime: 0.0001, gain: 500, binX: 8, binY: 8, subframe: true, x: 900, y: 0, width: 400, height: 200, frameFormat: 'RGB' }
	const form = { exposureMode: 'loop', count: DEFAULT_ACQUISITION_SETTINGS.count, delay: 3, frameType: 'FLAT', output: { mode: 'preview-save', format: 'XISF' } } as const
	const acquisition = { ...form, measure: true }

	expect(captureRequest(exposure, acquisition, CAPABILITIES)).toEqual({ ...exposure, ...form, exposureTime: 0.0001, gain: 300, binX: 4, binY: 4, x: 600, frameFormat: '', output: { mode: 'preview-save', format: 'FITS' } })
	expect(captureRequest({ ...exposure, exposureTime: 0.000001 }, acquisition, CAPABILITIES).exposureTime).toBe(0.00001)
	expect(captureRequest(exposure, acquisition, { ...CAPABILITIES, subframe: undefined, bin: undefined, gain: undefined, transferFormats: ['FITS', 'XISF'] })).toMatchObject({ subframe: false, width: 0, height: 0, binX: 1, binY: 1, gain: 500, output: { format: 'XISF' } })
	expect(captureRequest(exposure, acquisition)).toEqual({ ...exposure, ...form })
	// The exposure alone is fitted the same way, without any acquisition field.
	expect(fitExposure(exposure, CAPABILITIES)).toEqual({ ...exposure, gain: 300, binX: 4, binY: 4, x: 600, frameFormat: '' })
})

test('snoops the mount, focuser, filter wheel, and rotator of the equipment setup among the present devices of every connection', () => {
	const present = (id: string, type: DeviceSummary['type'], equipmentId: string, connectionId = 's'): DeviceSummary => ({ id, type, name: id, connected: true, connectionId, hardwareId: equipmentId, interfaces: [type], driver: { executable: '', version: '' }, equipmentId })
	const runtime = { devices: [present('cam-1', 'camera', 'cam'), present('mount-1', 'mount', 'mount', 't'), present('focuser-1', 'focuser', 'focuser'), present('rotator-1', 'rotator', 'rotator'), present('dome-1', 'dome', 'dome'), present('wheel-1', 'wheel', 'cam')] }
	const setup = { MAIN_CAMERA: { equipmentId: 'cam' }, MOUNT: { equipmentId: 'mount' }, FOCUSER: { equipmentId: 'focuser' }, ROTATOR: { equipmentId: 'rotator' }, DOME: { equipmentId: 'dome' } }
	expect(captureSnoop(setup, runtime)).toEqual({ mount: { connectionId: 't', deviceId: 'mount-1' }, focuser: { connectionId: 's', deviceId: 'focuser-1' }, wheel: undefined, rotator: { connectionId: 's', deviceId: 'rotator-1' } })
	// The built-in wheel of the camera is snooped once the setup assigns the camera's equipment to the Filter Wheel.
	expect(captureSnoop({ ...setup, FILTER_WHEEL: { equipmentId: 'cam' } }, runtime).wheel).toEqual({ connectionId: 's', deviceId: 'wheel-1' })
	// Equipment no present device resolves to is not snooped.
	expect(captureSnoop(setup, { devices: [] })).toEqual({ mount: undefined, focuser: undefined, wheel: undefined, rotator: undefined })
	expect(captureSnoop({}, runtime)).toEqual({})
})

test('describes the state of a capture', () => {
	expect(captureStatus(session({ exposure: { elapsedTime: 3200000, remainingTime: 1800000, progress: 64 } }))).toBe('Exposing — 3.2 / 5 s')
	expect(captureStatus(session())).toBe('Exposing')
	expect(captureStatus(session({ phase: 'reading' }))).toBe('Reading Frame')
	expect(captureStatus(session({ phase: 'saving' }))).toBe('Saving Frame')
	expect(captureStatus(session({ phase: 'waiting', delay: { elapsedTime: 200000, remainingTime: 800000, progress: 20 } }))).toBe('Waiting — 0.8 s')
	expect(captureStatus(session({ phase: 'dithering', dither: { completed: 1, settling: false } }))).toBe('Dithering')
	expect(captureStatus(session({ phase: 'dithering', dither: { completed: 1, settling: true } }))).toBe('Settling')
	expect(captureRunning(session({ phase: 'dithering' }))).toBeTrue()
	expect(captureStatus(session({ phase: 'failed', reason: 'commandFailed', error: 'disk full' }))).toBe('Failed: disk full')
	expect(captureStatus(session({ phase: 'failed', reason: 'disconnected' }))).toBe('Failed: the camera disconnected')
	expect(captureStatus(session({ phase: 'failed' }))).toBe('Failed')
	// The countdown keeps one decimal, and a capture told to stop says so instead of its phase.
	expect(captureStatus(session({ exposure: { elapsedTime: 276543, remainingTime: 723457, progress: 27 } }))).toBe('Exposing — 0.3 / 5 s')
	expect(captureStatus(session({ stopping: true, exposure: { elapsedTime: 3200000, remainingTime: 1800000, progress: 64 } }))).toBe('Stopping after this frame')
	expect(captureStatus(session({ phase: 'stopped', stopping: true }))).toBe('Stopped')
	const darkFilter = { slot: 7, name: 'Dark', from: 0, fromName: 'L' }
	expect(captureStatus(session({ phase: 'starting', darkFilter: { ...darkFilter, state: 'moving' } }))).toBe('Moving to the dark filter')
	expect(captureStatus(session({ phase: 'saving', stopping: true, darkFilter: { ...darkFilter, state: 'restoring' } }))).toBe('Restoring L')
	expect(captureStatus(session({ phase: 'completed', darkFilter: { ...darkFilter, state: 'restored' } }))).toBe('Completed')
	expect(captureDarkFilterText({ ...darkFilter, state: 'inPlace' })).toBe('Slot 8: Dark')
	expect(captureDarkFilterText({ ...darkFilter, from: 7, state: 'inPlace' })).toBe('Slot 8: Dark, where the wheel stood')
	expect(captureDarkFilterText({ ...darkFilter, state: 'restored' })).toBe('Restored L')
	expect(captureDarkFilterText({ ...darkFilter, state: 'notRestored', error: 'disconnected' })).toBe('Stayed at slot 8: Dark')
	// The change to the filter of the capture reads by its step, and by the filter before the first step.
	const filter = { slot: 2, name: 'Ha' }
	expect(captureStatus(session({ phase: 'starting', filter: { ...filter, state: 'changing' } }))).toBe('Changing to Ha')
	expect(captureStatus(session({ phase: 'starting', filter: { ...filter, state: 'changing', step: 'Focus offset +35' } }))).toBe('Focus offset +35')
	expect(captureStatus(session({ filter: { ...filter, state: 'inPlace' } }))).toBe('Exposing')
	expect(captureStatus(session({ phase: 'failed', reason: 'unexpectedState', error: 'the focus offset of Ha cannot be applied', filter: { ...filter, state: 'failed' } }))).toBe('Failed: the focus offset of Ha cannot be applied')
	expect(captureFilterText({ ...filter, state: 'pending' })).toBe('Not changed yet')
	expect(captureFilterText({ ...filter, state: 'inPlace' })).toBe('Slot 3: Ha')
	expect(captureFilterText({ ...filter, state: 'failed' })).toBe('Not changed to Ha')
	expect(captureCount(session({ captured: 12, count: 30 }))).toBe('Captured 12 / 30')
	expect(captureCount(session({ captured: 152, count: undefined }))).toBe('Captured 152')
	expect(captureFrames(session({ captured: 12, count: 30 }))).toBe('12 / 30')
	expect(captureFrames(session({ captured: 152, count: undefined }))).toBe('152')
	expect(captureElapsed(session({ startedAt: 1000, endedAt: 4500 }), 9999)).toBe(3.5)
	expect(captureRunning(session({ phase: 'waiting' }))).toBeTrue()
	expect(captureRunning(session({ phase: 'stopped' }))).toBeFalse()
	expect(captureRunning(undefined)).toBeFalse()
})

test('the least time a fixed capture still takes counts the exposures and delays left', () => {
	const request = { ...DEFAULT_REQUEST, exposureTime: 5, delay: 2 }
	// Frame 3 of 4 is 1 s into its exposure: 2 exposures and 1 delay left, less the second exposed.
	expect(captureRemaining(session({ request, count: 4, captured: 2, exposure: { elapsedTime: 1000000, remainingTime: 4000000, progress: 20 } }))).toBe(11)
	// Waiting after frame 2 of 4, 0.5 s of the delay left: 2 exposures, the future delay, and the rest of this one.
	expect(captureRemaining(session({ request, count: 4, captured: 2, phase: 'waiting', delay: { elapsedTime: 1500000, remainingTime: 500000, progress: 75 } }))).toBe(12.5)
	expect(captureRemaining(session({ request, count: undefined }))).toBeUndefined()
	expect(captureRemaining(session({ request, count: 4, phase: 'completed' }))).toBeUndefined()
})

test('converts exposure times between units without float noise', () => {
	expect(fromSeconds(0.000032, 'μs')).toBe(32)
	expect(fromSeconds(0.0015, 'ms')).toBe(1.5)
	expect(toSeconds(32, 'μs')).toBe(0.000032)
	expect(toSeconds(3, 'm')).toBe(180)

	expect(exposureUnitOf(120)).toBe('m')
	expect(exposureUnitOf(90)).toBe('s')
	expect(exposureUnitOf(0.5)).toBe('ms')
	expect(exposureUnitOf(0.000032)).toBe('μs')
	expect(exposureUnitOf(1e-7)).toBe('μs')

	expect(convertExposure(1.5, 'ms')).toBe(1.5)
	expect(convertExposure(1.5, 's')).toBe(2)
	expect(convertExposure(0.001, 'm')).toBe(60)
})

test('reports the file state of previewed and saved frames', () => {
	expect(fileState(frame())).toBe('not-saved')
	expect(fileState(frame({ path: '/f.fit', file: 'saving' }))).toBe('saving')
	expect(fileState(frame({ path: '/f.fit', file: 'saved' }))).toBe('saved')
	expect(fileState(frame({ path: '/f.fit', file: 'failed' }))).toBe('failed')
})

test('the frame progress converts the driver countdown to seconds and a bounded fraction', () => {
	expect(frameProgress(undefined)).toBeUndefined()
	expect(frameProgress({ elapsedTime: 2_500_000, remainingTime: 7_500_000, progress: 25 })).toEqual({ elapsed: 2.5, remaining: 7.5, fraction: 0.25 })
	expect(frameProgress({ elapsedTime: 10_000_000, remainingTime: -1, progress: 104 })).toEqual({ elapsed: 10, remaining: 0, fraction: 1 })
	expect(frameProgress({ elapsedTime: 0, remainingTime: 0, progress: Number.NaN })).toBeUndefined()
})

test('builds the frozen dither of the next capture from the preferences and the setup, or why it cannot start', () => {
	const mount = { connectionId: 'c', deviceId: 'mount' }
	const guideOutput = { connectionId: 'c', deviceId: 'st4' }
	const input: CaptureDitherInput = {
		acquisition: { exposureMode: 'fixed', frameType: 'LIGHT' },
		settings: { ...DEFAULT_DITHER_SETTINGS, enabled: true },
		guideCamera: true,
		guidingSession: { sessionId: 'g1', active: true, state: 'guiding', cameraName: 'Guide' },
		guiding: DEFAULT_GUIDING_SETTINGS,
		mount,
		guideOutput,
		mountSettings: { ...DEFAULT_MOUNT_DITHER_SETTINGS, rightAscensionDirection: 'EAST', declinationDirection: 'SOUTH' },
	}

	expect(captureDither(input)).toEqual({ dither: { method: 'guided', everyFrames: 3, guidingSessionId: 'g1', amount: { unit: 'guidePixel', value: 5 }, raOnly: false, settle: { pixels: 1.5, time: 10, timeout: 60 } } })
	expect(captureDither({ ...input, guidingSession: { ...input.guidingSession!, state: 'calibrating' } })).toEqual({ blocker: 'Guide is not guiding.' })
	expect(captureDither({ ...input, guidingSession: undefined }).blocker).toContain('Start guiding')
	// Without a Guide Camera, the remedy is to assign one, not to start guiding.
	expect(captureDither({ ...input, guideCamera: false, guidingSession: undefined }).blocker).toContain('Assign a Guide Camera')

	// A single exposure, another frame type, or dithering turned off send none and block nothing.
	expect(captureDither({ ...input, acquisition: { exposureMode: 'single', frameType: 'LIGHT' }, guidingSession: undefined })).toEqual({})
	expect(captureDither({ ...input, acquisition: { exposureMode: 'loop', frameType: 'DARK' } })).toEqual({})
	expect(captureDither({ ...input, settings: DEFAULT_DITHER_SETTINGS })).toEqual({})

	const pulse = { ...input, settings: { ...input.settings, method: 'mount' } } as const
	expect(captureDither(pulse)).toEqual({ dither: { method: 'mount', everyFrames: 3, mount, amount: 10, raOnly: false, pattern: 'random', settleTime: 5, movement: 'pulse', guideOutput, maxPulseDuration: 5000, rightAscensionDirection: 'EAST', declinationDirection: 'SOUTH' } })
	// Without a reversal, the pulses follow the nominal East and North of the mount's commands.
	expect(captureDither({ ...pulse, mountSettings: DEFAULT_MOUNT_DITHER_SETTINGS }).dither).toMatchObject({ movement: 'pulse', rightAscensionDirection: 'EAST', declinationDirection: 'NORTH', maxPulseDuration: 5000 })
	expect(captureDither({ ...pulse, guideOutput: undefined }).blocker).toContain('Guide Output')
	expect(captureDither({ ...pulse, mount: undefined }).blocker).toContain('Mount')
	// A GoTo carries the guide output of the setup too, which drives the mount and is kept from guiding meanwhile.
	expect(captureDither({ ...pulse, settings: { ...pulse.settings, movement: 'slew' } }).dither).toMatchObject({ movement: 'slew', guideOutput })
	expect(captureDither({ ...pulse, guideOutput: undefined, mountSettings: DEFAULT_MOUNT_DITHER_SETTINGS, settings: { ...pulse.settings, movement: 'slew' } })).toEqual({ dither: { method: 'mount', everyFrames: 3, mount, amount: 10, raOnly: false, pattern: 'random', settleTime: 5, movement: 'slew' } })
})
