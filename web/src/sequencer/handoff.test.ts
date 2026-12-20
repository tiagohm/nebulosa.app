import { expect, test } from 'bun:test'
import type { RouteState } from '../shell/route'
import { type SequencerHandoff, sendToSequencer, takeSequencerIntent, takesHandedTarget } from './handoff'

test('a target handed to the Sequencer is taken once, each handoff with its own number', () => {
	const state: SequencerHandoff = {}
	const route: RouteState = { route: { workspace: 'tools' }, lastPlaces: {} }
	const history = { pushState: () => {} }
	sendToSequencer({ name: 'NGC 7000', rightAscension: 5.48, declination: 0.77, source: 'observing-planner' }, state, route, history)
	expect(route.route).toEqual({ workspace: 'sequencer' })
	sendToSequencer({ name: 'M 31', rightAscension: 0.19, declination: 0.72, positionAngle: 1, source: 'framing' }, state, route, history)
	expect(takeSequencerIntent(state)).toEqual({ seq: 2, name: 'M 31', rightAscension: 0.19, declination: 0.72, positionAngle: 1, source: 'framing' })
	expect(takeSequencerIntent(state)).toBeUndefined()
})

test('a handed target waits for the draft of the plan shown, and for a plan that does not run', () => {
	expect(takesHandedTarget({ planId: 'b', draftId: 'b', baseId: 'b', running: false })).toBe(true)
	// The route shows plan B while the draft is still plan A's, before B is taken.
	expect(takesHandedTarget({ planId: 'b', draftId: 'a', baseId: 'a', running: false })).toBe(false)
	expect(takesHandedTarget({ planId: 'b', draftId: 'b', baseId: 'a', running: false })).toBe(false)
	expect(takesHandedTarget({ planId: 'b', draftId: 'b', baseId: 'b', running: true })).toBe(false)
	expect(takesHandedTarget({ draftId: 'b', baseId: 'b', running: false })).toBe(false)
})
