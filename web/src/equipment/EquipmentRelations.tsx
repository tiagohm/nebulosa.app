import { cn } from 'cn'
import type { ReactNode } from 'react'
import { useSnapshot } from 'valtio'
import { DEFAULT_TELESCOPE, type TelescopeOptics } from '../framing/geometry'
import { FieldRows } from '../framing/OpticsFields'
import { EQUIPMENT_FRAMING, EQUIPMENT_FRAMING_ID, GUIDE_FRAMING, GUIDE_FRAMING_ID, missingCameraName, resolveFramingOptics, useFramingContext } from '../framing/resolve'
import { guideCameraRotates, profileState, setGuideCameraRotates, setGuideTelescopeOptics, setMainTelescopeOptics } from '../profile/profile'
import type { Profile } from '../profile/schema'
import { navigate, routeState } from '../shell/route'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { LinkButton } from '../ui/LinkButton'
import { NumberInput } from '../ui/NumberInput'
import { SegmentedControl } from '../ui/SegmentedControl'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { catalogState } from './catalog'
import { CatalogBinding } from './CatalogBinding'
import { DarkFilterRelation } from './DarkFilterRelation'
import { type DeviceView, deviceState, roleDevice } from './equipment'
import { FocusOffsetsRelation } from './FocusOffsetsRelation'
import { isRoleEnd, type RelationDefinition, type RelationEnd, type RelationId, RELATIONS, relationEndLabel } from './relations'
import { type EquipmentSetup, roleDefinition } from './roles'
import { referencedTelescope, referToTelescope, resolveTelescope } from './telescopes'

// Relations tab of the Equipment Setup: one card per relation of RELATIONS, read as its two ends joined by a verb, holding
// every setting that ties them together; a relation waiting for an answer comes first. The main and guide optics hold the
// camera of the Equipment Catalog the camera of the role is bound to (CatalogBinding), which holds for every profile, and
// the telescope it looks through, a telescope of the Equipment Catalog or entered by hand, which no device reports, and
// show the field of view and image scale they give, as the Framing tool resolves the setup's pseudo-framing: the Sky's
// Equipment Setup field of view of a camera uses the optics it looks through, and Guiding the guide optics. The off-axis guider asks once, while the setup has a
// Guide Camera and a Rotator, whether the guide camera turns with the rotator, which guiding and Target Centering need;
// assigning another guide camera or rotator asks again. The focus offsets hold the offset of each filter of the Filter
// Wheel in steps of the Focuser (FocusOffsetsRelation), and the dark filter the slot of the Filter Wheel holding an opaque
// blank, which the light-blocked frames of the Main Camera use (DarkFilterRelation). A relation whose role is not assigned
// says so and leads to the Devices tab.

// Select value of telescope optics entered by hand, which refer to no telescope of the catalog.
const BY_HAND = ''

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
						<CameraBinding role="MAIN_CAMERA" setup={setup} runtime={runtime} onShowDevices={onShowDevices} />
						<TelescopeFields telescope={profile.settings.mainTelescope} onChange={(value) => setMainTelescopeOptics(profileState, value)}>
							Gives the Sky the field of view of the Main Camera and of a manual sensor.
						</TelescopeFields>
						<SetupField guide={false} />
					</>
				)
			case 'guideOptics':
				return (
					<>
						<CameraBinding role="GUIDE_CAMERA" setup={setup} runtime={runtime} onShowDevices={onShowDevices} />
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
	const assignment = isRoleEnd(end) ? setup[end] : undefined
	const unassigned = isRoleEnd(end) && !assignment

	return (
		<span title={unassigned ? 'Not assigned' : assignment?.name || undefined} className={cn('rounded-sm border px-1.5 text-ink-200', unassigned ? 'border-dashed border-line-100 text-ink-300' : 'border-line-100')}>
			{relationEndLabel(end)}
		</span>
	)
}

interface CameraBindingProps {
	// Camera role whose device is bound.
	readonly role: 'MAIN_CAMERA' | 'GUIDE_CAMERA'
	// Active setup of the profile.
	readonly setup: Readonly<EquipmentSetup>
	// Device runtime of the watched connection.
	readonly runtime: DeviceView
	// Shows the Devices tab, where the role is assigned.
	readonly onShowDevices: () => void
}

