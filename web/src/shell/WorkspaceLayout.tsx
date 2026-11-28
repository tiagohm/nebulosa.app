import { cn } from 'cn'
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { activeProfile, panelOpen, profileState, setPanelOpen } from '../profile/profile'
import { IconButton } from '../ui/IconButton'
import { useLightDismiss } from '../ui/useLightDismiss'
import { ContextualPanel } from './ContextualPanel'
import { navigate, routeState, type WorkspaceId } from './route'
import { NARROW_SCREEN, useMediaQuery, WIDE_SCREEN } from './useMediaQuery'

// Common frame of every workspace: optional tabs spanning the whole workspace (Images keeps its document and camera
// tabs in its content instead, above the viewer they select for, so its full screen takes them along), a header with the title (led in a tool of Tools by the way back to its catalog), the workspace's context controls (such as the Images tool bar)
// and actions, which wrap to a line of their own when they do not fit beside the title, the main content, and the
// collapsible contextual panel. On
// wide screens the panel's visibility is a preference of the active profile, kept per workspace; on
// narrow screens it is a drawer, or a sheet under a live content that asked for one, that starts closed and is never
// persisted. A workspace whose own controls
// show the panel holds that state itself with useWorkspacePanel. On a phone held upright the workspace actions go into
// the header's More actions menu, so the header keeps one line, unless the workspace marks them compact (icon buttons or
// a filter that already fit there), and the title takes the room they leave, cut short with its full name as tooltip.

// Contextual panel content of a workspace.
export interface WorkspacePanel {
	// Heading of the panel.
	readonly title: string
	// Controls of the current context.
	readonly content: ReactNode
	// Actions on the subject of the content, shown in the panel's header before its close button, such as marking the
	// inspected object as a favorite.
	readonly actions?: ReactNode
	// Whether, on narrow screens, the panel is a sheet under the content rather than a drawer over it, for a workspace
	// whose content is a live view its controls change, so both stay in sight while editing.
	readonly sheet?: boolean
}

// Visibility of the contextual panel of a workspace.
export interface WorkspacePanelState {
	// Whether the panel is a docked column (wide screen) rather than a drawer.
	readonly docked: boolean
	// Whether the panel is shown.
	readonly open: boolean
	// Shows or hides the panel: the profile preference while docked, the drawer otherwise.
	readonly setOpen: (open: boolean) => void
}

// Returns the visibility of a workspace's contextual panel. The drawer's state lives in the calling component.
export function useWorkspacePanel(workspace: WorkspaceId): WorkspacePanelState {
	const docked = useMediaQuery(WIDE_SCREEN)
	const profiles = useSnapshot(profileState)
	const [drawerOpen, setDrawerOpen] = useState(false)
	const open = docked ? panelOpen(activeProfile(profiles).settings, workspace) : drawerOpen

	function setOpen(value: boolean) {
		if (docked) setPanelOpen(profileState, workspace, value)
		else setDrawerOpen(value)
	}

	return { docked, open, setOpen }
}

export interface WorkspaceLayoutProps {
	// Workspace the layout belongs to; keys its panel preference.
	readonly workspace: WorkspaceId
	// Workspace name shown in the header.
	readonly title: string
	// Context controls shown after the title, such as an operational mode selector.
	readonly context?: ReactNode
	// Whether the context controls take all the room the title and the actions leave on the header's line, for controls
	// that fit themselves to it (such as the Images tool bar) and so never push the actions to a line of their own.
	readonly contextFill?: boolean
	// Actions shown at the end of the header, before the panel toggle; on a narrow screen, inside the More actions menu.
	readonly actions?: ReactNode
	// Whether the actions stay in the header on a narrow screen, for actions that already fit there, such as icon buttons
	// or a filter; false by default, which moves them into the More actions menu.
	readonly compactActions?: boolean
	// Contextual panel; absent when the workspace has none.
	readonly panel?: WorkspacePanel
	// Visibility of the panel when the workspace's own controls also change it; the layout keeps its own otherwise.
	readonly panelState?: WorkspacePanelState
	// Tabs shown above the header, the content, and the panel, selecting the context all of them show.
	readonly tabs?: ReactNode
	// Main content; fills the remaining space and manages its own scrolling.
	readonly children: ReactNode
}

