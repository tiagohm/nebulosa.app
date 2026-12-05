import type { MinorBodyFinderSort } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../../format'
import type { SiteLocation } from '../../location/site'
import { profileState, setMinorBodyFinderPreferences } from '../../profile/profile'
import { MINOR_BODY_FINDER_ELEVATION_RANGE, MINOR_BODY_FINDER_RECENT_DAYS, MINOR_BODY_FINDER_VMAG_RANGE } from '../../profile/schema'
import { useMediaQuery, WIDE_SCREEN } from '../../shell/useMediaQuery'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { Popover } from '../../ui/Popover'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { TextInput } from '../../ui/TextInput'
import {
	describeMinorBodyFilters,
	draftPreferences,
	GROUP_LABELS,
	GROUP_OPTIONS,
	KIND_LABELS,
	KIND_OPTIONS,
	loadMinorBodyFinder,
	MINOR_BODY_FINDER_SORTS,
	minorBodyDraftPending,
	minorBodyFinderState,
	NUMBERED_LABELS,
	NUMBERED_OPTIONS,
	ORBIT_CLASS_LABELS,
	ORBIT_CLASSES,
	searchMinorBodyFinder,
	SORT_LABELS,
} from './minorbodyfinder'

// Filters of the Minor Bodies tool, grouped by what a search asks: which night, how bright and how high, and which
// objects. They hold pending values until Search and say so while they differ from the list shown; there is no search on
// every change, since a broad one holds the JPL queue for half a minute. Refresh asks JPL again for the list shown. Below
// the wide breakpoint they fold into one line naming the search shown.

// Options of "First observed in the last", off first.
const RECENT_OPTIONS = ['off', ...MINOR_BODY_FINDER_RECENT_DAYS.map(String)] as const

// What "first observed" means, which is not the discovery date.
const RECENT_HELP = 'The first observation used in the orbit. A discovery later linked to earlier images (precoveries) has an older first observation, so it is not listed as recent.'

// Why a broad search is slow.
const SLOW_HELP = 'A search over every object down to a faint magnitude can take about 30 s at JPL, and delays the other JPL requests of the server meanwhile.'

// What the elevation limit is.
const ELEVATION_HELP = 'Rise and set are the crossings of this elevation, not of the horizon.'

interface MinorBodyFinderFiltersProps {
	// Active observing site of the profile, which a search observes from.
	readonly site: SiteLocation
}

