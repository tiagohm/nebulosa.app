import type { ReactNode } from 'react'
import { tv } from 'tailwind-variants'
import { Icon, type IconName } from './Icon'

// Alert: one message in a flat box whose left edge and icon take its tone, with the actions that answer it under the
// message, such as the remedies of a problem. A list of alerts reads one message per box, so problems of different
// weights stay apart without a heading over each group.

// Tone of an alert: information, a success, a warning that allows going on, or a problem that blocks it.
export type AlertTone = 'info' | 'success' | 'warning' | 'danger'

// Icon of each tone, so the tone is never carried by the color alone.
const TONE_ICONS: Readonly<Record<AlertTone, IconName>> = { info: 'info', success: 'success', warning: 'warning', danger: 'error' }

// Styles of an alert for each tone.
const alert = tv({
	slots: {
		root: 'flex gap-2 rounded-sm border border-l-2 border-line-100 bg-base-200 px-2.5 py-2 text-sm leading-5 text-pretty text-ink-100',
		icon: 'mt-0.5 size-4',
		body: 'flex min-w-0 flex-1 flex-col gap-1',
	},
	variants: {
		tone: {
			info: { root: 'border-l-info', icon: 'text-info' },
			success: { root: 'border-l-success', icon: 'text-success' },
			warning: { root: 'border-l-warning', icon: 'text-warning' },
			danger: { root: 'border-l-danger', icon: 'text-danger' },
		},
	},
})

export interface AlertProps {
	// Tone of the alert; info by default.
	readonly tone?: AlertTone
	// Message of the alert.
	readonly children: ReactNode
	// Controls under the message that answer it, such as link buttons and a checkbox; absent for none.
	readonly actions?: ReactNode
	readonly className?: string
}

// Alert of a tone with its message and its actions.
export function Alert({ tone = 'info', children, actions, className }: AlertProps) {
	const { root, icon, body } = alert({ tone })

	return (
		<div className={root({ className })}>
			<Icon name={TONE_ICONS[tone]} className={icon()} />
			<div className={body()}>
				<div>{children}</div>
				{actions && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</div>}
			</div>
		</div>
	)
}
