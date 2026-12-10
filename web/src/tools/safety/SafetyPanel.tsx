import type { SafetyArm, SafetyPolicy } from 'api'
import { useSnapshot } from 'valtio'
import { DeviceLink } from '../../equipment-control/DeviceLink'
import { deviceState, openInventory } from '../../equipment/equipment'
import { equipmentName, inventoryState } from '../../equipment/inventory'
import { useRoleDevice } from '../../equipment/useEquipment'
import { formatClockDuration } from '../../format'
import { activeProfile, profileState, safetyPreference, setSafetyPreference } from '../../profile/profile'
import { SAFETY_MAXIMUM_DELAY, type SafetyPreference } from '../../profile/schema'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataList, DataRow } from '../../ui/DataRow'
import { LinkButton } from '../../ui/LinkButton'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { TONE_TEXT } from '../../ui/StatusBadge'
import { SAFETY_CANDIDATE_READING_LABELS, SAFETY_SOURCE_KIND_LABELS, SAFETY_SOURCE_READING_TONES, sameSafetyPolicy, safetyRequestKey, safetyState, updateSafetyPolicy } from './safety'
import type { SafetySetup } from './useSafety'

// Safety Policy, the contextual panel of the Safety tool, which holds what is set rather than read: the safety sources
// the observatory watches, chosen here among the equipment of the connection that judges safety, its policy, both
// remembered by the profile per anchor (the MOUNT, else the DOME, of the Equipment Setup) as they are edited, the policy
// applied explicitly to an armed observatory, and the devices of the setup a shutdown commands.

interface SafetyPanelProps {
	// Safety of the observatory of the active setup.
	readonly safety: SafetySetup
	// Policy Arm would send: the preference of the profile, with the warm-up from the cooling form of the main camera.
	readonly policy: SafetyPolicy
}

// Sections of the contextual panel: the sources, the shutdown policy, then the equipment.
export function SafetyPanel({ safety, policy }: SafetyPanelProps) {
	return (
		<>
			<SourcesSection safety={safety} />
			<PolicySection safety={safety} policy={policy} />
			<EquipmentSection arm={safety.arm} />
		</>
	)
}

// Returns whether an arm watches exactly the checked sources, by equipment and in any order.
function watchesChecked(arm: SafetyArm, checked: readonly string[]) {
	const armed = arm.sources.map((source) => source.equipmentId)
	return armed.length === checked.length && checked.every((equipmentId) => armed.includes(equipmentId))
}

// Safety sources of the connection: one checkbox per equipment that can judge safety, with what it is and reads now. A
// source can be checked only while it judges; a checked one that is gone stays listed so it can be unchecked.
function SourcesSection({ safety }: { readonly safety: SafetySetup }) {
	const { equipment } = useSnapshot(inventoryState)
	const { anchor, arm, candidates, checked } = safety
	const missing = checked.filter((equipmentId) => !candidates.some((candidate) => candidate.equipmentId === equipmentId))
	const differs = arm !== undefined && !watchesChecked(arm, checked)

	// Checks or unchecks a source, keeping the order they were checked in.
	function toggle(equipmentId: string, on: boolean) {
		setSafetyPreference(profileState, anchor, { sources: on ? [...checked.filter((id) => id !== equipmentId), equipmentId] : checked.filter((id) => id !== equipmentId) })
	}

	return (
		<CollapsibleSection id="safety.sources" title="Sources" summary={checked.length === 1 ? '1 chosen' : `${checked.length} chosen`}>
			{candidates.length === 0 && missing.length === 0 && <Notice>No device of the connection judges safety. A safety monitor or a weather station that judges its readings must be linked to an equipment in the Inventory to be chosen.</Notice>}
			{(candidates.length > 0 || missing.length > 0) && (
				<div className="flex flex-col gap-2">
					{candidates.map((candidate) => {
						const on = checked.includes(candidate.equipmentId)
						const judges = candidate.reading === 'safe' || candidate.reading === 'unsafe'

						return (
							<div key={candidate.equipmentId} className="flex min-w-0 flex-col">
								<Checkbox label={candidate.name} checked={on} disabled={!anchor || (!on && !judges)} title={judges ? undefined : candidate.reading === 'unjudged' ? 'Does not judge its readings.' : 'Disconnected.'} onChange={(value) => toggle(candidate.equipmentId, value)} />
								<span className="pl-5.5 text-xs leading-4 text-ink-300">
									{SAFETY_SOURCE_KIND_LABELS[candidate.kind]} · <span className={TONE_TEXT[SAFETY_SOURCE_READING_TONES[candidate.reading]]}>{SAFETY_CANDIDATE_READING_LABELS[candidate.reading]}</span>
								</span>
							</div>
						)
					})}
					{missing.map((equipmentId) => (
						<div key={equipmentId} className="flex min-w-0 flex-col">
							<Checkbox label={equipmentName(equipment, equipmentId)} checked onChange={() => toggle(equipmentId, false)} />
							<span className={`pl-5.5 text-xs leading-4 ${TONE_TEXT.danger}`}>Not found on this connection</span>
						</div>
					))}
				</div>
			)}
			{!anchor && <Notice>The sources are remembered per mount, or per dome without a mount; assign one in Equipment Setup to choose them.</Notice>}
			<Notice>
				Safety never compares readings with limits: each source judges itself, against the limits set in its driver. A weather station also reads unsafe once its readings stop arriving. <LinkButton onClick={() => openInventory(deviceState)}>Open Inventory</LinkButton>
			</Notice>
			{differs && <Notice>The observatory is armed with other sources; disarm and arm again to watch these.</Notice>}
		</CollapsibleSection>
	)
}

