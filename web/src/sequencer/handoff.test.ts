import { expect, test } from 'bun:test'
import type { RouteState } from '../shell/route'
import { type SequencerHandoff, sendToSequencer, takeSequencerIntent } from './handoff'

test('a target handed to the Sequencer is taken once, each handoff with its own number', () => {
	const state: SequencerHandoff = {}
	const route = { route: { workspace: 'tools' } } as RouteState
	const history = { pushState: () => {} }
	sendToSequencer({ name: 'NGC 7000', rightAscension: 5.48, declination: 0.77, source: 'observing-planner' }, state, route, history)
	expect(route.route).toEqual({ workspace: 'sequencer' })
	sendToSequencer({ name: 'M 31', rightAscension: 0.19, declination: 0.72, positionAngle: 1, source: 'framing' }, state, route, history)
	expect(takeSequencerIntent(state)).toEqual({ seq: 2, name: 'M 31', rightAscension: 0.19, declination: 0.72, positionAngle: 1, source: 'framing' })
	expect(takeSequencerIntent(state)).toBeUndefined()
})
