import type { MinorBodyFinderClock, MinorBodyFinderEnrichment, MinorBodyFinderNight, MinorBodyFinderRow, SpiceKernelSummary } from 'api'
import { cn } from 'cn'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatCount, formatDateTime, formatDegrees, formatFixed, formatLocalTime, formatSentence, MISSING } from '../../format'
import { locationKey, type SiteLocation } from '../../location/site'
import { navigate, routeState } from '../../shell/route'
import { EmptyState } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Icon } from '../../ui/Icon'
import { Modal, ModalActions } from '../../ui/Modal'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { Cell, Row, Table, type TableColumn } from '../../ui/Table'
import { useNow } from '../../useNow'
import { FoldedNote } from '../observingplanner/FoldedNote'
import { MAX_BATCH_OBJECTS, spiceKernelsState } from '../spicekernels/spicekernels'
import {
	bodyKernels,
	formatMinutes,
	formatPredictedMagnitude,
	keepCurrentMinorBodyList,
	kernelNightStatus,
	kernelOutdated,
	loadMinorBodyFinder,
	MAGNITUDE_KIND_NOTES,
	MINOR_BODY_FINDER_PAGE_SIZE,
	minorBodyFailureNotice,
	minorBodyFinderState,
	observingSpan,
	ORBIT_CLASS_LABELS,
	pageMinorBodyFinder,
	poorOrbitFacts,
	POORLY_DETERMINED_KERNEL_NOTE,
	prepareMinorBodyKernels,
	rowEnrichment,
	selectMinorBodyRow,
	SORT_LABELS,
	toggleMinorBodyChecked,
} from './minorbodyfinder'

// Table of the asteroids and comets of Discover: one row per body JPL predicts observable during the night, in JPL's order, paged by the
// server. What SBDB says of a row (its class, first observation, and orbit quality) fills in once its page is enriched,
// and says so meanwhile. Rise and set are the crossings of the elevation limit of the search; a time while it is not dark
// is dimmed and marked "tw". A new search keeps the rows, dimmed, until its answer replaces them, and can be abandoned.
// Select for Kernels shows a box on each row whose SPK-ID is known; Prepare Kernels submits one job to the SPICE Kernel
// Library after a confirmation. A failure keeps the rows shown under a notice naming it.

// What the columns are, for the operator who cannot hover a header.
const COLUMN_HELP =
	'V mag is the predicted magnitude: V for an asteroid, T (total, coma included) or N (nuclear) for a comet. Above is when the object is above the elevation limit of the search while dark, in the display zone; a dimmed time marked tw falls in twilight or day. Dark time is the time it stays above that limit while dark. Elong. is the angle from the Sun, Moon the angle from the Moon, Distance the distance from the site. First observed is the first observation used in the orbit, and Arc the span of the observations; the warning mark beside a name flags a poorly determined orbit. Kernel says whether a kernel of the SPICE Kernel Library covers the night.'

// Shows a time of the night in a zone, dimmed and marked "tw" when it is not dark; `fallback` names a missing crossing.
function NightTime({ clock, timeZone, fallback }: { readonly clock?: MinorBodyFinderClock; readonly timeZone: string; readonly fallback: string }) {
	if (!clock) return <span className="text-ink-300">{fallback}</span>
	const text = formatLocalTime(clock.time, timeZone, clock.time, false)
	return clock.dark ? (
		<span>{text}</span>
	) : (
		<span className="text-ink-300" title="Not dark: twilight or day">
			{text} tw
		</span>
	)
}

// Words of a kernel of the body for the night.
function kernelText(kernels: readonly SpiceKernelSummary[], night: MinorBodyFinderNight, enrichment: MinorBodyFinderEnrichment | undefined) {
	const status = kernelNightStatus(kernels, observingSpan(night))
	if (status === 'none') return undefined
	const outdated = kernels[0] && kernelOutdated(kernels[0], enrichment)
	return { text: status === 'covers' ? (outdated ? 'Outdated' : 'Covers') : 'Other dates', tone: status === 'covers' && !outdated ? 'text-success' : 'text-warning' }
}

// Words of a poorly determined orbit, for the mark beside the name.
export function poorOrbitTitle(enrichment: Pick<MinorBodyFinderEnrichment, 'dataArcDays' | 'conditionCode'>) {
	return `Poorly determined: ${poorOrbitFacts(enrichment).toLowerCase()}. Check its uncertainty before imaging.`
}

