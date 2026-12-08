import { expect, test } from 'bun:test'
import type { MatchedFlatsPlan, MatchedFlatsSessionSummary } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_FLAT_WIZARD_FILTER, DEFAULT_FLAT_WIZARD_SETTINGS } from '../profile/schema'
import { cameraKey } from './capture'
import { defaultSelection, handleMatchedFlatsEvent, type MatchedFlatsMirror, masterFlatText, matchedFlatsRequest, nightStart } from './matchedflats'

const PLAN: MatchedFlatsPlan = {
	since: 0,
	unrecorded: 0,
	configurations: [
		{
			key: 'a',
			binX: 1,
			binY: 1,
			gain: 30,
			offset: 5,
			readoutMode: '',
			rotator: { angle: 12.5 },
			lights: 3,
			filters: [
				{ name: 'L', lights: 2, newest: 2, masters: 1 },
				{ name: 'Ha', lights: 1, newest: 3, masters: 0 },
			],
		},
		{ key: 'b', binX: 2, binY: 2, gain: 0, offset: 0, readoutMode: 'RAW16', lights: 1, filters: [{ lights: 1, newest: 4 }] },
	],
}

const PANEL = { connectionId: 'c', deviceId: 'panel' }

test('filters without a matched master are selected by default, and a request takes the form settings of the filter of the same name', () => {
	const selection = defaultSelection(PLAN)
	expect(selection).toEqual({ a: { L: false, Ha: true }, b: { '': true } })

	const settings = { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 1, count: 7 }] }
	const body = matchedFlatsRequest(PLAN, { ...selection, a: { L: true, Ha: true } }, settings, ['Lum', 'Ha'], { panel: PANEL }, { connectionId: 'c', deviceId: 'rotator' }, {})!
	expect(body.configurations.map((configuration) => [configuration.key, configuration.rotatorAngle, configuration.filters.map((filter) => [filter.name, filter.count])])).toEqual([
		[
			'a',
			12.5,
			[
				['L', DEFAULT_FLAT_WIZARD_FILTER.count],
				['Ha', 7],
			],
		],
		['b', undefined, [[undefined, DEFAULT_FLAT_WIZARD_FILTER.count]]],
	])
	expect(body.configurations[0].filters[0]).not.toHaveProperty('slot')
	expect(body).toMatchObject({ panel: PANEL, rotator: { deviceId: 'rotator' } })

	expect(matchedFlatsRequest(PLAN, { a: { L: false, Ha: false }, b: { '': false } }, settings, undefined, { panel: PANEL }, undefined, {})).toBeUndefined()
	expect(matchedFlatsRequest(PLAN, selection, settings, undefined, {}, undefined, {})).toBeUndefined()
})

test('the night starts at the latest local noon, and an older revision of a run never replaces a newer one', () => {
	const evening = new Date(2026, 11, 7, 22, 0).getTime()
	const morning = new Date(2026, 11, 8, 3, 0).getTime()
	expect(nightStart(evening)).toBe(new Date(2026, 11, 7, 12, 0).getTime())
	expect(nightStart(morning)).toBe(new Date(2026, 11, 7, 12, 0).getTime())

	const state = proxy<MatchedFlatsMirror>({ sessions: {}, plans: {}, pending: {}, errors: {} })
	const session = (revision: number) => ({ sessionId: 's', operationId: 'o', revision, camera: { connectionId: 'c', deviceId: 'cam' }, cameraName: 'Camera', state: 'running', current: 0, configurations: [], startedAt: 0 }) as MatchedFlatsSessionSummary
	handleMatchedFlatsEvent(state, { type: 'matchedFlats:updated', session: session(2) })
	handleMatchedFlatsEvent(state, { type: 'matchedFlats:updated', session: session(1) })
	expect(state.sessions[cameraKey('c', 'cam')].revision).toBe(2)
})

test('a master flat is named for the angle of its lights, or as of unknown angle', () => {
	expect(masterFlatText({})).toBe('')
	expect(masterFlatText({ masters: 1 })).toBe(' · has a master flat')
	expect(masterFlatText({ masters: 0, unknownAngleMasters: 2 })).toBe(' · has a master flat of unknown angle')
	expect(masterFlatText({ masters: 0, unknownAngleMasters: 0 })).toBe('')
})
