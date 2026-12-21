import type { GeographicLocation } from '../../location/site'
import { PanelActions } from '../../shell/PanelActions'
import { showCloseApproachesOf } from '../closeapproaches/closeapproaches'
import { exploreMinorBodyOrbit, planMinorBody, showMinorBodyInSky } from './minorbodyfinder'

// Handoffs of an asteroid or comet of Discover, declared to the panel's header: each opens another tool on the object by
// its SPK-ID, which computes it itself. The Sky leads, at the transit of the night when there is one, since the Sky's
// clock may be in daylight, then the Sky keeping its clock, a plan of the Observing Planner, the Orbital Mechanics
// Explorer, and Close Approaches.
// Nothing here changes a site or a device.

interface MinorBodyHandoffsProps {
	// Identity of the object; the actions are disabled while it is unknown.
	readonly identity?: { readonly spkId: string; readonly designation: string; readonly name: string }
	// Site the Sky selects the object from.
	readonly site?: GeographicLocation
	// Transit of the night, Unix milliseconds; Show in Sky at Transit is offered only with one.
	readonly transit?: number
}

// Why the handoffs cannot run while the identity of the object is unknown.
const UNKNOWN_IDENTITY = 'needs the SPK-ID of the object from SBDB'

// Handoffs of an object.
export function MinorBodyHandoffs({ identity, site, transit }: MinorBodyHandoffsProps) {
	const disabled = !identity

	return (
		<PanelActions
			actions={[
				...(transit === undefined ? [] : [{ id: 'skyAtTransit', icon: 'sky', badge: 'transit', label: 'Show in Sky at Transit', disabled, primary: true, reason: UNKNOWN_IDENTITY, onClick: () => identity && showMinorBodyInSky(identity, site, transit) } as const]),
				{ id: 'sky', icon: 'sky', label: "Show in Sky (keeps the Sky's clock)", disabled, primary: true, reason: UNKNOWN_IDENTITY, onClick: () => identity && showMinorBodyInSky(identity, site) },
				{ id: 'planner', icon: 'compass', badge: 'plus', label: 'Add to a Plan', disabled, reason: UNKNOWN_IDENTITY, onClick: () => identity && planMinorBody(identity) },
				{ id: 'orbit', icon: 'orbit', label: 'Explore Orbit', disabled, reason: UNKNOWN_IDENTITY, onClick: () => identity && exploreMinorBodyOrbit(identity) },
				{ id: 'closeApproaches', icon: 'closeApproach', label: 'Close Approaches', disabled, reason: UNKNOWN_IDENTITY, onClick: () => identity && showCloseApproachesOf({ spkId: identity.spkId, name: identity.name }) },
			]}
		/>
	)
}
