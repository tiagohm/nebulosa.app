// Scientific compatibility of calibration frames and masters: what a frame declares about itself and how sure it is, which
// of those facts must agree before frames can be combined, and what a group of them is ready for. Everything here is
// pure, so the policy can be read and tested apart from files and jobs. Exposures are integer microseconds, because
// comparing canonical integers never merges 179.9 s with 180 s by a rounded label; temperatures are degrees Celsius.
// Unknown is never a wildcard between frames: it stays visible, asks for a review, and never agrees with a known value.
// The camera equipment that took a frame is always known and comes first: frames of different cameras
// never combine, and a master only calibrates a target of its own camera.

// Role of a calibration frame or master.
export type CalibrationKind = 'dark' | 'bias' | 'darkFlat' | 'flat'

// How a value is known:
// - verified: read from the metadata of the file.
// - planDeclared: recorded by an immutable capture plan, for what a driver leaves out of its files.
// - operatorDeclared: an override an operator declared, which never becomes a measurement.
// - unknown: nothing says.
export type EvidenceLevel = 'verified' | 'planDeclared' | 'operatorDeclared' | 'unknown'

// A value and how it is known.
export interface Evidenced<T> {
	// The value; absent when unknown.
	readonly value?: T
	// How it is known.
	readonly evidence: EvidenceLevel
}

// What the header of a frame says, before the library knows which camera took it. Sample geometry is always read from
// the file.
export interface HeaderMetadata {
	// Name of the camera the header or a wizard gives, shown to people and never compared.
	readonly cameraName?: string
	// Exposure, in integer microseconds.
	readonly exposure: Evidenced<number>
	// Target sensor temperature, in degrees Celsius.
	readonly setTemperature: Evidenced<number>
	// Observed sensor temperature, in degrees Celsius.
	readonly sensorTemperature: Evidenced<number>
	// Gain, in driver units; never converted to e-/ADU.
	readonly gain: Evidenced<number>
	// Offset, in driver units.
	readonly offset: Evidenced<number>
	// Binning factors.
	readonly binX: Evidenced<number>
	readonly binY: Evidenced<number>
	// Readout mode of the driver.
	readonly readoutMode: Evidenced<string>
	// Filter in the beam when the frame was taken.
	readonly filter: Evidenced<string>
	// Telescope the frame was taken through.
	readonly telescope: Evidenced<string>
	// Focal length, in millimeters.
	readonly focalLength: Evidenced<number>
	// Mechanical angle of the rotator, in degrees within [0, 360) (ROTATANG); unknown without a rotator.
	readonly rotatorAngle: Evidenced<number>
	// Image size of the file, in pixels, and channels per pixel.
	readonly width: number
	readonly height: number
	readonly channels: number
	// BITPIX of the file; an equal size does not make equal samples.
	readonly bitpix: number
	// Subframe origin (XORGSUBF, YORGSUBF), in pixels; absent when the file does not say.
	readonly originX?: number
	readonly originY?: number
	// CFA pattern; absent for a mono or interleaved sensor.
	readonly cfa?: string
	// CFA origin offsets (XBAYROFF, YBAYROFF), in pixels.
	readonly bayerOffsetX?: number
	readonly bayerOffsetY?: number
}

// What is known about a frame or master of the library: its header, and the equipment of the camera that took it.
// The camera carries no evidence of its own: the origin of the frame (a Dark Library plan, a Flat Wizard session, an
// import) says who declared it, and a master inherits it from its group.
export interface CalibrationMetadata extends HeaderMetadata {
	// Id of the equipment of the camera that took it.
	readonly cameraId: string
}

// Fields an override can set, each only while its value is unknown.
export const OVERRIDABLE_FIELDS = ['exposure', 'setTemperature', 'sensorTemperature', 'gain', 'offset', 'binX', 'binY', 'readoutMode', 'filter', 'telescope', 'focalLength'] as const satisfies readonly (keyof CalibrationMetadata)[]

// Field an override can set.
export type OverridableField = (typeof OVERRIDABLE_FIELDS)[number]

