import type { SatelliteEphemerisRow } from 'api'
import { useSnapshot } from 'valtio'
import { formatDateTime, formatDegrees, formatFullTurn, formatKilometers, formatSpeed, MISSING, formatSentence } from '../../format'
import type { GeographicLocation } from '../../location/site'
import type { DisplayZone } from '../../location/zone'
import { CollapsibleSection } from '../../shell/CollapsibleSection'
import { EmptyState } from '../../shell/WorkspaceLayout'
import { formatDeclination, formatRightAscension } from '../../sky/format'
import { Button } from '../../ui/Button'
import { DataList } from '../../ui/DataRow'
import { Notice } from '../../ui/Notice'
import { NumberInput } from '../../ui/NumberInput'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { Cell, Row, type TableColumn, VirtualTable } from '../../ui/Table'
import { artificialSatellitesState, downloadEphemerisCsv, ephemerisDraftError, ephemerisRowCount, loadSatelliteEphemeris, MAX_EPHEMERIS_HOURS, SHADOW_LABELS } from './artificialsatellites'
import { QualityRow } from './SatelliteDetailsPanel'

// Ephemeris tab of Artificial Satellites: positions of the satellite selected sampled from now or from the Sky's time,
// computed when the view shows a satellite without them and again on Compute of its filters in the contextual panel,
// for the observing site of the active profile or the Earth's center without one, with an export of the rows received
// as CSV. Times are shown, and exported, in the display zone. Positions are geometric: RA/Dec of date (the Sky's frame)
// and the altitude without refraction. The table holds every row computed, thousands at a short step, drawing only the
// ones in view in a frame that fills the rest of the tab.

// Columns of the table of positions.
const EPHEMERIS_COLUMNS: readonly TableColumn[] = [
	'Time',
	'RA',
	'Dec',
	{ key: 'azimuth', label: 'Az', numeric: true },
	{ key: 'altitude', label: 'Alt', numeric: true },
	{ key: 'distance', label: 'Distance', numeric: true },
	{ key: 'rangeRate', label: 'Range rate', numeric: true },
	{ key: 'height', label: 'Height', numeric: true },
	'Illumination',
]

// Time of a row, Unix milliseconds, its key in the table.
function rowTime(row: SatelliteEphemerisRow) {
	return row.time
}

// Properties of the Ephemeris tab.
interface SatelliteEphemerisProps {
	// Observing site of the active profile, which the positions are for; absent for the Earth's center.
	readonly observer?: GeographicLocation
	// Zone the times are shown and exported in.
	readonly zone: DisplayZone
}

// Ephemeris tab.
export function SatelliteEphemeris({ observer, zone }: SatelliteEphemerisProps) {
	const { ephemeris, ephemerisLoading, ephemerisError, selectedId, details } = useSnapshot(artificialSatellitesState)
	const timeZone = zone.zone
	const name = details?.object.name ?? selectedId ?? 'satellite'
	const rows = ephemeris?.rows ?? []

	return (
		<div className="flex h-full min-h-0 flex-col overflow-y-auto">
			{!selectedId && <EmptyState title="No satellite selected" description="Search for a satellite in the toolbar, or choose a pass tonight." />}
			{ephemerisError && <EmptyState title="No ephemeris could be computed" description={ephemerisError} action={<Button onClick={() => void loadSatelliteEphemeris(artificialSatellitesState, observer)}>Retry</Button>} />}
			{ephemerisLoading && <EmptyState title="Computing" />}
			{ephemeris && !ephemerisLoading && (
				// A height of its own, rather than its rows', bounds the table, which fills it whatever the controls above take.
				<div className="flex min-h-72 flex-1 flex-col gap-2 px-4 py-3">
					<div className="flex flex-wrap items-center gap-2">
						<span className="mr-auto text-xs text-ink-300">
							{name} · {observer ? 'from the observing site' : "from the Earth's center"} · RA/Dec of date, geometric{ephemeris.truncated ? ' · more rows were left out' : ''}
						</span>
						<Button variant="secondary" disabled={rows.length === 0} title={rows.length === 0 ? 'No row was computed.' : 'Saves the rows shown as a CSV file.'} onClick={() => downloadEphemerisCsv(rows, timeZone, `${name} ephemeris`)}>
							Export CSV
						</Button>
					</div>
					<div className="max-w-2xl">
						<DataList>
							<QualityRow quality={ephemeris.quality} scope="window" />
						</DataList>
					</div>
					<VirtualTable
						columns={EPHEMERIS_COLUMNS}
						rows={rows}
						rowKey={rowTime}
						className="min-h-0 flex-1"
						renderRow={(row) => (
							<Row>
								<Cell>{formatDateTime(row.time, timeZone)}</Cell>
								<Cell>{formatRightAscension(row.rightAscension)}</Cell>
								<Cell>{formatDeclination(row.declination)}</Cell>
								<Cell numeric>{row.azimuth === undefined ? MISSING : formatFullTurn(row.azimuth, 1)}</Cell>
								<Cell numeric>{row.altitude === undefined ? MISSING : formatDegrees(row.altitude, 1)}</Cell>
								<Cell numeric>{formatKilometers(row.distanceKm)}</Cell>
								<Cell numeric>{formatSpeed(row.rangeRateKmPerSecond, 2)}</Cell>
								<Cell numeric>{formatKilometers(row.heightKm)}</Cell>
								<Cell>{SHADOW_LABELS[row.shadow]}</Cell>
							</Row>
						)}
					/>
				</div>
			)}
		</div>
	)
}

