import type { CameraCapabilities, DeviceSummary } from 'api'
import type { ReactNode } from 'react'
import { useSnapshot } from 'valtio'
import { openCameraTool } from '../images/opencameratool'
import { activeProfile, exposureSettings, frameRoleOverride, profileState, setFrameRoleOverride } from '../profile/profile'
import type { CameraExposureSettings, CameraIdentity, FrameRole, FrameRoleOverride } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { PanelActions } from '../shell/PanelActions'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { CameraSummary } from './CameraSummary'

// Acquisition section of the panels of the camera operations that take frames, as Plate Solving and Star Detection are
// for those that solve or measure them: the operation's own exposure controls, the camera settings it applies, and what
// its frames are; the panel's header gets an action that opens Camera Acquisition on the same camera tab, which commands
// nothing. An operation of a frame role (focus or solve frames) edits here the fields its role takes instead of those of
// Camera Acquisition, for every operation of that role of the camera; the others are edited only in Camera Acquisition.

// Words of each role.
const ROLE_TITLES: Readonly<Record<FrameRole, string>> = { focus: 'Focus frames', solve: 'Solve frames' }

// Operations that share each role, for the words of the section.
const ROLE_USERS: Readonly<Record<FrameRole, string>> = { focus: 'Auto Focus and the focus offset calibration', solve: 'Target Centering, TPPA, the Pointing Model, and iPolar' }

// Role of the frames of an operation and the camera whose role it edits.
export interface CameraAcquisitionRole {
	// Role of the frames.
	readonly role: FrameRole
	// Camera whose role is edited; without one, the role is shown only.
	readonly camera?: CameraIdentity
	// Whether the role cannot be edited now, such as while the operation runs.
	readonly disabled?: boolean
}

interface CameraAcquisitionSectionProps {
	// Id of the section, which keeps its open state.
	readonly id: string
	// Camera of the panel; the action that opens Camera Acquisition is left out without one.
	readonly device?: DeviceSummary
	// Camera settings shown: the camera's, or the ones a running session applied.
	readonly exposure: Omit<CameraExposureSettings, 'exposureTime'>
	// What the camera reports.
	readonly capabilities?: CameraCapabilities
	// What the operation's frames are, how they are taken, and where they go.
	readonly description: ReactNode
	// Exposure controls of the operation, shown above the camera settings; absent when it has none.
	readonly children?: ReactNode
	// Whether the section starts expanded before the operator opens or closes it; true by default.
	readonly defaultOpen?: boolean
	// One-line summary shown beside the heading while collapsed.
	readonly summary?: string
	// Role of the operation's frames, whose camera settings it edits; absent applies those of Camera Acquisition.
	readonly role?: CameraAcquisitionRole
}

// Section with the operation's exposure controls and the camera settings it applies, and the action that opens them.
export function CameraAcquisitionSection({ id, device, exposure, capabilities, description, children, defaultOpen, summary, role }: CameraAcquisitionSectionProps) {
	return (
		<CollapsibleSection id={id} title="Acquisition" summary={summary} defaultOpen={defaultOpen}>
			{children}
			{role && <FrameRoleFields role={role} capabilities={capabilities} />}
			<CameraSummary exposure={exposure} capabilities={capabilities} />
			<Notice>{description}</Notice>
			<PanelActions actions={device ? [{ id: 'acquisition', icon: 'shutter', label: 'Open Acquisition', onClick: () => openCameraTool(device.connectionId, device.id, 'camera-acquisition') }] : []} />
		</CollapsibleSection>
	)
}

// Fields a frame role takes instead of Camera Acquisition: gain, offset, binning, and readout mode, each the camera reports,
// with a checkbox that gives the role its own value or takes Camera Acquisition's again.
function FrameRoleFields({ role: { role, camera, disabled = false }, capabilities }: { readonly role: CameraAcquisitionRole; readonly capabilities?: CameraCapabilities }) {
	const profile = activeProfile(useSnapshot(profileState))
	const override = frameRoleOverride(profile.settings, camera, role)
	const base = exposureSettings(profile.settings, camera)
	const locked = disabled || !camera
	const formats = capabilities?.frameFormats.map((format) => format.name) ?? []
	const owned = (['gain', 'offset', 'binX', 'frameFormat'] as const).filter((field) => override[field] !== undefined)

	// Gives the role its own value of fields, or takes those of Camera Acquisition again.
	function update(patch: FrameRoleOverride) {
		setFrameRoleOverride(profileState, camera, role, patch)
	}

	return (
		<>
			<p className="m-0 text-xs text-ink-200">{`${ROLE_TITLES[role]}: ${owned.length === 0 ? 'the camera settings of Camera Acquisition' : 'their own settings below, the rest from Camera Acquisition'}. Shared by ${ROLE_USERS[role]}.`}</p>
			{capabilities?.gain && (
				<>
					<Checkbox label="Own gain" checked={override.gain !== undefined} disabled={locked} onChange={(own) => update({ gain: own ? base.gain : undefined })} />
					{override.gain !== undefined && <NumberInput label="Gain" value={override.gain} min={capabilities.gain.min} max={capabilities.gain.max} disabled={locked} onChange={(gain) => update({ gain })} />}
				</>
			)}
			{capabilities?.offset && (
				<>
					<Checkbox label="Own offset" checked={override.offset !== undefined} disabled={locked} onChange={(own) => update({ offset: own ? base.offset : undefined })} />
					{override.offset !== undefined && <NumberInput label="Offset" value={override.offset} min={capabilities.offset.min} max={capabilities.offset.max} disabled={locked} onChange={(offset) => update({ offset })} />}
				</>
			)}
			{capabilities?.bin && (
				<>
					<Checkbox label="Own binning" checked={override.binX !== undefined} disabled={locked} onChange={(own) => update(own ? { binX: base.binX, binY: base.binY } : { binX: undefined, binY: undefined })} />
					{override.binX !== undefined && <NumberInput label="Binning" value={override.binX} min={1} max={Math.min(capabilities.bin.x, capabilities.bin.y)} disabled={locked} onChange={(value) => update({ binX: value, binY: value })} />}
				</>
			)}
			{formats.length > 0 && capabilities && (
				<>
					<Checkbox label="Own readout mode" checked={override.frameFormat !== undefined} disabled={locked} onChange={(own) => update({ frameFormat: own ? base.frameFormat || capabilities.frameFormat || formats[0] : undefined })} />
					{override.frameFormat !== undefined && (
						<Select
							label="Readout mode"
							options={formats}
							value={formats.includes(override.frameFormat) ? override.frameFormat : formats[0]}
							format={(name) => capabilities.frameFormats.find((format) => format.name === name)?.label || name}
							disabled={locked}
							onChange={(frameFormat) => update({ frameFormat })}
						/>
					)}
				</>
			)}
		</>
	)
}
