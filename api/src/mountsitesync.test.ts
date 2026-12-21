import { expect, test } from 'bun:test'
import type { Mount } from 'nebulosa/src/devices/indi/device'
import { deg } from 'nebulosa/src/math/units/angle'
import type { MountSiteSyncSetting } from './equipment'
import type { MountSiteRequest, MountTimeRequest } from './mounts'
import { MountSiteSync, type MountSiteSyncEvent } from './mountsitesync'
import type { OperationRecord } from './operations'
import type { ObservingSite } from './workspace'

const ITABIRITO: ObservingSite = { id: 'itabirito', name: 'Itabirito', latitude: -20.25, longitude: -43.8, elevation: 1300, timeZone: 'America/Sao_Paulo', revision: 1 }
const NEW_YORK: ObservingSite = { id: 'nyc', name: 'New York', latitude: 40.71, longitude: -74, elevation: 10, timeZone: 'America/New_York', revision: 1 }

// 2026-07-01 12:00 UTC, in the daylight saving time of New York (UTC−4), and 2026-12-01, outside it (UTC−5).
const JULY = Date.UTC(2026, 6, 1, 12)
const DECEMBER = Date.UTC(2026, 11, 1, 12)

interface HarnessOptions {
	readonly setting?: MountSiteSyncSetting
	readonly sites?: readonly ObservingSite[]
	// Site the mount reports, in degrees; absent reports none.
	readonly reported?: { readonly latitude: number; readonly longitude: number }
	readonly time?: { readonly utc: number; readonly offset: number }
	readonly now?: number
	readonly available?: boolean
	// Whether the driver keeps the site it had after one is sent.
	readonly ignoresSite?: boolean
}

// The sync over one mount of connection c1, its record, and its sites, recording what it sends and publishes.
function harness(options: HarnessOptions = {}) {
	const { setting, sites = [ITABIRITO], reported, time = { utc: 0, offset: 0 }, now = JULY, ignoresSite = false } = options
	const mount = {
		name: 'EQ6',
		connected: true,
		hasGeographicCoordinate: reported !== undefined,
		geographicCoordinate: { latitude: deg(reported?.latitude ?? 0), longitude: deg(reported?.longitude ?? 0), elevation: 0 },
		time: { ...time },
	} as Mount
	const state = { available: options.available ?? true, setting, now, equipment: 'eq-mount' as string | undefined }
	const sentSites: MountSiteRequest[] = []
	const sentTimes: MountTimeRequest[] = []
	const events: MountSiteSyncEvent[] = []
	const lines: string[] = []

	const sync = new MountSiteSync({
		mount: (connectionId, deviceId) => (connectionId === 'c1' && deviceId === 'mount' ? mount : undefined),
		equipmentOf: () => state.equipment,
		settingOf: () => state.setting,
		site: (id) => sites.find((site) => site.id === id),
		available: () => state.available,
		setSite: (_connectionId, _deviceId, request) => {
			sentSites.push(request)

			if (!ignoresSite) {
				mount.hasGeographicCoordinate = true
				Object.assign(mount.geographicCoordinate, { latitude: deg(request.site.latitude), longitude: deg(request.site.longitude) })
			}

			return Promise.resolve(new Response(null, { status: 204 }))
		},
		setTime: (_connectionId, _deviceId, request) => {
			sentTimes.push(request)
			return Promise.resolve(new Response(null, { status: 204 }))
		},
		publish: (event) => events.push(event),
		now: () => state.now,
		settleMs: 0,
		log: (line) => lines.push(line),
	})

	const connect = async () => {
		sync.consume({ type: 'device:updated', connectionId: 'c1', id: 'mount', connected: true })
		await Bun.sleep(10)
	}

	const operationEnded = async () => {
		const operation: OperationRecord = { operationId: 'goto', kind: 'mount.goto', devices: [{ connectionId: 'c1', deviceId: 'mount' }], state: 'succeeded', startedAt: 0 }
		sync.consume({ type: 'operation:updated', operation })
		await Bun.sleep(10)
	}

	// Reports the clock of the mount, as the driver publishes it, at the instant of the harness.
	const reportClock = (utc: number, offset: number) => {
		mount.time.utc = utc
		mount.time.offset = offset
		sync.consume({ type: 'mount:updated', state: { connectionId: 'c1', id: 'mount', time: { utc, offset } } } as never)
	}

	return { sync, state, sentSites, sentTimes, events, lines, connect, operationEnded, reportClock }
}

