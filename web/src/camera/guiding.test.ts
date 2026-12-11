import { describe, expect, test } from 'bun:test'
import type { GuidingEventRecord, GuidingSessionSummary, GuidingTelemetrySample } from 'api'
import { proxy } from 'valtio'
import { formatPulse } from '../format'
import { DEFAULT_EXPOSURE_SETTINGS, DEFAULT_GUIDING_SETTINGS, DEFAULT_GUIDING_WATCHDOG, GUIDING_MAXIMUM_PULSE as GUIDING_MAXIMUM_PULSE_CLAMP } from '../profile/schema'
import { DEFAULT_STAR_DETECTION_SETTINGS } from '../stars/stars'
import { cameraKey } from './capture'
import {
	formatCalibrationAdaptation,
	formatCalibrationPlace,
	formatCalibrationRate,
	guideFocalLength,
	GUIDING_TELEMETRY_KEPT,
	guidingBlocker,
	guidingCalibrationBlocker,
	guidingCalibrationWarning,
	guidingCalibrationWarningsText,
	guidingCommandErrorText,
	guidingPixelScale,
	guidingCalibrationPulse,
	guidingDitherRequest,
	guidingExposureRange,
	guidingRequest,
	guidingRunning,
	type GuidingRuntime,
	guidingStartRequest,
	guidingWatchdogText,
	handleGuidingEvent,
	refreshGuiding,
	setGuidingExposure,
	startGuiding,
	startGuidingSession,
	stopGuidingSession,
} from './guiding'

function newState() {
	return proxy<GuidingRuntime>({ sessions: {}, events: {}, telemetry: {}, frames: {}, pending: {}, errors: {} })
}

const READY = { status: 'ready' } as const

const KEY = cameraKey('c', 'guide')

const OUTPUT = { connectionId: 'c', deviceId: 'st4' }

function summary(patch: Partial<GuidingSessionSummary> = {}): GuidingSessionSummary {
	return {
		sessionId: 's1',
		operationId: 'o1',
		camera: { connectionId: 'c', deviceId: 'guide' },
		cameraName: 'Guide',
		guideOutput: OUTPUT,
		guideOutputName: 'ST4',
		revision: 1,
		active: true,
		lost: false,
		state: 'looping',
		guideOutputHeld: false,
		pulsesAdmitted: false,
		settling: false,
		dithering: false,
		calibrated: false,
		exposure: 2000,
		eventSequence: 0,
		telemetryCursor: 0,
		startedAt: 1000,
		...patch,
	}
}

function record(sequence: number): GuidingEventRecord {
	return { sequence, event: { type: 'stateChanged' } as unknown as GuidingEventRecord['event'] }
}

