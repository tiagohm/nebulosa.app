import type { AppDatabase } from './database'
import type { FlatWizardSearch } from './flatwizard'

// Store of the trained flat values: what the Flat Wizard found for one configuration of the camera, the panel, the filter,
// and the sensor, kept in the operational database by the equipment of the camera and of the panel, so the next session
// through the same configuration starts its search there. A configuration is named by what stays fixed during the search:
// the brightness of the panel for an exposure search, the exposure for a brightness search; what was found is the other.
// One entry per configuration, replaced each time it is trained. Exposures are seconds, brightness the panel's units,
// levels DN, instants Unix milliseconds.

// Configuration a value is trained for.
export interface TrainedFlatKey {
	// Equipment of the camera.
	readonly cameraId: string
	// Equipment of the flat panel; absent without one.
	readonly panelId?: string
	// Name of the filter, as the session named it.
	readonly filterName: string
	readonly binX: number
	readonly binY: number
	readonly gain: number
	readonly offset: number
	// Readout mode; empty when the camera has none.
	readonly readoutMode: string
	// What the search finds.
	readonly search: FlatWizardSearch
	// What stays fixed: the brightness of the panel for an exposure search (absent without a panel), or the exposure for a
	// brightness search.
	readonly fixed?: number
}

// A trained value.
export interface TrainedFlat extends TrainedFlatKey {
	// Id of the entry.
	readonly trainedId: string
	// What was found: the exposure, or the brightness.
	readonly found: number
	// Level the accepted trial reached.
	readonly level: number
	// When it was trained.
	readonly updatedAt: number
}

// Row of trained_flats.
interface TrainedFlatRow {
	readonly trained_id: string
	readonly camera_id: string
	readonly panel_id: string | null
	readonly filter_name: string
	readonly bin_x: number
	readonly bin_y: number
	readonly gain: number
	readonly offset: number
	readonly readout_mode: string
	readonly search: FlatWizardSearch
	readonly fixed_value: number | null
	readonly found_value: number
	readonly level: number
	readonly updated_at: number
}

// Columns of a row.
const COLUMNS = 'trained_id, camera_id, panel_id, filter_name, bin_x, bin_y, gain, offset, readout_mode, search, fixed_value, found_value, level, updated_at'

// Condition matching the configuration of a key; NULL matches NULL through IS.
const MATCHES_KEY = 'camera_id = ? AND panel_id IS ? AND filter_name = ? AND bin_x = ? AND bin_y = ? AND gain = ? AND offset = ? AND readout_mode = ? AND search = ? AND fixed_value IS ?'

// Bound values of MATCHES_KEY.
function keyValues(key: TrainedFlatKey): [string, string | null, string, number, number, number, number, string, string, number | null] {
	return [key.cameraId, key.panelId ?? null, key.filterName, key.binX, key.binY, key.gain, key.offset, key.readoutMode, key.search, key.fixed ?? null]
}

// Trained flat values of every camera.
export class TrainedFlatStore {
	// Creates the store of the values in database.
	constructor(readonly database: AppDatabase) {}

	// Returns the value trained for a configuration, or undefined when none was.
	find(key: TrainedFlatKey): TrainedFlat | undefined {
		const row = this.database.db.query<TrainedFlatRow, ReturnType<typeof keyValues>>(`SELECT ${COLUMNS} FROM trained_flats WHERE ${MATCHES_KEY}`).get(...keyValues(key))
		return row ? entryOf(row) : undefined
	}

	// Trains a configuration with what was found and the level reached, replacing what it held, in one transaction, and
	// returns the entry. Throws when the database cannot be written or an equipment does not exist; nothing is saved then.
	save(key: TrainedFlatKey, found: number, level: number, time: number = Date.now()): TrainedFlat {
		const entry: TrainedFlat = { ...key, trainedId: Bun.randomUUIDv7(), found, level, updatedAt: time }

		this.database.write(() => {
			this.database.db.query(`DELETE FROM trained_flats WHERE ${MATCHES_KEY}`).run(...keyValues(key))
			this.database.db.query(`INSERT INTO trained_flats (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(entry.trainedId, ...keyValues(key).slice(0, 2), key.filterName, key.binX, key.binY, key.gain, key.offset, key.readoutMode, key.search, key.fixed ?? null, found, level, time)
		})

		return entry
	}

	// Returns the values trained for a camera, by filter name then newest first.
	list(cameraId: string): TrainedFlat[] {
		return this.database.db.query<TrainedFlatRow, [string]>(`SELECT ${COLUMNS} FROM trained_flats WHERE camera_id = ? ORDER BY filter_name, updated_at DESC`).all(cameraId).map(entryOf)
	}

	// Forgets a value and returns it, or undefined when there is none with this id.
	remove(trainedId: string): TrainedFlat | undefined {
		const row = this.database.db.query<TrainedFlatRow, [string]>(`SELECT ${COLUMNS} FROM trained_flats WHERE trained_id = ?`).get(trainedId)
		if (!row) return undefined
		this.database.db.query('DELETE FROM trained_flats WHERE trained_id = ?').run(trainedId)
		return entryOf(row)
	}
}

// Entry of a row.
function entryOf(row: TrainedFlatRow): TrainedFlat {
	return {
		trainedId: row.trained_id,
		cameraId: row.camera_id,
		...(row.panel_id !== null && { panelId: row.panel_id }),
		filterName: row.filter_name,
		binX: row.bin_x,
		binY: row.bin_y,
		gain: row.gain,
		offset: row.offset,
		readoutMode: row.readout_mode,
		search: row.search,
		...(row.fixed_value !== null && { fixed: row.fixed_value }),
		found: row.found_value,
		level: row.level,
		updatedAt: row.updated_at,
	}
}
