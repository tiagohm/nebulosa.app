import { expect, test } from 'bun:test'
import type { SequencerPlanDetail, SequencerRunSnapshot } from 'api'
import { proxy } from 'valtio'
import { activeRuns, deviceLines, doesStep, findRun, formatNightDuration, handleSequencerEvent, isLive, lastRunOf, runBadge, runActivity, runTime, type SequencerState } from './sequencer'

function state(): SequencerState {
	return proxy<SequencerState>({ plans: [], details: {}, runs: {}, history: [{ runId: 'old' } as never], windows: {}, loaded: true })
}

function run(patch: Partial<SequencerRunSnapshot> = {}): SequencerRunSnapshot {
	return {
		runId: 'run',
		planId: 'plan',
		planName: 'Plan',
		planRevision: 1,
		profileId: 'profile',
		siteName: 'Site',
		devices: { camera: { connectionId: 'c', deviceId: 'camera' } },
		state: 'running',
		phase: 'targets',
		guiding: 'none',
		summary: { targets: [], failures: [], frames: 0, autoFocusRuns: 0, flips: 0, dithers: 0, durations: {} },
		log: [],
		startedAt: 1,
		revision: 1,
		...patch,
		forecast: patch.forecast ?? [],
	}
}

test('a run snapshot replaces an older one of the same run, never a newer one', () => {
	const mirror = state()
	handleSequencerEvent(mirror, { type: 'sequencer:run', run: run({ revision: 2, summary: { targets: [], failures: [], frames: 2, autoFocusRuns: 0, flips: 0, dithers: 0, durations: {} } }) })
	handleSequencerEvent(mirror, { type: 'sequencer:run', run: run({ revision: 1 }) })
	expect(mirror.runs.run.summary.frames).toBe(2)
	expect(activeRuns(mirror)).toHaveLength(1)
	expect(runActivity(mirror.runs.run)).toBe('running')
	expect(runActivity(run({ step: { kind: 'wait', description: 'Waiting', startedAt: 1 } }))).toBe('waiting')
	expect(runActivity(run({ phase: 'ending' }))).toBe('ending')
	expect(runActivity(run({ state: 'stopping' }))).toBe('stopping')
})

test('progress updates the plan the tab opened, and a deleted plan leaves the mirror', () => {
	const mirror = state()
	mirror.plans = [{ id: 'plan', name: 'Plan', revision: 1, updatedAt: 1, targets: 1, total: 10, acquired: 0 }]
	mirror.details.plan = { plan: { id: 'plan' }, revision: 1, createdAt: 1, updatedAt: 1, progress: [] } as unknown as SequencerPlanDetail
	handleSequencerEvent(mirror, { type: 'sequencer:progress', planId: 'plan', runId: 'run', progress: [{ blockId: 'b', acquired: 3, accepted: 3, updatedAt: 5 }] })
	expect(mirror.details.plan.progress).toEqual([{ blockId: 'b', acquired: 3, accepted: 3, updatedAt: 5 }])

	handleSequencerEvent(mirror, { type: 'sequencer:plan', planId: 'other', summary: { id: 'other', name: 'Other', revision: 1, updatedAt: 2, targets: 0, total: 0, acquired: 0 } })
	expect(mirror.plans.map((plan) => plan.id)).toEqual(['other', 'plan'])
	handleSequencerEvent(mirror, { type: 'sequencer:plan', planId: 'plan' })
	expect(mirror.plans.map((plan) => plan.id)).toEqual(['other'])
	expect(mirror.details.plan).toBeUndefined()
})

test('a clear of the history of a plan forgets its ended runs, and keeps its run going on and the runs of other plans', () => {
	const mirror = state()
	mirror.history = [{ runId: 'a', planId: 'plan' } as never, { runId: 'b', planId: 'other' } as never]
	mirror.runs = { a: run({ runId: 'a', endedAt: 2 }), live: run({ runId: 'live' }), b: run({ runId: 'b', planId: 'other', endedAt: 3 }) }
	handleSequencerEvent(mirror, { type: 'sequencer:history', planId: 'plan' })
	expect(mirror.history.map((row) => row.runId)).toEqual(['b'])
	expect(Object.keys(mirror.runs).toSorted()).toEqual(['b', 'live'])
})

