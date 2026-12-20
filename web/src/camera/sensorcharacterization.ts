import type { SensorCharacterizationRecord, SensorCharacterizationRequest, SensorCharacterizationSessionSummary, SensorCharacterizationState, SensorGainSetting, SensorLightSource, SensorPlaneCharacterization, ServerEvent } from 'api'
import { nanoid } from 'nanoid'
import { medianOf } from 'nebulosa/src/math/numerical/statistics'
import { proxy } from 'valtio'
import { formatFixed, formatPercent, formatTemperature, MISSING } from '../format'
import { type ApiFetch, browserFetch, deviceUrl, jsonInit, responseError } from '../http'
import { SnapshotRefreshes } from '../refresh'
import { cameraKey } from './capture'
import { acceptSession, type CameraSessions, type CameraSessionSource, refreshSessions, sendSessionCommand } from './sessions'

// Sensor Characterization as this tab knows it: the sessions the server owns, mirrored from every
// sensorCharacterization:updated event and the snapshot of every socket (re)open, and the characterizations stored for
// each camera equipment, read when a view asks for them and again on every sensorCharacterization:stored of that camera.
// A start carries a token, so a retried request answers the session of the first one; a step is confirmed with the step
// id the server published. The figures a card shows are read from the toolkit's result here, each absent when the result
// has none, and so are the sentences the panel says of a plan before Start and of a session once it ended. Charges are
// electrons, levels digital numbers (shown as ADU), rates electrons per pixel per second, temperatures °C.

// Sessions of the tab.
export type SensorCharacterizationRuntime = CameraSessions<SensorCharacterizationSessionSummary>

// Sessions of the tab.
export const sensorCharacterizationRuntime = proxy<SensorCharacterizationRuntime>({ sessions: {}, pending: {}, errors: {} })

// Where the sessions are read and the refreshes of their snapshot.
const SENSOR_SESSIONS: CameraSessionSource = { url: '/api/sensor-characterization', refreshes: new SnapshotRefreshes() }

// Label of each session state.
export const SENSOR_STATE_LABELS: Readonly<Record<SensorCharacterizationState, string>> = {
	preparing: 'Preparing',
	cooling: 'Cooling the sensor',
	darkening: 'Darkening the telescope',
	lighting: 'Lighting the panel',
	waitingForOperator: 'Waiting for you',
	bias: 'Bias frames',
	flats: 'Flat frames',
	darks: 'Dark frames',
	analyzing: 'Analyzing',
	stopping: 'Stopping',
	restoring: 'Restoring the panel and cover',
	completed: 'Completed',
	cancelled: 'Stopped',
	failed: 'Failed',
}

// Label of each mono or CFA plane of a result.
export const SENSOR_PLANE_LABELS: Readonly<Record<SensorPlaneCharacterization['plane'], string>> = { mono: 'Mono', red: 'Red', green1: 'Green 1', green2: 'Green 2', blue: 'Blue' }

// Whether a session is still running.
export function sensorCharacterizationRunning(session: Pick<SensorCharacterizationSessionSummary, 'endedAt'> | undefined) {
	return session !== undefined && session.endedAt === undefined
}

// Applies an event of the service; any other event is ignored.
export function handleSensorCharacterizationEvent(state: SensorCharacterizationRuntime, event: ServerEvent, results: SensorResultsState = sensorResults) {
	if (event.type === 'sensorCharacterization:updated') acceptSession(state, SENSOR_SESSIONS.refreshes, event.session)
	else if (event.type === 'sensorCharacterization:stored' && results.results[event.cameraId] !== undefined) void loadSensorResults(event.cameraId, results)
}

// Replaces the sessions with the server's snapshot.
export function refreshSensorCharacterization(state: SensorCharacterizationRuntime, request: ApiFetch = browserFetch) {
	return refreshSessions(state, SENSOR_SESSIONS, request, () => undefined)
}

// Sends a command of a camera.
function command(state: SensorCharacterizationRuntime, key: string, url: string, body: unknown, request: ApiFetch) {
	return sendSessionCommand(state, key, url, jsonInit('POST', body), () => refreshSensorCharacterization(state, request), request)
}

