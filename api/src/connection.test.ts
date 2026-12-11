import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Focuser, Mount, Rotator, Wheel } from 'nebulosa/src/devices/indi/device'
import type { CameraSimulator } from 'nebulosa/src/devices/indi/simulator/camera'
import type { ClientSimulator } from 'nebulosa/src/devices/indi/simulator/client'
import type { FocuserSimulator } from 'nebulosa/src/devices/indi/simulator/focuser'
import { ConnectionCancelledError, type ConnectionEvent, ConnectionManager, connectionId, createConnectionRoutes } from './connection'
import type { DeviceEvent, DeviceSummary } from './devices'
import type { Equipment, EquipmentCreateRequest } from './equipment'
import { routes, websocket } from './index'
import type { ServerEvent } from './websocket'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0)) disposable[Symbol.dispose]()
})

async function waitFor(condition: () => boolean, timeout = 10000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

function newManager(simulatorDirectory?: string) {
	const manager = new ConnectionManager(simulatorDirectory)
	const events: ConnectionEvent[] = []
	const deviceEvents: DeviceEvent[] = []
	manager.listen((event) => (event.type.startsWith('connection:') ? events.push(event as ConnectionEvent) : deviceEvents.push(event as DeviceEvent)))
	disposables.push(manager)
	return { manager, events, deviceEvents }
}

// Fake indiserver: accepts sockets and can drop them from the server side.
function listenIndi() {
	const sockets = new Set<Bun.Socket>()
	const server = Bun.listen({
		hostname: '127.0.0.1',
		port: 0,
		socket: {
			open: (socket) => void sockets.add(socket),
			data: () => {},
			close: (socket) => void sockets.delete(socket),
		},
	})
	disposables.push({ [Symbol.dispose]: () => server.stop(true) })
	return { port: server.port, sockets }
}

describe('simulator connection', () => {
	test('is opened once and shared', async () => {
		const { manager, events } = newManager()
		const [a, b] = await Promise.all([manager.connect({ type: 'SIMULATOR' }), manager.connect({ type: 'SIMULATOR' })])
		const c = await manager.connect({ type: 'SIMULATOR' })

		expect(a).toEqual({ type: 'SIMULATOR', id: expect.any(String) })
		expect(b).toBe(a)
		expect(c).toBe(a)
		expect(events).toEqual([{ type: 'connection:open', connection: a }])
	})

	test('disconnect closes it once', async () => {
		const { manager, events } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })

		expect(manager.disconnect(id)).toBeTrue()
		expect(manager.disconnect(id)).toBeFalse()
		expect(events.at(-1)).toEqual({ type: 'connection:close', id, cause: 'requested' })
		expect(events).toHaveLength(2)
	})
})

