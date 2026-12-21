import { expect, test } from 'bun:test'
import type { SequencerTargetNight } from 'api'
import { laneOfNight } from './NightTimeline'

const NIGHT: SequencerTargetNight = { targetId: 'm42', intervals: [{ start: 10, end: 20 }], moon: [], window: { start: 10, end: 20 }, needed: 5, planned: 5 }

test('a lane says a target is not reached when the targets before it fill its window, and nothing while its night is unknown', () => {
	expect(laneOfNight(undefined)).toEqual({})
	expect(laneOfNight({ ...NIGHT, scheduled: { start: 10, end: 15 } })).toMatchObject({ unreached: false, moonAllNight: false })
	expect(laneOfNight(NIGHT)).toMatchObject({ unreached: true })
})

test('a lane says the Moon is too close all night only when it rules out the whole of the night', () => {
	const moon = [{ start: 0, end: 10, closest: 0.5 }]
	expect(laneOfNight({ ...NIGHT, moon }).moonAllNight).toBe(false)
	expect(laneOfNight({ ...NIGHT, intervals: [], window: undefined, moon })).toMatchObject({ moon, moonAllNight: true })
	expect(laneOfNight({ ...NIGHT, intervals: [], window: undefined }).moonAllNight).toBe(false)
})
