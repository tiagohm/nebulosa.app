import { useProfileConnections } from '../connection/useProfileConnections'
import { useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { useActiveSite } from '../location/useLocation'
import { navigate, routeState } from '../shell/route'
import { EmptyState } from '../shell/WorkspaceLayout'
import { firstLightSteps } from '../tonight/firstlight'
import { Button } from '../ui/Button'

// Empty state of the Images workspace while no image is open: the invitation to open an image, and, while the active
// profile lacks something before its first frame (firstlight.ts), the way to Tonight, which lists what it lacks. Nothing
// here connects or assigns anything.

export interface ImagesEmptyStateProps {
	// Opens the server file browser to choose an image.
	readonly onOpenImage: () => void
}

// Empty state of the workspace without an open image.
export function ImagesEmptyState({ onOpenImage }: ImagesEmptyStateProps) {
	const site = useActiveSite()
	const { status } = useProfileConnections()
	const camera = useRoleDevice('MAIN_CAMERA')
	const runtime = useWatchedDevices()
	const lacking = firstLightSteps({ site: site !== undefined, connection: status, camera: camera.status, cameraConnected: runtime.devices.some((device) => device.type === 'camera' && device.connected) }) !== undefined

	return (
		<EmptyState
			title="No image open"
			description={lacking ? 'Open a FITS or XISF image from the server. To follow the frames of a camera, this profile still lacks something: Tonight lists what.' : 'Open a FITS or XISF image from the server, or take a frame with a camera to follow its frames.'}
			action={
				<div className="flex flex-wrap justify-center gap-2">
					<Button variant="secondary" onClick={onOpenImage}>
						Open Image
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
