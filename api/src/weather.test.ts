import { afterEach, expect, test } from 'bun:test'
import { ConnectionManager } from './connection'
import { OperationRegistry } from './operations'
import { WeatherCommands } from './weather'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0).toReversed()) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 10000) {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeout) throw new Error('timeout')
		await Bun.sleep(20)
	}
}

// Simulator connection with its weather station connected.
async function setup() {
	const manager = new ConnectionManager()
	disposables.push(manager)
	const { id } = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const commands = new WeatherCommands(manager.devices, (connectionId) => manager.client(connectionId), operations)
	disposables.push(commands)
	const stationId = manager.devices.list(client).find((d) => d.type === 'weather')!.id
	manager.devices.switch(client, stationId, true)
	const station = manager.devices.device(client, 'weather', stationId)!
	await waitUntil(() => station.connected && station.updatePeriod !== undefined && operations.available(station))
	return { id, client, manager, commands, station, stationId }
}

test('reads a weather station, re-reads it on demand, and sets its update period', async () => {
	const { id, commands, station, stationId } = await setup()

	const state = commands.state(id, stationId)
	expect(state.status).toBe(200)
	expect(await state.json()).toMatchObject({ id: stationId, connected: true, humidity: expect.any(Number) })

	expect((await commands.refresh(id, stationId)).status).toBe(204)
	const period = station.updatePeriod!.value === 30 ? 45 : 30
	expect((await commands.setUpdatePeriod(id, stationId, { seconds: period })).status).toBe(204)
	expect(station.updatePeriod!.value).toBe(period)

	expect(commands.state(id, 'missing').status).toBe(404)
	expect((await commands.refresh(id, 'missing')).status).toBe(404)
})
