import { useSnapshot } from 'valtio'
import { SensorCharacterizationSections } from '../camera/SensorCharacterizationPanel'
import { deviceAvailability } from '../equipment/availability'
import { operationsState } from '../operations'
import { EmptyState } from '../shell/WorkspaceLayout'
import type { ImageToolPanelProps } from './tools'

// Sensor Characterization tool of a Capture camera tab: the characterization panel of the tab's physical camera, using the
// flat panel and cover its context associates with it (the setup's FLAT_PANEL and COVER when the camera has a role). Its
// frames reach the tab as the latest frame of the camera, so switching tool, frame, or tab never stops a session, which
// runs on the server.

// Sensor Characterization contextual panel.
export function SensorCharacterizationTool({ camera }: ImageToolPanelProps) {
	const operations = useSnapshot(operationsState)
	if (!camera) return <EmptyState title="No camera tab" description="Select a camera tab to characterize its camera." />
	return <SensorCharacterizationSections device={camera.device.device} availability={deviceAvailability('camera', camera.device, operations)} flatPanel={camera.flatPanel} cover={camera.cover} settings={camera.settings} snoop={camera.snoop} />
}
