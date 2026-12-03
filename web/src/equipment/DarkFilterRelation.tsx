import { useSnapshot } from 'valtio'
import { controlRuntime, deviceStateOf } from '../equipment-control/control'
import { profileState } from '../profile/profile'
import type { Profile } from '../profile/schema'
import { Button } from '../ui/Button'
import { Select } from '../ui/Select'
import { clearDarkFilter, darkFilterStatus, proposedDarkSlot, setDarkFilter, setupDarkFilter } from './darkfilter'
import { roleDevice } from './equipment'
import { filterSlotName } from './filterslots'
import type { EquipmentSetup } from './roles'
import { useWatchedDevices } from './useEquipment'

// Dark filter relation of the Equipment Setup: which slot of the setup's Filter Wheel holds an opaque blank, chosen from the
// slots the wheel reports, None by default and never chosen by itself; a slot whose name says it is dark is only proposed.
// A designation whose slot the wheel now names otherwise is flagged until it is cleared or kept for the new name, and while
// the wheel does not report its slots the designation is shown with the name it was saved for, read-only.

// Select value of no designation.
const NONE = ''

// Classes of a note of the relation.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-5 text-ink-300'

export interface DarkFilterRelationProps {
	// Active profile.
	readonly profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>
	// Active setup of the profile, with its Filter Wheel assigned.
	readonly setup: Readonly<EquipmentSetup>
}

// Slot of the setup's Filter Wheel the light-blocked frames of the Main Camera move to.
export function DarkFilterRelation({ profile, setup }: DarkFilterRelationProps) {
	const control = useSnapshot(controlRuntime)
	const wheelDevice = roleDevice(setup, 'FILTER_WHEEL', useWatchedDevices())
	const wheelState = wheelDevice && deviceStateOf(control.states, 'wheel', wheelDevice.id)
	const wheel = wheelState?.connected && wheelState.count > 0 ? wheelState : undefined
	const entry = setupDarkFilter(profile)
	const status = darkFilterStatus(entry, wheel)
	const proposed = wheel && !entry ? proposedDarkSlot(wheel.names) : undefined
	// A designated slot the wheel no longer has stays listed, so the select still shows what is saved.
	const slots = wheel ? Array.from({ length: Math.max(wheel.count, entry ? entry.slot + 1 : 0) }, (_, slot) => String(slot)) : []

	// Display text of an option.
	function format(value: string) {
		if (value === NONE) return 'None'
		const slot = Number(value)
		return `${slot + 1}: ${wheel && slot < wheel.count ? filterSlotName(wheel, slot) : (entry?.name ?? '')}`
	}

	// Designates a slot with the name the wheel reports for it, or clears the designation.
	function choose(value: string) {
		if (value === NONE) clearDarkFilter(profileState)
		else if (wheel) setDarkFilter(profileState, Number(value), filterSlotName(wheel, Number(value)))
	}

	return (
		<div className="flex flex-col gap-2">
			{wheel ? (
				<Select label="Opaque slot" className="max-w-64" options={[NONE, ...slots]} value={entry ? String(entry.slot) : NONE} format={format} onChange={choose} />
			) : entry ? (
				<p className="m-0 text-sm leading-5 text-ink-100">{`Slot ${entry.slot + 1}: ${entry.name}`}</p>
			) : (
				<p className={NOTE_CLASS_NAME}>Connect the Filter Wheel to list its filters.</p>
			)}
			{!wheel && entry && <p className={NOTE_CLASS_NAME}>Connect the Filter Wheel to change the dark filter.</p>}
			{proposed !== undefined && wheel && (
				<div className="flex items-center gap-2">
					<p className="m-0 min-w-0 flex-1 text-sm leading-5 text-ink-100">{`Slot ${proposed + 1} is named ${filterSlotName(wheel, proposed)}. Use it?`}</p>
					<Button variant="secondary" onClick={() => setDarkFilter(profileState, proposed, filterSlotName(wheel, proposed))}>
						Use
					</Button>
				</div>
			)}
			{status === 'stale' && entry && wheel && (
				<div className="flex items-center gap-2">
					<span className="min-w-0 flex-1 text-xs leading-5 text-warning">{entry.slot < wheel.count ? `Set for ${entry.name}; the wheel now names slot ${entry.slot + 1} ${filterSlotName(wheel, entry.slot)}.` : `Set for ${entry.name}; the wheel has no slot ${entry.slot + 1} now.`}</span>
					{entry.slot < wheel.count && (
						<Button variant="secondary" title={`Keep slot ${entry.slot + 1} as the dark filter under its new name`} onClick={() => setDarkFilter(profileState, entry.slot, filterSlotName(wheel, entry.slot))}>
							Keep
						</Button>
					)}
					<Button variant="secondary" onClick={() => clearDarkFilter(profileState)}>
						Clear
					</Button>
				</div>
			)}
			<p className={NOTE_CLASS_NAME}>Choose a slot only if it holds an opaque blank. The name of a slot proves nothing. Most wheels are not light-tight: for the best darks, also cover the telescope.</p>
			<p className={NOTE_CLASS_NAME}>Camera Acquisition DARK and BIAS frames and the Dark Library Wizard move the wheel here and back. The focuser never moves, and this slot has no focus offset.</p>
		</div>
	)
}
