import type { WeatherState } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatFixed, formatTemperature } from '../../format'
import { PanelSection } from '../../shell/ContextualPanel'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { controlRuntime, deviceStateOf, sendCommand } from '../control'
import type { InterfaceProps } from '../parts'
import { useBusyReason } from '../useControl'

// Controls of a weather station: every reading it reports, in its unit, an immediate re-read, and how often its driver
// re-reads the sensors. A reading the station does not report is not listed. Readings are what the station measured,
// never compared with a threshold: only a safety monitor says whether the sky is safe.

// Readings listed, in display order: label and the formatted value, absent when the station does not report it.
const READINGS: readonly (readonly [label: string, format: (state: WeatherState) => string | undefined])[] = [
	['Temperature', (w) => (w.temperature === undefined ? undefined : formatTemperature(w.temperature))],
	['Dew point', (w) => (w.dewPoint === undefined ? undefined : formatTemperature(w.dewPoint))],
	['Humidity', (w) => (w.humidity === undefined ? undefined : `${formatFixed(w.humidity, 0)}%`)],
	['Pressure', (w) => (w.pressure === undefined ? undefined : `${formatFixed(w.pressure, 1)} hPa`)],
	['Cloud cover', (w) => (w.cloudCover === undefined ? undefined : `${formatFixed(w.cloudCover, 0)}%`)],
	['Sky temperature', (w) => (w.skyTemperature === undefined ? undefined : formatTemperature(w.skyTemperature))],
	['Sky quality', (w) => (w.skyQuality === undefined ? undefined : `${formatFixed(w.skyQuality, 2)} mag/arcsec²`)],
	['Sky brightness', (w) => (w.skyBrightness === undefined ? undefined : `${formatFixed(w.skyBrightness, 3)} lx`)],
	['Rain', (w) => (w.rainRate === undefined ? undefined : `${formatFixed(w.rainRate, 1)} mm/h`)],
	['Wind speed', (w) => (w.windSpeed === undefined ? undefined : `${formatFixed(w.windSpeed, 1)} m/s`)],
	['Wind gust', (w) => (w.windGust === undefined ? undefined : `${formatFixed(w.windGust, 1)} m/s`)],
	['Wind direction', (w) => (w.windDirection === undefined ? undefined : `${formatFixed(w.windDirection, 0)}°`)],
	['Seeing', (w) => (w.starFWHM === undefined ? undefined : `${formatFixed(w.starFWHM, 2)}″`)],
]

// Controls of a weather station.
export function WeatherControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const weather = deviceStateOf(control.states, 'weather', device.id)!
	const busy = useBusyReason(device)
	const [period, setPeriod] = useState<number>()
	const readings = READINGS.flatMap(([label, format]) => {
		const value = format(weather)
		return value === undefined ? [] : [[label, value] as const]
	})

	return (
		<PanelSection title="Weather Station">
			{readings.length === 0 ? (
				<Notice>The station reports no reading yet.</Notice>
			) : (
				readings.map(([label, value]) => (
					<DataRow key={label} label={label}>
						{value}
					</DataRow>
				))
			)}
			{weather.updatePeriod && (
				<div className="flex items-end gap-2">
					<NumberInput className="min-w-0 flex-1" label="Update period" value={period ?? weather.updatePeriod.value} min={weather.updatePeriod.min} max={weather.updatePeriod.max} suffix="s" onChange={setPeriod} />
					<Button disabled={!!busy || period === undefined} title={busy} onClick={() => void sendCommand(controlRuntime, { type: 'weather', deviceId: device.id, action: 'update-period', label: 'Update period', body: { seconds: period } }).then((sent) => sent && setPeriod(undefined))}>
						Apply
					</Button>
				</div>
			)}
			<Actions>
				<Button variant="secondary" disabled={!!busy} title={busy} onClick={() => void sendCommand(controlRuntime, { type: 'weather', deviceId: device.id, action: 'refresh', label: 'Refresh' })}>
					Refresh
				</Button>
			</Actions>
			<Notice>Readings are what the station measures; they never decide whether the sky is safe, which only a safety monitor does.</Notice>
		</PanelSection>
	)
}
