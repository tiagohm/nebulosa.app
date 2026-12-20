import type { DeviceSummary, MountState } from 'api'
import { mountReportsNoSite } from '../equipment-control/mountSite'
import { SendSiteButton } from '../equipment-control/SendSiteButton'
import { navigate, routeState } from '../shell/route'
import { LinkButton } from '../ui/LinkButton'

// What an operation panel offers under its not-ready notice while the mount of the setup itself blocks the start (no
// site, parked, not tracking), rather than the Equipment Setup: the send of the active site, in the panel, when the mount
// reports none, and the way to the mount in Equipment, where the rest is fixed.

export interface MountBlockerLinksProps {
	// Mount that blocks the start.
	readonly mount: DeviceSummary
	// State the mount reports; absent while unknown.
	readonly state?: Pick<MountState, 'site'>
}

// The send of the active site to a mount that reports none, and the way to the mount in Equipment.
export function MountBlockerLinks({ mount, state }: MountBlockerLinksProps) {
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
			{state && mountReportsNoSite(state) && <SendSiteButton device={mount} />}
			<LinkButton className="text-xs" onClick={() => navigate(routeState, { workspace: 'equipment', device: mount.id })}>
				Open {mount.name} in Equipment
			</LinkButton>
		</div>
	)
}
