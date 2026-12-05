import { SIMBAD_URL } from 'nebulosa/src/adapters/catalogs/simbad'
import { VIZIER_URL } from 'nebulosa/src/adapters/catalogs/vizier'
import { HORIZONS_BASE_URL } from 'nebulosa/src/adapters/ephemeris/horizons'
import { MPC_BASE_URL } from 'nebulosa/src/adapters/orbits/mpc'
import { SBD_BASE_URL } from 'nebulosa/src/adapters/orbits/sbd'
import { SKYBOT_BASE_URL } from 'nebulosa/src/adapters/orbits/skybot'
import { HIPS2FITS_ALTERNATIVE_URL, HIPS2FITS_BASE_URL } from 'nebulosa/src/adapters/sky/hips2fits'
import type { AppDatabase } from './database'
import { errorResponse } from './http'

// Registry of the online services the server queries by URL: each one with the hosts it is asked at, in order, the
// built-in main host and its known mirrors. A request goes through the registry, which hands each host in turn to the
// request until one answers, so a service whose main host is down is asked at its mirror without anyone acting. The
// operator may set a custom URL for a service in Settings; it then replaces the built-in hosts, and is the only one
// asked. The registry owns every built-in host, so the services never name one themselves.
//
// A custom URL is a setting of the server instance, persisted in the operational database with a revision, like the
// external tools. How each host last answered is kept in memory only: a host that failed less than a minute ago, and
// has not answered since, is asked after the others instead of first. Every change of a custom URL, and every change
// of a host between answering and failing, is published to the listener. File downloads (SPICE kernels, quad index
// bands, MPC element lists, the IAU meteor showers) are not services of the registry: they are fetched at their own
// fixed URLs.

// Identifier of a service of the registry; also its key in the database and its route segment.
export type OnlineServiceId = 'simbad' | 'vizier' | 'hips2fits' | 'skybot' | 'horizons' | 'ssdApi' | 'mpc' | 'celestrak' | 'openMeteo' | 'sevenTimer' | 'sdo' | 'swpc' | 'iersA' | 'iersB'

// What the URL of a service is: a base the paths of its requests are appended to (ending with a slash), an endpoint
// its requests are sent to with their query, or a file downloaded as is.
export type OnlineServiceUrlKind = 'base' | 'endpoint' | 'file'

// A service of the registry.
export interface OnlineServiceDefinition {
	// Identifier.
	readonly id: OnlineServiceId
	// Display name.
	readonly name: string
	// Who runs it.
	readonly owner: string
	// What the server asks it for.
	readonly use: string
	// What its URL is.
	readonly urlKind: OnlineServiceUrlKind
	// Built-in hosts, asked in this order: the main host, then its mirrors; never empty.
	readonly urls: readonly string[]
}

// Settings of a service.
export interface OnlineServiceConfig {
	// Custom URL, the only one asked while set; the built-in hosts when absent.
	readonly url?: string
}

// How a host of a service last answered since the server started.
export interface OnlineServiceHost {
	// URL of the host.
	readonly url: string
	// Whether it answered its latest request: ok, failed, or not asked yet (unknown).
	readonly status: 'ok' | 'failed' | 'unknown'
	// When it last answered, Unix milliseconds (UTC); absent when it never did.
	readonly lastSuccessAt?: number
	// When it last failed, Unix milliseconds (UTC); absent when it never did.
	readonly lastFailureAt?: number
	// Why it last failed, meant for people.
	readonly lastError?: string
}

// A service as reported to clients.
export interface OnlineServiceState extends OnlineServiceDefinition {
	// Saved settings.
	readonly config: OnlineServiceConfig
	// Revision of the saved settings, increased by every save; 0 when never saved.
	readonly revision: number
	// Hosts asked now, in the order of the next request: the custom URL alone, or the built-in hosts.
	readonly hosts: readonly OnlineServiceHost[]
}

