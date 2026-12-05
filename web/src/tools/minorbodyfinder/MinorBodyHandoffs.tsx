import type { GeographicLocation } from '../../location/site'
import { Button } from '../../ui/Button'
import { showCloseApproachesOf } from '../closeapproaches/closeapproaches'
import { exploreMinorBodyOrbit, planMinorBody, showMinorBodyInSky } from './minorbodyfinder'

// Handoffs of the Minor Bodies tool: each opens another tool on the object by its SPK-ID, which computes it itself. Show
// in Sky keeps the Sky's clock; at transit moves it to the transit of the night. Nothing here changes a site or a device.

interface MinorBodyHandoffsProps {
	// Identity of the object; the actions are disabled while it is unknown.
	readonly identity?: { readonly spkId: string; readonly designation: string; readonly name: string }
	// Site the Sky selects the object from.
	readonly site?: GeographicLocation
	// Transit of the night, Unix milliseconds; Show in Sky at Transit is offered only with one.
	readonly transit?: number
}

// Buttons of the handoffs of an object.
export function MinorBodyHandoffs({ identity, site, transit }: MinorBodyHandoffsProps) {
	return (
		<div className="flex flex-wrap gap-2">
			<Button variant="secondary" disabled={!identity} title="Selects the object in the Sky. Its clock does not change." onClick={() => identity && showMinorBodyInSky(identity, site)}>
				Show in Sky
			</Button>
			{transit !== undefined && (
				<Button variant="secondary" disabled={!identity} title="Sets the clock of the Sky to the transit of this night and selects the object." onClick={() => identity && showMinorBodyInSky(identity, site, transit)}>
					Show in Sky at Transit
				</Button>
			)}
			<Button variant="secondary" disabled={!identity} title="Opens the Observing Planner with this object; it analyzes the night itself." onClick={() => identity && planMinorBody(identity)}>
				Add to Observing Planner
			</Button>
			<Button variant="secondary" disabled={!identity} title="Opens the Orbital Mechanics Explorer on this body's published orbit." onClick={() => identity && exploreMinorBodyOrbit(identity)}>
				Explore Orbit
			</Button>
			<Button variant="secondary" disabled={!identity} title="Opens Close Approaches on the next close approach of this object." onClick={() => identity && showCloseApproachesOf({ spkId: identity.spkId, name: identity.name })}>
				Close Approaches
			</Button>
		</div>
	)
}
