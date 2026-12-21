import { expect, test } from 'bun:test'
import type { ProfileEquipmentRole, ProfileRoleResolution } from './profilesetup'
import { SAMPLE_SETTINGS, samplePlan, sampleBlock, sampleTarget } from './sequencer.fixture'
import type { SequencerFlatsFilter, SequencerPlan } from './sequencer.plan'
import { requiredRoles, type SequencerValidationInput, validateStart } from './sequencer.validation'

const SITE = { name: 'Site', latitude: -23, longitude: -46, elevation: 800, timeZone: 'America/Sao_Paulo' }
const DEVICE = { device: { connectionId: 'c', deviceId: 'd' } }
const ROLES = Object.fromEntries((['MAIN_CAMERA', 'GUIDE_CAMERA', 'MOUNT', 'FOCUSER', 'FILTER_WHEEL', 'ROTATOR', 'GUIDE_OUTPUT', 'DOME', 'COVER', 'FLAT_PANEL', 'WEATHER'] as const).map((role) => [role, DEVICE])) as Record<ProfileEquipmentRole, ProfileRoleResolution>

function input(plan: SequencerPlan, patch: Partial<SequencerValidationInput> = {}): SequencerValidationInput {
	return {
		plan,
		revision: 1,
		request: { token: 't', planId: plan.id, expectedRevision: 1, profileId: 'profile', site: SITE, relations: { focusOffsets: { offsets: [] }, mainFocalLength: 800 } },
		roles: ROLES,
		disconnected: [],
		wheelNames: ['L', 'R', 'G', 'B', 'Dark'],
		mount: { sameSite: true, gem: true, monitorEnabled: true, parked: false },
		safety: { dome: false, guarded: false, sources: false },
		roofClosed: false,
		now: 0,
		solverUsable: true,
		temperatureSource: true,
		windows: {
			night: '2026-12-12',
			start: 0,
			end: 86_400_000,
			display: { start: 0, end: 86_400_000 },
			darkness: [],
			overhead: 30,
			targets: plan.targets.map((target) => ({ targetId: target.id, intervals: [], moon: [], window: { start: 0, end: 36_000_000 }, needed: 0, planned: 0, scheduled: { start: 0, end: 1 } })),
		},
		acquired: {},
		outsideLimits: new Set(),
		planRunning: false,
		enclosureShared: false,
		...patch,
	}
}

const codes = (report: ReturnType<typeof validateStart>) => ({ errors: report.errors.map((issue) => issue.code), warnings: report.warnings.map((issue) => issue.code) })

test('a plan ready for its setup has no issue', () => {
	expect(validateStart(input(samplePlan()))).toEqual({ errors: [], warnings: [], acknowledgements: [] })
})

test('the roles a plan needs follow what it does', () => {
	expect(requiredRoles(samplePlan({ targets: [sampleTarget({ onArrival: { center: false, startGuiding: false, autoFocus: false }, blocks: [sampleBlock({ filter: undefined })] })] }))).toEqual(['MAIN_CAMERA', 'MOUNT'])
	const everything = samplePlan({
		start: { cool: true, unpark: true, openCover: true, openDome: true, domeSlaving: true, temperatureCompensation: true },
		targets: [sampleTarget({ orientation: { positionAngle: 0, flipEquivalent: true }, onArrival: { center: true, startGuiding: true, autoFocus: true } })],
		end: { park: true, closeCover: true, closeDome: true, matchedFlats: true, warm: true },
	})
	expect(requiredRoles(everything)).toEqual(['MAIN_CAMERA', 'MOUNT', 'FILTER_WHEEL', 'FOCUSER', 'GUIDE_CAMERA', 'GUIDE_OUTPUT', 'ROTATOR', 'DOME', 'COVER', 'FLAT_PANEL'])
	const unguided = sampleTarget({ onArrival: { center: false, startGuiding: false, autoFocus: false }, blocks: [sampleBlock({ filter: undefined })] })
	const dither = { method: 'mount', everyFrames: 1, amount: 5, raOnly: false, pattern: 'random', settleTime: 1 } as const
	expect(requiredRoles(samplePlan({ targets: [unguided], triggers: { ...samplePlan().triggers, dither: true }, settings: { ...SAMPLE_SETTINGS, dither: { ...dither, movement: 'pulse', maxPulseDuration: 1000, rightAscensionDirection: 'WEST', declinationDirection: 'NORTH' } } }))).toEqual([
		'MAIN_CAMERA',
		'MOUNT',
		'GUIDE_OUTPUT',
	])
	expect(requiredRoles(samplePlan({ targets: [unguided], triggers: { ...samplePlan().triggers, dither: true }, settings: { ...SAMPLE_SETTINGS, dither: { ...dither, movement: 'slew' } } }))).toEqual(['MAIN_CAMERA', 'MOUNT'])
	const missing = validateStart(input(everything, { roles: { ...ROLES, DOME: { status: 'notSelected' }, COVER: { status: 'connectionClosed', savedConnectionId: 's' } } }))
	expect(missing.errors).toEqual([
		{ code: 'roleMissing', message: 'The Dome of the setup is not assigned', remedy: 'Assign the Dome in the Equipment Setup' },
		{ code: 'roleMissing', message: 'The Cover of the setup is on a connection that is closed', remedy: 'Connect the saved connection of the Cover' },
	])
})

