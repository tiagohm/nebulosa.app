import type { ReactNode } from 'react'
import { tv, type VariantProps } from 'tailwind-variants'
import { type ReadoutSize, ReadoutSizeContext } from './Readout'

// The live quantities of a screen or of a section, as a grid of readouts read from a distance: three to eight of them,
// each a Readout with its name, its figure, and, where a baseline exists, how it stands against the median of the night
// or the run (deviationCaption of ./chart). The grid owns the columns and the size of the figures, so every grid of
// readouts of the app is spaced the same and a narrow one steps down to the Readout Small type as a whole.

// Columns of the grid: the readouts of a row, four going two to a row below 1024 px, where a row of four is too narrow.
const grid = tv({
	base: 'grid min-w-0 gap-x-3 gap-y-2',
	variants: {
		columns: {
			2: 'grid-cols-2',
			3: 'grid-cols-3',
			4: 'grid-cols-2 lg:grid-cols-4',
		},
	},
	defaultVariants: {
		columns: 2,
	},
})

export interface ReadoutGridProps extends VariantProps<typeof grid> {
	// Size of the figures: large (the default) is the Readout type, small the Readout Small type, for a grid whose columns
	// are too narrow for the large one.
	readonly size?: ReadoutSize
	// The readouts, each a Readout.
	readonly children: ReactNode
}

// Grid of readouts.
export function ReadoutGrid({ columns, size = 'large', children }: ReadoutGridProps) {
	return (
		<ReadoutSizeContext value={size}>
			<div className={grid({ columns })}>{children}</div>
		</ReadoutSizeContext>
	)
}
