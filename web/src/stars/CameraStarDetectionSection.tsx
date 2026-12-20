import type { DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { openCameraTool } from '../images/opencameratool'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { PanelActions } from '../shell/PanelActions'
import { Notice } from '../ui/Notice'

// Star Detection section of the panels of the camera operations that detect stars in their frames, as Plate Solving is
// for those that solve them: it says how the operation measures each frame with the profile's star detection settings,
// which are edited only in the viewer → Star Detection, so this section has no controls of its own; Open Star Detection, an
// action of the panel's header, opens that tool on the same camera tab, which commands nothing.

interface CameraStarDetectionSectionProps {
	// Id of the section, which keeps its open state.
	readonly id: string
	// Camera of the panel; Open Star Detection is left out without one.
	readonly device?: DeviceSummary
	// How the operation detects stars in its frames and uses them, given the highlighted detector name.
	readonly description: (detector: ReactNode) => ReactNode
	// Whether the section starts expanded before the operator opens or closes it; true by default.
	readonly defaultOpen?: boolean
}

// Section with the operation's use of the star detector, and the action that opens its settings.
export function CameraStarDetectionSection({ id, device, description, defaultOpen }: CameraStarDetectionSectionProps) {
	return (
		<CollapsibleSection id={id} title="Star Detection" summary="Nebulosa" defaultOpen={defaultOpen}>
			<Notice>{description(<span className="text-ink-100">Nebulosa</span>)}</Notice>
			{device && <PanelActions actions={[{ id: 'starDetection', icon: 'starDetection', label: 'Open Star Detection (its settings)', onClick: () => openCameraTool(device.connectionId, device.id, 'star-detection') }]} />}
		</CollapsibleSection>
	)
}