test('a mount whose sync is off is never sent anything', async () => {
	const { connect, sentSites, sentTimes, events } = harness()
	await connect()
	expect(sentSites).toEqual([])
	expect(sentTimes).toEqual([])
	expect(events).toEqual([])
})

test('a mount that already reports the site is sent nothing, and that is logged', async () => {
	const { connect, sentSites, events, lines } = harness({ setting: { siteId: 'itabirito', clock: false }, reported: { latitude: -20.25, longitude: -43.8 } })
	await connect()
	expect(sentSites).toEqual([])
	expect(events).toMatchObject([{ type: 'mountSiteSync:updated', outcome: 'unchanged', site: false, clock: false, siteName: 'Itabirito' }])
	expect(lines).toEqual(['mount site sync: EQ6 unchanged, Itabirito'])
})

test('a mount that reports another site is sent the site of its setting once', async () => {
	const { connect, sentSites, sentTimes, events } = harness({ setting: { siteId: 'itabirito', clock: false }, reported: { latitude: 10, longitude: 10 } })
	await connect()
	expect(sentSites).toEqual([{ site: { latitude: -20.25, longitude: -43.8, elevation: 1300 } }])
	expect(sentTimes).toEqual([])
	expect(events).toMatchObject([{ outcome: 'sent', site: true, clock: false }])
	// Connected again, it reports the site it was sent, which is not sent again.
	await connect()
	expect(sentSites).toHaveLength(1)
	expect(events.at(-1)).toMatchObject({ outcome: 'unchanged' })
})

test('with the clock on, a mount reporting none is sent the clock with the offset of the zone of the site, across daylight saving time', async () => {
	const july = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 }, now: JULY })
	await july.connect()
	expect(july.sentSites).toEqual([])
	expect(july.sentTimes).toEqual([{ utc: JULY, offset: -240 }])
	expect(july.events).toMatchObject([{ outcome: 'sent', site: false, clock: true }])

	const december = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 }, now: DECEMBER })
	await december.connect()
	expect(december.sentTimes).toEqual([{ utc: DECEMBER, offset: -300 }])
})

test('a clock within the tolerance and with the offset of the zone is left alone, and one off by more is sent', async () => {
	const near = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 }, time: { utc: JULY - 3000, offset: -240 } })
	await near.connect()
	expect(near.sentTimes).toEqual([])
	expect(near.events).toMatchObject([{ outcome: 'unchanged' }])

	const far = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 }, time: { utc: JULY - 60_000, offset: -240 } })
	await far.connect()
	expect(far.sentTimes).toHaveLength(1)

	const zone = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 }, time: { utc: JULY, offset: 0 } })
	await zone.connect()
	expect(zone.sentTimes).toEqual([{ utc: JULY, offset: -240 }])
})

test('a held mount is sent nothing, then is sent its site once an operation of it ended', async () => {
	const { connect, operationEnded, state, sentSites, events } = harness({ setting: { siteId: 'itabirito', clock: false }, available: false })
	await connect()
	expect(sentSites).toEqual([])
	expect(events).toEqual([])

	state.available = true
	await operationEnded()
	expect(sentSites).toHaveLength(1)
	expect(events).toMatchObject([{ outcome: 'sent' }])
	// Done, a later operation sends nothing more.
	await operationEnded()
	expect(sentSites).toHaveLength(1)
})

