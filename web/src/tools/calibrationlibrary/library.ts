import type { CalibrationGroupSummary, CalibrationJobSummary, CalibrationMaster, CalibrationKind, MasterCalibrationState, CalibrationMetadata, CalibrationRecipe, Equipment, Evidenced, EvidenceLevel, GroupReadiness, HeaderMetadata, OverridableField, ProductStatus, SourceOrigin, SourceStatus } from 'api'
import type { CalibrationList } from '../../calibrationlibrary/calibrationlibrary'
import { equipmentOf } from '../../equipment/inventory'
import { formatExposureTime, formatTemperature, formatZonedDateTime, MISSING } from '../../format'
import type { StatusTone } from '../../ui/StatusBadge'

// What the Calibration Library tool shows of what the server decided: labels, tones, and the coverage of a page of groups.
// Pure, so none of it needs a tab. Nothing here judges a frame; every state and reason is the server's.

// Sections of the tool, in control order.
export const LIBRARY_SECTIONS = ['library', 'frames', 'masters'] as const

// Section of the tool.
export type LibrarySection = (typeof LIBRARY_SECTIONS)[number]

// List of the library each section pages through.
export const SECTION_LISTS: Readonly<Record<LibrarySection, CalibrationList>> = { library: 'groups', frames: 'sources', masters: 'masters' }

// Label of each section.
export const SECTION_LABELS: Readonly<Record<LibrarySection, string>> = { library: 'Library', frames: 'Frames', masters: 'Masters' }

// Roles, in control order.
export const CALIBRATION_KINDS: readonly CalibrationKind[] = ['dark', 'bias', 'darkFlat', 'flat']

// Label of each role.
export const KIND_LABELS: Readonly<Record<CalibrationKind, string>> = { dark: 'Dark', bias: 'Bias', darkFlat: 'Dark-Flat', flat: 'Flat' }

// Choices of the role filter: every role, or one.
export const KIND_FILTERS = ['all', ...CALIBRATION_KINDS] as const

// Choice of the role filter.
export type KindFilter = (typeof KIND_FILTERS)[number]

// Label of each state of a group.
export const READINESS_LABELS: Readonly<Record<GroupReadiness, string>> = { ready: 'Ready', needsReview: 'Needs Review', incomplete: 'Incomplete', incompatible: 'Incompatible', missingFiles: 'Missing Files', notSupported: 'Not Supported' }

// Tone of each state of a group.
export const READINESS_TONES: Readonly<Record<GroupReadiness, StatusTone>> = { ready: 'success', needsReview: 'warning', incomplete: 'muted', incompatible: 'danger', missingFiles: 'danger', notSupported: 'muted' }

// Label of each state of a file.
export const SOURCE_STATUS_LABELS: Readonly<Record<SourceStatus, string>> = { available: 'Available', missing: 'Missing', changed: 'Changed', corrupt: 'Corrupt' }

// Tone of each state of a file.
export const SOURCE_STATUS_TONES: Readonly<Record<SourceStatus, StatusTone>> = { available: 'success', missing: 'danger', changed: 'danger', corrupt: 'danger' }

// Label of each origin of a frame.
export const ORIGIN_LABELS: Readonly<Record<SourceOrigin, string>> = { darkPlan: 'Dark Library', flatWizard: 'Flat Wizard', import: 'Imported' }

// Label of each state of a master.
export const PRODUCT_STATUS_LABELS: Readonly<Record<ProductStatus, string>> = { ready: 'Ready', warning: 'Warnings', stale: 'Stale', unavailable: 'Unavailable' }

// Tone of each state of a master.
export const PRODUCT_STATUS_TONES: Readonly<Record<ProductStatus, StatusTone>> = { ready: 'success', warning: 'warning', stale: 'warning', unavailable: 'danger' }

// Label of each way of knowing a value.
export const EVIDENCE_LABELS: Readonly<Record<EvidenceLevel, string>> = { verified: 'From the file', planDeclared: 'From the plan', operatorDeclared: 'Declared by an operator', unknown: 'Unknown' }

// Combination methods, in control order.
export const RECIPE_METHODS: readonly CalibrationRecipe['method'][] = ['sigmaClip', 'median', 'mean']

// Label of each combination method.
export const METHOD_LABELS: Readonly<Record<CalibrationRecipe['method'], string>> = { sigmaClip: 'Sigma-Clipped Mean', median: 'Median', mean: 'Mean' }

