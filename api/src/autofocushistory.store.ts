import type { AutoFocusFittingMode } from 'nebulosa/src/observation/focus/autofocus'
import type { AppDatabase } from './database'
import type { TemperatureSourceType } from './devices'

// Store of the Auto Focus history: the outcome of every run that completed or failed, kept in the operational database by
// the equipment of its focuser, so it follows the focuser whatever connection reaches it. Each row holds where the best
// focus was, through which filter of which wheel, at what temperature and altitude, and the sampled curve; never the
// frames. The newest MAX_AUTOFOCUS_RUNS of a focuser are kept. Positions are steps of the focuser's logical counter, HFD
// pixels, temperatures °C, altitudes radians, and times Unix milliseconds (UTC).

// Runs kept per focuser; adding one deletes the oldest beyond it.
export const MAX_AUTOFOCUS_RUNS = 1000

// Filter a run measured its curve through.
export interface AutoFocusRunFilter {
	// Slot, 0-based.
	readonly slot: number
	// Name the wheel reported for it.
	readonly name: string
}

// A run of the history without its sampled curve.
export interface AutoFocusRunHeader {
	// Id of the run: the id of its Auto Focus session.
	readonly runId: string
	// When it ended.
	readonly endedAt: number
	// Equipment of the focuser.
	readonly focuserId: string
	// Equipment of the camera and of the filter wheel; absent when unknown or without a wheel.
	readonly cameraId?: string
	readonly wheelId?: string
	// Names of the focuser and of the camera, for people.
	readonly focuserName: string
	readonly cameraName: string
	// How it ended.
	readonly state: 'completed' | 'failed'
	// Filter the curve was measured through; absent without a wheel.
	readonly filter?: AutoFocusRunFilter
	// Best focus the curve placed; absent when the run failed before.
	readonly bestPosition?: number
	// HFD of the fitted curve at the best focus and of the verification frame.
	readonly estimatedHfd?: number
	readonly verifiedHfd?: number
	// Mean temperature over the sweep and the type of the device that read it; absent when none was read.
	readonly temperature?: number
	readonly temperatureSource?: TemperatureSourceType
	// Altitude the mount pointed at when it ended; absent without a mount that reports a site.
	readonly altitude?: number
	// Curve fitting and distance between sampled positions, steps.
	readonly fittingMode: AutoFocusFittingMode
	readonly stepSize: number
	// Why it failed, for people; absent when it completed.
	readonly error?: string
	// Whether the operator excluded it from the start at the last focus and from the fit.
	readonly excluded: boolean
}

// Sampled position, steps, and its HFD, pixels, or null for an invalid point.
export type AutoFocusRunSample = readonly [position: number, hfd: number | null]

// A run of the history with its sampled curve.
export interface AutoFocusRun extends AutoFocusRunHeader {
	// Sampled positions in capture order.
	readonly samples: readonly AutoFocusRunSample[]
}

// Filters of a list of runs.
export interface AutoFocusRunQuery {
	// Oldest end of a run listed, Unix milliseconds; absent lists them all.
	readonly since?: number
	// Most runs listed, newest first.
	readonly limit: number
}

// Row of autofocus_runs without its samples.
interface AutoFocusRunRow {
	readonly run_id: string
	readonly ended_at: number
	readonly focuser_id: string
	readonly camera_id: string | null
	readonly wheel_id: string | null
	readonly focuser_name: string
	readonly camera_name: string
	readonly state: 'completed' | 'failed'
	readonly filter_slot: number | null
	readonly filter_name: string | null
	readonly best_position: number | null
	readonly estimated_hfd: number | null
	readonly verified_hfd: number | null
	readonly temperature: number | null
	readonly temperature_source: TemperatureSourceType | null
	readonly altitude: number | null
	readonly fitting_mode: AutoFocusFittingMode
	readonly step_size: number
	readonly error: string | null
	readonly excluded: number
}

// Columns of a header.
const HEADER_COLUMNS = 'run_id, ended_at, focuser_id, camera_id, wheel_id, focuser_name, camera_name, state, filter_slot, filter_name, best_position, estimated_hfd, verified_hfd, temperature, temperature_source, altitude, fitting_mode, step_size, error, excluded'

// Auto Focus runs of every focuser.
export class AutoFocusHistoryStore {
	// Creates the store of the runs in database.
	constructor(readonly database: AppDatabase) {}

