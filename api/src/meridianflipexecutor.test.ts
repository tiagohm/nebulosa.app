import { afterEach, expect, spyOn, test } from 'bun:test'
import type { MountFlipExecution } from 'nebulosa/src/devices/commanders/mount'
import { type Client, DEFAULT_GUIDE_OUTPUT, DEFAULT_MOUNT, type GuideOutput, type Mount } from 'nebulosa/src/devices/indi/device'
import { type FailedOperationResult, failedOperationResult, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { deg, hour } from 'nebulosa/src/math/units/angle'
import type { AutoFocusSessionSummary } from './autofocus'
import type { CaptureSession, CaptureSuspensionAdmission } from './captures'
import { ConnectionManager } from './connection'
import type { GuidingRestoration, GuidingSessionSummary } from './guiding'
import type { MeridianFlipMonitor } from './meridianflip'
import { type MeridianFlipExecution, type MeridianFlipExecutionRequest, MeridianFlipExecutor, type MeridianFlipExecutorEvent, type MeridianFlipExecutorServices } from './meridianflipexecutor'
import { DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, type MeridianFlipExecutorPolicy } from './meridianflipexecutor.policy'
import type { MountMeridianFlipAdmission } from './mounts'
import { type OperationDevice, OperationRegistry, type ToolInvocation } from './operations'
import type { TargetCenteringRequest, TargetCenteringSessionSummary } from './targetcentering'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 5000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(5)
	}
}

const POSITION = { rightAscension: hour(5), declination: deg(20) }

// Flip evidence of a mount that moved from WEST to EAST, as the driver reported it.
function moved(patch: Partial<MountFlipExecution> = {}): MountFlipExecution {
	return {
		strategy: 'forcedGoto',
		outcome: 'moved',
		target: POSITION,
		initial: { ...POSITION, pierSide: 'WEST' },
		final: { ...POSITION, pierSide: 'EAST' },
		pierSideProvenance: 'driverReported',
		pierSideChanged: true,
		movementObserved: true,
		arrivalSeparation: 0,
		trackingAfter: true,
		dispatchedAt: Date.now(),
		...patch,
	}
}

// A monitor with the flip window open on the context of the mount.
function openWindow(connectionId: string, deviceId: string, patch: Partial<MeridianFlipMonitor> = {}, timing: Partial<MeridianFlipMonitor['timing']> = {}): MeridianFlipMonitor {
	const now = Date.now()
	return {
		monitorId: 'monitor',
		connectionId,
		deviceId,
		revision: 1,
		settings: { earlyWarningSeconds: 900, minimumSeconds: 300, maximumSeconds: 900, deadlineWarningSeconds: 180, settleSeconds: 2 },
		settingsRevision: 1,
		sampledAt: now,
		contextId: 'context',
		episodeId: 'episode',
		mount: { mountType: 'EQ_GEM', pierSide: 'WEST', pierSideReported: true, tracking: true, trackMode: 'SIDEREAL' },
		availability: 'monitoring',
		timing: { phase: 'windowOpen', quality: 'valid', transitAt: now - 400000, windowOpensAt: now - 100000, windowClosesAt: now + 500000, ...timing },
		mechanical: 'flipCandidate',
		...patch,
	}
}

