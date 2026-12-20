import type { NightGroup, NightReport, NightRun, NightSummary, ObservingSite } from 'api'
import { cn } from 'cn'
import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatCivilDate, formatCivilMonth, formatClockTime, formatFixed, formatPercent, formatSentence, formatSpan, MISSING } from '../../format'
import { aborted, ApiResponseError } from '../../http'
import { useActiveSite } from '../../location/useLocation'
import { RunOutcomeSection } from '../../sequencer/RunOutcomeSection'
import { RunTimeSection } from '../../sequencer/RunTimeSection'
import { formatNightDuration, RUN_STATE_LABELS, RUN_STATE_TONES, runVerdict } from '../../sequencer/sequencer'
import { navigate, routeState } from '../../shell/route'
import { EmptyState, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { CHART_P90_MIN_COUNT } from '../../ui/chart'
import { DataList, DataRow } from '../../ui/DataRow'
import { IconButton } from '../../ui/IconButton'
import { LinkButton } from '../../ui/LinkButton'
import { List, ListGroupHeading, ListItem } from '../../ui/List'
import { Notice } from '../../ui/Notice'
import { Readout } from '../../ui/Readout'
import { ReadoutGrid } from '../../ui/ReadoutGrid'
import { SectionHeading } from '../../ui/SectionHeading'
import { Select } from '../../ui/Select'
import { TONE_TEXT } from '../../ui/StatusBadge'
import { Cell, Row, Table, type TableColumn } from '../../ui/Table'
import { NightCharts } from './NightCharts'
import { adjacentNights, counted, darknessSeconds, earlierRange, fetchNight, fetchNights, filterText, goalText, groupRows, isNight, keepUnits, nightListRange, nightVerdict, runsExposure, statisticFigures, targetsInBrief } from './nightreport'

// Night Report tool: what each night of imaging gave, read back from the saved light frames of every camera and the runs
// of the Sequencer. The nights of the last year with frames or runs are listed by month, the latest first, with a button
// for the year before; on a narrow screen the list gives way to a picker. The night the URL names (else the latest) opens
// with buttons to the nights beside it and leads with the night in a few sentences and its readings (integration against
// the dark hours, median HFD, the share of the runs spent exposing, and their failures); then the night on one time axis
// (NightCharts), its targets by camera, target, filter, and binning with the median and 90th percentile of the
// measurements and the goals of their campaigns, and its Sequencer runs with how they ended, where their time went, and
// what failed. A night that is read keeps the one before on screen, dimmed, until it arrives. Nights are the evenings of
// the profile's observing site, from local noon to local noon; nothing here changes anything.

// Shows a night, or the tool's own choice (the latest).
function showNight(night: string | undefined) {
	navigate(routeState, { workspace: 'darkroom', tool: 'night-report', ...(night !== undefined && { night }) })
}

// Returns the message of a failed request.
function messageOf(failure: unknown) {
	return formatSentence(failure instanceof Error ? failure.message : String(failure))
}

// Nights the tool lists: the zone they are named in, the first night the requests covered, and the nights, the latest first.
interface NightsListed {
	readonly zone: string
	readonly from: string
	readonly nights: readonly NightSummary[]
	// Nights the last request for earlier ones covered when it found none; absent otherwise.
	readonly empty?: readonly [string, string]
}

// Night Report tool.
export function NightReportView() {
	const site = useActiveSite()
	const { route } = useSnapshot(routeState)
	const [listed, setListed] = useState<NightsListed>()
	const [error, setError] = useState<string>()
	const [attempt, setAttempt] = useState(0)
	const [reading, setReading] = useState(false)
	const timeZone = site?.timeZone
	const list = listed && listed.zone === timeZone ? listed : undefined
	const requested = route.workspace === 'darkroom' ? route.night : undefined
	const night = requested ?? list?.nights[0]?.night

	useEffect(() => {
		if (!timeZone) return
		const controller = new AbortController()
		const [from, to] = nightListRange(Date.now(), timeZone)

		fetchNights(from, to, timeZone, controller.signal).then(
			(value) => {
				setListed({ zone: timeZone, from, nights: value.nights })
				setError(undefined)
			},
			(failure: unknown) => {
				if (!aborted(failure)) setError(messageOf(failure))
			},
		)

		return () => controller.abort()
	}, [timeZone, attempt])

	// Reads the year of nights before the ones listed and adds them after.
	async function readEarlier() {
		if (!list) return
		const [from, to] = earlierRange(list.from)
		setReading(true)

		try {
			const { nights } = await fetchNights(from, to, list.zone)
			setListed((current) => (current?.zone === list.zone ? { zone: current.zone, from, nights: [...current.nights, ...nights], ...(nights.length === 0 && { empty: [from, to] as const }) } : current))
			setError(undefined)
		} catch (failure) {
			setError(messageOf(failure))
		} finally {
			setReading(false)
		}
	}

	const earlier = list && (
		<Button variant="secondary" disabled={reading} onClick={() => void readEarlier()}>
			{reading ? 'Reading earlier nights…' : 'Earlier nights'}
		</Button>
	)

	return (
		<WorkspaceLayout workspace="darkroom" title="Night Report">
			<div className="h-full overflow-y-auto bg-base-000 lg:overflow-hidden">
				{!site ? (
					<EmptyState
						title="No observing site"
						description="Nights are named by the evenings of the observing site of this profile and drawn against its dark hours."
						action={
							<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'settings', section: 'observing-sites' })}>
								Open Observing Sites
							</Button>
						}
					/>
				) : !list ? (
					<div className="flex flex-col items-start gap-2 p-4">
						{error ? (
							<>
								<Notice error>{`Could not read the nights: ${error}`}</Notice>
								<Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
									Retry
								</Button>
							</>
						) : (
							<p className="m-0 text-sm leading-5 text-ink-300">Reading the nights…</p>
						)}
					</div>
				) : !night ? (
					<EmptyState title="No nights yet" description={`No frame was saved and no run started since ${formatCivilDate(list.from)}. Each night with saved light frames or Sequencer runs shows here, with what its targets got and how its runs spent their time.`} action={earlier} />
				) : (
					<div className="mx-auto grid max-w-7xl grid-cols-1 lg:h-full lg:grid-cols-[18rem_minmax(0,1fr)]">
						<aside className="hidden min-h-0 flex-col gap-2 overflow-y-auto p-4 lg:flex">
							<SectionHeading as="h2">Nights</SectionHeading>
							<NightsList nights={list.nights} selected={night} />
							<p className="m-0 text-xs leading-4 text-ink-300">{list.empty ? `None from ${formatCivilDate(list.empty[0])} to ${formatCivilDate(list.empty[1])}.` : `Since ${formatCivilDate(list.from)}.`}</p>
							{error && <Notice error>{`Could not read earlier nights: ${error}`}</Notice>}
							<div>{earlier}</div>
						</aside>
						<div className="min-w-0 p-4 lg:min-h-0 lg:overflow-y-auto">
							<NightDetail night={night} site={site} nights={list.nights} />
						</div>
					</div>
				)}
			</div>
		</WorkspaceLayout>
	)
}

