import { describe, expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { type CampaignEvent, type CampaignFramePage, type CampaignMatchResult, type CampaignStacking, type CampaignProgress, type CampaignSaveRequest, CampaignService, CampaignStore, campaignPace, createCampaignRoutes } from './campaigns'
import { type CaptureFrameSummary, CaptureFrameRegistry, type FrameCaptureSettings } from './captureframes'
import { AppDatabase } from './database'

const OPTICS = { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 }, width: 6248, height: 4176 }

const M42: CampaignSaveRequest = {
	name: 'M42',
	rightAscension: deg(83.8),
	declination: deg(-5.4),
	cameraId: 'camera',
	optics: OPTICS,
	goals: [
		{ filter: 'Ha', hours: 1 },
		{ filter: 'OIII', hours: 1 },
	],
	archived: false,
	revision: 0,
}

// A night in São Paulo (UTC−3): 2026-12-18 at 22:00 local.
const NIGHT = Date.UTC(2026, 11, 19, 1)

function insertCamera(database: AppDatabase, id: string) {
	database.db.query("INSERT INTO equipment (equipment_id, kind, name, archived, sort_order, revision, created_at, updated_at) VALUES (?, 'camera', ?, 0, 0, 1, 1, 1)").run(id, id)
}

function insertLight(database: AppDatabase, frameId: string, sequence: number, time: number, cameraId: string, capture: FrameCaptureSettings, metrics?: object) {
	database.db
		.query("INSERT INTO capture_frames (frame_id, sequence, connection_id, device_id, camera_name, camera_id, origin, session_id, generation, time, frame_type, path, capture, metrics) VALUES (?, ?, 'c', 'd', 'Camera', ?, 'capture', 's', ?, ?, 'LIGHT', ?, ?, ?)")
		.run(frameId, sequence, cameraId, sequence, time, `/${frameId}.fit`, JSON.stringify(capture), metrics ? JSON.stringify(metrics) : null)
}

// Capture settings of a 300 s frame through a filter aimed at an offset from M42, in declination.
function capture(filter: string, offset = 0): FrameCaptureSettings {
	return { exposure: 300, filter, aim: { rightAscension: M42.rightAscension, declination: M42.declination + offset, source: 'sequencer' }, optics: { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 } } } as FrameCaptureSettings
}

function setup() {
	const database = AppDatabase.memory()
	insertCamera(database, 'camera')
	insertCamera(database, 'other')
	const frames = new CaptureFrameRegistry({ onDiscard: () => () => {} } as never, () => {}, { database })
	const events: CampaignEvent[] = []
	// Image Stacking: its projects with the files of their frames, and the imports asked for.
	const projects = new Map<string, Set<string>>()
	const imports: { projectId: string; paths: readonly string[] }[] = []
	let created = 0
	const stacking: CampaignStacking = {
		create: (name) => {
			const projectId = `p${++created}`
			database.db.query("INSERT INTO stack_projects (project_id, name, revision, created_at, updated_at, settings) VALUES (?, ?, 1, 1, 1, '{}')").run(projectId, name)
			projects.set(projectId, new Set())
			return Promise.resolve(projectId)
		},
		sources: (projectId) => projects.get(projectId),
		import: (projectId, paths) => {
			imports.push({ projectId, paths })
			return Promise.resolve({ jobId: `j${imports.length}`, projectId } as never)
		},
	}
	// Files of frames deleted from disk.
	const deleted = new Set<string>()
	const service = new CampaignService({ store: new CampaignStore(database), frames, stacking, listener: (event) => events.push(event), exists: (path) => !deleted.has(path) })
	return { database, service, events, projects, imports, deleted, routes: createCampaignRoutes(service) }
}

function request(url: string, params: Record<string, string>, init?: RequestInit) {
	return Object.assign(new Request(`http://localhost${url}`, init), { params }) as never
}

