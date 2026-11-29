import type { KernelMoonState, KernelOrbitRequest, MoonOrbit } from 'api'
import { AU_KM } from 'nebulosa/src/core/constants'
import { type BodyNames, naifName } from '../spicekernels/format'

// The moons a planetary planner's View inspects and the other moons it draws from the kernels: what a selection is,
// the extent of the view that reaches every kernel moon, and the details the moon inspector shows. Offsets are in
// apparent equatorial radii of the planet, angles radians, distances AU.

// A moon selected in the View: a major moon by its key, a kernel moon by its NAIF code.
export type MoonSelection = string | number

// What the moon inspector shows of one moon.
export interface MoonDetail {
	// Display name.
	readonly name: string
	// NAIF code, shown beside the name.
	readonly code: number
	// Angular separation from the planet's apparent centre.
	readonly separation: number
	// Position angle from the planet's centre, from the true celestial north toward the east, in (−π, π].
	readonly positionAngle: number
	// Distance from the planet's centre, AU.
	readonly distance: number
	// Line-of-sight distance in front of the planet's centre, in equatorial radii: positive toward the Earth.
	readonly depth: number
	// Osculating orbit; absent when the server could not evaluate it.
	readonly elements?: MoonOrbit
	// Approximate apparent magnitude; absent when the planner has none for the moon.
	readonly magnitude?: number
	// What the moon is doing against the planet (in transit, eclipsed…); absent when nothing.
	readonly status?: string
	// Where its position comes from: the kernels that placed it, or the planner's source.
	readonly source: string
}

// Which apparent orbits a View draws: none, the selected moon's, or every drawn moon's.
export type OrbitDisplay = 'none' | 'selected' | 'all'

// The orbits a View draws from its two checkboxes: no orbit while orbits are off, whatever "All orbits" says.
export function orbitDisplay(showOrbits: boolean, showAllOrbits: boolean): OrbitDisplay {
	return !showOrbits ? 'none' : showAllOrbits ? 'all' : 'selected'
}

// The kernel moons whose apparent orbits a view asks the server for: every one while all orbits are drawn, else the
// selected kernel moon; none while orbits or the kernel moons are hidden or no kernel moon is selected.
export function kernelOrbitRequest(selection: MoonSelection | undefined, display: OrbitDisplay, showKernelMoons: boolean): KernelOrbitRequest | undefined {
	if (!showKernelMoons || display === 'none') return undefined
	if (display === 'all') return 'all'
	return typeof selection === 'number' ? [selection] : undefined
}

// What a view asks the server for its kernel moons, beside the instant.
export interface KernelMoonRequest {
	// The kernel moons whose apparent orbits are sampled.
	readonly kernelOrbits?: KernelOrbitRequest
	// The selected kernel moon, whose real period the card shows even without its orbit.
	readonly kernelMoon?: number
}

// The kernel moon fields of a view's state request: the orbits it draws (kernelOrbitRequest) and the selected kernel
// moon, while the kernel moons are shown.
export function kernelMoonRequest(selection: MoonSelection | undefined, display: OrbitDisplay, showKernelMoons: boolean): KernelMoonRequest {
	const kernelOrbits = kernelOrbitRequest(selection, display, showKernelMoons)
	const kernelMoon = showKernelMoons && typeof selection === 'number' ? selection : undefined
	return { ...(kernelOrbits && { kernelOrbits }), ...(kernelMoon !== undefined && { kernelMoon }) }
}

// Whether the apparent orbit of a moon (a major moon's key or a kernel moon's NAIF code) is drawn: every orbit, or the
// selected moon's, as `display` says.
export function orbitShown(moon: MoonSelection, selection: MoonSelection | undefined, display: OrbitDisplay) {
	return display === 'all' || (display === 'selected' && moon === selection)
}

// Margin past the farthest kernel moon of the widest view, as a fraction of its offset.
const EXTENT_MARGIN = 0.15

// Mantissas of the rounded half-widths of the widest view, so it changes only by whole steps as the moons move.
const EXTENT_STEPS = [1, 2, 5] as const

