import { afterEach, expect, spyOn, test } from 'bun:test'
import { type Client, DEFAULT_MOUNT, type Mount } from 'nebulosa/src/devices/indi/device'
import { type OperationContext, type OperationResult, successfulOperationResult } from 'nebulosa/src/devices/orchestration/operation'
import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { AstroWeatherNights } from './astroweather.night'
import type { CaptureSession, CaptureStartRequest } from './captures'
import type { CommandAdmission } from './commands'
import { ConnectionManager } from './connection'
import { AppDatabase } from './database'
import { OperationRegistry, type ToolInvocation } from './operations'
import type { ProfileEquipmentRole, ProfileRoleResolution } from './profilesetup'
import { type SequencerEvent, SequencerService, type SequencerSources } from './sequencer'
import { samplePlan, sampleBlock, sampleTarget } from './sequencer.fixture'
import type { SequencerPlan } from './sequencer.plan'
import type { SequencerRunServices } from './sequencer.runner'
import { SequencerPlanStore, SequencerRunStore } from './sequencer.store'
import type { SequencerStartRequest } from './sequencer.validation'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 10000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(5)
	}
}

const nights = new AstroWeatherNights()

// A plan of one target imaged all night, without arrival steps and without filters, wanting count frames of 1 s.
function nightPlan(id: string, count: number, patch: Partial<SequencerPlan> = {}): SequencerPlan {
	return samplePlan({ id, name: `Plan ${id}`, targets: [sampleTarget({ window: { horizon: false }, onArrival: { center: false, startGuiding: false, autoFocus: false }, blocks: [sampleBlock({ filter: undefined, exposure: 1, count })] })], ...patch })
}

