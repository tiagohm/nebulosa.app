import type { AutoFocusRequest, DeviceSummary, FocusOffsetCalibrationSession } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { setupDarkSlot } from '../equipment/darkfilter'
import { filterSlotName, type WheelSlots } from '../equipment/filterslots'
import { focusOffsetSnapshot, saveCalibratedOffsets, setupFocusOffsetTable } from '../equipment/focusoffsets'
import { formatSentence } from '../format'
import { activeProfile, profileState } from '../profile/profile'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { panelActionReason } from '../shell/panelActionLayout'
import { PanelActions } from '../shell/PanelActions'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { Notice } from '../ui/Notice'
import { NumberInput } from '../ui/NumberInput'
import { Select } from '../ui/Select'
import { Cell, Row, Table } from '../ui/Table'
import { cameraKey } from './capture'
import { CALIBRATION_ROUNDS, calibrationRunCount, calibrationRunning, FOCUS_OFFSET_CALIBRATION_STATE_LABELS, focusOffsetCalibrationRuntime, startFocusOffsetCalibration, stopFocusOffsetCalibration } from './focusoffsetcalibration'
import { SessionStateText } from './SessionStateText'

// Focus offsets section of the Auto Focus panel: measures the focus offsets of the filters of the Equipment Setup's Filter
// Wheel with Auto Focus, focusing through a reference filter before and after each chosen filter for a number of rounds,
// on the server, and shows each offset measured with the spread of its rounds. The offsets are saved into the Equipment
// Setup only when the operator saves them; the other filters keep their differences to the reference. The choice of the
// filters is the tab's own, for this calibration only. Its Measure and Stop commands are an action of the panel's header,
// after those of Auto Focus.

// Rounds a calibration takes when none was chosen.
const DEFAULT_ROUNDS = 2

export interface FocusOffsetCalibrationSectionProps {
	// Camera focused.
	readonly device?: DeviceSummary
	// Filter Wheel of the Equipment Setup as it reports itself; undefined while unassigned or disconnected.
	readonly wheel?: WheelSlots & { readonly position: number }
	// Auto Focus request of every run, without its focus filter; undefined when no Auto Focus can start.
	readonly request?: Omit<AutoFocusRequest, 'token' | 'focusFilter'>
	// Why no Auto Focus can start now; undefined when one can.
	readonly blocker?: string
	// Whether an Auto Focus session of the camera runs.
	readonly focusing: boolean
}

// Calibration of the focus offsets from Auto Focus.
export function FocusOffsetCalibrationSection({ device, wheel, request, blocker, focusing }: FocusOffsetCalibrationSectionProps) {
	const runtime = useSnapshot(focusOffsetCalibrationRuntime)
	const [chosenReference, setReference] = useState(0)
	// Slots chosen for the calibration, none at first: a dark or opaque filter has no stars to focus on.
	const [chosen, setChosen] = useState<readonly number[]>([])
	const [rounds, setRounds] = useState(DEFAULT_ROUNDS)
	const [savedSessionId, setSavedSessionId] = useState<string>()
	const key = device && cameraKey(device.connectionId, device.id)
	const session = key ? runtime.sessions[key] : undefined
	const running = calibrationRunning(session)
	const pending = key !== undefined && runtime.pending[key] === true
	const error = key ? runtime.errors[key] : undefined
	const profiles = useSnapshot(profileState)
	// The dark filter has no stars to focus on and never has an offset, so it is neither a reference nor measured.
	const dark = setupDarkSlot(activeProfile(profiles), wheel)
	const slots = wheel ? Array.from({ length: wheel.count }, (_, slot) => slot).filter((slot) => slot !== dark) : []
	const reference = slots.includes(chosenReference) ? chosenReference : (slots[0] ?? 0)
	const filters = slots.filter((slot) => slot !== reference && chosen.includes(slot))
	const reason = !wheel ? 'Assign and connect the Filter Wheel of the Equipment Setup to measure its focus offsets.' : (blocker ?? (focusing ? 'Wait until the Auto Focus ends.' : filters.length === 0 ? 'Choose at least one filter besides the reference.' : undefined))

	function start() {
		if (!device || !request || !wheel) return
		const offsets = focusOffsetSnapshot(setupFocusOffsetTable(activeProfile(profileState)), wheel, dark)
		void startFocusOffsetCalibration(focusOffsetCalibrationRuntime, device.connectionId, device.id, { autoFocus: request, reference, filters, rounds, offsets })
	}

	// Saves the offsets the session measured into the Equipment Setup.
	function save(ended: FocusOffsetCalibrationSession) {
		if (!wheel) return
		saveCalibratedOffsets(profileState, ended.request.reference, ended.results, wheel)
		setSavedSessionId(ended.sessionId)
	}

	const measured = session?.results.filter((result) => result.offset !== undefined).length ?? 0
	const summary = session ? `${FOCUS_OFFSET_CALIBRATION_STATE_LABELS[session.state]} · ${measured} of ${session.results.length} measured` : undefined

	return (
		<CollapsibleSection id="images.auto-focus.focus-offsets" title="Focus Offsets" summary={summary} defaultOpen={false}>
			<PanelActions
				actions={[
					running
						? session!.state === 'stopping'
							? { id: 'focusOffsets', icon: 'wheel', badge: 'stop', label: 'Stopping Focus Offset Calibration', disabled: true, reason: 'it stops after the Auto Focus running' }
							: { id: 'focusOffsets', icon: 'wheel', badge: 'stop', label: 'Stop Focus Offset Calibration (after the Auto Focus running, which restores as its settings say)', disabled: pending, onClick: () => void stopFocusOffsetCalibration(focusOffsetCalibrationRuntime, session!) }
						: { id: 'focusOffsets', icon: 'wheel', badge: 'play', label: 'Measure Focus Offsets', disabled: reason !== undefined || pending, primary: true, reason: panelActionReason(reason), onClick: start },
				]}
			/>
			{session && <CalibrationState session={session} wheel={wheel} saved={savedSessionId === session.sessionId} onSave={() => save(session)} />}
			{!running && (
				<>
					{wheel && (
						<>
							<Select label="Reference filter" options={slots.map(String)} value={String(reference)} format={(slot) => filterSlotName(wheel, Number(slot))} disabled={pending} onChange={(slot) => setReference(Number(slot))} />
							<div className="flex flex-col gap-1">
								{slots
									.filter((slot) => slot !== reference)
									.map((slot) => (
										<Checkbox key={slot} label={filterSlotName(wheel, slot)} checked={chosen.includes(slot)} disabled={pending} onChange={(checked) => setChosen(checked ? [...chosen, slot] : chosen.filter((other) => other !== slot))} />
									))}
							</div>
							<NumberInput label="Rounds" value={rounds} min={CALIBRATION_ROUNDS[0]} max={CALIBRATION_ROUNDS[1]} disabled={pending} onChange={setRounds} />
							<Notice>{`${calibrationRunCount(filters.length, rounds)} Auto Focus runs: ${filterSlotName(wheel, reference)} before and after each filter, every round, with the settings above. Each filter change applies the offsets known so far.`}</Notice>
						</>
					)}
					{reason && <Notice>{reason}</Notice>}
				</>
			)}
			{error && <Notice error>{formatSentence(error)}</Notice>}
		</CollapsibleSection>
	)
}

