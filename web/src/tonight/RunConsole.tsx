import type { CaptureFrameSummary, FrameMetrics, FrameMetricsCounters, FrameMetricsSample, GuidingEventRecord, GuidingSessionSummary, GuidingTelemetrySample, SequencerRunSnapshot, TemperatureCoefficientFit } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { fetchTemperatureFit } from '../camera/autofocushistory'
import { cameraKey } from '../camera/capture'
import { frameMetricsRuntime } from '../camera/framemetrics'
import { FrameMetricsGraph } from '../camera/FrameMetricsGraph'
import { guidingRuntime } from '../camera/guiding'
import { GuidingGraph } from '../camera/GuidingGraph'
import { TemperatureFitChart } from '../camera/TemperatureFitChart'
import { useWatchedDevices } from '../equipment/useEquipment'
import { formatClockTime, formatCount, formatExposureTime, formatFixed, formatSigned, MISSING } from '../format'
import { aborted } from '../http'
import { captureFramesState, captureFrameThumbnailUrl, frameSourceKey, loadRecentFrames, measuredFrameLookup } from '../images/captureframes'
import { type FrameFacts, frameFullScale, frameReadings, frameScale } from '../images/framereadings'
import { openCameraTool } from '../images/opencameratool'
import { type ConsoleQuantity, metricValue, runLights, runSamples } from '../sequencer/console'
import { deviationCaption, deviationFromMedian } from '../ui/chart'
import { Readout } from '../ui/Readout'
import { ReadoutGrid } from '../ui/ReadoutGrid'
import { SectionHeading } from '../ui/SectionHeading'

// The night console of Tonight, as parts the screen lays out: the latest light frame of a night, the strip of its
// frames, the readings of the latest one against the median of the night, and compact charts of its frames, of the
// guiding of its guide camera, and of the best focus of its Auto Focus runs over the temperature. A night is a scope: the
// devices and the start of a Sequencer run, or those of a night run by hand. Everything comes from the mirrors of the tab
// (saved frames, Frame Metrics, guiding, the Auto Focus history), picked by the scope; a part with nothing to show is
// left out, never drawn empty. Nothing here commands anything.

// What a console reads: the devices of a night and the instant it started.
export interface ConsoleScope {
	// Camera, guide camera, and focuser of the night.
	readonly devices: SequencerRunSnapshot['devices']
	// Instant the night started, Unix milliseconds: frames and measurements before it are another night's.
	readonly startedAt: number
	// Auto Focus runs of the night so far, after each of which the focus fit is read again; 0 for a night that counts none.
	readonly autoFocusRuns: number
}

// What the mirrors hold of a night.
export interface ConsoleData {
	// Saved light frames of the night, newest first.
	readonly frames: readonly CaptureFrameSummary[]
	// Measurement of the latest frame; absent while it was not measured.
	readonly lastMetrics?: FrameMetrics
	// Measurements of the frames of the night, oldest first.
	readonly samples: readonly FrameMetricsSample[]
	// Counters of Frame Metrics of the camera; absent while it measured nothing.
	readonly counters?: FrameMetricsCounters
	// Guiding session of the guide camera while it guides, with its telemetry and events.
	readonly guiding?: { readonly session: GuidingSessionSummary; readonly telemetry?: readonly GuidingTelemetrySample[]; readonly events?: readonly GuidingEventRecord[] }
	// Temperature coefficient fitted from the Auto Focus runs of the night; absent before a fit.
	readonly fit?: Extract<TemperatureCoefficientFit, { status: 'fitted' }>
}

// Readout of the latest frame: its quantity, its label, which carries the unit so the figures of a row of four stay short,
// the value shown of a measurement of a frame (undefined when it has none), its decimals with the unit of its deviation,
// and whether that deviation from the median reads relative (in percent) or as a difference.
interface ConsoleReadout {
	readonly quantity: ConsoleQuantity
	readonly label: string
	readonly value: (metrics: FrameMetrics, frame?: FrameFacts) => number | undefined
	readonly digits: number
	readonly unit: string
	readonly relative: boolean
}

// Returns the readouts of the latest frame in the units its facts allow: the HFD in arcseconds once its optics are known,
// else in pixels, and the background in ADU of an integer frame, else in percent of the full scale. Each measurement of
// the night is read with the facts of its frame or of its capture session (measuredFrameLookup), since the blocks of a run
// may bin differently; one whose frame and session the tab does not hold has no value in arcseconds or ADU, so it is left
// out of the baseline rather than scaled by another block's optics.
function consoleReadouts(frame: FrameFacts | undefined): readonly ConsoleReadout[] {
	const hfd: ConsoleReadout =
		frameScale(frame) === undefined ? { quantity: 'hfd', label: 'HFD, px', value: (metrics) => metrics.hfd, digits: 2, unit: ' px', relative: false } : { quantity: 'hfd', label: 'HFD, ″', value: (metrics, facts) => scaled(metrics.hfd, frameScale(facts)), digits: 1, unit: '″', relative: false }
	const background: ConsoleReadout =
		frameFullScale(frame) === undefined
			? { quantity: 'background', label: 'Bkg, %', value: (metrics) => metrics.background * 100, digits: 2, unit: ' %', relative: true }
			: { quantity: 'background', label: 'Bkg, ADU', value: (metrics, facts) => scaled(metrics.background, frameFullScale(facts)), digits: 0, unit: ' ADU', relative: true }

	return [hfd, { quantity: 'stars', label: 'Stars', value: (metrics) => metricValue(metrics, 'stars'), digits: 0, unit: '', relative: true }, { quantity: 'eccentricity', label: 'Eccentricity', value: (metrics) => metricValue(metrics, 'eccentricity'), digits: 2, unit: '', relative: false }, background]
}

