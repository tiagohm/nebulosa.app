import { cn, type ClassValue } from 'cn'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { inputClassName } from './Field'
import { Icon, type IconName } from './Icon'
import { IconButton } from './IconButton'
import { useLightDismiss } from './useLightDismiss'

// Toolbar icon button that opens a small floating panel of controls below it; with a text, a field-height button showing
// the icon and the text, like the trigger of a select, for a choice summarized in a form; or a button of the caller's
// own, such as a labelled toolbar button or the button of a menu. The panel is fixed to the
// viewport, so no scrolling or clipping ancestor of the toolbar cuts it, and is mounted only while open: whatever state
// its content keeps is discarded when it closes. It takes the width of its content, at most the viewport's less the gutters,
// and starts at the left edge of the button, moved left as far as it needs to stay inside the viewport. It closes when
// the button is pressed again, on a press outside both, on Escape (unless a control inside it handled the key first,
// such as an open select), when the window resizes, and when anything but the panel scrolls, which would leave it
// apart from its button.

// Smallest distance kept between the panel and the edges of the viewport, in CSS pixels.
const VIEWPORT_GUTTER = 16

// Distance between the button and the panel, in CSS pixels.
const PANEL_GAP = 4

export interface PopoverProps {
	// Icon of the button.
	readonly icon: IconName
	// Name of the button, shown as its tooltip, and heading of the panel.
	readonly label: string
	// What the button shows beside the icon, such as the choice made; absent for an icon button.
	readonly text?: string
	// Button drawn in place of the popover's own, given whether the panel is shown and what shows or hides it; the icon
	// and the text are then unused.
	readonly trigger?: (open: boolean, toggle: () => void) => ReactNode
	// Whether the panel is shown.
	readonly open: boolean
	// Called to show or hide the panel.
	readonly onOpenChange: (open: boolean) => void
	// Whether the button is disabled; a disabled popover closes.
	readonly disabled?: boolean
	// Controls of the panel, mounted only while it is open.
	readonly children: ReactNode
	// Classes of the root, merged after its own.
	readonly className?: ClassValue
}

// Position of the panel in the viewport, in CSS pixels.
interface PanelPosition {
	// Distance from the top of the viewport.
	readonly top: number
	// Distance of the left edge of the button from the left of the viewport, where the panel starts when it fits.
	readonly anchor: number
	// Distance from the left of the viewport, once the panel was measured; absent before.
	readonly left?: number
}

// Icon button with a floating panel.
export function Popover({ icon, label, text, trigger, open, onOpenChange, disabled = false, children, className }: PopoverProps) {
	const rootRef = useRef<HTMLSpanElement>(null)
	const panelRef = useRef<HTMLDivElement>(null)
	const [position, setPosition] = useState<PanelPosition>()

	// Places the panel under the button; its left edge is settled once its width is known.
	function show() {
		const rect = rootRef.current?.getBoundingClientRect()
		if (!rect) return
		setPosition({ top: rect.bottom + PANEL_GAP, anchor: rect.left })
		onOpenChange(true)
	}

	// Keeps the panel inside the viewport by its measured width, before it is painted.
	useLayoutEffect(() => {
		const panel = panelRef.current
		if (!open || !panel || !position || position.left !== undefined) return
		const width = panel.getBoundingClientRect().width
		setPosition({ ...position, left: Math.max(VIEWPORT_GUTTER, Math.min(position.anchor, window.innerWidth - width - VIEWPORT_GUTTER)) })
	}, [open, position])

	useEffect(() => {
		if (open && disabled) onOpenChange(false)
	}, [open, disabled, onOpenChange])

	useLightDismiss(open, rootRef, (reason) => {
		onOpenChange(false)
		if (reason === 'escape') rootRef.current?.querySelector('button')?.focus()
	})

	useEffect(() => {
		if (!open) return

		function handleResize() {
			onOpenChange(false)
		}

		// Closes on a scroll of the page or of an ancestor of the button, but not of a list inside the panel.
		function handleScroll(e: Event) {
			if (!(e.target instanceof Node && panelRef.current?.contains(e.target))) onOpenChange(false)
		}

		window.addEventListener('resize', handleResize)
		window.addEventListener('scroll', handleScroll, true)
		return () => {
			window.removeEventListener('resize', handleResize)
			window.removeEventListener('scroll', handleScroll, true)
		}
	}, [open, onOpenChange])

	return (
		<span ref={rootRef} className={cn('flex flex-none', className)}>
			{trigger ? (
				trigger(open, () => (open ? onOpenChange(false) : show()))
			) : text === undefined ? (
				<IconButton icon={icon} label={label} pressed={open} disabled={disabled} onClick={() => (open ? onOpenChange(false) : show())} />
			) : (
				<button type="button" title={label} disabled={disabled} onClick={() => (open ? onOpenChange(false) : show())} className={cn(inputClassName, 'flex cursor-pointer items-center gap-2 text-left select-none', open && 'border-accent outline-2 -outline-offset-1 outline-accent')}>
					<Icon name={icon} className="size-4 flex-none text-ink-200" />
					<span className="min-w-0 flex-1 truncate">{text}</span>
				</button>
			)}
			{open && position && (
				<div ref={panelRef} style={{ top: position.top, left: position.left ?? position.anchor }} className="min-w-fit fixed z-30 box-border flex max-w-[calc(100vw-32px)] flex-col gap-2 rounded-md border border-line-100 bg-base-200 p-3 text-sm shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
					<h4 className="m-0 text-xs font-medium text-ink-100">{label}</h4>
					{children}
				</div>
			)}
		</span>
	)
}
