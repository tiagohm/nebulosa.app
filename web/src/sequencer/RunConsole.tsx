import type { SequencerRunSnapshot, TemperatureCoefficientFit } from 'api'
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
import { formatClockTime, formatExposureTime, formatFixed, formatSigned } from '../format'
import { aborted } from '../http'
import { captureFramesState, captureFrameThumbnailUrl, frameSourceKey, loadRecentFrames } from '../images/captureframes'
import { deviationCaption, deviationFromMedian } from '../ui/chart'
import { Readout } from '../ui/Readout'
import { ReadoutGrid } from '../ui/ReadoutGrid'
import { SectionHeading } from '../ui/SectionHeading'
import { type ConsoleQuantity, metricValue, runLastLight, runSamples } from './console'

// Night console of a Sequencer run going on, under its step: the latest light frame the run saved, as its thumbnail with
// its HFD, stars, eccentricity, and background beside the medians of the run's measured frames, then compact charts of
// the run: HFD and stars of its frames, the guiding error of its guide camera, and the best focus of its Auto Focus runs
// over the temperature. Everything comes from the mirrors of the tab (saved frames, Frame Metrics, guiding, the Auto Focus
// history), picked by the run's devices and start; a chart with nothing to draw is left out. Times are those of zone.

// Readouts of the latest frame: quantity, label, digits, the factor from the measured value to the one shown (the
// background is a fraction of the full scale, shown in percent) with its unit, and whether its deviation from the run's
// median reads relative (in percent) or as a difference.
const READOUTS: readonly { readonly quantity: ConsoleQuantity; readonly label: string; readonly digits: number; readonly scale: number; readonly unit: string; readonly relative: boolean }[] = [
	{ quantity: 'hfd', label: 'HFD', digits: 2, scale: 1, unit: ' px', relative: false },
	{ quantity: 'stars', label: 'Stars', digits: 0, scale: 1, unit: '', relative: true },
	{ quantity: 'eccentricity', label: 'Eccentricity', digits: 2, scale: 1, unit: '', relative: false },
	{ quantity: 'background', label: 'Background', digits: 2, scale: 100, unit: ' %', relative: true },
]

// Night console of a run.
export function RunConsole({ run, zone }: { readonly run: SequencerRunSnapshot; readonly zone: string }) {
	const { camera, guideCamera, focuser } = run.devices
	const frames = useSnapshot(captureFramesState)
	const metrics = useSnapshot(frameMetricsRuntime)
	const guiding = useSnapshot(guidingRuntime)
	const watched = useWatchedDevices()
	const key = frameSourceKey(camera.connectionId, camera.deviceId)
	const samples = runSamples(metrics.cameras[cameraKey(camera.connectionId, camera.deviceId)]?.samples ?? [], run)
	const counters = metrics.cameras[cameraKey(camera.connectionId, camera.deviceId)]?.counters
	const last = runLastLight(frames.frames[key] ?? [], run)
	const lastMetrics = samples.find((sample) => sample.frameId === last?.frameId)?.metrics ?? last?.metrics
	const session = guideCamera && guiding.sessions[cameraKey(guideCamera.connectionId, guideCamera.deviceId)]
	const guided = session?.active ? session : undefined
	const focuserId = focuser && watched.devices.find((device) => device.connectionId === focuser.connectionId && device.id === focuser.deviceId)?.equipmentId
	const fit = useRunFocusFit(focuserId, run.startedAt, run.summary.autoFocusRuns)

	// Reads the recent saved frames of the run's camera, which the events of the registry keep current.
	useEffect(() => {
		if (!frames.frames[key] && !frames.loading[key]) void loadRecentFrames(captureFramesState, camera.connectionId, camera.deviceId)
	}, [key])

	if (!last && samples.length === 0 && !guided && !fit) return null

	return (
		<div className="flex flex-col gap-3">
			{last && (
				<div className="flex flex-col gap-2">
					<SectionHeading>Last frame</SectionHeading>
					<div className="flex gap-3">
						{last.thumbnail && <img src={captureFrameThumbnailUrl(last.frameId)} alt={`Frame #${last.generation}`} loading="lazy" decoding="async" draggable={false} className="night-image size-24 flex-none rounded-sm border border-line-100 bg-base-100 object-contain" />}
						<div className="flex min-w-0 flex-1 flex-col gap-1">
							<p className="m-0 text-sm leading-5 text-ink-200 tabular-nums">{`${formatClockTime(last.time, zone)} · ${last.acquisition?.filter ?? 'No filter'}${last.acquisition?.exposure === undefined ? '' : ` · ${formatExposureTime(last.acquisition.exposure)}`}`}</p>
							{lastMetrics ? <LastFrameReadouts metrics={lastMetrics} run={samples.map((sample) => sample.metrics)} /> : <p className="m-0 text-sm leading-5 text-ink-300">Not measured.</p>}
						</div>
					</div>
				</div>
			)}
			{samples.length > 0 && counters && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Frames of the run</SectionHeading>
					<FrameMetricsGraph samples={samples} counters={counters} compact />
				</div>
			)}
			{guided && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Guiding</SectionHeading>
					<GuidingGraph session={guided} telemetry={guiding.telemetry[guided.sessionId]} events={guiding.events[guided.sessionId]} compact />
				</div>
			)}
			{fit && (
				<div className="flex flex-col gap-1">
					<SectionHeading>Focus over temperature</SectionHeading>
					<p className="m-0 text-xs leading-5 text-ink-300">{`${fit.runs} Auto Focus runs of the run · ${formatSigned(fit.coefficient, 1)} steps/°C`}</p>
					<TemperatureFitChart fit={fit} compact />
				</div>
			)}
		</div>
	)
}

// Readouts of the latest frame, each against the median of the run's measured frames once it has enough of them.
function LastFrameReadouts({ metrics, run }: { readonly metrics: Parameters<typeof metricValue>[0]; readonly run: readonly Parameters<typeof metricValue>[0][] }) {
	return (
		<ReadoutGrid size="small">
			{READOUTS.map(({ quantity, label, digits, scale, unit, relative }) => {
				const value = metricValue(metrics, quantity)
				const values = run.flatMap((each) => {
					const other = metricValue(each, quantity)
					return other === undefined ? [] : [other * scale]
				})
				return (
					<Readout key={quantity} label={label} caption={deviationCaption(deviationFromMedian(value === undefined ? undefined : value * scale, values), { digits, unit, relative })}>
						{value === undefined ? '—' : `${formatFixed(value * scale, digits)}${unit}`}
					</Readout>
				)
			})}
		</ReadoutGrid>
	)
}

// Returns the temperature coefficient fitted from the Auto Focus runs of a focuser equipment since the start of a run, read
// again whenever the run's count of Auto Focus runs changes; undefined without a focuser, before a fit, or when the runs
// do not fit one yet.
function useRunFocusFit(focuserId: string | undefined, since: number, runs: number): Extract<TemperatureCoefficientFit, { status: 'fitted' }> | undefined {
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