// The simulator with its main and guide cameras and its mount connected, a second mount of a second pier, and the
// Sequencer over fakes of the tools that record what they were asked, under which reservation.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const list = manager.devices.list(client)
	const idOf = (name: string) => list.find((device) => device.name === name)!.id
	const [cameraId, guideCameraId, mountId] = [idOf('Camera Simulator'), idOf('Guide Camera Simulator'), idOf('Mount Simulator')]
	for (const deviceId of [cameraId, guideCameraId, mountId]) manager.devices.switch(client, deviceId, true)
	const camera = manager.devices.camera(client, cameraId)!
	const guideCamera = manager.devices.camera(client, guideCameraId)!
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => [camera, guideCamera, mount].every((device) => device.connected && operations.available(device)) && camera.frame.width.max > 0)

	// A mount of the second pier, on the same connection.
	const pier: Mount = { ...structuredClone(DEFAULT_MOUNT), id: 'pier', name: 'Pier Mount', hardwareId: 'pier-hardware', connected: true, client: { type: 'INDI', id: 'indi' }, geographicCoordinate: { ...mount.geographicCoordinate } }
	// The site both mounts report, as the run observes from it.
	const site = { name: 'Site', latitude: toDeg(mount.geographicCoordinate.latitude), longitude: toDeg(mount.geographicCoordinate.longitude), elevation: 0, timeZone: 'UTC' }
	const device = manager.devices.device.bind(manager.devices)
	spyOn(manager.devices, 'device').mockImplementation(((owner: Client, type: string, deviceId: string) => (type === 'mount' && deviceId === 'pier' ? pier : device(owner, type as 'camera', deviceId))) as typeof device)

	const database = AppDatabase.memory()
	const plans = new SequencerPlanStore(database)
	const runs = new SequencerRunStore(database)
	const events: SequencerEvent[] = []
	const calls: { readonly kind: string; readonly token: string; readonly reserved: boolean }[] = []
	let sequence = 0
	// Whether a capture waits until it is cancelled, as one under a reservation that Safety revokes.
	let captureBlocks = false

	const reservedBy = (invocation: ToolInvocation | undefined, devices: readonly { readonly connectionId: string; readonly deviceId: string }[]) =>
		invocation !== undefined && devices.every((each) => operations.arbiter.reservationOwnerOf(resourceKey(manager.devices.device(client, 'camera', each.deviceId) ?? manager.devices.device(client, 'mount', each.deviceId)!)) === invocation.reservation.token.owner)

	const command =
		(kind: string) =>
		(connectionId: string, deviceId: string, request: { readonly token: string }, invocation?: ToolInvocation): CommandAdmission => {
			calls.push({ kind, token: request.token, reserved: reservedBy(invocation, [{ connectionId, deviceId }]) })
			const record = { operationId: request.token, kind: 'mount.park', devices: [], state: 'succeeded', startedAt: Date.now() } as const
			return { ok: true, admission: { record, finished: Promise.resolve(record), repeated: false } }
		}

	const unused = () => {
		throw new Error('not used')
	}

	const services: SequencerRunServices = {
		devices: manager.devices,
		client: (connectionId) => manager.client(connectionId),
		operations,
		captures: {
			admit: (connectionId, deviceId, request: CaptureStartRequest, options) => {
				calls.push({ kind: 'capture', token: request.token, reserved: reservedBy(options?.invocation, [{ connectionId, deviceId }]) })
				const sessionId = `capture-${++sequence}`
				// A saved frame of the registry, which the run links.
				database.db
					.query("INSERT INTO capture_frames (frame_id, sequence, connection_id, device_id, camera_name, origin, session_id, generation, time, frame_type, path) VALUES (?, ?, ?, ?, 'Camera', 'capture', ?, 1, ?, 'LIGHT', ?)")
					.run(`${sessionId}:1`, sequence, connectionId, deviceId, sessionId, Date.now(), `/${sessionId}.fit`)
				const session = { sessionId, connectionId, deviceId, saved: 1, captured: 1, phase: 'completed', request } as unknown as CaptureSession
				const handle = captureBlocks
					? operations.scope(options!.invocation).start('test.capture', [], ({ signal }: OperationContext) => {
							const { promise, resolve } = Promise.withResolvers<OperationResult<undefined>>()
							signal.addEventListener('abort', () => resolve(successfulOperationResult(undefined)))
							return promise
						})
					: undefined
				const ended = handle ? handle.result.then(() => ({ ...session, saved: 0, phase: 'aborted' as const })) : Promise.resolve(session)
				return { ok: true, sessionId, operationId: sessionId, repeated: false, started: Promise.resolve(successfulOperationResult(undefined)), ended }
			},
		},
		autoFocus: { admit: unused, interrupt: unused },
		targetCentering: { admit: unused, interrupt: unused },
		guiding: { admit: unused, admitStartGuiding: unused, admitStopGuiding: unused, summaryOf: () => undefined, clearTarget: unused, selectTarget: unused, rootOf: () => undefined },
		dithering: { prepare: unused },
		mounts: { admitGoTo: command('goto'), admitPark: command('park'), admitUnpark: command('unpark') },
		wheels: { admitMove: unused },
		focusers: { admitMoveTo: unused },
		covers: { admitOpen: unused, admitClose: unused },
		domes: { admitShutter: unused, admitPark: unused, admitUnpark: unused },
		domeSlaving: { admit: unused, disable: unused, rootOf: () => undefined },
		focusCompensation: { admit: unused, disable: unused },
		cooling: { admitCool: unused, admitWarm: unused },
		matchedFlats: { admit: unused, planFor: unused, interrupt: unused },
		flip: { admit: unused, decision: () => undefined, cancel: unused },
		monitor: { monitor: () => undefined },
		limits: { stoppedAt: () => undefined, pastMeridianSeconds: () => undefined },
	}

	const device_ = (deviceId: string) => ({ device: { connectionId: id, deviceId } })
	const roles = (patch: Partial<Record<ProfileEquipmentRole, ProfileRoleResolution>>) =>
		({ ...Object.fromEntries((['MAIN_CAMERA', 'GUIDE_CAMERA', 'MOUNT', 'FOCUSER', 'FILTER_WHEEL', 'ROTATOR', 'GUIDE_OUTPUT', 'DOME', 'COVER', 'FLAT_PANEL', 'WEATHER'] as const).map((role) => [role, { status: 'notSelected' }])), ...patch }) as Record<ProfileEquipmentRole, ProfileRoleResolution>
	// The first profile images with the main camera on the simulator's mount; the second with the guide camera on the pier.
	const profiles: Record<string, Record<ProfileEquipmentRole, ProfileRoleResolution>> = {
		a: roles({ MAIN_CAMERA: device_(cameraId), MOUNT: device_(mountId) }),
		b: roles({ MAIN_CAMERA: device_(guideCameraId), MOUNT: device_('pier') }),
		shared: roles({ MAIN_CAMERA: device_(guideCameraId), MOUNT: device_(mountId) }),
	}

	const sources: SequencerSources = {
		services,
		setup: (profileId) => profiles[profileId] && { profileId, roles: profiles[profileId] },
		night: (site, time) => nights.night({ observer: site, timeZone: site.timeZone, time }),
		safety: () => ({ arms: [], restoring: [] }),
		equipment: { resolvedEquipment: () => undefined, enclosureOf: () => undefined, domesCovering: () => [] },
		solverUsable: () => Promise.resolve(true),
		limits: { refusal: () => undefined },
	}

	const service = new SequencerService(plans, runs, (event) => events.push(event), sources)
	disposables.push(service)

	const save = (plan: SequencerPlan) => {
		const saved = plans.save(plan, 0, false)
		if (saved.status !== 'saved') throw new Error('not saved')
	}
	const request = (planId: string, profileId = 'a'): SequencerStartRequest => ({ token: Bun.randomUUIDv7(), planId, expectedRevision: 1, profileId, site, relations: {} })
	const start = async (planId: string, profileId = 'a') => {
		const response = await service.start(request(planId, profileId))
		return { status: response.status, body: (await response.json()) as { runId: string; code?: string; error?: string } }
	}
	const ended = async (runId: string) => {
		await service.run(runId)!.ended.promise
		return service.run(runId)!.snapshot()
	}

	return { id, manager, operations, plans, runs, events, calls, service, save, request, start, ended, camera, guideCamera, mount, pier, setCaptureBlocks: (value: boolean) => (captureBlocks = value) }
}

