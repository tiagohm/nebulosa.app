import type { KernelMoonState } from 'api'
import type { BodyNames } from '../spicekernels/format'
import { MoonOrbit } from './MoonOrbit'
import { kernelMoonName, type MoonSelection, type OrbitDisplay, orbitShown } from './moons'
import { type PlanetOrientation, screenOffset } from './planetary'

// The SVG marks of the moons a planetary planner's View draws from the kernels beside its major moons: a small dot of a
// fixed size in CSS pixels, named by its tooltip, labelled and ringed in the accent only while selected so dozens of
// irregular moons never crowd the view. A viewer draws the moons behind the planet before its disk and the others
// after, so the disk hides the occulted ones. Their apparent orbits are drawn by KernelMoonOrbits, the selected moon's or
// every one. Offsets are in apparent equatorial radii of the planet.

// Radius of a kernel moon's dot, in CSS pixels.
const DOT_PX = 2.5

// Radius of the invisible hit area around a dot, in CSS pixels, so a small dot is easy to click.
const HIT_PX = 7

// Gap between the dot and the accent ring, and the ring's stroke, in CSS pixels.
const RING_GAP_PX = 4
const RING_STROKE_PX = 1.5

// Size of the label of the selected moon, in CSS pixels.
const LABEL_PX = 12

export interface KernelMoonMarksProps {
	// The kernel moons to draw, on one side of the planet.
	readonly moons: readonly KernelMoonState[]
	readonly orientation: PlanetOrientation
	// Planet radii per CSS pixel of the drawing.
	readonly pixel: number
	// NAIF code of the selected moon.
	readonly selected?: number
	readonly names?: BodyNames
	// Selects a moon by its NAIF code.
	readonly onSelect?: (code: number) => void
}

// The marks of kernel moons.
export function KernelMoonMarks({ moons, orientation, pixel, selected, names, onSelect }: KernelMoonMarksProps) {
	return moons.map((moon) => {
		const [x, y] = screenOffset(moon.east, moon.north, orientation)
		const name = kernelMoonName(moon.code, names)
		const ringed = moon.code === selected
		const ring = (DOT_PX + RING_GAP_PX) * pixel

		return (
			<g key={moon.code} className={onSelect ? 'cursor-pointer' : undefined} onClick={onSelect && (() => onSelect(moon.code))}>
				<circle cx={x} cy={y} r={HIT_PX * pixel} fill="transparent" />
				<circle cx={x} cy={y} r={DOT_PX * pixel} fill="var(--color-ink-300)">
					<title>{`${name}${moon.depth < 0 ? ', behind the planet' : ''}`}</title>
				</circle>
				{ringed && <circle cx={x} cy={y} r={ring} fill="none" stroke="var(--color-accent)" strokeWidth={RING_STROKE_PX * pixel} />}
				{ringed && (
					<text x={x} y={y - ring - LABEL_PX * pixel * 0.35} fontSize={LABEL_PX * pixel} fontWeight={600} textAnchor="middle" fill="var(--color-ink-100)">
						{name}
					</text>
				)}
			</g>
		)
	})
}

export interface KernelMoonOrbitsProps {
	readonly moons: readonly KernelMoonState[]
	// Which half of the orbits is drawn: the far half before the disk, the near half after it.
	readonly half: 'near' | 'far'
	// The moon selected for the inspector, whose orbit is drawn.
	readonly selected?: MoonSelection
	// Which orbits are drawn: none, the selected moon's, or every one the server sampled.
	readonly display: OrbitDisplay
	readonly names?: BodyNames
	readonly orientation: PlanetOrientation
	// Planet radii per CSS pixel of the drawing.
	readonly pixel: number
}

// One half of the apparent orbits of the kernel moons: none, the selected moon's, or every sampled one, as `display` says.
export function KernelMoonOrbits({ moons, half, selected, display, names, orientation, pixel }: KernelMoonOrbitsProps) {
	return moons.map((moon) => moon.orbit && orbitShown(moon.code, selected, display) && <MoonOrbit key={moon.code} orbit={moon.orbit} half={half} name={kernelMoonName(moon.code, names)} color="var(--color-ink-300)" orientation={orientation} pixel={pixel} />)
}
