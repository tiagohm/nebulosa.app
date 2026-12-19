import { cn } from 'cn'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconButton } from '../ui/IconButton'
import { SectionHeading } from '../ui/SectionHeading'
import { type PanelAction, placePanelActions } from './panelActionLayout'
import { PanelActionBar, PanelActionButton, panelActionButtonMetrics, PanelActionsProvider, usePanelActionsRegistry } from './PanelActions'

// Collapsible right-hand panel of a workspace with the controls of its current context. On wide screens
// it is a docked column that takes no space when collapsed; on narrow screens it slides over the
// workspace as a drawer, or, for a live content that asked for it, opens as a sheet under that content, which then
// shrinks to stay in sight. The panel only presents controls: collapsing or replacing it never stops what
// those controls started, so it holds no operational state of its own. While docked and open it carries
// data-docked-panel, which the notification toasts read to stay beside it. A new title means a new subject, such as
// another tool, so the content scrolls back to its top instead of opening at the previous subject's position. The
// actions on the subject, those its content declares with PanelActions and then the panel's own, are icon buttons: the
// primary ones, such as running the panel's operation and stopping it, beside the title when its line has room for
// them without cutting the title short, and the others on a row under the title, which is left out when there is none.
// A drawer takes the focus when it opens, so Escape closes it, and takes the whole width when its workspace asks to.

// Space between the title, the primary actions, and the close button on the title's line, in rem: its gap-2 class.
const TITLE_LINE_GAP_REM = 0.5

export interface ContextualPanelProps {
	// Heading of the panel's current content.
	readonly title: string
	// Actions on the subject of the content, shown in the header after those the content declares.
	readonly actions?: readonly PanelAction[]
	// Shown beside the title, before the close button: a status of the subject, such as whether its edits are saved, or a
	// control of the panel's tool rather than an action on its subject, such as hiding the overlay of an Images tool.
	readonly aside?: ReactNode
	// Whether the panel is shown.
	readonly open: boolean
	// Whether the panel is docked (wide screen) rather than a drawer or a sheet.
	readonly docked: boolean
	// Whether the undocked panel is a sheet in the layout under the content rather than a drawer over it.
	readonly sheet?: boolean
	// Whether the drawer takes the whole width of the screen.
	readonly wide?: boolean
	// Hides the panel.
	readonly onClose: () => void
	// Controls of the current context; scrolls vertically when taller than the panel.
	readonly children: ReactNode
}

// Right-hand panel of a workspace.
export function ContextualPanel({ title, actions, aside, open, docked, sheet = false, wide = false, onClose, children }: ContextualPanelProps) {
	const drawer = !docked && !sheet
	const content = useRef<HTMLDivElement>(null)
	const { registry, declared } = usePanelActionsRegistry()
	const allActions = ([] as readonly PanelAction[]).concat(...declared.values(), actions ?? [])
	const titleText = useRef<HTMLSpanElement>(null)
	const end = useRef<HTMLDivElement>(null)
	const panel = useRef<HTMLElement>(null)

	// A drawer that opens takes the focus, unless it already holds it, so Escape closes it and the keyboard starts in it.
	useEffect(() => {
		if (drawer && open && !panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true })
	}, [drawer, open])

	// Space the title's line leaves for primary actions beside the title's whole text, CSS pixels; unknown before layout.
	const [room, setRoom] = useState<number>()
	const { size, gap } = panelActionButtonMetrics()
	const placed = placePanelActions(allActions, room ?? Number.NEGATIVE_INFINITY, size, gap)

	useLayoutEffect(() => {
		content.current?.scrollTo({ top: 0 })
	}, [title])

	// Measured before paint and again whenever the line, the title, or what follows it changes width. The title's text is
	// an inline box, which a ResizeObserver does not watch, so a new title measures again through the dependency.
	useLayoutEffect(() => {
		const text = titleText.current
		const closing = end.current
		const line = closing?.parentElement
		if (!text || !closing || !line) return

		function measure() {
			const lineGap = TITLE_LINE_GAP_REM * (Number(getComputedStyle(document.documentElement).fontSize.replace('px', '')) || 16)
			setRoom(closing!.getBoundingClientRect().left - text!.getBoundingClientRect().right - 2 * lineGap)
		}

		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(line)
		observer.observe(closing)
		return () => observer.disconnect()
	}, [title])

	return (
		<>
			{drawer && open && <button type="button" title="Close panel" onClick={onClose} className="absolute inset-0 z-20 cursor-default border-0 bg-scrim/60 p-0" />}
			<aside
				ref={panel}
				tabIndex={-1}
				inert={!open}
				data-docked-panel={docked && open ? '' : undefined}
				onKeyDown={(e) => !docked && e.key === 'Escape' && onClose()}
				className={cn(
					'flex-none overflow-hidden bg-base-000 outline-none motion-reduce:transition-none',
					docked
						? cn('h-full border-line-100 transition-[width] duration-200', open ? 'w-80 border-l xl:w-88' : 'w-0')
						: sheet
							? cn('w-full border-line-100 transition-[height] duration-200', open ? 'h-1/2 border-t' : 'h-0')
							: cn('absolute inset-y-0 right-0 z-30 border-l', wide ? 'w-full' : 'w-[min(20rem,calc(100%-3rem))]', 'border-line-100 shadow-[-16px_0_48px_rgb(0_0_0/0.45)] transition-transform duration-200', open ? 'translate-x-0' : 'translate-x-full'),
				)}
			>
				<div className={cn('flex h-full flex-col', docked ? 'w-80 xl:w-88' : 'w-full')}>
					<header className="flex flex-none flex-col">
						<div className={cn('flex flex-none items-center gap-1 pr-2 pl-4 pt-1 border-b border-line-100', placed.row.length > 0 ? 'h-10' : 'h-12')}>
							<h2 className="m-0 min-w-0 flex-1 truncate text-xs font-semibold tracking-[0.08em] text-ink-200 uppercase">
								<span ref={titleText}>{title}</span>
							</h2>
							{placed.title.length > 0 && (
								<div className="flex flex-none items-center gap-1">
									{placed.title.map((action) => (
										<PanelActionButton key={action.id} action={action} />
									))}
								</div>
							)}
							<div ref={end} className="flex flex-none items-center gap-2">
								{aside}
								<IconButton icon="close" label="Hide panel" onClick={onClose} />
							</div>
						</div>
						{placed.row.length > 0 && <PanelActionBar actions={placed.row} className="px-2 pb-1" />}
					</header>
					<div ref={content} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
						<PanelActionsProvider registry={registry}>{children}</PanelActionsProvider>
					</div>
				</div>
			</aside>
		</>
	)
}

export interface PanelSectionProps {
	// Section heading.
	readonly title: string
	// Section content.
	readonly children: ReactNode
}

// Titled group of controls inside a contextual panel.
export function PanelSection({ title, children }: PanelSectionProps) {
	return (
		<section className="border-b border-line-100 px-4 py-3 last:border-b-0">
			<SectionHeading className="mb-2">{title}</SectionHeading>
			<div className="flex flex-col gap-2 text-sm leading-5 text-ink-200">{children}</div>
		</section>
	)
}
