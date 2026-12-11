import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { connect, type ConnectionState, dependentLabel, disconnect, discoverAlpacaServers, discoveredDevices, fillFromDiscovered, handleConnectionEvent, highlightConnection, reconnectionText, refreshServers, removeConnection, saveConnection, serverOf } from './connection'

function newState(): ConnectionState {
	return { open: true, connections: [], servers: [], reconnecting: {}, errors: {} }
}

describe('save connection', () => {
	test('adds a trimmed connection and selects it', () => {
		const state = newState()
		const saved = saveConnection(state, { name: ' Observatory ', host: ' 192.168.0.10 ', port: 7624, type: 'INDI' })

		expect(saved).toEqual({ id: expect.any(String), name: 'Observatory', host: '192.168.0.10', port: 7624, type: 'INDI' })
		expect(state.connections).toEqual([saved!])
		expect(state.selected).toBe(saved!.id)
	})

	test('rejects blank name or host', () => {
		const state = newState()

		expect(saveConnection(state, { name: '  ', host: 'localhost', port: 7624, type: 'INDI' })).toBeUndefined()
		expect(saveConnection(state, { name: 'Local', host: '', port: 7624, type: 'INDI' })).toBeUndefined()
		expect(state.connections).toBeEmpty()
	})

	test('accepts a blank host for a simulator', () => {
		const state = newState()

		expect(saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })).toEqual({ id: expect.any(String), name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })
	})

	test('replaces the connection with the given id in place', () => {
		const state = newState()
		const a = saveConnection(state, { name: 'A', host: 'a', port: 1, type: 'INDI' })!
		const b = saveConnection(state, { name: 'B', host: 'b', port: 2, type: 'INDI' })!
		const edited = saveConnection(state, { name: 'A2', host: 'a2', port: 11111, type: 'ALPACA' }, a.id)

		expect(edited).toEqual({ id: a.id, name: 'A2', host: 'a2', port: 11111, type: 'ALPACA' })
		expect(state.connections.map((c) => c.id)).toEqual([a.id, b.id])
		expect(state.selected).toBe(a.id)
	})
})

describe('remove connection', () => {
	test('removes the connection and clears the highlight instead of moving it to another one', () => {
		const state = newState()
		const a = saveConnection(state, { name: 'A', host: 'a', port: 1, type: 'INDI' })!
		const b = saveConnection(state, { name: 'B', host: 'b', port: 2, type: 'SIMULATOR' })!

		removeConnection(state, b.id)
		expect(state.connections).toEqual([a])
		expect(state.selected).toBeUndefined()

		removeConnection(state, a.id)
		expect(state.connections).toBeEmpty()
		expect(state.selected).toBeUndefined()
	})

	test('keeps the highlight of another connection', () => {
		const state = newState()
		const a = saveConnection(state, { name: 'A', host: 'a', port: 1, type: 'INDI' })!
		const b = saveConnection(state, { name: 'B', host: 'b', port: 2, type: 'INDI' })!
		highlightConnection(state, a.id)

		removeConnection(state, b.id)
		expect(state.selected).toBe(a.id)
	})
})

describe('highlight connection', () => {
	test('highlights a saved connection and ignores an absent or unknown one', () => {
		const state = newState()
		const a = saveConnection(state, { name: 'A', host: 'a', port: 1, type: 'INDI' })!
		saveConnection(state, { name: 'B', host: 'b', port: 2, type: 'INDI' })

		highlightConnection(state, a.id)
		expect(state.selected).toBe(a.id)

		highlightConnection(state, undefined)
		highlightConnection(state, 'gone')
		expect(state.selected).toBe(a.id)
	})
})

describe('server of a connection', () => {
	test('matches the endpoint, ignoring host case', () => {
		const servers = [
			{ type: 'INDI', host: 'pi.local', port: 7624, id: 's1' },
			{ type: 'SIMULATOR', id: 's2' },
		] as const

		expect(serverOf(servers, { name: 'Pi', host: 'PI.local', port: 7624, type: 'INDI' })?.id).toBe('s1')
		expect(serverOf(servers, { name: 'Pi', host: 'pi.local', port: 7625, type: 'INDI' })).toBeUndefined()
		expect(serverOf(servers, { name: 'Sim', host: '', port: 0, type: 'SIMULATOR' })?.id).toBe('s2')
		expect(serverOf(servers, undefined)).toBeUndefined()
	})

	test('prefers the server connection opened for the saved connection over one of the same endpoint', () => {
		const servers = [
			{ type: 'INDI', host: 'pi.local', port: 7624, id: 's1' },
			{ type: 'INDI', host: 'pi.local', port: 7624, id: 's2', savedConnectionId: 'saved' },
		] as const

		expect(serverOf(servers, { id: 'saved', name: 'Pi', host: 'pi.local', port: 7624, type: 'INDI' })?.id).toBe('s2')
		expect(serverOf(servers, { id: 'other', name: 'Pi', host: 'pi.local', port: 7624, type: 'INDI' })?.id).toBe('s1')
	})
})

