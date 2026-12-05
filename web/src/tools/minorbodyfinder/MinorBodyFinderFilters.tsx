import type { MinorBodyFinderSort } from 'api'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { profileState, setMinorBodyFinderPreferences } from '../../profile/profile'
import { MINOR_BODY_FINDER_ELEVATION_RANGE, MINOR_BODY_FINDER_RECENT_DAYS, MINOR_BODY_FINDER_VMAG_RANGE } from '../../profile/schema'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { FoldedNote } from '../observingplanner/FoldedNote'
import {
	draftLens,
	draftPreferences,
	formatEvening,
	GROUP_LABELS,
	GROUP_OPTIONS,
	KIND_LABELS,
	KIND_OPTIONS,
	MINOR_BODY_FINDER_SORTS,
	minorBodyDraftPending,
	minorBodyFinderState,
	NUMBERED_LABELS,
	NUMBERED_OPTIONS,
	ORBIT_CLASS_GROUPS,
	ORBIT_CLASS_LABELS,
	searchMinorBodyCatalog,
	searchMinorBodyFinder,
	SORT_LABELS,
} from './minorbodyfinder'

// Filters of the Minor Bodies tool, one form for both lists in the contextual panel, grouped in sections by what a search
// asks: which night, how bright and how high; which objects and orbit classes; and how recent. A span of first
// observation narrows the night to the recent discoveries, and with the night left out lists every recent discovery
// without one. They hold pending values until Search, which the panel's header holds, and say so while they differ from
// the list shown; there is no search on every change, since a broad one holds the JPL queue for half a minute.

// Options of "First observed", off first.
const RECENT_OPTIONS = ['off', ...MINOR_BODY_FINDER_RECENT_DAYS.map(String)] as const

// What "first observed" means, which is not the discovery date.
const RECENT_HELP = 'It is the first observation used in the orbit. A discovery later linked to earlier images (precoveries) has an older first observation, so it is not listed as recent.'

// Why a broad search is slow.
const SLOW_HELP = 'A search over every object down to a faint magnitude can take about 30 s at JPL, and delays the other JPL requests of the server meanwhile.'

// What the elevation limit is.
const ELEVATION_HELP = 'Rise and set are the crossings of this elevation, not of the horizon.'

// Searches the filters being edited: the night from the site, or the recent discoveries without a night when the draft
// leaves the night out. The profile remembers the filters of a search that ran. Returns whether it ran.
export async function runMinorBodySearch(site: SiteLocation | undefined) {
	const state = minorBodyFinderState
	const preferences = draftPreferences(state.draft)
	let ran: boolean

	if (draftLens(state.draft) === 'recent') ran = await searchMinorBodyCatalog(state)
	else if (site) ran = await searchMinorBodyFinder(state, site)
	else {
		state.inputError = 'Set an observing site to list the bodies observable on an evening.'
		ran = false
	}

	if (ran) setMinorBodyFinderPreferences(profileState, preferences)
	return ran
}

interface MinorBodyFinderFiltersProps {
	// Identifier of the form, which the Search button of the panel's header submits.
	readonly formId: string
	// Active observing site of the profile, which a search of the night observes from; absent without one, when only the
	// recent discoveries can be listed.
	readonly site?: SiteLocation
	// Called once a search the filters could be read for started, so the list it reads can own the screen.
	readonly onSearched: () => void
}

