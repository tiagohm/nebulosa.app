import { sameSite } from 'nebulosa/src/astronomy/observer/location'
import type { Mount } from 'nebulosa/src/devices/indi/device'
import { deg } from 'nebulosa/src/math/units/angle'
import type { MountSiteSyncSetting } from './equipment'
import type { MountSiteRequest, MountTimeRequest } from './mounts'
import { zoneOffset } from './sky/sun'
import type { ServerEvent } from './websocket'
import type { ObservingSite } from './workspace'

// Site and clock sent to a mount when it connects, for the mounts whose equipment record the operator turned it on for
// (MountSiteSyncSetting): never by default, an import, a merge, or a copy. A while after a mount reports connected, so
// the driver has published what it holds, the server sends the record's site through the mount commands only when the
// mount reports none or another one (sameSite of the toolkit), and with the clock on, the computer's UTC with the
// offset of the site's zone at that instant, only when the mount reports none, one that was off by more than
// MOUNT_CLOCK_TOLERANCE_MS at the instant the server received it, or another offset; a clock is compared with when it was
// reported, never with now, since a driver need not report its clock again as it runs. A mount that an operation holds is
// never sent anything: the check runs again once when an operation of it ends, and one that does not resolve to its
// equipment yet is checked again once a device of its connection resolves. Every outcome is logged and published (MountSiteSyncEvent); a site deleted,
// a send refused or ignored by the driver, an invalid zone, or a mount still held become warnings. A driver that ignores
// the site is warned about once per connection, never sent it again in a loop.

// Milliseconds after a mount reports connected before its site and clock are compared, so the driver published them.
export const MOUNT_SITE_SYNC_SETTLE_MS = 2000

// Largest difference between the clock a mount reports and the computer's, in milliseconds, still read as the same.
export const MOUNT_CLOCK_TOLERANCE_MS = 5000

// How a sync on connect ended:
// - sent: the site, the clock, or both were sent (MountSiteSyncEvent.site, .clock).
// - unchanged: the mount already reported the site and the clock, so nothing was sent.
// - siteMissing: the site of the setting was deleted; nothing was sent.
// - busy: an operation still held the mount when the check ran again; nothing was sent.
// - failed: the mount refused the site or the clock (message).
// - ignored: the driver accepted the site and still reports another one.
// - zoneInvalid: the zone of the site is not an IANA zone the server knows; the site was sent as needed, not the clock.
export type MountSiteSyncOutcome = 'sent' | 'unchanged' | 'siteMissing' | 'busy' | 'failed' | 'ignored' | 'zoneInvalid'

// Notification published when a sync on connect ended.
export interface MountSiteSyncEvent {
	readonly type: 'mountSiteSync:updated'
	// Id of the open connection that provides the mount.
	readonly connectionId: string
	// Exact id of the mount.
	readonly deviceId: string
	// Name of the mount, for people.
	readonly mountName: string
	readonly outcome: MountSiteSyncOutcome
	// Name of the site of the setting; absent when it was deleted.
	readonly siteName?: string
	// Whether the site and the clock were sent.
	readonly site: boolean
	readonly clock: boolean
	// Why it failed, meant for people; present for failed.
	readonly message?: string
	// When it ended, Unix milliseconds (UTC).
	readonly at: number
}

// What the sync reads and commands.
export interface MountSiteSyncSources {
	// Mount of an open connection, or undefined.
	readonly mount: (connectionId: string, deviceId: string) => Mount | undefined
	// Equipment record the mount resolves to, or undefined.
	readonly equipmentOf: (connectionId: string, deviceId: string) => string | undefined
	// Setting of an equipment record, or undefined while it is off.
	readonly settingOf: (equipmentId: string) => MountSiteSyncSetting | undefined
	// Saved observing site, or undefined.
	readonly site: (id: string) => ObservingSite | undefined
	// Whether an operation may take the mount now: connected, at rest, and held by none.
	readonly available: (mount: Mount) => boolean
	// Commands of the mount, answered as their routes answer them: 204 once the driver reported it.
	readonly setSite: (connectionId: string, deviceId: string, request: MountSiteRequest) => Promise<Response>
	readonly setTime: (connectionId: string, deviceId: string, request: MountTimeRequest) => Promise<Response>
	// Receives every outcome.
	readonly publish: (event: MountSiteSyncEvent) => void
	// Current time, Unix milliseconds (UTC).
	readonly now?: () => number
	// Milliseconds to wait after a mount connected; MOUNT_SITE_SYNC_SETTLE_MS when absent.
	readonly settleMs?: number
	// Receives the line logged for every outcome; console.info when absent.
	readonly log?: (line: string) => void
}