describe('simulator devices', () => {
	test('are listed by managed type and attributed to the connection', async () => {
		const { manager, deviceEvents } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const devices = manager.devices.list(manager.client(id)!)

		expect(new Set(devices.map((d) => d.type))).toEqual(new Set(['camera', 'mount', 'focuser', 'wheel', 'rotator', 'dome', 'cover', 'flatPanel', 'weather', 'safetyMonitor']))
		expect(devices.every((d) => d.connectionId === id && !d.connected)).toBeTrue()
		expect(deviceEvents.filter((e) => e.type === 'device:added')).toHaveLength(devices.length)
	})

	test('a safety monitor reads safe only when it says so, and a weather station publishes what it reads', async () => {
		const { manager, deviceEvents } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const client = manager.client(id)! as ClientSimulator
		const listed = manager.devices.list(client)
		const monitor = listed.find((d) => d.type === 'safetyMonitor')!
		const station = listed.find((d) => d.type === 'weather')!
		manager.devices.switch(client, monitor.id, true)
		manager.devices.switch(client, station.id, true)
		const safety = () => manager.devices.state(client, 'safetyMonitor', monitor.id)
		const weather = () => manager.devices.state(client, 'weather', station.id)
		await waitFor(() => safety()?.connected === true && weather()?.temperature !== undefined)

		// The simulated monitor powers up with an unknown condition, which reads as unsafe.
		expect(safety()).toMatchObject({ connectionId: id, id: monitor.id, safe: false })
		client.sendSwitch({ device: monitor.name, name: 'SIMULATOR_SAFETY', elements: { SAFE: true } })
		await waitFor(() => safety()?.safe === true)
		expect(deviceEvents).toContainEqual({ type: 'safetyMonitor:updated', state: expect.objectContaining({ id: monitor.id, safe: true }) })
		client.sendSwitch({ device: monitor.name, name: 'SIMULATOR_SAFETY', elements: { WARNING: true } })
		await waitFor(() => safety()?.safe === false)

		expect(weather()).toMatchObject({ connected: true, humidity: expect.any(Number), windSpeed: expect.any(Number), rainRate: expect.any(Number), updatePeriod: { value: expect.any(Number) } })
		const direction = weather()!.windDirection!
		expect(direction).toBeGreaterThanOrEqual(0)
		expect(direction).toBeLessThan(360)

		// A disconnected monitor reads as unsafe whatever it said last.
		client.sendSwitch({ device: monitor.name, name: 'SIMULATOR_SAFETY', elements: { SAFE: true } })
		await waitFor(() => safety()?.safe === true)
		manager.devices.switch(client, monitor.id, false)
		await waitFor(() => safety()?.connected === false)
		expect(safety()?.safe).toBeFalse()
	})

	test('the safety status of a weather station is a safety monitor whose state is published as it is added', async () => {
		const { manager, deviceEvents } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const client = manager.client(id)! as ClientSimulator
		const station = manager.devices.list(client).find((d) => d.type === 'weather')!
		const hosted = () => manager.devices.list(client).find((d) => d.type === 'safetyMonitor' && d.hardwareId === station.hardwareId)

		expect(hosted()).toBeUndefined()
		manager.devices.switch(client, station.id, true)
		await waitFor(() => hosted() !== undefined)

		const monitor = hosted()!
		expect(monitor).toMatchObject({ connected: true, name: station.name })
		// Nothing changes after the station defined its safety status, so only the addition publishes it.
		expect(deviceEvents).toContainEqual({ type: 'safetyMonitor:updated', state: { connectionId: id, id: monitor.id, connected: true, hasSafety: true, safe: true } })

		client.sendNumber({ device: station.name, name: 'SIMULATOR_WEATHER', elements: { WEATHER_RAIN_HOUR: 1 } })
		await waitFor(() => manager.devices.state(client, 'safetyMonitor', monitor.id)?.safe === false)

		// Disconnecting the station takes its safety status away.
		manager.devices.switch(client, station.id, false)
		await waitFor(() => hosted() === undefined)
		expect(deviceEvents).toContainEqual({ type: 'device:removed', connectionId: id, id: monitor.id })
	})

	test('connect and disconnect publish the new state', async () => {
		const { manager, deviceEvents } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const client = manager.client(id)!
		const mount = manager.devices.list(client).find((d) => d.type === 'mount')!

		expect(manager.devices.switch(client, mount.id, true)).toBeTrue()
		await Bun.sleep(50)
		expect(manager.devices.list(client).find((d) => d.id === mount.id)?.connected).toBeTrue()
		// The mount defines its guide output once connected.
		expect(manager.devices.list(client).some((d) => d.type === 'guideOutput')).toBeTrue()
		expect(deviceEvents).toContainEqual({ type: 'device:updated', connectionId: id, id: mount.id, connected: true, state: expect.anything() })

		expect(manager.devices.switch(client, mount.id, false)).toBeTrue()
		await Bun.sleep(50)
		expect(manager.devices.list(client).find((d) => d.id === mount.id)?.connected).toBeFalse()
		expect(manager.devices.switch(client, 'unknown', true)).toBeFalse()
	})

	test('the camera reads the snooped devices and renders the sky catalog', async () => {
		const { manager } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const client = manager.client(id) as ClientSimulator
		const devices = manager.devices.list(client)
		const deviceId = (type: DeviceSummary['type']) => devices.find((d) => d.type === type)!.id

		for (const type of ['camera', 'mount', 'focuser', 'wheel', 'rotator'] as const) manager.devices.switch(client, deviceId(type), true)
		await Bun.sleep(50)

		const camera = manager.devices.camera(client, deviceId('camera'))!
		const mount = manager.devices.get(client, deviceId('mount'), 'mount') as Mount
		const focuser = manager.devices.get(client, deviceId('focuser'), 'focuser') as Focuser
		const wheel = manager.devices.get(client, deviceId('wheel'), 'wheel') as Wheel
		const rotator = manager.devices.get(client, deviceId('rotator'), 'rotator') as Rotator
		manager.devices.cameras.snoop(camera, mount, focuser, wheel, rotator)

		const simulator = client.get(camera.name) as CameraSimulator
		expect(simulator.activeMount?.name).toBe(mount.name)
		expect(simulator.activeFocuser?.name).toBe(focuser.name)
		expect(simulator.activeFilter?.name).toBe(wheel.name)
		expect(simulator.activeRotator?.name).toBe(rotator.name)
		expect(simulator.catalogSourceType).toBe('SKY')
		expect(simulator.telescopeFocalLength).toBe(50)
	})

	test('keep their ids across reconnects', async () => {
		const { manager } = newManager()
		const first = await manager.connect({ type: 'SIMULATOR' })
		const before = manager.devices.list(manager.client(first.id)!).map((d) => d.id)
		manager.disconnect(first.id)
		const second = await manager.connect({ type: 'SIMULATOR' })

		expect(manager.devices.list(manager.client(second.id)!).map((d) => d.id)).toEqual(before)
	})

	test('save their configuration and load it when connected again', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'nebulosa-simulators-'))
		disposables.push({ [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }) })

		const first = newManager(directory).manager
		const { id } = await first.connect({ type: 'SIMULATOR' })
		const client = first.client(id) as ClientSimulator
		const focuser = first.devices.list(client).find((d) => d.type === 'focuser')!
		first.devices.switch(client, focuser.id, true)
		await Bun.sleep(50)

		client.sendNumber({ device: focuser.name, name: 'SIMULATOR_BACKLASH', elements: { BACKLASH: 42 } })
		client.sendSwitch({ device: focuser.name, name: 'CONFIG', elements: { SAVE: true } })
		expect(readdirSync(directory)).toEqual([`${focuser.name}.json`])
		first[Symbol.dispose]()

		const second = newManager(directory).manager
		const reopened = await second.connect({ type: 'SIMULATOR' })
		const secondClient = second.client(reopened.id) as ClientSimulator
		expect((secondClient.get(focuser.name) as FocuserSimulator).backlash).toBe(0)
		second.devices.switch(secondClient, focuser.id, true)
		await Bun.sleep(50)

		expect((secondClient.get(focuser.name) as FocuserSimulator).backlash).toBe(42)
	})

	test('are removed when the connection closes', async () => {
		const { manager, deviceEvents } = newManager()
		const { id } = await manager.connect({ type: 'SIMULATOR' })
		const client = manager.client(id)!
		const count = manager.devices.list(client).length
		manager.disconnect(id)

		expect(manager.devices.list(client)).toBeEmpty()
		expect(deviceEvents.filter((e) => e.type === 'device:removed')).toHaveLength(count)
	})
})