async function setup(mountPatch: Partial<Mount> = {}) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const list = manager.devices.list(client)
	const mountId = list.find((device) => device.type === 'mount')!.id
	const cameraId = list.find((device) => device.type === 'camera')!.id
	const focuserId = list.find((device) => device.type === 'focuser')!.id
	const wheelId = list.find((device) => device.type === 'wheel')!.id
	const wheel = manager.devices.device(client, 'wheel', wheelId)!
	const hardwareId = manager.devices.mount(client, mountId)!.hardwareId

	// The driver of this mount reports its pier side, unlike the simulator client, whose side is simulated.
	const mount: Mount = { ...structuredClone(DEFAULT_MOUNT), id: mountId, name: 'GEM', hardwareId, connected: true, mountType: 'EQ_GEM', canGoTo: true, hasPierSide: true, pierSide: 'WEST', tracking: true, client: { type: 'INDI', id: 'indi' }, equatorialCoordinate: { ...POSITION }, ...mountPatch }
	const guideOutput: GuideOutput = { ...structuredClone(DEFAULT_GUIDE_OUTPUT), id: 'st4', name: 'ST4', hardwareId: 'st4-hardware', connected: true, client: { type: 'INDI', id: 'indi' } }
	const device = manager.devices.device.bind(manager.devices)
	spyOn(manager.devices, 'device').mockImplementation(((owner: Client, type: string, deviceId: string) => (type === 'mount' && deviceId === mountId ? mount : type === 'guideOutput' && deviceId === 'st4' ? guideOutput : device(owner, type as 'camera', deviceId))) as typeof device)

	const calls: string[] = []
	let monitor: MeridianFlipMonitor | undefined = openWindow(id, mountId)
	let flip: MountFlipExecution | OperationResult<never> | Error = moved()
	// What the flip motion waits for before it ends with flip.
	let flipGate: Promise<void> = Promise.resolve()
	// Whether the mount tracks after the flip, and what switching it on answers.
	let trackingAfterFlip = true
	let tracking: OperationResult<void> = successfulOperationResult(undefined)
	const camera: OperationDevice = { connectionId: id, deviceId: cameraId }
	const guide: OperationDevice = { connectionId: id, deviceId: 'st4' }

	// A running loop capture of the main camera, paused by the Executor.
	let captureRunning = true
	// What taking the camera back to resume the capture answers.
	let captureResume: 'resumed' | 'busy' = 'resumed'
	let suspendGate: Promise<void> = Promise.resolve()
	const captureSession = { sessionId: 'capture', connectionId: id, deviceId: cameraId, request: { exposureTime: 60, delay: 0 } } as unknown as CaptureSession

	// Whether Nebulosa turns the dome with the mount, and what waiting for it answers.
	let domeFollowing = false
	let domeWait: FailedOperationResult | undefined
	const domeId = list.find((device) => device.type === 'dome')!.id
	const dome: OperationDevice = { connectionId: id, deviceId: domeId }

	// Guiding through the setup's guide output.
	let guiding: GuidingSessionSummary['state'] | undefined = 'guiding'
	let restoration: GuidingRestoration = 'restored'

	// Plate solutions Target Centering finds: the field turns by half a turn with the flip.
	let flipped = false
	let solutionsFound = true
	// Whether a recentering session blocks, its mount not confirmed stopped.
	let recenterBlocks = false
	const centered: { mode: string; invocation?: ToolInvocation; wheelReserved: boolean }[] = []

	const services: MeridianFlipExecutorServices = {
		monitor: { monitor: () => monitor },
		mounts: {
			admitMeridianFlip: (_, __, request, invocation): MountMeridianFlipAdmission => {
				calls.push(`flip:${request.strategy}:${invocation && operations.reserves(mount, invocation) ? 'reserved' : 'unreserved'}`)
				const record = { operationId: 'flip', kind: 'mount.flip', devices: [], state: 'running', startedAt: Date.now() } as const
				flipped = true
				mount.tracking = trackingAfterFlip
				const result = flipGate.then(() => (flip instanceof Error ? Promise.reject(flip) : 'ok' in flip ? flip : successfulOperationResult(flip)))
				return { ok: true, admission: { record, finished: Promise.resolve({ ...record, state: 'succeeded' }), repeated: false }, result }
			},
			startTracking: (_, invocation) => {
				calls.push(`tracking:${operations.reserves(mount, invocation) ? 'reserved' : 'unreserved'}`)
				if (tracking.ok) mount.tracking = true
				return Promise.resolve(tracking)
			},
		},
		captures: {
			snapshot: () => ({ sessions: captureRunning ? [captureSession] : [], frames: [] }),
			suspendForMotion: async (_, requester, signal): Promise<CaptureSuspensionAdmission> => {
				calls.push('capture:suspend')
				const aborted = Promise.withResolvers<void>()
				signal.addEventListener('abort', () => aborted.resolve(), { once: true })
				await Promise.race([suspendGate, aborted.promise])
				if (signal.aborted) return { status: 'withdrawn' }
				expect(requester.reservation.ownerId).toBeDefined()
				return {
					status: 'suspended',
					handle: {
						sessionId: 'capture',
						generation: 3,
						ended: new Promise(() => {}),
						reclaim: () => (calls.push('capture:reclaim'), 'reclaimed'),
						resume: () => (calls.push('capture:resume'), captureResume),
						release: () => (calls.push('capture:release'), 'released'),
					},
				}
			},
		},
		guiding: {
			runsOn: () => (guiding ? [{ sessionId: 'guiding', cameraName: 'Guide Camera', state: guiding } as GuidingSessionSummary] : []),
			hold: () => {
				calls.push('guiding:hold')
				return { [Symbol.dispose]: () => calls.push('guiding:unhold') }
			},
			suspendForMotion: (sessionId, options) => {
				calls.push(`guiding:suspend:${options?.reservation ? 'reservation' : 'none'}`)
				return Promise.resolve(successfulOperationResult({ sessionId, commandId: 'stop', settle: { pixels: 1.5, time: 10, timeout: 60 } }))
			},
			restoreAfterMotion: () => {
				calls.push('guiding:restore')
				return Promise.resolve(restoration)
			},
		},
		targetCentering: {
			admit: (_, __, request: TargetCenteringRequest, invocation) => {
				calls.push(`center:${request.mode}`)
				centered.push({ mode: request.mode, invocation, wheelReserved: invocation !== undefined && operations.reserves(wheel, invocation) })
				const orientation = flipped ? deg(190) : deg(10)
				const blocked = recenterBlocks && request.mode === 'center'
				const summary = { sessionId: `center-${centered.length}`, state: blocked ? 'blocked' : 'completed', attempts: solutionsFound ? [{ attempt: 1, outcome: 'solved' }] : [], positionVerified: solutionsFound && !blocked, readyForImaging: solutionsFound && !blocked } as unknown as TargetCenteringSessionSummary
				solutions.set(summary.sessionId, { orientation, parity: 'NORMAL' })
				return Promise.resolve({ ok: true, sessionId: summary.sessionId, operationId: 'center', repeated: false, ended: blocked ? Promise.withResolvers<TargetCenteringSessionSummary>().promise : Promise.resolve(summary), settled: Promise.resolve(summary) })
			},
			interrupt: () => true,
			solutionsOf: (sessionId) => {
				const solution = solutions.get(sessionId)
				return solution && solutionsFound ? (new Map([[1, solution]]) as never) : undefined
			},
		},
		autoFocus: {
			admit: (_, __, request, invocation) => {
				calls.push(`autofocus:${invocation ? 'reserved' : 'manual'}`)
				return { ok: true, sessionId: 'focus', operationId: 'focus', repeated: false, ended: Promise.resolve({ state: 'completed' } as AutoFocusSessionSummary) }
			},
			interrupt: () => Promise.resolve(true),
		},
		domeSlaving: {
			ready: () => (domeFollowing ? false : undefined),
			waitReady: () => {
				calls.push('dome:wait')
				return Promise.resolve(domeWait)
			},
		},
	}

	const solutions = new Map<string, { readonly orientation: number; readonly parity: 'NORMAL' }>()
	const events: MeridianFlipExecutorEvent[] = []
	const executor = new MeridianFlipExecutor(
		manager.devices,
		(connectionId) => manager.client(connectionId),
		operations,
		services,
		(event) => events.push(event),
	)
	disposables.push(executor)

	const policy = (patch: Partial<MeridianFlipExecutorPolicy> = {}): MeridianFlipExecutorPolicy => ({ ...DEFAULT_MERIDIAN_FLIP_EXECUTOR_POLICY, mountSettleSeconds: 0, ...patch })
	const request = (patch: Partial<MeridianFlipExecutionRequest> = {}, policyPatch: Partial<MeridianFlipExecutorPolicy> = {}): MeridianFlipExecutionRequest => ({
		token: Bun.randomUUIDv7(),
		setup: { camera, guideOutput: guide, focuser: { connectionId: id, deviceId: focuserId } },
		policy: policy(policyPatch),
		centering: {} as never,
		autoFocus: {} as never,
		...patch,
	})
	const execute = (mode: 'now' | 'whenEligible', body: MeridianFlipExecutionRequest = request()) => executor.execute(id, mountId, { ...body, mode })
	const ended = async (response: Response) => {
		const { sessionId } = (await response.json()) as MeridianFlipExecution
		return await executor.ended(sessionId)!
	}

	return {
		id,
		mountId,
		mount,
		operations,
		executor,
		events,
		calls,
		centered,
		request,
		execute,
		ended,
		setMonitor: (value: MeridianFlipMonitor | undefined) => (monitor = value),
		setFlip: (value: MountFlipExecution | OperationResult<never> | Error) => (flip = value),
		setFlipGate: (value: Promise<void>) => {
			flipGate = value
		},
		setTrackingAfterFlip: (value: boolean) => (trackingAfterFlip = value),
		setTracking: (value: OperationResult<void>) => (tracking = value),
		setCaptureResume: (value: 'resumed' | 'busy') => (captureResume = value),
		setGuiding: (value: GuidingSessionSummary['state'] | undefined) => (guiding = value),
		setRestoration: (value: GuidingRestoration) => (restoration = value),
		setCaptureRunning: (value: boolean) => (captureRunning = value),
		setCaptureFrameType: (frameType: CaptureSession['request']['frameType']) => Object.assign(captureSession.request, { frameType }),
		setSuspendGate: (value: Promise<void>) => {
			suspendGate = value
		},
		setSolutionsFound: (value: boolean) => (solutionsFound = value),
		setRecenterBlocks: (value: boolean) => (recenterBlocks = value),
		setDomeFollowing: (value: boolean) => (domeFollowing = value),
		setDomeWait: (value: FailedOperationResult | undefined) => (domeWait = value),
		dome,
		camera,
		guide,
		focuserId,
		wheelId,
		devices: { camera: manager.devices.device(client, 'camera', cameraId)!, guideOutput, focuser: manager.devices.device(client, 'focuser', focuserId)! },
	}
}