// Starts a session; progress arrives as events.
export function startSensorCharacterization(state: SensorCharacterizationRuntime, connectionId: string, deviceId: string, body: Omit<SensorCharacterizationRequest, 'token'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(connectionId, deviceId), deviceUrl(connectionId, 'camera', deviceId, 'sensor-characterization'), { ...body, token: nanoid() } satisfies SensorCharacterizationRequest, request)
}

// Confirms the step a session waits for, by the step id the session published.
export function continueSensorCharacterization(state: SensorCharacterizationRuntime, session: Pick<SensorCharacterizationSessionSummary, 'sessionId' | 'camera'>, stepId: string, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/sensor-characterization/${encodeURIComponent(session.sessionId)}/continue`, { stepId }, request)
}

// Stops a running session; nothing is stored.
export function stopSensorCharacterization(state: SensorCharacterizationRuntime, session: Pick<SensorCharacterizationSessionSummary, 'sessionId' | 'camera'>, request: ApiFetch = browserFetch) {
	return command(state, cameraKey(session.camera.connectionId, session.camera.deviceId), `/api/sensor-characterization/${encodeURIComponent(session.sessionId)}/stop`, undefined, request)
}

// Characterizations of the camera equipments a view asked for.
export interface SensorResultsState {
	// Characterizations of each camera equipment, newest first; absent until read.
	results: Record<string, SensorCharacterizationRecord[]>
	// Why the latest read or deletion of a camera failed.
	errors: Record<string, string>
}

// Characterizations of the tab.
export const sensorResults = proxy<SensorResultsState>({ results: {}, errors: {} })

// Reads the characterizations of a camera equipment.
export async function loadSensorResults(cameraId: string, state: SensorResultsState = sensorResults, request: ApiFetch = browserFetch) {
	try {
		const response = await request(`/api/sensor-characterization/results?camera=${encodeURIComponent(cameraId)}`)
		if (!response.ok) throw new Error(await responseError(response))
		state.results[cameraId] = (await response.json()) as SensorCharacterizationRecord[]
		delete state.errors[cameraId]
	} catch (error) {
		state.errors[cameraId] = error instanceof Error ? error.message : String(error)
	}
}

// Forgets a characterization; the stored event reads the camera again.
export async function deleteSensorResult(record: Pick<SensorCharacterizationRecord, 'characterizationId' | 'cameraId'>, state: SensorResultsState = sensorResults, request: ApiFetch = browserFetch) {
	const response = await request(`/api/sensor-characterization/results/${encodeURIComponent(record.characterizationId)}`, { method: 'DELETE' })
	if (!response.ok && response.status !== 404) state.errors[record.cameraId] = await responseError(response)
	else if (state.results[record.cameraId]) state.results[record.cameraId] = state.results[record.cameraId].filter((each) => each.characterizationId !== record.characterizationId)
}

// What a card shows of one plane of a result, each figure absent when the result has none.
export interface SensorPlaneFigures {
	readonly plane: SensorPlaneCharacterization['plane']
	// Conversion gain, e⁻/ADU.
	readonly conversionGain?: number
	// Read noise, e⁻ RMS: the electronic one when it could be told from the quantization, else the total.
	readonly readNoise?: number
	// Which read noise readNoise is: the electronic one, the total one with the quantization, or none in electrons, only
	// readNoiseDigital, without a valid conversion gain fit.
	readonly readNoiseKind: 'sensor' | 'total' | 'digital'
	// Read noise in DN, always measured.
	readonly readNoiseDigital: number
	// Bias pedestal, DN.
	readonly bias: number
	// Full well, e⁻: the charge at the saturation the curve showed, or, when no frame reached saturation, at the upper limit
	// of the digital range, which only bounds it.
	readonly fullWell?: number
	// Whether the full well was observed, false for the bound of the digital range.
	readonly fullWellObserved: boolean
	// Dynamic range in stops, from the full well and the read noise.
	readonly dynamicRange?: number
	// Dark current, e⁻/s/px: the measured one or, when its signal did not rise above the noise of the darks, the bound the
	// toolkit states; and the temperature it was measured at.
	readonly darkCurrent?: number
	// Whether the dark current was resolved, false for the bound; present with darkCurrent.
	readonly darkCurrentResolved?: boolean
	readonly darkTemperature?: number
	// Largest relative departure from a linear response over the points fitted, as a fraction, and the span of signal they
	// cover as fractions of the saturation signal.
	readonly linearity?: { readonly error: number; readonly from: number; readonly to: number }
}

// Standard errors of its slope the toolkit's darkCurrentUnresolved diagnostic requires of a dark current; an unresolved one
// is shown as this many standard errors, the bound that diagnostic states.
const DARK_CURRENT_BOUND_SIGMA = 3

// Returns what a card shows of each plane of a result.
export function sensorFigures(record: Pick<SensorCharacterizationRecord, 'result'>): SensorPlaneFigures[] {
	return record.result.planes.map((plane) => {
		const unresolved = record.result.diagnostics.some((diagnostic) => diagnostic.code === 'darkCurrentUnresolved' && diagnostic.plane === plane.plane)
		const darkCurrent = plane.darkCurrent && (unresolved ? DARK_CURRENT_BOUND_SIGMA * plane.darkCurrent.meanStandardError : plane.darkCurrent.mean)
		const conversionGain = plane.gain?.conversion
		const readNoise = plane.readNoise.sensorElectrons ?? plane.readNoise.totalElectrons
		const saturation = plane.saturation?.signal
		const points = plane.linearity?.points ?? []
		const linearity = plane.linearity && saturation && points.length > 0 ? { error: Math.max(Math.abs(plane.linearity.minimum), Math.abs(plane.linearity.maximum)), from: points[0].measured / saturation, to: points.at(-1)!.measured / saturation } : undefined
		return {
			plane: plane.plane,
			...(conversionGain !== undefined && { conversionGain }),
			...(readNoise !== undefined && { readNoise }),
			readNoiseKind: plane.readNoise.sensorElectrons !== undefined ? 'sensor' : plane.readNoise.totalElectrons !== undefined ? 'total' : 'digital',
			readNoiseDigital: plane.readNoise.digital,
			bias: plane.bias.mean,
			...(plane.saturation?.capacity !== undefined && { fullWell: plane.saturation.capacity }),
			fullWellObserved: plane.saturation !== undefined && plane.saturation.method !== 'digitalRange',
			...(plane.dynamicRange && { dynamicRange: plane.dynamicRange.practical.stops }),
			...(darkCurrent !== undefined && { darkCurrent, darkCurrentResolved: !unresolved }),
			...(plane.darkCurrent?.temperature !== undefined && { darkTemperature: plane.darkCurrent.temperature }),
			...(linearity && { linearity }),
		}
	})
}

// Diagnostic of a result as a card lists it: one line per message, with how many levels or planes repeated it.
export interface SensorDiagnosticLine {
	readonly severity: 'warning' | 'error'
	readonly text: string
	readonly count: number
}

// Returns the warnings and errors of a result, errors first, each message once with its count; the information notes are
// left out.
export function sensorDiagnosticLines(record: Pick<SensorCharacterizationRecord, 'result'>): SensorDiagnosticLine[] {
	const lines = new Map<string, { severity: 'warning' | 'error'; text: string; count: number }>()

	for (const diagnostic of record.result.diagnostics) {
		if (diagnostic.severity === 'info') continue
		const text = `${diagnostic.plane && diagnostic.plane !== 'mono' ? `${SENSOR_PLANE_LABELS[diagnostic.plane]}: ` : ''}${diagnostic.message}`
		const key = `${diagnostic.severity}\u0000${text}`
		const line = lines.get(key)
		if (line) line.count++
		else lines.set(key, { severity: diagnostic.severity, text, count: 1 })
	}

	return Array.from(lines.values()).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1))
}

// Whether a result holds an error that invalidates part of it.
export function lowConfidence(record: Pick<SensorCharacterizationRecord, 'result'>) {
	return record.result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
}

// Returns the operating point of a result in words, such as "Gain 100 · Offset 50 · RAW16 · 1×1". The temperature is a fact
// of a measurement, never part of its point, so it is left out.
export function operatingPointText(record: Pick<SensorCharacterizationRecord, 'gain' | 'offset' | 'readoutMode' | 'binX' | 'binY'>) {
	return [record.gain !== undefined && `Gain ${record.gain}`, record.offset !== undefined && `Offset ${record.offset}`, record.readoutMode, `${record.binX}×${record.binY}`].filter(Boolean).join(' · ')
}

// Plan of a session as the server takes it (api/src/sensorcharacterization.plan.ts), which the panel describes before
// Start: the bias frames, the flat levels and their span as fractions of the full scale, the flats and the darks at the
// exposure of each level, and the exposures of the long darks of the dark current, in seconds, with the frames of each.
const SENSOR_PLAN = { bias: 16, levels: 12, range: [0.05, 0.9], flatsPerLevel: 2, darksPerLevel: 2, darkCurrentExposures: [10, 30, 60, 120, 180, 300], darkCurrentFrames: 2 } as const

// Returns the frames a session plans: the bias, then the flats and darks of every level, and the long darks of the dark
// current when asked; the searched flat frames it discards are left out.
export function sensorPlanFrames(darkCurrent: boolean) {
	const { bias, levels, flatsPerLevel, darksPerLevel, darkCurrentExposures, darkCurrentFrames } = SENSOR_PLAN
	return bias + levels * (flatsPerLevel + darksPerLevel) + (darkCurrent ? darkCurrentExposures.length * darkCurrentFrames : 0)
}

// Returns how long a session of `points` operating points (at least one) takes in words, such as "about 10 to 30 min":
// each point takes 10 to 30 minutes, 35 to 55 with the darks of the dark current, said in hours once it passes an hour,
// plus the time a cooled camera takes to reach its temperature, which depends on the camera and the night.
export function sensorPlanDuration(darkCurrent: boolean, cooling: boolean, points: number = 1) {
	const [low, high] = darkCurrent ? [35 * points, 55 * points] : [10 * points, 30 * points]
	const span = low >= 60 ? `about ${formatFixed(low / 60, 1)} to ${formatFixed(high / 60, 1)} h` : `about ${low} to ${high} min`
	return `${span}${cooling ? ' plus cooling' : ''}`
}

// Most operating points one session measures: each takes 10 to 55 minutes, so more belong to another session.
export const SENSOR_MAXIMUM_POINTS = 8

// Returns a gain and offset in words, such as "Gain 100 · Offset 50".
export function gainSettingText({ gain, offset }: SensorGainSetting) {
	return `Gain ${gain} · Offset ${offset}`
}

// Returns the gain and offset of a point added after the others: the gain a tenth of the camera's gain range above the
// last one, kept inside the range, at the offset of the last. The range is in the camera's units; without it the gain
// rises by one.
export function nextSensorPoint(points: readonly SensorGainSetting[], range?: { readonly min: number; readonly max: number }): SensorGainSetting {
	const last = points.at(-1) ?? { gain: 0, offset: 0 }
	const step = range ? Math.max(1, Math.round((range.max - range.min) / 10)) : 1
	return { gain: range ? Math.min(range.max, last.gain + step) : last.gain + step, offset: last.offset }
}

// Whether two points share their gain and offset, which would measure one operating point twice.
export function repeatedSensorPoint(points: readonly SensorGainSetting[]) {
	return new Set(points.map(({ gain, offset }) => `${gain}:${offset}`)).size < points.length
}

// Returns items in words: "A", "A and B", "A, B, and C".
function listText(items: readonly string[]) {
	return items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`
}