test('filters are found by name, never the dark filter', () => {
	const plan = samplePlan({ targets: [sampleTarget({ blocks: [sampleBlock({ id: 'a', filter: ' r ' }), sampleBlock({ id: 'b', filter: 'Ha' }), sampleBlock({ id: 'c', filter: 'dark' })] })] })
	const report = validateStart(input(plan, { request: { ...input(plan).request, relations: { darkFilter: 'Dark', focusOffsets: { offsets: [] }, mainFocalLength: 800 } } }))
	expect(report.errors).toEqual([
		{ code: 'filterMissing', message: 'Ha of M 42 is not on the filter wheel', remedy: 'Name the slot of the wheel as the block names it', targetId: 'target', blockId: 'b' },
		{ code: 'darkFilter', message: 'dark of M 42 is the dark filter of the setup', targetId: 'target', blockId: 'c' },
	])
})

test('every error refuses the start with its remedy', () => {
	const plan = samplePlan({
		triggers: { autoFocus: { afterTemperatureDelta: 1, afterFlip: false, firstUseOfEachFilter: false }, meridianFlip: true, restoreGuiding: false, dither: true },
		settings: { ...SAMPLE_SETTINGS, dither: { method: 'mount', movement: 'slew', everyFrames: 1, amount: 5, raOnly: false, pattern: 'random', settleTime: 1 } },
	})
	const report = validateStart(
		input(plan, {
			revision: 2,
			planRunning: true,
			enclosureShared: true,
			mount: { sameSite: false, gem: true, monitorEnabled: false, parked: false },
			safety: { dome: true, guarded: false, sources: true },
			solverUsable: false,
			temperatureSource: false,
			acquired: { block: 10 },
		}),
	)
	expect(codes(report).errors).toEqual(['stale', 'planRunning', 'enclosureShared', 'siteMismatch', 'safetyNotArmed', 'flipMonitorDisabled', 'solverUnusable', 'ditherWhileGuiding', 'noTemperatureSource', 'nothingToDo'])

	const guidedWithoutGuiding = samplePlan({ targets: [sampleTarget({ onArrival: { center: false, startGuiding: false, autoFocus: false } })], triggers: { ...plan.triggers, meridianFlip: false, autoFocus: { afterFlip: false, firstUseOfEachFilter: false } } })
	expect(codes(validateStart(input(guidedWithoutGuiding))).errors).toEqual(['ditherWithoutGuiding'])
})

test('an enclosure without any safety source needs the acknowledgement of this run', () => {
	const plan = samplePlan()
	const unprotected = validateStart(input(plan, { safety: { dome: true, guarded: false, sources: false } }))
	expect(unprotected).toMatchObject({ acknowledgements: ['noSafetySource'], errors: [{ code: 'noSafetySource' }] })
	const acknowledged = validateStart(input(plan, { safety: { dome: true, guarded: false, sources: false }, request: { ...input(plan).request, acknowledgements: ['noSafetySource'] } }))
	expect(acknowledged).toEqual({ errors: [], warnings: [], acknowledgements: ['noSafetySource'] })
})

