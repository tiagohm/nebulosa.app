import { cn } from 'cn'
import type { ReactNode } from 'react'

// Parts every contextual panel of an operation shares, after its header with the title and the commands: one line that
// says the state of its subject, then the sections with what is changed at every use, then, under a Settings heading,
// the sections that are set once, collapsed with their summaries, the equipment last. The sections themselves are
// CollapsibleSection; this file gives the state line and the heading, so every panel reads in the same order.

// Tone of the state of a panel's subject: nothing runs, it runs, it cannot start, it failed, or it ended well.
export type PanelStateTone = 'idle' | 'running' | 'blocked' | 'failed' | 'done'

// Colour of the dot of each tone.
const TONE_DOTS: Readonly<Record<PanelStateTone, string>> = { idle: 'bg-ink-300', running: 'bg-info', blocked: 'bg-warning', failed: 'bg-danger', done: 'bg-success' }

export interface PanelStateProps {
	// Tone of the state, the colour of its dot; the words always say it too.
	readonly tone: PanelStateTone
	// State in words, such as "Idle" or "Exposing 12 of 40"; one line, cut short with the whole in its tooltip.
	readonly children: string
}

// One-line state of the subject of a contextual panel, first under its header. It is an output, so assistive
// technologies announce it as it changes.
export function PanelState({ tone, children }: PanelStateProps) {
	return (
		<output className="flex flex-none items-center gap-2 border-b border-line-100 px-4 py-2 text-sm leading-5">
			<span className={cn('size-1.5 flex-none rounded-full', TONE_DOTS[tone])} />
			<span title={children} className={cn('min-w-0 truncate', tone === 'idle' ? 'text-ink-300' : tone === 'failed' ? 'text-danger' : 'text-ink-100')}>
				{children}
			</span>
		</output>
	)
}

// Heading of a group of sections of a contextual panel, such as Settings: the sections under it are set once and start
// collapsed, apart from those above it, which change at every use.
export function PanelGroupHeading({ children }: { readonly children: ReactNode }) {
	return <h3 className="m-0 border-b border-line-100 px-4 pt-4 pb-2 text-base leading-5 font-semibold text-ink-100">{children}</h3>
}
