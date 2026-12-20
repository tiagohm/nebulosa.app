import { cn } from 'cn'
import { type KeyboardEvent, type ReactNode, useRef } from 'react'
import { moveIndex } from './navigation'

// Underlined tabs: the views of one subject, such as the tabs of a modal or of the header of a page, the one shown
// underlined in Ember. The strip is one stop of the Tab order, on the tab shown; the arrow keys, Home, and End move to
// and show another one. A strip wider than its room scrolls by itself, so what holds it never scrolls sideways.

export interface TabStripProps<T extends string> {
	// Tabs in display order.
	readonly tabs: readonly T[]
	// Tab shown.
	readonly value: T
	// Label of a tab.
	readonly format: (value: T) => ReactNode
	// Shows a tab.
	readonly onChange: (value: T) => void
	// Whether the strip stands on a line of its own with a rule under all its tabs, as in a modal (the default), or
	// inside a row that draws its own, as the header of a page.
	readonly ruled?: boolean
	// Extra classes, such as its place in the layout.
	readonly className?: string
}

// Strip of underlined tabs.
export function TabStrip<T extends string>({ tabs, value, format, onChange, ruled = true, className }: TabStripProps<T>) {
	const buttons = useRef<(HTMLButtonElement | null)[]>([])

	// Shows and focuses the tab a navigation key moves to.
	function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
		const next = moveIndex(index, tabs.length, event.key)
		if (next === undefined) return
		event.preventDefault()
		buttons.current[next]?.focus()
		onChange(tabs[next])
	}

	return (
		<div className={cn('flex flex-none overflow-x-auto [scrollbar-width:none] sm:gap-1', ruled && 'shadow-[inset_0_-1px_0_var(--color-line-100)]', className)}>
			{tabs.map((tab, index) => {
				const active = tab === value

				return (
					<button
						key={tab}
						ref={(button) => {
							buttons.current[index] = button
						}}
						type="button"
						tabIndex={active ? 0 : -1}
						onClick={() => onChange(tab)}
						onKeyDown={(event) => handleKeyDown(event, index)}
						className={cn(
							'flex h-9 flex-none cursor-pointer items-center border-0 border-b-2 border-solid bg-transparent px-2.5 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-3',
							active ? 'border-accent text-ink-100' : 'border-transparent text-ink-300 hover:text-ink-100',
						)}
					>
						{format(tab)}
					</button>
				)
			})}
		</div>
	)
}
