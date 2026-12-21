import type { CameraCapabilities, DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { DeviceLink } from '../equipment-control/DeviceLink'
import { formatTemperature, formatPercent, formatExposureTime } from '../format'
import type { CameraExposureSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { ExposureTimeInput } from './ExposureTimeInput'

// Controls of the exposure and camera settings of a physical camera, edited in Camera Acquisition: the exposure time
// with the range the camera supports, the gain, offset, and binning beside it, which change with the target, and the less
// frequent camera settings (readout mode, subframe); the other camera operations share them all. Editing them changes the next operation, never a running one, which
// keeps the snapshot it started with. A control the camera does not report is not shown.

interface ExposureSectionProps {
	// Exposure and camera settings of the camera.
	readonly settings: Readonly<CameraExposureSettings>
	// Capabilities of the camera, when known.
	readonly capabilities?: CameraCapabilities
	// Whether a running operation locks the controls.
	readonly disabled: boolean
	// Updates fields of the settings.
	readonly onChange: (patch: Partial<CameraExposureSettings>) => void
	// Controls of the operation shown after the exposure time, such as the frame type of a capture.
	readonly children?: ReactNode
}

// Exposure section: the exposure time of the camera and the range it supports.
export function ExposureSection({ settings, capabilities, disabled, onChange, children }: ExposureSectionProps) {
	return (
		<CollapsibleSection id="images.camera-acquisition.exposure" title="Exposure">
			<ExposureTimeInput value={settings.exposureTime} exposure={capabilities?.exposure} disabled={disabled} onChange={(exposureTime) => onChange({ exposureTime })} />
			{capabilities?.exposure && (
				<Notice>
					{formatExposureTime(capabilities.exposure.min)} to {formatExposureTime(capabilities.exposure.max)} supported by the camera.
				</Notice>
			)}
			{children}
		</CollapsibleSection>
	)
}

interface CameraSettingsProps {
	// Camera, when present on the watched connection; its name links to Equipment Control.
	readonly device?: DeviceSummary
	// Exposure and camera settings of the camera.
	readonly settings: Readonly<CameraExposureSettings>
	// Capabilities of the camera, when known.
	readonly capabilities?: CameraCapabilities
	// Whether a running capture locks the controls.
	readonly disabled: boolean
	// Updates fields of the settings.
	readonly onChange: (patch: Partial<CameraExposureSettings>) => void
}

// Gain, offset, and binning of the camera, each only when the camera reports it, for the Exposure section: they change
// with the target and the filter, unlike the readout mode and the subframe. Nothing while the camera reports none.
export function CameraGainRow({ settings, capabilities, disabled, onChange }: Omit<CameraSettingsProps, 'device'>) {
	const { gain, offset, bin } = capabilities ?? {}
	if (!gain && !offset && !bin) return null

	return (
		<div className="grid grid-cols-2 gap-2">
			{gain && <NumberInput label="Gain" value={Math.min(gain.max, Math.max(gain.min, settings.gain))} min={gain.min} max={gain.max} disabled={disabled} onChange={(value) => onChange({ gain: value })} />}
			{offset && <NumberInput label="Offset" value={Math.min(offset.max, Math.max(offset.min, settings.offset))} min={offset.min} max={offset.max} disabled={disabled} onChange={(value) => onChange({ offset: value })} />}
			{bin && <NumberInput label="Binning" value={Math.min(bin.x, settings.binX)} min={1} max={Math.min(bin.x, bin.y)} disabled={disabled} onChange={(value) => onChange({ binX: value, binY: value })} />}
		</div>
	)
}

// Settings changed less often, in a section collapsed by default: the readout mode and the subframe, each only when the
// camera reports it, and the sensor temperature and cooler state, under the camera's name. While collapsed, the section
// summarizes the sensor state, or names the camera when it reports none.
export function CameraSettings({ device, settings, capabilities, disabled, onChange }: CameraSettingsProps) {
	const name = device && (
		<p className="m-0 min-w-0 truncate">
			<DeviceLink device={device} fallback="" />
		</p>
	)

	if (!capabilities) {
		return (
			<CollapsibleSection id="images.camera-acquisition.camera" title="Camera" summary={device?.name} defaultOpen={false}>
				{name}
				<Notice>Camera settings appear once the camera reports them.</Notice>
			</CollapsibleSection>
		)
	}

	const { subframe, frameFormats, cooler } = capabilities
	const formats = frameFormats.map((format) => format.name)
	const format = formats.includes(settings.frameFormat) ? settings.frameFormat : capabilities.frameFormat || formats[0]
	const readoutMode = (name: string) => frameFormats.find((format) => format.name === name)?.label || name
	const sensor = [cooler && `Cooler ${cooler.enabled === false ? 'off' : formatPercent(cooler.power / 100)}`, format && readoutMode(format), settings.subframe ? `${settings.width} x ${settings.height}` : 'Full frame'].filter(Boolean).join(' · ')

	return (
		<CollapsibleSection id="images.camera-acquisition.camera" title="Camera" summary={sensor || device?.name} defaultOpen={false}>
			{name}
			{sensor && <p className="m-0 tabular-nums">{sensor}</p>}
			{formats.length > 0 && <Select label="Readout mode" options={formats} value={format} format={readoutMode} disabled={disabled} onChange={(frameFormat) => onChange({ frameFormat })} />}
			{subframe && (
				<>
					<Checkbox label="Subframe (ROI)" checked={settings.subframe} disabled={disabled} onChange={(checked) => onChange({ subframe: checked, ...(checked && settings.width <= 0 && { x: 0, y: 0, width: subframe.width, height: subframe.height }) })} />
					{settings.subframe && (
						<div className="grid grid-cols-2 gap-2">
							<NumberInput label="X" value={settings.x} min={0} max={subframe.width - 1} disabled={disabled} onChange={(x) => onChange({ x })} />
							<NumberInput label="Y" value={settings.y} min={0} max={subframe.height - 1} disabled={disabled} onChange={(y) => onChange({ y })} />
							<NumberInput label="Width" value={settings.width} min={1} max={subframe.width} disabled={disabled} onChange={(width) => onChange({ width })} />
							<NumberInput label="Height" value={settings.height} min={1} max={subframe.height} disabled={disabled} onChange={(height) => onChange({ height })} />
							<Button variant="secondary" className="col-span-2" disabled={disabled} onClick={() => onChange({ x: 0, y: 0, width: subframe.width, height: subframe.height })}>
								Fullscreen
							</Button>
						</div>
					)}
				</>
			)}
			{formats.length === 0 && !subframe && <Notice>The camera reports no readout mode and no subframe. Gain, offset, and binning are in Exposure.</Notice>}
		</CollapsibleSection>
	)
}
