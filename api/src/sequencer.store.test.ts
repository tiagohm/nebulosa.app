import { expect, test } from 'bun:test'
import { AppDatabase } from './database'
import { createSequencerRoutes, type SequencerEvent, type SequencerPlanSaved, SequencerService } from './sequencer'
import { samplePlan, sampleBlock, sampleTarget } from './sequencer.fixture'
import { exportSequencerPlan } from './sequencer.plan'
import { SequencerPlanStore, SequencerRunStore } from './sequencer.store'

const SITE = { name: 'Site', latitude: -23, longitude: -46, elevation: 800, timeZone: 'America/Sao_Paulo' }

function setup() {
	const database = AppDatabase.memory()
	const plans = new SequencerPlanStore(database)
	const runs = new SequencerRunStore(database)
	const events: SequencerEvent[] = []
	// The routes of the plans read none of the sources of the runs.
	const service = new SequencerService(plans, runs, (event) => events.push(event), {} as never)
	let sequence = 0
	// A saved frame of the capture frame registry, which a run frame refers to.
	const frame = () => {
		const frameId = `frame-${++sequence}`
		database.db.query("INSERT INTO capture_frames (frame_id, sequence, connection_id, device_id, camera_name, origin, session_id, generation, time, frame_type, path) VALUES (?, ?, 'c', 'd', 'Camera', 'capture', 's', ?, 1, 'LIGHT', ?)").run(frameId, sequence, sequence, `/${frameId}.fit`)
		return frameId
	}
	return { database, plans, runs, events, service, frame, routes: createSequencerRoutes(service) }
}

const TWO_BLOCKS = samplePlan({ targets: [sampleTarget({ blocks: [sampleBlock({ id: 'L', count: 4 }), sampleBlock({ id: 'R', filter: 'R', count: 2 })] })] })

test('a plan is created at revision 1, saved from the revision it was edited from, and refused from another', () => {
	const { plans } = setup()
	const created = plans.save(TWO_BLOCKS, 0, false)
	expect(created).toMatchObject({ status: 'saved', record: { revision: 1, plan: TWO_BLOCKS }, progressReset: [] })
	expect(plans.save({ ...TWO_BLOCKS, name: 'Again' }, 0, false)).toMatchObject({ status: 'conflict', current: { revision: 1 } })
	expect(plans.save({ ...TWO_BLOCKS, name: 'Renamed' }, 1, false)).toMatchObject({ status: 'saved', record: { revision: 2, plan: { name: 'Renamed' } } })
	expect(plans.list()).toMatchObject([{ id: 'plan', name: 'Renamed', revision: 2, targets: 1, total: 6, acquired: 0 }])
})

test('a frame of a run is linked and counted in one transaction, and a block changed meanwhile gets no progress', () => {
	const { plans, runs, frame } = setup()
	plans.save(TWO_BLOCKS, 0, false)
	runs.start({ runId: 'run', planId: 'plan', planName: 'Plan', planRevision: 1, site: SITE, startedAt: 1 })
	const [l, r] = TWO_BLOCKS.targets[0].blocks

	expect(plans.recordFrame({ runId: 'run', planId: 'plan', frameId: frame(), targetId: 'target', block: l }, 10)).toEqual({ blockId: 'L', acquired: 1, accepted: 1, updatedAt: 10 })
	expect(plans.recordFrame({ runId: 'run', planId: 'plan', frameId: frame(), targetId: 'target', block: l }, 20)).toEqual({ blockId: 'L', acquired: 2, accepted: 2, updatedAt: 20 })
	expect(plans.list()[0]).toMatchObject({ total: 6, acquired: 2 })

	// The tab changed R to another filter while the run took it with the filter it started with.
	plans.save(samplePlan({ targets: [sampleTarget({ blocks: [l, { ...r, filter: 'G' }] })] }), 1, false)
	expect(plans.recordFrame({ runId: 'run', planId: 'plan', frameId: frame(), targetId: 'target', block: r }, 30)).toBeUndefined()
	expect(runs.frames('run').map((entry) => entry.blockId)).toEqual(['L', 'L', 'R'])
	expect(plans.progress('plan')).toEqual([{ blockId: 'L', acquired: 2, accepted: 2, updatedAt: 20 }])
})

