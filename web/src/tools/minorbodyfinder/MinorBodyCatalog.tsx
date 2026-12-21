import type { MinorBodyCatalogRow } from 'api'
import { cn } from 'cn'
import { useSnapshot } from 'valtio'
import { formatCount, formatDateTime, formatFixed, MISSING } from '../../format'
import type { SiteLocation } from '../../location/site'
import { navigate, routeState } from '../../shell/route'
import { EmptyState } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Notice } from '../../ui/Notice'
import { Pager } from '../../ui/Pager'
import { Cell, Row, Table, type TableColumn } from '../../ui/Table'
import { useNow } from '../../useNow'
import { FoldedNote } from '../observingplanner/FoldedNote'
import { formatDesignated, formatEvening, loadMinorBodyCatalog, MINOR_BODY_CATALOG_PAGE_SIZE, minorBodyFailureNotice, minorBodyFinderState, ORBIT_CLASS_LABELS, pageMinorBodyCatalog, selectMinorBodyCatalogRow } from './minorbodyfinder'
import { runMinorBodySearch } from './MinorBodyFinderFilters'
import { poorOrbitTitle } from './MinorBodyFinderTable'

// Recent discoveries of the asteroids and comets of Discover without a night: the bodies SBDB first observed within the span of the
// filters, newest first, paged by SBDB, with the count of each orbit class on the first page. A row shows when it was
// first observed and designated, how well its orbit is known, its brightness parameter, and its perihelion; whether it is
// observable is asked for one row at a time in the inspector, or for all of them by searching the evening with the same
// filters. Most recent discoveries have short arcs, so the warning mark is kept for an arc under a day.

// Data arc under which a recent discovery is flagged, in days: a single night of observations.
const SINGLE_NIGHT_ARC_DAYS = 1

// What the columns are, for the operator who cannot hover a header.
const COLUMN_HELP =
	'First observed is the first observation used in the orbit; precoveries move it back. Designated is the half-month the provisional designation was assigned in. Arc is the span of the observations, CC the orbit condition code from 0 (best) to 9; the warning mark beside a name flags an orbit from a single night. H / M1 is the absolute magnitude H of an asteroid or the total magnitude parameter M1 of a comet, q the perihelion distance, and Perihelion its time in TDB, to a tenth of a day.'

// Columns of the table.
const COLUMNS: readonly TableColumn[] = [
	'Object',
	{ key: 'class', label: 'Class', className: 'max-sm:hidden' },
	{ key: 'first', label: 'First observed' },
	{ key: 'designated', label: 'Designated', className: 'max-md:hidden' },
	{ key: 'arc', label: 'Arc', numeric: true, className: 'max-sm:hidden' },
	{ key: 'code', label: 'CC', numeric: true, className: 'max-md:hidden' },
	{ key: 'magnitude', label: 'H / M1', numeric: true },
	{ key: 'q', label: 'q', numeric: true, className: 'max-md:hidden' },
	{ key: 'tp', label: 'Perihelion (TDB)', className: 'max-lg:hidden' },
]

// Whether a recent discovery is flagged: its orbit is poorly determined from a single night, or has no arc.
function singleNight(row: MinorBodyCatalogRow) {
	return row.poorlyDetermined && (row.dataArcDays === undefined || row.dataArcDays < SINGLE_NIGHT_ARC_DAYS)
}