test('every warning allows the start', () => {
	const rgb = sampleTarget({ id: 'rgb', name: 'RGB', ordering: 'roundRobin', blocks: [sampleBlock({ id: 'r', filter: 'R' }), sampleBlock({ id: 'g', filter: 'G' })] })
	const plan = samplePlan({
		start: { cool: false, unpark: false, openCover: false, openDome: false, domeSlaving: false, temperatureCompensation: true },
		targets: [sampleTarget({ id: 'none', name: 'None' }), sampleTarget({ id: 'short', name: 'Short' }), sampleTarget({ id: 'long', name: 'Long' }), rgb],
		triggers: { autoFocus: { afterTemperatureDelta: 1, afterFlip: false, firstUseOfEachFilter: false }, meridianFlip: false, restoreGuiding: false, dither: false },
	})
	const report = validateStart(
		input(plan, {
			request: { ...input(plan).request, relations: {} },
			windows: {
				night: '2026-12-12',
				start: 0,
				display: { start: 0, end: 86_400_000 },
				darkness: [],
				overhead: 30,
				end: 1,
				targets: [
					{ targetId: 'none', intervals: [], moon: [], needed: 0, planned: 0 },
					{ targetId: 'short', intervals: [], moon: [], window: { start: 0, end: 300_000 }, needed: 100, planned: 100, scheduled: { start: 0, end: 100_000 } },
					{ targetId: 'long', intervals: [], moon: [], window: { start: 0, end: 3_000_000 }, needed: 10_000, planned: 10_000, scheduled: { start: 0, end: 3_000_000 } },
					{ targetId: 'rgb', intervals: [], moon: [], window: { start: 0, end: 36_000_000 }, needed: 100, planned: 100, scheduled: { start: 0, end: 100_000 } },
				],
			},
			outsideLimits: new Set(['rgb']),
		}),
	)
	expect(report.errors).toEqual([])
	expect(codes(report).warnings).toEqual(['noWindow', 'shortWindow', 'windowTooShortForPlan', 'outsideMountLimits', 'filtersWithoutOffsets', 'redundantTemperatureFocus', 'noMainFocalLength'])
})

test('a device the plan needs that is there but not connected refuses the start, and a disconnected mount is not asked its site', () => {
	const plan = samplePlan()
	const report = validateStart(input(plan, { disconnected: ['MAIN_CAMERA'] }))
	expect(report.errors).toContainEqual({ code: 'roleMissing', message: 'The Main Camera of the setup is not connected', remedy: 'Connect the Main Camera' })
})

test('a target the ones before it keep out of its window warns, and a parked mount the start does not unpark refuses', () => {
	const plan = samplePlan({ start: { ...samplePlan().start, unpark: false } })
	const target = plan.targets[0]
	const windows = { ...input(plan).windows, targets: [{ targetId: target.id, intervals: [], moon: [], window: { start: 0, end: 36_000_000 }, needed: 600, planned: 600 }] }
	const report = validateStart(input(plan, { windows, mount: { sameSite: true, gem: true, monitorEnabled: true, parked: true } }))
	expect(codes(report).warnings).toContain('notReached')
	expect(codes(report).errors).toContain('mountParked')
	expect(codes(validateStart(input({ ...plan, start: { ...plan.start, unpark: true } }, { mount: { sameSite: true, gem: true, monitorEnabled: true, parked: true } }))).errors).not.toContain('mountParked')
})