// Returns a value times a factor; undefined when either is.
function scaled(value: number | undefined, factor: number | undefined) {
	return value === undefined || factor === undefined ? undefined : value * factor
}

// Most frames the strip shows, newest first: a row of them, never the whole night.
const STRIP_FRAMES = 24

// Returns what the mirrors of the tab hold of a night, kept current, asking the frame registry for the recent frames of
// its camera when the tab has not read them yet.
export function useConsole(scope: ConsoleScope): ConsoleData {
	const { camera, guideCamera, focuser } = scope.devices
	const frames = useSnapshot(captureFramesState)
	const metrics = useSnapshot(frameMetricsRuntime)
	const guiding = useSnapshot(guidingRuntime)
	const watched = useWatchedDevices()
	const key = frameSourceKey(camera.connectionId, camera.deviceId)
	const measured = metrics.cameras[cameraKey(camera.connectionId, camera.deviceId)]
	const samples = runSamples(measured?.samples ?? [], scope)
	const lights = runLights(frames.frames[key] ?? [], scope)
	const last = lights.at(0)
	const lastMetrics = samples.find((sample) => sample.frameId === last?.frameId)?.metrics ?? last?.metrics
	const session = guideCamera && guiding.sessions[cameraKey(guideCamera.connectionId, guideCamera.deviceId)]
	const focuserId = focuser && watched.devices.find((device) => device.connectionId === focuser.connectionId && device.id === focuser.deviceId)?.equipmentId
	const fit = useFocusFit(focuserId, scope.startedAt, scope.autoFocusRuns)

	// Reads the recent saved frames of the camera, which the events of the registry keep current.
	useEffect(() => {
		if (!frames.frames[key] && !frames.loading[key]) void loadRecentFrames(captureFramesState, camera.connectionId, camera.deviceId)
	}, [key])

	return {
		frames: lights,
		...(lastMetrics && { lastMetrics }),
		samples,
		...(measured?.counters && { counters: measured.counters }),
		...(session?.active && { guiding: { session, telemetry: guiding.telemetry[session.sessionId], events: guiding.events[session.sessionId] } }),
		...(fit && { fit }),
	}
}

// Latest light frame of the night, as large as its place allows: its thumbnail, which opens the tab of its camera in
// Capture, where the frame itself is; a note while the night saved none. The image is never tinted, only dimmed in red
// night mode.
export function LatestFrame({ frame, scope }: { readonly frame?: CaptureFrameSummary; readonly scope: ConsoleScope }) {
	const { camera } = scope.devices

	if (!frame?.thumbnail) {
		return <div className="flex h-full min-h-32 items-center justify-center rounded-md bg-base-000 p-4 text-center text-sm leading-5 text-ink-300">{frame ? `Frame #${frame.generation} has no preview.` : 'No light frame saved yet.'}</div>
	}

	return (
		<button
			type="button"
			title={`Frame #${frame.generation} · Open the camera in Capture`}
			onClick={() => openCameraTool(camera.connectionId, camera.deviceId, 'camera-acquisition')}
			className="flex h-full min-h-32 w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border-0 bg-base-000 p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
		>
			<img src={captureFrameThumbnailUrl(frame.frameId)} alt={`Frame #${frame.generation}`} decoding="async" draggable={false} className="night-image size-full object-contain" />
		</button>
	)
}

// Strip of the latest frames of the night, newest first: each its thumbnail with its number and, once measured, its HFD
// and stars, the latest one outlined. It only shows them; the frames are opened in Capture.
export function FrameStrip({ frames, zone }: { readonly frames: readonly CaptureFrameSummary[]; readonly zone: string }) {
	if (frames.length === 0) return null

	return (
		<ol className="no-scrollbar m-0 flex flex-none list-none gap-1.5 overflow-x-auto p-0">
			{frames.slice(0, STRIP_FRAMES).map((frame, index) => (
				<li
					key={frame.frameId}
					title={`Frame #${frame.generation} · ${formatClockTime(frame.time, zone)}${frame.metrics?.hfd === undefined ? '' : ` · HFD ${frameReadings(frame.metrics, frame)[0].text}`}${frame.metrics ? ` · ${frame.metrics.stars} stars` : ''}`}
					className={`flex w-20 flex-none flex-col gap-0.5 rounded-sm bg-base-000 p-1 ${index === 0 ? 'outline-1 -outline-offset-1 outline-ink-300' : ''}`}
				>
					{frame.thumbnail ? <img src={captureFrameThumbnailUrl(frame.frameId)} alt="" loading="lazy" decoding="async" draggable={false} className="night-image h-12 w-full rounded-sm object-cover" /> : <span className="h-12 w-full rounded-sm bg-base-200" />}
					<span className="flex items-baseline justify-between gap-1 font-mono text-xs leading-4 tabular-nums">
						<span className="text-ink-300">#{frame.generation}</span>
						<span className="text-ink-100">{frame.metrics?.hfd === undefined ? MISSING : formatFixed(frame.metrics.hfd, 2)}</span>
					</span>
				</li>
			))}
		</ol>
	)
}