// Returns the plan of a session in words: its bias frames, its flat levels and their span, and the long darks of the dark
// current when asked.
export function sensorPlanText(darkCurrent: boolean) {
	const { bias, levels, range, flatsPerLevel, darksPerLevel, darkCurrentExposures, darkCurrentFrames } = SENSOR_PLAN
	const plan = `${bias} bias frames, then ${levels} flat levels from ${formatPercent(range[0])} to ${formatPercent(range[1])} of the full scale, each with ${flatsPerLevel} flats and ${darksPerLevel} darks at its exposure; finding the exposure of a level adds a few frames.`
	return darkCurrent ? `${plan} The dark current adds ${darkCurrentFrames} darks at each of ${darkCurrentExposures.slice(0, -1).join(', ')}, and ${darkCurrentExposures.at(-1)} s.` : plan
}

// What Start of a session takes, said before it starts.
export interface SensorPreflight {
	// Gain and offset of each operating point, in the order measured; at least one.
	readonly points: readonly SensorGainSetting[]
	// What the points share in words, the readout mode and the binning, such as "RAW16 · 1×1".
	readonly shared: string
	readonly light: SensorLightSource
	// Brightness the flat panel lights the flats at, in its own units; absent when it is not known.
	readonly brightness?: number
	// Whether the cover keeps the bias and darks dark; otherwise the operator caps the telescope.
	readonly cover: boolean
	// Temperature the sensor is cooled to first, °C; absent when it is not cooled.
	readonly temperature?: number
	// Whether the long darks of the dark current are taken.
	readonly darkCurrent: boolean
	// Name of the equipment the results are kept for; absent while the camera resolves to none.
	readonly equipment?: string
	// Points whose stored result a new one replaces, each with when that result was measured, in words.
	readonly replaces: readonly { readonly point: SensorGainSetting; readonly measured: string }[]
}

