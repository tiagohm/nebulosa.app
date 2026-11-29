import type { MoonOrbitOutline } from 'api'
import { type PlanetOrientation, screenOffset } from './planetary'

// The apparent orbit of a moon in a planetary planner's View, split into its near half (in front of the planet's
// centre, drawn after the disk) and its far half (behind it, dashed and drawn before the disk, which hides what passes
// behind it). The outline is the server's, in apparent equatorial radii of the planet; strokes are sized in CSS pixels.

// The near and far halves of an apparent orbit as SVG paths in the view's units, a segment going to the half its
// mean depth lies in.
export function orbitPaths(orbit: MoonOrbitOutline, orientation: PlanetOrientation) {
	let near = ''
	let far = ''

	for (let k = 1; k < orbit.east.length; k++) {
		const [x0, y0] = screenOffset(orbit.east[k - 1], orbit.north[k - 1], orientation)
		const [x1, y1] = screenOffset(orbit.east[k], orbit.north[k], orientation)
		const segment = `M${x0.toFixed(4)},${y0.toFixed(4)}L${x1.toFixed(4)},${y1.toFixed(4)}`
		if (orbit.depth[k - 1] + orbit.depth[k] >= 0) near += segment
		else far += segment
	}

	return { near, far }
}

export interface MoonOrbitProps {
	readonly orbit: MoonOrbitOutline
	// Which half is drawn: the far half before the disk, the near half after it.
	readonly half: 'near' | 'far'
	// Name of the moon, for the tooltip of the near half.
	readonly name: string
	// Stroke colour.
	readonly color: string
	readonly orientation: PlanetOrientation
	// Planet radii per CSS pixel of the drawing.
	readonly pixel: number
}

// One half of the apparent orbit of a moon.
export function MoonOrbit({ orbit, half, name, color, orientation, pixel }: MoonOrbitProps) {
	const paths = orbitPaths(orbit, orientation)

	if (half === 'far') return <path d={paths.far} fill="none" stroke={color} strokeOpacity={0.45} strokeWidth={pixel} strokeDasharray={`${3 * pixel} ${3 * pixel}`} />

	return (
		<path d={paths.near} fill="none" stroke={color} strokeOpacity={0.6} strokeWidth={pixel}>
			<title>{`Apparent orbit of ${name}`}</title>
		</path>
	)
}
