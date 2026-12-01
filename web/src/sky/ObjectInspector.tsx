import type { MinorBody, SkyCatalogObject, SkySearchResult } from 'api'
import { toMas } from 'nebulosa/src/math/units/angle'
import { useSnapshot } from 'valtio'
import { formatFixed, NO_BREAK_SPACE, formatSentence } from '../format'
import type { SiteLocation } from '../location/site'
import { formatPositionAngle } from '../platesolving/coordinates'
import { activeProfile, profileState, skyFavorites } from '../profile/profile'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { useMediaQuery, WIDE_SCREEN } from '../shell/useMediaQuery'
import { DataRow } from '../ui/DataRow'
import { Notice } from '../ui/Notice'
import { ObjectTitle } from '../ui/ObjectTitle'
import { bodyTypeName, naturalSatelliteTypeName } from './favorites'
import { formatApparentSize, formatMagnitude, formatStellarDistance } from './format'
import { ObserverSection, PositionSection, RetryNotice } from './InspectorParts'
import { MeteorShowerInspector } from './meteor/MeteorShowerInspector'
import { MoonInspector } from './moon/MoonInspector'
import { MountInspector } from './MountInspector'
import { ObjectActions } from './ObjectActions'
import { refKey } from './objects'
import { SatelliteInspector } from './satellite/SatelliteInspector'
import { refreshSkySelection, type SkySelection, skyState } from './sky'
import { SunInspector } from './sun/SunInspector'

// Object Inspector of the Sky workspace: the selected object's identity and actions; its visibility for an observer,
// which leads with the altitude and whether the object is rising, setting, or below the horizon, then its next rise,
// transit, and set in the order they happen; its coordinates of date and at J2000; and its catalog data or, for minor
// bodies, their SBDB classification and elements. Every value says what it is: catalog J2000 or apparent of date,
// topocentric or geocentric, the instant, and the provider (Horizons or a local model, with the reason). Missing data is
// shown as missing, never as a placeholder value, catalog data stays shown when a position fails, and a failed position
// or failed details can be loaded again. With a mount on the profile's connection, the object can be slewed to from its
// Object section; where the panel is a drawer, the actions stay at its foot instead. The Sky point, a fixed J2000 point clicked on an empty part of the map, is shown as an object without
// catalog data. With nothing selected, the profile's favorites can be selected from the panel. The mount marker, the Sun,
// the Moon, satellites, and meteor shower radiants have their own views.

// Orbital elements and physical parameters of minor bodies shown, in order, with their labels.
const MINOR_BODY_PARAMETERS = [
	['a', 'Semi-major axis'],
	['e', 'Eccentricity'],
	['i', 'Inclination'],
	['q', 'Perihelion distance'],
	['per', 'Orbital period'],
	['H', 'Absolute magnitude (H)'],
	['G', 'Magnitude slope (G)'],
	['M1', 'Absolute total magnitude (M1)'],
	['diameter', 'Diameter'],
] as const

// The app's symbol of each SBDB unit that writes one differently; a unit not listed is shown as published.
const MINOR_BODY_UNITS: Readonly<Record<string, string>> = { au: 'AU', deg: '°' }

// Equatorial radius of each planet and Pluto by Horizons command, in kilometers: IAU WGCCRE 2015 (Archinal et al.
// 2018, table 1). Their apparent diameter is the one of the equator.
const EQUATORIAL_RADII: Readonly<Record<string, number>> = { '199': 2440.53, '299': 6051.8, '499': 3396.19, '599': 71492, '699': 60268, '799': 25559, '899': 24764, '999': 1188.3 }

// Kilometers in an astronomical unit (IAU 2012 resolution B2).
const AU_KM = 149597870.7

// Favorites offered with nothing selected, at most.
const SHOWN_FAVORITES = 8

export interface ObjectInspectorProps {
	// Observing site of the active profile; absent when it has none.
	readonly observer?: SiteLocation
	// Opens Settings → Observing Sites to choose or add a site.
	readonly onSetObserver: () => void
	// IANA time zone times are shown in: the profile's display zone.
	readonly timeZone: string
	// Opens the Framing tool centered on the selection; absent while its position is not known.
	readonly onOpenFraming?: () => void
	// Selects a favorite as a search result would be.
	readonly onSelect: (result: SkySearchResult) => void
}

