import { cn } from 'cn'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Field, inputClassName } from './Field'

export interface SelectProps<T extends string> {
	readonly label?: string
	readonly options: readonly T[]
	readonly value: T
	readonly onChange: (value: T) => void
	readonly className?: string
	// Display text of an option; the option itself when absent.
	readonly format?: (value: T) => string
	// Why an option cannot be chosen, shown under it; undefined for an available option.
	readonly disabledReason?: (value: T) => string | undefined
	// Whether the whole control is disabled.
	readonly disabled?: boolean
	// Tooltip and name of the trigger when it has no visible label, such as a rate select in a tool bar; the label otherwise.
	readonly title?: string
	// Heading of the group an option belongs to, shown once above each run of options of the same group; options of a
	// group must be consecutive. Ungrouped when absent.
	readonly group?: (value: T) => string
}

// Largest height of the open list, in pixels (the max-h-88 default).
export const LIST_MAX_HEIGHT = 352

// Height of an option of the list, in pixels: its 8 px padding above and below and its 20 px line.
const OPTION_HEIGHT = 36

// Position of a list lifted out of the clipping ancestors of its trigger, such as the scrolling frame of a table: fixed in
// the viewport against the trigger, in viewport pixels, at least as wide as it and as wide as its options.
interface LiftedList {
	readonly left: number
	readonly minWidth: number
	readonly top?: number
	readonly bottom?: number
}

// Returns the vertical range, in viewport pixels, in which content around element is visible: the
// viewport narrowed by every clipping ancestor, so a list opened near the edge of a scrolling panel
// is not clipped by it. A panel that scrolls clips its content even while it fits and has nothing to
// scroll yet; the ancestors of a fixed element, such as a dialog, do not clip it.
function visibleRange(element: HTMLElement): { top: number; bottom: number } {
	let top = 0
	let bottom = window.innerHeight

	for (let parent = element.parentElement; parent; parent = parent.parentElement) {
		const { overflowY, position } = getComputedStyle(parent)

		if (overflowY !== 'visible') {
			const rect = parent.getBoundingClientRect()
			top = Math.max(top, rect.top)
			bottom = Math.min(bottom, rect.bottom)
		}

		if (position === 'fixed') break
	}

	return { top, bottom }
}

// Side and room of the list a trigger opens: above it when there is less than 280 px below it and more above; the height
// available on that side, in pixels, less the 4 px gap and a small margin (available, which may be negative where a
// clipping ancestor ends at the trigger, such as a table of one row), and the same never below about three options (room).
export function listPlacement(trigger: HTMLElement): { readonly up: boolean; readonly room: number; readonly available: number } {
	const rect = trigger.getBoundingClientRect()
	const range = visibleRange(trigger)
	const below = range.bottom - rect.bottom
	const above = rect.top - range.top
	const up = below < 280 && above > below
	const available = (up ? above : below) - 12
	return { up, room: Math.max(120, available), available }
}

