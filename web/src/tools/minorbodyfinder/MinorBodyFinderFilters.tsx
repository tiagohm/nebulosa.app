import type { MinorBodyFinderSort } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { profileState, setMinorBodyFinderPreferences } from '../../profile/profile'
import { MINOR_BODY_FINDER_ELEVATION_RANGE, MINOR_BODY_FINDER_RECENT_DAYS, MINOR_BODY_FINDER_VMAG_RANGE } from '../../profile/schema'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Field } from '../../ui/Field'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { Popover } from '../../ui/Popover'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import { FoldedNote } from '../observingplanner/FoldedNote'
import {
	describeMinorBodyCatalogFilters,
	describeMinorBodyFilters,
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

// Filters of the Minor Bodies tool, one form for both lists, grouped by what a search asks: which night, how bright and
// how high; which objects; and how recent. A span of first observation narrows the night to the recent discoveries, and
// with the night left out lists every recent discovery without one. They hold pending values until Search and say so
// while they differ from the list shown; there is no search on every change, since a broad one holds the JPL queue for
// half a minute. Once a list is shown they fold into one line naming its search, at every width, so the list owns the
// screen; Search stays in a footer outside the scroll of the form on a phone.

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
	// Active observing site of the profile, which a search of the night observes from; absent without one, when only the
	// recent discoveries can be listed.
	readonly site?: SiteLocation
}

// Filters of the tool.
export function MinorBodyFinderFilters({ site }: MinorBodyFinderFiltersProps) {
	const state = useSnapshot(minorBodyFinderState)
	const { draft, inputError, loading, catalogLoading, listed, search, catalogSearch } = state
	// Whether the filters are unfolded while a list is shown.
	const [open, setOpen] = useState(false)
	// Whether the list of orbit classes is open.
	const [classesOpen, setClassesOpen] = useState(false)
	const pending = minorBodyDraftPending(state)
	const lens = draftLens(draft)
	const shown = listed === 'night' ? search && describeMinorBodyFilters(search.filters) : catalogSearch && describeMinorBodyCatalogFilters(catalogSearch)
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

	if (shown && !open && !inputError) {
		return (
			<div className="flex flex-none items-center gap-2 border-b border-line-100 bg-base-100 px-4 py-2">
				<p className="m-0 min-w-0 flex-1 truncate text-sm leading-5 text-ink-100" title={`Filters of the list shown: ${shown}`}>
					{shown}
				</p>
				<Button variant="secondary" onClick={() => setOpen(true)}>
					{pending ? 'Filters (edited)' : 'Filters'}
				</Button>
			</div>
		)
	}

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				void runMinorBodySearch(site)
				// Filters that could be read started a search by now; the list it reads owns the screen meanwhile.
				if (!minorBodyFinderState.inputError) setOpen(false)
			}}
			className="flex max-h-[60%] flex-none flex-col border-b border-line-100 bg-base-100 lg:max-h-none"
		>
			<div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-4 pt-3 pb-2 lg:overflow-visible">
				<div className="flex flex-wrap items-end gap-x-8 gap-y-3">
					{lens === 'night' && (
						<div className="flex min-w-0 flex-wrap items-end gap-2">
							<TextInput
								label={`Evening · ${formatEvening(draft.eveningDate)}`}
								title="Civil date of the evening of the night, in the zone of the observing site"
								type="date"
								clearable={false}
								className="w-40 min-w-0"
								value={draft.eveningDate}
								onChange={(e) => (minorBodyFinderState.draft.eveningDate = e.target.value)}
							/>
							<NumberInput label="Faintest V" className="w-44 min-w-0" suffix="mag" min={MINOR_BODY_FINDER_VMAG_RANGE[0]} max={MINOR_BODY_FINDER_VMAG_RANGE[1]} step={0.5} value={draft.vmagMax} onChange={(value) => (minorBodyFinderState.draft.vmagMax = value)} />
							<span title={ELEVATION_HELP}>
								<NumberInput label="Lowest elevation" className="w-40 min-w-0" suffix="°" min={MINOR_BODY_FINDER_ELEVATION_RANGE[0]} max={MINOR_BODY_FINDER_ELEVATION_RANGE[1]} step={5} value={draft.elevationMin} onChange={(value) => (minorBodyFinderState.draft.elevationMin = value)} />
							</span>
							<span title="Shortest time above the lowest elevation while dark">
								<NumberInput label="Dark time at least" className="w-44 min-w-0" suffix="min" min={0} step={10} value={draft.minutesMin} onChange={(value) => (minorBodyFinderState.draft.minutesMin = value)} />
							</span>
						</div>
					)}
					<div className="flex min-w-0 flex-wrap items-end gap-2">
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
						<Field label="Orbit classes" className="w-48 max-w-full min-w-0">
							<Popover icon="sliders" label="Orbit classes" text={classes} open={classesOpen} onOpenChange={setClassesOpen} className="w-full">
								<div className="flex max-h-96 flex-col gap-3 overflow-y-auto p-1">
									{ORBIT_CLASS_GROUPS.map((group) => (
										<div key={group.label} className="flex flex-col gap-1.5">
											<Checkbox label={group.label} className="font-medium text-ink-100" checked={group.classes.every((code) => draft.classes.includes(code))} onChange={(checked) => toggleClasses(group.classes, checked)} />
											<div className="grid grid-cols-1 gap-x-4 gap-y-1.5 pl-6 sm:grid-cols-2">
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
								</div>
							</Popover>
						</Field>
					</div>
					<div className="flex min-w-0 flex-wrap items-end gap-x-4 gap-y-2">
						<Select label="First observed" title={RECENT_HELP} className="w-44 max-w-full flex-none" options={RECENT_OPTIONS} value={recent} format={(value) => (value === 'off' ? 'Any time' : `Last ${value} days`)} onChange={setRecent} />
						{draft.firstObservedWithinDays !== undefined && (
							<span className="flex h-9.5 items-center">
								<Checkbox
									label="Only observable on the evening"
									title={site ? 'Off, every recent discovery is listed without a night, wherever it is on the sky.' : 'Set an observing site to list those observable on an evening.'}
									disabled={!site}
									checked={!!site && draft.observableOnly}
									onChange={(checked) => (minorBodyFinderState.draft.observableOnly = checked)}
								/>
							</span>
						)}
						{lens === 'night' && <Select label="Order" className="w-56 max-w-full flex-none" options={sorts} value={draft.sort} format={(value) => SORT_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.sort = value)} />}
					</div>
				</div>
				{draft.firstObservedWithinDays !== undefined && <FoldedNote summary="First observed is not the discovery date.">{RECENT_HELP}</FoldedNote>}
				{lens === 'night' && draft.kind !== 'c' && draft.vmagMax >= 16 && draft.firstObservedWithinDays === undefined && draft.group === 'all' && draft.classes.length === 0 && <Notice>{SLOW_HELP}</Notice>}
				{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
			</div>
			<div className="flex flex-none flex-wrap items-center justify-end gap-2 border-t border-line-100 px-4 py-2 lg:border-t-0 lg:pt-1 lg:pb-3">
				{pending && <span className="mr-auto text-xs text-ink-300">Edited, not searched</span>}
				{shown && (
					<Button variant="secondary" title="Folds the filters; the list keeps those it was searched with." onClick={() => setOpen(false)}>
						Hide
					</Button>
				)}
				<Button type="submit" disabled={lens === 'night' ? loading : catalogLoading} title={lens === 'night' ? SLOW_HELP : 'Lists the recent discoveries from SBDB, without a night.'}>
					Search
				</Button>
			</div>
		</form>
	)
}