test('a verified flip pauses the capture, suspends guiding into the reservation, recenters, restores guiding, and resumes the capture', async () => {
	const context = await setup()
	const response = context.execute('now')
	expect(response.status).toBe(202)
	const execution = await context.ended(response)

	expect(execution).toMatchObject({ state: 'completed', strategy: 'forcedGoto', verificationMode: 'driverPierSide', captureSessionId: 'capture', target: { source: 'derivedFromMount' } })
	expect(execution.outcome).toMatchObject({ verification: 'verified', pierSideBefore: 'WEST', pierSideAfter: 'EAST', recentering: 'completed', autofocus: 'skipped', guidingRestoration: 'restored', captureRestoration: 'resumed', readyForImaging: 'ready' })
	expect(context.calls).toEqual(['capture:suspend', 'guiding:hold', 'guiding:suspend:reservation', 'flip:forcedGoto:reserved', 'center:center', 'capture:reclaim', 'guiding:restore', 'guiding:unhold', 'capture:resume'])
	// The recentering ran under the reservation, which is released at the end.
	expect(context.centered[0].invocation?.reservation.ownerId).toBe(execution.sessionId)
	expect(context.operations.arbiter.reservationOwnerOf(resourceKey(context.mount))).toBeUndefined()
	expect(context.events.at(-1)).toMatchObject({ type: 'meridianFlipExecutor:updated', execution: { state: 'completed' } })
})

