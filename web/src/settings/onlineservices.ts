import type { OnlineServiceConfig, OnlineServiceHost, OnlineServiceState, OnlineServiceUrlKind, ServerEvent } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError } from '../http'
import type { StatusTone } from '../ui/StatusBadge'

// Online services the server queries (SIMBAD, VizieR, JPL Horizons, CelesTrak, the weather services, and the others of
// its registry), with their custom URL and how their hosts answered, as the server reports them. The server owns the
// settings: this store mirrors its snapshot and its onlineService:updated events, and sends saves. The edits of a tab
// stay in the page until saved.

// Mirror of the server's online services.
export interface OnlineServicesState {
	// Services, in the server's display order.
	services: OnlineServiceState[]
	// Whether the snapshot is being fetched.
	loading: boolean
	// Why the last snapshot could not be fetched.
	loadError?: string
}

// Outcome of a save: the new state of the service, a refusal because another client saved first (the store then holds
// the newer settings), or an error message.
export type OnlineServiceSaveResult = { readonly status: 'saved'; readonly service: OnlineServiceState } | { readonly status: 'conflict' } | { readonly status: 'error'; readonly error: string }

// State of a service as shown: asked at a custom URL or its built-in hosts, and whether they answer.
export type OnlineServiceDisplay = 'notAsked' | 'answering' | 'mirror' | 'failing'

// Label, tone, and meaning of each state of a service.
export const ONLINE_SERVICE_DISPLAYS: Readonly<Record<OnlineServiceDisplay, { readonly label: string; readonly tone: StatusTone; readonly hint: string }>> = {
	notAsked: { label: 'Not Asked', tone: 'muted', hint: 'The server has not asked this service since it started' },
	answering: { label: 'Answering', tone: 'success', hint: 'The first host of the service answered its latest request' },
	mirror: { label: 'On Mirror', tone: 'warning', hint: 'The first host of the service is failing, and a mirror answers instead' },
	failing: { label: 'Failing', tone: 'danger', hint: 'No host of the service answered its latest request' },
}

// Label of each kind of URL, for the field of a custom URL.
export const URL_KIND_HINTS: Readonly<Record<OnlineServiceUrlKind, string>> = {
	base: 'Base URL, ending with a slash: the server appends the path of each request to it.',
	endpoint: 'URL of the API endpoint: the server sends each request to it with its query.',
	file: 'URL of the file: the server downloads it as is.',
}

// Label of each status of a host.
export const HOST_STATUS_LABELS: Readonly<Record<OnlineServiceHost['status'], string>> = { ok: 'Answering', failed: 'Failing', unknown: 'Not asked' }

// Mirror of the server's online services, shared by every component of the tab.
export const onlineServicesState = proxy<OnlineServicesState>({ services: [], loading: false })

// Generation of the latest snapshot fetch; an older response is dropped.
let generation = 0

// Returns the state shown of a service from how its hosts answered: answering when its first host answers, on a mirror
// when only a later one does, failing when every host asked failed, and not asked before any request.
export function displayOf(service: Pick<OnlineServiceState, 'hosts'>): OnlineServiceDisplay {
	const asked = service.hosts.filter((e) => e.status !== 'unknown')
	if (asked.length === 0) return 'notAsked'
	if (asked.every((e) => e.status === 'failed')) return 'failing'
	return service.hosts.some((e) => e.status === 'failed') ? 'mirror' : 'answering'
}

// Whether two settings are the same; an absent URL equals a blank one.
export function sameConfig(a: OnlineServiceConfig, b: OnlineServiceConfig) {
	return (a.url ?? '').trim() === (b.url ?? '').trim()
}

// Stores the state of a service unless the store holds one of a later revision; the health of the same revision always
// comes newer, since the events arrive in order.
function upsert(state: OnlineServicesState, service: OnlineServiceState) {
	const index = state.services.findIndex((e) => e.id === service.id)
	if (index < 0) state.services.push(service)
	else if (service.revision >= state.services[index].revision) state.services[index] = service
}

// Fetches the online services. A response is dropped when another fetch started meanwhile, and a state of a later
// revision received from an event while it was in flight is kept.
export async function refreshOnlineServices(state: OnlineServicesState, request: ApiFetch = browserFetch) {
	const current = ++generation
	state.loading = true

	try {
		const response = await request('/api/settings/online-services')
		if (current !== generation) return

		if (!response.ok) {
			state.loadError = await responseError(response)
			return
		}

		const services = (await response.json()) as OnlineServiceState[]
		if (current !== generation) return

		state.services = services.map((service) => {
			const known = state.services.find((e) => e.id === service.id)
			return known && known.revision > service.revision ? known : service
		})
		state.loadError = undefined
	} catch {
		if (current === generation) state.loadError = 'Unable to reach the server'
	} finally {
		if (current === generation) state.loading = false
	}
}

// Applies a server event to the store; other events are ignored.
export function handleOnlineServiceEvent(state: OnlineServicesState, event: ServerEvent) {
	if (event.type === 'onlineService:updated') upsert(state, event.service)
}

// Saves the settings of a service, edited from revision; a blank URL restores its built-in hosts.
export async function saveOnlineService(state: OnlineServicesState, id: string, config: OnlineServiceConfig, revision: number, request: ApiFetch = browserFetch): Promise<OnlineServiceSaveResult> {
	try {
		const response = await request(`/api/settings/online-services/${encodeURIComponent(id)}`, jsonInit('PUT', { config, revision }))

		if (response.ok) {
			const service = (await response.json()) as OnlineServiceState
			upsert(state, service)
			return { status: 'saved', service }
		}

		if (response.status === 409) {
			const body = (await response.json()) as { error: string; code: string; service?: OnlineServiceState }
			if (body.code === 'conflict' && body.service) {
				upsert(state, body.service)
				return { status: 'conflict' }
			}
			return { status: 'error', error: body.error }
		}

		return { status: 'error', error: await responseError(response) }
	} catch {
		return { status: 'error', error: 'Unable to reach the server' }
	}
}
