import { expect, test } from 'bun:test'
import { newProfile } from '../profile/profile'
import { DEFAULT_FLAT_WIZARD_SETTINGS } from '../profile/schema'
import { ditherKind, dithersFromProfile, settingsFromProfile } from './settings'

test('the settings of a plan copy the forms of the setup, naming the filters the forms keep by slot, and keep no device', () => {
	const profile = newProfile('Default')
	const equipment = { MAIN_CAMERA: { equipmentId: 'main' }, GUIDE_CAMERA: { equipmentId: 'guide' }, MOUNT: { equipmentId: 'mount' } }
	Object.assign(profile, { equipment })
	profile.settings.cameras.main = {
		autoFocus: { exposureTime: 4, fittingMode: 'PARABOLIC', initialOffsetSteps: 5, stepSize: 50, reversed: false, rmsdThreshold: 0, settleDelay: 1, measureTimeout: 30, restoreOnStop: true, focusFilter: 0, exposures: { 1: { name: 'Ha', exposure: 20 } } },
		flatWizard: { ...DEFAULT_FLAT_WIZARD_SETTINGS, filters: [{ ...DEFAULT_FLAT_WIZARD_SETTINGS.filters[0], slot: 2 }] },
		cooling: { target: -15, rate: 2, tolerance: 0.5, hold: 60, timeout: 900, warmTarget: 10 },
		frameRoles: { focus: { gain: 200, binX: 2, binY: 2 }, solve: { offset: 30 } },
	} as never

	const settings = settingsFromProfile(profile, ['L', 'Ha', 'OIII'])
	expect(settings.autoFocus).toMatchObject({ capture: { exposureTime: 4 }, fittingMode: 'PARABOLIC', initialOffsetSteps: 5, stepSize: 50, focusFilter: 'L', exposures: [{ filter: 'Ha', exposure: 20 }] })
	expect(settings.autoFocus.capture).toMatchObject({ gain: 200, binX: 2, binY: 2 })
	expect(settings.centering.capture).toMatchObject({ offset: 30 })
	expect(settings.flats.filters.map((filter) => filter.filter)).toEqual(['OIII'])
	expect(settings.cooling).toEqual({ target: -15, rate: 2, tolerance: 0.5, hold: 60, timeout: 900 })
	expect(settings.warming).toEqual({ target: 10, rate: 2, tolerance: 0.5, timeout: 900 })
	expect(settings.dither).toMatchObject({ method: 'guided', everyFrames: 3, amount: { unit: 'guidePixel' } })
	expect(settings.flip).toEqual({ recenterAfterFlip: true, autofocusAfterFlip: false, mountSettleSeconds: 5, allowInferredAutoResume: false })
	const text = JSON.stringify(settings)
	expect(text).not.toContain('connectionId')
	expect(text).not.toContain('deviceId')
})

test('a profile without forms gives the defaults of every tool', () => {
	const settings = settingsFromProfile(newProfile('Empty'))
	expect(settings.capture).toEqual({ format: 'FITS', measure: false })
	expect(settings.centering).toMatchObject({ solving: { strategy: 'assisted' }, maximumCorrections: 4 })
	expect(settings.guiding).toMatchObject({ trackingMode: expect.any(String), settle: expect.any(Object) })
	expect(settings.autoFocus.focusFilter).toBeUndefined()
})

test('the dither of each kind comes from the forms of the profile, so a plan can switch between them', () => {
	const dithers = dithersFromProfile(newProfile('Default'))
	expect(dithers.guided).toMatchObject({ method: 'guided', amount: { unit: 'guidePixel' } })
	expect(dithers.slew).toMatchObject({ method: 'mount', movement: 'slew' })
	expect(dithers.pulse).toMatchObject({ method: 'mount', movement: 'pulse' })
	expect(ditherKind(dithers.pulse)).toBe('pulse')
	expect(ditherKind(dithers.guided)).toBe('guided')
})