describe('connect and disconnect', () => {
	const fetchSpy = spyOn(globalThis, 'fetch')

	afterEach(() => fetchSpy.mockReset())

	test('connect records the open server connection and ignores repeated clicks', async () => {
		const state = newState()
		const sim = saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })!
		fetchSpy.mockResolvedValue(Response.json({ type: 'SIMULATOR', id: 'server-1' }))

		const pending = connect(state, sim)
		expect(state.loading).toEqual({ kind: 'connect', connectionId: sim.id })
		await Promise.all([pending, connect(state, sim)])

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)).toEqual({ savedConnectionId: sim.id })
		expect(state.servers).toEqual([{ type: 'SIMULATOR', id: 'server-1' }])
		expect(state.loading).toBeUndefined()
	})

	test('connect stores the server error', async () => {
		const state = newState()
		const indi = saveConnection(state, { name: 'Pi', host: 'pi.local', port: 7624, type: 'INDI' })!
		fetchSpy.mockResolvedValue(Response.json({ error: 'Unable to connect' }, { status: 502 }))

		await connect(state, indi)

		expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)).toEqual({ savedConnectionId: indi.id })
		expect(state.servers).toBeEmpty()
		expect(state.errors).toEqual({ [indi.id]: 'Unable to connect' })
	})

	test('a late connect answer never brings back a connection another tab closed meanwhile', async () => {
		const state = newState()
		const sim = saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })!
		const answer = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValue(answer.promise)

		const pending = connect(state, sim)
		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'server-1' } })
		handleConnectionEvent(state, { type: 'connection:close', id: 'server-1', cause: 'requested' })
		answer.resolve(Response.json({ type: 'SIMULATOR', id: 'server-1' }))
		await pending

		expect(state.servers).toBeEmpty()
	})

	test('a late disconnect answer never closes a connection another tab opened again meanwhile', async () => {
		const state = newState()
		const sim = saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })!
		state.servers = [{ type: 'SIMULATOR', id: 'server-1' }]
		const answer = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValue(answer.promise)

		const pending = disconnect(state, sim)
		handleConnectionEvent(state, { type: 'connection:close', id: 'server-1', cause: 'requested' })
		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'server-1' } })
		answer.resolve(new Response(null, { status: 204 }))
		await pending

		expect(state.servers).toEqual([{ type: 'SIMULATOR', id: 'server-1' }])
	})

	test('disconnect forgets the server connection, also when the server no longer has it', async () => {
		for (const status of [204, 404]) {
			const state = newState()
			const sim = saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })!
			state.servers = [{ type: 'SIMULATOR', id: 'server-1' }]
			fetchSpy.mockResolvedValue(new Response(null, { status }))

			await disconnect(state, sim)

			expect(fetchSpy).toHaveBeenLastCalledWith('/api/connections/server-1', { method: 'DELETE' })
			expect(state.servers).toBeEmpty()
			expect(state.errors).toEqual({})
		}
	})

	test('a disconnect the server refuses for its dependents waits for a forced one', async () => {
		const state = newState()
		const sim = saveConnection(state, { name: 'Sim', host: '', port: 7624, type: 'SIMULATOR' })!
		state.servers = [{ type: 'SIMULATOR', id: 'server-1' }]
		const dependents = [{ kind: 'operation', activity: 'camera.capture', devices: ['CCD'] }]
		fetchSpy.mockResolvedValueOnce(Response.json({ error: 'Work still depends on this connection', code: 'dependents', dependents }, { status: 409 }))

		expect(await disconnect(state, sim)).toBeFalse()
		expect(state.servers).toHaveLength(1)
		expect(state.errors).toEqual({})
		expect(state.guarded).toEqual({ connectionId: sim.id, dependents } as never)

		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 204 }))
		expect(await disconnect(state, sim, true)).toBeTrue()
		expect(fetchSpy).toHaveBeenLastCalledWith('/api/connections/server-1?force=true', { method: 'DELETE' })
		expect(state.guarded).toBeUndefined()
		expect(state.servers).toBeEmpty()
	})

	test('dependents are named by what they are and the devices they use', () => {
		expect(dependentLabel({ kind: 'operation', activity: 'camera.capture', devices: ['CCD', 'Wheel'] })).toBe('Capture: CCD, Wheel')
		expect(dependentLabel({ kind: 'reservation', activity: 'safety', devices: ['Mount'] })).toBe('Safety shutdown: Mount')
		expect(dependentLabel({ kind: 'domeSlaving', devices: ['Dome'] })).toBe('Dome slaving: Dome')
	})
})

describe('connection events', () => {
	test('open and close update the server connections once', () => {
		const state = newState()

		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'server-1' } })
		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'server-1' } })
		handleConnectionEvent(state, { type: 'connection:close', id: 'server-2', cause: 'requested' })
		expect(state.servers).toEqual([{ type: 'SIMULATOR', id: 'server-1' }])

		handleConnectionEvent(state, { type: 'connection:close', id: 'server-1', cause: 'requested' })
		expect(state.servers).toBeEmpty()
	})
})