	// Saves a run and deletes the oldest of its focuser beyond MAX_AUTOFOCUS_RUNS, in one transaction. Throws when the
	// database cannot be written, or when an equipment it names does not exist; nothing is saved then.
	insert(run: AutoFocusRun) {
		this.database.write(() => {
			this.database.db
				.query(`INSERT INTO autofocus_runs (${HEADER_COLUMNS}, samples) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
				.run(
					run.runId,
					run.endedAt,
					run.focuserId,
					run.cameraId ?? null,
					run.wheelId ?? null,
					run.focuserName,
					run.cameraName,
					run.state,
					run.filter?.slot ?? null,
					run.filter?.name ?? null,
					run.bestPosition ?? null,
					run.estimatedHfd ?? null,
					run.verifiedHfd ?? null,
					run.temperature ?? null,
					run.temperatureSource ?? null,
					run.altitude ?? null,
					run.fittingMode,
					run.stepSize,
					run.error ?? null,
					run.excluded ? 1 : 0,
					JSON.stringify(run.samples),
				)
			this.database.db.query('DELETE FROM autofocus_runs WHERE focuser_id = ?1 AND run_id NOT IN (SELECT run_id FROM autofocus_runs WHERE focuser_id = ?1 ORDER BY ended_at DESC LIMIT ?2)').run(run.focuserId, MAX_AUTOFOCUS_RUNS)
		})
	}

	// Returns the runs of a focuser, newest first, without their samples.
	list(focuserId: string, { since = 0, limit }: AutoFocusRunQuery): AutoFocusRunHeader[] {
		return this.database.db.query<AutoFocusRunRow, [string, number, number]>(`SELECT ${HEADER_COLUMNS} FROM autofocus_runs WHERE focuser_id = ? AND ended_at >= ? ORDER BY ended_at DESC LIMIT ?`).all(focuserId, since, limit).map(headerOf)
	}

	// Returns a run with its samples, or undefined when there is none with this id.
	get(runId: string): AutoFocusRun | undefined {
		const row = this.database.db.query<AutoFocusRunRow & { readonly samples: string }, [string]>(`SELECT ${HEADER_COLUMNS}, samples FROM autofocus_runs WHERE run_id = ?`).get(runId)
		return row ? { ...headerOf(row), samples: JSON.parse(row.samples) as AutoFocusRunSample[] } : undefined
	}

	// Returns the newest completed run of a focuser that is not excluded and measured its curve through the same filter of
	// the same wheel, by slot and name, or without any wheel when wheelId is undefined (a run through a wheel without
	// equipment, or whose wheel was removed, matches neither); undefined when there is none.
	lastFocus(focuserId: string, wheelId: string | undefined, filter: AutoFocusRunFilter | undefined): AutoFocusRunHeader | undefined {
		const row =
			wheelId === undefined || filter === undefined
				? this.database.db.query<AutoFocusRunRow, [string]>(`SELECT ${HEADER_COLUMNS} FROM autofocus_runs WHERE focuser_id = ? AND wheel_id IS NULL AND filter_slot IS NULL AND state = 'completed' AND excluded = 0 AND best_position IS NOT NULL ORDER BY ended_at DESC LIMIT 1`).get(focuserId)
				: this.database.db
						.query<AutoFocusRunRow, [string, string, number, string]>(`SELECT ${HEADER_COLUMNS} FROM autofocus_runs WHERE focuser_id = ? AND wheel_id = ? AND filter_slot = ? AND filter_name = ? AND state = 'completed' AND excluded = 0 AND best_position IS NOT NULL ORDER BY ended_at DESC LIMIT 1`)
						.get(focuserId, wheelId, filter.slot, filter.name)
		return row ? headerOf(row) : undefined
	}

	// Excludes a run from the start at the last focus and from the fit, or includes it again. Returns the run as it is
	// now, or undefined when there is none with this id.
	setExcluded(runId: string, excluded: boolean): AutoFocusRunHeader | undefined {
		this.database.db.query('UPDATE autofocus_runs SET excluded = ? WHERE run_id = ?').run(excluded ? 1 : 0, runId)
		const row = this.database.db.query<AutoFocusRunRow, [string]>(`SELECT ${HEADER_COLUMNS} FROM autofocus_runs WHERE run_id = ?`).get(runId)
		return row ? headerOf(row) : undefined
	}
}

// Header of a row.
function headerOf(row: AutoFocusRunRow): AutoFocusRunHeader {
	return {
		runId: row.run_id,
		endedAt: row.ended_at,
		focuserId: row.focuser_id,
		...(row.camera_id !== null && { cameraId: row.camera_id }),
		...(row.wheel_id !== null && { wheelId: row.wheel_id }),
		focuserName: row.focuser_name,
		cameraName: row.camera_name,
		state: row.state,
		...(row.filter_slot !== null && { filter: { slot: row.filter_slot, name: row.filter_name ?? `Slot ${row.filter_slot + 1}` } }),
		...(row.best_position !== null && { bestPosition: row.best_position }),
		...(row.estimated_hfd !== null && { estimatedHfd: row.estimated_hfd }),
		...(row.verified_hfd !== null && { verifiedHfd: row.verified_hfd }),
		...(row.temperature !== null && { temperature: row.temperature }),
		...(row.temperature_source !== null && { temperatureSource: row.temperature_source }),
		...(row.altitude !== null && { altitude: row.altitude }),
		fittingMode: row.fitting_mode,
		stepSize: row.step_size,
		...(row.error !== null && { error: row.error }),
		excluded: row.excluded === 1,
	}
}
