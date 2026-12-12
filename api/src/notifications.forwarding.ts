import type { AppDatabase } from './database'
import { errorResponse } from './http'
import type { NotificationEvent, NotificationRecord } from './notifications'
import { decryptSecret, type EncryptedSecret, encryptSecret, type MasterSecretKey, type SecretKeyStatus } from './secret'

// Forwarding of the notifications to the operator outside the application: one setting of the server instance sends
// every notification of level warning or error, and every one of Safety, to a webhook, an HTTP POST of a JSON body, so an
// unattended night wakes someone when Safety shuts the observatory down. The URL is a secret, since it usually carries
// the token of the receiving service, so the database keeps it only encrypted (secret.ts), bound to this setting, and no
// route ever returns it. A forward never blocks the notification it carries and is never retried; its failure is logged.

// Name of the environment variable that supplies the master key of the webhook URL, base64 of 32 bytes.
export const NOTIFICATION_SECRET_KEY_VARIABLE = 'NEBULOSA_NOTIFICATION_SECRET_KEY'

// Context the URL is encrypted with, so a ciphertext of another secret is never taken for it.
const URL_CONTEXT = 'notification-forwarding:url'

// Longest wait for the webhook to answer, in milliseconds.
const FORWARD_TIMEOUT = 10000

// Forwarding as GET /api/settings/notifications answers it, without the URL.
export interface NotificationForwardingSettings {
	// Whether notifications are forwarded.
	readonly enabled: boolean
	// Whether a URL is kept.
	readonly configured: boolean
	// Availability of the key that encrypts the URL.
	readonly keyStatus: SecretKeyStatus
	// Revision of the setting, increased by every save; 0 before the first.
	readonly revision: number
}

// Body of PUT /api/settings/notifications.
export interface NotificationForwardingSaveRequest {
	// Whether notifications are forwarded; refused without a URL kept or given.
	readonly enabled: boolean
	// New URL of the webhook, http or https; absent keeps the one kept, empty forgets it.
	readonly url?: string
	// Revision the request was edited from.
	readonly expectedRevision: number
}

// Body the webhook receives for each forwarded notification.
export interface ForwardedNotification {
	// Always nebulosa.notification, so a receiver can tell it apart.
	readonly type: 'nebulosa.notification'
	readonly level: NotificationRecord['level']
	readonly code: string
	readonly title: string
	readonly message: string
	// Instant it was created, Unix milliseconds (UTC).
	readonly createdAt: number
	// Service that reported it.
	readonly source: string
}

// Stable code of a refused change: conflict when another tab saved since, invalidUrl for a URL that is not http or https,
// noUrl to enable it without a URL, keyUnavailable when the URL cannot be encrypted or decrypted.
export type NotificationForwardingErrorCode = 'conflict' | 'invalidUrl' | 'noUrl' | 'keyUnavailable'

// Row of notification_forwarding.
interface ForwardingRow {
	readonly enabled: number
	readonly url_ciphertext: Uint8Array<ArrayBuffer> | null
	readonly url_nonce: Uint8Array<ArrayBuffer> | null
	readonly key_id: string | null
	readonly revision: number
}

// URL kept, decrypted, or why there is none to send to: noUrl when none is kept, keyUnavailable when it cannot be decrypted.
type DecryptedUrl = { readonly url: string } | { readonly problem: 'noUrl' | 'keyUnavailable' }

// Sends a forwarded notification; fetch in the server, a fake in tests.
export type ForwardingFetch = (url: string, init: RequestInit) => Promise<Response>

// Forwarding of the notifications of the server instance, read from and written to the operational database.
export class NotificationForwarder {
	// Decryption of the URL kept, started once and shared by every forward that needs it, so forwards created together leave
	// in the order of their notifications; kept in memory until the URL changes, and forgotten when it found no URL to send
	// to, so the next forward looks again.
	#url?: Promise<DecryptedUrl>

	// Creates the forwarder over database, with the master key of the URL and the way it sends.
	constructor(
		readonly database: AppDatabase,
		readonly key: MasterSecretKey,
		readonly send: ForwardingFetch = fetch,
	) {}

	// Returns the setting without its URL.
	async settings(): Promise<NotificationForwardingSettings> {
		const row = this.#row()
		const outcome = await this.key.resolve(false)
		return { enabled: row?.enabled === 1, configured: (row?.url_ciphertext ?? null) !== null, keyStatus: outcome.status, revision: row?.revision ?? 0 }
	}

