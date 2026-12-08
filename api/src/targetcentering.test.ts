import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { type PlateSolution, plateSolutionFrom } from 'nebulosa/src/astrometry/solvers/platesolver'
import { DEC_TAN, RA_TAN } from 'nebulosa/src/astrometry/wcs/fits.wcs'
import { equatorialToJ2000 } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { geodeticLocation, localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import { RotatorCommander } from 'nebulosa/src/devices/commanders/rotator'
import type { Rotator } from 'nebulosa/src/devices/indi/device'
import { isDeviceQuiescent } from 'nebulosa/src/devices/orchestration/device.lifecycle'
import { failedOperationResult, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { deviceKey, resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { FitsHeader } from 'nebulosa/src/io/formats/fits/fits'
import { arcmin, arcsec, deg, hour, normalizeAngle, toArcsec, toDeg } from 'nebulosa/src/math/units/angle'
import { meter } from 'nebulosa/src/math/units/distance'
import { applyPointingOffset } from 'nebulosa/src/observation/mount/pointing'
import { CaptureFrameRegistry } from './captureframes'
import { CameraCaptures } from './captures'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { FocuserBacklashStore } from './focuserbacklash'
import { FocuserCommands } from './focusers'
import type { GuidingRestoration, GuidingSessionSummary, GuidingSuspension } from './guiding'
import { ImageStore } from './images'
import type { MountCorrectionPlan, MountCorrections } from './mountpointing.corrections'
import { MountCommands } from './mounts'
import { OperationRegistry } from './operations'
import { type PlateSolveOrigin, type PlateSolvePreparation, type PlateSolveRequest, type PlateSolveResult, PlateSolvingError } from './platesolving'
import { RotatorSenseStore } from './rotatorsense.store'
import { type TargetCenteringEvent, type TargetCenteringRequest, type TargetCenteringSession, TargetCenteringSessions, type TargetCenteringSessionSummary, type TargetCenteringStartResponse } from './targetcentering'
import { WheelCommands } from './wheels'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-centering-test-'))
const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

async function waitUntil(condition: () => boolean, timeout = 60000) {
	const start = Date.now()

	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(5)
	}
}

let tokens = 0

// Equatorial TAN solution of a 64×64 frame centered on (rightAscension, declination), radians, whose image top points at
// positionAngle (radians, from north through east; 180° by default, north toward +Y).
function tanSolution(rightAscension: number, declination: number, positionAngle: number = Math.PI): PlateSolution {
	const s = 1e-3
	const cos = Math.cos(positionAngle)
	const sin = Math.sin(positionAngle)
	const header: FitsHeader = { CTYPE1: RA_TAN, CTYPE2: DEC_TAN, RADESYS: 'ICRS', CRVAL1: toDeg(normalizeAngle(rightAscension)), CRVAL2: toDeg(declination), CRPIX1: 32.5, CRPIX2: 32.5, CD1_1: s * cos, CD1_2: -s * sin, CD2_1: -s * sin, CD2_2: -s * cos, NAXIS1: 64, NAXIS2: 64 }
	return plateSolutionFrom(header)!
}

// Plate solver standing for the built-in one: solves a frame at the J2000 center the camera simulator stamps from the mount it snoops,
// plus an east and north offset that stands for the pointing error of the mount. Can leave frames without a solution, throw,
// or stall until it is aborted.
function fakeSolver(images: ImageStore) {
	const origins: PlateSolveOrigin[] = []
	const requests: PlateSolveRequest[] = []
	// orientation turns the field with a rotator: PA of the image top = sense·M + offset, in degrees.
	const control = { unsolved: 0, stall: false, error: undefined as Error | undefined, dx: arcmin(5), dy: arcmin(-3), onSolve: undefined as VoidFunction | undefined, orientation: undefined as { rotator: Rotator; sense: 1 | -1; offset: number } | undefined }

	const solver = {
		prepare: (solving: PlateSolveRequest) => Promise.resolve({ request: solving, tool: { executable: '', timeout: 60000, indexDirectory: '' } }),
		solve: async (imageId: string, preparation: PlateSolvePreparation, signal?: AbortSignal, origin?: PlateSolveOrigin) => {
			if (origin) origins.push(origin)
			requests.push(preparation.request)
			control.onSolve?.()

			if (control.stall) {
				const { promise, reject } = Promise.withResolvers<PlateSolveResult>()
				signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
				return await promise
			}

			if (control.error) throw control.error

			if (control.unsolved > 0) {
				control.unsolved--
				return { outcome: 'noSolution' } as PlateSolveResult
			}

			const { header } = images.metadata(imageId)!
			const { rightAscension, declination } = applyPointingOffset(deg(header.RA as number), deg(header.DEC as number), control.dx, control.dy)
			const { orientation } = control
			const positionAngle = orientation ? deg(orientation.sense * orientation.rotator.angle.value + orientation.offset) : Math.PI
			return { outcome: 'solved', solution: tanSolution(rightAscension, declination, positionAngle) } as PlateSolveResult
		},
	}

	return { solver, origins, requests, control }
}

async function setup(corrections?: Pick<MountCorrections, 'plan' | 'suspend' | 'observed'>) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const devices = manager.devices.list(client)
	const cameraId = devices.find((device) => device.type === 'camera')!.id
	const mountId = devices.find((device) => device.type === 'mount')!.id
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const images = new ImageStore()
	const frames = new CaptureFrameRegistry(images, () => {}, { database: AppDatabase.memory() })
	disposables.push(frames)
	const captures = new CameraCaptures(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		images,
		frames,
		() => {},
		mkdtempSync(join(root, 'captures-')),
	)
	disposables.push(captures)
	const mounts = new MountCommands(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		() => Promise.reject(new Error('no locator')),
		operations,
		() => {},
		undefined,
		corrections,
	)
	disposables.push(mounts)
	const { commander } = mounts
	const solving = fakeSolver(images)
	const calls: string[] = []
	const guiding = {
		runs: [] as GuidingSessionSummary[],
		holds: 0,
		released: 0,
		suspend: successfulOperationResult({ sessionId: 'g1', commandId: 'stop', settle: { pixels: 1, time: 1, timeout: 1 } }) as OperationResult<GuidingSuspension>,
		restoration: 'restored' as GuidingRestoration,
		restoring: undefined as Promise<void> | undefined,
		signal: undefined as AbortSignal | undefined,
		calls,
		runsOn: () => guiding.runs,
		hold: () => {
			guiding.holds++
			return { [Symbol.dispose]: () => void guiding.released++ }
		},
		suspendForMotion: () => {
			calls.push(`suspend:${manager.devices.mount(client, mountId)!.slewing}`)
			return Promise.resolve(guiding.suspend)
		},
		restoreAfterMotion: async (_: GuidingSuspension, signal: AbortSignal) => {
			calls.push(`restore:${operations.available(manager.devices.mount(client, mountId)!)}:${guiding.released === guiding.holds}`)
			guiding.signal = signal
			await guiding.restoring
			return guiding.restoration
		},
	}
	const events: TargetCenteringEvent[] = []
	const auxiliaryDir = mkdtempSync(join(root, 'auxiliary-'))
	const rotatorCommander = new RotatorCommander(manager.devices.rotators)
	disposables.push(rotatorCommander)
	const senses = new RotatorSenseStore(AppDatabase.memory(), (device) => `equipment-${device.id}`)
	const rotatorId = devices.find((device) => device.type === 'rotator')!.id
	const focusers = new FocuserCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, new FocuserBacklashStore(AppDatabase.memory()))
	disposables.push(focusers)
	const wheels = new WheelCommands(manager.devices, (connectionId) => manager.client(connectionId), operations, focusers)
	disposables.push(wheels)
	const sessions = new TargetCenteringSessions(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		mounts,
		commander,
		captures.capturer,
		images,
		frames,
		solving.solver,
		guiding,
		(event) => events.push(event),
		auxiliaryDir,
		rotatorCommander,
		senses,
		wheels.changer,
	)

	manager.devices.switch(client, cameraId, true)
	manager.devices.switch(client, mountId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => camera.connected && camera.frame.width.max > 0 && mount.connected && mount.canGoTo && operations.available(camera) && operations.available(mount))

	expect(await commander.setGeographicCoordinate(operations.coordinator, mount, { latitude: deg(-22), longitude: deg(-45), elevation: meter(800) })).toMatchObject({ ok: true })
	expect(await commander.setTracking(operations.coordinator, mount, true)).toMatchObject({ ok: true })
	expect(await commander.setSlewRate(operations.coordinator, mount, mount.slewRates.at(-1)!.name)).toMatchObject({ ok: true })

	// Points the mount high in the sky of its site now, so every target near it is above the horizon.
	await zenith(commander, operations, mount)
	await waitUntil(() => mount.geographicCoordinate.latitude !== 0 && Math.abs(mount.equatorialCoordinate.declination - deg(-20)) < deg(0.1) && operations.available(mount))

	// J2000 position the mount reports, offset by a sky distance east, in radians.
	const offsetTarget = (east: number) => {
		const [rightAscension, declination] = equatorialToJ2000(mount.equatorialCoordinate.rightAscension, mount.equatorialCoordinate.declination, timeUnix(Date.now() / 1000))
		const target = applyPointingOffset(rightAscension, declination, east, 0)
		return { frame: 'J2000' as const, ...target }
	}

	// A session over tiny frames, of a target farther than a correction may go, so Center slews first.
	const request = (patch: Partial<TargetCenteringRequest> = {}): TargetCenteringRequest => ({
		token: `token-${tokens++}`,
		mount: { connectionId: id, deviceId: mountId },
		guideOutput: { connectionId: id, deviceId: 'st4' },
		mode: 'center',
		target: offsetTarget(deg(2)),
		capture: { exposureTime: 0.02, gain: 0, offset: 0, binX: 1, binY: 1, subframe: true, x: 0, y: 0, width: 64, height: 64, frameFormat: '' },
		solving: { strategy: 'assisted' },
		tolerance: arcsec(30),
		maximumCorrections: 4,
		noSolutionRetries: 1,
		maximumFrames: 10,
		settleDelay: 0,
		maximumCorrection: deg(1),
		blindRetry: false,
		guiding: 'coordinate',
		...patch,
	})

	const start = async (body: TargetCenteringRequest) => {
		const response = await sessions.start(id, cameraId, body)
		expect(response.status).toBe(202)
		return (await response.json()) as TargetCenteringStartResponse
	}

	// Latest published summary.
	const summary = (): TargetCenteringSessionSummary => events.at(-1)!.session
	const ended = () => waitUntil(() => events.at(-1)?.session.endedAt !== undefined)
	const released = () => operations.available(camera) && operations.available(mount)

	// Connects the rotator of the simulator and turns the field with it.
	const withRotator = async (sense: 1 | -1, offset: number) => {
		manager.devices.switch(client, rotatorId, true)
		const rotator = manager.devices.device(client, 'rotator', rotatorId)!
		await waitUntil(() => rotator.connected && rotator.angle.max > 0)
		solving.control.orientation = { rotator, sense, offset }
		return rotator
	}

	// Connects the wheel and the focuser of the simulator, the wheel at slot (0-based) and the focuser at position (steps).
	const withWheel = async (slot: number, position: number) => {
		const wheelId = devices.find((device) => device.type === 'wheel')!.id
		const focuserId = devices.find((device) => device.type === 'focuser')!.id
		manager.devices.switch(client, wheelId, true)
		manager.devices.switch(client, focuserId, true)
		const wheel = manager.devices.device(client, 'wheel', wheelId)!
		const focuser = manager.devices.device(client, 'focuser', focuserId)!
		await waitUntil(() => wheel.connected && wheel.count > 2 && focuser.connected && focuser.position.max > 0 && operations.available(wheel) && operations.available(focuser))
		expect(await wheels.changer.change(operations.coordinator, wheel, slot)).toMatchObject({ ok: true })
		expect(await focusers.mover.moveTo(operations.coordinator, focuser, position)).toMatchObject({ ok: true })
		return { wheel, focuser, wheelDevice: { connectionId: id, deviceId: wheelId }, focuserDevice: { connectionId: id, deviceId: focuserId } }
	}

	return { id, operations, frames, commander, mounts, solving, guiding, sessions, events, auxiliaryDir, camera, cameraId, mount, mountId, rotatorId, senses, withRotator, withWheel, focusers, offsetTarget, request, start, summary, ended, released }
}