// Check of a mount that connected, pending or running.
interface PendingSync {
	// Wait before the check; absent once it ran.
	timer?: Timer
	// Whether an operation held the mount, so the check runs again once when one of its operations ends.
	held: boolean
	// Whether the mount resolved to no equipment yet, so the check runs again once a device of its connection resolves.
	unresolved?: boolean
}

// Clock a mount last reported, with the instant the server received it.
interface ReportedClock {
	// UTC instant the mount reported, Unix milliseconds.
	readonly utc: number
	// Instant the server received it, Unix milliseconds.
	readonly at: number
}

// Returns the key of a mount of a connection.
function keyOf(connectionId: string, deviceId: string) {
	return `${connectionId}\n${deviceId}`
}

// Returns the error a refused command responded with, for people.
async function refusalOf(response: Response) {
	const body = (await response.json().catch(() => undefined)) as { readonly error?: string } | undefined
	return body?.error ?? `The mount answered ${response.status}`
}

// Sync of the site and clock of the mounts that connect.
export class MountSiteSync implements Disposable {
	// Checks of the mounts that connected, by key; removed when the mount disconnects or the check ended.
	readonly #pending = new Map<string, PendingSync>()
	// Clock each mount last reported, by key; forgotten when it disconnects.
	readonly #clocks = new Map<string, ReportedClock>()

	// Creates the sync over its sources.
	constructor(readonly sources: MountSiteSyncSources) {}

