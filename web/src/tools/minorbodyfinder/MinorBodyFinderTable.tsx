import type { MinorBodyFinderClock, MinorBodyFinderEnrichment, MinorBodyFinderNight, MinorBodyFinderRow, SpiceKernelSummary } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatCount, formatDateTime, formatDegrees, formatFixed, formatLocalTime, formatSentence, MISSING } from '../../format'
import { locationKey, type SiteLocation } from '../../location/site'
import { navigate, routeState } from '../../shell/route'
import { EmptyState } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Checkbox } from '../../ui/Checkbox'
import { Modal, ModalActions } from '../../ui/Modal'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { Cell, Row, Table, type TableColumn } from '../../ui/Table'
import { MAX_BATCH_OBJECTS, spiceKernelsState } from '../spicekernels/spicekernels'
import {
	bodyKernels,
	formatMinutes,
	formatPredictedMagnitude,
	kernelNightStatus,
	kernelOutdated,
	loadMinorBodyFinder,
	MAGNITUDE_KIND_NOTES,
	MINOR_BODY_FINDER_PAGE_SIZE,
	minorBodyFailureNotice,
	minorBodyFinderState,
	observingSpan,
	pageMinorBodyFinder,
	POORLY_DETERMINED_KERNEL_NOTE,
	prepareMinorBodyKernels,
	rowEnrichment,
	selectMinorBodyRow,
	SORT_LABELS,
	toggleMinorBodyChecked,
} from './minorbodyfinder'

// Table of the Minor Bodies tool: one row per body JPL predicts observable during the night, in JPL's order, paged by the
// server. What SBDB says of a row (its class, first observation, and orbit quality) fills in once its page is enriched.
// Rise and set are the crossings of the elevation limit of the search; a time while it is not dark is dimmed. A row whose SPK-ID is
// known can be checked for Prepare Kernels, which submits one job to the SPICE Kernel Library after a confirmation. A
// failure keeps the rows shown under a notice naming it.

// What the times of the window are.
const WINDOW_HELP = 'When the object is above the elevation limit of the search while dark, UT converted to the display zone. A dimmed time is when it is not dark.'