test('Auto Focus runs after the recentering under the same reservation when asked for', async () => {
	const context = await setup()
	const execution = await context.ended(context.execute('now', context.request({}, { autofocusAfterFlip: true })))

	expect(execution.outcome).toMatchObject({ autofocus: 'completed', readyForImaging: 'ready' })
	expect(context.calls).toContain('autofocus:reserved')
	expect(context.calls.indexOf('autofocus:reserved')).toBeGreaterThan(context.calls.indexOf('center:center'))
})

test('the wheel Target Centering solves through joins the reservation, and only when a centering runs', async () => {
	const context = await setup()
	const solveFilter = { wheel: { connectionId: context.id, deviceId: context.wheelId }, slot: 0 }
	await context.ended(context.execute('now', context.request({ centering: { solveFilter } as never })))
	expect(context.centered.map(({ mode, wheelReserved }) => `${mode}:${wheelReserved}`)).toEqual(['center:true'])

	const unfiltered = await setup()
	await unfiltered.ended(unfiltered.execute('now'))
	expect(unfiltered.centered.map(({ wheelReserved }) => wheelReserved)).toEqual([false])
})

test('Target Centering and Auto Focus are skipped after a flip that paused a capture of light-blocked frames', async () => {
	const context = await setup()
	context.setCaptureFrameType('DARK')
	const execution = await context.ended(context.execute('now', context.request({}, { autofocusAfterFlip: true })))

	expect(execution.outcome).toMatchObject({ recentering: 'skipped', autofocus: 'skipped', captureRestoration: 'resumed', readyForImaging: 'ready' })
	expect(execution.steps.find((step) => step.step === 'recentering')).toMatchObject({ outcome: 'skipped' })
	expect(execution.steps.find((step) => step.step === 'autofocusing')).toMatchObject({ outcome: 'skipped' })
	expect(context.calls.filter((call) => call.startsWith('center:') || call === 'autofocus:reserved')).toEqual([])
})

test('a flip that would be inferred from plate solutions refuses to move while it pauses a capture of light-blocked frames', async () => {
	const context = await setup({ hasPierSide: false, pierSide: 'NEITHER' })
	context.setCaptureFrameType('BIAS')
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'failed', code: 'notEligible', verificationMode: 'inference' })
	expect(execution.outcome).toMatchObject({ flipCommandCompleted: false, captureRestoration: 'resumed' })
	expect(context.calls.filter((call) => call.startsWith('center:') || call.startsWith('flip:'))).toEqual([])
})

test('a flip without movement or side change is never retried and leaves the capture paused', async () => {
	const context = await setup()
	context.setFlip(moved({ outcome: 'noFlipEvidence', movementObserved: false, pierSideChanged: false, final: { ...POSITION, pierSide: 'WEST' } }))
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'failed', code: 'noFlipEvidence' })
	expect(execution.outcome).toMatchObject({ verification: 'unverified', captureRestoration: 'leftSuspended', recentering: 'skipped', readyForImaging: 'notReady' })
	expect(context.calls.filter((call) => call.startsWith('flip:'))).toHaveLength(1)
	expect(context.calls).not.toContain('center:center')
	expect(context.calls).not.toContain('guiding:restore')
	expect(context.calls).toContain('capture:release')
})

test('a flip that left the mount not tracking has it track again before imaging goes on', async () => {
	const context = await setup()
	context.setTrackingAfterFlip(false)
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'completed' })
	expect(context.calls).toContain('tracking:reserved')
	expect(context.calls).toContain('capture:resume')
})

test('a flip after which the mount cannot track again keeps imaging paused', async () => {
	const context = await setup()
	context.setTrackingAfterFlip(false)
	context.setTracking(failedOperationResult('timeout', 'the mount did not report tracking'))
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'failed', code: 'notReady' })
	expect(context.calls).not.toContain('capture:resume')
})

