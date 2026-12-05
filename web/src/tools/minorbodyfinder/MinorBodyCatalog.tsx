import type { MinorBodyCatalogRow } from 'api'
import { useSnapshot } from 'valtio'
import { formatCount, formatDateTime, formatFixed, MISSING } from '../../format'
import { MINOR_BODY_FINDER_RECENT_DAYS } from '../../profile/schema'
import { navigate, routeState } from '../../shell/route'
import { EmptyState } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Select } from '../../ui/Select'
import { Cell, Row, Table, type TableColumn } from '../../ui/Table'
import {
	formatDesignated,
	GROUP_LABELS,
	GROUP_OPTIONS,
	KIND_LABELS,
	KIND_OPTIONS,
	loadMinorBodyCatalog,
	MINOR_BODY_CATALOG_PAGE_SIZE,
	minorBodyFailureNotice,
	minorBodyFinderState,
	NUMBERED_LABELS,
	NUMBERED_OPTIONS,
	ORBIT_CLASS_LABELS,
	pageMinorBodyCatalog,
	searchMinorBodyCatalog,
	selectMinorBodyCatalogRow,
} from './minorbodyfinder'

// Recent Discoveries mode of the Minor Bodies tool: without a night, the bodies SBDB first observed within a span of days,
// newest first, paged by SBDB, with the count of each orbit class on the first page. A row shows when it was first
// observed and designated, how well its orbit is known, its brightness parameter, and its perihelion; whether it is
// observable tonight is asked for one row at a time in the inspector. The orbit classes are those of the Observable mode.

// Spans of the first observation offered, in days.
const SPANS = MINOR_BODY_FINDER_RECENT_DAYS.map(String) as readonly string[]

// Columns of the table.
const COLUMNS: readonly TableColumn[] = [
	'Object',
	{ key: 'class', label: 'Class', className: 'max-sm:hidden' },
	{ key: 'first', label: <span title="First observation used in the orbit">First observed</span> },
	{ key: 'designated', label: <span title="Half-month the provisional designation was assigned in">Designated</span>, className: 'max-md:hidden' },
	{ key: 'arc', label: <span title="Data arc of the orbit">Arc</span>, numeric: true, className: 'max-sm:hidden' },
	{ key: 'code', label: <span title="Orbit condition code, 0 (best) to 9">CC</span>, numeric: true, className: 'max-md:hidden' },
	{ key: 'magnitude', label: <span title="Absolute magnitude H of an asteroid, total magnitude parameter M1 of a comet">H / M1</span>, numeric: true },
	{ key: 'q', label: <span title="Perihelion distance">q</span>, numeric: true, className: 'max-md:hidden' },
	{ key: 'tp', label: <span title="Time of perihelion (TDB)">Perihelion</span>, className: 'max-lg:hidden' },
]

// Row of one recent discovery.
function CatalogRow({ row }: { readonly row: MinorBodyCatalogRow }) {
	const { catalogSelected } = useSnapshot(minorBodyFinderState)
	const badges = [row.kind === 'comet' ? 'Comet' : undefined, row.orbitClass, row.neo ? 'NEO' : undefined, row.pha ? 'PHA' : undefined].filter(Boolean).join(' · ')
	const magnitude = row.kind === 'comet' ? row.cometMagnitude : row.absoluteMagnitude

	return (
		<Row selected={catalogSelected?.designation === row.designation} onSelect={() => void selectMinorBodyCatalogRow(minorBodyFinderState, row)}>
			<Cell className="max-w-64 truncate text-ink-100" title={row.fullName}>
				{row.fullName}
			</Cell>
			<Cell className="whitespace-nowrap max-sm:hidden">{badges || MISSING}</Cell>
			<Cell className="whitespace-nowrap">{row.firstObservation ?? MISSING}</Cell>
			<Cell className="whitespace-nowrap max-md:hidden">{row.designated ? formatDesignated(row.designated) : MISSING}</Cell>
			<Cell numeric className={row.poorlyDetermined ? 'whitespace-nowrap text-warning max-sm:hidden' : 'whitespace-nowrap max-sm:hidden'} title={row.poorlyDetermined ? 'Poorly determined orbit' : undefined}>
				{row.dataArcDays === undefined ? MISSING : `${row.dataArcDays} d`}
				{row.poorlyDetermined && ' ⚠'}
			</Cell>
			<Cell numeric className="max-md:hidden">
				{row.conditionCode ?? MISSING}
			</Cell>
			<Cell numeric>{magnitude === undefined ? MISSING : formatFixed(magnitude, 1)}</Cell>
			<Cell numeric className="whitespace-nowrap max-md:hidden">
				{row.perihelionDistance === undefined ? MISSING : `${formatFixed(row.perihelionDistance, 3)} AU`}
			</Cell>
			<Cell className="whitespace-nowrap max-lg:hidden">{row.perihelionDate ?? MISSING}</Cell>
		</Row>
	)
}