// Object Inspector.
export function ObjectInspector({ observer, onSetObserver, timeZone, onOpenFraming, onSelect }: ObjectInspectorProps) {
	const { selection } = useSnapshot(skyState)
	// The panel is a docked column; below it, a drawer, whose actions stay at its foot within reach of the thumb.
	const docked = useMediaQuery(WIDE_SCREEN)

	if (!selection) return <EmptyInspector onSelect={onSelect} />

	if (selection.ref.kind === 'mount') return <MountInspector mountRef={selection.ref} observer={observer} onOpenFraming={onOpenFraming} />
	if (selection.ref.kind === 'body' && selection.ref.code === '10') return <SunInspector selection={selection} observer={observer} onSetObserver={onSetObserver} timeZone={timeZone} onOpenFraming={onOpenFraming} />
	if (selection.ref.kind === 'meteorShower') return <MeteorShowerInspector selection={selection} observer={observer} onSetObserver={onSetObserver} timeZone={timeZone} />
	if (selection.ref.kind === 'satellite') return <SatelliteInspector selection={selection} observer={observer} onSetObserver={onSetObserver} timeZone={timeZone} />
	if (selection.ref.kind === 'body' && selection.ref.code === '301') return <MoonInspector selection={selection} observer={observer} onSetObserver={onSetObserver} timeZone={timeZone} onOpenFraming={onOpenFraming} />

	const { catalog, minorBody, constellation, position, events, ref } = selection as SkySelection
	const designations = catalog ? catalog.designations : constellation ? [constellation.abbreviation, constellation.genitive] : []
	const magnitude = catalog ? catalog.magnitude : position?.magnitude
	const radius = ref.kind === 'body' ? EQUATORIAL_RADII[ref.code] : undefined

	// Loads the position and any missing details again, whatever the instant of the latest request.
	function retry() {
		void refreshSkySelection(skyState, observer, { tolerance: -1, mode: 'accurate' })
	}

	const actions = <ObjectActions target={selection.ref} targetName={selection.name} observer={observer} onOpenFraming={onOpenFraming} />

	return (
		<>
			<CollapsibleSection id="sky.object" title="Object" summary={selection.name}>
				<ObjectTitle name={selection.name} kind={selectionType(selection)} designations={joinDesignations(designations)} />
				{magnitude !== undefined && <DataRow label="Magnitude">{formatMagnitude(magnitude)}</DataRow>}
				{selection.detailsError && <RetryNotice onRetry={retry}>{formatSentence(`Details unavailable: ${selection.detailsError}`)}</RetryNotice>}
				{docked && actions}
			</CollapsibleSection>
			{position && (
				<ObserverSection position={position} events={events} hasObserver={!!observer} onSetObserver={onSetObserver} isSolarSystem={ref.kind === 'body' || ref.kind === 'naturalSatellite' || ref.kind === 'minorBody'} geometric={ref.kind === 'coordinates' || ref.kind === 'constellation'} timeZone={timeZone} />
			)}
			<PositionSection selection={selection} timeZone={timeZone} constellationRow={false} onRetry={retry}>
				{radius !== undefined && position?.distance !== undefined && <DataRow label="Angular diameter">{formatApparentSize(2 * Math.asin(Math.min(1, radius / (position.distance * AU_KM))))}</DataRow>}
			</PositionSection>
			{catalog && <CatalogSection catalog={catalog} />}
			{minorBody && <MinorBodySection body={minorBody} />}
			{!docked && <div className="sticky bottom-0 flex flex-col gap-2 border-t border-line-100 bg-base-000 px-4 py-3 text-sm leading-5 text-ink-200">{actions}</div>}
		</>
	)
}

// Object section with nothing selected: how to select, and the profile's favorites to select one in a click.
function EmptyInspector({ onSelect }: { readonly onSelect: (result: SkySearchResult) => void }) {
	const favorites = skyFavorites(activeProfile(useSnapshot(profileState)).settings).slice(0, SHOWN_FAVORITES)

	return (
		<CollapsibleSection id="sky.object" title="Object">
			<Notice>Select an object on the map, or find one with the search.</Notice>
			{favorites.length > 0 && (
				<div className="flex flex-col">
					<span className="pb-1 text-xs leading-4 text-ink-300">Favorites</span>
					{favorites.map((favorite) => (
						<button
							key={refKey(favorite.ref)}
							type="button"
							className="-mx-2 flex min-w-0 cursor-pointer items-baseline justify-between gap-3 rounded-sm px-2 py-1 text-left text-sm leading-5 transition-colors duration-150 hover:bg-base-300 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
							onClick={() => onSelect(favorite)}
						>
							<span className="min-w-0 truncate text-ink-100">{favorite.name}</span>
							<span className="flex-none text-xs text-ink-300">{favorite.typeName}</span>
						</button>
					))}
				</div>
			)}
		</CollapsibleSection>
	)
}

// Joins designations in one line that breaks only between them, never inside one such as "HD 172167".
function joinDesignations(designations: readonly string[]) {
	return designations.map((e) => e.replaceAll(' ', NO_BREAK_SPACE)).join(' · ')
}