test('a save dropping acquired progress is refused naming it until confirmed, and then resets it', () => {
	const { plans, runs, frame } = setup()
	plans.save(TWO_BLOCKS, 0, false)
	runs.start({ runId: 'run', planId: 'plan', planName: 'Plan', planRevision: 1, site: SITE, startedAt: 1 })
	const [l, r] = TWO_BLOCKS.targets[0].blocks
	plans.recordFrame({ runId: 'run', planId: 'plan', frameId: frame(), targetId: 'target', block: l })
	plans.recordFrame({ runId: 'run', planId: 'plan', frameId: frame(), targetId: 'target', block: r })

	const edited = samplePlan({ targets: [sampleTarget({ blocks: [{ ...l, binning: 2 }] })] })
	expect(plans.save(edited, 1, false)).toEqual({
		status: 'progressReset',
		blocks: [
			{ blockId: 'L', acquired: 1 },
			{ blockId: 'R', acquired: 1 },
		],
	})
	expect(plans.save(edited, 1, true)).toMatchObject({ status: 'saved', record: { revision: 2 }, progressReset: ['L'] })
	expect(plans.progress('plan')).toEqual([])
	// The frames stay recorded for the run.
	expect(runs.frames('run')).toHaveLength(2)
})

test('runs are recorded at their start and end, and one left running by a previous server is interrupted', () => {
	const { runs } = setup()
	runs.start({ runId: 'a', planId: 'missing', planName: 'Plan', planRevision: 3, profileId: 'profile', site: SITE, startedAt: 1 })
	runs.start({ runId: 'b', planName: 'Plan', planRevision: 3, site: SITE, startedAt: 2 })
	runs.end('b', 'completed', undefined, { targets: [], failures: [], frames: 0, autoFocusRuns: 0, flips: 0, dithers: 0, durations: {} }, [{ at: 4, level: 'warning', message: 'Auto Focus failed' }], 5)
	runs.interruptRunning(9)

	expect(runs.list(10)).toEqual([
		{ runId: 'b', planName: 'Plan', planRevision: 3, site: SITE, state: 'completed', summary: { targets: [], failures: [], frames: 0, autoFocusRuns: 0, flips: 0, dithers: 0, durations: {} }, log: [{ at: 4, level: 'warning', message: 'Auto Focus failed' }], startedAt: 2, endedAt: 5 },
		// A plan that does not exist is not linked.
		{ runId: 'a', planName: 'Plan', planRevision: 3, profileId: 'profile', site: SITE, state: 'interrupted', reason: 'The server stopped while the run was going on', startedAt: 1, endedAt: 9 },
	])
})