describe('indi connection', () => {
	test('is deduplicated by endpoint', async () => {
		const { port, sockets } = listenIndi()
		const { manager, events } = newManager()
		const a = await manager.connect({ type: 'INDI', host: '127.0.0.1', port })
		const b = await manager.connect({ type: 'INDI', host: '127.0.0.1', port })

		expect(a).toEqual({ type: 'INDI', host: '127.0.0.1', port, id: expect.any(String) })
		expect(b).toBe(a)
		expect(events).toHaveLength(1)
		await Bun.sleep(50)
		expect(sockets.size).toBe(1)

		expect(manager.disconnect(a.id)).toBeTrue()
		await Bun.sleep(50)
		expect(events).toEqual([
			{ type: 'connection:open', connection: a },
			{ type: 'connection:close', id: a.id, cause: 'requested' },
		])
	})

	test('publishes a close initiated by the server once', async () => {
		const { port, sockets } = listenIndi()
		const { manager, events } = newManager()
		const { id } = await manager.connect({ type: 'INDI', host: '127.0.0.1', port })
		await Bun.sleep(50)

		for (const socket of sockets) socket.end()
		await Bun.sleep(100)

		expect(events.at(-1)).toEqual({ type: 'connection:close', id, cause: 'lost' })
		expect(events).toHaveLength(2)
		expect(manager.disconnect(id)).toBeFalse()
	})

	test('rejects an unreachable server', async () => {
		const listener = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data: () => {} } })
		const port = listener.port
		listener.stop(true)
		const { manager, events } = newManager()

		const error = await manager.connect({ type: 'INDI', host: '127.0.0.1', port }).catch((e: unknown) => e)

		expect(error).toBeInstanceOf(Error)
		expect((error as Error).message).toBe(`Unable to connect to INDI server at 127.0.0.1:${port}`)
		await Bun.sleep(50)
		expect(events).toBeEmpty()
	})
})