// How much a finding stops:
// - blocker: the frames cannot be combined.
// - review: an operator must accept it, and automatic generation stops.
// - notice: shown, and stops nothing.
export type FindingSeverity = 'blocker' | 'review' | 'notice'

// Stable code of a finding.
export type FindingCode = 'incompatibleFrames' | 'unknownMetadata' | 'unverifiedTemperature' | 'temperatureSpread' | 'rotatorSpread' | 'lowSampleCount' | 'warnedFrames' | 'operatorMetadata' | 'incompleteGroup' | 'sourceMissing' | 'insufficientFrames' | 'invalidFlatCorrection'

// One explained reason about a set of frames.
export interface CompatibilityFinding {
	// Field it is about.
	readonly field: string
	// Stable code.
	readonly code: FindingCode
	// How much it stops.
	readonly severity: FindingSeverity
	// Sentence for the operator.
	readonly message: string
}

// Explained state of a group:
// - ready: a master can be built with nothing to accept.
// - needsReview: an operator must accept what cannot be verified.
// - incomplete: fewer usable frames than its plan required.
// - incompatible: its frames disagree.
// - missingFiles: some of its files are gone or changed.
// - notSupported: no frame can be read by the integrator.
export type GroupReadiness = 'ready' | 'needsReview' | 'incomplete' | 'incompatible' | 'missingFiles' | 'notSupported'

// Combination settings of a master.
export interface CalibrationRecipe {
	// How samples are combined.
	readonly method: 'sigmaClip' | 'median' | 'mean'
	// Rejection limits, in robust standard deviations; positive.
	readonly sigmaLow: number
	readonly sigmaHigh: number
	// Most rejection passes per pixel.
	readonly maxIterations: number
}

// Immutable reference to a master.
export interface MasterReference {
	// Id of the master, incremental and never reused.
	readonly masterId: number
	// SHA-256 of its FITS file.
	readonly digest: string
}

// Version of the compatibility policy. A change regroups frames and makes other masters, never older ones wrong.
export const COMPATIBILITY_VERSION = 3

// Default combination of a master: 3 sigma on both sides, which keeps almost all Gaussian samples and removes impulses.
export const DEFAULT_RECIPE: CalibrationRecipe = { method: 'sigmaClip', sigmaLow: 3, sigmaHigh: 3, maxIterations: 5 }

// Frames below which a master carries a lowSampleCount notice; about 30 samples make a stable clipped mean.
export const RECOMMENDED_FRAMES = 30

// Largest spread of observed temperatures in a thermal group, in degrees Celsius, before it asks for a review.
export const TEMPERATURE_SPREAD_LIMIT = 1

// Largest separation of rotator mechanical angles, in degrees, for flats to stand for one another and for the lights they
// correct: a rotator turns the dust and vignetting of the optical train with the camera. Lights of Matched Flats group
// within it too.
export const ROTATOR_ANGLE_TOLERANCE = 0.5

// Returns the separation of two angles in degrees across 0°/360°, within [0, 180].
export function angleSeparation(a: number, b: number) {
	return Math.abs(((((a - b) % 360) + 540) % 360) - 180)
}

// Returns an angle in degrees wrapped to [0, 360).
export function wrapDegrees(angle: number) {
	return ((angle % 360) + 360) % 360
}

// Unitless placeholder of an unknown value in a key, which never equals a known one.
const UNKNOWN_VALUE = '?'

// One physical property compared across frames.
interface CompatibilityField {
	// Name in findings and keys.
	readonly name: string
	// Label for the operator.
	readonly label: string
	// Reads the comparable value; undefined when unknown.
	readonly read: (metadata: CalibrationMetadata) => string | number | undefined
	// What an unknown value asks for; absent when an unknown value is ordinary, as without a CFA.
	readonly unknown?: FindingSeverity
}

