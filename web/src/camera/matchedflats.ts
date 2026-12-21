import type { CaptureSnoop, FlatWizardFilter, MatchedFlatsConfigurationRequest, MatchedFlatsPlan, MatchedFlatsPlanConfiguration, MatchedFlatsPlanFilter, MatchedFlatsRequest, MatchedFlatsSessionSummary, OperationDevice, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { filterSlotName } from '../equipment/filterslots'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import { wallTimeAsUtc, wallTimeToInstant, zonedWallTime } from '../location/zone'
import { DEFAULT_FLAT_WIZARD_FILTER, type FlatWizardSettings } from '../profile/schema'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey } from './capture'
import type { FlatWizardEquipment } from './flatwizard'
import { acceptSession, type CameraSessionSource, refreshSessions } from './sessions'

// Mirror of the runs of flats matched to the lights, the plans this tab asked for, and the requests it sends: the
// configurations the saved lights of a camera used since a time, which flats to take for them, and the run the server does,
// turning the rotator back to the angle of each configuration and taking its flats with the Flat Wizard, unattended. The runs
// are the server's: fed by GET /api/matched-flats and the matchedFlats:updated events.

// Runs, plans, and requests of the tab.
export interface MatchedFlatsMirror {
	// Latest run of each camera, by cameraKey.
	sessions: Record<string, MatchedFlatsSessionSummary>
	// Latest plan of each camera, by cameraKey.
	plans: Record<string, MatchedFlatsPlan>
	// Request in flight of each camera, by cameraKey.
	pending: Record<string, true>
	// Why the last request of a camera failed, by cameraKey.
	errors: Record<string, string>
}

// Matched flats of the tab, shared by every view.
export const matchedFlatsState = proxy<MatchedFlatsMirror>({ sessions: {}, plans: {}, pending: {}, errors: {} })

// Where the runs are read, and the refreshes of their snapshot.
const MATCHED_FLATS_SESSIONS: CameraSessionSource = { url: '/api/matched-flats', refreshes: new SnapshotRefreshes() }

// Latest plan request of each camera, by cameraKey; the response of an earlier one is dropped.
const planGenerations = new Map<string, number>()

// Words of each state of a configuration of a run.
export const MATCHED_FLATS_CONFIGURATION_LABELS: Readonly<Record<MatchedFlatsSessionSummary['configurations'][number]['state'], string>> = { pending: 'Pending', turning: 'Turning the rotator', taking: 'Taking flats', completed: 'Completed', failed: 'Failed', skipped: 'Skipped', cancelled: 'Stopped' }

// Returns whether a run is still going.
export function matchedFlatsRunning(session: Pick<MatchedFlatsSessionSummary, 'endedAt'> | undefined) {
	return session !== undefined && session.endedAt === undefined
}

// Milliseconds in one day.
const DAY_MS = 86_400_000

// Returns the start of the night of a site at now (Unix milliseconds): the latest noon at or before now on the clocks of
// timeZone, the IANA zone of the site, whatever the zone of the browser. A noon the clocks skip is taken as the instant
// the time since the wall-clock noon before now is subtracted from now.
export function nightStart(now: number, timeZone: string) {
	const wall = zonedWallTime(now, timeZone)
	const day = zonedWallTime(wallTimeAsUtc({ ...wall, hour: 12, minute: 0, second: 0 }) - (wall.hour < 12 ? DAY_MS : 0), 'UTC')
	const instant = wallTimeToInstant({ ...day, hour: 12, minute: 0, second: 0 }, timeZone)
	if (instant.kind === 'exact') return instant.time
	if (instant.kind === 'ambiguous') return instant.earlier
	return Math.floor(now / 1000) * 1000 - (wallTimeAsUtc(wall) - wallTimeAsUtc({ ...day, hour: 12, minute: 0, second: 0 }))
}

// Key of a filter of a configuration, for the selection of the form: its name, or an empty one for the filter in place.
export function filterKey(name: string | undefined) {
	return name ?? ''
}