describe('connection errors', () => {
	test('belong to their connection and clear when it opens or is edited', () => {
		const state = newState()
		const a = saveConnection(state, { name: 'A', host: 'a', port: 1, type: 'INDI' })!
		const b = saveConnection(state, { name: 'B', host: 'b', port: 2, type: 'INDI' })!
		state.errors[a.id] = 'refused'
		state.errors[b.id] = 'timeout'

		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'INDI', host: 'A', port: 1, id: 's-a' } })
		expect(state.errors).toEqual({ [b.id]: 'timeout' })

		saveConnection(state, { name: 'B', host: 'b2', port: 2, type: 'INDI' }, b.id)
		expect(state.errors).toEqual({})
	})
})

describe('refresh', () => {
	test('a connection opened or closed while the list is fetched stays as the event left it', async () => {
		const state = newState()
		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'closing' } as never })
		const answer = Promise.withResolvers<Response>()
		const refreshed = refreshServers(state, () => answer.promise)

		handleConnectionEvent(state, { type: 'connection:open', connection: { type: 'SIMULATOR', id: 'opened' } as never })
		handleConnectionEvent(state, { type: 'connection:close', id: 'closing', cause: 'requested' })
		answer.resolve(
			Response.json([
				{ type: 'SIMULATOR', id: 'closing', state: 'open' },
				{ type: 'SIMULATOR', id: 'other', state: 'open' },
			]),
		)
		await refreshed

		expect(state.servers.map(({ id }) => id)).toEqual(['other', 'opened'])
	})
})

describe('alpaca discovery', () => {
	const server = { host: '192.168.0.20', port: 11111, name: 'Observatory', devices: [] }

	test('fills the endpoint and the name of an unnamed form', () => {
		expect(fillFromDiscovered({ name: ' ', host: '', port: 7624, type: 'ALPACA' }, server)).toEqual({ name: 'Observatory', host: '192.168.0.20', port: 11111, type: 'ALPACA' })
		expect(fillFromDiscovered({ name: '', host: '', port: 7624, type: 'ALPACA' }, { ...server, name: undefined }).name).toBe('192.168.0.20:11111')
	})

	test('describes the devices by count and kind', () => {
		expect(discoveredDevices([])).toBe('No devices listed')
		expect(
			discoveredDevices([
				{ name: 'Main', type: 'camera' },
				{ name: 'Guide', type: 'camera' },
				{ name: 'Mount', type: 'telescope' },
			]),
		).toBe('3 devices: Camera, Mount')
	})

	test('rejects with the message of a failed search', async () => {
		const request = () => Promise.resolve(Response.json({ error: 'Unable to bind', code: 'discoveryFailed' }, { status: 500 }))
		await expect(discoverAlpacaServers(undefined, request)).rejects.toThrow('Unable to bind')
		expect(await discoverAlpacaServers(undefined, () => Promise.resolve(Response.json([server])))).toEqual([server])
	})
})

describe('reconnection', () => {
	test('a lost connection the server opens again is kept apart until it opens or is closed', () => {
		const state = newState()
		const connection = { type: 'INDI', host: 'pi', port: 7624, savedConnectionId: 's1', id: 'server' } as const
		handleConnectionEvent(state, { type: 'connection:open', connection })
		handleConnectionEvent(state, { type: 'connection:close', id: 'server', cause: 'lost' })
		handleConnectionEvent(state, { type: 'connection:reconnecting', connection, attempt: 2, nextAt: 10000 })
		expect(state.servers).toEqual([])
		expect(state.reconnecting.server).toEqual({ connection, attempt: 2, nextAt: 10000 })
		expect(reconnectionText(state.reconnecting.server, 4500)).toBe('Reconnecting (attempt 2, next in 6 s)')

		handleConnectionEvent(state, { type: 'connection:open', connection })
		expect(state.reconnecting).toEqual({})
		expect(state.servers.map(({ id }) => id)).toEqual(['server'])
	})

	test('a refresh lists the open connections and those being opened again apart', async () => {
		const state = newState()
		await refreshServers(state, () =>
			Promise.resolve(
				Response.json([
					{ type: 'SIMULATOR', id: 'open', state: 'open' },
					{ type: 'INDI', host: 'pi', port: 7624, id: 'lost', state: 'reconnecting', attempt: 1, nextAt: 5 },
				]),
			),
		)
		expect(state.servers).toEqual([{ type: 'SIMULATOR', id: 'open' }])
		expect(state.reconnecting.lost).toEqual({ connection: { type: 'INDI', host: 'pi', port: 7624, id: 'lost' }, attempt: 1, nextAt: 5 })
	})

	test('closing a connection being opened again stops it on the server', async () => {
		const state = newState()
		const saved = saveConnection(state, { name: 'Pi', host: 'pi', port: 7624, type: 'INDI' })!
		state.reconnecting.server = { connection: { type: 'INDI', host: 'pi', port: 7624, savedConnectionId: saved.id, id: 'server' }, attempt: 1, nextAt: 0 }
		const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))

		try {
			expect(await disconnect(state, saved)).toBeTrue()
			expect(fetchSpy).toHaveBeenCalledWith('/api/connections/server', { method: 'DELETE' })
			expect(state.reconnecting).toEqual({})
		} finally {
			fetchSpy.mockRestore()
		}
	})
})
