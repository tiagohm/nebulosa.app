import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import { profileState, setCloseApproachPreferences } from '../../profile/profile'
import { CLOSE_APPROACH_BODIES, CLOSE_APPROACH_DISTANCE_UNITS } from '../../profile/schema'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { BODY_NAMES, CLOSE_APPROACH_PERIODS, closeApproachDraftPending, closeApproachesState, distanceStep, MAXIMUM_WINDOW_DAYS, OBJECT_KIND_LABELS, OBJECT_KINDS, PERIOD_LABELS, searchCloseApproaches, setCloseApproachDate, setCloseApproachPeriod } from './closeapproaches'

// Filters of the Close Approaches tool in the contextual panel, in sections by what a search asks: where and when, how
// close, and which objects. They hold pending values until Search, which the panel's header holds, and say so while
// they differ from the page shown.

// Explains the NEO filter, which is easy to read as a classification.
const NEO_ONLY_HELP = 'Only near-Earth objects. Off, every object is listed, comets included: it does not select the objects that are not NEOs.'

// Explains the PHA filter, which is a screening criterion.
const PHA_ONLY_HELP = 'Only potentially hazardous asteroids, a screening of orbit and size, not a prediction of any impact.'

// Explains the time scale of the days.
const TDB_HELP = `Days of the JPL Barycentric Dynamical Time (TDB), about a minute ahead of UTC, as the source filters them. At most ${MAXIMUM_WINDOW_DAYS} days.`

// Searches the filters being edited; the profile remembers the target and distance of a search that ran. Returns whether
// the search ran.
async function search() {
	await searchCloseApproaches(closeApproachesState)
	if (closeApproachesState.inputError) return false
	const { body, distanceMax, distanceUnit } = closeApproachesState.draft
	setCloseApproachPreferences(profileState, { body, distanceMax, distanceUnit })
	return true
}

interface CloseApproachFiltersProps {
	// Identifier of the form, which the Search button of the panel's header submits.
	readonly formId: string
	// Called once a search ran, so the page it reads can own the screen.
	readonly onSearched: () => void
}

// Filters of the tool, the sections of the panel.
export function CloseApproachFilters({ formId, onSearched }: CloseApproachFiltersProps) {
	const state = useSnapshot(closeApproachesState)
	const { draft, inputError } = state
	const { period, dateMin, dateMax, body, distanceMax, distanceUnit, kind, neoOnly, phaOnly, hMin, hMax } = draft
	const pending = closeApproachDraftPending(state)
	const unit = distanceUnit === 'au' ? 'AU' : distanceUnit

	return (
		<form
			id={formId}
			onSubmit={(event) => {
				event.preventDefault()
				void search().then((ran) => ran && onSearched())
			}}
		>
			{(inputError || pending) && (
				<div className="flex flex-col gap-2 border-b border-line-100 px-4 py-3">
					{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
					{pending && !inputError && <Notice>Edited, not searched: the page shows the previous filters.</Notice>}
				</div>
			)}
			<CollapsibleSection id="closeApproaches.when" title="Target and Period" summary={`${BODY_NAMES[body]} · ${PERIOD_LABELS[period]}`}>
				<Select label="Target" options={CLOSE_APPROACH_BODIES} value={body} format={(value) => BODY_NAMES[value]} onChange={(value) => (closeApproachesState.draft.body = value)} />
				<Select label="Period" options={CLOSE_APPROACH_PERIODS} value={period} format={(value) => PERIOD_LABELS[value]} onChange={(value) => setCloseApproachPeriod(closeApproachesState, value)} />
				<TextInput label="First day (TDB)" title={TDB_HELP} type="date" value={dateMin} onChange={(e) => setCloseApproachDate(closeApproachesState, 'dateMin', e.target.value)} />
				<TextInput label="Last day (TDB)" title={TDB_HELP} type="date" value={dateMax} onChange={(e) => setCloseApproachDate(closeApproachesState, 'dateMax', e.target.value)} />
			</CollapsibleSection>
			<CollapsibleSection id="closeApproaches.distance" title="Distance" summary={`≤ ${distanceMax} ${unit}`}>
				<NumberInput label="Largest distance" suffix={unit} min={0} step={distanceStep(distanceUnit)} value={distanceMax} onChange={(value) => (closeApproachesState.draft.distanceMax = value)} />
				<SegmentedControl label="Unit" options={CLOSE_APPROACH_DISTANCE_UNITS} value={distanceUnit} format={(value) => (value === 'au' ? 'AU' : value)} onChange={(value) => (closeApproachesState.draft.distanceUnit = value)} />
			</CollapsibleSection>
			<CollapsibleSection id="closeApproaches.objects" title="Objects" summary={[OBJECT_KIND_LABELS[kind], neoOnly && 'NEOs', phaOnly && 'PHAs'].filter(Boolean).join(' · ')}>
				<SegmentedControl label="Objects" options={OBJECT_KINDS} value={kind} format={(value) => OBJECT_KIND_LABELS[value]} onChange={(value) => (closeApproachesState.draft.kind = value)} />
				<div className="grid grid-cols-2 gap-2">
					<TextInput label="H from" title="Smallest absolute magnitude H, empty for no limit" inputMode="decimal" className="min-w-0" value={hMin} onChange={(e) => (closeApproachesState.draft.hMin = e.target.value)} />
					<TextInput label="H to" title="Largest absolute magnitude H, empty for no limit" inputMode="decimal" className="min-w-0" value={hMax} onChange={(e) => (closeApproachesState.draft.hMax = e.target.value)} />
				</div>
				<Checkbox label="NEOs only" title={NEO_ONLY_HELP} checked={neoOnly} onChange={(value) => (closeApproachesState.draft.neoOnly = value)} />
				<Checkbox label="PHAs only" title={PHA_ONLY_HELP} checked={phaOnly} onChange={(value) => (closeApproachesState.draft.phaOnly = value)} />
				{neoOnly && <Notice>{NEO_ONLY_HELP}</Notice>}
				{phaOnly && <Notice>{PHA_ONLY_HELP}</Notice>}
			</CollapsibleSection>
		</form>
	)
}

// Search button of the panel's header, which submits the filters of the form formId.
export function CloseApproachSearchButton({ formId }: { readonly formId: string }) {
	return (
		<Button type="submit" form={formId}>
			Search
		</Button>
	)
}