// Policy of the observatory: the unsafe delay in seconds and the safe delay in minutes, what the shutdown does, and Apply
// to an armed observatory whose policy differs; each edit is remembered by the profile at once.
function PolicySection({ safety, policy }: SafetyPanelProps) {
	const profile = activeProfile(useSnapshot(profileState))
	const { pending } = useSnapshot(safetyState)
	const mainCamera = useRoleDevice('MAIN_CAMERA')
	const { anchor, arm } = safety
	const preference = safetyPreference(profile.settings, anchor)
	const busy = arm ? pending[safetyRequestKey(arm)] !== undefined : false
	const changed = arm !== undefined && !sameSafetyPolicy(policy, arm.policy)

	// Updates fields of the policy of the observatory.
	function update(patch: Partial<SafetyPreference>) {
		setSafetyPreference(profileState, anchor, patch)
	}

	// Applies the policy to the armed observatory, from the revision it is armed with.
	function apply() {
		if (arm) void updateSafetyPolicy(safetyState, arm, policy, arm.policyRevision)
	}

	return (
		<CollapsibleSection id="safety.policy" title="Shutdown Policy" summary={`${formatClockDuration(preference.unsafeDelay)} unsafe, ${formatClockDuration(preference.safeDelay)} safe`}>
			<NumberInput label="Unsafe delay" value={preference.unsafeDelay} min={0} max={SAFETY_MAXIMUM_DELAY} suffix="s" disabled={!anchor} onChange={(unsafeDelay) => update({ unsafeDelay })} />
			<NumberInput label="Safe delay" value={preference.safeDelay / 60} min={0} max={SAFETY_MAXIMUM_DELAY / 60} suffix="min" disabled={!anchor} onChange={(minutes) => update({ safeDelay: minutes * 60 })} />
			<Checkbox label="Park the mount" checked={preference.parkMount} disabled={!anchor} onChange={(parkMount) => update({ parkMount })} />
			<Checkbox label="Close the cover" checked={preference.closeCover} disabled={!anchor} onChange={(closeCover) => update({ closeCover })} />
			<Checkbox label="Close the dome shutter or roof" checked={preference.closeEnclosure} disabled={!anchor} onChange={(closeEnclosure) => update({ closeEnclosure })} />
			<Checkbox label="Park the dome" checked={preference.parkDome} disabled={!anchor} onChange={(parkDome) => update({ parkDome })} />
			<Checkbox label="Warm up the cameras" checked={preference.warmCameras} disabled={!anchor || !mainCamera.device} onChange={(warmCameras) => update({ warmCameras })} />
			<Notice>A roll-off roof is declared on the equipment of the dome in the Inventory: it closes only over parked mounts, so keep Park the mount on, and it never parks.</Notice>
			{preference.warmCameras && <Notice>The cameras warm up to the warm target of the cooling form of the main camera, at its rate.</Notice>}
			{!anchor && <Notice>The policy is remembered per mount, or per dome without a mount; assign one in Equipment Setup to edit it.</Notice>}
			{changed && <Notice>The armed observatory uses another policy until this one is applied; a shutdown in progress keeps the policy it started with.</Notice>}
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

// Devices a shutdown commands: those of the Equipment Setup, which Arm sends, or those the observatory is armed with.
function EquipmentSection({ arm }: { readonly arm?: SafetyArm }) {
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
		<CollapsibleSection id="safety.equipment" title="Equipment" summary={`${assigned} of 5 assigned`}>
			<DataList>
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
			{differs ? <Notice>The observatory is armed with other devices than these; disarm and arm it again to guard these.</Notice> : <Notice>Arm guards these devices as they are when it is pressed; a later change of the setup applies the next time.</Notice>}
		</CollapsibleSection>
	)
}
