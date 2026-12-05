import type { CameraCapabilities, DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { openCameraTool } from '../images/opencameratool'
import type { CameraExposureSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { PanelActions } from '../shell/PanelActions'
import { Notice } from '../ui/Notice'
import { CameraSummary } from './CameraSummary'

// Acquisition section of the panels of the camera operations that take frames, as Plate Solving and Star Detection are
// for those that solve or measure them: the operation's own exposure controls, the camera settings it applies, which are
// edited only in Camera Acquisition, and what its frames are; the panel's header gets an action that opens that tool on
// the same camera tab, which commands nothing.

interface CameraAcquisitionSectionProps {
	// Id of the section, which keeps its open state.
	readonly id: string
	// Camera of the panel; the action that opens Camera Acquisition is left out without one.
	readonly device?: DeviceSummary
	// Camera settings shown: the camera's, or the ones a running session applied.
	readonly exposure: Omit<CameraExposureSettings, 'exposureTime'>
	// What the camera reports.
	readonly capabilities?: CameraCapabilities
	// What the operation's frames are, how they are taken, and where they go.
	readonly description: ReactNode
	// Exposure controls of the operation, shown above the camera settings; absent when it has none.
	readonly children?: ReactNode
	// Whether the section starts expanded before the operator opens or closes it; true by default.
	readonly defaultOpen?: boolean
	// One-line summary shown beside the heading while collapsed.
	readonly summary?: string
}

// Section with the operation's exposure controls and the camera settings it applies, and the action that opens them.
export function CameraAcquisitionSection({ id, device, exposure, capabilities, description, children, defaultOpen, summary }: CameraAcquisitionSectionProps) {
	return (
		<CollapsibleSection id={id} title="Acquisition" summary={summary} defaultOpen={defaultOpen}>
			{children}
			<CameraSummary exposure={exposure} capabilities={capabilities} />
			<Notice>{description}</Notice>
			<PanelActions actions={device ? [{ id: 'acquisition', icon: 'shutter', label: 'Open Acquisition', onClick: () => openCameraTool(device.connectionId, device.id, 'camera-acquisition') }] : []} />
		</CollapsibleSection>
	)
}
