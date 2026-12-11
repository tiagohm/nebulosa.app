import type { CaptureSnoop, DeviceSummary, OperationDevice } from 'api'
import { useSnapshot } from 'valtio'
import { captureSnoop } from '../camera/capture'
import type { DitherDevices } from '../camera/DitheringSection'
import { deviceRef, type DeviceView, roleDevice, roleStatus, summaryKey } from '../equipment/equipment'
import { CAMERA_ROLES, type CameraRole, type EquipmentRole, type EquipmentSetup } from '../equipment/roles'
import { type RoleDevice, useWatchedDevices } from '../equipment/useEquipment'
import { activeProfile, activeSetup, deviceIdentity, guideCameraRotates, profileState } from '../profile/profile'
import type { CameraIdentity, Profile } from '../profile/schema'
import type { ImageDocument } from './images'

// Equipment a camera tab's operations command: the physical camera of the tab, and the focuser, mount, guide output,
// filter wheel, flat panel, and cover of the active profile's equipment setup associated with it, whatever connection each
// is on. The setup assigns flat roles per profile, with no optical train, so the association is a fixed rule: the focuser,
// the filter wheel, the flat panel, and the cover belong to the Main Camera, which looks through them, and only its
// operations move them; the mount is shared by every camera of the profile, since a nudge holds only the mount; the guide
// output drives that mount, as the
// setup says whatever device it is, so it is shared the same way, but only the Guide Camera guides through it. Any other camera takes its flats with manual filters and light and leaves the
// cover as it is. The Main Camera snoops the devices of the setup into its headers, the Guide Camera only the mount, and a
// camera without a role nothing. The rotator carries the Main Camera, which Target Centering turns with it, and the Guide
// Camera turns with it only when the Equipment Setup answers that it does (an off-axis guider behind it). The forms of the
// camera are those of the physical camera in the active profile. An operation keeps the devices it started with; changing
// tab or profile never redirects it.

// Equipment of the operations of a camera tab.
export interface CameraOperationContext {
	// Camera of the tab, by its exact connection and device ids.
	readonly camera: OperationDevice
	// Camera of the tab as its watched connection lists it, and its state.
	readonly device: RoleDevice
	// Camera whose forms the operations edit in the active profile; absent when the camera is not on one of the profile's
	// connections.
	readonly settings?: CameraIdentity
	// Role the camera is assigned in the active equipment setup; absent when it has none.
	readonly role?: CameraRole
	// Focuser Auto Focus moves: the FOCUSER of the setup when the camera is its Main Camera; absent otherwise,
	// meaning the camera has no focuser associated with it.
	readonly focuser?: RoleDevice
	// Mount Mount Nudge moves: the MOUNT of the setup, on whatever connection it is.
	readonly mount: RoleDevice
	// Guide output that drives the mount: the GUIDE_OUTPUT of the setup, shared by every camera like the mount. The setup is
	// the truth about which mount it moves, whether it is the mount's own port or a camera's ST4, so the operations moving the
	// mount coordinate the guiding through it.
	readonly mountGuideOutput: RoleDevice
	// Guide output guiding pulses: the GUIDE_OUTPUT of the setup when the camera is its Guide Camera; absent otherwise,
	// meaning the camera cannot guide.
	readonly guideOutput?: RoleDevice
	// Filter wheel Flat Wizard moves: the FILTER_WHEEL of the setup when the camera is its Main Camera; absent otherwise,
	// meaning every filter change is manual.
	readonly wheel?: RoleDevice
	// Flat panel Flat Wizard lights the frames with: the FLAT_PANEL of the setup when the camera is its Main Camera;
	// absent otherwise, meaning the light is manual.
	readonly flatPanel?: RoleDevice
	// Dust cover Flat Wizard closes before its frames: the COVER of the setup when the camera is its Main Camera; absent
	// otherwise, meaning the cover is left as it is.
	readonly cover?: RoleDevice
	// Devices snooped into the headers of the camera's frames: those of the setup for the Main Camera, the mount alone for
	// the Guide Camera, none for a camera without a role.
	readonly snoop: CaptureSnoop
	// Devices the dithers of Camera Acquisition use: the MOUNT, the GUIDE_CAMERA whose guiding session Guided dithers go
	// through, and the GUIDE_OUTPUT pulse dithers go through, when the camera is the Main Camera; absent otherwise, meaning
	// the camera never dithers.
	readonly dither?: DitherDevices
	// Rotator of the setup: the one that turns the camera when it is the Main Camera, or the one a Guide Camera may turn
	// with; absent for a camera without either role.
	readonly rotator?: RoleDevice
	// Whether the Guide Camera of the setup turns with its rotator, as answered in the Equipment Setup; absent while
	// unanswered or when the setup lacks either.
	readonly guideCameraRotates?: boolean
	// Whether the setup has both a Guide Camera and a Rotator, so the answer is needed before the rotator turns.
	readonly guideRotationAsked: boolean
}

