import { cn } from 'cn'
import type { ReactNode } from 'react'

// A tile: a flat Deep Night area with 10 px corners and no border, told from the Nightfall page around it by tone alone,
// that holds one group of readings, such as a device of the Equipment Control overview. It is never placed on a Deep
// Night surface, where nothing would tell it apart, and it never has a shadow. A tile that opens what it shows is a
// button over its whole area, lighter under the pointer and outlined in Ember while focused; it holds no state and
// decides nothing.

// Classes every tile shares.
const TILE = 'flex min-w-0 flex-col gap-2 rounded-md bg-base-000 p-3 text-left'

export interface TileProps {
	// Opens what the tile shows; absent for a tile that is only read.
	readonly onClick?: () => void
	// Tooltip of the tile, such as what choosing it opens; absent for none.
	readonly title?: string
	// Extra classes, such as its place in the layout.
	readonly className?: string
	// The readings of the tile.
	readonly children: ReactNode
}

// Tile of one group of readings.
export function Tile({ onClick, title, className, children }: TileProps) {
	if (!onClick) {
		return (
			<div title={title} className={cn(TILE, className)}>
				{children}
			</div>
		)
	}

	return (
		<button type="button" title={title} onClick={onClick} className={cn(TILE, 'cursor-pointer border-0 text-inherit transition-colors duration-150 hover:bg-base-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent', className)}>
			{children}
		</button>
	)
}