// Sends a mount to declination -20° at the sidereal meridian of its site.
async function zenith(commander: MountCommands['commander'], operations: OperationRegistry, mount: Parameters<MountCommands['commander']['sync']>[1]) {
	const lst = localSiderealTime(timeUnix(Date.now() / 1000, true), geodeticLocation(deg(-45), deg(-22), 0))
	expect(await commander.sync(operations.coordinator, mount, { type: 'JNOW', JNOW: { x: normalizeAngle(lst + hour(0.5)), y: deg(-20) } })).toMatchObject({ ok: true })
}

describe('target centering sessions', () => {
	test('center slews once, corrects from what it measured, and verifies with a frame after the last motion', async () => {
		const { start, request, ended, summary, solving, released, frames, auxiliaryDir, mount, commander, guiding, events } = await setup()
		const sync = spyOn(commander, 'sync')
		const goTo = spyOn(commander, 'goTo')
		const { sessionId } = await start(request())

		await ended()
		const session = summary()
		expect(session).toMatchObject({ state: 'completed', positionVerified: true, readyForImaging: true })
		expect(session.finalSeparation).toBeLessThan(arcsec(30))
		expect(session.attempts.at(-1)?.outcome).toBe('solved')
		expect(session.attempts.at(-1)?.correction).toBeUndefined()
		expect(session.attempts[0].correction).toBeDefined()
		expect(session.attempts[0].separation).toBeGreaterThan(arcmin(4))
		expect(goTo).toHaveBeenCalledTimes(session.attempts.length)
		expect(sync).not.toHaveBeenCalled()
		expect(solving.origins.every((origin) => origin.kind === 'targetCentering' && origin.sessionId === sessionId)).toBeTrue()
		expect(solving.requests.every(({ hints }) => hints?.rightAscension !== undefined)).toBeTrue()
		expect(frames.snapshot().sources[0].latestFrameId).toBe(`${sessionId}:${session.attempts.length}`)
		expect(released()).toBeTrue()
		expect(isDeviceQuiescent(mount)).toBeTrue()
		expect(readdirSync(auxiliaryDir)).toEqual([])
		expect(events.some((event) => event.session.step === 'slewing')).toBeTrue()
		expect(events.some((event) => event.session.step === 'correcting')).toBeTrue()
		expect(guiding.released).toBe(guiding.holds)
	})

	test('the complete record carries the solutions the events leave out', async () => {
		const { start, request, ended, sessions, summary } = await setup()
		const { sessionId } = await start(request())
		await ended()

		expect(JSON.stringify(summary())).not.toContain('CRVAL1')
		const record = (await sessions.session(sessionId).json()) as TargetCenteringSession
		expect(Object.keys(record.solutions)).toHaveLength(summary().attempts.length)
		expect(sessions.session('unknown').status).toBe(404)
	})

	test('verify only never commands the mount, however far it finds the target', async () => {
		const { start, request, ended, summary, commander, offsetTarget, released, mounts } = await setup()
		const goTo = spyOn(commander, 'goTo')
		const sync = spyOn(commander, 'sync')
		const tracking = spyOn(commander, 'setTracking')
		const within = spyOn(mounts, 'goToWithin')
		await start(request({ mode: 'verifyOnly', target: offsetTarget(deg(5)) }))

		await ended()
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: false, readyForImaging: false })
		expect(summary().finalSeparation).toBeGreaterThan(deg(4))
		expect(summary().attempts).toHaveLength(1)
		for (const command of [goTo, sync, tracking, within]) expect(command).not.toHaveBeenCalled()
		expect(released()).toBeTrue()
	})

	test('verify only inside the tolerance verifies the position without moving', async () => {
		const { start, request, ended, summary, solving, offsetTarget, commander } = await setup()
		const goTo = spyOn(commander, 'goTo')
		solving.control.dx = 0
		solving.control.dy = 0
		await start(request({ mode: 'verifyOnly', target: offsetTarget(arcsec(5)), tolerance: arcmin(5) }))

		await ended()
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true, readyForImaging: true })
		expect(goTo).not.toHaveBeenCalled()
	})

	test('center near its target measures first and only corrects', async () => {
		const { start, request, ended, summary, offsetTarget, mounts, solving } = await setup()
		const within = spyOn(mounts, 'goToWithin')
		await start(request({ mode: 'center', target: offsetTarget(arcmin(10)) }))

		await ended()
		expect(within).not.toHaveBeenCalled()
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true })
		expect(solving.requests[0].hints).toBeUndefined()
	})

	test('center far from its target slews first', async () => {
		const { start, request, ended, summary, offsetTarget, mounts } = await setup()
		const within = spyOn(mounts, 'goToWithin')
		await start(request({ mode: 'center', target: offsetTarget(deg(2)) }))

		await ended()
		expect(within).toHaveBeenCalledTimes(1)
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true })
	})

	test('a repeated token answers its session and another one is refused while it runs', async () => {
		const { sessions, id, cameraId, request, solving, ended, summary } = await setup()
		solving.control.stall = true
		const body = request()
		const first = (await (await sessions.start(id, cameraId, body)).json()) as TargetCenteringStartResponse
		const repeated = (await (await sessions.start(id, cameraId, body)).json()) as TargetCenteringStartResponse
		expect(repeated).toEqual(first)

		const other = await sessions.start(id, cameraId, request())
		expect(other.status).toBe(409)

		await waitUntil(() => summary().step === 'solving')
		expect(sessions.stop(first.sessionId).status).toBe(202)
		await ended()
		expect(summary().state).toBe('cancelled')
	})

	test('stop during an exposure cancels and leaves the devices free, and repeating it is harmless', async () => {
		const { start, request, sessions, ended, summary, released, commander, mount } = await setup()
		const stopTracking = spyOn(commander, 'setTracking')
		const { sessionId } = await start(request({ capture: { ...request().capture, exposureTime: 30 } }))

		await waitUntil(() => summary().step === 'exposing')
		expect(sessions.stop(sessionId).status).toBe(202)
		expect(sessions.stop(sessionId).status).toBe(202)
		await ended()
		expect(summary()).toMatchObject({ state: 'cancelled', positionVerified: false, readyForImaging: false })
		expect(sessions.stop(sessionId).status).toBe(202)
		expect(released()).toBeTrue()
		expect(mount.tracking).toBeTrue()
		expect(stopTracking).not.toHaveBeenCalled()
	})

	test('a frame without a solution is exposed again without a motion, and the retries are bounded', async () => {
		const { start, request, ended, summary, solving, commander } = await setup()
		solving.control.unsolved = 2
		const goTo = spyOn(commander, 'goTo')
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', reason: 'commandFailed', positionVerified: false })
		expect(summary().attempts.map(({ outcome }) => outcome)).toEqual(['noSolution', 'noSolution'])
		expect(goTo).toHaveBeenCalledTimes(1)
	})

	test('a blind retry searches the whole sky once, then the session goes on assisted', async () => {
		const { start, request, ended, summary, solving } = await setup()
		solving.control.unsolved = 1
		await start(request({ blindRetry: true, solving: { strategy: 'assisted' } }))

		await ended()
		expect(summary().state).toBe('completed')
		expect(solving.requests[1]).toMatchObject({ strategy: 'blind' })
		expect(solving.requests.slice(2).every(({ strategy }) => strategy === 'assisted')).toBeTrue()
	})

	test('a solver that fails is told apart from a frame without a solution', async () => {
		const { start, request, ended, summary, solving } = await setup()
		solving.control.error = new PlateSolvingError('invalidSolution', 'The solution is not usable')
		await start(request())

		await ended()
		expect(summary().state).toBe('failed')
		expect(summary().attempts[0]).toMatchObject({ outcome: 'invalid', error: 'The solution is not usable' })
		expect(summary().warnings).toHaveLength(2)
	})

	test('a correction over the maximum ends the session without moving', async () => {
		const { start, request, ended, summary, solving, commander } = await setup()
		solving.control.dx = deg(3)
		const goTo = spyOn(commander, 'goTo')
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', refusal: 'tooLarge', positionVerified: false })
		expect(goTo).toHaveBeenCalledTimes(1)
	})

	test('a correction below the horizon ends the session without moving', async () => {
		const { start, request, ended, summary, commander, mounts } = await setup()
		const goTo = spyOn(commander, 'goTo')
		const refusal = spyOn(mounts, 'refusal')
		refusal
			.mockImplementationOnce(() => undefined)
			.mockImplementationOnce(() => undefined)
			.mockImplementation(() => ['The target is below the horizon or is not a valid coordinate', 422, 'invalidParameter'])
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', refusal: 'belowHorizon' })
		expect(goTo).toHaveBeenCalledTimes(1)
	})

	test('a pier side change between corrections ends the session', async () => {
		const { start, request, ended, summary, mount, solving, commander } = await setup()
		const goTo = spyOn(commander, 'goTo')
		solving.control.onSolve = () => Object.assign(mount, { pierSide: mount.pierSide === 'EAST' ? 'WEST' : 'EAST' })
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', refusal: 'pierSide' })
		expect(goTo).toHaveBeenCalledTimes(1)
	})

	test('a target below the horizon is refused before anything starts', async () => {
		const { sessions, id, cameraId, request, offsetTarget, events } = await setup()
		const { rightAscension, declination } = offsetTarget(0)
		const response = await sessions.start(id, cameraId, request({ target: { frame: 'J2000', rightAscension: normalizeAngle(rightAscension + Math.PI), declination: -declination } }))

		expect(response.status).toBe(422)
		expect(((await response.json()) as { code: string }).code).toBe('invalidParameter')
		expect(events).toBeEmpty()
	})

	const GUIDING = { sessionId: 'g1', state: 'guiding' } as GuidingSessionSummary

	test('guiding that may pulse the mount refuses a session asked not to touch it, and a measurement, which moves nothing', async () => {
		const { sessions, id, cameraId, request, guiding } = await setup()
		guiding.runs = [GUIDING]

		for (const body of [request({ guiding: 'requireIdle' }), request({ mode: 'verifyOnly' })]) {
			const response = await sessions.start(id, cameraId, body)
			expect(response.status).toBe(409)
			expect(((await response.json()) as { code: string }).code).toBe('guidingActive')
		}

		expect(guiding.holds).toBe(0)
		expect(guiding.calls).toBeEmpty()
	})

	test('without a guide output in the setup no guiding moves the mount, so none is consulted, stopped, or held', async () => {
		const { sessions, id, cameraId, request, guiding } = await setup()
		const asked: unknown[] = []
		guiding.runs = [GUIDING]
		const runsOn = guiding.runsOn
		guiding.runsOn = (...args: unknown[]) => (asked.push(args), runsOn())

		const response = await sessions.start(id, cameraId, request({ mode: 'verifyOnly', guideOutput: undefined }))
		expect(response.status).toBe(202)
		expect(asked).toBeEmpty()
		expect(guiding.holds).toBe(0)
	})

	test('guiding its owner paused, or that is calibrating, is never taken over', async () => {
		const { sessions, id, cameraId, request, guiding } = await setup()

		for (const state of ['paused', 'calibrating'] as const) {
			guiding.runs = [{ ...GUIDING, state }]
			expect((await sessions.start(id, cameraId, request())).status).toBe(409)
		}

		expect(guiding.calls).toBeEmpty()
	})

	test('guiding is stopped before the motion and restored after the mount was released', async () => {
		const { start, request, ended, summary, guiding, events } = await setup()
		guiding.runs = [GUIDING]
		await start(request())

		await ended()
		expect(guiding.calls).toEqual(['suspend:false', 'restore:true:true'])
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true, readyForImaging: true, guidingRestoration: 'restored' })
		const steps = events.map((event) => event.session.step)
		expect(steps.indexOf('stoppingGuiding')).toBeLessThan(steps.indexOf('slewing'))
		expect(steps.lastIndexOf('restoringGuiding')).toBeGreaterThan(steps.lastIndexOf('solving'))
		// The guiding is stopped as the operation starts, and that change is published with the operation it belongs to.
		expect(events.every((event) => event.session.operationId !== '')).toBeTrue()
	})

	test('a position verified with guiding that did not come back is not ready for imaging', async () => {
		for (const restoration of ['failed', 'externallyChanged'] as const) {
			const { start, request, ended, summary, guiding } = await setup()
			guiding.runs = [GUIDING]
			guiding.restoration = restoration
			await start(request())

			await ended()
			expect(summary()).toMatchObject({ state: 'completed', positionVerified: true, readyForImaging: false, guidingRestoration: restoration })
			expect(summary().warnings).toHaveLength(1)
		}
	})

	test('guiding that does not stop ends the session before the mount is taken', async () => {
		const { start, request, ended, summary, guiding, commander } = await setup()
		const goTo = spyOn(commander, 'goTo')
		guiding.runs = [GUIDING]
		guiding.suspend = failedOperationResult('unexpectedState', 'The guide output was not released')
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', error: 'The guide output was not released', guidingRestoration: 'notNeeded' })
		expect(goTo).not.toHaveBeenCalled()
		expect(guiding.calls).toEqual(['suspend:false'])
	})

	test('guiding it stopped is restored after a failure and a stop too', async () => {
		const { start, request, ended, summary, guiding, solving, sessions } = await setup()
		guiding.runs = [GUIDING]
		solving.control.stall = true
		const { sessionId } = await start(request())

		await waitUntil(() => summary().step === 'solving')
		sessions.stop(sessionId)
		await ended()
		expect(summary()).toMatchObject({ state: 'cancelled', guidingRestoration: 'restored', readyForImaging: false })
		expect(guiding.calls.at(-1)).toStartWith('restore:')
	})

	test('a stop during the restoration ends it, with guiding told apart', async () => {
		const { start, request, ended, summary, guiding, sessions } = await setup()
		guiding.runs = [GUIDING]
		const { promise, resolve } = Promise.withResolvers<void>()
		guiding.restoring = promise
		guiding.restoration = 'failed'
		const { sessionId } = await start(request())

		await waitUntil(() => summary().step === 'restoringGuiding')
		guiding.signal!.addEventListener('abort', () => resolve(), { once: true })
		await waitUntil(() => guiding.signal !== undefined)
		sessions.stop(sessionId)
		await ended()
		expect(guiding.signal!.aborted).toBeTrue()
		expect(summary()).toMatchObject({ positionVerified: true, readyForImaging: false, guidingRestoration: 'failed' })
	})

	test('a blocked mount leaves guiding off', async () => {
		const { start, request, summary, commander, mount, guiding } = await setup()
		guiding.runs = [GUIDING]
		spyOn(commander, 'goTo').mockImplementation(() => {
			Object.assign(mount, { slewing: true })
			return Promise.resolve(failedOperationResult('timeout', 'the mount did not stop'))
		})
		await start(request())

		await waitUntil(() => summary().state === 'blocked')
		expect(summary().guidingRestoration).toBe('failed')
		expect(guiding.calls).toEqual(['suspend:false'])
		Object.assign(mount, { slewing: false })
	})

	test('the guide outputs stay held until the operation ends', async () => {
		const { start, request, ended, guiding, solving, sessions, summary } = await setup()
		solving.control.stall = true
		const { sessionId } = await start(request())

		await waitUntil(() => summary().step === 'solving')
		expect(guiding.holds).toBe(1)
		expect(guiding.released).toBe(0)
		sessions.stop(sessionId)
		await ended()
		expect(guiding.released).toBe(1)
	})

	test('an active model corrects the first slew once and never a correction', async () => {
		const planned: MountCorrectionPlan[] = []
		const plans: unknown[] = []
		const { start, request, ended, summary } = await setup({
			plan: (_, target) => {
				plans.push(target)
				const plan: MountCorrectionPlan = { status: 'corrected', target: target as never, options: { tolerance: 0 }, pierSide: 'WEST', modelId: 'model', revisionId: 'revision' }
				planned.push(plan)
				return plan
			},
			suspend: () => {},
			observed: () => {},
		})

		await start(request())
		await ended()
		expect(summary()).toMatchObject({ state: 'completed', model: { modelId: 'model', revisionId: 'revision' } })
		expect(summary().attempts.length).toBeGreaterThan(1)
		expect(plans).toHaveLength(1)
	})

	test('a target the model refuses moves nothing', async () => {
		const { start, request, ended, summary, commander } = await setup({ plan: () => ({ status: 'refused', error: 'The target is too far from the samples of the pointing model' }), suspend: () => {}, observed: () => {} })
		const goTo = spyOn(commander, 'goTo')
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'failed', refusal: 'correctionRefused', error: 'The target is too far from the samples of the pointing model' })
		expect(summary().attempts).toBeEmpty()
		expect(goTo).not.toHaveBeenCalled()
	})

	test('a slew that fails with the mount still moving leaves the session blocked until it is dismissed', async () => {
		const { start, request, summary, commander, mount, sessions, released, events } = await setup()
		spyOn(commander, 'goTo').mockImplementation(() => {
			Object.assign(mount, { slewing: true })
			return Promise.resolve(failedOperationResult('timeout', 'the mount did not stop'))
		})
		const { sessionId } = await start(request())

		await waitUntil(() => summary().state === 'blocked')
		expect(summary()).toMatchObject({ reason: 'timeout', positionVerified: false })
		expect(summary().endedAt).toBeUndefined()
		expect(summary().error).toContain('could not be confirmed stopped')

		Object.assign(mount, { slewing: false })
		await waitUntil(released)
		expect(sessions.stop(sessionId).status).toBe(202)
		expect(summary()).toMatchObject({ state: 'cancelled' })
		expect(events.at(-1)?.session.endedAt).toBeDefined()
	})

	test('tracking the session started stays on after success and stops after a failure', async () => {
		const { start, request, ended, summary, commander, mount, solving, operations } = await setup()
		expect(await commander.setTracking(operations.coordinator, mount, false)).toMatchObject({ ok: true })
		await waitUntil(() => !mount.tracking)

		await start(request())
		await ended()
		expect(summary()).toMatchObject({ state: 'completed', trackingStarted: true })
		expect(mount.tracking).toBeTrue()

		expect(await commander.setTracking(operations.coordinator, mount, false)).toMatchObject({ ok: true })
		await waitUntil(() => !mount.tracking)
		solving.control.error = new Error('no solver')

		const before = summary().sessionId
		await start(request())
		await waitUntil(() => summary().sessionId !== before && summary().endedAt !== undefined)
		expect(summary()).toMatchObject({ state: 'failed', trackingStarted: true, trackingStopped: true })
		expect(mount.tracking).toBeFalse()
	})

	test('a correction of arcseconds completes on the simulated mount', async () => {
		const { start, request, ended, summary, solving } = await setup()
		solving.control.dx = arcsec(40)
		solving.control.dy = 0
		await start(request())

		await ended()
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true })
		expect(toArcsec(summary().finalSeparation!)).toBeLessThan(30)
	})
})

