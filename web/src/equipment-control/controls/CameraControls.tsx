import { useSnapshot } from 'valtio'
import { formatExposureTime, formatPercent, formatPixelSize, formatTemperature, MISSING } from '../../format'
import { openCameraTool } from '../../images/opencameratool'
import { deviceBusy, operationsState, runningOn } from '../../operations'
import { activeProfile, cameraCoolingSettings, deviceIdentity, profileState, setCameraCoolingSettings } from '../../profile/profile'
import { type CameraCoolingSettings, DEFAULT_COOLING_RATE } from '../../profile/schema'
import { PanelSection } from '../../shell/ContextualPanel'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { DataRow } from '../../ui/DataRow'
import { LinkButton } from '../../ui/LinkButton'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { Readout } from '../../ui/Readout'
import { ReadoutGrid } from '../../ui/ReadoutGrid'
import { COOLING_STOP, controlRuntime, deviceStateOf, sendCommand, startCommand, stopCommand } from '../control'
import type { InterfaceProps } from '../parts'
import { useBusyReason } from '../useControl'

// Auxiliary controls of a camera: what it is and what it can capture, as its driver reports it, and its cooling (cooler
// switch, target temperature, cooler power, and the cooling and warm-up of Camera Cooling); its sensor temperature is in
// the header of the device. The target typed here is only a request; the sensor temperature shown is the one reported,
// never the target. Exposures are taken by the Camera Acquisition of the camera's tab in Capture, and cooling changes are
// refused while an exposure runs. The cooling form belongs to the camera's equipment in the active profile.