// Body of a request saving the settings of a service.
export interface OnlineServiceSaveRequest {
	// New settings; an absent or blank URL restores the built-in hosts.
	readonly config: OnlineServiceConfig
	// Revision the settings were edited from; the save is refused when another one was saved since.
	readonly revision: number
}

// Notification published when the settings of a service, or how one of its hosts answers, change.
export interface OnlineServiceEvent {
	readonly type: 'onlineService:updated'
	// New state of the service.
	readonly service: OnlineServiceState
}

// Receiver of online service events.
export type OnlineServiceListener = (event: OnlineServiceEvent) => void

// Outcome of a save: saved, or refused because another revision was saved since.
export type OnlineServiceSaveOutcome = { readonly status: 'saved'; readonly service: OnlineServiceState } | { readonly status: 'conflict'; readonly service: OnlineServiceState }

// Options of a request of a service.
export interface OnlineRequestOptions {
	// Signal of the caller; once it aborts, no other host is asked and the request rejects with the error of the host
	// being asked.
	readonly signal?: AbortSignal
	// Whether an error of a host means the host is unavailable, so the next one is asked; every error by default. An
	// error it rejects (such as an invalid answer) ends the request at once without marking the host failed.
	readonly fallsOver?: (error: unknown) => boolean
	// Time the whole request may take, in milliseconds, shared among the hosts: each one asked gets an equal part of the
	// time left, so a host that hangs leaves the next ones time to answer, while one that fails at once leaves them all
	// of it. Without it, each attempt is bounded by the signal of the caller only.
	readonly budget?: number
}

// Sends a request of a service: `attempt` is run with the URL of each host in turn, and the signal that bounds that
// attempt (the caller's, ended by its part of the budget when there is one), until one resolves, and its result is
// returned; rejects with the error of the last host asked when none answers.
export type OnlineRequest = <T>(id: OnlineServiceId, attempt: (url: string, signal?: AbortSignal) => Promise<T>, options?: OnlineRequestOptions) => Promise<T>

// Mirror of SIMBAD at the Center for Astrophysics | Harvard & Smithsonian, which serves the same TAP interface.
const SIMBAD_CFA_URL = 'https://simbad.cfa.harvard.edu/'

