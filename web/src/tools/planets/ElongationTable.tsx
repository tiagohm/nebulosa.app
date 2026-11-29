import type { PlanetElongation, PlanetVisibilityStatus, PlanetWindows } from 'api'
import { formatArcsec, formatZonedDateTime } from '../../format'
import { formatPositionAngle } from '../../platesolving/coordinates'
import { StatusBadge } from '../../ui/StatusBadge'
import { Cell, Row, Table } from '../../ui/Table'
import { VISIBILITY_LABELS } from '../planetary/planetary'
import { elongationId, MOON_LABELS, usableWindows } from './planets'

// Greatest elongations of the moons over the period: when each moon is farthest from the planet on the sky, its
// separation and position angle, and whether the site can watch that instant (inside a twilight window of the planetary
// preset), in the visibility vocabulary of the planetary planners. A greatest elongation is a true maximum of the
// separation, not an east-west one, so the nearly face-on orbits of Uranus's moons and Charon have them too. Choosing one
// moves only the tool's clock.

// Whether the site can watch an instant: inside one of its twilight windows long enough to observe in (usableWindows),
// as the rest of the tool counts them; unknown without a site.
export function elongationVisibility(time: number, windows: PlanetWindows | undefined, hasSite: boolean): PlanetVisibilityStatus {
	if (!hasSite || !windows) return 'unknownNoSite'
	return windows.nights.some((night) => usableWindows(night.twilight).some((window) => time >= window.start && time <= window.end)) ? 'observable' : 'notObservable'
}

export interface ElongationTableProps {
	readonly elongations: readonly PlanetElongation[]
	readonly windows?: PlanetWindows
	readonly hasSite: boolean
	// Id of the selected elongation.
	readonly selected?: string
	// Digits of the separations, in arcseconds (two for Charon).
	readonly digits: number
	// IANA zone the times are shown in.
	readonly timeZone: string
	readonly onSelect: (event: PlanetElongation) => void
	readonly className?: string
}

// Chronological table of the greatest elongations.
export function ElongationTable({ elongations, windows, hasSite, selected, digits, timeZone, onSelect, className }: ElongationTableProps) {
	return (
		<Table columns={['When', 'Moon', 'Separation', 'PA', 'Site']} className={className}>
			{elongations.map((event) => {
				const status = elongationVisibility(event.time, windows, hasSite)
				const { label, tone } = VISIBILITY_LABELS[status]
				return (
					<Row key={elongationId(event)} selected={elongationId(event) === selected} onSelect={() => onSelect(event)} title="A local maximum of the apparent distance of the moon from the centre of the planet">
						<Cell>{formatZonedDateTime(event.time, timeZone, false)}</Cell>
						<Cell>{MOON_LABELS[event.moon]}</Cell>
						<Cell>{formatArcsec(event.separation, digits)}</Cell>
						<Cell>{formatPositionAngle(event.positionAngle, 1)}</Cell>
						<Cell>
							<StatusBadge tone={tone} label={label} />
						</Cell>
					</Row>
				)
			})}
		</Table>
	)
}