// Returns what Start does in a sentence: the cooling, the operating points in the order measured, the light and the
// darkness, the frames and the time they take, and the equipment the results are kept for, replacing those of the same
// points.
export function sensorPreflight({ points, shared, light, brightness, cover, temperature, darkCurrent, equipment, replaces }: SensorPreflight) {
	const lead = temperature === undefined ? 'Start measures' : `Start cools the sensor to ${formatTemperature(temperature)}, then measures`
	const darkness = cover ? 'the cover for the bias and darks' : 'your cap for the bias and darks'
	const lighting = light === 'panel' ? `with the flat panel${brightness === undefined ? '' : ` at ${brightness}`}${cover ? ' behind the closed cover' : ` and ${darkness}`}` : `with your light source and ${darkness}`
	const duration = sensorPlanDuration(darkCurrent, temperature !== undefined, points.length)
	const frames = sensorPlanFrames(darkCurrent)

	if (points.length === 1) {
		const kept = equipment === undefined ? '' : ` The result is kept for ${equipment}${replaces.length === 0 ? '' : `, replacing the one measured ${replaces[0].measured}`}.`
		return `${lead} ${gainSettingText(points[0])} · ${shared} ${lighting}: ${frames} frames, ${duration}.${kept}`
	}

	const kept = equipment === undefined ? '' : ` The results are kept for ${equipment}${replaces.length === 0 ? '' : `, replacing those of ${listText(replaces.map(({ point }) => gainSettingText(point)))}`}.`
	return `${lead} ${points.length} operating points at ${shared} in turn, ${listText(points.map(gainSettingText))}, ${lighting}: ${frames} frames each, ${duration}.${kept}`
}