describe('campaigns', () => {
	test('saves from the revision it was edited from and refuses a stale one', async () => {
		const { routes, events } = setup()
		const put = (body: CampaignSaveRequest) => routes['/api/campaigns/:id'].PUT(request('/api/campaigns/c1', { id: 'c1' }, { method: 'PUT', body: JSON.stringify(body) }))

		const created = await put(M42)
		expect(created.status).toBe(200)
		expect(await created.json()).toMatchObject({ id: 'c1', name: 'M42', cameraId: 'camera', revision: 1, summary: { frames: 0, seconds: 0 } })
		expect(events).toMatchObject([{ type: 'campaign:updated', campaign: { id: 'c1' } }])

		const stale = await put({ ...M42, name: 'Stale' })
		expect(stale.status).toBe(409)
		expect(await stale.json()).toMatchObject({ code: 'conflict', campaign: { name: 'M42', revision: 1 } })

		const removed = routes['/api/campaigns/:id'].DELETE(request('/api/campaigns/c1?revision=1', { id: 'c1' }, { method: 'DELETE' }))
		expect(removed.status).toBe(204)
		expect(events.at(-1)).toEqual({ type: 'campaign:removed', id: 'c1' })
		expect(routes['/api/campaigns/:id'].GET(request('/api/campaigns/c1', { id: 'c1' })).status).toBe(404)
	})

	test('adds up the matching frames of its camera by filter and by night in the zone asked', async () => {
		const { database, service, routes } = setup()
		insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'), { hfd: 3 })
		insertLight(database, 'b', 2, NIGHT + 600_000, 'camera', capture('ha'), { hfd: 5 })
		insertLight(database, 'c', 3, NIGHT + 86_400_000, 'camera', capture('SII'))
		// Another camera, a mosaic panel, and a frame without an aim never count.
		insertLight(database, 'd', 4, NIGHT, 'other', capture('Ha'))
		insertLight(database, 'e', 5, NIGHT, 'camera', capture('Ha', deg(1.2)))
		insertLight(database, 'f', 6, NIGHT, 'camera', { exposure: 300, filter: 'Ha' } as FrameCaptureSettings)
		service.save('c1', M42)

		const response = routes['/api/campaigns/:id/progress'].GET(request('/api/campaigns/c1/progress?zone=America/Sao_Paulo', { id: 'c1' }))
		const progress = (await response.json()) as CampaignProgress
		expect(progress.summary).toMatchObject({ frames: 3, seconds: 900 })
		expect(progress.goals).toMatchObject([
			{ filter: 'Ha', hours: 1, frames: 2, seconds: 600 },
			{ filter: 'OIII', hours: 1, frames: 0, seconds: 0 },
		])
		expect(progress.others).toMatchObject([{ filter: 'SII', frames: 1, seconds: 300 }])
		expect(progress.nights).toMatchObject([
			{ night: '2026-12-19', frames: 1 },
			{ night: '2026-12-18', frames: 2, seconds: 600, hfd: 4 },
		])
		expect(progress.pace).toBeUndefined()

		const candidates = (await routes['/api/campaigns/:id/frames'].GET(request('/api/campaigns/c1/frames?state=candidates', { id: 'c1' })).json()) as CampaignFramePage
		expect(candidates.frames.map((frame) => [frame.frameId, frame.reason])).toEqual([['f', 'noAim']])
	})

	test('a decision overrides the geometry and publishes the new totals', async () => {
		const { database, service, events, routes } = setup()
		insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
		insertLight(database, 'f', 2, NIGHT, 'camera', { exposure: 120, filter: 'Ha' } as FrameCaptureSettings)
		service.save('c1', M42)

		const decide = (id: string, decisions: readonly object[]) => routes['/api/campaigns/:id/frames'].PUT(request(`/api/campaigns/${id}/frames`, { id }, { method: 'PUT', body: JSON.stringify({ decisions }) }))
		expect((await decide('c1', [{ frameId: 'f', decision: 'attached' }])).status).toBe(204)
		expect(events.at(-1)).toMatchObject({ type: 'campaign:progress', id: 'c1', summary: { frames: 2, seconds: 420 } })

		// Decisions about several frames are applied together and publish the totals once; a frame that does not exist is passed over.
		const published = events.length
		expect(
			(
				await decide('c1', [
					{ frameId: 'a', decision: 'excluded' },
					{ frameId: 'missing', decision: 'attached' },
				])
			).status,
		).toBe(204)
		expect(events.length).toBe(published + 1)
		expect(service.campaign('c1')?.summary).toMatchObject({ frames: 1, seconds: 120 })
		expect(service.frames('c1', 'excluded')?.frames.map((frame) => frame.frameId)).toEqual(['a'])
		expect((await decide('missing', [{ frameId: 'a', decision: 'excluded' }])).status).toBe(404)

		// An absent decision lets the geometry decide again.
		expect((await decide('c1', [{ frameId: 'a' }, { frameId: 'f' }])).status).toBe(204)
		expect(service.campaign('c1')?.summary).toMatchObject({ frames: 1, seconds: 300 })
	})

	test('a page counts the frames of every state, of one night when asked, with their offset and file', async () => {
		const { database, service, routes } = setup()
		insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
		insertLight(database, 'b', 2, NIGHT + 86_400_000, 'camera', capture('Ha', deg(0.05)))
		insertLight(database, 'c', 3, NIGHT + 86_400_000, 'camera', capture('Ha', deg(0.15)))
		insertLight(database, 'd', 4, NIGHT + 86_400_000, 'camera', { exposure: 300, filter: 'Ha' } as FrameCaptureSettings)
		service.save('c1', M42)
		service.decide('c1', [{ frameId: 'd', decision: 'excluded' }])

		const page = (night?: string) => routes['/api/campaigns/:id/frames'].GET(request(`/api/campaigns/c1/frames?state=matched${night ? `&night=${night}&zone=America/Sao_Paulo` : ''}`, { id: 'c1' })).json() as Promise<CampaignFramePage>
		const all = await page()
		expect(all.counts).toEqual({ matched: 2, candidates: 1, excluded: 1 })
		expect(all.frames.map((frame) => frame.frameId)).toEqual(['b', 'a'])
		expect(all.frames[0].offset).toBeCloseTo(deg(0.05), 6)
		expect(all.frames[1]).toMatchObject({ offset: 0, path: '/a.fit' })

		const second = await page('2026-12-19')
		expect(second.counts).toEqual({ matched: 1, candidates: 1, excluded: 1 })
		expect(second.frames.map((frame) => frame.frameId)).toEqual(['b'])
	})

	test('follows the frames of the registry as they are written and deleted', () => {
		const { database, service, events } = setup()
		service.save('c1', M42)
		expect(service.campaign('c1')?.summary.frames).toBe(0)

		insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
		const frame = { frameId: 'a', frameType: 'LIGHT', origin: 'capture' } as CaptureFrameSummary
		service.frameChanged({ type: 'captureFrame:updated', frame, source: {} as never })
		expect(events.at(-1)).toMatchObject({ type: 'campaign:progress', id: 'c1', summary: { frames: 1 } })

		database.db.query("DELETE FROM capture_frames WHERE frame_id = 'a'").run()
		service.frameChanged({ type: 'captureFrame:updated', frame, source: {} as never })
		expect(events.at(-1)).toMatchObject({ type: 'campaign:progress', id: 'c1', summary: { frames: 0 } })
	})

	test('a merge of its camera moves a campaign, and a deletion leaves it without one', () => {
		const { database, service, events } = setup()
		service.save('c1', { ...M42, cameraId: 'other' })
		insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
		expect(service.campaign('c1')?.summary.frames).toBe(0)

		database.db.query("UPDATE campaigns SET camera_id = 'camera' WHERE camera_id = 'other'").run()
		service.equipmentRemoved()
		expect(events.at(-1)).toMatchObject({ type: 'campaign:updated', campaign: { id: 'c1', cameraId: 'camera', summary: { frames: 1 } } })

		database.db.query("DELETE FROM equipment WHERE equipment_id = 'camera'").run()
		service.equipmentRemoved()
		expect(service.campaign('c1')).not.toHaveProperty('cameraId')
		expect(service.campaign('c1')?.summary.frames).toBe(0)
	})
})

