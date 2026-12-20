import { describe, expect, test } from 'bun:test'
import type { CampaignEntry } from 'api'
import { deg } from 'nebulosa/src/math/units/angle'
import type { RouteState } from '../shell/route'
import {
	campaignAim,
	campaignBlocker,
	campaignBlockers,
	campaignBuildUp,
	campaignDocumentOf,
	campaignDraftOf,
	type CampaignHandoff,
	campaignProgressText,
	campaignVerdict,
	cameraCampaigns,
	formatIntegration,
	openNewCampaign,
	orderCampaigns,
	takeCampaignHandoff,
	type CampaignsState,
	goalAcceptedHours,
	handleCampaignEvent,
	newCampaignDraft,
	newCampaignName,
	overlappingCampaigns,
	saveCampaign,
	sortedCampaigns,
} from './campaigns'

const OPTICS = { focalLength: 800, pixelSize: { x: 3.76, y: 3.76 }, width: 6248, height: 4176 }

const CENTER = { rightAscension: deg(83.8), declination: deg(-5.4) }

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
		expect(await saveCampaign(mirror, campaignDocumentOf(newCampaignDraft('Mine', 'camera', OPTICS, CENTER))!, 2, 'a', fetch)).toEqual({ status: 'conflict', current: theirs })
		expect(mirror.campaigns.a.name).toBe('Theirs')
	})
})

describe('drafts', () => {
	test('a campaign needs a name, a center, a camera, optics with a field, and one goal of positive hours per filter', () => {
		const document = newCampaignDraft('M42', 'camera', OPTICS, CENTER)
		expect(campaignBlocker(document)).toBeUndefined()
		expect(campaignBlocker({ ...document, name: ' ' })).toBe('Name the campaign.')
		expect(campaignBlocker(newCampaignDraft('M42', 'camera', OPTICS))).toStartWith('Choose the center')
		expect(campaignBlocker(newCampaignDraft('M42', undefined, OPTICS, CENTER))).toBe('Choose the camera.')
		expect(campaignBlocker(newCampaignDraft('M42', 'camera', undefined, CENTER))).toStartWith('Enter the focal length')
		expect(campaignBlockers(newCampaignDraft(' ', undefined, undefined)).map((blocker) => blocker.field)).toEqual(['name', 'center', 'camera', 'optics'])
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
		expect(overlappingCampaigns(newCampaignDraft('New', 'camera', OPTICS, { rightAscension: deg(83.81), declination: deg(-5.4) }), undefined, campaigns).map((campaign) => campaign.id)).toEqual(['a'])
		expect(overlappingCampaigns(campaignDraftOf(entry('a')), 'a', campaigns)).toEqual([])
		expect(overlappingCampaigns(newCampaignDraft('New', 'camera', OPTICS), undefined, campaigns)).toEqual([])
	})

	test('a draft keeps its center and optics absent until given, and saves once it has a center', () => {
		const draft = newCampaignDraft('New', 'camera', undefined)
		expect(draft).toEqual({ name: 'New', cameraId: 'camera', optics: {}, goals: [], archived: false })
		expect(campaignDocumentOf(draft)).toBeUndefined()
		expect(campaignDocumentOf({ ...campaignDraftOf(entry('a')), name: 'A' })).toMatchObject({ name: 'A', optics: OPTICS })
	})
})

test('each goal counts at most its own hours toward the goals', () => {
	const campaign = {
		goals: [
			{ filter: 'Ha', hours: 1 },
			{ filter: 'OIII', hours: 2 },
		],
	}
	const summary = { frames: 3, seconds: 3 * 3600, filters: [{ filter: 'ha', frames: 2, seconds: 3 * 3600 }] }
	expect(goalAcceptedHours(campaign, summary)).toBe(1)
	expect(goalAcceptedHours({ goals: [] }, summary)).toBe(3)
})