// Resolves the equipment of the camera tab of a document from the active profile and the devices of the watched
// connections, which are the profile's, or undefined for a document that is not a camera tab. Every role resolves to its
// device on any of them. A camera of a connection the profile does not use has no role, no forms, and its devices are
// unavailable.
export function cameraOperationContext(document: Pick<ImageDocument, 'source'> | undefined, profile: Pick<Profile, 'equipment'> & Partial<Pick<Profile, 'settings'>>, runtime: Pick<DeviceView, 'watched' | 'devices' | 'pending' | 'errors'>): CameraOperationContext | undefined {
	if (document?.source.kind !== 'camera') return undefined

	const { connectionId, deviceId } = document.source
	const camera = { connectionId, deviceId }
	const watched = runtime.watched.includes(connectionId)
	const setup = activeSetup(profile)
	const resolve = (role: EquipmentRole, assignments: Readonly<EquipmentSetup> = setup): RoleDevice => {
		if (!watched) return { status: 'unavailable' }
		const device = roleDevice(assignments, role, runtime)
		return { device, serverId: device?.connectionId, status: roleStatus(assignments, role, runtime) }
	}
	// The camera itself reports the same states as an assigned device.
	const own = watched ? runtime.devices.find((d) => d.connectionId === connectionId && d.id === deviceId) : undefined
	const device = cameraDevice(own, runtime)
	const role = own?.equipmentId === undefined ? undefined : CAMERA_ROLES.find((role) => setup[role]?.equipmentId === own.equipmentId)
	const settings = deviceIdentity(own)
	const rotates = watched && profile.settings ? guideCameraRotates({ ...profile, settings: profile.settings }) : undefined
	const context: CameraOperationContext = {
		camera,
		device,
		...(settings && { settings }),
		mount: resolve('MOUNT'),
		mountGuideOutput: resolve('GUIDE_OUTPUT'),
		snoop: {},
		...(rotates !== undefined && { guideCameraRotates: rotates }),
		guideRotationAsked: watched && setup.GUIDE_CAMERA !== undefined && setup.ROTATOR !== undefined,
	}
	const rotator = setup.ROTATOR ? { rotator: resolve('ROTATOR') } : {}

	if (role === 'MAIN_CAMERA')
		return { ...context, ...rotator, role, snoop: captureSnoop(setup, runtime), focuser: resolve('FOCUSER'), wheel: resolve('FILTER_WHEEL'), flatPanel: resolve('FLAT_PANEL'), cover: resolve('COVER'), dither: { mount: context.mount, guideCamera: resolve('GUIDE_CAMERA'), guideOutput: context.mountGuideOutput } }
	// A guide camera turning with the rotator snoops it, so its frames carry the angle.
	if (role === 'GUIDE_CAMERA') return { ...context, ...rotator, role, snoop: { mount: deviceRef(roleDevice(setup, 'MOUNT', runtime)), ...(rotates && { rotator: deviceRef(roleDevice(setup, 'ROTATOR', runtime)) }) }, guideOutput: context.mountGuideOutput }
	return context
}

// Returns the state of the camera of a tab as a role reports it: its pending request, its failure, or its connection;
// unavailable when no watched connection lists it.
function cameraDevice(device: DeviceSummary | undefined, runtime: Pick<DeviceView, 'pending' | 'errors'>): RoleDevice {
	if (!device) return { status: 'unavailable' }
	const pending = runtime.pending[summaryKey(device)]
	const status = pending ? (pending === 'connect' ? 'connecting' : 'disconnecting') : runtime.errors[summaryKey(device)] ? 'error' : device.connected ? 'connected' : 'disconnected'
	return { device, serverId: device.connectionId, status }
}

// Resolves the equipment of the camera tab of a document for the active profile, following its setup and the watched
// devices.
export function useCameraOperationContext(document: Pick<ImageDocument, 'source'> | undefined): CameraOperationContext | undefined {
	const profiles = useSnapshot(profileState)
	const runtime = useWatchedDevices()
	return cameraOperationContext(document, activeProfile(profiles), runtime)
}