// Returns the words of the master flats the library matches to a filter of a plan, to follow its lights: one at the
// rotator angle of its lights, else one that records no angle and may have been taken at another, else nothing.
export function masterFlatText({ masters, unknownAngleMasters }: Pick<MatchedFlatsPlanFilter, 'masters' | 'unknownAngleMasters'>) {
	if (masters === undefined) return ''
	if (masters > 0) return ' · has a master flat'
	return unknownAngleMasters ? ' · has a master flat of unknown angle' : ''
}

// Returns the filters of a plan selected by default: those without a flat master the library matches (at the rotator angle
// of their lights), or whose masters are unknown.
export function defaultSelection(plan: Pick<MatchedFlatsPlan, 'configurations'>): Record<string, Record<string, boolean>> {
	return Object.fromEntries(plan.configurations.map((configuration) => [configuration.key, Object.fromEntries(configuration.filters.map((filter) => [filterKey(filter.name), !filter.masters]))]))
}

// Returns the name the lights recorded for a filter of the Flat Wizard form: the name the wheel reports for its slot, or
// "Slot n" from 1 for a blank one, as the server names it; without a wheel, the name typed in the form.
function lightFilterName(names: readonly string[] | undefined, { slot, name }: Pick<FlatWizardFilter, 'slot' | 'name'>) {
	return names ? filterSlotName({ names }, slot) : name?.trim()
}

// Returns whether a run of a plan needs a filter wheel: a selected configuration goes through more than one filter.
export function matchedFlatsNeedWheel(request: Pick<MatchedFlatsRequest, 'configurations'>) {
	return request.configurations.some((configuration) => configuration.filters.length > 1)
}

// Builds the start request of a run: the selected filters of each configuration of the plan, each with the Flat Wizard
// settings of the form filter the lights named alike (lightFilterName), or the first form filter for lights taken without
// a wheel, else the default ones; a configuration with nothing selected is left out. The equipment is the setup's, the
// rotator included.
export function matchedFlatsRequest(
	plan: Pick<MatchedFlatsPlan, 'configurations'>,
	selection: Readonly<Record<string, Readonly<Record<string, boolean>>>>,
	settings: Readonly<FlatWizardSettings>,
	wheelNames: readonly string[] | undefined,
	{ wheel, panel, cover, focus, focalLength }: FlatWizardEquipment,
	rotator: OperationDevice | undefined,
	snoop: CaptureSnoop,
): Omit<MatchedFlatsRequest, 'token'> | undefined {
	if (!panel) return undefined
	const configurations: MatchedFlatsConfigurationRequest[] = []

	for (const configuration of plan.configurations) {
		const filters = configuration.filters
			.filter((filter) => selection[configuration.key]?.[filterKey(filter.name)] === true)
			.map(({ name }) => {
				const form = name === undefined ? settings.filters[0] : settings.filters.find((entry) => lightFilterName(wheelNames, entry) === name)
				const { slot: _, name: __, ...values } = form ?? { ...DEFAULT_FLAT_WIZARD_FILTER, name: undefined }
				return Object.assign(values, name !== undefined ? { name } : {})
			})

		if (filters.length === 0) continue
		const { key, binX, binY, gain, offset, readoutMode } = configuration
		configurations.push({ key, binX, binY, gain, offset, readoutMode, ...(configuration.rotator && { rotatorAngle: configuration.rotator.angle }), filters })
	}

	if (configurations.length === 0) return undefined
	const { settleTime, directory, effectiveClip, maximumTrials, maximumRejections, generateMasters, useTrained } = settings

	return {
		configurations,
		wizard: { settleTime, maximumTrials, maximumRejections, ...(directory && { directory }), ...(effectiveClip !== undefined && { effectiveClip }), ...(generateMasters && { generateMasters }), ...(useTrained === false && { useTrained }) },
		panel,
		...(wheel && { wheel }),
		...(wheel && focus && { focus }),
		...(focalLength !== undefined && { focalLength }),
		...(cover && { cover }),
		...(rotator && { rotator }),
		snoop,
	}
}