// The services of the registry, in display order.
export const ONLINE_SERVICES: readonly OnlineServiceDefinition[] = [
	{ id: 'simbad', name: 'SIMBAD', owner: 'CDS, Strasbourg', use: 'Stars and deep-sky objects of Image Annotation.', urlKind: 'base', urls: [SIMBAD_URL, SIMBAD_CFA_URL] },
	{ id: 'vizier', name: 'VizieR', owner: 'CDS, Strasbourg', use: 'Gaia DR3 stars of Image Annotation.', urlKind: 'base', urls: [VIZIER_URL] },
	{ id: 'hips2fits', name: 'hips2fits', owner: 'CDS, Strasbourg', use: 'Survey images of the Framing preview.', urlKind: 'base', urls: [HIPS2FITS_BASE_URL, HIPS2FITS_ALTERNATIVE_URL] },
	{ id: 'skybot', name: 'SkyBoT', owner: 'IMCCE, Observatoire de Paris', use: 'Solar-system bodies in the field of Image Annotation.', urlKind: 'base', urls: [SKYBOT_BASE_URL] },
	{ id: 'horizons', name: 'JPL Horizons', owner: 'NASA/JPL Solar System Dynamics', use: 'Positions of the Sky, minor bodies of the Observing Planner, and kernels the SPICE Kernel Library generates.', urlKind: 'endpoint', urls: [HORIZONS_BASE_URL] },
	{ id: 'ssdApi', name: 'JPL SSD APIs', owner: 'NASA/JPL Solar System Dynamics', use: 'Small-body search and details (SBDB), the Close Approaches tool (CAD), and the Minor Bodies tool (SB Observability, SBDB Query).', urlKind: 'base', urls: [SBD_BASE_URL] },
	{ id: 'mpc', name: 'MPC Orbit API', owner: 'IAU Minor Planet Center', use: 'Orbits the SPICE Kernel Library integrates into small-body kernels.', urlKind: 'base', urls: [MPC_BASE_URL] },
	{ id: 'celestrak', name: 'CelesTrak', owner: 'T.S. Kelso', use: 'Orbital elements and catalog data of artificial satellites.', urlKind: 'base', urls: ['https://celestrak.org/'] },
	{ id: 'openMeteo', name: 'Open-Meteo', owner: 'Open-Meteo', use: 'Forecast of the Astro Weather tool.', urlKind: 'endpoint', urls: ['https://api.open-meteo.com/v1/forecast'] },
	{ id: 'sevenTimer', name: '7Timer!', owner: 'Ye Quanzhi', use: 'Astronomical forecast of the Astro Weather tool.', urlKind: 'endpoint', urls: ['https://www.7timer.info/bin/api.pl'] },
	{ id: 'sdo', name: 'Solar Dynamics Observatory', owner: 'NASA', use: 'Latest images of the Sun in the Sun Inspector.', urlKind: 'base', urls: ['https://sdo.gsfc.nasa.gov/assets/img/latest/'] },
	{ id: 'swpc', name: 'Space Weather Prediction Center', owner: 'NOAA', use: 'Active regions of the Sun in the Sun Inspector.', urlKind: 'file', urls: ['https://services.swpc.noaa.gov/json/solar_regions.json'] },
	{ id: 'iersA', name: 'IERS Bulletin A', owner: 'IERS, with its USNO mirror', use: 'Recent and predicted UT1 and polar motion (finals2000A.all).', urlKind: 'file', urls: ['https://datacenter.iers.org/data/9/finals2000A.all', 'https://maia.usno.navy.mil/ser7/finals2000A.all'] },
	{ id: 'iersB', name: 'IERS EOP C04', owner: 'IERS, Observatoire de Paris', use: 'Final UT1 and polar motion since 1962 (eopc04.1962-now).', urlKind: 'file', urls: ['https://hpiers.obspm.fr/iers/eop/eopc04/eopc04.1962-now'] },
]

// Time a host that failed is asked after the others, in milliseconds: one minute, as the remote caches wait before
// asking a failed service again.
const FAILED_HOST_MS = 60000

// Returns whether a string identifies a service of the registry.
export function isOnlineServiceId(value: string): value is OnlineServiceId {
	return ONLINE_SERVICES.some((service) => service.id === value)
}

// Returns the definition of a service.
export function onlineService(id: OnlineServiceId): OnlineServiceDefinition {
	return ONLINE_SERVICES.find((service) => service.id === id)!
}

// Returns the message of an error, meant for people.
function messageOf(error: unknown) {
	return Error.isError(error) ? error.message : String(error)
}

// Runs a request at each of `urls` in turn until one resolves; rejects with the error of the last one asked. Each
// attempt gets an equal part of the budget left, when there is one. Calls `answered` or `failed` with each URL asked, a
// host that ran out of its part failing as not answering in time, whatever `fallsOver` says; another error `fallsOver`
// rejects, or any error once `signal` aborted, ends the request at once without calling `failed`.
async function requestAt<T>(urls: readonly string[], attempt: (url: string, signal?: AbortSignal) => Promise<T>, { signal, fallsOver, budget }: OnlineRequestOptions = {}, answered?: (url: string) => void, failed?: (url: string, error: unknown) => void): Promise<T> {
	const deadline = budget === undefined ? undefined : performance.now() + budget
	let last: unknown

	for (let i = 0; i < urls.length; i++) {
		const url = urls[i]
		const share = deadline === undefined ? undefined : Math.max(0, (deadline - performance.now()) / (urls.length - i))
		const timeout = share === undefined ? undefined : AbortSignal.timeout(share)
		const bound = timeout && signal ? AbortSignal.any([signal, timeout]) : (timeout ?? signal)

		try {
			const result = await attempt(url, bound)
			answered?.(url)
			return result
		} catch (error) {
			if (signal?.aborted || (!timeout?.aborted && fallsOver && !fallsOver(error))) throw error
			const failure = timeout?.aborted ? new Error(`${url} did not answer within ${Math.round(share! / 100) / 10} s`, { cause: error }) : error
			failed?.(url, failure)
			last = failure
		}
	}

	throw last
}

