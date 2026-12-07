import type { ReactNode } from 'react'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { TextInput } from '../ui/TextInput'
import type { Draft, DraftProblems, MountLimitField } from './draft'

// Limits of a mount in the editor of its equipment in the Inventory: the minimum and maximum altitude and declination the
// server holds every slew of the mount to, and stops its tracking at, on top of the horizon of the observing site the
// mount reports, and how far a German mount may track past the meridian on its side of the pier before its tracking is
// stopped, with why it is not judged for the device of the mount when it is not. Each is optional, typed in degrees or
// minutes; a blank one is not declared. Nothing here commands the mount.

// Text of a limit left blank.
const UNDECLARED = 'Not declared'

// Label of each limit field.
const LABELS: Readonly<Record<MountLimitField, string>> = {
	minimumAltitude: 'Minimum altitude',
	maximumAltitude: 'Maximum altitude',
	minimumDeclination: 'Minimum declination',
	maximumDeclination: 'Maximum declination',
	pastMeridianMinutes: 'Past the meridian',
}

// Unit of each limit field.
const SUFFIXES: Readonly<Record<MountLimitField, string>> = {
	minimumAltitude: '°',
	maximumAltitude: '°',
	minimumDeclination: '°',
	maximumDeclination: '°',
	pastMeridianMinutes: 'min',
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
	// Why the limit past the meridian is not judged for the device of the mount now; undefined when it is, or no device
	// of the mount is connected.
	readonly meridianSkipped?: string
}

// Limit fields of a mount, with what they apply to.
export function MountLimitsFields({ draft, onEdit, problems, onLeave, checked, meridianSkipped }: MountLimitsFieldsProps) {
	// Field of one limit.
	const field = (name: MountLimitField) => checked(problems[name], <TextInput key={name} label={LABELS[name]} suffix={SUFFIXES[name]} inputMode="decimal" placeholder={UNDECLARED} invalid={problems[name] !== undefined} value={draft[name]} onBlur={onLeave} onChange={(e) => onEdit({ [name]: e.target.value })} />)

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading>Limits</SectionHeading>
			<div className="grid grid-cols-2 gap-3">
				{field('minimumAltitude')}
				{field('maximumAltitude')}
				{field('minimumDeclination')}
				{field('maximumDeclination')}
				{field('pastMeridianMinutes')}
			</div>
			<Notice>
				Every slew of the mount, and its tracking, keeps inside these limits and above the horizon of the observing site it reports; 0° applies without a minimum altitude. Tracking that reaches one is stopped. Altitudes are geometric, declinations of date. Past the meridian is how far a German equatorial mount
				that reports its pier side may track beyond it on its side of the pier, in minutes of hour angle, negative to stop before it. Tracking stops there, and the Meridian Flip Executor flips before it.
			</Notice>
			{meridianSkipped && <Notice warning>{meridianSkipped}</Notice>}
		</section>
	)
}