describe('routes', () => {
	test('connect, broadcast, and disconnect over HTTP', async () => {
		const server = Bun.serve({ hostname: '127.0.0.1', port: 0, routes, websocket })
		disposables.push({ [Symbol.dispose]: () => void server.stop(true) })

		const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/ws`)
		const messages: ServerEvent[] = []
		ws.addEventListener('message', (message: MessageEvent<string>) => messages.push(JSON.parse(message.data) as ServerEvent))
		await new Promise((resolve) => {
			ws.addEventListener('open', resolve)
		})
		disposables.push({ [Symbol.dispose]: () => ws.close() })

		const post = (body: string) => fetch(`${server.url}api/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })

		const save = (id: string, body: object) => fetch(`${server.url}api/saved-connections/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: id, revision: 0, ...body }) })
		expect((await save('http-indi', { type: 'INDI', host: '', port: 7624 })).status).toBe(200)
		expect((await save('http-simulator', { type: 'SIMULATOR', host: '', port: 0 })).status).toBe(200)

		expect((await post(JSON.stringify({ savedConnectionId: 'http-indi' }))).status).toBe(502)
		expect((await post(JSON.stringify({ savedConnectionId: 'unknown' }))).status).toBe(404)

		const response = await post(JSON.stringify({ savedConnectionId: 'http-simulator' }))
		expect(response.status).toBe(200)
		const status = (await response.json()) as { id: string }

		expect(await (await fetch(`${server.url}api/connections`)).json()).toEqual([{ type: 'SIMULATOR', savedConnectionId: 'http-simulator', id: status.id, state: 'open' }])

		const devices = (await (await fetch(`${server.url}api/connections/${status.id}/devices`)).json()) as DeviceSummary[]
		const camera = devices.find((d) => d.type === 'camera')!
		const deviceUrl = `${server.url}api/connections/${status.id}/devices/${camera.id}`
		expect(camera.connected).toBeFalse()
		expect((await fetch(`${deviceUrl}/connect`, { method: 'POST' })).status).toBe(202)
		expect((await fetch(`${server.url}api/connections/${status.id}/devices/unknown/connect`, { method: 'POST' })).status).toBe(404)
		expect((await fetch(`${server.url}api/connections/unknown/devices`)).status).toBe(404)
		await Bun.sleep(50)
		expect(messages).toContainEqual({ type: 'device:updated', connectionId: status.id, id: camera.id, connected: true, state: expect.anything() })
		// Connecting a device links it to no equipment; the operator links it.
		const listed = async () => ((await (await fetch(`${server.url}api/connections/${status.id}/devices`)).json()) as DeviceSummary[]).find((d) => d.id === camera.id)!
		expect((await listed()).equipmentId).toBeUndefined()
		expect((await fetch(`${server.url}api/profiles/http-profile`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'HTTP', connectionIds: ['http-simulator'], activeSiteId: null, sortOrder: 0, revision: 0 }) })).status).toBe(200)
		const created = await fetch(`${server.url}api/equipment/create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connectionId: status.id, deviceId: camera.id, profileId: 'http-profile' } satisfies EquipmentCreateRequest) })
		expect(created.status).toBe(200)
		const connected = await listed()
		expect(connected.equipmentId).toBe(((await created.json()) as Equipment).id)
		expect(messages).toContainEqual({ type: 'equipment:resolved', resolution: expect.objectContaining({ connectionId: status.id, hardwareId: camera.hardwareId, status: 'resolved', equipmentId: connected.equipmentId }) })

		expect((await fetch(`${server.url}api/connections/${status.id}`, { method: 'DELETE' })).status).toBe(204)
		expect((await fetch(`${server.url}api/connections/${status.id}`, { method: 'DELETE' })).status).toBe(404)

		await Bun.sleep(50)
		expect(messages.filter((m) => m.type.startsWith('connection:'))).toEqual([
			{ type: 'connection:open', connection: { type: 'SIMULATOR', savedConnectionId: 'http-simulator', id: status.id } },
			{ type: 'connection:close', id: status.id, cause: 'requested' },
		])
		expect(messages.filter((m) => m.type === 'device:removed').length).toBeGreaterThanOrEqual(devices.length)
		expect(await (await fetch(`${server.url}api/connections`)).json()).toEqual([])
	})
})