// Returns a list of parts joined by middle dots.
function joined(parts: readonly (ReactNode | false | undefined)[]) {
	return parts
		.filter((part) => part !== false && part !== undefined)
		.map((part, index) => (
			<Fragment key={index}>
				{index > 0 && ' · '}
				{part}
			</Fragment>
		))
}

// Props of the list of nights.
interface NightsListProps {
	readonly nights: readonly NightSummary[]
	// Night shown.
	readonly selected: string
}

// Nights by month, the latest first: each with its targets in brief, then its integration first, where every night has
// it, and its frames, HFD, runs, and failures, the failures tinted; a fact never breaks across lines.
function NightsList({ nights, selected }: NightsListProps) {
	const items: ReactNode[] = []
	let month = ''

	for (const each of nights) {
		if (each.night.slice(0, 7) !== month) {
			month = each.night.slice(0, 7)
			items.push(<ListGroupHeading key={`m${month}`}>{formatCivilMonth(month)}</ListGroupHeading>)
		}

		const facts = [
			each.frames > 0 ? <span className="text-ink-200">{formatNightDuration(each.seconds)}</span> : 'No frames',
			each.frames > 0 && counted(each.frames, 'frame'),
			each.hfd !== undefined && `HFD ${formatFixed(each.hfd, 2)} px`,
			each.runs > 0 && counted(each.runs, 'run'),
			each.failures > 0 && <span className="text-danger">{counted(each.failures, 'failure')}</span>,
		]

		items.push(
			<ListItem
				key={each.night}
				opens
				selected={each.night === selected}
				onClick={() => showNight(each.night)}
				title={formatCivilDate(each.night)}
				description={
					<span className="flex min-w-0 flex-col">
						{each.targets.length > 0 && <span className="block truncate">{targetsInBrief(each.targets)}</span>}
						<span className="text-ink-300 tabular-nums">
							{joined(
								facts.map(
									(fact, index) =>
										fact !== false && (
											<span key={index} className="whitespace-nowrap">
												{fact}
											</span>
										),
								),
							)}
						</span>
					</span>
				}
			/>,
		)
	}

	return <List emptyText="No night with frames or runs.">{items}</List>
}