test('clearing the history of a plan deletes its ended runs with their frames, and keeps a run going on and the runs of other plans', () => {
	const { plans, runs, database, frame, events, routes } = setup()
	plans.save(TWO_BLOCKS, 0, false)
	plans.save({ ...TWO_BLOCKS, id: 'other' }, 0, false)
	const summary = { targets: [], failures: [], frames: 1, autoFocusRuns: 0, flips: 0, dithers: 0, durations: {} }
	runs.start({ runId: 'ended', planId: 'plan', planName: 'Plan', planRevision: 1, site: SITE, startedAt: 1 })
	runs.end('ended', 'completed', undefined, summary, [], 2)
	plans.recordFrame({ runId: 'ended', planId: 'plan', frameId: frame(), targetId: 'target', block: sampleBlock({ id: 'L', count: 4 }) })
	runs.start({ runId: 'running', planId: 'plan', planName: 'Plan', planRevision: 1, site: SITE, startedAt: 3 })
	runs.start({ runId: 'elsewhere', planId: 'other', planName: 'Other', planRevision: 1, site: SITE, startedAt: 4 })
	runs.end('elsewhere', 'stopped', 'Stopped', summary, [], 5)

	const route = routes['/api/sequencer/plans/:id/history'] as unknown as Record<string, (req: Request & { params: { id: string } }) => Response>
	const response = route.DELETE(Object.assign(new Request('http://localhost/', { method: 'DELETE' }), { params: { id: 'plan' } }))
	expect(response.status).toBe(200)
	expect(runs.list(10).map((run) => run.runId)).toEqual(['elsewhere', 'running'])
	expect(runs.frames('ended')).toEqual([])
	// The progress the run added stays with the plan.
	expect(plans.progress('plan')).toMatchObject([{ blockId: 'L', acquired: 1 }])
	expect(events.at(-1)).toEqual({ type: 'sequencer:history', planId: 'plan' })
	expect(route.DELETE(Object.assign(new Request('http://localhost/', { method: 'DELETE' }), { params: { id: 'missing' } })).status).toBe(404)
	expect(database.db.query('SELECT COUNT(*) AS count FROM sequencer_run_frames').get()).toEqual({ count: 0 })
})

test('the routes save, import, reset, and delete plans, publishing their changes', async () => {
	const { routes, events } = setup()
	const route = routes['/api/sequencer/plans/:id'] as unknown as Record<string, (req: Request & { params: { id: string } }) => Response | Promise<Response>>
	const request = (method: string, body?: unknown) => Object.assign(new Request('http://localhost/', { method, body: body === undefined ? undefined : JSON.stringify(body) }), { params: { id: 'plan' } })

	const invalid = await route.PUT(request('PUT', { plan: samplePlan({ name: '' }), expectedRevision: 0 }))
	expect(invalid.status).toBe(422)
	expect(await invalid.json()).toMatchObject({ code: 'invalidPlan', errors: ['The plan has no name'] })

	const saved = await route.PUT(request('PUT', { plan: TWO_BLOCKS, expectedRevision: 0 }))
	expect(saved.status).toBe(200)
	expect(events).toEqual([{ type: 'sequencer:plan', planId: 'plan', summary: expect.objectContaining({ revision: 1 }) }])

	const stale = await route.PUT(request('PUT', { plan: TWO_BLOCKS, expectedRevision: 0 }))
	expect(stale.status).toBe(409)
	expect(await stale.json()).toMatchObject({ code: 'conflict', current: { revision: 1 } })

	const imported = await routes['/api/sequencer/plans/import'].POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify(exportSequencerPlan(TWO_BLOCKS)) }) as never)
	expect(imported.status).toBe(201)
	const { plan } = (await imported.json()) as SequencerPlanSaved
	expect(plan.id).not.toBe('plan')
	expect(plan.targets[0].blocks.map((block) => block.id)).toEqual(['L', 'R'])

	const other = await routes['/api/sequencer/plans/import'].POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ ...exportSequencerPlan(TWO_BLOCKS), schemaVersion: 99 }) }) as never)
	expect(other.status).toBe(422)
	expect(await other.json()).toMatchObject({ code: 'schemaVersion' })

	const reset = await (routes['/api/sequencer/plans/:id/progress/reset'] as unknown as Record<string, (req: Request & { params: { id: string } }) => Promise<Response>>).POST(request('POST', {}))
	expect(await reset.json()).toEqual([])
	expect(events.at(-2)).toEqual({ type: 'sequencer:progress', planId: 'plan', progress: [] })

	expect((await route.DELETE(request('DELETE'))).status).toBe(204)
	expect(events.at(-1)).toEqual({ type: 'sequencer:plan', planId: 'plan' })
	expect((await route.GET(request('GET'))).status).toBe(404)
})