test('a capture whose camera cannot be taken back is left paused to the operator', async () => {
	const context = await setup()
	context.setCaptureResume('busy')
	const execution = await context.ended(context.execute('now'))

	expect(execution.outcome).toMatchObject({ captureRestoration: 'leftSuspended' })
	expect(context.calls.slice(-2)).toEqual(['capture:resume', 'capture:release'])
})

test('a flip whose command threw fails without resuming anything, never completed', async () => {
	const context = await setup()
	context.setFlip(new Error('the driver went away'))
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ code: 'unknownResult' })
	expect(['failed', 'blocked']).toContain(execution.state)
	expect(execution.outcome).toMatchObject({ readyForImaging: 'notReady', captureRestoration: 'leftSuspended' })
	expect(context.calls).not.toContain('capture:resume')
})

test('a flip with an unknown outcome blocks or fails, without retrying or resuming', async () => {
	const context = await setup()
	context.setFlip(failedOperationResult('timeout', 'the mount did not stop'))
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ code: 'unknownResult' })
	expect(['failed', 'blocked']).toContain(execution.state)
	expect(execution.outcome).toMatchObject({ verification: 'unverified', flipCommandCompleted: false, captureRestoration: 'leftSuspended' })
})

test('a mount without a usable pier side is inferred from plate solutions around the flip', async () => {
	const context = await setup({ hasPierSide: false, pierSide: 'NEITHER' })
	context.setFlip(moved({ pierSideProvenance: 'unavailable', pierSideChanged: false, initial: { ...POSITION, pierSide: 'NEITHER' }, final: { ...POSITION, pierSide: 'NEITHER' } }))

	const strict = await context.ended(context.execute('now'))
	expect(strict).toMatchObject({ state: 'failed', code: 'notReady', verificationMode: 'inference' })
	expect(strict.outcome).toMatchObject({ verification: 'inferred', wcs: { status: 'consistent', parityKept: true }, captureRestoration: 'leftSuspended', recentering: 'skipped' })
	expect(context.calls.filter((call) => call.startsWith('center:'))).toEqual(['center:verifyOnly', 'center:verifyOnly'])
})

test('an inferred flip lets imaging go on only when the policy accepts it', async () => {
	const context = await setup({ hasPierSide: false, pierSide: 'NEITHER' })
	context.setFlip(moved({ pierSideProvenance: 'unavailable', pierSideChanged: false }))

	const accepted = await context.ended(context.execute('now', context.request({}, { allowInferredAutoResume: true })))
	expect(accepted).toMatchObject({ state: 'completed' })
	expect(accepted.outcome).toMatchObject({ verification: 'inferred', recentering: 'completed', captureRestoration: 'resumed' })
})

test('missing plate solutions leave an inferred flip unverified', async () => {
	const context = await setup({ hasPierSide: false, pierSide: 'NEITHER' })
	context.setFlip(moved({ pierSideProvenance: 'unavailable', pierSideChanged: false }))
	context.setSolutionsFound(false)

	const execution = await context.ended(context.execute('now', context.request({}, { allowInferredAutoResume: true })))
	expect(execution).toMatchObject({ state: 'failed', code: 'noFlipEvidence' })
	expect(execution.outcome).toMatchObject({ verification: 'unverified', wcs: { status: 'missing' } })
})

test('a flip is refused before the window when asked now, scheduled when eligible, and never repeated for its passage', async () => {
	const context = await setup()
	context.setMonitor(openWindow(context.id, context.mountId, { mechanical: 'notDue' }, { phase: 'approaching', windowOpensAt: Date.now() + 60000 }))

	const now = context.execute('now')
	expect(now.status).toBe(409)
	expect(await now.json()).toMatchObject({ code: 'notDue' })

	const scheduled = context.execute('whenEligible')
	expect(scheduled.status).toBe(202)
	expect(context.executor.snapshot().arms).toHaveLength(1)
	expect(context.execute('whenEligible').status).toBe(409)

	context.setMonitor(openWindow(context.id, context.mountId))
	context.executor.consume({ type: 'meridianFlip:updated', epoch: 'epoch', revision: 2, key: { connectionId: context.id, deviceId: context.mountId } })
	expect(context.executor.snapshot().arms).toHaveLength(0)
	const running = context.executor.snapshot().executions[0]
	expect(running).toMatchObject({ trigger: 'scheduled' })
	expect(await context.executor.ended(running.sessionId)).toMatchObject({ state: 'completed' })

	const again = context.execute('now')
	expect(again.status).toBe(409)
	expect(await again.json()).toMatchObject({ code: 'alreadyServiced' })
})