describe('orientation', () => {
	test('center with an orientation turns the rotator, verifies both axes, and the next session turns it once with the sense learned', async () => {
		const { start, request, ended, summary, withRotator, offsetTarget, id, rotatorId, senses, camera, released, operations } = await setup()
		const rotator = await withRotator(-1, 30)
		const rotatorDevice = { connectionId: id, deviceId: rotatorId }
		// PA now: −M + 30; 40° away from it.
		const requested = (angle: number) => deg((((-angle + 30 + 40) % 360) + 360) % 360)
		await start(request({ target: offsetTarget(arcmin(2)), orientation: { positionAngle: requested(rotator.angle.value), tolerance: deg(0.5), halfTurn: true }, rotator: rotatorDevice }))

		await ended()
		const first = summary()
		expect(first).toMatchObject({ state: 'completed', positionVerified: true, orientationVerified: true, readyForImaging: true, rotatorName: rotator.name, sense: -1, senseSource: 'learned' })
		expect(Math.abs(first.finalPositionAngleError!)).toBeLessThan(deg(0.5))
		expect(first.attempts.filter((attempt) => attempt.rotation !== undefined)).toHaveLength(2)
		expect(first.attempts.every((attempt) => attempt.rotatorAngle !== undefined)).toBeTrue()
		expect(senses.get('positionAngle', camera, rotator)?.sense).toBe(-1)
		expect(released() && operations.available(rotator)).toBeTrue()

		await start(request({ target: offsetTarget(arcmin(2)), orientation: { positionAngle: requested(rotator.angle.value), tolerance: deg(0.5), halfTurn: true }, rotator: rotatorDevice }))
		await waitUntil(() => summary().sessionId !== first.sessionId && summary().endedAt !== undefined)
		const second = summary()
		// The offset the first one measured turns the rotator before the first frame, which verifies both.
		expect(second).toMatchObject({ state: 'completed', orientationVerified: true, sense: -1, senseSource: 'stored' })
		expect(second.preRotation).toBeDefined()
		expect(Math.abs(second.attempts[0].positionAngleError!)).toBeLessThan(deg(0.5))
		expect(second.attempts.filter((attempt) => attempt.rotation !== undefined)).toHaveLength(0)
		// φ = PA − s·M = (−M + 30) + M = 30.
		expect(senses.get('positionAngle', camera, rotator)?.offset).toBeCloseTo(30, 3)
	})

	test('the rotator turns while the mount slews, and only when the half turn is allowed', async () => {
		const { start, request, ended, summary, withRotator, offsetTarget, id, rotatorId, senses, camera, events } = await setup()
		const rotator = await withRotator(1, 10)
		const rotatorDevice = { connectionId: id, deviceId: rotatorId }
		// A sense and an offset known from an earlier session: PA = M + 10.
		senses.learned('positionAngle', camera, rotator, 1, undefined, 1, Date.now())
		senses.offsetMeasured(camera, rotator, 10, Date.now())
		const target = (angle: number) => deg((((angle + 10 + 60) % 360) + 360) % 360)

		const from = rotator.angle.value
		await start(request({ target: offsetTarget(deg(2)), orientation: { positionAngle: target(from), tolerance: deg(0.5), halfTurn: true }, rotator: rotatorDevice }))
		await ended()
		const slewed = summary()
		expect(slewed).toMatchObject({ state: 'completed', orientationVerified: true, preRotation: { from } })
		expect(slewed.preRotation!.to).toBeCloseTo(from + 60, 6)
		// The pre-rotation was published while slewing, before any frame.
		const announced = events.find((event) => event.session.sessionId === slewed.sessionId && event.session.preRotation !== undefined)!
		expect(announced.session).toMatchObject({ step: 'slewing', attempts: [] })
		expect(slewed.attempts.filter((attempt) => attempt.rotation !== undefined)).toHaveLength(0)

		await start(request({ target: offsetTarget(arcmin(2)), orientation: { positionAngle: target(rotator.angle.value), tolerance: deg(0.5), halfTurn: false }, rotator: rotatorDevice }))
		await waitUntil(() => summary().sessionId !== slewed.sessionId && summary().endedAt !== undefined)
		expect(summary().preRotation).toBeUndefined()
		expect(summary()).toMatchObject({ state: 'completed', orientationVerified: true })
	})

	test('a pre-rotation that fails ends the session with the mount stopped', async () => {
		const { start, request, ended, summary, withRotator, offsetTarget, id, rotatorId, senses, camera, mount } = await setup()
		const rotator = await withRotator(1, 0)
		senses.learned('positionAngle', camera, rotator, 1, undefined, 1, Date.now())
		senses.offsetMeasured(camera, rotator, 0, Date.now())
		const move = spyOn(RotatorCommander.prototype, 'moveTo').mockResolvedValue(failedOperationResult('alert', 'rotator jammed'))

		await start(request({ target: offsetTarget(deg(2)), orientation: { positionAngle: deg((rotator.angle.value + 45) % 360), tolerance: deg(0.5), halfTurn: true }, rotator: { connectionId: id, deviceId: rotatorId } }))
		await ended()
		move.mockRestore()
		expect(summary()).toMatchObject({ state: 'failed', reason: 'alert', attempts: [] })
		expect(isDeviceQuiescent(mount)).toBeTrue()
	})

	test('the session holds the rotator, and a stop of it from Equipment Control cancels the session', async () => {
		const { start, request, summary, withRotator, offsetTarget, id, rotatorId, operations, solving } = await setup()
		const rotator = await withRotator(1, 0)
		solving.control.stall = true
		await start(request({ target: offsetTarget(arcmin(2)), orientation: { positionAngle: deg(10), tolerance: deg(0.5), halfTurn: true }, rotator: { connectionId: id, deviceId: rotatorId } }))

		await waitUntil(() => summary().step === 'solving')
		expect(operations.available(rotator)).toBeFalse()
		await operations.coordinator.cancelByDevice(deviceKey(rotator))
		await waitUntil(() => summary().endedAt !== undefined)
		expect(summary().state).toBe('cancelled')
	})

	test('verify only measures the orientation without a rotator and moves nothing', async () => {
		const { start, request, ended, summary, solving, offsetTarget, commander } = await setup()
		const goTo = spyOn(commander, 'goTo')
		solving.control.dx = 0
		solving.control.dy = 0
		await start(request({ mode: 'verifyOnly', target: offsetTarget(arcsec(5)), tolerance: arcmin(5), orientation: { positionAngle: deg(150), tolerance: deg(0.5), halfTurn: false } }))

		await ended()
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true, orientationVerified: false, readyForImaging: false })
		expect(toDeg(summary().finalPositionAngleError!)).toBeCloseTo(-30, 1)
		expect(goTo).not.toHaveBeenCalled()
	})

	test('refuses an orientation it cannot center', async () => {
		const { sessions, request, id, cameraId, rotatorId, withRotator, mount } = await setup()
		const rotatorDevice = { connectionId: id, deviceId: rotatorId }
		const orientation = { positionAngle: deg(10), tolerance: deg(0.5), halfTurn: true }
		const refused = async (body: TargetCenteringRequest, status: number) => expect((await sessions.start(id, cameraId, body)).status).toBe(status)

		await refused(request({ rotator: rotatorDevice }), 422)
		await refused(request({ orientation }), 422)
		// The rotator is not connected yet.
		await refused(request({ orientation, rotator: rotatorDevice }), 409)
		await withRotator(1, 0)
		await refused(request({ orientation: { ...orientation, tolerance: deg(0.01) }, rotator: rotatorDevice }), 422)
		const type = mount.mountType
		Object.assign(mount, { mountType: 'ALTAZ' })
		await refused(request({ orientation, rotator: rotatorDevice }), 422)
		Object.assign(mount, { mountType: type })
	})
})

