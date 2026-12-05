import { useRef, useState } from 'react'
import type { GeographicLocation } from '../../location/site'
import { Button } from '../../ui/Button'
import { ContextMenu, type ContextMenuItem } from '../../ui/ContextMenu'
import { IconButton } from '../../ui/IconButton'
import { showCloseApproachesOf } from '../closeapproaches/closeapproaches'
import { exploreMinorBodyOrbit, planMinorBody, showMinorBodyInSky } from './minorbodyfinder'

// Handoffs of the Minor Bodies tool: each opens another tool on the object by its SPK-ID, which computes it itself. The
// Sky leads, at the transit of the night when there is one, since the Sky's clock may be in daylight; the Observing
// Planner follows, and the rest wait under More. Show in Sky Now keeps the Sky's clock. Nothing here changes a site or a
// device.

// Time after the More menu closes during which a click on More is the end of the press that closed it, milliseconds.
const MENU_REOPEN_MS = 300

interface MinorBodyHandoffsProps {
	// Identity of the object; the actions are disabled while it is unknown.
	readonly identity?: { readonly spkId: string; readonly designation: string; readonly name: string }
	// Site the Sky selects the object from.
	readonly site?: GeographicLocation
	// Transit of the night, Unix milliseconds; Show in Sky at Transit leads only with one.
	readonly transit?: number
}

// Buttons of the handoffs of an object.
export function MinorBodyHandoffs({ identity, site, transit }: MinorBodyHandoffsProps) {
	// Point the More menu opens at, in client CSS pixels; absent while it is closed.
	const [menuAt, setMenuAt] = useState<{ readonly x: number; readonly y: number }>()
	// When the menu last closed, performance milliseconds: a press on More that closed it must not open it again.
	const closedAt = useRef(0)
	const unknown = identity ? undefined : 'Needs the SPK-ID of the object from SBDB.'
	const items: ContextMenuItem[] = [
		...(transit === undefined ? [] : [{ label: 'Show in Sky Now', disabledReason: unknown, onSelect: () => identity && showMinorBodyInSky(identity, site) }]),
		{ label: 'Explore Orbit', disabledReason: unknown, onSelect: () => identity && exploreMinorBodyOrbit(identity) },
		{ label: 'Close Approaches', disabledReason: unknown, onSelect: () => identity && showCloseApproachesOf({ spkId: identity.spkId, name: identity.name }) },
	]

	return (
		<div className="flex flex-wrap items-center gap-2">
			{transit === undefined ? (
				<Button disabled={!identity} title="Selects the object in the Sky. Its clock does not change." onClick={() => identity && showMinorBodyInSky(identity, site)}>
					Show in Sky Now
				</Button>
			) : (
				<Button disabled={!identity} title="Sets the clock of the Sky to the transit of this night and selects the object." onClick={() => identity && showMinorBodyInSky(identity, site, transit)}>
					Show in Sky at Transit
				</Button>
			)}
			<Button variant="secondary" disabled={!identity} title="Opens the Observing Planner with this object; it analyzes the night itself." onClick={() => identity && planMinorBody(identity)}>
				Add to Observing Planner
			</Button>
			<IconButton
				icon="more"
				label="More: Show in Sky Now, Explore Orbit, Close Approaches"
				pressed={menuAt !== undefined}
				onClick={(event) => {
					if (performance.now() - closedAt.current < MENU_REOPEN_MS) return
					const rect = event.currentTarget.getBoundingClientRect()
					setMenuAt({ x: rect.left, y: rect.bottom + 4 })
				}}
			/>
			<ContextMenu
				at={menuAt}
				items={items}
				onClose={() => {
					closedAt.current = performance.now()
					setMenuAt(undefined)
				}}
			/>
		</div>
	)
}
