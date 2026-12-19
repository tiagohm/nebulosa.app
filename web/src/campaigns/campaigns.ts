import type { CaptureAim, CampaignDecision, CampaignDocument, CampaignEntry, CampaignFramePage, CampaignFrameState, CampaignMatchRequest, CampaignMatchResult, CampaignOptics, CampaignPace, CampaignProgress, CampaignsSnapshot, CampaignStackResult, CampaignSummary, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { angularDistanceHaversine } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { proxy } from 'valtio'
import { formatList } from '../format'
import { type FramePoint, type Framing, isFraming, type MissingFraming, resolveFraming } from '../framing/geometry'
import type { ResolvedFraming } from '../framing/resolve'
import { type ApiFetch, browserFetch, fetchJson, jsonInit, responseError } from '../http'
import { navigate, type RouteState, routeState } from '../shell/route'

// Mirror of the campaigns of the server (GET /api/campaigns and campaign:updated / campaign:removed / campaign:progress),
// shared by every profile, tab, and browser. A campaign is written whole from the revision it was edited from; a
// campaign another tab saved first is a conflict the editor shows, never overwritten silently. The progress and the
// frames of a campaign are read by the view that shows it, again whenever its revision of totals changes. A read never
// brings back a campaign removed while it was in flight.

// Frames of a page of the Frames section.
export const CAMPAIGN_PAGE_SIZE = 50

// Campaigns of the server as the tab knows them.
export interface CampaignsState {
	// Saved campaigns, by id.
	campaigns: Record<string, CampaignEntry>
	// Whether the campaigns were read once.
	loaded: boolean
	// Counter of each campaign increased by every change of its frames or its document, so a view reads its details again.
	changes: Record<string, number>
}

// Mirror of the campaigns of the tab.
export const campaignsState = proxy<CampaignsState>({ campaigns: {}, loaded: false, changes: {} })

// Generation of the latest read, so an older answer never replaces a newer one.
let generation = 0

// Ids of the campaigns removed since the latest read started, which its answer may still list.
let removedSinceRead = new Set<string>()

// Marks that the details of a campaign changed.
function touch(state: CampaignsState, id: string) {
	state.changes[id] = (state.changes[id] ?? 0) + 1
}

// Applies a campaign as the server saved it, unless the tab knows a newer revision.
function applyCampaign(state: CampaignsState, campaign: CampaignEntry) {
	const known = state.campaigns[campaign.id]
	if (known && known.revision > campaign.revision) return
	state.campaigns[campaign.id] = campaign
	touch(state, campaign.id)
}

// Reads every campaign again, replacing the mirror.
export async function refreshCampaigns(state: CampaignsState, fetch: ApiFetch = browserFetch) {
	const current = ++generation
	removedSinceRead = new Set()

	try {
		const { campaigns } = await fetchJson<CampaignsSnapshot>({ fetch }, '/api/campaigns')
		if (current !== generation) return
		const listed = new Set(campaigns.map((campaign) => campaign.id))
		for (const id of Object.keys(state.campaigns)) if (!listed.has(id)) delete state.campaigns[id]
		for (const campaign of campaigns) if (!removedSinceRead.has(campaign.id)) applyCampaign(state, campaign)
		state.loaded = true
	} catch {
		// Read again on the next socket open.
	}
}

// Applies an event of the campaigns.
export function handleCampaignEvent(state: CampaignsState, event: ServerEvent) {
	if (event.type === 'campaign:updated') applyCampaign(state, event.campaign)
	else if (event.type === 'campaign:removed') {
		removedSinceRead.add(event.id)
		delete state.campaigns[event.id]
		delete state.changes[event.id]
	} else if (event.type === 'campaign:progress') {
		const known = state.campaigns[event.id]
		if (known) state.campaigns[event.id] = { ...known, summary: event.summary }
		touch(state, event.id)
	}
}

// Returns the campaigns by name without regard to case, the archived ones only when asked.
export function sortedCampaigns(state: Pick<CampaignsState, 'campaigns'>, archived: boolean): CampaignEntry[] {
	return Object.values(state.campaigns)
		.filter((campaign) => archived || !campaign.archived)
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id))
}

// Outcome of a save: the campaign saved, or the one another tab saved first (null when it was deleted).
export type CampaignSaveOutcome = { readonly status: 'saved'; readonly campaign: CampaignEntry } | { readonly status: 'conflict'; readonly current: CampaignEntry | null }