test('a run takes its frames under one reservation with deterministic tokens, links each frame with its progress, and releases everything at its end', async () => {
	const context = await setup()
	context.save(nightPlan('plan', 3, { end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false } }))
	const { status, body } = await context.start('plan')
	expect({ status, body }).toMatchObject({ status: 202 })

	// While it runs, the camera and the mount are reserved by the run.
	expect(context.operations.arbiter.reservationOwnerOf(resourceKey(context.camera))).toEqual({ id: body.runId, kind: 'sequencer.run' })
	const snapshot = await context.ended(body.runId)

	expect(snapshot).toMatchObject({ state: 'completed', summary: { frames: 3, targets: [{ outcome: 'completed', frames: 3 }] } })
	expect(context.calls.map((call) => call.kind)).toEqual(['goto', 'capture', 'capture', 'capture', 'park'])
	expect(context.calls.every((call) => call.reserved)).toBeTrue()
	expect(context.calls.map((call) => call.token)).toEqual([`${body.runId}:slew:1`, `${body.runId}:capture:block:2`, `${body.runId}:capture:block:3`, `${body.runId}:capture:block:4`, `${body.runId}:park:5`])
	expect(context.plans.progress('plan')).toMatchObject([{ blockId: 'block', acquired: 3, accepted: 3 }])
	expect(context.runs.frames(body.runId)).toEqual([1, 2, 3].map((n) => ({ frameId: `capture-${n}:1`, targetId: 'target', blockId: 'block' })))
	expect(context.runs.list(1)).toMatchObject([{ runId: body.runId, state: 'completed', summary: { frames: 3 } }])
	expect(context.events.filter((event) => event.type === 'sequencer:progress').map((event) => event.type === 'sequencer:progress' && event.progress[0].acquired)).toEqual([1, 2, 3])
	expect(context.events.filter((event) => event.type === 'sequencer:notice').map((event) => event.type === 'sequencer:notice' && event.notice)).toEqual(['started', 'completed'])
	expect(context.operations.arbiter.reservationOwnerOf(resourceKey(context.camera))).toBeUndefined()

	// A new run of the same plan skips what is done.
	const again = await context.start('plan')
	expect(again).toMatchObject({ status: 422, body: { code: 'invalidStart', error: 'No enabled target has a block left to take' } })
})

test('a Safety revocation ends the run without its end, keeping its progress', async () => {
	const context = await setup()
	context.save(nightPlan('plan', 3, { end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false } }))
	context.setCaptureBlocks(true)
	const { body } = await context.start('plan')
	await waitUntil(() => context.calls.length === 2)

	await context.operations.revoke(context.mount)
	const snapshot = await context.ended(body.runId)
	expect(snapshot).toMatchObject({ state: 'endedBySafety', reason: 'Safety shut the observatory down' })
	expect(context.calls.map((call) => call.kind)).toEqual(['goto', 'capture'])
	expect(context.runs.list(1)).toMatchObject([{ state: 'endedBySafety' }])
	expect(context.events.some((event) => event.type === 'sequencer:notice' && event.notice === 'endedBySafety')).toBeTrue()
})

