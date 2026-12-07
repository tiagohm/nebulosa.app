import type { DeviceSummary, DomeState } from 'api'
import { toDeg } from 'nebulosa/src/math/units/angle'
import { useSnapshot } from 'valtio'
import { setupDomeGeometry, usableDomeGeometry } from '../../equipment/domegeometry'
import { useRoleDevice } from '../../equipment/useEquipment'
import { formatSentence } from '../../format'
import { activeProfile, profileState } from '../../profile/profile'
import { PanelSection } from '../../shell/ContextualPanel'
import { Checkbox } from '../../ui/Checkbox'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { controlRuntime, sendCommand } from '../control'
import { DOME_SLAVING_PHASES, disableDomeSlaving, domeSlavingKey, domeSlavingState, enableDomeSlaving } from '../domeslaving'
import { firstReason } from '../useControl'

// Slaving of a dome in Equipment Control: the driver's own slaving, and slaving by Nebulosa, which turns the Dome of the
// Equipment Setup with its Mount from the Dome geometry relation, holds it while the Main Camera exposes, and makes every
// frame of that camera wait until the slit is on the telescope. The two are exclusive. Starting the one of Nebulosa sends
// the setup's Mount, Main Camera, and geometry as they are then.

export interface DomeSlavingSectionProps {
	// Dome shown.
	readonly device: DeviceSummary
	// Its control state.
	readonly dome: DomeState
	// Why no command of the dome can be sent now, such as a command in flight; undefined when one can.
	readonly busy?: string
}

// Slaving section of a dome.
export function DomeSlavingSection({ device, dome, busy }: DomeSlavingSectionProps) {
	const state = useSnapshot(domeSlavingState)
	const profile = activeProfile(useSnapshot(profileState))
	const setupDome = useRoleDevice('DOME').device
	const mount = useRoleDevice('MOUNT').device
	const camera = useRoleDevice('MAIN_CAMERA').device
	const key = domeSlavingKey(device.connectionId, device.id)
	const slaving = state.slavings[key]
	const pending = state.pending[key]
	const error = state.errors[key]
	const geometry = setupDomeGeometry(profile)
	const isSetupDome = setupDome?.connectionId === device.connectionId && setupDome.id === device.id
	const following = slaving !== undefined

	// Why slaving by Nebulosa cannot start now.
	const startReason = firstReason(
		pending && 'Waiting for the server to answer',
		dome.slaved && 'The driver slaves the dome; switch driver slaving off first',
		!isSetupDome && 'Only the Dome of the Equipment Setup follows its Mount',
		!mount?.connected && 'Connect the Mount of the Equipment Setup',
		!usableDomeGeometry(geometry) && 'Enter the dome radius in Equipment Setup → Relations → Dome geometry',
		!following && busy,
	)

	// Starts or stops slaving by Nebulosa.
	function toggle(enabled: boolean) {
		if (!enabled) void disableDomeSlaving(domeSlavingState, device.connectionId, device.id)
		else if (mount && usableDomeGeometry(geometry)) {
			const cameras = camera ? [{ connectionId: camera.connectionId, deviceId: camera.id }] : []
			void enableDomeSlaving(domeSlavingState, device.connectionId, device.id, { mount: { connectionId: mount.connectionId, deviceId: mount.id }, cameras, geometry })
		}
	}

	const status = following ? `Nebulosa · ${DOME_SLAVING_PHASES[slaving.phase]}` : dome.slaved ? 'Following the mount (driver)' : 'Off'

	return (
		<PanelSection title="Slaving">
			<DataRow label="Slaving">{status}</DataRow>
			{following && slaving.target !== undefined && <DataRow label="Slit azimuth">{`${toDeg(slaving.target).toFixed(1)}°`}</DataRow>}
			{following && slaving.error !== undefined && <DataRow label="Distance to the slit">{`${toDeg(slaving.error).toFixed(1)}°`}</DataRow>}
			{dome.canSlave && (
				<Checkbox
					label="Follow the mount (driver slaving)"
					checked={dome.slaved}
					disabled={following || !!busy}
					title={following ? 'Nebulosa turns the dome; stop it first' : busy}
					onChange={(enabled) => void sendCommand(controlRuntime, { type: 'dome', deviceId: device.id, action: 'slaving', label: enabled ? 'Slaving on' : 'Slaving off', body: { enabled } })}
				/>
			)}
			{dome.canSetAzimuth && <Checkbox label="Follow the mount (Nebulosa)" checked={following} disabled={following ? !!pending : !!startReason} title={following ? undefined : startReason} onChange={toggle} />}
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{slaving?.moveError && <Notice error>{formatSentence(slaving.moveError)}</Notice>}
			{following ? (
				<Notice>Nebulosa turns the dome with the mount and keeps it still while the Main Camera exposes; every frame waits until the slit is on the telescope. Stop on the dome ends it.</Notice>
			) : (
				dome.slaved && <Notice>The driver moves the dome with the mount; switch slaving off to move it from here.</Notice>
			)}
		</PanelSection>
	)
}
