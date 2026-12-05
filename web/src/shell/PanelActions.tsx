import { cn } from 'cn'
import { createContext, type ReactNode, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { Popover } from '../ui/Popover'
import { fitPanelActions, type PanelAction, panelActionTitle } from './panelActionLayout'

// Actions of a contextual panel's subject in its header: the primary ones beside the title when the title's line has room
// for them, and the others on a row below it, an icon button for each action that fits, in the order given, and a More
// menu at its end listing the others with their names. The content of a panel declares its
// actions with PanelActions wherever it builds them, however deep; the panel gathers them, before its own, into its
// header, so they stay in sight while the content scrolls. Outside a panel, such as in a popover of the status bar,
// PanelActions draws the row in place.

// Side of an icon button, in rem: its size-9.5 class.
const BUTTON_SIZE_REM = 2.375

// Space between two buttons of the row, in rem: its gap-0.5 class.
const BUTTON_GAP_REM = 0.125

// Receives the actions a content declares for the header of its panel.
interface PanelActionsRegistry {
	// Sets the actions declared under `key`, or removes them when undefined; a key keeps its place in the row.
	readonly set: (key: string, actions: readonly PanelAction[] | undefined) => void
}

// Registry of the contextual panel around the content; absent outside a panel.
const PanelActionsContext = createContext<PanelActionsRegistry | undefined>(undefined)

// Actions a panel's content declared, by the key of each declaration, in the order they were first declared.
type DeclaredPanelActions = ReadonlyMap<string, readonly PanelAction[]>

// Registry a contextual panel provides to its content, and the actions its content declared through it.
export function usePanelActionsRegistry(): { readonly registry: PanelActionsRegistry; readonly declared: DeclaredPanelActions } {
	const [declared, setDeclared] = useState<DeclaredPanelActions>(() => new Map())
	const registry = useMemo<PanelActionsRegistry>(
		() => ({
			set(key, actions) {
				setDeclared((previous) => {
					if (!actions && !previous.has(key)) return previous
					const next = new Map(previous)
					if (actions) next.set(key, actions)
					else next.delete(key)
					return next
				})
			},
		}),
		[],
	)

	return { registry, declared }
}

export interface PanelActionsProviderProps {
	// Registry of the panel.
	readonly registry: PanelActionsRegistry
	// Content of the panel.
	readonly children: ReactNode
}

// Gives the content of a contextual panel the registry of its header's actions.
export function PanelActionsProvider({ registry, children }: PanelActionsProviderProps) {
	return <PanelActionsContext value={registry}>{children}</PanelActionsContext>
}

export interface PanelActionsProps {
	// Actions on the subject, in order of priority.
	readonly actions: readonly PanelAction[]
}

// Declares actions of the subject of the panel around it, which shows them in its header; outside a panel, draws them in
// place.
export function PanelActions({ actions }: PanelActionsProps) {
	const registry = useContext(PanelActionsContext)
	const key = useId()

	useLayoutEffect(() => {
		registry?.set(key, actions)
	}, [registry, key, actions])

	useLayoutEffect(() => () => registry?.set(key, undefined), [registry, key])

	return registry ? null : <PanelActionBar actions={actions} />
}

export interface PanelActionBarProps {
	// Actions, in order of priority.
	readonly actions: readonly PanelAction[]
	// Classes of the row, merged after its own.
	readonly className?: string
}

// Returns the side of an action's button and the space between two of them, in CSS pixels at the root's font size.
export function panelActionButtonMetrics(): { readonly size: number; readonly gap: number } {
	const rem = Number(getComputedStyle(document.documentElement).fontSize.replace('px', '')) || 16
	return { size: BUTTON_SIZE_REM * rem, gap: BUTTON_GAP_REM * rem }
}

// Icon button of an action: a submit button of its form when it has one, filled and in the accent color when marked.
export function PanelActionButton({ action }: { readonly action: PanelAction }) {
	return (
		<IconButton
			icon={action.icon}
			badge={action.badge}
			label={panelActionTitle(action)}
			type={action.form ? 'submit' : 'button'}
			form={action.form}
			pressed={action.pressed}
			filled={action.filled}
			disabled={action.disabled}
			onClick={action.onClick}
			className={cn(action.filled && 'text-accent hover:text-accent-hover')}
		/>
	)
}

// Row of icon buttons with a More menu for the actions it has no room for; it takes the width of its parent and fits
// itself again whenever that width changes.
export function PanelActionBar({ actions, className }: PanelActionBarProps) {
	const ref = useRef<HTMLDivElement>(null)
	const [width, setWidth] = useState<number>()
	const [open, setOpen] = useState(false)

	// Measured before paint, so the row never shows buttons it has no room for.
	useLayoutEffect(() => {
		const element = ref.current
		if (!element) return
		setWidth(element.clientWidth)
		const observer = new ResizeObserver(() => setWidth(element.clientWidth))
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	const { size, gap } = panelActionButtonMetrics()
	const { shown, overflow } = width === undefined ? { shown: actions, overflow: [] } : fitPanelActions(actions, width, size, gap)

	// Runs an action of the menu and closes it; a submit action submits its form, since its entry leaves the page with the menu.
	function run(action: PanelAction) {
		setOpen(false)
		if (action.form) (document.getElementById(action.form) as HTMLFormElement | null)?.requestSubmit()
		else action.onClick?.()
	}

	return (
		<div ref={ref} className={cn('flex min-w-0 items-center gap-1', className)}>
			{shown.map((action) => (
				<PanelActionButton key={action.id} action={action} />
			))}
			{overflow.length > 0 && (
				<Popover icon="more" label="More actions" open={open} onOpenChange={setOpen}>
					<div className="-mx-1 flex flex-col">
						{overflow.map((action) => (
							<button
								key={action.id}
								type="button"
								title={panelActionTitle(action)}
								disabled={action.disabled}
								onClick={() => run(action)}
								className={cn(
									'flex cursor-pointer items-center gap-2.5 rounded-sm border-0 bg-transparent px-2 py-1.5 text-left text-sm whitespace-nowrap transition-colors duration-150 hover:bg-base-300 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:text-ink-300 disabled:hover:bg-transparent motion-reduce:transition-none',
									action.pressed ? 'text-accent' : 'text-ink-100',
								)}
							>
								<Icon name={action.icon} badge={action.badge} filled={action.filled} className={cn(action.pressed || action.filled ? 'text-accent' : 'text-ink-200')} />
								{action.label}
							</button>
						))}
					</div>
				</Popover>
			)}
		</div>
	)
}
