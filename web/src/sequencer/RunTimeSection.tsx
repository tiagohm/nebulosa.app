import type { SequencerRunSummary } from 'api'
import { formatPercent } from '../format'
import { SectionHeading } from '../ui/SectionHeading'
import { Cell, Row, Table } from '../ui/Table'
import { formatNightDuration, runTime } from './sequencer'

// Where the time of an ended Sequencer run went: its efficiency (the exposure of its light frames over its length), its
// dithers, and the time of each kind of action with its share of the length, the time between the steps last. Shown by
// the report of a run and by the Night Report; nothing for a run that has not ended.

// Props of the section.
export interface RunTimeSectionProps {
	readonly summary: SequencerRunSummary
	// Start and end of the run, Unix ms; endedAt absent while it runs.
	readonly startedAt: number
	readonly endedAt?: number
}

// Time breakdown of a run.
export function RunTimeSection({ summary, startedAt, endedAt }: RunTimeSectionProps) {
	const time = runTime(summary, startedAt, endedAt)
	if (!time) return null

	return (
		<div className="flex flex-col gap-1">
			<SectionHeading>Time</SectionHeading>
			<p className="m-0 text-sm leading-5 text-ink-100 tabular-nums">{`${formatPercent(time.efficiency, 1)} of ${formatNightDuration(time.length / 1000)} exposing (${formatNightDuration(time.exposure)}) · ${summary.dithers} ${summary.dithers === 1 ? 'dither' : 'dithers'}`}</p>
			<Table columns={['Spent on', { key: 'time', label: 'Time', numeric: true }, { key: 'share', label: 'Share', numeric: true }]}>
				{time.shares.map((share) => (
					<Row key={share.kind ?? 'between'}>
						<Cell>{share.label}</Cell>
						<Cell numeric>{formatNightDuration(share.ms / 1000)}</Cell>
						<Cell numeric>{formatPercent(share.share, 1)}</Cell>
					</Row>
				))}
			</Table>
		</div>
	)
}
