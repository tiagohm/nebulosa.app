import type { WeatherState } from 'api'
import { formatFixed, formatTemperature } from '../format'

// Readings of a weather station as the application lists them: in Equipment Control and in the details of the status
// bar. A reading the station does not report is left out, and none is ever compared with a threshold by the application:
// the station says whether it is safe only when its driver judges its critical sensors against its own limits.

// Readings listed, in display order, related readings together: label and the formatted value, absent when the station does
// not report it.
const WEATHER_READINGS: readonly (readonly [label: string, format: (state: WeatherState) => string | undefined])[] = [
	['Temperature', (w) => (w.temperature === undefined ? undefined : formatTemperature(w.temperature))],
	['Dew point', (w) => (w.dewPoint === undefined ? undefined : formatTemperature(w.dewPoint))],
	['Humidity', (w) => (w.humidity === undefined ? undefined : `${formatFixed(w.humidity, 0)}%`)],
	['Pressure', (w) => (w.pressure === undefined ? undefined : `${formatFixed(w.pressure, 1)} hPa`)],
	['Cloud cover', (w) => (w.cloudCover === undefined ? undefined : `${formatFixed(w.cloudCover, 0)}%`)],
	['Sky temperature', (w) => (w.skyTemperature === undefined ? undefined : formatTemperature(w.skyTemperature))],
	['Sky brightness', (w) => (w.skyBrightness === undefined ? undefined : `${formatFixed(w.skyBrightness, 3)} lx`)],
	['Sky quality', (w) => (w.skyQuality === undefined ? undefined : `${formatFixed(w.skyQuality, 2)} mag/arcsec²`)],
	['Rain', (w) => (w.rainRate === undefined ? undefined : `${formatFixed(w.rainRate, 1)} mm/h`)],
	['Wind speed', (w) => (w.windSpeed === undefined ? undefined : `${formatFixed(w.windSpeed, 1)} m/s`)],
	['Wind gust', (w) => (w.windGust === undefined ? undefined : `${formatFixed(w.windGust, 1)} m/s`)],
	['Wind direction', (w) => (w.windDirection === undefined ? undefined : `${formatFixed(w.windDirection, 0)}°`)],
	['Seeing', (w) => (w.starFWHM === undefined ? undefined : `${formatFixed(w.starFWHM, 2)}″`)],
]

// Returns the judgement of a station's driver as a word, Safe or Unsafe, or undefined when its driver does not judge its
// sensors.
export function weatherSafety(state: Pick<WeatherState, 'hasSafety' | 'safe'>): 'Safe' | 'Unsafe' | undefined {
	return state.hasSafety ? (state.safe ? 'Safe' : 'Unsafe') : undefined
}

// Returns the readings a station reports, in display order, each as its label and its value with the unit, such as
// ["Humidity", "65%"]; empty while it reports none.
export function weatherReadings(state: WeatherState): (readonly [label: string, value: string])[] {
	return WEATHER_READINGS.flatMap(([label, format]) => {
		const value = format(state)
		return value === undefined ? [] : [[label, value] as const]
	})
}
