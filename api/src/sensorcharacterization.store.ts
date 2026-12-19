import type { SensorCharacterization } from 'nebulosa/src/imaging/analysis/sensor/characterization'
import type { AppDatabase } from './database'

// Persistence of the Sensor Characterization results in the operational database (sensor_characterizations): one row per
// operating point of a camera equipment (gain, offset, readout mode, and binning, each absent when the camera has no such
// control), replaced when the point is measured again, removed with the equipment. The result is the toolkit's
// SensorCharacterization as it was computed; the temperature is a fact of the measurement, never part of the point.

// Operating point a characterization is kept by.
export interface SensorOperatingPointKey {
	// Equipment of the camera.
	readonly cameraId: string
	// Gain and offset settings, in the camera's units; absent when the camera has no such control.
	readonly gain?: number
	readonly offset?: number
	// Readout mode; absent when the camera has none.
	readonly readoutMode?: string
	// Binning of the frames, ≥ 1.
	readonly binX: number
	readonly binY: number
}

// Characterization of an operating point, as stored.
export interface SensorCharacterizationRecord extends SensorOperatingPointKey {
	readonly characterizationId: string
	// Mean sensor temperature of the frames, °C; absent when the camera reported none.
	readonly temperature?: number
	readonly result: SensorCharacterization
	// When it was measured, Unix milliseconds (UTC).
	readonly measuredAt: number
}

// Row of sensor_characterizations.
interface SensorCharacterizationRow {
	readonly characterization_id: string
	readonly camera_id: string
	readonly gain: number | null
	readonly offset: number | null
	readonly readout_mode: string | null
	readonly bin_x: number
	readonly bin_y: number
	readonly temperature: number | null
	readonly result: string
	readonly measured_at: number
}

// Condition selecting the row of an operating point, NULL matching an absent control.
const MATCHES_POINT = 'camera_id = ? AND gain IS ? AND offset IS ? AND readout_mode IS ? AND bin_x = ? AND bin_y = ?'

// Values of MATCHES_POINT: the camera, its controls (NULL when absent), and the binning.
type PointValues = [string, number | null, number | null, string | null, number, number]

// Returns the values of MATCHES_POINT for a key.
function pointValues({ cameraId, gain, offset, readoutMode, binX, binY }: SensorOperatingPointKey): PointValues {
	return [cameraId, gain ?? null, offset ?? null, readoutMode ?? null, binX, binY]
}

// Returns the record of a row.
function recordOf(row: SensorCharacterizationRow): SensorCharacterizationRecord {
	return {
		characterizationId: row.characterization_id,
		cameraId: row.camera_id,
		...(row.gain !== null && { gain: row.gain }),
		...(row.offset !== null && { offset: row.offset }),
		...(row.readout_mode !== null && { readoutMode: row.readout_mode }),
		binX: row.bin_x,
		binY: row.bin_y,
		...(row.temperature !== null && { temperature: row.temperature }),
		result: JSON.parse(row.result) as SensorCharacterization,
		measuredAt: row.measured_at,
	}
}

// Characterizations of the cameras of the operational database.
export class SensorCharacterizationStore {
	// Creates the store over database.
	constructor(readonly database: AppDatabase) {}

	// Returns the characterizations of a camera equipment, newest first.
	list(cameraId: string): SensorCharacterizationRecord[] {
		return this.database.db.query<SensorCharacterizationRow, [string]>('SELECT * FROM sensor_characterizations WHERE camera_id = ? ORDER BY measured_at DESC, characterization_id').all(cameraId).map(recordOf)
	}

	// Returns the characterization of an operating point; undefined when it was never measured.
	find(key: SensorOperatingPointKey): SensorCharacterizationRecord | undefined {
		const row = this.database.db.query<SensorCharacterizationRow, PointValues>(`SELECT * FROM sensor_characterizations WHERE ${MATCHES_POINT}`).get(...pointValues(key))
		return row ? recordOf(row) : undefined
	}

	// Saves the characterization of an operating point, replacing the one it held, in one transaction, and returns it.
	// Throws when the database cannot be written or the camera equipment does not exist; nothing is saved then.
	save(key: SensorOperatingPointKey, result: SensorCharacterization, temperature: number | undefined, measuredAt: number = Date.now()): SensorCharacterizationRecord {
		const record: SensorCharacterizationRecord = { ...key, characterizationId: Bun.randomUUIDv7(), ...(temperature !== undefined && { temperature }), result, measuredAt }

		this.database.write(() => {
			this.database.db.query(`DELETE FROM sensor_characterizations WHERE ${MATCHES_POINT}`).run(...pointValues(key))
			this.database.db
				.query('INSERT INTO sensor_characterizations (characterization_id, camera_id, gain, offset, readout_mode, bin_x, bin_y, temperature, result, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
				.run(record.characterizationId, ...pointValues(key), temperature ?? null, JSON.stringify(result), measuredAt)
		})

		return record
	}

	// Forgets a characterization and returns it; undefined when there is none with this id.
	remove(characterizationId: string): SensorCharacterizationRecord | undefined {
		return this.database.write(() => {
			const row = this.database.db.query<SensorCharacterizationRow, [string]>('SELECT * FROM sensor_characterizations WHERE characterization_id = ?').get(characterizationId)
			if (!row) return undefined
			this.database.db.query('DELETE FROM sensor_characterizations WHERE characterization_id = ?').run(characterizationId)
			return recordOf(row)
		})
	}
}