// Props of the header of a night.
interface NightHeaderProps {
	readonly night: string
	readonly nights: readonly NightSummary[]
	// Whether the night is being read, while the one before stays on screen.
	readonly reading: boolean
}

// Date of a night with buttons to the nights beside it, and on a narrow screen a picker of the nights by month.
function NightHeader({ night, nights, reading }: NightHeaderProps) {
	const { previous, next } = adjacentNights(nights, night)
	const options = nights.some((each) => each.night === night) ? nights.map((each) => each.night) : [night, ...nights.map((each) => each.night)].sort().toReversed()

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<h2 className="m-0 min-w-0 text-lg leading-7 font-medium text-ink-100">{formatCivilDate(night)}</h2>
				<div className="flex flex-none items-center gap-1">
					<IconButton icon="stepBack" label={previous ? `Previous night, ${formatCivilDate(previous)}` : 'No earlier night listed'} disabled={!previous} onClick={() => showNight(previous)} />
					<IconButton icon="stepForward" label={next ? `Next night, ${formatCivilDate(next)}` : 'No later night listed'} disabled={!next} onClick={() => showNight(next)} />
				</div>
			</div>
			{options.length > 1 && <Select className="lg:hidden" title="Night" options={options} value={night} format={formatCivilDate} group={(each) => formatCivilMonth(each.slice(0, 7))} onChange={showNight} />}
			{reading && <p className="m-0 text-xs leading-4 text-ink-300">{`Reading the night of ${formatCivilDate(night)}…`}</p>}
		</div>
	)
}

// Props of the detail of a night.
interface NightDetailProps {
	readonly night: string
	readonly site: Pick<ObservingSite, 'timeZone' | 'latitude' | 'longitude' | 'elevation'>
	// Nights listed, for the buttons to the nights beside it.
	readonly nights: readonly NightSummary[]
}

// What a read of a night settled on: its report, or why it failed (the status of the answer, 404 for a night without
// frames or runs), for the request of a key.
interface NightRead {
	readonly key: string
	readonly report?: NightReport
	readonly error?: { readonly status?: number; readonly message: string }
}