test('the pace is the median of the hours of the nights with frames', () => {
	const hours = (value: number) => ({ seconds: value * 3600 })
	expect(campaignPace([{ hours: 10, seconds: 3600 }], [hours(2), hours(3)])).toBeUndefined()
	expect(campaignPace([{ hours: 10, seconds: 3600 }], [hours(2), hours(3), hours(1), hours(0)])).toEqual({ hoursPerNight: 2, nights: 3, remainingNights: 5 })
})

test('a match tells the campaigns of the camera a field would count toward through the optics', async () => {
	const { service, routes } = setup()
	service.save('c1', M42)
	service.save('c2', { ...M42, name: 'Oriented', orientation: { positionAngle: deg(90), flipEquivalent: false } })
	service.save('c3', { ...M42, name: 'Other camera', cameraId: 'other' })
	const body = {
		cameraId: 'camera',
		focalLength: 800,
		pixelSize: { x: 3.76, y: 3.76 },
		aims: [
			{ key: 'a', rightAscension: M42.rightAscension, declination: M42.declination },
			{ key: 'b', rightAscension: M42.rightAscension, declination: M42.declination, positionAngle: deg(90.5) },
			{ key: 'c', rightAscension: 0, declination: 0 },
		],
	}
	const response = await routes['/api/campaigns/match'].POST(request('/api/campaigns/match', {}, { method: 'POST', body: JSON.stringify(body) }))
	const { matches } = (await response.json()) as CampaignMatchResult
	expect(matches.a.map((campaign) => campaign.id)).toEqual(['c1'])
	expect(matches.b.map((campaign) => campaign.id)).toEqual(['c1', 'c2'])
	expect(matches.c).toEqual([])
	expect(service.match({ ...body, focalLength: 400 }).matches.a).toEqual([])
})

