import type { ReactNode } from 'react'
import { tv } from 'tailwind-variants'
import { SectionHeading } from './SectionHeading'

// The readout of a panel or a tool: the one reading read from across the room, in the large readout type with tabular
// figures. A stacked readout puts an optional name above the figure and what it is below; a headed readout puts the
// figure at the end of a section heading. A panel that lays its reading out otherwise still writes it as a ReadoutFigure.

// The figure, plain, or muted while it is no current measurement (nothing yet, stale, not monitoring).
const figure = tv({
	base: 'm-0 text-3xl leading-9 font-semibold tracking-[-0.01em] wrap-break-word tabular-nums',
	variants: {
		muted: {
			true: 'text-ink-300',
			false: 'text-ink-100',
		},
	},
	defaultVariants: {
		muted: false,
	},
})

export interface ReadoutFigureProps {
	// Whether the figure is no current measurement, shown muted.
	readonly muted?: boolean
	// Whether the figure is announced when it changes, for a result computed from what the operator enters; a live
	// reading that ticks on its own is not.
	readonly announced?: boolean
	// The reading with its unit, or a word for its absence.
	readonly children: ReactNode
}

// The large figure of a reading.
export function ReadoutFigure({ muted = false, announced = false, children }: ReadoutFigureProps) {
	const Figure = announced ? 'output' : 'p'
	return <Figure className={figure({ muted })}>{children}</Figure>
}

export interface ReadoutProps extends ReadoutFigureProps {
	// Name of the reading above its figure; absent when the caption says what it is.
	readonly label?: string
	// What the reading is, its state in words, or how or when it was measured, below its figure; absent when the label
	// says it.
	readonly caption?: ReactNode
	// Tooltip of the reading, such as how it is measured; absent for a reading its label or caption explains.
	readonly title?: string
}

// A reading stacked over what it is.
export function Readout({ label, caption, title, muted, announced, children }: ReadoutProps) {
	return (
		<div title={title} className="flex min-w-0 flex-col gap-0.5">
			{label && <span className="text-xs leading-4 text-ink-300">{label}</span>}
			<ReadoutFigure muted={muted} announced={announced}>
				{children}
			</ReadoutFigure>
			{caption && <p className="m-0 text-xs leading-4 text-ink-300 tabular-nums">{caption}</p>}
		</div>
	)
}

export interface HeadedReadoutProps {
	// Heading of the section the reading leads, before it.
	readonly label: string
	// The reading in another unit or how it was measured, under the figure; absent for none.
	readonly caption?: ReactNode
	// The reading with its unit.
	readonly children: ReactNode
}

// A reading at the end of its section heading, such as the count or the measurement a result section leads with.
export function HeadedReadout({ label, caption, children }: HeadedReadoutProps) {
	return (
		<div className="flex flex-wrap items-baseline justify-between gap-x-3">
			<SectionHeading>{label}</SectionHeading>
			<div className="ml-auto flex flex-col items-end gap-0.5">
				<ReadoutFigure>{children}</ReadoutFigure>
				{caption && <p className="m-0 text-xs leading-4 text-ink-300 tabular-nums">{caption}</p>}
			</div>
		</div>
	)
}
