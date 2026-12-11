import type { DeviceSummary } from 'api'
import { useSnapshot } from 'valtio'
import { deviceState, summaryKey } from '../equipment/equipment'
import { MISSING } from '../format'
import { operationsState, runningOn } from '../operations'
import { DataRow } from '../ui/DataRow'
import { DisclosureSummary } from '../ui/DisclosureSummary'
import { SectionHeading } from '../ui/SectionHeading'
import { controlRuntime, deviceStateOf } from './control'
import { DEVICE_TYPE_LABELS, type DeviceGroup } from './groups'

// Read-only diagnostics of a physical device, collapsed by default: the identity of every interface, its
// driver, the capabilities it declares, the last errors, the operations holding it, and the raw state the
// server reports. Nothing here can change a device; it exists to compare what different drivers report.

export interface DeviceDiagnosticsProps {
	// Device whose diagnostics are shown.
	readonly group: DeviceGroup
}

// Returns the capability flags of a state (fields named can… or has…), in their order.
function capabilitiesOf(state: object): readonly (readonly [string, boolean])[] {
	return Object.entries(state).flatMap(([key, value]) => ((key.startsWith('can') || key.startsWith('has')) && typeof value === 'boolean' ? [[key, value] as const] : []))
}

// Diagnostics of one interface.
function InterfaceDiagnostics({ device }: { readonly device: DeviceSummary }) {
	const control = useSnapshot(controlRuntime)
	const runtime = useSnapshot(deviceState)
	const operations = useSnapshot(operationsState)
	const state = deviceStateOf(control.states, device.type, device.id)
	const capabilities = state ? capabilitiesOf(state) : []
	const running = runningOn(operations, device.connectionId, device.id)

	return (
		<div className="flex flex-col gap-1 border-t border-line-100 pt-2 first:border-t-0 first:pt-0">
			<SectionHeading>{DEVICE_TYPE_LABELS[device.type]}</SectionHeading>
			<DataRow label="Device id">{device.id}</DataRow>
			<DataRow label="Hardware id">{device.hardwareId}</DataRow>
			<DataRow label="Connection id">{device.connectionId}</DataRow>
			<DataRow label="Interfaces">{device.interfaces.join(', ')}</DataRow>
			<DataRow label="Driver">{device.driver.executable || MISSING}</DataRow>
			<DataRow label="Driver version">{device.driver.version || MISSING}</DataRow>
			<DataRow label="Capabilities">{capabilities.length > 0 ? capabilities.map(([key, value]) => `${key}: ${value ? 'yes' : 'no'}`).join(', ') : state ? 'None declared' : 'Not reported yet'}</DataRow>
			<DataRow label="Operations">{running.length > 0 ? running.map((operation) => `${operation.kind} (${operation.operationId})`).join(', ') : 'None'}</DataRow>
			<DataRow label="Last error">{control.errors[device.id] ?? runtime.errors[summaryKey(device)] ?? 'None'}</DataRow>
			{state && <pre className="m-0 max-h-60 overflow-auto rounded-sm bg-base-200 p-2 font-mono text-xs leading-4 whitespace-pre-wrap text-ink-200">{JSON.stringify(state, undefined, 2)}</pre>}
		</div>
	)
}

// Collapsible diagnostics of a device.
export function DeviceDiagnostics({ group }: DeviceDiagnosticsProps) {
	return (
		<details className="border-b border-line-100 px-4 text-sm leading-5 text-ink-200">
			<DisclosureSummary title="Diagnostics" />
			<div className="-mt-1 flex flex-col gap-2 pb-3">
				{group.devices.map((device) => (
					<InterfaceDiagnostics key={device.id} device={device} />
				))}
			</div>
		</details>
	)
}
