import { type KeyboardEvent, type MouseEvent, useState } from 'react'
import { type CampaignBuildUp, formatIntegration } from '../../campaigns/campaigns'
import { CHART_TEXT_PX, useFrameWidth } from '../../ui/chart'
import { ChartLegend, LegendItem } from '../../ui/ChartLegend'

// How a campaign's accepted hours built up night by night: one small chart per goal filter (or one of every filter for a
// campaign without goals), each the hours after each night against the dashed line of its goal, on its own scale up to
// the larger of the goal and the hours, so each reads as the way to its own goal. Every chart has the campaign's nights in
// order, one apart whatever the days between them, so the same night lines up in all of them. One crosshair reads the night
// nearest the pointer, or the one the arrow keys move to, in words under the charts: its date and what each filter got
// that night and in all. The Nights table under the charts is their table. Hours are accepted integration.

// Height of a chart and the margins of its plot area, in CSS pixels; the side margins keep the first and last marks whole.
const HEIGHT = 64
const MARGIN = { top: 6, right: 6, bottom: 6, left: 6 } as const

// Head room over the larger of the goal and the hours, as a fraction of it, so neither touches the top.
const HEAD_ROOM = 0.08

// Radius of the mark of a night and of the night the crosshair reads, in CSS pixels.
const MARK_RADIUS = 3
const FOCUSED_RADIUS = 4.5

// Props of the charts.
export interface CampaignBuildUpChartsProps {
	// Build-up of each goal filter, every one over the same nights.
	readonly series: readonly CampaignBuildUp[]
}

// Returns what a night gave every series in words: "2026-12-18 · Ha +1.20 h, 4.20 h in all · OIII +0.00 h, 2.00 h in all".
function nightText(series: readonly CampaignBuildUp[], index: number) {
	const night = series[0]?.nights[index]
	if (!night) return ''
	return [night.night, ...series.map((each) => `${each.label} +${formatIntegration(each.nights[index].added * 3600)}, ${formatIntegration(each.nights[index].total * 3600)} in all`)].join(' · ')
}

// Charts of the build-up of a campaign's goals.
export function CampaignBuildUpCharts({ series }: CampaignBuildUpChartsProps) {
	const [focus, setFocus] = useState<number>()
	const nights = series[0]?.nights ?? []
	const last = nights.length - 1

	// Moves the crosshair with the arrow keys, Home, and End, and leaves with Escape.
	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const moves: Partial<Record<string, number>> = { ArrowLeft: focus === undefined ? last : Math.max(0, focus - 1), ArrowRight: focus === undefined ? 0 : Math.min(last, focus + 1), Home: 0, End: last }
		const next = moves[event.key]

		if (next !== undefined) {
			event.preventDefault()
			setFocus(next)
		} else if (event.key === 'Escape') {
			setFocus(undefined)
		}
	}

	return (
		<div className="flex flex-col gap-2">
			<div tabIndex={0} onKeyDown={onKeyDown} onMouseLeave={() => setFocus(undefined)} className="grid grid-cols-1 gap-x-4 gap-y-3 rounded-sm @xl:grid-cols-2 @4xl:grid-cols-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
				{series.map((each) => (
					<BuildUpChart key={each.key} series={each} focus={focus} onFocus={setFocus} />
				))}
			</div>
			<p className="m-0 min-h-4 text-xs leading-4 text-pretty text-ink-200 tabular-nums">{focus !== undefined ? nightText(series, focus) : `${nights.length} nights, from ${nights[0]?.night} to ${nights.at(-1)?.night}. Point at a night, or focus the charts and use the arrow keys, to read what it added.`}</p>
			<ChartLegend>
				<LegendItem label="hours after each night">
					<line x1={0} x2={16} y1={5} y2={5} stroke="var(--color-axis-1)" strokeWidth={2} />
					<circle cx={8} cy={5} r={MARK_RADIUS} fill="var(--color-axis-1)" />
				</LegendItem>
				{series.some((each) => each.goal !== undefined) && (
					<LegendItem label="goal">
						<line x1={0} x2={16} y1={5} y2={5} stroke="var(--color-ink-300)" strokeDasharray="3 3" />
					</LegendItem>
				)}
			</ChartLegend>
		</div>
	)
}

// Props of the chart of one series.
interface BuildUpChartProps {
	readonly series: CampaignBuildUp
	// Index of the night the crosshair reads; absent for none.
	readonly focus?: number
	// Moves the crosshair to a night, or takes it away.
	readonly onFocus: (index: number | undefined) => void
}

// Chart of the build-up of one series, sized to its container's width, with its name and where it stands above it.
function BuildUpChart({ series, focus, onFocus }: BuildUpChartProps) {
	const [frame, width] = useFrameWidth()
	const { nights, goal } = series
	const count = nights.length
	const total = nights.at(-1)?.total ?? 0
	const top = Math.max(goal ?? 0, total) * (1 + HEAD_ROOM) || 1
	const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right)
	const x = (index: number) => MARGIN.left + (count === 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth)
	const y = (hours: number) => MARGIN.top + (1 - hours / top) * (HEIGHT - MARGIN.top - MARGIN.bottom)
	const reached = goal !== undefined && total >= goal

	// Moves the crosshair to the night nearest the pointer.
	function onMouseMove(event: MouseEvent<HTMLDivElement>) {
		const left = event.clientX - event.currentTarget.getBoundingClientRect().left
		onFocus(count === 1 ? 0 : Math.min(count - 1, Math.max(0, Math.round(((left - MARGIN.left) / plotWidth) * (count - 1)))))
	}

	return (
		<div className="flex min-w-0 flex-col gap-1">
			<div className="flex items-baseline justify-between gap-2 text-xs leading-4">
				<span className="truncate font-medium text-ink-100" title={series.label}>
					{series.label}
				</span>
				<span className="whitespace-nowrap text-ink-300 tabular-nums">{goal === undefined ? formatIntegration(total * 3600) : `${formatIntegration(total * 3600)} of ${formatIntegration(goal * 3600)}${reached ? ' · Reached' : ''}`}</span>
			</div>
			<div ref={frame} onMouseMove={onMouseMove} className="cursor-crosshair">
				{width > 0 && (
					<svg width={width} height={HEIGHT} fontSize={CHART_TEXT_PX} className="block">
						<title>{`Accepted hours of ${series.label} after each night${goal === undefined ? '' : `, against its goal of ${formatIntegration(goal * 3600)}`}`}</title>
						<line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(0)} y2={y(0)} stroke="var(--color-line-200)" />
						{goal !== undefined && <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(goal)} y2={y(goal)} stroke="var(--color-ink-300)" strokeDasharray="3 3" />}
						{focus !== undefined && <line x1={x(focus)} x2={x(focus)} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} stroke="var(--color-ink-300)" />}
						{count > 1 && <polyline points={nights.map((night, index) => `${x(index)},${y(night.total)}`).join(' ')} fill="none" stroke="var(--color-axis-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
						{nights.map((night, index) => (
							<circle key={night.night} cx={x(index)} cy={y(night.total)} r={index === focus ? FOCUSED_RADIUS : MARK_RADIUS} fill="var(--color-axis-1)" stroke={index === focus ? 'var(--color-ink-100)' : 'var(--color-base-000)'} strokeWidth={index === focus ? 1.5 : 2} />
						))}
					</svg>
				)}
			</div>
		</div>
	)
}
