import { type DeviceContext, findDevice } from './commands'
import type { TemperatureSourceType } from './devices'
import type { OperationDevice } from './operations'

// Thermometers that stand for the temperature of the tube: the probe of a focuser, the sensor of a camera, or the ambient
// reading of a weather station, named by the exact device of an open connection. Read by Auto Focus, which records the
// temperature of each run, and by temperature compensation, which follows it. Temperatures are degrees Celsius.

// Thermometer read, by its type and exact device.
export interface TemperatureSource extends OperationDevice {
	// Type of the device whose thermometer is read.
	readonly type: TemperatureSourceType
}

// Returns the temperature a thermometer reads now, °C, or undefined when its device is absent, disconnected, or reports
// none.
export function sourceTemperature(context: DeviceContext, source: TemperatureSource): number | undefined {
	const device = findDevice(context, source.connectionId, source.type, source.deviceId)
	return device?.connected && device.hasThermometer && Number.isFinite(device.temperature) ? device.temperature : undefined
}
