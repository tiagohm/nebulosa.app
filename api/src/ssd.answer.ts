import { HorizonsUnavailableError } from 'nebulosa/src/adapters/ephemeris/horizons'
import { SmallBodyResponseError } from 'nebulosa/src/adapters/orbits/sbd'
import { errorResponse } from './http'
import { SbdbUnavailableError } from './sky/minorbodies'
import { SsdBusyError, SsdThrottledError, SsdTimeoutError } from './ssd'

// How the read-only JPL tools (Close Approaches, Minor Bodies) answer a failure of the JPL Solar System Dynamics APIs: one
// stable code per kind of failure, shared by the tools, so their views word the same failure the same way. A failure that
// is not one of JPL, such as the abort of a request, is rethrown.

// Stable codes of a failure of JPL.
export type SsdErrorCode = 'serviceUnavailable' | 'rateLimited' | 'rejected' | 'upstreamSchemaChanged' | 'invalidResponse' | 'offline'

// Something not read before while the ephemeris sources are offline, which forbids asking JPL.
export class SsdOfflineError extends Error {
	// Creates the error.
	constructor() {
		super('The ephemeris sources are offline, and this was not read from JPL before')
		this.name = 'SsdOfflineError'
	}
}

// An SSD API answered with an error status other than a throttling one.
export class SsdAnswerError extends Error {
	// Creates the error with the status of the answer.
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message)
		this.name = 'SsdAnswerError'
	}
}

// Throws SsdAnswerError for an answer of an SSD API that is not ok, with the message JPL gave or one naming `service` and
// the status; returns an ok answer unread.
export async function ensureSsdAnswer(response: Response, service: string) {
	if (response.ok) return response
	const { message } = (await response.json().catch(() => ({}))) as { readonly message?: string }
	throw new SsdAnswerError(response.status, message ?? `${service} answered ${response.status}`)
}

// Answers a failure of JPL with a stable code, or rethrows what is not one, such as the abort of the request.
export function ssdFailure(error: unknown): Response {
	if (error instanceof SsdOfflineError) return errorResponse(error.message, 503, 'offline' satisfies SsdErrorCode)
	const cause = error instanceof SbdbUnavailableError ? error.cause : error
	if (cause instanceof SsdThrottledError) return errorResponse(cause.message, 503, 'rateLimited' satisfies SsdErrorCode, { retryAfter: cause.retryAfter })
	if (error instanceof SbdbUnavailableError || error instanceof SsdBusyError || error instanceof SsdTimeoutError || error instanceof HorizonsUnavailableError) return errorResponse(error.message, 503, 'serviceUnavailable' satisfies SsdErrorCode)
	if (error instanceof SsdAnswerError) return error.status === 400 ? errorResponse(error.message, 502, 'rejected' satisfies SsdErrorCode) : errorResponse(error.message, 503, 'serviceUnavailable' satisfies SsdErrorCode)
	if (error instanceof SmallBodyResponseError)
		return error.kind === 'unsupportedVersion' ? errorResponse(`JPL changed its format: ${error.message}`, 502, 'upstreamSchemaChanged' satisfies SsdErrorCode, { version: error.version }) : errorResponse(`JPL answered an unreadable table: ${error.message}`, 502, 'invalidResponse' satisfies SsdErrorCode)
	if (error instanceof SyntaxError) return errorResponse('JPL answered something other than JSON', 502, 'invalidResponse' satisfies SsdErrorCode)
	if (error instanceof TypeError) return errorResponse('JPL cannot be reached', 503, 'serviceUnavailable' satisfies SsdErrorCode)
	throw error
}

// Runs a query of a route, answering a failure of JPL with its code; `own` answers the failures of the tool itself first.
// The abort of a request that left is not answered.
export async function answerSsd(req: Request, query: () => Promise<unknown>, own?: (error: unknown) => Response | undefined) {
	try {
		return Response.json(await query())
	} catch (error) {
		if (req.signal.aborted) throw error
		return own?.(error) ?? ssdFailure(error)
	}
}
