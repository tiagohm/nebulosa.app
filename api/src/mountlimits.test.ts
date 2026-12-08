import { afterEach, expect, spyOn, test } from 'bun:test'
import { localSiderealTime } from 'nebulosa/src/astronomy/observer/location'
import { timeNow } from 'nebulosa/src/astronomy/time/time'
import type { Mount, MountTargetCoordinate } from 'nebulosa/src/devices/indi/device'
import { deg } from 'nebulosa/src/math/units/angle'
import { ConnectionManager } from './connection'
import type { MountLimitDeclaration } from './equipment'
import { DEFAULT_MOUNT_LIMITS_OPTIONS, MountLimits, type MountLimitsOptions, type MountLimitsStoppedEvent } from './mountlimits'
import { MountCommands } from './mounts'
import { OperationRegistry } from './operations'
import type { HorizonPoint, ObservingSite } from './workspace'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 30000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

const SITE = { latitude: -22.5, longitude: -45.5, elevation: 800 }

// A 50° wall to the south, open to the north.
const SOUTH_WALL: HorizonPoint[] = [
	{ azimuth: 0, altitude: 0 },
	{ azimuth: 90, altitude: 0 },
	{ azimuth: 180, altitude: 50 },
	{ azimuth: 270, altitude: 0 },
]

// Simulator mount at SITE, held to the limits a test declares and the horizon of the one saved site.
async function setup(site = SITE, options: Partial<MountLimitsOptions> = {}) {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const resolve = (connectionId: string) => manager.client(connectionId)
	const state: { declaration?: MountLimitDeclaration; horizon?: HorizonPoint[]; revision: number } = { revision: 1 }
	const sites = (): ObservingSite[] => [{ id: 'home', name: 'Home', ...SITE, timeZone: 'UTC', revision: state.revision, ...(state.horizon && { horizon: state.horizon }) }]
	const events: MountLimitsStoppedEvent[] = []
	const limits = new MountLimits(manager.devices, resolve, { equipmentOf: () => 'mount', mountLimits: () => state.declaration }, sites, operations, (event) => events.push(event), { ...DEFAULT_MOUNT_LIMITS_OPTIONS, tickInterval: 50, pierSideSettleTime: 300, stopRetryTime: 300, ...options })
	const mounts = new MountCommands(
		manager.devices,
		resolve,
		() => Promise.resolve(undefined),
		operations,
		() => {},
		undefined,
		undefined,
		undefined,
		limits,
	)
	disposables.push(limits, mounts)
	manager.listen((event) => limits.consume(event))

	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	manager.devices.switch(client, mountId, true)
	const mount = manager.devices.mount(client, mountId)!
	await waitUntil(() => mount.connected && mount.canGoTo)
	manager.devices.mounts.slewRate(mount, 'SPEED_7')
	expect((await mounts.setSite(id, mountId, { site })).status).toBe(204)
	await waitUntil(() => Math.abs(mount.geographicCoordinate.latitude - deg(site.latitude)) < 1e-6)
	if (mount.parked) manager.devices.mounts.unpark(mount)
	await waitUntil(() => !mount.parked)
	return { id, manager, mount, mounts, operations, state, events, limits }
}

// JNOW target on the local meridian of SITE at an altitude, to the north or to the south.
function meridian(altitude: number, side: 'north' | 'south'): MountTargetCoordinate<number> {
	const rightAscension = localSiderealTime(timeNow(true), deg(SITE.longitude))
	const declination = SITE.latitude + (side === 'north' ? 90 - altitude : altitude - 90)
	return { type: 'JNOW', JNOW: { x: rightAscension, y: deg(declination) } }
}

// Slews a mount to a target through the mount commands and waits for it to arrive.
async function goTo(id: string, mount: Mount, mounts: MountCommands, operations: OperationRegistry, target: MountTargetCoordinate<number>) {
	const admitted = mounts.goToNow(id, mount, target, SITE)
	if (!admitted.ok) throw new Error(admitted.error)
	await waitUntil(() => operations.available(mount) && !mount.slewing)
}

