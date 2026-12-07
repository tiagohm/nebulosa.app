import type { DeviceSummary, FocuserState, TemperatureSourceType } from 'api'
import { useSnapshot } from 'valtio'
import { setupTemperatureCompensation, temperatureSourceDevice, usableTemperatureCompensation } from '../../equipment/temperaturecompensation'
import { useRoleDevice, useWatchedDevices } from '../../equipment/useEquipment'
import { formatSentence, formatSigned, formatTemperature } from '../../format'
import { activeProfile, activeSetup, profileState } from '../../profile/profile'
import { PanelSection } from '../../shell/ContextualPanel'
import { Checkbox } from '../../ui/Checkbox'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { controlRuntime } from '../control'
import { disableFocusCompensation, enableFocusCompensation, FOCUS_COMPENSATION_PHASES, focusCompensationKey, focusCompensationState } from '../focuscompensation'
import { firstReason } from '../useControl'

// Temperature compensation of a focuser in Equipment Control: Nebulosa moves the Focuser of the Equipment Setup as the
// thermometer of the Temperature compensation relation changes, by its coefficient, before each frame of the Main Camera,
// leaving it alone while another operation holds it. Starting it sends the setup's Main Camera, thermometer, and relation
// as they are then; it starts from where the focuser stands, and every Auto Focus that completes sets it again.

export interface FocuserCompensationSectionProps {
	// Focuser shown.
	readonly device: DeviceSummary
	// Its control state.
	readonly focuser: FocuserState
}

// Temperature compensation section of a focuser.
export function FocuserCompensationSection({ device, focuser }: FocuserCompensationSectionProps) {
	const state = useSnapshot(focusCompensationState)
	const control = useSnapshot(controlRuntime)
	const profile = activeProfile(useSnapshot(profileState))
	const watched = useWatchedDevices()
	const setupFocuser = useRoleDevice('FOCUSER').device
	const camera = useRoleDevice('MAIN_CAMERA').device
	const key = focusCompensationKey(device.connectionId, device.id)
	const compensation = state.compensations[key]
	const pending = state.pending[key]
	const error = state.errors[key]
	const entry = setupTemperatureCompensation(profile)
	const thermometer = temperatureSourceDevice(entry, activeSetup(profile), watched.devices, control.states)
	const isSetupFocuser = setupFocuser?.connectionId === device.connectionId && setupFocuser.id === device.id
	const following = compensation !== undefined

	// Why temperature compensation by Nebulosa cannot start now.
	const startReason = firstReason(
		pending && 'Waiting for the server to answer',
		!isSetupFocuser && 'Only the Focuser of the Equipment Setup follows the temperature',
		!focuser.canAbsoluteMove && 'The focuser cannot move to absolute positions',
		!camera && 'Assign a Main Camera in the Equipment Setup',
		!usableTemperatureCompensation(entry) && 'Enter the coefficient in Equipment Setup → Relations → Temperature compensation',
		!thermometer && 'Choose a thermometer in Equipment Setup → Relations → Temperature compensation',
	)

	// Starts or stops temperature compensation by Nebulosa.
	function toggle(enabled: boolean) {
		if (!enabled) void disableFocusCompensation(focusCompensationState, device.connectionId, device.id)
		else if (camera && thermometer && usableTemperatureCompensation(entry)) {
			const source = { type: thermometer.type as TemperatureSourceType, connectionId: thermometer.connectionId, deviceId: thermometer.id }
			void enableFocusCompensation(focusCompensationState, device.connectionId, device.id, { camera: { connectionId: camera.connectionId, deviceId: camera.id }, source, coefficient: entry.coefficient, minimumMove: entry.minimumMove, maximumTotal: entry.maximumTotal })
		}
	}

	return (
		<PanelSection title="Temperature compensation">
			<DataRow label="Compensation">{following ? `Nebulosa · ${FOCUS_COMPENSATION_PHASES[compensation.phase]}` : 'Off'}</DataRow>
			{following && (
				<>
					<DataRow label="Reference">{`${compensation.reference.position} steps at ${formatTemperature(compensation.reference.temperature)}`}</DataRow>
					{compensation.temperature !== undefined && <DataRow label="Temperature now">{formatTemperature(compensation.temperature)}</DataRow>}
					<DataRow label="Applied">{`${formatSigned(compensation.applied, 0)} steps`}</DataRow>
				</>
			)}
			<Checkbox label="Follow the temperature (Nebulosa)" checked={following} disabled={following ? !!pending : !!startReason} title={following ? undefined : startReason} onChange={toggle} />
			{error && <Notice error>{formatSentence(error)}</Notice>}
			{following && <Notice>Nebulosa moves the focuser by {formatSigned(compensation.request.coefficient, 0)} steps per °C before each frame of the Main Camera, from where Auto Focus or the operator left it, and keeps any other move.</Notice>}
		</PanelSection>
	)
}
