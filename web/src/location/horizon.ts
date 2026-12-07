import type { HorizonPoint } from 'api'
import { validHorizonPoint } from './site'

// Local horizon of an observing site as text: the files of the horizon editors of planetarium and imaging programs, such as
// the .hrz files of N.I.N.A., list one point per line, an azimuth and the altitude the sky is open at there, in degrees.
// Nothing here reads a file from the disk; the editor gives the text of the file the operator picked.

// Parsed horizon file: its points sorted by azimuth, or why it cannot be used.
export type ParsedHorizon = { readonly ok: true; readonly points: HorizonPoint[] } | { readonly ok: false; readonly error: string }

// Most points a horizon keeps; a horizon sampled every 1° has 360.
export const MAX_HORIZON_POINTS = 3600

// Parses the text of a horizon file: one point per line, an azimuth and an altitude in degrees, separated by spaces, tabs,
// commas, or semicolons. Blank lines and lines starting with # or // are skipped; a line that is not two numbers in
// range is an error naming it. An azimuth of 360° is read as 0°, and a repeated azimuth keeps its higher altitude.
export function parseHorizon(text: string): ParsedHorizon {
	const byAzimuth = new Map<number, number>()
	const lines = text.split(/\r?\n/)

	for (const [index, raw] of lines.entries()) {
		const line = raw.trim()
		if (line === '' || line.startsWith('#') || line.startsWith('//')) continue
		const fields = line.split(/[\s,;]+/).filter((field) => field !== '')
		const [azimuth, altitude] = fields.map(Number)
		const point = { azimuth: azimuth === 360 ? 0 : azimuth, altitude }
		if (fields.length !== 2 || !validHorizonPoint(point)) return { ok: false, error: `Line ${index + 1} is not an azimuth from 0° to 360° and an altitude from −90° to 90°` }
		byAzimuth.set(point.azimuth, Math.max(byAzimuth.get(point.azimuth) ?? -90, point.altitude))
	}

	if (byAzimuth.size === 0) return { ok: false, error: 'The file has no point' }
	if (byAzimuth.size > MAX_HORIZON_POINTS) return { ok: false, error: `The file has more than ${MAX_HORIZON_POINTS} points` }
	return { ok: true, points: Array.from(byAzimuth, ([azimuth, altitude]) => ({ azimuth, altitude })).toSorted((a, b) => a.azimuth - b.azimuth) }
}