interface BodyRowProps {
	readonly row: MinorBodyFinderRow
	readonly night: MinorBodyFinderNight
	readonly timeZone: string
}

// Row of one body.
function BodyRow({ row, night, timeZone }: BodyRowProps) {
	const state = useSnapshot(minorBodyFinderState)
	const library = useSnapshot(spiceKernelsState)
	const enrichment = rowEnrichment(state, row)
	const kernel = enrichment && kernelText(bodyKernels(library.snapshot?.kernels, enrichment.spkId), night, enrichment)
	const checked = state.checked.includes(row.designation)
	const full = !checked && state.checked.length >= MAX_BATCH_OBJECTS
	const unknown = state.enriching ? '…' : MISSING
	const badges = enrichment ? [enrichment.kind === 'comet' ? 'Comet' : undefined, enrichment.orbitClass, enrichment.neo ? 'NEO' : undefined, enrichment.pha ? 'PHA' : undefined].filter(Boolean).join(' · ') : unknown

	return (
		<Row selected={state.selected?.id === row.id} onSelect={() => void selectMinorBodyRow(minorBodyFinderState, row)}>
			{state.selectingKernels && (
				<Cell className="py-1">
					<span className="inline-flex" onClick={(event) => event.stopPropagation()}>
						<Checkbox
							label={`Prepare the kernel of ${row.fullName}`}
							hideLabel
							checked={checked}
							disabled={!enrichment || full}
							title={!enrichment ? 'Its SPK-ID is not known yet' : full ? `At most ${MAX_BATCH_OBJECTS} objects at once` : 'Prepare its kernel with the others checked'}
							onChange={() => toggleMinorBodyChecked(minorBodyFinderState, row.designation)}
						/>
					</span>
				</Cell>
			)}
			<Cell className="max-w-64 min-w-36 whitespace-nowrap text-ink-100" title={row.fullName}>
				<span className="flex items-center gap-1.5">
					<span className="min-w-0 truncate">{row.fullName}</span>
					{enrichment?.poorlyDetermined && (
						<span className="flex flex-none text-warning" title={poorOrbitTitle(enrichment)}>
							<Icon name="warning" className="size-3.5" />
						</span>
					)}
				</span>
			</Cell>
			<Cell className="whitespace-nowrap max-md:hidden" title={enrichment?.orbitClass && ORBIT_CLASS_LABELS[enrichment.orbitClass as keyof typeof ORBIT_CLASS_LABELS]}>
				{badges}
			</Cell>
			<Cell numeric className="whitespace-nowrap text-ink-100" title={MAGNITUDE_KIND_NOTES[row.magnitudeKind]}>
				{formatPredictedMagnitude(row.magnitude, row.magnitudeKind) ?? MISSING}
			</Cell>
			<Cell className="whitespace-nowrap">
				<NightTime clock={row.rise} timeZone={timeZone} fallback="dusk" /> – <NightTime clock={row.set} timeZone={timeZone} fallback="dawn" />
			</Cell>
			<Cell className="whitespace-nowrap max-sm:hidden">
				<NightTime clock={row.transit} timeZone={timeZone} fallback={MISSING} />
			</Cell>
			<Cell numeric className="whitespace-nowrap max-sm:hidden">
				{formatMinutes(row.maxObservableMinutes)}
			</Cell>
			<Cell numeric className="whitespace-nowrap max-lg:hidden">
				{formatDegrees(row.elongation, 0)}
			</Cell>
			<Cell numeric className="whitespace-nowrap max-lg:hidden">
				{formatDegrees(row.moonAngle, 0)}
			</Cell>
			<Cell numeric className="whitespace-nowrap max-md:hidden">
				{formatFixed(row.topocentricDistance, 3)} AU
			</Cell>
			<Cell className="whitespace-nowrap max-md:hidden">{enrichment ? (enrichment.firstObservation ?? MISSING) : unknown}</Cell>
			<Cell numeric className={cn('whitespace-nowrap max-md:hidden', enrichment?.poorlyDetermined && 'text-warning')}>
				{enrichment ? (enrichment.dataArcDays === undefined ? MISSING : `${enrichment.dataArcDays} d`) : unknown}
			</Cell>
			<Cell className={`whitespace-nowrap max-lg:hidden ${kernel?.tone ?? ''}`}>{kernel?.text ?? ''}</Cell>
		</Row>
	)
}

