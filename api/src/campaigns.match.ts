import { angularDistanceHaversine } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { PI, TAU } from 'nebulosa/src/core/constants'
import { type Angle, deg } from 'nebulosa/src/math/units/angle'
import type { FrameCaptureSettings } from './captureframes'

// Membership of a frame in a campaign (campaigns.ts): a pure rule over what the frame recorded when it was captured (its
// camera, its aim, and its optics) and the decision an operator made about it, never its name, its object, or a catalog.
// A value a frame does not know never matches a known one. The checks run in a fixed order and the first that fails is the
// reason the frame is not a member; a frame that fails only by a little (twice the tolerance) is a candidate the operator
// may attach. Angles are radians; pixel sizes micrometers; focal lengths millimeters.

// Largest separation between the aim of a frame and the center of a campaign, as a fraction of the short side of the field
// of the campaign: it absorbs centering errors (arcseconds) and dithers (pixels to tens of pixels) while it keeps apart the
// panels of a mosaic, whose centers are at least 70% of the field apart for overlaps up to 30%. A planning value.
export const CENTER_TOLERANCE = 0.1

// Largest difference of position angle, in radians: 2°, about four times the positioning tolerance of a rotator and well
// below the angle at which a stack loses its corners noticeably. A planning value.
export const ORIENTATION_TOLERANCE = deg(2)

// Largest relative difference of the unbinned image scale (pixel size over focal length) on each axis: 2%, more than the
// spread of reported focal lengths and pixel sizes of one setup, less than any change of reducer or telescope.
export const SCALE_TOLERANCE = 0.02

// Factor of a tolerance within which a frame that fails a check of geometry is still a candidate.
export const CANDIDATE_FACTOR = 2

// Optics of a campaign: the effective focal length (mm, > 0), the unbinned pixel size (µm, each > 0), and the unbinned
// sensor size (pixels, each > 0) its field is computed from.
export interface CampaignOptics {
	readonly focalLength: number
	readonly pixelSize: { readonly x: number; readonly y: number }
	readonly width: number
	readonly height: number
}

// What the rule reads of a campaign.
export interface CampaignGeometry {
	// ICRS (J2000) center, in radians.
	readonly rightAscension: Angle
	readonly declination: Angle
	// Orientation the frames must have; absent compares none.
	readonly orientation?: { readonly positionAngle: Angle; readonly flipEquivalent: boolean }
	// Equipment of the camera; absent once that equipment was deleted, and then no frame matches by geometry.
	readonly cameraId?: string
	readonly optics: CampaignOptics
}

// What the rule reads of a frame: the equipment of its camera and what its capture recorded.
export interface CampaignFrameFacts {
	readonly cameraId?: string
	readonly capture?: Pick<FrameCaptureSettings, 'aim' | 'optics'>
}

// Decision of an operator about a frame of a campaign, which overrides the geometry.
export type CampaignDecision = 'attached' | 'excluded'

// Why a frame is or is not a member of a campaign:
// - matched: its geometry matches; attached: an operator attached it; excluded: an operator excluded it.
// - otherCamera: another camera, or a camera without equipment, or a campaign whose camera was deleted.
// - noAim, noOptics: the frame recorded no aim, or no optics with a pixel size.
// - otherScale: another unbinned image scale; offCenter: its aim is too far from the center.
// - noOrientation: the campaign has an orientation and the frame recorded none; otherOrientation: another one.
export type CampaignMembershipReason = 'matched' | 'attached' | 'excluded' | 'otherCamera' | 'noAim' | 'noOptics' | 'otherScale' | 'offCenter' | 'noOrientation' | 'otherOrientation'

// Membership of a frame in a campaign.
export interface CampaignMembership {
	// Whether the frame counts toward the campaign.
	readonly member: boolean
	readonly reason: CampaignMembershipReason
	// Whether a frame that is not a member is a candidate to attach: of the camera of the campaign, without an aim, optics,
	// or orientation, or off by at most CANDIDATE_FACTOR times a tolerance of its center or its orientation.
	readonly candidate: boolean
}

