import type { SequencerRunSnapshot } from 'api'
import { useSnapshot } from 'valtio'
import { liveStackingRuntime } from '../camera/livestacking'
import { useProfileConnections } from '../connection/useProfileConnections'
import { useActiveServerIds, useRoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatExposureTime } from '../format'
import { useActiveSite, useActiveTimeZone } from '../location/useLocation'
import { operationsState } from '../operations'
import { activeProfile, profileState } from '../profile/profile'
import { StopRunButton } from '../sequencer/RunParts'
import { activeRuns, runBadge, sequencerState } from '../sequencer/sequencer'
import { navigate, routeState } from '../shell/route'
import { scopedRunningOperations } from '../shell/statusbar/selectors'
import { WorkspaceLayout } from '../shell/WorkspaceLayout'
import { Select } from '../ui/Select'
import { StatusBadge } from '../ui/StatusBadge'
import { useNow } from '../useNow'
import { firstLightSteps } from './firstlight'
import { ManualNight, RunNight } from './NightConsole'
import { FirstLight, NightOverview } from './NightOverview'
import { followedRun, formatElapsed, lastEndedRun, tonightView } from './tonight'

// Tonight, the console of the night and the screen to come back to: the one place that answers how the night is going.
// It shows one of five states, decided from the mirrors of the tab (tonight.ts): the console of a Sequencer run going on,
// the same console for a night run by hand, the first light checklist while the profile lacks something, the outcome of
// the run that just ended, or what tonight offers. It owns nothing: every part is a read-only view of a feature another
// screen owns, with the way to that screen, and the only commands it carries are those the status bar carries too, the
// Stop of the run it follows and the Abort of an operation. When several runs go on, the one followed is part of the URL.

// Words of the header for the states in which nothing runs.
const QUIET_WORDS = { firstLight: 'Not ready for a first frame', after: 'The night ended', before: 'Nothing runs' } as const

// Tonight.
export function TonightWorkspace() {
	const { route } = useSnapshot(routeState)
	const state = useSnapshot(sequencerState)
	const profiles = useSnapshot(profileState)
	const { operations: known } = useSnapshot(operationsState)
	const stacking = useSnapshot(liveStackingRuntime)
	const serverIds = useActiveServerIds()
	const zone = useActiveTimeZone()
	const site = useActiveSite()
	const { status: connection } = useProfileConnections()
	const camera = useRoleDevice('MAIN_CAMERA')
	const devices = useWatchedDevices()
	const now = useNow(true, 30_000)
	const profileId = activeProfile(profiles).id
	// The runs of the active profile lead, so its own is the one followed when the route names none.
	const runs = activeRuns(state).toSorted((a, b) => Number(b.profileId === profileId) - Number(a.profileId === profileId))
	const running = scopedRunningOperations(known, serverIds)
	const stackings = Object.values(stacking.sessions).filter((session) => serverIds.includes(session.connectionId) && session.state !== 'stopped' && session.state !== 'failed')
	const steps = firstLightSteps({ site: site !== undefined, connection, camera: camera.status, cameraConnected: devices.devices.some((device) => device.type === 'camera' && device.connected) })
	const ended = lastEndedRun(Object.values(state.runs), state.history, profileId)
	const view = tonightView({ runs: runs.length, activity: running.length > 0 || stackings.length > 0, lacking: steps !== undefined, lastEndedAt: ended?.endedAt, now })
	const run = followedRun(runs, route.workspace === 'tonight' ? route.run : undefined)

	if (view === 'run' && run) {
		return (
			<WorkspaceLayout
				workspace="tonight"
				title="Tonight"
				context={<RunHeadline run={run} now={now} />}
				actions={
					<>
						{runs.length > 1 && <Select title="Run followed" options={runs.map((each) => each.runId)} value={run.runId} format={(runId) => state.runs[runId]?.planName ?? runId} onChange={(runId) => navigate(routeState, { workspace: 'tonight', run: runId })} />}
						<StopRunButton run={run} />
					</>
				}
			>
				<RunNight key={run.runId} run={run} zone={zone} />
			</WorkspaceLayout>
		)
	}

	if (view === 'manual') {
		const count = running.length + stackings.length
		return (
			<WorkspaceLayout workspace="tonight" title="Tonight" context={<Headline badge={{ tone: 'active', label: 'Running' }} text={`By hand · ${count} ${count === 1 ? 'operation' : 'operations'}`} />}>
				<ManualNight zone={zone} />
			</WorkspaceLayout>
		)
	}

	const after = view === 'after' && ended?.endedAt !== undefined
	const words = after ? `${QUIET_WORDS.after} · ${ended.planName} at ${formatClockTime(ended.endedAt, zone)}` : QUIET_WORDS[view === 'firstLight' ? 'firstLight' : 'before']

	return (
		<WorkspaceLayout workspace="tonight" title="Tonight" context={<Headline text={words} />}>
			{view === 'firstLight' && steps ? <FirstLight steps={steps} /> : <NightOverview ended={after ? ended : undefined} zone={zone} />}
		</WorkspaceLayout>
	)
}

// State of the night in the header: a badge of what runs, when something does, and one line of words cut to the room.
function Headline({ badge, text }: { readonly badge?: { readonly tone: 'active' | 'warning' | 'neutral'; readonly label: string }; readonly text: string }) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			{badge && <StatusBadge tone={badge.tone} label={badge.label} />}
			<span className="min-w-0 truncate text-sm text-ink-200 tabular-nums" title={text}>
				{text}
			</span>
		</span>
	)
}

// State of a run in the header: what it does, for how long it has run, its plan and target, and the block it takes.
function RunHeadline({ run, now }: { readonly run: SequencerRunSnapshot; readonly now: number }) {
	const badge = runBadge(run)
	const { target, block } = run
	const parts = [formatElapsed(now - run.startedAt), run.planName, target?.name, block && `${block.filter ?? 'No filter'} ${formatExposureTime(block.exposure)} · ${block.acquired} of ${block.count}`]

	return (
		<span className="flex min-w-0 items-center gap-2">
			<StatusBadge tone={badge.tone} label={badge.label} />
			<span className="min-w-0 truncate text-sm text-ink-200 tabular-nums" title={parts.filter(Boolean).join(' · ')}>
				{parts.filter(Boolean).join(' · ')}
			</span>
		</span>
	)
}