function sample(cursor: number): GuidingTelemetrySample {
	const axis = { duration: 0, limited: false }
	return { cursor, frameId: cursor, timestamp: cursor, lost: false, calibrationGeneration: 1, phase: 'guiding', dx: 0, dy: 0, raDistance: 0, decDistance: 0, ra: axis, dec: axis, snr: 10, mass: 100, hfd: 2 }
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

// A fetch that fails every request it is not expected to send.
const NO_FETCH = fakeFetch(() => new Response(null, { status: 500 })).request

describe('requests', () => {
	test('the start takes the camera settings without their exposure, the guide exposure in ms, and the controller of the form', () => {
		const exposure = { ...DEFAULT_EXPOSURE_SETTINGS, exposureTime: 30, gain: 120, binX: 2, binY: 2 }
		const request = guidingRequest({ ...DEFAULT_GUIDING_SETTINGS, exposureTime: 1.5, trackingMode: 'multiStar', aggressivenessRA: 0.4 }, exposure, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined)
		expect('exposureTime' in request.camera).toBeFalse()
		expect(request).toMatchObject({ guideOutput: OUTPUT, exposure: 1500, trackingMode: 'multiStar', camera: { gain: 120, binX: 2, binY: 2 }, calibration: { raPulse: 650, decPulse: 650 }, guider: { aggressivenessRA: 0.4, aggressivenessDEC: 0.65, maxPulseMsRA: 2000, maxPulseMsDEC: 2500 } })
		expect('optics' in request).toBeFalse()
		expect(request.client).toEqual({ ditherMode: 'random', searchRegion: 64, stickyLockPosition: false, fastRecenter: true, reverseDecOutputAfterMeridianFlip: false, declinationCompensation: true })
		expect(request.calibrationPolicy).toEqual({ autoRestore: true, recalibrateOnEveryStart: false })
		expect(request.stopGuidingOnSlew).toBeTrue()
		expect(request.guider?.decBacklashCompensation).toEqual({ mode: 'off' })
		const backlash = guidingRequest({ ...DEFAULT_GUIDING_SETTINGS, decBacklash: { enabled: true, initialMs: 900, maximumMs: 600, adaptationRate: 0.2 } }, exposure, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined)
		expect(backlash.guider?.decBacklashCompensation).toEqual({ mode: 'adaptive', initialMs: 600, maxCompensationMs: 600, adaptationRate: 0.2 })
		expect(request.dark).toEqual({})
		expect('dark' in guidingRequest({ ...DEFAULT_GUIDING_SETTINGS, useCalibrationLibraryDark: false }, exposure, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined)).toBeFalse()
		expect(request.calibration).toEqual({ raPulse: 650, decPulse: 650, assumeDecOrthogonalToRa: false })
		expect(guidingRequest(DEFAULT_GUIDING_SETTINGS, exposure, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, 240).optics).toEqual({ focalLength: 240 })
	})

	test('the start sends the star detector settings of the profile, without its acceptance', () => {
		const detector = { maxStars: 50, minSNR: 10, searchRegion: 4 } as const
		expect(guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT }, {}, detector, undefined).detection).toEqual(detector)
		expect(guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined).detection).toEqual(DEFAULT_STAR_DETECTION_SETTINGS)
	})

	test('the guide exposure range is that of the form, within the range the camera reports', () => {
		expect(guidingExposureRange(undefined)).toEqual({ min: 0.01, max: 60 })
		expect(guidingExposureRange({ min: 0, max: 3600 })).toEqual({ min: 0.01, max: 60 })
		expect(guidingExposureRange({ min: 0.1, max: 30 })).toEqual({ min: 0.1, max: 30 })
	})

	test('the start snoops the devices it is given', () => {
		const snoop = { mount: { connectionId: 'd', deviceId: 'm' } }
		expect(guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT }, snoop, DEFAULT_STAR_DETECTION_SETTINGS, undefined).snoop).toEqual(snoop)
		// The mount the guide output drives is held while guiding, and none is sent without one in the setup.
		expect(guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT, mount: { connectionId: 'c', deviceId: 'm' } }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined).mount).toEqual({ connectionId: 'c', deviceId: 'm' })
		expect('mount' in guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined)).toBeFalse()
	})

	test('the guide focal length is the focal length of the guide telescope times its reducer or Barlow, unknown while not set', () => {
		expect(guideFocalLength({ focalLength: 240, focalMultiplier: 0.8, aperture: 60 })).toBeCloseTo(192, 9)
		expect(guideFocalLength({ focalLength: 0, focalMultiplier: 1, aperture: 0 })).toBeUndefined()
		expect(guideFocalLength(undefined)).toBeUndefined()
	})

	test('says which inputs the calibration step calculator lacks, and when the RA motion vanishes', () => {
		const known = { focalLength: 200, pixelSize: 3.75, guideRate: 0.5, declination: 0 }
		expect(guidingCalibrationBlocker(known, 1)).toBeUndefined()
		expect(guidingCalibrationBlocker({ ...known, focalLength: undefined }, 1)).toBe('Calculate needs the focal length of the Guide Telescope, entered in Equipment Setup.')
		expect(guidingCalibrationBlocker({ focalLength: 200, guideRate: 0.5 }, 1)).toBe('Calculate needs the pixel size of the guide camera, which it reports once connected and the declination of the Mount of the Equipment Setup, once connected.')
		expect(guidingCalibrationBlocker({}, 1)).toStartWith('Calculate needs the focal length of the Guide Telescope, entered in Equipment Setup, the pixel size')
		expect(guidingCalibrationBlocker({ ...known, declination: Math.PI / 2 }, 1)).toStartWith('The RA motion of a pulse vanishes')
		expect(guidingCalibrationBlocker({ ...known, guideRate: 0 }, 1)).toStartWith('The RA motion of a pulse vanishes')
	})

	test('warns before a calibration only where its RA motion vanishes, with every input known', () => {
		const known = { focalLength: 200, pixelSize: 3.75, guideRate: 0.5, declination: 0 }
		expect(guidingCalibrationWarning(known, 1)).toBeUndefined()
		expect(guidingCalibrationWarning({ ...known, declination: undefined }, 1)).toBeUndefined()
		expect(guidingCalibrationWarning({ ...known, declination: Math.PI / 2 }, 1)).toStartWith('The mount points at the pole')
		expect(guidingCalibrationWarning({ ...known, guideRate: 0 }, 1)).toStartWith('The guide output reports a zero RA guide rate')
	})

	test('the pixel scale of the guide camera is 206.265 × pixel size × binning / focal length', () => {
		expect(guidingPixelScale(200, 3.75, 1)).toBeCloseTo(3.8675, 4)
		expect(guidingPixelScale(200, 3.75, 2)).toBeCloseTo(7.735, 3)
		expect(guidingPixelScale(0, 3.75, 1)).toBeUndefined()
	})

	test('the warnings of a calibration are sentences, an unknown one as it came', () => {
		expect(guidingCalibrationWarningsText(['dec_return_short', 'Something else.'])).toBe('The DEC return stopped short of where the calibration began. Something else.')
	})

	test('a failed command speaks without the settle status of the toolkit', () => {
		expect(guidingCommandErrorText('settle failed with status 1: RA calibration pulses did not produce measurable motion')).toBe('RA calibration pulses did not produce measurable motion.')
		expect(guidingCommandErrorText('settle failed with status 2')).toBe('Guiding did not settle.')
		expect(guidingCommandErrorText('The guide output is busy.')).toBe('The guide output is busy.')
	})

	test('the calibration pulse moves the star 25 px in 12 RA steps, as the PHD2 calculator', () => {
		// 200 mm, 3.75 µm: 3.8675"/px; 0.5× sidereal at the equator: 7.5205"/s; 25 px / 12 steps.
		expect(guidingCalibrationPulse(200, 3.75, 1, 0.5, 0)).toBe(1071)
		// 40 mm, 5.2 µm: 26.814"/px; at Dec 20° the RA motion is cos 20° slower.
		expect(guidingCalibrationPulse(40, 5.2, 1, 0.5, (20 * Math.PI) / 180)).toBe(7905)
		expect(guidingCalibrationPulse(200, 3.75, 2, 0.5, 0)).toBe(2143)
		expect(guidingCalibrationPulse(10, 5.2, 1, 0.5, 0)).toBe(GUIDING_MAXIMUM_PULSE_CLAMP)
		expect(guidingCalibrationPulse(200, 3.75, 1, 0.5, Math.PI / 2)).toBeUndefined()
		expect(guidingCalibrationPulse(0, 3.75, 1, 0.5, 0)).toBeUndefined()
		expect(guidingCalibrationPulse(200, 3.75, 1, 0, 0)).toBeUndefined()
	})

	test('Start Guiding and dither carry the settle of the form, and the dither its size in guide pixels', () => {
		const settings = { ...DEFAULT_GUIDING_SETTINGS, ditherPixels: 3, ditherRaOnly: true }
		expect(guidingStartRequest(settings)).toMatchObject({ recalibrate: false, settle: DEFAULT_GUIDING_SETTINGS.settle })
		expect(guidingStartRequest(settings, true)).toMatchObject({ recalibrate: true, settle: DEFAULT_GUIDING_SETTINGS.settle })
		expect(guidingDitherRequest(settings)).toEqual({ amount: { unit: 'guidePixel', value: 3 }, raOnly: true, settle: DEFAULT_GUIDING_SETTINGS.settle })
	})

	test('Start Guiding carries the thresholds of the enabled criteria of the watchdog, the defaults for a form without one', () => {
		expect(guidingStartRequest(DEFAULT_GUIDING_SETTINGS).watchdog).toEqual({ noData: { seconds: 60 }, error: { arcseconds: 5, seconds: 60 }, rms: { arcseconds: 3 }, starMass: { percent: 30 }, lostFrames: { percent: 50, frames: 20 } })
		const some = { ...DEFAULT_GUIDING_WATCHDOG, noData: { enabled: false, seconds: 60 }, error: { enabled: false, arcseconds: 5, seconds: 60 }, starMass: { enabled: false, percent: 30 }, lostFrames: { enabled: false, percent: 50, frames: 20 } }
		expect(guidingStartRequest({ ...DEFAULT_GUIDING_SETTINGS, watchdog: some }).watchdog).toEqual({ rms: { arcseconds: 3 } })
		expect('watchdog' in guidingStartRequest({ ...DEFAULT_GUIDING_SETTINGS, watchdog: { ...some, rms: { enabled: false, arcseconds: 3 } } })).toBeFalse()
	})

	test('a criterion of the watchdog reads as its measure, or why it is not judged', () => {
		expect(guidingWatchdogText('noData', { status: 'ok', value: 12.4 })).toBe('12 s since the last frame')
		expect(guidingWatchdogText('noData', { status: 'tripped', value: 60, since: 1 }, 30)).toBe('90 s since the last frame')
		expect(guidingWatchdogText('noData', { status: 'ok', value: 2 }, -3)).toBe('2 s since the last frame')
		expect(guidingWatchdogText('rms', { status: 'ok', value: 1.5 }, 30)).toBe('1.50″')
		expect(guidingWatchdogText('rms', { status: 'tripped', value: 3.456, since: 1 })).toBe('3.46″')
		expect(guidingWatchdogText('starMass', { status: 'ok', value: 87.6 })).toBe('88 % of the reference')
		expect(guidingWatchdogText('lostFrames', { status: 'ok', value: 5 })).toBe('5 % lost')
		expect(guidingWatchdogText('error', { status: 'unknown', reason: 'noPixelScale' })).toBe('Needs the guide optics')
		expect(guidingWatchdogText('starMass', { status: 'unknown', reason: 'fewFrames' })).toBe('Waiting for frames')
	})

	test('only the Guide Camera with a connected guide output can start, even while the output is busy', () => {
		const busy = { status: 'busy', operations: [], message: 'The mount is slewing.' } as const
		expect(guidingBlocker(READY, READY, DEFAULT_GUIDING_SETTINGS)).toBeUndefined()
		expect(guidingBlocker(READY, busy, DEFAULT_GUIDING_SETTINGS)).toBeUndefined()
		expect(guidingBlocker(READY, undefined, DEFAULT_GUIDING_SETTINGS)).toContain('Guide Camera')
		expect(guidingBlocker(READY, { status: 'disconnected', message: 'The guide output is disconnected.' }, DEFAULT_GUIDING_SETTINGS)).toBe('The guide output is disconnected.')
		expect(guidingBlocker({ ...busy, message: 'The camera is capturing.' }, READY, DEFAULT_GUIDING_SETTINGS)).toBe('The camera is capturing.')
	})
})

