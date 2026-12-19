import type { NightGroup, NightList, NightReport, NightRun, NightStatistic } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatCivilDate, formatClockTime, formatCount, formatFixed, formatSentence, formatSpan } from '../../format'
import { aborted } from '../../http'
import { useActiveSite } from '../../location/useLocation'
import { RunTimeSection } from '../../sequencer/RunTimeSection'
import { formatNightDuration, RUN_STATE_LABELS, STEP_WORDS } from '../../sequencer/sequencer'
import { navigate, routeState } from '../../shell/route'
import { EmptyState, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { DataList, DataRow } from '../../ui/DataRow'
import { List, ListItem } from '../../ui/List'
import { Notice } from '../../ui/Notice'
import { Readout } from '../../ui/Readout'
import { SectionHeading } from '../../ui/SectionHeading'
import { Cell, Row, Table } from '../../ui/Table'
import { NightCharts } from './NightCharts'
import { fetchNight, fetchNights, nightListRange } from './nightreport'

// Night Report tool: what each night of imaging gave, read back from the saved light frames of every camera and the runs
// of the Sequencer. The nights of the last year with frames are listed, the latest first, and the night the URL names
// (else the latest) shows its totals, a table by camera, target, filter, and binning with the median and 90th percentile
// of the measurements, charts over time, and its Sequencer runs with where their time went and what failed. Nights are the
// evenings of the profile's observing site, from local noon to local noon; nothing here changes anything.

// Shows a night, or the tool's own choice.
function showNight(night: string | undefined) {
	navigate(routeState, { workspace: 'tools', tool: 'night-report', ...(night !== undefined && { night }) })
}

// Returns a statistic as "median / p90" with digits decimals, or a dash without one.
function formatStatistic(statistic: NightStatistic | undefined, digits: number) {
	return statistic ? `${formatFixed(statistic.median, digits)} / ${formatFixed(statistic.p90, digits)}` : '—'
}

// Night Report tool.
export function NightReportView() {
	const site = useActiveSite()
	const { route } = useSnapshot(routeState)
	const [list, setList] = useState<NightList>()
	const [error, setError] = useState<string>()
	const timeZone = site?.timeZone
	const requested = route.workspace === 'tools' ? route.night : undefined
	const night = requested ?? list?.nights[0]?.night

	useEffect(() => {
		if (!timeZone) return
		const controller = new AbortController()
		const [from, to] = nightListRange(Date.now(), timeZone)

		fetchNights(from, to, timeZone, controller.signal)
			.then((value) => {
				setList(value)
				setError(undefined)
			})
			.catch((failure: unknown) => {
				if (!aborted(failure)) setError(failure instanceof Error ? failure.message : String(failure))
			})

		return () => controller.abort()
	}, [timeZone])

	return (
		<WorkspaceLayout workspace="tools" title="Night Report">
			<div className="h-full overflow-y-auto bg-base-000">
				<div className="mx-auto flex max-w-7xl flex-col gap-4 p-4">
					{!timeZone && <EmptyState title="No observing site" description="Nights are named by the evenings of the observing site of this profile. Set one in Settings → Observing Sites." />}
					{error && <Notice error>{formatSentence(error)}</Notice>}
					{timeZone && list && list.nights.length === 0 && !requested && <EmptyState title="No nights yet" description="Each night with saved light frames of a capture shows here, with what its targets got and how its runs spent their time." />}
					{timeZone && list && (list.nights.length > 0 || requested) && (
						<div className="grid grid-cols-1 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
							<section className="flex min-w-0 flex-col gap-2">
								<SectionHeading as="h2">Nights</SectionHeading>
								<List emptyText="No night with frames in the last year.">
									{list.nights.map((each) => (
										<ListItem
											key={each.night}
											opens
											selected={each.night === night}
											onClick={() => showNight(each.night)}
											title={formatCivilDate(each.night)}
											description={`${formatCount(each.frames)} ${each.frames === 1 ? 'frame' : 'frames'} · ${formatNightDuration(each.seconds)}${each.hfd === undefined ? '' : ` · HFD ${formatFixed(each.hfd, 2)}`}${each.targets.length > 0 ? ` · ${each.targets.join(', ')}` : ''}${each.runs > 0 ? ` · ${each.runs} ${each.runs === 1 ? 'run' : 'runs'}` : ''}`}
										/>
									))}
								</List>
							</section>
							{night && <NightDetail key={night} night={night} timeZone={timeZone} />}
						</div>
					)}
				</div>
			</div>
		</WorkspaceLayout>
	)
}

// Props of the detail of a night.
interface NightDetailProps {
	readonly night: string
	readonly timeZone: string
}

// Detail of a night: totals, groups, charts, and runs.
function NightDetail({ night, timeZone }: NightDetailProps) {
	const [report, setReport] = useState<NightReport>()
	const [error, setError] = useState<string>()

	useEffect(() => {
		const controller = new AbortController()

		fetchNight(night, timeZone, controller.signal)
			.then((value) => {
				setReport(value)
				setError(undefined)
			})
			.catch((failure: unknown) => {
				if (!aborted(failure)) setError(failure instanceof Error ? failure.message : String(failure))
			})

		return () => controller.abort()
	}, [night, timeZone])

	if (error) return <Notice error>{formatSentence(error)}</Notice>
	if (!report) return null
	const { summary, groups, samples, runs } = report
	const cameras = new Set(groups.map((group) => group.cameraId ?? group.camera)).size

	return (
		<section className="flex min-w-0 flex-col gap-4">
			<div className="flex flex-col">
				<h2 className="m-0 text-lg leading-7 font-medium text-ink-100">{formatCivilDate(night)}</h2>
				<p className="m-0 text-sm leading-5 text-ink-300 tabular-nums">{summary.frames > 0 ? `Frames ${formatSpan(summary.firstAt, summary.lastAt, timeZone)}` : 'No frame saved'}</p>
			</div>
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				<Readout label="Integration" caption={`${formatCount(summary.frames)} ${summary.frames === 1 ? 'frame' : 'frames'}`}>
					{formatNightDuration(summary.seconds)}
				</Readout>
				<Readout label="Median HFD" caption={`${formatCount(summary.measured)} of ${formatCount(summary.frames)} measured`}>
					{summary.hfd === undefined ? '—' : `${formatFixed(summary.hfd, 2)} px`}
				</Readout>
				<Readout label="Targets" caption={summary.targets.join(', ') || 'None'}>
					{summary.targets.length}
				</Readout>
				<Readout label="Sequencer runs" caption={runs.length > 0 ? runs.map((run) => run.planName).join(', ') : 'None'}>
					{summary.runs}
				</Readout>
			</div>
			{groups.length > 0 && <GroupsTable groups={groups} cameras={cameras} />}
			{samples.length > 0 ? (
				<section className="flex flex-col gap-2">
					<SectionHeading as="h2">Over the Night</SectionHeading>
					<NightCharts samples={samples} timeZone={timeZone} />
				</section>
			) : (
				summary.frames > 0 && <p className="m-0 text-sm leading-5 text-ink-300">No frame of this night was measured: check Measure frames in Camera Acquisition, or measure them in the Sequencer, for their HFD, stars, and background.</p>
			)}
			{runs.length > 0 && <RunsSection runs={runs} timeZone={timeZone} />}
		</section>
	)
}

// Table of the groups of a night, by camera when it had several.
function GroupsTable({ groups, cameras }: { readonly groups: readonly NightGroup[]; readonly cameras: number }) {
	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h2">Targets</SectionHeading>
			<Table
				columns={[
					...(cameras > 1 ? ['Camera'] : []),
					'Target',
					'Filter',
					'Bin',
					{ key: 'frames', label: 'Frames', numeric: true },
					{ key: 'time', label: 'Integration', numeric: true },
					{ key: 'hfd', label: 'HFD', numeric: true },
					{ key: 'fwhm', label: 'FWHM', numeric: true },
					{ key: 'eccentricity', label: 'Eccentricity', numeric: true },
					{ key: 'stars', label: 'Stars', numeric: true },
				]}
			>
				{groups.map((group) => (
					<Row key={`${group.cameraId ?? group.camera}:${group.campaignId ?? group.target}:${group.filter ?? ''}:${group.binning ?? ''}`} title={group.measured < group.frames ? `${group.measured} of ${group.frames} frames measured` : undefined}>
						{cameras > 1 && <Cell>{group.camera}</Cell>}
						<Cell title={group.campaignId ? 'The frames count toward this campaign' : 'The object the frames named'}>
							{group.target}
							{group.campaignId && <span className="ml-1.5 text-ink-300">campaign</span>}
						</Cell>
						<Cell>{group.filter ?? '—'}</Cell>
						<Cell>{group.binning ?? '—'}</Cell>
						<Cell numeric>{formatCount(group.frames)}</Cell>
						<Cell numeric>{formatNightDuration(group.seconds)}</Cell>
						<Cell numeric>{formatStatistic(group.hfd, 2)}</Cell>
						<Cell numeric>{formatStatistic(group.fwhm, 2)}</Cell>
						<Cell numeric>{formatStatistic(group.eccentricity, 2)}</Cell>
						<Cell numeric>{formatStatistic(group.stars, 0)}</Cell>
					</Row>
				))}
			</Table>
			<p className="m-0 text-xs leading-5 text-ink-300">HFD, FWHM, eccentricity, and stars as median / 90th percentile of the measured frames; HFD and FWHM in pixels.</p>
		</section>
	)
}

