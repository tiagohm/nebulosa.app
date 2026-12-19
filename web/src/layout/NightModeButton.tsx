import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { nightMode } from '../shell/nightmode'
import { Icon } from '../ui/Icon'

// Toggle of the top bar that draws the chrome of this browser in the red night palette, which spares the dark adaptation
// of the eyes at the telescope; images are only dimmed. It is pressed, and tinted, while the mode is on, and its tooltip
// says in words whether it is.

export interface NightModeButtonProps {
	// Classes of the button, shared with the other buttons of the bar.
	readonly className: string
}

// Button that turns the red night mode of this browser on and off.
export function NightModeButton({ className }: NightModeButtonProps) {
	const { enabled } = useSnapshot(nightMode)

	return (
		<button type="button" title={enabled ? 'Red mode: on' : 'Red mode: off'} className={cn(className, enabled && 'bg-accent-subtle text-accent hover:bg-accent-subtle hover:text-accent')} onClick={() => (nightMode.enabled = !enabled)}>
			<Icon name="moon" />
		</button>
	)
}