// Readouts of the latest frame, each against the median of the measured frames of the night once it has enough of them:
// the heading names the frame and the baseline once, so each reading only carries its signed deviation.
export function LastFrameReadouts({ frame, data, zone, baseline }: { readonly frame?: CaptureFrameSummary; readonly data: ConsoleData; readonly zone: string; readonly baseline: string }) {
	const { lastMetrics, samples, frames } = data
	// Frames of the night whose facts give each measurement its units: its own, else one of its capture session.
	const factsOf = measuredFrameLookup(frames)
	const about = frame ? `#${frame.generation} · ${formatClockTime(frame.time, zone)} · ${frame.acquisition?.filter ?? 'No filter'}${frame.acquisition?.exposure === undefined ? '' : ` · ${formatExposureTime(frame.acquisition.exposure)}`}` : undefined

	return (
		<section className="flex flex-col gap-2">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3">
				<SectionHeading>Last frame</SectionHeading>
				{about && <span className="font-mono text-xs leading-4 text-ink-300 tabular-nums">{about}</span>}
			</div>
			{lastMetrics ? (
				<>
					<ReadoutGrid columns={4} size="small">
						{consoleReadouts(frame).map(({ quantity, label, value: valueOf, digits, unit, relative }) => {
							const value = valueOf(lastMetrics, frame)
							const values = samples.flatMap((each) => valueOf(each.metrics, factsOf(each.frameId, each.sessionId)) ?? [])
							return (
								<Readout key={quantity} label={label} caption={deviationCaption(deviationFromMedian(value, values), { digits, unit, relative, bare: true })}>
									{value === undefined ? MISSING : digits === 0 ? formatCount(Math.round(value)) : formatFixed(value, digits)}
								</Readout>
							)
						})}
					</ReadoutGrid>
					<p className="m-0 text-xs leading-4 text-ink-300">Under each reading, how it stands against the median of {baseline}.</p>
				</>
			) : (
				<p className="m-0 text-sm leading-5 text-ink-300">{frame ? 'Not measured.' : 'No light frame saved yet.'}</p>
			)}
		</section>
	)
}

// Compact charts of the night, side by side where there is room: HFD and stars of its frames, the guiding error of its
// guide camera, and the best focus of its Auto Focus runs over the temperature. A chart with nothing to draw is left out,
// and so is the row when none has.
export function ConsoleCharts({ data, frames }: { readonly data: ConsoleData; readonly frames: string }) {
	const { samples, counters, guiding, fit } = data
	if (!(samples.length > 0 && counters) && !guiding && !fit) return null

	return (
		<div className="grid flex-none grid-cols-1 gap-3 md:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
			{samples.length > 0 && counters && (
				<section className="flex min-w-0 flex-col gap-1">
					<SectionHeading>{frames}</SectionHeading>
					<FrameMetricsGraph samples={samples} counters={counters} compact />
				</section>
			)}
			{guiding && (
				<section className="flex min-w-0 flex-col gap-1">
					<SectionHeading>Guiding</SectionHeading>
					<GuidingGraph session={guiding.session} telemetry={guiding.telemetry} events={guiding.events} compact />
				</section>
			)}
			{fit && (
				<section className="flex min-w-0 flex-col gap-1">
					<SectionHeading>Focus over temperature</SectionHeading>
					<p className="m-0 text-xs leading-4 text-ink-300">{`${fit.runs} Auto Focus runs · ${formatSigned(fit.coefficient, 1)} steps/°C`}</p>
					<TemperatureFitChart fit={fit} compact />
				</section>
			)}
		</div>
	)
}

// Returns the temperature coefficient fitted from the Auto Focus runs of a focuser equipment since an instant, read
// again whenever the count of Auto Focus runs changes; undefined without a focuser, before two runs, or when the runs
// do not fit one yet.
function useFocusFit(focuserId: string | undefined, since: number, runs: number): Extract<TemperatureCoefficientFit, { status: 'fitted' }> | undefined {
	const [fit, setFit] = useState<TemperatureCoefficientFit>()

	useEffect(() => {
		if (focuserId === undefined || runs < 2) {
			setFit(undefined)
			return undefined
		}

		const controller = new AbortController()
		fetchTemperatureFit(focuserId, since, controller.signal).then(setFit, (error: unknown) => {
			if (!aborted(error)) setFit(undefined)
		})
		return () => controller.abort()
	}, [focuserId, since, runs])

	return fit?.status === 'fitted' ? fit : undefined
}
