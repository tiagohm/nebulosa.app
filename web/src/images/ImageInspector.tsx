import type { CaptureFrameOrigin, CaptureFrameSummary, ImageAcquisition, ImageInfo, ImageProvenance, LiveStackingProvenanceStack, RenderResult } from 'api'
import { useSnapshot } from 'valtio'
import { autoFocusFrameFocus, autoFocusRuntime } from '../camera/autofocus'
import { DARV_AXIS_LABELS, DARV_DIRECTION_LABELS, DARV_STATUS_LABELS, darvFrameMeasurement, darvRuntime, formatDarvDrift } from '../camera/darv'
import { ipolarFrameRole, ipolarRuntime } from '../camera/ipolar'
import { liveAcquisitionLabel, liveCalibrationLabel } from '../camera/livestacking'
import { tppaFrameRole, tppaRuntime } from '../camera/tppa'
import { connectionState } from '../connection/connection'
import { formatCount, formatDuration, formatExposureTime, formatFixed, formatMillimeters, formatTemperature, MISSING, formatZonedDateTime } from '../format'
import { useActiveTimeZone } from '../location/useLocation'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { EmptyState } from '../shell/WorkspaceLayout'
import { DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import type { CameraFrameSelection } from './cameratabs'
import { connectionLabel, frameUnavailableReason } from './captureframes'
import { documentPath, imageUnavailableReason } from './images'
import { ImageStatisticsSection } from './ImageStatisticsSection'
import type { ImageToolPanelProps } from './tools'

// Image Inspector, the default contextual tool of the viewer workspace. It leads with the properties, the camera, origin,
// session, and storage of the frame a camera tab shows (with the focuser position of an Auto Focus frame when its session
// recorded it), the provenance of a live stack snapshot, acquisition data, the parameters of the current rendering, the
// histogram and statistics of its original samples (ImageStatisticsSection, measured only while expanded), and the header
// of the active document. The display settings (DisplayToolbar) and Inspect Pixels are changed from the viewer toolbar.

// Names of the RGB channels, in the order of a per-channel stretch.
const CHANNEL_NAMES = ['R', 'G', 'B'] as const

// Label of the acquisition field that names the camera, left out where the Capture section names it.
const CAMERA_FIELD = 'Camera'

// Acquisition fields shown, in display order: label and the formatted value with its unit, absent when the image does
// not have it. Every field is always listed, so images can be compared at a glance, but the camera of a frame of a camera
// tab, which the Capture section already names. The telescope keyword is left to the Header section: an INDI driver
// writes the name of the mount into it.
const ACQUISITION_FIELDS: readonly (readonly [label: string, format: (acquisition: ImageAcquisition) => string | undefined])[] = [
	['Object', (a) => a.object],
	['Exposure start (UTC)', (a) => a.date && formatDate(a.date)],
	['Exposure', (a) => (a.exposure === undefined ? undefined : formatExposureTime(a.exposure))],
	['Filter', (a) => a.filter],
	['Gain', (a) => a.gain?.toString()],
	['Offset', (a) => a.offset?.toString()],
	['Sensor temp.', (a) => (a.temperature === undefined ? undefined : formatTemperature(a.temperature))],
	['Binning', (a) => a.binning && `${a.binning.x}×${a.binning.y}`],
	[CAMERA_FIELD, (a) => a.camera],
	['Focal length', (a) => (a.focalLength === undefined ? undefined : formatMillimeters(a.focalLength))],
]

// Inspector of the active image document.
export function ImageInspector({ document, view }: ImageToolPanelProps) {
	// The viewer beside it holds the way to open an image, so the panel only says what it will show.
	if (!document) return <EmptyState title="Nothing to inspect" description="Open an image to see its quality, properties, and statistics." />

	const { info } = document
	const path = documentPath(document)
	// Whether the document shows a frame of a camera tab, which the Capture section describes, its camera included.
	const captured = document.camera?.shown !== undefined && !document.camera.live

	return (
		<>
			<CollapsibleSection id="images.inspector.properties" title="Properties">
				<DataRow label="Name">{document.name}</DataRow>
				{path && (
					<DataRow label="Folder">
						<span title={path} className="block truncate [direction:rtl]">
							<bdi>{directoryOf(path)}</bdi>
						</span>
					</DataRow>
				)}
				{info ? (
					<>
						<DataRow label="Format">{info.origin === 'derived' ? 'Derived' : info.format.toUpperCase()}</DataRow>
						<DataRow label="Size">
							{info.width} × {info.height} px
						</DataRow>
						<DataRow label="Channels">{info.channels === 3 ? 'RGB' : info.bayer ? `Mono (CFA ${info.bayer})` : 'Mono'}</DataRow>
					</>
				) : (
					<Notice>{imageUnavailableReason(document)}</Notice>
				)}
			</CollapsibleSection>
			{document.camera?.shown && captured && <CapturedFrame frame={document.camera.shown.frame} selection={document.camera.selection.kind} />}
			{info?.origin === 'derived' && <Derivation provenance={info.provenance} />}
			{info && <Acquisition info={info} captured={captured} />}
			{view?.rendering && <AppliedDisplay result={view.rendering.result} />}
			<ImageStatisticsSection document={document} view={view} />
			{info && <Header info={info} />}
		</>
	)
}

// Returns the folder of a server path, without its file name; the path itself when it has no folder.
function directoryOf(path: string): string {
	const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
	return index > 0 ? path.slice(0, index) : path
}

// Returns an ISO 8601 UTC date-time as "YYYY-MM-DD hh:mm:ss", in UTC.
function formatDate(date: string): string {
	return date.slice(0, 19).replace('T', ' ')
}

// Labels of the states of the write of a frame's file.
const FILE_STATE_LABELS: Readonly<Record<NonNullable<CaptureFrameSummary['file']>, string>> = { saving: 'Saving', saved: 'Saved', failed: 'Save failed' }

// Labels of why a camera tab shows its frame.
const SELECTION_LABELS: Readonly<Record<CameraFrameSelection['kind'], string>> = { latest: 'Latest frame', saved: 'Saved frame', inspect: 'Held for analysis', liveStack: 'Live stack' }

interface CapturedFrameProps {
	// Frame shown.
	readonly frame: CaptureFrameSummary
	// Why the camera tab shows it.
	readonly selection: CameraFrameSelection['kind']
}

// Labels of the operations that take frames.
const ORIGIN_LABELS: Readonly<Record<CaptureFrameOrigin, string>> = {
	capture: 'Acquisition',
	autofocus: 'Auto Focus',
	tppa: 'TPPA',
	ipolar: 'iPolar',
	mountPointing: 'Pointing Model',
	targetCentering: 'Target Centering',
	darv: 'DARV',
	flatWizard: 'Flat Wizard',
	darkLibraryWizard: 'Dark Library Wizard',
	sensorCharacterization: 'Sensor Characterization',
	guiding: 'Guiding',
}

// Camera, origin, session, object, measured metrics, and storage of the frame a camera tab shows, as the capture frame registry describes it,
// and, for an Auto Focus frame, its measurement and the focuser position its session recorded, for a TPPA or iPolar
// frame, the step of its session it was taken for, and for a DARV frame, the settings and outcome of its measurement.
function CapturedFrame({ frame, selection }: CapturedFrameProps) {
	const timeZone = useActiveTimeZone()
	const connections = useSnapshot(connectionState)
	const autoFocus = useSnapshot(autoFocusRuntime)
	const unavailable = frameUnavailableReason(frame)
	const focus = frame.origin === 'autofocus' ? autoFocusFrameFocus(autoFocus.details[frame.sessionId], frame) : undefined
	const tppa = useSnapshot(tppaRuntime)
	const role = frame.origin === 'tppa' ? tppaFrameRole(tppa.details[frame.sessionId], frame) : undefined
	const ipolar = useSnapshot(ipolarRuntime)
	const ipolarRole = frame.origin === 'ipolar' ? ipolarFrameRole(ipolar.details[frame.sessionId], frame) : undefined
	const darv = useSnapshot(darvRuntime)
	const drift =
		frame.origin === 'darv'
			? darvFrameMeasurement(
					Object.values(darv.sessions).find((session) => session.sessionId === frame.sessionId),
					frame,
				)
			: undefined

	return (
		<>
			<CollapsibleSection id="images.inspector.capture" title="Capture">
				<DataRow label="Camera">{frame.cameraName}</DataRow>
				<DataRow label="Connection">{connectionLabel(frame.connectionId, connections.servers, connections.connections)}</DataRow>
				<DataRow label="Origin">{ORIGIN_LABELS[frame.origin]}</DataRow>
				{frame.origin === 'autofocus' && (
					<>
						<DataRow label="Auto Focus session">
							<span title={frame.sessionId} className="block truncate">
								{frame.sessionId}
							</span>
						</DataRow>
						<DataRow label="Measurement">{focus?.verification ? 'Verification' : `#${frame.generation}`}</DataRow>
						<DataRow label="Focuser position">{focus ? `${focus.position} steps` : MISSING}</DataRow>
					</>
				)}
				{frame.origin === 'tppa' && (
					<>
						<DataRow label="TPPA session">
							<span title={frame.sessionId} className="block truncate">
								{frame.sessionId}
							</span>
						</DataRow>
						<DataRow label="Step">{role ? (role.point !== undefined ? `Point ${role.point}/3` : role.refinement ? 'Refinement' : 'Rejected candidate') : MISSING}</DataRow>
					</>
				)}
				{frame.origin === 'ipolar' && (
					<>
						<DataRow label="iPolar session">
							<span title={frame.sessionId} className="block truncate">
								{frame.sessionId}
							</span>
						</DataRow>
						<DataRow label="Step">{ipolarRole ? (ipolarRole.pose === 1 ? 'Reference pose' : ipolarRole.pose === 2 ? 'Second pose' : ipolarRole.refinement ? 'Refinement' : 'Rejected candidate') : MISSING}</DataRow>
					</>
				)}
				{frame.origin === 'mountPointing' && (
					<DataRow label="Pointing session">
						<span title={frame.sessionId} className="block truncate">
							{frame.sessionId}
						</span>
					</DataRow>
				)}
				{frame.origin === 'darv' && (
					<>
						<DataRow label="DARV session">
							<span title={frame.sessionId} className="block truncate">
								{frame.sessionId}
							</span>
						</DataRow>
						<DataRow label="Measurement">{drift ? `${DARV_AXIS_LABELS[drift.request.axis]}, ${DARV_DIRECTION_LABELS[drift.request.direction]} first, ${drift.request.legDuration} s legs` : MISSING}</DataRow>
						<DataRow label="Result">{drift?.result ? (drift.result.driftMagnitude !== undefined ? formatDarvDrift(drift.result.driftMagnitude) : DARV_STATUS_LABELS[drift.result.status]) : MISSING}</DataRow>
					</>
				)}
				<DataRow label="Frame of session">#{frame.generation}</DataRow>
				<DataRow label="Frame type">{frame.frameType}</DataRow>
				{frame.acquisition?.object && <DataRow label="Object">{frame.acquisition.object}</DataRow>}
				{frame.metrics && (
					<>
						<DataRow label="Stars">{formatCount(frame.metrics.stars)}</DataRow>
						<DataRow label="HFD">{frame.metrics.hfd === undefined ? MISSING : `${formatFixed(frame.metrics.hfd, 2)} px`}</DataRow>
						<DataRow label="FWHM">{frame.metrics.fwhm === undefined ? MISSING : `${formatFixed(frame.metrics.fwhm, 2)} px`}</DataRow>
						<DataRow label="Eccentricity">{frame.metrics.eccentricity === undefined ? MISSING : formatFixed(frame.metrics.eccentricity, 2)}</DataRow>
					</>
				)}
				<DataRow label="Captured">{formatZonedDateTime(frame.time, timeZone)}</DataRow>
				<DataRow label="Shown as">{SELECTION_LABELS[selection]}</DataRow>
			</CollapsibleSection>
			<CollapsibleSection id="images.inspector.storage" title="Storage">
				<DataRow label="State">{frame.file ? FILE_STATE_LABELS[frame.file] : 'Temporary (preview only)'}</DataRow>
				{frame.fileName && (
					<DataRow label="File">
						<span title={frame.fileName} className="block truncate">
							{frame.fileName}
						</span>
					</DataRow>
				)}
				<DataRow label="Availability">{unavailable ? <span className="text-danger">{unavailable}</span> : frame.availability === 'memory' ? 'In memory' : 'Saved file'}</DataRow>
			</CollapsibleSection>
		</>
	)
}

interface InfoProps {
	// Opened image.
	readonly info: ImageInfo
}

// Acquisition data read from the image header; captured says the Capture section names the camera, which is then left
// out here, so a file opened by itself still says which camera took it.
function Acquisition({ info, captured }: InfoProps & { readonly captured: boolean }) {
	return (
		<CollapsibleSection id="images.inspector.acquisition" title="Acquisition">
			{ACQUISITION_FIELDS.filter(([label]) => !captured || label !== CAMERA_FIELD).map(([label, format]) => {
				const value = format(info.acquisition)

				return (
					<DataRow key={label} label={label}>
						{value ? value : <span className="text-ink-300">{MISSING}</span>}
					</DataRow>
				)
			})}
		</CollapsibleSection>
	)
}

interface DerivationProps {
	// Where the image was derived from.
	readonly provenance: ImageProvenance
}

// Provenance of a derived image: what it shows, when it was derived, and the frames and stacks of the live stack it is a
// snapshot of.
function Derivation({ provenance }: DerivationProps) {
	const timeZone = useActiveTimeZone()
	return (
		<CollapsibleSection id="images.inspector.derived-image" title="Derived Image">
			<DataRow label="Source">{provenance.sourceName}</DataRow>
			<DataRow label="Created">{formatZonedDateTime(Date.parse(provenance.createdAt), timeZone)}</DataRow>
			<DataRow label="Live stack">{provenance.frames} accepted frames</DataRow>
			{provenance.stacks.map((stack) => (
				<LiveStack key={`${stack.field}:${stack.filter}:${liveAcquisitionLabel(stack)}:${liveCalibrationLabel(stack)}`} stack={stack} />
			))}
		</CollapsibleSection>
	)
}

// A stack of a live stack snapshot as it was when the snapshot was taken: its filter and field, its accepted frames with
// their total exposure, the acquisition settings its frames share, its masters, and the sensor temperatures of its frames.
function LiveStack({ stack }: { readonly stack: LiveStackingProvenanceStack }) {
	return (
		<div className="flex flex-col border-l border-line-200 pl-2">
			<DataRow label="Filter">
				{stack.filter} · field {stack.field}
			</DataRow>
			<DataRow label="Frames">
				{stack.accepted} · {formatDuration(stack.exposure)}
			</DataRow>
			<DataRow label="Acquisition">{liveAcquisitionLabel(stack)}</DataRow>
			<DataRow label="Calibration">{liveCalibrationLabel(stack)}</DataRow>
			{stack.temperature && <DataRow label="Temperature">{`${formatFixed(stack.temperature[0], 1)} to ${formatTemperature(stack.temperature[1])}`}</DataRow>}
		</div>
	)
}

interface AppliedDisplayProps {
	// Parameters of the current rendering.
	readonly result: RenderResult
}

// Levels of a stretch, in display order: the label of its row and its field, a normalized sample value in [0, 1].
const STRETCH_LEVELS = [
	['Shadows', 'shadow'],
	['Midtones', 'midtone'],
	['Highlights', 'highlight'],
] as const

// Parameters the server applied to the current rendering, such as the values an auto stretch computed, one row per level
// of the stretch with the value of each channel.
function AppliedDisplay({ result }: AppliedDisplayProps) {
	return (
		<CollapsibleSection id="images.inspector.applied-display" title="Applied Display" defaultOpen={false}>
			<DataRow label="Debayer">{result.cfa ?? 'Off'}</DataRow>
			<DataRow label="Channels">{result.channels === 3 ? 'RGB' : 'Mono'}</DataRow>
			{STRETCH_LEVELS.map(([label, level]) => (
				<DataRow key={level} label={result.stretch.length > 1 ? `${label} (${CHANNEL_NAMES.slice(0, result.stretch.length).join(' / ')})` : label}>
					{result.stretch.map((stretch) => formatFixed(stretch[level], 4)).join(' / ')}
				</DataRow>
			))}
		</CollapsibleSection>
	)
}

// Every header keyword of the image, collapsed by default.
function Header({ info }: InfoProps) {
	const cards = Object.entries(info.header)

	return (
		<CollapsibleSection id="images.inspector.header" title="Header" summary={`${cards.length} keywords`} defaultOpen={false}>
			<dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
				{cards.map(([keyword, value]) => (
					<div key={keyword} className="contents">
						<dt className="text-ink-300">{keyword}</dt>
						<dd className="m-0 min-w-0 wrap-break-word text-ink-100">{String(value ?? '')}</dd>
					</div>
				))}
			</dl>
		</CollapsibleSection>
	)
}
