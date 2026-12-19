import { expect, test } from 'bun:test'
import { type FirstLightContext, firstLightSteps } from './firstlight'

const FRESH: FirstLightContext = { site: false, connection: 'disconnected', camera: 'notSelected', cameraConnected: false }

// Returns the steps that are done.
function done(context: FirstLightContext) {
	return firstLightSteps(context)?.flatMap((step) => (step.done ? [step.id] : []))
}

test('a fresh profile has every step to do, in order', () => {
	expect(firstLightSteps(FRESH)).toEqual([
		{ id: 'site', done: false },
		{ id: 'connection', done: false },
		{ id: 'camera', done: false },
	])
})

test('each step is done by what the profile has', () => {
	expect(done({ ...FRESH, site: true })).toEqual(['site'])
	expect(done({ ...FRESH, site: true, connection: 'partial', camera: 'disconnected' })).toEqual(['site', 'connection'])
	expect(done({ ...FRESH, connection: 'connecting' })).toEqual([])
})

test('the checklist goes away once a camera of the profile is connected', () => {
	expect(firstLightSteps({ site: true, connection: 'connected', camera: 'connected', cameraConnected: true })).toBeUndefined()
	expect(firstLightSteps({ ...FRESH, connection: 'connected', cameraConnected: true })).toBeUndefined()
})