// Returns what an ended session left, said under its state: what a completed one kept, for the equipment named, and where
// it is used, or how many of its `total` points a stopped or failed one kept (`stored`), the frames of the point in
// progress deleted; undefined while the session runs.
export function sensorOutcome(state: SensorCharacterizationState, equipment: string, stored: number, total: number) {
	if (state === 'completed')
		return total === 1
			? `Kept for ${equipment}. Camera Acquisition now uses it for the sky-limited exposure of the lights it measures at this operating point.`
			: `Kept for ${equipment} at ${total} operating points. Camera Acquisition now uses each for the sky-limited exposure of the lights it measures at its point.`
	if (state === 'cancelled' || state === 'failed') return stored === 0 ? 'Nothing was kept, and the frames were deleted.' : `Kept for ${equipment} at ${stored} of ${total} operating points; the frames of the point in progress were deleted.`
	return undefined
}

// What the table of results shows of a characterization: the figures of its mono plane, or the medians of those of its
// CFA planes, each absent when no plane has it. Charges are electrons, the dynamic range stops.
export interface SensorSummaryFigures {
	// Conversion gain, e⁻/ADU.
	readonly conversionGain?: number
	// Read noise in electrons, e⁻ RMS.
	readonly readNoise?: number
	// Full well, e⁻.
	readonly fullWell?: number
	// Whether every plane observed its full well, false when one is the bound of the digital range.
	readonly fullWellObserved: boolean
	readonly dynamicRange?: number
}

// Returns the median of the defined values, or undefined without one.
function medianOfDefined(values: readonly (number | undefined)[]) {
	const defined = values.filter((value): value is number => value !== undefined && Number.isFinite(value)).toSorted((a, b) => a - b)
	return defined.length > 0 ? medianOf(defined) : undefined
}

