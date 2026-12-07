import { useSnapshot } from 'valtio'
import { controlRuntime, deviceStateOf } from '../equipment-control/control'
import { profileState } from '../profile/profile'
import { DEFAULT_DOME_GEOMETRY, type DomeGeometryEntry, type Profile } from '../profile/schema'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { domeGeometryFromMeasurements, setDomeGeometry, setupDomeGeometry, usableDomeGeometry } from './domegeometry'
import { roleDevice } from './equipment'
import type { EquipmentSetup } from './roles'
import { useWatchedDevices } from './useEquipment'

// Dome geometry relation of the Equipment Setup: the measurements of the setup's Dome and of the Mount inside it, in
// metres, the tolerance the slit is kept within, and how often it is checked, which dome slaving by Nebulosa turns the dome
// with. Each field is saved as it changes; the lengths can be filled from what the dome's driver reports.

// Largest length a field takes, in metres: a dome of a large observatory.
const MAXIMUM_LENGTH = 50

// Classes of a note of the relation.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-5 text-ink-300'

export interface DomeGeometryRelationProps {
	// Active profile.
	readonly profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>
	// Active setup of the profile, with its Dome and Mount assigned.
	readonly setup: Readonly<EquipmentSetup>
}

// Geometry of the setup's Dome around its Mount.
export function DomeGeometryRelation({ profile, setup }: DomeGeometryRelationProps) {
	const control = useSnapshot(controlRuntime)
	const domeDevice = roleDevice(setup, 'DOME', useWatchedDevices())
	const measurements = domeDevice && deviceStateOf(control.states, 'dome', domeDevice.id)?.measurements
	const entry = setupDomeGeometry(profile) ?? DEFAULT_DOME_GEOMETRY

	// Field of a length, in metres.
	const length = (label: string, field: keyof DomeGeometryEntry, min = -MAXIMUM_LENGTH) => <NumberInput label={label} value={entry[field]} min={min} max={MAXIMUM_LENGTH} step={0.01} suffix="m" onChange={(value) => setDomeGeometry(profileState, { [field]: value })} />

	return (
		<div className="flex flex-col gap-3">
			<div className="grid grid-cols-2 gap-3 @lg:grid-cols-3">
				{length('Dome radius', 'radius', 0)}
				{length('North displacement', 'northDisplacement')}
				{length('East displacement', 'eastDisplacement')}
				{length('Up displacement', 'upDisplacement')}
				{length('OTA offset', 'otaOffset')}
			</div>
			<div className="grid grid-cols-2 gap-3 @lg:grid-cols-3">
				<NumberInput label="Tolerance" value={entry.tolerance} min={0.1} max={30} step={0.1} suffix="°" onChange={(tolerance) => setDomeGeometry(profileState, { tolerance })} />
				<NumberInput label="Check every" value={entry.interval} min={1} max={600} step={1} suffix="s" onChange={(interval) => setDomeGeometry(profileState, { interval })} />
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Button variant="secondary" disabled={!measurements} title={measurements ? undefined : 'The dome reports no measurements'} onClick={() => measurements && setDomeGeometry(profileState, domeGeometryFromMeasurements(measurements))}>
					Use the Driver&apos;s Values
				</Button>
			</div>
			{!usableDomeGeometry(setupDomeGeometry(profile)) && <Notice>Enter the dome radius to let Nebulosa turn the dome with the mount.</Notice>}
			<p className={NOTE_CLASS_NAME}>The displacements are of the intersection of the mount&apos;s axes from the centre of the dome, and the OTA offset of the optical axis from that intersection along the declination axis, as INDI&apos;s dome measurements state them.</p>
		</div>
	)
}