test('a flip armed while the mount slews flips the target it settles on', async () => {
	const context = await setup()
	context.setMonitor(openWindow(context.id, context.mountId, { availability: 'repositioning', contextId: 'previous' }))
	expect(context.execute('whenEligible').status).toBe(202)
	expect(context.executor.snapshot().arms[0]).toMatchObject({ decision: { decision: 'wait', code: 'notTracking' } })

	Object.assign(context.mount, { equatorialCoordinate: { rightAscension: hour(6), declination: deg(40) } })
	context.setMonitor(openWindow(context.id, context.mountId))
	context.executor.consume({ type: 'meridianFlip:updated', epoch: 'epoch', revision: 2, key: { connectionId: context.id, deviceId: context.mountId } })

	const running = context.executor.snapshot().executions[0]
	expect(running).toMatchObject({ trigger: 'scheduled', contextId: 'context', target: { source: 'derivedFromMount' } })
	expect(running.target.declination).toBeCloseTo(deg(40), 1)
	expect(await context.executor.ended(running.sessionId)).toMatchObject({ state: 'completed' })
})

test('a mount without a usable pier side is scheduled to be inferred, and disarming commands nothing', async () => {
	const context = await setup({ client: { type: 'SIMULATOR', id: 'simulator' } })

	context.setMonitor(openWindow(context.id, context.mountId, { mechanical: 'notDue' }, { phase: 'before', windowOpensAt: Date.now() + 3600000 }))
	expect(context.execute('whenEligible').status).toBe(202)
	expect(context.executor.snapshot().arms[0]).toMatchObject({ decision: { decision: 'wait', code: 'notDue' } })
	expect(context.executor.disarm(context.id, context.mountId).status).toBe(204)
	expect(context.executor.snapshot().arms).toEqual([])
	expect(context.calls).toEqual([])
})

test('a mount already on its post-meridian side, or a setup without what the policy needs, is refused', async () => {
	const context = await setup()
	context.setMonitor(openWindow(context.id, context.mountId, { mechanical: 'alreadyOnExpectedSide' }))
	expect(await context.execute('now').json()).toMatchObject({ code: 'alreadyFlipped' })

	context.setMonitor(openWindow(context.id, context.mountId))
	const noCamera = context.execute('now', context.request({ setup: {} }))
	expect(noCamera.status).toBe(422)
	expect(await noCamera.json()).toMatchObject({ code: 'missingCamera' })
	expect(await context.execute('now', context.request({ setup: { camera: { connectionId: context.id, deviceId: 'unknown' } } })).json()).toMatchObject({ code: 'notFound' })
})

test('cancelling while the capture finishes its frame commands nothing and resumes nothing', async () => {
	const context = await setup()
	context.setSuspendGate(Promise.withResolvers<void>().promise)
	const response = context.execute('now')
	const { sessionId } = (await response.clone().json()) as MeridianFlipExecution
	await waitUntil(() => context.calls.includes('capture:suspend'))

	expect(context.executor.cancel(sessionId).status).toBe(202)
	const execution = await context.executor.ended(sessionId)!
	expect(execution).toMatchObject({ state: 'cancelled', code: 'cancelled' })
	expect(context.calls.some((call) => call.startsWith('flip:'))).toBeFalse()
	expect(context.calls).not.toContain('guiding:suspend:reservation')
})

test('guiding that is calibrating refuses the flip before the mount moves, and the capture goes on', async () => {
	const context = await setup()
	context.setGuiding('calibrating')
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'failed', code: 'guidingActive' })
	expect(context.calls.some((call) => call.startsWith('flip:'))).toBeFalse()
	expect(context.calls).toContain('capture:resume')
})

test('a scheduled flip is decided again after the frame boundary, refusing a window that closed while waiting', async () => {
	const context = await setup()
	const gate = Promise.withResolvers<void>()
	context.setSuspendGate(gate.promise)
	expect(context.execute('whenEligible').status).toBe(202)
	await waitUntil(() => context.calls.includes('capture:suspend'))
	const running = context.executor.snapshot().executions[0]
	expect(running).toMatchObject({ trigger: 'scheduled' })

	// The frame took longer than the window lasted: the same passage is now past its deadline.
	context.setMonitor(openWindow(context.id, context.mountId, {}, { phase: 'pastDeadline' }))
	gate.resolve()
	const execution = await context.executor.ended(running.sessionId)!

	expect(execution).toMatchObject({ state: 'failed', code: 'unsafeWindow' })
	expect(context.calls.some((call) => call.startsWith('flip:'))).toBeFalse()
	expect(context.calls).toContain('capture:resume')
})

test('a flip that failed before the mount moved leaves the capture paused when the mount stopped tracking meanwhile', async () => {
	const context = await setup()
	const gate = Promise.withResolvers<void>()
	context.setSuspendGate(gate.promise)
	expect(context.execute('whenEligible').status).toBe(202)
	await waitUntil(() => context.calls.includes('capture:suspend'))
	const running = context.executor.snapshot().executions[0]

	// The frame overran the window, and the Mount Limits stopped the tracking at the limit past the meridian meanwhile.
	context.mount.tracking = false
	context.setMonitor(openWindow(context.id, context.mountId, {}, { phase: 'pastDeadline' }))
	gate.resolve()
	const execution = await context.executor.ended(running.sessionId)!

	expect(execution).toMatchObject({ state: 'failed', code: 'unsafeWindow' })
	expect(context.calls.some((call) => call.startsWith('flip:'))).toBeFalse()
	expect(context.calls).not.toContain('capture:resume')
	expect(context.calls).toContain('capture:release')
})

