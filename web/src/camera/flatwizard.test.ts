import { describe, expect, test } from 'bun:test'
import type { FlatWizardFilterRun, FlatWizardSessionSummary } from 'api'
import { proxy } from 'valtio'
import { DEFAULT_EXPOSURE_SETTINGS, DEFAULT_FLAT_WIZARD_FILTER, DEFAULT_FLAT_WIZARD_SETTINGS, type FlatWizardSettings } from '../profile/schema'
import { cameraKey } from './capture'
import {
	continueFlatWizard,
	darkFlatGroups,
	flatTargetAdu,
	flatTargetPercent,
	flatTargetSuffix,
	flatWizardBlocker,
	flatWizardFilterName,
	flatWizardPreflight,
	flatWizardRequest,
	flatWizardResultNotes,
	flatWizardStepText,
	flatWizardRunning,
	type FlatWizardRuntime,
	formatFlatTargetRange,
	handleFlatWizardEvent,
	refreshFlatWizard,
	startFlatWizard,
	stopFlatWizard,
} from './flatwizard'

function newState() {
	return proxy<FlatWizardRuntime>({ sessions: {}, pending: {}, errors: {} })
}

const READY = { status: 'ready' } as const

const KEY = cameraKey('c', 'cam')

function summary(patch: Partial<FlatWizardSessionSummary> = {}): FlatWizardSessionSummary {
	return {
		sessionId: 's1',
		operationId: 'o1',
		camera: { connectionId: 'c', deviceId: 'cam' },
		cameraName: 'Camera',
		request: flatWizardRequest(DEFAULT_FLAT_WIZARD_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, {}, {}),
		state: 'exposing',
		filter: 0,
		filters: [],
		startedAt: 1000,
		revision: 1,
		...patch,
	}
}

// Fetch fake answering each URL with the response its handler builds, recording the requests.
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const requests: { url: string; init?: RequestInit }[] = []
	const request = ((url: string, init?: RequestInit) => {
		requests.push({ url, init })
		return Promise.resolve(handler(url, init))
	}) as typeof fetch
	return { request, requests }
}

test('the request takes the camera settings without the exposure, the slot always, and the brightness only with a panel', () => {
	const settings: FlatWizardSettings = { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 2, brightness: 80 }], directory: '/flats', effectiveClip: 60000 }
	const exposure = { ...DEFAULT_EXPOSURE_SETTINGS, exposureTime: 5, gain: 100 }
	const wheel = { connectionId: 'c', deviceId: 'w' }
	const panel = { connectionId: 'c', deviceId: 'p' }

	const manual = flatWizardRequest(settings, exposure, {}, { mount: { connectionId: 'c', deviceId: 'm' } })
	expect('exposureTime' in manual.capture).toBeFalse()
	expect(manual.capture.gain).toBe(100)
	expect(manual.filters[0].slot).toBe(2)
	expect(manual.filters[0].brightness).toBeUndefined()
	expect(manual).toMatchObject({ directory: '/flats', effectiveClip: 60000, snoop: { mount: { connectionId: 'c', deviceId: 'm' } } })
	expect('wheel' in manual || 'panel' in manual || 'cover' in manual).toBeFalse()
	expect('generateMasters' in manual).toBeFalse()
	expect(flatWizardRequest({ ...settings, generateMasters: true }, exposure, {}, {}).generateMasters).toBeTrue()

	const cover = { connectionId: 'c', deviceId: 'cv' }
	const assigned = flatWizardRequest(settings, exposure, { wheel, panel, cover }, {})
	expect(assigned).toMatchObject({ wheel, panel, cover, filters: [{ slot: 2, brightness: 80 }] })
	// The focal length of the setup is sent only when known, so the flats record the optics the lights do.
	expect('focalLength' in assigned).toBeFalse()
	expect(flatWizardRequest(settings, exposure, { focalLength: 530 }, {}).focalLength).toBe(530)
})