test('campaigns are found by name and ordered by name, latest frame, or progress, those that lack it last', () => {
	const goals = [{ filter: 'Ha', hours: 2 }]
	const listed = [
		entry('a', { name: 'Andromeda', goals, summary: { frames: 1, seconds: 3600, filters: [{ filter: 'Ha', frames: 1, seconds: 3600 }], lastAt: 10 } }),
		entry('b', { name: 'Bubble', summary: { frames: 0, seconds: 0, filters: [] } }),
		entry('c', { name: 'Crescent', goals, summary: { frames: 2, seconds: 7200, filters: [{ filter: 'ha', frames: 2, seconds: 7200 }], lastAt: 5 } }),
	]
	expect(orderCampaigns(listed, 'name').map((campaign) => campaign.id)).toEqual(['a', 'b', 'c'])
	expect(orderCampaigns(listed, 'latest').map((campaign) => campaign.id)).toEqual(['a', 'c', 'b'])
	expect(orderCampaigns(listed, 'progress').map((campaign) => campaign.id)).toEqual(['c', 'a', 'b'])
	expect(orderCampaigns(listed, 'name', ' cres ').map((campaign) => campaign.id)).toEqual(['c'])
})

test('integration reads in hours with two decimals, a time too short for them told apart from none', () => {
	expect(formatIntegration(0)).toBe('0.00 h')
	expect(formatIntegration(3)).toBe('< 0.01 h')
	expect(formatIntegration(900)).toBe('0.25 h')
	expect(formatIntegration(12.4 * 3600)).toBe('12.40 h')
})

test('the verdict tells the hours toward the goals, what each lacks, and the nights it takes at the pace', () => {
	const night = (date: string, seconds: number, filter = 'Ha') => ({ night: date, frames: 1, seconds, filters: [{ filter, frames: 1, seconds }] })
	const goals = [
		{ filter: 'Ha', hours: 2, frames: 2, seconds: 3600 },
		{ filter: 'OIII', hours: 1, frames: 0, seconds: 0 },
	]
	const summary = { frames: 3, seconds: 4500, filters: [] }
	const nights = [night('2026-12-19', 1800), night('2026-12-18', 1800), night('2026-12-17', 900, 'SII')]
	expect(campaignVerdict({ summary, goals, others: [{ filter: 'SII', frames: 1, seconds: 900 }], nights, pace: { hoursPerNight: 0.5, nights: 3, remainingNights: 4 } })).toBe(
		'1.00 h of 3.00 h toward the goals over 3 nights; 1.00 h of Ha and 1.00 h of OIII to go, about 4 more nights at the median 0.50 h a night. Another 0.25 h went through filters no goal names.',
	)
	expect(campaignVerdict({ summary, goals, others: [], nights: nights.slice(0, 1) })).toBe('1.00 h of 3.00 h toward the goals over 1 night; 1.00 h of Ha and 1.00 h of OIII to go. The pace shows after three nights with frames.')
	expect(campaignVerdict({ summary, goals: [{ filter: 'Ha', hours: 1, frames: 2, seconds: 3600 }], others: [], nights })).toBe('Every goal reached: 1.00 h over 3 nights.')
	expect(campaignVerdict({ summary: { frames: 0, seconds: 0, filters: [] }, goals: [], others: [], nights: [] })).toBe('No frame counts yet, and the campaign has no goal.')

	const built = campaignBuildUp({ goals, nights })
	expect(built.map((each) => [each.label, each.goal, each.nights.map((step) => step.total)])).toEqual([
		['Ha', 2, [0, 0.5, 1]],
		['OIII', 1, [0, 0, 0]],
	])
	expect(campaignBuildUp({ goals: [], nights })[0]).toMatchObject({ key: '*', label: 'Every filter', nights: [{ night: '2026-12-17', added: 0.25, total: 0.25 }, { total: 0.75 }, { total: 1.25 }] })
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
	const route: RouteState = { route: { workspace: 'sky' }, lastPlaces: {} }
	const history = { pushState: () => {} }
	openNewCampaign(newCampaignDraft('M42', 'camera', OPTICS, CENTER), state, route, history)
	expect(route.route).toEqual({ workspace: 'darkroom', tool: 'campaigns' })
	expect(takeCampaignHandoff(state)).toMatchObject({ name: 'M42', cameraId: 'camera' })
	expect(takeCampaignHandoff(state)).toBeUndefined()
})

test('a campaign says what it has of its goals, or its integration alone without goals', () => {
	const summary = { frames: 3, seconds: 3 * 3600, filters: [{ filter: 'ha', frames: 3, seconds: 3 * 3600 }] }

	expect(campaignProgressText({ name: 'Rosette', goals: [{ filter: 'Ha', hours: 10 }], summary })).toBe('Rosette: 3.0 of 10.0 h')
	expect(campaignProgressText({ name: 'Rosette', goals: [], summary })).toBe('Rosette: 3.0 h')
})