test('a listener that throws does not keep the event from the listeners after it', async () => {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const received: string[] = []
	manager.listen(() => {
		throw new Error('listener failure')
	})
	manager.listen((event) => received.push(event.type))
	const error = console.error
	console.error = () => {}

	try {
		await manager.connect({ type: 'SIMULATOR' })
	} finally {
		console.error = error
	}

	expect(received).toContain('connection:open')
})

test('the route tells a cancelled opening apart from an endpoint it cannot reach', async () => {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const routes = createConnectionRoutes(
		manager,
		(id) => (id === 'sim' ? { type: 'SIMULATOR', host: '', port: 0 } : undefined),
		() => [],
		() => [],
	)
	const post = () => Promise.resolve(routes['/api/connections'].POST(new Request('http://localhost/api/connections', { method: 'POST', body: JSON.stringify({ savedConnectionId: 'sim' }) }) as never))
	const connect = spyOn(manager, 'connect')

	try {
		connect.mockRejectedValueOnce(new ConnectionCancelledError('The connection was closed while it opened'))
		const cancelled = await post()
		expect(cancelled.status).toBe(409)
		expect(await cancelled.json()).toMatchObject({ code: 'cancelled' })

		connect.mockRejectedValueOnce(new Error('connection refused'))
		const unreachable = await post()
		expect(unreachable.status).toBe(502)
		expect(await unreachable.json()).toMatchObject({ code: 'unreachable' })
	} finally {
		connect.mockRestore()
	}
})

test('the route opens the endpoint of a saved connection, which the connection remembers, and refuses an unknown one', async () => {
	const { manager } = newManager()
	const saved = { indi: { type: 'INDI', host: ' observatory.local ', port: 7624 }, sim: { type: 'SIMULATOR', host: '', port: 0 } } as const
	const routes = createConnectionRoutes(
		manager,
		(id) => saved[id as keyof typeof saved],
		() => [],
		() => [],
	)
	const post = (savedConnectionId: string) => Promise.resolve(routes['/api/connections'].POST(new Request('http://localhost/api/connections', { method: 'POST', body: JSON.stringify({ savedConnectionId }) }) as never))

	const missing = await post('missing')
	expect(missing.status).toBe(404)
	expect(await missing.json()).toMatchObject({ code: 'notFound' })

	const connect = spyOn(manager, 'connect')

	try {
		connect.mockRejectedValueOnce(new Error('connection refused'))
		await post('indi')
		expect(connect).toHaveBeenLastCalledWith({ type: 'INDI', host: 'observatory.local', port: 7624, savedConnectionId: 'indi' })
	} finally {
		connect.mockRestore()
	}

	const opened = await post('sim')
	expect(opened.status).toBe(200)
	const status = (await opened.json()) as { id: string }
	expect(status).toMatchObject({ type: 'SIMULATOR', savedConnectionId: 'sim' })
	expect(manager.status(status.id)).toMatchObject({ type: 'SIMULATOR', savedConnectionId: 'sim' })
	expect(manager.status('missing')).toBeUndefined()
})

test('a disconnect while a connection opens cancels it, and a disposed registry keeps none it was opening', async () => {
	const manager = new ConnectionManager()
	const events: string[] = []
	manager.listen((event) => events.push(event.type))

	const opening = manager.connect({ type: 'SIMULATOR' })
	expect(manager.disconnect(connectionId({ type: 'SIMULATOR' }))).toBeTrue()
	await expect(opening).rejects.toBeInstanceOf(ConnectionCancelledError)
	expect(manager.list()).toEqual([])
	expect(events).not.toContain('connection:open')

	const disposed = manager.connect({ type: 'SIMULATOR' })
	manager[Symbol.dispose]()
	await expect(disposed).rejects.toBeInstanceOf(ConnectionCancelledError)
	expect(manager.list()).toEqual([])
})

