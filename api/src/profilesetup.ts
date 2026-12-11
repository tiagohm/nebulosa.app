import type { ManagedDeviceType } from './devices'
import { errorResponse } from './http'
import type { OperationDevice } from './operations'
import type { ProfileRecord } from './workspace'

// Resolution of the equipment setup of a profile to the devices of its open connections, for the work the server starts
// itself (a sequencer run freezes it into its specification) and for diagnostics. It is the rule the web resolves its
// roles by: the device of a role is the interface of the role's type of the device that resolves to the role's
// equipment, searched among the open connections the profile uses; an equipment refused to a device of them because
// another device holds it is in conflict. An absent equipment last seen through a saved connection of the profile that is
// closed is expected there. The lookup holds and commands nothing.

// Operational role of an equipment setup (EquipmentRole of the web, the roles profile_equipment accepts).
export type ProfileEquipmentRole = 'MAIN_CAMERA' | 'GUIDE_CAMERA' | 'MOUNT' | 'FOCUSER' | 'FILTER_WHEEL' | 'ROTATOR' | 'GUIDE_OUTPUT' | 'DOME' | 'COVER' | 'FLAT_PANEL' | 'WEATHER'

// Interface each role uses of its equipment, as the web defines them (ROLES of web/src/equipment/roles.ts).
export const PROFILE_ROLE_TYPES: Readonly<Record<ProfileEquipmentRole, ManagedDeviceType>> = {
	MAIN_CAMERA: 'camera',
	GUIDE_CAMERA: 'camera',
	MOUNT: 'mount',
	FOCUSER: 'focuser',
	FILTER_WHEEL: 'wheel',
	ROTATOR: 'rotator',
	GUIDE_OUTPUT: 'guideOutput',
	DOME: 'dome',
	COVER: 'cover',
	FLAT_PANEL: 'flatPanel',
	WEATHER: 'weather',
}

// How a role of a setup resolves:
// - device: the interface of its equipment on an open connection of the profile;
// - notSelected: no equipment is assigned;
// - connectionClosed: the equipment was last seen through a connection of the profile that is closed, which it names;
// - conflict: a device of the profile's connections is refused the equipment because another device holds it;
// - unavailable: none of the profile's open connections has it.
export type ProfileRoleResolution = { readonly device: OperationDevice } | { readonly status: 'notSelected' | 'unavailable' | 'conflict' } | { readonly status: 'connectionClosed'; readonly savedConnectionId: string }

// Body of GET /api/profiles/:id/setup/resolution: every role, assigned or not.
export interface ProfileSetupResolution {
	readonly profileId: string
	readonly roles: Readonly<Record<ProfileEquipmentRole, ProfileRoleResolution>>
}

// What the resolution reads: the open server connection of a saved connection, how an equipment is present among open
// connections (EquipmentRegistry.presence), and the saved connection an equipment was last seen through.
export interface ProfileSetupSources {
	// Id of the open server connection of a saved connection, or undefined while it is closed.
	readonly openConnection: (savedConnectionId: string) => string | undefined
	// The interface of a type of the device that resolves to an equipment on one of the connections, conflict, or undefined.
	readonly presence: (equipmentId: string, type: ManagedDeviceType, connectionIds: readonly string[]) => { readonly device: OperationDevice } | 'conflict' | undefined
	// Saved connection an equipment was last seen through, or undefined.
	readonly lastSavedConnection: (equipmentId: string) => string | undefined
}

// Resolves every role of the setup of a profile on its open connections.
export function resolveProfileSetup({ id, connectionIds, equipment }: Pick<ProfileRecord, 'id' | 'connectionIds' | 'equipment'>, sources: ProfileSetupSources): ProfileSetupResolution {
	const open = connectionIds.flatMap((savedConnectionId) => sources.openConnection(savedConnectionId) ?? [])
	const roles = {} as Record<ProfileEquipmentRole, ProfileRoleResolution>

	for (const [role, type] of Object.entries(PROFILE_ROLE_TYPES) as [ProfileEquipmentRole, ManagedDeviceType][]) {
		const equipmentId = equipment[role]?.equipmentId

		if (equipmentId === undefined) {
			roles[role] = { status: 'notSelected' }
			continue
		}

		const presence = sources.presence(equipmentId, type, open)

		if (presence === 'conflict') {
			roles[role] = { status: 'conflict' }
		} else if (presence) {
			roles[role] = presence
		} else {
			const last = sources.lastSavedConnection(equipmentId)
			roles[role] = last !== undefined && connectionIds.includes(last) && sources.openConnection(last) === undefined ? { status: 'connectionClosed', savedConnectionId: last } : { status: 'unavailable' }
		}
	}

	return { profileId: id, roles }
}

// Creates the route of the resolution of a profile's setup; resolve returns it, or undefined for an unknown profile.
export function createProfileSetupRoutes(resolve: (profileId: string) => ProfileSetupResolution | undefined) {
	return {
		'/api/profiles/:id/setup/resolution': {
			// The device of every role of the profile's setup on its open connections, or why it has none; 404 for an unknown
			// profile.
			GET: (req) => {
				const resolution = resolve(req.params.id)
				return resolution ? Response.json(resolution) : errorResponse('Profile not found', 404, 'notFound')
			},
		},
	} as const satisfies Bun.Serve.Routes<undefined, string>
}
