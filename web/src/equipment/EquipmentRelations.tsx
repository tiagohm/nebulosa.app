import { cn } from 'cn'
import type { ReactNode } from 'react'
import { useSnapshot } from 'valtio'
import { DEFAULT_TELESCOPE, type TelescopeOptics } from '../framing/geometry'
import { FieldRows } from '../framing/OpticsFields'
import { EQUIPMENT_FRAMING, EQUIPMENT_FRAMING_ID, GUIDE_FRAMING, GUIDE_FRAMING_ID, missingCameraName, resolveFramingOptics, useFramingContext } from '../framing/resolve'
import { guideCameraRotates, profileState, setGuideCameraRotates, setGuideTelescopeOptics, setMainTelescopeOptics } from '../profile/profile'
import type { Profile } from '../profile/schema'
import { Button } from '../ui/Button'
import { LinkButton } from '../ui/LinkButton'
import { NumberInput } from '../ui/NumberInput'
import { SegmentedControl } from '../ui/SegmentedControl'
import { StatusBadge } from '../ui/StatusBadge'
import { CameraEquipment } from './CameraEquipment'
import { DarkFilterRelation } from './DarkFilterRelation'
import { DomeGeometryRelation } from './DomeGeometryRelation'
import type { DeviceView } from './equipment'
import { FocusOffsetsRelation } from './FocusOffsetsRelation'
import { equipmentName, inventoryState } from './inventory'
import { isRoleEnd, type RelationDefinition, type RelationEnd, type RelationId, RELATIONS, relationEndLabel } from './relations'
import type { EquipmentSetup } from './roles'
import { TelescopeModelSearch } from './TelescopeModelSearch'
import { TemperatureCompensationRelation } from './TemperatureCompensationRelation'

// Relations tab of the Equipment Setup: one card per relation of RELATIONS, read as its two ends joined by a verb, holding
// every setting that ties them together; a relation waiting for an answer comes first. The main and guide optics hold the
// equipment of the camera of the role (CameraEquipment), shared by every profile, and
// the telescope it looks through, entered by hand or filled from a telescope model, which no device reports, and
// show the field of view and image scale they give, as the Framing tool resolves the setup's pseudo-framing: the Sky's
// Equipment Setup field of view of a camera uses the optics it looks through, and Guiding the guide optics. The off-axis guider asks once, while the setup has a
// Guide Camera and a Rotator, whether the guide camera turns with the rotator, which guiding and Target Centering need;
// assigning another guide camera or rotator asks again. The focus offsets hold the offset of each filter of the Filter
// Wheel in steps of the Focuser (FocusOffsetsRelation), and the dark filter the slot of the Filter Wheel holding an opaque
// blank, which the light-blocked frames of the Main Camera use (DarkFilterRelation), and the dome geometry the measurements
// of the Dome around the Mount that dome slaving by Nebulosa turns it with (DomeGeometryRelation), and the temperature
// compensation how the focus of the Focuser follows the temperature of a thermometer (TemperatureCompensationRelation). A
// relation whose role is not assigned says so and leads to the Devices tab.

// Answers of the question whether the guide camera turns with the rotator.
const ROTATION_ANSWERS = ['yes', 'no'] as const

// Classes of a note of a relation.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-5 text-ink-300'

export interface EquipmentRelationsProps {
	// Active profile.
	readonly profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connection.
	readonly runtime: DeviceView
	// Relations that wait for an answer.
	readonly unanswered: readonly RelationId[]
	// Shows the Devices tab, where a missing role is assigned.
	readonly onShowDevices: () => void
}

