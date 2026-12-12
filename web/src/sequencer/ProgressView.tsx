import type { SequencerPlanDetail, SequencerTarget } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatDuration, formatZonedDateTime } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Notice } from '../ui/Notice'
import { ProgressBar } from '../ui/ProgressBar'
import { SectionHeading } from '../ui/SectionHeading'
import { StatusBadge } from '../ui/StatusBadge'
import { Cell, Row, Table } from '../ui/Table'
import { remainingOf } from './plan'
import { RunReport, StopRunButton } from './RunPanel'
import { acquiredOf, lastRunOf, RUN_STATE_LABELS, RUN_STATE_TONES, resetProgress, sequencerState } from './sequencer'

// Progress of a plan of the Sequencer, which a plan that ran opens on: first its latest run, the one going on with its
// reading and Stop, or the last one with how it ended, each target's outcome, and its failures, read from the history
// once the server restarted; then the only place the progress of the blocks shows: for each target, each block as its
// filter, exposure, and binning, with the frames wanted, acquired, and accepted, a bar, and the time of its last frame,
// totals per target and per plan with the exposure still to take, and the resets of a block, a target, or the whole plan.
// Updated live while the plan runs, and readable when nothing runs. Times are those of the active site's zone.

interface ProgressViewProps {
	readonly detail: SequencerPlanDetail
}

// Progress of a plan.
export function ProgressView({ detail }: ProgressViewProps) {
	const [error, setError] = useState<string>()
	const zone = useActiveTimeZone()
	const progress = new Map(detail.progress.map((entry) => [entry.blockId, entry]))
	const acquiredBy = acquiredOf(detail)
	const { plan } = detail
	let wanted = 0
	let acquired = 0
	let left = 0

	for (const target of plan.targets) {
		if (!target.enabled) continue
		left += remainingOf(target, acquiredBy).seconds
		for (const block of target.blocks) {
			if (!block.enabled) continue
			wanted += block.count
			acquired += Math.min(block.count, progress.get(block.id)?.acquired ?? 0)
		}
	}

	async function reset(blockIds?: readonly string[]) {
		setError(await resetProgress(sequencerState, plan.id, blockIds))
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4 text-sm text-ink-200">
			<LastRun planId={plan.id} zone={zone} />
			<section className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<SectionHeading as="h2">Progress</SectionHeading>
					<span className="text-ink-100 tabular-nums">
						{acquired} of {wanted} frames
					</span>
					<span className="max-w-80 min-w-32 flex-1">
						<ProgressBar fraction={wanted === 0 ? 0 : acquired / wanted} tone={wanted > 0 && acquired >= wanted ? 'success' : 'accent'} />
					</span>
					<span className="text-ink-300 tabular-nums">{left === 0 ? 'Complete' : `${formatDuration(left)} of exposure left`}</span>
					<span className="ml-auto">
						<ConfirmButton title={`Reset the progress of ${plan.name}?`} message="Every block of the plan starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive onConfirm={() => void reset()} disabled={detail.progress.length === 0}>
							Reset progress
						</ConfirmButton>
					</span>
				</div>
				{error && <Notice error>{error}</Notice>}
				{plan.targets.map((target) => (
					<TargetProgress key={target.id} target={target} progress={progress} acquired={acquiredBy} zone={zone} onReset={(blockIds) => void reset(blockIds)} />
				))}
			</section>
		</div>
	)
}

interface LastRunProps {
	readonly planId: string
	// IANA zone the times are shown in.
	readonly zone: string
}

// Latest run of a plan, going on or ended; nothing while the plan never ran.
function LastRun({ planId, zone }: LastRunProps) {
	const state = useSnapshot(sequencerState)
	const run = lastRunOf(state, planId)
	if (!run) return null
	const live = 'log' in run && run.endedAt === undefined ? run : undefined

	return (
		<section className="flex max-w-xl flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading as="h2">{live ? 'Run' : 'Last run'}</SectionHeading>
				<StatusBadge tone={RUN_STATE_TONES[run.state]} label={RUN_STATE_LABELS[run.state]} />
			</div>
			<RunReport run={run} zone={zone} />
			{live && <StopRunButton run={live} />}
		</section>
	)
}

interface TargetProgressProps {
	readonly target: SequencerTarget
	readonly progress: ReadonlyMap<string, SequencerPlanDetail['progress'][number]>
	// Frames acquired per block id.
	readonly acquired: Readonly<Record<string, number>>
	// IANA zone the times are shown in.
	readonly zone: string
	readonly onReset: (blockIds: readonly string[]) => void
}

// Columns of the progress of the blocks of a target; the numbers aligned to the end.
const BLOCK_COLUMNS = [
	'Filter',
	{ key: 'exposure', label: 'Exposure', numeric: true },
	{ key: 'binning', label: 'Bin', numeric: true },
	{ key: 'acquired', label: 'Acquired', numeric: true },
	{ key: 'accepted', label: 'Accepted', numeric: true },
	{ key: 'bar', label: '', className: 'w-32' },
	'Last frame',
	{ key: 'reset', label: '' },
] as const

// Progress of the blocks of a target.
function TargetProgress({ target, progress, acquired: acquiredBy, zone, onReset }: TargetProgressProps) {
	const blocks = target.blocks.filter((block) => block.enabled)
	const wanted = blocks.reduce((sum, block) => sum + block.count, 0)
	const acquired = blocks.reduce((sum, block) => sum + Math.min(block.count, progress.get(block.id)?.acquired ?? 0), 0)
	const { seconds } = remainingOf(target, acquiredBy)

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<span className="font-medium text-ink-100">{target.name}</span>
				<span className="tabular-nums">
					{acquired} of {wanted}
				</span>
				<span className="text-ink-300 tabular-nums">{!target.enabled ? 'Disabled' : seconds === 0 ? 'Complete' : `${formatDuration(seconds)} left`}</span>
				<span className="ml-auto">
					<ConfirmButton
						title={`Reset the progress of ${target.name}?`}
						message="Its blocks start again from no frame. The frames on disk stay."
						confirmLabel="Reset"
						destructive
						onConfirm={() => onReset(target.blocks.map((block) => block.id))}
						disabled={!target.blocks.some((block) => progress.has(block.id))}
					>
						Reset
					</ConfirmButton>
				</span>
			</div>
			<Table columns={BLOCK_COLUMNS} className="shrink-0">
				{target.blocks.map((block) => {
					const entry = progress.get(block.id)
					const count = entry?.acquired ?? 0
					return (
						<Row key={block.id}>
							<Cell className={block.enabled ? 'whitespace-nowrap text-ink-100' : 'whitespace-nowrap text-ink-300'}>
								{block.filter ?? 'No filter'}
								{!block.enabled && ' · disabled'}
							</Cell>
							<Cell numeric>{block.exposure} s</Cell>
							<Cell numeric>{block.binning}</Cell>
							<Cell numeric>
								{count} / {block.count}
							</Cell>
							<Cell numeric>{entry?.accepted ?? 0}</Cell>
							<Cell>
								<ProgressBar fraction={Math.min(1, count / block.count)} tone={count >= block.count ? 'success' : 'accent'} />
							</Cell>
							<Cell className="whitespace-nowrap text-ink-300">{entry ? formatZonedDateTime(entry.updatedAt, zone, false) : 'No frame yet'}</Cell>
							<Cell className="text-right">
								<ConfirmButton title="Reset the progress of the block?" message="The block starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive size="sm" onConfirm={() => onReset([block.id])} disabled={!entry}>
									Reset
								</ConfirmButton>
							</Cell>
						</Row>
					)
				})}
			</Table>
		</div>
	)
}