// Saves a whole campaign from the revision it was edited from (0 creates it, under a new id when none is given).
export async function saveCampaign(state: CampaignsState, document: CampaignDocument, revision: number, id: string = nanoid(), fetch: ApiFetch = browserFetch): Promise<CampaignSaveOutcome> {
	const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}`, jsonInit('PUT', { ...document, revision }))

	if (response.status === 409) {
		const { campaign } = (await response.json()) as { campaign: CampaignEntry | null }
		if (campaign) applyCampaign(state, campaign)
		return { status: 'conflict', current: campaign }
	}

	if (!response.ok) throw new Error(await responseError(response))
	const campaign = (await response.json()) as CampaignEntry
	applyCampaign(state, campaign)
	return { status: 'saved', campaign }
}

// Deletes a campaign from the revision the tab knows, with the decisions about its frames.
export async function deleteCampaign(state: CampaignsState, id: string, revision: number, fetch: ApiFetch = browserFetch) {
	const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}?revision=${revision}`, { method: 'DELETE' })
	if (!response.ok && response.status !== 404) throw new Error(await responseError(response))
	removedSinceRead.add(id)
	delete state.campaigns[id]
	delete state.changes[id]
}

// Attaches or excludes a frame of a campaign, or clears the decision when decision is undefined.
export async function decideCampaignFrame(id: string, frameId: string, decision: CampaignDecision | undefined, fetch: ApiFetch = browserFetch) {
	const url = `/api/campaigns/${encodeURIComponent(id)}/frames/${encodeURIComponent(frameId)}`
	const response = await fetch(url, decision ? jsonInit('PUT', { decision }) : { method: 'DELETE' })
	if (!response.ok) throw new Error(await responseError(response))
}

// Reads the progress of a campaign, its nights in an IANA zone.
export function fetchCampaignProgress(id: string, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<CampaignProgress>({ fetch }, `/api/campaigns/${encodeURIComponent(id)}/progress?zone=${encodeURIComponent(timeZone)}`, { signal })
}

// Reads a page of the frames of a campaign in a state.
export function fetchCampaignFrames(id: string, state: CampaignFrameState, page: number, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<CampaignFramePage>({ fetch }, `/api/campaigns/${encodeURIComponent(id)}/frames?state=${state}&offset=${page * CAMPAIGN_PAGE_SIZE}&limit=${CAMPAIGN_PAGE_SIZE}`, { signal })
}

// Returns the hours the goals of a campaign ask for in all.
export function goalHours(campaign: Pick<CampaignDocument, 'goals'>) {
	let hours = 0
	for (const goal of campaign.goals) hours += goal.hours
	return hours
}

// Returns the accepted hours of a summary toward the goals of a campaign: each goal counts at most its own hours, so the
// frames of one filter never fill the goal of another; the whole summary when the campaign has no goals.
export function goalAcceptedHours(campaign: Pick<CampaignDocument, 'goals'>, summary: CampaignSummary) {
	if (campaign.goals.length === 0) return summary.seconds / 3600
	let hours = 0

	for (const goal of campaign.goals) {
		const key = goal.filter?.trim().toLowerCase() ?? ''
		const total = summary.filters.find((filter) => (filter.filter?.trim().toLowerCase() ?? '') === key)
		hours += Math.min(goal.hours, (total?.seconds ?? 0) / 3600)
	}

	return hours
}

// Returns the sentence of a pace, such as "≈ 6 more nights at your pace (median 2.1 h per night over 5 nights)", or the
// goals reached when none remain.
export function paceSentence(pace: CampaignPace) {
	const median = `median ${pace.hoursPerNight.toFixed(1)} h per night over ${pace.nights} nights`
	if (pace.remainingNights === 0) return `Goals reached (${median})`
	return `≈ ${pace.remainingNights} more ${pace.remainingNights === 1 ? 'night' : 'nights'} at your pace (${median})`
}

// Fraction of the short side of the field of a campaign within which the aim of a frame is its center, as the server
// matches frames (CENTER_TOLERANCE of api/src/campaigns.match.ts), for the warning of two campaigns counting the same
// frames.
const CENTER_TOLERANCE = 0.1

// Returns the field of view of the optics of a campaign (square pixels of the horizontal size), or what is missing to
// compute it.
export function campaignFraming(optics: CampaignOptics): Framing | MissingFraming {
	return resolveFraming({ focalLength: optics.focalLength, focalMultiplier: 1, aperture: 0, rotation: 0, sensor: { kind: 'pixels', width: optics.width, height: optics.height, pixelSize: optics.pixelSize.x } })
}

// Returns the optics a resolved framing gives a campaign, by value: its effective focal length and its sensor in pixels;
// undefined when it has no field, or a sensor given by its physical size, which has no pixel size.
export function campaignOpticsOf(framing: Pick<ResolvedFraming, 'field' | 'optics'>): CampaignOptics | undefined {
	const { field, optics } = framing
	if (!isFraming(field) || optics.sensor.kind !== 'pixels') return undefined
	const { width, height, pixelSize } = optics.sensor
	return { focalLength: field.effectiveFocalLength, pixelSize: { x: pixelSize, y: pixelSize }, width, height }
}