test('an assigned device that cannot be used, or an incomplete form, blocks the start', () => {
	const busy = { status: 'busy', operations: [], message: 'The Filter Wheel is busy.' } as const
	expect(flatWizardBlocker(READY, undefined, undefined, DEFAULT_FLAT_WIZARD_SETTINGS)).toBeUndefined()
	expect(flatWizardBlocker({ status: 'disconnected', message: 'The camera is disconnected.' }, undefined, undefined, DEFAULT_FLAT_WIZARD_SETTINGS)).toBe('The camera is disconnected.')
	expect(flatWizardBlocker(READY, busy, undefined, DEFAULT_FLAT_WIZARD_SETTINGS)).toBe('The Filter Wheel is busy.')
	expect(flatWizardBlocker(READY, undefined, undefined, DEFAULT_FLAT_WIZARD_SETTINGS, undefined, { status: 'unsupported', message: 'The cover cannot be opened and closed.' })).toBe('The cover cannot be opened and closed.')
	const wheelState = { count: 3, names: ['L', 'R', ''] }
	expect(flatWizardBlocker(READY, READY, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 3 }] }, wheelState)).toBe('The wheel has no slot 4.')
	expect(flatWizardBlocker(READY, READY, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 1, targetRange: [5, 5] }] }, wheelState)).toBe('R: Target max must be above target min.')
	expect(flatWizardBlocker(READY, undefined, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, name: 'Ha', minimumExposure: 2, maximumExposure: 1 }] })).toBe('Ha: Max exposure must be above min exposure.')
	expect(flatWizardBlocker(READY, undefined, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 7 }] }, wheelState)).toBeUndefined()
	expect(flatWizardBlocker(READY, undefined, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, targetRange: [5, 5] }] })).toBe('Filter 1: Target max must be above target min.')
	// The dark filter of the Equipment Setup is never a flat filter.
	expect(flatWizardBlocker(READY, READY, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 1 }] }, wheelState, undefined, 1)).toBe('R is the dark filter, which blocks the light.')
	expect(flatWizardBlocker(READY, READY, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_FILTER, slot: 0 }] }, wheelState, undefined, 1)).toBeUndefined()
	// A brightness search needs a panel, a positive fixed exposure, and an ordered brightness range; its exposure bounds do not apply.
	const searching = { ...DEFAULT_FLAT_WIZARD_FILTER, name: 'L', search: 'brightness' as const, exposure: 1, brightnessRange: [1, 255] as const, minimumExposure: 2, maximumExposure: 1 }
	expect(flatWizardBlocker(READY, undefined, READY, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [searching] })).toBeUndefined()
	expect(flatWizardBlocker(READY, undefined, undefined, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [searching] })).toBe('L searches the brightness of a flat panel: assign a Flat Panel.')
	expect(flatWizardBlocker(READY, undefined, READY, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...searching, brightnessRange: [0, 255] }] })).toBe('L: Max brightness must be above min brightness, and min brightness above 0.')
	expect(flatWizardBlocker(READY, undefined, READY, { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...searching, exposure: 0 }] })).toBe('L: The exposure must be above 0.')
})

test('events are applied in revision order, and a new session of the camera replaces an older one', () => {
	const state = newState()

	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ revision: 2 }) })
	expect(state.sessions[KEY].revision).toBe(2)

	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ revision: 1, state: 'failed' }) })
	expect(state.sessions[KEY].state).toBe('exposing')

	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ revision: 5, state: 'completed', endedAt: 9 }) })
	expect(flatWizardRunning(state.sessions[KEY])).toBeFalse()

	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ sessionId: 's2', startedAt: 2000 }) })
	expect(state.sessions[KEY].sessionId).toBe('s2')

	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ sessionId: 's1', startedAt: 1000, revision: 9 }) })
	expect(state.sessions[KEY].sessionId).toBe('s2')
})

test('the snapshot leaves a session an event ended during its request, and fetches nothing else', async () => {
	const state = newState()
	const snapshot = Promise.withResolvers<Response>()
	const { request, requests } = fakeFetch(() => snapshot.promise)

	const refreshing = refreshFlatWizard(state, request)
	handleFlatWizardEvent(state, { type: 'flatWizard:updated', session: summary({ state: 'completed', endedAt: 5000, revision: 2 }) })
	snapshot.resolve(Response.json({ sessions: [summary()] }))
	await refreshing

	expect(state.sessions[KEY].endedAt).toBe(5000)
	expect(requests.map((r) => r.url)).toEqual(['/api/flat-wizard'])
})

test('the snapshot replaces the sessions, and a late snapshot is dropped', async () => {
	const state = newState()
	const late = Promise.withResolvers<Response>()
	const slow = fakeFetch(() => late.promise)
	const fast = fakeFetch(() => Response.json({ sessions: [summary({ sessionId: 'new' })] }))

	const first = refreshFlatWizard(state, slow.request)
	await refreshFlatWizard(state, fast.request)
	late.resolve(Response.json({ sessions: [summary({ sessionId: 'old' })] }))
	await first
	expect(state.sessions[KEY].sessionId).toBe('new')
})

test('commands carry a fresh token, the step id, and record failures', async () => {
	const state = newState()
	const { request, requests } = fakeFetch((url) => (url.endsWith('/continue') ? Response.json({ error: 'The Flat Wizard session is not waiting for this step', code: 'staleStep' }, { status: 409 }) : new Response(null, { status: 202 })))
	const body = flatWizardRequest(DEFAULT_FLAT_WIZARD_SETTINGS, DEFAULT_EXPOSURE_SETTINGS, {}, {})

	await startFlatWizard(state, 'c', 'cam', body, request)
	await startFlatWizard(state, 'c', 'cam', body, request)
	const tokens = requests.map((r) => (JSON.parse(r.init!.body as string) as { token: string }).token)
	expect(requests[0].url).toBe('/api/connections/c/cameras/cam/flat-wizard')
	expect(new Set(tokens).size).toBe(2)

	await continueFlatWizard(state, summary(), 'step-1', request)
	expect(requests[2]).toMatchObject({ url: '/api/flat-wizard/s1/continue' })
	expect(JSON.parse(requests[2].init!.body as string)).toEqual({ stepId: 'step-1' })
	expect(state.errors[KEY]).toBe('The Flat Wizard session is not waiting for this step')

	await stopFlatWizard(state, summary(), request)
	expect(requests[3].url).toBe('/api/flat-wizard/s1/stop')
	expect(state.errors[KEY]).toBeUndefined()
	expect(state.pending[KEY]).toBeUndefined()
})

