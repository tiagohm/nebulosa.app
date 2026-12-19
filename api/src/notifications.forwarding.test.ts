import { expect, test } from 'bun:test'
import { AppDatabase } from './database'
import type { NotificationEvent, NotificationRecord } from './notifications'
import { type ForwardedNotification, NotificationForwarder } from './notifications.forwarding'
import { MasterSecretKey, type SecretStorage } from './secret'

// Credential storage in memory.
function memoryStorage(): SecretStorage {
	let value: string | null = null
	return { get: () => Promise.resolve(value), set: (next) => Promise.resolve(void (value = next)) }
}

// Forwarder over a database in memory, recording what it sends.
function setup() {
	const sent: { readonly url: string; readonly body: ForwardedNotification }[] = []
	const forwarder = new NotificationForwarder(AppDatabase.memory(), new MasterSecretKey('NEBULOSA_NOTIFICATION_SECRET_KEY', undefined, memoryStorage()), (url, init) => {
		sent.push({ url, body: JSON.parse(init.body as string) as ForwardedNotification })
		return Promise.resolve(new Response(null, { status: 200 }))
	})
	return { forwarder, sent }
}

function created(level: NotificationRecord['level'], kind: string): NotificationEvent {
	return { type: 'notification:created', notification: { id: 'n', sequence: 1, createdAt: 5, level, code: 'c', title: 'T', message: 'M', source: { kind }, read: false } }
}

test('the URL is kept encrypted and never returned, and enabling needs one', async () => {
	const { forwarder } = setup()
	expect(await forwarder.settings()).toEqual({ enabled: false, configured: false, keyStatus: 'unavailable', revision: 0 })
	expect((await forwarder.save({ enabled: true, expectedRevision: 0 })).status).toBe(422)
	expect((await forwarder.save({ enabled: true, url: 'ftp://x', expectedRevision: 0 })).status).toBe(422)

	const saved = await forwarder.save({ enabled: true, url: 'https://hooks.example/secret-token', expectedRevision: 0 })
	expect(saved.status).toBe(200)
	const body = await saved.text()
	expect(body).not.toContain('secret-token')
	expect(JSON.parse(body)).toEqual({ enabled: true, configured: true, keyStatus: 'available', revision: 1 })
	const row = forwarder.database.db.query<{ url_ciphertext: Uint8Array }, []>('SELECT url_ciphertext FROM notification_forwarding').get()!
	expect(Buffer.from(row.url_ciphertext).toString('latin1')).not.toContain('secret-token')

	// An outdated revision is refused.
	expect((await forwarder.save({ enabled: false, expectedRevision: 0 })).status).toBe(409)
})

test('warnings, errors, and every Safety notification are forwarded while enabled', async () => {
	const { forwarder, sent } = setup()
	await forwarder.save({ enabled: true, url: 'https://hooks.example/a', expectedRevision: 0 })

	forwarder.consume(created('info', 'capture'))
	forwarder.consume(created('warning', 'connection'))
	forwarder.consume(created('info', 'safety'))
	// Both forwards wait for the one decryption of the URL, then leave in the order of their notifications.
	while (sent.length < 2) await Bun.sleep(1)
	await Bun.sleep(20)
	expect(sent.map(({ url, body }) => [url, body.level, body.source])).toEqual([
		['https://hooks.example/a', 'warning', 'connection'],
		['https://hooks.example/a', 'info', 'safety'],
	])

	await forwarder.save({ enabled: false, expectedRevision: 1 })
	forwarder.consume(created('error', 'safety'))
	await Bun.sleep(20)
	expect(sent).toHaveLength(2)

	expect((await forwarder.test()).status).toBe(204)
	expect(sent.at(-1)?.body).toMatchObject({ code: 'notification.test' })
})
