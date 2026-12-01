import { describe, expect, test } from 'bun:test'
import { AppDatabase } from './database'
import { builtInRequest, createOnlineServicesRoutes, ONLINE_SERVICES, type OnlineServiceEvent, OnlineServices, type OnlineServiceState, onlineService } from './onlineservices'

// Built-in hosts of SIMBAD: the CDS, then its CfA mirror.
const [CDS, CFA] = onlineService('simbad').urls

// Creates a registry over a database in memory, with a clock the test moves, recording its events.
function setup() {
	const clock = { now: 1_000_000 }
	const events: OnlineServiceEvent[] = []
	const services = new OnlineServices(
		AppDatabase.memory(),
		(event) => events.push(event),
		() => clock.now,
	)
	return { services, events, clock }
}

// Attempt that fails at the URLs of `down` and answers its URL elsewhere, recording the URLs asked.
function attempt(down: readonly string[], asked: string[]) {
	return (url: string) => {
		asked.push(url)
		return down.includes(url) ? Promise.reject(new Error(`${url} is down`)) : Promise.resolve(url)
	}
}

describe('registry', () => {
	test('every service has a built-in host and a unique id', () => {
		expect(new Set(ONLINE_SERVICES.map((e) => e.id)).size).toBe(ONLINE_SERVICES.length)
		for (const service of ONLINE_SERVICES) expect(service.urls.length).toBeGreaterThan(0)
	})

	test('the built-in request asks the hosts in order until one answers', async () => {
		const asked: string[] = []
		expect(await builtInRequest('simbad', attempt([CDS], asked))).toBe(CFA)
		expect(asked).toEqual([CDS, CFA])
		await expect(builtInRequest('simbad', attempt([CDS, CFA], []))).rejects.toThrow(`${CFA} is down`)
	})
})

describe('online services', () => {
	test('a host that fails is asked after the others for a minute, and its health is published', async () => {
		const { services, events, clock } = setup()
		const asked: string[] = []

		expect(await services.request('simbad', attempt([CDS], asked))).toBe(CFA)
		expect(asked).toEqual([CDS, CFA])
		expect(services.get('simbad').hosts).toMatchObject([
			{ url: CFA, status: 'ok', lastSuccessAt: clock.now },
			{ url: CDS, status: 'failed', lastFailureAt: clock.now, lastError: `${CDS} is down` },
		])
		expect(events.map((e) => e.service.hosts.map((host) => host.status))).toEqual([
			['unknown', 'failed'],
			['ok', 'failed'],
		])

		// Answering again changes no status, so nothing more is published.
		asked.length = 0
		await services.request('simbad', attempt([], asked))
		expect(asked).toEqual([CFA])
		expect(events).toHaveLength(2)

		clock.now += 60_000
		expect(services.urls('simbad')).toEqual([CDS, CFA])
		asked.length = 0
		await services.request('simbad', attempt([], asked))
		expect(asked).toEqual([CDS])
		expect(services.get('simbad').hosts[0]).toMatchObject({ url: CDS, status: 'ok' })
	})

	test('a host that hangs uses only its part of the budget, so the next one is still asked', async () => {
		const { services } = setup()
		const shares: (AbortSignal | undefined)[] = []
		const start = performance.now()

		const answer = await services.request(
			'simbad',
			(url, signal) => {
				shares.push(signal)
				if (url === CFA) return Promise.resolve(url)
				// The main host never answers: only the end of its part of the budget stops it.
				return new Promise((_, reject) => {
					signal!.addEventListener('abort', () => reject(new Error('aborted')))
				})
			},
			{ budget: 400, fallsOver: () => false },
		)

		expect(answer).toBe(CFA)
		expect(shares).toHaveLength(2)
		expect(shares[1]!.aborted).toBeFalse()
		// The main host had about half of the 400 ms, not all of it.
		expect(performance.now() - start).toBeLessThan(380)
		expect(services.get('simbad').hosts.find((e) => e.url === CDS)).toMatchObject({ status: 'failed', lastError: `${CDS} did not answer within 0.2 s` })
	})

	test('without a budget each attempt is bounded by the signal of the caller', async () => {
		const { services } = setup()
		const controller = new AbortController()
		const signals: (AbortSignal | undefined)[] = []
		await services.request('simbad', (url, signal) => (signals.push(signal), Promise.resolve(url)), { signal: controller.signal })
		expect(signals).toEqual([controller.signal])
	})

	test('an error that is no unavailability, or an abort, asks no other host and marks none', async () => {
		const { services } = setup()
		const asked: string[] = []

		await expect(services.request('simbad', attempt([CDS], asked), { fallsOver: () => false })).rejects.toThrow(`${CDS} is down`)
		expect(asked).toEqual([CDS])

		const controller = new AbortController()
		controller.abort()
		await expect(services.request('simbad', attempt([CDS], asked), { signal: controller.signal })).rejects.toThrow()
		expect(asked).toEqual([CDS, CDS])
		expect(services.get('simbad').hosts.map((e) => e.status)).toEqual(['unknown', 'unknown'])
	})

	test('a custom URL replaces the built-in hosts until it is cleared', async () => {
		const { services, events } = setup()
		const asked: string[] = []

		const saved = await services.save('simbad', { url: ' https://mirror.example/ ' }, 0)
		expect(saved).toMatchObject({ status: 'saved', service: { config: { url: 'https://mirror.example/' }, revision: 1, hosts: [{ url: 'https://mirror.example/', status: 'unknown' }] } })
		expect(events.at(-1)?.service.revision).toBe(1)

		await expect(services.request('simbad', attempt(['https://mirror.example/'], asked))).rejects.toThrow('is down')
		expect(asked).toEqual(['https://mirror.example/'])

		expect(await services.save('simbad', { url: 'https://other.example/' }, 0)).toMatchObject({ status: 'conflict', service: { revision: 1 } })
		expect(await services.save('simbad', { url: '  ' }, 1)).toMatchObject({ status: 'saved', service: { config: {}, revision: 2 } })
		expect(services.urls('simbad')).toEqual([CDS, CFA])
	})
})

describe('routes', () => {
	type Handler = (req: Request & { params: Record<string, string> }) => Response | Promise<Response>

	// Calls a route of the online services.
	function call(services: OnlineServices, route: string, method: 'GET' | 'PUT', params: Record<string, string> = {}, body?: unknown) {
		const routes = createOnlineServicesRoutes(services) as unknown as Record<string, Record<string, Handler>>
		const req = Object.assign(new Request('http://localhost/', { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params })
		return Promise.resolve(routes[route][method](req))
	}

	test('lists, saves, refuses an outdated revision, and answers 404 for an unknown service', async () => {
		const { services } = setup()
		const list = (await (await call(services, '/api/settings/online-services', 'GET')).json()) as OnlineServiceState[]
		expect(list.map((e) => e.id)).toEqual(ONLINE_SERVICES.map((e) => e.id))

		const saved = await call(services, '/api/settings/online-services/:id', 'PUT', { id: 'vizier' }, { config: { url: 'https://vizier.example/' }, revision: 0 })
		expect(((await saved.json()) as OnlineServiceState).hosts.map((e) => e.url)).toEqual(['https://vizier.example/'])

		const conflict = await call(services, '/api/settings/online-services/:id', 'PUT', { id: 'vizier' }, { config: {}, revision: 0 })
		expect(conflict.status).toBe(409)
		expect((await call(services, '/api/settings/online-services/:id', 'GET', { id: 'nothing' })).status).toBe(404)
	})
})