describe('events', () => {
	test('summaries are ordered by revision and an older session never replaces a newer one', () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary({ revision: 2, state: 'guiding' }) }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary({ revision: 1 }) }, NO_FETCH)
		expect(state.sessions[KEY].state).toBe('guiding')
		expect(guidingRunning(state.sessions[KEY])).toBeTrue()

		handleGuidingEvent(state, { type: 'guiding:updated', session: summary({ sessionId: 's0', startedAt: 500, revision: 9 }) }, NO_FETCH)
		expect(state.sessions[KEY].sessionId).toBe('s1')
		expect(guidingRunning(summary({ active: false }))).toBeFalse()
	})

	test('events and telemetry are appended in order, duplicates and unknown sessions are ignored, and a gap is fetched', async () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary() }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 'other', record: record(1) }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:telemetry', sessionId: 's1', sample: sample(1) }, NO_FETCH)
		expect(state.events.s1.map((item) => item.sequence)).toEqual([1])
		expect(state.events.other).toBeUndefined()
		expect(state.telemetry.s1.map((item) => item.cursor)).toEqual([1])

		const { request, requests } = fakeFetch(() => Response.json({ items: [record(2), record(3), record(4)], truncated: false }))
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(4) }, request)
		await Bun.sleep(0)
		expect(requests.map(({ url }) => url)).toEqual(['/api/guiding/s1/events?after=1'])
		expect(state.events.s1.map((item) => item.sequence)).toEqual([1, 2, 3, 4])
	})

	test('the telemetry keeps the newest samples within its bound', () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary() }, NO_FETCH)
		for (let cursor = 1; cursor <= GUIDING_TELEMETRY_KEPT + 5; cursor++) handleGuidingEvent(state, { type: 'guiding:telemetry', sessionId: 's1', sample: sample(cursor) }, NO_FETCH)
		expect(state.telemetry.s1).toHaveLength(GUIDING_TELEMETRY_KEPT)
		expect(state.telemetry.s1[0].cursor).toBe(6)
	})

	test('a newer session of the camera forgets the history of the previous one and fetches its own', async () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary() }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, NO_FETCH)
		const overlay = { frameId: 3, state: 'looping', searchRegion: 15, stars: [] } as const
		handleGuidingEvent(state, { type: 'guiding:frame', sessionId: 's1', frameId: 3, imageId: 'i3', overlay }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:frame', sessionId: 's1', frameId: 2, imageId: 'i2', overlay: { ...overlay, frameId: 2 } }, NO_FETCH)
		expect(state.frames.s1.imageId).toBe('i3')
		// The newer frame keeps the overlay of the one before it, which the tab still shows until it switches.
		handleGuidingEvent(state, { type: 'guiding:frame', sessionId: 's1', frameId: 4, imageId: 'i4', overlay: { ...overlay, frameId: 4 } }, NO_FETCH)
		expect(state.frames.s1).toMatchObject({ imageId: 'i4', previous: { imageId: 'i3', overlay: { frameId: 3 } } })

		const { request, requests } = fakeFetch((url) => Response.json({ items: url.includes('events') ? [record(1), record(2)] : [sample(1)], truncated: false }))
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary({ sessionId: 's2', startedAt: 2000, eventSequence: 2, telemetryCursor: 1 }) }, request)
		await Bun.sleep(0)
		expect(state.events.s1).toBeUndefined()
		expect(state.frames.s1).toBeUndefined()
		expect(requests.map(({ url }) => url).toSorted()).toEqual(['/api/guiding/s2/events?after=0', '/api/guiding/s2/telemetry?after=0'])
		expect(state.events.s2.map((item) => item.sequence)).toEqual([1, 2])
		expect(state.telemetry.s2.map((item) => item.cursor)).toEqual([1])
	})
})

