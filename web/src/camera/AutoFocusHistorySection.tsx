import type { AutoFocusRunHeader } from 'api'
import { type ReactNode, useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { formatDegrees, formatFixed, formatLocalTime, formatSentence, MISSING } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { Cell, Row, Table } from '../ui/Table'
import { autoFocusHistoryState, loadAutoFocusHistory, setAutoFocusRunExcluded } from './autofocushistory'

// History section of the Auto Focus panel: the runs of the setup's Focuser that completed or failed, newest first, with the
// filter, best focus, HFD, temperature, and altitude of each, and whether it is used by the start at the last focus and the
// fit of the temperature coefficient. The history is kept by the equipment of the focuser on the server; this section reads
// it when shown and follows its events.

// Runs listed.
const LISTED_RUNS = 50

export interface AutoFocusHistorySectionProps {
	// Equipment of the setup's Focuser; undefined without one, or while it resolves to none.
	readonly focuserId?: string
	// Content shown above the runs, such as the fit of the temperature coefficient.
	readonly children?: ReactNode
}

// Words of the HFD of a run: the verified one, else the one of the fitted curve.
function hfdOf(run: AutoFocusRunHeader) {
	const hfd = run.verifiedHfd ?? run.estimatedHfd
	return hfd === undefined ? MISSING : formatFixed(hfd, 2)
}

// History of the Auto Focus runs of the setup's Focuser.
export function AutoFocusHistorySection({ focuserId, children }: AutoFocusHistorySectionProps) {
	const state = useSnapshot(autoFocusHistoryState)
	const timeZone = useActiveTimeZone()
	const runs = focuserId === undefined ? undefined : state.runs[focuserId]
	const error = focuserId === undefined ? undefined : state.errors[focuserId]
	const completed = runs?.filter((run) => run.state === 'completed').length ?? 0
	// The filter column only when a run went through a wheel.
	const filtered = runs?.some((run) => run.filter) === true

	useEffect(() => {
		if (focuserId !== undefined) void loadAutoFocusHistory(autoFocusHistoryState, focuserId)
	}, [focuserId])

	return (
		<CollapsibleSection id="images.auto-focus.history" title="History" summary={runs ? `${completed} completed` : undefined} defaultOpen={false}>
			{focuserId === undefined ? (
				<Notice>The history is kept by the equipment of the focuser: assign a Focuser linked to the equipment in the Equipment Setup.</Notice>
			) : (
				<>
					{children}
					{runs && runs.length > 0 ? (
						<Table columns={['Ended', ...(filtered ? ['Filter'] : []), { key: 'position', label: 'Focus', numeric: true }, { key: 'hfd', label: 'HFD', numeric: true }, { key: 'temperature', label: '°C', numeric: true }, { key: 'altitude', label: 'Alt.', numeric: true }, 'Use']} className="max-h-72">
							{runs.slice(0, LISTED_RUNS).map((run) => (
								<Row key={run.runId} title={run.error && formatSentence(`Failed: ${run.error}`)}>
									<Cell>{formatLocalTime(run.endedAt, timeZone, Date.now(), false)}</Cell>
									{filtered && <Cell>{run.filter?.name ?? MISSING}</Cell>}
									<Cell numeric>{run.state === 'failed' ? 'Failed' : (run.bestPosition ?? MISSING)}</Cell>
									<Cell numeric>{hfdOf(run)}</Cell>
									<Cell numeric>{run.temperature === undefined ? MISSING : formatFixed(run.temperature, 1)}</Cell>
									<Cell numeric>{run.altitude === undefined ? MISSING : formatDegrees(run.altitude, 0)}</Cell>
									<Cell>
										{run.state === 'completed' && (
											<Checkbox
												label="Use this run"
												hideLabel
												checked={!run.excluded}
												disabled={state.pending[run.runId]}
												title={run.excluded ? 'Excluded from the start at the last focus and from the fit' : 'Used by the start at the last focus and the fit'}
												onChange={(used) => void setAutoFocusRunExcluded(autoFocusHistoryState, run, !used)}
											/>
										)}
									</Cell>
								</Row>
							))}
						</Table>
					) : (
						runs && <Notice>No Auto Focus of this focuser has completed or failed yet.</Notice>
					)}
					{error && <Notice error>{formatSentence(error)}</Notice>}
				</>
			)}
		</CollapsibleSection>
	)
}