// Relation rows of the active setup: those waiting for an answer first, each part in the order of RELATIONS.
export function EquipmentRelations({ profile, setup, runtime, unanswered, onShowDevices }: EquipmentRelationsProps) {
	// Content of each relation's card.
	function content(id: RelationId) {
		switch (id) {
			case 'mainOptics':
				return (
					<>
						<CameraEquipment role="MAIN_CAMERA" setup={setup} runtime={runtime} onShowDevices={onShowDevices} />
						<TelescopeFields telescope={profile.settings.mainTelescope} onChange={(value) => setMainTelescopeOptics(profileState, value)}>
							Gives the Sky the field of view of the Main Camera and of a manual sensor.
						</TelescopeFields>
						<SetupField guide={false} />
					</>
				)
			case 'guideOptics':
				return (
					<>
						<CameraEquipment role="GUIDE_CAMERA" setup={setup} runtime={runtime} onShowDevices={onShowDevices} />
						<TelescopeFields telescope={profile.settings.guideTelescope} onChange={(value) => setGuideTelescopeOptics(profileState, value)}>
							Gives Guiding its arcsecond scale and calibration step, and the Sky the Guide Camera&apos;s field of view; without a focal length, Guiding reports the RMS in pixels. With an off-axis guider, enter the Main Telescope.
						</TelescopeFields>
						<SetupField guide />
					</>
				)
			case 'offAxisGuider':
				return setup.GUIDE_CAMERA && setup.ROTATOR ? (
					<GuideCameraRotation rotates={guideCameraRotates(profile)} />
				) : (
					<p className={NOTE_CLASS_NAME}>
						Applies once a Guide Camera and a Rotator are assigned in <LinkButton onClick={onShowDevices}>Devices</LinkButton>.
					</p>
				)
			case 'focusOffsets':
				return setup.FILTER_WHEEL && setup.FOCUSER ? (
					<FocusOffsetsRelation profile={profile} setup={setup} />
				) : (
					<p className={NOTE_CLASS_NAME}>
						Applies once a Filter Wheel and a Focuser are assigned in <LinkButton onClick={onShowDevices}>Devices</LinkButton>.
					</p>
				)
			case 'domeGeometry':
				return setup.DOME && setup.MOUNT ? (
					<DomeGeometryRelation profile={profile} setup={setup} />
				) : (
					<p className={NOTE_CLASS_NAME}>
						Applies once a Dome and a Mount are assigned in <LinkButton onClick={onShowDevices}>Devices</LinkButton>.
					</p>
				)
			case 'temperatureCompensation':
				return setup.FOCUSER ? (
					<TemperatureCompensationRelation profile={profile} setup={setup} />
				) : (
					<p className={NOTE_CLASS_NAME}>
						Applies once a Focuser is assigned in <LinkButton onClick={onShowDevices}>Devices</LinkButton>.
					</p>
				)
			case 'darkFilter':
				return setup.FILTER_WHEEL ? (
					<DarkFilterRelation profile={profile} setup={setup} />
				) : (
					<p className={NOTE_CLASS_NAME}>
						Applies once a Filter Wheel is assigned in <LinkButton onClick={onShowDevices}>Devices</LinkButton>.
					</p>
				)
		}
	}

	return (
		<div className="flex flex-col gap-3">
			{RELATIONS.toSorted((a, b) => Number(unanswered.includes(b.id)) - Number(unanswered.includes(a.id))).map((relation) => (
				<RelationCard key={relation.id} relation={relation} setup={setup} unanswered={unanswered.includes(relation.id)}>
					{content(relation.id)}
				</RelationCard>
			))}
		</div>
	)
}

interface RelationCardProps {
	// Relation shown.
	readonly relation: RelationDefinition
	// Active setup of the profile, which says whether a role end is assigned.
	readonly setup: Readonly<EquipmentSetup>
	// Whether the relation waits for an answer.
	readonly unanswered: boolean
	// Settings of the relation.
	readonly children: ReactNode
}

// Row of one relation: on the left its name, its two ends one above the other joined by its verb, and Unanswered while it
// waits for an answer; on the right its settings. Below 640 px the ends share one line and the settings follow them.
function RelationCard({ relation: { title, from, verb, to }, setup, unanswered, children }: RelationCardProps) {
	return (
		<section className={cn('grid grid-cols-[13rem_minmax(0,1fr)] gap-x-6 gap-y-3 rounded-md border bg-base-100 p-3 max-sm:grid-cols-1', unanswered ? 'border-warning/60' : 'border-line-100')}>
			<div className="flex flex-col items-start gap-2">
				<h3 className="m-0 text-sm leading-5 font-medium text-ink-100">{title}</h3>
				<div className="flex flex-col items-start gap-1 text-xs leading-5 text-ink-300 max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:gap-x-2">
					<RelationEndChip end={from} setup={setup} />
					<span className="pl-2 max-sm:pl-0">{verb}</span>
					<RelationEndChip end={to} setup={setup} />
				</div>
				{unanswered && <StatusBadge tone="warning" label="Unanswered" />}
			</div>
			<div className="flex min-w-0 flex-col gap-3">{children}</div>
		</section>
	)
}

