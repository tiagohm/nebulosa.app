import { cn } from 'cn'
import type { ComponentProps } from 'react'
import { Icon, type IconName } from './Icon'

// Labelled button of a toolbar: an icon and its word, as tall as the icon buttons beside it, for a control whose icon
// alone would not say what it does. Pressed while it is on or its menu is open. A toolbar that may lack the room for the
// words hides them by a class of its own (labelClassName), and the button then needs a title that names it.

export interface ToolbarButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
	// Icon before the word.
	readonly icon: IconName
	// Word of the button.
	readonly label: string
	// Whether a toggle is on or its menu is open; plain buttons leave it unset.
	readonly pressed?: boolean
	// Whether the button opens a menu, which adds a chevron after the word.
	readonly menu?: boolean
	// Classes of the word, such as one that hides it while the toolbar is too narrow for words.
	readonly labelClassName?: string
}

// Toolbar button with an icon and a word.
export function ToolbarButton({ icon, label, pressed = false, menu = false, labelClassName, className, type = 'button', ...props }: ToolbarButtonProps) {
	return (
		<button
			type={type}
			className={cn(
				'flex h-9.5 flex-none cursor-pointer items-center gap-1.5 rounded-sm border-0 px-2 text-sm whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-300 motion-reduce:transition-none',
				pressed ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-200 hover:bg-base-300/70 hover:text-ink-100',
				className,
			)}
			{...props}
		>
			<Icon name={icon} className="size-5 flex-none" />
			<span className={labelClassName}>{label}</span>
			{menu && <Icon name="stepForward" className="size-3 flex-none rotate-90" />}
		</button>
	)
}
