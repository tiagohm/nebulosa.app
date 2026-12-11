import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AppDatabase } from './database'
import { insertEquipment } from './equipment.fixture'
import { createWorkspaceRoutes, DEFAULT_PROFILE_NAME, type ObservingSite, type ProfileCameraForm, type ProfileRecord, type SavedConnection, Workspace, type WorkspaceEvent, type WorkspaceSnapshot } from './workspace'

const root = mkdtempSync(join(tmpdir(), 'nebulosa-workspace-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Routes = ReturnType<typeof createWorkspaceRoutes>
type Handler = (req: Request) => Response | Promise<Response>

// Creates a workspace over a database in memory, with its Default profile, recording its events.
function setup(database = AppDatabase.memory()) {
	const events: WorkspaceEvent[] = []
	const workspace = new Workspace(database, (event) => events.push(event))
	workspace.ensureProfile()
	const routes = createWorkspaceRoutes(workspace)
	const profileId = workspace.snapshot().profiles[0].id
	return { workspace, routes, events, database, profileId }
}

// Calls a route of the workspace with its path parameters.
function call(routes: Routes, path: keyof Routes, method: string, params: Record<string, string> = {}, body?: unknown) {
	const handler = (routes[path] as unknown as Record<string, Handler>)[method]
	const req = new Request(`http://localhost${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
	return handler(Object.assign(req, { params }))
}

// Saves a simulator connection and returns it.
async function saveSimulator(routes: Routes, id = 'sim') {
	const response = await call(routes, '/api/saved-connections/:id', 'PUT', { id }, { name: 'Simulator', type: 'SIMULATOR', host: '', port: 7624, revision: 0 })
	expect(response.status).toBe(200)
	return (await response.json()) as SavedConnection
}

// Body of a site in São Paulo.
const HOME = { name: 'Home', latitude: -23.5475, longitude: -46.63611, elevation: 760, timeZone: 'America/Sao_Paulo' }

// Saves an observing site and returns it.
async function saveSite(routes: Routes, id = 'home', site: typeof HOME = HOME) {
	const response = await call(routes, '/api/observing-sites/:id', 'PUT', { id }, { ...site, revision: 0 })
	expect(response.status).toBe(200)
	return (await response.json()) as ObservingSite
}

test('a new database has one Default profile, and only one', async () => {
	const { workspace, routes } = setup()
	expect(workspace.ensureProfile()).toBeFalse()

	const snapshot = (await (await call(routes, '/api/workspace', 'GET')).json()) as WorkspaceSnapshot
	expect(snapshot.connections).toEqual([])
	expect(snapshot.sites).toEqual([])
	expect(snapshot.profiles).toEqual([{ id: expect.any(String), name: DEFAULT_PROFILE_NAME, connectionIds: [], sortOrder: 0, revision: 1, createdAt: expect.any(Number), equipment: {}, preferences: {}, cameras: {}, mountBindings: {} }])
})

test('the workspace survives a restart', async () => {
	const file = join(root, 'restart', 'nebulosa.sqlite')
	const first = setup(new AppDatabase(file))
	await saveSimulator(first.routes)
	await saveSite(first.routes)
	await call(first.routes, '/api/profiles/:id', 'PUT', { id: first.profileId }, { name: 'Deep Sky', connectionIds: ['sim'], activeSiteId: 'home', sortOrder: 0, revision: 1 })
	await call(first.routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: first.profileId, key: 'mainTelescope' }, { version: 1, value: { focalLength: 800, focalMultiplier: 1, aperture: 200 }, revision: 0 })
	const before = first.workspace.snapshot()
	first.database.close()

	const second = setup(new AppDatabase(file))
	expect(second.workspace.snapshot()).toEqual(before)
	second.database.close()
})

test('saved connections are created, edited from their revision, and refused when outdated', async () => {
	const { routes, events } = setup()
	expect(await saveSimulator(routes)).toEqual({ id: 'sim', name: 'Simulator', type: 'SIMULATOR', host: '', port: 7624, revision: 1 })

	const edited = await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'sim' }, { name: 'Sim', type: 'SIMULATOR', host: '', port: 7624, revision: 1 })
	expect(await edited.json()).toMatchObject({ name: 'Sim', revision: 2 })

	const stale = await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'sim' }, { name: 'Other', type: 'SIMULATOR', host: '', port: 7624, revision: 1 })
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({ code: 'conflict', connection: { name: 'Sim', revision: 2 } })
	expect(events.filter((event) => event.type === 'savedConnection:updated')).toHaveLength(2)
})

test('a profile edit from an outdated revision is refused with the current profile', async () => {
	const { routes, profileId } = setup()
	expect((await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'A', connectionIds: [], activeSiteId: null, sortOrder: 0, revision: 1 })).status).toBe(200)

	const stale = await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'B', connectionIds: [], activeSiteId: null, sortOrder: 0, revision: 1 })
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({ code: 'conflict', profile: { name: 'A', revision: 2 } })
})

test('a profile cannot work with a connection that is not saved', async () => {
	const { routes, profileId } = setup()
	const response = await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'A', connectionIds: ['missing'], activeSiteId: null, sortOrder: 0, revision: 1 })
	expect(response.status).toBe(404)
})

test('the last profile is never deleted', async () => {
	const { routes, profileId, events } = setup()
	const refused = await call(routes, '/api/profiles/:id', 'DELETE', { id: profileId })
	expect(refused.status).toBe(409)
	expect(await refused.json()).toMatchObject({ code: 'lastProfile' })

	await call(routes, '/api/profiles/:id', 'PUT', { id: 'second' }, { name: 'Second', connectionIds: [], activeSiteId: null, sortOrder: 1, revision: 0 })
	expect((await call(routes, '/api/profiles/:id', 'DELETE', { id: profileId })).status).toBe(204)
	expect(events.at(-1)).toEqual({ type: 'profile:removed', id: profileId })
})

test('preferences and camera forms are saved from their revision and keep the version of their shape', async () => {
	const { workspace, routes, database, profileId } = setup()

	const saved = await call(routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: profileId, key: 'starProfile' }, { version: 3, value: { minSNR: 5 }, revision: 0 })
	expect(await saved.json()).toEqual({ version: 3, value: { minSNR: 5 }, revision: 1 })

	const stale = await call(routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: profileId, key: 'starProfile' }, { version: 3, value: { minSNR: 9 }, revision: 0 })
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({ code: 'conflict', value: { value: { minSNR: 5 }, revision: 1 } })

	insertEquipment(database, 'camera')
	const form = await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form: 'exposure' }, { version: 3, value: { exposureTime: 2 }, revision: 0 })
	expect(form.status).toBe(200)

	const reset = await call(routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: profileId, key: 'starProfile' }, { version: 3, value: null, revision: 1 })
	expect(await reset.json()).toEqual({ version: 3, value: null, revision: 2 })

	expect(workspace.profile(profileId)).toMatchObject({ preferences: { starProfile: { value: null, revision: 2 } }, cameras: { camera: { exposure: { version: 3, value: { exposureTime: 2 }, revision: 1 } } } })
})

test('a camera form or a mount binding of an equipment that does not exist is refused', async () => {
	const { workspace, routes, profileId } = setup()
	const form = await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'missing', form: 'exposure' }, { version: 1, value: {}, revision: 0 })
	expect(form.status).toBe(404)
	expect(await form.json()).toMatchObject({ code: 'notFound' })
	const binding = await call(routes, '/api/profiles/:id/mount-bindings/:equipmentId/:protocol', 'PUT', { id: profileId, equipmentId: 'missing', protocol: 'lx200' }, { host: '0.0.0.0', port: 10001 })
	expect(binding.status).toBe(404)
	expect(workspace.profile(profileId)).toMatchObject({ cameras: {}, mountBindings: {} })
})

test('camera forms and mount bindings are kept by equipment, whatever connection reaches it', async () => {
	const { workspace, routes, database, profileId } = setup()
	insertEquipment(database, 'camera')
	insertEquipment(database, 'mount', 'mount')
	expect((await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form: 'exposure' }, { version: 1, value: { exposureTime: 1 }, revision: 0 })).status).toBe(200)
	expect((await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form: 'guiding' }, { version: 1, value: {}, revision: 0 })).status).toBe(200)
	expect((await call(routes, '/api/profiles/:id/mount-bindings/:equipmentId/:protocol', 'PUT', { id: profileId, equipmentId: 'mount', protocol: 'lx200' }, { host: '0.0.0.0', port: 10001 })).status).toBe(204)
	expect((await call(routes, '/api/profiles/:id/mount-bindings/:equipmentId/:protocol', 'PUT', { id: profileId, equipmentId: 'mount', protocol: 'lx200' }, { host: 'localhost', port: 10002 })).status).toBe(204)

	expect(workspace.profile(profileId)).toMatchObject({
		cameras: { camera: { exposure: { version: 1, value: { exposureTime: 1 }, revision: 1 }, guiding: { revision: 1 } } },
		mountBindings: { mount: { lx200: { host: 'localhost', port: 10002 } } },
	})
})

test('every camera form of the contract can be saved', async () => {
	const { workspace, routes, database, profileId } = setup()
	insertEquipment(database, 'camera')
	const forms: readonly ProfileCameraForm[] = ['exposure', 'acquisition', 'plateSolving', 'autoFocus', 'tppa', 'ipolar', 'pointingModel', 'targetCentering', 'darv', 'flatWizard', 'darkLibraryWizard', 'liveStacking', 'guiding', 'display', 'cooling']
	for (const form of forms) expect((await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form }, { version: 1, value: {}, revision: 0 })).status).toBe(200)
	expect(Object.keys(workspace.profile(profileId)!.cameras.camera).toSorted()).toEqual(forms.toSorted())
})

test('a saved connection of an endpoint another saved connection has is refused', async () => {
	const { workspace, routes, events } = setup()
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'indi' }, { name: 'Observatory', type: 'INDI', host: 'Observatory.local', port: 7624, revision: 0 })).status).toBe(200)
	events.length = 0

	const twin = await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'twin' }, { name: 'Twin', type: 'INDI', host: ' observatory.LOCAL ', port: 7624, revision: 0 })
	expect(twin.status).toBe(409)
	expect(await twin.json()).toMatchObject({ code: 'endpointTaken', connectionId: 'indi' })
	expect(workspace.connection('twin')).toBeUndefined()
	expect(events).toEqual([])

	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'alpaca' }, { name: 'Alpaca', type: 'ALPACA', host: 'observatory.local', port: 7624, revision: 0 })).status).toBe(200)
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'other' }, { name: 'Other port', type: 'INDI', host: 'observatory.local', port: 7625, revision: 0 })).status).toBe(200)
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'indi' }, { name: 'Renamed', type: 'INDI', host: 'observatory.local', port: 7624, revision: 1 })).status).toBe(200)

	const moved = await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'other' }, { name: 'Other port', type: 'INDI', host: 'OBSERVATORY.local', port: 7624, revision: 1 })
	expect(moved.status).toBe(409)
	expect(await moved.json()).toMatchObject({ code: 'endpointTaken', connectionId: 'indi' })
})

test('a second saved connection of the simulator is refused, whatever its host and port', async () => {
	const { routes } = setup()
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'sim' }, { name: 'Simulator', type: 'SIMULATOR', host: '', port: 0, revision: 0 })).status).toBe(200)

	const twin = await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'twin' }, { name: 'Twin', type: 'SIMULATOR', host: 'other', port: 7624, revision: 0 })
	expect(twin.status).toBe(409)
	expect(await twin.json()).toMatchObject({ code: 'endpointTaken', connectionId: 'sim' })
})

test('a profile keeps its connections in its order, each once', async () => {
	const { workspace, routes, profileId } = setup()
	await saveSimulator(routes)
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'indi' }, { name: 'Pier', type: 'INDI', host: 'pier.local', port: 7624, revision: 0 })).status).toBe(200)

	const saved = await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'Rig', connectionIds: ['indi', 'sim', 'indi'], activeSiteId: null, sortOrder: 0, revision: 1 })
	expect(await saved.json()).toMatchObject({ connectionIds: ['indi', 'sim'], revision: 2 })

	await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'Rig', connectionIds: ['sim'], activeSiteId: null, sortOrder: 0, revision: 2 })
	expect(workspace.profile(profileId)?.connectionIds).toEqual(['sim'])
})

test('deleting a saved connection drops it from the profiles using it, keeps their setups and forms, and publishes those profiles', async () => {
	const { workspace, routes, events, database, profileId } = setup()
	await saveSimulator(routes)
	expect((await call(routes, '/api/saved-connections/:id', 'PUT', { id: 'indi' }, { name: 'Pier', type: 'INDI', host: 'pier.local', port: 7624, revision: 0 })).status).toBe(200)
	insertEquipment(database, 'camera')
	insertEquipment(database, 'mount', 'mount')
	await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'Default', connectionIds: ['indi', 'sim'], activeSiteId: null, sortOrder: 0, revision: 1 })
	await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MAIN_CAMERA: { equipmentId: 'camera' } } })
	await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form: 'exposure' }, { version: 1, value: {}, revision: 0 })
	await call(routes, '/api/profiles/:id/mount-bindings/:equipmentId/:protocol', 'PUT', { id: profileId, equipmentId: 'mount', protocol: 'lx200' }, { host: '0.0.0.0', port: 10002 })
	await call(routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: profileId, key: 'mainTelescope' }, { version: 1, value: { focalLength: 400 }, revision: 0 })
	expect(workspace.profile(profileId)).toMatchObject({ connectionIds: ['indi', 'sim'], equipment: { MAIN_CAMERA: { equipmentId: 'camera' } }, mountBindings: { mount: { lx200: { port: 10002 } } } })

	events.length = 0
	expect((await call(routes, '/api/saved-connections/:id', 'DELETE', { id: 'sim' })).status).toBe(204)

	const profile = workspace.profile(profileId)!
	expect(profile).toMatchObject({ connectionIds: ['indi'], equipment: { MAIN_CAMERA: { equipmentId: 'camera' } }, cameras: { camera: { exposure: { revision: 1 } } }, mountBindings: { mount: { lx200: { port: 10002 } } }, preferences: { mainTelescope: { value: { focalLength: 400 } } } })
	expect(events).toEqual([
		{ type: 'savedConnection:removed', id: 'sim' },
		{ type: 'profile:updated', profile },
	])
})

test('observing sites are created, edited from their revision, and refused when outdated', async () => {
	const { routes, events } = setup()
	expect(await saveSite(routes)).toEqual({ id: 'home', ...HOME, revision: 1 })
	expect(await saveSite(routes, 'twin')).toEqual({ id: 'twin', ...HOME, revision: 1 })

	const edited = await call(routes, '/api/observing-sites/:id', 'PUT', { id: 'home' }, { ...HOME, name: 'Backyard', revision: 1 })
	expect(await edited.json()).toEqual({ id: 'home', ...HOME, name: 'Backyard', revision: 2 })

	const stale = await call(routes, '/api/observing-sites/:id', 'PUT', { id: 'home' }, { ...HOME, name: 'Other', revision: 1 })
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({ code: 'conflict', site: { name: 'Backyard', revision: 2 } })
	expect(events.filter((event) => event.type === 'observingSite:updated')).toHaveLength(3)

	const snapshot = (await (await call(routes, '/api/workspace', 'GET')).json()) as WorkspaceSnapshot
	expect(snapshot.sites.map((site) => site.id)).toEqual(['home', 'twin'])
})

test('the horizon of a site is kept sorted by azimuth, and removed when emptied', async () => {
	const { workspace, routes } = setup()
	await saveSite(routes)
	const horizon = [
		{ azimuth: 270, altitude: 5 },
		{ azimuth: 90, altitude: 30 },
	]

	const saved = await call(routes, '/api/observing-sites/:id', 'PUT', { id: 'home' }, { ...HOME, horizon, revision: 1 })
	expect(await saved.json()).toEqual({ id: 'home', ...HOME, horizon: horizon.toReversed(), revision: 2 })
	expect(workspace.sites()).toEqual([{ id: 'home', ...HOME, horizon: horizon.toReversed(), revision: 2 }])

	const cleared = await call(routes, '/api/observing-sites/:id', 'PUT', { id: 'home' }, { ...HOME, horizon: [], revision: 2 })
	expect(await cleared.json()).toEqual({ id: 'home', ...HOME, revision: 3 })
})

test('a profile observes from a saved site, and never from one that is not saved', async () => {
	const { workspace, routes, profileId } = setup()
	expect((await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'A', connectionIds: [], activeSiteId: 'missing', sortOrder: 0, revision: 1 })).status).toBe(404)

	await saveSite(routes)
	expect((await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'A', connectionIds: [], activeSiteId: 'home', sortOrder: 0, revision: 1 })).status).toBe(200)
	expect(workspace.profile(profileId)).toMatchObject({ activeSiteId: 'home', revision: 2 })
})

test('deleting an observing site clears it from every profile and publishes those profiles after it', async () => {
	const { workspace, routes, events, profileId } = setup()
	await saveSite(routes)
	await call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'A', connectionIds: [], activeSiteId: 'home', sortOrder: 0, revision: 1 })
	await call(routes, '/api/profiles/:id', 'PUT', { id: 'second' }, { name: 'B', connectionIds: [], activeSiteId: 'home', sortOrder: 1, revision: 0 })
	await call(routes, '/api/profiles/:id', 'PUT', { id: 'third' }, { name: 'C', connectionIds: [], activeSiteId: null, sortOrder: 2, revision: 0 })

	events.length = 0
	expect((await call(routes, '/api/observing-sites/:id', 'DELETE', { id: 'home' })).status).toBe(204)

	const first = workspace.profile(profileId)!
	const second = workspace.profile('second')!
	expect(first.activeSiteId).toBeUndefined()
	expect(second.activeSiteId).toBeUndefined()
	expect(events).toEqual([
		{ type: 'observingSite:removed', id: 'home' },
		{ type: 'profile:updated', profile: first },
		{ type: 'profile:updated', profile: second },
	])

	events.length = 0
	expect((await call(routes, '/api/observing-sites/:id', 'DELETE', { id: 'home' })).status).toBe(204)
	expect(events).toEqual([])
})

test('an equipment setup replaces every role of the profile', async () => {
	const { workspace, routes, database, profileId } = setup()
	await saveSimulator(routes)
	insertEquipment(database, 'a')
	insertEquipment(database, 'm', 'mount')
	expect((await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MAIN_CAMERA: { equipmentId: 'a' }, MOUNT: { equipmentId: 'm' } } })).status).toBe(204)
	expect((await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MOUNT: { equipmentId: 'm' } } })).status).toBe(204)
	expect(workspace.profile(profileId)!.equipment).toEqual({ MOUNT: { equipmentId: 'm' } })
	// The profile keeps using what it assigned once, for the listing of its inventory.
	expect(database.db.query('SELECT equipment_id, profile_id FROM equipment_profiles ORDER BY equipment_id').all()).toEqual([
		{ equipment_id: 'a', profile_id: profileId },
		{ equipment_id: 'm', profile_id: profileId },
	])
})

test('an equipment setup that refers to an equipment that does not exist is refused and changes nothing', async () => {
	const { workspace, routes, database, profileId } = setup()
	await saveSimulator(routes)
	insertEquipment(database, 'm', 'mount')
	await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MOUNT: { equipmentId: 'm' } } })

	const refused = await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MAIN_CAMERA: { equipmentId: 'missing' }, MOUNT: { equipmentId: 'm' } } })
	expect(refused.status).toBe(404)
	expect(await refused.json()).toMatchObject({ code: 'notFound' })
	expect(workspace.profile(profileId)!.equipment).toEqual({ MOUNT: { equipmentId: 'm' } })
})

test('deleting an equipment clears the roles, forms, and bindings that refer to it', async () => {
	const { workspace, routes, database, profileId } = setup()
	await saveSimulator(routes)
	insertEquipment(database, 'camera')
	insertEquipment(database, 'm', 'mount')
	await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: profileId }, { setup: { MAIN_CAMERA: { equipmentId: 'camera' }, MOUNT: { equipmentId: 'm' } } })
	await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: profileId, equipmentId: 'camera', form: 'exposure' }, { version: 1, value: {}, revision: 0 })
	await call(routes, '/api/profiles/:id/mount-bindings/:equipmentId/:protocol', 'PUT', { id: profileId, equipmentId: 'm', protocol: 'stellarium' }, { host: '0.0.0.0', port: 10001 })

	database.db.query("DELETE FROM equipment WHERE equipment_id IN ('camera', 'm')").run()
	expect(workspace.profile(profileId)).toMatchObject({ equipment: {}, cameras: {}, mountBindings: {} })
})

test('deleting a profile deletes everything it keeps', async () => {
	const { database, routes, profileId } = setup()
	await saveSimulator(routes)
	insertEquipment(database, 'camera')
	await call(routes, '/api/profiles/:id', 'PUT', { id: 'second' }, { name: 'Second', connectionIds: ['sim'], activeSiteId: null, sortOrder: 1, revision: 0 })
	await call(routes, '/api/profiles/:id/preferences/:key', 'PUT', { id: 'second', key: 'mainTelescope' }, { version: 1, value: {}, revision: 0 })
	expect((await call(routes, '/api/profiles/:id/cameras/:equipmentId/:form', 'PUT', { id: 'second', equipmentId: 'camera', form: 'exposure' }, { version: 1, value: {}, revision: 0 })).status).toBe(200)
	expect((await call(routes, '/api/profiles/:id/equipment', 'PUT', { id: 'second' }, { setup: { MAIN_CAMERA: { equipmentId: 'camera' } } })).status).toBe(204)

	await call(routes, '/api/profiles/:id', 'DELETE', { id: 'second' })

	for (const table of ['profile_preferences', 'profile_camera_settings', 'profile_equipment', 'equipment_profiles']) {
		expect(database.db.query(`SELECT count(*) AS count FROM ${table} WHERE profile_id = 'second'`).get()).toEqual({ count: 0 })
	}

	// The equipment the profile used stays in the inventory.
	expect(database.db.query('SELECT equipment_id FROM equipment').all()).toEqual([{ equipment_id: 'camera' }])

	expect(database.db.query('SELECT id FROM profiles').all()).toEqual([{ id: profileId }])
})

test('events are published only after a write commits', async () => {
	const { database, routes, events, profileId } = setup()
	database.db.run('PRAGMA query_only = ON')
	await expect(Promise.resolve(call(routes, '/api/profiles/:id', 'PUT', { id: profileId }, { name: 'X', connectionIds: [], activeSiteId: null, sortOrder: 0, revision: 1 }))).rejects.toThrow()
	expect(events).toEqual([])
})