test('a mount still held when the check runs again is given up with a warning', async () => {
	const { connect, operationEnded, sentSites, events } = harness({ setting: { siteId: 'itabirito', clock: false }, available: false })
	await connect()
	await operationEnded()
	expect(sentSites).toEqual([])
	expect(events).toMatchObject([{ outcome: 'busy' }])
})

test('a deleted site sends nothing and warns', async () => {
	const { connect, sentSites, events } = harness({ setting: { siteId: 'gone', clock: true } })
	await connect()
	expect(sentSites).toEqual([])
	expect(events).toMatchObject([{ outcome: 'siteMissing' }])
	expect(events[0].siteName).toBeUndefined()
})

test('a driver that keeps another site is warned about once, and its clock is not sent', async () => {
	const { connect, sentSites, sentTimes, events } = harness({ setting: { siteId: 'itabirito', clock: true }, ignoresSite: true })
	await connect()
	expect(sentSites).toHaveLength(1)
	expect(sentTimes).toEqual([])
	expect(events).toMatchObject([{ outcome: 'ignored', site: true }])
})

test('an unknown zone sends the site and not the clock, with a warning', async () => {
	const { connect, sentSites, sentTimes, events } = harness({ setting: { siteId: 'mars', clock: true }, sites: [{ ...ITABIRITO, id: 'mars', timeZone: 'Mars/Olympus_Mons' }] })
	await connect()
	expect(sentSites).toHaveLength(1)
	expect(sentTimes).toEqual([])
	expect(events).toMatchObject([{ outcome: 'zoneInvalid', site: true, clock: false }])
})

test('a mount that disconnects during its settle is never checked', async () => {
	const { sync, sentSites, events } = harness({ setting: { siteId: 'itabirito', clock: false } })
	sync.consume({ type: 'device:updated', connectionId: 'c1', id: 'mount', connected: true })
	sync.consume({ type: 'device:updated', connectionId: 'c1', id: 'mount', connected: false })
	await Bun.sleep(10)
	expect(sentSites).toEqual([])
	expect(events).toEqual([])
})

test('a clock is compared with the instant it was reported, never with now', async () => {
	const { connect, reportClock, state, sentTimes, events } = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 } })
	// The driver reported a right clock an hour ago and never again: it is still right.
	state.now = JULY - 3_600_000
	reportClock(JULY - 3_600_000 + 1000, -240)
	state.now = JULY
	await connect()
	expect(sentTimes).toEqual([])
	expect(events).toMatchObject([{ outcome: 'unchanged' }])
})

test('a clock that was off when it was reported is sent', async () => {
	const { connect, reportClock, sentTimes } = harness({ setting: { siteId: 'nyc', clock: true }, sites: [NEW_YORK], reported: { latitude: 40.71, longitude: -74 } })
	reportClock(JULY - 600_000, -240)
	await connect()
	expect(sentTimes).toEqual([{ utc: JULY, offset: -240 }])
})

test('a mount not resolved to its equipment yet is checked again once a device of its connection resolves', async () => {
	const { sync, connect, state, sentSites, events } = harness({ setting: { siteId: 'itabirito', clock: false } })
	state.equipment = undefined
	await connect()
	expect(sentSites).toEqual([])
	expect(events).toEqual([])

	state.equipment = 'eq-mount'
	sync.consume({ type: 'equipment:resolved', resolution: { connectionId: 'other', hardwareId: 'h', deviceName: 'EQ6', kind: 'mount', status: 'resolved', equipmentId: 'eq-mount' } })
	await Bun.sleep(10)
	expect(sentSites).toEqual([])
	sync.consume({ type: 'equipment:resolved', resolution: { connectionId: 'c1', hardwareId: 'h', deviceName: 'EQ6', kind: 'mount', status: 'resolved', equipmentId: 'eq-mount' } })
	await Bun.sleep(10)
	expect(sentSites).toHaveLength(1)
	expect(events).toMatchObject([{ outcome: 'sent' }])
})