// Half-width of the widest view, in planet radii: the planner's own system extent, or, while the kernel moons are shown,
// the next 1-2-5 step past the farthest of them with a margin.
export function viewHalfWidth(base: number, moons: readonly Pick<KernelMoonState, 'east' | 'north'>[] | undefined): number {
	let farthest = 0
	for (const moon of moons ?? []) farthest = Math.max(farthest, Math.hypot(moon.east, moon.north))
	const needed = farthest * (1 + EXTENT_MARGIN)
	if (!(needed > base)) return base

	const decade = 10 ** Math.floor(Math.log10(needed))
	const step = EXTENT_STEPS.find((mantissa) => mantissa * decade >= needed) ?? 10
	return step * decade
}

// Name of a kernel moon: its fixed NAIF name or the name a kernel gives it, else its code.
export function kernelMoonName(code: number, names?: BodyNames) {
	const named = naifName(code, names)
	const suffix = ` (${code})`
	return named.endsWith(suffix) ? named.slice(0, -suffix.length) : named
}

// Names of the kernels of the library, by kernel id.
export type KernelFileNames = ReadonlyMap<string, string>

// Text of the kernels that placed a moon: their names in `files`, or their ids; "SPICE kernels" when none is known.
function kernelsText(kernels: readonly string[], files?: KernelFileNames) {
	return kernels.length > 0 ? kernels.map((id) => files?.get(id) ?? id).join(', ') : 'SPICE kernels'
}

// The inspector's details of a kernel moon, named by `names` and its kernels by `files`.
export function kernelMoonDetail(moon: KernelMoonState, names?: BodyNames, files?: KernelFileNames): MoonDetail {
	const { code, separation, positionAngle, distance, depth, elements, kernels } = moon
	return { name: kernelMoonName(code, names), code, separation, positionAngle, distance, depth, ...(elements && { elements }), source: kernelsText(kernels, files) }
}

// What a planner answers of a major moon at an instant.
export interface MajorMoonState {
	readonly separation: number
	readonly positionAngle: number
	readonly distance: number
	readonly depth: number
	readonly elements?: MoonOrbit
	readonly magnitude?: number
	readonly disk: 'clear' | 'transit' | 'occulted'
	readonly eclipse: 'none' | 'penumbra' | 'umbra'
}

// Where a planner's major moons come from: the kernels, with the files of each moon, or a theory.
export type MajorMoonSource = { readonly kind: 'spk'; readonly kernels: Readonly<Partial<Record<string, readonly string[]>>> } | { readonly kind: 'analytical' }

// The inspector's details of a major moon of `key`, named `name` with its NAIF code, of the planet named `planet`,
// whose position came from `source` (its kernels named by `files`), or from the theory named `theory`.
export function majorMoonDetail(key: string, name: string, code: number, moon: MajorMoonState, planet: string, source: MajorMoonSource, theory: string, files?: KernelFileNames): MoonDetail {
	const { separation, positionAngle, distance, depth, elements, magnitude } = moon
	const states: string[] = []
	if (moon.disk === 'transit') states.push(`In transit over ${planet}`)
	else if (moon.disk === 'occulted') states.push(`Occulted by ${planet}`)
	if (moon.eclipse === 'umbra') states.push(`in ${planet}'s shadow`)
	else if (moon.eclipse === 'penumbra') states.push(`in ${planet}'s penumbra`)
	const status = states.length > 0 ? states.join(', ').replace(/^./, (first) => first.toUpperCase()) : undefined
	const from = source.kind === 'spk' ? kernelsText(source.kernels[key] ?? [], files) : theory
	return { name, code, separation, positionAngle, distance, depth, ...(elements && { elements }), ...(magnitude !== undefined && { magnitude }), ...(status && { status }), source: from }
}

// The selected moon of an answer: the major moon of its key, or the kernel moon of its code; undefined when the answer
// has neither, such as after the planet or the kernels changed.
export function selectedMoon<M extends { readonly moon: string }>(selection: MoonSelection | undefined, major: readonly M[] | undefined, kernel: readonly KernelMoonState[] | undefined): M | KernelMoonState | undefined {
	if (selection === undefined) return undefined
	if (typeof selection === 'number') return kernel?.find((moon) => moon.code === selection)
	return major?.find((moon) => moon.moon === selection)
}

// Distance of a moon from its planet in kilometres.
export function moonDistanceKm(distance: number) {
	return distance * AU_KM
}