// Controls of a camera.
export function CameraControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const operations = useSnapshot(operationsState)
	const camera = deviceStateOf(control.states, 'camera', device.id)!
	const identity = deviceIdentity(device)
	const form = cameraCoolingSettings(activeProfile(useSnapshot(profileState)).settings, identity)
	const edit = (patch: Partial<CameraCoolingSettings>) => setCameraCoolingSettings(profileState, identity, patch)
	const { sensor } = camera
	const busy = useBusyReason(device)
	const capturing = deviceBusy(operations, device.connectionId, device.id)
	const cooling = runningOn(operations, device.connectionId, device.id).some(({ kind }) => kind === 'camera.cool' || kind === 'camera.warm')
	const coolable = camera.canSetTemperature && camera.temperature !== undefined
	const { target, rate, tolerance, hold, timeout, warmTarget } = form

	return (
		<>
			<PanelSection title="Camera">
				<DataRow label="Model">{camera.name}</DataRow>
				<DataRow label="Sensor">{sensor ? `${sensor.width} × ${sensor.height} px · ${formatPixelSize(sensor.pixelSize)}` : 'Not reported'}</DataRow>
				{camera.exposure && <DataRow label="Exposure">{`${formatExposureTime(camera.exposure.min)} to ${formatExposureTime(camera.exposure.max)}`}</DataRow>}
				{camera.gain && <DataRow label="Gain">{`${camera.gain.min} to ${camera.gain.max}`}</DataRow>}
				{camera.offset && <DataRow label="Offset">{`${camera.offset.min} to ${camera.offset.max}`}</DataRow>}
				{camera.bin && <DataRow label="Binning">{`up to ${camera.bin.x} × ${camera.bin.y}`}</DataRow>}
				{camera.frameFormats.length > 0 && <DataRow label="Readout modes">{camera.frameFormats.map((format) => format.label).join(', ')}</DataRow>}
				<DataRow label="State">{cooling ? 'Cooling' : capturing ? 'Capturing' : 'Idle'}</DataRow>
				<Notice>
					Exposures are taken with the <LinkButton onClick={() => openCameraTool(device.connectionId, device.id, 'camera-acquisition')}>Acquisition tool</LinkButton> of this camera's tab in Capture.
				</Notice>
			</PanelSection>
			{(camera.cooler !== undefined || camera.canSetTemperature) && (
				<PanelSection title="Cooling">
					<ReadoutGrid columns={3}>
						<Readout label="Temperature">{camera.temperature === undefined ? MISSING : formatTemperature(camera.temperature)}</Readout>
						{camera.canSetTemperature && <Readout label="Target">{formatTemperature(target)}</Readout>}
						{camera.cooler && <Readout label="Power">{formatPercent(camera.cooler.power / 100)}</Readout>}
					</ReadoutGrid>
					{camera.cooler?.enabled !== undefined && (
						<Checkbox label="Cooler on" checked={camera.cooler.enabled} disabled={!!busy} title={busy} onChange={(enabled) => void sendCommand(controlRuntime, { type: 'camera', deviceId: device.id, action: 'cooler', label: enabled ? 'Cooler on' : 'Cooler off', body: { enabled } })} />
					)}
					{camera.canSetTemperature && (
						<div className="flex items-end gap-2">
							<NumberInput className="min-w-0 flex-1" label="Target temperature" value={target} min={-60} max={40} step={0.5} suffix="°C" onChange={(value) => edit({ target: value })} />
							<Button disabled={!!busy} title={busy} onClick={() => void sendCommand(controlRuntime, { type: 'camera', deviceId: device.id, action: 'temperature', label: 'Target temperature', body: { value: target } })}>
								Apply
							</Button>
						</div>
					)}
					{coolable && (
						<>
							<Checkbox label="Ramp the setpoint" checked={rate !== undefined} onChange={(checked) => edit({ rate: checked ? DEFAULT_COOLING_RATE : undefined })} />
							{rate !== undefined && <NumberInput label="Rate" value={rate} min={0.1} max={20} step={0.1} suffix="°C/min" onChange={(value) => edit({ rate: value })} />}
							<div className="grid grid-cols-3 gap-2">
								<NumberInput label="Tolerance" value={tolerance} min={0.1} max={5} step={0.1} suffix="°C" onChange={(value) => edit({ tolerance: value })} />
								<NumberInput label="Hold" value={hold} min={0} max={3600} suffix="s" onChange={(value) => edit({ hold: value })} />
								<NumberInput label="Timeout" value={timeout} min={1} max={14400} suffix="s" onChange={(value) => edit({ timeout: value })} />
							</div>
							<NumberInput className="min-w-0 flex-1" label="Warm target" value={warmTarget} min={-20} max={40} step={0.5} suffix="°C" onChange={(value) => edit({ warmTarget: value })} />
							<div className="flex gap-2">
								<Button className="flex-1" disabled={!!busy} title={busy} onClick={() => void startCommand(controlRuntime, { type: 'camera', deviceId: device.id, action: 'warm', label: 'Warm-up', body: { target: warmTarget, rate, tolerance, timeout } })}>
									Warm up
								</Button>
								<Button className="flex-1" disabled={!!busy} title={busy} onClick={() => void startCommand(controlRuntime, { type: 'camera', deviceId: device.id, action: 'cool', label: 'Cooling', body: { target, rate, tolerance, hold, timeout } })}>
									Cool
								</Button>
								<Button className="flex-1" disabled={!cooling} title="Stop the cooling or warm-up now; the setpoint stays where the ramp left it" onClick={() => void stopCommand(controlRuntime, { type: 'camera', deviceId: device.id, action: COOLING_STOP })}>
									Stop
								</Button>
							</div>
						</>
					)}
					{capturing && !cooling && <Notice>Cooling changes wait until the exposure ends, so the frame stays calibratable.</Notice>}
					{coolable && <Notice>Cool ramps the setpoint to the target and holds the camera until the sensor stays within the tolerance for the hold time; no exposure starts meanwhile. Warm up ramps it to the warm target and then switches the cooler off.</Notice>}
					{camera.canSetTemperature && !coolable && <Notice>The sensor reaches the target over minutes; the temperature in the header is the one it reports.</Notice>}
				</PanelSection>
			)}
		</>
	)
}