	// Saves the setting; responds 200 with it, 409 conflict with the current one when expectedRevision is outdated, 422
	// invalidUrl, 422 noUrl, or 503 keyUnavailable.
	async save({ enabled, url, expectedRevision }: NotificationForwardingSaveRequest): Promise<Response> {
		const row = this.#row()
		if ((row?.revision ?? 0) !== expectedRevision) return errorResponse('The setting was changed by another tab', 409, 'conflict' satisfies NotificationForwardingErrorCode, { settings: await this.settings() })

		let encrypted: EncryptedSecret | null | undefined

		if (url !== undefined && url.trim() !== '') {
			if (!isWebhookUrl(url.trim())) return errorResponse('The URL must be an http or https address', 422, 'invalidUrl' satisfies NotificationForwardingErrorCode)
			const outcome = await this.key.resolve(true)
			if (outcome.status !== 'available') return errorResponse(outcome.message, 503, 'keyUnavailable' satisfies NotificationForwardingErrorCode)
			encrypted = await encryptSecret(outcome.key, URL_CONTEXT, url.trim())
		} else if (url !== undefined) {
			encrypted = null
		}

		const configured = encrypted === undefined ? (row?.url_ciphertext ?? null) !== null : encrypted !== null
		if (enabled && !configured) return errorResponse('Give the URL of the webhook first', 422, 'noUrl' satisfies NotificationForwardingErrorCode)

		this.database.write(() => {
			const { db } = this.database
			db.query('INSERT INTO notification_forwarding (id, enabled, url_ciphertext, url_nonce, key_id, revision, updated_at) VALUES (1, 0, NULL, NULL, NULL, 0, 0) ON CONFLICT (id) DO NOTHING').run()
			db.query('UPDATE notification_forwarding SET enabled = ?, revision = revision + 1, updated_at = ? WHERE id = 1').run(enabled ? 1 : 0, Date.now())
			if (encrypted !== undefined) db.query('UPDATE notification_forwarding SET url_ciphertext = ?, url_nonce = ?, key_id = ? WHERE id = 1').run(encrypted?.ciphertext ?? null, encrypted?.nonce ?? null, encrypted?.keyId ?? null)
		})

		if (encrypted !== undefined) this.#url = undefined
		return Response.json(await this.settings())
	}

	// Sends a test notification to the webhook kept; responds 204 once it answered with a success, 422 noUrl without one,
	// 503 keyUnavailable, or 502 with why it failed.
	async test(): Promise<Response> {
		const decrypted = await this.#decrypted()
		if ('problem' in decrypted) return decrypted.problem === 'noUrl' ? errorResponse('No webhook URL is kept', 422, 'noUrl' satisfies NotificationForwardingErrorCode) : errorResponse('The key of the webhook URL is not available', 503, 'keyUnavailable' satisfies NotificationForwardingErrorCode)

		try {
			const response = await this.#post(decrypted.url, { type: 'nebulosa.notification', level: 'info', code: 'notification.test', title: 'Test notification', message: 'Notifications of Nebulosa reach this webhook.', createdAt: Date.now(), source: 'notification' })
			return response.ok ? new Response(null, { status: 204 }) : errorResponse(`The webhook answered ${response.status}`, 502, 'unreachable')
		} catch (error) {
			return errorResponse(`The webhook cannot be reached: ${Error.isError(error) ? error.message : String(error)}`, 502, 'unreachable')
		}
	}

	// Observes the notification events: a notification created of level warning or error, or of Safety, is forwarded
	// while forwarding is enabled, in the order the notifications were created. Never throws, never waits.
	consume(event: NotificationEvent) {
		if (event.type !== 'notification:created') return
		const { level, code, title, message, createdAt, source } = event.notification
		if (level !== 'warning' && level !== 'error' && source.kind !== 'safety') return
		if (this.#row()?.enabled !== 1) return

		void this.#decrypted()
			.then((decrypted) => ('problem' in decrypted ? undefined : this.#post(decrypted.url, { type: 'nebulosa.notification', level, code, title, message, createdAt, source: source.kind })))
			.then((response) => {
				if (response && !response.ok) console.warn(`notifications: the webhook answered ${response.status}`)
			})
			.catch((error: unknown) => console.warn('notifications: a notification could not be forwarded', error))
	}

	// Returns the row of the setting, or undefined before the first save.
	#row() {
		return this.database.db.query<ForwardingRow, []>('SELECT enabled, url_ciphertext, url_nonce, key_id, revision FROM notification_forwarding WHERE id = 1').get() ?? undefined
	}

	// Returns the URL kept, decrypted once, or why there is none to send to.
	#decrypted(): Promise<DecryptedUrl> {
		if (this.#url) return this.#url
		const pending = this.#decrypt()
		this.#url = pending
		const forget = () => {
			if (this.#url === pending) this.#url = undefined
		}
		void pending.then((decrypted) => 'problem' in decrypted && forget(), forget)
		return pending
	}

	// Decrypts the URL kept, or tells why there is none to send to.
	async #decrypt(): Promise<DecryptedUrl> {
		const row = this.#row()
		if (!row?.url_ciphertext || !row.url_nonce || !row.key_id) return { problem: 'noUrl' }
		const outcome = await this.key.resolve(false)
		if (outcome.status !== 'available') return { problem: 'keyUnavailable' }

		try {
			return { url: await decryptSecret(outcome.key, URL_CONTEXT, { ciphertext: row.url_ciphertext, nonce: row.url_nonce, keyId: row.key_id }) }
		} catch {
			return { problem: 'keyUnavailable' }
		}
	}

	// Posts a forwarded notification as JSON, bounded by FORWARD_TIMEOUT.
	#post(url: string, body: ForwardedNotification) {
		return this.send(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(FORWARD_TIMEOUT) })
	}
}

// Whether a text is an http or https URL.
function isWebhookUrl(text: string) {
	return URL.canParse(text) && ['http:', 'https:'].includes(new URL(text).protocol)
}

// Routes of the forwarding of the notifications.
export function createNotificationForwardingRoutes(forwarder: NotificationForwarder) {
	return {
		'/api/settings/notifications': {
			// The setting, never its URL (NotificationForwardingSettings).
			GET: async () => Response.json(await forwarder.settings()),
			// Saves the setting (NotificationForwardingSaveRequest).
			PUT: async (req) => await forwarder.save((await req.json()) as NotificationForwardingSaveRequest),
		},
		'/api/settings/notifications/test': {
			// Sends a test notification to the webhook kept.
			POST: async () => await forwarder.test(),
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
