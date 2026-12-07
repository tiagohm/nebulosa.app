import type { ManagedDeviceType } from 'api'

// Helpers shared by the stores that call the API over HTTP: the routes of the devices, JSON request bodies, JSON
// responses, the error messages of failed responses, and the abort of a superseded request.

// URL segment of the routes of each device type.
export const DEVICE_PATHS: Readonly<Record<ManagedDeviceType, string>> = {
	camera: 'cameras',
	mount: 'mounts',
	focuser: 'focusers',
	wheel: 'wheels',
	rotator: 'rotators',
	guideOutput: 'guide-outputs',
	dome: 'domes',
	cover: 'covers',
	flatPanel: 'flat-panels',
	dewHeater: 'dew-heaters',
	weather: 'weather',
	safetyMonitor: 'safety-monitors',
}

// Returns the URL of a device of an open connection, or of one of its routes when action names it, such as "move"
// or "capture/stop".
export function deviceUrl(connectionId: string, type: ManagedDeviceType, deviceId: string, action?: string) {
	const url = `/api/connections/${encodeURIComponent(connectionId)}/${DEVICE_PATHS[type]}/${encodeURIComponent(deviceId)}`
	return action ? `${url}/${action}` : url
}

// Returns the init of a request sending body as JSON with a method; an undefined body sends none. signal aborts it.
export function jsonInit(method: 'POST' | 'PUT' | 'PATCH', body?: unknown, signal?: AbortSignal): RequestInit {
	return { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal }
}

// Error of a failed API response as the API sends it (ApiError): its message, its stable code, and the other fields
// some routes add, such as `retryAfter`.
export interface ApiErrorBody {
	// Message of the error, or the fallback when the body has none.
	readonly message: string
	// Stable code of the error; absent when the body names none.
	readonly code?: string
	// Every field of the body, the message and code included; empty when it is not JSON.
	readonly details: Readonly<Record<string, unknown>>
}

// Reads the error of a failed API response, which the API sends as { error, code } (ApiError), its message falling back
// to fallback when given, or to the response's status line.
export async function responseErrorBody(response: Response, fallback?: string): Promise<ApiErrorBody> {
	const message = fallback ?? `${response.status} ${response.statusText}`.trim()

	try {
		const body = (await response.json()) as unknown
		if (typeof body !== 'object' || body === null) return { message, details: {} }
		const details = body as Readonly<Record<string, unknown>>
		return { message: typeof details.error === 'string' ? details.error : message, code: typeof details.code === 'string' ? details.code : undefined, details }
	} catch {
		return { message, details: {} }
	}
}

// Reads the error message of a failed API response, which the API sends as { error, code } (ApiError), falling
// back to fallback when given, or to the response's status line.
export async function responseError(response: Response, fallback?: string): Promise<string> {
	return (await responseErrorBody(response, fallback)).message
}

// Whether a failure is the abort of a request, such as one a newer request of the same view superseded.
export function aborted(error: unknown): boolean {
	return error instanceof DOMException && error.name === 'AbortError'
}

// Failed API response: the API's error message, with the response's status and, when the API sent them, its code and the
// other fields of its error.
export class ApiResponseError extends Error {
	// Creates the error of a response answered with a status (such as 404), its code, and the fields of its error body.
	constructor(
		message: string,
		readonly status: number,
		readonly code?: string,
		readonly details: Readonly<Record<string, unknown>> = {},
	) {
		super(message)
	}
}

// Fetch of the API that stores, sessions, and io objects take, replaced by a fake in tests: a URL of the API, as a string,
// and the init of the request.
export type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>

// The browser's fetch as an ApiFetch, the one default of every store and io object. It calls the global fetch on its
// own, so it can be kept as a property and called as a method (`io.fetch(url)`): the bare fetch called through an object
// throws "Illegal invocation".
export const browserFetch: ApiFetch = (input, init) => globalThis.fetch(input, init)

// Fetches JSON from the API through io's fetch, rejecting with an ApiResponseError carrying the API's error message,
// code, and fields, and the status on failure.
export async function fetchJson<T>(io: { readonly fetch: ApiFetch }, input: string, init?: RequestInit): Promise<T> {
	const response = await io.fetch(input, init)

	if (!response.ok) {
		const { message, code, details } = await responseErrorBody(response)
		throw new ApiResponseError(message, response.status, code, details)
	}

	return (await response.json()) as T
}

// Fetches JSON from the API, or undefined when the request failed or was answered with an error, for a refresh that
// keeps what it showed rather than reporting a failure.
export async function tryFetchJson<T>(input: string, request: ApiFetch = browserFetch): Promise<T | undefined> {
	try {
		const response = await request(input)
		return response.ok ? ((await response.json()) as T) : undefined
	} catch {
		return undefined
	}
}