// Columns of the table, with the elevation limit of the search and whether the rows show their kernel boxes.
function columns(elevationMin: number, selecting: boolean): readonly TableColumn[] {
	return [
		...(selecting ? [{ key: 'check', label: '' }] : []),
		'Object',
		{ key: 'class', label: 'Class', className: 'max-md:hidden' },
		{ key: 'v', label: 'V mag', numeric: true },
		{ key: 'window', label: `Above ${elevationMin}°` },
		{ key: 'transit', label: 'Transit', className: 'max-sm:hidden' },
		{ key: 'observable', label: 'Dark time', numeric: true, className: 'max-sm:hidden' },
		{ key: 'elongation', label: 'Elong.', numeric: true, className: 'max-lg:hidden' },
		{ key: 'moon', label: 'Moon', numeric: true, className: 'max-lg:hidden' },
		{ key: 'distance', label: 'Distance', numeric: true, className: 'max-md:hidden' },
		{ key: 'first', label: 'First observed', className: 'max-md:hidden' },
		{ key: 'arc', label: 'Arc', numeric: true, className: 'max-md:hidden' },
		{ key: 'kernel', label: 'Kernel', className: 'max-lg:hidden' },
	]
}

interface MinorBodyFinderTableProps {
	// IANA zone the times are shown in.
	readonly timeZone: string
	// Active observing site of the profile.
	readonly site: SiteLocation
}

interface MinorBodyFinderListProps extends MinorBodyFinderTableProps {
	// Shows the filters in the contextual panel.
	readonly onOpenFilters: () => void
}

// Seconds since a read started, while it runs.
function useElapsedSeconds(since: number | undefined) {
	const now = useNow(since !== undefined)
	return since === undefined ? 0 : Math.max(0, Math.round((now - since) / 1000))
}

// Count, order, night, and source of the list, the read under way, Refresh, and the kernel selection.
function ResultsBar({ timeZone, site }: MinorBodyFinderTableProps) {
	const { result, loading, loadingSince, stale, previous, search, checked, selectingKernels, enriching } = useSnapshot(minorBodyFinderState)
	const [confirming, setConfirming] = useState(false)
	const elapsed = useElapsedSeconds(loadingSince)
	const moved = search && locationKey(search.site) !== locationKey(site)

	if (!result) return null

	const { night } = result
	const span = `${formatDateTime(night.sunset ?? night.start, timeZone, false)} – ${formatDateTime(night.sunrise ?? night.end, timeZone, false)}`
	const count = `${formatCount(result.total)} observable, showing ${result.capped ? `the first ${formatCount(result.shown)}` : formatCount(result.shown)} by ${SORT_LABELS[result.filters.sort].toLowerCase()}${result.capped ? '. Narrow the filters to see the rest.' : ''}`

	return (
		<div className="flex flex-none flex-col gap-1 border-b border-line-100 px-4 py-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-64 flex-1 flex-col gap-0.5 text-xs leading-5 text-ink-300">
					<p className="m-0 text-ink-200">{loading && stale ? `Searching JPL, ${elapsed} s. The list below is the previous search.` : loading ? `Reading the page from JPL, ${elapsed} s.` : count}</p>
					<p className="m-0">
						Night {span} · {result.source} {result.sourceVersion} · read {formatDateTime(result.fetchedAt, timeZone)}
						{moved && search && ` · computed for ${search.site.name ?? 'another site'}`}
					</p>
					{enriching && <p className="m-0">Reading classes, first observations, and orbit quality from SBDB…</p>}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{stale && previous && loading && (
						<Button variant="secondary" title="Abandons the answer of this search and keeps the list shown; JPL still finishes it." onClick={() => keepCurrentMinorBodyList(minorBodyFinderState)}>
							Keep Current List
						</Button>
					)}
					<Button variant="secondary" disabled={loading} title={loading ? 'Reading the list from JPL.' : 'Reads the list shown from JPL again.'} onClick={() => void loadMinorBodyFinder(minorBodyFinderState, true)}>
						Refresh
					</Button>
					{selectingKernels ? (
						<>
							<Button
								variant="secondary"
								onClick={() => {
									minorBodyFinderState.selectingKernels = false
									minorBodyFinderState.checked = []
								}}
							>
								Cancel
							</Button>
							<Button variant="secondary" disabled={checked.length === 0} title={checked.length === 0 ? 'Check the rows whose kernels to prepare' : 'Generates a kernel for each checked object in the SPICE Kernel Library'} onClick={() => setConfirming(true)}>
								Prepare Kernels ({checked.length})
							</Button>
						</>
					) : (
						result.rows.length > 0 && (
							<Button variant="secondary" title="Shows a box on each row, to prepare the kernels of several objects together in the SPICE Kernel Library." onClick={() => (minorBodyFinderState.selectingKernels = true)}>
								Select for Kernels
							</Button>
						)
					)}
				</div>
			</div>
			<FoldedNote summary="What the columns are">{COLUMN_HELP}</FoldedNote>
			<PrepareKernels open={confirming} onClose={() => setConfirming(false)} night={night} />
		</div>
	)
}

