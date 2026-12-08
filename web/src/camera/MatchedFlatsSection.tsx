import type { CaptureSnoop, DeviceSummary, OperationDevice } from 'api'
import { useEffect, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../format'
import { useActiveSite } from '../location/useLocation'
import { BROWSER_TIME_ZONE } from '../location/zone'
import type { FlatWizardSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { DataList, DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { Select } from '../ui/Select'
import { cameraKey } from './capture'
import type { FlatWizardEquipment } from './flatwizard'
import { configurationText, defaultSelection, filterKey, loadMatchedFlatsPlan, MATCHED_FLATS_CONFIGURATION_LABELS, masterFlatText, matchedFlatsNeedWheel, matchedFlatsRequest, matchedFlatsRunning, matchedFlatsState, nightStart, startMatchedFlats, stopMatchedFlats } from './matchedflats'

// Flats for the lights section of the Flat Wizard panel: the configurations the saved lights of the camera used since a
// chosen time (binning, gain, offset, readout mode, and rotator angle, with their filters), each filter marked with the flat
// masters the Calibration Library already matches, and a run that takes the selected ones unattended, turning the rotator
// back to the angle of each configuration first. Each filter takes the Flat Wizard settings of the form filter of the same
// name, else the default ones. The run is the server's; this section shows its progress.

// Periods the lights are read from.
const PERIODS = ['night', 'day', 'week'] as const

// A period of PERIODS.
type Period = (typeof PERIODS)[number]

// Words of each period.
const PERIOD_LABELS: Readonly<Record<Period, string>> = { night: 'This night', day: 'The last 24 hours', week: 'The last 7 days' }

// Returns the start of a period, Unix milliseconds; the night is the one of the site, on the clocks of timeZone.
function periodStart(period: Period, timeZone: string, now: number = Date.now()) {
	return period === 'night' ? nightStart(now, timeZone) : now - (period === 'day' ? 1 : 7) * 86400000
}

export interface MatchedFlatsSectionProps {
	// Camera of the panel.
	readonly device?: DeviceSummary
	// Flat Wizard form of the camera, whose filter settings the flats take.
	readonly settings: Readonly<FlatWizardSettings>
	// Slot names of the setup's wheel; absent without one.
	readonly wheelNames?: readonly string[]
	// Wheel, panel, cover, and focus offsets of the setup.
	readonly equipment: FlatWizardEquipment
	// Rotator of the setup; absent without one.
	readonly rotator?: OperationDevice
	// Devices snooped into the frame headers.
	readonly snoop: CaptureSnoop
	// Why no run can start now, such as the Flat Wizard running; undefined when one can.
	readonly blocker?: string
}

// Flats for the lights of a camera.
export function MatchedFlatsSection({ device, settings, wheelNames, equipment, rotator, snoop, blocker }: MatchedFlatsSectionProps) {
	const state = useSnapshot(matchedFlatsState)
	const [period, setPeriod] = useState<Period>('night')
	// Zone of the site the lights were taken at, whose noon starts the night; the browser's without a site.
	const timeZone = useActiveSite()?.timeZone ?? BROWSER_TIME_ZONE
	const [selection, setSelection] = useState<Record<string, Record<string, boolean>>>({})
	const key = device && cameraKey(device.connectionId, device.id)
	const plan = key ? state.plans[key] : undefined
	const session = key ? state.sessions[key] : undefined
	const running = matchedFlatsRunning(session)
	const pending = key !== undefined && state.pending[key] === true
	const error = key ? state.errors[key] : undefined

	// Reads the lights of the period.
	function read() {
		if (device) void loadMatchedFlatsPlan(matchedFlatsState, device.connectionId, device.id, periodStart(period, timeZone))
	}

	// Reads the lights whenever the period changes or a run ended, which may have made masters, and selects by default what
	// has no flat master.
	useEffect(read, [device?.connectionId, device?.id, period, timeZone, session?.endedAt])

	useEffect(() => {
		if (plan) setSelection(defaultSelection(plan))
	}, [plan])

	const request = plan && matchedFlatsRequest(plan, selection, settings, wheelNames, equipment, rotator, snoop)
	const needsRotator = request?.configurations.some((configuration) => configuration.rotatorAngle !== undefined) === true && !rotator
	const startReason =
		blocker ??
		(!equipment.panel
			? 'Assign a Flat Panel: the flats are taken unattended.'
			: !request
				? 'Select a filter of a configuration.'
				: needsRotator
					? 'Assign the Rotator: the lights were taken at a rotator angle.'
					: !equipment.wheel && matchedFlatsNeedWheel(request)
						? 'Assign the Filter Wheel: the lights went through several filters.'
						: undefined)

	// Selects or leaves out a filter of a configuration.
	function select(configuration: string, filter: string, selected: boolean) {
		setSelection((current) => ({ ...current, [configuration]: { ...current[configuration], [filter]: selected } }))
	}

	function start() {
		if (device && request && !startReason) void startMatchedFlats(matchedFlatsState, device.connectionId, device.id, request)
	}

	return (
		<CollapsibleSection id="images.flat-wizard.matched-flats" title="Flats for the Lights" summary={running ? 'Running' : plan ? `${plan.configurations.length} ${plan.configurations.length === 1 ? 'configuration' : 'configurations'}` : undefined} defaultOpen={false}>
			<div className="flex items-end gap-2">
				<Select className="min-w-0 flex-1" label="Lights of" options={PERIODS} value={period} format={(value) => PERIOD_LABELS[value]} disabled={running} onChange={setPeriod} />
				<Button variant="secondary" disabled={running} onClick={read}>
					Read Again
				</Button>
			</div>
			{plan && plan.configurations.length === 0 && <Notice>No saved light of this camera in the period recorded what its capture used.</Notice>}
			{plan?.configurations.map((configuration) => (
				<div key={configuration.key} className="flex flex-col gap-1">
					<p className="m-0 text-xs text-ink-200">{`${configurationText(configuration)} · ${configuration.lights} ${configuration.lights === 1 ? 'light' : 'lights'}`}</p>
					{configuration.filters.map((filter) => (
						<Checkbox
							key={filterKey(filter.name)}
							label={`${filter.name ?? 'Filter in place'} · ${filter.lights} ${filter.lights === 1 ? 'light' : 'lights'}${masterFlatText(filter)}`}
							checked={selection[configuration.key]?.[filterKey(filter.name)] === true}
							disabled={running}
							onChange={(selected) => select(configuration.key, filterKey(filter.name), selected)}
						/>
					))}
				</div>
			))}
			{plan && plan.unrecorded > 0 && <Notice>{`${plan.unrecorded} ${plan.unrecorded === 1 ? 'light was' : 'lights were'} saved before their capture settings were recorded, and match no configuration.`}</Notice>}
			{running && session ? (
				<Button variant="secondary" disabled={pending || session.state === 'stopping'} onClick={() => void stopMatchedFlats(matchedFlatsState, session)}>
					{session.state === 'stopping' ? 'Stopping' : 'Stop'}
				</Button>
			) : (
				<Button disabled={startReason !== undefined || pending} title={startReason} onClick={start}>
					Take the Flats
				</Button>
			)}
			{!running && startReason && plan && plan.configurations.length > 0 && <Notice>{startReason}</Notice>}
			{session && (
				<DataList>
					{session.configurations.map((run, index) => (
						<DataRow key={run.key} label={`${index + 1}. ${run.filters.map((name) => name || 'Filter in place').join(', ')}`}>
							{`${MATCHED_FLATS_CONFIGURATION_LABELS[run.state]}${run.rotatorAngle === undefined ? '' : ` · ${run.rotatorAngle.toFixed(1)}°`}${run.accepted === undefined ? '' : ` · ${run.accepted} saved`}`}
						</DataRow>
					))}
				</DataList>
			)}
			{session?.configurations
				.flatMap((run) => (run.error ? [[run.key, run.error] as const] : []))
				.map(([key, note]) => (
					<Notice key={key}>{formatSentence(note)}</Notice>
				))}
			{error && <Notice error>{formatSentence(error)}</Notice>}
			<Notice>Each configuration turns the rotator back to the angle of its lights, then takes the flats of its filters with the settings of the form filter of the same name, unattended: the panel lights them and the cover closes.</Notice>
		</CollapsibleSection>
	)
}