test('a stop now without its end cancels the frame in flight and ends the run stopped', async () => {
	const context = await setup()
	context.save(nightPlan('plan', 3, { end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false } }))
	context.setCaptureBlocks(true)
	const { body } = await context.start('plan')
	await waitUntil(() => context.calls.length === 2)

	expect(context.service.stop(body.runId, { mode: 'now', runEnd: false }).status).toBe(202)
	expect(await context.ended(body.runId)).toMatchObject({ state: 'stopped', reason: 'Stopped by the operator' })
	expect(context.calls.map((call) => call.kind)).toEqual(['goto', 'capture'])
})

test('a stop after the step with its end runs the end', async () => {
	const context = await setup()
	context.save(nightPlan('plan', 3, { end: { park: true, closeCover: false, closeDome: false, matchedFlats: false, warm: false } }))
	context.setCaptureBlocks(true)
	const { body } = await context.start('plan')
	await waitUntil(() => context.calls.length === 2)

	context.service.stop(body.runId, { mode: 'afterStep', runEnd: true })
	context.setCaptureBlocks(false)
	await context.service.run(body.runId)!.stop('now', true)
	expect(await context.ended(body.runId)).toMatchObject({ state: 'stopped' })
	expect(context.calls.map((call) => call.kind)).toEqual(['goto', 'capture', 'park'])
})

test('two runs on disjoint setups go on side by side, apart, and a third is refused by plan, by device, and by shared roof', async () => {
	const context = await setup()
	context.save(nightPlan('a', 2))
	context.save(nightPlan('b', 2))
	context.save(nightPlan('c', 2))
	context.setCaptureBlocks(true)
	const first = await context.start('a', 'a')
	const second = await context.start('b', 'b')
	expect([first.status, second.status]).toEqual([202, 202])

	// The same plan twice, and a setup that shares the mount of the first run and the camera of the second.
	expect(await context.start('a', 'b')).toMatchObject({ status: 422, body: { code: 'invalidStart', error: 'The plan is running already' } })
	expect(await context.start('c', 'shared')).toMatchObject({ status: 409, body: { code: 'busy', holders: ['Sequencer: Plan a', 'Sequencer: Plan b'] } })
	// Nothing of the refused start stays reserved.
	expect(context.operations.arbiter.reservationOwnerOf(resourceKey(context.guideCamera))?.id).toBe(second.body.runId)
	expect(context.service.remove('a').status).toBe(409)

	context.setCaptureBlocks(false)
	context.service.stop(first.body.runId, { mode: 'now', runEnd: false })
	context.service.stop(second.body.runId, { mode: 'now', runEnd: false })
	await Promise.all([context.ended(first.body.runId), context.ended(second.body.runId)])
	const progress = context.events.filter((event) => event.type === 'sequencer:run').map((event) => event.type === 'sequencer:run' && event.run.planId)
	expect(new Set(progress)).toEqual(new Set(['a', 'b']))
	expect(context.runs.frames(first.body.runId).every((frame) => frame.targetId === 'target')).toBeTrue()
})

test('a run under a roll-off roof another run opens is refused, and so is one that would open a roof over the mount of another', async () => {
	const context = await setup()
	const opens = { start: { cool: false, unpark: false, openCover: false, openDome: true, domeSlaving: false, temperatureCompensation: false } }
	context.save(nightPlan('a', 2))
	context.save(nightPlan('b', 2, opens))
	const service = context.service as unknown as { sources: SequencerSources }
	// The roof covers both mounts; only the second plan opens it, through a dome only its profile has.
	Object.assign(service.sources.equipment, {
		resolvedEquipment: ({ deviceId }: { deviceId: string }) => (deviceId === 'pier' ? 'pier' : deviceId === context.mount.id ? 'mount' : deviceId === 'roof' ? 'roof' : undefined),
		enclosureOf: (id: string) => (id === 'roof' ? { kind: 'rollOffRoof', mounts: ['mount', 'pier'] } : undefined),
		domesCovering: (id: string) => (id === 'mount' || id === 'pier' ? ['roof'] : []),
	})
	const setupOf = service.sources.setup
	Object.assign(service.sources, { setup: (profileId: string) => (profileId === 'b' ? { ...setupOf('b')!, roles: { ...setupOf('b')!.roles, DOME: { device: { connectionId: context.id, deviceId: 'roof' } } } } : setupOf(profileId)) })

	context.setCaptureBlocks(true)
	const first = await context.start('a', 'a')
	expect(first.status).toBe(202)
	const refusal = await context.service.validate(context.request('b', 'b'))
	expect(((await refusal.json()) as { errors: { code: string }[] }).errors.map((issue) => issue.code)).toContain('enclosureShared')
	context.service.stop(first.body.runId, { mode: 'now', runEnd: false })
	await context.ended(first.body.runId)
})
