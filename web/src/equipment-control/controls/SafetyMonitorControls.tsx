import { useSnapshot } from 'valtio'
import { PanelSection } from '../../shell/ContextualPanel'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { controlRuntime, deviceStateOf } from '../control'
import type { InterfaceProps } from '../parts'

// Controls of a safety monitor: only its status, since a monitor takes no command. Only an explicit safe status reads as
// safe; an unknown, warning, or alert status, and a disconnected monitor, read as unsafe.

// Controls of a safety monitor.
export function SafetyMonitorControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const monitor = deviceStateOf(control.states, 'safetyMonitor', device.id)!

	return (
		<PanelSection title="Safety Monitor">
			<DataRow label="Status">{monitor.safe ? 'Safe' : 'Unsafe'}</DataRow>
			<Notice>Only an explicit safe status reads as safe: an unknown, warning, or alert status, and a disconnected monitor, read as unsafe.</Notice>
		</PanelSection>
	)
}
