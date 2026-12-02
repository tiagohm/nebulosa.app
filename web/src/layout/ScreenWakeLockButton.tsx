import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { browserWakeLock, screenWakeLock } from '../shell/wakelock'
import { Icon } from '../ui/Icon'

// Toggle of the top bar that keeps the screen of this browser awake, so a phone or tablet beside the rig keeps showing
// the session. It is tinted only while the browser holds the lock, and its tooltip says in words whether the screen is
// kept awake, or that the browser released or refused the lock it was asked for. A browser without the Screen Wake Lock
// API, such as one reaching the server over plain HTTP, does not show it.

export interface ScreenWakeLockButtonProps {
	// Classes of the button, shared with the other buttons of the bar.
	readonly className: string
}

// Returns the tooltip of the button, which states whether the screen is kept awake.
function titleOf(enabled: boolean, held: boolean) {
	if (!enabled) return 'Keep screen awake: off'
	return held ? 'Keep screen awake: on' : 'Keep screen awake: released by the browser'
}

// Button that turns the screen wake lock of this browser on and off; renders nothing where the browser has none.
export function ScreenWakeLockButton({ className }: ScreenWakeLockButtonProps) {
	const { enabled, held } = useSnapshot(screenWakeLock)

	if (!browserWakeLock()) return null

	return (
		<button type="button" title={titleOf(enabled, held)} className={cn(className, held && 'bg-accent-subtle text-accent hover:bg-accent-subtle hover:text-accent')} onClick={() => (screenWakeLock.enabled = !enabled)}>
			<Icon name="screenAwake" />
		</button>
	)
}