// What the pixels of each kind of master hold, as the Contents of a master says.
export const CALIBRATION_STATE_LABELS: Readonly<Record<MasterCalibrationState, string>> = { rawBiasIncluded: 'Bias Included', rawBias: 'Bias Only', calibratedNormalized: 'Calibrated and Normalized' }

// Fields that can be declared, in control order, with their labels.
export const OVERRIDE_LABELS: Readonly<Record<OverridableField, string>> = {
	exposure: 'Exposure (s)',
	setTemperature: 'Target temperature (°C)',
	sensorTemperature: 'Sensor temperature (°C)',
	gain: 'Gain',
	offset: 'Offset',
	binX: 'Binning X',
	binY: 'Binning Y',
	readoutMode: 'Readout mode',
	filter: 'Filter',
	telescope: 'Telescope',
	focalLength: 'Focal length (mm)',
}

// Whether a field holds text rather than a number.
export function overrideIsText(field: OverridableField) {
	return field === 'readoutMode' || field === 'filter' || field === 'telescope'
}

// Value an operator typed for a field, as the server keeps it: an exposure typed in seconds becomes integer microseconds,
// another number is kept as typed, and text is kept as is.
export function overrideValue(field: OverridableField, text: string) {
	if (overrideIsText(field)) return text
	const value = Number(text)
	return field === 'exposure' ? Math.round(value * 1000000) : value
}

// Text of a value, a dash when unknown.
function valueText<T>({ value }: Evidenced<T>, format: (value: T) => string = String) {
	return value === undefined ? MISSING : format(value)
}

// Text of an exposure in integer microseconds, in the seconds an operator chose.
export function exposureText(metadata: Pick<CalibrationMetadata, 'exposure'>) {
	return valueText(metadata.exposure, (value) => formatExposureTime(value / 1000000))
}

// Text of a temperature: the target when there is one, what the sensor read otherwise, and unverified without either.
export function temperatureText({ setTemperature, sensorTemperature }: Pick<CalibrationMetadata, 'setTemperature' | 'sensorTemperature'>) {
	if (setTemperature.value !== undefined) return formatTemperature(setTemperature.value)
	return sensorTemperature.value === undefined ? 'Unverified' : formatTemperature(sensorTemperature.value)
}

// Text of an operating point.
export function settingsText({ gain, offset, binX, binY, readoutMode }: Pick<HeaderMetadata, 'gain' | 'offset' | 'binX' | 'binY' | 'readoutMode'>) {
	return [`Gain ${valueText(gain)}`, `Offset ${valueText(offset)}`, `Bin ${valueText(binX)}×${valueText(binY)}`, ...(readoutMode.value === undefined ? [] : [readoutMode.value])].join(' · ')
}

// Text of what distinguishes a group among those of its role.
export function groupTitle({ kind, metadata, exposures }: Pick<CalibrationGroupSummary, 'kind' | 'metadata' | 'exposures'>) {
	if (kind === 'flat') return `${metadata.filter.value ?? 'No filter'} · ${exposures ? `${Number((exposures[0] / 1000000).toPrecision(6))}–${formatExposureTime(exposures[1] / 1000000)}` : exposureText(metadata)}`
	if (kind === 'bias') return `${metadata.width}×${metadata.height}`
	return `${exposureText(metadata)} · ${temperatureText(metadata)}`
}

// Camera of the inventory as the tool names it.
type NamedCamera = Pick<Equipment, 'id' | 'name'>

// Returns the name of the equipment of a camera, or a placeholder for none or one the inventory does not hold.
export function cameraName(cameras: readonly NamedCamera[], id: string | undefined) {
	return equipmentOf(cameras, id)?.name ?? (id === undefined ? 'No camera' : 'Unknown camera')
}

// Returns the camera an import suggests for frames whose headers give a camera name: the one equipment of the cameras,
// not archived, that a device of that name was ever seen as, or undefined when there is none or more than one. Two units
// of one model give the same name, so the operator confirms it.
export function suggestedCamera(cameras: readonly Pick<Equipment, 'id' | 'archived' | 'identities'>[], deviceName: string) {
	const named = cameras.filter((camera) => !camera.archived && camera.identities.some((identity) => identity.deviceName === deviceName))
	return named.length === 1 ? named[0].id : undefined
}

// Name of the equipment of the camera a set of frames was recorded against, with the name their headers give when it
// differs.
export function cameraText({ cameraId, cameraName: headerName }: Pick<CalibrationMetadata, 'cameraId' | 'cameraName'>, cameras: readonly NamedCamera[]) {
	const name = cameraName(cameras, cameraId)
	return headerName === undefined || headerName === name ? name : `${name} (${headerName})`
}