describe('reconnection', () => {
	// Waits until a condition holds.
	async function until(condition: () => boolean, timeout = 10000) {
		const start = Date.now()
		while (!condition()) {
			if (Date.now() - start > timeout) throw new Error('timeout')
			await Bun.sleep(10)
		}
	}

	test('a lost connection of a saved connection opens again under the same id, and the store keeps it open', async () => {
		const { port, sockets } = listenIndi()
		const manager = new ConnectionManager(undefined, { reconnectDelays: [20] })
		disposables.push(manager)
		const events: ConnectionEvent[] = []
		manager.listen((event) => event.type.startsWith('connection:') && events.push(event as ConnectionEvent))
		const store = { opened: [] as string[], closed: [] as string[] }
		manager.persist({ opened: (id) => store.opened.push(id), closed: (id) => store.closed.push(id) })

		const status = await manager.connect({ type: 'INDI', host: '127.0.0.1', port, savedConnectionId: 'pi' })
		expect(store.opened).toEqual(['pi'])
		await until(() => sockets.size === 1)
		for (const socket of sockets) socket.end()

		await until(() => events.filter((event) => event.type === 'connection:open').length === 2)
		expect(events.map((event) => event.type)).toEqual(['connection:open', 'connection:close', 'connection:reconnecting', 'connection:open'])
		expect(events[1]).toEqual({ type: 'connection:close', id: status.id, cause: 'lost' })
		expect(events[2]).toMatchObject({ type: 'connection:reconnecting', connection: { id: status.id, savedConnectionId: 'pi' }, attempt: 1 })
		expect(manager.status(status.id)).toMatchObject({ id: status.id, savedConnectionId: 'pi' })
		// A loss is no close on request: the saved connection stays open for the next start.
		expect(store.closed).toEqual([])
	})

	test('a reconnection retries with the next delay, is listed, and a close on request stops it', async () => {
		const manager = new ConnectionManager(undefined, { reconnectDelays: [10, 30] })
		disposables.push(manager)
		const events: ConnectionEvent[] = []
		manager.listen((event) => event.type.startsWith('connection:') && events.push(event as ConnectionEvent))
		const closed: string[] = []
		manager.persist({ opened: () => {}, closed: (id) => closed.push(id) })
		// No server listens on port 1.
		const request = { type: 'INDI', host: '127.0.0.1', port: 1, savedConnectionId: 'pi' } as const
		const id = connectionId(request)

		manager.reconnect(request)
		await until(() => events.some((event) => event.type === 'connection:reconnecting' && event.attempt === 3))
		const attempts = events.flatMap((event) => (event.type === 'connection:reconnecting' ? [event.attempt] : []))
		expect(attempts.slice(0, 3)).toEqual([1, 2, 3])
		expect(manager.entries()).toEqual([{ ...request, id, state: 'reconnecting', attempt: expect.any(Number), nextAt: expect.any(Number) }])
		expect(manager.list()).toEqual([])

		expect(manager.disconnect(id)).toBeTrue()
		expect(events.at(-1)).toEqual({ type: 'connection:close', id, cause: 'requested' })
		expect(closed).toEqual(['pi'])
		expect(manager.entries()).toEqual([])
		const count = events.length
		await Bun.sleep(100)
		expect(events).toHaveLength(count)
	})

	test('a connection opened for no saved connection is not opened again', async () => {
		const { port, sockets } = listenIndi()
		const manager = new ConnectionManager(undefined, { reconnectDelays: [10] })
		disposables.push(manager)
		const events: ConnectionEvent[] = []
		manager.listen((event) => event.type.startsWith('connection:') && events.push(event as ConnectionEvent))
		await manager.connect({ type: 'INDI', host: '127.0.0.1', port })
		await until(() => sockets.size === 1)
		for (const socket of sockets) socket.end()
		await Bun.sleep(100)
		expect(events.map((event) => event.type)).toEqual(['connection:open', 'connection:close'])
	})
})
