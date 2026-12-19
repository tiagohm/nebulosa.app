import { describe, expect, test } from 'bun:test'
import { deg } from 'nebulosa/src/math/units/angle'
import { type CampaignFrameFacts, type CampaignGeometry, campaignField, matchFrame, wrapAngle } from './campaigns.match'

// A 800 mm telescope with a 6248 x 4176 sensor of 3.76 µm pixels: a field of about 1.68° x 1.12°, so the center tolerance
// is 10% of 1.12°, about 6.7′.
const OPTICS = { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 }, width: 6248, height: 4176 }
const CAMPAIGN: CampaignGeometry = { rightAscension: deg(83.8), declination: deg(-5.4), cameraId: 'camera', optics: OPTICS }
const SHORT_SIDE = campaignField(OPTICS).y

// A frame of the camera aimed at an offset from the center of the campaign, in declination, through the same optics.
function frame(offset = 0, patch: Partial<NonNullable<CampaignFrameFacts['capture']>> = {}, cameraId = 'camera'): CampaignFrameFacts {
	return { cameraId, capture: { aim: { rightAscension: CAMPAIGN.rightAscension, declination: CAMPAIGN.declination + offset, source: 'sequencer' }, optics: { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 } }, ...patch } }
}

describe('membership', () => {
	test('a frame meant for the center through the same optics matches, and bin or exposure play no part', () => {
		expect(matchFrame(CAMPAIGN, frame())).toEqual({ member: true, reason: 'matched', candidate: false })
	})

	test('the center tolerance is 10% of the short side of the field, and a frame twice as far is a candidate', () => {
		expect(matchFrame(CAMPAIGN, frame(0.099 * SHORT_SIDE)).reason).toBe('matched')
		expect(matchFrame(CAMPAIGN, frame(0.101 * SHORT_SIDE))).toEqual({ member: false, reason: 'offCenter', candidate: true })
		expect(matchFrame(CAMPAIGN, frame(0.25 * SHORT_SIDE))).toEqual({ member: false, reason: 'offCenter', candidate: false })
	})

	test('another camera never matches, nor a campaign whose camera was deleted, and is never a candidate', () => {
		expect(matchFrame(CAMPAIGN, frame(0, {}, 'other'))).toEqual({ member: false, reason: 'otherCamera', candidate: false })
		expect(matchFrame({ ...CAMPAIGN, cameraId: undefined }, frame()).reason).toBe('otherCamera')
		expect(matchFrame(CAMPAIGN, { capture: frame().capture }).reason).toBe('otherCamera')
	})

	test('a frame without an aim or optics is a candidate, never a member', () => {
		expect(matchFrame(CAMPAIGN, frame(0, { aim: undefined }))).toEqual({ member: false, reason: 'noAim', candidate: true })
		expect(matchFrame(CAMPAIGN, frame(0, { optics: undefined })).reason).toBe('noOptics')
		expect(matchFrame(CAMPAIGN, frame(0, { optics: { focalLength: 800 } })).reason).toBe('noOptics')
	})

	test('the unbinned scale must agree within 2% on each axis', () => {
		expect(matchFrame(CAMPAIGN, frame(0, { optics: { focalLength: 815, pixelSize: { x: 3.76, y: 3.76 } } })).reason).toBe('matched')
		expect(matchFrame(CAMPAIGN, frame(0, { optics: { focalLength: 640, pixelSize: { x: 3.76, y: 3.76 } } })).reason).toBe('otherScale')
		// Non-square pixels: the other axis differs.
		expect(matchFrame(CAMPAIGN, frame(0, { optics: { focalLength: 800, pixelSize: { x: 3.76, y: 4 } } })).reason).toBe('otherScale')
	})

	test('the right ascension wraps at 0h and a field near the pole matches by its true separation', () => {
		const zero = { ...CAMPAIGN, rightAscension: deg(359.99) }
		expect(matchFrame(zero, { ...frame(), capture: { ...frame().capture, aim: { rightAscension: deg(0.01), declination: CAMPAIGN.declination, source: 'sequencer' } } }).reason).toBe('matched')
		const pole = { ...CAMPAIGN, rightAscension: 0, declination: deg(89.9) }
		// 90° of right ascension apart at Dec 89.9° is about 0.14°, beyond 6.7′.
		expect(matchFrame(pole, { ...frame(), capture: { ...frame().capture, aim: { rightAscension: deg(90), declination: deg(89.9), source: 'sequencer' } } }).reason).toBe('offCenter')
	})

	test('an orientation is compared within 2°, across 0°, and θ + 180° only when the field is symmetric', () => {
		const oriented = (flipEquivalent: boolean): CampaignGeometry => ({ ...CAMPAIGN, orientation: { positionAngle: deg(1), flipEquivalent } })
		const aimed = (positionAngle?: number) => frame(0, { aim: { rightAscension: CAMPAIGN.rightAscension, declination: CAMPAIGN.declination, ...(positionAngle !== undefined && { positionAngle }), source: 'sequencer' } })

		expect(matchFrame(oriented(false), aimed(deg(359.5))).reason).toBe('matched')
		expect(matchFrame(oriented(false), aimed(deg(4))).reason).toBe('otherOrientation')
		expect(matchFrame(oriented(false), aimed(deg(4))).candidate).toBeTrue()
		expect(matchFrame(oriented(false), aimed(deg(181))).reason).toBe('otherOrientation')
		expect(matchFrame(oriented(true), aimed(deg(179.5))).reason).toBe('matched')
		expect(matchFrame(oriented(true), aimed(deg(182.5))).reason).toBe('matched')
		expect(matchFrame(oriented(false), aimed())).toEqual({ member: false, reason: 'noOrientation', candidate: true })
		// A campaign without an orientation compares none.
		expect(matchFrame(CAMPAIGN, aimed(deg(90))).reason).toBe('matched')
	})

	test('an exclusion overrides a match, and an attachment a missing aim, only for the camera of the campaign', () => {
		expect(matchFrame(CAMPAIGN, frame(), 'excluded')).toEqual({ member: false, reason: 'excluded', candidate: false })
		expect(matchFrame(CAMPAIGN, frame(0, { aim: undefined }), 'attached')).toEqual({ member: true, reason: 'attached', candidate: false })
		expect(matchFrame(CAMPAIGN, frame(0, {}, 'other'), 'attached').member).toBeFalse()
	})
})

test('angles wrap to (−π, π]', () => {
	expect(wrapAngle(deg(359))).toBeCloseTo(deg(-1), 12)
	expect(wrapAngle(deg(-180))).toBeCloseTo(Math.PI, 12)
	expect(wrapAngle(deg(540))).toBeCloseTo(Math.PI, 12)
})