// Runs of the Sequencer started in a night.
function RunsSection({ runs, timeZone }: { readonly runs: readonly NightRun[]; readonly timeZone: string }) {
	return (
		<section className="flex flex-col gap-3">
			<SectionHeading as="h2">Sequencer Runs</SectionHeading>
			{runs.map((run) => (
				<div key={run.runId} className="flex flex-col gap-2 rounded-sm border border-line-100 p-3">
					<p className="m-0 text-sm leading-5 font-medium text-ink-100">{`${run.planName} · ${RUN_STATE_LABELS[run.state]}`}</p>
					<DataList>
						<DataRow label="Time">{run.endedAt === undefined ? `From ${formatClockTime(run.startedAt, timeZone)}` : formatSpan(run.startedAt, run.endedAt, timeZone)}</DataRow>
						{run.summary && <DataRow label="Exposure">{run.summary.frames === 0 ? 'None' : `${formatNightDuration(run.seconds)} in ${run.summary.frames} ${run.summary.frames === 1 ? 'frame' : 'frames'}`}</DataRow>}
						{run.summary && <DataRow label="Auto Focus runs">{run.summary.autoFocusRuns}</DataRow>}
						{run.summary && <DataRow label="Flips">{run.summary.flips}</DataRow>}
						{run.reason && <DataRow label="Ended because">{run.reason}</DataRow>}
					</DataList>
					{run.summary && <RunTimeSection summary={run.summary} startedAt={run.startedAt} {...(run.endedAt !== undefined && { endedAt: run.endedAt })} />}
					{run.failures.length > 0 && (
						<div className="flex flex-col gap-1">
							<SectionHeading>Failures</SectionHeading>
							<ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm leading-5">
								{run.failures.map((failure, index) => (
									<li key={`${failure.at}-${index}`} className="flex flex-col">
										<span className="text-ink-100 tabular-nums">{`${formatClockTime(failure.at, timeZone)} · ${STEP_WORDS[failure.step] ?? failure.step}${failure.attempt > 1 ? `, attempt ${failure.attempt}` : ''}`}</span>
										<span className="text-ink-300">{failure.reason}</span>
									</li>
								))}
							</ul>
						</div>
					)}
				</div>
			))}
		</section>
	)
}
