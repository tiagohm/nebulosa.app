import type { SequencerPlanDetail, SequencerTarget } from 'api'
import { useState } from 'react'
import { ConfirmButton } from '../ui/ConfirmButton'
import { Notice } from '../ui/Notice'
import { ProgressBar } from '../ui/ProgressBar'
import { resetProgress, sequencerState } from './sequencer'

// Progress of a plan of the Sequencer, the only place it shows: for each target, each block as its filter, exposure, and
// binning, with the frames wanted, acquired, and accepted, a bar, and the time of its last frame, totals per target and per
// plan, and the resets of a block, a target, or the whole plan. Updated live while the plan runs, and readable when nothing
// runs.

interface ProgressViewProps {
	readonly detail: SequencerPlanDetail
}

// Progress of a plan.
export function ProgressView({ detail }: ProgressViewProps) {
	const [error, setError] = useState<string>()
	const progress = new Map(detail.progress.map((entry) => [entry.blockId, entry]))
	const { plan } = detail
	let wanted = 0
	let acquired = 0

	for (const target of plan.targets) {
		if (!target.enabled) continue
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
		<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 text-sm text-ink-200">
			<div className="flex items-center gap-3">
				<span className="text-ink-100">
					{plan.name}: {acquired} of {wanted} frames
				</span>
				<span className="w-40">
					<ProgressBar fraction={wanted === 0 ? 0 : acquired / wanted} />
				</span>
				<span className="ml-auto">
					<ConfirmButton title="Reset the progress of the plan" message="Every block of the plan starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive onConfirm={() => void reset()} disabled={detail.progress.length === 0}>
						Reset progress
					</ConfirmButton>
				</span>
			</div>
			{error && <Notice error>{error}</Notice>}
			{plan.targets.map((target) => (
				<TargetProgress key={target.id} target={target} progress={progress} onReset={(blockIds) => void reset(blockIds)} />
			))}
		</div>
	)
}

interface TargetProgressProps {
	readonly target: SequencerTarget
	readonly progress: ReadonlyMap<string, SequencerPlanDetail['progress'][number]>
	readonly onReset: (blockIds: readonly string[]) => void
}

// Progress of the blocks of a target.
function TargetProgress({ target, progress, onReset }: TargetProgressProps) {
	const blocks = target.blocks.filter((block) => block.enabled)
	const wanted = blocks.reduce((sum, block) => sum + block.count, 0)
	const acquired = blocks.reduce((sum, block) => sum + Math.min(block.count, progress.get(block.id)?.acquired ?? 0), 0)

	return (
		<section className="flex flex-col gap-1">
			<div className="flex items-center gap-3">
				<span className="font-medium text-ink-100">{target.name}</span>
				<span>
					{acquired} of {wanted}
				</span>
				{!target.enabled && <span className="text-ink-300">Disabled</span>}
				<span className="ml-auto">
					<ConfirmButton title={`Reset the progress of ${target.name}`} message="Its blocks start again from no frame. The frames on disk stay." confirmLabel="Reset" destructive onConfirm={() => onReset(target.blocks.map((block) => block.id))} disabled={!target.blocks.some((block) => progress.has(block.id))}>
						Reset
					</ConfirmButton>
				</span>
			</div>
			<div className="flex flex-col gap-2 text-xs">
				{target.blocks.map((block) => {
					const entry = progress.get(block.id)
					const count = entry?.acquired ?? 0
					return (
						<div key={block.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${block.enabled ? '' : 'text-ink-300'}`}>
							<span className="w-32 flex-none truncate text-ink-100">
								{block.filter ?? 'No filter'} · {block.exposure} s · {block.binning}×
							</span>
							<span className="w-28 flex-none">
								{count} / {block.count}, {entry?.accepted ?? 0} accepted
							</span>
							<span className="min-w-16 flex-1">
								<ProgressBar fraction={Math.min(1, count / block.count)} tone={count >= block.count ? 'success' : 'accent'} />
							</span>
							<span className="text-ink-300">{entry ? `Last ${new Date(entry.updatedAt).toLocaleString()}` : 'No frame yet'}</span>
							<ConfirmButton title="Reset the progress of the block" message="The block starts again from no frame. The frames on disk stay." confirmLabel="Reset" destructive size="sm" onConfirm={() => onReset([block.id])} disabled={!entry}>
								Reset
							</ConfirmButton>
						</div>
					)
				})}
			</div>
		</section>
	)
}
