import { cn } from 'cn'
import type { ReactNode } from 'react'
import { TOUCH_TARGET_CLASS } from '../ui/Button'
import { Icon } from '../ui/Icon'

// One row of a wizard's list of frame groups (the filters of the Flat Wizard, the exposure groups of the Dark Library
// Wizard): its number and name, then its frame count or what to fix in the danger colour, expanding into its fields and
// commands. Its open state belongs to the list, so adding, moving, or removing a group keeps which rows are open.

export interface GroupDisclosureProps {
	// Number and name of the group.
	readonly title: string
	// Frame count of the group, or what to fix while it is invalid.
	readonly status: string
	// Whether the group has a field to fix, which turns its status to the danger colour.
	readonly invalid: boolean
	// Whether the row is open.
	readonly open: boolean
	// Receives the open state the operator chose.
	readonly onToggle: (open: boolean) => void
	// Fields and commands of the group.
	readonly children: ReactNode
}

// Expandable row of a group.
export function GroupDisclosure({ title, status, invalid, open, onToggle, children }: GroupDisclosureProps) {
	return (
		<details open={open} onToggle={(e) => e.currentTarget.open !== open && onToggle(e.currentTarget.open)} className="border-t border-line-200 first:border-t-0">
			<summary className={cn('flex cursor-pointer list-none items-center gap-2 py-2 select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden', TOUCH_TARGET_CLASS)}>
				<Icon name="stepForward" className="size-3.5 flex-none text-ink-300 transition-transform duration-150 motion-reduce:transition-none [details[open]>summary>&]:rotate-90" />
				<span className="min-w-0 flex-1 truncate text-ink-100 tabular-nums">{title}</span>
				<span className={cn('flex-none text-xs', invalid ? 'text-danger' : 'text-ink-200 tabular-nums')}>{status}</span>
			</summary>
			<div className="flex flex-col gap-2 pb-3">{children}</div>
		</details>
	)
}
