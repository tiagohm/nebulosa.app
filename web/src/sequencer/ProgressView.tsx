import type { CampaignEntry, SequencerBlock, SequencerPlanDetail, SequencerTarget } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { useCampaignMatches, useSetupCampaigns } from '../campaigns/useSetupCampaigns'
import { formatZonedDateTime } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { useFrameWidth } from '../ui/chart'
import { ConfirmButton } from '../ui/ConfirmButton'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { ProgressBar } from '../ui/ProgressBar'
import { SectionHeading } from '../ui/SectionHeading'
import { StatusBadge } from '../ui/StatusBadge'
import { Cell, Row, Table } from '../ui/Table'
import { CampaignLine, targetAim } from './CampaignLine'
import { remainingOf } from './plan'
import { RunReport } from './RunPanel'
import { StopRunButton } from './RunParts'
import { acquiredOf, findRun, formatNightDuration, isLive, lastRunOf, resetProgress, runBadge, sequencerState } from './sequencer'

// Progress of a plan of the Sequencer, which a plan that ran opens on, and the report of its runs: first its latest run, or
// one chosen in the history of the Run panel with the way back to the latest, the one going on with its reading and Stop, or the last one with how long it lasted, why it ended, each target's
// outcome and exposure per filter, and its failures, read from the history once the server restarted; then the only
// place the progress of the blocks shows: for each target, each block as its filter, exposure, and binning, with the
// frames wanted and acquired (and those rejected, when any was), a bar, and the time of its last frame, totals per
// target and per plan with the exposure still to take, and the resets of a block, a target, or the whole plan, held while
// it runs. The bars are in Ember only while the plan runs. Blocks are a table where the view is wide enough, else one
// line each. Updated live while the plan runs, and readable when nothing runs. Times are those of the active site's zone.

// Narrowest width of the view, in CSS pixels, at which the blocks of a target are a table.
const BLOCK_TABLE_WIDTH = 600

interface ProgressViewProps {
	readonly detail: SequencerPlanDetail
	// Run of the history to report in place of the latest, chosen in the history of the Run panel; absent for the latest.
	readonly runId?: string
	// Goes back to the report of the latest run.
	readonly onShowLatest: () => void
	// Seconds what is left takes tonight with the overheads of its frames and its arrivals, as the windows of the saved plan
	// count it; absent while they are not known.
	readonly needed?: number
}

// Progress of a plan.
export function ProgressView({ detail, runId, onShowLatest, needed }: ProgressViewProps) {
	const state = useSnapshot(sequencerState)
	const [error, setError] = useState<string>()
	const [frame, width] = useFrameWidth()
	const zone = useActiveTimeZone()
	const progress = new Map(detail.progress.map((entry) => [entry.blockId, entry]))
	const acquiredBy = acquiredOf(detail)
	const { plan } = detail
	const setupCampaigns = useSetupCampaigns()
	const matches = useCampaignMatches(plan.targets.map(targetAim), setupCampaigns.optics)
	const latest = lastRunOf(state, plan.id)
	const chosen = runId === undefined ? undefined : findRun(state, runId)
	const run = chosen ?? latest
	// Run of the plan going on, which tints the bars and holds the resets, whichever run is reported.
	const live = latest && isLive(latest) ? latest : undefined
	const badge = run && runBadge(run)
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
		<div ref={frame} className="flex min-h-0 flex-1 flex-col gap-6 overflow-auto p-4 text-sm text-ink-200">
			{run && badge && (
				<section className="flex max-w-xl flex-col gap-3">
					<div className="flex flex-wrap items-center gap-2">
						<SectionHeading as="h2">
							{chosen && chosen.runId !== latest?.runId
								? `Run of ${formatZonedDateTime(
										chosen.startedAt,
										zone,
										state.history.some((row) => row.runId !== chosen.runId && formatZonedDateTime(row.startedAt, zone, false) === formatZonedDateTime(chosen.startedAt, zone, false)),
									)}`
								: live && run.runId === live.runId
									? 'Run'
									: 'Last run'}
						</SectionHeading>
						<StatusBadge tone={badge.tone} label={badge.label} />
						{chosen && chosen.runId !== latest?.runId && (
							<LinkButton className="ml-auto text-ink-100 underline" onClick={onShowLatest}>
								Show the latest run
							</LinkButton>
						)}
					</div>
					<RunReport run={run} zone={zone} plan={plan} />
					{live && run.runId === live.runId && <StopRunButton run={live} />}
				</section>
			)}
			<section className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
					<SectionHeading as="h2">{chosen && chosen.runId !== latest?.runId ? 'Progress now' : 'Progress'}</SectionHeading>
					<span className="text-ink-100 tabular-nums">
						{acquired} of {wanted} frames
					</span>
					<span className="max-w-80 min-w-32 flex-1">
						<ProgressBar fraction={wanted === 0 ? 0 : acquired / wanted} tone={wanted > 0 && acquired >= wanted ? 'success' : live ? 'accent' : 'neutral'} />
					</span>
					<span className="text-ink-300 tabular-nums">{left === 0 ? 'Complete' : `${formatNightDuration(left)} of exposure left${needed === undefined ? '' : `, ${formatNightDuration(needed)} with overheads`}`}</span>
					{acquired > 0 && !live && (
						<span className="ml-auto">
							<ConfirmButton title={`Reset the progress of ${plan.name}?`} message="Every block of the plan starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive onConfirm={() => void reset()}>
								Reset progress
							</ConfirmButton>
						</span>
					)}
				</div>
				{error && <Notice error>{error}</Notice>}
				{plan.targets.map((target) => (
					<TargetProgress key={target.id} target={target} progress={progress} acquired={acquiredBy} zone={zone} running={live !== undefined} table={width === 0 || width >= BLOCK_TABLE_WIDTH} campaigns={matches[target.id]} onReset={(blockIds) => void reset(blockIds)} />
				))}
			</section>
		</div>
	)
}

