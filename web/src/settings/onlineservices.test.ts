import { describe, expect, test } from 'bun:test'
import type { OnlineServiceHost, OnlineServiceState } from 'api'
import { displayOf, handleOnlineServiceEvent, type OnlineServicesState, refreshOnlineServices, sameConfig, saveOnlineService } from './onlineservices'

// A service with hosts of the given statuses and a revision.
function service(statuses: readonly OnlineServiceHost['status'][], revision = 0, url?: string): OnlineServiceState {
	return {
		id: 'simbad',
		name: 'SIMBAD',
		owner: 'CDS',
		use: 'Annotation.',
		urlKind: 'base',
		urls: ['https://a/', 'https://b/'],
		config: url ? { url } : {},
		revision,
		hosts: statuses.map((status, i) => ({ url: `https://${i}/`, status })),
	}
}

describe('online services', () => {
	test('the state shown of a service', () => {
		expect(displayOf(service(['unknown', 'unknown']))).toBe('notAsked')
		expect(displayOf(service(['ok', 'unknown']))).toBe('answering')
		expect(displayOf(service(['ok', 'failed']))).toBe('mirror')
		expect(displayOf(service(['failed', 'unknown']))).toBe('failing')
		expect(displayOf(service(['failed', 'failed']))).toBe('failing')
	})

	test('a blank URL is no URL', () => {
		expect(sameConfig({}, { url: '  ' })).toBeTrue()
		expect(sameConfig({ url: 'https://a/' }, {})).toBeFalse()
	})

	test('an event of the same or a later revision replaces the service, an older one is dropped', async () => {
		const state: OnlineServicesState = { services: [], loading: false }
		await refreshOnlineServices(state, () => Promise.resolve(Response.json([service(['unknown'], 1)])))
		handleOnlineServiceEvent(state, { type: 'onlineService:updated', service: service(['ok'], 1) })
		expect(state.services[0].hosts[0].status).toBe('ok')
		handleOnlineServiceEvent(state, { type: 'onlineService:updated', service: service(['failed'], 0) })
		expect(state.services[0].hosts[0].status).toBe('ok')
	})

	test('a refused save keeps the newer settings of the server', async () => {
		const state: OnlineServicesState = { services: [service(['unknown'], 1)], loading: false }
		const newer = service(['unknown'], 2, 'https://mirror/')
		const result = await saveOnlineService(state, 'simbad', { url: 'https://other/' }, 1, () => Promise.resolve(Response.json({ error: 'changed', code: 'conflict', service: newer }, { status: 409 })))
		expect(result).toEqual({ status: 'conflict' })
		expect(state.services[0].config.url).toBe('https://mirror/')
	})
})
