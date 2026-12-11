import { resourceKey } from 'nebulosa/src/devices/orchestration/resource'
import type { ClientResolver } from './commands'
import type { DeviceRegistry } from './devices'
import type { DomeSlavingService } from './domeslaving'
import type { FocusCompensationService } from './focuscompensation'
import type { MeridianFlipService } from './meridianflip'
import type { MountRemoteControlService } from './mountremotecontrol'
import type { OperationDevice, OperationRegistry } from './operations'
import type { SafetyService } from './safety'

// Guard of the close of an open connection: what still needs one of its devices, so a tab closing it on request, for every
// tab and profile, first shows the operator the work it ends. The server is the one that knows it: the running operations
// and the reservations holding a device of the connection, the Safety arms guarding or reading one, and the long-lived
// followers on one (dome slaving, temperature compensation, the Meridian Flip Monitors, and the Mount Remote Control
// listeners). The guard only lists them; the close itself, forced or not, is handled by each service as before.

// What depends on a connection:
// - operation: a running operation holding a device of it;
// - reservation: a session holding a device of it between its steps, such as a wizard or the Meridian Flip Executor;
// - safety: an armed observatory guarding or reading a device of it;
// - domeSlaving, focusCompensation, meridianFlipMonitor, mountRemoteControl: a follower on a device of it.
export type ConnectionDependentKind = 'operation' | 'reservation' | 'safety' | 'domeSlaving' | 'focusCompensation' | 'meridianFlipMonitor' | 'mountRemoteControl'

// Something that depends on an open connection, as listed to the operator before it closes.
export interface ConnectionDependent {
	readonly kind: ConnectionDependentKind
	// Kind of the operation (OperationKind), for an operation, or the category of the session holding the reservation (an operation kind,
	// or safety), for a reservation; absent otherwise.
	readonly activity?: string
	// Names of the devices of the connection it holds, guards, reads, or follows, in its order, without repetition.
	readonly devices: readonly string[]
}

// Body of the 409 of DELETE /api/connections/:id when something depends on the connection.
export interface ConnectionDependentsError {
	readonly dependents: readonly ConnectionDependent[]
}

// What the guard reads: the devices of every open connection and their clients, the operations and their arbiter, the
// services holding long-lived work, and the name of a device as people know it.
export interface ConnectionGuardSources {
	readonly devices: DeviceRegistry
	readonly client: ClientResolver
	readonly operations: Pick<OperationRegistry, 'running' | 'arbiter'>
	readonly safety: Pick<SafetyService, 'snapshot'>
	readonly domeSlaving: Pick<DomeSlavingService, 'snapshot'>
	readonly focusCompensation: Pick<FocusCompensationService, 'snapshot'>
	readonly meridianFlip: Pick<MeridianFlipService, 'snapshot'>
	readonly mountRemoteControl: Pick<MountRemoteControlService, 'snapshot'>
	// Name of a device of an open connection, or undefined when it is gone.
	readonly deviceName: (connectionId: string, deviceId: string) => string | undefined
}

// Returns what depends on the open connection connectionId, in a stable order: the running operations in start order, the
// reservations, the Safety arms, then the followers. Empty when nothing does, or the connection is not open.
export function connectionDependents(connectionId: string, sources: ConnectionGuardSources): ConnectionDependent[] {
	// Names of the devices of the connection among those given, in order, without repetition.
	const names = (devices: readonly (OperationDevice | undefined)[]) => [...new Set(devices.filter((device) => device?.connectionId === connectionId).map((device) => sources.deviceName(connectionId, device!.deviceId) ?? device!.deviceId))]
	const dependents: ConnectionDependent[] = []

	// Adds a dependent of a kind when one of its devices is on the connection.
	const add = (kind: ConnectionDependentKind, devices: readonly (OperationDevice | undefined)[], activity?: string) => {
		const named = names(devices)
		if (named.length > 0) dependents.push({ kind, ...(activity !== undefined && { activity }), devices: named })
	}

	for (const operation of sources.operations.running()) add('operation', operation.devices, operation.kind)

	const client = sources.client(connectionId)

	if (client) {
		// Devices of the connection each reservation holds, by its owner, in the order of the devices.
		const reserved = new Map<string, { readonly kind: string; readonly devices: OperationDevice[] }>()

		for (const { id } of sources.devices.list(client)) {
			const device = sources.devices.get(client, id)
			const owner = device && sources.operations.arbiter.reservationOwnerOf(resourceKey(device))
			if (!owner) continue
			let entry = reserved.get(owner.id)
			if (!entry) reserved.set(owner.id, (entry = { kind: owner.kind, devices: [] }))
			entry.devices.push({ connectionId, deviceId: id })
		}

		for (const { kind, devices } of reserved.values()) add('reservation', devices, kind)
	}

	for (const arm of sources.safety.snapshot().arms) {
		const { mount, dome, cover, cameras } = arm.devices
		add('safety', [arm.anchor, mount, dome, cover, ...cameras, ...arm.sources.map(({ deviceId }) => ({ connectionId: arm.connectionId, deviceId }))])
	}

	for (const slaving of sources.domeSlaving.snapshot().slavings) add('domeSlaving', [{ connectionId: slaving.connectionId, deviceId: slaving.deviceId }, slaving.mount, ...slaving.cameras])
	for (const compensation of sources.focusCompensation.snapshot().compensations) add('focusCompensation', [{ connectionId: compensation.connectionId, deviceId: compensation.deviceId }, compensation.request.camera, compensation.request.source])
	for (const monitor of sources.meridianFlip.snapshot().monitors) add('meridianFlipMonitor', [monitor])
	for (const server of sources.mountRemoteControl.snapshot().servers) add('mountRemoteControl', [server])

	return dependents
}