// Returns the words of a configuration of a plan: binning, gain, offset, readout mode, and the rotator angle.
export function configurationText(configuration: Pick<MatchedFlatsPlanConfiguration, 'binX' | 'binY' | 'gain' | 'offset' | 'readoutMode' | 'rotator'>) {
	const { binX, binY, gain, offset, readoutMode, rotator } = configuration
	return [`${binX}×${binY}`, `gain ${gain}`, `offset ${offset}`, ...(readoutMode ? [readoutMode] : []), ...(rotator ? [`rotator ${rotator.angle.toFixed(1)}°`] : [])].join(' · ')
}

// Replaces the runs with the server's snapshot (refreshSessions), so a run the server no longer keeps, as after a restart,
// is forgotten; called on every socket (re)open.
export function refreshMatchedFlats(state: MatchedFlatsMirror, request: ApiFetch = browserFetch) {
	return refreshSessions<MatchedFlatsSessionSummary>(state, MATCHED_FLATS_SESSIONS, request, () => undefined)
}

// Applies a run event (acceptSession), never replacing a later run of its camera or a later revision; any other event is
// ignored.
export function handleMatchedFlatsEvent(state: MatchedFlatsMirror, event: ServerEvent) {
	if (event.type === 'matchedFlats:updated') acceptSession(state, MATCHED_FLATS_SESSIONS.refreshes, event.session)
}

// Fetches the configurations of the saved lights of a camera since a time, Unix milliseconds.
export async function loadMatchedFlatsPlan(state: MatchedFlatsMirror, connectionId: string, deviceId: string, since: number, request: ApiFetch = browserFetch) {
	const key = cameraKey(connectionId, deviceId)
	const generation = (planGenerations.get(key) ?? 0) + 1
	planGenerations.set(key, generation)
	const latest = () => planGenerations.get(key) === generation

	try {
		const response = await request(`${deviceUrl(connectionId, 'camera', deviceId, 'matched-flats')}/plan?since=${Math.floor(since)}`)

		if (!response.ok) {
			if (latest()) state.errors[key] = await responseError(response, 'The lights could not be read.')
			return
		}

		const plan = (await response.json()) as MatchedFlatsPlan
		if (!latest()) return
		state.plans[key] = plan
		delete state.errors[key]
	} catch {
		if (latest()) state.errors[key] = 'The server is unreachable.'
	}
}

// Starts a run with a camera; progress arrives as events. Returns whether it started.
export async function startMatchedFlats(state: MatchedFlatsMirror, connectionId: string, deviceId: string, body: Omit<MatchedFlatsRequest, 'token'>, request: ApiFetch = browserFetch) {
	return await send(state, cameraKey(connectionId, deviceId), deviceUrl(connectionId, 'camera', deviceId, 'matched-flats'), { ...body, token: nanoid() } satisfies MatchedFlatsRequest, 'The flats for the lights could not start.', request)
}

// Stops a run; the flats already saved stay.
export async function stopMatchedFlats(state: MatchedFlatsMirror, session: Pick<MatchedFlatsSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return await send(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/matched-flats/${encodeURIComponent(session.sessionId)}/stop`, undefined, 'The flats for the lights could not stop.', request)
}

// Sends a request of a camera, keeping it pending meanwhile and its failure in errors.
async function send(state: MatchedFlatsMirror, key: string, url: string, body: object | undefined, failure: string, request: ApiFetch) {
	if (state.pending[key]) return false
	state.pending[key] = true
	delete state.errors[key]

	try {
		const response = await request(url, body ? jsonInit('POST', body) : { method: 'POST' })
		if (response.ok) return true
		state.errors[key] = await responseError(response, failure)
		return false
	} catch {
		state.errors[key] = 'The server is unreachable.'
		return false
	} finally {
		delete state.pending[key]
	}
}