describe('refresh', () => {
	test('replaces the sessions, forgets those no longer listed, and fetches what was missed, replacing a truncated history', async () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary() }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, NO_FETCH)
		state.events.gone = [record(1)]

		const { request, requests } = fakeFetch((url) => {
			if (url === '/api/guiding') return Response.json({ sessions: [summary({ revision: 5, eventSequence: 900 })] })
			if (url.includes('events')) return Response.json({ items: [record(400), record(401)], truncated: true })
			return Response.json({ items: [], truncated: false })
		})
		await refreshGuiding(state, request)
		expect(requests.map(({ url }) => url)).toEqual(['/api/guiding', '/api/guiding/s1/events?after=1', '/api/guiding/s1/telemetry?after=0'])
		expect(state.sessions[KEY].revision).toBe(5)
		expect(state.events.gone).toBeUndefined()
		expect(state.events.s1.map((item) => item.sequence)).toEqual([400, 401])
	})

	test('leaves a session an event ended during its request, and keeps its history', async () => {
		const state = newState()
		const snapshot = Promise.withResolvers<Response>()
		const { request } = fakeFetch((url) => (url === '/api/guiding' ? snapshot.promise : Response.json({ items: [], truncated: false })))

		const refreshing = refreshGuiding(state, request)
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary({ active: false, state: 'stopped', endedAt: 5000, revision: 2 }) }, request)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, request)
		snapshot.resolve(Response.json({ sessions: [] }))
		await refreshing

		expect(state.sessions[KEY].endedAt).toBe(5000)
		expect(state.events.s1.map((item) => item.sequence)).toEqual([1])
	})

	test('a session the server no longer keeps is forgotten', async () => {
		const state = newState()
		handleGuidingEvent(state, { type: 'guiding:updated', session: summary() }, NO_FETCH)
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(1) }, NO_FETCH)
		const { request } = fakeFetch(() => new Response(null, { status: 404 }))
		handleGuidingEvent(state, { type: 'guiding:event', sessionId: 's1', record: record(3) }, request)
		await Bun.sleep(0)
		expect(state.events.s1).toBeUndefined()
	})
})

