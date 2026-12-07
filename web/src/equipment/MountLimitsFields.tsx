import type { ReactNode } from 'react'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { TextInput } from '../ui/TextInput'
import type { Draft, DraftProblems, MountLimitField } from './draft'

// Limits of a mount in the editor of its equipment in the Inventory: the minimum and maximum altitude and declination the
// server holds every slew of the mount to, and stops its tracking at, on top of the horizon of the observing site the
// mount reports. Each is optional, typed in degrees; a blank one is not declared. Nothing here commands the mount.

// Text of a limit left blank.
const UNDECLARED = 'Not declared'

// Label of each limit field.
const LABELS: Readonly<Record<MountLimitField, string>> = {
	minimumAltitude: 'Minimum altitude',
	maximumAltitude: 'Maximum altitude',
	minimumDeclination: 'Minimum declination',
	maximumDeclination: 'Maximum declination',
}

export interface MountLimitsFieldsProps {
	// Draft edited.
	readonly draft: Draft
	// Changes fields of the draft.
	readonly onEdit: (patch: Partial<Draft>) => void
	// Problems shown under their fields.
	readonly problems: DraftProblems
	// Called when the focus leaves a limit field, after which its problem is shown.
	readonly onLeave: () => void
	// Field with its problem under it.
	readonly checked: (problem: string | undefined, field: ReactNode) => ReactNode
}

// Limit fields of a mount, with what they apply to.
export function MountLimitsFields({ draft, onEdit, problems, onLeave, checked }: MountLimitsFieldsProps) {
	// Field of one limit.
	const field = (name: MountLimitField) => checked(problems[name], <TextInput key={name} label={LABELS[name]} suffix="°" inputMode="decimal" placeholder={UNDECLARED} invalid={problems[name] !== undefined} value={draft[name]} onBlur={onLeave} onChange={(e) => onEdit({ [name]: e.target.value })} />)

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading>Limits</SectionHeading>
			<div className="grid grid-cols-2 gap-3">
				{field('minimumAltitude')}
				{field('maximumAltitude')}
				{field('minimumDeclination')}
				{field('maximumDeclination')}
			</div>
			<Notice>Every slew of the mount, and its tracking, keeps inside these limits and above the horizon of the observing site it reports; 0° applies without a minimum altitude. Tracking that reaches one is stopped. Altitudes are geometric, declinations of date.</Notice>
		</section>
	)
}
