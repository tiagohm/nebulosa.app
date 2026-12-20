import type { AstroWeatherNight, SequencerRunRecord, SequencerRunSnapshot } from 'api'
import type { ProfileConnectionsStatus } from '../connection/useProfileConnections'
import { formatList } from '../format'
import { moonText } from '../tools/astroweather/astroweather'
import type { NightBandLane } from '../ui/NightBand'
import type { StatusTone } from '../ui/StatusBadge'

// Pure decisions of Tonight, the console of the night: which of its five states it shows, from what the mirrors of the
// tab already hold, the run it follows when several go on, the run a night just ended with, and, before a night, the Moon
// on the band of the night and the one line of whether the profile is ready. Tonight owns no state: everything here is
// read, never kept.

// What Tonight shows: the console of a Sequencer run going on, the same console for a night run by hand, the checklist
// of what the profile lacks before its first frame, the outcome of the run that just ended, or what tonight offers.
export type TonightView = 'run' | 'manual' | 'firstLight' | 'after' | 'before'

// How long after its end a run is still the night that just ended, in milliseconds: twelve hours, which covers the
// morning after and never reaches the next evening.
export const AFTER_NIGHT_MS = 12 * 3_600_000

// What decides the view, read from the mirrors of the tab.
export interface TonightFacts {
	// Sequencer runs of the active profile going on.
	readonly runs: number
	// Whether a camera operation or a session of the profile's connections runs outside a Sequencer run.
	readonly activity: boolean
	// Whether the profile lacks something before its first frame: an observing site, an open connection, or a connected
	// camera.
	readonly lacking: boolean
	// Instant the latest run of the profile ended, Unix milliseconds; absent when none ended.
	readonly lastEndedAt?: number
	// Now, Unix milliseconds.
	readonly now: number
}

// Returns the view of Tonight: what runs wins (a run before work by hand), then what the profile lacks, then the run
// that ended within AFTER_NIGHT_MS, else the night to come.
export function tonightView({ runs, activity, lacking, lastEndedAt, now }: TonightFacts): TonightView {
	if (runs > 0) return 'run'
	if (activity) return 'manual'
	if (lacking) return 'firstLight'
	if (lastEndedAt !== undefined && now - lastEndedAt < AFTER_NIGHT_MS) return 'after'
	return 'before'
}

// Returns the run Tonight follows among those going on: the one its route names, else the first; undefined without one.
export function followedRun<T extends { readonly runId: string }>(runs: readonly T[], runId: string | undefined): T | undefined {
	return runs.find((run) => run.runId === runId) ?? runs.at(0)
}

// Returns the run of a profile that ended last, among the runs of this server process and the rows of the history;
// undefined when none ended.
export function lastEndedRun(runs: readonly SequencerRunSnapshot[], history: readonly SequencerRunRecord[], profileId: string): SequencerRunSnapshot | SequencerRunRecord | undefined {
	let latest: SequencerRunSnapshot | SequencerRunRecord | undefined

	// The snapshots come first, so a run both hold is told by its snapshot, which carries its log.
	for (const run of [...runs, ...history]) {
		if (run.profileId !== profileId || run.endedAt === undefined) continue
		if (!latest || run.endedAt > (latest.endedAt ?? 0)) latest = run
	}

	return latest
}

// Returns a duration as the hours and minutes a night is told in, such as "5 h 07 min", or "12 min" under an hour.
export function formatElapsed(milliseconds: number) {
	const minutes = Math.max(0, Math.floor(milliseconds / 60_000))
	const hours = Math.floor(minutes / 60)
	return hours > 0 ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`
}

// Returns the lane of the Moon on the band of a night: solid while it is above the horizon, with its words as the tooltip
// (moonText), in an IANA zone; a Moon that stays down says so inside the track.
export function moonLane(night: Pick<AstroWeatherNight, 'moon' | 'display'>, zone: string): NightBandLane {
	const spans = night.moon.above.map((span) => ({ start: span.start, end: span.end, look: 'solid' as const }))
	return { id: 'moon', name: 'Moon', spans, title: `Moon ${moonText(night, zone)}`, ...(spans.length === 0 && { note: { text: 'Below the horizon', tone: 'muted' as const } }) }
}

// Most roles named one by one when their devices are not connected; more are counted, so the line stays one line.
const ABSENT_ROLES_NAMED = 2

// What the readiness line reads of the profile.
export interface ReadinessFacts {
	// Name of the observing site; absent when none is chosen.
	readonly site?: string
	// Names of the connections the profile uses.
	readonly connections: readonly string[]
	// Whether those connections are open.
	readonly connection: ProfileConnectionsStatus
	// Roles of the setup with a device assigned.
	readonly assigned: number
	// Assigned roles whose device is connected; fewer than the rest while one is still connecting or disconnecting.
	readonly connected: number
	// Names of the assigned roles whose device is not connected, in display order.
	readonly absent: readonly string[]
	// State of Safety in words, such as Disarmed, and the tone it is shown with.
	readonly safety: readonly [string, StatusTone]
}

// Part of the readiness line.
export interface ReadinessPart {
	readonly text: string
	// Tone it is shown in; absent for a part that is as it should be.
	readonly tone?: StatusTone
}

// Returns the parts of the one line that says whether the profile is ready for a night: its site, its connections, the
// devices of its setup, naming only those not connected (counted beyond ABSENT_ROLES_NAMED), and Safety. A part that asks
// for attention carries its tone.
export function readinessParts({ site, connections, connection, assigned, connected, absent, safety: [safety, tone] }: ReadinessFacts): ReadinessPart[] {
	const open = connection === 'connected' || connection === 'partial'
	const state = connection === 'connected' ? 'connected' : connection === 'partial' ? 'partly connected' : connection === 'connecting' ? 'connecting' : 'not connected'

	return [
		site === undefined ? { text: 'No observing site', tone: 'warning' } : { text: site },
		connections.length === 0 ? { text: 'No connection used', tone: 'warning' } : { text: `${formatList([...connections])} ${state}`, ...(!open && { tone: 'warning' as const }) },
		assigned === 0
			? { text: 'No device assigned', tone: 'warning' }
			: absent.length === 0
				? { text: connected < assigned ? `${connected} of ${assigned} devices connected` : assigned === 1 ? 'Its device connected' : `All ${assigned} devices connected` }
				: { text: absent.length <= ABSENT_ROLES_NAMED ? `${formatList([...absent])} not connected` : `${absent.length} of ${assigned} devices not connected`, tone: 'danger' },
		{ text: `Safety ${safety.charAt(0).toLowerCase()}${safety.slice(1)}`, ...(tone !== 'muted' && tone !== 'success' && { tone }) },
	]
}