// Shows a time of the night in a zone, dimmed when it is not dark; `fallback` names a missing crossing.
function NightTime({ clock, timeZone, fallback }: { readonly clock?: MinorBodyFinderClock; readonly timeZone: string; readonly fallback: string }) {
	if (!clock) return <span className="text-ink-300">{fallback}</span>
	const text = formatLocalTime(clock.time, timeZone, clock.time, false)
	return clock.dark ? (
		<span>{text}</span>
	) : (
		<span className="text-ink-300" title="Not dark: twilight or day">
			{text}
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
	const badges = enrichment ? [enrichment.kind === 'comet' ? 'Comet' : undefined, enrichment.orbitClass, enrichment.neo ? 'NEO' : undefined, enrichment.pha ? 'PHA' : undefined].filter(Boolean).join(' · ') : state.enriching ? '…' : MISSING

	return (
		<Row selected={state.selected?.id === row.id} onSelect={() => void selectMinorBodyRow(minorBodyFinderState, row)}>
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
			<Cell className="max-w-64 truncate text-ink-100" title={row.fullName}>
				{row.fullName}
			</Cell>
			<Cell className="whitespace-nowrap max-md:hidden">{badges}</Cell>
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
			<Cell className="whitespace-nowrap max-md:hidden">{enrichment?.firstObservation ?? MISSING}</Cell>
			<Cell numeric className={enrichment?.poorlyDetermined ? 'whitespace-nowrap text-warning max-md:hidden' : 'whitespace-nowrap max-md:hidden'} title={enrichment?.poorlyDetermined ? 'Poorly determined orbit: the predicted place may be off by arcminutes or more' : undefined}>
				{enrichment?.dataArcDays === undefined ? MISSING : `${enrichment.dataArcDays} d`}
				{enrichment?.poorlyDetermined && ' ⚠'}
			</Cell>
			<Cell className={`whitespace-nowrap max-lg:hidden ${kernel?.tone ?? ''}`}>{kernel?.text ?? ''}</Cell>
		</Row>
	)
}

// Columns of the table, with the elevation limit of the search.
function columns(elevationMin: number): readonly TableColumn[] {
	return [
		{ key: 'check', label: '' },
		'Object',
		{ key: 'class', label: 'Class', className: 'max-md:hidden' },
		{ key: 'v', label: 'V', numeric: true },
		{ key: 'window', label: <span title={WINDOW_HELP}>Above {elevationMin}°</span> },
		{ key: 'transit', label: 'Transit', className: 'max-sm:hidden' },
		{ key: 'observable', label: 'Observable', numeric: true, className: 'max-sm:hidden' },
		{ key: 'elongation', label: 'Elong.', numeric: true, className: 'max-lg:hidden' },
		{ key: 'moon', label: 'Moon', numeric: true, className: 'max-lg:hidden' },
		{ key: 'distance', label: 'Distance', numeric: true, className: 'max-md:hidden' },
		{ key: 'first', label: <span title="First observation used in the orbit">First observed</span>, className: 'max-md:hidden' },
		{ key: 'arc', label: <span title="Data arc of the orbit">Arc</span>, numeric: true, className: 'max-md:hidden' },
		{ key: 'kernel', label: <span title="Whether a kernel of the SPICE Kernel Library covers this night">Kernel</span>, className: 'max-lg:hidden' },
	]
}

interface MinorBodyFinderTableProps {
	// IANA zone the times are shown in.
	readonly timeZone: string
	// Active observing site of the profile.
	readonly site: SiteLocation
}

// Count, order, night, and source of the list, with Prepare Kernels.
function ResultsBar({ timeZone, site }: MinorBodyFinderTableProps) {
	const { result, loading, search, checked } = useSnapshot(minorBodyFinderState)
	const [confirming, setConfirming] = useState(false)
	const moved = search && locationKey(search.site) !== locationKey(site)

	if (!result) return <div className="flex-none border-b border-line-100 px-4 py-2 text-xs leading-5 text-ink-300">{loading ? 'Asking JPL which bodies are observable…' : 'Choose the filters and Search.'}</div>

	const { night } = result
	const span = `${formatDateTime(night.sunset ?? night.start, timeZone, false)} – ${formatDateTime(night.sunrise ?? night.end, timeZone, false)}`

	return (
		<div className="flex flex-none flex-wrap items-end justify-between gap-2 border-b border-line-100 px-4 py-2">
			<div className="flex min-w-0 flex-col gap-0.5 text-xs leading-5 text-ink-300">
				<p className="m-0 text-ink-200">
					{loading ? 'Asking JPL…' : `${formatCount(result.total)} observable, showing ${result.capped ? `the first ${formatCount(result.shown)}` : formatCount(result.shown)} by ${SORT_LABELS[result.filters.sort].toLowerCase()}`}
					{result.capped && '. Narrow the filters to see the rest.'}
				</p>
				<p className="m-0">
					Night {span} · {result.source} {result.sourceVersion} · read {formatDateTime(result.fetchedAt, timeZone)}
					{moved && search && ` · computed for ${search.site.name ?? 'another site'}`}
				</p>
			</div>
			<Button variant="secondary" disabled={checked.length === 0} title={checked.length === 0 ? 'Check the rows whose kernels to prepare' : `Generates a kernel for each checked object in the SPICE Kernel Library`} onClick={() => setConfirming(true)}>
				Prepare Kernels ({checked.length})
			</Button>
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
// chosen), the fixed options, and the warnings; Generate submits one library job and leads to its Jobs.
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
		if (job) setJobId(job.jobId)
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

// Action of a failure: Retry when reading again can help, or the way to the offline switch.
function FailureAction({ retry, offline }: { readonly retry: boolean; readonly offline: boolean }) {
	if (offline) {
		return (
			<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'settings', section: 'ephemeris-sources' })}>
				Open Ephemeris Sources
			</Button>
		)
	}

	return retry ? <Button onClick={() => void loadMinorBodyFinder(minorBodyFinderState)}>Retry</Button> : undefined
}

// Bodies of the page shown, or why there are none.
export function MinorBodyFinderTable({ timeZone, site }: MinorBodyFinderTableProps) {
	const { result, loading, error, search, enrichmentError } = useSnapshot(minorBodyFinderState)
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
						</Notice>
					</div>
					<FailureAction retry={notice.retry} offline={notice.offline} />
				</div>
			)}
			{enrichmentError && rows.length > 0 && (
				<div className="flex-none border-b border-line-100 px-4 py-2">
					<Notice warning>Classes, first observations, and orbit quality are unavailable: {enrichmentError}</Notice>
				</div>
			)}
			{notice && rows.length === 0 && <EmptyState title={notice.title} description={notice.description} action={<FailureAction retry={notice.retry} offline={notice.offline} />} />}
			{!error && !result && <EmptyState title={loading ? 'Asking JPL' : 'No search yet'} description={loading ? 'A broad search can take about 30 s.' : 'Set the night and the filters, then Search.'} />}
			{!error && result && rows.length === 0 && (
				<EmptyState title="No object matches" description={result.total > 0 ? 'This page is past the last row.' : `Nothing brighter than V ${result.filters.vmagMax} stays above ${result.filters.elevationMin}° for ${result.filters.minutesMin} min this night. Try a fainter magnitude or a lower elevation.`} />
			)}
			{rows.length > 0 && result && (
				<Table className="flex-1 rounded-none border-0" columns={columns(search?.filters.elevationMin ?? result.filters.elevationMin)}>
					{rows.map((row) => (
						<BodyRow key={row.id} row={row} night={result.night} timeZone={timeZone} />
					))}
				</Table>
			)}
			{result && result.shown > MINOR_BODY_FINDER_PAGE_SIZE && (
				<div className="flex flex-none justify-center border-t border-line-100 px-4 py-2 empty:hidden">
					<Pager page={result.page - 1} total={result.shown} pageSize={result.pageSize} noun="objects" loading={loading} onPage={(index) => void pageMinorBodyFinder(minorBodyFinderState, index + 1)} />
				</div>
			)}
		</div>
	)
}
