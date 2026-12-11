import { expect, test } from 'bun:test'
import type { IndiDeviceSummary } from 'api'
import { proxy } from 'valtio'
import { handleIndiDirectoryEvent, type IndiDirectoryState, refreshIndiDirectory, watchIndiDirectory } from './directory'

function device(hardwareId: string, connectionId = 'c', connected?: boolean): IndiDeviceSummary {
	return { connectionId, hardwareId, name: hardwareId, connected }
}

test('lists the watched connection, replaying the events received while it loads', async () => {
	const state = proxy<IndiDirectoryState>({ watched: [], devices: [], loading: false })
	const { promise, resolve } = Promise.withResolvers<Response>()
	const urls: string[] = []
	const request = ((url: string) => {
		urls.push(url)
		return promise
	}) as typeof fetch

	watchIndiDirectory(state, ['c'], request)
	expect(state.loading).toBeTrue()
	handleIndiDirectoryEvent(state, { type: 'indi:deviceAdded', device: device('relay') }, request)
	handleIndiDirectoryEvent(state, { type: 'indi:deviceAdded', device: device('other', 'x') }, request)
	resolve(Response.json([device('mount', 'c', true)]))
	await Promise.resolve()
	await Bun.sleep(0)

	expect(urls).toEqual(['/api/connections/c/indi/devices'])
	expect(state.loading).toBeFalse()
	expect(state.devices.map((d) => d.hardwareId)).toEqual(['mount', 'relay'])

	handleIndiDirectoryEvent(state, { type: 'indi:deviceUpdated', device: device('relay', 'c', true) }, request)
	handleIndiDirectoryEvent(state, { type: 'indi:deviceRemoved', connectionId: 'c', hardwareId: 'mount' }, request)
	expect(state.devices).toEqual([device('relay', 'c', true)])

	handleIndiDirectoryEvent(state, { type: 'connection:close', id: 'c', cause: 'requested' }, request)
	expect(state.devices).toEqual([])
})

test('events received during a failed listing are never replayed onto a later one', async () => {
	const state = proxy<IndiDirectoryState>({ watched: [], devices: [], loading: false })
	const failed = Promise.withResolvers<Response>()
	const answers = [failed.promise, Promise.resolve(Response.json([]))]
	const request = (() => answers.shift()!) as unknown as typeof fetch

	watchIndiDirectory(state, ['c'], request)
	handleIndiDirectoryEvent(state, { type: 'indi:deviceAdded', device: device('ghost') }, request)
	failed.reject(new TypeError('fetch failed'))
	await Bun.sleep(0)

	await refreshIndiDirectory(state, request)
	expect(state.devices).toEqual([])
})

test('a refused listing lists no device', async () => {
	const state = proxy<IndiDirectoryState>({ watched: ['s'], devices: [device('stale', 's')], loading: false })
	await refreshIndiDirectory(state, () => Promise.resolve(Response.json({ error: 'no', code: 'notFound' }, { status: 404 })))
	expect(state.devices).toEqual([])
})

test('lists every watched connection in its order, fetching only one newly watched and forgetting one left', async () => {
	const state = proxy<IndiDirectoryState>({ watched: [], devices: [], loading: false })
	const urls: string[] = []
	const request = ((url: string) => {
		urls.push(url)
		return Promise.resolve(Response.json(url.includes('/d/') ? [device('focuser', 'd')] : [device('mount', 'e')]))
	}) as typeof fetch

	watchIndiDirectory(state, ['d'], request)
	await Bun.sleep(0)
	watchIndiDirectory(state, ['e', 'd'], request)
	await Bun.sleep(0)

	expect(urls).toEqual(['/api/connections/d/indi/devices', '/api/connections/e/indi/devices'])
	expect(state.devices).toEqual([device('mount', 'e'), device('focuser', 'd')])

	handleIndiDirectoryEvent(state, { type: 'indi:deviceAdded', device: device('relay', 'e') }, request)
	expect(state.devices.map((d) => d.hardwareId)).toEqual(['mount', 'relay', 'focuser'])

	handleIndiDirectoryEvent(state, { type: 'connection:close', id: 'e', cause: 'requested' }, request)
	expect(state.devices).toEqual([device('focuser', 'd')])

	watchIndiDirectory(state, ['e'], request)
	expect(state.devices).toEqual([])
	expect(urls).toHaveLength(2)
})