// Filters of the tool.
export function MinorBodyFinderFilters({ site }: MinorBodyFinderFiltersProps) {
	const state = useSnapshot(minorBodyFinderState)
	const { draft, inputError, loading, search } = state
	const wide = useMediaQuery(WIDE_SCREEN)
	// Whether the filters are unfolded below the wide breakpoint.
	const [open, setOpen] = useState(false)
	// Whether the list of orbit classes is open.
	const [classesOpen, setClassesOpen] = useState(false)
	const pending = minorBodyDraftPending(state)
	const sorts: readonly MinorBodyFinderSort[] = draft.firstObservedWithinDays === undefined ? MINOR_BODY_FINDER_SORTS : [...MINOR_BODY_FINDER_SORTS, 'firstObserved']
	const recent = draft.firstObservedWithinDays === undefined ? 'off' : `${draft.firstObservedWithinDays}`

	// Searches the filters being edited; the profile remembers the filters of a search that ran.
	async function run() {
		const filters = draftPreferences(minorBodyFinderState.draft)
		const ran = await searchMinorBodyFinder(minorBodyFinderState, site)
		if (!ran) return false
		setMinorBodyFinderPreferences(profileState, filters)
		return true
	}

	// Sets "First observed in the last"; turning it off leaves the order by first observation.
	function setRecent(value: (typeof RECENT_OPTIONS)[number]) {
		minorBodyFinderState.draft.firstObservedWithinDays = value === 'off' ? undefined : +value
		if (value === 'off' && minorBodyFinderState.draft.sort === 'firstObserved') minorBodyFinderState.draft.sort = 'vmag'
	}

	// Adds or removes an orbit class.
	function toggleClass(code: (typeof ORBIT_CLASSES)[number], checked: boolean) {
		const classes = minorBodyFinderState.draft.classes
		const index = classes.indexOf(code)
		if (checked && index < 0) classes.push(code)
		else if (!checked && index >= 0) classes.splice(index, 1)
	}

	if (!wide && !open && search && !inputError) {
		return (
			<div className="flex flex-none items-center gap-2 border-b border-line-100 bg-base-100 px-4 py-2">
				<p className="m-0 min-w-0 flex-1 text-sm leading-5 text-ink-100" title="Filters of the list shown">
					{describeMinorBodyFilters(search.filters)}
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
				void run().then((ran) => ran && setOpen(false))
			}}
			className="flex max-h-[60%] flex-none flex-col gap-2 overflow-y-auto border-b border-line-100 bg-base-100 px-4 py-3 lg:max-h-none lg:overflow-visible"
		>
			<div className="flex flex-wrap items-end gap-x-5 gap-y-2">
				<div className="flex min-w-0 flex-wrap items-end gap-2">
					<TextInput label="Evening" title="Civil date of the evening of the night, in the zone of the observing site" type="date" clearable={false} className="w-40" value={draft.eveningDate} onChange={(e) => (minorBodyFinderState.draft.eveningDate = e.target.value)} />
					<NumberInput label="Faintest V" className="w-32" min={MINOR_BODY_FINDER_VMAG_RANGE[0]} max={MINOR_BODY_FINDER_VMAG_RANGE[1]} step={0.5} value={draft.vmagMax} onChange={(value) => (minorBodyFinderState.draft.vmagMax = value)} />
					<span title={ELEVATION_HELP}>
						<NumberInput label="Lowest elevation" className="w-36" suffix="°" min={MINOR_BODY_FINDER_ELEVATION_RANGE[0]} max={MINOR_BODY_FINDER_ELEVATION_RANGE[1]} step={5} value={draft.elevationMin} onChange={(value) => (minorBodyFinderState.draft.elevationMin = value)} />
					</span>
					<NumberInput label="Observable for at least" className="w-44" suffix="min" min={0} step={10} value={draft.minutesMin} onChange={(value) => (minorBodyFinderState.draft.minutesMin = value)} />
				</div>
				<div className="flex min-w-0 flex-wrap items-end gap-2">
					<SegmentedControl label="Objects" options={KIND_OPTIONS} value={draft.kind} format={(value) => KIND_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.kind = value)} />
					<SegmentedControl label="Group" options={GROUP_OPTIONS} value={draft.group} format={(value) => GROUP_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.group = value)} />
					<SegmentedControl label="Numbered" options={NUMBERED_OPTIONS} value={draft.numbered} format={(value) => NUMBERED_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.numbered = value)} />
					<span className="flex h-9.5 items-center gap-1.5 text-sm text-ink-200">
						<Popover icon="sliders" label="Orbit classes" open={classesOpen} onOpenChange={setClassesOpen}>
							<div className="flex max-h-80 flex-col gap-1.5 overflow-y-auto p-1">
								{ORBIT_CLASSES.map((code) => (
									<Checkbox key={code} label={`${ORBIT_CLASS_LABELS[code]} (${code})`} checked={draft.classes.includes(code)} onChange={(checked) => toggleClass(code, checked)} />
								))}
								{draft.classes.length > 0 && (
									<Button variant="secondary" className="self-start" onClick={() => minorBodyFinderState.draft.classes.splice(0)}>
										Every class
									</Button>
								)}
							</div>
						</Popover>
						<span className="max-w-48 truncate" title={draft.classes.map((e) => ORBIT_CLASS_LABELS[e]).join(', ') || 'Every orbit class'}>
							{draft.classes.length > 0 ? draft.classes.join(', ') : 'Every class'}
						</span>
					</span>
				</div>
				<div className="flex min-w-0 flex-wrap items-end gap-2">
					<Select label="First observed in the last" title={RECENT_HELP} className="w-48" options={RECENT_OPTIONS} value={recent} format={(value) => (value === 'off' ? 'Any time' : `${value} days`)} onChange={setRecent} />
					<Select label="Order" className="w-56" options={sorts} value={draft.sort} format={(value) => SORT_LABELS[value]} onChange={(value) => (minorBodyFinderState.draft.sort = value)} />
				</div>
				<div className="ml-auto flex items-center gap-2">
					{pending && <span className="text-xs text-ink-300">Edited, not searched</span>}
					{!wide && search && (
						<Button variant="secondary" onClick={() => setOpen(false)}>
							Hide
						</Button>
					)}
					<Button variant="secondary" disabled={!search || loading} title={loading ? 'Reading the list from JPL.' : !search ? 'Nothing to refresh yet.' : 'Reads the list shown from JPL again.'} onClick={() => void loadMinorBodyFinder(minorBodyFinderState, true)}>
						Refresh
					</Button>
					<Button type="submit" disabled={loading} title={SLOW_HELP}>
						Search
					</Button>
				</div>
			</div>
			{draft.firstObservedWithinDays !== undefined && <Notice>{RECENT_HELP}</Notice>}
			{draft.kind !== 'c' && draft.vmagMax >= 16 && draft.firstObservedWithinDays === undefined && draft.group === 'all' && draft.classes.length === 0 && <Notice>{SLOW_HELP}</Notice>}
			{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
		</form>
	)
}