// Sends a request of a service to its built-in hosts in order, without settings or memory of their answers: the
// request of a service built without the registry of the server, as in tests.
export const builtInRequest: OnlineRequest = (id, attempt, options) => requestAt(onlineService(id).urls, attempt, options)

// Row of a saved service.
interface ServiceRow {
	readonly url: string | null
	readonly revision: number
}

// Mutable record of how a host answered.
interface HostHealth {
	lastSuccessAt?: number
	lastFailureAt?: number
	lastError?: string
}

// Online services of the server: their settings, persisted in the operational database, and how their hosts answer,
// kept in memory. Saves are applied one at a time; a save made from an outdated revision is refused, so concurrent
// clients never overwrite each other silently. Every change is published to the listener.
export class OnlineServices {
	// How each host of each service answered, by service and URL.
	readonly #health = new Map<OnlineServiceId, Map<string, HostHealth>>()
	// Tail of the changes in progress, which run one at a time.
	#queue: Promise<unknown> = Promise.resolve()

	// Creates the registry of the settings in database, publishing changes to listener; now gives the current time,
	// Unix milliseconds.
	constructor(
		readonly database: AppDatabase,
		readonly listener?: OnlineServiceListener,
		readonly now: () => number = Date.now,
	) {}

	// Returns the saved settings of a service, none when never saved.
	#saved(id: OnlineServiceId): { readonly config: OnlineServiceConfig; readonly revision: number } {
		const row = this.database.db.query<ServiceRow, [string]>('SELECT url, revision FROM online_service_settings WHERE service_id = ?').get(id)
		if (!row) return { config: {}, revision: 0 }
		return { config: row.url ? { url: row.url } : {}, revision: row.revision }
	}

	// Returns the health of a host of a service, created when first asked for.
	#hostHealth(id: OnlineServiceId, url: string): HostHealth {
		let hosts = this.#health.get(id)
		if (!hosts) this.#health.set(id, (hosts = new Map()))
		let health = hosts.get(url)
		if (!health) hosts.set(url, (health = {}))
		return health
	}

	// Returns the status of a host from how it last answered.
	#status(health: HostHealth | undefined): OnlineServiceHost['status'] {
		if (health?.lastFailureAt === undefined) return health?.lastSuccessAt === undefined ? 'unknown' : 'ok'
		return health.lastSuccessAt !== undefined && health.lastSuccessAt > health.lastFailureAt ? 'ok' : 'failed'
	}

	// Returns the URLs of a service in the order of its next request: the custom URL alone, or the built-in hosts with
	// those that failed in the last minute moved after the others.
	urls(id: OnlineServiceId): readonly string[] {
		const { url } = this.#saved(id).config
		if (url) return [url]
		const now = this.now()
		const hosts = this.#health.get(id)
		const recentlyFailed = (url: string) => {
			const health = hosts?.get(url)
			return this.#status(health) === 'failed' && now - health!.lastFailureAt! < FAILED_HOST_MS
		}
		const urls = onlineService(id).urls
		return [...urls.filter((url) => !recentlyFailed(url)), ...urls.filter(recentlyFailed)]
	}

	// Returns the state of a service.
	#state(id: OnlineServiceId): OnlineServiceState {
		const { config, revision } = this.#saved(id)
		const hosts = this.urls(id).map((url): OnlineServiceHost => {
			const health = this.#health.get(id)?.get(url)
			const host: OnlineServiceHost = { url, status: this.#status(health) }
			return health ? Object.assign(host, health) : host
		})
		return { ...onlineService(id), config, revision, hosts }
	}

	// Publishes the state of a service.
	#publish(id: OnlineServiceId) {
		const service = this.#state(id)
		this.listener?.({ type: 'onlineService:updated', service })
		return service
	}

	// Records that a host answered, publishing the service when the host was not answering before.
	#answered(id: OnlineServiceId, url: string) {
		const health = this.#hostHealth(id, url)
		const changed = this.#status(health) !== 'ok'
		health.lastSuccessAt = this.now()
		if (changed) this.#publish(id)
	}

	// Records that a host failed, publishing the service when the host was not failing before.
	#failed(id: OnlineServiceId, url: string, error: unknown) {
		const health = this.#hostHealth(id, url)
		const changed = this.#status(health) !== 'failed'
		health.lastFailureAt = this.now()
		health.lastError = messageOf(error)
		if (changed) this.#publish(id)
	}

	// Sends a request of a service to its hosts in the order of urls, recording how each one answered.
	readonly request: OnlineRequest = (id, attempt, options) =>
		requestAt(
			this.urls(id),
			attempt,
			options,
			(url) => this.#answered(id, url),
			(url, error) => this.#failed(id, url, error),
		)

	// Returns the state of every service, in display order.
	list(): OnlineServiceState[] {
		return ONLINE_SERVICES.map((service) => this.#state(service.id))
	}

	// Returns the state of a service.
	get(id: OnlineServiceId): OnlineServiceState {
		return this.#state(id)
	}

	// Saves the settings of a service edited from revision; a blank URL restores the built-in hosts. Throws when the
	// database cannot be written; the saved settings are then unchanged.
	save(id: OnlineServiceId, config: OnlineServiceConfig, revision: number): Promise<OnlineServiceSaveOutcome> {
		return this.#serialized((): OnlineServiceSaveOutcome => {
			const current = this.#saved(id)
			if (revision !== current.revision) return { status: 'conflict', service: this.#state(id) }
			const url = config.url?.trim() || null
			this.database.db.query('INSERT INTO online_service_settings (service_id, url, revision, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (service_id) DO UPDATE SET url = excluded.url, revision = excluded.revision, updated_at = excluded.updated_at').run(id, url, current.revision + 1, this.now())
			return { status: 'saved', service: this.#publish(id) }
		})
	}

	// Runs a change of the settings after the ones in progress, one at a time.
	#serialized<T>(change: () => T | Promise<T>): Promise<T> {
		const run = this.#queue.then(change)
		this.#queue = run.catch(() => undefined)
		return run
	}
}

