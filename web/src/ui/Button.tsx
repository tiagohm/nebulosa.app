import type { ComponentProps } from 'react'
import { tv, type VariantProps } from 'tailwind-variants'

const button = tv({
	base: 'inline-flex cursor-pointer items-center justify-center gap-2 border border-transparent font-medium whitespace-break-spaces transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-transparent disabled:bg-base-300 disabled:text-ink-300',
	variants: {
		variant: {
			primary: 'bg-accent text-on-accent hover:bg-accent-hover',
			secondary: 'border-line-200 bg-transparent text-ink-100 hover:border-ink-300 hover:bg-base-300',
			ghost: 'bg-transparent text-accent hover:bg-accent-subtle',
			// The confirming command of a destructive confirmation, and only that.
			danger: 'bg-danger text-on-accent hover:bg-danger/85',
		},
		size: {
			sm: 'rounded-sm px-3 py-1 text-sm leading-5',
			md: 'rounded-md px-4 py-2 text-sm leading-5 pointer-coarse:min-h-12.5',
		},
	},
	defaultVariants: {
		variant: 'primary',
		size: 'md',
	},
})

// Class of a control that is not a Button but is pressed at the telescope, such as a link, a checkbox row, or a row of a
// wizard: the app's touch target, 43.75 px tall on a coarse pointer (a phone or a tablet, whatever its width), unchanged
// on a fine one. A Button of the default size, an IconButton, and the form controls already have it.
export const TOUCH_TARGET_CLASS = 'pointer-coarse:min-h-12.5'

// Classes of a button of a variant and a size, for an element that acts as one without being a button, such as a link
// that downloads a file.
export const buttonClassName = button

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof button> {}

export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
	return <button type={type} className={button({ variant, size, className })} {...props} />
}