// Camera of the Equipment Catalog the device of a camera role is bound to, or why there is none to bind.
function CameraBinding({ role, setup, runtime, onShowDevices }: CameraBindingProps) {
	const assigned = setup[role]?.id

	if (assigned === undefined) {
		return (
			<p className={NOTE_CLASS_NAME}>
				Assign a {roleDefinition(role).label} in <LinkButton onClick={onShowDevices}>Devices</LinkButton> to bind it to a camera of the Equipment Catalog.
			</p>
		)
	}

	// Keyed by device, so a change of the assignment resets the binding's messages.
	return <CatalogBinding key={assigned} deviceId={assigned} device={roleDevice(setup, role, runtime)} />
}

interface TelescopeFieldsProps {
	// Saved optics; absent shows the defaults until entered.
	readonly telescope?: Readonly<TelescopeOptics>
	// Saves the whole optics after a change of one field.
	readonly onChange: (optics: TelescopeOptics) => void
	// What the optics are used for.
	readonly children: ReactNode
}

// Telescope optics of the active profile: a telescope of the Equipment Catalog, whose declared aperture and focal length
// are shown and not edited here, or optics entered by hand; the reducer or Barlow is always the profile's. Planning data
// never sent to a device.
function TelescopeFields({ telescope, onChange, children }: TelescopeFieldsProps) {
	const { telescopes } = useSnapshot(catalogState)
	const saved = telescope ?? DEFAULT_TELESCOPE
	const referenced = referencedTelescope(saved, telescopes)
	const current = resolveTelescope(saved, telescopes) ?? saved
	const chosen = saved.telescopeId ?? BY_HAND
	// A referenced telescope stays selectable while archived or deleted, so the reference is shown and can be replaced.
	const options = [BY_HAND, ...telescopes.filter((entry) => !entry.archived || entry.id === chosen).map((entry) => entry.id), ...(chosen !== BY_HAND && !referenced ? [chosen] : [])]
	// Why a field the catalog telescope declares cannot be edited here.
	const declaredReason = referenced && `Declared by ${referenced.name} in the Equipment Catalog`

	// Saves a change of the optics.
	function change(next: Partial<TelescopeOptics>) {
		onChange({ ...current, ...next })
	}

	// Refers to a telescope of the catalog, copying what it declares, or to none, keeping the optics last copied.
	function choose(id: string) {
		onChange(
			referToTelescope(
				current,
				telescopes.find((entry) => entry.id === id),
			),
		)
	}

	// Closes the Equipment Setup and shows the referenced telescope in Settings → Equipment Catalog.
	function editTelescope() {
		if (!referenced) return
		deviceState.open = false
		navigate(routeState, { workspace: 'settings', section: 'equipment-catalog', catalog: 'telescopes', item: referenced.id })
	}

	function format(id: string) {
		if (id === BY_HAND) return 'Entered by hand'
		return telescopes.find((entry) => entry.id === id)?.name ?? 'Deleted telescope'
	}

	const source = referenced ? `${referenced.name} of the Equipment Catalog sets the values it declares.` : chosen !== BY_HAND ? 'Deleted from the Equipment Catalog; these are the values last copied from it.' : undefined

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-end gap-2">
				<Select label="Telescope" className="min-w-0 flex-1" options={options} value={chosen} format={format} onChange={choose} />
				<IconButton icon="edit" label={referenced ? `Edit ${referenced.name} in the Equipment Catalog` : 'Choose a telescope of the catalog to edit it'} disabled={!referenced} onClick={editTelescope} />
			</div>
			<div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1">
				<div title={referenced?.focalLength !== undefined ? declaredReason : undefined}>
					<NumberInput label="Focal length" suffix="mm" value={current.focalLength} min={0} step={1} disabled={referenced?.focalLength !== undefined} onChange={(focalLength) => change({ focalLength })} />
				</div>
				<NumberInput label="Reducer / Barlow" suffix="×" value={current.focalMultiplier} min={0.1} max={10} step={0.01} onChange={(focalMultiplier) => change({ focalMultiplier })} />
				<div title={referenced?.aperture !== undefined ? declaredReason : undefined}>
					<NumberInput label="Aperture" suffix="mm" value={current.aperture} min={0} step={1} disabled={referenced?.aperture !== undefined} onChange={(aperture) => change({ aperture })} />
				</div>
			</div>
			<p className={NOTE_CLASS_NAME}>
				{source && `${source} `}
				{children}
			</p>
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
