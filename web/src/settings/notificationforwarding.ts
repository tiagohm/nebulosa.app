import type { NotificationForwardingSaveRequest, NotificationForwardingSettings } from 'api'
import { proxy } from 'valtio'
import { type ApiFetch, browserFetch, jsonInit, responseError, responseErrorBody } from '../http'

// Forwarding of the notifications of the server instance to a webhook, as the server reports it: whether it forwards and
// whether a URL is kept, never the URL itself, which the server keeps encrypted. The server owns the setting; this store
// fetches it, sends saves and a test, and keeps the outcome of the last request.

// Mirror of the forwarding of the notifications.
export interface NotificationForwardingState {
	// Setting as the server last answered it; absent until fetched.
	settings?: NotificationForwardingSettings
	// Request in flight.
	pending?: 'load' | 'save' | 'test'
	// Why the last request failed; absent after a success.
	error?: string
	// Whether the last test reached the webhook.
	tested?: boolean
}

// Mirror of the forwarding, shared by every component of the tab.
export const notificationForwardingState = proxy<NotificationForwardingState>({})

// Fetches the setting.
export async function loadNotificationForwarding(state: NotificationForwardingState, request: ApiFetch = browserFetch) {
	state.pending = 'load'

	try {
		const response = await request('/api/settings/notifications')
		if (response.ok) state.settings = (await response.json()) as NotificationForwardingSettings
		else state.error = await responseError(response)
	} catch (error) {
		state.error = error instanceof Error ? error.message : 'Unable to reach the server'
	} finally {
		state.pending = undefined
	}
}

// Saves the setting: enabled, and a new URL when given (empty forgets it). A setting another tab saved meanwhile is
// refused and replaced by the server's. Resolves whether it was saved.
export async function saveNotificationForwarding(state: NotificationForwardingState, enabled: boolean, url: string | undefined, request: ApiFetch = browserFetch): Promise<boolean> {
	if (state.pending) return false
	state.pending = 'save'
	state.error = undefined
	state.tested = undefined
	const body: NotificationForwardingSaveRequest = { enabled, ...(url !== undefined && { url }), expectedRevision: state.settings?.revision ?? 0 }

	try {
		const response = await request('/api/settings/notifications', jsonInit('PUT', body))

		if (response.ok) {
			state.settings = (await response.json()) as NotificationForwardingSettings
			return true
		}

		const { message, code, details } = await responseErrorBody(response)
		if (code === 'conflict' && details.settings) state.settings = details.settings as NotificationForwardingSettings
		state.error = message
	} catch (error) {
		state.error = error instanceof Error ? error.message : 'Unable to reach the server'
	} finally {
		state.pending = undefined
	}

	return false
}

// Sends a test notification to the webhook kept.
export async function testNotificationForwarding(state: NotificationForwardingState, request: ApiFetch = browserFetch) {
	if (state.pending) return
	state.pending = 'test'
	state.error = undefined
	state.tested = undefined

	try {
		const response = await request('/api/settings/notifications/test', { method: 'POST' })
		if (response.ok) state.tested = true
		else state.error = await responseError(response)
	} catch (error) {
		state.error = error instanceof Error ? error.message : 'Unable to reach the server'
	} finally {
		state.pending = undefined
	}
}
