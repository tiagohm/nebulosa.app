import { expect, test } from 'bun:test'
import type { DeviceSummary, ManagedDeviceType } from 'api'
import { groupDevices } from './groups'
import { overviewCards } from './overview'

function device(id: string, type: ManagedDeviceType, name: string, equipmentId?: string, connected = true): DeviceSummary {
	return { id, type, name, connected, connectionId: 'c', hardwareId: name, interfaces: [type], driver: { executable: '', version: '' }, ...(equipmentId && { equipmentId }) }
}

const NO_REQUESTS = { pending: {}, errors: {} }

test('one card per device of the assigned roles, in the order of the roles, a device of several roles once', () => {
	const devices = [device('fp', 'flatPanel', 'Flip Flat', 'e-flat'), device('cv', 'cover', 'Flip Flat', 'e-flat'), device('go', 'guideOutput', 'Mount', 'e-mount'), device('m', 'mount', 'Mount', 'e-mount'), device('cam', 'camera', 'Camera', 'e-cam'), device('f', 'focuser', 'EAF', 'e-focus', false)]
	const groups = groupDevices(devices)
	const setup = { FLAT_PANEL: { equipmentId: 'e-flat' }, COVER: { equipmentId: 'e-flat' }, GUIDE_OUTPUT: { equipmentId: 'e-mount' }, MOUNT: { equipmentId: 'e-mount' }, MAIN_CAMERA: { equipmentId: 'e-cam' }, FOCUSER: { equipmentId: 'e-focus' } }
	const { cards, others } = overviewCards(setup, groups, { devices, ...NO_REQUESTS })

	expect(cards.map((card) => [card.group?.name, card.roles, card.status])).toEqual([
		['Camera', ['MAIN_CAMERA'], 'connected'],
		['EAF', ['FOCUSER'], 'disconnected'],
		['Mount', ['MOUNT', 'GUIDE_OUTPUT'], 'connected'],
		['Flip Flat', ['COVER', 'FLAT_PANEL'], 'connected'],
	])
	expect(others).toEqual([])
})

test('an assigned equipment without a device has a card that says why, and connected devices of no role are others', () => {
	const devices = [device('cam', 'camera', 'Camera', 'e-cam'), device('g', 'camera', 'Guider', 'e-guide'), device('w', 'wheel', 'Wheel', undefined, false)]
	const groups = groupDevices(devices)
	const { cards, others } = overviewCards({ MAIN_CAMERA: { equipmentId: 'e-cam' }, MOUNT: { equipmentId: 'e-mount' }, ROTATOR: { equipmentId: 'e-rotator' } }, groups, { devices, ...NO_REQUESTS }, { 'e-mount': 'saved' })

	expect(cards.map((card) => [card.key, card.group?.name, card.roles, card.status])).toEqual([
		['Camera', 'Camera', ['MAIN_CAMERA'], 'connected'],
		['equipment:e-rotator', undefined, ['ROTATOR'], 'unavailable'],
		['equipment:e-mount', undefined, ['MOUNT'], 'connectionClosed'],
	])
	// The disconnected wheel of no role is left out.
	expect(others.map((group) => group.name)).toEqual(['Guider'])
})

test('a setup without roles has no cards', () => {
	const devices = [device('cam', 'camera', 'Camera', 'e-cam')]
	expect(overviewCards({}, groupDevices(devices), { devices, ...NO_REQUESTS })).toEqual({ cards: [], others: groupDevices(devices) })
})
