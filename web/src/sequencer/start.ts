import type { DeviceSummary, SequencerRelations, TemperatureSourceType } from 'api'
import type { ControlStates } from '../equipment-control/control'
import { setupDarkFilter } from '../equipment/darkfilter'
import { setupDomeGeometry, usableDomeGeometry } from '../equipment/domegeometry'
import { setupFocusOffsetTable } from '../equipment/focusoffsets'
import { setupTemperatureCompensation, temperatureSourceDevice, usableTemperatureCompensation } from '../equipment/temperaturecompensation'
import { effectiveFocalLength } from '../framing/geometry'
import { activeSetup, deviceIdentity, guideCameraRotates, meridianFlipExecutorPolicy } from '../profile/profile'
import type { Profile } from '../profile/schema'

// The hardware relations a run of the Sequencer takes from the equipment setup of the profile it starts with, resolved
// here, where the profile lives, as the tools of a camera resolve them: the focus offsets and the dark filter by filter
// name, the dome geometry, the temperature compensation with the thermometer it reads, whether the guide camera turns with
// the rotator, the focal lengths of the guide and main telescopes, and how the mount flips. The server checks them against
// the live devices when the run starts.

// Returns the relations of the active setup of a profile; devices are those of the watched connections and states their
// readings, for the thermometer of the temperature compensation.
export function startRelations(profile: Pick<Profile, 'equipment' | 'settings'>, devices: readonly DeviceSummary[], states: Readonly<ControlStates>): SequencerRelations {
	const setup = activeSetup(profile)
	const offsets = Object.values(setupFocusOffsetTable(profile)).map(({ name, offset }) => ({ filter: name, offset }))
	const dark = setupDarkFilter(profile)
	const geometry = setupDomeGeometry(profile)
	const compensation = setupTemperatureCompensation(profile)
	const thermometer = temperatureSourceDevice(compensation, setup, devices, states)
	const { strategy, firmwareLimitSeconds, treatUnknownMountAsGem } = meridianFlipExecutorPolicy(profile.settings, deviceIdentity(setup.MOUNT))
	const rotates = guideCameraRotates(profile)
	const guideFocalLength = effectiveFocalLength(profile.settings.guideTelescope)
	const mainFocalLength = effectiveFocalLength(profile.settings.mainTelescope)

	return {
		...(offsets.length > 0 && { focusOffsets: { offsets } }),
		...(dark && { darkFilter: dark.name }),
		...(usableDomeGeometry(geometry) && { domeGeometry: geometry }),
		...(usableTemperatureCompensation(compensation) &&
			thermometer && {
				temperatureCompensation: {
					source: { type: thermometer.type as TemperatureSourceType, connectionId: thermometer.connectionId, deviceId: thermometer.id },
					coefficient: compensation.coefficient,
					minimumMove: compensation.minimumMove,
					maximumTotal: compensation.maximumTotal,
				},
			}),
		...(rotates !== undefined && { guideCameraRotates: rotates }),
		...(guideFocalLength !== undefined && { guideFocalLength }),
		...(mainFocalLength !== undefined && { mainFocalLength }),
		flip: { strategy, treatUnknownMountAsGem, ...(firmwareLimitSeconds !== undefined && { firmwareLimitSeconds }) },
	}
}