describe('commands', () => {
	test('a start posts a tokened request to the camera route; a failure is recorded per camera', async () => {
		const state = newState()
		const body = guidingRequest(DEFAULT_GUIDING_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, { guideOutput: OUTPUT }, {}, DEFAULT_STAR_DETECTION_SETTINGS, undefined)
		const accepted = fakeFetch(() => Response.json({ sessionId: 's1', operationId: 'o1' }, { status: 202 }))
		expect(await startGuidingSession(state, 'c', 'guide', body, accepted.request)).toEqual({ sessionId: 's1', operationId: 'o1' })
		expect(accepted.requests[0].url).toBe('/api/connections/c/cameras/guide/guiding')
		const sent = JSON.parse(accepted.requests[0].init!.body as string)
		expect(typeof sent.token).toBe('string')
		expect(sent.exposure).toBe(2000)

		const refused = fakeFetch(() => Response.json({ error: 'The camera is busy.', code: 'busy' }, { status: 409 }))
		expect(await startGuidingSession(state, 'c', 'guide', body, refused.request)).toBeUndefined()
		expect(state.errors[KEY]).toBe('The camera is busy.')
		expect(state.pending[KEY]).toBeUndefined()
	})

	test('session commands address the session routes, durable ones with a token and the exposure in ms', async () => {
		const state = newState()
		const { request, requests } = fakeFetch((url) => (url.endsWith('/start') ? Response.json({ commandId: 'k1' }, { status: 202 }) : new Response(null, { status: 204 })))
		const session = summary()
		expect(await startGuiding(state, session, guidingStartRequest(DEFAULT_GUIDING_SETTINGS, true), request)).toEqual({ commandId: 'k1' })
		await setGuidingExposure(state, session, 0.5, request)
		await stopGuidingSession(state, session, request)
		expect(requests.map(({ url }) => url)).toEqual(['/api/guiding/s1/start', '/api/guiding/s1/exposure', '/api/guiding/s1/stop'])
		expect(JSON.parse(requests[0].init!.body as string)).toMatchObject({ recalibrate: true, token: expect.any(String) })
		expect(JSON.parse(requests[1].init!.body as string)).toEqual({ exposure: 500 })
	})
})