// Responds 404 for an unknown service.
function serviceNotFound() {
	return errorResponse('Online service not found', 404, 'notFound')
}

// Creates the routes of the online service settings under /api/settings/online-services.
export function createOnlineServicesRoutes(services: OnlineServices) {
	return {
		'/api/settings/online-services': {
			// State of every service; never asks any of them.
			GET: () => Response.json(services.list()),
		},
		'/api/settings/online-services/:id': {
			// State of a service; 404 when it is not in the registry.
			GET: (req) => (isOnlineServiceId(req.params.id) ? Response.json(services.get(req.params.id)) : serviceNotFound()),
			// Saves the settings of a service (OnlineServiceSaveRequest) and responds with its new state. 409 with the
			// current state when another revision was saved since, and 500 when the database cannot be written.
			PUT: async (req) => {
				const { id } = req.params
				if (!isOnlineServiceId(id)) return serviceNotFound()
				const { config, revision } = (await req.json()) as OnlineServiceSaveRequest

				try {
					const outcome = await services.save(id, config, revision)
					if (outcome.status === 'conflict') return errorResponse('The settings were changed by another client', 409, 'conflict', { service: outcome.service })
					return Response.json(outcome.service)
				} catch (error) {
					return errorResponse(`Unable to write the settings: ${messageOf(error)}`, 500, 'writeFailed')
				}
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