// Filters of the recent discoveries: the span, the objects, the group, and the numbered ones, with Search and Refresh.
function CatalogFilters() {
	const { catalogDraft, catalogLoading, catalogSearch, draft } = useSnapshot(minorBodyFinderState)

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				void searchMinorBodyCatalog(minorBodyFinderState)
			}}
			className="flex flex-none flex-wrap items-end gap-x-5 gap-y-2 border-b border-line-100 bg-base-100 px-4 py-3"
		>
			<Select label="First observed in the last" className="w-48 flex-none" options={SPANS} value={`${catalogDraft.firstObservedWithinDays}`} format={(value) => `${value} days`} onChange={(value) => (minorBodyFinderState.catalogDraft.firstObservedWithinDays = +value)} />
			<SegmentedControl label="Objects" options={KIND_OPTIONS} value={catalogDraft.kind} format={(value) => KIND_LABELS[value]} onChange={(value) => (minorBodyFinderState.catalogDraft.kind = value)} />
			<SegmentedControl label="Group" options={GROUP_OPTIONS} value={catalogDraft.group} format={(value) => GROUP_LABELS[value]} onChange={(value) => (minorBodyFinderState.catalogDraft.group = value)} />
			<SegmentedControl label="Numbered" options={NUMBERED_OPTIONS} value={catalogDraft.numbered} format={(value) => NUMBERED_LABELS[value]} onChange={(value) => (minorBodyFinderState.catalogDraft.numbered = value)} />
			<span className="flex h-9.5 items-center text-sm text-ink-300" title="The orbit classes chosen in the Observable mode">
				{draft.classes.length > 0 ? `Classes: ${draft.classes.join(', ')}` : 'Every class'}
			</span>
			<div className="ml-auto flex items-center gap-2">
				<Button variant="secondary" disabled={!catalogSearch || catalogLoading} title={catalogSearch ? 'Reads the page shown from SBDB again.' : 'Nothing to refresh yet.'} onClick={() => void loadMinorBodyCatalog(minorBodyFinderState, true)}>
					Refresh
				</Button>
				<Button type="submit" disabled={catalogLoading}>
					Search
				</Button>
			</div>
		</form>
	)
}

// Recent discoveries of the page shown, or why there are none.
export function MinorBodyCatalog({ timeZone }: { readonly timeZone: string }) {
	const { catalogResult, catalogLoading, catalogError } = useSnapshot(minorBodyFinderState)
	const rows = catalogResult?.rows ?? []
	const notice = catalogError && minorBodyFailureNotice(catalogError)
	const counts = catalogResult?.classCounts && Object.entries(catalogResult.classCounts).toSorted((a, b) => b[1] - a[1])

	return (
		<div className="flex h-full min-h-0 flex-col">
			<CatalogFilters />
			<div className="flex flex-none flex-col gap-0.5 border-b border-line-100 px-4 py-2 text-xs leading-5 text-ink-300">
				{catalogResult ? (
					<>
						<p className="m-0 text-ink-200">{catalogLoading ? 'Reading from SBDB…' : `${formatCount(catalogResult.total)} first observed in the last ${catalogResult.filters.firstObservedWithinDays} days, newest first`}</p>
						{counts && counts.length > 0 && <p className="m-0">{counts.map(([code, count]) => `${ORBIT_CLASS_LABELS[code as keyof typeof ORBIT_CLASS_LABELS] ?? code} ${count}`).join(' · ')}</p>}
						<p className="m-0">
							{catalogResult.source} {catalogResult.sourceVersion} · read {formatDateTime(catalogResult.fetchedAt, timeZone)}
						</p>
					</>
				) : (
					<p className="m-0">{catalogLoading ? 'Reading from SBDB…' : 'The first observation is the earliest used in the orbit; precoveries move it back.'}</p>
				)}
			</div>
			{notice && (
				<div className="flex flex-none flex-wrap items-center gap-2 border-b border-line-100 px-4 py-2">
					<div className="min-w-64 flex-1">
						<Notice error>
							{notice.title}: {notice.description}
						</Notice>
					</div>
					{notice.offline && (
						<Button variant="secondary" onClick={() => navigate(routeState, { workspace: 'settings', section: 'ephemeris-sources' })}>
							Open Ephemeris Sources
						</Button>
					)}
					{notice.retry && <Button onClick={() => void loadMinorBodyCatalog(minorBodyFinderState)}>Retry</Button>}
				</div>
			)}
			{!catalogResult && !notice && <EmptyState title={catalogLoading ? 'Reading from SBDB' : 'No search yet'} description={catalogLoading ? undefined : 'Choose the span and Search. No night is needed.'} />}
			{catalogResult && rows.length === 0 && !catalogLoading && <EmptyState title="No recent discovery matches" description="Widen the span or clear the object filters." />}
			{rows.length > 0 && (
				<Table className="flex-1 rounded-none border-0" columns={COLUMNS}>
					{rows.map((row) => (
						<CatalogRow key={row.designation} row={row} />
					))}
				</Table>
			)}
			{catalogResult && catalogResult.total > MINOR_BODY_CATALOG_PAGE_SIZE && (
				<div className="flex flex-none justify-center border-t border-line-100 px-4 py-2 empty:hidden">
					<Pager page={catalogResult.page - 1} total={catalogResult.total} pageSize={catalogResult.pageSize} noun="objects" loading={catalogLoading} onPage={(index) => void pageMinorBodyCatalog(minorBodyFinderState, index + 1)} />
				</div>
			)}
		</div>
	)
}