// Detail of a night: its header, then its report, or why there is none.
function NightDetail({ night, site, nights }: NightDetailProps) {
	const [read, setRead] = useState<NightRead>()
	const [shown, setShown] = useState<NightReport>()
	const [attempt, setAttempt] = useState(0)
	const { timeZone, latitude, longitude, elevation } = site
	const valid = isNight(night)
	const key = `${night}|${timeZone}|${latitude}|${longitude}|${elevation}|${attempt}`

	useEffect(() => {
		if (!valid) return
		const controller = new AbortController()

		fetchNight(night, { timeZone, latitude, longitude, elevation }, controller.signal).then(
			(report) => {
				setRead({ key, report })
				setShown(report)
			},
			(failure: unknown) => {
				if (!aborted(failure)) setRead({ key, error: { ...(failure instanceof ApiResponseError && { status: failure.status }), message: messageOf(failure) } })
			},
		)

		return () => controller.abort()
	}, [key, valid, night, timeZone, latitude, longitude, elevation])

	const latest = (
		<Button variant="secondary" onClick={() => showNight(undefined)}>
			Show the latest night
		</Button>
	)

	if (!valid) return <EmptyState title={`Not a night: ${night}`} description="A night is named by the date of its evening, such as 2026-12-18." action={latest} />
	const settled = read?.key === key ? read : undefined

	return (
		<section className="flex min-w-0 flex-col gap-4">
			<NightHeader night={night} nights={nights} reading={!settled && shown !== undefined} />
			{settled?.error?.status === 404 ? (
				<EmptyState title={`No frames or runs on ${formatCivilDate(night)}`} description="Nothing was saved and no Sequencer run started that night." action={latest} />
			) : settled?.error ? (
				<div className="flex flex-col items-start gap-2">
					<Notice error>{`Could not read the night: ${settled.error.message}`}</Notice>
					<Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
						Retry
					</Button>
				</div>
			) : shown ? (
				<div className={cn('flex flex-col gap-6 transition-opacity duration-150', !settled && 'opacity-50')}>
					<NightBody report={shown} timeZone={site.timeZone} />
				</div>
			) : (
				<p className="m-0 text-sm leading-5 text-ink-300">{`Reading the night of ${formatCivilDate(night)}…`}</p>
			)}
		</section>
	)
}

// Props of the body of a report.
interface NightBodyProps {
	readonly report: NightReport
	readonly timeZone: string
}

// Report of a night: the night in a few sentences, its readings, its timeline, its targets, and its runs.
function NightBody({ report, timeZone }: NightBodyProps) {
	const { summary, groups, runs } = report
	const darkness = darknessSeconds(report.sky)
	const exposing = runsExposure(runs)

	return (
		<>
			<div className="flex flex-col gap-4">
				<p className="m-0 max-w-[75ch] text-sm leading-5 text-pretty text-ink-100">{nightVerdict(report, timeZone)}</p>
				<ReadoutGrid columns={4}>
					<Readout label="Integration" caption={`${summary.frames > 0 ? counted(summary.frames, 'frame') : 'No frames'}${darkness ? ` · ${keepUnits(formatNightDuration(darkness))} dark` : ''}`}>
						{keepUnits(formatNightDuration(summary.seconds))}
					</Readout>
					<Readout label="Median HFD" muted={summary.hfd === undefined} caption={summary.hfd === undefined && summary.scales > 1 ? 'By target: cameras or binnings differ' : summary.measured === 0 ? 'None measured' : `${summary.measured} of ${summary.frames} measured`}>
						{summary.hfd === undefined ? MISSING : keepUnits(`${formatFixed(summary.hfd, 2)} px`)}
					</Readout>
					{exposing && (
						<Readout label="Exposing" caption={`of ${keepUnits(formatNightDuration(exposing.length))} of runs`} title="Exposure of the light frames of the ended runs over their length">
							{formatPercent(exposing.share, 1)}
						</Readout>
					)}
					{summary.runs > 0 && (
						<Readout label="Failures" caption={`in ${counted(summary.runs, 'Sequencer run')}`}>
							{summary.failures === 0 ? 'None' : summary.failures}
						</Readout>
					)}
				</ReadoutGrid>
			</div>
			<section className="flex flex-col gap-2">
				<SectionHeading as="h3">Over the night</SectionHeading>
				<NightCharts report={report} timeZone={timeZone} />
				{summary.frames > 0 && summary.measured === 0 && (
					<p className="m-0 text-sm leading-5 text-pretty text-ink-300">
						No frame of this night was measured. For their HFD, stars, and background, turn on Measure frames in Camera Acquisition, or measure them in a Sequencer plan. <LinkButton onClick={() => navigate(routeState, { workspace: 'capture' })}>Open Capture</LinkButton>
					</p>
				)}
			</section>
			{groups.length > 0 && <GroupsSection groups={groups} />}
			{runs.length > 0 && <RunsSection runs={runs} timeZone={timeZone} />}
		</>
	)
}

