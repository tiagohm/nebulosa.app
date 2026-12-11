import type { SafetyArm, SafetyRestoringArm, SafetySourceRef } from 'api'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../../equipment-control/control'
import { roleDevice } from '../../equipment/equipment'
import { useWatchedDevices } from '../../equipment/useEquipment'
import { activeProfile, activeSetup, profileState, safetyPreference } from '../../profile/profile'
import { resolveSafetySources, type SafetyAnchor, type SafetySourceCandidate, safetyAnchor, safetySourceCandidates, safetyState, setupRestoringArm, setupSafetyArm } from './safety'

// Safety of the observatory of the active profile's Equipment Setup as every view reads it: its anchor, its arm, the
// safety sources of the watched connections the operator chooses from, the ones checked in the profile, and why Arm is
// disabled.

// Words of the anchor role when its device is not found on the watched connections.
const ANCHOR_NAMES = { MOUNT: 'mount', DOME: 'dome' } as const

// Safety of the observatory of the active setup.
export interface SafetySetup {
	// Anchor of the observatory, the setup's MOUNT, else its DOME; absent with neither.
	readonly anchor?: SafetyAnchor
	// Arm of the observatory, also while its anchor is gone from the connection; absent while disarmed or restoring.
	readonly arm?: SafetyArm
	// Arm of the observatory the server restored and that waits for its devices; absent otherwise.
	readonly restoring?: SafetyRestoringArm
	// Equipment of the watched connections that can be a safety source.
	readonly candidates: readonly SafetySourceCandidate[]
	// Equipment ids of the sources checked in the profile, in the order they were checked.
	readonly checked: readonly string[]
	// Sources Arm sends; absent while a blocker keeps it disabled.
	readonly sources?: readonly SafetySourceRef[]
	// Why Arm is disabled, meant for people; absent while it can be pressed.
	readonly blocker?: string
}

// Returns the Safety of the observatory of the active setup.
export function useSafetySetup(): SafetySetup {
	const profile = activeProfile(useSnapshot(profileState))
	const runtime = useWatchedDevices()
	const control = useSnapshot(controlRuntime)
	const { arms, restoring: restored } = useSnapshot(safetyState)
	const setup = activeSetup(profile)
	const anchor = safetyAnchor(setup)
	const checked = safetyPreference(profile.settings, anchor).sources
	const candidates = safetySourceCandidates(runtime.devices, control, checked)
	const arm = setupSafetyArm(arms, anchor?.equipmentId)
	const restoring = arm ? undefined : setupRestoringArm(restored, anchor?.equipmentId)
	const resolved = resolveSafetySources(checked, candidates)
	const anchorBlocker = !anchor ? 'Assign a mount or a dome in Equipment Setup: Safety protects the observatory of one of them.' : roleDevice(setup, anchor.role, runtime) ? undefined : `The assigned ${ANCHOR_NAMES[anchor.role]} is not found on the selected connection.`
	const blocker = anchorBlocker ?? resolved.blocker
	return { anchor, arm, ...(restoring && { restoring }), candidates, checked, ...(blocker === undefined ? { sources: resolved.sources } : { blocker }) }
}