interface PrepareKernelsProps {
	readonly open: boolean
	readonly onClose: () => void
	readonly night: MinorBodyFinderNight
}

// Confirmation of Prepare Kernels: the objects checked, those whose kernel already covers the night (left out unless
// chosen), the fixed options, and the warnings; Generate submits one library job, ends the selection, and leads to its
// Jobs.
function PrepareKernels({ open, onClose, night }: PrepareKernelsProps) {
	const state = useSnapshot(minorBodyFinderState)
	const library = useSnapshot(spiceKernelsState)
	const [included, setIncluded] = useState<readonly string[]>([])
	const [submitting, setSubmitting] = useState(false)
	const [jobId, setJobId] = useState<string>()
	const span = observingSpan(night)
	const rows = (state.result?.rows ?? []).filter((row) => state.checked.includes(row.designation))
	const items = state.checked.flatMap((designation) => {
		const row = rows.find((e) => e.designation === designation)
		const enrichment = row ? rowEnrichment(state, row) : state.enrichments[designation]
		if (!enrichment) return []
		const kernels = bodyKernels(library.snapshot?.kernels, enrichment.spkId)
		return [{ designation, name: row?.fullName ?? designation, enrichment, kernels, covers: kernelNightStatus(kernels, span) === 'covers' }]
	})
	const chosen = items.filter((e) => !e.covers || included.includes(e.designation))

	async function submit() {
		if (!state.search) return
		setSubmitting(true)
		const job = await prepareMinorBodyKernels(
			chosen.map((e) => ({ spkId: e.enrichment.spkId, designation: e.designation, name: e.name })),
			night,
			state.search.filters.eveningDate,
		)
		setSubmitting(false)

		if (job) {
			setJobId(job.jobId)
			minorBodyFinderState.selectingKernels = false
			minorBodyFinderState.checked = []
		}
	}

	function close() {
		setJobId(undefined)
		setIncluded([])
		onClose()
	}

	return (
		<Modal open={open} onClose={close} title="Prepare Kernels">
			{jobId ? (
				<>
					<p className="m-0">The SPICE Kernel Library is generating the kernels. Its Acquisitions show the progress, and Notifications the outcome.</p>
					<ModalActions>
						<Button variant="secondary" onClick={close}>
							Close
						</Button>
						<Button
							onClick={() => {
								close()
								navigate(routeState, { workspace: 'tools', tool: 'spice-kernel-library' })
							}}
						>
							Open the Library
						</Button>
					</ModalActions>
				</>
			) : (
				<>
					<p className="m-0">One kernel per object from JPL Horizons, over the fewest months from today that hold this night, published together in the SPICE Kernel Library.</p>
					<ul className="my-3 flex list-none flex-col gap-1.5 p-0 text-sm">
						{items.map((item) => (
							<li key={item.designation} className="flex flex-col gap-0.5">
								{item.covers ? (
									<Checkbox label={`${item.name}: a kernel already covers this night; generate a newer one`} checked={included.includes(item.designation)} onChange={(value) => setIncluded(value ? [...included, item.designation] : included.filter((e) => e !== item.designation))} />
								) : (
									<span className="text-ink-100">{item.name}</span>
								)}
								{item.kernels.length > 0 && <span className="text-xs text-ink-300">Has {item.kernels.length === 1 ? 'a kernel' : `${item.kernels.length} kernels`}: a new one takes precedence only where it covers, and nothing installed is disabled or removed.</span>}
								{item.enrichment.poorlyDetermined && <span className="text-xs text-warning">{POORLY_DETERMINED_KERNEL_NOTE}</span>}
							</li>
						))}
					</ul>
					{items.length < state.checked.length && <Notice>Objects whose SPK-ID is not known are left out.</Notice>}
					{library.errors.generateBatch && <Notice error>{formatSentence(library.errors.generateBatch)}</Notice>}
					<ModalActions>
						<Button variant="secondary" onClick={close}>
							Cancel
						</Button>
						<Button disabled={chosen.length === 0 || submitting} onClick={() => void submit()}>
							{submitting ? 'Submitting…' : `Generate ${chosen.length} ${chosen.length === 1 ? 'Kernel' : 'Kernels'}`}
						</Button>
					</ModalActions>
				</>
			)}
		</Modal>
	)
}