// Properties every kind shares: the equipment of the camera, sample geometry, and the operating point of the
// sensor. A subframe origin an old file leaves out stays unknown, and only a known different origin separates frames.
const SENSOR_FIELDS: readonly CompatibilityField[] = [
	{ name: 'camera', label: 'Camera', read: ({ cameraId }) => cameraId },
	{ name: 'size', label: 'Image size', read: ({ width, height, channels }) => `${width}x${height}x${channels}` },
	{ name: 'bitpix', label: 'Sample format', read: ({ bitpix }) => bitpix },
	{ name: 'origin', label: 'Subframe origin', read: ({ originX, originY }) => (originX === undefined && originY === undefined ? undefined : `${originX ?? 0},${originY ?? 0}`) },
	{ name: 'cfa', label: 'CFA pattern', read: ({ cfa, bayerOffsetX, bayerOffsetY }) => (cfa === undefined ? undefined : `${cfa}+${bayerOffsetX ?? 0}+${bayerOffsetY ?? 0}`) },
	{ name: 'binning', label: 'Binning', read: ({ binX, binY }) => (binX.value === undefined || binY.value === undefined ? undefined : `${binX.value}x${binY.value}`), unknown: 'review' },
	{ name: 'gain', label: 'Gain', read: ({ gain }) => gain.value, unknown: 'review' },
	{ name: 'offset', label: 'Offset', read: ({ offset }) => offset.value, unknown: 'review' },
	{ name: 'readoutMode', label: 'Readout mode', read: ({ readoutMode }) => readoutMode.value, unknown: 'notice' },
]

// Properties of frames whose signal grows in the dark: the exposure must be the one of the frames they correct, and a
// target temperature separates groups. Without a target, the observed temperature groups by whole degrees.
const THERMAL_FIELDS: readonly CompatibilityField[] = [
	{ name: 'exposure', label: 'Exposure', read: ({ exposure }) => exposure.value, unknown: 'review' },
	{ name: 'temperature', label: 'Temperature', read: temperatureGroup, unknown: 'review' },
]

// Properties of a flat, which records an optical path. Missing ones ask for a review and are never made up, but for the
// rotator angle, unknown for every setup without a rotator: its angle groups by whole degrees, and a group whose angles
// spread wider than ROTATOR_ANGLE_TOLERANCE asks for a review (compareFrames).
const OPTICAL_FIELDS: readonly CompatibilityField[] = [
	{ name: 'filter', label: 'Filter', read: ({ filter }) => filter.value, unknown: 'review' },
	{ name: 'telescope', label: 'Telescope', read: ({ telescope }) => telescope.value, unknown: 'review' },
	{ name: 'focalLength', label: 'Focal length', read: ({ focalLength }) => focalLength.value, unknown: 'notice' },
	{ name: 'rotatorAngle', label: 'Rotator angle', read: ({ rotatorAngle }) => (rotatorAngle.value === undefined ? undefined : Math.round(wrapDegrees(rotatorAngle.value)) % 360) },
]

// Properties that must agree, per kind.
const KIND_FIELDS: Readonly<Record<CalibrationKind, readonly CompatibilityField[]>> = {
	dark: [...SENSOR_FIELDS, ...THERMAL_FIELDS],
	darkFlat: [...SENSOR_FIELDS, ...THERMAL_FIELDS],
	bias: SENSOR_FIELDS,
	flat: [...SENSOR_FIELDS, ...OPTICAL_FIELDS],
}

// Returns the temperature a frame groups by: its target, else its observed reading rounded to whole degrees.
function temperatureGroup({ setTemperature, sensorTemperature }: CalibrationMetadata) {
	if (setTemperature.value !== undefined) return `set ${setTemperature.value}`
	return sensorTemperature.value === undefined ? undefined : `observed ${Math.round(sensorTemperature.value)}`
}

// Returns the hexadecimal SHA-256 of text.
export function sha256(text: string) {
	return new Bun.CryptoHasher('sha256').update(text).digest('hex')
}

// Returns a stable id for text, short enough for routes and directories.
export function stableId(text: string) {
	return sha256(text).slice(0, 32)
}