test('a flip that ended before the mount moved leaves its passage to a retry', async () => {
	const context = await setup()
	context.setGuiding('calibrating')
	expect(await context.ended(context.execute('now'))).toMatchObject({ state: 'failed', code: 'guidingActive' })

	context.setGuiding('guiding')
	expect(await context.ended(context.execute('now'))).toMatchObject({ state: 'completed' })
	expect(context.calls.filter((call) => call.startsWith('flip:'))).toHaveLength(1)
})

test('a recentering that blocks ends the execution blocked instead of waiting for its dismissal', async () => {
	const context = await setup()
	context.setRecenterBlocks(true)
	const execution = await context.ended(context.execute('now', context.request({}, { recenterAfterFlip: true })))

	expect(execution).toMatchObject({ state: 'blocked', code: 'unknownResult' })
	expect(context.executor.snapshot().executions[0].endedAt).toBeDefined()
})

test('guiding that cannot be restored leaves the capture paused', async () => {
	const context = await setup()
	context.setRestoration('failed')
	const execution = await context.ended(context.execute('now'))

	expect(execution).toMatchObject({ state: 'failed', code: 'notReady' })
	expect(execution.outcome).toMatchObject({ verification: 'verified', guidingRestoration: 'failed', captureRestoration: 'leftSuspended' })
})

test('a repeated token answers the first response without flipping again', async () => {
	const context = await setup()
	const body = context.request()
	const first = context.execute('now', body)
	await context.ended(first.clone())
	const second = context.execute('now', body)

	expect(second.status).toBe(first.status)
	expect(context.calls.filter((call) => call.startsWith('flip:'))).toHaveLength(1)
})

test('a flip waits for a dome that follows the mount before it measures, and never for one that follows nothing', async () => {
	const unfollowed = await setup()
	const withDome = (context: typeof unfollowed) => context.request({ setup: { camera: context.camera, guideOutput: context.guide, focuser: { connectionId: context.id, deviceId: context.focuserId }, dome: context.dome } })
	const skipped = await unfollowed.ended(unfollowed.execute('now', withDome(unfollowed)))
	expect(skipped.state).toBe('completed')
	expect(skipped.steps.some((step) => step.step === 'waitingForDome')).toBeFalse()
	expect(unfollowed.calls).not.toContain('dome:wait')

	const context = await setup()
	context.setDomeFollowing(true)
	const waited = await context.ended(context.execute('now', withDome(context)))
	expect(waited.state).toBe('completed')
	expect(waited.steps.find((step) => step.step === 'waitingForDome')).toMatchObject({ outcome: 'done' })
	expect(context.calls.indexOf('dome:wait')).toBeGreaterThan(context.calls.indexOf('flip:forcedGoto:reserved'))
	expect(context.calls.indexOf('dome:wait')).toBeLessThan(context.calls.indexOf('center:center'))
})

test('a dome that never reaches the slit fails the flip before it measures, and leaves the capture paused', async () => {
	const context = await setup()
	context.setDomeFollowing(true)
	context.setDomeWait({ ok: false, reason: 'timeout', error: 'Dome Simulator did not reach the telescope in 180 s' })
	const failed = await context.ended(context.execute('now', context.request({ setup: { camera: context.camera, guideOutput: context.guide, focuser: { connectionId: context.id, deviceId: context.focuserId }, dome: context.dome } })))
	expect(failed).toMatchObject({ state: 'failed', error: 'Dome Simulator did not reach the telescope in 180 s' })
	expect(failed.steps.find((step) => step.step === 'waitingForDome')).toMatchObject({ outcome: 'failed' })
	expect(context.calls.filter((call) => call.startsWith('center:'))).toEqual([])
	expect(failed.outcome).toMatchObject({ captureRestoration: 'leftSuspended', readyForImaging: 'notReady' })
	expect(context.calls).not.toContain('capture:resume')
})

test('a revocation of the reservation while the mount settles cancels the execution, never ready for imaging', async () => {
	const context = await setup()
	const response = context.execute('now', context.request({}, { mountSettleSeconds: 30 }))
	const { sessionId } = (await response.clone().json()) as MeridianFlipExecution
	await waitUntil(() => context.events.some((event) => event.type === 'meridianFlipExecutor:updated' && event.execution.steps.some((step) => step.step === 'settling')))

	await context.operations.revoke(context.mount)
	const execution = await context.executor.ended(sessionId)!
	expect(execution).toMatchObject({ state: 'cancelled', code: 'cancelled' })
	expect(execution.outcome).toMatchObject({ readyForImaging: 'notReady' })
	expect(context.calls).not.toContain('center:center')
	expect(context.calls).not.toContain('capture:resume')
})

