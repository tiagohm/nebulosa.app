import type { SequencerRunRecord, SequencerRunSnapshot } from 'api'

// Pure decisions of Tonight, the console of the night: which of its five states it shows, from what the mirrors of the
// tab already hold, the run it follows when several go on, and the run a night just ended with. Tonight owns no state:
// everything here is read, never kept.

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
