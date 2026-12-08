import type { SafetyArm, SafetyPolicy } from 'api'
import { useSnapshot } from 'valtio'
import { DeviceLink } from '../../equipment-control/DeviceLink'
import { type RoleDevice, useRoleDevice } from '../../equipment/useEquipment'
import { formatClockDuration } from '../../format'
import { activeProfile, profileState, safetyPreference, setSafetyPreference } from '../../profile/profile'
import { type CameraIdentity, SAFETY_MAXIMUM_DELAY, type SafetyPreference } from '../../profile/schema'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataList, DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { sameSafetyPolicy, safetyKey, safetyState, updateSafetyPolicy } from './safety'

// Safety Policy, the contextual panel of the Safety tool, which holds what is set rather than read: the policy of the
// SAFETY_MONITOR of the Equipment Setup, remembered by the profile per monitor as it is edited and applied explicitly to
// an armed monitor, and the devices of the setup a shutdown commands.

interface SafetyPanelProps {
	// Safety monitor of the Equipment Setup.
	readonly monitor: RoleDevice
	// Equipment the setup assigns to the safety monitor, which the profile remembers the policy by, also while its device
	// is gone; absent while none is assigned.
	readonly identity?: CameraIdentity
	// Arm of that monitor; absent while it is disarmed.
	readonly arm?: SafetyArm
	// Policy Arm would send: the preference of the profile, with the warm-up from the cooling form of the main camera.
	readonly policy: SafetyPolicy
}

// Sections of the contextual panel: the shutdown policy, then the equipment.
export function SafetyPanel({ monitor, identity, arm, policy }: SafetyPanelProps) {
	return (
		<>
			<PolicySection identity={identity} arm={arm} policy={policy} />
			<EquipmentSection monitor={monitor} arm={arm} />
		</>
	)
}

// Policy of the monitor: the unsafe delay in seconds and the safe delay in minutes, what the shutdown does, and Apply to
// an armed monitor whose policy differs; each edit is remembered by the profile at once.
function PolicySection({ identity, arm, policy }: Omit<SafetyPanelProps, 'monitor'>) {
	const profile = activeProfile(useSnapshot(profileState))
	const { pending } = useSnapshot(safetyState)
	const mainCamera = useRoleDevice('MAIN_CAMERA')
	const preference = safetyPreference(profile.settings, identity)
	const busy = arm ? pending[safetyKey(arm.connectionId, arm.deviceId)] !== undefined : false
	const changed = arm !== undefined && !sameSafetyPolicy(policy, arm.policy)

	// Updates fields of the policy of the monitor.
	function update(patch: Partial<SafetyPreference>) {
		setSafetyPreference(profileState, identity, patch)
	}

	// Applies the policy to the armed monitor, from the revision it is armed with.
	function apply() {
		if (arm) void updateSafetyPolicy(safetyState, arm.connectionId, arm.deviceId, policy, arm.policyRevision)
	}

	return (
		<CollapsibleSection id="safety.policy" title="Shutdown Policy" summary={`${formatClockDuration(preference.unsafeDelay)} unsafe, ${formatClockDuration(preference.safeDelay)} safe`}>
			<NumberInput label="Unsafe delay" value={preference.unsafeDelay} min={0} max={SAFETY_MAXIMUM_DELAY} suffix="s" disabled={!identity} onChange={(unsafeDelay) => update({ unsafeDelay })} />
			<NumberInput label="Safe delay" value={preference.safeDelay / 60} min={0} max={SAFETY_MAXIMUM_DELAY / 60} suffix="min" disabled={!identity} onChange={(minutes) => update({ safeDelay: minutes * 60 })} />
			<Checkbox label="Park the mount" checked={preference.parkMount} disabled={!identity} onChange={(parkMount) => update({ parkMount })} />
			<Checkbox label="Close the cover" checked={preference.closeCover} disabled={!identity} onChange={(closeCover) => update({ closeCover })} />
			<Checkbox label="Close the dome shutter or roof" checked={preference.closeEnclosure} disabled={!identity} onChange={(closeEnclosure) => update({ closeEnclosure })} />
			<Checkbox label="Park the dome" checked={preference.parkDome} disabled={!identity} onChange={(parkDome) => update({ parkDome })} />
			<Checkbox label="Warm up the cameras" checked={preference.warmCameras} disabled={!identity || !mainCamera.device} onChange={(warmCameras) => update({ warmCameras })} />
			<Notice>A roll-off roof is declared on the equipment of the dome in the Inventory: it closes only over parked mounts, so keep Park the mount on, and it never parks.</Notice>
			{preference.warmCameras && <Notice>The cameras warm up to the warm target of the cooling form of the main camera, at its rate.</Notice>}
			{!identity && <Notice>The policy is remembered per safety monitor; assign one in Equipment Setup to edit it.</Notice>}
			{changed && <Notice>The armed monitor uses another policy until this one is applied; a shutdown in progress keeps the policy it started with.</Notice>}
			{arm && (
				<Actions>
					<Button variant="secondary" disabled={busy || !changed} title={changed ? undefined : 'Nothing changed.'} onClick={apply}>
						Apply
					</Button>
				</Actions>
			)}
		</CollapsibleSection>
	)
}

// Devices a shutdown commands: those of the Equipment Setup, which Arm sends, or those the monitor is armed with.
function EquipmentSection({ monitor, arm }: Pick<SafetyPanelProps, 'monitor' | 'arm'>) {
	const mount = useRoleDevice('MOUNT')
	const dome = useRoleDevice('DOME')
	const cover = useRoleDevice('COVER')
	const mainCamera = useRoleDevice('MAIN_CAMERA')
	const guideCamera = useRoleDevice('GUIDE_CAMERA')
	const assigned = [mount, dome, cover, mainCamera, guideCamera].filter((role) => role.device).length
	const differs =
		arm !== undefined &&
		(arm.devices.mount?.deviceId !== mount.device?.id || arm.devices.dome?.deviceId !== dome.device?.id || arm.devices.cover?.deviceId !== cover.device?.id || arm.devices.cameras.map(({ deviceId }) => deviceId).join() !== [mainCamera, guideCamera].flatMap((role) => role.device?.id ?? []).join())

	return (
		<CollapsibleSection id="safety.equipment" title="Equipment" summary={monitor.device ? `${monitor.device.name} and ${assigned} of 5 more` : 'No safety monitor'}>
			<DataList>
				<DataRow label="Safety monitor">
					<DeviceLink device={monitor.device} fallback="Not assigned" />
				</DataRow>
				<DataRow label="Mount">
					<DeviceLink device={mount.device} fallback="Not assigned" />
				</DataRow>
				<DataRow label="Dome or roof">
					<DeviceLink device={dome.device} fallback="Not assigned" />
				</DataRow>
				<DataRow label="Cover">
					<DeviceLink device={cover.device} fallback="Not assigned" />
				</DataRow>
				<DataRow label="Main camera">
					<DeviceLink device={mainCamera.device} fallback="Not assigned" />
				</DataRow>
				<DataRow label="Guide camera">
					<DeviceLink device={guideCamera.device} fallback="Not assigned" />
				</DataRow>
			</DataList>
			{differs ? <Notice>The monitor is armed with other devices than these; disarm and arm it again to guard these.</Notice> : <Notice>Arm guards these devices as they are when it is pressed; a later change of the setup applies the next time.</Notice>}
		</CollapsibleSection>
	)
}