describe('calibration text', () => {
	test('the place names the declination and a known pier side', () => {
		expect(formatCalibrationPlace({ declination: (12.34 * Math.PI) / 180, pierSide: 'EAST' })).toBe('DEC 12.3°, pier east')
		expect(formatCalibrationPlace({ declination: -1e-6, pierSide: 'NEITHER' })).toBe('DEC 0.0°, pier side unknown')
		expect(formatCalibrationPlace({})).toBe('DEC unknown, pier side unknown')
	})

	test('the rate is per second, in arcseconds only with a pixel scale', () => {
		expect(formatCalibrationRate(0.004123)).toBe('4.12 px/s')
		expect(formatCalibrationRate(0.004123, 2.25)).toBe('4.12 px/s (9.3″/s)')
		expect(formatCalibrationRate(Number.NaN)).toBe('—')
	})

	test('pulses and backlash are whole milliseconds', () => {
		expect(formatPulse(249.6)).toBe('250 ms')
		expect(formatPulse(-0.2)).toBe('0 ms')
		expect(formatPulse(Number.NaN)).toBe('—')
	})

	test('the adaptation lists each transformation, or none', () => {
		expect(formatCalibrationAdaptation({ transformations: [], declinationScale: 1 })).toBeUndefined()
		expect(formatCalibrationAdaptation({ transformations: ['pierFlip', 'declinationCompensation'], declinationScale: 0.8666 })).toBe('flipped for the pier side, RA ×0.87 for the declination')
		expect(formatCalibrationAdaptation({ transformations: ['rotation'], declinationScale: 1, rotatorChange: -40 })).toBe('turned -40.0° with the rotator')
	})
})
