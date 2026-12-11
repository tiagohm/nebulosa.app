import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolveConnected } from './commands'
import { ConnectionManager } from './connection'
import { DuplicateDevices } from './duplicates'
import type { DeviceResolution } from './equipment'
import { OperationRegistry } from './operations'

const disposables: Disposable[] = []

afterEach(() => {
	for (const disposable of disposables.splice(0)) disposable[Symbol.dispose]()
})

async function waitUntil(condition: () => boolean, timeout = 10000) {
	const deadline = Date.now() + timeout
	while (!condition()) {
		if (Date.now() > deadline) throw new Error('timed out')
		await Bun.sleep(10)
	}
}

async function openSimulator() {
	const directory = mkdtempSync(join(tmpdir(), 'nebulosa-duplicates-'))
	disposables.push({ [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }) })
	const manager = new ConnectionManager(directory)
	disposables.push(manager)
	const status = await manager.connect({ type: 'SIMULATOR' })
	const client = manager.client(status.id)!
	const operations = new OperationRegistry(manager.devices, () => {})
	disposables.push(operations)
	const mountId = manager.devices.list(client).find((device) => device.type === 'mount')!.id
	const mount = manager.devices.get(client, mountId)!
	manager.devices.switch(client, mountId, true)
	await waitUntil(() => mount.connected && operations.available(mount))
	return { manager, status, client, operations, mount }
}

function resolution(connectionId: string, hardwareId: string, status: DeviceResolution['status']): DeviceResolution {
	return { connectionId, hardwareId, deviceName: 'Mount', kind: 'mount', status, equipmentId: 'equipment-mount' }
}

test('a device in conflict is blocked until it resolves or leaves, and nothing else is', async () => {
	const { status, operations, mount } = await openSimulator()
	const duplicates = new DuplicateDevices(operations.arbiter)
	expect(operations.available(mount)).toBeTrue()

	duplicates.consume({ type: 'equipment:resolved', resolution: resolution(status.id, mount.hardwareId, 'conflict') })
	expect(operations.available(mount)).toBeFalse()
	expect(duplicates.blocked(status.id, mount.hardwareId)).toBeTrue()

	// Another device of another connection is untouched, and releasing it clears nothing here.
	duplicates.consume({ type: 'equipment:released', connectionId: 'other', hardwareId: mount.hardwareId })
	expect(operations.available(mount)).toBeFalse()

	duplicates.consume({ type: 'equipment:resolved', resolution: resolution(status.id, mount.hardwareId, 'resolved') })
	expect(operations.available(mount)).toBeTrue()

	duplicates.consume({ type: 'equipment:resolved', resolution: resolution(status.id, mount.hardwareId, 'conflict') })
	duplicates.consume({ type: 'equipment:released', connectionId: status.id, hardwareId: mount.hardwareId })
	expect(operations.available(mount)).toBeTrue()
})

test('a command through a device in conflict is refused as a duplicate', async () => {
	const { manager, status, operations, mount } = await openSimulator()
	const duplicates = new DuplicateDevices(operations.arbiter)
	const context = { devices: manager.devices, client: (id: string) => manager.client(id), operations }
	expect(resolveConnected(context, status.id, 'mount', mount.id, 'Mount').ok).toBeTrue()

	duplicates.consume({ type: 'equipment:resolved', resolution: resolution(status.id, mount.hardwareId, 'conflict') })
	expect(resolveConnected(context, status.id, 'mount', mount.id, 'Mount')).toMatchObject({ ok: false, status: 409, code: 'duplicate' })
})