// Returns a new campaign: a name, the equipment of a camera, optics, a center (RA 0, Dec 0 without one), and no goals yet.
export function newCampaignDocument(name: string, cameraId: string | undefined, optics: CampaignOptics | undefined, center?: FramePoint): CampaignDocument {
	return { name, rightAscension: center?.rightAscension ?? 0, declination: center?.declination ?? 0, ...(cameraId !== undefined && { cameraId }), optics: optics ?? { focalLength: 0, pixelSize: { x: 0, y: 0 }, width: 0, height: 0 }, goals: [], archived: false }
}

// Returns the name of a new campaign that no other campaign has: "Campaign N" for the lowest N not taken.
export function newCampaignName(names: readonly string[]) {
	const taken = new Set(names.map((name) => name.trim().toLowerCase()))
	let n = names.length + 1
	for (let i = 1; i <= names.length + 1; i++) {
		if (!taken.has(`campaign ${i}`)) {
			n = i
			break
		}
	}
	return `Campaign ${n}`
}

// Returns the other campaigns of the same camera whose center lies within the center tolerance of a document, which would
// count the same frames when their optics agree too.
export function overlappingCampaigns(document: CampaignDocument, id: string | undefined, campaigns: readonly CampaignEntry[]): CampaignEntry[] {
	const field = campaignFraming(document.optics)
	if (!isFraming(field) || document.cameraId === undefined) return []
	const tolerance = CENTER_TOLERANCE * Math.min(field.width, field.height)
	return campaigns.filter((campaign) => campaign.id !== id && campaign.cameraId === document.cameraId && angularDistanceHaversine(campaign.rightAscension, campaign.declination, document.rightAscension, document.declination) <= tolerance)
}

// Returns what a campaign document lacks to be saved, for people; undefined when it can be.
export function campaignBlocker(document: CampaignDocument): string | undefined {
	if (!document.name.trim()) return 'Name the campaign.'
	if (document.cameraId === undefined) return 'Choose the camera.'
	const field = campaignFraming(document.optics)
	if (!isFraming(field)) return `Enter the ${formatList(field.missing.map((item) => item.toLowerCase()))} of the optics.`
	if (document.goals.some((goal) => !(goal.hours > 0))) return 'Give every goal its hours.'
	const filters = document.goals.map((goal) => goal.filter?.trim().toLowerCase() ?? '')
	if (new Set(filters).size !== filters.length) return 'Give each filter one goal.'
	return undefined
}

// Returns the aim a LIGHT frame meant for a campaign records: its center and orientation, chosen by the operator.
export function campaignAim({ rightAscension, declination, orientation }: Pick<CampaignDocument, 'rightAscension' | 'declination' | 'orientation'>): CaptureAim {
	return { rightAscension, declination, ...(orientation && { positionAngle: orientation.positionAngle, flipEquivalent: orientation.flipEquivalent }), source: 'operator' }
}

// Returns the campaigns of a camera equipment a capture can be aimed at, by name: those not archived.
export function cameraCampaigns(state: Pick<CampaignsState, 'campaigns'>, cameraId: string | undefined): CampaignEntry[] {
	return cameraId === undefined ? [] : sortedCampaigns(state, false).filter((campaign) => campaign.cameraId === cameraId)
}

// Reads which campaigns the frames of a camera aimed at each field of a request would count toward.
export function fetchCampaignMatches(request: CampaignMatchRequest, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<CampaignMatchResult>({ fetch }, '/api/campaigns/match', { ...jsonInit('POST', request), ...(signal && { signal }) })
}

// A new campaign another tool hands to the Campaigns tool, which opens its editor on it once: the document prefilled, and
// when it was handed (Unix ms), which tells two handoffs apart.
export interface CampaignHandoff {
	pending?: { readonly document: CampaignDocument; readonly at: number }
}

// Handoff of a new campaign to the Campaigns tool.
export const campaignHandoff = proxy<CampaignHandoff>({})

// Opens the Campaigns tool with its editor on a new campaign prefilled with document; nothing is saved until the operator
// saves it there.
export function openNewCampaign(document: CampaignDocument, state: CampaignHandoff = campaignHandoff, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.pending = { document, at: Date.now() }
	navigate(route, { workspace: 'tools', tool: 'campaigns' }, history)
}

// Takes the new campaign handed to the Campaigns tool, if any, so it opens once.
export function takeCampaignHandoff(state: CampaignHandoff = campaignHandoff): CampaignDocument | undefined {
	const document = state.pending?.document
	state.pending = undefined
	return document && plain(document)
}

// Returns a plain copy of a JSON value read from a valtio proxy.
function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T
}

// Stacks the accepted frames of nights (YYYY-MM-DD, in an IANA zone) of a campaign in its project of Image Stacking,
// created the first time; answers the project and the import job to review, none when every frame is in it already.
export function stackCampaign(id: string, nights: readonly string[], timeZone: string, fetch: ApiFetch = browserFetch) {
	return fetchJson<CampaignStackResult>({ fetch }, `/api/campaigns/${encodeURIComponent(id)}/stacking`, jsonInit('POST', { nights, zone: timeZone }))
}