// Filters of the tool, the sections of the panel.
export function MinorBodyFinderFilters({ formId, site, onSearched }: MinorBodyFinderFiltersProps) {
	const state = useSnapshot(minorBodyFinderState)
	const { draft, inputError } = state
	const pending = minorBodyDraftPending(state)
	const lens = draftLens(draft)
	const sorts: readonly MinorBodyFinderSort[] = draft.firstObservedWithinDays === undefined ? MINOR_BODY_FINDER_SORTS : [...MINOR_BODY_FINDER_SORTS, 'firstObserved']
	const recent = draft.firstObservedWithinDays === undefined ? 'off' : `${draft.firstObservedWithinDays}`
	const classes = draft.classes.length > 0 ? draft.classes.map((e) => ORBIT_CLASS_LABELS[e]).join(', ') : 'Every class'

	// Sets "First observed"; turning it off returns to the night and leaves the order by first observation.
	function setRecent(value: (typeof RECENT_OPTIONS)[number]) {
		const edited = minorBodyFinderState.draft
		edited.firstObservedWithinDays = value === 'off' ? undefined : +value

		if (value === 'off') {
			edited.observableOnly = true
			if (edited.sort === 'firstObserved') edited.sort = 'vmag'
		}
	}

	// Adds or removes orbit classes.
	function toggleClasses(codes: readonly (typeof draft.classes)[number][], checked: boolean) {
		const edited = minorBodyFinderState.draft.classes

		for (const code of codes) {
			const index = edited.indexOf(code)
			if (checked && index < 0) edited.push(code)
			else if (!checked && index >= 0) edited.splice(index, 1)
		}
	}

	return (
		<form
			id={formId}
			onSubmit={(event) => {
				event.preventDefault()
				void runMinorBodySearch(site)
				// Filters that could be read started a search by now; the list it reads owns the screen meanwhile.
				if (!minorBodyFinderState.inputError) onSearched()
			}}
		>
			{(inputError || pending) && (
				<div className="flex flex-col gap-2 border-b border-line-100 px-4 py-3">
					{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
					{pending && !inputError && <Notice>Edited, not searched: the list shows the previous filters.</Notice>}
				</div>
			)}
			{lens === 'night' && (
				<CollapsibleSection id="minorBodyFinder.night" title="Night" summary={formatEvening(draft.eveningDate)}>
					<TextInput label={`Evening · ${formatEvening(draft.eveningDate)}`} title="Civil date of the evening of the night, in the zone of the observing site" type="date" clearable={false} value={draft.eveningDate} onChange={(e) => (minorBodyFinderState.draft.eveningDate = e.target.value)} />
					<NumberInput label="Faintest V" suffix="mag" min={MINOR_BODY_FINDER_VMAG_RANGE[0]} max={MINOR_BODY_FINDER_VMAG_RANGE[1]} step={0.5} value={draft.vmagMax} onChange={(value) => (minorBodyFinderState.draft.vmagMax = value)} />
					<div title={ELEVATION_HELP}>
						<NumberInput label="Lowest elevation" suffix="°" min={MINOR_BODY_FINDER_ELEVATION_RANGE[0]} max={MINOR_BODY_FINDER_ELEVATION_RANGE[1]} step={5} value={draft.elevationMin} onChange={(value) => (minorBodyFinderState.draft.elevationMin = value)} />
					</div>
					<div title="Shortest time above the lowest elevation while dark">
						<NumberInput label="Dark time at least" suffix="min" min={0} step={10} value={draft.minutesMin} onChange={(value) => (minorBodyFinderState.draft.minutesMin = value)} />
					</div>
					<Select label="Order" options={sorts} value={draft.sort} format={(value) => SORT_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.sort = value)} />
					{draft.kind !== 'c' && draft.vmagMax >= 16 && draft.firstObservedWithinDays === undefined && draft.group === 'all' && draft.classes.length === 0 && <Notice>{SLOW_HELP}</Notice>}
				</CollapsibleSection>
			)}
			<CollapsibleSection id="minorBodyFinder.objects" title="Objects" summary={[KIND_LABELS[draft.kind], GROUP_LABELS[draft.group], NUMBERED_LABELS[draft.numbered]].join(' · ')}>
				<SegmentedControl
					label="Objects"
					options={KIND_OPTIONS}
					value={draft.kind}
					format={(value) => KIND_LABELS[value]}
					disabledReason={(value) => (value === 'c' && draft.group === 'pha' ? 'Potentially hazardous objects are asteroids.' : undefined)}
					onChange={(value) => (minorBodyFinderState.draft.kind = value)}
				/>
				<SegmentedControl
					label="Group"
					options={GROUP_OPTIONS}
					value={draft.group}
					format={(value) => GROUP_LABELS[value]}
					disabledReason={(value) => (value === 'pha' && draft.kind === 'c' ? 'Potentially hazardous objects are asteroids.' : undefined)}
					onChange={(value) => (minorBodyFinderState.draft.group = value)}
				/>
				<SegmentedControl label="Numbered" options={NUMBERED_OPTIONS} value={draft.numbered} format={(value) => NUMBERED_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.numbered = value)} />
			</CollapsibleSection>
			<CollapsibleSection id="minorBodyFinder.classes" title="Orbit Classes" summary={classes} defaultOpen={false}>
				{ORBIT_CLASS_GROUPS.map((group) => (
					<div key={group.label} className="flex flex-col gap-1.5">
						<Checkbox label={group.label} className="font-medium text-ink-100" checked={group.classes.every((code) => draft.classes.includes(code))} onChange={(checked) => toggleClasses(group.classes, checked)} />
						<div className="flex flex-col gap-1.5 pl-6">
							{group.classes.map((code) => (
								<Checkbox key={code} label={`${ORBIT_CLASS_LABELS[code]} (${code})`} checked={draft.classes.includes(code)} onChange={(checked) => toggleClasses([code], checked)} />
							))}
						</div>
					</div>
				))}
				{draft.classes.length > 0 && (
					<Button variant="secondary" className="self-start" onClick={() => minorBodyFinderState.draft.classes.splice(0)}>
						Every Class
					</Button>
				)}
			</CollapsibleSection>
			<CollapsibleSection id="minorBodyFinder.recent" title="Recent Discoveries" summary={recent === 'off' ? 'Any time' : `Last ${recent} days`}>
				<Select label="First observed" title={RECENT_HELP} options={RECENT_OPTIONS} value={recent} format={(value) => (value === 'off' ? 'Any time' : `Last ${value} days`)} onChange={setRecent} />
				{draft.firstObservedWithinDays !== undefined && (
					<>
						<Checkbox
							label="Only observable on the evening"
							title={site ? 'Off, every recent discovery is listed without a night, wherever it is on the sky.' : 'Set an observing site to list those observable on an evening.'}
							disabled={!site}
							checked={!!site && draft.observableOnly}
							onChange={(checked) => (minorBodyFinderState.draft.observableOnly = checked)}
						/>
						<FoldedNote summary="First observed is not the discovery date.">{RECENT_HELP}</FoldedNote>
					</>
				)}
			</CollapsibleSection>
		</form>
	)
}

// Search button of the panel's header, which submits the filters of the form formId.
export function MinorBodySearchButton({ formId }: { readonly formId: string }) {
	const { draft, loading, catalogLoading } = useSnapshot(minorBodyFinderState)
	const lens = draftLens(draft)

	return (
		<Button type="submit" form={formId} disabled={lens === 'night' ? loading : catalogLoading} title={lens === 'night' ? SLOW_HELP : 'Lists the recent discoveries from SBDB, without a night.'}>
			Search
		</Button>
	)
}