test('a slew behind the horizon of the site is refused, and one above it is not', async () => {
	const { mount, mounts, state } = await setup()
	state.horizon = SOUTH_WALL

	expect(mounts.refusal(mount, meridian(30, 'south'), SITE)).toEqual(['The target is below the horizon of Home (50.0° at azimuth 180.0°)', 422, 'outsideLimits'])
	expect(mounts.refusal(mount, meridian(30, 'north'), SITE)).toBeUndefined()
	expect(mounts.refusal(mount, meridian(60, 'south'), SITE)).toBeUndefined()

	state.declaration = { maximumAltitude: 70, minimumDeclination: -60 }
	expect(mounts.refusal(mount, meridian(80, 'north'), SITE)?.[0]).toBe('The target is above the maximum altitude of 70.0°')
	expect(mounts.refusal(mount, meridian(52, 'south'), SITE)?.[0]).toBe('The target is below the minimum declination of -60.0°')
}, 60000)

test('a mount that reports no site is refused only when it has altitude limits to judge', async () => {
	const { mount, mounts, state } = await setup({ latitude: 0, longitude: 0, elevation: 0 })
	const target: MountTargetCoordinate<number> = { type: 'JNOW', JNOW: { x: mount.equatorialCoordinate.rightAscension, y: deg(10) } }
	const zenith = { latitude: 10, longitude: 0, elevation: 0 }
	state.horizon = SOUTH_WALL

	expect(mounts.refusal(mount, target, zenith)).toBeUndefined()
	state.declaration = { maximumDeclination: 5 }
	expect(mounts.refusal(mount, target, zenith)?.[0]).toBe('The target is above the maximum declination of 5.0°')
	state.declaration = { minimumAltitude: 20 }
	expect(mounts.refusal(mount, target, zenith)).toEqual([`${mount.name} reports no site, so its altitude limits cannot be judged; send the active site to it`, 422, 'outsideLimits'])
}, 60000)

test('tracking into the horizon stops once, is remembered until the mount tracks again, and tracking outside it is refused', async () => {
	const { id, mount, mounts, operations, state, events, limits } = await setup()
	await goTo(id, mount, mounts, operations, meridian(40, 'south'))
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })
	await Bun.sleep(200)
	expect(events).toEqual([])

	// The wall rises past where the mount tracks: the watcher stops it at its next evaluation.
	state.horizon = SOUTH_WALL
	state.revision++
	await waitUntil(() => !mount.tracking)
	await Bun.sleep(200)
	expect(events).toEqual([expect.objectContaining({ type: 'mountLimits:stopped', stopped: true, deviceId: mount.id, message: expect.stringContaining('below the horizon of Home') })])
	expect(limits.stoppedAt(id, mount.id)).toStartWith('below the horizon of Home')

	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toMatchObject({ ok: false, status: 422, code: 'outsideLimits' })
	expect(await mounts.applyTracking(id, mount.id, { enabled: false })).toEqual({ ok: true })
	expect(limits.stoppedAt(id, mount.id)).toBeDefined()

	// Back inside the limits, the mount tracks again and is no longer stopped at its limit.
	await goTo(id, mount, mounts, operations, meridian(40, 'north'))
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })
	await Bun.sleep(200)
	expect(limits.stoppedAt(id, mount.id)).toBeUndefined()
}, 90000)

test('a stop the mount ignores is sent once more and published as not stopped', async () => {
	const { id, manager, mount, mounts, operations, state, events } = await setup()
	await goTo(id, mount, mounts, operations, meridian(40, 'south'))
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })
	const tracking = spyOn(manager.devices.mounts, 'tracking').mockImplementation(() => {})

	state.horizon = SOUTH_WALL
	state.revision++
	await waitUntil(() => events.length === 2)
	await Bun.sleep(600)

	expect(events.map((event) => event.stopped)).toEqual([true, false])
	expect(tracking.mock.calls.map(([, enabled]) => enabled)).toEqual([false, false])
	expect(mount.tracking).toBeTrue()
	tracking.mockRestore()
}, 90000)

test('a mount without limits at a site without a horizon keeps the geometric horizon only', async () => {
	const { id, mount, mounts, operations, events } = await setup()
	expect(mounts.refusal(mount, meridian(5, 'south'), SITE)).toBeUndefined()
	await goTo(id, mount, mounts, operations, meridian(10, 'south'))
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })
	await Bun.sleep(300)
	expect(mount.tracking).toBeTrue()
	expect(events).toEqual([])
}, 90000)