	// Follows the devices, their clocks, their equipment, and the operations: a mount that connects is checked after the
	// settle, one that disconnects or leaves is forgotten, the instant each clock was reported is kept, a mount without
	// equipment is checked again once a device of its connection resolves, and a held mount once an operation that held it
	// ended.
	consume(event: ServerEvent) {
		switch (event.type) {
			case 'device:updated':
				if (event.connected) this.#connected(event.connectionId, event.id)
				else this.#forget(keyOf(event.connectionId, event.id))
				break
			case 'device:removed':
				this.#forget(keyOf(event.connectionId, event.id))
				break
			case 'connection:close':
				for (const key of this.#pending.keys().toArray()) if (key.startsWith(`${event.id}\n`)) this.#forget(key)
				break
			case 'mount:updated': {
				const key = keyOf(event.state.connectionId, event.state.id)
				const { utc } = event.state.time
				if (this.#clocks.get(key)?.utc !== utc) this.#clocks.set(key, { utc, at: this.sources.now?.() ?? Date.now() })
				break
			}
			case 'equipment:resolved':
				if (event.resolution.status !== 'resolved') break

				for (const [key, pending] of this.#pending) {
					const [connectionId, deviceId] = key.split('\n')
					if (pending.unresolved && connectionId === event.resolution.connectionId) void this.#check(connectionId, deviceId, false)
				}

				break
			case 'operation:updated':
				if (event.operation.state === 'running') break

				for (const { connectionId, deviceId } of event.operation.devices) {
					const key = keyOf(connectionId, deviceId)
					const pending = this.#pending.get(key)
					if (pending?.held) void this.#check(connectionId, deviceId, true)
				}

				break
		}
	}

	// Waits for the settle of a mount that connected, then checks it; a device that is no mount is ignored.
	#connected(connectionId: string, deviceId: string) {
		const key = keyOf(connectionId, deviceId)
		if (this.#pending.has(key) || !this.sources.mount(connectionId, deviceId)) return
		this.#pending.set(key, { held: false, timer: setTimeout(() => void this.#check(connectionId, deviceId, false), this.sources.settleMs ?? MOUNT_SITE_SYNC_SETTLE_MS) })
	}

	// Forgets the check of a mount, cancelling its wait, and the clock it reported.
	#forget(key: string) {
		clearTimeout(this.#pending.get(key)?.timer)
		this.#pending.delete(key)
		this.#clocks.delete(key)
	}

	// Compares the site and clock of a mount with its setting and sends what differs, once; retry is true for the check
	// that runs again after the hold ended. Never throws.
	async #check(connectionId: string, deviceId: string, retry: boolean) {
		const key = keyOf(connectionId, deviceId)
		const pending = this.#pending.get(key)
		if (!pending) return
		pending.timer = undefined
		const { sources } = this
		const mount = sources.mount(connectionId, deviceId)
		const equipmentId = mount?.connected ? sources.equipmentOf(connectionId, deviceId) : undefined

		// Not resolved yet: its equipment, and so its setting, are known once it resolves.
		if (mount?.connected && equipmentId === undefined) {
			pending.unresolved = true
			return
		}

		pending.unresolved = false
		const setting = equipmentId === undefined ? undefined : sources.settingOf(equipmentId)

		if (!mount || !setting) {
			this.#pending.delete(key)
			return
		}

		const site = sources.site(setting.siteId)
		const finish = (outcome: MountSiteSyncOutcome, sent: { readonly site?: boolean; readonly clock?: boolean } = {}, message?: string) => {
			if (this.#pending.get(key) === pending) this.#pending.delete(key)
			this.#publish({ connectionId, deviceId, mountName: mount.name, outcome, ...(site && { siteName: site.name }), site: sent.site ?? false, clock: sent.clock ?? false, ...(message && { message }) })
		}

		if (!site) return finish('siteMissing')

		if (!sources.available(mount)) {
			if (retry) return finish('busy')
			pending.held = true
			return
		}

		pending.held = false

		try {
			const place = { latitude: deg(site.latitude), longitude: deg(site.longitude) }
			let siteSent = false

			if (!mount.hasGeographicCoordinate || !sameSite(mount.geographicCoordinate, place)) {
				const response = await sources.setSite(connectionId, deviceId, { site: { latitude: site.latitude, longitude: site.longitude, elevation: site.elevation } })
				if (!response.ok) return finish('failed', {}, await refusalOf(response))
				siteSent = true
				const after = sources.mount(connectionId, deviceId)
				if (!after?.hasGeographicCoordinate || !sameSite(after.geographicCoordinate, place)) return finish('ignored', { site: true })
			}

			if (!setting.clock) return finish(siteSent ? 'sent' : 'unchanged', { site: siteSent })
			const now = sources.now?.() ?? Date.now()
			let offset: number

			try {
				offset = Math.round(zoneOffset(now, site.timeZone) / 60_000)
			} catch {
				return finish('zoneInvalid', { site: siteSent })
			}

			const { utc, offset: reported } = mount.time
			// The clock is compared with the instant it was reported, else with now, when its report was not followed.
			const clock = this.#clocks.get(key)
			const reportedAt = clock?.utc === utc ? clock.at : now
			if (utc !== 0 && Math.abs(utc - reportedAt) <= MOUNT_CLOCK_TOLERANCE_MS && reported === offset) return finish(siteSent ? 'sent' : 'unchanged', { site: siteSent })
			const response = await sources.setTime(connectionId, deviceId, { utc: sources.now?.() ?? Date.now(), offset })
			if (!response.ok) return finish('failed', { site: siteSent }, await refusalOf(response))
			return finish('sent', { site: siteSent, clock: true })
		} catch (error) {
			return finish('failed', {}, error instanceof Error ? error.message : String(error))
		}
	}

	// Logs and publishes an outcome.
	#publish(outcome: Omit<MountSiteSyncEvent, 'type' | 'at'>) {
		const { sources } = this
		const event: MountSiteSyncEvent = { type: 'mountSiteSync:updated', ...outcome, at: sources.now?.() ?? Date.now() }
		const sent = [event.site && 'site', event.clock && 'clock'].filter(Boolean).join(' and ')
		;(sources.log ?? console.info)(`mount site sync: ${event.mountName} ${event.outcome}${sent ? ` (${sent})` : ''}${event.siteName ? `, ${event.siteName}` : ''}${event.message ? `: ${event.message}` : ''}`)
		sources.publish(event)
	}

	// Cancels every wait.
	[Symbol.dispose]() {
		for (const key of this.#pending.keys().toArray()) this.#forget(key)
	}
}
