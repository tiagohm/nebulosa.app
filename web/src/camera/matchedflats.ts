import type { CaptureSnoop, MatchedFlatsConfigurationRequest, MatchedFlatsPlan, MatchedFlatsPlanConfiguration, MatchedFlatsPlanFilter, MatchedFlatsRequest, MatchedFlatsSessionSummary, MatchedFlatsSnapshot, OperationDevice, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import { DEFAULT_FLAT_WIZARD_FILTER, type FlatWizardSettings } from '../profile/schema'
import { cameraKey } from './capture'
import { type FlatWizardEquipment, flatWizardFilterName } from './flatwizard'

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

// Words of each state of a configuration of a run.
export const MATCHED_FLATS_CONFIGURATION_LABELS: Readonly<Record<MatchedFlatsSessionSummary['configurations'][number]['state'], string>> = { pending: 'Pending', turning: 'Turning the rotator', taking: 'Taking flats', completed: 'Completed', failed: 'Failed', skipped: 'Skipped', cancelled: 'Stopped' }

// Returns whether a run is still going.
export function matchedFlatsRunning(session: Pick<MatchedFlatsSessionSummary, 'endedAt'> | undefined) {
	return session !== undefined && session.endedAt === undefined
}

// Returns the start of the current night, Unix milliseconds: the latest local noon at or before now.
export function nightStart(now: number = Date.now()) {
	const noon = new Date(now)
	noon.setHours(12, 0, 0, 0)
	if (noon.getTime() > now) noon.setDate(noon.getDate() - 1)
	return noon.getTime()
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

// Builds the start request of a run: the selected filters of each configuration of the plan, each with the Flat Wizard
// settings of the form filter of the same name (as the wheel names its slot, or as typed without a wheel), else the default
// ones; a configuration with nothing selected is left out. The equipment is the setup's, the rotator included.
export function matchedFlatsRequest(
	plan: Pick<MatchedFlatsPlan, 'configurations'>,
	selection: Readonly<Record<string, Readonly<Record<string, boolean>>>>,
	settings: Readonly<FlatWizardSettings>,
	wheelNames: readonly string[] | undefined,
	{ wheel, panel, cover, focus }: FlatWizardEquipment,
	rotator: OperationDevice | undefined,
	snoop: CaptureSnoop,
): Omit<MatchedFlatsRequest, 'token'> | undefined {
	if (!panel) return undefined
	const configurations: MatchedFlatsConfigurationRequest[] = []

	for (const configuration of plan.configurations) {
		const filters = configuration.filters
			.filter((filter) => selection[configuration.key]?.[filterKey(filter.name)] === true)
			.map(({ name }) => {
				const form = settings.filters.find((entry) => flatWizardFilterName(wheelNames, entry.slot, entry.name) === name)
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

// Fetches the runs of every camera again; called on every socket (re)open.
export async function refreshMatchedFlats(state: MatchedFlatsMirror, request: ApiFetch = browserFetch) {
	try {
		const response = await request('/api/matched-flats')
		if (!response.ok) return
		const { sessions } = (await response.json()) as MatchedFlatsSnapshot
		for (const session of sessions) accept(state, session)
	} catch {
		// The server is unreachable; the next socket open refreshes the runs.
	}
}

// Applies a run event; any other event is ignored.
export function handleMatchedFlatsEvent(state: MatchedFlatsMirror, event: ServerEvent) {
	if (event.type === 'matchedFlats:updated') accept(state, event.session)
}

// Keeps a run as the latest of its camera unless an older revision of the same run.
function accept(state: MatchedFlatsMirror, session: MatchedFlatsSessionSummary) {
	const key = cameraKey(session.camera.connectionId, session.camera.deviceId)
	const current = state.sessions[key]
	if (current?.sessionId === session.sessionId && current.revision > session.revision) return
	state.sessions[key] = session
}

// Fetches the configurations of the saved lights of a camera since a time, Unix milliseconds.
export async function loadMatchedFlatsPlan(state: MatchedFlatsMirror, connectionId: string, deviceId: string, since: number, request: ApiFetch = browserFetch) {
	const key = cameraKey(connectionId, deviceId)

	try {
		const response = await request(`${deviceUrl(connectionId, 'camera', deviceId, 'matched-flats')}/plan?since=${Math.floor(since)}`)

		if (!response.ok) {
			state.errors[key] = await responseError(response, 'The lights could not be read.')
			return
		}

		state.plans[key] = (await response.json()) as MatchedFlatsPlan
		delete state.errors[key]
	} catch {
		state.errors[key] = 'The server is unreachable.'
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
