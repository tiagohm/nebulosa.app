import { describe, expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { type CampaignEvent, type CampaignFramePage, type CampaignProgress, type CampaignSaveRequest, CampaignService, CampaignStore, campaignPace, createCampaignRoutes } from './campaigns'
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
	const service = new CampaignService({ store: new CampaignStore(database), frames, listener: (event) => events.push(event) })
	return { database, service, events, routes: createCampaignRoutes(service) }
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

		const decide = (frameId: string, decision: string) => routes['/api/campaigns/:id/frames/:frameId'].PUT(request(`/api/campaigns/c1/frames/${frameId}`, { id: 'c1', frameId }, { method: 'PUT', body: JSON.stringify({ decision }) }))
		expect((await decide('f', 'attached')).status).toBe(204)
		expect(events.at(-1)).toMatchObject({ type: 'campaign:progress', id: 'c1', summary: { frames: 2, seconds: 420 } })
		expect((await decide('a', 'excluded')).status).toBe(204)
		expect(service.campaign('c1')?.summary).toMatchObject({ frames: 1, seconds: 120 })
		expect(service.frames('c1', 'excluded')?.frames.map((frame) => frame.frameId)).toEqual(['a'])
		expect((await decide('missing', 'attached')).status).toBe(404)

		const cleared = routes['/api/campaigns/:id/frames/:frameId'].DELETE(request('/api/campaigns/c1/frames/a', { id: 'c1', frameId: 'a' }, { method: 'DELETE' }))
		expect(cleared.status).toBe(204)
		expect(service.campaign('c1')?.summary).toMatchObject({ frames: 2 })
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