test('an observatory Safety reads unsafe, a closed roof over a parked mount the start unparks, and a Sun-up opening refuse the start', () => {
	const plan = samplePlan({ start: { ...samplePlan().start, unpark: true, openDome: false } })
	const parked = { sameSite: true, gem: true, monitorEnabled: true, parked: true }
	const openingNow = { ...plan, start: { ...plan.start, openDome: true } }
	expect(codes(validateStart(input(openingNow, { unsafe: { state: 'unsafe' } }))).errors).toContain('observatoryUnsafe')
	expect(codes(validateStart(input(plan, { unsafe: { state: 'unsafe' } }))).warnings).toContain('observatoryUnsafe')
	expect(codes(validateStart(input(plan, { roofClosed: true, mount: parked }))).errors).toContain('roofClosed')
	expect(codes(validateStart(input({ ...plan, start: { ...plan.start, openDome: true } }, { roofClosed: true, mount: parked }))).errors).not.toContain('roofClosed')

	const opening = { ...plan, start: { ...plan.start, openDome: true } }
	const daylight = { ...input(opening).windows, sunset: 1000, sunrise: 90_000_000 }
	const refused = validateStart(input(opening, { windows: daylight, now: 500 }))
	expect(codes(refused).errors).toContain('sunUpOpening')
	expect(refused.acknowledgements).toContain('sunUp')
	const acknowledged = validateStart(input(opening, { windows: daylight, now: 500, request: { ...input(opening).request, acknowledgements: ['sunUp'] } }))
	expect(codes(acknowledged).errors).not.toContain('sunUpOpening')
	expect(codes(validateStart(input(opening, { windows: daylight, now: 2000 }))).errors).not.toContain('sunUpOpening')
})

test('a recovering Safety refuses a start that opens the observatory before it reads safe, and warns of a later one', () => {
	const plan = samplePlan({ start: { ...samplePlan().start, openDome: true }, end: { ...samplePlan().end, closeDome: true } })
	const early = validateStart(input(plan, { now: 1000, unsafe: { state: 'recovering', safeAt: 5000 } })).errors.find((each) => each.code === 'observatoryUnsafe')
	expect(early?.until).toBe(5000)
	expect(early?.message).toContain('recovering')
	const later = validateStart(input(plan, { now: 1000, windows: { ...input(plan).windows, startAt: 9000 }, unsafe: { state: 'recovering', safeAt: 5000 } }))
	expect(codes(later).errors).not.toContain('observatoryUnsafe')
	expect(codes(later).warnings).toContain('observatoryUnsafe')
})

test('a start step the end does not undo, and flats without the settings of a filter, warn', () => {
	const plan = samplePlan({ start: { cool: true, unpark: true, openCover: true, openDome: true, domeSlaving: false, temperatureCompensation: false } })
	expect(codes(validateStart(input(plan))).warnings).toEqual(expect.arrayContaining(['roofLeftOpen', 'coverLeftOpen', 'mountLeftUnparked', 'cameraLeftCold']))
	const paired = { ...plan, end: { park: true, closeCover: true, closeDome: true, matchedFlats: false, warm: true } }
	expect(codes(validateStart(input(paired))).warnings).not.toEqual(expect.arrayContaining(['roofLeftOpen']))
	const flats = { ...paired, end: { ...paired.end, matchedFlats: true }, settings: { ...paired.settings, flats: { ...paired.settings.flats, filters: [{ ...({} as Omit<SequencerFlatsFilter, 'filter'>), filter: 'Slot 9' }] } } }
	expect(codes(validateStart(input(flats))).warnings).toContain('flatsFilterMissing')
})

test('a target the Moon rules out all night warns with the reason and a remedy', () => {
	const plan = samplePlan()
	const target = plan.targets[0]
	const windows = { ...input(plan).windows, targets: [{ targetId: target.id, intervals: [], moon: [{ start: 0, end: 36_000_000, closest: 0.5 }], needed: 600, planned: 600 }] }
	expect(validateStart(input(plan, { windows })).warnings).toContainEqual({ code: 'noWindow', message: 'M 42 has no window tonight: the Moon is too close all night', remedy: 'Lower its Moon limit, or image it another night', targetId: target.id })
})

test('Auto Focus on a rise of the HFD warns when the frames are not measured', () => {
	const plan = samplePlan({ triggers: { ...samplePlan().triggers, autoFocus: { afterHfdIncrease: { percent: 15, frames: 5 }, afterFlip: false, firstUseOfEachFilter: false } } })
	expect(codes(validateStart(input(plan))).warnings).toContain('hfdFocusUnmeasured')
	const measured = { ...plan, settings: { ...plan.settings, capture: { ...plan.settings.capture, measure: true } } }
	expect(codes(validateStart(input(measured))).warnings).not.toContain('hfdFocusUnmeasured')
})
