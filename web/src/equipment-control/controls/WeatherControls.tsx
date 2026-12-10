import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { PanelSection } from '../../shell/ContextualPanel'
import { Actions } from '../../ui/Actions'
import { Button } from '../../ui/Button'
import { DataRow } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { controlRuntime, deviceStateOf, sendCommand } from '../control'
import type { InterfaceProps } from '../parts'
import { useBusyReason } from '../useControl'
import { weatherReadings } from '../weather'

// Controls of a weather station: every reading it reports, in its unit, an immediate re-read, and how often its driver
// re-reads the sensors. A reading the station does not report is not listed. Readings are what the station measured,
// never compared with a threshold: only a safety monitor says whether the sky is safe.

// Controls of a weather station.
export function WeatherControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const weather = deviceStateOf(control.states, 'weather', device.id)!
	const busy = useBusyReason(device)
	const [period, setPeriod] = useState<number>()
	const readings = weatherReadings(weather)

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