// Row of one recent discovery.
function CatalogRow({ row }: { readonly row: MinorBodyCatalogRow }) {
	const { catalogSelected } = useSnapshot(minorBodyFinderState)
	const badges = [row.kind === 'comet' ? 'Comet' : undefined, row.orbitClass, row.neo ? 'NEO' : undefined, row.pha ? 'PHA' : undefined].filter(Boolean).join(' · ')
	const magnitude = row.kind === 'comet' ? row.cometMagnitude : row.absoluteMagnitude
	const flagged = singleNight(row)

	return (
		<Row selected={catalogSelected?.designation === row.designation} onSelect={() => void selectMinorBodyCatalogRow(minorBodyFinderState, row)}>
			<Cell className="max-w-64 min-w-36 whitespace-nowrap text-ink-100" title={row.fullName}>
				<span className="flex items-center gap-1.5">
					<span className="min-w-0 truncate">{row.fullName}</span>
					{flagged && (
						<span className="flex flex-none text-warning" title={poorOrbitTitle(row)}>
							<Icon name="warning" className="size-3.5" />
						</span>
					)}
				</span>
			</Cell>
			<Cell className="whitespace-nowrap max-sm:hidden" title={row.orbitClass && ORBIT_CLASS_LABELS[row.orbitClass as keyof typeof ORBIT_CLASS_LABELS]}>
				{badges || MISSING}
			</Cell>
			<Cell className="whitespace-nowrap">{row.firstObservation ?? MISSING}</Cell>
			<Cell className="whitespace-nowrap max-md:hidden">{row.designated ? formatDesignated(row.designated) : MISSING}</Cell>
			<Cell numeric className={cn('whitespace-nowrap max-sm:hidden', flagged && 'text-warning')}>
				{row.dataArcDays === undefined ? MISSING : `${row.dataArcDays} d`}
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

interface MinorBodyCatalogProps {
	// IANA zone of the times.
	readonly timeZone: string
	// Active observing site of the profile; absent without one, when the evening cannot be searched.
	readonly site?: SiteLocation
	// Shows the filters in the contextual panel.
	readonly onOpenFilters: () => void
}

// Recent discoveries of the page shown, or why there are none.
export function MinorBodyCatalog({ timeZone, site, onOpenFilters }: MinorBodyCatalogProps) {
	const { catalogResult, catalogLoading, catalogError, loadingSince, draft } = useSnapshot(minorBodyFinderState)
	const now = useNow(loadingSince !== undefined)
	const elapsed = loadingSince === undefined ? 0 : Math.max(0, Math.round((now - loadingSince) / 1000))
	const rows = catalogResult?.rows ?? []
	const notice = catalogError && minorBodyFailureNotice(catalogError)
	const counts = catalogResult?.classCounts && Object.entries(catalogResult.classCounts).toSorted((a, b) => b[1] - a[1])
	const evening = formatEvening(draft.eveningDate)

	// Searches the evening with the filters being edited, which lists those of the recent discoveries observable on it.
	function searchEvening() {
		minorBodyFinderState.draft.observableOnly = true
		void runMinorBodySearch(site)
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			{catalogResult && (
				<div className="flex flex-none flex-col gap-1 border-b border-line-100 px-4 py-2">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-64 flex-1 flex-col gap-0.5 text-xs leading-5 text-ink-300">
							<p className="m-0 text-ink-200">{catalogLoading ? `Reading from SBDB, ${elapsed} s.` : `${formatCount(catalogResult.total)} first observed in the last ${catalogResult.filters.firstObservedWithinDays} days, newest first, on any night`}</p>
							{counts && counts.length > 0 && <p className="m-0">{counts.map(([code, count]) => `${ORBIT_CLASS_LABELS[code as keyof typeof ORBIT_CLASS_LABELS] ?? code} ${count}`).join(' · ')}</p>}
							<p className="m-0">
								{catalogResult.source} {catalogResult.sourceVersion} · read {formatDateTime(catalogResult.fetchedAt, timeZone)}
							</p>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button variant="secondary" disabled={catalogLoading} title={catalogLoading ? 'Reading from SBDB.' : 'Reads the page shown from SBDB again.'} onClick={() => void loadMinorBodyCatalog(minorBodyFinderState, true)}>
								Refresh
							</Button>
							{site && (
								<Button variant="secondary" title={`Lists, with the same filters, the recent discoveries observable from ${site.name ?? 'the site'} on the evening of ${evening}.`} onClick={searchEvening}>
									Search the Evening of {evening}
								</Button>
							)}
						</div>
					</div>
					<FoldedNote summary="What the columns are">{COLUMN_HELP}</FoldedNote>
				</div>
			)}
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
			{!catalogResult && !notice && (
				<EmptyState title={catalogLoading ? `Reading from SBDB, ${elapsed} s` : 'No search yet'} description={catalogLoading ? undefined : 'Choose the span of "First observed" and Search. No night is needed.'} action={catalogLoading ? undefined : <Button onClick={onOpenFilters}>Filters</Button>} />
			)}
			{catalogResult && rows.length === 0 && !catalogLoading && <EmptyState title="No recent discovery matches" description="Widen the span or clear the object filters." />}
			{rows.length > 0 && (
				<Table className={cn('flex-1 rounded-none border-0 transition-opacity duration-150', catalogLoading && 'opacity-60')} columns={COLUMNS}>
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