test('the target is edited in percent of the 16-bit range and kept in ADU, to the nearest 100 ADU', () => {
	expect(formatFlatTargetRange(DEFAULT_FLAT_WIZARD_FILTER.targetRange)).toBe('31–53 % of full scale')
	expect(flatTargetSuffix(20000)).toBe('% · 20,000 ADU')
	expect(flatTargetPercent(65535)).toBe(100)
	expect(flatTargetAdu(31)).toBe(20300)
	expect(flatTargetAdu(100)).toBe(65500)
	expect(flatTargetAdu(-5)).toBe(0)
	// A level shown as its percent and typed back keeps the percent shown.
	for (const adu of [20000, 35000, 12345]) expect(Math.round(flatTargetPercent(flatTargetAdu(Math.round(flatTargetPercent(adu)))))).toBe(Math.round(flatTargetPercent(adu)))
})

test('a filter is named as the wheel names its slot, or by its 1-based slot number', () => {
	expect(flatWizardFilterName(['Luminance', ' ', 'Red'], 0)).toBe('Luminance')
	expect(flatWizardFilterName(['Luminance', ' ', 'Red'], 1)).toBe('Filter 2')
	expect(flatWizardFilterName(['Luminance'], 4)).toBe('Filter 5')
	expect(flatWizardFilterName(undefined, 2)).toBe('Filter 3')
	expect(flatWizardFilterName(undefined, 0, ' Ha ')).toBe('Ha')
	expect(flatWizardFilterName(['L'], 0, 'Ha')).toBe('L')
})

test('the preflight tells what moves and what is asked, and the step names its filter', () => {
	expect(flatWizardPreflight({ wheel: 'EFW', panel: 'Panel', cover: 'Cap' }, ['L', 'R', 'G'], 60)).toBe('Start closes Cap (opened again at the end unless it was already closed), lights Panel, and moves EFW through L, R, and G, then saves 60 flats.')
	expect(flatWizardPreflight({}, ['Ha', 'OIII'], 1)).toBe('Start asks you to put Ha and OIII in place and to switch the light on, then saves 1 flat.')
	expect(flatWizardPreflight({ wheel: 'EFW' }, ['L'], 20)).toBe('Start moves EFW through L and asks you to switch the light on, then saves 20 flats.')

	const filters = [{ name: 'Ha' }, { name: 'OIII' }]
	expect(flatWizardStepText({ stepId: 'a', kind: 'filter', filter: 0 }, filters, false)).toBe('Put Ha in place and switch the light on, then continue.')
	expect(flatWizardStepText({ stepId: 'b', kind: 'filter', filter: 1 }, filters, false)).toBe('Put OIII in place, then continue.')
	expect(flatWizardStepText({ stepId: 'c', kind: 'illumination', filter: 1 }, filters, true)).toBe('Make sure the light is on and stable for OIII, then continue.')
})

test('identical result notes of several filters read as one', () => {
	const short = { status: 'notEvaluated', reason: 'At least three accepted frames are needed' } as const
	const notes = flatWizardResultNotes([
		{ name: 'L', sequence: short },
		{ name: 'R', sequence: short },
		{ name: 'G', error: 'G is too dim' },
		{ name: 'B', sequence: { status: 'evaluated', verdict: 'rejected', outliers: [2], reasons: [] } as unknown as FlatWizardFilterRun['sequence'] },
	])
	expect(notes).toEqual([
		{ filters: ['L', 'R'], text: 'stability not evaluated. At least three accepted frames are needed.', error: false },
		{ filters: ['G'], text: 'G is too dim', error: true },
		{ filters: ['B'], text: 'unstable. Outliers: 2.', error: true },
	])
})

describe('dark-flats', () => {
	const run = (patch: Partial<FlatWizardFilterRun>) => ({ exposure: 2, accepted: 3, required: 3, ...patch }) as FlatWizardFilterRun

	test('one group per exposure saved, with the largest count asked at it', () => {
		expect(darkFlatGroups({ filters: [run({ exposure: 2, required: 3 }), run({ exposure: 2, required: 5 }), run({ exposure: 0.5 })] })).toEqual([
			{ exposure: 0.5, count: 3 },
			{ exposure: 2, count: 5 },
		])
	})

	test('a filter that saved nothing asks for nothing', () => {
		expect(darkFlatGroups({ filters: [run({ accepted: 0 }), run({ exposure: undefined })] })).toEqual([])
	})
})