test('a goal is announced once when the accepted frames first meet it, never when already met', () => {
	const { database, service, events } = setup()
	insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
	// A goal of 10 minutes of Ha: two 300 s frames meet it.
	service.save('c1', {
		...M42,
		goals: [
			{ filter: 'Ha', hours: 1 / 6 },
			{ filter: 'OIII', hours: 1 },
		],
	})
	const reached = () => events.filter((event) => event.type === 'campaign:goalReached')

	insertLight(database, 'b', 2, NIGHT + 600_000, 'camera', capture('ha'))
	service.frameChanged({ type: 'captureFrame:updated', frame: { frameId: 'b', frameType: 'LIGHT', origin: 'capture' } as CaptureFrameSummary, source: {} as never })
	expect(reached()).toMatchObject([{ id: 'c1', name: 'M42', filter: 'Ha', hours: 1 / 6 }])

	insertLight(database, 'c', 3, NIGHT + 1_200_000, 'camera', capture('Ha'))
	service.frameChanged({ type: 'captureFrame:updated', frame: { frameId: 'c', frameType: 'LIGHT', origin: 'capture' } as CaptureFrameSummary, source: {} as never })
	expect(reached()).toHaveLength(1)

	// Excluded below the goal and included again, it crosses once more.
	service.decide('c1', [{ frameId: 'b', decision: 'excluded' }])
	service.decide('c1', [{ frameId: 'c', decision: 'excluded' }])
	service.decide('c1', [{ frameId: 'c' }])
	expect(reached()).toHaveLength(2)
})

test('the first count after a restart announces a goal the new frame meets, not the goals met before', () => {
	const { database, service, events } = setup()
	insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
	insertLight(database, 'b', 2, NIGHT + 600_000, 'camera', capture('OIII'))
	database.db.query("INSERT INTO campaigns (id, name, camera_id, document, revision, created_at, updated_at) VALUES ('c1', 'M42', 'camera', ?, 1, 1, 1)").run(
		JSON.stringify({
			rightAscension: M42.rightAscension,
			declination: M42.declination,
			optics: OPTICS,
			goals: [
				{ filter: 'Ha', hours: 1 / 12 },
				{ filter: 'OIII', hours: 1 / 6 },
			],
			archived: false,
		}),
	)
	insertLight(database, 'c', 3, NIGHT + 1_200_000, 'camera', capture('OIII'))
	service.frameChanged({ type: 'captureFrame:updated', frame: { frameId: 'c', frameType: 'LIGHT', origin: 'capture' } as CaptureFrameSummary, source: {} as never })
	expect(events.filter((event) => event.type === 'campaign:goalReached')).toMatchObject([{ filter: 'OIII' }])
})