// Name of an end of a relation; a role end shows its device as the tooltip, and an unassigned one is dashed and says so.
function RelationEndChip({ end, setup }: { readonly end: RelationEnd; readonly setup: Readonly<EquipmentSetup> }) {
	const { equipment } = useSnapshot(inventoryState)
	const assignment = isRoleEnd(end) ? setup[end] : undefined
	const unassigned = isRoleEnd(end) && !assignment

	return (
		<span title={unassigned ? 'Not assigned' : assignment && equipmentName(equipment, assignment.equipmentId)} className={cn('rounded-sm border px-1.5 text-ink-200', unassigned ? 'border-dashed border-line-100 text-ink-300' : 'border-line-100')}>
			{relationEndLabel(end)}
		</span>
	)
}

interface TelescopeFieldsProps {
	// Saved optics; absent shows the defaults until entered.
	readonly telescope?: Readonly<TelescopeOptics>
	// Saves the whole optics after a change of one field.
	readonly onChange: (optics: TelescopeOptics) => void
	// What the optics are used for.
	readonly children: ReactNode
}

// Telescope optics of the active profile, entered by hand or filled from a model of the telescope model catalog (the
// AstroBin equipment database), which copies the aperture and native focal length it declares, in millimeters, and keeps
// the reducer or Barlow. Planning data never sent to a device.
function TelescopeFields({ telescope, onChange, children }: TelescopeFieldsProps) {
	const current = telescope ?? DEFAULT_TELESCOPE

	// Saves a change of the optics.
	function change(next: Partial<TelescopeOptics>) {
		onChange({ ...current, ...next })
	}

	return (
		<div className="flex flex-col gap-2">
			<TelescopeModelSearch onPick={(model) => change({ focalLength: model.focalLength ?? current.focalLength, aperture: model.aperture ?? current.aperture })} />
			<div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1">
				<NumberInput label="Focal length" suffix="mm" value={current.focalLength} min={0} step={1} onChange={(focalLength) => change({ focalLength })} />
				<NumberInput label="Reducer / Barlow" suffix="×" value={current.focalMultiplier} min={0.1} max={10} step={0.01} onChange={(focalMultiplier) => change({ focalMultiplier })} />
				<NumberInput label="Aperture" suffix="mm" value={current.aperture} min={0} step={1} onChange={(aperture) => change({ aperture })} />
			</div>
			<p className={NOTE_CLASS_NAME}>{children}</p>
		</div>
	)
}

// Field of view and image scale the main optics (guide false) or the guide optics give their camera, from the setup's
// pseudo-framing as the Framing tool resolves it, or what it still needs.
function SetupField({ guide }: { readonly guide: boolean }) {
	const context = useFramingContext()
	const framing = guide ? resolveFramingOptics(GUIDE_FRAMING_ID, GUIDE_FRAMING, context) : resolveFramingOptics(EQUIPMENT_FRAMING_ID, EQUIPMENT_FRAMING, context)

	return (
		<div className="flex flex-col gap-1 border-t border-line-100 pt-2">
			<FieldRows field={framing.field} missingCamera={missingCameraName(framing.camera)} />
		</div>
	)
}

// Question whether the Guide Camera of the setup turns with its Rotator, as an off-axis guider behind the rotator does,
// asked while unanswered (rotates undefined) and changeable once answered.
function GuideCameraRotation({ rotates }: { readonly rotates?: boolean }) {
	return (
		<div className="flex flex-col gap-2">
			<p className="m-0 text-sm leading-5 text-ink-100">Does the guide camera turn with the rotator?</p>
			<p className={NOTE_CLASS_NAME}>
				{rotates === undefined ? 'An off-axis guider behind the rotator does. Guiding and Target Centering need the answer before the rotator turns.' : rotates ? 'Guiding turns its calibration with the rotator and checks it with a short pulse.' : 'Guiding keeps its calibration when the rotator turns.'}
			</p>
			{rotates === undefined ? (
				<div className="flex gap-2">
					<Button variant="secondary" onClick={() => setGuideCameraRotates(profileState, true)}>
						Yes
					</Button>
					<Button variant="secondary" onClick={() => setGuideCameraRotates(profileState, false)}>
						No
					</Button>
				</div>
			) : (
				<SegmentedControl className="self-start" options={ROTATION_ANSWERS} value={rotates ? 'yes' : 'no'} format={(answer) => (answer === 'yes' ? 'Yes' : 'No')} onChange={(answer) => setGuideCameraRotates(profileState, answer === 'yes')} />
			)}
		</div>
	)
}