interface CalibrationStateProps {
	// Session shown.
	readonly session: FocusOffsetCalibrationSession
	// Filter Wheel of the setup, whose names the offsets are saved for.
	readonly wheel?: WheelSlots
	// Whether the offsets of the session were saved.
	readonly saved: boolean
	// Saves the offsets of the session into the Equipment Setup.
	readonly onSave: () => void
}

// State of the running or last calibration: its step, the run in progress, and the offset of each filter with its spread,
// saved into the Equipment Setup by the operator once the session ended.
function CalibrationState({ session, wheel, saved, onSave }: CalibrationStateProps) {
	const running = calibrationRunning(session)
	const current = session.current === undefined ? undefined : session.runs[session.current]
	const measured = session.results.some((result) => result.offset !== undefined)
	const reference = session.runs[0]?.name ?? ''

	return (
		<>
			<SessionStateText failed={session.state === 'failed'} succeeded={session.state === 'completed'}>
				{FOCUS_OFFSET_CALIBRATION_STATE_LABELS[session.state]}
				{running && current && ` · run ${session.current! + 1} of ${session.runs.length}, ${current.name}`}
			</SessionStateText>
			{session.error && <Notice error>{formatSentence(session.error)}</Notice>}
			<p className="m-0 text-xs leading-5 text-ink-300">{`Offsets and spreads in focuser steps, relative to ${reference}.`}</p>
			<Table columns={['Filter', { key: 'offset', label: 'Offset', numeric: true }, { key: 'spread', label: 'Spread', numeric: true }, { key: 'rounds', label: 'Rounds', numeric: true }]}>
				{session.results.map((result) => (
					<Row key={result.slot}>
						<Cell>{result.name}</Cell>
						<Cell numeric>{result.offset ?? '—'}</Cell>
						<Cell numeric>{result.spread === undefined ? '—' : Math.round(result.spread)}</Cell>
						<Cell numeric>{result.samples.length}</Cell>
					</Row>
				))}
			</Table>
			{!running && measured && (
				<>
					<Button variant={saved ? 'secondary' : undefined} disabled={!wheel} title={wheel ? 'Save the measured offsets into the Equipment Setup' : 'Connect the Filter Wheel to save the offsets for its filters'} onClick={onSave}>
						{saved ? 'Saved' : 'Save Offsets'}
					</Button>
					<Notice>A spread close to the offset itself means the offset is no better than one Auto Focus; add rounds or focus with more stars.</Notice>
				</>
			)}
		</>
	)
}