// Returns the type line of a selection, such as "Galaxy in Andromeda", "Planet in Taurus", or "Halley-type Comet in Leo",
// naming the constellation of the position for what moves; "Loading…" while its details load, and empty for what has no
// line of its own (the mount, satellites, and meteor shower radiants).
export function selectionType(selection: SkySelection) {
	const constellation = selection.position?.constellationName
	const where = constellation ? ` in ${constellation}` : ''
	if (selection.catalog) return `${selection.catalog.typeName} in ${selection.catalog.constellationName}`
	if (selection.minorBody) return `${minorBodyClass(selection.minorBody)}${where}`
	if (selection.ref.kind === 'constellation') return 'Constellation'
	if (selection.ref.kind === 'body') return `${bodyTypeName(selection.ref.code)}${where}`
	if (selection.ref.kind === 'naturalSatellite') return `${naturalSatelliteTypeName(selection.ref.naif)}${where}`
	if (selection.ref.kind === 'coordinates') return `Point of the sky${where}`
	return selection.loading ? 'Loading…' : ''
}

// Returns the class of a minor body as one name: SBDB's orbit class without its marks (the asterisk of a class defined
// by its period alone), led by "Comet" or "Asteroid" when the class does not say which it is ("Asteroid · Apollo").
function minorBodyClass(body: Pick<MinorBody, 'kind' | 'orbitClass'>) {
	const kind = body.kind === 'comet' ? 'Comet' : 'Asteroid'
	const orbitClass = body.orbitClass.replaceAll('*', '').trim()
	if (!orbitClass) return kind
	return /\b(comet|asteroid)\b/i.test(orbitClass) ? orbitClass : `${kind} · ${orbitClass}`
}

// Catalog data of a star or deep-sky object. Its catalog position, of epoch J2000, is the J2000 position of Position.
function CatalogSection({ catalog }: { readonly catalog: SkyCatalogObject }) {
	const star = catalog.category === 'star'
	const pm = catalog.pmRA !== 0 || catalog.pmDEC !== 0

	return (
		<CollapsibleSection id="sky.catalog" title="Catalog" summary={catalog.classification} defaultOpen={false}>
			{catalog.bv !== undefined && <DataRow label="B−V">{formatFixed(catalog.bv, 2)}</DataRow>}
			{catalog.classification && <DataRow label={star ? 'Spectral type' : 'Morphology'}>{catalog.classification}</DataRow>}
			{catalog.majorAxis !== undefined && (
				<DataRow label="Size">
					{formatApparentSize(catalog.majorAxis)}
					{catalog.minorAxis !== undefined && ` × ${formatApparentSize(catalog.minorAxis)}`}
				</DataRow>
			)}
			{catalog.orientation !== undefined && catalog.majorAxis !== undefined && <DataRow label="Position angle">{formatPositionAngle(catalog.orientation)}</DataRow>}
			{catalog.distance !== undefined && <DataRow label="Distance">{formatStellarDistance(catalog.distance)}</DataRow>}
			{pm && (
				<DataRow label="Proper motion" title="μα·cos δ and μδ">
					{formatFixed(toMas(catalog.pmRA * Math.cos(catalog.declination)), 2)}, {formatFixed(toMas(catalog.pmDEC), 2)} mas/yr
				</DataRow>
			)}
		</CollapsibleSection>
	)
}

// SBDB data of a minor body.
function MinorBodySection({ body }: { readonly body: MinorBody }) {
	const parameters = MINOR_BODY_PARAMETERS.flatMap(([name, label]) => {
		const parameter = body.parameters.find((e) => e.name === name)
		return parameter ? [{ ...parameter, label }] : []
	})

	return (
		<CollapsibleSection id="sky.smallBody" title="Small Body" summary={`SPK-ID ${body.spkId}`} defaultOpen={false}>
			<DataRow label="SPK-ID">{body.spkId}</DataRow>
			{body.neo && <DataRow label="Near-Earth object">{body.pha ? 'Yes, potentially hazardous' : 'Yes'}</DataRow>}
			{parameters.map((e) => (
				<DataRow key={e.name} label={e.label} title={e.title}>
					{parameterValue(e.value)}
					{parameterUnit(e.units)}
				</DataRow>
			))}
			<DataRow label="Orbit solution">{body.solutionDate}</DataRow>
			{body.epoch !== undefined && <DataRow label="Epoch of elements">JD {body.epoch}</DataRow>}
			<Notice>From the JPL Small-Body Database.</Notice>
		</CollapsibleSection>
	)
}

// Value of an SBDB parameter with at most seven significant digits; text values are kept as published.
function parameterValue(value: string) {
	const number = Number(value)
	return value.trim() !== '' && Number.isFinite(number) ? `${Number(number.toPrecision(7))}` : value
}

// Unit of an SBDB parameter as the app writes it, with the space before it ("°" has none); empty without a unit.
function parameterUnit(units: string | undefined) {
	if (!units) return ''
	const unit = MINOR_BODY_UNITS[units] ?? units
	return unit === '°' ? unit : ` ${unit}`
}
