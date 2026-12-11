import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { setupDarkSlot } from '../../equipment/darkfilter'
import { roleDevice } from '../../equipment/equipment'
import { focusOffsetPreview, setupFocusOffsets } from '../../equipment/focusoffsets'
import { useWatchedDevices } from '../../equipment/useEquipment'
import { OPERATION_LABELS, operationsState, runningOn } from '../../operations'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { PanelSection } from '../../shell/ContextualPanel'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { controlRuntime, deviceStateOf, sendCommand, startCommand } from '../control'
import { useDraft } from '../draft'
import { slotLabel } from '../lexicon'
import { CollapsedSection, type InterfaceProps } from '../parts'
import { firstReason, useBusyReason } from '../useControl'

// Controls of a filter wheel: a change to another slot sent only by an explicit action, its target following the
// reported filter until another one is chosen; then, collapsed, the renaming of the slots when the driver allows it.
// The Filter Wheel of the active Equipment Setup with focus offsets for the Focuser of the setup applies them with the
// change unless the operator unchecks it for this change: the change then holds the focuser too, waits while the Main
// Camera is busy, and the line under the target says what it will do to the focuser; the server computes the move.
// The dark filter of the setup is marked in the list and has no offset: a change to it sends none, so it neither holds the
// focuser nor waits for the Main Camera, and a change from it leaves the focuser, which the line under the target says.
// Its filter is in the header of the device. Slots are 0-based in the API and shown from 1; a slot without a name is
// shown as "Slot n", never as an invented filter.

// Controls of a filter wheel.
export function FilterWheelControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const operations = useSnapshot(operationsState)
	const profiles = useSnapshot(profileState)
	const wheel = deviceStateOf(control.states, 'wheel', device.id)!
	const target = useDraft(String(wheel.position))
	const [names, setNames] = useState<string[]>()
	// Whether the next change applies the focus offsets; transient, checked again for every wheel shown.
	const [applyOffsets, setApplyOffsets] = useState(true)
	const busy = useBusyReason(device)
	const slots = Array.from({ length: wheel.count }, (_, slot) => String(slot))
	const slot = Number(target.value)
	const profile = activeProfile(profiles)
	const setup = activeSetup(profile)
	const runtime = useWatchedDevices()
	// Focus offsets of the setup when this is its Filter Wheel and the setup has offsets for its Focuser.
	const setupWheelDevice = roleDevice(setup, 'FILTER_WHEEL', runtime)
	const setupWheel = setupWheelDevice?.id === device.id && setupWheelDevice.connectionId === device.connectionId && control.watched.includes(device.connectionId)
	const focus = setupWheel ? setupFocusOffsets(profile, wheel, runtime) : undefined
	// Dark filter of the setup when this is its Filter Wheel.
	const dark = setupWheel ? setupDarkSlot(profile, wheel) : undefined
	const applying = focus !== undefined && applyOffsets && slot !== dark
	const focuserBusy = applying ? runningOn(operations, focus.focuser.connectionId, focus.focuser.deviceId)[0] : undefined
	const mainCamera = roleDevice(setup, 'MAIN_CAMERA', runtime)
	const camera = applying && mainCamera ? { connectionId: device.connectionId, deviceId: mainCamera.id } : undefined
	const cameraBusy = camera ? runningOn(operations, camera.connectionId, camera.deviceId)[0] : undefined
	const blocked = firstReason(busy, wheel.moving && 'Wait until the filter change ends')
	const changeReason = firstReason(
		blocked,
		!target.edited && 'Choose a filter other than the current one',
		focuserBusy && `${OPERATION_LABELS[focuserBusy.kind][1]} is using the focuser; uncheck Apply focus offset to change the filter only`,
		cameraBusy && `${OPERATION_LABELS[cameraBusy.kind][1]} is using the Main Camera; a change that moves the focuser waits until it ends`,
	)

	// Saves the names typed, then closes the editor.
	async function saveNames(edited: readonly string[]) {
		if (await sendCommand(controlRuntime, { type: 'wheel', deviceId: device.id, action: 'names', label: 'Rename', body: { names: edited.map((name) => name.trim()) } })) setNames(undefined)
	}

	return (
		<>
			<PanelSection title="Filter Wheel">
				<DataRow label="Slots">{wheel.count}</DataRow>
				{wheel.count > 0 && (
					<div className="flex items-end gap-2">
						<Select label="Target filter" options={slots} value={slots.includes(target.value) ? target.value : slots[0]} format={(value) => (Number(value) === dark ? `${slotLabel(wheel, Number(value))} (dark filter)` : slotLabel(wheel, Number(value)))} onChange={target.set} />
						<Button
							disabled={!!changeReason}
							title={changeReason}
							onClick={() => {
								void startCommand(controlRuntime, { type: 'wheel', deviceId: device.id, action: 'move', label: `Change to ${slotLabel(wheel, slot)}`, body: { slot, ...(applying && { focus: { ...focus, ...(camera && { camera }) } }) } })
								target.reset()
							}}
						>
							Change Filter
						</Button>
					</div>
				)}
				{focus && (
					<>
						<Checkbox label="Apply focus offset" checked={applyOffsets} title="Move the focuser of the Equipment Setup by the difference of the focus offsets of the two filters" onChange={setApplyOffsets} />
						{applyOffsets && target.edited && <Notice warning={wheel.position === dark}>{focusOffsetPreview(focus.offsets, wheel, wheel.position, slot, dark)}</Notice>}
					</>
				)}
				<Notice>A filter wheel cannot be stopped once moving; a change always completes.</Notice>
			</PanelSection>
			{wheel.canSetNames && (
				<CollapsedSection title="Filter Names" open={names !== undefined || undefined}>
					{names ? (
						<>
							{names.map((name, index) => (
								<TextInput key={index} label={`Slot ${index + 1}`} value={name} onChange={(e) => setNames(names.map((n, i) => (i === index ? e.target.value : n)))} />
							))}
							<Actions>
								<Button variant="secondary" onClick={() => setNames(undefined)}>
									Cancel
								</Button>
								<Button disabled={!!blocked} title={blocked} onClick={() => void saveNames(names)}>
									Save
								</Button>
							</Actions>
						</>
					) : (
						<>
							{Array.from({ length: wheel.count }, (_, index) => (
								<DataRow key={index} label={`Slot ${index + 1}`}>
									{wheel.names[index]?.trim() || 'No name'}
								</DataRow>
							))}
							<Actions>
								<Button variant="secondary" disabled={wheel.count === 0} title={wheel.count === 0 ? 'The wheel reports no slot' : undefined} onClick={() => setNames(Array.from({ length: wheel.count }, (_, index) => wheel.names[index] ?? ''))}>
									Edit
								</Button>
							</Actions>
						</>
					)}
				</CollapsedSection>
			)}
		</>
	)
}
