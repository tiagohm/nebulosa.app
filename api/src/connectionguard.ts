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
// listeners). The guard only lists them; the close itself, forced or not, is handled by each service as before. The
// disconnection of one device on request (its CONNECTION switch) is guarded the same way, over its physical device: every
// interface sharing its hardware id, since the switch disconnects all of them, and every other present device resolving to
// or claiming the same equipment, since that is the same hardware reached through another connection.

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

// Body of the 409 of DELETE /api/connections/:id, or of the disconnection of a device, when something depends on it.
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
	// Equipment a device of an open connection resolves to or claims while in conflict, or undefined; absent when the guard
	// of a device looks at its own connection only.
	readonly claimedEquipment?: (connectionId: string, deviceId: string) => string | undefined
	// Open connection of the device holding an equipment, or undefined.
	readonly holderConnection?: (equipmentId: string) => string | undefined
}

// Returns what depends on the open connection connectionId, in a stable order: the running operations in start order, the
// reservations, the Safety arms, then the followers. Empty when nothing does, or the connection is not open.
export function connectionDependents(connectionId: string, sources: ConnectionGuardSources): ConnectionDependent[] {
	return dependentsOf((device) => device.connectionId === connectionId, [connectionId], sources)
}

// Returns what depends on the physical device of the device deviceId of the open connection connectionId, in the order of
// connectionDependents: what holds, guards, reads, or follows any interface of it, or any present device resolving to or
// claiming its equipment. Empty when nothing does, or the device is not on an open connection.
export function deviceDependents(connectionId: string, deviceId: string, sources: ConnectionGuardSources): ConnectionDependent[] {
	const client = sources.client(connectionId)
	const hardwareId = client && sources.devices.get(client, deviceId)?.hardwareId
	if (hardwareId === undefined) return []

	const equipmentId = sources.claimedEquipment?.(connectionId, deviceId)
	const holder = equipmentId !== undefined ? sources.holderConnection?.(equipmentId) : undefined
	const sameHardware = (device: OperationDevice) => device.connectionId === connectionId && sources.devices.get(client, device.deviceId)?.hardwareId === hardwareId
	const sameEquipment = (device: OperationDevice) => equipmentId !== undefined && sources.claimedEquipment?.(device.connectionId, device.deviceId) === equipmentId
	return dependentsOf((device) => sameHardware(device) || sameEquipment(device), holder !== undefined && holder !== connectionId ? [connectionId, holder] : [connectionId], sources)
}

// Returns what depends on the devices matches accepts, in the order of connectionDependents; the reservations are looked
// for among the devices of the open connections connectionIds.
function dependentsOf(matches: (device: OperationDevice) => boolean, connectionIds: readonly string[], sources: ConnectionGuardSources): ConnectionDependent[] {
	// Names of the matching devices among those given, in order, without repetition.
	const names = (devices: readonly (OperationDevice | undefined)[]) => [...new Set(devices.filter((device) => device !== undefined && matches(device)).map((device) => sources.deviceName(device!.connectionId, device!.deviceId) ?? device!.deviceId))]
	const dependents: ConnectionDependent[] = []

	// Adds a dependent of a kind when one of its devices matches.
	const add = (kind: ConnectionDependentKind, devices: readonly (OperationDevice | undefined)[], activity?: string) => {
		const named = names(devices)
		if (named.length > 0) dependents.push({ kind, ...(activity !== undefined && { activity }), devices: named })
	}

	for (const operation of sources.operations.running()) add('operation', operation.devices, operation.kind)

	// Matching devices each reservation holds, by its owner, in the order of the devices.
	const reserved = new Map<string, { readonly kind: string; readonly devices: OperationDevice[] }>()

	for (const connectionId of connectionIds) {
		const client = sources.client(connectionId)
		if (!client) continue

		for (const { id } of sources.devices.list(client)) {
			const device = sources.devices.get(client, id)
			const owner = device && matches({ connectionId, deviceId: id }) && sources.operations.arbiter.reservationOwnerOf(resourceKey(device))
			if (!owner) continue
			let entry = reserved.get(owner.id)
			if (!entry) reserved.set(owner.id, (entry = { kind: owner.kind, devices: [] }))
			entry.devices.push({ connectionId, deviceId: id })
		}
	}

	for (const { kind, devices } of reserved.values()) add('reservation', devices, kind)

	for (const arm of sources.safety.snapshot().arms) {
		const { mount, dome, cover, cameras } = arm.devices
		add('safety', [arm.anchor, mount, dome, cover, ...cameras, ...arm.sources])
	}

	for (const slaving of sources.domeSlaving.snapshot().slavings) add('domeSlaving', [{ connectionId: slaving.connectionId, deviceId: slaving.deviceId }, slaving.mount, ...slaving.cameras])
	for (const compensation of sources.focusCompensation.snapshot().compensations) add('focusCompensation', [{ connectionId: compensation.connectionId, deviceId: compensation.deviceId }, compensation.request.camera, compensation.request.source])
	for (const monitor of sources.meridianFlip.snapshot().monitors) add('meridianFlipMonitor', [monitor])
	for (const server of sources.mountRemoteControl.snapshot().servers) add('mountRemoteControl', [server])

	return dependents
}
