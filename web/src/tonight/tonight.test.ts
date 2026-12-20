import { expect, test } from 'bun:test'
import type { SequencerRunRecord, SequencerRunSnapshot } from 'api'
import { AFTER_NIGHT_MS, followedRun, formatElapsed, lastEndedRun, tonightView } from './tonight'

const NOW = Date.UTC(2026, 11, 20, 23)
const QUIET = { runs: 0, activity: false, lacking: false, now: NOW }

test('what runs decides the view before anything else', () => {
	expect(tonightView({ ...QUIET, runs: 1, activity: true, lacking: true, lastEndedAt: NOW })).toBe('run')
	// Work by hand shows the same console, even on a profile that still lacks a site.
	expect(tonightView({ ...QUIET, activity: true, lacking: true })).toBe('manual')
})

test('a profile that lacks something sees what to do before anything of the night', () => {
	expect(tonightView({ ...QUIET, lacking: true, lastEndedAt: NOW - 1000 })).toBe('firstLight')
})

test('a run that ended is the night that just ended for twelve hours', () => {
	expect(tonightView({ ...QUIET, lastEndedAt: NOW - 1000 })).toBe('after')
	expect(tonightView({ ...QUIET, lastEndedAt: NOW - AFTER_NIGHT_MS + 1 })).toBe('after')
	expect(tonightView({ ...QUIET, lastEndedAt: NOW - AFTER_NIGHT_MS })).toBe('before')
	expect(tonightView(QUIET)).toBe('before')
})

test('the route names the run followed, the first one otherwise', () => {
	const runs = [{ runId: 'a' }, { runId: 'b' }]
	expect(followedRun(runs, 'b')).toEqual({ runId: 'b' })
	expect(followedRun(runs, 'gone')).toEqual({ runId: 'a' })
	expect(followedRun(runs, undefined)).toEqual({ runId: 'a' })
	expect(followedRun([], 'a')).toBeUndefined()
})

test('the run that ended last is the profile’s own, a snapshot before its history row', () => {
	const snapshot = { runId: 'r2', profileId: 'p', endedAt: 200, log: [] } as unknown as SequencerRunSnapshot
	const live = { runId: 'r3', profileId: 'p' } as unknown as SequencerRunSnapshot
	const rows = [
		{ runId: 'r2', profileId: 'p', endedAt: 200 },
		{ runId: 'r1', profileId: 'p', endedAt: 100 },
		{ runId: 'r9', profileId: 'other', endedAt: 900 },
	] as unknown as SequencerRunRecord[]
	expect(lastEndedRun([live, snapshot], rows, 'p')).toBe(snapshot)
	expect(lastEndedRun([live], rows, 'p')?.runId).toBe('r2')
	expect(lastEndedRun([live], [], 'p')).toBeUndefined()
})

test('a night is told in hours and minutes', () => {
	expect(formatElapsed(12 * 60_000 + 59_000)).toBe('12 min')
	expect(formatElapsed(5 * 3_600_000 + 7 * 60_000)).toBe('5 h 07 min')
	expect(formatElapsed(-5)).toBe('0 min')
})
