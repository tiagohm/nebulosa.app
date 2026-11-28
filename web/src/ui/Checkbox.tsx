import { cn } from 'cn'
import { Icon } from './Icon'

// Native checkbox with its label, styled for compact panels. A checked box is a Starlight check mark in a quiet outlined
// box, never an Ember fill: a column of layers or options that are on is a default state, and Ember stays for what is
// chosen, focused, or running.

export interface CheckboxProps {
	// Text next to the box.
	readonly label: string
	// Whether the box is checked.
	readonly checked: boolean
	// Called with the new checked state.
	readonly onChange: (checked: boolean) => void
	// Whether the control is disabled.
	readonly disabled?: boolean
	// Extra classes of the label element.
	readonly className?: string
	// Tooltip of the box and its label, such as what checking it selects.
	readonly title?: string
	// Whether the label is left out, for a box whose column or row already says what it is; its title names it then.
	readonly hideLabel?: boolean
}

// Labeled checkbox. The label is pressable 3.5 px above and below its line, a margin it takes back, so the target grows to
// 24.5 px without moving the layout; on a coarse pointer a labeled box is a 43.75 px row instead, the touch target of the panels'
// section headers. A box whose label is hidden sits in a table row, which sets its height.
export function Checkbox({ label, checked, onChange, disabled, className, title, hideLabel = false }: CheckboxProps) {
	return (
		<label title={title} className={cn('-my-1 flex cursor-pointer items-center gap-2 py-1 text-sm text-ink-200 select-none has-disabled:cursor-not-allowed has-disabled:text-ink-300', !hideLabel && 'pointer-coarse:my-0 pointer-coarse:min-h-12.5', className)}>
			<input
				type="checkbox"
				checked={checked}
				disabled={disabled}
				onChange={(e) => onChange(e.target.checked)}
				className="peer m-0 size-3.5 cursor-pointer rounded-[3px] border border-line-200 bg-base-200 transition-colors duration-150 checked:border-ink-300 hover:border-ink-300 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-line-100 disabled:bg-transparent motion-reduce:transition-none"
			/>
			{!hideLabel && label}
		</label>
	)
}
