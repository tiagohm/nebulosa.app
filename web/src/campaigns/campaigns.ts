import type { CaptureAim, CampaignDocument, CampaignEntry, CampaignFrameDecision, CampaignFramePage, CampaignFrameState, CampaignGoalProgress, CampaignMatchRequest, CampaignMatchResult, CampaignOptics, CampaignProgress, CampaignsSnapshot, CampaignStackResult, CampaignSummary, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { angularDistanceHaversine } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { proxy } from 'valtio'
import { formatFixed, formatList } from '../format'
import { type FramePoint, type Framing, isFraming, type MissingFraming, resolveFraming } from '../framing/geometry'
import type { ResolvedFraming } from '../framing/resolve'
import { type ApiFetch, browserFetch, fetchJson, jsonInit, responseError } from '../http'
import { navigate, type RouteState, routeState } from '../shell/route'

// Mirror of the campaigns of the server (GET /api/campaigns and campaign:updated / campaign:removed / campaign:progress),
// shared by every profile, tab, and browser, with the draft the Campaigns tool's editor holds. A campaign is written
// whole from the revision it was edited from; a campaign another tab saved first is a conflict the editor shows, never
// overwritten silently. A draft keeps its center and optics absent until the operator gives them, and lives here rather
// than in the view, so leaving the tool keeps it until it is saved or canceled. The progress and the frames of a campaign
// are read by the view that shows it, again whenever its revision of totals changes, and the figures of its progress (the
// verdict, the hours each goal lacks, the hours each night added) are computed here. A read never brings back a campaign
// removed while it was in flight.

// Frames of a page of the Frames section.
export const CAMPAIGN_PAGE_SIZE = 50

// Campaigns of the server as the tab knows them.
export interface CampaignsState {
	// Saved campaigns, by id.
	campaigns: Record<string, CampaignEntry>
	// Whether the campaigns were read once.
	loaded: boolean
	// Why the latest read failed, for people; absent once a read succeeds.
	failed?: string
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

// Reads every campaign again, replacing the mirror; a failure is kept for the view to tell, and the next socket open, or
// the view's Retry, reads again.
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
		state.failed = undefined
	} catch (failure) {
		if (current === generation) state.failed = failure instanceof Error ? failure.message : String(failure)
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

// Order of a list of campaigns: by name, the one with the latest frame first, or the one furthest toward its goals first.
export type CampaignOrder = 'name' | 'latest' | 'progress'

// Returns campaigns whose name holds a text, without regard to case (all for a blank text), in an order; a campaign without
// frames, or without goals, goes after the others in the order that needs them, and ties keep the order given.
export function orderCampaigns(campaigns: readonly CampaignEntry[], order: CampaignOrder, text = ''): CampaignEntry[] {
	const needle = text.trim().toLowerCase()
	const found = needle ? campaigns.filter((campaign) => campaign.name.toLowerCase().includes(needle)) : [...campaigns]
	if (order === 'latest') return found.sort((a, b) => (b.summary.lastAt ?? -Infinity) - (a.summary.lastAt ?? -Infinity))
	if (order === 'progress') return found.sort((a, b) => goalFraction(b) - goalFraction(a))
	return found
}

// Returns the fraction of its goal hours a campaign's accepted frames meet, up to 1; -1 without goals.
function goalFraction(campaign: CampaignEntry) {
	const goal = goalHours(campaign)
	return goal > 0 ? goalAcceptedHours(campaign, campaign.summary) / goal : -1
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

// Records decisions about frames of a campaign together: attached, excluded, or absent to let the geometry decide again.
export async function decideCampaignFrames(id: string, decisions: readonly CampaignFrameDecision[], fetch: ApiFetch = browserFetch) {
	const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}/frames`, jsonInit('PUT', { decisions }))
	if (!response.ok) throw new Error(await responseError(response))
}

// Reads the progress of a campaign, its nights in an IANA zone.
export function fetchCampaignProgress(id: string, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	return fetchJson<CampaignProgress>({ fetch }, `/api/campaigns/${encodeURIComponent(id)}/progress?zone=${encodeURIComponent(timeZone)}`, { signal })
}

// Reads a page of the frames of a campaign in a state, of one night (YYYY-MM-DD, an evening of the IANA zone given) when
// night is given.
export function fetchCampaignFrames(id: string, state: CampaignFrameState, page: number, night: string | undefined, timeZone: string, signal?: AbortSignal, fetch: ApiFetch = browserFetch) {
	const of = night === undefined ? '' : `&night=${night}&zone=${encodeURIComponent(timeZone)}`
	return fetchJson<CampaignFramePage>({ fetch }, `/api/campaigns/${encodeURIComponent(id)}/frames?state=${state}&offset=${page * CAMPAIGN_PAGE_SIZE}&limit=${CAMPAIGN_PAGE_SIZE}${of}`, { signal })
}

// Returns the hours the goals of a campaign ask for in all.
export function goalHours(campaign: Pick<CampaignDocument, 'goals'>) {
	let hours = 0
	for (const goal of campaign.goals) hours += goal.hours
	return hours
}

// Returns the key a filter name is compared by, as the server's filterKey: trimmed, without regard to case; '' for none.
function filterKeyOf(filter: string | undefined) {
	return filter?.trim().toLowerCase() ?? ''
}

// Returns the accepted hours of a summary toward the goals of a campaign: each goal counts at most its own hours, so the
// frames of one filter never fill the goal of another, and filters no goal names count nothing; the whole summary when
// the campaign has no goals.
export function goalAcceptedHours(campaign: Pick<CampaignDocument, 'goals'>, summary: CampaignSummary) {
	if (campaign.goals.length === 0) return summary.seconds / 3600
	let hours = 0

	for (const goal of campaign.goals) {
		const key = filterKeyOf(goal.filter)
		const total = summary.filters.find((filter) => filterKeyOf(filter.filter) === key)
		hours += Math.min(goal.hours, (total?.seconds ?? 0) / 3600)
	}

	return hours
}

// Returns what a campaign has of its goals in a few words, such as "M 42 LRGB: 3.2 of 10.0 h", or its integration
// alone when it has no goals, for the screens that show a campaign beside what counts toward it.
export function campaignProgressText(campaign: Pick<CampaignEntry, 'name' | 'goals' | 'summary'>) {
	const goal = goalHours(campaign)
	return goal > 0 ? `${campaign.name}: ${formatFixed(goalAcceptedHours(campaign, campaign.summary), 1)} of ${formatFixed(goal, 1)} h` : `${campaign.name}: ${formatFixed(campaign.summary.seconds / 3600, 1)} h`
}

// Returns the hours a goal still lacks, 0 once its accepted frames meet it.
export function goalRemainingHours(goal: Pick<CampaignGoalProgress, 'hours' | 'seconds'>) {
	return Math.max(0, goal.hours - goal.seconds / 3600)
}

// Returns an integration time in seconds as hours with two decimals, the one unit of the tool's integration figures, so a
// column compares at a glance: "12.40 h", "0.25 h", "0.00 h" for none, and "< 0.01 h" for a time that two decimals would
// show as none.
export function formatIntegration(seconds: number) {
	const hours = seconds / 3600
	return seconds > 0 && hours < 0.005 ? '< 0.01 h' : `${hours.toFixed(2)} h`
}

// Returns a count with its noun, plural when it is not one: "1 night", "3 nights".
function counted(count: number, noun: string) {
	return `${count} ${count === 1 ? noun : `${noun}s`}`
}

// Returns a campaign's progress in a sentence or two: the hours toward the goals over its nights, what each unmet goal
// lacks, and the nights that takes at the pace (or when the pace shows), every goal reached, or what is missing to follow
// any progress; the accepted hours through filters no goal names are told apart.
export function campaignVerdict({ summary, goals, others, nights, pace }: Pick<CampaignProgress, 'summary' | 'goals' | 'others' | 'nights' | 'pace'>) {
	const goal = goalHours({ goals })
	if (summary.frames === 0) return goals.length === 0 ? 'No frame counts yet, and the campaign has no goal.' : `No frame counts yet toward the ${formatIntegration(goal * 3600)} of the goals.`
	const over = `over ${counted(nights.length, 'night')}`
	if (goals.length === 0) return `${formatIntegration(summary.seconds)} accepted in ${counted(summary.frames, 'frame')} ${over}. Give the campaign goals of hours per filter to follow how far it is.`
	let toward = 0
	for (const each of goals) toward += Math.min(each.hours, each.seconds / 3600)
	let outside = 0
	for (const total of others) outside += total.seconds
	const apart = outside > 0 ? ` Another ${formatIntegration(outside)} went through filters no goal names.` : ''
	const short = goals.filter((each) => goalRemainingHours(each) > 0)
	if (short.length === 0) return `Every goal reached: ${formatIntegration(goal * 3600)} ${over}.${apart}`
	const lacking = formatList(short.map((each) => `${formatIntegration(goalRemainingHours(each) * 3600)} ${each.filter ? `of ${each.filter}` : 'without a filter'}`))
	const ahead = pace ? `, about ${counted(pace.remainingNights, 'more night')} at the median ${formatIntegration(pace.hoursPerNight * 3600)} a night` : '. The pace shows after three nights with frames'
	return `${formatIntegration(toward * 3600)} of ${formatIntegration(goal * 3600)} toward the goals ${over}; ${lacking} to go${ahead}.${apart}`
}

// Accepted hours of a goal filter, or of every filter for a campaign without goals, after each night of the campaign.
export interface CampaignBuildUp {
	// Key of the filter (filterKeyOf), '*' for every filter.
	readonly key: string
	// Name of the filter, "No filter", or "Every filter".
	readonly label: string
	// Hours of its goal; absent for every filter.
	readonly goal?: number
	// Each night of the campaign, oldest first: its date (YYYY-MM-DD), the hours it added, and the hours after it.
	readonly nights: readonly { readonly night: string; readonly added: number; readonly total: number }[]
}

// Returns how the accepted hours of each goal filter built up night by night, in the order of the goals, every night of
// the campaign in each, so they share one axis; one build-up of every filter for a campaign without goals.
export function campaignBuildUp({ goals, nights }: Pick<CampaignProgress, 'goals' | 'nights'>): CampaignBuildUp[] {
	const oldest = nights.toReversed()

	// Returns the build-up of the filter of key ('*' for every filter), named label, toward goal hours.
	function built(key: string, label: string, goal?: number): CampaignBuildUp {
		let total = 0

		const each = oldest.map(({ night, seconds, filters }) => {
			let added = 0
			if (key === '*') added = seconds / 3600
			else for (const filter of filters) if (filterKeyOf(filter.filter) === key) added += filter.seconds / 3600
			total += added
			return { night, added, total }
		})

		return { key, label, ...(goal !== undefined && { goal }), nights: each }
	}

	return goals.length > 0 ? goals.map((goal) => built(filterKeyOf(goal.filter), goal.filter ?? 'No filter', goal.hours)) : [built('*', 'Every filter')]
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

// Optics of a draft, each absent until given: the effective focal length (mm), the unbinned square pixel size (µm), and
// the unbinned sensor size (pixels).
export interface CampaignDraftOptics {
	readonly focalLength?: number
	readonly pixelSize?: number
	readonly width?: number
	readonly height?: number
}

// A campaign as the editor edits it: a document whose ICRS (J2000) center, in radians, and optics are absent until the
// operator gives them, never zero.
export interface CampaignDraft extends Omit<CampaignDocument, 'rightAscension' | 'declination' | 'optics'> {
	readonly rightAscension?: number
	readonly declination?: number
	readonly optics: CampaignDraftOptics
}

// Returns a new campaign: a name, the equipment of a camera, optics and a center when known, and no goals yet.
export function newCampaignDraft(name: string, cameraId: string | undefined, optics: CampaignOptics | undefined, center?: FramePoint): CampaignDraft {
	return { name, ...(center && { rightAscension: center.rightAscension, declination: center.declination }), ...(cameraId !== undefined && { cameraId }), optics: optics ? draftOpticsOf(optics) : {}, goals: [], archived: false }
}

// Returns the draft of a saved campaign's document.
export function campaignDraftOf({ optics, ...document }: CampaignDocument): CampaignDraft {
	return { ...document, optics: draftOpticsOf(optics) }
}

// Returns the optics of a draft from those of a document.
export function draftOpticsOf({ focalLength, pixelSize, width, height }: CampaignOptics): CampaignDraftOptics {
	return { focalLength, pixelSize: pixelSize.x, width, height }
}

// Returns the optics of a draft as a campaign keeps them, an absent value as 0, which gives no field.
export function campaignOpticsOfDraft({ focalLength = 0, pixelSize = 0, width = 0, height = 0 }: CampaignDraftOptics): CampaignOptics {
	return { focalLength, pixelSize: { x: pixelSize, y: pixelSize }, width, height }
}

// Returns the document a draft saves, once it has a center; undefined before.
export function campaignDocumentOf({ rightAscension, declination, optics, ...draft }: CampaignDraft): CampaignDocument | undefined {
	return rightAscension === undefined || declination === undefined ? undefined : { ...draft, rightAscension, declination, optics: campaignOpticsOfDraft(optics) }
}

// Returns why the optics of a framing cannot be copied to a new campaign, for people; undefined when they can.
export function opticsGap(framing: Pick<ResolvedFraming, 'name' | 'field' | 'optics'> | undefined): string | undefined {
	if (!framing) return 'No framing gives the optics: enter them.'
	if (!isFraming(framing.field)) return `${framing.name} has no ${formatList(framing.field.missing.map((item) => item.toLowerCase()))}: enter the optics, or copy them from another framing.`
	if (framing.optics.sensor.kind !== 'pixels') return `${framing.name} gives its sensor by its size, without a pixel size: enter the optics, or copy them from another framing.`
	return undefined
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

// Returns the other campaigns of the same camera whose center lies within the center tolerance of a draft, which would
// count the same frames when their optics agree too; none before the draft has a center and a field.
export function overlappingCampaigns(draft: CampaignDraft, id: string | undefined, campaigns: readonly CampaignEntry[]): CampaignEntry[] {
	const field = campaignFraming(campaignOpticsOfDraft(draft.optics))
	const { rightAscension, declination } = draft
	if (!isFraming(field) || draft.cameraId === undefined || rightAscension === undefined || declination === undefined) return []
	const tolerance = CENTER_TOLERANCE * Math.min(field.width, field.height)
	return campaigns.filter((campaign) => campaign.id !== id && campaign.cameraId === draft.cameraId && angularDistanceHaversine(campaign.rightAscension, campaign.declination, rightAscension, declination) <= tolerance)
}

// Field of a draft a blocker names, so the editor marks it.
export type CampaignDraftField = 'name' | 'center' | 'camera' | 'optics' | 'goals'

// What a draft lacks to be saved: the field and the sentence that says it, for people.
export interface CampaignDraftBlocker {
	readonly field: CampaignDraftField
	readonly text: string
}

// Returns everything a draft lacks to be saved, in the order of the editor's fields; empty when it can be saved.
export function campaignBlockers(draft: CampaignDraft): CampaignDraftBlocker[] {
	const blockers: CampaignDraftBlocker[] = []
	if (!draft.name.trim()) blockers.push({ field: 'name', text: 'Name the campaign.' })
	if (draft.rightAscension === undefined || draft.declination === undefined) blockers.push({ field: 'center', text: 'Choose the center: find an object, or type its RA and Dec.' })
	if (draft.cameraId === undefined) blockers.push({ field: 'camera', text: 'Choose the camera.' })
	const field = campaignFraming(campaignOpticsOfDraft(draft.optics))
	if (!isFraming(field)) blockers.push({ field: 'optics', text: `Enter the ${formatList(field.missing.map((item) => item.toLowerCase()))} of the optics.` })
	if (draft.goals.some((goal) => !(goal.hours > 0))) blockers.push({ field: 'goals', text: 'Give every goal its hours.' })
	const filters = draft.goals.map((goal) => filterKeyOf(goal.filter))
	if (new Set(filters).size !== filters.length) blockers.push({ field: 'goals', text: 'Give each filter one goal.' })
	return blockers
}

// Returns what a draft lacks to be saved first, for people; undefined when it can be saved.
export function campaignBlocker(draft: CampaignDraft): string | undefined {
	return campaignBlockers(draft)[0]?.text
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

// A new campaign another tool hands to the Campaigns tool, which opens its editor on it once: the draft prefilled, and
// when it was handed (Unix ms), which tells two handoffs apart.
export interface CampaignHandoff {
	pending?: { readonly document: CampaignDraft; readonly at: number }
}

// Handoff of a new campaign to the Campaigns tool.
export const campaignHandoff = proxy<CampaignHandoff>({})

// Opens the Campaigns tool with its editor on a new campaign prefilled with a draft; nothing is saved until the operator
// saves it there.
export function openNewCampaign(document: CampaignDraft, state: CampaignHandoff = campaignHandoff, route: RouteState = routeState, history: Pick<History, 'pushState'> = window.history) {
	state.pending = { document, at: Date.now() }
	navigate(route, { workspace: 'darkroom', tool: 'campaigns' }, history)
}

// Takes the new campaign handed to the Campaigns tool, if any, so it opens once.
export function takeCampaignHandoff(state: CampaignHandoff = campaignHandoff): CampaignDraft | undefined {
	const document = state.pending?.document
	state.pending = undefined
	return document && plain(document)
}

// What the Campaigns tool's editor edits: a new campaign, or a saved one from the revision it opened at.
export interface CampaignEditing {
	// Id of the saved campaign edited; absent for a new one.
	readonly id?: string
	// Draft edited, replaced whole by every change.
	document: CampaignDraft
	// Revision the draft was read at; 0 for a new campaign.
	revision: number
	// Keys of the goal rows, in the order of the goals, so a row keeps its fields while another is removed.
	goalKeys: readonly string[]
	// Why the optics of a new campaign were not copied from the Equipment Setup's framing; absent when they were.
	readonly opticsNote?: string
}

// Draft of the Campaigns tool's editor, kept while the operator leaves the tool, until it is saved or canceled.
export interface CampaignEditor {
	editing?: CampaignEditing
}

// Editor of the Campaigns tool.
export const campaignEditor = proxy<CampaignEditor>({})

// Opens the editor on a draft, replacing the one it held.
export function editCampaign(document: CampaignDraft, revision: number, id?: string, opticsNote?: string, editor: CampaignEditor = campaignEditor) {
	editor.editing = { ...(id !== undefined && { id }), document, revision, goalKeys: document.goals.map(() => nanoid()), ...(opticsNote && { opticsNote }) }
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
