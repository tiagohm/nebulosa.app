import { cn } from 'cn'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { IconButton } from '../ui/IconButton'
import { SectionHeading } from '../ui/SectionHeading'
import type { PanelAction } from './panelActionLayout'
import { PanelActionBar, PanelActionsProvider, usePanelActionsRegistry } from './PanelActions'

// Collapsible right-hand panel of a workspace with the controls of its current context. On wide screens
// it is a docked column that takes no space when collapsed; on narrow screens it slides over the
// workspace as a drawer, or, for a live content that asked for it, opens as a sheet under that content, which then
// shrinks to stay in sight. The panel only presents controls: collapsing or replacing it never stops what
// those controls started, so it holds no operational state of its own. While docked and open it carries
// data-docked-panel, which the notification toasts read to stay beside it. A new title means a new subject, such as
// another tool, so the content scrolls back to its top instead of opening at the previous subject's position. The
// actions on the subject, those its content declares with PanelActions and then the panel's own, are icon buttons on a
// row of their own under the title, which keeps its line to itself; the row is left out when there is none.

export interface ContextualPanelProps {
	// Heading of the panel's current content.
	readonly title: string
	// Actions on the subject of the content, shown on the header's row of actions after those the content declares.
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
	// Hides the panel.
	readonly onClose: () => void
	// Controls of the current context; scrolls vertically when taller than the panel.
	readonly children: ReactNode
}

// Right-hand panel of a workspace.
export function ContextualPanel({ title, actions, aside, open, docked, sheet = false, onClose, children }: ContextualPanelProps) {
	const drawer = !docked && !sheet
	const content = useRef<HTMLDivElement>(null)
	const { registry, declared } = usePanelActionsRegistry()
	const allActions = ([] as readonly PanelAction[]).concat(...declared.values(), actions ?? [])

	useLayoutEffect(() => {
		content.current?.scrollTo({ top: 0 })
	}, [title])

	return (
		<>
			{drawer && open && <button type="button" title="Close panel" onClick={onClose} className="absolute inset-0 z-20 cursor-default border-0 bg-scrim/60 p-0" />}
			<aside
				inert={!open}
				data-docked-panel={docked && open ? '' : undefined}
				onKeyDown={(e) => !docked && e.key === 'Escape' && onClose()}
				className={cn(
					'flex-none overflow-hidden bg-base-000 motion-reduce:transition-none',
					docked
						? cn('h-full border-line-100 transition-[width] duration-200', open ? 'w-80 border-l xl:w-88' : 'w-0')
						: sheet
							? cn('w-full border-line-100 transition-[height] duration-200', open ? 'h-1/2 border-t' : 'h-0')
							: cn('absolute inset-y-0 right-0 z-30 w-[min(20rem,calc(100%-3rem))] border-l border-line-100 shadow-[-16px_0_48px_rgb(0_0_0/0.45)] transition-transform duration-200', open ? 'translate-x-0' : 'translate-x-full'),
				)}
			>
				<div className={cn('flex h-full flex-col', docked ? 'w-80 xl:w-88' : 'w-full')}>
					<header className="flex flex-none flex-col border-b border-line-100">
						<div className={cn('flex flex-none items-center gap-2 pr-2 pl-4', allActions.length > 0 ? 'h-10' : 'h-12')}>
							<h2 className="m-0 min-w-0 flex-1 truncate text-xs font-semibold tracking-[0.08em] text-ink-200 uppercase">{title}</h2>
							{aside}
							<IconButton icon="close" label="Hide panel" onClick={onClose} />
						</div>
						{allActions.length > 0 && <PanelActionBar actions={allActions} className="px-2 pb-1" />}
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
