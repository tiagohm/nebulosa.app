import type { SequencerPlanDetail, SequencerRunSnapshot } from 'api'
import { type ReactNode, useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { captureRuntime } from '../camera/capture'
import { guidingRuntime } from '../camera/guiding'
import { liveStackingRuntime, liveStatus } from '../camera/livestacking'
import { controlRuntime, watchedDeviceState } from '../equipment-control/control'
import { weatherReadings } from '../equipment-control/weather'
import { useActiveServerIds, useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatExposureTime, formatFixed, formatSpan, formatTimeUntil, MISSING } from '../format'
import { useActiveSite } from '../location/useLocation'
import { operationsState } from '../operations'
import { activeProfile, activeSetup, profileState } from '../profile/profile'
import { PlanNight } from '../sequencer/PlanNight'
import { ComingUp, RunLog } from '../sequencer/RunParts'
import { acquiredOf, formatNightDuration, GUIDING_LABELS, loadPlan, loadWindows, sequencerState } from '../sequencer/sequencer'
import { barOperations, scopedRunningOperations } from '../shell/statusbar/selectors'
import { AbortButton, BAR_BADGE_TEXT, TONE_CLASSES, useOperationAbortable } from '../shell/statusbar/StatusItems'
import { formatDeclination, formatRightAscension } from '../sky/format'
import { safetyAnchor, safetyHeadline, safetyState, setupSafetyArm } from '../tools/safety/safety'
import { DataList, DataRow, type DataRowProps } from '../ui/DataRow'
import { ProgressBar } from '../ui/ProgressBar'
import { Readout } from '../ui/Readout'
import { ReadoutGrid } from '../ui/ReadoutGrid'
import { SectionHeading } from '../ui/SectionHeading'
import { Tile } from '../ui/Tile'
import { useNow } from '../useNow'
import { ConsoleCharts, type ConsoleData, type ConsoleScope, FrameStrip, LastFrameReadouts, LatestFrame, useConsole } from './RunConsole'
import { AFTER_NIGHT_MS } from './tonight'

// The console of a night, the content of Tonight while something runs: for a Sequencer run, the night of its plan as a
// band, then its target, the blocks of that target, and what comes next on the left, the latest frame, the strip of its
// frames, and the charts of the night in the centre, and on the right the readings of the latest frame against the
// median of the run, the counts of the session, the conditions, and the log; for a night run by hand, the same console
// with what runs in place of the plan. From 1280 px the three columns fill the screen without scrolling it; below, the
// console is one column that leads with the numbers, since across the room the numbers are what is read. It is a view:
// it reads the mirrors of the tab, asks the Sequencer's own mirror for the plan and the windows of the run it shows, and
// commands nothing but the Abort of an operation the status bar already offers.

// Readings of the weather station the console shows, in this order, those the operator decides a night by; the
// station's page in Equipment has every other one.
const CONDITIONS: readonly string[] = ['Cloud cover', 'Humidity', 'Dew point', 'Temperature', 'Wind speed']

// Tone of a data row for each tone a headline of the app may have; the others read plain.
const ROW_TONES: Readonly<Record<string, DataRowProps['tone']>> = { danger: 'danger', warning: 'warning', success: 'success' }

// Frame of the console: the band of the night across the top, then the three columns from 1280 px, the readings of the
// latest frame heading the right one; narrower, one scrolling column that leads with those readings.
function ConsoleFrame({ band, readouts, left, side, scope, data, zone, frames }: { readonly band?: ReactNode; readonly readouts: ReactNode; readonly left: ReactNode; readonly side: ReactNode; readonly scope: ConsoleScope; readonly data: ConsoleData; readonly zone: string; readonly frames: string }) {
	return (
		<div className="flex h-full min-h-0 flex-col max-xl:overflow-y-auto">
			{band && <div className="flex-none border-b border-line-100 px-4 py-2">{band}</div>}
			<div className="flex flex-col gap-3 p-4 xl:grid xl:min-h-0 xl:flex-1 xl:grid-cols-[18rem_minmax(0,1fr)_22rem] xl:grid-rows-[auto_minmax(0,1fr)]">
				<div className="xl:col-start-3 xl:row-start-1">{readouts}</div>
				<div className="flex flex-col gap-3 xl:col-start-1 xl:row-span-2 xl:row-start-1 xl:min-h-0 xl:overflow-y-auto">{left}</div>
				<div className="flex flex-col gap-3 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:min-h-0">
					<div className="min-h-0 max-xl:h-64 xl:flex-1">
						<LatestFrame frame={data.frames.at(0)} scope={scope} />
					</div>
					<FrameStrip frames={data.frames} zone={zone} />
					<ConsoleCharts data={data} frames={frames} />
				</div>
				<div className="flex flex-col gap-3 xl:col-start-3 xl:row-start-2 xl:min-h-0 xl:overflow-y-auto">{side}</div>
			</div>
		</div>
	)
}

// Console of a Sequencer run going on.
export function RunNight({ run, zone }: { readonly run: SequencerRunSnapshot; readonly zone: string }) {
	const state = useSnapshot(sequencerState)
	const site = useActiveSite()
	const detail = state.details[run.planId]
	const known = state.windows[run.planId] !== undefined
	const scope: ConsoleScope = { devices: run.devices, startedAt: run.startedAt, autoFocusRuns: run.summary.autoFocusRuns }
	const data = useConsole(scope)

	// Asks the mirror of the Sequencer for the plan of the run and its windows tonight, which a tab opened on Tonight has
	// not read yet.
	useEffect(() => {
		if (!detail) void loadPlan(sequencerState, run.planId)
	}, [run.planId, detail === undefined])
	useEffect(() => {
		if (site && !known) void loadWindows(sequencerState, run.planId, site)
	}, [run.planId, site, known])

	return (
		<ConsoleFrame
			band={detail && known ? <PlanNight detail={detail} zone={zone} timeline words={false} heading="" run={run} /> : undefined}
			readouts={
				<Tile>
					<LastFrameReadouts frame={data.frames.at(0)} data={data} zone={zone} baseline="the frames of the run" />
				</Tile>
			}
			left={
				<>
					<TargetBlock run={run} detail={detail} zone={zone} />
					<PlanBlock run={run} detail={detail} />
					<NextBlock run={run} zone={zone} />
				</>
			}
			side={
				<>
					<SessionBlock run={run} data={data} />
					<ConditionsBlock />
					<Tile>
						<RunLog entries={run.log} zone={zone} />
					</Tile>
				</>
			}
			scope={scope}
			data={data}
			zone={zone}
			frames="Frames of the run"
		/>
	)
}

// Target the run takes or waits for: its name, its position as the plan gives it, its window tonight with how long until
// it opens or ends, and the state of guiding.
function TargetBlock({ run, detail, zone }: { readonly run: SequencerRunSnapshot; readonly detail?: SequencerPlanDetail; readonly zone: string }) {
	const now = useNow(true, 30_000)
	const { target } = run
	const planned = detail?.plan.targets.find((each) => each.id === target?.targetId)
	const window = target?.window

	return (
		<Tile>
			<SectionHeading>Target</SectionHeading>
			{target ? (
				<>
					<p className="m-0 text-base leading-6 font-semibold text-ink-100">{target.name}</p>
					<DataList>
						{planned && <DataRow label="RA (J2000)">{formatRightAscension(planned.rightAscension)}</DataRow>}
						{planned && <DataRow label="Dec (J2000)">{formatDeclination(planned.declination)}</DataRow>}
						{window && (
							<DataRow label="Window" title={now < window.start ? `Opens ${formatTimeUntil(window.start, now)}` : `Ends ${formatTimeUntil(window.end, now)}`}>
								{formatSpan(window.start, window.end, zone)}
							</DataRow>
						)}
						{window && <DataRow label={now < window.start ? 'Opens' : 'Ends'}>{formatTimeUntil(now < window.start ? window.start : window.end, now)}</DataRow>}
						<DataRow label="Guiding" tone={run.guiding === 'lost' ? 'warning' : undefined}>
							{GUIDING_LABELS[run.guiding]}
						</DataRow>
					</DataList>
				</>
			) : (
				<p className="m-0 text-sm leading-5 text-ink-300">No target taken yet.</p>
			)}
		</Tile>
	)
}

// Blocks of the target the run takes, in plan order: each its filter and exposure with the frames it has of those it
// wants and a bar, the one in progress in Ember; left out until the plan of the run is read, or while it takes no target.
function PlanBlock({ run, detail }: { readonly run: SequencerRunSnapshot; readonly detail?: SequencerPlanDetail }) {
	const blocks = detail?.plan.targets.find((each) => each.id === run.target?.targetId)?.blocks.filter((block) => block.enabled) ?? []
	if (blocks.length === 0) return null
	const acquired = acquiredOf(detail)

	return (
		<Tile>
			<SectionHeading>Blocks</SectionHeading>
			<ul className="m-0 flex list-none flex-col gap-2 p-0">
				{blocks.map((block) => {
					const current = block.id === run.block?.blockId
					const done = Math.min(block.count, current && run.block ? run.block.acquired : (acquired[block.id] ?? 0))
					return (
						<li key={block.id} className="flex flex-col gap-1">
							<span className="flex items-baseline justify-between gap-3 text-sm leading-5">
								<span className={current ? 'text-accent' : 'text-ink-200'}>{`${block.filter ?? 'No filter'} · ${formatExposureTime(block.exposure)}`}</span>
								<span className="font-mono text-ink-100 tabular-nums">{`${done} of ${block.count}`}</span>
							</span>
							<ProgressBar fraction={block.count === 0 ? 0 : done / block.count} tone={done >= block.count ? 'success' : current ? 'accent' : 'neutral'} />
						</li>
					)
				})}
			</ul>
		</Tile>
	)
}

// What the run does now and what it expects next at its target: its step, a wait with when it ends, then the events it
// forecasts, nearest first.
function NextBlock({ run, zone }: { readonly run: SequencerRunSnapshot; readonly zone: string }) {
	const now = useNow(run.step?.kind === 'wait', 30_000)
	const { step } = run

	return (
		<Tile>
			<SectionHeading>Now</SectionHeading>
			<p className="m-0 text-sm leading-5 text-pretty text-ink-100">{step ? (step.until !== undefined ? `${step.description} until ${formatClockTime(step.until, zone)}${step.kind === 'wait' ? `, ${formatTimeUntil(step.until, now)}` : ''}` : step.description) : 'Between steps.'}</p>
			<ComingUp forecast={run.forecast} zone={zone} />
		</Tile>
	)
}

// Returns the total RMS of a guiding session as the bar writes it: in arcseconds when the pixel scale of the guide
// camera is known, else in guide pixels.
function guideRms(total: number, pixelScale: number | undefined) {
	return pixelScale !== undefined && Number.isFinite(pixelScale) && pixelScale > 0 ? `${formatFixed(total * pixelScale, 2)}″` : `${formatFixed(total, 2)} px`
}

// Counts of the session of the run: its frames and their exposure, the guiding error of its guide camera while it
// guides, and its Auto Focus runs, dithers, and flips.
function SessionBlock({ run, data }: { readonly run: SequencerRunSnapshot; readonly data: ConsoleData }) {
	const { summary } = run
	const seconds = summary.targets.reduce((sum, each) => sum + each.seconds, 0)
	const rms = data.guiding?.session.rms

	return (
		<Tile>
			<SectionHeading>Session</SectionHeading>
			<ReadoutGrid columns={3} size="small">
				<Readout label="Frames">{summary.frames}</Readout>
				<Readout label="Integration">{summary.frames === 0 ? MISSING : formatNightDuration(seconds)}</Readout>
				<Readout label="Guiding RMS" muted={!rms} title="Total RMS of the latest guide steps">
					{rms ? guideRms(rms.total, data.guiding?.session.pixelScale) : MISSING}
				</Readout>
				<Readout label="Auto Focus runs">{summary.autoFocusRuns}</Readout>
				<Readout label="Dithers">{summary.dithers}</Readout>
				<Readout label="Flips">{summary.flips}</Readout>
			</ReadoutGrid>
		</Tile>
	)
}

// Conditions of the night as the status bar reads them: Safety while it arms the observatory of the setup, and the
// readings of the weather station of the setup a night is decided by; left out when the profile has neither.
function ConditionsBlock() {
	const profiles = useSnapshot(profileState)
	const safety = useSnapshot(safetyState)
	const control = useSnapshot(controlRuntime)
	const weather = useRoleDevice('WEATHER')
	const arm = setupSafetyArm(safety.arms, safetyAnchor(activeSetup(activeProfile(profiles)))?.equipmentId)
	const now = useNow(arm?.state === 'unsafePending' || arm?.state === 'recovering')
	const state = watchedDeviceState(control, 'weather', weather.device)
	const reported = new Map(state ? weatherReadings(state) : [])
	const readings = CONDITIONS.flatMap((label) => (reported.has(label) ? [[label, reported.get(label)!] as const] : []))
	if (!arm && readings.length === 0) return null
	const [headline, tone] = safetyHeadline(arm, now)

	return (
		<Tile>
			<SectionHeading>Conditions</SectionHeading>
			<DataList>
				{arm && (
					<DataRow label="Safety" tone={ROW_TONES[tone]}>
						{headline}
					</DataRow>
				)}
				{readings.map(([label, value]) => (
					<DataRow key={label} label={label}>
						{value}
					</DataRow>
				))}
			</DataList>
		</Tile>
	)
}

// Console of a night run by hand, while a camera operation or a session runs and no Sequencer run does: the same
// console, read for the main camera, the guide camera, and the focuser of the Equipment Setup over the last twelve
// hours, with what runs in place of the plan, each operation with the Abort the status bar gives it.
export function ManualNight({ zone }: { readonly zone: string }) {
	const main = useRoleDevice('MAIN_CAMERA')
	const guide = useRoleDevice('GUIDE_CAMERA')
	const focuser = useRoleDevice('FOCUSER')
	// This night starts twelve hours before the console opened, so the frames of an earlier night are not this one's.
	const [since] = useState(() => Date.now() - AFTER_NIGHT_MS)
	const camera = main.device ?? guide.device
	const scope: ConsoleScope | undefined = camera && {
		devices: {
			camera: { connectionId: camera.connectionId, deviceId: camera.id },
			...(guide.device && { guideCamera: { connectionId: guide.device.connectionId, deviceId: guide.device.id } }),
			...(focuser.device && { focuser: { connectionId: focuser.device.connectionId, deviceId: focuser.device.id } }),
		},
		startedAt: since,
		autoFocusRuns: 0,
	}

	if (!scope) {
		return (
			<div className="mx-auto flex max-w-3xl flex-col gap-3 p-4">
				<ActivityBlock />
				<ConditionsBlock />
			</div>
		)
	}

	return <ManualConsole scope={scope} zone={zone} />
}

// Console of a night run by hand for the cameras of the setup.
function ManualConsole({ scope, zone }: { readonly scope: ConsoleScope; readonly zone: string }) {
	const data = useConsole(scope)

	return (
		<ConsoleFrame
			readouts={
				<Tile>
					<LastFrameReadouts frame={data.frames.at(0)} data={data} zone={zone} baseline="the measured frames of the camera" />
				</Tile>
			}
			left={<ActivityBlock />}
			side={<ConditionsBlock />}
			scope={scope}
			data={data}
			zone={zone}
			frames="Frames of the camera"
		/>
	)
}

// What runs on the connections of the profile, as the status bar tells it: each operation with its devices, its
// progress, and its Abort, the same command as the bar's, then the Live Stacking sessions, which hold no device.
function ActivityBlock() {
	const serverIds = useActiveServerIds()
	const { operations: known } = useSnapshot(operationsState)
	const captures = useSnapshot(captureRuntime)
	const guiding = useSnapshot(guidingRuntime)
	const stacking = useSnapshot(liveStackingRuntime)
	const devices = useWatchedDevices()
	const abortable = useOperationAbortable()
	const operations = barOperations(scopedRunningOperations(known, serverIds), { captures: captures.sessions, guiding: guiding.sessions }, abortable, devices.devices)
	const stackings = Object.values(stacking.sessions).filter((session) => serverIds.includes(session.connectionId))

	return (
		<Tile>
			<SectionHeading>Running</SectionHeading>
			{operations.length === 0 && stackings.length === 0 ? (
				<p className="m-0 text-sm leading-5 text-ink-300">Nothing runs.</p>
			) : (
				<ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm leading-5">
					{operations.map((operation) => (
						<li key={operation.id} title={operation.title} className="flex items-center justify-between gap-3">
							<span className="flex min-w-0 flex-col">
								<span className="truncate text-ink-100">{operation.label}</span>
								{operation.target && <span className="truncate text-xs leading-4 text-ink-300">{operation.target}</span>}
							</span>
							<span className="flex flex-none items-center gap-2">
								{operation.detail && <span className={`font-mono tabular-nums ${TONE_CLASSES[operation.tone ?? 'active']}`}>{operation.detail}</span>}
								{operation.abortable && <AbortButton id={operation.id} label={operation.label} />}
							</span>
						</li>
					))}
					{stackings.map((session) => {
						const { text, tone } = liveStatus(session)
						return (
							<li key={session.sessionId} className="flex items-center justify-between gap-3">
								<span className="flex min-w-0 flex-col">
									<span className="truncate text-ink-100">Live Stacking</span>
									<span className="truncate text-xs leading-4 text-ink-300">{session.cameraName}</span>
								</span>
								<span className={`flex-none font-mono tabular-nums ${BAR_BADGE_TEXT[tone]}`}>{text}</span>
							</li>
						)
					})}
				</ul>
			)}
		</Tile>
	)
}
