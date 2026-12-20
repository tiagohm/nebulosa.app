import { cn } from 'cn'
import { type ReactNode, useId, useState } from 'react'
import { Field, InputSuffix, inputClassName, suffixPadding } from './Field'
import { displayValue, isNumberText, parseNumberText, snapToStep } from './numberinput.step'

export interface NumberInputProps {
	readonly label?: string
	// Value shown; undefined shows an empty field (absence, never zero), which the + button and Arrow Up start from the
	// minimum, else 0.
	readonly value: number | undefined
	readonly onChange: (value: number) => void
	// Example shown while the field is empty.
	readonly placeholder?: string
	readonly min?: number
	readonly max?: number
	readonly step?: number
	readonly className?: string
	readonly classNames?: {
		readonly input?: string
	}
	readonly disabled?: boolean
	// Unit drawn inside the right end of the field, such as "mm" or "µm"; shown as written, never uppercased.
	readonly suffix?: string
}

const stepButtonClassName =
	'flex flex-[0_0_38px] cursor-pointer items-center justify-center border border-line-200 bg-base-300 p-0 text-base leading-none text-ink-100 transition-colors duration-150 not-disabled:hover:bg-accent-subtle not-disabled:hover:text-accent disabled:cursor-not-allowed disabled:bg-base-200 disabled:text-ink-300'

// Look of the text field between the step buttons: square corners against the buttons, centered tabular figures,
// raised while focused so its focus ring is drawn over the buttons; disabled, the background of the disabled buttons, so
// the field reads as one with them.
export const stepperInputClassName = cn(inputClassName, 'relative flex-1 rounded-none text-center font-mono tabular-nums focus:z-1 disabled:bg-base-200')

// Look of the step buttons of a field that is disabled as a whole: the quiet border of a disabled text field, so the
// buttons and the field between them read as one disabled control.
const disabledFrameButtonClassName = 'border-line-100'

// Props of the frame of a numeric field.
export interface StepperFrameProps {
	// Whether the − button is disabled, such as at the minimum or with nothing to step.
	readonly decreaseDisabled: boolean
	// Whether the + button is disabled.
	readonly increaseDisabled: boolean
	// Steps the value down.
	readonly onDecrease: () => void
	// Steps the value up.
	readonly onIncrease: () => void
	// Text field and its unit suffix, between the buttons.
	readonly children: ReactNode
	// Whether the whole field is disabled, which gives the buttons the border of the disabled text field; false by default.
	readonly disabled?: boolean
}

// Frame of a numeric field: the − and + step buttons around its text field, kept out of the Tab order since the arrow
// keys step the field.
// Shared by NumberInput and the fields that keep their text as typed, such as the Calculator's.
export function StepperFrame({ decreaseDisabled, increaseDisabled, onDecrease, onIncrease, children, disabled = false }: StepperFrameProps) {
	return (
		<div className="flex h-9.5 items-stretch">
			<button type="button" tabIndex={-1} title="Decrease" disabled={decreaseDisabled} onClick={onDecrease} className={cn(stepButtonClassName, 'rounded-l-sm border-r-0', disabled && disabledFrameButtonClassName)}>
				−
			</button>
			<div className="relative flex min-w-0 flex-1">{children}</div>
			<button type="button" tabIndex={-1} title="Increase" disabled={increaseDisabled} onClick={onIncrease} className={cn(stepButtonClassName, 'rounded-r-sm border-l-0', disabled && disabledFrameButtonClassName)}>
				+
			</button>
		</div>
	)
}

// Numeric field with − and + step buttons, a unit suffix, and Arrow Up and Down stepping. It is a text field with the
// decimal keypad, so the value is always written with a dot, whatever the browser's locale; a typed comma is read as
// the decimal dot. A field of whole non-negative values (an integer step and a minimum of zero or more), such as a TCP
// port, opens the digits keypad instead, which has neither a dot nor a minus sign. Its label names the text field.
export function NumberInput({ label, value, onChange, placeholder, min, max, step = 1, className, classNames, disabled, suffix }: NumberInputProps) {
	// Text being typed; undefined shows the committed value.
	const [draft, setDraft] = useState<string>()
	const id = useId()

	function commit(next: number) {
		onChange(snapToStep(next, step, min, max))
	}

	// Steps the value by delta steps; an empty field takes the minimum, else 0, whichever way it steps.
	function stepBy(delta: number) {
		commit(value === undefined ? (min ?? 0) : value + delta * step)
	}

	return (
		<Field label={label} htmlFor={id} className={className}>
			<StepperFrame disabled={disabled} decreaseDisabled={!!disabled || value === undefined || (min !== undefined && value <= min)} increaseDisabled={!!disabled || (value !== undefined && max !== undefined && value >= max)} onDecrease={() => stepBy(-1)} onIncrease={() => stepBy(1)}>
				<input
					id={id}
					type="text"
					inputMode={Number.isInteger(step) && min !== undefined && min >= 0 ? 'numeric' : 'decimal'}
					disabled={disabled}
					placeholder={placeholder}
					value={draft ?? (value === undefined ? '' : String(displayValue(value, step, min, max)))}
					onChange={(e) => {
						const text = e.target.value
						if (!isNumberText(text)) return
						setDraft(text)
						const typed = parseNumberText(text)
						if (typed !== undefined) commit(typed)
					}}
					onKeyDown={(e) => {
						if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
						e.preventDefault()
						setDraft(undefined)
						stepBy(e.key === 'ArrowUp' ? 1 : -1)
					}}
					onBlur={() => setDraft(undefined)}
					style={suffix ? { paddingRight: suffixPadding(suffix) } : undefined}
					className={cn(stepperInputClassName, classNames?.input)}
				/>
				{suffix && <InputSuffix>{suffix}</InputSuffix>}
			</StepperFrame>
		</Field>
	)
}
