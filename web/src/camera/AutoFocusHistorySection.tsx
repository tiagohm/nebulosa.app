import type { AutoFocusRunHeader } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { setTemperatureCompensation, setupTemperatureCompensation } from '../equipment/temperaturecompensation'
import { formatDegrees, formatFixed, formatLocalTime, formatSentence, formatSigned, MISSING } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { activeProfile, profileState } from '../profile/profile'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { Select } from '../ui/Select'
import { Cell, Row, Table } from '../ui/Table'
import { autoFocusHistoryState, loadAutoFocusHistory, loadTemperatureFit, setAutoFocusRunExcluded } from './autofocushistory'
import { TemperatureFitChart } from './TemperatureFitChart'

// History section of the Auto Focus panel: the runs of the setup's Focuser that completed or failed, newest first, with the
// filter, best focus, HFD, temperature, and altitude of each, and whether it is used by the start at the last focus and the
// fit of the temperature coefficient; above them, the coefficient the server fits from the runs of a recent period, which
// the operator saves into the Temperature compensation relation. The history is kept by the equipment of the focuser on
// the server; this section reads it when shown and follows its events, fitting again whenever the runs change.

// Runs listed.
const LISTED_RUNS = 50

// Periods the runs of a fit are taken from, by days back from now; all takes every run.
const FIT_PERIODS = ['7', '30', '90', 'all'] as const

// A period of FIT_PERIODS.
type FitPeriod = (typeof FIT_PERIODS)[number]

// Words of each period.
const FIT_PERIOD_LABELS: Readonly<Record<FitPeriod, string>> = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days', all: 'Every run' }

export interface AutoFocusHistorySectionProps {
	// Equipment of the setup's Focuser; undefined without one, or while it resolves to none.
	readonly focuserId?: string
}

// Words of the HFD of a run: the verified one, else the one of the fitted curve.
function hfdOf(run: AutoFocusRunHeader) {
	const hfd = run.verifiedHfd ?? run.estimatedHfd
	return hfd === undefined ? MISSING : formatFixed(hfd, 2)
}

// History of the Auto Focus runs of the setup's Focuser.
export function AutoFocusHistorySection({ focuserId }: AutoFocusHistorySectionProps) {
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
					<TemperatureFit focuserId={focuserId} />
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

// Temperature coefficient fitted from the runs of a focuser in a period, with its chart and the button that saves it into
// the Temperature compensation relation.
function TemperatureFit({ focuserId }: { readonly focuserId: string }) {
	const state = useSnapshot(autoFocusHistoryState)
	const profile = activeProfile(useSnapshot(profileState))
	const [period, setPeriod] = useState<FitPeriod>('30')
	const fit = state.fits[focuserId]
	const runs = state.runs[focuserId]
	// What a fit depends on: the runs and their exclusions.
	const signature = runs ? `${runs.length}:${runs[0]?.runId ?? ''}:${runs.filter((run) => run.excluded).length}` : ''
	const saved = setupTemperatureCompensation(profile)?.coefficient

	useEffect(() => {
		if (signature) void loadTemperatureFit(autoFocusHistoryState, focuserId, period === 'all' ? undefined : Date.now() - Number(period) * 86400000)
	}, [focuserId, period, signature])

	if (!fit) return null
	// The relation keeps whole steps per °C; a fit that rounds to 0 would switch the compensation off, so it is not offered.
	const coefficient = fit.status === 'fitted' ? Math.round(fit.coefficient) || 0 : undefined
	const useReason = coefficient === 0 ? 'The coefficient rounds to 0 steps/°C, which follows no temperature' : coefficient === saved ? 'The Temperature compensation relation holds this coefficient' : undefined

	return (
		<>
			<Select label="Fit the temperature coefficient from" options={FIT_PERIODS} value={period} format={(value) => FIT_PERIOD_LABELS[value]} onChange={setPeriod} />
			{fit.status === 'fitted' ? (
				<>
					<DataList>
						<DataRow label="Coefficient">{`${formatSigned(fit.coefficient, 1)} ± ${formatFixed(fit.standardError, 1)} steps/°C`}</DataRow>
						<DataRow label="Runs">{`${fit.runs} over ${formatFixed(fit.span, 1)} °C, ${fit.filters.length} ${fit.filters.length === 1 ? 'filter' : 'filters'}`}</DataRow>
						<DataRow label="Scatter">{`${formatFixed(fit.scatter, 0)} steps`}</DataRow>
					</DataList>
					<TemperatureFitChart fit={fit} />
					<Button variant="secondary" disabled={useReason !== undefined} title={useReason} onClick={() => setTemperatureCompensation(profileState, { coefficient })}>
						Use This Coefficient
					</Button>
				</>
			) : (
				<Notice>{formatSentence(`No coefficient: ${fit.reason}`)}</Notice>
			)}
		</>
	)
}
