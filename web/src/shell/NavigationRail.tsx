import { cn } from 'cn'
import { Fragment, type KeyboardEvent, useRef } from 'react'
import { useSnapshot } from 'valtio'
import { useActiveServerIds } from '../equipment/useEquipment'
import { operationsState } from '../operations'
import { activeRuns, sequencerState } from '../sequencer/sequencer'
import { Icon, type IconName } from '../ui/Icon'
import { moveIndex } from '../ui/navigation'
import { railCollapsed, railState } from './rail'
import { navigate, openWorkspace, routeState } from './route'
import { scopedRunningOperations } from './statusbar/selectors'
import { useEquipmentAlerts } from './statusbar/useEquipmentAlerts'
import { ROOMY_SCREEN, useMediaQuery, WIDE_SCREEN } from './useMediaQuery'
import { WORKSPACE_GROUPS, WORKSPACES, type WorkspaceDefinition } from './workspaces'

// Fixed vertical bar on the left that switches between the destinations, in the groups of a night (plan, prepare,
// observe, review) and then those used at any moment, listed in a region that scrolls when the window is short, with the
// rail's own width control and the About page anchored below it. Expanded, each destination is its icon and its name
// under the heading of its group; collapsed, its icon over its name, the groups parted by a line. The width is the
// choice of this browser (rail.ts), and below 1024 px the rail is always collapsed. A phone has no rail: the bottom
// navigation stands in for it. Tonight carries a dot while a Sequencer run or an operation of the profile goes on, and
// Equipment while a device of the setup is not connected or failed, or a warning is open, each with
// the words in its tooltip; the status bar says the rest. Arrow keys, Home, and End move the focus between all of its
// buttons. Switching only changes what is shown.

// Dot of a destination that asks for attention: its signal tone, and the words of its tooltip.
interface RailBadge {
	readonly tone: 'danger' | 'warning' | 'info'
	readonly text: string
}

// Returns the count of a thing in words, such as "1 warning" or "2 warnings".
function counted(count: number, noun: string) {
	return `${count} ${noun}${count === 1 ? '' : 's'}`
}

// Navigation rail of the application.
export function NavigationRail() {
	const { route } = useSnapshot(routeState)
	const { collapsed: choice } = useSnapshot(railState)
	const wide = useMediaQuery(WIDE_SCREEN)
	const roomy = useMediaQuery(ROOMY_SCREEN)
	const collapsed = railCollapsed(choice, wide, roomy)
	const { errors, absent, warnings } = useEquipmentAlerts()
	const runs = activeRuns(useSnapshot(sequencerState)).length
	const operations = scopedRunningOperations(useSnapshot(operationsState).operations, useActiveServerIds()).length
	const navRef = useRef<HTMLElement>(null)
	const tonightBadge: RailBadge | undefined = runs > 0 ? { tone: 'info', text: runs === 1 ? 'a Sequencer run is going on' : `${runs} Sequencer runs are going on` } : operations > 0 ? { tone: 'info', text: `${counted(operations, 'operation')} running` } : undefined
	const equipmentBadge: RailBadge | undefined =
		absent.length > 0 ? { tone: 'danger', text: `${counted(absent.length, 'device')} of the setup not connected` } : errors.length > 0 ? { tone: 'danger', text: counted(errors.length, 'device failure') } : warnings.length > 0 ? { tone: 'warning', text: counted(warnings.length, 'warning') } : undefined

	function handleKeyDown(e: KeyboardEvent<HTMLElement>) {
		const buttons = Array.from(navRef.current?.querySelectorAll('button') ?? [])
		const index = moveIndex(buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length, e.key)
		if (index === undefined) return
		e.preventDefault()
		buttons[index]?.focus()
	}

	const button = ({ id, label, icon }: WorkspaceDefinition) => <RailButton key={id} label={label} icon={icon} collapsed={collapsed} active={route.workspace === id} badge={id === 'equipment' ? equipmentBadge : id === 'tonight' ? tonightBadge : undefined} onClick={() => openWorkspace(routeState, id)} />

	return (
		<nav ref={navRef} onKeyDown={handleKeyDown} className={cn('flex flex-none flex-col overflow-hidden border-r border-line-100 bg-base-000 max-sm:hidden', collapsed ? 'w-20' : 'w-52')}>
			<div className={cn('flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto py-2', collapsed ? 'px-1' : 'px-2')}>
				{WORKSPACE_GROUPS.map((group, index) => (
					<Fragment key={group.id}>
						{collapsed ? index > 0 && <span className="mx-2 my-1 h-px flex-none bg-line-100" /> : <h2 className={cn('m-0 px-3 pb-1 text-xs leading-4 font-medium tracking-[0.08em] text-ink-300 uppercase', index > 0 ? 'pt-3' : 'pt-1')}>{group.label}</h2>}
						{WORKSPACES.filter((workspace) => workspace.group === group.id).map(button)}
					</Fragment>
				))}
				<span className={cn('h-px flex-none bg-line-100', collapsed ? 'mx-2 my-1' : 'mx-3 my-2')} />
				{WORKSPACES.filter((workspace) => workspace.group === undefined).map(button)}
			</div>
			<div className={cn('flex flex-none flex-col gap-1 border-t border-line-100 py-2', collapsed ? 'px-1' : 'px-2')}>
				{wide && <RailButton label={collapsed ? 'Expand' : 'Collapse'} title={collapsed ? 'Show the names beside the icons' : 'Show the icons with their names under them'} icon="panel" collapsed={collapsed} active={false} onClick={() => (railState.collapsed = !collapsed)} />}
				<RailButton label="About" icon="info" collapsed={collapsed} active={route.workspace === 'about'} onClick={() => navigate(routeState, { workspace: 'about' })} />
			</div>
		</nav>
	)
}

// Properties of a button of the navigation rail.
interface RailButtonProps {
	// Name shown beside or under the icon.
	readonly label: string
	// Tooltip that says more than the name; absent for the name alone.
	readonly title?: string
	// Icon of the button.
	readonly icon: IconName
	// Whether the rail is collapsed, which stacks the name under the icon.
	readonly collapsed: boolean
	// Whether the page or destination of the button is shown.
	readonly active: boolean
	// Dot that asks for attention, with its words; absent for none.
	readonly badge?: RailBadge
	// Opens the page or destination of the button.
	readonly onClick: () => void
}

// Icon and name button of the navigation rail, marked while its page or destination is shown.
function RailButton({ label, title, icon, collapsed, active, badge, onClick }: RailButtonProps) {
	return (
		<button
			type="button"
			title={badge ? `${label}: ${badge.text}` : (title ?? label)}
			onClick={onClick}
			className={cn(
				'relative flex flex-none cursor-pointer rounded-md border-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none',
				collapsed ? 'flex-col items-center gap-0.5 px-0 py-1.5' : 'h-9.5 items-center gap-3 px-3 text-left',
				active ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-300 hover:bg-base-300 hover:text-ink-100',
			)}
		>
			{active && <span className="absolute top-2 bottom-2 -left-1 w-1 rounded-full bg-accent" />}
			<span className="relative flex flex-none">
				<Icon name={icon} className="size-5" />
				{badge && <span className={cn('absolute -top-0.5 -right-1 size-2 rounded-full', badge.tone === 'danger' ? 'bg-danger' : badge.tone === 'warning' ? 'bg-warning' : 'bg-info')} />}
			</span>
			<span className={cn('min-w-0 truncate', collapsed ? 'max-w-full px-0.5 text-xs leading-4' : 'text-sm leading-5', active && 'font-medium')}>{label}</span>
		</button>
	)
}
