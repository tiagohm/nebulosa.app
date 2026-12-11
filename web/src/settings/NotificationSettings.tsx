import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../format'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { TextInput } from '../ui/TextInput'
import { loadNotificationForwarding, notificationForwardingState, saveNotificationForwarding, testNotificationForwarding } from './notificationforwarding'

// Notifications section of the Settings page, a setting of the server instance: forwarding of the notifications of level
// warning or error, and of every one of Safety, to a webhook, so an unattended night wakes someone when Safety shuts the
// observatory down. The URL is written, never read back: the server keeps it encrypted.
export function NotificationSettings() {
	const { settings, pending, error, tested } = useSnapshot(notificationForwardingState)
	// URL typed, sent with the next save; empty keeps the URL kept.
	const [url, setUrl] = useState('')

	useEffect(() => {
		void loadNotificationForwarding(notificationForwardingState)
	}, [])

	// Saves whether notifications are forwarded, with the URL typed when there is one.
	async function save(enabled: boolean) {
		if (await saveNotificationForwarding(notificationForwardingState, enabled, url.trim() === '' ? undefined : url.trim())) setUrl('')
	}

	const configured = settings?.configured === true
	const keyProblem = settings && settings.keyStatus === 'invalid' ? 'The key that encrypts the URL is not valid; check NEBULOSA_NOTIFICATION_SECRET_KEY.' : undefined

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
			<section className="flex max-w-md flex-col gap-3">
				<SectionHeading>Webhook</SectionHeading>
				<Notice>Nebulosa posts each notification of level warning or error, and every one of Safety, to this address as JSON. Use the webhook of a messaging or alerting service that wakes you.</Notice>
				<Checkbox label="Forward notifications" checked={settings?.enabled === true} disabled={!settings || !!pending || (!configured && url.trim() === '')} title={!configured && url.trim() === '' ? 'Give the URL of the webhook first' : undefined} onChange={(enabled) => void save(enabled)} />
				<TextInput label="Webhook URL" type="url" placeholder={configured ? 'A URL is kept; type another to replace it' : 'https://'} value={url} disabled={!settings || !!pending} onChange={(e) => setUrl(e.target.value)} />
				<div className="flex flex-wrap items-center gap-2">
					<Button disabled={!settings || !!pending || url.trim() === ''} onClick={() => void save(settings?.enabled === true)}>
						{pending === 'save' ? 'Saving…' : 'Save URL'}
					</Button>
					<Button variant="secondary" disabled={!configured || !!pending} title={configured ? undefined : 'No URL is kept'} onClick={() => void testNotificationForwarding(notificationForwardingState)}>
						{pending === 'test' ? 'Sending…' : 'Send a test'}
					</Button>
					<Button variant="secondary" disabled={!configured || !!pending} onClick={() => void saveNotificationForwarding(notificationForwardingState, false, '')}>
						Forget URL
					</Button>
				</div>
				{keyProblem && <Notice error>{keyProblem}</Notice>}
				{error && <Notice error>{formatSentence(error)}</Notice>}
				{tested && <Notice>The webhook received the test notification.</Notice>}
			</section>
		</div>
	)
}
