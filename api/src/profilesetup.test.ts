import { expect, test } from 'bun:test'
import type { ManagedDeviceType } from './devices'
import { createProfileSetupRoutes, type ProfileSetupSources, resolveProfileSetup } from './profilesetup'

// Saved connections pier (open as server s-pier), dome (closed), and other (open as s-other, not used by the profile);
// equipment cam on s-pier, mnt on s-other only, foc last seen on the closed dome connection, whl in conflict on s-pier,
// rot last seen on other, and gone never seen.
const SOURCES: ProfileSetupSources = {
	openConnection: (savedConnectionId) => ({ pier: 's-pier', other: 's-other' })[savedConnectionId],
	presence: (equipmentId: string, type: ManagedDeviceType, connectionIds: readonly string[]) => {
		const present: Record<string, { readonly connectionId: string; readonly deviceId: string; readonly type: ManagedDeviceType }> = { cam: { connectionId: 's-pier', deviceId: 'd-cam', type: 'camera' }, mnt: { connectionId: 's-other', deviceId: 'd-mnt', type: 'mount' } }
		if (equipmentId === 'whl' && connectionIds.includes('s-pier')) return 'conflict'
		const device = present[equipmentId]
		return device && device.type === type && connectionIds.includes(device.connectionId) ? { device: { connectionId: device.connectionId, deviceId: device.deviceId } } : undefined
	},
	lastSavedConnection: (equipmentId) => ({ foc: 'dome', rot: 'other', mnt: 'other' })[equipmentId],
}

const PROFILE = {
	id: 'p',
	connectionIds: ['pier', 'dome'],
	equipment: { MAIN_CAMERA: { equipmentId: 'cam' }, MOUNT: { equipmentId: 'mnt' }, FOCUSER: { equipmentId: 'foc' }, FILTER_WHEEL: { equipmentId: 'whl' }, ROTATOR: { equipmentId: 'rot' }, DOME: { equipmentId: 'gone' } },
}

test('each role resolves to its device on the profile open connections, or says why it has none', () => {
	const { roles } = resolveProfileSetup(PROFILE, SOURCES)
	expect(roles.GUIDE_CAMERA).toEqual({ status: 'notSelected' })
	expect(roles.MAIN_CAMERA).toEqual({ device: { connectionId: 's-pier', deviceId: 'd-cam' } })
	expect(roles.FOCUSER).toEqual({ status: 'connectionClosed', savedConnectionId: 'dome' })
	// Present only on a connection the profile does not use.
	expect(roles.MOUNT).toEqual({ status: 'unavailable' })
	expect(roles.ROTATOR).toEqual({ status: 'unavailable' })
	expect(roles.DOME).toEqual({ status: 'unavailable' })
	expect(roles.FILTER_WHEEL).toEqual({ status: 'conflict' })
})

test('a role resolves on any connection of the profile, whichever the others are', () => {
	const { roles } = resolveProfileSetup({ ...PROFILE, connectionIds: ['dome', 'other'] }, SOURCES)
	expect(roles.MOUNT).toEqual({ device: { connectionId: 's-other', deviceId: 'd-mnt' } })
	expect(roles.MAIN_CAMERA).toEqual({ status: 'unavailable' })
	expect(roles.FILTER_WHEEL).toEqual({ status: 'unavailable' })
})

test('the route answers the resolution of a profile, and 404 for an unknown one', async () => {
	const routes = createProfileSetupRoutes((id) => (id === 'p' ? resolveProfileSetup(PROFILE, SOURCES) : undefined))
	const get = (id: string) => Promise.resolve(routes['/api/profiles/:id/setup/resolution'].GET(Object.assign(new Request(`http://localhost/api/profiles/${id}/setup/resolution`), { params: { id } }) as never))
	const found = await get('p')
	expect(found.status).toBe(200)
	expect(await found.json()).toMatchObject({ profileId: 'p', roles: { MAIN_CAMERA: { device: { connectionId: 's-pier', deviceId: 'd-cam' } } } })
	expect((await get('missing')).status).toBe(404)
})
