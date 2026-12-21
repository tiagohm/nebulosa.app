import { expect, test } from 'bun:test'
import type { MatchedFlatsPlan, MatchedFlatsSessionSummary } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_FLAT_WIZARD_FILTER, DEFAULT_FLAT_WIZARD_SETTINGS } from '../profile/schema'
import { cameraKey } from './capture'
import { defaultSelection, handleMatchedFlatsEvent, loadMatchedFlatsPlan, type MatchedFlatsMirror, masterFlatText, matchedFlatsNeedWheel, matchedFlatsRequest, nightStart, refreshMatchedFlats } from './matchedflats'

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

test('filters without a matched master are selected by default, and a request takes the form settings of the filter of the same name, or the first for lights without a wheel', () => {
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
		['b', undefined, [[undefined, 7]]],
	])
	expect(body.configurations[0].filters[0]).not.toHaveProperty('slot')
	expect(body).toMatchObject({ panel: PANEL, rotator: { deviceId: 'rotator' } })
	expect('focalLength' in body).toBeFalse()
	expect(matchedFlatsRequest(PLAN, { ...selection, a: { L: true, Ha: true } }, settings, ['Lum', 'Ha'], { panel: PANEL, focalLength: 530 }, undefined, {})?.focalLength).toBe(530)

	expect(matchedFlatsRequest(PLAN, { a: { L: false, Ha: false }, b: { '': false } }, settings, undefined, { panel: PANEL }, undefined, {})).toBeUndefined()
	expect(matchedFlatsRequest(PLAN, selection, settings, undefined, {}, undefined, {})).toBeUndefined()
})

test('the night starts at the latest noon of the site, and an older revision of a run never replaces a newer one', () => {
	// Santiago is at UTC-3 in December: its noon is 15:00 UTC, whatever the zone of the browser.
	const noon = Date.UTC(2026, 11, 7, 15, 0)
	expect(nightStart(Date.UTC(2026, 11, 8, 1, 0), 'America/Santiago')).toBe(noon)
	expect(nightStart(Date.UTC(2026, 11, 8, 13, 0), 'America/Santiago')).toBe(noon)
	expect(nightStart(Date.UTC(2026, 11, 8, 15, 0), 'America/Santiago')).toBe(noon + 86_400_000)
	expect(nightStart(Date.UTC(2026, 11, 8, 11, 0), 'Asia/Tokyo')).toBe(Date.UTC(2026, 11, 8, 3, 0))
	expect(nightStart(Date.UTC(2027, 0, 1, 2, 0), 'UTC')).toBe(Date.UTC(2026, 11, 31, 12, 0))

	const state = proxy<MatchedFlatsMirror>({ sessions: {}, plans: {}, pending: {}, errors: {} })
	const session = (revision: number) => ({ sessionId: 's', operationId: 'o', revision, camera: { connectionId: 'c', deviceId: 'cam' }, cameraName: 'Camera', state: 'running', current: 0, configurations: [], startedAt: 0 }) as MatchedFlatsSessionSummary
	handleMatchedFlatsEvent(state, { type: 'matchedFlats:updated', session: session(2) })
	handleMatchedFlatsEvent(state, { type: 'matchedFlats:updated', session: session(1) })
	expect(state.sessions[cameraKey('c', 'cam')].revision).toBe(2)
})

test('a blank slot is found by the name the lights recorded for it, and several filters need a wheel', () => {
	const plan: MatchedFlatsPlan = { since: 0, unrecorded: 0, configurations: [{ key: 'a', binX: 1, binY: 1, gain: 0, offset: 0, readoutMode: '', lights: 1, filters: [{ name: 'Slot 1', lights: 1, newest: 1 }] }] }
	const settings = { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 0, count: 7 }] }
	const body = matchedFlatsRequest(plan, { a: { 'Slot 1': true } }, settings, ['', 'Ha'], { panel: PANEL }, undefined, {})!
	expect(body.configurations[0].filters[0].count).toBe(7)
	expect(matchedFlatsNeedWheel(body)).toBeFalse()
	expect(matchedFlatsNeedWheel(matchedFlatsRequest(PLAN, { a: { L: true, Ha: true } }, settings, undefined, { panel: PANEL }, undefined, {})!)).toBeTrue()
})

test('a snapshot forgets a run the server no longer keeps, and a plan answered late never replaces a later one', async () => {
	const state = proxy<MatchedFlatsMirror>({ sessions: {}, plans: {}, pending: {}, errors: {} })
	const session = { sessionId: 's', operationId: 'o', revision: 1, camera: { connectionId: 'c', deviceId: 'cam' }, cameraName: 'Camera', state: 'running', current: 0, configurations: [], startedAt: 0 } as unknown as MatchedFlatsSessionSummary
	handleMatchedFlatsEvent(state, { type: 'matchedFlats:updated', session })
	await refreshMatchedFlats(state, () => Promise.resolve(Response.json({ sessions: [] })))
	expect(state.sessions).toEqual({})

	const week = Promise.withResolvers<Response>()
	const first = loadMatchedFlatsPlan(state, 'c', 'cam', 1, () => week.promise)
	await loadMatchedFlatsPlan(state, 'c', 'cam', 2, () => Promise.resolve(Response.json({ ...PLAN, since: 2 })))
	week.resolve(Response.json({ ...PLAN, since: 1 }))
	await first
	expect(state.plans[cameraKey('c', 'cam')].since).toBe(2)
})

test('a master flat is named for the angle of its lights, or as of unknown angle', () => {
	expect(masterFlatText({})).toBe('')
	expect(masterFlatText({ masters: 1 })).toBe(' · has a master flat')
	expect(masterFlatText({ masters: 0, unknownAngleMasters: 2 })).toBe(' · has a master flat of unknown angle')
	expect(masterFlatText({ masters: 0, unknownAngleMasters: 0 })).toBe('')
})