// Actions of a failure: Retry when reading again can help, or the way to the offline switch, and the way back to the
// list shown when a new search failed.
function FailureActions({ retry, offline }: { readonly retry: boolean; readonly offline: boolean }) {
	const { stale, previous } = useSnapshot(minorBodyFinderState)

	return (
		<>
			{stale && previous && (
				<Button variant="secondary" title="Returns to the search of the list shown." onClick={() => keepCurrentMinorBodyList(minorBodyFinderState)}>
					Keep Current List
				</Button>
			)}
			{offline && (
				<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'settings', section: 'ephemeris-sources' })}>
					Open Ephemeris Sources
				</Button>
			)}
			{!offline && retry && <Button onClick={() => void loadMinorBodyFinder(minorBodyFinderState)}>Retry</Button>}
		</>
	)
}

// Bodies of the page shown, or why there are none.
export function MinorBodyFinderTable({ timeZone, site, onOpenFilters }: MinorBodyFinderListProps) {
	const { result, loading, loadingSince, stale, error, enrichmentError, selectingKernels } = useSnapshot(minorBodyFinderState)
	const elapsed = useElapsedSeconds(loadingSince)
	const rows = result?.rows ?? []
	const notice = error && minorBodyFailureNotice(error)

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<ResultsBar timeZone={timeZone} site={site} />
			{notice && rows.length > 0 && (
				<div className="flex flex-none flex-wrap items-center gap-2 border-b border-line-100 px-4 py-2">
					<div className="min-w-64 flex-1">
						<Notice error>
							{notice.title}: {notice.description}
							{stale && ' The list below is the previous search.'}
						</Notice>
					</div>
					<FailureActions retry={notice.retry} offline={notice.offline} />
				</div>
			)}
			{enrichmentError && rows.length > 0 && (
				<div className="flex-none border-b border-line-100 px-4 py-2">
					<Notice warning>Classes, first observations, and orbit quality are unavailable: {enrichmentError}</Notice>
				</div>
			)}
			{notice && rows.length === 0 && <EmptyState title={notice.title} description={notice.description} action={<FailureActions retry={notice.retry} offline={notice.offline} />} />}
			{!error && !result && (
				<EmptyState
					title={loading ? `Asking JPL, ${elapsed} s` : 'No search yet'}
					description={loading ? 'A broad search can take about 30 s; the JPL requests of the Sky go ahead of it.' : 'Set the night and the filters, then Search.'}
					action={loading ? undefined : <Button onClick={onOpenFilters}>Filters</Button>}
				/>
			)}
			{!error && result && rows.length === 0 && (
				<EmptyState
					title="No object matches"
					description={
						result.total > 0
							? 'This page is past the last row.'
							: result.filters.firstObservedWithinDays === undefined
								? `Nothing brighter than V ${result.filters.vmagMax} mag stays above ${result.filters.elevationMin}° for ${result.filters.minutesMin} min this night. Try a fainter magnitude or a lower elevation.`
								: `No body first observed in the last ${result.filters.firstObservedWithinDays} days is brighter than V ${result.filters.vmagMax} mag and above ${result.filters.elevationMin}° for ${result.filters.minutesMin} min this night. Recent discoveries are faint: try a fainter magnitude, or leave the night out.`
					}
				/>
			)}
			{rows.length > 0 && result && (
				<Table className={cn('flex-1 rounded-none border-0 transition-opacity duration-150', stale && 'opacity-60')} columns={columns(result.filters.elevationMin, selectingKernels)}>
					{rows.map((row) => (
						<BodyRow key={row.id} row={row} night={result.night} timeZone={timeZone} />
					))}
				</Table>
			)}
			{result && result.shown > MINOR_BODY_FINDER_PAGE_SIZE && (
				<div className="flex flex-none justify-center border-t border-line-100 px-4 py-2 empty:hidden">
					<Pager page={result.page - 1} total={result.shown} pageSize={result.pageSize} noun="objects" loading={loading || stale} onPage={(index) => void pageMinorBodyFinder(minorBodyFinderState, index + 1)} />
				</div>
			)}
		</div>
	)
}