test('a German mount tracking past the meridian on its side of the pier stops there, and a slew is never judged on it', async () => {
	const { id, manager, mount, mounts, operations, state, events } = await setup()
	// Thirty minutes of hour angle east of the meridian: the mount stands on the west side of the pier.
	const lst = () => localSiderealTime(timeNow(true), deg(SITE.longitude))
	await goTo(id, mount, mounts, operations, { type: 'JNOW', JNOW: { x: lst() + deg(30 / 4), y: deg(0) } })
	await waitUntil(() => mount.pierSide === 'WEST')
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })
	state.declaration = { pastMeridianMinutes: 2 }
	await Bun.sleep(200)
	expect(events).toEqual([])

	// The mount is told it points 5 min past the meridian, still on the west side: the watcher stops its tracking.
	manager.devices.mounts.syncTo(mount, lst() - deg(5 / 4), deg(0))
	await waitUntil(() => !mount.tracking)
	expect(mount.pierSide).toBe('WEST')
	expect(events).toEqual([expect.objectContaining({ type: 'mountLimits:stopped', stopped: true, deviceId: mount.id, message: expect.stringMatching(/^5\.\d min past the meridian on the west side of the pier, beyond the limit of 2\.0 min$/) })])
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toMatchObject({ ok: false, status: 422, code: 'outsideLimits' })

	// A slew west of the meridian lands on the other side of the pier, so it is not refused.
	expect(mounts.refusal(mount, { type: 'JNOW', JNOW: { x: lst() - deg(15), y: deg(0) } }, SITE)).toBeUndefined()
}, 90000)

test('the limit past the meridian waits for the side of the pier to settle after the mount moved', async () => {
	const { id, manager, mount, mounts, operations, state, events } = await setup(SITE, { pierSideSettleTime: 2000 })
	const lst = () => localSiderealTime(timeNow(true), deg(SITE.longitude))
	state.declaration = { pastMeridianMinutes: 2 }
	await goTo(id, mount, mounts, operations, { type: 'JNOW', JNOW: { x: lst() + deg(30 / 4), y: deg(0) } })
	const arrived = Date.now()
	await waitUntil(() => mount.pierSide === 'WEST')
	expect(await mounts.applyTracking(id, mount.id, { enabled: true })).toEqual({ ok: true })

	// Right after the slew the mount reports a position past the meridian on the side it may not have reported yet.
	manager.devices.mounts.syncTo(mount, lst() - deg(5 / 4), deg(0))
	await Bun.sleep(300)
	if (Date.now() - arrived < 1500) expect(mount.tracking).toBeTrue()
	await waitUntil(() => !mount.tracking)
	expect(Date.now() - arrived).toBeGreaterThanOrEqual(1800)
	expect(events).toEqual([expect.objectContaining({ stopped: true, message: expect.stringContaining('past the meridian') })])
}, 90000)

test('the side of the pier also settles after a move made with the tracking off, such as from a hand controller', async () => {
	const { id, manager, mount, mounts, operations, state, events } = await setup(SITE, { pierSideSettleTime: 2000 })
	const lst = () => localSiderealTime(timeNow(true), deg(SITE.longitude))
	await goTo(id, mount, mounts, operations, { type: 'JNOW', JNOW: { x: lst() + deg(30 / 4), y: deg(0) } })
	await waitUntil(() => mount.pierSide === 'WEST')
	manager.devices.mounts.tracking(mount, false)
	await waitUntil(() => !mount.tracking)
	state.declaration = { pastMeridianMinutes: 2 }
	// The move of the goto above is settled long ago.
	await Bun.sleep(2500)

	// A slew commanded outside Nebulosa, with the tracking off, then the tracking on, the position reported past the meridian
	// before the side of the pier.
	manager.devices.mounts.goTo(mount, lst() + deg(20 / 4), deg(0))
	await waitUntil(() => mount.slewing)
	expect(mount.tracking).toBeFalse()
	await waitUntil(() => !mount.slewing)
	const arrived = Date.now()
	manager.devices.mounts.tracking(mount, true)
	manager.devices.mounts.syncTo(mount, lst() - deg(5 / 4), deg(0))
	await waitUntil(() => mount.tracking)
	await Bun.sleep(500)
	if (Date.now() - arrived < 1500) expect(events).toEqual([])
	await waitUntil(() => !mount.tracking)
	expect(Date.now() - arrived).toBeGreaterThanOrEqual(1800)
}, 90000)
