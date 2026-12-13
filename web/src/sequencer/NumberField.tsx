import { useEffect, useState } from 'react'
import { Checkbox } from '../ui/Checkbox'
import { fieldLabelClassName } from '../ui/Field'
import { NumberInput } from '../ui/NumberInput'

// Number of the Sequencer's editor that may be absent, such as a trigger, a limit, or an exposure through one filter.

export interface NumberFieldProps {
	// Label above the field.
	readonly label: string
	// Value, or absent for none, such as a trigger that never fires or a limit that does not apply.
	readonly value?: number
	// Value the field takes when it is checked while it has none.
	readonly fallback: number
	readonly min: number
	readonly max: number
	readonly step?: number
	// Unit drawn inside the field's right end.
	readonly suffix?: string
	readonly onChange: (value: number | undefined) => void
}

// Number of the editor that may be absent, such as a trigger or a limit: a stepper field under its label, which is a
// checkbox checked while the value is set, so the field keeps the whole width of its column. Unchecked, the field is
// disabled and keeps the last value, which checking it again restores.
export function NumberField({ label, value, fallback, min, max, step, suffix, onChange }: NumberFieldProps) {
	const [last, setLast] = useState(value ?? fallback)

	// Keeps the last value set, here or elsewhere, such as by Copy from profile.
	useEffect(() => {
		if (value !== undefined) setLast(value)
	}, [value])

	return (
		<div className="flex min-w-0 flex-col gap-1">
			<Checkbox label={label} className={fieldLabelClassName} checked={value !== undefined} onChange={(on) => onChange(on ? last : undefined)} />
			<NumberInput value={value ?? last} min={min} max={max} step={step} suffix={suffix} disabled={value === undefined} onChange={onChange} />
		</div>
	)
}