// Returns what the table of results shows of a characterization.
export function sensorSummaryFigures(record: Pick<SensorCharacterizationRecord, 'result'>): SensorSummaryFigures {
	const planes = sensorFigures(record)
	const conversionGain = medianOfDefined(planes.map((plane) => plane.conversionGain))
	const readNoise = medianOfDefined(planes.map((plane) => plane.readNoise))
	const fullWell = medianOfDefined(planes.map((plane) => plane.fullWell))
	const dynamicRange = medianOfDefined(planes.map((plane) => plane.dynamicRange))
	return { ...(conversionGain !== undefined && { conversionGain }), ...(readNoise !== undefined && { readNoise }), ...(fullWell !== undefined && { fullWell }), fullWellObserved: planes.every((plane) => plane.fullWellObserved), ...(dynamicRange !== undefined && { dynamicRange }) }
}

// First column of a table of results: its header, and the operating point of each record in the order given.
export interface SensorPointColumn {
	readonly header: 'Gain' | 'Point'
	readonly labels: readonly string[]
}

// Returns the first column of a table of results: the gain alone when the records differ by nothing else, else the parts
// of their operating points that differ, in words.
export function sensorPointColumn(records: readonly Pick<SensorCharacterizationRecord, 'gain' | 'offset' | 'readoutMode' | 'binX' | 'binY'>[]): SensorPointColumn {
	const varies = (value: (record: (typeof records)[number]) => unknown) => new Set(records.map(value)).size > 1
	const offset = varies((record) => record.offset)
	const readout = varies((record) => record.readoutMode)
	const binning = varies((record) => `${record.binX}×${record.binY}`)
	if (!offset && !readout && !binning) return { header: 'Gain', labels: records.map((record) => (record.gain === undefined ? MISSING : String(record.gain))) }
	return { header: 'Point', labels: records.map((record) => [record.gain !== undefined && `Gain ${record.gain}`, offset && record.offset !== undefined && `Offset ${record.offset}`, readout && record.readoutMode, binning && `${record.binX}×${record.binY}`].filter(Boolean).join(' · ')) }
}

// Orders records by their operating point: gain, offset, readout mode, then binning.
export function byOperatingPoint(a: Pick<SensorCharacterizationRecord, 'gain' | 'offset' | 'readoutMode' | 'binX' | 'binY'>, b: Pick<SensorCharacterizationRecord, 'gain' | 'offset' | 'readoutMode' | 'binX' | 'binY'>) {
	return (a.gain ?? 0) - (b.gain ?? 0) || (a.offset ?? 0) - (b.offset ?? 0) || (a.readoutMode ?? '').localeCompare(b.readoutMode ?? '') || a.binX - b.binX || a.binY - b.binY
}

// Returns the qualifiers of the figures of a result in sentences, said once under them so each value stays a number and
// its unit: the bound of a full well no frame reached, the span of signal the linearity covers, the temperature of the
// dark current and its bound when unresolved, and a read noise that is not the electronic one; undefined when none applies.
export function sensorFigureNotes(planes: readonly SensorPlaneFigures[]) {
	const notes: string[] = []
	if (planes.some((plane) => plane.fullWell !== undefined && !plane.fullWellObserved)) notes.push('≤ marks a bound: no frame reached saturation, so the full well is the charge at the limit of the digital range, which the well may fill below.')
	const spans = planes.flatMap((plane) => (plane.linearity ? [plane.linearity] : []))
	if (spans.length > 0) notes.push(`Linearity is measured from ${formatPercent(Math.min(...spans.map((span) => span.from)))} to ${formatPercent(Math.max(...spans.map((span) => span.to)))} of saturation.`)
	const dark = planes.find((plane) => plane.darkCurrent !== undefined && plane.darkTemperature !== undefined)?.darkTemperature
	if (dark !== undefined) notes.push(`Dark current at ≈ ${formatTemperature(dark)}.`)
	if (planes.some((plane) => plane.darkCurrentResolved === false)) notes.push('A dark current after ≤ is a bound: its signal did not rise above the noise of the darks.')
	if (planes.some((plane) => plane.readNoiseKind === 'total')) notes.push('Read noise includes the quantization, which could not be told apart from it.')
	if (planes.some((plane) => plane.readNoiseKind === 'digital')) notes.push('Read noise is in ADU where the conversion gain could not be fitted.')
	return notes.length > 0 ? notes.join(' ') : undefined
}
