import { cn } from 'cn'
import { useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { Icon, type IconName } from '../ui/Icon'
import { useLightDismiss } from '../ui/useLightDismiss'
import { navigate, openWorkspace, routeState, type WorkspaceId } from './route'
import { WORKSPACES, workspaceDefinition } from './workspaces'

// Navigation of a phone held upright, in place of the rail, which would take a seventh of its width: a bar under the
// status bar with the destinations of a night at the telescope and More, a sheet above the bar that lists the others
// and the About page. Switching only changes what is shown. It is not drawn from 640 px, where the rail is.

// Destinations with a place of their own in the bar, in its order; the others are listed under More.
const BAR_WORKSPACES: readonly WorkspaceId[] = ['images', 'sky', 'sequencer', 'equipment']

// Bottom navigation of the application on a phone.
export function BottomNavigation() {
	const { route } = useSnapshot(routeState)
	const [more, setMore] = useState(false)
	const root = useRef<HTMLElement>(null)
	const others = WORKSPACES.filter((workspace) => !BAR_WORKSPACES.includes(workspace.id))
	// More is marked while what is shown is one of the places it lists.
	const inMore = route.workspace === 'about' || others.some((workspace) => workspace.id === route.workspace)

	useLightDismiss(more, root, () => setMore(false))

	// Opens a place listed under More and closes the sheet.
	function open(go: () => void) {
		setMore(false)
		go()
	}

	return (
		<nav ref={root} className="relative flex h-12 flex-none items-stretch border-t border-line-100 bg-base-000 sm:hidden">
			{BAR_WORKSPACES.map((id) => {
				const { label, icon } = workspaceDefinition(id)
				return <BarButton key={id} label={label} icon={icon} active={!more && route.workspace === id} onClick={() => open(() => openWorkspace(routeState, id))} />
			})}
			<BarButton label="More" icon="more" active={more || inMore} onClick={() => setMore(!more)} />
			{more && (
				<ul className="absolute right-2 bottom-full z-30 m-0 mb-1 flex min-w-48 list-none flex-col rounded-md border border-line-100 bg-base-200 p-1 text-sm leading-5 shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
					{others.map(({ id, label, icon }) => (
						<SheetItem key={id} label={label} icon={icon} active={route.workspace === id} onClick={() => open(() => openWorkspace(routeState, id))} />
					))}
					<li className="mx-2 my-1 h-px bg-line-100" />
					<SheetItem label="About" icon="info" active={route.workspace === 'about'} onClick={() => open(() => navigate(routeState, { workspace: 'about' }))} />
				</ul>
			)}
		</nav>
	)
}

// Properties of a place of the bar or of its sheet.
interface PlaceProps {
	// Name of the place.
	readonly label: string
	// Its icon.
	readonly icon: IconName
	// Whether it is shown.
	readonly active: boolean
	// Opens it.
	readonly onClick: () => void
}

// A place of the bar: its icon over its name, in Ember while it is shown.
function BarButton({ label, icon, active, onClick }: PlaceProps) {
	return (
		<button type="button" onClick={onClick} className={cn('flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', active ? 'text-accent' : 'text-ink-300')}>
			<Icon name={icon} className="size-5" />
			<span className={cn('max-w-full truncate px-0.5 text-xs leading-4', active && 'font-medium')}>{label}</span>
		</button>
	)
}

// A place of the sheet of More: its icon beside its name.
function SheetItem({ label, icon, active, onClick }: PlaceProps) {
	return (
		<li>
			<button
				type="button"
				onClick={onClick}
				className={cn('flex w-full cursor-pointer items-center gap-3 rounded-sm border-0 px-2 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent', active ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-100 hover:bg-base-300')}
			>
				<Icon name={icon} className="size-5 flex-none" />
				{label}
			</button>
		</li>
	)
}