// Returns an angle wrapped to (−π, π], in radians.
export function wrapAngle(angle: Angle): Angle {
	const wrapped = angle - TAU * Math.floor((angle + PI) / TAU)
	return wrapped === -PI ? PI : wrapped
}

// Returns the unbinned image scale of optics on each axis, pixel size over focal length (µm/mm, proportional to the
// angular size of a pixel), comparable between frames and campaigns whatever their binning.
export function unbinnedScale(optics: { readonly focalLength: number; readonly pixelSize: { readonly x: number; readonly y: number } }) {
	return { x: optics.pixelSize.x / optics.focalLength, y: optics.pixelSize.y / optics.focalLength }
}

// Returns the angular field of a campaign along each axis of its sensor, in radians: 2·atan(n·p / 2F) for n pixels of
// p µm through a focal length of F mm, the exact formula rather than the small-angle one.
export function campaignField(optics: CampaignOptics) {
	const side = (pixels: number, pixelSize: number) => 2 * Math.atan((pixels * pixelSize) / 1000 / (2 * optics.focalLength))
	return { x: side(optics.width, optics.pixelSize.x), y: side(optics.height, optics.pixelSize.y) }
}

// Returns the membership of a frame in a campaign: an operator's decision first (an attachment only for a frame of the
// campaign's camera), then the camera, the aim, the optics, the unbinned scale, the center, and the orientation, the first
// check that fails giving the reason.
export function matchFrame(campaign: CampaignGeometry, frame: CampaignFrameFacts, decision?: CampaignDecision): CampaignMembership {
	const sameCamera = campaign.cameraId !== undefined && frame.cameraId === campaign.cameraId
	if (decision === 'excluded') return { member: false, reason: 'excluded', candidate: false }
	if (!sameCamera) return { member: false, reason: 'otherCamera', candidate: false }
	if (decision === 'attached') return { member: true, reason: 'attached', candidate: false }

	const aim = frame.capture?.aim
	if (!aim) return { member: false, reason: 'noAim', candidate: true }
	const optics = frame.capture?.optics
	if (!optics?.pixelSize) return { member: false, reason: 'noOptics', candidate: true }

	const scale = unbinnedScale({ focalLength: optics.focalLength, pixelSize: optics.pixelSize })
	const expected = unbinnedScale(campaign.optics)
	if (!(Math.abs(scale.x / expected.x - 1) <= SCALE_TOLERANCE && Math.abs(scale.y / expected.y - 1) <= SCALE_TOLERANCE)) return { member: false, reason: 'otherScale', candidate: false }

	const field = campaignField(campaign.optics)
	const tolerance = CENTER_TOLERANCE * Math.min(field.x, field.y)
	const separation = angularDistanceHaversine(aim.rightAscension, aim.declination, campaign.rightAscension, campaign.declination)
	if (!(separation <= tolerance)) return { member: false, reason: 'offCenter', candidate: separation <= CANDIDATE_FACTOR * tolerance }

	const { orientation } = campaign
	if (!orientation) return { member: true, reason: 'matched', candidate: false }
	if (aim.positionAngle === undefined) return { member: false, reason: 'noOrientation', candidate: true }

	const difference = Math.abs(wrapAngle(aim.positionAngle - orientation.positionAngle))
	const flipped = orientation.flipEquivalent ? Math.abs(wrapAngle(aim.positionAngle - orientation.positionAngle - PI)) : Number.POSITIVE_INFINITY
	const off = Math.min(difference, flipped)
	if (!(off <= ORIENTATION_TOLERANCE)) return { member: false, reason: 'otherOrientation', candidate: off <= CANDIDATE_FACTOR * ORIENTATION_TOLERANCE }
	return { member: true, reason: 'matched', candidate: false }
}
