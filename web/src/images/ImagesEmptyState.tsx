import { useProfileConnections } from '../connection/useProfileConnections'
import { useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
import { navigate, routeState } from '../shell/route'
import { EmptyState } from '../shell/WorkspaceLayout'
import { firstLightSteps } from '../tonight/firstlight'
import { Button } from '../ui/Button'

// Empty states of the shared viewer: of the Files tab of Darkroom while no image is open, the invitation to open one;
// of Capture while no camera has a tab, where its cameras are connected, and, while the active profile lacks something
// before its first frame (firstlight.ts), the way to Tonight, which lists what it lacks. Nothing here connects or
// assigns anything.

export interface FilesEmptyStateProps {
	// Opens the server file browser to choose an image.
	readonly onOpenImage: () => void
}

// Empty state of the Files tab of Darkroom without an open image.
export function FilesEmptyState({ onOpenImage }: FilesEmptyStateProps) {
	return (
		<EmptyState
			title="No image open"
			description="Open a FITS or XISF image from the server. A frame shown in Capture opens here with Open in Darkroom."
			action={
				<Button variant="secondary" onClick={onOpenImage}>
					Open Image
				</Button>
			}
		/>
	)
}

// Empty state of Capture without a camera tab: no camera of the watched connection is connected.
export function CaptureEmptyState() {
	const site = useActiveSite()
	const { status } = useProfileConnections()
	const camera = useRoleDevice('MAIN_CAMERA')
	const runtime = useWatchedDevices()
	const lacking = firstLightSteps({ site: site !== undefined, connection: status, camera: camera.status, cameraConnected: runtime.devices.some((device) => device.type === 'camera' && device.connected) }) !== undefined

	return (
		<EmptyState
			title="No camera connected"
			description={lacking ? 'Each connected camera has a tab here, with its frames and its operations. This profile still lacks something before its first frame: Tonight lists what.' : 'Each connected camera has a tab here, with its frames and its operations. Connect a camera in Equipment.'}
			action={
				<div className="flex flex-wrap justify-center gap-2">
					<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'equipment' })}>
						Open Equipment
					</Button>
					{lacking && (
						<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'tonight' })}>
							Open Tonight
						</Button>
					)}
				</div>
			}
		/>
	)
}
