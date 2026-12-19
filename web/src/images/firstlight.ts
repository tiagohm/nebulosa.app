import type { ProfileConnectionsStatus } from '../connection/useProfileConnections'
import type { RoleStatus } from '../equipment/equipment'

// First light checklist of the Images workspace: what the active profile still lacks before its first capture, shown in
// place of the empty state while no image is open and no camera of the profile is connected. Each step says whether it is
// done; nothing is stored, dismissed, or done for the operator, and the checklist goes away as soon as a camera connects.
// Plate solving has no step: the built-in solver is always configured, so no single signal says it is ready.

// Step of the checklist: the observing site of the profile, an open connection, and the connected Main Camera.
export type FirstLightStepId = 'site' | 'connection' | 'camera'

// Step and whether it is done.
export interface FirstLightStep {
	readonly id: FirstLightStepId
	readonly done: boolean
}

// What the checklist depends on, read from the stores of the tab for the active profile.
export interface FirstLightContext {
	// Whether the profile has an active observing site.
	readonly site: boolean
	// State of the saved connections of the profile.
	readonly connection: ProfileConnectionsStatus
	// State of the profile's MAIN_CAMERA role.
	readonly camera: RoleStatus
	// Whether any camera of the profile's connections is connected.
	readonly cameraConnected: boolean
}

// Returns the steps of the checklist in order, or undefined once a camera of the profile is connected and it is not shown.
export function firstLightSteps({ site, connection, camera, cameraConnected }: FirstLightContext): readonly FirstLightStep[] | undefined {
	if (cameraConnected) return undefined

	return [
		{ id: 'site', done: site },
		{ id: 'connection', done: connection === 'connected' || connection === 'partial' },
		{ id: 'camera', done: camera === 'connected' },
	]
}