// Frame of a workspace.
export function WorkspaceLayout({ workspace, title, context, contextFill = false, actions, compactActions = false, panel, panelState, tabs, children }: WorkspaceLayoutProps) {
	const ownPanelState = useWorkspacePanel(workspace)
	const { docked, open, setOpen } = panelState ?? ownPanelState
	const { route } = useSnapshot(routeState)
	// A tool of the Tools workspace leads its title with the way back to the catalog.
	const inTool = workspace === 'tools' && route.workspace === 'tools' && route.tool !== undefined
	// A narrow panel that asked for a sheet stacks under the content instead of sliding over it.
	const sheet = !docked && panel?.sheet === true
	// Whether the actions go into the More actions menu: a narrow screen, and actions that do not already fit.
	const menu = useMediaQuery(NARROW_SCREEN) && !compactActions && !!actions

	// Clips rather than hides its overflow: a hidden box can still be scrolled by script or by focus, and the closed
	// drawer waiting beside it would then pull the workspace sideways.
	const frame = (
		<section className={cn('relative flex min-h-0 min-w-0 flex-1 overflow-clip', sheet && 'flex-col')}>
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<header className="flex min-h-12 flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-100 bg-base-100 px-4 py-1">
					<span className="flex min-w-0 flex-none items-center gap-2 text-sm">
						{inTool && (
							<>
								<button
									type="button"
									title="Back to the Tools catalog"
									onClick={() => navigate(routeState, { workspace: 'tools' })}
									className="-mx-1.5 flex-none cursor-pointer rounded-sm border-0 bg-transparent px-1.5 py-1.5 text-ink-300 pointer-coarse:min-h-12.5 transition-colors duration-150 hover:bg-base-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
								>
									Tools
								</button>
								<span className="flex-none text-ink-300">/</span>
							</>
						)}
						<h1 data-workspace-title tabIndex={-1} title={title} className="m-0 min-w-0 truncate text-sm font-semibold text-ink-100 outline-none">
							{title}
						</h1>
					</span>
					{context && <div className={cn('flex min-w-0 items-center gap-2', contextFill && 'flex-1')}>{context}</div>}
					<div className="ml-auto flex flex-wrap items-center justify-end gap-1">
						{menu ? <ActionsMenu>{actions}</ActionsMenu> : actions}
						{panel && <IconButton icon="panel" label={open ? 'Hide panel' : 'Show panel'} pressed={open} onClick={() => setOpen(!open)} />}
					</div>
				</header>
				<div className="relative min-h-0 flex-1 overflow-hidden">{children}</div>
			</div>
			{panel && (
				<ContextualPanel title={panel.title} actions={panel.actions} open={open} docked={docked} sheet={sheet} onClose={() => setOpen(false)}>
					{panel.content}
				</ContextualPanel>
			)}
		</section>
	)

	if (!tabs) return frame

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
			{tabs}
			{frame}
		</div>
	)
}

// The workspace actions behind the header's More actions button on a narrow screen: a panel under the button with the
// actions one under the other at its width. The actions stay mounted while it is closed (only hidden), so the state
// they own lives on, such as a confirmation dialog or a file input. Opening focuses the first enabled action; a press
// outside, Escape, or a run action closes it, unless the action opened a dialog inside it, which keeps it open until
// the dialog closes.
function ActionsMenu({ children }: { readonly children: ReactNode }) {
	const [open, setOpen] = useState(false)
	const root = useRef<HTMLDivElement>(null)
	const list = useRef<HTMLDivElement>(null)

	useLightDismiss(open, root, (reason) => {
		setOpen(false)
		if (reason === 'escape') root.current?.querySelector('button')?.focus()
	})

	// Focuses the first enabled action once the panel shows.
	useEffect(() => {
		if (open) list.current?.querySelector<HTMLElement>('button:not(:disabled), select, input:not([type=file])')?.focus()
	}, [open])

	// Closes the menu once an action has run (after the click is committed), unless the action opened a dialog inside it.
	function ran(event: MouseEvent<HTMLDivElement>) {
		if (!(event.target instanceof Element) || !event.target.closest('button:not(:disabled)')) return
		setTimeout(() => {
			if (!list.current?.querySelector('dialog[open]')) setOpen(false)
		})
	}

	return (
		<div ref={root} className="relative flex">
			<IconButton icon="more" label="More actions" pressed={open} onClick={() => setOpen(!open)} />
			<div ref={list} onClick={ran} className={cn('absolute top-full right-0 z-30 mt-1 flex w-max max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2 rounded-md border border-line-100 bg-base-200 p-3 shadow-[0_12px_32px_rgb(0_0_0/0.45)] *:flex-col *:items-stretch', !open && 'hidden')}>
				{children}
			</div>
		</div>
	)
}

export interface EmptyStateProps {
	// Short statement of the state.
	readonly title: string
	// Explanation of the state or of how to leave it.
	readonly description?: ReactNode
	// Action that resolves the state, such as a button.
	readonly action?: ReactNode
}

// Centered message for a workspace or panel with nothing to show yet.
export function EmptyState({ title, description, action }: EmptyStateProps) {
	return (
		<div className="flex w-full h-full flex-col items-center justify-center gap-3 p-6 text-center">
			<p className="m-0 text-sm font-medium text-ink-100">{title}</p>
			{description && <p className="m-0 max-w-sm text-sm leading-5 text-ink-300">{description}</p>}
			{action}
		</div>
	)
}