describe('solve filter', () => {
	test('frames are taken through the solve filter, and the wheel returns to the filter in place with the focus offsets', async () => {
		const { start, request, ended, summary, solving, withWheel, focusers, released } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const seen: string[] = []
		solving.control.onSolve = () => seen.push(`${wheel.position}:${focusers.mover.position(focuser)}`)

		await start(request({ solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } }))
		await ended()

		expect(seen.length).toBeGreaterThan(0)
		expect(new Set(seen)).toEqual(new Set(['0:19700']))
		expect(summary()).toMatchObject({ state: 'completed', positionVerified: true, readyForImaging: true, solveFilter: { slot: 0, returnSlot: 1, returned: true } })
		expect(summary().request.solveFilter?.slot).toBe(0)
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
		expect(released()).toBeTrue()
	})

	test('without the offset of either filter only the wheel moves, both ways', async () => {
		const { start, request, ended, summary, solving, withWheel, focusers } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const seen: string[] = []
		solving.control.onSolve = () => seen.push(`${wheel.position}:${focusers.mover.position(focuser)}`)

		await start(request({ solveFilter: { wheel: wheelDevice, slot: 2, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } }))
		await ended()

		expect(new Set(seen)).toEqual(new Set(['2:20000']))
		expect(summary()).toMatchObject({ state: 'completed', readyForImaging: true, solveFilter: { slot: 2, returnSlot: 1, returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
	})

	test('a solve filter already in place changes nothing', async () => {
		const { start, request, ended, summary, withWheel } = await setup()
		const { wheel, wheelDevice } = await withWheel(1, 20000)

		await start(request({ mode: 'verifyOnly', solveFilter: { wheel: wheelDevice, slot: 1 } }))
		await ended()

		expect(summary()).toMatchObject({ state: 'completed' })
		expect(summary().solveFilter).toBeUndefined()
		expect(wheel.position).toBe(1)
	})

	test('a stop returns the filter once the operation released the devices', async () => {
		const { start, request, ended, summary, sessions, withWheel, focusers, operations } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const { sessionId } = await start(request({ capture: { ...request().capture, exposureTime: 30 }, solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } }))

		await waitUntil(() => summary().step === 'exposing')
		expect(wheel.position).toBe(0)
		expect(operations.available(wheel)).toBeFalse()
		expect(sessions.stop(sessionId).status).toBe(202)
		await ended()

		expect(summary()).toMatchObject({ state: 'cancelled', readyForImaging: false, solveFilter: { slot: 0, returnSlot: 1, returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
		expect(operations.available(wheel) && operations.available(focuser)).toBeTrue()
	})

	test('a stop after the wheel reached the solve filter and before its focus offset leaves the focus where it was', async () => {
		const { start, request, ended, summary, sessions, withWheel, focusers } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const moveTo = focusers.mover.moveTo
		// The stop lands once the wheel stands at the solve filter, just before the focus offset moves the focuser.
		const spy = spyOn(focusers.mover, 'moveTo').mockImplementation((scope, device, position, options) => {
			if (position === 19700) sessions.stop(summary().sessionId)
			return moveTo(scope, device, position, options)
		})

		await start(request({ solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } }))
		await ended()
		spy.mockRestore()

		expect(summary()).toMatchObject({ state: 'cancelled', solveFilter: { slot: 0, returnSlot: 1, returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
	})

	test('a stop during the return to the filter in place returns it again once the operation released the devices', async () => {
		const { start, request, ended, summary, sessions, withWheel, focusers } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const moveTo = focusers.mover.moveTo
		let stopped = false
		// The first move back to the focus of the filter in place is stopped before it starts.
		const spy = spyOn(focusers.mover, 'moveTo').mockImplementation((scope, device, position, options) => {
			if (position === 20000 && !stopped) {
				stopped = true
				sessions.stop(summary().sessionId)
			}
			return moveTo(scope, device, position, options)
		})

		await start(request({ solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } }))
		await ended()
		spy.mockRestore()

		expect(stopped).toBeTrue()
		expect(summary().solveFilter).toMatchObject({ returned: true })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
	})

	test('the solve filter changes before guiding is stopped, so the mount is taken right after the stop', async () => {
		const { start, request, ended, summary, guiding, withWheel } = await setup()
		const { wheel, wheelDevice } = await withWheel(1, 20000)
		guiding.runs = [{ sessionId: 'g1', state: 'guiding' } as GuidingSessionSummary]
		const suspend = guiding.suspendForMotion
		const slots: number[] = []
		guiding.suspendForMotion = () => {
			slots.push(wheel.position)
			return suspend()
		}

		await start(request({ solveFilter: { wheel: wheelDevice, slot: 0 } }))
		await ended()

		expect(slots).toEqual([0])
		expect(summary()).toMatchObject({ state: 'completed', guidingRestoration: 'restored', solveFilter: { slot: 0, returned: true } })
		expect(wheel.position).toBe(1)
	})

	test('a slot outside the wheel and a focus offset out of travel are refused before anything moves', async () => {
		const { sessions, id, cameraId, request, withWheel } = await setup()
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)

		expect((await sessions.start(id, cameraId, request({ solveFilter: { wheel: wheelDevice, slot: wheel.count } }))).status).toBe(422)
		expect((await sessions.start(id, cameraId, request({ solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [focuser.position.max * 2, 0] } } }))).status).toBe(422)
		expect(wheel.position).toBe(1)
	})
})

describe('composition', () => {
	const GUIDING = { sessionId: 'g1', state: 'guiding' } as GuidingSessionSummary

	// Reserves the camera and the mount of a setup for a caller composing tools, released after the test.
	function reserve({ operations, camera, mount }: Awaited<ReturnType<typeof setup>>) {
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			[camera, mount].map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		return { reservation: reserved.reservation }
	}

	test('a session admitted under a reservation centers inside it, stopping and restoring guiding itself', async () => {
		const context = await setup()
		const { sessions, id, cameraId, request, guiding, operations, camera, mount } = context
		const invocation = reserve(context)
		guiding.runs = [GUIDING]

		expect((await sessions.start(id, cameraId, request())).status).toBe(409)
		const admitted = await sessions.admit(id, cameraId, request(), invocation)
		if (!admitted.ok) throw new Error(admitted.error)

		expect(await admitted.ended).toMatchObject({ sessionId: admitted.sessionId, state: 'completed', positionVerified: true, readyForImaging: true, guidingRestoration: 'restored' })
		expect(guiding.calls.map((call) => call.split(':')[0])).toEqual(['suspend', 'restore'])
		expect(guiding.released).toBe(guiding.holds)
		expect(operations.arbiter.availability(resourceKey(camera))).toBe('reserved')
		expect(operations.arbiter.availability(resourceKey(mount))).toBe('reserved')
	})

	test('a failed session under a reservation stops the tracking it started inside it, and a stop cancels the next one', async () => {
		const context = await setup()
		const { sessions, id, cameraId, request, commander, mount, solving, operations } = context
		expect(await commander.setTracking(operations.coordinator, mount, false)).toMatchObject({ ok: true })
		await waitUntil(() => !mount.tracking)
		const invocation = reserve(context)
		solving.control.error = new Error('no solver')

		const failed = await sessions.admit(id, cameraId, request(), invocation)
		if (!failed.ok) throw new Error(failed.error)
		expect(await failed.ended).toMatchObject({ state: 'failed', trackingStarted: true, trackingStopped: true })
		expect(mount.tracking).toBeFalse()

		const stopped = await sessions.admit(id, cameraId, request({ capture: { ...request().capture, exposureTime: 5 } }), invocation)
		if (!stopped.ok) throw new Error(stopped.error)
		expect(sessions.interrupt(stopped.sessionId)).toBeTrue()
		expect(await stopped.ended).toMatchObject({ state: 'cancelled' })
		expect(sessions.interrupt('unknown')).toBeFalse()
	})

	test('a session under a reservation that holds the wheel and the focuser changes the filter inside it', async () => {
		const context = await setup()
		const { sessions, id, cameraId, request, operations, camera, mount, withWheel, focusers } = context
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			[camera, mount, wheel, focuser].map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		const invocation = { reservation: reserved.reservation }
		const body = request({ solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } })

		expect((await sessions.start(id, cameraId, body)).status).toBe(409)
		const admitted = await sessions.admit(id, cameraId, body, invocation)
		if (!admitted.ok) throw new Error(admitted.error)

		expect(await admitted.ended).toMatchObject({ state: 'completed', readyForImaging: true, solveFilter: { returned: true } })
		expect(wheel.position).toBe(1)
		expect(focusers.mover.position(focuser)).toBe(20000)
		expect(operations.arbiter.availability(resourceKey(wheel))).toBe('reserved')
	})

	test('a session whose reservation was cancelled leaves the solve filter in place with a warning', async () => {
		const context = await setup()
		const { sessions, id, cameraId, request, operations, camera, mount, withWheel, summary } = context
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			[camera, mount, wheel, focuser].map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		const body = request({ capture: { ...request().capture, exposureTime: 30 }, solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } })

		const admitted = await sessions.admit(id, cameraId, body, { reservation: reserved.reservation })
		if (!admitted.ok) throw new Error(admitted.error)
		await waitUntil(() => summary().step === 'exposing')
		await operations.coordinator.cancelByReservationOwner(reserved.reservation.token.owner)

		expect(await admitted.ended).toMatchObject({ state: 'cancelled', readyForImaging: false, solveFilter: { slot: 0, returnSlot: 1, returned: false } })
		expect(summary().warnings.at(-1)).toStartWith(`${wheel.name} was left at`)
		expect(wheel.position).toBe(0)
	})

	test('a session whose reservation its holder drained to pause returns the filter in place and stops the tracking it started', async () => {
		const context = await setup()
		const { sessions, id, cameraId, request, operations, camera, mount, withWheel, summary, commander } = context
		const { wheel, focuser, wheelDevice, focuserDevice } = await withWheel(1, 20000)
		expect(await commander.setTracking(operations.coordinator, mount, false)).toMatchObject({ ok: true })
		await waitUntil(() => !mount.tracking)
		const reserved = operations.arbiter.reserve(
			{ id: 'composition', kind: 'test' },
			[camera, mount, wheel, focuser].map((device) => ({ key: resourceKey(device), device })),
		)
		if (!reserved.ok) throw new Error('the devices could not be reserved')
		disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
		const body = request({ capture: { ...request().capture, exposureTime: 30 }, solveFilter: { wheel: wheelDevice, slot: 0, focus: { focuser: focuserDevice, offsets: [0, 300, null] } } })

		const admitted = await sessions.admit(id, cameraId, body, { reservation: reserved.reservation })
		if (!admitted.ok) throw new Error(admitted.error)
		await waitUntil(() => summary().step === 'exposing')
		expect(summary().trackingStarted).toBeTrue()
		expect(mount.tracking).toBeTrue()
		await operations.coordinator.drainByReservationOwner(reserved.reservation.token.owner)

		expect(await admitted.ended).toMatchObject({ state: 'cancelled', solveFilter: { slot: 0, returnSlot: 1, returned: true }, trackingStopped: true })
		expect(summary().warnings).toEqual([])
		expect(wheel.position).toBe(1)
		expect(mount.tracking).toBeFalse()
		expect(operations.reserves(wheel, { reservation: reserved.reservation })).toBeTrue()
	})
})