// Name of a master: its id and when it was published, to the minute in a zone (named unless it is the active site's),
// which tell apart masters of the same frames.
export function masterName({ masterId, createdAt }: { readonly masterId: number; readonly createdAt: number }, timeZone: string) {
	return `#${masterId} · ${formatZonedDateTime(createdAt, timeZone, false)}`
}

// Explains the state of a master, in the words shown under its badge: why its file cannot be used, why it is stale, and
// what it was published with that makes it carry warnings (too few frames, and what an operator accepted when building
// it). Empty for a ready master.
export function masterWarnings({ status, diagnostics, acknowledged }: Pick<CalibrationMaster, 'status' | 'diagnostics' | 'acknowledged'>) {
	const warnings: string[] = []
	if (status === 'unavailable') warnings.push('Its file is missing, or is no longer the one published.')
	if (status === 'stale') warnings.push('A master it was corrected with is unavailable.')
	if (diagnostics.lowSampleCount) warnings.push(`Only ${diagnostics.integratedFrames === 1 ? '1 frame was' : `${diagnostics.integratedFrames} frames were`} integrated, fewer than recommended, so its noise and rejection are less reliable.`)
	for (const { message } of acknowledged) warnings.push(`Accepted when built: ${message}.`)
	return warnings
}

// One row of coverage: a camera and operating point, and what exists of each role.
export interface CoverageRow {
	// Stable key of the operating point.
	readonly key: string
	// Camera and settings, as text.
	readonly camera: string
	readonly settings: string
	// Groups that serve each role, and those of them with a usable master of it.
	readonly kinds: Readonly<Record<CalibrationKind, { readonly groups: number; readonly masters: number }>>
}

// Summarizes groups by equipment of their camera (named from cameras) and operating point, which shows where masters
// are missing without choosing one for anything. A group serves the roles of the masters built from it (darks may be built
// as dark-flats), or its own role while it has none, so a group of darks taken for flats counts as a dark-flat, not as a
// dark without a master.
export function coverage(groups: readonly CalibrationGroupSummary[], cameras: readonly NamedCamera[]): readonly CoverageRow[] {
	const rows = new Map<string, { key: string; camera: string; settings: string; kinds: Record<CalibrationKind, { groups: number; masters: number }> }>()

	for (const { kind, metadata, masters } of groups) {
		const camera = cameraName(cameras, metadata.cameraId)
		const settings = settingsText(metadata)
		const key = `${metadata.cameraId}|${settings}|${metadata.width}x${metadata.height}`
		let row = rows.get(key)

		if (!row) {
			row = { key, camera, settings, kinds: { dark: { groups: 0, masters: 0 }, bias: { groups: 0, masters: 0 }, darkFlat: { groups: 0, masters: 0 }, flat: { groups: 0, masters: 0 } } }
			rows.set(key, row)
		}

		const roles = masters.length === 0 ? [kind] : [...new Set(masters.map((master) => master.kind))]

		for (const role of roles) {
			row.kinds[role].groups++
			if (masters.some((master) => master.kind === role && master.status !== 'unavailable')) row.kinds[role].masters++
		}
	}

	return Array.from(rows.values())
}

// Share of a job done, from 0 to 1.
export function jobFraction({ progress, frames }: Pick<CalibrationJobSummary, 'progress' | 'frames'>) {
	if (progress.rowsTotal > 0) return Math.min(1, progress.rowsCombined / progress.rowsTotal)
	return frames ? Math.min(1, progress.framesValidated / frames) : 0
}

// Import a review follows, as its start answered.
export interface StartedImport {
	// Job the start answered.
	readonly job: CalibrationJobSummary
	// Epoch of the server process the tab knew when the start answered; undefined when it knew none.
	readonly epoch?: string
}

// Returns the job of an import as this tab knows it: its latest update, else the start answer. Undefined once the
// server process that ran it is gone, the epoch the tab knows no longer being the one it started on, since a new
// process knows nothing of it and sends nothing more.
export function importJob(jobs: Readonly<Record<string, CalibrationJobSummary>>, epoch: string | undefined, started: StartedImport): CalibrationJobSummary | undefined {
	if (started.epoch !== undefined && started.epoch !== epoch) return undefined
	return jobs[started.job.jobId] ?? started.job
}
