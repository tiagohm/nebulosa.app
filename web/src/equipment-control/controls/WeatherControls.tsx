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
import { weatherReadings, weatherSafety } from '../weather'

// Controls of a weather station: the judgement of its driver when it judges its critical sensors, every reading it
// reports, in its unit, an immediate re-read, and how often its driver re-reads the sensors. A reading the station does
// not report is not listed. Readings are what the station measured, never compared with a threshold by the application.

// Controls of a weather station.
export function WeatherControls({ device }: InterfaceProps) {
	const control = useSnapshot(controlRuntime)
	const weather = deviceStateOf(control.states, 'weather', device.id)!
	const busy = useBusyReason(device)
	const [period, setPeriod] = useState<number>()
	const readings = weatherReadings(weather)
	const safety = weatherSafety(weather)

	return (
		<PanelSection title="Weather Station">
			{safety && <DataRow label="Status">{safety}</DataRow>}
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
			<Notice>{safety ? 'The status is the driver’s judgement of its critical sensors against its own limits, safe only while all of them are within. It keeps its last judgement when a read fails.' : 'The driver of this station does not judge its readings, so it never says whether the sky is safe.'}</Notice>
		</PanelSection>
	)
}
