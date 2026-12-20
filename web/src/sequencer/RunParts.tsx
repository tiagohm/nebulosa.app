import type { SequencerForecast, SequencerRunSnapshot } from 'api'
import { cn } from 'cn'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatClockTime } from '../format'
import { Alert } from '../ui/Alert'
import { Button } from '../ui/Button'
import { DataList, DataRow } from '../ui/DataRow'
import { LinkButton } from '../ui/LinkButton'
import { Modal, ModalActions } from '../ui/Modal'
import { SectionHeading } from '../ui/SectionHeading'
import { TONE_TEXT } from '../ui/StatusBadge'
import { forecastLine } from './forecast'
import { endStepsOf } from './plan'
import { doesStep, sequencerState, stopRun } from './sequencer'

// Parts of a Sequencer run going on that every screen showing it shares, so the Run panel and the report of the
// Sequencer and Tonight tell it the same way: what it expects next, its log, and its Stop, which sends the one command
// that stops a run wherever it is pressed.

// What a run expects next at its target, nearest first, one row per event with when or after what, and its instant,
// marked ≈ when estimated; nothing while the run expects nothing.
export function ComingUp({ forecast, zone }: { readonly forecast: SequencerForecast; readonly zone: string }) {
	if (forecast.length === 0) return null

	return (
		<div className="flex flex-col gap-1">
			<SectionHeading>Coming up</SectionHeading>
			<DataList>
				{forecast.map((event, index) => {
					const line = forecastLine(event, zone)
					return (
						<DataRow key={`${event.kind}-${index}`} label={line.label} title={line.time?.startsWith('≈') ? 'Estimated from the exposures and the overhead of the frames' : undefined}>
							{line.time ? `${line.detail} · ${line.time}` : line.detail}
						</DataRow>
					)
				})}
			</DataList>
		</div>
	)
}

// Entries of a log shown before Show all, newest first: enough for the last steps without a scroll inside the panel's.
const LOG_SHOWN = 10

// Entries of a log, newest first, each warning and error led by its word, the latest LOG_SHOWN until Show all; a note
// while it holds none.
export function RunLog({ entries, zone, heading = 'Log', empty = 'Nothing logged yet.' }: { readonly entries: readonly SequencerRunSnapshot['log'][number][]; readonly zone: string; readonly heading?: string; readonly empty?: string }) {
	const [all, setAll] = useState(false)
	const shown = all ? entries.toReversed() : entries.slice(-LOG_SHOWN).toReversed()

	return (
		<div className="flex flex-col gap-1">
			<SectionHeading>{heading}</SectionHeading>
			{entries.length === 0 ? (
				<p className="m-0 text-xs leading-4 text-ink-300">{empty}</p>
			) : (
				<ol className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs leading-4 tabular-nums">
					{shown.map((entry, index) => (
						<li key={`${entry.at}-${index}`} className="text-ink-200">
							<span className="text-ink-300">{formatClockTime(entry.at, zone, { seconds: true })}</span> {entry.level !== 'info' && <span className={cn('font-medium', entry.level === 'error' ? TONE_TEXT.danger : TONE_TEXT.warning)}>{entry.level === 'error' ? 'Error' : 'Warning'}</span>} {entry.message}
						</li>
					))}
				</ol>
			)}
			{entries.length > LOG_SHOWN && (
				<LinkButton className="self-start text-sm text-ink-100 underline" onClick={() => setAll(!all)}>
					{all ? 'Show the latest' : `Show all ${entries.length}`}
				</LinkButton>
			)}
		</div>
	)
}

export interface StopRunButtonProps {
	readonly run: SequencerRunSnapshot
}

// Stop of a run going on, which asks how, one way per row with what it leaves behind: after the step in flight with the
// end of the plan (its own steps, when the plan it started with is known) or without it, or now; while the run waits,
// which any stop cuts at once, only with the end or leaving everything. Cancel stands apart.
export function StopRunButton({ run }: StopRunButtonProps) {
	const { details } = useSnapshot(sequencerState)
	const [stopping, setStopping] = useState(false)
	const [error, setError] = useState<string>()
	const detail = details[run.planId]
	const end = detail && detail.revision === run.planRevision ? endStepsOf(detail.plan) : undefined
	const waiting = run.step?.kind === 'wait'
	// What the end of the plan does, in words.
	const endText = end === undefined ? 'runs the end of the plan' : end.length === 0 ? 'ends, since the plan has no end steps' : end.map(doesStep).join(', ')

	async function stop(mode: 'afterStep' | 'now', runEnd: boolean) {
		setStopping(false)
		setError(await stopRun(run.runId, mode, runEnd))
	}

	return (
		<div className="flex flex-col gap-1">
			<div>
				<Button variant="secondary" className="text-danger" onClick={() => setStopping(true)} disabled={run.state === 'stopping'}>
					{run.state === 'stopping' ? 'Stopping' : 'Stop'}
				</Button>
			</div>
			{error && <Alert tone="danger">{error}</Alert>}
			<Modal open={stopping} onClose={() => setStopping(false)} title={`Stop ${run.planName}?`} className="max-w-xl">
				<div className="flex flex-col gap-3 text-sm leading-5 text-ink-200">
					{waiting ? (
						<div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 max-sm:grid-cols-1">
							<Button variant="primary" onClick={() => void stop('afterStep', true)}>
								Stop and run the end
							</Button>
							<p className="m-0">Cuts the wait, then {endText}.</p>
							<Button variant="secondary" className="text-danger" onClick={() => void stop('now', false)}>
								Stop and leave everything
							</Button>
							<p className="m-0">Cuts the wait and leaves the mount, the dome, and the camera as they are.</p>
						</div>
					) : (
						<div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 max-sm:grid-cols-1">
							<Button variant="primary" onClick={() => void stop('afterStep', true)}>
								Stop and run the end
							</Button>
							<p className="m-0">Finishes the current step, then {endText}.</p>
							<Button variant="secondary" onClick={() => void stop('afterStep', false)}>
								Stop without the end
							</Button>
							<p className="m-0">Finishes the current step and leaves the mount, the dome, and the camera as they are.</p>
							<Button variant="secondary" className="text-danger" onClick={() => void stop('now', false)}>
								Abort now
							</Button>
							<p className="m-0">Cuts the current step and leaves everything as it is: the mount unparked and the dome open if they were.</p>
						</div>
					)}
				</div>
				<ModalActions>
					<Button variant="secondary" data-autofocus onClick={() => setStopping(false)}>
						Cancel
					</Button>
				</ModalActions>
			</Modal>
		</div>
	)
}
