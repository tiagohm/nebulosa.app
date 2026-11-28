import type { ReactNode } from 'react'

// Legend under a chart: a wrapping line of entries in the caption type, each a small swatch drawn with the chart's own
// stroke, dash, fill, or mark, so a line reads the same in the legend and in the plot, and plain notes beside them.

// Legend of a chart: its entries and notes.
export function ChartLegend({ children }: { readonly children: ReactNode }) {
	return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-300">{children}</div>
}

export interface LegendItemProps {
	// What the swatch stands for.
	readonly label: string
	// The swatch, SVG elements in a 16 × 10 box (viewBox units, which are CSS pixels), centered on y = 5.
	readonly children: ReactNode
	// Tooltip of the entry, such as what the mark is not; absent for one its label explains.
	readonly title?: string
}

// Entry of a legend: its swatch and its label.
export function LegendItem({ label, children, title }: LegendItemProps) {
	return (
		<span title={title} className="inline-flex items-center gap-1.5">
			<svg viewBox="0 0 16 10" className="h-2.5 w-4 flex-none overflow-visible">
				{children}
			</svg>
			{label}
		</span>
	)
}