// Serializes everything that must agree between frames of a kind, in a versioned canonical form. Equal keys mean equal
// known properties and the same fields unknown. Filenames, labels, and frame counts play no part.
export function compatibilityKey(kind: CalibrationKind, metadata: CalibrationMetadata) {
	const fields = KIND_FIELDS[kind].map(({ name, read }) => `${name}=${read(metadata) ?? UNKNOWN_VALUE}`)
	return `v${COMPATIBILITY_VERSION}|${kind}|${fields.join('|')}`
}

// Returns the identity of a master or group of frames sharing a compatibility key.
export function groupIdOf(key: string) {
	return stableId(key)
}

// Explains why frames of a kind can or cannot be combined. Every known difference blocks, unknown properties follow
// their field, and values only an operator declared are always shown. A wider temperature spread than the limit asks
// for a review, because the frames are then not the same thermal state, whatever their target says.
export function compareFrames(kind: CalibrationKind, frames: readonly CalibrationMetadata[]): CompatibilityFinding[] {
	const findings: CompatibilityFinding[] = []

	for (const { name, label, read, unknown } of KIND_FIELDS[kind]) {
		const known = new Set<string | number>()
		let missing = 0

		for (const frame of frames) {
			const value = read(frame)
			if (value === undefined) missing++
			else known.add(value)
		}

		if (known.size > 1) findings.push({ field: name, code: 'incompatibleFrames', severity: 'blocker', message: `${label} differs between frames: ${[...known].join(', ')}` })
		else if (missing > 0 && known.size > 0 && unknown !== undefined) findings.push({ field: name, code: 'incompatibleFrames', severity: 'blocker', message: `${label} is known for some frames and unknown for ${missing}` })
		else if (missing > 0 && unknown !== undefined) findings.push({ field: name, code: 'unknownMetadata', severity: unknown, message: `${label} is unknown` })
	}

	if (kind === 'dark' || kind === 'darkFlat') {
		if (frames.some(({ setTemperature }) => setTemperature.value === undefined)) {
			findings.push({ field: 'temperature', code: 'unverifiedTemperature', severity: 'notice', message: 'No target temperature: these frames are not known to be at a setpoint' })
		}

		const readings = frames.flatMap(({ sensorTemperature }) => sensorTemperature.value ?? [])

		if (readings.length > 1) {
			const spread = Math.max(...readings) - Math.min(...readings)
			if (spread > TEMPERATURE_SPREAD_LIMIT) findings.push({ field: 'temperature', code: 'temperatureSpread', severity: 'review', message: `Observed temperatures span ${spread.toFixed(1)} °C` })
		}
	}

	if (kind === 'flat') {
		const angles = frames.flatMap(({ rotatorAngle }) => rotatorAngle.value ?? [])
		let spread = 0
		for (const a of angles) for (const b of angles) spread = Math.max(spread, angleSeparation(a, b))
		if (spread > ROTATOR_ANGLE_TOLERANCE) findings.push({ field: 'rotatorAngle', code: 'rotatorSpread', severity: 'review', message: `Rotator angles span ${spread.toFixed(1)}°` })
	}

	if (frames.some((frame) => OVERRIDABLE_FIELDS.some((field) => frame[field].evidence === 'operatorDeclared'))) {
		findings.push({ field: 'metadata', code: 'operatorMetadata', severity: 'review', message: 'Some values were declared by an operator, not measured' })
	}

	return findings
}

// Returns the explained state of a group. `usable` counts frames that can enter a master, and `required` what their plan
// asked for, when a plan did. Blockers come first, then files, then incompleteness, because an incomplete group of
// conflicting frames must not read as if more frames would fix it.
export function groupReadiness(findings: readonly CompatibilityFinding[], usable: number, unavailable: number, required: number | undefined, supported: boolean): GroupReadiness {
	if (!supported) return 'notSupported'
	if (findings.some(({ severity }) => severity === 'blocker')) return 'incompatible'
	if (unavailable > 0) return 'missingFiles'
	if (required !== undefined && usable < required) return 'incomplete'
	if (findings.some(({ severity }) => severity === 'review')) return 'needsReview'
	return 'ready'
}