test('the last run of a plan is its newest, from this process or the history', () => {
	const mirror = state()
	mirror.history = [{ runId: 'h', planId: 'plan', planName: 'Plan', planRevision: 1, site: {} as never, state: 'completed', startedAt: 5 }]
	expect(lastRunOf(mirror, 'plan')?.runId).toBe('h')
	mirror.runs.run = run({ startedAt: 9 })
	expect(lastRunOf(mirror, 'plan')?.runId).toBe('run')
	expect(lastRunOf(mirror, 'other')).toBeUndefined()
})

test('a length of the night drops its seconds from ten minutes on', () => {
	expect(formatNightDuration(45)).toBe('45.0 s')
	expect(formatNightDuration(3000)).toBe('50 min')
	expect(formatNightDuration(6000)).toBe('1 h 40 min')
})

test('a live run is badged by what it does, an ended one by how it ended, and a run is found where it is', () => {
	expect(runBadge(run({ step: { kind: 'wait', description: 'Waiting', startedAt: 1 } }))).toEqual({ label: 'Waiting', tone: 'neutral' })
	expect(runBadge(run())).toEqual({ label: 'Running', tone: 'active' })
	expect(runBadge(run({ state: 'stopped', endedAt: 5 }))).toEqual({ label: 'Stopped', tone: 'neutral' })
	const mirror = state()
	mirror.runs.run = run()
	expect(findRun(mirror, 'run')?.runId).toBe('run')
	expect(findRun(mirror, 'old')?.runId).toBe('old')
	expect(isLive(mirror.runs.run)).toBeTrue()
})

test('devices that are not ready are gathered by what is wrong with them', () => {
	expect(deviceLines(['The Main Camera of the setup is not connected', 'The Mount of the setup is not connected', 'The Dome of the setup is not assigned', 'Something else'])).toEqual(['Not connected: Main Camera, Mount', 'Not assigned: Dome', 'Something else'])
})

test('a step reads as what the run does', () => {
	expect(doesStep('Park the mount')).toBe('parks the mount')
	expect(doesStep('Close the dome or roof')).toBe('closes the dome or roof')
	expect(doesStep('Warm the camera to 5 °C')).toBe('warms the camera to 5 °C')
})

test('the time of an ended run splits by kind of action, the longest first, and the rest falls between the steps', () => {
	const summary = { targets: [{ targetId: 't', name: 'M42', outcome: 'completed' as const, frames: 10, seconds: 3000, filters: [] }], durations: { capture: 3_300_000, slew: 60_000, dither: 120_000 } }
	const time = runTime(summary, 0, 3_600_000)!
	expect(time.efficiency).toBeCloseTo(3000 / 3600, 9)
	expect(time.shares.map((share) => [share.kind, share.ms])).toEqual([
		['capture', 3_300_000],
		['dither', 120_000],
		['slew', 60_000],
		[undefined, 120_000],
	])
	expect(runTime(summary, 0, undefined)).toBeUndefined()
})

test('actions of the time of a run too short for a row of their own are folded into one Other row', () => {
	const summary = { targets: [], durations: { capture: 3_000_000, unpark: 2000, beginEnd: 1000, slew: 570_000 } }
	const time = runTime(summary, 0, 3_600_000)!
	expect(time.shares.map((share) => [share.label, share.ms])).toEqual([
		['Exposures, downloads, and saves', 3_000_000],
		['Slews', 570_000],
		['Between the steps', 27_000],
		['Other', 3000],
	])
	// A single short action keeps its row.
	expect(runTime({ targets: [], durations: { capture: 3_598_000, unpark: 2000 } }, 0, 3_600_000)!.shares.map((share) => share.label)).toEqual(['Exposures, downloads, and saves', 'Unparking the mount'])
})
