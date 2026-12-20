import type { DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { useActiveSite } from '../location/useLocation'
import { Button } from '../ui/Button'
import { ConfirmButton } from '../ui/ConfirmButton'
import { controlRuntime, sendCommand } from './control'
import { useBusyReason } from './useControl'

// Send of the active observing site to a mount, wherever the mount's site is what blocks: the controls of the mount in
// Equipment and the operation panels that need its site. A mount converts coordinates with its own site, so the send is
// always explicit: the button opens a confirmation that names the site and its coordinates, and nothing is sent by
// selecting a site. It is disabled, saying why, while the mount is busy or the profile has no observing site.

export interface SendSiteButtonProps {
	// Mount that receives the site, by its exact connection and device ids.
	readonly device: Pick<DeviceSummary, 'connectionId' | 'id'>
	// Label of the button; by default it names the site sent, such as "Send Itabirito to the mount".
	readonly children?: ReactNode
}

// Button that sends the active observing site to a mount once confirmed.
export function SendSiteButton({ device, children }: SendSiteButtonProps) {
	const observer = useActiveSite()
	const busy = useBusyReason(device)

	if (!observer) {
		return (
			<Button variant="secondary" disabled title="Select an observing site in the top bar">
				{children ?? 'Send site to the mount'}
			</Button>
		)
	}

	return (
		<ConfirmButton
			title={`Send ${observer.name} to the mount?`}
			message={`The mount will use latitude ${observer.latitude}°, longitude ${observer.longitude}°, and elevation ${observer.elevation} m of the active site for its own coordinate conversions. Selecting a site never sends it by itself.`}
			confirmLabel="Send"
			disabled={!!busy}
			tooltip={busy}
			onConfirm={() => void sendCommand(controlRuntime, { type: 'mount', deviceId: device.id, action: 'site', label: 'Send site', body: { site: { latitude: observer.latitude, longitude: observer.longitude, elevation: observer.elevation } } })}
		>
			{children ?? `Send ${observer.name} to the mount`}
		</ConfirmButton>
	)
}
