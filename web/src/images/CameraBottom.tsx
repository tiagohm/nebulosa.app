import type { DeviceSummary, GuidingSessionSummary } from 'api'
import { cn } from 'cn'
import { type ReactNode, useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { AUTO_FOCUS_STATE_LABELS, autoFocusRunning, autoFocusRuntime } from '../camera/autofocus'
import { cameraKey, captureRunning, captureRuntime, captureStatus } from '../camera/capture'
import { FocusCurve } from '../camera/FocusCurve'
import { frameMetricsRuntime } from '../camera/framemetrics'
import { FrameMetricsGraph } from '../camera/FrameMetricsGraph'
import { GUIDING_STATE_LABELS, guidingRunning, guidingRuntime } from '../camera/guiding'
import { GuidingGraphs } from '../camera/GuidingGraphs'
import { useRoleDevice } from '../equipment/useEquipment'
import { formatCount, formatFixed } from '../format'
import { mountPointingRuntime } from '../mountpointing/mountpointing'
import { PointingMapView } from '../mountpointing/PointingMapView'
import { guidingValue } from '../shell/statusbar/selectors'
import { deviationCaption, deviationFromMedian } from '../ui/chart'
import { Icon } from '../ui/Icon'
import { LinkButton } from '../ui/LinkButton'
import { ProgressBar } from '../ui/ProgressBar'
import { TabStrip } from '../ui/TabStrip'
import { type BottomView, cameraBottomViews, chooseBottomView, followAutoFocus, followGuidingCalibration } from './bottomview'
import { useCameraOperationContext } from './cameracontext'
import { captureFramesState, frameSourceKey, listedFrameCount, measuredFrameLookup } from './captureframes'
import { CaptureFramesCarousel } from './CaptureFramesCarousel'
import { frameReadings } from './framereadings'
import { type ImageDocument, imagesState, selectImageTool } from './images'
import { openCameraTool } from './opencameratool'
import { cameraToolsFor, IMAGE_TOOL_DEFINITIONS, type ImageToolId } from './tools'

// Bottom area of a camera tab, under the viewer: the frame line, which says what the camera does now, and the tabs of
// what it produced, the frames carousel, the Frame Metrics graph, the Focus Curve, the guiding graph, and, once the
// camera has a mount pointing session, its Pointing Map. The tabs belong to the camera and its sessions, never to the
// frame selected, so they keep updating whatever frame or tool is shown, and choosing one never changes the selection.
// The guiding shown is the session of the tab's camera, else the one of the Guide Camera of the Equipment Setup, so the
// Main Camera's tab follows the guider too. A tab without data says what produces it, with the way to that tool on this
// tab when it lists it, else on the tab of the camera that runs it. The tab is kept per camera tab
// (bottomview.ts); a new Auto Focus of the camera shows its Focus Curve once, and a guiding session that calibrates its
// graph once. The header stays while the area is collapsed, so the frame line and the way back are always in sight.

// Label of each tab of the bottom area.
const BOTTOM_VIEW_LABELS: Readonly<Record<BottomView, string>> = { frames: 'Frames', metrics: 'Metrics', curve: 'Focus curve', guiding: 'Guiding', pointing: 'Pointing' }

// Tabs every camera tab shows, in display order; the Pointing Map joins them while the camera has a session.
const CAMERA_VIEWS: readonly BottomView[] = ['frames', 'metrics', 'curve', 'guiding']

// Props of the bottom area of a camera tab.
export interface CameraBottomProps {
	// Camera tab.
	readonly document: ImageDocument
	// Whether the tab chosen is shown under the header; the header stays when it is not.
	readonly expanded: boolean
	// Whether the area shares a narrow screen with the panel's sheet: the frame line takes a row of its own, and the area
	// takes at most half the column, scrolling what is taller, so the frame always keeps the other half.
	readonly compact: boolean
	// Shows or hides the tab chosen.
	readonly onToggle: () => void
}

// Bottom area of a camera tab.
export function CameraBottom({ document, expanded, compact, onToggle }: CameraBottomProps) {
	const autoFocus = useSnapshot(autoFocusRuntime)
	const bottom = useSnapshot(cameraBottomViews)
	const guidingState = useSnapshot(guidingRuntime)
	const mountPointing = useSnapshot(mountPointingRuntime)
	const frames = useSnapshot(captureFramesState)
	const frameMetrics = useSnapshot(frameMetricsRuntime)
	const guideCamera = useRoleDevice('GUIDE_CAMERA').device
	const role = useCameraOperationContext(document)?.role
	const source = document.source.kind === 'camera' ? document.source : undefined
	const key = source ? cameraKey(source.connectionId, source.deviceId) : undefined
	const session = key ? autoFocus.sessions[key] : undefined
	const guiding = (key ? guidingState.sessions[key] : undefined) ?? (guideCamera ? guidingState.sessions[cameraKey(guideCamera.connectionId, guideCamera.id)] : undefined)
	const following = session && autoFocusRunning(session) ? session.sessionId : undefined
	const calibrating = guiding && guidingRunning(guiding) && guiding.state === 'calibrating' ? guiding.sessionId : undefined

	useEffect(() => {
		if (following) followAutoFocus(cameraBottomViews, document.key, following)
	}, [document.key, following])

	useEffect(() => {
		if (calibrating) followGuidingCalibration(cameraBottomViews, document.key, calibrating)
	}, [document.key, calibrating])

	if (!key || !source) return null

	const pointing = mountPointing.sessions[key]
	const metrics = frameMetrics.cameras[key]
	const measured = metrics && metrics.samples.length > 0 ? metrics : undefined
	const available = pointing ? [...CAMERA_VIEWS, 'pointing' as const] : CAMERA_VIEWS
	const chosen = bottom.views[document.key] ?? 'frames'
	const view = available.includes(chosen) ? chosen : 'frames'
	// Frames the strip lists, so the number of the tab is the one the eye counts in it.
	const frameCount = listedFrameCount(frames, frameSourceKey(source.connectionId, source.deviceId))
	const line = <FrameLine cameraKey={key} guiding={guiding} />

	// Shows a tab, expanding the area when it is collapsed.
	function onView(next: BottomView) {
		chooseBottomView(cameraBottomViews, document.key, next)
		if (!expanded) onToggle()
	}

	// Camera operations the tab lists, those of the role of its camera.
	const listed = cameraToolsFor(role)

	// Opens the panel of the tool that produces the data of an empty tab.
	function openTool(tool: ImageToolId) {
		selectImageTool(imagesState, document.key, tool)
	}

	// Name of the tool that produces the data of an empty tab: the way to its panel when this tab lists it, else the way to
	// it on the tab of the camera given, and only its name when that camera has no tab either.
	function toolLink(tool: ImageToolId, other?: DeviceSummary) {
		const { label } = IMAGE_TOOL_DEFINITIONS[tool]
		if (listed.includes(tool)) return <LinkButton onClick={() => openTool(tool)}>{label}</LinkButton>
		return other?.connected ? <LinkButton onClick={() => openCameraTool(other.connectionId, other.id, tool)}>{label}</LinkButton> : label
	}

	return (
		<div className={cn('flex flex-none flex-col border-t border-line-100 bg-base-100', compact && 'max-h-1/2')}>
			{compact && <div className="flex min-h-7 flex-none items-center border-b border-line-100 px-3 empty:hidden">{line}</div>}
			<div className="flex flex-none items-center gap-1 pr-3 pl-1">
				<button
					type="button"
					title={`${expanded ? 'Hide' : 'Show'} ${BOTTOM_VIEW_LABELS[view]}`}
					onClick={onToggle}
					className="flex size-7 flex-none cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 text-ink-300 transition-colors duration-150 hover:bg-base-300 hover:text-ink-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
				>
					<Icon name="stepForward" className={cn('size-3.5 transition-transform duration-150 motion-reduce:transition-none', expanded && 'rotate-90')} />
				</button>
				<TabStrip<BottomView>
					ruled={false}
					className="min-w-0 shrink"
					tabs={available}
					value={view}
					format={(tab) =>
						tab === 'frames' && frameCount !== undefined ? (
							<>
								{BOTTOM_VIEW_LABELS.frames}
								<span className="pl-1.5 font-mono text-xs text-ink-300 tabular-nums">{formatCount(frameCount)}</span>
							</>
						) : (
							BOTTOM_VIEW_LABELS[tab]
						)
					}
					onChange={onView}
				/>
				{!compact && <div className="ml-auto flex min-w-0 items-center pl-3">{line}</div>}
			</div>
			{expanded &&
				(view === 'frames' ? (
					<CaptureFramesCarousel document={document} />
				) : (
					<div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2">
						{view === 'metrics' ? (
							measured ? (
								<FrameMetricsGraph samples={measured.samples} counters={measured.counters} />
							) : (
								<EmptyView>No frame of this camera was measured yet. Turn on Measure frames in {toolLink('camera-acquisition')}.</EmptyView>
							)
						) : view === 'pointing' && pointing ? (
							<PointingMapView session={pointing} />
						) : view === 'guiding' ? (
							guiding ? (
								<GuidingGraphs session={guiding} telemetry={guidingState.telemetry[guiding.sessionId]} events={guidingState.events[guiding.sessionId]} />
							) : (
								<EmptyView>No guiding session yet. It starts in {toolLink('guiding', guideCamera)}, on the tab of the Guide Camera.</EmptyView>
							)
						) : session ? (
							<FocusCurve summary={session} session={autoFocus.details[session.sessionId]} />
						) : (
							<EmptyView>No Auto Focus of this camera yet. The curve forms here while {toolLink('auto-focus')} runs.</EmptyView>
						)}
					</div>
				))}
		</div>
	)
}

// What a tab of the bottom area says while it has no data: one line naming what produces it.
function EmptyView({ children }: { readonly children: ReactNode }) {
	return <p className="m-0 px-2 py-6 text-center text-sm leading-5 text-ink-300">{children}</p>
}

// Props of the frame line.
interface FrameLineProps {
	// Key of the camera of the tab.
	readonly cameraKey: string
	// Guiding session the tab shows: its camera's, else the Guide Camera's; absent without one.
	readonly guiding?: Pick<GuidingSessionSummary, 'active' | 'state' | 'settling' | 'dithering' | 'rms' | 'pixelScale'>
}

// Frame line of a camera tab: what happens now, in one row. The capture with its exposure progress and its frame, with
// the readings of the latest measured frame (frameReadings: HFD, FWHM, stars, and background, in arcseconds and ADU once
// its frame says its optics and BITPIX), each with how it stands against the median of the frames of its capture, which
// share its optics; or, while an Auto Focus runs, its step and the HFD of its latest sample; and the guiding RMS
// while a session runs. A part with nothing to say is left out, and the line is empty while the camera is idle and has
// measured nothing.
function FrameLine({ cameraKey: key, guiding }: FrameLineProps) {
	const capture = useSnapshot(captureRuntime).sessions[key]
	const autoFocus = useSnapshot(autoFocusRuntime).sessions[key]
	const samples = useSnapshot(frameMetricsRuntime).cameras[key]?.samples
	const frames = useSnapshot(captureFramesState)
	const latest = samples?.at(-1)
	const source = latest ? frameSourceKey(latest.connectionId, latest.deviceId) : ''
	// Frame whose facts read the measurements of the capture of the latest one: its own, else one of the same session.
	const frame = latest ? measuredFrameLookup([frames.latest[source], ...(frames.frames[source] ?? [])])(latest.frameId, latest.sessionId) : undefined
	const readings = latest ? frameReadings(latest.metrics, frame) : []
	// Readings of every measured frame of the capture of the latest one, in the units of the latest one.
	const session = latest && samples ? samples.filter((sample) => sample.sessionId === latest.sessionId).map((sample) => frameReadings(sample.metrics, frame)) : []
	const capturing = capture && captureRunning(capture)
	const focusing = !capturing && autoFocus && autoFocusRunning(autoFocus) ? autoFocus : undefined
	const sample = focusing?.lastMeasurement
	const progress = capturing && capture.phase === 'exposing' ? capture.exposure?.progress : capturing && capture.phase === 'waiting' ? capture.delay?.progress : undefined
	const guide = guiding && guidingRunning(guiding) ? guidingValue(guiding) : undefined
	// Number of the frame in flight, or of the last one taken between two frames.
	const number = capture ? Math.min(capture.captured + (capture.phase === 'exposing' ? 1 : 0), capture.count ?? Number.POSITIVE_INFINITY) : 0

	if (!capturing && !focusing && !latest && !guide) return null

	return (
		<output className="flex min-w-0 items-center gap-x-4 overflow-hidden text-xs leading-4 whitespace-nowrap text-ink-300">
			{capturing ? (
				<span className="flex min-w-0 flex-none items-center gap-2">
					<span className="text-ink-100">{captureStatus(capture)}</span>
					<span className="w-16 flex-none">
						<ProgressBar fraction={progress === undefined ? undefined : progress / 100} />
					</span>
					<span>
						Frame <span className="font-mono text-ink-100 tabular-nums">{capture.count === undefined ? formatCount(number) : `${formatCount(number)} of ${formatCount(capture.count)}`}</span>
					</span>
				</span>
			) : (
				focusing && (
					<span className="flex flex-none items-baseline gap-3">
						<span className="text-ink-100">{`Auto Focus · ${AUTO_FOCUS_STATE_LABELS[focusing.state]}`}</span>
						{sample && (
							<span className="flex items-baseline gap-1.5">
								HFD
								<span className="font-mono text-ink-100 tabular-nums">{formatFixed(sample.hfd, 2)}</span>
								<span className="font-mono tabular-nums">{`at ${sample.requestedPosition}`}</span>
							</span>
						)}
					</span>
				)
			)}
			{latest && !focusing && (
				<span className="flex min-w-0 flex-none items-center gap-x-3" title={`Frame #${latest.generation}, against the median of the frames measured in its capture`}>
					{readings.map(({ label, text, value, digits, unit, relative }, index) => {
						const deviation = deviationCaption(
							deviationFromMedian(
								value,
								session.flatMap((each) => each[index].value ?? []),
							),
							{ digits, unit, relative, bare: true },
						)

						return (
							<span key={label} className="flex items-baseline gap-1.5">
								{label}
								<span className="font-mono text-ink-100 tabular-nums">{text}</span>
								{deviation && <span className="font-mono tabular-nums">{deviation}</span>}
							</span>
						)
					})}
				</span>
			)}
			{guide && guiding && (
				<span className="flex flex-none items-baseline gap-1.5">
					Guide
					<span className="font-mono text-ink-100 tabular-nums">{guide.text === GUIDING_STATE_LABELS[guiding.state] ? guide.text : guide.text.replace(/^RMS /, '')}</span>
				</span>
			)}
		</output>
	)
}
