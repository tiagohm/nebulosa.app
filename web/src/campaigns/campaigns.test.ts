import { describe, expect, test } from 'bun:test'
import type { CampaignEntry } from 'api'
import { deg } from 'nebulosa/src/math/units/angle'
import type { RouteState } from '../shell/route'
import { campaignAim, campaignBlocker, type CampaignHandoff, cameraCampaigns, openNewCampaign, takeCampaignHandoff, type CampaignsState, goalAcceptedHours, handleCampaignEvent, newCampaignDocument, newCampaignName, overlappingCampaigns, paceSentence, saveCampaign, sortedCampaigns } from './campaigns'

const OPTICS = { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 }, width: 6248, height: 4176 }

function entry(id: string, patch: Partial<CampaignEntry> = {}): CampaignEntry {
	return { id, name: id, rightAscension: deg(83.8), declination: deg(-5.4), cameraId: 'camera', optics: OPTICS, goals: [], archived: false, revision: 1, createdAt: 1, updatedAt: 1, summary: { frames: 0, seconds: 0, filters: [] }, ...patch }
}

function state(): CampaignsState {
	return { campaigns: {}, loaded: true, changes: {} }
}

describe('mirror', () => {
	test('applies updates, keeps the newest revision, and counts the changes of the details', () => {
		const mirror = state()
		handleCampaignEvent(mirror, { type: 'campaign:updated', campaign: entry('a', { revision: 2 }) })
		handleCampaignEvent(mirror, { type: 'campaign:updated', campaign: entry('a', { revision: 1, name: 'Old' }) })
		expect(mirror.campaigns.a.name).toBe('a')

		handleCampaignEvent(mirror, { type: 'campaign:progress', id: 'a', summary: { frames: 3, seconds: 900, filters: [] } })
		expect(mirror.campaigns.a.summary.frames).toBe(3)
		expect(mirror.changes.a).toBe(2)

		handleCampaignEvent(mirror, { type: 'campaign:removed', id: 'a' })
		expect(mirror.campaigns).toEqual({})
	})

	test('lists by name without regard to case, the archived ones only when asked', () => {
		const campaigns = { b: entry('b', { name: 'beta' }), a: entry('a', { name: 'Alpha' }), z: entry('z', { name: 'Zeta', archived: true }) }
		expect(sortedCampaigns({ campaigns }, false).map((campaign) => campaign.id)).toEqual(['a', 'b'])
		expect(sortedCampaigns({ campaigns }, true).map((campaign) => campaign.id)).toEqual(['a', 'b', 'z'])
	})

	test('a save another tab made first is a conflict that brings its campaign', async () => {
		const mirror = state()
		const theirs = entry('a', { revision: 3, name: 'Theirs' })
		const fetch = () => Promise.resolve(Response.json({ error: 'changed', code: 'conflict', campaign: theirs }, { status: 409 }))
		expect(await saveCampaign(mirror, newCampaignDocument('Mine', 'camera', OPTICS), 2, 'a', fetch)).toEqual({ status: 'conflict', current: theirs })
		expect(mirror.campaigns.a.name).toBe('Theirs')
	})
})

describe('drafts', () => {
	test('a campaign needs a name, a camera, optics with a field, and one goal of positive hours per filter', () => {
		const document = newCampaignDocument('M42', 'camera', OPTICS)
		expect(campaignBlocker(document)).toBeUndefined()
		expect(campaignBlocker({ ...document, name: ' ' })).toBe('Name the campaign.')
		expect(campaignBlocker(newCampaignDocument('M42', undefined, OPTICS))).toBe('Choose the camera.')
		expect(campaignBlocker(newCampaignDocument('M42', 'camera', undefined))).toStartWith('Enter the focal length')
		expect(campaignBlocker({ ...document, goals: [{ filter: 'Ha', hours: 0 }] })).toBe('Give every goal its hours.')
		expect(
			campaignBlocker({
				...document,
				goals: [
					{ filter: 'Ha', hours: 1 },
					{ filter: 'ha ', hours: 2 },
				],
			}),
		).toBe('Give each filter one goal.')
	})

	test('names a new campaign with the lowest number not taken', () => {
		expect(newCampaignName([])).toBe('Campaign 1')
		expect(newCampaignName(['Campaign 1', 'campaign 3'])).toBe('Campaign 2')
	})

	test('points out another campaign of the camera centered on the same field', () => {
		const campaigns = [entry('a'), entry('b', { declination: deg(-3) }), entry('c', { cameraId: 'other' })]
		expect(overlappingCampaigns(newCampaignDocument('New', 'camera', OPTICS, { rightAscension: deg(83.81), declination: deg(-5.4) }), undefined, campaigns).map((campaign) => campaign.id)).toEqual(['a'])
		expect(overlappingCampaigns({ ...entry('a') }, 'a', campaigns)).toEqual([])
	})
})

test('each goal counts at most its own hours, and the pace reads as a sentence', () => {
	const campaign = {
		goals: [
			{ filter: 'Ha', hours: 1 },
			{ filter: 'OIII', hours: 2 },
		],
	}
	const summary = { frames: 3, seconds: 3 * 3600, filters: [{ filter: 'ha', frames: 2, seconds: 3 * 3600 }] }
	expect(goalAcceptedHours(campaign, summary)).toBe(1)
	expect(goalAcceptedHours({ goals: [] }, summary)).toBe(3)
	expect(paceSentence({ hoursPerNight: 2.14, nights: 5, remainingNights: 6 })).toBe('≈ 6 more nights at your pace (median 2.1 h per night over 5 nights)')
	expect(paceSentence({ hoursPerNight: 2, nights: 3, remainingNights: 0 })).toBe('Goals reached (median 2.0 h per night over 3 nights)')
})

test('a capture aims at the center and orientation of a campaign of its camera that is not archived', () => {
	expect(campaignAim({ rightAscension: 1, declination: -0.5, orientation: { positionAngle: 0.2, flipEquivalent: false } })).toEqual({ rightAscension: 1, declination: -0.5, positionAngle: 0.2, flipEquivalent: false, source: 'operator' })
	expect(campaignAim({ rightAscension: 1, declination: -0.5 })).toEqual({ rightAscension: 1, declination: -0.5, source: 'operator' })
	const campaigns = { a: entry('a'), b: entry('b', { archived: true }), c: entry('c', { cameraId: 'other' }) }
	expect(cameraCampaigns({ campaigns }, 'camera').map((campaign) => campaign.id)).toEqual(['a'])
	expect(cameraCampaigns({ campaigns }, undefined)).toEqual([])
})

test('a new campaign handed to the Campaigns tool opens once', () => {
	const state: CampaignHandoff = {}
	const route = { route: { workspace: 'sky' } } as RouteState
	const history = { pushState: () => {} }
	openNewCampaign(newCampaignDocument('M42', 'camera', OPTICS), state, route, history)
	expect(route.route).toEqual({ workspace: 'tools', tool: 'campaigns' })
	expect(takeCampaignHandoff(state)).toMatchObject({ name: 'M42', cameraId: 'camera' })
	expect(takeCampaignHandoff(state)).toBeUndefined()
})