// Select-only combobox (WAI-ARIA) with a custom listbox, so the open list matches the theme. Where the scrolling frame
// around it, such as a table's, would clip the list to fewer rows than its options, the list is lifted out of it.
export function Select<T extends string>({ label, options, value, onChange, className, format = String, disabledReason, disabled = false, group, title }: SelectProps<T>) {
	const [open, setOpen] = useState(false)
	const [active, setActive] = useState(-1)
	const [up, setUp] = useState(false)
	// Height available to the open list on its side, in pixels; undefined keeps the default maximum.
	const [room, setRoom] = useState<number>()
	// Where the open list stands when its trigger's clipping ancestors leave it less room than its options need; absent when
	// it opens under or over its trigger inside them.
	const [lifted, setLifted] = useState<LiftedList>()
	const rootRef = useRef<HTMLDivElement>(null)
	const triggerRef = useRef<HTMLButtonElement>(null)
	const listRef = useRef<HTMLUListElement>(null)
	const typed = useRef({ text: '', time: 0 })
	const selectedIndex = options.indexOf(value)

	function openList(at: number = Math.max(0, selectedIndex)) {
		const trigger = triggerRef.current

		if (trigger) {
			const placement = listPlacement(trigger)
			const wanted = Math.min(LIST_MAX_HEIGHT, options.length * OPTION_HEIGHT + 8)

			if (placement.available >= wanted) {
				setUp(placement.up)
				setRoom(placement.room)
				setLifted(undefined)
			} else {
				// Lifted out of what clips it: placed against the viewport alone.
				const rect = trigger.getBoundingClientRect()
				const below = window.innerHeight - rect.bottom
				const above = rect.top
				const liftUp = below < wanted && above > below
				setUp(liftUp)
				setRoom(Math.max(120, (liftUp ? above : below) - 12))
				setLifted({ left: rect.left, minWidth: rect.width, ...(liftUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }) })
			}
		}

		setActive(at)
		setOpen(true)
	}

	function close(refocus: boolean) {
		setOpen(false)
		if (refocus) triggerRef.current?.focus()
	}

	function choose(index: number) {
		const option = options[index]
		if (option === undefined || disabledReason?.(option)) return
		if (option !== value) onChange(option)
		close(true)
	}

	function typeAhead(key: string) {
		const now = Date.now()
		const state = typed.current
		state.text = (now - state.time > 600 ? '' : state.text) + key.toLowerCase()
		state.time = now

		const from = open ? active : selectedIndex
		const offset = state.text.length > 1 ? 0 : 1

		for (let k = 0; k < options.length; k++) {
			const index = (((from + offset + k) % options.length) + options.length) % options.length

			const option = options[index]

			if (option !== undefined && format(option).toLowerCase().startsWith(state.text)) {
				if (open) setActive(index)
				else choose(index)
				return
			}
		}
	}

	function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
		const { key } = e
		const printable = key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey

		if (!open) {
			if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
				e.preventDefault()
				openList()
			} else if (key === 'Home' || key === 'End') {
				e.preventDefault()
				openList(key === 'Home' ? 0 : options.length - 1)
			} else if (printable) {
				typeAhead(key)
			}

			return
		}

		if (key === 'ArrowDown') {
			e.preventDefault()
			setActive(Math.min(active + 1, options.length - 1))
		} else if (key === 'ArrowUp') {
			e.preventDefault()
			if (e.altKey) choose(active)
			else setActive(Math.max(active - 1, 0))
		} else if (key === 'Home') {
			e.preventDefault()
			setActive(0)
		} else if (key === 'End') {
			e.preventDefault()
			setActive(options.length - 1)
		} else if (key === 'Enter' || key === ' ') {
			e.preventDefault()
			choose(active)
		} else if (key === 'Escape') {
			// Also keeps an enclosing dialog from closing.
			e.preventDefault()
			close(true)
		} else if (key === 'Tab') {
			if (active >= 0 && active !== selectedIndex) choose(active)
			setOpen(false)
		} else if (printable) {
			typeAhead(key)
		}
	}

	useEffect(() => {
		if (!open) return

		function handlePointerDown(e: MouseEvent) {
			if (e.target instanceof Node && !rootRef.current?.contains(e.target)) setOpen(false)
		}

		document.addEventListener('mousedown', handlePointerDown)
		return () => document.removeEventListener('mousedown', handlePointerDown)
	}, [open])

	// A lifted list stands where its trigger was when it opened: a scroll of anything but the list, or a resize, closes it.
	useEffect(() => {
		if (!open || !lifted) return

		function handleMove(e: Event) {
			if (e.target instanceof Node && listRef.current?.contains(e.target)) return
			setOpen(false)
		}

		window.addEventListener('scroll', handleMove, true)
		window.addEventListener('resize', handleMove)
		return () => {
			window.removeEventListener('scroll', handleMove, true)
			window.removeEventListener('resize', handleMove)
		}
	}, [open, lifted])

	useEffect(() => {
		if (open && active >= 0) listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
	}, [open, active])

	return (
		<Field label={label} className={cn('min-w-0 flex-1', className)}>
			<div ref={rootRef} className="relative">
				<button
					ref={triggerRef}
					type="button"
					role="combobox"
					title={title ?? label}
					disabled={disabled}
					onClick={() => (open ? close(false) : openList())}
					onKeyDown={handleKeyDown}
					className={cn(inputClassName, 'flex cursor-pointer items-center gap-2 pr-9 text-left select-none', open && 'border-accent outline-2 -outline-offset-1 outline-accent')}
				>
					<span className="min-w-0 flex-1 truncate">{format(value)}</span>
					<span className={cn('pointer-events-none absolute top-1/2 right-3.5 size-2 rotate-45 border-r-[1.5px] border-b-[1.5px] border-ink-200 transition-[rotate,margin-top] duration-150', open ? '-mt-0.5 -rotate-135 border-accent' : '-mt-1.5')} />
				</button>
				<ul
					ref={listRef}
					role="listbox"
					tabIndex={-1}
					hidden={!open}
					style={{ ...(room !== undefined && { maxHeight: Math.min(room, LIST_MAX_HEIGHT) }), ...(lifted && { position: 'fixed', left: lifted.left, top: lifted.top, bottom: lifted.bottom, minWidth: lifted.minWidth, width: 'max-content', maxWidth: `calc(100vw - ${lifted.left + 8}px)` }) }}
					className={cn('z-20 m-0 box-border max-h-88 list-none overflow-y-auto overscroll-contain rounded-md border border-line-100 bg-base-200 p-1 text-sm leading-5 shadow-[0_12px_32px_rgb(0_0_0/0.45)]', !lifted && 'absolute inset-x-0', !lifted && (up ? 'bottom-[calc(100%+4px)]' : 'top-[calc(100%+4px)]'))}
				>
					{options.map((option, index) => {
						const reason = disabledReason?.(option)
						const heading = group?.(option)
						const previous = options[index - 1]
						const startsGroup = heading !== undefined && (previous === undefined || group?.(previous) !== heading)

						return [
							startsGroup && (
								<li key={`group:${heading}`} role="presentation" className={cn('px-2 pb-1 text-xs font-medium tracking-wide text-ink-300 uppercase select-none', index > 0 ? 'mt-1 border-t border-line-100 pt-2' : 'pt-1')}>
									{heading}
								</li>
							),
							<li
								key={option}
								data-index={index}
								role="option"
								onMouseDown={(e) => e.preventDefault()}
								onMouseMove={() => active !== index && setActive(index)}
								onClick={() => choose(index)}
								className={cn(
									'flex items-start gap-2 rounded-sm py-2 pr-3 pl-2',
									reason ? 'cursor-not-allowed text-ink-300' : 'cursor-pointer',
									index === active && (index === selectedIndex && !reason ? 'bg-accent-subtle' : 'bg-base-300'),
									!reason && (index === selectedIndex ? 'text-accent' : 'text-ink-100'),
								)}
							>
								<span className={cn('relative h-5 flex-[0_0_16px]', index === selectedIndex && "after:absolute after:top-1 after:left-2 after:h-3 after:w-1 after:rotate-45 after:border-r-2 after:border-b-2 after:border-accent after:content-['']")} />
								<span className="flex min-w-0 flex-col">
									<span>{format(option)}</span>
									{reason && <span className="text-xs leading-4">{reason}</span>}
								</span>
							</li>,
						]
					})}
				</ul>
			</div>
		</Field>
	)
}
