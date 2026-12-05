import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import type { ResolvedLocation } from '../../location/site'
import { TimeZoneSelect } from '../../location/TimeZoneSelect'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { panelActionReason } from '../../shell/panelActionLayout'
import { PanelActions } from '../../shell/PanelActions'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import {
	applyToSky,
	astronomicalTimeState,
	CALENDAR_READS,
	type CalendarRead,
	chooseFold,
	type ConverterMode,
	foldIn,
	INPUT_FORMAT_EXAMPLES,
	INPUT_FORMAT_LABELS,
	INPUT_FORMATS,
	setCalendarRead,
	setConverterMode,
	setConverterZone,
	setEntryText,
	setInputFormat,
	setInputScale,
	TIME_SCALE_NAMES,
	takeSkyTime,
} from './astronomicaltime'

// Input of the Astronomical Time Converter: the real current time or a custom instant in one of the forms the tool reads,
// the time zone of the local calendar, and the two explicit exchanges with the simulation clock of the Sky: Use Sky Time
// fills the instant, and Set Sky Time, an action of the panel's header, sends the instant shown to the Sky's clock without
// opening the Sky. Keeping the timescale of a value apart from the time zone is what lets a calendar be read in TT without
// naming any civil zone.

// Options of the mode, in control order.
const MODES: readonly ConverterMode[] = ['now', 'custom']

// Name of each mode.
const MODE_LABELS: Readonly<Record<ConverterMode, string>> = { now: 'Now', custom: 'Custom' }

// Returns the name of an option of what a calendar entry is read in.
function calendarReadLabel(read: CalendarRead) {
	return read === 'zone' ? 'Time Zone' : read
}

// Identifier of the section of the instant, which keys its expanded state.
const INSTANT_SECTION_ID = 'tools.astronomicalTime.input'

// Returns why Set Sky Time cannot send the instant shown; undefined when it can.
function skyTimeBlocker(unixMillis: number | undefined, current: boolean) {
	if (unixMillis === undefined) return 'A leap second or a missing result has no instant the Sky can show'
	if (!current) return 'The values shown are of earlier inputs; wait for the new ones to convert'
	return undefined
}

export interface TimeInputPanelProps {
	// Time zone of the local calendar in force, an IANA name.
	readonly zone: string
	// Place the tool observes from, whose zone the Site choice takes; absent when it has none.
	readonly location?: ResolvedLocation
	// Whether the result shown answers the current inputs; only then can it be sent to the Sky.
	readonly current: boolean
}

// Input section of the tool.
export function TimeInputPanel({ zone, location, current }: TimeInputPanelProps) {
	const { mode, format, text, scale, read, fold, zone: override, result, inputError, error, ambiguous } = useSnapshot(astronomicalTimeState)
	const blocker = skyTimeBlocker(result?.civil.unixMillis, current)
	const custom = mode === 'custom'
	const occurrence = foldIn(fold, zone)

	return (
		<CollapsibleSection id={INSTANT_SECTION_ID} title="Instant">
			<SegmentedControl label="Mode" options={MODES} value={mode} format={(value) => MODE_LABELS[value]} onChange={(value) => setConverterMode(astronomicalTimeState, value)} />
			<TimeZoneSelect value={override} onChange={(value) => setConverterZone(astronomicalTimeState, value)} site={location} selectedSite={location !== undefined && location.source !== 'active'} />
			{custom && (
				<>
					<Select label="Format" options={INPUT_FORMATS} value={format} format={(value) => INPUT_FORMAT_LABELS[value]} onChange={(value) => setInputFormat(astronomicalTimeState, value)} />
					{format === 'calendar' && <Select label="Read in" options={CALENDAR_READS} value={read} format={calendarReadLabel} onChange={(value) => setCalendarRead(astronomicalTimeState, value)} />}
					{(format === 'jd' || format === 'mjd') && <Select label="Timescale" options={TIME_SCALE_NAMES} value={scale} onChange={(value) => setInputScale(astronomicalTimeState, value)} />}
					<TextInput label={INPUT_FORMAT_LABELS[format]} placeholder={INPUT_FORMAT_EXAMPLES[format]} value={text} onChange={(e) => setEntryText(astronomicalTimeState, e.target.value)} />
					{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
					{ambiguous && (
						<>
							<Notice>The clocks of {zone} show this reading twice. Choose one.</Notice>
							<div className="grid grid-cols-2 gap-2">
								<Button variant="secondary" onClick={() => chooseFold(astronomicalTimeState, 'earlier', zone)}>
									Earlier
								</Button>
								<Button variant="secondary" onClick={() => chooseFold(astronomicalTimeState, 'later', zone)}>
									Later
								</Button>
							</div>
						</>
					)}
					{occurrence && <Notice>Reading the {occurrence} of the two occurrences.</Notice>}
					{(format === 'julianEpoch' || format === 'besselianEpoch') && <Notice>Epochs are in TT.</Notice>}
					{format === 'unix' && <Notice>Unix time counts UTC days of 86400 s, so it has no timescale and no leap seconds.</Notice>}
				</>
			)}
			{error && <Notice error>{formatSentence(error)}</Notice>}
			<Button variant="secondary" className="self-start" title="Copies the instant the Sky shows into a custom instant" onClick={() => takeSkyTime(astronomicalTimeState)}>
				Use Sky Time
			</Button>
			<PanelActions actions={[{ id: 'setSkyTime', icon: 'sky', badge: 'clock', label: 'Set Sky Time (sends the Sky simulation clock to this instant)', disabled: blocker !== undefined, primary: true, reason: panelActionReason(blocker), onClick: () => applyToSky(astronomicalTimeState) }]} />
		</CollapsibleSection>
	)
}