// Reserves the setup of a run: the mount, the main camera, the guide output, and, unless left out, the focuser.
function runReservation(context: Awaited<ReturnType<typeof setup>>, focuser = true) {
	const devices = [context.mount, context.devices.camera, context.devices.guideOutput, ...(focuser ? [context.devices.focuser] : [])]
	const reserved = context.operations.arbiter.reserve(
		{ id: 'run', kind: 'sequencer.run' },
		devices.map((device) => ({ key: resourceKey(device), device })),
	)
	if (!reserved.ok) throw new Error('not reserved')
	disposables.push({ [Symbol.dispose]: () => reserved.reservation.release() })
	return { devices, invocation: { reservation: reserved.reservation } satisfies ToolInvocation }
}

test('a flip admitted under the reservation of a run flips, restores guiding, and leaves every device in that reservation', async () => {
	const context = await setup()
	context.setCaptureRunning(false)
	const { devices, invocation } = runReservation(context)

	const admitted = context.executor.admit(context.id, context.mountId, context.request(), invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	const execution = await admitted.ended

	expect(execution).toMatchObject({ state: 'completed', trigger: 'run' })
	expect(execution.outcome).toMatchObject({ verification: 'verified', recentering: 'completed', guidingRestoration: 'restored', captureRestoration: 'notNeeded', readyForImaging: 'ready' })
	expect(context.calls).toEqual(['guiding:hold', 'guiding:suspend:reservation', 'flip:forcedGoto:reserved', 'center:center', 'guiding:restore', 'guiding:unhold'])
	expect(context.centered[0].invocation?.reservation).toBe(invocation.reservation)
	for (const device of devices) expect(context.operations.reserves(device, invocation)).toBeTrue()
	expect(invocation.reservation.extend([]).ok).toBeTrue()
})

test('a flip under the reservation of a run is refused while a capture runs, and before the window', async () => {
	const context = await setup()
	const { invocation } = runReservation(context)

	expect(context.executor.admit(context.id, context.mountId, context.request(), invocation)).toMatchObject({ ok: false, status: 409, code: 'unsupported' })
	context.setCaptureRunning(false)

	const now = Date.now()
	context.setMonitor(openWindow(context.id, context.mountId, {}, { phase: 'approaching', windowOpensAt: now + 600000, windowClosesAt: now + 1200000, transitAt: now + 300000 }))
	expect(context.executor.admit(context.id, context.mountId, context.request(), invocation)).toMatchObject({ ok: false, status: 409, code: 'notDue' })
	expect(context.calls).toEqual([])
})

test('a flip under the reservation of a run fails before the mount moves when the reservation lacks a device of its setup', async () => {
	const context = await setup()
	context.setCaptureRunning(false)
	const { invocation } = runReservation(context, false)
	const admitted = context.executor.admit(context.id, context.mountId, context.request(), invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	expect(await admitted.ended).toMatchObject({ state: 'failed', code: 'busy' })
	expect(context.calls.some((call) => call.startsWith('flip:'))).toBeFalse()
	expect(invocation.reservation.extend([]).ok).toBeTrue()
})

test('cancelling a flip under the reservation of a run while the mount flips cancels the flip motion, not the reservation', async () => {
	const context = await setup()
	context.setCaptureRunning(false)
	const { invocation } = runReservation(context)
	const gate = Promise.withResolvers<void>()
	context.setFlipGate(gate.promise)
	// The coordinator cancels the motion, which then ends aborted.
	const cancel = spyOn(context.operations.coordinator, 'cancel').mockImplementation(() => {
		context.setFlip(failedOperationResult('aborted', 'The flip was cancelled'))
		gate.resolve()
		return Promise.resolve()
	})

	const admitted = context.executor.admit(context.id, context.mountId, context.request(), invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => context.calls.includes('flip:forcedGoto:reserved'))

	expect(context.executor.cancel(admitted.sessionId).status).toBe(202)
	expect(cancel).toHaveBeenCalledWith('flip')
	expect(await admitted.ended).toMatchObject({ state: 'cancelled' })
	expect(invocation.reservation.extend([]).ok).toBeTrue()
})

test('a revocation of the reservation of a run cancels its flip and tells the run too', async () => {
	const context = await setup()
	context.setCaptureRunning(false)
	const { invocation } = runReservation(context)
	let told = 0
	const unwatch = context.operations.whenRevoked(invocation.reservation, () => told++)

	const admitted = context.executor.admit(context.id, context.mountId, context.request({}, { mountSettleSeconds: 30 }), invocation)
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => context.events.some((event) => event.type === 'meridianFlipExecutor:updated' && event.execution.steps.some((step) => step.step === 'settling')))

	await context.operations.revoke(context.mount)
	expect(await admitted.ended).toMatchObject({ state: 'cancelled', code: 'cancelled' })
	unwatch()
	expect(told).toBe(1)
})
