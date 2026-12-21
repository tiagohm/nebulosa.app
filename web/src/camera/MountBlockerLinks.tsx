import type { DeviceSummary, MountState } from 'api'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { mountReportsNoSite } from '../equipment-control/mountSite'
import { SendSiteButton } from '../equipment-control/SendSiteButton'
import { formatSentence } from '../format'
import { navigate, routeState } from '../shell/route'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'

// What an operation panel offers under its not-ready notice while the mount of the setup itself blocks the start (no
// site, parked, not tracking), rather than the Equipment Setup: the send of the active site, in the panel, when the mount
// reports none, with why the send failed when it did, and the way to the mount in Equipment, where the rest is fixed.

export interface MountBlockerLinksProps {
	// Mount that blocks the start.
	readonly mount: DeviceSummary
	// State the mount reports; absent while unknown.
	readonly state?: Pick<MountState, 'site'>
}

// The send of the active site to a mount that reports none, and the way to the mount in Equipment. While the mount still
// reports no site, the failure of its latest command, which the send is when it was just pressed, is said under them,
// since the panel shows no other state of the mount.
export function MountBlockerLinks({ mount, state }: MountBlockerLinksProps) {
	const { errors } = useSnapshot(controlRuntime)
	const noSite = state !== undefined && mountReportsNoSite(state)
	const error = noSite ? errors[mount.id] : undefined

	return (
		<>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
				{noSite && <SendSiteButton device={mount} />}
				<LinkButton className="text-xs" onClick={() => navigate(routeState, { workspace: 'equipment', device: mount.id })}>
					Open {mount.name} in Equipment
				</LinkButton>
			</div>
			{error && <Notice error>{formatSentence(error)}</Notice>}
		</>
	)
}