interface TargetProgressProps {
	readonly target: SequencerTarget
	readonly progress: ReadonlyMap<string, SequencerPlanDetail['progress'][number]>
	// Frames acquired per block id.
	readonly acquired: Readonly<Record<string, number>>
	// IANA zone the times are shown in.
	readonly zone: string
	// Campaigns the target's frames count toward through the setup's camera and optics; absent while not known.
	readonly campaigns?: readonly CampaignEntry[]
	// Whether the plan runs, which tints the bars and holds the resets.
	readonly running: boolean
	// Whether the blocks are a table rather than one line each.
	readonly table: boolean
	readonly onReset: (blockIds: readonly string[]) => void
}

// Columns of the progress of the blocks of a target; the numbers aligned to the end.
const BLOCK_COLUMNS = ['Filter', { key: 'exposure', label: 'Exposure', numeric: true }, { key: 'binning', label: 'Bin', numeric: true }, { key: 'acquired', label: 'Acquired', numeric: true }, { key: 'bar', label: '', className: 'w-32' }, 'Last frame', { key: 'reset', label: '' }] as const

// Returns the frames of a block acquired of those wanted, and those rejected when any was: "3 of 10", "3 of 10 · 1 rejected".
function framesText(block: SequencerBlock, acquired: number, accepted: number) {
	return `${acquired} of ${block.count}${accepted < acquired ? ` · ${acquired - accepted} rejected` : ''}`
}

// Progress of the blocks of a target.
function TargetProgress({ target, progress, acquired: acquiredBy, zone, running, table, campaigns, onReset }: TargetProgressProps) {
	const blocks = target.blocks.filter((block) => block.enabled)
	const wanted = blocks.reduce((sum, block) => sum + block.count, 0)
	const acquired = blocks.reduce((sum, block) => sum + Math.min(block.count, progress.get(block.id)?.acquired ?? 0), 0)
	const { seconds } = remainingOf(target, acquiredBy)
	const tone = (block: SequencerBlock, count: number) => (count >= block.count ? 'success' : running ? 'accent' : 'neutral')

	// Reset of the progress of a block, shown only while it has some and the plan does not run.
	const resetBlock = (block: SequencerBlock) =>
		progress.has(block.id) &&
		!running && (
			<ConfirmButton title="Reset the progress of the block?" message="The block starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive size="sm" onConfirm={() => onReset([block.id])}>
				Reset
			</ConfirmButton>
		)

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<span className="font-medium text-ink-100">{target.name}</span>
				<span className="tabular-nums">
					{acquired} of {wanted}
				</span>
				<span className="text-ink-300 tabular-nums">{!target.enabled ? 'Disabled' : seconds === 0 ? 'Complete' : `${formatNightDuration(seconds)} left`}</span>
				{target.blocks.some((block) => progress.has(block.id)) && !running && (
					<span className="ml-auto">
						<ConfirmButton title={`Reset the progress of ${target.name}?`} message="Its blocks start again from no frame. The frames on disk stay." confirmLabel="Reset" destructive onConfirm={() => onReset(target.blocks.map((block) => block.id))}>
							Reset
						</ConfirmButton>
					</span>
				)}
			</div>
			{campaigns && campaigns.length > 0 && <CampaignLine campaigns={campaigns} />}
			{table ? (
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
								<Cell numeric className="whitespace-nowrap">
									{framesText(block, count, entry?.accepted ?? 0)}
								</Cell>
								<Cell>
									<ProgressBar fraction={Math.min(1, count / block.count)} tone={tone(block, count)} />
								</Cell>
								<Cell className="whitespace-nowrap text-ink-300">{entry ? formatZonedDateTime(entry.updatedAt, zone, false) : 'No frame yet'}</Cell>
								<Cell className="text-right">{resetBlock(block)}</Cell>
							</Row>
						)
					})}
				</Table>
			) : (
				<ul className="m-0 flex list-none flex-col gap-3 p-0">
					{target.blocks.map((block) => {
						const entry = progress.get(block.id)
						const count = entry?.acquired ?? 0
						return (
							<li key={block.id} className="flex flex-col gap-1">
								<span className="flex flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
									<span className={block.enabled ? 'text-ink-100' : 'text-ink-300'}>
										{block.filter ?? 'No filter'} · {block.exposure} s · bin {block.binning}
										{!block.enabled && ' · disabled'}
									</span>
									<span className="ml-auto">{framesText(block, count, entry?.accepted ?? 0)}</span>
								</span>
								<ProgressBar fraction={Math.min(1, count / block.count)} tone={tone(block, count)} />
								<span className="flex items-center justify-between gap-3 text-ink-300 tabular-nums">
									<span>{entry ? `Last frame ${formatZonedDateTime(entry.updatedAt, zone, false)}` : 'No frame yet'}</span>
									{resetBlock(block)}
								</span>
							</li>
						)
					})}
				</ul>
			)}
		</div>
	)
}