// Properties of the filters of the ephemeris.
interface SatelliteEphemerisFiltersProps {
	// Identifier of the form, which the Compute button of the panel's header submits.
	readonly formId: string
	// Observing site of the active profile, which the positions are for; absent for the Earth's center.
	readonly observer?: GeographicLocation
	// Called once a computation started, so the rows it reads can own the screen.
	readonly onSearched: () => void
}

// Filters of the ephemeris, a section of the contextual panel: the instant it starts from, its length, and its step,
// with the rows they ask for or why they cannot be computed.
export function SatelliteEphemerisFilters({ formId, observer, onSearched }: SatelliteEphemerisFiltersProps) {
	const { ephemerisDraft } = useSnapshot(artificialSatellitesState)
	const draft = artificialSatellitesState.ephemerisDraft
	const inputError = ephemerisDraftError(ephemerisDraft)

	return (
		<form
			id={formId}
			onSubmit={(event) => {
				event.preventDefault()
				void loadSatelliteEphemeris(artificialSatellitesState, observer)
				onSearched()
			}}
		>
			<CollapsibleSection id="artificialSatellites.ephemeris" title="Ephemeris" summary={`${ephemerisDraft.hours} h · ${ephemerisDraft.stepSeconds} s`}>
				<SegmentedControl label="From" options={['now', 'sky'] as const} value={ephemerisDraft.start} format={(value) => (value === 'now' ? 'Now' : 'Sky Time')} onChange={(value) => (draft.start = value)} />
				<NumberInput label="Length" suffix="h" min={0.5} max={MAX_EPHEMERIS_HOURS} step={0.5} value={ephemerisDraft.hours} onChange={(value) => (draft.hours = value)} />
				<NumberInput label="Step" suffix="s" min={1} step={1} value={ephemerisDraft.stepSeconds} onChange={(value) => (draft.stepSeconds = value)} />
				<p className="m-0 text-xs text-ink-300">{ephemerisRowCount(ephemerisDraft)} rows</p>
				{inputError && <Notice error>{formatSentence(inputError)}</Notice>}
			</CollapsibleSection>
		</form>
	)
}

// Compute button of the panel's header, which submits the filters of the ephemeris of the form formId.
export function SatelliteEphemerisComputeButton({ formId }: { readonly formId: string }) {
	const { ephemerisDraft, ephemerisLoading, selectedId } = useSnapshot(artificialSatellitesState)
	const inputError = ephemerisDraftError(ephemerisDraft)

	return (
		<Button type="submit" form={formId} disabled={ephemerisLoading || !selectedId || !!inputError} title={!selectedId ? 'Search for a satellite first.' : inputError}>
			Compute
		</Button>
	)
}