// Name of the target of a group: a campaign's opens it in Campaigns.
function TargetName({ group }: { readonly group: NightGroup }) {
	const { campaignId } = group
	if (campaignId === undefined) return group.target

	return (
		<>
			<LinkButton className="text-left" title="Open the campaign" onClick={() => navigate(routeState, { workspace: 'darkroom', tool: 'campaigns', campaign: campaignId })}>
				{group.target}
			</LinkButton>
			<span className="ml-1.5 text-ink-300">campaign</span>
		</>
	)
}

// Cell of a statistic of a group: its median, then its 90th percentile muted when there are enough measured frames.
function StatisticCell({ figures, className }: { readonly figures: ReturnType<typeof statisticFigures>; readonly className?: string }) {
	return (
		<Cell numeric {...(className !== undefined && { className })}>
			{figures ? (
				<>
					{figures.median}
					{figures.p90 !== undefined && <span className="text-ink-300">{` · ${figures.p90}`}</span>}
				</>
			) : (
				MISSING
			)}
		</Cell>
	)
}

// Classes of the columns a narrower screen leaves out.
const NARROW_HIDDEN = 'max-xl:hidden'

// Targets of a night by camera, target, filter, and binning: a table, a target of several filters headed by its
// subtotal, or on a phone the same rows stacked; the measurements and their explanation only when a frame was measured,
// and the campaign goals only when a group has one.
function GroupsSection({ groups }: { readonly groups: readonly NightGroup[] }) {
	const cameras = new Set(groups.map((group) => group.cameraId ?? group.camera)).size
	const rows = groupRows(groups)
	const goals = groups.some((group) => group.goal)
	const measured = groups.some((group) => group.measured > 0)
	const columns: TableColumn[] = [
		...(cameras > 1 ? ['Camera'] : []),
		'Target',
		'Filter',
		{ key: 'frames', label: 'Frames', numeric: true },
		...(measured ? [{ key: 'measured', label: 'Measured', numeric: true }] : []),
		{ key: 'time', label: 'Integration', numeric: true },
		...(goals ? [{ key: 'goal', label: 'Goal', numeric: true }] : []),
		...(measured
			? [
					{ key: 'hfd', label: 'HFD px', numeric: true },
					{ key: 'fwhm', label: 'FWHM px', numeric: true, className: NARROW_HIDDEN },
					{ key: 'eccentricity', label: 'Eccentricity', numeric: true, className: NARROW_HIDDEN },
					{ key: 'stars', label: 'Stars', numeric: true },
				]
			: []),
	]

	return (
		<section className="flex flex-col gap-2">
			<SectionHeading as="h3">Targets</SectionHeading>
			{measured && <p className="m-0 text-xs leading-4 text-ink-300">{`Measurements as median · 90th percentile of the measured frames, the percentile from ${CHART_P90_MIN_COUNT} of them.`}</p>}
			<Table className="max-sm:hidden" columns={columns}>
				{rows.map((row) => {
					if (row.kind === 'target') {
						return (
							<Row key={row.key}>
								{cameras > 1 && <Cell>{row.first.camera}</Cell>}
								<Cell className="font-medium text-ink-100">
									<TargetName group={row.first} />
								</Cell>
								<Cell className="text-ink-300">All filters</Cell>
								<Cell numeric className="text-ink-100">
									{row.frames}
								</Cell>
								{measured && <Cell numeric>{row.measured}</Cell>}
								<Cell numeric className="text-ink-100">
									{formatNightDuration(row.seconds)}
								</Cell>
								{goals && <Cell numeric />}
								{measured && (
									<>
										<Cell numeric />
										<Cell numeric className={NARROW_HIDDEN} />
										<Cell numeric className={NARROW_HIDDEN} />
										<Cell numeric />
									</>
								)}
							</Row>
						)
					}

					const { group, child } = row
					return (
						<Row key={row.key}>
							{cameras > 1 && <Cell>{child ? '' : group.camera}</Cell>}
							<Cell>{child ? '' : <TargetName group={group} />}</Cell>
							<Cell className="whitespace-nowrap">{filterText(group)}</Cell>
							<Cell numeric>{group.frames}</Cell>
							{measured && <Cell numeric>{group.measured}</Cell>}
							<Cell numeric>{formatNightDuration(group.seconds)}</Cell>
							{goals && (
								<Cell numeric {...(group.goal && { title: 'Accepted integration of the campaign through this filter, every night included' })}>
									{group.goal ? goalText(group.goal) : MISSING}
								</Cell>
							)}
							{measured && (
								<>
									<StatisticCell figures={statisticFigures(group.hfd, group.measured, 2)} />
									<StatisticCell figures={statisticFigures(group.fwhm, group.measured, 2)} className={NARROW_HIDDEN} />
									<StatisticCell figures={statisticFigures(group.eccentricity, group.measured, 2)} className={NARROW_HIDDEN} />
									<StatisticCell figures={statisticFigures(group.stars, group.measured, 0)} />
								</>
							)}
						</Row>
					)
				})}
			</Table>
			<ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm leading-5 sm:hidden">
				{rows.map((row) => {
					if (row.kind === 'target') {
						return (
							<li key={row.key} className="flex flex-col">
								<span className="font-medium text-ink-100">
									<TargetName group={row.first} />
								</span>
								<span className="text-ink-300 tabular-nums">{joined([counted(row.frames, 'frame'), keepUnits(formatNightDuration(row.seconds)), measured && `${row.measured} measured`])}</span>
							</li>
						)
					}

					const { group, child } = row
					const hfd = statisticFigures(group.hfd, group.measured, 2)
					const stars = statisticFigures(group.stars, group.measured, 0)
					return (
						<li key={row.key} className={cn('flex flex-col', child && 'pl-3')}>
							<span className="text-ink-100">
								{child ? (
									filterText(group)
								) : (
									<>
										<TargetName group={group} /> · {filterText(group)}
									</>
								)}
							</span>
							<span className="text-ink-300 tabular-nums">
								{joined([counted(group.frames, 'frame'), keepUnits(formatNightDuration(group.seconds)), group.measured < group.frames && `${group.measured} measured`, hfd && `HFD ${hfd.median} px`, stars && `${stars.median} stars`, group.goal && `goal ${goalText(group.goal)}`])}
							</span>
						</li>
					)
				})}
			</ul>
		</section>
	)
}

