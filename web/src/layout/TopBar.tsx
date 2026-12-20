import { cn } from 'cn'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import logo from '../../assets/nebulosa.ico'
import { ConnectionIndicator } from '../connection/ConnectionIndicator'
import { ObservingSiteMenu } from '../location/ObservingSiteMenu'
import { NotificationButton } from '../notifications/NotificationButton'
import { ProfileMenu } from '../profile/ProfileMenu'
import { CommandPalette, opensPalette } from '../shell/CommandPalette'
import { navigate, routeState } from '../shell/route'
import { Icon } from '../ui/Icon'
import { NightModeButton } from './NightModeButton'
import { ScreenWakeLockButton } from './ScreenWakeLockButton'

// Application top bar: the logo and the name on the left, the command palette in the centre as a field that says what it
// does (also opened by Ctrl+K, ⌘K on macOS; below 1024 px, an icon among those of the right), and on the right the
// observing site switcher, the connection status, which opens Connections, the screen wake lock and red night mode
// toggles, the notification bell, the Settings page button, and the profile switcher, which also opens Profiles and
// Equipment Setup. On a phone held upright, where those no longer fit one row, the logo is left out.

// Classes of the round icon buttons of the right side of the bar.
const ICON_BUTTON_CLASS = 'relative flex size-9 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-ink-200 transition-colors duration-150 hover:bg-base-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

// Top bar of the application window.
export function TopBar() {
	const [palette, setPalette] = useState(false)

	// Opens the command palette on Ctrl+K (⌘K on macOS) while the page has the focus, taking the key from the browser.
	useEffect(() => {
		const open = (event: KeyboardEvent) => {
			if (!opensPalette(event)) return
			event.preventDefault()
			setPalette(true)
		}

		window.addEventListener('keydown', open)
		return () => window.removeEventListener('keydown', open)
	}, [])

	return (
		<header className="box-border flex h-14 flex-none items-center justify-between gap-4 border-b border-line-100 bg-base-000 px-4">
			<div className="flex min-w-0 flex-1 items-center gap-2 max-sm:hidden">
				<img src={logo} alt="" className="size-7 flex-none" />
				<span className="font-mono text-lg leading-8 font-semibold">Nebulosa</span>
			</div>
			<button
				type="button"
				title="Go to a destination, a tool, a setting, or a sky object (Ctrl+K)"
				className="flex h-9 w-72 flex-none cursor-pointer items-center gap-2 rounded-md border border-line-200 bg-base-200 px-3 text-left text-sm text-ink-300 transition-colors duration-150 hover:border-ink-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-lg:hidden"
				onClick={() => setPalette(true)}
			>
				<Icon name="search" className="size-4 flex-none" />
				<span className="min-w-0 flex-1 truncate">Go to…</span>
				<span className="flex-none font-mono text-xs">Ctrl K</span>
			</button>
			<div className="flex min-w-0 flex-1 items-center justify-end gap-2">
				<ObservingSiteMenu />
				<ConnectionIndicator />
				<button type="button" title="Go to (Ctrl+K)" className={cn(ICON_BUTTON_CLASS, 'lg:hidden')} onClick={() => setPalette(true)}>
					<Icon name="search" />
				</button>
				<ScreenWakeLockButton className={ICON_BUTTON_CLASS} />
				<NightModeButton className={ICON_BUTTON_CLASS} />
				<NotificationButton className={ICON_BUTTON_CLASS} />
				<SettingsButton />
				<ProfileMenu />
			</div>
			<CommandPalette open={palette} onClose={() => setPalette(false)} />
		</header>
	)
}

// Gear button opening the Settings page, highlighted while it is shown.
function SettingsButton() {
	const { route } = useSnapshot(routeState)
	const active = route.workspace === 'settings'

	return (
		<button type="button" title="Settings" className={cn(ICON_BUTTON_CLASS, active && 'bg-base-300 text-ink-100')} onClick={() => navigate(routeState, { workspace: 'settings' })}>
			<Icon name="settings" />
		</button>
	)
}
