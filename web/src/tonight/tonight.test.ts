import { expect, test } from 'bun:test'
import type { SequencerRunRecord, SequencerRunSnapshot } from 'api'
import { AFTER_NIGHT_MS, followedRun, formatElapsed, lastEndedRun, moonLane, type ReadinessFacts, readinessParts, tonightView } from './tonight'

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

test('the Moon is a lane of the night band: solid while it is up, and said to be down when it never is', () => {
	const display = { start: Date.UTC(2026, 11, 20, 21), end: Date.UTC(2026, 11, 21, 9) }
	const moon = { time: 0, illuminatedFraction: 0.87, phase: 'waxingGibbous' as const, above: [{ start: display.start, end: Date.UTC(2026, 11, 21, 5, 24) }] }

	expect(moonLane({ display, moon }, 'UTC')).toEqual({ id: 'moon', name: 'Moon', spans: [{ ...moon.above[0], look: 'solid' }], title: 'Moon 87% lit, up until 05:24' })
	expect(moonLane({ display, moon: { ...moon, above: [] } }, 'UTC')).toEqual({ id: 'moon', name: 'Moon', spans: [], title: 'Moon 87% lit, below the horizon', note: { text: 'Below the horizon', tone: 'muted' } })
})

test('the readiness line names only what is not ready', () => {
	const READY: ReadinessFacts = { site: 'Itabirito', connections: ['Simulator'], connection: 'connected', assigned: 10, connected: 10, absent: [], safety: ['Disarmed', 'muted'] }
	const texts = (facts: ReadinessFacts) => readinessParts(facts).map(({ text, tone }) => (tone ? `${text} (${tone})` : text))

	expect(texts(READY)).toEqual(['Itabirito', 'Simulator connected', 'All 10 devices connected', 'Safety disarmed'])
	expect(texts({ ...READY, absent: ['Main Camera'], safety: ['Safe', 'success'] })).toEqual(['Itabirito', 'Simulator connected', 'Main Camera not connected (danger)', 'Safety safe'])
	expect(texts({ ...READY, absent: ['Main Camera', 'Focuser'] })[2]).toBe('Main Camera and Focuser not connected (danger)')
	expect(texts({ ...READY, absent: ['Main Camera', 'Focuser', 'Mount'] })[2]).toBe('3 of 10 devices not connected (danger)')
	expect(texts({ ...READY, assigned: 1, connected: 1 })[2]).toBe('Its device connected')
	// One still connecting is neither connected nor missing.
	expect(texts({ ...READY, connected: 9 })[2]).toBe('9 of 10 devices connected')
	expect(texts({ ...READY, site: undefined, connections: [], connection: 'disconnected', assigned: 0, connected: 0, safety: ['Unsafe, shutdown in 00:12', 'warning'] })).toEqual([
		'No observing site (warning)',
		'No connection used (warning)',
		'No device assigned (warning)',
		'Safety unsafe, shutdown in 00:12 (warning)',
	])
	expect(texts({ ...READY, connections: ['Simulator', 'Roof'], connection: 'partial' })[1]).toBe('Simulator and Roof partly connected')
	expect(texts({ ...READY, connection: 'disconnected' })[1]).toBe('Simulator not connected (warning)')
})