test('the first count after a restart announces the goal a new frame meets for every campaign of its camera', () => {
	const { database, service, events } = setup()
	insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
	const document = JSON.stringify({ rightAscension: M42.rightAscension, declination: M42.declination, optics: OPTICS, goals: [{ filter: 'Ha', hours: 1 / 6 }], archived: false })
	for (const id of ['c1', 'c2']) database.db.query("INSERT INTO campaigns (id, name, camera_id, document, revision, created_at, updated_at) VALUES (?, ?, 'camera', ?, 1, 1, 1)").run(id, id, document)
	insertLight(database, 'b', 2, NIGHT + 600_000, 'camera', capture('Ha'))
	service.frameChanged({ type: 'captureFrame:updated', frame: { frameId: 'b', frameType: 'LIGHT', origin: 'capture' } as CaptureFrameSummary, source: {} as never })
	expect(events.filter((event) => event.type === 'campaign:goalReached').map((event) => 'id' in event && event.id)).toEqual(['c1', 'c2'])
})

test('stacking leaves out the frames whose file was deleted, and their nights are not told unstacked', async () => {
	const { database, service, imports, deleted } = setup()
	insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
	insertLight(database, 'b', 2, NIGHT + 600_000, 'camera', capture('Ha'))
	insertLight(database, 'c', 3, NIGHT + 86_400_000, 'camera', capture('Ha'))
	service.save('c1', M42)
	deleted.add('/b.fit')
	deleted.add('/c.fit')

	await service.stack('c1', { nights: ['2026-12-18', '2026-12-19'], zone: 'America/Sao_Paulo' })
	expect(imports).toEqual([{ projectId: 'p1', paths: ['/a.fit'] }])
	expect(service.progress('c1', 'America/Sao_Paulo')?.stacking).toEqual({ projectId: 'p1', unstacked: ['2026-12-18'] })
})

test('stacking imports the accepted frames of the nights chosen into the campaign project, created once', async () => {
	const { database, service, events, projects, imports } = setup()
	insertLight(database, 'a', 1, NIGHT, 'camera', capture('Ha'))
	insertLight(database, 'b', 2, NIGHT + 86_400_000, 'camera', capture('Ha'))
	insertLight(database, 'off', 3, NIGHT, 'camera', capture('Ha', deg(1.2)))
	service.save('c1', M42)

	expect(await service.stack('c1', { nights: ['2026-12-18'], zone: 'America/Sao_Paulo' })).toEqual({ projectId: 'p1', job: { jobId: 'j1', projectId: 'p1' } as never })
	expect(imports).toEqual([{ projectId: 'p1', paths: ['/a.fit'] }])
	expect(service.campaign('c1')?.stackingProjectId).toBe('p1')
	expect(events.at(-1)).toMatchObject({ type: 'campaign:updated', campaign: { stackingProjectId: 'p1' } })

	// The frames the project holds are left out, and the nights not in it are told.
	projects.get('p1')!.add('/a.fit')
	expect(service.progress('c1', 'America/Sao_Paulo')?.stacking).toEqual({ projectId: 'p1', unstacked: ['2026-12-19'] })
	expect(await service.stack('c1', { nights: ['2026-12-18'], zone: 'America/Sao_Paulo' })).toEqual({ projectId: 'p1' })
	await service.stack('c1', { nights: ['2026-12-18', '2026-12-19'], zone: 'America/Sao_Paulo' })
	expect(imports.at(-1)).toEqual({ projectId: 'p1', paths: ['/b.fit'] })
	expect(projects.size).toBe(1)

	// A project deleted is created again.
	database.db.query("DELETE FROM stack_projects WHERE project_id = 'p1'").run()
	projects.delete('p1')
	expect(service.campaign('c1')).not.toHaveProperty('stackingProjectId')
	expect((await service.stack('c1', { nights: ['2026-12-19'], zone: 'America/Sao_Paulo' }))?.projectId).toBe('p2')
})