// Runs of the Sequencer started in a night, each with its plan, span, and state in its title, the run in one sentence,
// where its time went, how its targets ended, and its failures, and a link to its plan.
function RunsSection({ runs, timeZone }: { readonly runs: readonly NightRun[]; readonly timeZone: string }) {
	return (
		<section className="flex flex-col gap-3">
			<SectionHeading as="h3">Sequencer runs</SectionHeading>
			{runs.map((run) => {
				const { planId } = run
				return (
					<article key={run.runId} className="flex flex-col gap-3 border-t border-line-100 pt-3">
						<div className="flex flex-wrap items-baseline justify-between gap-x-3">
							<h4 className="m-0 text-sm leading-5 font-medium text-ink-100 tabular-nums">{`${run.planName} · ${run.endedAt === undefined ? `from ${formatClockTime(run.startedAt, timeZone)}` : formatSpan(run.startedAt, run.endedAt, timeZone)}`}</h4>
							<span className={cn('text-sm leading-5', TONE_TEXT[RUN_STATE_TONES[run.state]])}>{RUN_STATE_LABELS[run.state]}</span>
						</div>
						<p className="m-0 max-w-[75ch] text-sm leading-5 text-pretty text-ink-200">{runVerdict(run, timeZone)}</p>
						{run.summary && (
							<DataList>
								<DataRow label="Auto Focus runs">{run.summary.autoFocusRuns}</DataRow>
								<DataRow label="Flips">{run.summary.flips}</DataRow>
							</DataList>
						)}
						{run.summary && <RunTimeSection summary={run.summary} startedAt={run.startedAt} {...(run.endedAt !== undefined && { endedAt: run.endedAt })} heading="h5" />}
						{run.summary && <RunOutcomeSection summary={run.summary} zone={timeZone} heading="h5" />}
						{planId !== undefined && (
							<LinkButton className="self-start text-sm leading-5" onClick={() => navigate(routeState, { workspace: 'sequencer', plan: planId })}>
								Open the plan in the Sequencer
							</LinkButton>
						)}
					</article>
				)
			})}
		</section>
	)
}
