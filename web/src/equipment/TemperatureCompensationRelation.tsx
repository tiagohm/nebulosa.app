import type { TemperatureSourceType } from 'api'
import { useSnapshot } from 'valtio'
import { controlRuntime } from '../equipment-control/control'
import { profileState } from '../profile/profile'
import { DEFAULT_TEMPERATURE_COMPENSATION, type Profile } from '../profile/schema'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import type { EquipmentSetup } from './roles'
import { deviceTemperature, setTemperatureCompensation, setupTemperatureCompensation, temperatureSourceDevice, temperatureSources, usableTemperatureCompensation } from './temperaturecompensation'
import { useWatchedDevices } from './useEquipment'

// Temperature compensation relation of the Equipment Setup: how the best focus of the setup's Focuser follows the
// temperature, in steps per °C, the thermometer read for it, and the smallest and largest moves temperature compensation by
// Nebulosa makes. Each field is saved as it changes. The coefficient is entered or fitted from the Auto Focus history.

// Largest coefficient a field takes, steps per °C, either way.
const MAXIMUM_COEFFICIENT = 10000

// Largest move a field takes, steps.
const MAXIMUM_MOVE = 100000

// Option of the source select that reads the default thermometer.
const DEFAULT_SOURCE = 'default'

// Words of each type of source.
const SOURCE_TYPE_LABELS: Readonly<Record<TemperatureSourceType, string>> = { focuser: 'Focuser', weather: 'Weather Station', camera: 'Camera' }

// Classes of a note of the relation.
const NOTE_CLASS_NAME = 'm-0 text-xs leading-5 text-ink-300'

export interface TemperatureCompensationRelationProps {
	// Active profile.
	readonly profile: Pick<Profile, 'connectionId' | 'equipment' | 'settings'>
	// Active setup of the profile, with its Focuser assigned.
	readonly setup: Readonly<EquipmentSetup>
}

// Option of the source select for a device of the equipment.
function sourceOption(type: TemperatureSourceType, equipmentId: string) {
	return `${type}:${equipmentId}`
}

// Temperature compensation of the setup's Focuser.
export function TemperatureCompensationRelation({ profile, setup }: TemperatureCompensationRelationProps) {
	const control = useSnapshot(controlRuntime)
	const runtime = useWatchedDevices()
	const stored = setupTemperatureCompensation(profile)
	const entry = stored ?? DEFAULT_TEMPERATURE_COMPENSATION
	const sources = temperatureSources(runtime.devices, control.states)
	const current = temperatureSourceDevice(entry, setup, runtime.devices, control.states)
	const reading = current && deviceTemperature(control.states, current)
	const chosen = entry.source ? sourceOption(entry.source.type, entry.source.equipmentId) : DEFAULT_SOURCE
	const options = [DEFAULT_SOURCE, ...sources.map((device) => sourceOption(device.type as TemperatureSourceType, device.equipmentId!))]
	if (!options.includes(chosen)) options.push(chosen)

	// Words of an option of the source select.
	function format(option: string) {
		if (option === DEFAULT_SOURCE) return "The focuser's probe, else the Weather Station"
		const device = sources.find((candidate) => sourceOption(candidate.type as TemperatureSourceType, candidate.equipmentId!) === option)
		if (!device) return 'Not on this connection'
		const temperature = deviceTemperature(control.states, device)
		return `${device.name} · ${SOURCE_TYPE_LABELS[device.type as TemperatureSourceType]}${temperature === undefined ? '' : ` · ${temperature.toFixed(1)} °C`}`
	}

	// Chooses the thermometer of an option.
	function choose(option: string) {
		const device = sources.find((candidate) => sourceOption(candidate.type as TemperatureSourceType, candidate.equipmentId!) === option)
		setTemperatureCompensation(profileState, { source: device ? { type: device.type as TemperatureSourceType, equipmentId: device.equipmentId! } : undefined })
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="grid grid-cols-2 gap-3 @lg:grid-cols-3">
				<NumberInput label="Coefficient" value={entry.coefficient} min={-MAXIMUM_COEFFICIENT} max={MAXIMUM_COEFFICIENT} step={1} suffix="steps/°C" onChange={(coefficient) => setTemperatureCompensation(profileState, { coefficient })} />
				<NumberInput label="Minimum move" value={entry.minimumMove} min={0} max={MAXIMUM_MOVE} step={1} suffix="steps" onChange={(minimumMove) => setTemperatureCompensation(profileState, { minimumMove })} />
				<NumberInput label="Maximum total" value={entry.maximumTotal} min={1} max={MAXIMUM_MOVE} step={1} suffix="steps" onChange={(maximumTotal) => setTemperatureCompensation(profileState, { maximumTotal })} />
			</div>
			<Select label="Thermometer" options={options} value={chosen} format={format} onChange={choose} />
			{current ? <p className={NOTE_CLASS_NAME}>{reading === undefined ? `${current.name} reports no temperature now.` : `${current.name} reads ${reading.toFixed(1)} °C.`}</p> : <Notice>No thermometer of this connection is chosen: the focuser reports no temperature and no Weather Station is assigned.</Notice>}
			{!usableTemperatureCompensation(stored) && <Notice>Enter the coefficient, or fit it from the Auto Focus history, to let Nebulosa follow the temperature.</Notice>}
			<p className={NOTE_CLASS_NAME}>A negative coefficient moves the focuser inwards as the temperature rises. Auto Focus records the temperature of this thermometer with each run, and the maximum total bounds how far the compensation takes the focuser from where Auto Focus or the operator left it.</p>
		</div>
	)
}