// Whether a correction master can correct a flat of these frames: the same sensor operating point, and for a dark-flat
// the exposure of the flats. Returns the reason it cannot, or undefined. A dark-flat is light-blocked, so its filter does
// not have to be the one of the flats.
export function flatCorrectionMismatch(kind: 'bias' | 'darkFlat', master: CalibrationMetadata, flats: readonly CalibrationMetadata[]) {
	for (const flat of flats) {
		for (const { label, read } of SENSOR_FIELDS) {
			if (read(master) !== read(flat)) return `${label} of the correction does not match the flats`
		}

		if (kind === 'darkFlat' && master.exposure.value !== flat.exposure.value) return 'The exposure of the dark-flat does not match the flats'
	}

	return undefined
}

// Light, or another target, described for a metadata-only preview of which masters could calibrate it. An absent value
// is unknown, but its camera is always known.
export interface CalibrationTarget {
	// Camera equipment that took it.
	readonly cameraId: string
	// Image size in pixels and channels per pixel.
	readonly width: number
	readonly height: number
	readonly channels: number
	// CFA pattern.
	readonly cfa?: string
	// Binning factors.
	readonly binX?: number
	readonly binY?: number
	// Gain and offset, in driver units.
	readonly gain?: number
	readonly offset?: number
	// Readout mode.
	readonly readoutMode?: string
	// Exposure, in seconds.
	readonly exposure?: number
	// Sensor temperature, in degrees Celsius.
	readonly temperature?: number
	// Lowest and highest temperatures of the frames the target stands for, in degrees Celsius: a camera whose temperature
	// drifts or oscillates took them over that range. Absent, the target is its temperature alone.
	readonly temperatureRange?: readonly [minimum: number, maximum: number]
	// Filter in the beam.
	readonly filter?: string
	// Mechanical angle of the rotator, in degrees.
	readonly rotatorAngle?: number
}

// Returns whether a master can calibrate a target, from metadata alone: it must be of the camera of the target, every
// property both sides know must agree, and
// what either side does not know never refuses a master, since the operator chooses among those listed. There is no
// closest match. A dark must be within the temperature spread limit of the temperatures of the target (of their range when
// its frames vary, since a dark inside it differs from them no more than they differ from each other), a flat must share
// its filter and, when both sides know it, its rotator angle within ROTATOR_ANGLE_TOLERANCE, and a bias ignores exposure and
// temperature.
export function matchesTarget(kind: CalibrationKind, master: CalibrationMetadata, target: CalibrationTarget) {
	function agrees(ours: string | number | undefined, theirs: string | number | undefined) {
		return ours === undefined || theirs === undefined || ours === theirs
	}

	if (master.cameraId !== target.cameraId) return false
	if (master.width !== target.width || master.height !== target.height || master.channels !== target.channels || master.cfa !== target.cfa) return false
	if (!agrees(master.binX.value === undefined ? undefined : `${master.binX.value}x${master.binY.value ?? master.binX.value}`, target.binX === undefined ? undefined : `${target.binX}x${target.binY ?? target.binX}`)) return false
	if (!agrees(master.gain.value, target.gain) || !agrees(master.offset.value, target.offset) || !agrees(master.readoutMode.value, target.readoutMode)) return false

	if (kind === 'dark') {
		if (!agrees(master.exposure.value, target.exposure === undefined ? undefined : Math.round(target.exposure * 1000000))) return false
		const temperature = master.setTemperature.value ?? master.sensorTemperature.value
		const range = target.temperatureRange ?? (target.temperature === undefined ? undefined : [target.temperature, target.temperature])
		if (temperature !== undefined && range !== undefined && (temperature < range[0] - TEMPERATURE_SPREAD_LIMIT || temperature > range[1] + TEMPERATURE_SPREAD_LIMIT)) return false
	}

	if (kind !== 'flat') return true
	const angle = master.rotatorAngle.value
	return agrees(master.filter.value, target.filter) && (angle === undefined || target.rotatorAngle === undefined || angleSeparation(angle, target.rotatorAngle) <= ROTATOR_ANGLE_TOLERANCE)
}
