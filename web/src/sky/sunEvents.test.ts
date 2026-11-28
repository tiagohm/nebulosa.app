import { expect, test } from 'bun:test'
import type { SunEventsResponse } from 'api'
import { adjacentSunEvent } from './sunEvents'

const span: SunEventsResponse = {
	start: 0,
	end: 100_000,
	events: [
		{ kind: 'sunset', time: 20_000 },
		{ kind: 'astronomicalDusk', time: 30_000 },
		{ kind: 'astronomicalDawn', time: 70_000 },
	],
}

test('the adjacent events are the nearest ones on each side', () => {
	expect(adjacentSunEvent(span, 25_000, 1)).toEqual({ kind: 'astronomicalDusk', time: 30_000 })
	expect(adjacentSunEvent(span, 25_000, -1)).toEqual({ kind: 'sunset', time: 20_000 })
})

test('an event at the instant shown is neither the next nor the previous one', () => {
	expect(adjacentSunEvent(span, 30_000, 1)?.time).toBe(70_000)
	expect(adjacentSunEvent(span, 30_500, -1)?.time).toBe(20_000)
})

test('no event is found past the last one or outside the span', () => {
	expect(adjacentSunEvent(span, 80_000, 1)).toBeUndefined()
	expect(adjacentSunEvent(span, 10_000, -1)).toBeUndefined()
	expect(adjacentSunEvent(span, 100_000, -1)).toBeUndefined()
})
