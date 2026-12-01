import type { SpiceKernelJob, SpiceKernelReadiness, SpiceKernelSourceKind, SpiceKernelSummary, SpiceSegmentUsage } from 'api'
import { NAIF_NAMES } from 'nebulosa/src/astronomy/ephemeris/kernels/naif'
import { formatDate, formatDateTime, MISSING } from '../../format'
import type { StatusTone } from '../../ui/StatusBadge'

// Display formats of the SPICE Kernel Library tool: NAIF body names, including the small bodies the library's own kernels
// name, segment epochs, signed values, and the labels and tones of readiness, sources, and job states.

// Instant of TDB 0 s past J2000 (2000-01-01 12:00:00 TDB) in Unix milliseconds (UTC): 2000-01-01T11:58:55.816Z.
const J2000_UNIX_MS = Date.UTC(2000, 0, 1, 11, 58, 55, 816)

// Names of small bodies by NAIF code, as the kernels of the library name them (targetNames): every asteroid of an element
// import, and the body of a Horizons or MPC kernel.
export type BodyNames = ReadonlyMap<number, string>

// Names the kernels of the library give their small bodies; a body of the fixed NAIF names keeps that name.
export function bodyNames(kernels: readonly Pick<SpiceKernelSummary, 'targetNames'>[]): BodyNames {
	const names = new Map<number, string>()
	for (const kernel of kernels) for (const [code, name] of Object.entries(kernel.targetNames ?? {})) names.set(Number(code), name)
	return names
}

// Name of a NAIF code with the code, such as "Earth (399)" or "1 Ceres (A801 AA) (20000001)" when the library names it,
// or the code alone when unnamed.
export function naifName(code: number, names?: BodyNames) {
	const name = NAIF_NAMES[code] ?? names?.get(code)
	return name ? `${name} (${code})` : `${code}`
}

// Text of a signed number with the minus sign (U+2212) instead of a hyphen, as wide as the plus sign: "−5.385811 km/s".
export function withMinus(text: string) {
	return text.startsWith('-') ? `−${text.slice(1)}` : text
}

// Epoch in TDB seconds past J2000 of an instant in Unix milliseconds (UTC), under the same approximation as epochDate.
export function epochOf(time: number) {
	return (time - J2000_UNIX_MS) / 1000
}

// UTC date (YYYY-MM-DD) of an epoch in TDB seconds past J2000. The leap seconds since 2000 (under 10 s) and the TDB-TT
// difference (under 2 ms) are ignored, which never matters at the precision of a date.
export function epochDate(seconds: number) {
	return formatDate(J2000_UNIX_MS + seconds * 1000, 'UTC')
}

// Label and tone of each readiness.
export const READINESS: Readonly<Record<SpiceKernelReadiness, { readonly label: string; readonly tone: StatusTone }>> = {
	ready: { label: 'Ready', tone: 'success' },
	missingDependency: { label: 'Needs planetary kernel', tone: 'warning' },
	unsupported: { label: 'Unsupported', tone: 'warning' },
	disabled: { label: 'Disabled', tone: 'muted' },
	loading: { label: 'Loading', tone: 'active' },
	invalid: { label: 'Invalid', tone: 'danger' },
	missing: { label: 'Missing file', tone: 'danger' },
}

// Label and tone of how much of its coverage a segment is selected for.
export const USAGE: Readonly<Record<SpiceSegmentUsage, { readonly label: string; readonly tone: StatusTone }>> = {
	full: { label: 'Used', tone: 'success' },
	partial: { label: 'Partly used', tone: 'neutral' },
	never: { label: 'Never used', tone: 'muted' },
}

// UTC date and time (YYYY-MM-DD HH:MM) of an epoch in TDB seconds past J2000, to the minute, under the same
// approximation as epochDate.
export function epochDateTime(seconds: number) {
	return formatDateTime(J2000_UNIX_MS + seconds * 1000, 'UTC', false)
}

// Label of each source.
export const SOURCE_LABELS: Readonly<Record<SpiceKernelSourceKind, string>> = { naif: 'NASA/JPL', horizons: 'Horizons', mpc: 'MPC orbit', elements: 'MPC elements', import: 'Upload' }

// Label of each job state.
export const JOB_STATE_LABELS: Readonly<Record<SpiceKernelJob['state'], string>> = {
	queued: 'Queued',
	running: 'Transferring',
	validating: 'Validating',
	publishing: 'Publishing',
	completed: 'Completed',
	failed: 'Failed',
	cancelled: 'Cancelled',
}

// Name of a kernel by its id, or the id when the library no longer has it.
export function kernelName(kernels: readonly SpiceKernelSummary[], id: string) {
	return kernels.find((e) => e.id === id)?.name ?? id
}
